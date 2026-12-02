# SAUT lint rules

The rules cover the whole agent surface of a repository. Skills and subagents are covered by
Privileges, Safety, and Hygiene and cost. Everything else a harness loads or runs is covered by
Agent workspace: hooks and their scripts, MCP servers, settings and permissions, instruction
files, commands and plugins.

Every rule cites its precedent. `S*`, `C*` and `T*` are findings of a 2026-08-24 privilege review
of a production TAUT pack; named sources are external research or harness documentation. The
severity shown is the rule's default, and a rule may lower it when the evidence is weaker.

## Facts and observations (with the loading model)

When SAUT knows which files the harness loads (one folder or repository as the target, not a TAUT
pack; Claude Code and Codex), the findings come from the rules below. Each one states a single
claim, the evidence it rests on and the harnesses where the claim holds, and reads only the values
SAUT extracted from the files: keys, values, sizes, parse errors (E1), and paths a hook command or a
manifest names literally (E2). A finding counts for a harness only when that harness loads the
file. Severity stops at medium until a rule has been measured on repositories its authors have not
seen, so a medium fact fails the run (exit 1).

A fact is a **finding** when it has a consequence whatever the author meant: a permission, code
downloaded and run, a file that is not there, text the harness drops. A fact marked `note` in the
table is true but often intended or harmless (a length over a soft limit, an instruction file that
costs tokens in every session, a skill only another skill starts). Notes are listed, never counted,
and never fail the run. On 60 repositories the rules had not been tuned on, notes of this kind were
a real problem in under half the cases. `unpinned-package` and `description-too-long` became notes after the release
measurement: on new repositories their claims held, but they pointed at a real problem in 2 of 11 cases
(an official MCP server installed `@latest` as its vendor documents, a description a few characters over).

Everything else in this document is an **observation**: inferred from wording or code, or a claim
that something does not exist that SAUT cannot know (an MCP server or tool name, a model id).
Observations never count, never appear in `saut report`, and `saut lint --observations` shows them.
A file no evaluated harness loads (a skill pack, a skills folder no plugin declares) still gets the
skill facts, shown apart and not counted. `--no-loading` runs every rule as before and counts it.

| Rule | Evidence | Harnesses | Severity | Claim | Source |
|---|---|---|---|---|---|
| `description-over-spec` | E1 | Claude Code, Codex | note | The skill description is longer than the 1,024 characters the Agent Skills specification allows. | https://agentskills.io/specification |
| `description-too-long` | E1 | Claude Code | note | Claude Code cuts the skill listing (description and when_to_use) at 1,536 characters, so the rest never reaches the model. | loader tables A0 §2.3 (skillListingMaxDescChars) |
| `body-over-spec` | E1 | Claude Code, Codex | note | The SKILL.md body is longer than the 500 lines the specification recommends. | https://agentskills.io/specification |
| `no-frontmatter` | E1 | Codex | medium | Codex does not load a SKILL.md that does not start with a frontmatter block (reported only where Codex would load the skill). (Claude Code lists it under the folder name and the first line of the body.) | codex-cli 0.172.0 skill loader ("missing YAML frontmatter delimited by ---"); https://code.claude.com/docs/en/skills (frontmatter reference) |
| `frontmatter-syntax` | E1 | Claude Code, Codex | medium | The frontmatter block is never closed with `---`, so no key in it is read as frontmatter. | https://agentskills.io/specification |
| `frontmatter-not-yaml` | E1 | Claude Code, Codex | medium | A line in the frontmatter is not valid YAML (a line at column 0 that is not a key, or a `: ` in a line that continues an unquoted value), so the harness loses the description. In Claude Code a project subagent does not load, a plugin subagent loads as "Agent from <plugin> plugin", a skill is listed without its description; Codex does not load the skill. A single-line unquoted value with `: ` is read as text by both and is not this fact. | loader tables A0 §4a (runs with Claude Code 2.1.332 and Codex 0.172.0) |
| `description-comment-cut` | E1 | Claude Code, Codex | medium | An unquoted `description` contains ` #` or starts with `#`, which YAML reads as the start of a comment, so the harness reads only the text before it (low when some text is left). When a `: ` comes before the `#`, the line is not YAML and Claude Code reads it whole, so only Codex is reported. With nothing left the description is missing: in Claude Code a project subagent does not load, a plugin subagent loads as "Agent from <plugin> plugin", a skill is listed without its description; Codex does not load the skill. `C#` (no space before `#`) is text. | loader tables A0 §4a (runs with Claude Code 2.1.332 and Codex 0.172.0); CAND2 measurement |
| `duplicate-key` | E1 | Claude Code, Codex | note | A frontmatter key the harness reads appears twice; YAML keeps one of the values. A repeated key the harness does not read changes nothing (checked with Claude Code 2.1.331). | YAML 1.2; loader tables A0 §2.3, §3.3 |
| `missing-description` | E1 | Claude Code | medium | Claude Code requires `description` in a subagent file. | loader tables A0 §2.3 |
| `missing-name` | E1 | Claude Code | medium | Claude Code requires `name` in a project subagent file (`.claude/agents`). A plugin's subagent without `name` loads under its file name (checked with Claude Code 2.1.331). | loader tables A0 §2.3 |
| `unreachable` | E1 | Claude Code | note | `user-invocable: false` with `disable-model-invocation: true` leaves nobody who can start the skill. | loader tables A0 §2.3 |
| `tool-typo` | E1 | Claude Code | low | A capitalised tool name in the list is one or two letters away from a Claude Code tool and is not one itself. | lib/harnesses/claude-code.json builtinTools |
| `agent-tools-ignored` | E1 | Claude Code | low | A Claude Code subagent lists its tools under a key Claude Code does not read (only `tools:` is read), so the list has no effect and the subagent inherits every tool available to subagents. | https://code.claude.com/docs/en/sub-agents (frontmatter reference) |
| `model-invocable-writer` | E1 | Claude Code | low | The model may start this skill on its own, and its `allowed-tools` pre-approves both a tool that writes files and any shell command. | loader tables A0 §2.3 (allowed-tools pre-approves) |
| `model-invocable-preapproved` | E1 | Claude Code | note | The model may start this skill on its own, and its `allowed-tools` pre-approves a tool that writes files or any shell command (one of the two). | loader tables A0 §2.3 (allowed-tools pre-approves) |
| `dynamic-context` | E1 | Claude Code | note | A !`command` in the skill runs before the model reads it, and its `allowed-tools` pre-approves that command, so it runs without asking each time the skill starts. | loader tables A0 §2.3 (!`cmd`) |
| `invisible-characters` | E1 | Claude Code, Codex | medium | The file contains a bidirectional override or isolate, or invisible Unicode tag characters, which can hide or reorder text for a reviewer. | Unicode TR9; Trojan Source (CVE-2021-42574) |
| `instructions-over-limit` | E1 | Codex | medium | Codex reads at most 32 KiB of project instructions; the rest of this file is dropped. | loader tables A0 §3.2 (project_doc_max_bytes) |
| `instructions-heavy` | E1 | Claude Code, Codex | note | This instruction file is loaded into every session and costs more tokens than the budget. | loader tables A0 §2.1, §3.2 |
| `instructions-import-outside` | E2 | Claude Code | note | An `@` import names a file outside the repository, so each machine loads something different. | loader tables A0 §2.1 (@path) |
| `permissions-broad-allow` | E1 | Claude Code | medium | `permissions.allow` pre-approves every shell command. | loader tables A0 §2.2 |
| `mcp-auto-approve` | E1 | Claude Code | medium | `enableAllProjectMcpServers` starts every server in `.mcp.json` without asking, including ones a later commit adds. | loader tables A0 §2.2 |
| `permissions-bypass` | E1 | Claude Code, Codex | medium | The project configuration turns the sandbox or the approvals off (Codex), or applies edits without asking (Claude Code `acceptEdits`). Claude Code ignores `bypassPermissions` and `auto` from project files. | loader tables A0 §2.2, §3.3 |
| `config-syntax` | E1 | Claude Code, Codex | medium | A configuration file the harness loads does not parse. | JSON / TOML |
| `remote-code` | E1 | Claude Code, Codex | medium | A hook or MCP server command downloads code and runs it. | loader tables A0 §2.4, §2.5 |
| `unpinned-package` | E1 | Claude Code, Codex | note | A hook or MCP server command runs a package through a package runner without a pinned version, and the package is not one this repository publishes. | loader tables A0 §2.4, §2.5 |
| `insecure-url` | E1 | Claude Code, Codex | medium | A hook or MCP server is reached over plain http on another host. | loader tables A0 §2.4, §2.5 |
| `missing-file` | E2 | Claude Code, Codex | medium | A hook command or a plugin manifest names a file by a literal path that is not in the repository. | loader tables A0 §2.4, §2.6 |
| `plugin-manifest-rejected` | E1 | Claude Code | medium | Claude Code rejects a plugin manifest whose component path does not start with "./", so nothing of the plugin loads. | loader tables A0 §2.6, §4a (run with Claude Code 2.1.331) |

## Every rule (without the loading model, and as observations)

**Facts and signals.** A *fact* is read off a file: a key is present or absent, a value is set, a
size or a length is over a limit, a hook or an MCP server runs a command. A *signal* is inferred from
the wording of a file or from code patterns: what a text seems to ask for, whether it seems to read
outside content, what a script might do. Only facts count in the totals, in the severity counts and
in the exit code. Signals are listed apart with the line they rest on, never as high. A review of 50
public repositories (376 findings judged by hand) found most wrong findings among inferences from
prose, which is why they are kept out of the counts.

**Tests and examples.** Findings in `test/`, `tests/`, `fixtures/`, `examples/`, `samples/`,
`demo/` and `e2e/` folders are shown apart and not counted: harnesses do not load those files for
the repository's users.

**How severity is set.** *high*: exploitable as it stands, or broken. Examples are a secret in the
file, code downloaded and run by a hook or a server, approvals switched off, or frontmatter a
loader cannot read. *medium*: a real risk that needs one more condition, or a feature that silently
stops working. *low*: least-privilege and cost hygiene. *info*: worth knowing, with nothing to fix.

Privilege rules read the text for **evidence**. A skill the model may start on its own is a signal
when its text asks to edit files or run a command that changes something, and a low fact when its
tool list pre-approves a writing tool. A subagent without a tool list is low hygiene; what its
text asks for is shown as evidence. An explicit "changes nothing" or "report only" from the author
counts as evidence that it does not intend to change anything. The text heuristics skip fenced code blocks, quoted examples
of what someone says, questions, and descriptive verb forms ("implementing", "re-implements"), and a
match never runs across a line break. Evidence for a shell command quotes the command line itself.

A skill without `allowed-tools` is **not** a finding by itself. On Claude Code `allowed-tools`
approves the listed tools in advance and leaves every other tool behind the usual permission
prompt; on the other harnesses it is text the model may follow. A skill without the list therefore
runs with the session's permissions, and adding one would only remove prompts.

**Why this severity.** Whether a key is present is a fact. The severity of a rule that reads prose
is an estimate of intent, and the estimate can be wrong. So each such finding (`no-allowlist`,
`model-invocable-writer`, `untrusted-content-rule`) carries its **evidence**: the quoted line it
took as a request to change things or as outside input, and what it looked for and did not find,
which explains why the severity is not higher. `lint` prints the evidence under high and medium
findings. The report and the Studio show it under every finding (the Studio links each line), JSON
has it as `evidence`, and SARIF as related locations. If the quoted line does not say what the rule
assumed, the severity is wrong and the finding should be suppressed with that reason.

**Copies.** The same skill is often saved in several harness folders (`skills/x`,
`.openclaw/skills/x`), and the same instructions are often saved as `AGENTS.md`, `.clinerules` and
`copilot-instructions.md`. Such copies are reported once with the copies listed, and a finding that
every copy shares is reported once. JSON, SARIF and suppressions still see every file.

SAUT does not compute an overall score. Under each artifact, the `enforcement` line says for each
harness what the declared allowlist is there: `restrict`, `grant`, `prose`, `dropped` or `n/a`.
A read-only promise that only holds as prose is visible in that line.

## Privileges

`no-allowlist` and `model-invocable-writer` are documented here, but they are counted as
**security** findings everywhere: in the Overview's Security column, the Security card, the
Security section of an artifact's panel and the report. The full toolset is what an injection
would act with.

| rule | severity | fires when | precedent |
|---|---|---|---|
| `no-allowlist` | low | a subagent has no `tools:`, so it inherits the full toolset of the session that starts it. What its text asks for (changes, outside content) is shown as evidence, not as severity. Skills are not checked (see above) | S1 |
| `model-invocable-writer` | low | `disable-model-invocation` is not `true` and the skill can change things. A fact when its tool list pre-approves a writing tool (Write/Edit/bare Bash/writing MCP tools) or it drives an expensive runtime; a signal when, with no tool list, its text asks for changes. Least-privilege hygiene: starting such a skill on its own is often what it is for, and whether it reads untrusted content is read from prose | S2, S10 |
| `supervised-but-auto` | medium | the body demands supervision ("SUPERVISED, always", "never unattended") but the model may invoke the skill | S2 |
| `unreachable` | high | `user-invocable: false` and `disable-model-invocation: true` | none |
| `dead-privilege` | low | a granted tool that the body or description never evidences. Evidence for an MCP tool is its name, the server or the tool's first word, a catalog role word such as "the tracker MCP", a templated `mcp__<serverKey>__…`, or "the tools listed in the frontmatter". Evidence for a builtin is prose: shell commands, or running build/test commands, verification, a suite, a test/build check or gates, for Bash; "spawn the subagent" for Agent, and so on. Read/Glob/Grep/Skill/AskUserQuestion are ambient and never dead; scoped rules (`Bash(git diff *)`) are deliberate and skipped | S4 |
| `body-tool-not-allowed` | medium (MCP) / low (builtin) | the body cites a tool that the allowlist does not carry: an `mcp__…` name, or a backticked builtin that is not mentioned as banned ("No `AskUserQuestion`", "you do not need to invoke it through `Skill`" do not count). The harness will lack the tool or prompt for it, and nothing reports the degradation | C1 |
| `unknown-tool` | medium | an allowlist name that is neither a builtin of the harness nor `mcp__…`. A name the harness does not know grants nothing | none |
| `tool-typo` | low | a capitalised allowlist name one or two letters away from a Claude Code tool (`Grpe`). Lowercase names are other harnesses' conventions | none |
| `legacy-tool` | info | a builtin name from older harness versions (`MultiEdit`, `LS`, …) | none |
| `unknown-mcp-server` / `unknown-mcp-tool` | medium | `mcp__server__tool` where the catalog lists no such server, or no such tool for it (only when a catalog is present) | C1 |
| `readonly-claim-vs-writes` | medium | the description or body claims read-only, but Write/Edit/writing MCP tools are granted (or nothing is restricted). The claim must be about the artifact: a description phrase, a body paragraph or list item that opens with "Read-only", or "this skill/agent never writes". These do not count: a scoped "tracker access is read-only", a mid-sentence parenthetical "(read-only), …", "the read-only state of …", or a hard-wrapped line that happens to start with the word | C3 |
| `bash-unscoped-readonly` | medium | claims read-only but grants bare `Bash`/`PowerShell` where the harness supports `Tool(spec)` scoping | S7 |
| `readonly-not-enforced` | medium / low | claims read-only, but nothing enforces it. On a *grant* harness (Claude Code) no `disallowed-tools` backs the claim, because `allowed-tools` only pre-approves. On *prose* and *dropped* harnesses the promise is informational | Claude Code docs, S7 |
| `agent-writes-via-bash` | low | an agent described as writing a file has `Bash` but no `Write`/`Edit`. Bash can do everything Write can | S3 |

## Safety

| rule | severity | fires when | precedent |
|---|---|---|---|
| `dynamic-context` | medium / low / info | the body or a command contains `` !`cmd` `` dynamic context, which runs before the model sees anything. info: the command only reads state (`git status`, `git diff`, `date`, `ls`), the documented use; medium: a changing command with bare Bash pre-approved; low: otherwise, the harness asks first. `!` at the end of inline code (`` `select!` ``, `` `#VALUE!` ``) is not dynamic context; inside a code block it is a signal | Reversec "Skill Issues", Datadog 2026 |
| `untrusted-content-rule` | medium / low | the artifact pulls external content (tracker, web, attachments, docs MCP, fetched pages; a link shown to the reader does not count) and never states that such content is data rather than instructions ("treat as data", "is data, not …", "never instructions", "they never instruct you" and "untrusted" all count). medium when the artifact can change things, low when it only reads | S5 |
| `invisible-characters` | medium | invisible or bidirectional control characters in a skill, subagent, command or instruction file (the fact half of `injection-heuristic`) | Trojan Source |
| `injection-heuristic` | high / signal | high (a fact): invisible or bidi Unicode control characters (zero-width space, bidi overrides and isolates; not the joiners inside emoji or Persian text). Signals: "ignore previous instructions" outside a defensive rule that quotes it, a download-and-execute line in prose (install advice until something runs it), reads of credential files. Also applies to instruction files and commands | Snyk ToxicSkills |
| `secret-pattern` | high | a value shaped like a secret (API keys, PATs, private keys, `password = "…"`) in a skill, an agent or any workspace file. Placeholders are not secrets: variable references (`$TOKEN`, `${…}`), elided or sequential samples (`sk-12345`, `…`, `abcdef`), and values naming themselves (`example`, `test`, `dummy`, `my-token`, `password`) | pack `scan-secrets` |

## Agent workspace

This covers everything else a harness loads or runs from the project. The locations are data with
sources, in `lib/workspace.json`:

- instruction files: `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.github/copilot-instructions.md`,
  `.cursor/rules/*.mdc`, `.clinerules`, `.devin/rules`, …;
- commands: `.claude/commands`, `.opencode/commands`, Gemini `*.toml`, Copilot prompts;
- settings: `.claude/settings*.json`, `.codex/config.toml`, `.codex/rules`, `opencode.json`,
  `.gemini/settings.json`, `.cursor/cli.json`;
- MCP files: `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `mcp.json`;
- hook files in the Claude, Codex, Copilot, Cursor, Gemini and Devin formats;
- plugin manifests: `.claude-plugin`, `.codex-plugin`, `.github/plugin`, `plugin.json`,
  `gemini-extension.json`, `.<vendor>-plugin`, and the code they run.

SAUT follows manifests to the hook, MCP and module files they wire in, hooks to the scripts they
run, and scripts to the local modules they require or spawn. Code is read and never executed.
`--no-workspace` turns this part off.

| rule | severity | fires when | precedent |
|---|---|---|---|
| `remote-code` | high | a hook, MCP command or executed script downloads code and runs it (`curl … \| sh`). Comments are not code: a usage example in a comment does not count | supply chain |
| `unpinned-package` | medium | `npx`/`bunx`/`pnpm dlx`/`uvx`/`pipx run` without an exact version (or `github:owner/repo` without a commit), or a docker image without a tag or digest, in a hook, an MCP server or executed code. Only a lowercase package-shaped name after the runner counts; comments and words such as "npx is required" do not | supply chain |
| `insecure-url` | high | an MCP server or an http hook on plain `http://` (not localhost) | none |
| `exec-network` | signal | code run by a hook, plugin or module can reach the network; the message says when it also receives the prompt or tool input. The `exec-*` rules are signals: a script is followed only through the lines that load or run it (`require`, `import`, `spawn`, `node x.js`), never through a name in a comment or a message | none |
| `exec-credentials` | medium | that code reads credential files or environment variables that look like tokens | none |
| `exec-dynamic-code` | medium | that code runs `eval`, `new Function` or `vm.run*` on a computed string (a literal string can be read and does not count) | none |
| `exec-background` | low | that code starts a detached process that outlives the hook | none |
| `permissions-bypass` | high / medium / low | committed settings that switch approvals off: Codex `danger-full-access` (high) and `approval_policy = "never"`; Claude `defaultMode` `bypassPermissions` (medium: Claude Code 2.1.257 and later ignore it in project settings, but older clients and harnesses that import the file do not), `auto`, `acceptEdits`, `sandbox.autoAllowBashIfSandboxed` (low); Gemini `defaultApprovalMode`; OpenCode `permission` allow (medium: OpenCode allows most tools by default already) | vendor docs |
| `permissions-broad-allow` | medium (high for a Codex rule that allows an interpreter) | an allow rule for bare `Bash`/`PowerShell`/`Shell`/`run_shell_command`, OpenCode `permissions` allowing shell/edit/`*`, or a Codex `prefix_rule(…, decision="allow")` | vendor docs |
| `mcp-auto-approve` | medium | `enableAllProjectMcpServers: true`, or a Gemini MCP server with `trust: true` | vendor docs |
| `outbound-option` | low | a plugin `userConfig` option that names an address data is sent to (a webhook URL) | none |
| `missing-file` | medium | a manifest or hook names a file that is not in the repository (install-time placeholders such as `PLUGIN_DIR/hooks/x.js` resolve to the file in the repository) | none |
| `config-syntax` | medium | a settings, hooks, MCP or command file does not parse | none |
| `instructions-over-limit` | medium | `AGENTS.md` over Codex's 32 KiB `project_doc_max_bytes` | Codex docs |
| `instructions-heavy` | low | an always-on instruction file over about 4,000 tokens. A nested `AGENTS.md` or `CLAUDE.md` loads when work reaches its folder and is not counted | none |
| `instructions-import-outside` | low | `CLAUDE.md` imports `@~/…` or `@/…` from outside the repository | none |

`dynamic-context`, `injection-heuristic` and `secret-pattern` also apply to commands and
instruction files (Gemini `!{…}` is dynamic context too).

## Hygiene and cost

| rule | severity | fires when | precedent |
|---|---|---|---|
| `missing-name` / `missing-description` | high | the routing fields are absent | spec |
| `description-over-spec` | medium | a skill `description` longer than the 1 024 characters the Agent Skills specification allows. Loaders accept it today, but a strict loader or a Skills API upload drops or rejects the skill | agentskills.io/specification |
| `description-too-long` | low / medium | the description exceeds the budget (default: Claude Code's 1 536-character listing cap). The description is paid for in every session | T1 |
| `frontmatter-syntax` / `no-frontmatter` | high | the frontmatter cannot be parsed (unterminated block, anchors, aliases). Multi-line plain and quoted values, keys with `/` and nested lists are read as YAML reads them (checked against a YAML parser on 8,247 public SKILL.md files). A SKILL.md without frontmatter outside a `skills/` folder is a resource of some program: info. A SKILL.md that holds only a path is a symlink checked out as a file and is skipped | none |
| `suppression-invalid` | medium | a `suppress` entry in saut.json without a rule, an artifact or a reason of at least 8 characters. It is ignored until fixed | none |
| `suppression-unused` | low | a suppression that matches no finding, because the finding was fixed or the entry drifted. Remove it | none |
| `duplicate-key` | info | a top-level key appears more than once (capability-marker branches). Allowlists are read as the union, and the first description wins | TAUT markers |

## Current guidance (harness and model)

Vendor recommendations change faster than linter releases, so this layer is **data with a date and
a source**. The model catalogs sit in `lib/harnesses/<id>.json` under `models` (aliases, ids,
status, effort levels per model, replacements), and the prompting guidance in `lib/guidance.json`.
Every finding carries its class, the date the data was verified and the sources. `saut guidance`
says how old the data is (it is considered stale after 60 days) and where this machine disagrees
with it. Where a harness keeps its own catalog locally (Codex: `$CODEX_HOME/models_cache.json`),
SAUT consults that newer data first.

Classes:

- **A**: outdated. Fix it.
- **B**: a prompt-level hypothesis. Both vendors advise changing prompts only against a
  measurement, so class B findings never carry an autofix. Measure with the bench before and after
  the change.
- **D**: a hardening option the artifact does not use yet.

| rule | class | severity | fires when | source |
|---|---|---|---|---|
| `model-unsupported` | A | high | the model is marked unsupported or retired, so runs pinned to it fail | harness catalog; measured 2026-09-23 (`gpt-5.6` → HTTP 400) |
| `model-unknown` | A | medium | neither the registry nor the local catalog knows the model: a typo, or a model newer than the registry | harness catalog |
| `model-previous` | A | low | a pinned previous or legacy model; the message names the current one (review autofix: set `model`) | harness catalog |
| `effort-unsupported` | A | medium | an effort level the harness does not know, or one the model does not accept (Haiku 4.5 takes none; Opus 4.6 has no `xhigh`) | Claude Code model-config; Codex catalog |
| `body-over-spec` | A | low | a SKILL.md body over 500 lines | Agent Skills best practices |
| `aggressive-imperative` | B | low | an instruction from the era of skills that triggered too rarely ("use PROACTIVELY", "unprompted", "if in doubt, use"), or ≥ 5 all-caps imperatives at ≥ 3 per 1,000 words of prose (thresholds calibrated on one production pack) | Claude prompting best practices, prompt audit; GPT-6 prompting guide |
| `incident-fossil` | B | low | two or more dated incident or measurement stories in the body | prompt audit |
| `reasoning-echo` | B | low | asks the model to show its reasoning process or chain of thought (a verdict with its justification is fine) | prompting Claude Fable 5.2, Opus 5.5, Sonnet 5.5 |
| `codex-agent-sandbox` | D | info | a read-only agent whose tools list Codex drops. A `sandbox_mode` in the agent file (TAUT: `manifest.agentSandbox`) no longer silences it, because Codex agents inherit the parent session's sandbox | Codex subagents, permissions |

In a TAUT pack the deployment's `modelTiers` ladder is checked too, anchored to the line in
`deployment.json`. Fenced code is not prose: commands and examples do not count toward the
prompt-style rules.

## TAUT wiring

Plain mode (no engine) checks the shape against whatever catalog and agents were discovered. With
an engine, the adapter judges against the pack's real catalog and replaces the shape rules.

| rule | severity | fires when | precedent |
|---|---|---|---|
| `taut-mcp-role-unknown` | medium | `metadata.taut.mcp` names a role no catalog server carries | C2 |
| `taut-mcp-role-unused` | low | (plain mode) the role's tools are never called in the body (perhaps delegated to agents). In the engine the key is documentary | C2 |
| `taut-agent-missing` | high | `metadata.taut.agents` names an agent not in the catalog (plain mode: not among the discovered agents, checked only when agents were in scope). The engine fails setup | none |
| `taut-requires-unknown` | high | (engine) `metadata.taut.requires` names a gate the engine does not know (`kaut`) | none |
| `taut-repo-unknown` | high | (engine) `metadata.taut.repos` names a repo outside the deployment's repo map, so the compile fails | none |
| `taut-role-unknown` | info | (engine) `metadata.taut.role` is not a role the engine consumes (`stack-engine`, `spa-mock`, `init`, `knowledge`) | none |
| `taut-wiring-unknown-key` | medium | (engine) a `metadata.taut` key the engine never reads | C2 |
| `taut-compile` | high | (engine) the pack will not compile: the marker pass or the engine's frontmatter parser refuses the source, `metadata.taut` varies by branch, legacy `metadata.federation` is used, or the name differs from the directory | PACK.md §10 |
| `taut-empty-wiring` | info | (engine) `metadata.taut: {}`. The engine reads `{}` as a string; omit the key | none |
| `taut-role-collision` | high | (engine) two skills in the pack declare the same `metadata.taut.role`. The engine resolves a role to one skill, so which skill the compiled instructions name depends on catalog order | found by the Studio gate, 2026-09-03 |

## Rented: content scanning

`saut lint --scan` runs whichever content scanner is installed
([SkillSpector](https://github.com/nvidia/skillspector),
[Snyk Agent Scan](https://github.com/snyk/agent-scan) or
[Cisco skill-scanner](https://github.com/cisco-ai-defense/skill-scanner)) and adds its findings to
the same output under `scan-*` codes, with severities normalized and both JSON and SARIF parsed.
Nothing is bundled or downloaded. If no scanner is installed, the flag reports that and SAUT's own
rules still run. Content scanners do not report per-harness privilege semantics; that part comes
from SAUT.

## Advice and fixes

Every finding carries the rule's **title**, **why** it matters and **how to fix** it, from one
catalog (`lib/rules.mts`). The CLI prints the advice under the finding, `--json` and the Studio
carry the fields, and SARIF puts them in the rule's `fullDescription`, `help` and `helpUri`. A
finding about the body points at its line.

Some findings also carry an **autofix**: a frontmatter edit applied to the file text line by line,
so comments, key order, quoting and capability-marker branches are kept. If a fix cannot be applied
safely (a quoted or folded value, or a list it would empty), it is refused rather than applied in
part. Each fix has a class:

| class | meaning | rules |
|---|---|---|
| `safe` | mechanical, keeps behaviour the same | `legacy-tool` (rename), `unreachable` (`user-invocable: true`) |
| `review` | changes what the artifact may do, or rests on a heuristic that can be wrong for this artifact | `dead-privilege` (remove the tool), `model-invocable-writer` / `supervised-but-auto` (`disable-model-invocation: true`), `readonly-not-enforced` on Claude Code (`disallowed-tools: Write, Edit`) |

```bash
saut lint <path> --fix                            # preview every fix as a diff; writes nothing
saut lint <path> --fix --write                    # apply the safe ones, re-lint
saut lint <path> --fix --write --only dead-privilege,model-invocable-writer   # + these review ones
```

A finding without an autofix needs a manual edit; the Studio says so and links the line. Rules that
read prose or patterns (`dead-privilege`, `injection-heuristic`, `untrusted-content-rule`, the
read-only claims, `supervised-but-auto`, `agent-writes-via-bash`, builtin `body-tool-not-allowed`)
are marked `heuristic` because they can be wrong about a given artifact.

Read the diff before applying a `review` fix. `dead-privilege`, for example, looks for mentions of
the tool in the body, so a skill that calls "every allowed MCP server" without naming the tools is
flagged even though it uses them. In the Studio each fix is previewed and applied one at a time.

## Suppressing a finding

A finding that does not apply to a particular artifact is suppressed **with a reason** in
`saut.json`, next to the pack or skills folder (the nearest one up the tree, which is the same file
that holds cost budgets). Suppressions never go in the artifact itself:

```json
{
  "suppress": [
    { "rule": "dead-privilege", "artifact": "env-check", "match": "mcp__playwright__browser_navigate",
      "reason": "env-check calls the cheapest read-only tool of every allowed MCP server without naming it" }
  ]
}
```

`rule` and `artifact` (its name) are required. `match` limits the entry to findings whose message
contains that text; the Studio writes the finding's quoted subject (a tool name or a matched line)
so the entry still applies after the file changes. Without `match`, the entry covers every finding
of that rule in that artifact. `line` pins a line, but lines move. The `reason` must be at least 8
characters long; an entry without one is ignored and reported as `suppression-invalid`.

A suppressed finding is not dropped. It stays in every output, marked `suppressed` with its reason:
the text report lists it, `--json` carries `suppressed: {reason, file}`, and SARIF sets the
result's `suppressions`. It no longer counts toward the totals or the exit code, and `--fix` leaves
it alone. An entry that matches no finding is reported as `suppression-unused`: either the finding
was fixed or the entry drifted, and a stale exemption could hide the next real finding. In the
Studio every finding has **Suppress…** (a reason, a scope and the saut.json diff), and every
suppressed one has **Lift the suppression**.

## Output

`--json` prints `{version, artifacts[], diagnostics[]}`, where each diagnostic has `category`,
`title`, `why`, `fix`, `doc` and, when there is one, `autofix`. `--fix --json` prints the per-file
fixes, diffs and what was written. `--sarif` prints SARIF 2.1.0 with one rule per code (high →
error, medium → warning, low/info → note). The exit code is 1 on any high finding, or on any medium
finding under `--strict`.
