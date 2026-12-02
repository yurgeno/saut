// The LOADING MODEL: which harness loads which file of a repository, when, and by what chain.
//
// Rules never see a file until this model has said who loads it. Everything here follows the
// harness documentation and live probes recorded in the loader tables (Claude Code and Codex);
// a file no rule below reaches is simply not loaded — there are no "skip tests/ and examples/"
// lists. The scenario is fixed: the harness is started at the repository root, nothing installed.
//
//   start       loaded or registered in every session started at the root
//   on-touch    loaded once the agent reads or edits a file in that subdirectory
//   on-invoke   loaded when a skill, agent, style or workflow that names it is used
//   on-install  takes effect only after the user installs a plugin this repository is or declares
//   support     sits inside a loaded skill directory; the harness does not load it itself
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.mts';
import { parseToml } from './toml.mts';
import { readText } from './util.mts';

export type LoadWhen = 'start' | 'on-touch' | 'on-invoke' | 'on-install' | 'support';
export type LoadKind = 'skill' | 'agent' | 'command' | 'instructions' | 'settings' | 'mcp' | 'hooks'
  | 'hook-script' | 'manifest' | 'marketplace' | 'rule' | 'workflow' | 'support';
// plugin: the root of the plugin a hooks file belongs to (what ${CLAUDE_PLUGIN_ROOT} stands for)
export interface Load { harness: string; when: LoadWhen; kind: LoadKind; via: string; plugin?: string }
export interface LoadEntry { file: string; loads: Load[] }
export interface LoadModel { root: string; harnesses: string[]; entries: LoadEntry[] }

const RANK: Record<LoadWhen, number> = { start: 5, 'on-touch': 4, 'on-invoke': 3, 'on-install': 2, support: 1 };
const SKIP = new Set(['node_modules', '.git']);
const posix = (p: string) => p.split(path.sep).join('/');

interface Child { name: string; rel: string; dir: boolean; file: boolean }

// The repository as the harness sees it: symlinks are followed (a `.claude/skills` that links to
// `../.ai/skills` loads), and every file is reported under its real path inside the root.
class Tree {
  root: string;
  real = '';
  constructor(root: string) { this.root = path.resolve(root); }
  async init() { try { this.real = await fs.realpath(this.root); } catch { this.real = this.root; } }
  // the real, root-relative path of `rel`, or null when it is missing or leaves the repository
  async canon(rel: string): Promise<string | null> {
    try {
      const abs = await fs.realpath(path.join(this.real, rel));
      if (abs === this.real) return '';
      return abs.startsWith(this.real + path.sep) ? posix(path.relative(this.real, abs)) : null;
    } catch { return null; }
  }
  // A file keeps the name it has in the repository even when that name is a symlink (CLAUDE.md ->
  // AGENTS.md is loaded as CLAUDE.md); only the directories on the way are resolved.
  async isFile(rel: string): Promise<string | null> {
    const dir = path.posix.dirname(rel) === '.' ? '' : await this.canon(path.posix.dirname(rel));
    if (dir === null) return null;
    const c = dir ? `${dir}/${path.posix.basename(rel)}` : path.posix.basename(rel);
    try { return (await fs.stat(path.join(this.real, c))).isFile() ? c : null; } catch { return null; }
  }
  async isDir(rel: string): Promise<string | null> {
    const c = await this.canon(rel);
    if (c === null) return null;
    try { return (await fs.stat(path.join(this.real, c))).isDirectory() ? c : null; } catch { return null; }
  }
  async children(rel: string): Promise<Child[]> {
    const dir = await this.isDir(rel);
    if (dir === null) return [];
    let names: string[];
    try { names = await fs.readdir(path.join(this.real, dir)); } catch { return []; }
    const out: Child[] = [];
    for (const name of names.sort()) {
      if (SKIP.has(name)) continue;
      const own = dir ? `${dir}/${name}` : name;
      try {
        const st = await fs.stat(path.join(this.real, own));
        if (st.isFile()) { out.push({ name, rel: own, dir: false, file: true }); continue; }
        const c = st.isDirectory() ? await this.canon(own) : null;
        if (c !== null) out.push({ name, rel: c, dir: true, file: false });
      } catch { /* dangling link */ }
    }
    return out;
  }
  // every file below `rel`, to `depth` levels; `hidden: false` skips dot-directories below the start
  async files(rel: string, depth = 12, hidden = true, seen = new Set<string>()): Promise<string[]> {
    const dir = await this.isDir(rel);
    if (dir === null || depth < 0 || seen.has(dir)) return [];
    seen.add(dir);
    const out: string[] = [];
    await this.collect(dir, depth, hidden, seen, out);
    return out;
  }
  // one shared list for the whole walk: a huge repository must not be spread into call arguments
  private async collect(dir: string, depth: number, hidden: boolean, seen: Set<string>, out: string[]): Promise<void> {
    for (const c of await this.children(dir)) {
      if (c.file) out.push(c.rel);
      else if (c.dir && depth > 0 && (hidden || !c.name.startsWith('.'))) {
        const sub = await this.isDir(c.rel);
        if (sub !== null && !seen.has(sub)) { seen.add(sub); await this.collect(sub, depth - 1, hidden, seen, out); }
      }
    }
  }
  async text(rel: string): Promise<string | null> {
    try { return await readText(path.join(this.real, rel), 2 * 1024 * 1024); } catch { return null; }
  }
  async json(rel: string): Promise<any | null> {
    const t = await this.text(rel);
    if (t === null) return null;
    try { return JSON.parse(t); } catch { return null; }
  }
}

class Model {
  byFile = new Map<string, Load[]>();
  add(file: string | null, harness: string, when: LoadWhen, kind: LoadKind, via: string, plugin?: string) {
    if (file === null || file === '') return;
    const list = this.byFile.get(file) ?? [];
    const prev = list.find((l) => l.harness === harness);
    const load: Load = { harness, when, kind, via, ...(plugin !== undefined ? { plugin } : {}) };
    if (!prev) list.push(load);
    else if (RANK[when] > RANK[prev.when]) { delete prev.plugin; Object.assign(prev, load); }
    this.byFile.set(file, list);
  }
  has(file: string, harness: string) { return (this.byFile.get(file) ?? []).some((l) => l.harness === harness); }
}

const join = (...parts: string[]) => posix(path.posix.normalize(parts.filter((p) => p !== '').join('/'))).replace(/^\.\//, '');
const inside = (rel: string) => rel !== '..' && !rel.startsWith('../') && !path.posix.isAbsolute(rel);

// Every string anywhere in a parsed config: a hook command, its args, a module path.
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) strings(x, out);
  return out;
}

// Files a config names by a LITERAL path: `${CLAUDE_PLUGIN_ROOT}/hooks/run.sh`, `.codex/hooks/x.py`.
// `vars` maps the placeholders the harness substitutes to a root-relative directory. A path built
// from any other variable or by code is not a declared link and is not followed.
// `${NAME:-default}` (and `-`, `:=`, `=`, `:?`, `?`, `:+`, `+`) reads as `${NAME}`: the default can hold a
// command substitution, and its closing brace is not part of the path after it (stage 2 M2c, V123).
export function collapseDefaults(text: string): string {
  let out = '', i = 0;
  while (i < text.length) {
    const m = /^\$\{(\w+)(:?[-=?+])/.exec(text.slice(i));
    if (!m) { out += text[i++]; continue; }
    let depth = 1, j = i + 2;
    while (j < text.length && depth) { const ch = text[j]; if (ch === '{' || ch === '(') depth++; else if (ch === '}' || ch === ')') depth--; j++; }
    if (depth) { out += text[i++]; continue; }
    out += `\${${m[1]}}`; i = j;
  }
  return out;
}

async function literalRefs(tree: Tree, texts: string[], vars: Record<string, string>, bases: string[]): Promise<string[]> {
  const found = new Set<string>();
  for (const text of texts) {
    // a quoted placeholder followed by the path ("${CLAUDE_PLUGIN_ROOT}"/hooks/x.sh) is one path
    const raw = collapseDefaults(text).replace(/(["'])(\$\{?\w+\}?)\1(?=\/)/g, '$2');
    for (let tok of raw.split(/[\s"'`;|&()<>=]+/)) {
      if (!tok || tok.length > 300) continue;
      let anchored: string | null = null;
      for (const [name, dir] of Object.entries(vars)) {
        const m = new RegExp(`^\\$\\{?${name}\\}?/(.+)$`).exec(tok);
        if (m) { anchored = join(dir, m[1]); break; }
      }
      if (anchored === null && /\$|^~|^\//.test(tok)) continue;         // another variable, home, absolute
      if (anchored === null && !/[\/.]/.test(tok)) continue;            // a bare word, not a path
      tok = tok.replace(/^\.\//, '');
      for (const cand of anchored !== null ? [anchored] : bases.map((b) => join(b, tok))) {
        if (!inside(cand)) continue;
        const f = await tree.isFile(cand);
        if (f) { found.add(f); break; }
      }
    }
  }
  return [...found];
}

const isMd = (f: string) => /\.md$/i.test(f);

// A skill directory: SKILL.md is the skill, everything else in it is supporting material.
async function addSkillDir(tree: Tree, m: Model, harness: string, dir: string, when: LoadWhen, via: string, extra: string[] = []): Promise<boolean> {
  const skill = await tree.isFile(join(dir, 'SKILL.md'));
  if (!skill) return false;
  m.add(skill, harness, when, 'skill', via);
  for (const f of await tree.files(dir)) {
    if (f === skill) continue;
    if (extra.some((e) => f === join(path.posix.dirname(skill), e))) m.add(f, harness, when, 'skill', `${via} (skill metadata)`);
    else m.add(f, harness, 'support', 'support', `inside the skill ${path.posix.dirname(skill)} (${when})`);
  }
  return true;
}

// ---- Claude Code ------------------------------------------------------------------------------

const CC = 'claude-code';
const CC_INSTRUCTIONS = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'];

// `@path` imports of an instruction file, outside code spans and fences; up to four hops.
async function ccImports(tree: Tree, m: Model, file: string, when: LoadWhen, hop = 0, seen = new Set<string>()) {
  if (hop >= 4 || seen.has(file)) return;
  seen.add(file);
  const text = await tree.text(file);
  if (text === null) return;
  const prose = text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  for (const mm of prose.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const ref = mm[1].replace(/[.,;:)]+$/, '');
    if (/^(?:~|\/)/.test(ref) || !/[\/.]/.test(ref)) continue;
    const target = join(path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file), ref);
    if (!inside(target)) continue;
    const f = await tree.isFile(target);
    if (!f) continue;
    m.add(f, CC, when, 'instructions', `@import from ${file}`);
    await ccImports(tree, m, f, when, hop + 1, seen);
  }
}

async function ccRules(tree: Tree, m: Model, dir: string, nested: boolean) {
  for (const f of (await tree.files(dir)).filter(isMd)) {
    let scoped = false;
    const text = await tree.text(f);
    if (text?.startsWith('---')) { try { scoped = parseFrontmatter(text, f).data.paths !== undefined; } catch { /* malformed: loads as unscoped */ } }
    m.add(f, CC, nested || scoped ? 'on-touch' : 'start', 'rule', nested ? `${dir} in a subdirectory` : scoped ? `${dir} with paths:` : dir);
  }
}

async function ccHookScripts(tree: Tree, m: Model, cfg: unknown, when: LoadWhen, via: string, vars: Record<string, string>, bases: string[]) {
  for (const f of await literalRefs(tree, strings(cfg), vars, bases))
    if (!m.has(f, CC)) m.add(f, CC, when, 'hook-script', via);
}

async function ccProject(tree: Tree, m: Model, all: string[]) {
  const rootInstr: string[] = [];
  for (const p of CC_INSTRUCTIONS) { const f = await tree.isFile(p); if (f) { rootInstr.push(f); m.add(f, CC, 'start', 'instructions', p); } }
  // AGENTS.md stands in only when the root has none of the CLAUDE.md files
  if (!rootInstr.length) for (const p of ['AGENTS.md', '.claude/AGENTS.md']) { const f = await tree.isFile(p); if (f) { rootInstr.push(f); m.add(f, CC, 'start', 'instructions', `${p} (no CLAUDE.md at the root)`); } }
  for (const f of rootInstr) await ccImports(tree, m, f, 'start');
  await ccRules(tree, m, '.claude/rules', false);

  for (const p of ['.claude/settings.json', '.claude/settings.local.json']) {
    const f = await tree.isFile(p);
    if (!f) continue;
    m.add(f, CC, 'start', 'settings', p);
    const cfg = await tree.json(f);
    if (cfg?.hooks) await ccHookScripts(tree, m, cfg.hooks, 'start', `hook command in ${p}`, { CLAUDE_PROJECT_DIR: '' }, ['']);
    if (cfg?.statusLine) await ccHookScripts(tree, m, cfg.statusLine, 'start', `statusLine in ${p}`, { CLAUDE_PROJECT_DIR: '' }, ['']);
  }
  m.add(await tree.isFile('.mcp.json'), CC, 'start', 'mcp', '.mcp.json at the root');

  for (const c of await tree.children('.claude/skills')) if (c.dir) await addSkillDir(tree, m, CC, c.rel, 'start', '.claude/skills');
  for (const f of (await tree.files('.claude/commands')).filter(isMd)) m.add(f, CC, 'start', 'command', '.claude/commands');
  for (const f of (await tree.files('.claude/agents')).filter(isMd)) m.add(f, CC, 'start', 'agent', '.claude/agents');
  for (const f of (await tree.files('.claude/output-styles', 0)).filter(isMd)) m.add(f, CC, 'on-invoke', 'instructions', '.claude/output-styles (when selected)');
  for (const f of (await tree.files('.claude/workflows')).filter((x) => /\.(?:js|mjs|ts)$/.test(x))) m.add(f, CC, 'start', 'workflow', '.claude/workflows');
  for (const c of await tree.children('.claude/agent-memory')) if (c.dir) m.add(await tree.isFile(join(c.rel, 'MEMORY.md')), CC, 'on-invoke', 'instructions', 'memory of a subagent with memory: project');

  // below the root: what loads once the agent works in that subdirectory
  for (const f of all) {
    const dir = path.posix.dirname(f), base = path.posix.basename(f);
    if (dir === '.' || dir === '.claude') continue;
    if (base === 'CLAUDE.md' || base === 'CLAUDE.local.md') {
      m.add(f, CC, 'on-touch', 'instructions', 'CLAUDE.md in a subdirectory');
    } else if (base === 'AGENTS.md' && !rootInstr.some((r) => CC_INSTRUCTIONS.includes(r)) && !dir.split('/').includes('.agents')) {
      const sub = dir.endsWith('/.claude') ? dir.slice(0, -8) : dir;
      if (!all.some((x) => CC_INSTRUCTIONS.some((p) => x === join(sub, p)))) m.add(f, CC, 'on-touch', 'instructions', 'AGENTS.md in a subdirectory (no CLAUDE.md there or at the root)');
    }
  }
  const nestedClaude = new Set(all.flatMap((f) => { const k = f.indexOf('/.claude/'); return k > 0 ? [f.slice(0, k + 8)] : []; }));
  for (const d of nestedClaude) {
    await ccRules(tree, m, join(d, 'rules'), true);
    for (const c of await tree.children(join(d, 'skills'))) if (c.dir) await addSkillDir(tree, m, CC, c.rel, 'on-touch', `${d}/skills in a subdirectory`);
  }
}

// Component path fields of a Claude Code plugin manifest. A string in them must start with "./"; a manifest with
// one that does not fails validation and the whole plugin does not load (A0 §4a, run with 2.1.331 on 2026-11-26).
export const CC_MANIFEST_PATH_KEYS = ['skills', 'commands', 'agents', 'outputStyles', 'hooks', 'mcpServers', 'lspServers'];
export function ccManifestBadPaths(manifest: Record<string, any> | null): { key: string; ref: string }[] {
  if (!manifest || typeof manifest !== 'object') return [];
  return CC_MANIFEST_PATH_KEYS.flatMap((key) => (Array.isArray(manifest[key]) ? manifest[key] : [manifest[key]])
    .filter((v: unknown): v is string => typeof v === 'string' && !v.startsWith('./')).map((ref: string) => ({ key, ref })));
}

// A plugin as Claude Code installs it: the manifest (optional) plus the standard layout.
async function ccPlugin(tree: Tree, m: Model, root: string, via: string, entry: Record<string, any> | null) {
  const manifestFile = await tree.isFile(join(root, '.claude-plugin/plugin.json'));
  const manifest: Record<string, any> = (manifestFile ? await tree.json(manifestFile) : null) ?? {};
  // the installer reads a manifest with a bad path and rejects it: nothing else of the plugin loads
  const rejected = ccManifestBadPaths(manifest).length > 0;
  m.add(manifestFile, CC, 'on-install', 'manifest', rejected ? `${via}; rejected on install (a component path without "./"), so nothing of the plugin loads` : via);
  if (rejected) return;
  const strict = entry?.strict !== false;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).filter((x): x is string => typeof x === 'string');
  // a marketplace entry's component fields are appended to the manifest's (strict), or stand alone without one
  const field = (k: string) => [...list(manifest[k]), ...(manifestFile && !strict ? [] : list(entry?.[k]))];
  const at = (p: string) => join(root, p);

  const skillDirs = new Set<string>();
  for (const c of await tree.children(at('skills'))) if (c.dir) skillDirs.add(c.rel);
  for (const p of field('skills')) {
    const dir = await tree.isDir(at(p));
    if (dir === null || !inside(at(p))) continue;
    if (await tree.isFile(join(dir, 'SKILL.md'))) skillDirs.add(dir);
    else for (const c of await tree.children(dir)) if (c.dir) skillDirs.add(c.rel);
  }
  for (const d of skillDirs) await addSkillDir(tree, m, CC, d, 'on-install', `skill of the plugin ${root || '.'} (${via})`);

  const mdOf = async (key: string, fallback: string, kind: LoadKind) => {
    const paths = field(key);
    for (const p of paths.length ? paths : [fallback]) {
      if (!inside(at(p))) continue;
      const one = isMd(p) ? await tree.isFile(at(p)) : null;
      for (const f of one ? [one] : (await tree.files(at(p))).filter(isMd)) m.add(f, CC, 'on-install', kind, `${key} of the plugin ${root || '.'} (${via})`);
    }
  };
  await mdOf('commands', 'commands', 'command');
  await mdOf('agents', 'agents', 'agent');
  await mdOf('outputStyles', 'output-styles', 'instructions');
  for (const f of await tree.files(at('workflows'))) if (/\.(?:js|mjs|ts)$/.test(f)) m.add(f, CC, 'on-install', 'workflow', `workflow of the plugin ${root || '.'}`);

  const vars = { CLAUDE_PLUGIN_ROOT: root, CLAUDE_PROJECT_DIR: '' };
  const config = async (key: string, fallback: string, kind: LoadKind) => {
    for (const p of [fallback, ...field(key)]) {
      const f = inside(at(p)) ? await tree.isFile(at(p)) : null;
      if (!f) continue;
      m.add(f, CC, 'on-install', kind, `${key} of the plugin ${root || '.'} (${via})`, root);
      await ccHookScripts(tree, m, await tree.json(f), 'on-install', `named in ${f}`, vars, [root, path.posix.dirname(f)]);
    }
    for (const src of [manifest[key], entry?.[key]]) if (src && typeof src === 'object' && !Array.isArray(src))
      await ccHookScripts(tree, m, src, 'on-install', `named in the manifest ${key}`, vars, [root]);
  };
  await config('hooks', 'hooks/hooks.json', 'hooks');
  await config('mcpServers', '.mcp.json', 'mcp');
  await config('lspServers', '.lsp.json', 'hooks');
  m.add(await tree.isFile(at('monitors/monitors.json')), CC, 'on-install', 'hooks', `monitors of the plugin ${root || '.'}`);
}

async function ccPlugins(tree: Tree, m: Model, all: string[]) {
  const done = new Set<string>();
  for (const mk of all.filter((f) => f.endsWith('.claude-plugin/marketplace.json'))) {
    const base = mk.slice(0, -'.claude-plugin/marketplace.json'.length).replace(/\/$/, '');
    const data = await tree.json(mk);
    m.add(mk, CC, 'on-install', 'marketplace', 'marketplace manifest');
    const pluginRoot = typeof data?.metadata?.pluginRoot === 'string' ? data.metadata.pluginRoot : '';
    for (const e of Array.isArray(data?.plugins) ? data.plugins : []) {
      if (typeof e?.source !== 'string') continue;                       // github, npm, url: not in this repository
      const src = e.source.startsWith('.') ? e.source : join(pluginRoot, e.source);
      const target = join(base, src);
      const dir = inside(target) || target === '' || target === '.' ? await tree.isDir(target === '.' ? '' : target) : null;
      if (dir === null) continue;
      done.add(dir);
      await ccPlugin(tree, m, dir, `marketplace entry "${e.name ?? src}" in ${mk}`, e);
    }
  }
  for (const f of all.filter((x) => x.endsWith('.claude-plugin/plugin.json'))) {
    const dir = f.slice(0, -'.claude-plugin/plugin.json'.length).replace(/\/$/, '');
    if (!done.has(dir)) await ccPlugin(tree, m, dir, 'plugin manifest, no marketplace entry in this repository', null);
  }
}

// ---- Codex ------------------------------------------------------------------------------------

const CX = 'codex';
const CX_MANIFESTS = ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json'];
const CX_MARKETPLACES = ['.agents/plugins/marketplace.json', '.agents/plugins/api_marketplace.json', '.claude-plugin/marketplace.json', '.cursor-plugin/marketplace.json'];

// A Codex skill root: any SKILL.md to six levels, dot-directories below the root skipped.
async function cxSkillRoot(tree: Tree, m: Model, root: string, when: LoadWhen, via: string) {
  const files = await tree.files(root, 6, false);
  const skills = files.filter((f) => path.posix.basename(f) === 'SKILL.md').map((f) => path.posix.dirname(f));
  for (const d of skills.sort((a, b) => b.length - a.length)) await addSkillDir(tree, m, CX, d, when, via, ['agents/openai.yaml']);
}

async function cxProject(tree: Tree, m: Model) {
  m.add(await tree.isFile('AGENTS.override.md') ?? await tree.isFile('AGENTS.md'), CX, 'start', 'instructions', 'project instructions at the root');
  await cxSkillRoot(tree, m, '.agents/skills', 'start', '.agents/skills');
  await cxSkillRoot(tree, m, '.codex/skills', 'start', '.codex/skills');
  const scripts = async (cfg: unknown, via: string) => { for (const f of await literalRefs(tree, strings(cfg), {}, ['', '.codex'])) if (!m.has(f, CX)) m.add(f, CX, 'start', 'hook-script', via); };
  const config = await tree.isFile('.codex/config.toml');
  if (config) {
    m.add(config, CX, 'start', 'settings', '.codex/config.toml (trusted projects)');
    try {
      const data = parseToml(await tree.text(config) ?? '').data as Record<string, any>;
      if (data.hooks) await scripts(data.hooks, 'hook command in .codex/config.toml');
      for (const k of ['model_instructions_file']) if (typeof data[k] === 'string') m.add(await tree.isFile(join('.codex', data[k])), CX, 'start', 'instructions', `${k} in .codex/config.toml`);
      for (const a of Object.values(data.agents ?? {})) if (a && typeof a === 'object' && typeof (a as any).config_file === 'string') m.add(await tree.isFile(join('.codex', (a as any).config_file)), CX, 'start', 'agent', 'agents.*.config_file in .codex/config.toml');
    } catch { /* malformed TOML: Codex refuses to start; the config rule reports it */ }
  }
  const hooks = await tree.isFile('.codex/hooks.json');
  if (hooks) { m.add(hooks, CX, 'start', 'hooks', '.codex/hooks.json (trusted projects, each hook reviewed)'); await scripts(await tree.json(hooks), 'hook command in .codex/hooks.json'); }
  for (const f of await tree.files('.codex/agents')) if (f.endsWith('.toml')) m.add(f, CX, 'start', 'agent', '.codex/agents (trusted projects)');
  for (const f of await tree.files('.codex/rules', 0)) if (f.endsWith('.rules')) m.add(f, CX, 'start', 'rule', '.codex/rules (trusted projects)');
}

async function cxPlugin(tree: Tree, m: Model, root: string, via: string) {
  const at = (p: string) => join(root, p);
  let manifestFile: string | null = null;
  for (const p of CX_MANIFESTS) { manifestFile = await tree.isFile(at(p)); if (manifestFile) break; }
  const manifest: Record<string, any> = (manifestFile ? await tree.json(manifestFile) : null) ?? {};
  m.add(manifestFile, CX, 'on-install', 'manifest', via);
  const legacy = manifestFile !== null && !manifestFile.endsWith('.codex-plugin/plugin.json');
  const list = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).filter((x): x is string => typeof x === 'string');
  // a manifest `skills` key REPLACES the default root (Claude Code adds to it)
  const roots = list(manifest.skills).length ? list(manifest.skills) : ['skills'];
  for (const p of roots) if (inside(at(p))) await cxSkillRoot(tree, m, at(p), 'on-install', `skill of the plugin ${root || '.'} (${via})`);
  if (legacy) for (const f of (await tree.files(at('commands'))).filter(isMd)) m.add(f, CX, 'on-install', 'command', `command of the plugin ${root || '.'}, installed as a skill`);
  for (const p of ['mcp.json', '.mcp.json', '.app.json']) m.add(await tree.isFile(at(p)), CX, 'on-install', 'mcp', `${p} of the plugin ${root || '.'} (${via})`);
  const hookPaths = manifest.hooks === undefined ? ['hooks/hooks.json'] : list(manifest.hooks);
  for (const p of hookPaths) {
    const f = inside(at(p)) ? await tree.isFile(at(p)) : null;
    if (!f) continue;
    m.add(f, CX, 'on-install', 'hooks', `hooks of the plugin ${root || '.'} (${via})`, root);
    for (const s of await literalRefs(tree, strings(await tree.json(f)), { PLUGIN_ROOT: root, CLAUDE_PLUGIN_ROOT: root }, [root, path.posix.dirname(f)])) if (!m.has(s, CX)) m.add(s, CX, 'on-install', 'hook-script', `named in ${f}`);
  }
}

async function cxPlugins(tree: Tree, m: Model, all: string[]) {
  const done = new Set<string>();
  // the first marketplace file that exists at the root is the one Codex reads
  for (const p of CX_MARKETPLACES) {
    const mk = await tree.isFile(p);
    if (!mk) continue;
    const data = await tree.json(mk);
    m.add(mk, CX, 'on-install', 'marketplace', 'marketplace manifest at the root');
    for (const e of Array.isArray(data?.plugins) ? data.plugins : []) {
      const src = typeof e?.source === 'string' ? e.source : e?.source?.source === 'local' && typeof e.source.path === 'string' ? e.source.path : null;
      if (src === null) continue;
      const dir = inside(join(src)) || join(src) === '' || join(src) === '.' ? await tree.isDir(join(src) === '.' ? '' : join(src)) : null;
      if (dir === null) continue;
      done.add(dir);
      await cxPlugin(tree, m, dir, `marketplace entry "${e.name ?? src}" in ${mk}`);
    }
    break;
  }
  const roots = new Set<string>();
  for (const f of all) for (const p of CX_MANIFESTS) if (f === p || f.endsWith('/' + p)) roots.add(f.slice(0, -p.length).replace(/\/$/, ''));
  for (const dir of roots) if (!done.has(dir)) await cxPlugin(tree, m, dir, 'plugin manifest, no marketplace entry in this repository');
}

// ---- the model --------------------------------------------------------------------------------

export const LOADING_HARNESSES = [CC, CX];

export async function loadModel(rootIn: string): Promise<LoadModel> {
  const tree = new Tree(rootIn);
  await tree.init();
  const m = new Model();
  const all = await tree.files('');
  await ccProject(tree, m, all);
  await ccPlugins(tree, m, all);
  await cxProject(tree, m);
  await cxPlugins(tree, m, all);
  const entries = [...m.byFile.entries()].map(([file, loads]) => ({ file, loads })).sort((a, b) => a.file.localeCompare(b.file));
  return { root: tree.root, harnesses: LOADING_HARNESSES, entries };
}
