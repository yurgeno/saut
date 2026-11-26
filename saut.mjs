#!/usr/bin/env node
// SAUT (Surface Assurance Under Trust) — CLI entry: argv, help, dispatch.
// Zero runtime dependencies, Node >= 24, ESM. This entry stays a thin PLAIN-JS shell;
// the core under lib/ is TypeScript (.mts) executed natively by Node (type stripping —
// no build step); `tsc --noEmit` is the checker (npm test runs it).
//
// Module map (lib/):
//   types.mts        the data model: artifacts, diagnostics, harness caps, tool registry, cost
//   util.mts         fail / fs probes / ANSI
//   frontmatter.mts  YAML-subset frontmatter parser + round-trip emitter
//   skill.mts        discovery + loading of skills and agents, tool-reference parsing
//   caps.mts         harness capability registry loader (lib/harnesses/*.json)
//   tools.mts        tool registry: builtin per harness + MCP catalog + live tools/list
//   lint.mts         the rules (privilege semantics, correctness, hygiene) + SARIF
//   cost.mts         always-on / on-invoke token passport (estimate | --exact)
//   adapters/taut.mts TAUT packs: engine-parsed frontmatter, wiring vs catalog, compile preview
//   bench/*.mts      the test bench: cases, scratch workspaces, runners, obedience, orchestrator
//   studio/*         the loopback UI (server.mts + studio.html) over the same library functions
//   remote.mts       git repository URLs as targets: fetched read-only, scanned, removed
//   report.mts       `saut report`: one complete document (Markdown / HTML / JSON)
//   commands.mts     lint / cost / passport / preview / test / harnesses / tools
import process from 'node:process';

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 24) {
  process.stderr.write(`saut: Node >= 24 required (this is ${process.versions.node}) — the core is TypeScript executed natively by Node.\n`);
  process.exit(1);
}

const { SautError } = await import('./lib/util.mts');
const { materializeTargets } = await import('./lib/remote.mts');
const { cmdReport } = await import('./lib/report.mts');
const { VERSION, cmdCost, cmdGuidance, cmdHarnesses, cmdLint, cmdPassport, cmdPreview, cmdStudio, cmdTest, cmdTools } = await import('./lib/commands.mts');

// Flags are declared, not hand-rolled per branch: a missing value, a non-numeric value or a
// number out of range is a USAGE error (exit 2) with a message naming the flag — never an
// undefined that turns into NaN and silently changes behaviour three modules later.
const BOOL_FLAGS = new Set(['--no-workspace', '--no-loading', '--observations', '--json', '--sarif', '--live', '--exact', '--strict', '--no-taut', '--scan', '--keep', '--fix', '--write']);
const VALUE_FLAGS = {
  '--catalog': 'catalog', '--budget': 'budget', '--taut': 'taut', '--deployment': 'deployment',
  '--scanner': 'scanner', '--workspace': 'workspace', '--since': 'since', '--until': 'until',
  '--model': 'model', '--judge-model': 'judgeModel', '--landscape': 'landscape', '--case': 'case',
  '--out': 'out', '--only': 'only', '--label': 'label', '--pair': 'pair', '--format': 'format', '--view': 'view',
};
const NUMBER_FLAGS = {
  '--level': { key: 'level', min: 1, max: 4, int: true },
  '--runs': { key: 'runs', min: 1, max: 100, int: true },
  '--max-cost': { key: 'maxCost', min: 0, max: 10000 },
  '--timeout': { key: 'timeout', min: 1, max: 86400, int: true },
  '--port': { key: 'port', min: 0, max: 65535, int: true },
};
const BOOL_KEY = {
  '--no-workspace': 'noWorkspace', '--no-loading': 'noLoading', '--observations': 'observations',
  '--json': 'json', '--sarif': 'sarif', '--live': 'live', '--exact': 'exact', '--strict': 'strict',
  '--no-taut': 'noTaut', '--scan': 'scan', '--keep': 'keep', '--fix': 'fix', '--write': 'write',
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function usage(msg) {
  process.stderr.write(`saut: ${msg}\n`);
  process.exit(2);
}

function parseArgs(argv) {
  const opts = { _: [], harness: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || (v.startsWith('--') && v.length > 2)) usage(`${a} needs a value`);
      return v;
    };
    if (BOOL_FLAGS.has(a)) opts[BOOL_KEY[a]] = true;
    else if (a === '--harness') {
      const ids = value().split(',').map((x) => x.trim()).filter(Boolean);
      if (!ids.length) usage('--harness needs at least one id');
      opts.harness.push(...ids);
    } else if (VALUE_FLAGS[a]) {
      const v = value();
      if ((a === '--since' || a === '--until') && !DAY.test(v)) usage(`${a}: expected YYYY-MM-DD, got "${v}"`);
      opts[VALUE_FLAGS[a]] = v;
    } else if (NUMBER_FLAGS[a]) {
      const { key, min, max, int } = NUMBER_FLAGS[a];
      const raw = value();
      const n = Number(raw);
      if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n)))
        usage(`${a}: expected ${int ? 'an integer' : 'a number'} in ${min}..${max}, got "${raw}"`);
      opts[key] = n;
    } else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--version' || a === '-V') opts.version = true;
    else if (a.startsWith('-') && a !== '-') usage(`unknown option ${a}`);
    else opts._.push(a);
  }
  return opts;
}

const HELP = `SAUT — Surface Assurance Under Trust — v${VERSION}
Lint, cost and test the agent surface of a repository — skills, subagents, MCP servers,
hooks, permissions and instruction files — for any harness.

Usage: saut <command> [targets…] [options]

Commands
  lint [paths…]        privilege/correctness findings per artifact + per-harness enforcement,
                       and the agent workspace: hooks, MCP servers, settings, instruction files,
                       commands, plugin manifests and the code they run (--no-workspace: skip it)
                       (a path = SKILL.md, a skill dir, an agent .md, or a tree to walk —
                       or a git repository URL, see Remote targets)
  cost [paths…]        token passport: always-on (listing) / on-invoke (body + wired agents)
  passport [paths…]    lint + cost + harness matrix as one JSON document
  inventory [dir]      the loading model as JSON: which file Claude Code and Codex load from the
                       folder, when (start, on-touch, on-invoke, on-install, support), by what chain
  report [path | url]  one complete report: what each harness loads from the repository first, then
                       what the agent setup can do, findings grouped by
                       problem with evidence and fixes, the files, cost. Markdown to stdout, for one
                       harness (--view <id>, default claude-code; the others get a line each);
                       --format html|json, --out <file> (format from its extension). Exit as lint.
  harnesses            the capability registry (what each harness enforces / degrades)
  guidance             how old the vendor guidance (models, effort, prompting) is, and where this
                       machine's harness CLIs and model catalogs disagree with it (exit 1 if so)
  tools [dir]          the tool registry: builtin per harness + MCP catalog (+ --live)
  studio [dir | url]   the local UI over all of the above: form + editor, passport, bench, publish.
                       No argument: a start page that takes a git repository URL and opens it
                       read-only in the same tab. A URL: that repository, read-only.
  preview <name> [dir] TAUT packs: the compiled bytes of one skill/agent per harness (engine render)
  test <skill|agent>   the bench: L1 compile into a scratch workspace · L2 trigger (does each
                       harness fire the skill — explicit / implicit / control) · L3 obedience
                       (do the runs stay inside the allowlist) · L4 scenario graders. Spends
                       money on L2+.

Options
  --harness <ids>      comma-separated subset (default: every registered harness)
  --catalog <file>     MCP catalog (TAUT catalog/mcp.json, .mcp.json, opencode.json); auto-detected
  --live               ask each catalog server for tools/list over stdio (spawns them)
  --exact              cost via the Claude token-counting API (ANTHROPIC_API_KEY)
  --budget <file>      budgets JSON {descriptionChars, alwaysOnTokens, invokeTokens} (else saut.json)
  --scan [--scanner id] fold an installed content scanner's findings into the lint
                       (skillspector | snyk agent scan | skill-scanner — rented, never bundled)
  --workspace <dir>    a compiled TAUT workspace: adds the USED column from its local telemetry
                       (--since / --until YYYY-MM-DD)
  --observations       lint: also show what older rules infer from wording or code (never counted;
                       only with a loading model, where the rules with a passport give the facts)
  --no-loading         count findings in files no harness loads from the folder (default: shown
                       apart, not counted; Claude Code and Codex have a loading model)
  --json | --sarif     machine output (sarif: lint only)
  -h, --help · -V, --version
  --strict             lint exits 1 on medium findings too (default: high only)
  --fix [--write]      lint: show the mechanical fixes as a diff; --write applies the SAFE ones and
  --only <codes>       re-lints; fixes marked review (they change behaviour or rest on a heuristic)
                       are written only for the rule codes listed in --only

Remote targets (lint, cost, passport, report, studio)
  <url>[#ref][:path]   https://host/owner/repo(.git) · ssh://… · git@host:owner/repo · file://…
                       e.g. https://github.com/o/r#v1.2:skills/review, or a browse URL
                       https://github.com/o/r/tree/main/skills/review. One commit is fetched
                       read-only into a temporary directory (no submodules, no hooks, symlinks
                       as plain files) and removed afterwards (--keep keeps it). Private repos
                       use your git credentials; nothing prompts. --timeout <s> bounds the fetch
                       (default 180). --live and --fix refuse a remote target; the Studio serves
                       it read-only (no save, fix, suppression, bench or agent review).

TAUT packs (auto-detected: pack.json + skills/ or <project>/deployment.json)
  --taut <dir>         the TAUT engine to import (default: $SAUT_TAUT_ENGINE, ~/taut)
  --deployment <name>  which project of the pack (required when it has several)
  --no-taut            lint a TAUT pack as plain skills
  With an engine: frontmatter is parsed by the engine, metadata.taut is checked against the
  pack catalog, passport/preview carry the compiled bytes + recorded degradations per harness.

Bench (saut test)
  --level 1|2|3|4      cumulative (default 3; 4 = scenario graders) · --runs <n> (default 1) · --case <glob>
  --model <id>         harness model (default cheap: claude haiku, codex gpt-6-luna); per harness:
                       --model claude-code=sonnet,codex=gpt-6-sol
  --label <text>       a name for this run in the history (e.g. before / after); --pair <id> ties two runs
  --judge-model <id>   model for L4 llm/baseline graders (default haiku)
  --max-cost <usd>     stop when Claude-reported spend reaches this ceiling
  --landscape <dir>    TAUT: a real landscape, COPIED into the scratch (default: stub repos)
  --out <dir>          results (default $SAUT_HOME/results/<name>--<hash>/<timestamp>/, SAUT_HOME=~/.saut) · --keep scratch
  --timeout <s>        per run (default 300)

Studio
  --port <n>           bind port (default: an ephemeral one); always 127.0.0.1 only
  Isolation: scratch workspace, Claude dontAsk + the artifact's grant minus the shell, Codex
  read-only sandbox, opencode deny-by-default permissions. Cases: <skill>/evals/**/prompt.md
  (Claude Code plugin-eval layout; SAUT reads expect: fire|no-fire and invocation:) or three
  generated ones (explicit / implicit / control).

Exit codes: 0 clean/within budget/bench passed · 1 findings/over budget/bench failed · 2 usage error
`;

const opts = parseArgs(process.argv.slice(2));
const cmd = opts._.shift();
// `saut inventory <dir>`: the loading model — which harness loads which file, when and by what chain.
async function cmdInventory(o) {
  const { loadModel } = await import('./lib/loading.mts');
  const model = await loadModel(o._[0] ?? '.');
  process.stdout.write(JSON.stringify({ tool: { name: 'saut', version: VERSION }, ...model }, null, 1) + '\n');
  return 0;
}
const table = { inventory: cmdInventory, report: cmdReport, lint: cmdLint, cost: cmdCost, passport: cmdPassport, preview: cmdPreview, test: cmdTest, studio: cmdStudio, harnesses: cmdHarnesses, tools: cmdTools, guidance: cmdGuidance };
// Writes to a pipe are asynchronous: process.exit() right after a large write cuts the output
// at the pipe buffer (64 KB) — `saut lint --json | jq` got half a document. An empty write's
// callback fires once everything queued before it has been handed to the OS.
// A reader that stops early (`saut lint --json | head`) closes the pipe: that is not a failure
// of the command. The rest of its output is dropped and it exits with the code it computes.
// A pipe reports it as EPIPE; a socket (a child's stdio on macOS) as ENOTCONN or ECONNRESET.
const CLOSED = new Set(['EPIPE', 'ENOTCONN', 'ECONNRESET']);
const broken = new Set();
for (const s of [process.stdout, process.stderr]) s.on('error', (e) => { if (CLOSED.has(e.code)) broken.add(s); else throw e; });
const drained = (stream) => broken.has(stream) || stream.destroyed ? Promise.resolve()
  : new Promise((resolve) => { stream.once('close', resolve); stream.write('', () => resolve()); });
async function exit(code) {
  await Promise.all([drained(process.stdout), drained(process.stderr)]);
  process.exit(code);
}

if (opts.version || cmd === 'version') { process.stdout.write(`${VERSION}\n`); await exit(0); }
if (!cmd || opts.help || cmd === 'help') { process.stdout.write(HELP); await exit(0); }
if (!table[cmd]) { process.stderr.write(`saut: unknown command "${cmd}"\n\n${HELP}`); await exit(2); }
// A repository URL among the targets is fetched read-only into a throwaway directory first
// (lib/remote.mts) and removed after the command, whatever its outcome.
let cleanup = async () => {};
let code;
try {
  const m = await materializeTargets(cmd, opts);
  cleanup = m.cleanup;
  if (m.fetched.length) opts.remote = m.fetched;
  code = await table[cmd](opts);
} catch (e) {
  process.stderr.write(`saut: ${e instanceof SautError ? e.message : (e && e.stack) || e}\n`);
  code = 2;
}
await cleanup();
await exit(code);
