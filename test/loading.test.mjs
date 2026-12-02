// The loading model: who loads which file, when. Each case is a rule from the loader tables
// (harness docs plus live probes), built as a small tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadModel } from '../lib/loading.mts';
import { append } from '../lib/util.mts';

async function tree(files, links = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'saut-load-'));
  for (const [f, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, f)), { recursive: true });
    await fs.writeFile(path.join(root, f), text);
  }
  for (const [link, target] of Object.entries(links)) {
    await fs.mkdir(path.dirname(path.join(root, link)), { recursive: true });
    await fs.symlink(target, path.join(root, link));
  }
  return root;
}
const SKILL = '---\nname: x\ndescription: d\n---\nbody\n';
async function whens(files, links) {
  const root = await tree(files, links);
  try {
    const m = await loadModel(root);
    return (file, harness) => m.entries.find((e) => e.file === file)?.loads.find((l) => l.harness === harness)?.when ?? 'never';
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}

test('claude code: project files load at start, subdirectory files on touch', async () => {
  const w = await whens({
    'CLAUDE.md': 'x', 'pkg/CLAUDE.md': 'x', '.claude/rules/a.md': 'x', '.claude/rules/b.md': '---\npaths: ["src/**"]\n---\nx',
    'pkg/.claude/rules/c.md': 'x', '.claude/settings.json': '{}', '.mcp.json': '{}', 'pkg/.mcp.json': '{}',
    '.claude/skills/one/SKILL.md': SKILL, '.claude/skills/one/ref.md': 'x', '.claude/skills/cat/deep/SKILL.md': SKILL,
    'pkg/.claude/skills/two/SKILL.md': SKILL, '.claude/agents/grp/a.md': 'x', 'pkg/.claude/agents/n.md': 'x',
    '.claude/commands/c.md': 'x', 'pkg/.claude/commands/n.md': 'x', 'pkg/.claude/settings.json': '{}',
  });
  for (const f of ['CLAUDE.md', '.claude/rules/a.md', '.claude/settings.json', '.mcp.json', '.claude/skills/one/SKILL.md', '.claude/agents/grp/a.md', '.claude/commands/c.md'])
    assert.equal(w(f, 'claude-code'), 'start', f);
  for (const f of ['pkg/CLAUDE.md', '.claude/rules/b.md', 'pkg/.claude/rules/c.md', 'pkg/.claude/skills/two/SKILL.md'])
    assert.equal(w(f, 'claude-code'), 'on-touch', f);
  assert.equal(w('.claude/skills/one/ref.md', 'claude-code'), 'support');
  // one level only for skills; no subdirectory discovery for agents, commands, settings, MCP
  for (const f of ['.claude/skills/cat/deep/SKILL.md', 'pkg/.claude/agents/n.md', 'pkg/.claude/commands/n.md', 'pkg/.claude/settings.json', 'pkg/.mcp.json'])
    assert.equal(w(f, 'claude-code'), 'never', f);
});

test('claude code: AGENTS.md stands in only without CLAUDE.md, or through an @import', async () => {
  let w = await whens({ 'AGENTS.md': 'x' });
  assert.equal(w('AGENTS.md', 'claude-code'), 'start');
  w = await whens({ 'AGENTS.md': 'x', 'CLAUDE.md': 'x' });
  assert.equal(w('AGENTS.md', 'claude-code'), 'never');
  w = await whens({ 'AGENTS.md': 'x', 'CLAUDE.md': 'See @AGENTS.md and `@not/this.md`', 'not/this.md': 'x' });
  assert.equal(w('AGENTS.md', 'claude-code'), 'start');
  assert.equal(w('not/this.md', 'claude-code'), 'never');
});

test('root skills/, agents/, hooks/ load for nobody without a plugin', async () => {
  const w = await whens({ 'skills/a/SKILL.md': SKILL, 'agents/a.md': 'x', 'commands/c.md': 'x', 'hooks/hooks.json': '{}', '.github/agents/a.md': 'x' });
  for (const f of ['skills/a/SKILL.md', 'agents/a.md', 'commands/c.md', 'hooks/hooks.json', '.github/agents/a.md'])
    for (const h of ['claude-code', 'codex']) assert.equal(w(f, h), 'never', `${f} ${h}`);
});

test('a plugin takes effect on install; its manifest decides which skills ship', async () => {
  const w = await whens({
    '.claude-plugin/marketplace.json': JSON.stringify({ name: 'm', owner: {}, plugins: [{ name: 'p', source: './' }] }),
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'p', skills: ['./skills/deep/listed'] }),
    'skills/flat/SKILL.md': SKILL, 'skills/deep/listed/SKILL.md': SKILL, 'skills/deep/unlisted/SKILL.md': SKILL,
    'agents/a.md': 'x', 'commands/c.md': 'x', '.claude-plugin/hooks/hooks.json': '{}',
    'hooks/hooks.json': JSON.stringify({ modules: ['./mod.js'], hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/run.js" && node "$OTHER/hooks/no.js"' }] }] } }),
    'hooks/run.js': '', 'hooks/mod.js': '', 'hooks/no.js': '', 'CLAUDE.md': 'x',
  });
  for (const f of ['.claude-plugin/plugin.json', 'skills/flat/SKILL.md', 'skills/deep/listed/SKILL.md', 'agents/a.md', 'commands/c.md', 'hooks/hooks.json', 'hooks/run.js', 'hooks/mod.js'])
    assert.equal(w(f, 'claude-code'), 'on-install', f);
  // not in the manifest, the wrong place for hooks, a path built from another variable
  for (const f of ['skills/deep/unlisted/SKILL.md', '.claude-plugin/hooks/hooks.json', 'hooks/no.js']) assert.equal(w(f, 'claude-code'), 'never', f);
  // Codex: the manifest `skills` key replaces the default root
  assert.equal(w('skills/deep/listed/SKILL.md', 'codex'), 'on-install');
  assert.equal(w('skills/flat/SKILL.md', 'codex'), 'never');
  assert.equal(w('agents/a.md', 'codex'), 'never');
});

test('codex: project files, both skill roots, nothing from .claude or .mcp.json', async () => {
  const w = await whens({
    'AGENTS.md': 'x', 'pkg/AGENTS.md': 'x', 'CLAUDE.md': 'x', '.mcp.json': '{}',
    '.codex/config.toml': 'model = "x"\n', '.codex/hooks.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'python3 .codex/hooks/h.py' }] }] } }),
    '.codex/hooks/h.py': '', '.codex/agents/a.toml': 'name = "a"\n', '.codex/agents/a.md': 'x', '.codex/rules/r.rules': '',
    '.agents/skills/a/SKILL.md': SKILL, '.agents/skills/a/agents/openai.yaml': '', '.agents/skills/grp/deep/SKILL.md': SKILL,
    '.codex/skills/b/SKILL.md': SKILL, '.claude/skills/c/SKILL.md': SKILL, 'pkg/.agents/skills/d/SKILL.md': SKILL,
  });
  for (const f of ['AGENTS.md', '.codex/config.toml', '.codex/hooks.json', '.codex/hooks/h.py', '.codex/agents/a.toml', '.codex/rules/r.rules',
    '.agents/skills/a/SKILL.md', '.agents/skills/a/agents/openai.yaml', '.agents/skills/grp/deep/SKILL.md', '.codex/skills/b/SKILL.md'])
    assert.equal(w(f, 'codex'), 'start', f);
  for (const f of ['pkg/AGENTS.md', 'CLAUDE.md', '.mcp.json', '.codex/agents/a.md', '.claude/skills/c/SKILL.md', 'pkg/.agents/skills/d/SKILL.md'])
    assert.equal(w(f, 'codex'), 'never', f);
});

test('codex reads the first marketplace file that exists', async () => {
  const w = await whens({
    '.agents/plugins/marketplace.json': JSON.stringify({ name: 'm', plugins: [{ name: 'p', source: { source: 'local', path: './cx' } }] }),
    '.claude-plugin/marketplace.json': JSON.stringify({ name: 'm', plugins: [{ name: 'q', source: './cc' }] }),
    'cx/.codex-plugin/plugin.json': '{}', 'cx/skills/s/SKILL.md': SKILL, 'cc/skills/t/SKILL.md': SKILL,
  });
  assert.equal(w('.agents/plugins/marketplace.json', 'codex'), 'on-install');
  assert.equal(w('.claude-plugin/marketplace.json', 'codex'), 'never');
  assert.equal(w('cx/skills/s/SKILL.md', 'codex'), 'on-install');
  assert.equal(w('cc/skills/t/SKILL.md', 'codex'), 'never');
  assert.equal(w('cc/skills/t/SKILL.md', 'claude-code'), 'on-install');
});

test('symlinks: a linked directory is followed to its real files, a linked file keeps its name', async () => {
  const w = await whens({ '.ai/skills/s/SKILL.md': SKILL, '.ai/rules/r.md': 'x', 'AGENTS.md': 'x' },
    { '.claude/skills': '../.ai/skills', '.claude/rules': '../.ai/rules', 'CLAUDE.md': 'AGENTS.md' });
  assert.equal(w('.ai/skills/s/SKILL.md', 'claude-code'), 'start');
  assert.equal(w('.ai/rules/r.md', 'claude-code'), 'start');
  assert.equal(w('CLAUDE.md', 'claude-code'), 'start');
  assert.equal(w('AGENTS.md', 'claude-code'), 'never');
  assert.equal(w('AGENTS.md', 'codex'), 'start');
});

test('a hook command with the plugin root in quotes still names its script', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { loadModel } = await import('../lib/loading.mts');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'saut-quoted-'));
  try {
    const put = async (p, t) => { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), t); };
    await put('.claude-plugin/plugin.json', '{"name":"p"}');
    await put('hooks/hooks.json', JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}"/hooks/start.sh' }] }] } }));
    await put('hooks/start.sh', 'echo hi\n');
    const m = await loadModel(dir);
    const e = m.entries.find((x) => x.file === 'hooks/start.sh');
    assert.deepEqual(e?.loads.map((l) => `${l.harness}:${l.when}:${l.kind}`).sort(), ['claude-code:on-install:hook-script', 'codex:on-install:hook-script']);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a plugin manifest with a component path without "./" is rejected: nothing of the plugin loads in Claude Code', async () => {
  const sk = '---\nname: sig\ndescription: Reports signals.\n---\nbody\n';
  const bad = await whens({ '.claude-plugin/plugin.json': '{"name":"p","skills":"trading-signals"}', 'trading-signals/sig/SKILL.md': sk, 'skills/def/SKILL.md': sk, 'commands/c.md': 'hi\n' });
  assert.equal(bad('trading-signals/sig/SKILL.md', 'claude-code'), 'never');
  assert.equal(bad('skills/def/SKILL.md', 'claude-code'), 'never', 'the default skills folder does not load either');
  assert.equal(bad('commands/c.md', 'claude-code'), 'never');
  const good = await whens({ '.claude-plugin/plugin.json': '{"name":"p","skills":"./trading-signals"}', 'trading-signals/sig/SKILL.md': sk });
  assert.equal(good('trading-signals/sig/SKILL.md', 'claude-code'), 'on-install');
});

test('a list past the call-argument limit is appended without overflowing the stack', () => {
  // the file walk and the diagnostic lists append this way: a 544k-file repository overflowed `push(...list)`
  const big = Array.from({ length: 300_000 }, (_, i) => i);
  assert.throws(() => [].push(...big), RangeError);
  const out = append([1], big);
  assert.equal(out.length, 300_001);
  assert.equal(out.at(-1), 299_999);
});
