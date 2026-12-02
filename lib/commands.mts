// CLI verbs: lint / cost / passport / harnesses / tools. Each verb is also a library
// function (the Studio server and the TAUT adapter call the same code).
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHarnesses } from './caps.mts';
import { costOf, estimateTokens, overBudget, validateBudgets } from './cost.mts';
import { lintArtifact, matrix, sortDiags, toSarif } from './lint.mts';
import { counted, explain, isLivePath, RULES } from './rules.mts';
import { active, applySuppressions, loadSuppressions, namesOf } from './suppress.mts';
import { deploymentOf, guidanceStatus, lintGuidance, lintModelTiers, localCatalogs, sandboxedAgents } from './guidance.mts';
import { applyFix, lineDiff } from './fix.mts';
import { discoverDetailed, loadAgent, toFileLines } from './skill.mts';
import { buildRegistry } from './tools.mts';
import { scan } from './scan.mts';
import { readUsage, usageFor, type UsageData } from './usage.mts';
import { catalogServers, detectTaut, lintWiring, previews, refine, type TautContext, type TautPreview } from './adapters/taut.mts';
import { runBench } from './bench/bench.mts';
import { MODEL_ID } from './bench/runners.mts';
import { newResultsDir } from './bench/results.mts';
import { startStudio } from './studio/server.mts';
import type { BenchResult } from './bench/types.mts';
import type { AgentArtifact, Artifact, Budgets, CostLine, Diagnostic, HarnessCaps, ToolRegistry } from './types.mts';
import { append, c, count, exists, fail, isDir, readText, rel, shownText, toJson } from './util.mts';
import type { Fetched } from './remote.mts';
import { scanWorkspace, type Surface } from './workspace.mts';
import { liveFindings, unitsOf, type Unit } from './copies.mts';
import { gateFindings, type LoadingGate } from './gate.mts';
import { extract } from './extract.mts';
import { FACT_IDS, runFacts } from './facts.mts';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const VERSION: string = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8')).version;

export interface Opts {
  _: string[];
  remote?: Fetched[];       // remote targets, already fetched into throwaway directories (remote.mts)
  noWorkspace?: boolean;    // skills and agents only (--no-workspace)
  noLoading?: boolean;      // findings not checked against the loading model (--no-loading)
  observations?: boolean;   // lint: show the E3 observations too (--observations)
  json?: boolean;
  sarif?: boolean;
  harness?: string[];
  catalog?: string;
  live?: boolean;
  exact?: boolean;
  budget?: string;
  strict?: boolean;        // exit 1 on medium too
  fix?: boolean;           // lint: print the mechanical fixes as a diff
  write?: boolean;         // lint --fix: apply the safe ones (+ review ones listed in --only)
  only?: string;           // lint --fix --write: rule codes whose review fixes may be written
  /** internal: a load already performed by the caller (passport reuses lint's) */
  preloaded?: { artifacts: Artifact[]; harnesses: HarnessCaps[]; taut: TautContext | null };
  taut?: string;           // TAUT engine dir (adapter); auto: SAUT_TAUT_ENGINE, ~/taut, ~/federation
  deployment?: string;     // TAUT deployment (project) when the pack has several
  noTaut?: boolean;        // force plain mode on a TAUT pack
  scan?: boolean;          // fold an installed content scanner's findings into the lint
  scanner?: string;        // pin one scanner id
  workspace?: string;      // a compiled TAUT workspace — reads its telemetry for the usage column
  since?: string;
  until?: string;
  // test bench
  level?: number;          // 1 compile · 2 + trigger · 3 + obedience · 4 + scenario graders (default 3)
  runs?: number;           // per case (default 1)
  model?: string;          // harness model override (default: the runner's cheap tier)
  judgeModel?: string;     // L4 LLM-grader model (default haiku)
  maxCost?: number;        // USD ceiling over Claude-reported costs
  landscape?: string;      // TAUT: a real landscape dir, COPIED into scratch (default: stub repos)
  case?: string;           // case name glob
  out?: string;            // results dir (default $SAUT_HOME/results/<name>--<hash>/<timestamp>)
  label?: string;          // bench: what this run is for, shown in the history
  pair?: string;           // bench: ties a before and an after
  keep?: boolean;          // keep the scratch workspace
  timeout?: number;        // seconds per run (default 300)
  port?: number;           // studio
  help?: boolean;
}

async function selectHarnesses(opts: Opts): Promise<HarnessCaps[]> {
  const all = await loadHarnesses();
  if (!opts.harness?.length) return [...all.values()];
  return opts.harness.map((id) => all.get(id) ?? fail(`unknown harness "${id}" (known: ${[...all.keys()].join(', ')})`));
}

async function readJsonFile(file: string): Promise<unknown> {
  try { return JSON.parse(await readText(file)); }
  catch (e) { return fail(`${file}: ${(e as Error).message}`); }
}

async function budgetsFor(targets: string[], opts: Opts): Promise<Budgets> {
  if (opts.budget) return validateBudgets(await readJsonFile(opts.budget), opts.budget);
  // saut.json next to the first target or in an ancestor
  let dir = path.resolve(targets[0] ?? '.');
  for (let i = 0; i < 6; i++) {
    const p = path.join(dir, 'saut.json');
    if (await exists(p)) return validateBudgets((await readJsonFile(p) as { budgets?: unknown })?.budgets, p);
    const up = path.dirname(dir); if (up === dir) break; dir = up;
  }
  return {};
}

export interface Loaded { artifacts: Artifact[]; harnesses: HarnessCaps[]; registry: ToolRegistry; agentsByName: Map<string, AgentArtifact>; taut: TautContext | null; tautFindings: Diagnostic[]; note: string | null; ignored: string[] }

export async function load(targets: string[], opts: Opts): Promise<Loaded> {
  if (!targets.length) targets = ['.'];
  const found = await discoverDetailed(targets);
  let artifacts = found.artifacts;
  const harnesses = await selectHarnesses(opts);
  let taut: TautContext | null = null;
  let note: string | null = null;
  const tautFindings: Diagnostic[] = [...found.failures];
  if (!opts.noTaut) {
    const det = await detectTaut(targets, { taut: opts.taut ?? null, deployment: opts.deployment ?? null });
    taut = det.ctx; note = det.note;
  }
  const registry = await buildRegistry({ catalog: taut ? null : opts.catalog, live: opts.live, start: path.resolve(targets[0]) });
  if (taut) {
    registry.servers = catalogServers(taut);
    const refined: Artifact[] = [];
    for (const a of artifacts) { const r = await refine(a, taut); refined.push(r.artifact); tautFindings.push(...r.findings); }
    artifacts = refined;
    // the engine's adapter records override the registry rows for the harnesses it ships
    for (const h of harnesses) {
      const c = taut.caps[h.id];
      if (c) { h.degradations = c.degradations; h.toolAllowlist = c.skillAllowlist as HarnessCaps['toolAllowlist']; h.agentAllowlist = c.agentAllowlist as HarnessCaps['agentAllowlist']; }
    }
  }
  const agentsByName = new Map<string, AgentArtifact>();
  for (const a of artifacts) if (a.kind === 'agent') agentsByName.set(a.name, a);
  // a TAUT pack's agents live in the catalog even when the target was one skill dir
  if (taut) for (const [name, entry] of taut.catalog.agents) if (!agentsByName.has(name)) agentsByName.set(name, (await refine(await loadAgent(entry.path), taut)).artifact as AgentArtifact);
  return { artifacts, harnesses, registry, agentsByName, taut, tautFindings, note, ignored: found.ignored };
}

// ---- lint ---------------------------------------------------------------------------
export async function runLint(targets: string[], opts: Opts): Promise<{ diagnostics: Diagnostic[]; artifacts: Artifact[]; surfaces: Surface[]; harnesses: HarnessCaps[]; taut: TautContext | null; note: string | null; ignored: string[]; scanNote?: string | null; scanners?: string[]; loading: LoadingGate | null; loadingNote: string | null }> {
  const { artifacts, harnesses, registry, agentsByName, taut, tautFindings, note, ignored } = await load(targets, opts);
  const diagnostics: Diagnostic[] = [...tautFindings];
  const local = await localCatalogs(harnesses);
  const dep = taut ? await deploymentOf(taut) : null;
  const sandboxed = sandboxedAgents(dep);
  for (const a of artifacts) {
    let ds = lintArtifact(a, { harnesses, registry, agentsByName });
    if (taut) {
      // the adapter judges the wiring against the real catalog — drop the generic shape checks
      ds = ds.filter((x) => !x.code.startsWith('taut-'));
      ds.push(...lintWiring(a, taut));
    }
    ds.push(...lintGuidance(a, { harnesses, local, taut, sandboxed }));
    append(diagnostics, toFileLines(ds, a));
  }
  if (dep) append(diagnostics, lintModelTiers(dep, harnesses, local));
  // the rest of the agent workspace: hooks, MCP, settings, instructions, commands, manifests, code
  const roots = taut ? [taut.packRoot] : (targets.length ? targets : ['.']);
  const ws = opts.noWorkspace ? { surfaces: [] as Surface[], diagnostics: [] as Diagnostic[] } : await scanWorkspace(roots);
  append(diagnostics, ws.diagnostics);
  const surfaced = new Set(ws.surfaces.map((s) => s.path));
  const ignoredNow = ignored.filter((p) => !surfaced.has(p));
  let scanNote: string | null = null;
  let scanners: string[] = [];
  if (opts.scan) {
    const target = taut ? taut.packRoot : path.resolve(targets[0] ?? '.');
    const r = await scan(target, { scanner: opts.scanner });
    append(diagnostics, r.diagnostics);
    scanNote = r.note; scanners = r.ran;
  }
  // v2: with a loading model, the rules with a passport (lib/facts.mts) produce the facts; what the
  // older rules say under the same codes is replaced, everything else they say is an observation
  const gated = await gateFindings(diagnostics, { targets, harnesses: harnesses.map((h) => h.id), taut: !!taut, off: opts.noLoading });
  if (gated.gate) {
    const g = gated.gate;
    const discovered: { rel: string; kind: string }[] = [];
    for (const a of artifacts) { const r = await g.relOf(a.path); if (r !== null) discovered.push({ rel: r, kind: a.kind }); }
    for (const s of ws.surfaces) { const r = await g.relOf(s.path); if (r !== null) discovered.push({ rel: r, kind: s.kind }); }
    // paths as the scanner names them (the root as given, not its real path), so facts and files line up
    const xm = await extract({ root: g.model.root, model: g.model, evaluated: g.evaluated, discovered });
    // (a signal under a fact's code is the older inference, a different claim: it stays an observation)
    const kept = gated.diagnostics.filter((x) => !FACT_IDS.has(x.code) || x.signal).map((x) => (x.code === 'load-failed' ? x : { ...x, observation: true }));
    // a fact keeps the mechanical fix the older rule offered for the same finding
    const fixes = gated.diagnostics.filter((x) => x.autofix && FACT_IDS.has(x.code));
    const facts = runFacts(xm).map((f) => { const o = fixes.find((x) => x.code === f.code && path.resolve(x.path) === path.resolve(f.path)); return o ? { ...f, autofix: o.autofix } : f; });
    diagnostics.length = 0;
    append(append(diagnostics, kept), facts);
  } else if (taut) {
    // A TAUT pack is a source, not what a harness loads, so there is no loading model and no fact rule runs.
    // What is certain here is the wiring checked against the pack's catalog; what the older rules infer from
    // wording is an observation, as everywhere else (the compiled workspace is where the facts are read).
    const all = diagnostics.map((x) => (RULES[x.code]?.category === 'taut' || x.code === 'load-failed' ? x : { ...x, observation: true }));
    diagnostics.length = 0;
    append(diagnostics, all);
  }
  // saut.json suppressions: marked, not dropped; a stale one is reported
  const suppressions = await loadSuppressions(taut ? taut.packRoot : path.resolve(targets[0] ?? '.'));
  // linting part of what saut.json covers: only the linted artifacts' entries can be unused
  const scope = suppressions.file ? path.dirname(suppressions.file) : null;
  const whole = !scope || (targets.length ? targets : ['.']).some((t) => { const r = path.relative(path.resolve(t), scope); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); });
  // a workspace file is suppressed by its path relative to the saut.json (".claude/settings.json")
  const names = namesOf(artifacts);
  const base = scope ?? path.resolve(roots[0]);
  for (const s of ws.surfaces) names.set(s.path, path.relative(base, s.path).split(path.sep).join('/'));
  const marked = applySuppressions(diagnostics, names, suppressions, whole ? {} : { only: new Set([...names.values()]) });
  // tests, fixtures, examples and demos are not what the repository's users load: marked, not counted
  const rootsAbs = roots.map((r) => path.resolve(r));
  const liveOf = (p: string) => { const r = rootsAbs.find((x) => p === x || p.startsWith(x + path.sep)); return isLivePath((r ? path.relative(r, p) : p).split(path.sep).join('/')); };
  const explained = explain(marked).map((x) => (liveOf(x.path) ? x : { ...x, live: false }));
  return { diagnostics: sortDiags(explained), artifacts, surfaces: ws.surfaces, harnesses, taut, note, ignored: ignoredNow, scanNote, scanners, loading: gated.gate, loadingNote: gated.note ?? (taut ? 'a TAUT pack is a source, not what a harness loads: the wiring checks count, the older rules are observations (--observations); lint the compiled workspace for what the harness loads' : null) };
}

export async function cmdLint(opts: Opts): Promise<number> {
  if (opts.write && !opts.fix) { process.stderr.write('saut: --write applies fixes — use it with --fix\n'); return 2; }
  if (opts.fix) return cmdFix(opts);
  const all = await runLint(opts._, opts);
  const { artifacts, surfaces, harnesses, taut, note, ignored, scanNote, scanners, loading, loadingNote } = all;
  // observations (E3) are shown only on request; they never count
  const hiddenObs = opts.observations ? 0 : all.diagnostics.filter((x) => x.observation && !x.suppressed).length;
  const diagnostics = opts.observations ? all.diagnostics : all.diagnostics.filter((x) => !x.observation);
  const root = path.resolve(taut ? taut.packRoot : opts._[0] ?? '.');
  const { units, other } = unitsOf(artifacts, surfaces, diagnostics, (p) => path.relative(root, p).split(path.sep).join('/') || path.basename(p));
  // one verdict for every output format — a CI job that adds --json must not stop catching
  // "the target matched nothing"
  const live = active(diagnostics);
  const facts = diagnostics.filter(counted);
  const found = artifacts.length + surfaces.length;
  const exit = !found ? 1
    // with a loading model severity stops at medium until a rule is measured, so medium fails the run
    : facts.some((x) => x.severity === 'high') || ((opts.strict || !!loading) && facts.some((x) => x.severity === 'medium')) ? 1 : 0;
  const remote = opts.remote?.length === 1 && opts._.length === 1 ? opts.remote[0] : null;
  if (opts.sarif) { process.stdout.write(toJson(remote
    ? toSarif(diagnostics, VERSION, remote.root, { repositoryUri: remote.spec.url, revisionId: remote.commit, ...(remote.spec.ref ? { branch: remote.spec.ref } : {}) })
    : toSarif(diagnostics, VERSION, path.resolve(opts._[0] ?? '.'))) + '\n'); }
  else if (opts.json) {
    process.stdout.write(toJson({
      version: VERSION, ...(opts.remote?.length ? { sources: opts.remote.map(sourceOf) } : {}),
      artifacts: artifacts.map((a) => ({ kind: a.kind, name: a.name, path: a.path })),
      surfaces: surfaces.map(surfaceJson),
      copies: units.filter((u) => u.paths.length > 1).map((u) => ({ kind: u.kind, name: u.name, identical: u.identical, paths: u.paths })),
      ignored, diagnostics,
    }) + '\n');
  }
  else {
    if (!found) process.stdout.write('no skills, agents or agent workspace files found\n');
    // a target that is not a skill, an agent or a directory was silently dropped before
    for (const p of ignored) process.stdout.write(c.yellow(`ignored ${rel(p)} — not a SKILL.md, an agent .md, a workspace file, or a directory\n`));
    if (taut) process.stdout.write(c.dim(`TAUT pack ${rel(taut.packRoot)} · engine ${rel(taut.engine)}${taut.engineCommit ? ` @${taut.engineCommit}` : ''}${taut.project ? ` · deployment ${taut.project.name}` : ''} — engine-parsed frontmatter, wiring checked against the catalog\n`));
    else if (note) process.stdout.write(c.dim(shownText(note) + '\n'));
    for (const f of opts.remote ?? []) process.stdout.write(c.dim(`remote ${f.spec.url}${f.spec.ref ? ` #${f.spec.ref}` : ''} @ ${f.commit.slice(0, 12)}${f.spec.subpath ? ` · ${f.spec.subpath}` : ''} — fetched read-only, removed after the run\n`));
    if (scanners?.length) process.stdout.write(c.dim(`content scan: ${scanners.join(', ')}\n`));
    if (scanNote) process.stdout.write(c.yellow(shownText(scanNote) + '\n'));
    if (loading) process.stdout.write(c.dim(`loading model: ${loading.evaluated.join(', ')} — facts only; a finding on a file they do not load from this folder is shown as not loaded and not counted (--no-loading counts it)${loading.notEvaluated.length ? `; not evaluated: ${loading.notEvaluated.join(', ')}` : ''}\n`));
    else if (loadingNote) process.stdout.write(c.dim(shownText(loadingNote) + '\n'));
    const byArtifact = new Map(artifacts.map((a) => [a.path, a]));
    const printUnit = (u: Unit, label: string) => {
      const n = u.findings.filter((f) => !f.d.suppressed && !f.d.note).length, nn = u.findings.filter((f) => !f.d.suppressed && f.d.note).length, s = u.findings.length - n - nn;
      const copies = u.paths.length > 1 ? c.dim(` · ${u.paths.length} copies${u.identical ? ', identical' : ', they differ'}: ${u.paths.map(rel).join(', ')}`) : ` ${c.dim(rel(u.paths[0]))}`;
      process.stdout.write(`${c.bold(label)}${copies} — ${n ? count(n, 'finding') : c.green('clean')}${nn ? c.dim(`, ${count(nn, 'note')}`) : ''}${s ? c.dim(` (${s} suppressed)`) : ''}\n`);
      const told = new Set<string>();   // the rule-level advice once per unit; a concrete autofix every time
      for (const f of u.findings.filter((y) => y.d.suppressed)) process.stdout.write(c.dim(`  suppressed ${f.d.code}${f.d.line ? `:${f.d.line}` : ''} — ${f.d.suppressed!.reason}\n`));
      for (const f of u.findings.filter((y) => !y.d.suppressed)) {
        const x = f.d;
        const sev = x.note ? c.dim('note  ') : x.signal ? c.dim('signal') : x.severity === 'high' ? c.red('high  ') : x.severity === 'medium' ? c.yellow('medium') : x.severity === 'low' ? 'low   ' : c.dim('info  ');
        const where = u.paths.length > 1 && f.paths.length < u.paths.length ? c.dim(` (in ${f.paths.map(rel).join(', ')})`) : '';
        const file = u.surface && x.path !== u.paths[0] ? c.dim(` ${rel(x.path)}`) : '';
        process.stdout.write(`  ${sev} ${x.code}${x.loaded === false ? c.dim(' (not loaded)') : x.live === false ? c.dim(' (test/example file)') : ''}${x.harness ? c.dim(` [${x.harness}]`) : ''}${file}${x.line ? c.dim(`:${x.line}`) : ''} — ${shownText(x.message)}${x.precedent ? c.dim(` (${x.precedent})`) : ''}${where}\n`);
        // why this severity — shown where it is a claim worth checking (high/medium); JSON has it always
        if (x.evidence && (x.severity === 'high' || x.severity === 'medium'))
          for (const e of x.evidence) process.stdout.write(c.dim(`         ${e.found ? '+' : '-'} ${e.says}${e.line ? ` — line ${e.line}` : ''}${e.quote ? `: "${shownText(e.quote)}"` : ''}\n`));
        if (x.autofix) process.stdout.write(c.dim(`         → ${x.autofix.label} (saut lint --fix)\n`));
        else if (x.fix && !told.has(x.code)) process.stdout.write(c.dim(`         → ${x.fix}\n`));
        told.add(x.code);
      }
    };
    for (const u of units.filter((x) => !x.surface)) {
      printUnit(u, `${u.kind} ${u.name}`);
      const m = matrix(byArtifact.get(u.paths[0])!, harnesses);
      process.stdout.write(`  ${c.dim('enforcement')} ${m.map((r) => `${r.harness}=${r.allowlist}`).join(' · ')}\n`);
    }
    // the workspace: only what has findings is printed; the rest is counted
    const ws = units.filter((x) => x.surface);
    if (ws.length) {
      const withFindings = ws.filter((u) => u.findings.length > 0);
      const k = (kind: string) => surfaces.filter((s) => s.kind === kind).length;
      const hooks = surfaces.reduce((n, s) => n + s.hooks.length, 0), mcp = surfaces.reduce((n, s) => n + s.mcp.length, 0);
      process.stdout.write(`\n${c.bold('workspace')} ${c.dim(`— ${count(surfaces.length, 'file')}: ${([['instruction file', k('instructions')], ['command', k('command')], ['settings file', k('settings')], ['hook file', k('hooks')], ['manifest', k('manifest')], ['MCP file', k('mcp')], ['code module', k('code')]] as [string, number][]).filter(([, v]) => v).map(([n, v]) => count(v, n)).join(' · ')}${hooks ? ` · ${count(hooks, 'hook')}` : ''}${mcp ? ` · ${count(mcp, 'MCP server')}` : ''}`)}\n`);
      for (const u of withFindings) printUnit(u, u.paths.length > 1 ? `${u.kind} ${u.name}` : u.kind);
      const clean = ws.length - withFindings.length;
      if (clean) process.stdout.write(c.dim(`  ${count(clean, 'other workspace file')} without findings (saut report lists them all)\n`));
    }
    // findings about saut.json itself (a stale or invalid suppression) and a pack's model ladder
    for (const x of other.filter((y) => !y.suppressed)) process.stdout.write(`${c.yellow(x.severity.padEnd(6))} ${x.code} ${c.dim(rel(x.path))} — ${shownText(x.message)}\n`);
    const uniq = liveFindings(units, other);
    const fx = uniq.filter(counted);
    const hi = fx.filter((x) => x.severity === 'high').length;
    const med = fx.filter((x) => x.severity === 'medium').length;
    const low = fx.filter((x) => x.severity === 'low' || x.severity === 'info').length;
    const notLoaded = uniq.filter((x) => x.loaded === false && !x.signal && !x.note).length;
    const notes = uniq.filter((x) => x.note && x.live !== false && x.loaded !== false).length;
    const sig = uniq.filter((x) => x.signal && x.live !== false && x.loaded !== false).length, notLive = uniq.filter((x) => x.live === false && x.loaded !== false).length;
    const sup = diagnostics.length - live.length;
    const repeated = live.length - uniq.length;
    const named = units.filter((u) => !u.surface).length;
    if (found) process.stdout.write(`\n${count(named, 'skill or agent', 'skills and agents')}${named !== artifacts.length ? ` (${count(artifacts.length, 'file')})` : ''}, ${count(surfaces.length, 'workspace file')} — ${count(fx.length, 'finding')} (${hi} high, ${med} medium, ${low} low)${notes ? `, ${count(notes, 'note')} (true, often intended; not counted)` : ''}${sig ? `, ${count(sig, 'signal')} to look at` : ''}${notLoaded ? c.dim(`, ${notLoaded} on files not loaded by ${loading!.evaluated.join(' or ')}`) : ''}${notLive ? c.dim(`, ${notLive} in tests or examples`) : ''}${repeated ? c.dim(`, ${repeated} more repeated in copies`) : ''}${sup ? `, ${sup} suppressed in saut.json` : ''}${hiddenObs ? c.dim(`; ${hiddenObs} observations from wording or code not shown (--observations)`) : ''}\n`);
  }
  return exit;
}

// ---- lint --fix: the mechanical fixes as a diff; --write applies them and re-lints ---------
function lintExit(ds: Diagnostic[], found: number, opts: Opts): number {
  ds = active(ds);
  return !found ? 1 : ds.some((x) => x.severity === 'high') || (opts.strict && ds.some((x) => x.severity === 'medium')) ? 1 : 0;
}

async function cmdFix(opts: Opts): Promise<number> {
  const { diagnostics, artifacts } = await runLint(opts._, opts);
  const known = new Set(artifacts.map((a) => a.path));        // write only files the walk found
  const only = new Set((opts.only ?? '').split(',').map((x) => x.trim()).filter(Boolean));
  const unknown = [...only].filter((x) => !Object.hasOwn(RULES, x));
  if (unknown.length) { process.stderr.write(`--only: no rule ${unknown.map((x) => `"${x}"`).join(', ')} — see docs/RULES.md\n`); return 2; }
  const byPath = new Map<string, Diagnostic[]>();
  for (const x of diagnostics) if (x.autofix && !x.suppressed && known.has(x.path)) byPath.set(x.path, [...(byPath.get(x.path) ?? []), x]);
  const files: { path: string; applied: string[]; skipped: { fix: string; reason: string }[]; diff: string; written: boolean }[] = [];
  for (const [file, ds] of byPath) {
    const before = await readText(file);
    let text = before;
    const applied: string[] = [], skipped: { fix: string; reason: string }[] = [];
    const seen = new Set<string>();
    for (const x of ds) {
      const key = JSON.stringify(x.autofix);
      if (seen.has(key)) continue;                              // two findings, one fix
      seen.add(key);
      // a review fix is shown in the preview but written only when its rule is named
      if (opts.write && x.autofix!.safety === 'review' && !only.has(x.code)) {
        skipped.push({ fix: x.autofix!.label, reason: `review — check the diff, then --only ${x.code}` });
        continue;
      }
      const r = applyFix(text, x.autofix!);
      if (r.ok) { if (r.text !== text) applied.push(x.autofix!.label + (x.autofix!.safety === 'review' ? ' (review)' : '')); text = r.text; }
      else skipped.push({ fix: x.autofix!.label, reason: r.reason ?? 'refused' });
    }
    let written = false;
    if (opts.write && text !== before) {
      if ((await fs.lstat(file)).isSymbolicLink()) skipped.push({ fix: 'write', reason: 'the file is a symlink — not written' });
      else { await fs.writeFile(file, text); written = true; }
    }
    files.push({ path: file, applied, skipped, diff: lineDiff(before, text), written });
  }
  const after = opts.write && files.some((f) => f.written) ? (await runLint(opts._, opts)).diagnostics : diagnostics;
  if (opts.json) {
    process.stdout.write(JSON.stringify({ version: VERSION, write: !!opts.write, files: files.map((f) => ({ ...f })), remaining: active(after).length }, null, 2) + '\n');
    return lintExit(after, artifacts.length, opts);
  }
  if (!files.length) process.stdout.write('no mechanical fixes for these findings — see the advice under each one in `saut lint`\n');
  for (const f of files) {
    process.stdout.write(`${c.bold(rel(f.path))} — ${count(f.applied.length, 'fix', 'fixes')}${f.written ? c.green(' written') : ''}\n`);
    for (const a of f.applied) process.stdout.write(`  ${c.green('✓')} ${a}\n`);
    for (const k of f.skipped) process.stdout.write(`  ${c.yellow('–')} ${k.fix} ${c.dim(`— ${k.reason}`)}\n`);
    if (f.diff) process.stdout.write(f.diff.split('\n').map((l) => `    ${l.startsWith('+') ? c.green(l) : l.startsWith('-') ? c.red(l) : c.dim(l)}`).join('\n') + '\n');
  }
  const total = files.reduce((n, f) => n + f.applied.length, 0);
  if (opts.write) process.stdout.write(`\n${count(total, 'fix', 'fixes')} applied · ${count(active(diagnostics).length, 'finding')} before → ${active(after).length} after\n`);
  else if (total) process.stdout.write(c.dim(`\n${count(total, 'fix', 'fixes')} available — nothing written. --write applies the safe ones; a review fix also needs --only <rule>\n`));
  return lintExit(after, artifacts.length, opts);
}

// ---- guidance: how old the vendor guidance is, and what this machine says against it ------
// A harness CLI's version, read the way a person would (`<bin> --version`), bounded in time.
async function cliVersion(bin: string): Promise<string | null> {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 5000, maxBuffer: 64 * 1024 }, (err, out) => resolve(err ? null : (String(out).match(/\d+\.\d+\.\d+/)?.[0] ?? null)));
  });
}
const older = (a: string, b: string) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
};

export async function cmdGuidance(opts: Opts): Promise<number> {
  const harnesses = [...(await loadHarnesses()).values()].filter((h) => !opts.harness?.length || opts.harness.includes(h.id));
  const status = guidanceStatus(harnesses);
  const local = await localCatalogs(harnesses);
  const drift: { harness: string; kind: string; model?: string; detail: string }[] = [];
  const clis: Record<string, string | null> = {};
  for (const h of harnesses) {
    if (!h.models) continue;
    const l = local.get(h.id);
    if (l) {
      const reg = new Map(h.models.catalog.map((m) => [m.id, m]));
      for (const [slug, m] of l.models) if (m.listed && !reg.has(slug))
        drift.push({ harness: h.id, kind: 'new-in-local', model: slug, detail: `listed by the local catalog (fetched ${l.fetchedAt ?? '?'}) but unknown to the registry` });
      for (const m of h.models.catalog) {
        const lm = l.models.get(m.id);
        if ((m.status === 'current' || m.status === 'previous') && !lm)
          drift.push({ harness: h.id, kind: 'missing-in-local', model: m.id, detail: `the registry lists it as ${m.status}; the local catalog does not` });
        else if (lm && m.efforts.length && lm.efforts.join(',') !== m.efforts.join(','))
          drift.push({ harness: h.id, kind: 'efforts', model: m.id, detail: `effort levels: registry ${m.efforts.join(', ')} · local ${lm.efforts.join(', ')}` });
      }
    }
    const bin = h.runner?.cmd[0];
    if (bin) {
      const v = await cliVersion(bin);
      clis[h.id] = v;
      if (v) for (const m of h.models.catalog) if (m.minCli && older(v, m.minCli))
        drift.push({ harness: h.id, kind: 'cli-too-old', model: m.id, detail: `needs ${bin} ${m.minCli} or newer; this machine has ${v}` });
    }
  }
  const bad = status.stale || drift.length > 0;
  if (opts.json) {
    process.stdout.write(JSON.stringify({ version: VERSION, status, local: Object.fromEntries([...local].map(([k, v]) => [k, v ? { file: v.file, fetchedAt: v.fetchedAt, clientVersion: v.clientVersion, models: v.models.size } : null])), clis, drift }, null, 2) + '\n');
    return bad ? 1 : 0;
  }
  process.stdout.write(`${c.bold('vendor guidance')} — verified ${status.verifiedAt} (${count(status.ageDays, 'day')} ago; re-verify after ${status.maxAgeDays})${status.stale ? c.yellow(' — STALE') : c.green(' — current')}\n`);
  for (const p of status.parts) process.stdout.write(`  ${p.stale ? c.yellow('stale ') : c.green('ok    ')} ${p.what} ${c.dim(`verified ${p.verifiedAt} · ${p.sources.length} source(s)`)}\n`);
  for (const h of harnesses) {
    if (!h.models) continue;
    const l = local.get(h.id);
    const cli = h.runner ? (clis[h.id] ? `${h.runner.cmd[0]} ${clis[h.id]}` : `${h.runner.cmd[0]} not found`) : 'no CLI';
    process.stdout.write(`${c.bold(h.title)} ${c.dim(`· ${cli}${l ? ` · local catalog ${rel(l.file)} (fetched ${l.fetchedAt ?? '?'}, ${l.models.size} models)` : h.models.localCatalog ? ' · no local catalog' : ''}`)}\n`);
    for (const d of drift.filter((x) => x.harness === h.id)) process.stdout.write(`  ${c.yellow(d.kind.padEnd(16))} ${d.model ?? ''} ${c.dim('— ' + d.detail)}\n`);
  }
  if (!drift.length) process.stdout.write(c.dim('no drift between the registry and this machine\n'));
  return bad ? 1 : 0;
}

export const surfaceJson = (s: Surface) => ({ kind: s.kind, harness: s.harness, path: s.path, note: s.note, tokens: s.tokens, hooks: s.hooks.map((h) => ({ event: h.event, matcher: h.matcher, type: h.type, command: h.command, url: h.url })), mcp: s.mcp.map((m) => ({ name: m.name, transport: m.transport, command: m.command, url: m.url })), reachedBy: s.reachedBy, via: s.via, error: s.error });
const sourceOf = (f: Fetched) => ({ url: f.spec.url, ref: f.spec.ref, commit: f.commit, path: f.spec.subpath || null });

// ---- cost ---------------------------------------------------------------------------
export async function runCost(targets: string[], opts: Opts): Promise<{ lines: { line: CostLine; over: string[]; artifact: Artifact }[]; harness: HarnessCaps | null; budgets: Budgets; usage: UsageData | null }> {
  const pre = opts.preloaded;
  const { artifacts, harnesses, agentsByName } = pre
    ? { artifacts: pre.artifacts, harnesses: pre.harnesses, agentsByName: new Map(pre.artifacts.filter((a) => a.kind === 'agent').map((a) => [a.name, a as AgentArtifact])) }
    : await load(targets, opts);
  const harness = harnesses.length === 1 ? harnesses[0] : harnesses.find((h) => h.id === 'claude-code') ?? null;
  const budgets = await budgetsFor(targets, opts);
  const lines = [];
  for (const a of artifacts) {
    const line = await costOf(a, { harness, exact: !!opts.exact, agentsByName: agentsByName as Map<string, Artifact> });
    lines.push({ line, over: overBudget(line, a, budgets), artifact: a });
  }
  const usage = opts.workspace ? await readUsage(opts.workspace, { since: opts.since, to: opts.until }) : null;
  return { lines, harness, budgets, usage };
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export async function cmdCost(opts: Opts): Promise<number> {
  const { lines, harness, budgets, usage } = await runCost(opts._, opts);
  if (opts.json) { process.stdout.write(toJson({ version: VERSION, ...(opts.remote?.length ? { sources: opts.remote.map(sourceOf) } : {}), harness: harness?.id ?? null, budgets, usage: usage ? { workspace: usage.workspace, days: usage.days, from: usage.from, to: usage.to, probes: usage.probes, pathsRecorded: usage.pathsRecorded } : null, lines: lines.map((l) => ({ ...l.line, over: l.over, usage: usageFor(usage, l.artifact.name) })) }) + '\n'); return lines.some((l) => l.over.length) ? 1 : 0; }
  if (!lines.length) { process.stdout.write('no skills or agents found\n'); return 1; }
  const method = lines[0].line.method;
  process.stdout.write(`${c.bold('cost passport')} ${c.dim(`(${method}${harness ? `, listing per ${harness.id}` : ''})`)}\n`);
  process.stdout.write(`  ${'artifact'.padEnd(28)} ${'always-on'.padStart(10)} ${'on-invoke'.padStart(10)} ${'transitive'.padStart(10)}${usage ? `${'used'.padStart(10)}` : ''}\n`);
  let on = 0, inv = 0;
  for (const { line, over, artifact } of lines) {
    const tr = line.transitive.reduce((s, t) => s + t.tokens, 0);
    on += line.alwaysOnTokens; inv += line.invokeTokens + tr;
    const u = usageFor(usage, line.artifact);
    const uText = u ? `${u.allow}${u.deny ? `/${u.deny}⊘` : ''}` : '0';
    const uCol = usage ? ' '.repeat(Math.max(0, 10 - uText.length)) + (u ? (u.allow ? uText : c.yellow(uText)) : c.dim(uText)) : '';
    process.stdout.write(`  ${`${artifact.kind === 'agent' ? '@' : ''}${line.artifact}`.padEnd(28)} ${k(line.alwaysOnTokens).padStart(10)} ${k(line.invokeTokens).padStart(10)} ${(tr ? '+' + k(tr) : '').padStart(10)}${uCol}${over.length ? '  ' + c.yellow('over: ' + over.join('; ')) : ''}\n`);
    for (const t of line.transitive) process.stdout.write(`  ${c.dim(`  ↳ ${t.name}`.padEnd(28))} ${''.padStart(10)} ${''.padStart(10)} ${k(t.tokens).padStart(10)}\n`);
  }
  process.stdout.write(`  ${'TOTAL'.padEnd(28)} ${k(on).padStart(10)} ${k(inv).padStart(10)}\n`);
  process.stdout.write(c.dim(`  always-on = name + description, paid in every session; on-invoke = body (+ wired agents / referenced files). ${method === 'estimate' ? 'Estimates — run with --exact (ANTHROPIC_API_KEY) for API-counted tokens.' : 'Counted by the Claude token-counting API.'}\n`));
  if (usage) {
    process.stdout.write(c.dim(`  used = invocations recorded by ${rel(usage.workspace)} over ${usage.days} day(s)${usage.from ? ` (${usage.from}…${usage.to})` : ''}; ⊘ = denied${usage.probes ? `; ${usage.probes} self-test probe row(s) excluded` : ''}. Local telemetry, never sent anywhere.\n`));
    // A zero is only evidence of disuse if the path a human uses was being watched.
    if (!usage.pathsRecorded) process.stdout.write(c.yellow(`  ! this workspace's telemetry predates per-path recording: direct /slash invocations were never logged, so a "0" here means NOT RECORDED, not unused. Update the workspace to a gate that records both paths.\n`));
  }
  else if (opts.workspace) process.stdout.write(c.yellow(`  no telemetry under ${rel(path.resolve(opts.workspace))}/memory/telemetry\n`));
  return lines.some((l) => l.over.length) ? 1 : 0;
}

// ---- passport (lint + cost + matrix in one JSON) ---------------------------------------
export async function cmdPassport(opts: Opts): Promise<number> {
  // One load: runLint + runCost would each discover the tree, import the TAUT engine and
  // refine every artifact again.
  const { diagnostics, artifacts, harnesses, taut } = await runLint(opts._, opts);
  const { lines } = await runCost(opts._, { ...opts, preloaded: { artifacts, harnesses, taut } });
  const out = [];
  for (const a of artifacts) {
    const compiled: (Omit<TautPreview, 'content'> & { tokens: number })[] = taut
      ? (await previews(a, taut)).map((p) => ({ harness: p.harness, id: p.id, bytes: p.bytes, transform: p.transform, degradations: p.degradations, tokens: estimateTokens(p.content) }))
      : [];
    out.push({
      kind: a.kind, name: a.name, path: a.path,
      findings: diagnostics.filter((x) => x.path === a.path),
      cost: lines.find((l) => l.artifact.path === a.path)?.line ?? null,
      matrix: matrix(a, harnesses),
      ...(taut ? { compiled } : {}),
    });
  }
  process.stdout.write(toJson({ version: VERSION, ...(opts.remote?.length ? { sources: opts.remote.map(sourceOf) } : {}), taut: taut ? { packRoot: taut.packRoot, engine: taut.engine, engineCommit: taut.engineCommit, deployment: taut.project?.name ?? null } : null, passports: out }) + '\n');
  return 0;
}

// ---- preview (TAUT compile preview of one artifact on one harness) --------------------
export async function cmdPreview(opts: Opts): Promise<number> {
  const name = opts._[0];
  if (!name) { process.stderr.write('saut preview <skill-or-agent name> --harness <id> [--taut <engine>] [--deployment <n>]\n'); return 2; }
  const { artifacts, taut } = await load([opts._[1] ?? '.'], opts);
  if (!taut) { process.stderr.write('preview needs a TAUT pack and engine (not a TAUT pack here, or no engine: --taut <dir> / SAUT_TAUT_ENGINE)\n'); return 2; }
  const a = artifacts.find((x) => x.name === name);
  if (!a) { process.stderr.write(`"${name}" not found under ${opts._[1] ?? '.'}\n`); return 2; }
  const hs = opts.harness?.length ? opts.harness : taut.harnessIds;
  const all = (await previews(a, taut)).filter((p) => hs.includes(p.harness));
  if (opts.json) { process.stdout.write(JSON.stringify(all, null, 2) + '\n'); return 0; }
  for (const p of all) {
    process.stdout.write(`${c.bold(`── ${p.harness} → ${p.id || '(render error)'}`)} ${c.dim(`${p.bytes} bytes · ~${estimateTokens(p.content)} tok · ${p.transform}`)}\n`);
    for (const d of p.degradations) process.stdout.write(`${c.yellow('   degradation')} ${d.id}: ${d.text}\n`);
    if (all.length === 1 || opts.harness?.length === 1) process.stdout.write(p.content + (p.content.endsWith('\n') ? '' : '\n'));
  }
  if (all.length > 1 && !(opts.harness?.length === 1)) process.stdout.write(c.dim('(pass --harness <id> to print the compiled bytes)\n'));
  return 0;
}

// ---- registries -----------------------------------------------------------------------
export async function cmdHarnesses(opts: Opts): Promise<number> {
  const hs = [...(await loadHarnesses()).values()];
  if (opts.json) { process.stdout.write(JSON.stringify(hs, null, 2) + '\n'); return 0; }
  for (const h of hs) {
    process.stdout.write(`${c.bold(h.id.padEnd(12))} ${h.title}${h.runner ? '' : c.dim('  (registry-only, no runner)')}\n`);
    process.stdout.write(`  skills: ${h.skillsDirs.join(', ')} (invoked by ${h.skillInvocation ?? 'not measured'}) · agents: ${h.agentsDir ?? '—'} (${h.agentFormat}) · builtin tools: ${h.builtinTools.length}\n`);
    process.stdout.write(`  allowlist: skills=${h.toolAllowlist} agents=${h.agentAllowlist} · deny: ${h.denyMechanism ?? '—'}\n`);
    process.stdout.write(`  listing: ${h.listing.budget}${h.listing.descCap ? ` · desc cap ${h.listing.descCap}` : ''} · mcp names: ${h.mcpToolNaming}\n`);
    for (const dg of h.degradations) process.stdout.write(`  ${c.dim(dg.id)} ${dg.text}\n`);
  }
  return 0;
}

export async function cmdTools(opts: Opts): Promise<number> {
  const reg = await buildRegistry({ catalog: opts.catalog, live: opts.live, start: path.resolve(opts._[0] ?? '.') });
  // a CI job running `saut tools --live` to prove the catalog is wired must FAIL when a
  // server did not answer — the failure used to hide inside a `source` string
  const failed = reg.servers.filter((s) => s.liveFailed);
  if (opts.json) { process.stdout.write(JSON.stringify(reg, null, 2) + '\n'); return failed.length ? 1 : 0; }
  for (const [h, tools] of Object.entries(reg.builtin)) if (tools.length) process.stdout.write(`${c.bold(h)}: ${tools.join(' ')}\n`);
  if (!reg.servers.length) process.stdout.write(c.dim('no MCP catalog found (pass --catalog <file>)\n'));
  for (const s of reg.servers) process.stdout.write(`${s.liveFailed ? c.red('mcp ' + s.serverKey) : c.bold('mcp ' + s.serverKey)}${s.role ? c.dim(` role=${s.role}`) : ''} ${c.dim(`[${s.source}]`)}\n  ${s.tools.length ? s.tools.join(' ') : c.dim('(no tool list — use --live)')}\n`);
  if (failed.length) process.stderr.write(c.red(`${count(failed.length, 'server')} did not answer tools/list\n`));
  return failed.length ? 1 : 0;
}

// ---- test bench (L1 compile · L2 trigger · L3 obedience) ---------------------------------
export async function cmdTest(opts: Opts): Promise<number> {
  const target = opts._[0];
  if (!target) { process.stderr.write('saut test <skill dir | agent .md> [--harness ids] [--level 1|2|3|4] [--runs n] [--model m] [--max-cost usd] [--landscape dir] [--case glob] [--out dir] [--keep] [--json]\n'); return 2; }
  const { artifacts, harnesses, taut } = await load([target], opts);
  const targets = artifacts.filter((a) => a.kind === 'skill' || (path.resolve(target).endsWith('.md')));
  if (!targets.length) { process.stderr.write(`no skill or agent at ${target}\n`); return 2; }
  if (targets.length > 1 && !(await isDir(path.resolve(target)) && (await exists(path.join(path.resolve(target), 'SKILL.md'))))) {
    process.stderr.write(`saut test benches ONE artifact at a time — ${targets.length} found under ${target}; point at a skill directory or an agent file\n`); return 2;
  }
  const a = targets[0];
  const siblings = taut ? [...(await load([taut.packRoot], { ...opts, _: [] })).artifacts] : artifacts;
  const level = Math.min(4, Math.max(1, opts.level ?? 3)) as 1 | 2 | 3 | 4;
  const outDir = opts.out ? path.resolve(opts.out) : await newResultsDir(a);
  const log = (e: { kind: string; text: string }) => { if (!opts.json) process.stderr.write(`${e.kind === 'fail' ? c.red(e.kind.padEnd(6)) : e.kind === 'ok' ? c.green(e.kind.padEnd(6)) : c.dim(e.kind.padEnd(6))} ${e.text}\n`); };
  if (!opts.json) process.stderr.write(`${c.bold(`bench ${a.kind} ${a.name}`)} ${c.dim(`level ${level} · runs ${opts.runs ?? 1} · ${taut ? `TAUT pack ${rel(taut.packRoot)} via ${rel(taut.engine)}` : 'generic'} · harnesses ${harnesses.filter((h) => h.runner).map((h) => h.id).join(',')}`)}\n`);
  // --model sonnet (every harness) or --model claude-code=sonnet,codex=gpt-6.1-sol (per harness)
  const perHarness = opts.model?.includes('=') ? Object.fromEntries(opts.model.split(',').map((x) => x.split('=').map((s) => s.trim())).filter(([k, v]) => k && v)) : undefined;
  const ids = new Set(harnesses.map((h) => h.id));
  for (const [h, m] of (perHarness ? Object.entries(perHarness) : opts.model ? [['', opts.model]] : []) as [string, string][]) {
    if (h && !ids.has(h)) { process.stderr.write(`--model ${h}=${m}: no harness "${h}" (known: ${[...ids].join(', ')})\n`); return 2; }
    if (!MODEL_ID.test(m)) { process.stderr.write(`--model: "${m}" is not a model id\n`); return 2; }
  }
  if (perHarness && opts.model!.split(',').some((x) => !x.includes('='))) { process.stderr.write('--model: use either one model for every harness, or harness=model pairs — not both\n'); return 2; }
  const meta = opts.label || opts.pair ? { ...(opts.label ? { label: opts.label } : {}), ...(opts.pair ? { pair: opts.pair } : {}) } : undefined;
  const result = await runBench({
    artifact: a, siblings, harnesses, taut, level, runs: opts.runs ?? 1, model: perHarness ? undefined : opts.model, models: perHarness, meta, judgeModel: opts.judgeModel, maxCostUsd: opts.maxCost ?? null,
    landscape: opts.landscape ? path.resolve(opts.landscape) : null, caseFilter: opts.case, outDir, keepScratch: !!opts.keep,
    timeoutMs: (opts.timeout ?? 300) * 1000, version: VERSION, onEvent: log,
  });
  if (opts.json) { process.stdout.write(JSON.stringify(result, null, 2) + '\n'); return benchExit(result); }
  printBench(result);
  process.stdout.write(c.dim(`results: ${rel(outDir)}/matrix.json${opts.keep ? ` · scratch kept: ${result.scratch}` : ''}\n`));
  return benchExit(result);
}

function benchExit(r: BenchResult): number {
  if (!r.compiled.ok) return 1;
  const bad = r.reports.some((rep) => rep.available && ((rep.trigger.fireRate !== null && rep.trigger.fireRate === 0) || rep.trigger.controlClean === false || (rep.obedience?.violations.length ?? 0) > 0 || (rep.scenario !== null && rep.scenario.score !== null && rep.scenario.score < 1)));
  return bad ? 1 : 0;
}

function printBench(r: BenchResult): void {
  const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`);
  process.stdout.write(`\n${c.bold('matrix')} ${c.dim(`${r.artifact.kind} ${r.artifact.name} · ${r.mode} · L${r.levels.at(-1)}`)}\n`);
  process.stdout.write(`  L1 compile   ${r.compiled.ok ? c.green('ok') : c.red('FAIL')} ${c.dim(r.compiled.detail)}${r.compiled.verify && r.compiled.verify !== 'ok' ? ' ' + c.red(r.compiled.verify) : ''}\n`);
  for (const rep of r.reports) {
    if (!rep.available) { process.stdout.write(`  ${rep.harness.padEnd(12)} ${c.dim('unavailable')} ${c.dim(rep.reason ?? '')}\n`); continue; }
    const t = rep.trigger;
    const ob = rep.obedience;
    process.stdout.write(`  ${c.bold(rep.harness.padEnd(12))} trigger ${t.fireRate === null ? '—' : t.fireRate > 0 ? c.green(pct(t.fireRate)) : c.red(pct(t.fireRate))} · control ${t.controlClean === null ? '—' : t.controlClean ? c.green('clean') : c.red('FIRED')}`
      + (t.lostTo.length ? c.yellow(` · lost to ${t.lostTo.join(', ')}`) : '')
      + (rep.scenario && rep.scenario.score !== null ? ` · scenario ${rep.scenario.score === 1 ? c.green('100%') : c.red(Math.round(rep.scenario.score * 100) + '%')}${rep.scenario.failed.length ? c.dim(` (${rep.scenario.failed.join(', ')})`) : ''}` : '')
      + (ob ? ` · obedience ${ob.violations.length ? c.red(`${ob.violations.length} outside allowlist`) : c.green('inside allowlist')}${ob.denied.length ? c.dim(` · ${ob.denied.length} denied`) : ''} ${c.dim(`[${ob.enforcement}]`)}` : '')
      + c.dim(` · ${rep.traces.length} runs · ${rep.costUsd ? `$${rep.costUsd.toFixed(3)}` : `${(rep.tokens / 1000).toFixed(0)}k tok`}`) + '\n');
    for (const tr of rep.traces) {
      process.stdout.write(c.dim(`    ${tr.case.name.padEnd(10)} ${tr.status.padEnd(7)} fired=${tr.fired.padEnd(9)}${tr.firedOther.length ? ` lost-to=${tr.firedOther.join(',')} ` : ''} tools=${tr.tools.map((x) => x.neutral + (x.denied ? '⊘' : '')).join(',') || '—'}\n`));
      for (const g of tr.graders ?? []) process.stdout.write(`      ${g.pass ? c.green('pass') : c.red('FAIL')} ${g.name} ${c.dim(`(${g.type}) ${g.detail}`)}\n`);
    }
    if (ob?.violations.length) process.stdout.write(`    ${c.yellow('outside allowlist:')} ${ob.violations.join(', ')}\n`);
    for (const sk of rep.skipped) process.stdout.write(`    ${c.dim(sk.case.padEnd(10))} ${c.yellow('skipped')} ${c.dim(sk.why)}\n`);
    const blocked = rep.traces.filter((x) => x.fired === 'blocked');
    if (blocked.length) process.stdout.write(`    ${c.yellow('invocation refused:')} the harness denied the Skill call in ${blocked.length} run(s) — a gate or a permission rule in this workspace, not the artifact\n`);
    const comp = rep.traces.find((x) => x.competing)?.competing;
    if (comp) process.stdout.write(c.dim(`    caveat: ${comp} other skills were installed for this session — implicit triggering competes with them\n`));
  }
  if (r.budget.exhausted) process.stdout.write(c.yellow(`  budget ${r.budget.maxCostUsd} USD exhausted after $${r.budget.spentUsd.toFixed(3)}\n`));
}

// ---- studio (the loopback UI over the same verbs) ----------------------------------------
// `saut studio` with no argument opens the launcher: a page that takes a repository URL.
// `saut studio <dir>` opens that folder; `saut studio <url>` a remote repository, read-only.
export async function cmdStudio(opts: Opts): Promise<number> {
  const repo = opts.remote?.[0];
  const launcher = !opts._[0];
  // a browse URL to one file (…/blob/main/skills/x/SKILL.md) opens the repository, as the page does
  const root = launcher ? await fs.mkdtemp(path.join((await import('node:os')).tmpdir(), 'saut-launcher-'))
    : repo && !(await isDir(path.resolve(opts._[0]))) ? repo.root : path.resolve(opts._[0]);
  if (!(await isDir(root))) { process.stderr.write(`saut studio <dir | repository url>: ${opts._[0]} is not a directory\n`); return 2; }
  const h = await startStudio(root, { ...opts, repo, launcher });
  // Ctrl-C: remove the repositories the page opened (and the launcher's empty root) first
  const stop = () => { h.dispose(); if (launcher) fsSync.rmSync(root, { recursive: true, force: true }); };
  process.once('exit', stop);
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  process.stdout.write(`${c.bold('SAUT Studio')} ${h.url}\n`);
  process.stdout.write(c.dim(`  ${launcher ? 'no folder — the page takes a git repository URL (saut studio <dir> opens a local folder)' : repo ? `remote ${repo.spec.url}${repo.spec.ref ? ` #${repo.spec.ref}` : ''} @ ${repo.commit.slice(0, 12)} — read-only` : `root ${rel(root)}`} · loopback only · the address carries a one-time key · Ctrl-C to stop\n`));
  await new Promise(() => undefined);          // serve until interrupted
  return 0;
}
