// The rules behind the loading model: findings count only where Claude Code or Codex loads the file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runLint } from '../lib/commands.mts';
import { buildReport, toMarkdown } from '../lib/report.mts';
import { saut } from './helpers.mjs';

const KEY = 'ghp_Q7vX2mLp9RtK4nWz8YbJ1cHs6DfG3uEa5kZq';
const SKILL = (name, body = 'Read the file.') => `---\nname: ${name}\ndescription: Reads a file. Invoke: ${name}.\nallowed-tools: [Read]\ndisable-model-invocation: true\n---\n${body}\n`;

async function repo(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'saut-gate-'));
  for (const [p, t] of Object.entries(files)) { await fs.mkdir(path.dirname(path.join(dir, p)), { recursive: true }); await fs.writeFile(path.join(dir, p), t); }
  return dir;
}

const FILES = {
  'CLAUDE.md': '# Project\nRun the tests before you commit.\n',
  '.claude/settings.json': '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"bash .claude/hooks/start.sh"}]}]}}',
  '.claude/hooks/start.sh': 'echo hi\n',
  '.claude/skills/review/SKILL.md': SKILL('review'),
  // a root skills/ folder without a plugin: no harness loads it from here
  'skills/leaky/SKILL.md': `---\nname: leaky\ndescription: Reads a file. Invoke: leaky.\nuser-invocable: false\ndisable-model-invocation: true\n---\nUse the key ${KEY}.\n`,
  // written for another harness
  '.opencode/agents/helper.md': '---\ndescription: Helps.\n---\nHelp.\n',
};

test('a finding on a file no evaluated harness loads is marked, shown apart and not counted', async () => {
  const dir = await repo(FILES);
  try {
    const { diagnostics, loading } = await runLint([dir], { _: [] });
    assert.deepEqual(loading.evaluated, ['claude-code', 'codex']);
    const leak = diagnostics.find((x) => x.code === 'unreachable');
    assert.equal(leak.loaded, false, 'skills/ without a plugin is not loaded');
    assert.equal((await saut(['lint', dir])).code, 0, 'a not-loaded fact does not fail the run');
    const r = await saut(['lint', dir, '--no-loading']);
    assert.equal(r.code, 1, '--no-loading counts it as before');
    assert.match(r.stdout, /loading model is off/);
    assert.equal((await saut(['lint', path.join(dir, 'skills', 'leaky')])).code, 1, 'a skill directory as the target is checked as that skill');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('report: the inventory is the main block; found-but-not-loaded and their findings are listed apart', async () => {
  const dir = await repo(FILES);
  try {
    const r = await buildReport([dir], { _: [] });
    assert.equal(r.totals.high, 0);
    // unreachable is a note (true, often intended): listed with the not-loaded file, never counted
    assert.ok(r.artifacts.find((a) => a.name === 'leaky').findings.some((f) => f.code === 'unreachable' && !f.loaded && f.note));
    const cc = r.inventory.items['claude-code'];
    const at = (f) => cc.find((x) => x.file === f);
    assert.equal(at('CLAUDE.md').when, 'start');
    assert.equal(at('.claude/hooks/start.sh').kind, 'hook-script');
    assert.match(at('.claude/settings.json').gate, /trust the folder/);
    assert.equal(at('.claude/skills/review/SKILL.md').when, 'start');
    assert.ok(r.inventory.notLoaded['claude-code'].includes('skills/leaky/SKILL.md'));
    assert.ok(r.inventory.notLoaded['claude-code'].includes('.opencode/agents/helper.md'));
    const md = toMarkdown(r);
    const order = ['## What Claude Code loads from this repository', '**In every session:**', '**Found, not loaded by Claude Code:**', '## Summary'].map((s) => md.indexOf(s));
    assert.ok(order.every((i) => i >= 0), md);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'the inventory comes before the findings');
    const v = r.views.find((x) => x.harness === 'codex');
    assert.equal(v.evaluated, true);
    assert.ok(v.notLoaded.includes('review'), 'Codex does not read .claude/skills');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a plugin repository: its skills load on install; a note there is shown, never fails the run', async () => {
  const dir = await repo({ ...FILES, '.claude-plugin/plugin.json': '{"name":"p"}\n' });
  try {
    const { diagnostics } = await runLint([dir], { _: [] });
    const leak = diagnostics.find((x) => x.code === 'unreachable');
    assert.notEqual(leak.loaded, false);
    assert.deepEqual(leak.loads.map((l) => `${l.harness}:${l.when}`).sort(), ['claude-code:on-install'], 'unreachable is a Claude Code claim');
    assert.equal(leak.note, true);
    assert.equal((await saut(['lint', dir])).code, 0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('harnesses without a loading model: findings pass through, the report says so', async () => {
  const dir = await repo(FILES);
  try {
    const { loading, loadingNote } = await runLint([dir], { _: [], harness: ['opencode'] });
    assert.equal(loading, null);
    assert.match(loadingNote, /no loading model yet for opencode/);
    const full = await buildReport([dir], { _: [] });
    const others = full.views.filter((v) => !['claude-code', 'codex'].includes(v.harness));
    assert.ok(others.every((v) => !v.evaluated));
    if (others.length) assert.match(toMarkdown(full), /not evaluated \(no loading model yet\)/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
