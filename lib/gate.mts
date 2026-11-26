// The rules run behind the LOADING MODEL: a finding stays only for the harnesses that load its file
// from this repository (lib/loading.mts). A finding on a file no evaluated harness loads — an agent
// written for another harness, a skill in a folder nothing reads, a script no hook names — is
// marked `loaded: false`: shown apart (it applies once someone installs or copies the file), never
// counted in the totals or the exit code. `--no-loading` counts them as before (pack authors).
//
// The model applies when the target is ONE directory (a local folder or a fetched repository) and
// at least one requested harness has a loader. Otherwise the findings pass through unchanged and
// the reason is returned as a note. Findings anchored outside the directory (saut.json, a model
// ladder) are not files a harness loads and pass through as well.
import fs from 'node:fs/promises';
import path from 'node:path';
import { LOADING_HARNESSES, loadModel, type Load, type LoadModel, type LoadWhen } from './loading.mts';
import type { Diagnostic } from './types.mts';

export interface LoadingGate {
  model: LoadModel;
  evaluated: string[];                 // harnesses with a loader among the requested ones
  notEvaluated: string[];              // requested harnesses without one: nothing is said about them
  root: string;                        // the real path of the scanned directory
  // the root-relative name of a file as the model names it; null = outside the root
  relOf: (abs: string) => Promise<string | null>;
  // the loads of a root-relative file, for the evaluated harnesses only
  loadsOf: (rel: string) => Load[];
}

// Where a gate opens the file, in words for the report: who must agree before it takes effect.
export function gateOf(l: Pick<Load, 'harness' | 'kind' | 'when'>): string | null {
  if (l.when === 'on-install') return null;
  if (l.harness === 'claude-code' && ['settings', 'hooks', 'hook-script', 'mcp'].includes(l.kind))
    return 'An interactive session applies it after you trust the folder; `claude -p` applies it without asking.';
  if (l.harness === 'codex' && l.kind === 'hooks') return 'Only in a trusted project, and each hook runs after you review it.';
  if (l.harness === 'codex' && ['settings', 'hook-script', 'agent', 'rule', 'mcp'].includes(l.kind))
    return 'Only in a trusted project (`codex exec` needs `--trust`).';
  return null;
}

export const WHEN_ORDER: LoadWhen[] = ['start', 'on-touch', 'on-invoke', 'on-install', 'support'];

export async function gateFindings(diagnostics: Diagnostic[], opts: { targets: string[]; harnesses: string[]; taut: boolean; off?: boolean }):
  Promise<{ diagnostics: Diagnostic[]; gate: LoadingGate | null; note: string | null }> {
  const pass = (note: string | null) => ({ diagnostics, gate: null, note });
  if (opts.off) return pass('the loading model is off (--no-loading): findings are not checked against what each harness loads');
  if (opts.taut) return pass(null);
  const targets = opts.targets.length ? opts.targets : ['.'];
  if (targets.length !== 1) return pass('several targets: findings are not checked against what each harness loads');
  let root: string;
  try {
    root = await fs.realpath(path.resolve(targets[0]));
    if (!(await fs.stat(root)).isDirectory()) return pass(null);
  } catch { return pass(null); }
  const evaluated = opts.harnesses.filter((h) => LOADING_HARNESSES.includes(h));
  const notEvaluated = opts.harnesses.filter((h) => !LOADING_HARNESSES.includes(h));
  if (!evaluated.length) return pass(`no loading model yet for ${notEvaluated.join(', ')}: findings are not checked against what it loads`);

  // the model names the root as given (paths line up with the scanner's); it resolves links itself
  const model = await loadModel(path.resolve(targets[0]));
  // a skill directory as the target (SKILL.md at its top, nothing loaded from it): the author asks
  // about that skill, not about a repository someone opens
  const isSkill = (await fs.stat(path.join(root, 'SKILL.md')).catch(() => null))?.isFile();
  if (isSkill && !model.entries.some((e) => e.loads.some((l) => evaluated.includes(l.harness))))
    return pass('the target is a skill directory: checked as that skill, not against what a harness loads from it');
  const byFile = new Map(model.entries.map((e) => [e.file, e.loads.filter((l) => evaluated.includes(l.harness))]));
  // the model names a symlinked file by its own name inside its real directory
  const dirs = new Map<string, string | null>();
  const relOf = async (abs: string): Promise<string | null> => {
    const d = path.dirname(abs);
    if (!dirs.has(d)) { try { dirs.set(d, await fs.realpath(d)); } catch { dirs.set(d, null); } }
    const real = dirs.get(d);
    if (real === null || real === undefined) return null;
    const r = path.relative(root, path.join(real, path.basename(abs)));
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : null;
  };
  const rels = new Map<string, string | null>();
  for (const x of diagnostics) if (!rels.has(x.path)) rels.set(x.path, await relOf(path.resolve(x.path)));
  const loadsOf = (rel: string) => byFile.get(rel) ?? [];

  const kept: Diagnostic[] = [];
  for (const x of diagnostics) {
    const rel = rels.get(x.path) ?? null;
    if (rel === null) { kept.push(x); continue; }
    const loads = byFile.get(rel) ?? [];
    const by = loads.map((l) => l.harness);
    const scoped = x.harness ? x.harness.split(',').filter((h) => by.includes(h)) : by;
    if (!scoped.length) { kept.push({ ...x, loaded: false }); continue; }
    // a harness-specific finding keeps its own scope; a general one is scoped to its loaders
    // only when some evaluated harness does not load the file
    const harness = x.harness || scoped.length < evaluated.length ? scoped.join(',') : undefined;
    kept.push({ ...x, ...(harness ? { harness } : {}), loads: loads.filter((l) => scoped.includes(l.harness)).map((l) => ({ harness: l.harness, when: l.when })) });
  }
  return { diagnostics: kept, gate: { model, evaluated, notEvaluated, root, relOf: (abs) => relOf(path.resolve(abs)), loadsOf }, note: null };
}
