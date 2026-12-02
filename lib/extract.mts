// The EXTRACTION MODEL: typed values read off the files a harness loads, each with its place
// (file, line) and who loads it. Rules with a passport (lib/facts.mts) read only these fields:
// never raw text, never a script's code. What a field holds is either structural (E1: a key, a
// value, a size, a parse error) or a literal link the file declares (E2: a script path a hook
// command names, resolved the way the loader resolves it).
//
// Files come from two places: the loading model (what Claude Code and Codex load) and the
// scanner's discovery (skills that nothing loads from here, so a pack author still sees facts
// about them, marked not loaded; SKILL.md is one format for every harness, an agent file is not). Workspace configuration (settings, hooks, MCP,
// manifests, instructions) is extracted only where an evaluated harness loads it.
import fs from 'node:fs/promises';
import path from 'node:path';
import { estimateTokens } from './cost.mts';
import { parseFrontmatter } from './frontmatter.mts';
import { ccManifestBadPaths, collapseDefaults, type LoadModel } from './loading.mts';
import { agentFromText, skillFromText } from './skill.mts';
import { parseToml, TomlError } from './toml.mts';
import { readText } from './util.mts';
import { hooksFrom, mcpFrom, stripJsonc } from './workspace.mts';

export interface XLoad { harness: string; when: string }

interface XBase { file: string; abs: string; loads: XLoad[] }
export interface XTool { raw: string; base: string; mcp: boolean }
export interface XFrontmatter { present: boolean; errors: { message: string; line: number | null }[]; duplicates: { key: string; line: number | null }[]; notYaml: { message: string; line: number }[];
  /** an unquoted `description` that YAML cuts at a comment: what is left of it (empty when it starts with `#`) */
  /** `ccWhole`: a `: ` comes before the `#`, so the line is not YAML and Claude Code reads it whole, comment included */
  commentCut: { line: number; kept: string; ccWhole: boolean } | null }
export interface XShell { cmd: string; line: number }
export interface XSkill extends XBase {
  name: string | null; description: string | null; descriptionLine: number | null; descriptionChars: number;
  listingChars: number;               // description + when_to_use: what the Claude Code listing shows
  bodyLines: number; frontmatter: XFrontmatter;
  allowedTools: XTool[] | null; allowedToolsLine: number | null;
  disableModelInvocation: boolean; userInvocable: boolean;
  shell: XShell[];                    // !`cmd` outside code fences: runs before the model reads the body
  hiddenCharLine: number | null;      // first invisible or bidi control character
}
export interface XAgent extends XBase {
  name: string | null; description: string | null; frontmatter: XFrontmatter;
  tools: XTool[] | null; toolsLine: number | null; hiddenCharLine: number | null;
  /** a tool-list key Claude Code does not read in a subagent (`allowedTools`, `allowed-tools`…) */
  unreadToolsKey: { key: string; line: number | null } | null;
}
export interface XCommand extends XBase { frontmatter: XFrontmatter; allowedTools: XTool[] | null; shell: XShell[]; hiddenCharLine: number | null }
export interface XInstructions extends XBase { bytes: number; tokens: number; imports: { ref: string; line: number; outside: boolean }[]; hiddenCharLine: number | null }
export interface XValue { value: string; line: number | null }
export interface XSettings extends XBase { defaultMode: XValue | null; allow: XValue[]; enableAllProjectMcpServers: number | null }
export interface XCodexConfig extends XBase { sandboxMode: XValue | null; approvalPolicy: XValue | null }
export interface XHook extends XBase { event: string; matcher: string | null; command: string | null; url: string | null; line: number | null; scripts: { ref: string; resolved: string | null }[] }
export interface XMcp extends XBase { name: string; transport: string; command: string | null; url: string | null; line: number | null }
export interface XManifestRef extends XBase { key: string; ref: string; line: number | null; resolved: string | null; /** Claude Code rejects the manifest: the path does not start with "./" */ rejected?: boolean }
export interface XParseError extends XBase { format: string; message: string; line: number | null }
export interface XModel {
  root: string; evaluated: string[];
  skills: XSkill[]; agents: XAgent[]; commands: XCommand[]; instructions: XInstructions[];
  settings: XSettings[]; codexConfigs: XCodexConfig[]; hooks: XHook[]; mcp: XMcp[];
  manifestRefs: XManifestRef[]; parseErrors: XParseError[];
  /** package names the repository publishes itself (package.json, pyproject.toml at the root or two levels down) */
  ownPackages: string[];
}
export type XField = Exclude<keyof XModel, 'root' | 'evaluated'>;

const lineOf = (text: string, index: number) => (index < 0 ? null : text.slice(0, index).split('\n').length);
const lineOfKey = (text: string, k: string) => lineOf(text, text.indexOf(`"${k}"`));
const lineOfValue = (text: string, v: string) => lineOf(text, text.indexOf(JSON.stringify(v).slice(1, -1)));
const obj = (v: unknown): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null);
// Characters that reorder or hide text: bidi overrides (U+202D/U+202E), isolates (U+2066–U+2069) and Unicode tags
// (U+E0000–U+E007F, invisible ASCII). Embeddings (U+202A–U+202C) and zero-width spaces show up in copied text and
// hide nothing (stage 2 M2c: 0 of 6 such findings were a problem), so they are not this fact.
const HIDDEN = /[\u202D\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/u;
// Hook events Codex dispatches (codex-cli 0.172.0 binary strings, 2026-11-26; not yet confirmed by a run).
const CODEX_HOOK_EVENTS = new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest',
  'PreCompact', 'PostCompact', 'SubagentStart', 'SubagentStop', 'Notification', 'Stop']);

// Claude Code reads a subagent's tool list from `tools` only and ignores a field it does not know
// (sub-agents docs, frontmatter reference). These spellings are tool lists written for skills or other tools.
const UNREAD_TOOL_KEYS = ['allowedTools', 'allowed-tools', 'allowed_tools', 'Tools', 'tool'];
const unreadToolsKey = (fm: { data: Record<string, unknown>; lines: Record<string, number> }) => {
  if ('tools' in fm.data) return null;
  const key = UNREAD_TOOL_KEYS.find((k) => k in fm.data);
  return key ? { key, line: fm.lines[key] ?? null } : null;
};
const hiddenLine = (text: string) => { const m = HIDDEN.exec(text); return m ? lineOf(text, m.index) : null; };
const SCRIPT_EXT = /\.(?:js|mjs|cjs|ts|mts|py|sh|bash|zsh|ps1|rb)$/i;

// Code fences blanked (same lines), so a command shown as an example is not taken for one that runs.
const blankFences = (t: string) => t.replace(/^([ \t]*)(```|~~~)[^\n]*\n[\s\S]*?(?:^[ \t]*\2[^\n]*$|(?![\s\S]))/gm, (m) => m.replace(/[^\n]/g, ' '));
// Claude Code runs !`cmd` at the start of a line or after whitespace, and a ```! block (A0 §2.3).
function shellOf(text: string): XShell[] {
  const out: XShell[] = [];
  const open = blankFences(text);
  for (const m of open.matchAll(/(?:^|(?<=\s))!`([^`\n]+)`/gm)) out.push({ cmd: m[1], line: lineOf(text, m.index)! });
  for (const m of text.matchAll(/^[ \t]*```!\s*\n([\s\S]*?)^[ \t]*```/gm)) out.push({ cmd: m[1].trim().split('\n')[0], line: lineOf(text, m.index)! });
  return out;
}
const tools = (refs: { raw: string; base: string; mcp: unknown }[] | null): XTool[] | null => refs ? refs.map((t) => ({ raw: t.raw, base: t.base, mcp: !!t.mcp })) : null;
// Two lines no YAML parser accepts and Claude Code does not recover from (checked with Claude Code
// 2.1.332, the subagent or skill loses its description): a line at column 0 that is not a key, a
// list item or a comment (an `<example>` block written flush left), and a `: ` in a line that
// continues an unquoted value (`user: "…"` inside an indented example). A single-line unquoted
// value with `: ` is accepted: Claude Code reads it as text.
const FM_KEY = /^([A-Za-z0-9_.\-/]+|"[^"]+"|'[^']+'):(?:\s|$)/;
function notYamlOf(text: string): { message: string; line: number }[] {
  const raw = text.split(/\r?\n/);
  if (raw[0] !== '---') return [];
  const out: { message: string; line: number }[] = [];
  let plain = false;         // the current top-level value is unquoted text that may continue below
  let open: string | null = null;   // a quoted value not closed on its line: its continuation is not checked
  let block = false;         // a `|` or `>` block: its lines are text
  for (let i = 1; i < raw.length && raw[i] !== '---' && raw[i] !== '...'; i++) {
    const l = raw[i];
    if (!l.trim() || /^\s*#/.test(l)) continue;
    const flush = !/^\s/.test(l);
    if (open) { if (flush && !l.includes(open)) continue; if (l.includes(open)) { open = null; continue; } continue; }
    if (flush) {
      const m = FM_KEY.exec(l);
      if (m) {
        const v = l.slice(m[0].length).trim();
        block = /^[>|][+-]?\d?\s*(#.*)?$/.test(v);
        const q = /^["']/.exec(v)?.[0] ?? null;
        open = q && !(v.length > 1 && v.endsWith(q)) ? q : null;
        plain = !!v && !block && !q && !/^[[{&*!]/.test(v);
        continue;
      }
      if (l.startsWith('- ')) { plain = false; block = false; continue; }
      out.push({ line: i + 1, message: `line ${i + 1} (\`${l.trim().slice(0, 40)}\`) is not a key: written flush left, it ends the frontmatter's YAML` });
      plain = false; block = false;
      continue;
    }
    if (block) continue;
    if (plain && (/:\s/.test(l) || /:\s*$/.test(l))) {
      out.push({ line: i + 1, message: `line ${i + 1} continues an unquoted value and has ": " in it (\`${l.trim().slice(0, 40)}\`), which YAML does not allow there` });
      plain = false;
    }
  }
  return out;
}

// An unquoted `description` is cut where YAML starts a comment: at ` #`, or entirely when the value
// starts with `#` (checked with Claude Code 2.1.332 and Codex 0.172.0: both read only the text before
// it; with nothing left, the description is missing). One exception (CAND2, 2026-12-02): when a `: ` comes
// before the `#`, the line is not YAML and Claude Code reads it whole as text; Codex still cuts it.
function commentCutOf(text: string): { line: number; kept: string; ccWhole: boolean } | null {
  const raw = text.split(/\r?\n/);
  if (raw[0] !== '---') return null;
  for (let i = 1; i < raw.length && raw[i] !== '---' && raw[i] !== '...'; i++) {
    const m = /^description:(?:\s+(.*))?$/.exec(raw[i]);
    if (!m) continue;
    const v = (m[1] ?? '').trim();
    if (!v || /^["'>|[{&*!]/.test(v)) return null;
    if (v.startsWith('#')) return { line: i + 1, kept: '', ccWhole: false };
    const parts = [v];
    for (let j = i; j < raw.length && raw[j] !== '---' && raw[j] !== '...'; j++) {
      if (j > i) { if (!/^\s+\S/.test(raw[j]) || /^\s*#/.test(raw[j])) break; parts.push(raw[j].trim()); }
      const at = parts[parts.length - 1].search(/\s#/);
      if (at >= 0) { parts[parts.length - 1] = parts[parts.length - 1].slice(0, at); const kept = parts.join(' ').trim(); return { line: j + 1, kept, ccWhole: /:\s/.test(kept) }; }
    }
    return null;
  }
  return null;
}

function frontmatterOf(text: string, file: string): XFrontmatter {
  const fm = parseFrontmatter(text, file);
  const present = !fm.diagnostics.some((x) => x.code === 'no-frontmatter');
  return {
    present,
    // SAUT parses a subset of YAML: only an unclosed block is certain; other parse errors may be valid YAML
    errors: fm.diagnostics.filter((x) => x.code === 'frontmatter-syntax' && /^unterminated frontmatter/.test(x.message)).map((x) => ({ message: x.message, line: x.line ?? null })),
    duplicates: fm.diagnostics.filter((x) => x.code === 'duplicate-key').map((x) => ({ key: /"([^"]+)"/.exec(x.message)?.[1] ?? '', line: x.line ?? null })),
    notYaml: present ? notYamlOf(text) : [],
    commentCut: present ? commentCutOf(text) : null,
  };
}

export interface ExtractInput {
  root: string;                        // real path of the scanned directory
  model: LoadModel;
  evaluated: string[];
  discovered: { rel: string; kind: string }[];   // the scanner's files: skill, agent, command, …
}

export async function extract(inp: ExtractInput): Promise<XModel> {
  const x: XModel = { root: inp.root, evaluated: inp.evaluated, skills: [], agents: [], commands: [], instructions: [], settings: [], codexConfigs: [], hooks: [], mcp: [], manifestRefs: [], parseErrors: [], ownPackages: [] };
  const loadsOf = new Map<string, XLoad[]>();
  const pluginOf = new Map<string, string>();      // a hooks file's plugin root, from the loading model
  const kindsOf = new Map<string, Set<string>>();
  for (const e of inp.model.entries) {
    const ls = e.loads.filter((l) => inp.evaluated.includes(l.harness) && l.when !== 'support');
    if (!ls.length) continue;
    loadsOf.set(e.file, ls.map((l) => ({ harness: l.harness, when: l.when })));
    const pl = ls.find((l) => l.plugin !== undefined)?.plugin;
    if (pl !== undefined) pluginOf.set(e.file, pl);
    kindsOf.set(e.file, new Set(ls.map((l) => l.kind)));
  }
  for (const d of inp.discovered) if (!kindsOf.has(d.rel)) kindsOf.set(d.rel, new Set([d.kind]));

  const abs = (rel: string) => path.join(inp.root, rel);
  const exists = async (rel: string) => { try { return (await fs.stat(abs(rel))).isFile(); } catch { return false; } };
  const inside = (rel: string) => rel !== '..' && !rel.startsWith('../') && !path.posix.isAbsolute(rel);
  const join = (...p: string[]) => path.posix.normalize(p.filter(Boolean).join('/')).replace(/^\.\//, '');
  const base = (rel: string): XBase => ({ file: rel, abs: abs(rel), loads: loadsOf.get(rel) ?? [] });
  const parseFail = (rel: string, format: string, e: unknown) => x.parseErrors.push({ ...base(rel), format, message: (e as Error).message, line: e instanceof TomlError ? e.line : null });

  // the directory a plugin's ${CLAUDE_PLUGIN_ROOT} stands for: the closest folder with a manifest
  const pluginRootOf = async (rel: string) => {
    for (let d = path.posix.dirname(rel); ; d = path.posix.dirname(d)) {
      const dir = d === '.' ? '' : d;
      for (const m of ['.claude-plugin/plugin.json', '.codex-plugin/plugin.json', '.cursor-plugin/plugin.json', '.claude-plugin/marketplace.json'])
        if (await exists(join(dir, m))) return dir;
      if (!dir) return path.posix.basename(path.posix.dirname(rel)) === 'hooks' ? path.posix.dirname(path.posix.dirname(rel)).replace(/^\.$/, '') : path.posix.dirname(rel).replace(/^\.$/, '');
    }
  };
  // E2: script paths a hook command declares literally. A known placeholder anchors the path; a
  // relative path needs a folder part; a path built from another variable is not declared.
  const scriptsOf = async (cmd: string, vars: Record<string, string>, bases: string[]) => {
    const out: { ref: string; resolved: string | null }[] = [];
    const raw = collapseDefaults(cmd).replace(/(["'])(\$\{?\w+\}?)\1(?=\/)/g, '$2');
    for (const tok0 of raw.split(/[\s"'`;|&()<>=,]+/)) {
      if (!tok0 || tok0.length > 300 || !SCRIPT_EXT.test(tok0) || tok0.includes('node_modules')) continue;
      let cands: string[] | null = null;
      for (const [name, dir] of Object.entries(vars)) {
        const m = new RegExp(`^\\$\\{?${name}\\}?/(.+)$`).exec(tok0);
        if (m) { cands = [join(dir, m[1])]; break; }
      }
      if (!cands) {
        if (/\$|^~|^\//.test(tok0) || !tok0.replace(/^\.\//, '').includes('/')) continue;
        cands = bases.map((b) => join(b, tok0.replace(/^\.\//, '')));
      }
      cands = cands.filter(inside);
      if (!cands.length) continue;
      let found: string | null = null;
      for (const c of cands) if (await exists(c)) { found = c; break; }
      if (!out.some((o) => o.ref === tok0)) out.push({ ref: tok0, resolved: found });
    }
    return out;
  };
  const addHooks = async (rel: string, cfg: Record<string, any>, text: string, isHookFile: boolean, vars: Record<string, string>, bases: string[]) => {
    for (const h of hooksFrom(cfg, text, isHookFile)) {
      const b = base(rel);
      // Codex runs a hook only under an event it knows; a file written for Cursor (camelCase events) loads but never fires
      const loads = b.loads.filter((l) => l.harness !== 'codex' || CODEX_HOOK_EVENTS.has(h.event));
      if (b.loads.length && !loads.length) continue;
      x.hooks.push({ ...b, loads, event: h.event, matcher: h.matcher, command: h.command, url: h.url, line: h.line, scripts: h.command ? await scriptsOf(h.command, vars, bases) : [] });
    }
  };
  const addMcp = (rel: string, cfg: Record<string, any>, text: string, lines?: Map<string, number>) => {
    for (const m of mcpFrom(cfg, text, lines)) x.mcp.push({ ...base(rel), name: m.name, transport: m.transport, command: m.command, url: m.url, line: m.line });
  };
  const json = async (rel: string, text: string): Promise<Record<string, any> | null> => {
    try { return obj(JSON.parse(text)); } catch {
      try { return obj(JSON.parse(stripJsonc(text))); } catch (e) { parseFail(rel, 'json', e); return null; }
    }
  };

  for (const [rel, kinds] of [...kindsOf].sort((a, b) => a[0].localeCompare(b[0]))) {
    const loaded = loadsOf.has(rel);
    let text: string;
    try { text = await readText(abs(rel), 2 * 1024 * 1024); } catch { continue; }
    const name = path.posix.basename(rel);
    // nothing loads it, it has no frontmatter and sits in no skills folder: a program's resource named SKILL.md
    if (name === 'SKILL.md' && !loaded && !text.startsWith('---') && !rel.split('/').includes('skills')) continue;

    // a SKILL.md the scanner set aside (a symlink checked out as text, a program resource) is not a skill
    if (name === 'SKILL.md' && !inp.discovered.some((d) => d.rel === rel && d.kind === 'skill')) continue;
    if (kinds.has('skill') && name === 'SKILL.md') {
      const a = skillFromText(abs(rel), text);
      const wtu = typeof a.fm.data.when_to_use === 'string' ? a.fm.data.when_to_use : '';
      x.skills.push({
        ...base(rel), name: a.fm.data.name ? a.name : null, description: a.description || null, descriptionLine: a.fm.lines.description ?? null,
        descriptionChars: a.description.length, listingChars: a.description.length + wtu.length,
        bodyLines: text.split('\n').length - (a.fm.bodyOffset - 1), frontmatter: frontmatterOf(text, abs(rel)),
        allowedTools: tools(a.allowedTools), allowedToolsLine: a.fm.lines['allowed-tools'] ?? null,
        disableModelInvocation: !a.modelInvocable, userInvocable: a.userInvocable,
        shell: shellOf(text.split('\n').slice(a.fm.bodyOffset - 1).join('\n')).map((s) => ({ ...s, line: s.line + a.fm.bodyOffset - 1 })),
        hiddenCharLine: hiddenLine(text),
      });
      continue;
    }
    // an agent or a command nothing loads may be written for another harness: its format is unknown
    if ((kinds.has('agent') || kinds.has('command')) && !loaded) continue;
    if (kinds.has('agent') && /\.md$/i.test(rel)) {
      const a = agentFromText(abs(rel), text);
      x.agents.push({ ...base(rel), name: a.fm.data.name ? a.name : null, description: a.description || null, frontmatter: frontmatterOf(text, abs(rel)), tools: tools(a.tools), toolsLine: a.fm.lines.tools ?? null, hiddenCharLine: hiddenLine(text), unreadToolsKey: unreadToolsKey(a.fm) });
      continue;
    }
    if (kinds.has('command') && /\.md$/i.test(rel)) {
      const fm = text.startsWith('---') ? parseFrontmatter(text, abs(rel)) : null;
      const at = fm?.data['allowed-tools'];
      const { toolList } = await import('./skill.mts');
      x.commands.push({ ...base(rel), frontmatter: fm ? frontmatterOf(text, abs(rel)) : { present: false, errors: [], duplicates: [], notYaml: [], commentCut: null }, allowedTools: tools(toolList(at)), shell: shellOf(fm ? text.split('\n').slice(fm.bodyOffset - 1).join('\n') : text).map((s) => ({ ...s, line: s.line + (fm ? fm.bodyOffset - 1 : 0) })), hiddenCharLine: hiddenLine(text) });
      continue;
    }
    if (!loaded) continue;                 // configuration nothing loads from here: listed, not extracted

    if (kinds.has('instructions')) {
      const imports: XInstructions['imports'] = [];
      const prose = blankFences(text).replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
      for (const m of prose.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
        const ref = m[1].replace(/[.,;:)]+$/, '');
        if (!/[\/.]/.test(ref)) continue;
        const outside = /^(?:~|\/)/.test(ref) || !inside(join(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel), ref));
        imports.push({ ref, line: lineOf(text, m.index + m[0].indexOf('@'))!, outside });
      }
      x.instructions.push({ ...base(rel), bytes: Buffer.byteLength(text), tokens: estimateTokens(text), imports, hiddenCharLine: hiddenLine(text) });
      continue;
    }
    if (kinds.has('settings') && /(?:^|\/)\.claude\/settings(?:\.local)?\.json$/.test(rel)) {
      const cfg = await json(rel, text);
      if (!cfg) continue;
      const perms = obj(cfg.permissions);
      const allow = (Array.isArray(perms?.allow) ? perms!.allow : []).filter((r: unknown): r is string => typeof r === 'string');
      x.settings.push({
        ...base(rel),
        defaultMode: typeof perms?.defaultMode === 'string' ? { value: perms.defaultMode, line: lineOfKey(text, 'defaultMode') } : null,
        allow: allow.map((r: string) => ({ value: r, line: lineOfValue(text, r) })),
        enableAllProjectMcpServers: cfg.enableAllProjectMcpServers === true ? lineOfKey(text, 'enableAllProjectMcpServers') : null,
      });
      await addHooks(rel, cfg, text, false, { CLAUDE_PROJECT_DIR: '' }, ['']);
      continue;
    }
    if (kinds.has('settings') && rel === '.codex/config.toml') {
      let d: { data: Record<string, any>; lines: Map<string, number> };
      try { d = parseToml(text) as any; } catch (e) { parseFail(rel, 'toml', e); continue; }
      const v = (k: string): XValue | null => typeof d.data[k] === 'string' ? { value: d.data[k], line: d.lines.get(k) ?? null } : null;
      x.codexConfigs.push({ ...base(rel), sandboxMode: v('sandbox_mode'), approvalPolicy: v('approval_policy') });
      await addHooks(rel, d.data, text, false, {}, ['', '.codex']);
      addMcp(rel, d.data, text, d.lines);
      continue;
    }
    if (kinds.has('hooks')) {
      const cfg = await json(rel, text);
      if (!cfg) continue;
      const root = rel.startsWith('.codex/') ? '' : pluginOf.get(rel) ?? await pluginRootOf(rel);
      await addHooks(rel, cfg, text, true, { CLAUDE_PLUGIN_ROOT: root, PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: '' }, [root, path.posix.dirname(rel).replace(/^\.$/, '')]);
      continue;
    }
    if (kinds.has('mcp')) {
      const cfg = await json(rel, text);
      if (cfg) addMcp(rel, cfg, text);
      continue;
    }
    if (kinds.has('manifest')) {
      const cfg = await json(rel, text);
      if (!cfg) continue;
      const root = path.posix.dirname(path.posix.dirname(rel)).replace(/^\.$/, '');
      // a manifest Claude Code rejects: its paths are reported once, as the reason, not also as missing files
      const bad = rel.endsWith('.claude-plugin/plugin.json') ? ccManifestBadPaths(cfg) : [];
      for (const b of bad) x.manifestRefs.push({ ...base(rel), key: b.key, ref: b.ref, line: lineOfValue(text, b.ref), resolved: null, rejected: true });
      if (bad.length) continue;
      for (const key of ['hooks', 'mcpServers']) for (const ref of (Array.isArray(cfg[key]) ? cfg[key] : [cfg[key]]).filter((r: unknown): r is string => typeof r === 'string')) {
        const p = join(root, ref.replace(/^\$\{?CLAUDE_PLUGIN_ROOT\}?\//, ''));
        x.manifestRefs.push({ ...base(rel), key, ref, line: lineOfValue(text, ref), resolved: inside(p) && await exists(p) ? p : null });
      }
      continue;
    }
  }
  x.ownPackages = await ownPackagesOf(inp.root);
  return x;
}

// The names a repository publishes: a runner that starts the repository's own package is the author's release, not
// someone else's code (stage 2 M2b U33, M2c V044, M2d W064 three levels down). Any depth up to 6; node_modules,
// dot folders and vendored trees skipped; at most 20,000 directory entries read.
async function ownPackagesOf(root: string): Promise<string[]> {
  const names = new Set<string>();
  let budget = 20000;
  const visit = async (dir: string, depth: number) => {
    if (budget <= 0) return;
    let entries: import('node:fs').Dirent[];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    budget -= entries.length;
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name === 'package.json') {
        try { const n = JSON.parse((await fs.readFile(p, 'utf8')).replace(/^﻿/, '')).name; if (typeof n === 'string' && n) names.add(n); } catch { /* not JSON */ }
      } else if (e.isFile() && e.name === 'pyproject.toml') {
        const m = /^\[(?:project|tool\.poetry)\][^[]*?^name\s*=\s*["']([^"']+)["']/ms.exec(await fs.readFile(p, 'utf8').catch(() => ''));
        if (m) names.add(m[1]);
      } else if (e.isDirectory() && depth < 6 && !['node_modules', 'vendor', 'dist', 'build', 'target'].includes(e.name) && !e.name.startsWith('.')) await visit(p, depth + 1);
    }
  };
  await visit(root, 0);
  return [...names];
}
