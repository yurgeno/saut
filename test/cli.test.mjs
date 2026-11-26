import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saut, PACK, CATALOG } from './helpers.mjs';

test('help / version / unknown command exit codes', async () => {
  assert.equal((await saut([])).code, 0);
  for (const v of [['version'], ['--version'], ['-V']]) assert.match((await saut(v)).stdout, /^\d+\.\d+\.\d+\n$/, v.join(' '));
  for (const h of [['--help'], ['-h'], ['help']]) assert.match((await saut(h)).stdout, /^SAUT — Surface Assurance Under Trust/, h.join(' '));
  assert.equal((await saut(['bogus'])).code, 2);
  assert.equal((await saut(['lint', '--nope'])).code, 2);
  assert.equal((await saut(['lint', '-x'])).code, 2, 'a short unknown flag is a usage error too');
});

test('argument validation: a flag without a value, a bad number, a bad date are usage errors', async () => {
  // Every one of these used to pass `undefined` on and change behaviour silently three
  // modules later (NaN runs, a dropped budget, a stack trace from .split on undefined).
  for (const flag of ['--harness', '--catalog', '--budget', '--runs', '--level', '--max-cost', '--out', '--model']) {
    const r = await saut(['lint', flag]);
    assert.equal(r.code, 2, flag);
    assert.match(r.stderr, new RegExp(`${flag} needs a value`), flag);
  }
  const nan = await saut(['lint', '--runs', 'abc']);
  assert.equal(nan.code, 2);
  assert.match(nan.stderr, /expected an integer in 1\.\.100, got "abc"/);
  assert.equal((await saut(['lint', '--runs', '0'])).code, 2, 'out of range');
  assert.equal((await saut(['lint', '--level', '9'])).code, 2, 'out of range');
  assert.equal((await saut(['lint', '--max-cost', '-1'])).code, 2, 'negative budget');
  assert.equal((await saut(['lint', '--port', '99999'])).code, 2, 'port out of range');
  const day = await saut(['cost', '--since', '2026-9-1']);
  assert.equal(day.code, 2);
  assert.match(day.stderr, /expected YYYY-MM-DD/);
  // a value that looks like the next flag is refused rather than swallowed
  const swallow = await saut(['lint', '--catalog', '--strict']);
  assert.equal(swallow.code, 2);
  assert.match(swallow.stderr, /--catalog needs a value/);
});

test('lint: text output, exit 1 on high findings, 0 on a clean skill', async () => {
  // a root skills/ folder without a plugin is loaded by no harness: shown, not counted
  const shown = await saut(['lint', PACK, '--catalog', CATALOG]);
  assert.equal(shown.code, 0, 'nothing in the pack is loaded from this folder');
  assert.match(shown.stdout, /not loaded/);
  const r = await saut(['lint', PACK, '--catalog', CATALOG, '--no-loading']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /skill fx-noallow .* — \d+ findings/);
  assert.match(r.stdout, /enforcement claude-code=grant · codex=prose/);
  const clean = await saut(['lint', path.join(PACK, 'skills', 'fx-clean'), '--catalog', CATALOG]);
  assert.equal(clean.code, 0);
  assert.match(clean.stdout, /clean/);
});

test('lint --json and --sarif are machine-readable', async () => {
  const j = JSON.parse((await saut(['lint', PACK, '--catalog', CATALOG, '--json', '--no-loading'])).stdout);
  assert.ok(Array.isArray(j.diagnostics) && j.diagnostics.length > 10);
  assert.ok(j.artifacts.some((a) => a.kind === 'agent' && a.name === 'fx-agent'));
  const s = JSON.parse((await saut(['lint', PACK, '--catalog', CATALOG, '--sarif', '--no-loading'])).stdout);
  assert.equal(s.version, '2.1.0');
  assert.equal(s.runs[0].tool.driver.name, 'saut');
  assert.ok(s.runs[0].results.some((r) => r.ruleId === 'secret-pattern' && r.level === 'error'), 'high → error');
  assert.ok(s.runs[0].results.some((r) => r.ruleId === 'dead-privilege' && r.level === 'note'), 'low → note');
});

test('lint --harness subset and --strict', async () => {
  const r = await saut(['lint', path.join(PACK, 'skills', 'fx-readonly'), '--catalog', CATALOG, '--harness', 'codex']);
  assert.match(r.stdout, /enforcement codex=prose\n/);
  assert.ok(!r.stdout.includes('claude-code='));
  // fx-readonly's findings are signals (a read-only CLAIM is read from prose): never counted, so --strict passes
  const strict = await saut(['lint', path.join(PACK, 'skills', 'fx-readonly'), '--catalog', CATALOG, '--strict']);
  assert.equal(strict.code, 0, 'signals never fail a run, not even under --strict');
  // a medium FACT (a tool name the harness does not know) fails under --strict only
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'saut-strict-'));
  try {
    await fs.mkdir(path.join(root, '.claude', 'skills', 'fx-unknown'), { recursive: true });
    await fs.writeFile(path.join(root, '.claude', 'skills', 'fx-unknown', 'SKILL.md'), '---\nname: fx-unknown\ndescription: Reads a file. Invoke: fx-unknown.\nallowed-tools: [Read, Frobnicate]\ndisable-model-invocation: true\n---\nRead the file.\n');
    // the older rules (--no-loading): a medium finding fails under --strict only
    assert.equal((await saut(['lint', root, '--no-loading'])).code, 0, 'a medium finding alone passes');
    assert.equal((await saut(['lint', root, '--strict', '--no-loading'])).code, 1, 'medium findings fail under --strict');
    // with the loading model, severity stops at medium until measured, so a medium fact fails the run
    await fs.writeFile(path.join(root, '.claude', 'settings.json'), '{"permissions":{"allow":["Bash"]}}');
    assert.equal((await saut(['lint', root])).code, 1, 'a medium fact fails the run');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('cost: table + --json; harnesses and tools registries print', async () => {
  const r = await saut(['cost', PACK, '--catalog', CATALOG]);
  assert.match(r.stdout, /cost passport \(estimate, listing per claude-code\)/);
  assert.match(r.stdout, /TOTAL/);
  const j = JSON.parse((await saut(['cost', PACK, '--catalog', CATALOG, '--json'])).stdout);
  assert.ok(j.lines.some((l) => l.artifact === 'fx-branches' && l.transitive.length));
  const h = await saut(['harnesses']);
  assert.match(h.stdout, /claude-code\s+Claude Code/);
  assert.match(h.stdout, /cursor .*registry-only/);
  const t = await saut(['tools', PACK, '--catalog', CATALOG]);
  assert.match(t.stdout, /mcp docs role=docs/);
  assert.match(t.stdout, /mcp__kb__write/);
});

test('passport: one JSON with findings, cost and matrix per artifact', async () => {
  const j = JSON.parse((await saut(['passport', path.join(PACK, 'skills', 'fx-clean'), '--catalog', CATALOG])).stdout);
  assert.equal(j.passports.length, 1);
  const p = j.passports[0];
  assert.deepEqual(p.findings, []);
  assert.ok(p.cost.alwaysOnTokens > 0);
  assert.ok(p.matrix.some((m) => m.harness === 'codex' && m.allowlist === 'prose'));
});

test('output larger than a pipe buffer arrives whole (exit waits for stdout to drain)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'saut-big-'));
  try {
    // enough findings to push --json well past the 64 KB a pipe holds
    for (let i = 0; i < 120; i++) {
      const dir = path.join(root, '.claude', 'skills', `fx-big-${i}`);
      await fs.mkdir(dir, { recursive: true });
      // a committed key (a fact, high) keeps the exit at 1 alongside the many signals
      await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: fx-big-${i}\ndescription: A skill with no allowlist that reads the tracker. Invoke: fx-big-${i}.\n---\n# fx-big-${i}\nFetch the jira ticket and fix the code it names.\nUse the key ghp_Q7vX2mLp9RtK4nWz8YbJ1cHs6DfG3uEa5kZq.\n`);
    }
    const r = await saut(['lint', root, '--json', '--no-loading']);
    assert.ok(r.stdout.length > 65536, `output is ${r.stdout.length} bytes — the test needs more than a pipe buffer`);
    const j = JSON.parse(r.stdout);
    assert.equal(j.artifacts.length, 120);
    assert.equal(r.code, 1, 'the exit code survives the wait');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
