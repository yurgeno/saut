// Artifact loading: discover and parse SKILL.md skills and agent definitions.
//
// Discovery is format-driven, not layout-driven: any `SKILL.md` below a root is a skill
// (its directory name is the skill id — the Agent Skills spec), any markdown file with a
// `name:` + `description:` frontmatter under an `agents/` directory (or `.claude/agents`,
// `.opencode/agents`) is an agent. TAUT packs (`skills/`, `<project>/skills/`, `agents/`)
// fall out of the same walk without a special case.
import path from 'node:path';
import { parseFrontmatter, bodyOf } from './frontmatter.mts';
import type { AgentArtifact, Artifact, Diagnostic, SkillArtifact, ToolRef } from './types.mts';
import { exists, fail, isDir, readText, walk } from './util.mts';

const AGENT_DIRS = new Set(['agents', '.claude/agents', '.opencode/agents']);

export function parseToolRef(raw: string): ToolRef {
  const s = raw.trim();
  const m = s.match(/^([^()\s]+)\((.*)\)$/s);
  const base = m ? m[1] : s;
  const spec = m ? m[2] : null;
  let mcp: ToolRef['mcp'] = null;
  const mm = base.match(/^mcp__([^_]+(?:_[^_]+)*?)(?:__(.+))?$/);
  if (mm) mcp = { server: mm[1], tool: mm[2] ?? null };
  return { raw: s, base, spec, mcp };
}

// `allowed-tools` / `tools` come as a list OR a comma/space-separated string (Claude Code
// accepts both); normalize to ToolRef[]. `null` = the key is absent.
export function toolList(v: unknown): ToolRef[] | null {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map((x) => parseToolRef(String(x)));
  if (typeof v === 'string') {
    if (v.trim() === '') return [];
    // split on commas outside parentheses; a list with no comma is space-delimited (the Agent
    // Skills specification writes `allowed-tools: Bash(git:*) Read`)
    const sep = /,(?![^(]*\))/.test(v) ? ',' : ' ';
    const parts: string[] = [];
    let depth = 0, cur = '';
    for (const ch of v) {
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if ((ch === sep || (sep === ' ' && /\s/.test(ch))) && depth === 0) { parts.push(cur); cur = ''; continue; }
      cur += ch;
    }
    parts.push(cur);
    return parts.map((p) => p.trim()).filter(Boolean).map(parseToolRef);
  }
  return [];
}

// A tool-list key duplicated across capability-marker branches: the UNION of all branches
// (every grant that can ship somewhere counts; the TAUT adapter judges each branch exactly).
function toolUnion(fm: { data: Record<string, unknown>; all: Record<string, unknown[]> }, key: string): ToolRef[] | null {
  const vals = fm.all[key] ?? (fm.data[key] === undefined ? [] : [fm.data[key]]);
  if (!vals.length) return null;
  const seen = new Map<string, ToolRef>();
  for (const v of vals) for (const t of toolList(v) ?? []) if (!seen.has(t.raw)) seen.set(t.raw, t);
  return [...seen.values()];
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : v === undefined || v === null ? null : String(v);
}

// Findings computed on an engine-gated artifact carry gated line numbers; report file lines.
export function toFileLines(ds: Diagnostic[], a: Artifact): Diagnostic[] {
  const map = a.fm.lineMap;
  return map ? ds.map((d) => (d.line && map[d.line] ? { ...d, line: map[d.line] } : d)) : ds;
}

export async function loadSkill(file: string): Promise<SkillArtifact> {
  return skillFromText(file, await readText(file));
}

// The same artifact from text that is not (yet) on disk — the Studio lints an unsaved edit.
export function skillFromText(file: string, text: string): SkillArtifact {
  const fm = parseFrontmatter(text, file);
  const d = fm.data;
  const dir = path.dirname(file);
  const name = str(d.name) ?? path.basename(dir);
  return {
    kind: 'skill',
    name,
    path: file,
    dir,
    fm,
    description: str(d.description) ?? '',
    body: bodyOf(text, fm),
    allowedTools: toolUnion(fm, 'allowed-tools'),
    disallowedTools: toolUnion(fm, 'disallowed-tools'),
    modelInvocable: d['disable-model-invocation'] !== true,
    userInvocable: d['user-invocable'] !== false,
    model: str(d.model),
    effort: str(d.effort),
    metadata: d.metadata && typeof d.metadata === 'object' ? (d.metadata as Record<string, unknown>) : null,
  };
}

export async function loadAgent(file: string): Promise<AgentArtifact> {
  return agentFromText(file, await readText(file));
}

export function agentFromText(file: string, text: string): AgentArtifact {
  const fm = parseFrontmatter(text, file);
  const d = fm.data;
  return {
    kind: 'agent',
    name: str(d.name) ?? path.basename(file, '.md'),
    path: file,
    fm,
    description: str(d.description) ?? '',
    body: bodyOf(text, fm),
    tools: toolUnion(fm, 'tools'),
    model: str(d.model),
  };
}

export function looksLikeAgentPath(file: string): boolean {
  const parts = file.split(path.sep);
  const parent = parts[parts.length - 2] ?? '';
  const grand = parts[parts.length - 3] ?? '';
  return AGENT_DIRS.has(parent) || AGENT_DIRS.has(`${grand}/${parent}`);
}

// Resolve CLI targets (files or directories) to artifacts. A directory holding SKILL.md
// is one skill; any other directory is walked.
export interface Discovered { artifacts: Artifact[]; failures: Diagnostic[]; ignored: string[] }

// A linter pointed at a tree of third-party skills must survive one unreadable or malformed
// file: the failure becomes a diagnostic against that path, and the walk continues.
export async function discoverDetailed(targets: string[]): Promise<Discovered> {
  const artifacts: Artifact[] = [];
  const failures: Diagnostic[] = [];
  const ignored: string[] = [];
  const seen = new Set<string>();
  const add = async (file: string) => {
    const abs = path.resolve(file);
    if (seen.has(abs)) return;
    seen.add(abs);
    try {
      if (path.basename(abs) === 'SKILL.md') {
        const text = await readText(abs);
        // a symlink checked out as a file (remote scans clone with core.symlinks=false; the browser
        // reads the link text): the line names the real SKILL.md, which is scanned where it lives
        if (/^[^\n]{1,300}\.md\s*$/.test(text) && !text.startsWith('---') && !/\s/.test(text.trim())) return;
        const sk = skillFromText(abs, text);
        // a SKILL.md outside any skills/ folder without frontmatter is a resource of some program,
        // not an Agent Skill a harness loads: say so as a note, not as a broken skill
        if (sk.fm.diagnostics.some((x) => x.code === 'no-frontmatter') && !/(?:^|[\\/])skills[\\/]/.test(path.relative(process.cwd(), abs)) && !/[\\/]skills[\\/]/.test(abs))
          sk.fm.diagnostics = sk.fm.diagnostics.map((x) => (x.code === 'no-frontmatter' ? { ...x, severity: 'info', message: 'SKILL.md without frontmatter outside a skills/ folder — harnesses do not load it as a skill' } : x));
        artifacts.push(sk);
      }
      else if (abs.endsWith('.md') && looksLikeAgentPath(abs)) {
        const a = await loadAgent(abs);
        if (a.fm.diagnostics.some((x) => x.code === 'no-frontmatter')) return;   // a README under agents/
        artifacts.push(a);
      }
    } catch (e) {
      failures.push({ code: 'load-failed', severity: 'high', message: `could not be read: ${(e as Error).message}`, path: abs });
    }
  };
  for (const t of targets) {
    const abs = path.resolve(t);
    if (!(await exists(abs))) fail(`no such path: ${t}`);
    if (await isDir(abs)) {
      if (await exists(path.join(abs, 'SKILL.md'))) { await add(path.join(abs, 'SKILL.md')); continue; }
      for await (const f of walk(abs)) await add(f);
    } else if (abs.endsWith('.md')) {
      if (path.basename(abs) === 'SKILL.md') await add(abs);
      else {
        try { artifacts.push(await loadAgent(abs)); }      // explicit file = trust the caller
        catch (e) { failures.push({ code: 'load-failed', severity: 'high', message: `could not be read: ${(e as Error).message}`, path: abs }); }
      }
    } else ignored.push(abs);                                // not a markdown target — say so, don't drop it silently
  }
  return { artifacts, failures, ignored };
}

export async function discover(targets: string[]): Promise<Artifact[]> {
  return (await discoverDetailed(targets)).artifacts;
}

// Prose EVIDENCE that a builtin tool is actually used by a body (for the dead-privilege
// rule): a shell fence, a command line, or running build/test commands or gates is evidence of Bash, "spawn the subagent" of
// Agent, and so on. Read/Glob/Grep/Skill/AskUserQuestion/ToolSearch are ambient — never dead.
export const TOOL_EVIDENCE: Record<string, RegExp> = {
  Bash: /```(?:bash|sh|shell|zsh)|\B`(?:git|npm|npx|node|pnpm|yarn|docker|make|cargo|go|python3?|pip|mvn|gradle|glab|gh|curl|ls|cat|grep|find|rg|kill|pkill|lsof|cd|tools\/|\.\/|\$)[^`\n]*`|\b(?:shell|command[- ]line|run (?:the )?(?:command|script)|terminal)\b|\b(?:re-?)?run(?:s|ning)?\b[^.\n]{0,60}\b(?:(?:build|test|lint|typecheck)\w*(?:\/\w+)*\s+(?:commands?|scripts?|suites?)|gates?|verification|suites?|checks?\b(?=[^.\n]{0,40}\b(?:tests?|builds?|lint|typecheck|suites?)\b))\b/i,
  PowerShell: /powershell|pwsh/i,
  Write: /\b(?:writes?|written|creates?|records?|saves?|scaffolds?|generates?|new)\b[^.\n]{0,80}\b(?:files?|\.md|\.json|report|draft|memory|stubs?|artifacts?|descriptors?|module|component|test)\b/i,
  Edit: /\b(?:edits?|modif(?:y|ies)|patch(?:es)?|updates?|appl(?:y|ies)|fix(?:es)?|refactor|rewrite|amend|implement(?:s|ation)?|changes?)\b[^.\n]{0,80}\b(?:file|code|repo|line|section|\.md|source|descriptor|artifact|change)\b|\bimplement(?:s|ation)?\b/i,
  NotebookEdit: /notebook|\.ipynb/i,
  Agent: /\b(?:sub-?agents?|spawn|delegat|launch(?:es|ed)?|dispatch|isolated context|separate context|parallel (?:agents|workers)|fan[- ]out)\b/i,
  WebFetch: /\b(?:fetch(?:es|ed|ing)?|web ?pages?|https?:\/\/|urls?)\b/i,
  WebSearch: /\b(?:web ?search|search the web|search online)\b/i,
  AskUserQuestion: /\b(?:ask(?:s|ed)? (?:the )?(?:user|owner)|question|confirm(?:ation)? (?:from|with) the owner|owner (?:decides|picks|chooses)|wait for the owner)\b/i,
  Skill: /\bskill/i,
  Monitor: /\bmonitor|watch(?:es)? (?:the )?(?:log|output)/i,
  TodoWrite: /\btodo|checklist|task list/i,
  Workflow: /\bworkflow/i,
  SendMessage: /\bmessage/i,
  LSP: /\bLSP\b|language server/i,
};
// Prose evidence outside a negated sentence part ("never edits code" evidences nothing).
export function evidenceIn(text: string, tool: string): boolean {
  const re = TOOL_EVIDENCE[tool];
  if (!re) return false;
  for (const m of text.matchAll(new RegExp(re.source, re.flags + 'g'))) {
    const start = Math.max(text.lastIndexOf('.', m.index), text.lastIndexOf(';', m.index), text.lastIndexOf('—', m.index)) + 1;
    if (!/\b(?:no|not|never|without|cannot|\w+n't)\b/i.test(text.slice(start, m.index + m[0].length))) return true;
  }
  return false;
}
export const AMBIENT_TOOLS = new Set(['Read', 'Glob', 'Grep', 'Skill', 'AskUserQuestion', 'ToolSearch', 'TaskOutput', 'TaskStop', 'TodoWrite', 'ExitPlanMode', 'EnterPlanMode']);

// A tool named under a prohibition is a ban, not a use — it must not count as the body using
// the tool: right after the negation ("No `AskUserQuestion`", "without the `Agent` tool"), or as
// the object of a negated use verb within the same clause ("never call the `Agent` tool", "you
// do **not** need to invoke the skill through `Skill`"). A negation that governs something else
// ("when no doc exists, use `Skill`", "don't guess and ask via `AskUserQuestion`") is no ban.
const NEG = String.raw`\b(?:no|not|never|without|cannot|\w+n't)\b(?:\*\*)?`;
const BANNED_RIGHT_BEFORE = new RegExp(String.raw`${NEG}\s*(?:the\s+)?$`, 'i');
const BANNED_BY_VERB = new RegExp(String.raw`${NEG}\s+(?:(?:need|have|ought)\s+to\s+|ever\s+)?(?:use|call|invoke|run|ask|spawn|launch|delegate|touch|rely on|go through)\b[^.;:!?—–]{0,40}$`, 'i');
function negatedAt(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 120), index);
  return BANNED_RIGHT_BEFORE.test(before) || BANNED_BY_VERB.test(before);
}

// Tool mentions in a body: fully-qualified MCP names always; builtin names only when the
// text treats them as an identifier (backticks, `Tool(`, or "the Tool tool") — plain prose
// like "read the file" is not a Read reference, nor is a negated mention. `builtinAt` = the
// body index of the first such mention. `evidence` = prose evidence per TOOL_EVIDENCE.
export function bodyToolMentions(body: string, builtins: Iterable<string>): { mcp: Set<string>; builtin: Set<string>; builtinAt: Map<string, number>; evidence: Set<string> } {
  const mcp = new Set<string>(body.match(/mcp__[A-Za-z0-9_-]+?(?:__[A-Za-z0-9_.*-]+)?(?=[^A-Za-z0-9_.*-]|$)/g) ?? []);
  const builtin = new Set<string>();
  const builtinAt = new Map<string, number>();
  const evidence = new Set<string>();
  for (const t of builtins) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const m of body.matchAll(new RegExp(`\`${esc}(?:\\([^)]*\\))?\`|\\b${esc}\\(|\\b${esc} tool\\b|\\btool ${esc}\\b`, 'g'))) {
      if (negatedAt(body, m.index)) continue;
      builtin.add(t); builtinAt.set(t, m.index); break;
    }
    if (AMBIENT_TOOLS.has(t) || TOOL_EVIDENCE[t]?.test(body) || new RegExp(`\\b${esc}\\b`).test(body)) evidence.add(t);
  }
  return { mcp, builtin, builtinAt, evidence };
}
