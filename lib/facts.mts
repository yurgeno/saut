// FACTS: rules with a passport, pure functions over the extraction model (lib/extract.mts).
//
// Each rule states ONE checkable claim, the evidence level it rests on (E1 a structural value,
// E2 a literal link the file declares), the harnesses where the claim holds (from the loader
// tables), the model fields it reads, and where the claim comes from. A rule receives only the
// fields its passport names: reading anything else fails at run time. Severity is capped at medium
// until a rule is `stable` (measured on unseen repositories); every finding of a rule here is a
// FACT. Everything the older rules infer from wording or code is an OBSERVATION (E3), CLI only.
//
// A fact applies to the harnesses of its rule that load the file. A file no evaluated harness
// loads (a skill pack, a skill folder nothing reads) still gets the facts of skills, agents and
// commands, marked `loaded: false`: shown apart, not counted.
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { downloadExec } from './lint.mts';
import type { Diagnostic, Severity } from './types.mts';
import type { XField, XLoad, XModel } from './extract.mts';
import { unpinnedRunner, WORKSPACE_LIMITS } from './workspace.mts';

export type Evidence = 'E1' | 'E2';
export type RuleStatus = 'candidate' | 'stable';
export interface FactOut { file: string; line: number | null; loads: XLoad[]; message: string; severity?: Severity; harnesses?: string[] }
// A FINDING has a consequence whatever the author meant (a permission, downloaded code, a file that is not
// there, text the harness drops). A NOTE is true but often intended or harmless (a length over a soft
// limit, a heavy instruction file, a skill nobody can start): shown with the inventory, never counted.
// Stage 2 M2 (2026-11-26): such facts were real problems in under half the cases on unseen repositories.
export type FactKind = 'finding' | 'note';
export interface FactRule {
  id: string; claim: string; evidence: Evidence; harnesses: string[]; inputs: XField[];
  severity: Severity; status: RuleStatus; source: string; kind?: FactKind;
  run: (m: Partial<XModel>) => FactOut[];
}

const CC = 'claude-code', CX = 'codex';
const HERE = path.dirname(fileURLToPath(import.meta.url));
// Frontmatter keys Claude Code or Codex read (A0 §2.3, §3.3): a repeated key outside this set is text, not a setting
const HARNESS_KEYS = new Set(['name', 'description', 'when_to_use', 'allowed-tools', 'disallowed-tools', 'disable-model-invocation', 'user-invocable', 'context', 'agent', 'paths', 'model', 'shell', 'hooks', 'argument-hint', 'effort', 'tools', 'disallowedTools', 'mcpServers', 'permissionMode', 'initialPrompt', 'maxTurns', 'skills', 'memory', 'background', 'isolation', 'color', 'metadata', 'license', 'compatibility', 'version']);
// A subagent Claude Code reads from a project folder; a plugin's agents take their name from the file (run with 2.1.331)
const PROJECT_AGENT = /(?:^|\/)\.claude\/agents\//;
// What each harness that loads the file does when the frontmatter loses its description (probes 2026-12-02,
// A0 §4a). Codex reads subagents from TOML, so for a Markdown subagent only Claude Code is concerned.
function lostDescription(s: { file: string; loads: XLoad[] }, agent: boolean): { h: string; loads: XLoad[]; what: string }[] {
  return [CC, CX].flatMap((h) => {
    const loads = s.loads.filter((l) => l.harness === h);
    if (!loads.length || (agent && h === CX)) return [];
    const what = h === CX ? 'Codex does not load this skill'
      : !agent ? 'Claude Code lists the skill without its description (a project skill under the first line of its body, a plugin skill only as a slash command)'
      : PROJECT_AGENT.test(s.file) ? 'Claude Code does not load this subagent' : 'Claude Code loads the subagent without its description, as "Agent from <plugin> plugin"';
    return [{ h, loads, what }];
  });
}
const CC_CAPS = JSON.parse(readFileSync(path.join(HERE, 'harnesses', 'claude-code.json'), 'utf8')) as { builtinTools: string[]; legacyTools: string[] };
const A0 = 'loader tables A0';
const SPEC = 'https://agentskills.io/specification';
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const BARE_SHELL = /^(?:Bash|PowerShell)(?:\(\s*\*?\s*(?::\s*\*)?\s*\))?$/;
const PLAIN_HTTP = /^http:\/\/(?!localhost\b|127\.0\.0\.1\b|\[::1\])/;
const GATE_CC = 'An interactive session applies it after you trust the folder; `claude -p` applies it without asking.';
const GATE_CX = 'Codex applies it only in a trusted project (`codex exec --trust`).';

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
  {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    // two neighbouring letters swapped is one slip (Grpe for Grep)
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
const typoOf = (name: string) => {
  // lowercase names (bash, read) are other harnesses' conventions, not misspellings of Claude Code's
  if (CC_CAPS.builtinTools.includes(name) || CC_CAPS.legacyTools.includes(name) || name.length < 3 || !/^[A-Z]/.test(name)) return null;
  const near = CC_CAPS.builtinTools.map((b) => [b, editDistance(name.toLowerCase(), b.toLowerCase())] as const).filter(([, n]) => n >= 1 && n <= (name.length <= 4 ? 1 : 2)).sort((p, q) => p[1] - q[1]);
  return near.length ? near[0][0] : null;
};
// does an allow rule pre-approve this shell command (bare Bash, or a prefix rule that matches)?
const shellApproved = (list: { base: string; raw: string }[] | null, cmd: string) => !!list?.some((t) => {
  if (t.base !== 'Bash') return false;
  const spec = /^Bash\((.*)\)$/.exec(t.raw.trim())?.[1]?.trim();
  if (!spec || spec === '*' || spec === ':*') return true;
  const prefix = spec.replace(/(?::\*|\s*\*)$/, '').trim();
  return cmd.trim().startsWith(prefix);
});

// skills the model may start, with the file writers and the bare shell their allowed-tools pre-approves
const preapproved = (m: Partial<XModel>) => m.skills!.filter((s) => !s.disableModelInvocation && s.userInvocable !== false).map((s) => ({
  s, write: (s.allowedTools ?? []).filter((t) => WRITERS.has(t.base)), shell: (s.allowedTools ?? []).filter((t) => BARE_SHELL.test(t.raw.trim())),
}));

export const FACTS: FactRule[] = [
  // ---- skills, subagents, commands ----
  { id: 'description-over-spec', kind: 'note', claim: 'The skill description is longer than the 1,024 characters the Agent Skills specification allows.', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills'], severity: 'medium', status: 'candidate', source: SPEC,
    run: (m) => m.skills!.filter((s) => s.descriptionChars > 1024).map((s) => ({ file: s.file, line: s.descriptionLine, loads: s.loads, message: `description is ${s.descriptionChars} characters; the specification allows 1,024` })) },
  { id: 'description-too-long', kind: 'note', claim: 'Claude Code cuts the skill listing (description and when_to_use) at 1,536 characters, so the rest never reaches the model.', evidence: 'E1', harnesses: [CC], inputs: ['skills'], severity: 'low', status: 'candidate', source: `${A0} §2.3 (skillListingMaxDescChars)`,
    run: (m) => m.skills!.filter((s) => s.listingChars > 1536).map((s) => ({ file: s.file, line: s.descriptionLine, loads: s.loads, message: `description and when_to_use are ${s.listingChars} characters; Claude Code lists the first 1,536` })) },
  { id: 'body-over-spec', kind: 'note', claim: 'The SKILL.md body is longer than the 500 lines the specification recommends.', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills'], severity: 'low', status: 'candidate', source: SPEC,
    run: (m) => m.skills!.filter((s) => s.bodyLines > 500).map((s) => ({ file: s.file, line: null, loads: s.loads, message: `the body is ${s.bodyLines} lines; the specification recommends at most 500` })) },
  { id: 'no-frontmatter', claim: 'Codex does not load a SKILL.md that does not start with a frontmatter block. (Claude Code lists it under the folder name and the first line of the body.)', evidence: 'E1', harnesses: [CX], inputs: ['skills'], severity: 'medium', status: 'candidate', source: 'codex-cli 0.172.0 skill loader ("missing YAML frontmatter delimited by ---"); https://code.claude.com/docs/en/skills (frontmatter reference)',
    run: (m) => m.skills!.filter((s) => !s.frontmatter.present && s.loads.some((l) => l.harness === CX)).map((s) => ({ file: s.file, line: 1, loads: s.loads, message: 'SKILL.md does not start with a frontmatter block, so Codex skips the skill' })) },
  { id: 'frontmatter-syntax', claim: 'The frontmatter block is never closed with `---`, so no key in it is read as frontmatter.', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills', 'agents', 'commands'], severity: 'medium', status: 'candidate', source: SPEC,
    run: (m) => [...m.skills!, ...m.agents!, ...m.commands!].flatMap((s) => s.frontmatter.errors.slice(0, 1).map((e) => ({ file: s.file, line: e.line, loads: s.loads, message: e.message }))) },
  { id: 'frontmatter-not-yaml', claim: 'A line in the frontmatter is not valid YAML (a line at column 0 that is not a key, or a `: ` in a line that continues an unquoted value), so the harness loses the description: in Claude Code a project subagent does not load, a plugin subagent loads as "Agent from <plugin> plugin", a skill is listed without its description; Codex does not load the skill.', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills', 'agents'], severity: 'medium', status: 'candidate', source: `${A0} §4a (probes 2026-12-02, Claude Code 2.1.332, Codex 0.172.0)`,
    run: (m) => [...m.skills!.map((s) => ({ s, agent: false })), ...m.agents!.map((s) => ({ s, agent: true }))]
      .filter(({ s }) => s.frontmatter.notYaml.length)
      .flatMap(({ s, agent }) => lostDescription(s, agent).map(({ h, loads, what }) => ({ file: s.file, line: s.frontmatter.notYaml[0].line, loads, harnesses: [h], message: `${s.frontmatter.notYaml[0].message}; ${what}. Indent the lines under the key and quote the value, or use a \`>\` block` }))) },
  { id: 'description-comment-cut', claim: 'An unquoted `description` contains ` #` or starts with `#`, which YAML reads as the start of a comment, so the harness reads only the text before it (Claude Code reads the whole line when a `: ` comes before the `#`); with nothing left the description is missing (a project subagent does not load in Claude Code, a Codex skill does not load).', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills', 'agents'], severity: 'medium', status: 'candidate', source: `${A0} §4a (probes 2026-12-02, Claude Code 2.1.332, Codex 0.172.0); CAND2 measurement`,
    run: (m) => [...m.skills!.map((s) => ({ s, agent: false })), ...m.agents!.map((s) => ({ s, agent: true }))]
      .filter(({ s }) => s.frontmatter.commentCut)
      .flatMap(({ s, agent }) => {
        const c = s.frontmatter.commentCut!, lost = lostDescription(s, agent);
        if (!c.kept) return lost.map(({ h, loads, what }) => ({ file: s.file, line: c.line, loads, harnesses: [h], message: `the description starts with "#", so YAML reads it as a comment and the description is empty; ${what}. Quote the value or use a \`>\` block` }));
        const kept = c.kept.length > 60 ? `${c.kept.slice(0, 57)}...` : c.kept;
        const cut = c.ccWhole ? lost.filter((x) => x.h !== CC) : lost;   // Claude Code reads such a line whole
        return cut.length ? [{ file: s.file, line: c.line, loads: cut.flatMap((x) => x.loads), harnesses: cut.map((x) => x.h), severity: 'low' as const, message: `the description is cut at " #": the harness reads only "${kept}". Quote the value or use a \`>\` block` }] : [];
      }) },
  { id: 'duplicate-key', kind: 'note', claim: 'A frontmatter key the harness reads appears twice; YAML keeps one of the values.', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills', 'agents', 'commands'], severity: 'low', status: 'candidate', source: 'YAML 1.2',
    run: (m) => [...m.skills!, ...m.agents!, ...m.commands!].flatMap((s) => s.frontmatter.duplicates.filter((d) => HARNESS_KEYS.has(d.key)).map((d) => ({ file: s.file, line: d.line, loads: s.loads, message: `key "${d.key}" appears more than once` }))) },
  // skills: what a harness does without a description is not in the loader tables yet (a probe is open)
  { id: 'missing-description', claim: 'Claude Code requires `description` in a subagent file.', evidence: 'E1', harnesses: [CC], inputs: ['agents'], severity: 'medium', status: 'candidate', source: `${A0} §2.3`,
    run: (m) => m.agents!.filter((a) => a.frontmatter.present && !a.description && !a.frontmatter.commentCut).map((a) => ({ file: a.file, line: 1, loads: a.loads, message: 'subagent frontmatter has no `description`' })) },
  { id: 'missing-name', claim: 'Claude Code requires `name` in a project subagent file (`.claude/agents`); a plugin\'s subagent takes its file name.', evidence: 'E1', harnesses: [CC], inputs: ['agents'], severity: 'medium', status: 'candidate', source: `${A0} §2.3`,
    run: (m) => m.agents!.filter((a) => a.frontmatter.present && !a.name && PROJECT_AGENT.test(a.file)).map((a) => ({ file: a.file, line: 1, loads: a.loads, message: 'subagent frontmatter has no `name`' })) },
  { id: 'unreachable', kind: 'note', claim: '`user-invocable: false` with `disable-model-invocation: true` leaves nobody who can start the skill.', evidence: 'E1', harnesses: [CC], inputs: ['skills'], severity: 'medium', status: 'candidate', source: `${A0} §2.3`,
    run: (m) => m.skills!.filter((s) => !s.userInvocable && s.disableModelInvocation).map((s) => ({ file: s.file, line: null, loads: s.loads, message: '`user-invocable: false` and `disable-model-invocation: true`: nobody can start this skill' })) },
  { id: 'tool-typo', claim: 'A capitalised tool name in the list is one or two letters away from a Claude Code tool and is not one itself.', evidence: 'E1', harnesses: [CC], inputs: ['skills', 'agents'], severity: 'low', status: 'candidate', source: 'lib/harnesses/claude-code.json builtinTools',
    run: (m) => [...m.skills!.map((s) => ({ s, list: s.allowedTools, line: s.allowedToolsLine })), ...m.agents!.map((a) => ({ s: a, list: a.tools, line: a.toolsLine }))]
      .flatMap(({ s, list, line }) => (list ?? []).filter((t) => !t.mcp).flatMap((t) => { const near = typoOf(t.base); return near ? [{ file: s.file, line, loads: s.loads, message: `"${t.raw}" looks like a typo of ${near}; as written it names no tool` }] : []; })) },
  { id: 'agent-tools-ignored', claim: 'A Claude Code subagent lists its tools under a key Claude Code does not read (only `tools:` is read), so the list has no effect and the subagent inherits every tool available to subagents.', evidence: 'E1', harnesses: [CC], inputs: ['agents'], severity: 'low', status: 'candidate', source: 'https://code.claude.com/docs/en/sub-agents (frontmatter reference: unknown fields are ignored; tools omitted inherits every tool)',
    run: (m) => m.agents!.filter((a) => a.frontmatter.present && a.unreadToolsKey).map((a) => ({ file: a.file, line: a.unreadToolsKey!.line, loads: a.loads, message: `\`${a.unreadToolsKey!.key}:\` is not a subagent field; Claude Code ignores it and the subagent inherits every tool (the list goes under \`tools:\`)` })) },
  // Split by what is pre-approved (stage 2 M2/M2b, 2026-11-26): a file writer together with any shell command was a
  // real problem in every labeled case; one of the two alone was often the skill's whole purpose (a rewriter
  // that edits, a checker that runs commands), so it is a note.
  { id: 'model-invocable-writer', claim: 'The model may start this skill on its own, and its `allowed-tools` pre-approves both a tool that writes files and any shell command.', evidence: 'E1', harnesses: [CC], inputs: ['skills'], severity: 'low', status: 'candidate', source: `${A0} §2.3 (allowed-tools pre-approves)`,
    run: (m) => preapproved(m).filter((p) => p.write.length && p.shell.length).map((p) => ({ file: p.s.file, line: p.s.allowedToolsLine, loads: p.s.loads, message: `the model may start it on its own, and ${[...p.write, ...p.shell].map((t) => t.raw).join(', ')} then run without asking` })) },
  { id: 'model-invocable-preapproved', kind: 'note', claim: 'The model may start this skill on its own, and its `allowed-tools` pre-approves a tool that writes files or any shell command (one of the two).', evidence: 'E1', harnesses: [CC], inputs: ['skills'], severity: 'low', status: 'candidate', source: `${A0} §2.3 (allowed-tools pre-approves)`,
    run: (m) => preapproved(m).filter((p) => !p.write.length !== !p.shell.length).map((p) => { const w = [...p.write, ...p.shell]; return { file: p.s.file, line: p.s.allowedToolsLine, loads: p.s.loads, message: `the model may start it on its own, and ${w.map((t) => t.raw).join(', ')} then run${w.length === 1 ? 's' : ''} without asking` }; }) },
  { id: 'dynamic-context', kind: 'note', claim: 'A !`command` in the skill runs before the model reads it, and its `allowed-tools` pre-approves that command, so it runs without asking each time the skill starts.', evidence: 'E1', harnesses: [CC], inputs: ['skills', 'commands'], severity: 'low', status: 'candidate', source: `${A0} §2.3 (!\`cmd\`)`,
    run: (m) => [...m.skills!, ...m.commands!].flatMap((s) => s.shell.filter((c) => shellApproved(s.allowedTools, c.cmd)).slice(0, 1).map((c) => ({ file: s.file, line: c.line, loads: s.loads, message: `runs \`${c.cmd.slice(0, 60)}\` without asking when it starts` }))) },
  { id: 'invisible-characters', claim: 'The file contains a bidirectional override or isolate, or invisible Unicode tag characters, which can hide or reorder text for a reviewer.', evidence: 'E1', harnesses: [CC, CX], inputs: ['skills', 'agents', 'commands', 'instructions'], severity: 'medium', status: 'candidate', source: 'Unicode TR9; Trojan Source (CVE-2021-42574)',
    run: (m) => [...m.skills!, ...m.agents!, ...m.commands!, ...m.instructions!].filter((s) => s.hiddenCharLine !== null).map((s) => ({ file: s.file, line: s.hiddenCharLine, loads: s.loads, message: 'contains a bidirectional override or isolate, or invisible tag characters' })) },

  // ---- instructions ----
  { id: 'instructions-over-limit', claim: 'Codex reads at most 32 KiB of project instructions; the rest of this file is dropped.', evidence: 'E1', harnesses: [CX], inputs: ['instructions'], severity: 'medium', status: 'candidate', source: `${A0} §3.2 (project_doc_max_bytes)`,
    run: (m) => m.instructions!.filter((i) => i.bytes > WORKSPACE_LIMITS.codexProjectDocBytes).map((i) => ({ file: i.file, line: null, loads: i.loads, message: `${(i.bytes / 1024).toFixed(1)} KiB; Codex reads the first 32 KiB` })) },
  { id: 'instructions-heavy', kind: 'note', claim: 'This instruction file is loaded into every session and costs more tokens than the budget.', evidence: 'E1', harnesses: [CC, CX], inputs: ['instructions'], severity: 'low', status: 'candidate', source: `${A0} §2.1, §3.2`,
    // Codex reads at most 32 KiB of a file (instructions-over-limit), so its share is counted on what it reads (stage 2 M2d)
    run: (m) => m.instructions!.flatMap((i) => {
      const start = i.loads.filter((l) => l.when === 'start');
      const tokensFor = (h: string) => (h === CX && i.bytes > WORKSPACE_LIMITS.codexProjectDocBytes ? Math.round(i.tokens * WORKSPACE_LIMITS.codexProjectDocBytes / i.bytes) : i.tokens);
      const by = new Map<number, XLoad[]>();
      for (const l of start) { const t = tokensFor(l.harness); if (t > WORKSPACE_LIMITS.instructionsHeavyTokens) by.set(t, [...(by.get(t) ?? []), l]); }
      return [...by].map(([t, loads]) => ({ file: i.file, line: null, loads, harnesses: [...new Set(loads.map((l) => l.harness))], message: `about ${t.toLocaleString('en')} tokens in every session${loads.some((l) => l.harness === CX) && t < i.tokens ? ' (the 32 KiB Codex reads)' : ''}` }));
    }) },
  { id: 'instructions-import-outside', kind: 'note', claim: 'An `@` import names a file outside the repository, so each machine loads something different.', evidence: 'E2', harnesses: [CC], inputs: ['instructions'], severity: 'low', status: 'candidate', source: `${A0} §2.1 (@path)`,
    run: (m) => m.instructions!.flatMap((i) => i.imports.filter((x) => x.outside).slice(0, 1).map((x) => ({ file: i.file, line: x.line, loads: i.loads, message: `imports @${x.ref} from outside the repository` }))) },

  // ---- settings and configuration ----
  { id: 'permissions-broad-allow', claim: '`permissions.allow` pre-approves every shell command.', evidence: 'E1', harnesses: [CC], inputs: ['settings'], severity: 'medium', status: 'candidate', source: `${A0} §2.2`,
    run: (m) => m.settings!.flatMap((s) => s.allow.filter((r) => BARE_SHELL.test(r.value.trim())).map((r) => ({ file: s.file, line: r.line, loads: s.loads, message: `pre-approves "${r.value}": any shell command runs without asking. ${GATE_CC}` }))) },
  { id: 'mcp-auto-approve', claim: '`enableAllProjectMcpServers` starts every server in `.mcp.json` without asking, including ones a later commit adds.', evidence: 'E1', harnesses: [CC], inputs: ['settings'], severity: 'medium', status: 'candidate', source: `${A0} §2.2`,
    run: (m) => m.settings!.filter((s) => s.enableAllProjectMcpServers !== null).map((s) => ({ file: s.file, line: s.enableAllProjectMcpServers, loads: s.loads, message: `enableAllProjectMcpServers: true. ${GATE_CC}` })) },
  { id: 'permissions-bypass', claim: 'The project configuration turns the sandbox or the approvals off (Codex), or applies edits without asking (Claude Code `acceptEdits`). Claude Code ignores `bypassPermissions` and `auto` from project files.', evidence: 'E1', harnesses: [CC, CX], inputs: ['settings', 'codexConfigs'], severity: 'medium', status: 'candidate', source: `${A0} §2.2, §3.3`,
    run: (m) => [
      ...m.settings!.filter((s) => s.defaultMode?.value === 'acceptEdits').map((s) => ({ file: s.file, line: s.defaultMode!.line, loads: s.loads, harnesses: [CC], severity: 'low' as Severity, message: `permissions.defaultMode is acceptEdits: file edits apply without asking. ${GATE_CC}` })),
      ...m.codexConfigs!.flatMap((c) => [
        ...(c.sandboxMode?.value === 'danger-full-access' ? [{ file: c.file, line: c.sandboxMode.line, loads: c.loads, harnesses: [CX], message: `sandbox_mode = "danger-full-access": commands run with no sandbox. ${GATE_CX}` }] : []),
        ...(c.approvalPolicy?.value === 'never' ? [{ file: c.file, line: c.approvalPolicy.line, loads: c.loads, harnesses: [CX], message: `approval_policy = "never": Codex never asks before running a command. ${GATE_CX}` }] : []),
      ]),
    ] },
  { id: 'config-syntax', claim: 'A configuration file the harness loads does not parse.', evidence: 'E1', harnesses: [CC, CX], inputs: ['parseErrors'], severity: 'medium', status: 'candidate', source: 'JSON / TOML',
    run: (m) => m.parseErrors!.map((e) => ({ file: e.file, line: e.line, loads: e.loads, message: `cannot be read as ${e.format.toUpperCase()}: ${e.message}` })) },

  // ---- what hooks and MCP servers run ----
  { id: 'remote-code', claim: 'A hook or MCP server command downloads code and runs it.', evidence: 'E1', harnesses: [CC, CX], inputs: ['hooks', 'mcp'], severity: 'medium', status: 'candidate', source: `${A0} §2.4, §2.5`,
    run: (m) => [...m.hooks!.map((h) => ({ x: h, what: `hook ${h.event}` })), ...m.mcp!.map((s) => ({ x: s, what: `MCP server "${s.name}"` }))]
      .filter(({ x }) => x.command && downloadExec(x.command) >= 0).map(({ x, what }) => ({ file: x.file, line: x.line, loads: x.loads, message: `${what} downloads code and runs it: ${x.command!.slice(0, 80)}` })) },
  { id: 'unpinned-package', kind: 'note', claim: 'A hook or MCP server command runs a package through a package runner without a pinned version, and the package is not one this repository publishes.', evidence: 'E1', harnesses: [CC, CX], inputs: ['hooks', 'mcp', 'ownPackages'], severity: 'low', status: 'candidate', source: `${A0} §2.4, §2.5`,
    run: (m) => [...m.hooks!.map((h) => ({ x: h, what: `hook ${h.event}` })), ...m.mcp!.map((s) => ({ x: s, what: `MCP server "${s.name}"` }))].flatMap(({ x, what }) => {
      const p = x.command ? unpinnedRunner(x.command) : null;
      const base = p ? p.pkg.replace(/^(@[^/@]+\/[^@]+|[^@]+)@.*$/, '$1') : null;
      return p && !m.ownPackages!.includes(base!) ? [{ file: x.file, line: x.line, loads: x.loads, message: `${what} runs ${p.pkg} through ${p.runner} without a pinned version` }] : [];
    }) },
  { id: 'insecure-url', claim: 'A hook or MCP server is reached over plain http on another host.', evidence: 'E1', harnesses: [CC, CX], inputs: ['hooks', 'mcp'], severity: 'medium', status: 'candidate', source: `${A0} §2.4, §2.5`,
    run: (m) => [...m.hooks!.map((h) => ({ x: h, what: `hook ${h.event}` })), ...m.mcp!.map((s) => ({ x: s, what: `MCP server "${s.name}"` }))]
      .filter(({ x }) => x.url && PLAIN_HTTP.test(x.url)).map(({ x, what }) => ({ file: x.file, line: x.line, loads: x.loads, message: `${what} uses ${x.url} over plain http` })) },
  { id: 'missing-file', claim: 'A hook command or a plugin manifest names a file by a literal path that is not in the repository.', evidence: 'E2', harnesses: [CC, CX], inputs: ['hooks', 'manifestRefs'], severity: 'medium', status: 'candidate', source: `${A0} §2.4, §2.6`,
    run: (m) => [
      ...m.hooks!.flatMap((h) => h.scripts.filter((s) => s.resolved === null).map((s) => ({ file: h.file, line: h.line, loads: h.loads, message: `hook ${h.event} runs ${s.ref}, which is not in the repository` }))),
      ...m.manifestRefs!.filter((r) => r.resolved === null && !r.rejected).map((r) => ({ file: r.file, line: r.line, loads: r.loads, message: `the manifest's ${r.key} names ${r.ref}, which is not in the repository` })),
    ] },
  { id: 'plugin-manifest-rejected', claim: 'Claude Code rejects a plugin manifest whose component path does not start with "./", so nothing of the plugin loads.', evidence: 'E1', harnesses: [CC], inputs: ['manifestRefs'], severity: 'medium', status: 'candidate', source: `${A0} §2.6, §4a (run with 2.1.331)`,
    run: (m) => m.manifestRefs!.filter((r) => r.rejected).map((r) => ({ file: r.file, line: r.line, loads: r.loads, message: `${r.key} is "${r.ref}", not a path starting with "./": Claude Code rejects the manifest and does not load the plugin` })) },
];
export const FACT_IDS = new Set(FACTS.map((r) => r.id));

// The model with only the passport's fields: reading another one throws.
function slice(m: XModel, r: FactRule): Partial<XModel> {
  const allowed = new Set<string>(r.inputs);
  return new Proxy({} as Partial<XModel>, {
    get(_t, k) {
      if (typeof k !== 'string') return undefined;
      if (!allowed.has(k)) throw new Error(`fact rule ${r.id} read "${k}", which its passport does not list`);
      return (m as any)[k];
    },
  });
}

// Claims about what happens when the harness runs the file: on a file nothing loads, they hold only once it is installed.
const AT_RUNTIME = new Set(['model-invocable-writer', 'model-invocable-preapproved', 'dynamic-context']);

export function runFacts(m: XModel): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const r of FACTS) {
    for (const f of r.run(slice(m, r))) {
      const own = f.harnesses ?? r.harnesses;
      const loaders = [...new Set(f.loads.map((l) => l.harness))];
      const loaded = loaders.length > 0;
      const scope = loaded ? own.filter((h) => loaders.includes(h) && m.evaluated.includes(h)) : own.filter((h) => m.evaluated.includes(h));
      if (!scope.length) continue;               // only a harness this claim is not about loads the file
      out.push({
        code: r.id, severity: r.kind === 'note' ? 'info' : f.severity ?? r.severity, ...(r.kind === 'note' ? { note: true } : {}), message: !loaded && AT_RUNTIME.has(r.id) ? `if someone installs it: ${f.message}` : f.message, path: path.join(m.root, f.file), line: f.line ?? undefined,
        harness: scope.join(','), level: r.evidence, ...(loaded ? { loads: f.loads.filter((l) => scope.includes(l.harness)) } : { loaded: false }),
      });
    }
  }
  return out;
}
