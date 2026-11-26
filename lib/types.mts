// SAUT (Surface Assurance Under Trust) — the central data model.
//
// Two kinds of artifacts share one passport: SKILLS (SKILL.md per the Agent Skills spec,
// agentskills.io) and AGENTS (subagent definitions: markdown with frontmatter). Everything
// SAUT knows about a harness comes from the HARNESS REGISTRY (lib/harnesses/*.json) —
// data, never prose — so adding a harness never touches the rules.

export type Severity = 'high' | 'medium' | 'low' | 'info';

export interface Diagnostic {
  code: string;            // stable rule id, kebab-case (e.g. "no-allowlist")
  severity: Severity;
  message: string;
  path: string;            // file the finding is anchored to
  line?: number;           // 1-based, when known
  harness?: string;        // set when the finding is harness-specific
  precedent?: string;      // the review finding this rule operationalizes (S1, C1, …)
  autofix?: Autofix;       // a mechanical frontmatter edit that resolves THIS finding
  // filled from the rule catalog (rules.mts) at the output boundary:
  category?: RuleCategory;
  title?: string;          // short human name of the rule
  why?: string;            // what goes wrong if it stays
  fix?: string;            // what to do about it
  doc?: string;            // where the rule is documented
  heuristic?: boolean;     // the rule reads prose/patterns and can be wrong for this artifact
  guidance?: GuidanceMark; // a vendor-guidance finding: its class, when it was verified, from where
  suppressed?: { reason: string; file: string };   // silenced in saut.json — kept, marked, not counted
  evidence?: Evidence[];   // why THIS severity: the lines the estimate rests on, and what was looked for and not found
  // A SIGNAL is inferred from prose or patterns (what the text seems to ask, what a script might do):
  // worth a look, never counted in the totals or the verdict, never high. A finding without it is a
  // FACT read off the file. `live: false`: the file sits in tests, fixtures, examples or demos that
  // no harness loads for the repository's users — shown apart, not counted.
  signal?: boolean;
  live?: boolean;
  // set by the loading model (lib/gate.mts): which evaluated harness loads the file, and when
  loads?: { harness: string; when: string }[];
  loaded?: boolean;
  // v2 (lib/facts.mts): a FACT carries its evidence level; everything the older rules infer from
  // wording or code is an OBSERVATION — CLI only (--observations), never in the report or the count
  level?: 'E1' | 'E2';
  note?: boolean;               // a fact that is true but often intended (lib/facts.mts FactKind): shown, never counted
  observation?: boolean;        // false: no evaluated harness loads the file from this repository — shown apart, not counted
}

// The facts a severity estimate rests on. A rule that reads prose guesses at intent; showing the
// line it read lets the reader overrule the guess instead of trusting a bare "high".
export interface Evidence {
  says: string;            // what the line was taken to show ("asks for changes"), or what was not found
  found: boolean;          // false: looked for and absent — the reason the severity is NOT higher
  line?: number;           // 1-based file line
  quote?: string;          // the line itself, trimmed
}

export type RuleCategory = 'security' | 'privileges' | 'hygiene' | 'syntax' | 'taut' | 'scanner' | 'guidance';

// A: outdated (fix it) · B: a prompt-level hypothesis (change only against a before/after
// bench) · D: a hardening the artifact does not use yet.
export interface GuidanceMark { class: 'A' | 'B' | 'D'; verifiedAt: string; sources: string[]; appliesTo?: string }

export interface ModelEntry {
  id: string;
  status: 'current' | 'previous' | 'legacy' | 'unsupported' | 'retired';
  efforts: string[];                    // [] = the model takes no effort level
  defaultEffort?: string;
  replacement?: string;
  minCli?: string;
  note?: string;
}

export interface ModelRegistry {
  verifiedAt: string;                   // YYYY-MM-DD — stale after lib/guidance.json maxAgeDays
  sources: string[];
  note?: string;
  efforts: string[];                    // every level the harness knows
  aliases: Record<string, string | null>;   // null = resolved at run time (inherit, default…)
  catalog: ModelEntry[];
  localCatalog?: { homeEnv: string; homeDefault: string; file: string; format: 'codex-models-cache' };
}

// A frontmatter edit, applied to the file text by fix.mts (never by re-emitting the block).
// `safe`: purely mechanical, behaviour-preserving (a renamed tool, an unreachable skill made
// reachable). `review`: changes what the artifact may do, or rests on a heuristic that can be
// wrong about this artifact — applied one at a time after a person reads the diff.
export type Autofix = { label: string; safety: 'safe' | 'review' } & (
  | { op: 'set'; key: string; value: boolean | string }
  | { op: 'list-add'; key: string; items: string[] }
  | { op: 'list-remove'; key: string; item: string }
  | { op: 'list-replace'; key: string; item: string; with: string }
);

// A parsed frontmatter block: the YAML subset SAUT understands (see frontmatter.mts).
export interface Frontmatter {
  data: Record<string, unknown>;
  /** every value of every top-level key, in order (duplicates = marker branches) */
  all: Record<string, unknown[]>;
  diagnostics: Diagnostic[];
  /** line number (1-based) of every top-level key, first occurrence */
  lines: Record<string, number>;
  // Set when this frontmatter was parsed from ENGINE-GATED text (TAUT capability markers
  // removed): lineMap[gatedLine] = the line in the file on disk. Findings are reported in
  // file lines — the lines a reader opens — through toFileLines().
  lineMap?: number[];
  /** keys that appeared more than once — a strong signal of TAUT capability-marker branches */
  duplicates: string[];
  bodyOffset: number;      // line number (1-based) where the body starts
}

// One tool reference as written in an allowlist: `Bash(git diff *)` → base "Bash", spec "git diff *".
export interface ToolRef {
  raw: string;
  base: string;            // "Bash", "mcp__kaut__kaut_lookup", "mcp__context7"
  spec: string | null;     // the parenthesised part, when present
  mcp: { server: string; tool: string | null } | null;
}

export interface SkillArtifact {
  kind: 'skill';
  name: string;
  path: string;            // absolute path to SKILL.md
  dir: string;             // the skill directory
  fm: Frontmatter;
  description: string;
  body: string;
  allowedTools: ToolRef[] | null;     // null = key absent (= the harness's full toolset)
  disallowedTools: ToolRef[] | null;
  modelInvocable: boolean;            // disable-model-invocation !== true
  userInvocable: boolean;             // user-invocable !== false
  model: string | null;
  effort: string | null;
  metadata: Record<string, unknown> | null;
}

export interface AgentArtifact {
  kind: 'agent';
  name: string;
  path: string;
  fm: Frontmatter;
  description: string;
  body: string;
  tools: ToolRef[] | null;            // `tools:` frontmatter; null = inherits everything
  model: string | null;
}

export type Artifact = SkillArtifact | AgentArtifact;

// ---- harness registry ---------------------------------------------------------------

export type AllowlistSemantics = 'grant' | 'restrict' | 'prose' | 'dropped' | 'n/a';

export interface HarnessRunner {
  cmd: string[];           // argv template; {prompt} and {cwd} are substituted
  trace: 'stream-json' | 'jsonl' | 'json';
}

export interface HarnessCaps {
  id: string;
  title: string;
  docs: string[];                       // provenance URLs for the data below
  skillsDirs: string[];                 // where the harness discovers project skills
  // How a skill is reached on this harness — the fact that decides where its usage can be
  // observed at all. `read` means there is no skill tool and no slash expansion: the model
  // opens SKILL.md, so an invocation looks like a file read. null = NOT MEASURED; an absent
  // answer is recorded as an absent answer rather than left to look like an oversight.
  skillInvocation: 'tool' | 'slash' | 'tool+slash' | 'read' | null;
  agentsDir: string | null;
  agentFormat: 'md-frontmatter' | 'toml' | 'none';
  builtinTools: string[];               // tool names the harness exposes natively
  legacyTools: string[];                // names that existed in older versions (info, not error)
  frontmatterFields: string[];          // SKILL.md keys the harness honours
  toolAllowlist: AllowlistSemantics;    // skills: what `allowed-tools` means here
  agentAllowlist: AllowlistSemantics;   // agents: what `tools:` means here
  denyMechanism: string | null;         // how a RESTRICTION is actually expressed, if at all
  toolScopedSyntax: boolean;            // Tool(spec) rules understood
  modelPin: 'enforced' | 'advisory' | 'none';
  promptGate: 'blocking' | 'banner' | 'none';
  mcpToolNaming: string;                // "mcp__{server}__{tool}" | "{server}_{tool}"
  listing: { budget: string; descCap: number | null; note: string };
  runner: HarnessRunner | null;         // null = registry-only (no headless runner yet)
  degradations: { id: string; text: string }[];
  models?: ModelRegistry;               // what the harness can run, dated and sourced
}

// ---- tool registry --------------------------------------------------------------------

export interface ToolCatalogServer {
  serverKey: string;
  role?: string;
  tools: string[];                      // fully qualified: mcp__<serverKey>__<tool>
  source: string;                       // where the list came from (catalog file / live)
  liveFailed?: boolean;                 // --live: this server did not answer tools/list
}

export interface ToolRegistry {
  builtin: Record<string, string[]>;    // harness id → builtin names
  legacy: Record<string, string[]>;
  servers: ToolCatalogServer[];
}

// ---- cost -----------------------------------------------------------------------------

export interface CostLine {
  artifact: string;
  kind: 'skill' | 'agent';
  alwaysOnChars: number;
  alwaysOnTokens: number;
  invokeChars: number;
  invokeTokens: number;
  transitive: { name: string; tokens: number }[];   // agents / referenced files pulled on invoke
  method: 'estimate' | 'exact';
}

export interface Budgets {
  descriptionChars?: number;
  alwaysOnTokens?: number;
  invokeTokens?: number;
}
