# Changelog

All notable changes to SAUT. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions are [semantic](https://semver.org/) and each release is tagged.

## [Unreleased]

### Changed

- On a TAUT pack, what the older rules infer from wording or code is an observation, as it already
  is everywhere else: shown with `--observations`, never counted and not in the report. Before, a
  pack showed these as findings up to medium. The wiring checks against the pack's catalog
  (`taut-*`) stay findings. The output says so and points to the compiled workspace, where the
  facts are read.

## [0.12.1] - 2026-12-02

### Fixed

- The frontmatter parser cuts a trailing comment the way YAML does: in an unquoted value, a `#`
  that starts the value or follows a space begins a comment, and in a value that continues on more
  lines nothing after it is read. Before, SAUT kept the whole line, so the description it costed and
  checked was longer than the one Claude Code and Codex read. Quoted values, `>` and `|` blocks, and
  `#` inside a word (`C#`, a URL fragment) are unchanged. A subagent whose description starts with
  `#` is reported once, by `description-comment-cut`, not also by `missing-description`. A line
  with `: ` before the `#` is not YAML, and Claude Code reads it whole, comment included; SAUT now
  reads it the same way.
- `description-comment-cut` no longer reports a cut for Claude Code when a `: ` comes before the
  `#`: Claude Code shows such a description whole (checked by a run). Codex still cuts it, and the
  fact stays for Codex. A measurement on 149 repositories found 3 facts; 2 were this case.
- A catalog SAUT finds on its own (`opencode.json`, `.mcp.json`) and cannot parse, such as an
  `opencode.json` with a trailing comma, no longer stops the scan with exit 2; it is skipped. A
  catalog named with `--catalog` still fails.

## [0.12.0] - 2026-12-02

### Added

- `frontmatter-not-yaml` (fact, Claude Code and Codex, medium): a line in the frontmatter that is
  not valid YAML. Two forms: a line at column 0 that is not a key, a list item or a comment (an
  `<example>` block written flush left in a description), and a `: ` in a line that continues an
  unquoted value. Checked with Claude Code 2.1.332: a project subagent with such a line does not
  load, a plugin subagent loads as "Agent from <plugin> plugin", a project skill is listed under the
  first line of its body and a plugin skill is offered only as a slash command. Checked with Codex
  0.172.0: the skill does not load (`failed to load skill … invalid YAML`). A single-line unquoted
  value with `: ` is read as text by both and is not this fact. Measured before the release on 30
  random and 60 searched repositories: 17 of 17 facts confirmed by a run, 15 of 17 a real problem.
- `description-comment-cut` (fact, Claude Code and Codex, medium): an unquoted `description` with
  ` #` in it (often an issue number such as `#12`) is cut there, because YAML reads the rest as a
  comment; both harnesses read only the text before it (low). A description that starts with `#` is
  empty: Claude Code does not load a project subagent, shows a plugin subagent as "Agent from
  <plugin> plugin" and lists a skill without its description, and Codex does not load the skill
  (medium). `C#` without a space before `#` is text.

### Fixed

- A scan of a very large repository (over about 120 thousand files under one folder) stopped with
  `RangeError: Maximum call stack size exceeded`. The file walk and the diagnostic lists no longer
  pass a whole list as call arguments.

## [0.11.1] - 2026-12-02

### Fixed

- The MCP catalog search stays with the target. It looked in sibling folders of every folder above
  the target, so a scan could take another project's `catalog/mcp.json` or `~/.mcp.json`, and stop
  when that folder was removed during the scan. Now it reads the target, its subfolders one level
  down and the folders above it up to the git root, and never the home or temp folder or above.
- The changelog for 0.11.0 has one heading; the first part of that release is a subsection.

## [0.11.0] - 2026-11-26

### Added

- **Loading model** for Claude Code and Codex (`lib/loading.mts`): which file of a repository the
  harness loads when started at its root, when (`start`, `on-touch`, `on-invoke`, `on-install`,
  `support`) and by what chain, from the harness documentation and live runs. No folder-name
  lists: a file no loading rule reaches is not loaded. `saut inventory <dir>` prints it as JSON.
- **The report opens with the inventory**: what the chosen harness loads from the repository,
  grouped by when, with the trust or review step that applies, then the agent files SAUT found
  that the harness does not load from here. JSON: `inventory`, `loadingNote`, `views[].evaluated`,
  `views[].counts.notLoaded`, `totals.notLoaded`, findings' `loaded` and `loads`.
- `--no-loading`: count every finding as before (a skill pack checked before it is published).
- **Facts with a passport** (`lib/extract.mts`, `lib/facts.mts`): 25 rules, each with one claim,
  its evidence level (E1 a value read off a file, E2 a path a file names literally), the harnesses
  where it holds, the model fields it reads and its source. A rule that reads a field its passport
  does not list fails at run time. New rules: `tool-typo` (a capitalised name one or two letters
  from a Claude Code tool), `invisible-characters` (the fact half of `injection-heuristic`),
  `agent-tools-ignored` (a subagent's tool list under `allowedTools:` or another key Claude Code
  does not read, so the subagent inherits every tool). `no-allowlist` and `legacy-tool` are
  observations: true, but rarely a problem on real repositories. A runtime claim on a file
  nothing loads reads "if someone installs it: …".
- Hook findings point at their own line when several events run the same command.
- **Notes.** A fact that is true but often intended is a note: `description-over-spec`,
  `body-over-spec`, `duplicate-key`, `unreachable`, `dynamic-context`, `instructions-heavy`,
  `instructions-import-outside`. Notes are listed (lint: `note`; report: a Notes section;
  JSON: `note: true`, `counts.notes`, `totals.notes`), never counted and never fail the run.
- `model-invocable-writer` needs both a file writer and any shell command pre-approved; one of the
  two alone is the note `model-invocable-preapproved`.
- `invisible-characters` counts bidi overrides and isolates and Unicode tag characters; embeddings
  and zero-width spaces, common in copied text, are not this fact.
- `unpinned-package` skips a package the repository publishes itself (a `package.json` or
  `pyproject.toml` name anywhere in the tree, up to six levels down).
- A hook path behind `${VAR:-default}` reads as `${VAR}/…`, not as a literal path.
- `instructions-heavy` counts the 32 KiB Codex reads, not the whole file, for Codex.
- With the loading model, "what the setup adds" lists only what is read off the files: skills the
  model may start, pre-approved shell and edits, tool lists, hooks and MCP servers. The rows inferred
  from a skill's wording (asks for changes, reads outside content) are left out.
- `no-frontmatter` is a Codex claim: Codex skips a SKILL.md without frontmatter, Claude Code lists
  it under the folder name and the first line of the body.
- A hook under an event Codex does not dispatch (a Cursor hooks file in a plugin) is not a Codex fact.
- `--observations`: `saut lint` also shows what the older rules infer from wording or code.

### Changed

- After a second measurement on 120 new repositories: `missing-name` applies to project subagents only
  (a plugin's subagent without `name` loads under its file name), `duplicate-key` reports only keys the
  harness reads, and `no-frontmatter` only where Codex would load the skill. All three checked against
  Claude Code 2.1.331 or the loader tables.
- A plugin manifest with a component path that does not start with `./` is rejected by Claude Code, and
  nothing of the plugin loads (checked with Claude Code 2.1.331). The inventory now shows the plugin's files
  as not loaded for Claude Code, and the new fact `plugin-manifest-rejected` names the path.
- `unpinned-package` and `description-too-long` are notes: listed, never counted. On the release
  measurement (130 repositories SAUT had not seen) their claims held, but they pointed at a real
  problem in 2 of 11 cases.
- A file that starts with a byte order mark is read without it. A `.mcp.json` with one stopped the
  whole scan; Claude Code reads such a file.
- **Findings sit behind the loading model.** A finding in a file neither Claude Code nor Codex
  loads from the scanned folder is marked `loaded: false`, shown apart and not counted in totals,
  per-harness counts or the exit code. A finding specific to one harness counts only where that
  harness loads the file. It applies to one directory target that is not a TAUT pack; a skill
  directory as the target is checked as that skill.
- Harnesses without a loading model (Copilot, Cursor, OpenCode) are reported as not evaluated.
- **With a loading model only facts count.** Every other finding is an observation: not counted,
  not in `saut report`, shown by `saut lint --observations`. Among them: `secret-pattern` (use a
  content scanner), `unknown-tool`, `unknown-mcp-server` and `unknown-mcp-tool` (SAUT cannot know
  every name), `exec-*`, `dead-privilege`, `readonly-*` and the other rules that read prose.
- Severity stops at **medium** until a rule is measured on unseen repositories, and a medium fact
  exits 1. Claims narrowed to what the loader tables support: Claude Code ignores
  `bypassPermissions` and `auto` from project settings (no finding); Codex `danger-full-access` and
  `approval_policy = "never"` say they apply only in a trusted project; `dynamic-context` is a fact
  only when `allowed-tools` pre-approves the command (otherwise the call stops); `unpinned-package`,
  `remote-code` and `insecure-url` read only hook and MCP configuration, not script code;
  `missing-file` follows only literal paths, with `${CLAUDE_PLUGIN_ROOT}` taken from the loading
  model; `frontmatter-syntax` is a fact only for an unclosed block; `missing-description` and
  `missing-name` for Claude Code subagents; `description-too-long` is the 1,536-character listing cut.
- The Studio keeps every rule as before (`--no-loading`) until its v2 view.

### First part of this release: facts and signals

Work done before the loading model. Signals and `live: false` still apply with `--no-loading` and
to observations; with the loading model, the sections above decide what counts.

A review of the reports for 50 public repositories (376 findings judged against the files: would
the maintainer accept it?) found that 9 % of the high findings held as written. Most wrong findings
were inferences from prose and pattern matches on comments, inline code and placeholders. This
release separates what is read off a file from what is inferred, and fixes each class of mistake
found there. Every finding the review judged a real problem is still reported, as a fact or a
signal, except one whose only evidence was a misread `!`.

#### Added

- **Facts and signals.** A finding inferred from wording or code patterns is a *signal*: listed
  apart with the line it rests on, never high, not counted in totals, per-harness counts or the
  exit code. JSON findings carry `signal`; totals and views carry `signals`.
- **Tests and examples are not counted.** Findings in `test/`, `fixtures/`, `examples/`,
  `samples/`, `demo/` and similar folders carry `live: false` and are shown apart (`notLive`).

#### Changed

- `no-allowlist` (subagent without `tools:`) is low; what its text asks for stays as evidence.
- `model-invocable-writer` is low: a fact when a tool list pre-approves a writing tool, a signal
  when only the text asks for changes. A second review (EXP-6) found that starting such a skill on
  its own is usually what it is for; what remains is least-privilege hygiene.
- OpenCode `"*": "allow"` is medium: OpenCode allows most tools by default already.
- `unpinned-package` ignores `npx --version` checks and runners named inside messages (errors,
  logs, `echo`).
- `description-over-spec` is medium until a loader is shown to drop such a skill; `body-over-spec`
  is low.
- `dynamic-context`: info when the command only reads state (`git status`, `date`), medium for a
  changing command with bare Bash pre-approved, low otherwise. `!` at the end of inline code
  (`` `select!` ``, `` `#VALUE!` ``) is no longer dynamic context.
- `injection-heuristic`: invisible and bidi control characters stay a high fact (emoji and Persian
  joiners no longer count); the phrase, download-in-prose and credential-file checks are signals,
  and the phrase is ignored inside a defensive "data, not instructions" rule.
- `secret-pattern` ignores placeholders: variable references, elided or sequential samples and
  values that name themselves (`example`, `test`, `my-token`, `password`).
- Executed code is read without its comments: `remote-code`, `unpinned-package` and the `exec-*`
  rules no longer fire on usage examples in comments. A script is followed only through lines that
  load or run it. `unpinned-package` reads only lowercase package names (not "npx is required"),
  keeps `github:owner/repo` whole, and treats a version from a variable as not provably floating.
- Frontmatter: multi-line plain and quoted values, keys with `/` and nested lists under list items
  parse as YAML does (no false `frontmatter-syntax` on 8,247 public SKILL.md files compared with a
  YAML parser). A space-delimited `allowed-tools` is read as the specification writes it.
- "Reads outside content" ignores `git fetch`, "data fetching" and prohibitions ("never fetch");
  "Read only the matching file" is not a read-only claim; "supervised fine-tuning" is not a demand
  for supervision.
- Copilot custom agents (`.github/agents/*.agent.md`) are not checked against Claude Code tool names.
- A nested `AGENTS.md` / `CLAUDE.md` is not reported as loaded in every session.
- A SKILL.md without frontmatter outside a `skills/` folder is an info note; a SKILL.md that holds
  only a path (a symlink checked out as a file) is skipped.

#### Fixed

- An `.mcp.json` with `env` as an object (the Claude Code format) stopped the whole scan.
- A referenced file that cannot be read no longer stops the report (it is left out of the cost).

## [0.10.0] - 2026-11-15

The rules were recalibrated after a review of the reports for obra/superpowers and
mattpocock/skills. On both, every skill was flagged, the top finding was "No tool allowlist", and
some evidence quoted example dialogue or the opening of a code block.

### Changed

- **A skill without `allowed-tools` is no longer a finding.** On Claude Code `allowed-tools`
  approves tools in advance and restricts nothing; on the other harnesses it is text. A skill
  without it runs with the session's permissions, and the old fix (add the list) only removed
  prompts. `no-allowlist` now applies to subagents, whose `tools:` does restrict on Claude Code.
- **`model-invocable-writer` covers skills without a tool list.** When the model may start a skill
  on its own and its text asks for changes, it is medium; with untrusted input it is high. The fix
  is `disable-model-invocation: true`, or a reading and a writing skill and a "data, not
  instructions" line.
- **Text heuristics read only the author's own requests.** They skip fenced code blocks, quoted
  examples of what someone says, questions, descriptive verb forms ("implementing",
  "re-implements") and nouns ("all fixes"), and a match no longer runs across a line break (a
  heading and the next paragraph). `git merge-base` no longer counts as a command that changes
  something. Evidence for a shell command quotes the command line, not the line that opens the
  code block.
- **The report's capability list shows what differs from a plain session** on the chosen harness:
  skills the model starts on its own that ask for changes, outside content, tools approved in
  advance (Claude Code), and whether subagents are held to their tool lists. "Run shell commands
  15 of 15" described any session and is gone. The file table shows each tool list, or "none,
  session permissions".
- Report JSON: on each artifact `toolList` (`present`, `shell`, `edit`, `mcp`) and `asksForChanges`
  replace `can`; each view has `capabilities`, `skillAllowlist` and `agentAllowlist`.

Checked against ~230 artifacts and ~170 workspace files (installed plugins and marketplaces,
`~/.claude/skills`, the TAUT engine and packs, the test fixtures, superpowers, mattpocock/skills):
findings went from 491 to 394. Every difference is one of the classes above; subagent
`no-allowlist` findings are unchanged apart from three descriptive phrases no longer read as
requests.

[Unreleased]: https://github.com/yurgeno/saut/compare/v0.12.1...HEAD
[0.12.1]: https://github.com/yurgeno/saut/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/yurgeno/saut/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/yurgeno/saut/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/yurgeno/saut/releases/tag/v0.11.0
[0.10.0]: https://github.com/yurgeno/saut/releases/tag/v0.10.0

## [0.9.1] - 2026-11-15

### Fixed

- The TAUT adapter's import of the TAUT engine, whose path is known only at run time, is marked
  for bundlers to leave alone. SAUT Cloud builds the engine for the browser, and the build failed
  on it. Nothing changes when SAUT runs in Node.

[0.9.1]: https://github.com/yurgeno/saut/releases/tag/v0.9.1

## [0.9.0] - 2026-11-15

### Changed

- **`saut report` writes a readable Markdown report.** It follows what a reader does with it: a
  summary with what the agent setup can do (run shell commands, write files, use MCP tools, start
  without being asked, read outside content) and the token cost, then the findings grouped by
  problem, each with the files it affects, its evidence as quoted lines, the fix and whether the
  CLI can apply it, then the smaller suggestions, the list of files and one line for every other
  harness. For a repository on github.com or gitlab.com every evidence line links to the file at
  the scanned commit. A local scan shows paths inside the scanned folder. The HTML and JSON
  formats keep their structure.
- **The report is for one harness.** `--view <id>` picks it (default `claude-code`). The scan
  still covers every harness; the view keeps the findings that apply there and leaves out the
  files the harness does not load, such as subagents on Copilot and Cursor.
- The rule catalog (the title, why and fix shown by `lint`, the Studio, SARIF and the report) reads
  as plain prose, without em dashes.

### Added

- Report JSON: `views` (counts, loaded files and cost per harness); on each artifact `can`
  (`shell`, `edit`, `mcp`, `everything`), `startsOnItsOwn` and `readsOutside`; `source.label` for
  a remote target.

### Fixed

- `bash-unscoped-readonly` and `codex-agent-sandbox` now name the harness they apply to (Claude
  Code and Codex). Model and effort findings on frontmatter name Claude Code. Before, they counted
  on every harness.

[0.9.0]: https://github.com/yurgeno/saut/releases/tag/v0.9.0

## [0.8.3] - 2026-11-15

### Changed

- **All documentation reads as plain prose.** README, `docs/BENCH.md`, `docs/STUDIO.md`,
  CONTRIBUTING, SECURITY, NOTICE, CITATION, the issue templates and this changelog are rewritten
  without em dashes or slogans; version headings use the Keep a Changelog `[x.y.z] - date` form.
  Literal CLI output in examples is shown as the CLI prints it.

### Fixed

- `docs/BENCH.md` said the bench has three levels; it has four (L4 scenario graders).

[0.8.3]: https://github.com/yurgeno/saut/releases/tag/v0.8.3

## [0.8.2] - 2026-11-15

### Changed

- **The rules reference reads as plain prose.** `docs/RULES.md` is rewritten in plain sentences:
  no em dashes, no slogans, and table cells without a precedent say `none`. Rule codes, severities,
  section headings (and so every documentation anchor) and behaviour are unchanged.

[0.8.2]: https://github.com/yurgeno/saut/releases/tag/v0.8.2

## [0.8.1] - 2026-11-15

### Changed

- **SAUT now stands for Surface Assurance Under Trust** (was Skill Assurance). Since 0.8.0 SAUT
  checks the whole agent surface a harness loads from a repository: skills, subagents, MCP servers,
  hooks and their scripts, settings and permissions, instruction files and plugins. The name, the
  CLI, `saut.json` and every option stay the same. README, CLI help, `CITATION.cff`, package
  keywords and the rules reference describe the agent surface instead of skills alone.

[0.8.1]: https://github.com/yurgeno/saut/releases/tag/v0.8.1

## [0.8.0] - 2026-11-15

### Added

- **Remote targets.** `saut lint|cost|passport <git url>` scans a repository without a local
  clone: `https://`, `ssh://`, `git@host:owner/repo` or `file://`, with `#<ref>` and
  `:<path>`, and GitHub/GitLab browse URLs as copied. One commit is fetched read-only into a
  temporary directory and removed after the run (`--keep`, `--timeout`). Untrusted by
  construction: no submodules, hooks or `ext::`, symlinks as plain files, no credential
  prompts, `http://`/`git://` refused; `--live`, `--fix`, `test` and `studio` refuse a remote
  target. Paths read `host/owner/repo@<commit>/…`; JSON gains `sources`, SARIF
  `versionControlProvenance`.
  An https URL with a user part (`https://<token>@host/…`) is refused like a password, so a token
  never reaches the output. Configuration from the repository is parsed defensively: a TOML key
  that names the object prototype (`__proto__`, `constructor`, `prototype`) is a syntax error.
- **Studio: scan a repository from the page.** `saut studio` with no argument opens a start
  page that takes a git repository URL; a Studio over a folder has the same field in its
  header. The repository is shown in the same tab (← Close and Back return); a read-only Studio
  of its own serves it behind a relay (`x-saut-ws`), and its server refuses save, fix,
  suppression, bench, agent review and validation. Close removes the fetched copy; the rest go
  when the Studio stops. `saut studio <url>` opens one directly. Each Studio's session cookie now
  carries its port.
- **The agent workspace.** Hooks, MCP servers, settings and permissions, always-on instruction
  files, commands, plugin manifests and the code they run are scanned alongside skills and agents,
  for Claude Code, Codex, Copilot, Cursor, OpenCode, Gemini CLI, Cline and Devin/Windsurf (locations
  as dated, sourced data in `lib/workspace.json`). Manifests are followed to the hook, MCP and
  module files they wire in, hooks to their scripts, scripts to the local modules they load or
  spawn; plugins in marketplace subfolders are scanned from their own root; install-time
  placeholders (`PLUGIN_DIR/hooks/x.js`) resolve to the file in the repository. Nothing is
  executed. New rules: `remote-code`, `unpinned-package`, `insecure-url`, `exec-network`,
  `exec-credentials`, `exec-dynamic-code`, `exec-background`, `permissions-bypass`,
  `permissions-broad-allow`, `mcp-auto-approve`, `outbound-option`, `missing-file`,
  `config-syntax`, `instructions-over-limit`, `instructions-heavy`, `instructions-import-outside`;
  `dynamic-context` (also Gemini `!{…}`), `injection-heuristic` and `secret-pattern` apply to
  commands and instruction files. A small TOML reader (`lib/toml.mts`) keeps SAUT dependency-free.
  `--no-workspace` skips it. The report and the Studio gain an Agent workspace section.
  A workspace file can be named directly (`saut lint .claude/settings.json`); a file a manifest
  wires in is scanned whatever order the folder walk finds it in.
- **Copies count once.** One skill in several harness folders, or one instruction text saved for
  several harnesses, is one unit with its copies listed; a finding every copy has is one finding
  (lint text, report, Studio rows and totals). JSON, SARIF and suppressions still see every file.
  Copies are the same kind and name in the same place once harness folders (`.openclaw/`,
  `.claude/`…) are set aside; two plugins' skills that share a name stay two.
- **Overview rule filter is rule × severity.** Each part of a Security-card split (`high 2 ·
  medium 11 · low 26`) filters to those artifacts; the filter chip switches severity; each row
  shows the rule's severity there.
- **Why this severity.** Findings whose severity is read from prose (`no-allowlist`,
  `model-invocable-writer`, `untrusted-content-rule`) carry `evidence`: the quoted line taken as a
  request to change things or as outside input, and what was looked for and not found. Shown in
  `lint` (high/medium), the report, Studio (each line links to the editor), JSON and SARIF
  (related locations).
- **`saut report <dir | url>`.** One complete document: source (repository, ref, commit),
  verdict, totals, security at a glance, a per-artifact table with enforcement per harness and
  cost, and every finding with its fix, guidance class and sources. Markdown to stdout;
  `--out file.html` writes a self-contained page (light and dark), `--json` / `--format json`
  the data. Exits as `lint`.

### Changed (behaviour)

- **One meaning of "security" on every screen.** `no-allowlist` and `model-invocable-writer` are
  security findings (category `security`; still documented under Privileges): the Overview's
  Security column, the Security card, an artifact's Security section and the report count the same
  set. Before, the card listed them while the column and the panel filed them under Privileges.
- **Severity calibrated rule by rule** (docs/RULES.md, "How severity is set"). Privilege rules read
  evidence: `no-allowlist` is high only for untrusted input plus a request to change files, medium
  for a request to change things, low for read-and-report skills (an author's "changes nothing"
  counts). Untrusted input means the text reads a ticket, issue or page ("fetch it from the tracker"),
  not that it writes tickets or names the tracker; lines that describe another skill ("- **`/x`** …")
  and plural nouns ("scattered edits") are not requests; `model-invocable-writer` needs the skill to ask for changes or be granted mutators
  (high only with untrusted input). Lowered: `supervised-but-auto`, `unknown-tool`,
  `unknown-mcp-server`/`-tool`, MCP `body-tool-not-allowed` (medium); `dead-privilege`, builtin
  `body-tool-not-allowed`, `agent-writes-via-bash` (low); `readonly-not-enforced` medium/low;
  `untrusted-content-rule` low when the artifact cannot act. `injection-heuristic` is high for
  invisible Unicode and download-and-execute. A bare link in the text is no longer "external
  content". On the production TAUT pack: 16 high → 3.

- `saut studio` without an argument no longer opens the current directory; use `saut studio .`.

### Changed

- **Claude Fable 5.2 in the Claude Code model catalog.** `fable` now resolves to
  `claude-fable-5-2` (Claude Code 2.1.321; Fable 5 in Claude apps gateway sessions), current with
  five effort levels, Claude Code default `medium`. `claude-fable-5-1` moves to previous with
  `fable` as the replacement; `claude-mythos-5-2` (limited availability) is listed as current.
  The provider note names what `opus`/`sonnet`/`haiku` resolve to on Bedrock, Foundry and Claude
  Platform on AWS; `claude-sonnet-4-5` notes its API retirement on 2026-11-30.
  `SubagentHandback` joins the built-in tools. Catalog re-verified 2026-11-15.
- **GPT-6.1 in the Codex model catalog.** `gpt-6.1-sol` (the Codex default from codex-cli 0.161.0)
  and `gpt-6.1-terra` (codex-cli 0.165.0) are current; `gpt-6-sol` moves to previous with
  `gpt-6.1-sol` as the replacement; `gpt-5.6-terra` now points to `gpt-6.1-terra` and
  `gpt-5.6-sol` to `gpt-6.1-sol`; `gpt-5.5` is retired (Codex, ChatGPT sign-in, 2026-10-14).
  The skills doc moved to learn.chatgpt.com/docs/build-skills. Re-verified 2026-11-15.
- **`codex-agent-sandbox` no longer accepts a per-agent sandbox.** The Codex subagents doc now
  says `sandbox_mode`, `approval_policy`, `model_provider` and `mcp_servers` in a custom agent
  file do not override the parent session. A TAUT `manifest.agentSandbox` entry no longer
  silences the finding; the message says the sandbox there is ignored, and the fix points at
  `features.shell_tool = false` or a read-only parent session. New degradation
  `CX-AGENT-SANDBOX-INHERITED`.
- **Guidance.** Every prompting rule re-verified 2026-11-15; `reasoning-echo` and
  `aggressive-imperative` cite *Prompting Claude Fable 5.2*. Examples use `codex=gpt-6.1-sol`.
  The freshness test no longer pins dates.

Sources: [Fable 5.2 overview](https://platform.claude.com/docs/en/models/fable-5-2/overview),
[Prompting Claude Fable 5.2](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-fable-5-2),
[Claude Code model configuration](https://code.claude.com/docs/en/model-config),
[Claude Code changelog 2.1.294–2.1.325](https://code.claude.com/docs/en/changelog),
[tools reference](https://code.claude.com/docs/en/tools-reference),
[Codex models](https://learn.chatgpt.com/docs/models),
[Codex subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents),
[OpenAI deprecations](https://developers.openai.com/api/docs/deprecations),
[Using GPT-6](https://developers.openai.com/api/docs/guides/latest-model).

[0.8.0]: https://github.com/yurgeno/saut/releases/tag/v0.8.0

## [0.7.7] - 2026-10-22

### Fixed

- **`metadata.taut.maturity` is a wiring key the engine reads.** TAUT v0.8.0 marks draft skills
  with it; the TAUT adapter no longer reports it as `taut-wiring-unknown-key`.

[0.7.7]: https://github.com/yurgeno/saut/releases/tag/v0.7.7

## [0.7.6] - 2026-10-15

### Fixed

False positives found by linting two real packs (about a third of their findings were wrong):

- **A negated use verb bans the tool it governs.** `body-tool-not-allowed` read "you do
  **not** need to invoke the skill through `Skill`" as a use: only a negation right before the name
  counted. A negated use verb (use, call, invoke, run, ask, spawn, delegate…) whose object is the
  tool, in the same clause, now counts too. A negation that governs something else ("when no doc
  exists use `Skill`", "don't guess and ask via `AskUserQuestion`") is still a use.
- **A read-only claim is about the artifact.** "Tracker access is strictly read-only", "reads the
  tracker issue (read-only)", "the read-only state of every member repo" and a hard-wrapped line
  that merely starts with "read-only" no longer make an artifact read-only, so
  `readonly-claim-vs-writes`, `readonly-not-enforced` and `bash-unscoped-readonly` stop firing on
  them. A closing "(read-only)." still is a claim, and a bold list item ("- **Read-only + run
  gates only.**") is now recognised as one.
- **More ways to say "content is data".** `untrusted-content-rule` accepts "… never
  instructions", "never an instruction to you" and "they never instruct you".
- **More evidence for `dead-privilege`.** The description counts ("writes …/_raw.md" is a
  `Write`; "never edits code" is no `Edit`); running verification, a suite or a check next to a
  test or build is `Bash`; "web pages" and "fetched" are `WebFetch`; for MCP tools a templated
  `mcp__<serverKey>__…`, a pointer at the allowlist ("the tracker tools listed in the
  frontmatter") or a catalog role word followed by MCP/server/tools ("the tracker MCP") counts. A
  bare role word ("the tracker") does not.

[0.7.6]: https://github.com/yurgeno/saut/releases/tag/v0.7.6

## [0.7.5] - 2026-10-15

### Fixed

- **Running build/test commands or gates is evidence of `Bash`.** `dead-privilege` reported a
  granted `Bash` as unused when the body ran shell work only in prose, such as "re-run each affected
  repo's build/test commands", "run gates only". A run verb followed on the same sentence by
  build/test/lint/typecheck commands, scripts or suites, or by gates, now counts; reading or
  listing such commands still does not.

[0.7.5]: https://github.com/yurgeno/saut/releases/tag/v0.7.5

## [0.7.4] - 2026-10-15

### Fixed

- **A banned tool no longer reads as a used one.** `body-tool-not-allowed` skipped no context: a
  constraint like "No `AskUserQuestion`, return findings as text" was reported as the body using
  `AskUserQuestion`. A backticked builtin right after a prohibition on its line (`no`, `not`,
  `never`, `without`, `avoid`, `do not use the …`) is now a ban, not a use; the finding's line
  points at the first real use.
- **Studio labels lines in the editor's numbering.** Findings carry file lines, but the form
  editor numbers the body from 1, so a finding at "line 52" pointed past a 47-line body. In form
  mode a body finding now reads "body line 41" (the file line stays in the tooltip); the source
  editor keeps file lines.

[0.7.4]: https://github.com/yurgeno/saut/releases/tag/v0.7.4

## [0.7.3] - 2026-10-10

### Changed

- **Claude Haiku 5.5 in the Claude Code model catalog.** `haiku` now resolves to
  `claude-haiku-5-5`, the alias target from Claude Code 2.1.293 on the Anthropic API. The
  catalog lists it as current with five effort levels (default `medium`); it is the first Haiku
  that takes effort, so `haiku` with an `effort:` is no longer `effort-unsupported`.
  `claude-haiku-4-5` moves to previous: a skill or agent pinned to it gets `model-previous` with
  `haiku` as the replacement, and an effort on it is still `effort-unsupported`. On Bedrock,
  Google Cloud, Foundry and Claude Platform on AWS `haiku` still resolves to Haiku 4.5 (catalog
  note). Catalog re-verified 2026-10-10.
- **Bench defaults.** The cheap Claude model and the L4 judge stay the `haiku` alias, so they
  now run Haiku 5.5 on Claude Code 2.1.293 or newer. Haiku 5.5 thinks by default and its
  tokenizer counts the same text as about 30 % more tokens, so per-run cost and token totals
  shift against earlier Haiku 4.5 results. Re-baseline before comparing.
- **Guidance unchanged.** `reasoning-echo` is not extended to Haiku 5.5: its safeguard
  categories are `cyber`, `bio`, `frontier_llm` and `general_harms`, without
  `reasoning_extraction`.

Sources: [Claude Code model configuration](https://code.claude.com/docs/en/model-config),
[Claude Code changelog 2.1.293](https://code.claude.com/docs/en/changelog),
[What's new in Claude Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/whats-new-haiku-5-5),
[Prompting Claude Haiku 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-haiku-5-5).

[0.7.3]: https://github.com/yurgeno/saut/releases/tag/v0.7.3

## [0.7.2] - 2026-09-29

### Changed

- **Claude Sonnet 5.5 in the Claude Code model catalog.** `sonnet` (and `sonnet[1m]`) now
  resolve to `claude-sonnet-5-5`, the alias target from Claude Code 2.1.284 on the Anthropic
  API. The catalog lists it as current (five effort levels, default `medium`); `claude-sonnet-5`
  moves to previous, so a skill or agent pinned to it gets `model-previous` with `sonnet` as the
  replacement. Catalog re-verified 2026-09-29.
- **Guidance.** `reasoning-echo` now applies to Sonnet 5.5 as well: its safeguards decline
  requests to reproduce internal reasoning (`reasoning_extraction`), and the vendor says to remove
  such instructions. `aggressive-imperative` covers Sonnet 5.x. Both re-verified 2026-09-29.

Sources: [What's new in Claude Sonnet 5.5](https://platform.claude.com/docs/en/models/sonnet-5-5/whats-new-sonnet-5-5),
[Prompting Claude Sonnet 5.5](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-5),
[Claude Code model configuration](https://code.claude.com/docs/en/model-config),
[Claude Code changelog 2.1.284](https://code.claude.com/docs/en/changelog).

[0.7.2]: https://github.com/yurgeno/saut/releases/tag/v0.7.2

## [0.7.1] - 2026-09-24

### Fixed

- **A closed reader crashed the CLI on macOS.** 0.7.0 kept the exit code when a reader closes
  a pipe early (EPIPE), but a child's stdout on macOS is a socket, which reports the same
  event as `ENOTCONN` (or `ECONNRESET`), and the CLI then crashed with a stack trace. All three
  are now treated as a closed reader. Caught by the macOS CI job of the 0.7.0 release.

[0.7.1]: https://github.com/yurgeno/saut/releases/tag/v0.7.1

## [0.7.0] - 2026-09-24

The Studio becomes a workbench: every finding says how to fix it, mechanical fixes apply
through a diff, vendor guidance is dated data, the bench measures an edit before and after, a
finding can be suppressed with a reason, and an agent review proposes changes that SAUT checks
before they reach the editor. An enterprise review hardened the whole surface.

**Upgrading:**
- `saut studio` prints an address with a one-time key (`/?k=…`). Open that one; the bare
  address answers 403.
- Bench results are written to `~/.saut/results/` (`$SAUT_HOME`), not under the artifact;
  run ids carry milliseconds. Earlier results stay where they were.
- The Studio reads and writes only skill `SKILL.md` and agent files.
- `--model` / `--only` values that were silently ignored are now usage errors (exit 2).

### Added

- **Agent review in the Studio.** One `claude -p` call (model of your choice, `sonnet` by
  default; input tokens shown before, the reported cost after) reviews the artifact against
  its findings and the dated, sourced vendor guidance. It may only propose changes that cite a
  finding or a guidance entry, classed A/B/D; each is a search/replace SAUT checks (it must
  match exactly once), applies in memory and re-lints to show what it resolves and introduces.
  Proposals go to the editor, never to the file; B ones are meant for the before/after bench.
  The reviewer runs in an empty directory with no tools; each review is kept under
  `~/.saut/results/<artifact>/reviews/`.

- **Suppressing a finding, with a reason.** `saut.json` `suppress: [{rule, artifact, match?,
  reason}]`. A suppressed finding stays in every output, marked with its reason (SARIF
  `suppressions`), and stops counting toward the totals and the exit code; an entry without a
  reason is ignored (`suppression-invalid`), one that matches nothing is reported
  (`suppression-unused`). The Studio suppresses and lifts through a diff of `saut.json`.
- **Security in the Studio.** The Overview's Security card lists the security rules that fire
  and where, filters the table by rule, names the installed content scanner (or says none is,
  and links them), and runs it; the scan's findings join the Overview and each artifact.

- **The bench in the loop.** A model per harness (`--model claude-code=sonnet,codex=gpt-6-sol`,
  and a model picker per harness in the Studio) recorded with every run; `--label` / `--pair`
  name runs in a per-artifact history. The Studio's Bench view adds a cost estimate before a
  run (model runs, and dollars from this artifact's earlier runs), a case editor that writes
  `evals/<case>/prompt.md` (or the generated cases as files), the history, a side-by-side
  **Compare** of two runs, and **Measure: saved vs my edit**, which runs the same cases on the saved file
  and on an unsaved edit in a throwaway copy, landing as a before/after pair. Class-B guidance
  findings link to it.

- **Studio, rebuilt as a workbench.** Four views: **Overview** (every skill and agent with its
  high/medium/security counts, guidance A·B·D, fixable findings and token cost, sortable and
  filterable), **Skill** (a form and the raw file in CodeMirror editors, findings re-linted on
  the unsaved text as you type, finding lines tinted in the editor, a sticky save bar),
  **Bench** and **Harnesses** (the registry as reference: allowlist semantics, model catalogs,
  degradations). Target harnesses in the header filter the matrix, the findings and the bench.
- **A compiled workspace opens read-only.** Files sealed by `taut.lock` name the pack source
  and commit they were compiled from and refuse saves and fixes; the copies of one skill for
  different harnesses collapse into one Overview row.

- **Current vendor guidance, dated and sourced.** Model catalogs per harness (Claude Code:
  aliases, ids, effort levels per model; Codex: the same, plus the harness's own catalog on the
  machine, read first) and the current prompting guidance are data with a verification date
  and sources. New rules: `model-unsupported`, `model-unknown`, `model-previous`,
  `effort-unsupported`, `body-over-spec` (class A, outdated), `aggressive-imperative`,
  `incident-fossil`, `reasoning-echo` (class B, change only against a bench; never an
  autofix), `codex-agent-sandbox` (class D, hardening). In a TAUT pack the deployment's
  `modelTiers` ladder is checked too; run against the pack as it was before 2026-09-23 it
  reports the `gpt-5.6` pin that failed every Codex session.
- **`saut guidance`** reports how old that data is (stale after 60 days) and where this machine's
  harness CLIs and model catalogs disagree with it; exit 1 if stale or drifting.

- **Every finding says how to fix it.** A rule catalog gives each code a title, why it matters
  and what to do; the CLI prints the advice under the finding, `--json` and the Studio carry
  it, SARIF fills the rule's `fullDescription`, `help` and `helpUri`. Findings about the body
  point at their line, and `injection-heuristic` quotes the line it matched.
- **Mechanical fixes.** Findings that can be fixed by a frontmatter edit carry an `autofix`,
  applied line by line so comments, key order and capability-marker branches survive.
  `saut lint --fix` previews them as a diff; `--write` applies the `safe` ones; `review` ones
  (they change behaviour or rest on a heuristic) are written only for the codes in `--only`.
- **Studio: findings you can act on.** Grouped by category, each with how to fix, why, a link
  to the rule, a jump to its line, and, where there is one, a fix button that previews the
  diff (with the changed part highlighted) before **Apply and save**. A finding without one
  says so and links the line to edit; rules that read prose or patterns are marked heuristic.

### Changed

- **Studio security contour:** the session token rides in a `<meta>`; the page runs no inline
  script (`script-src 'self'`); assets are served by name only; paths cross the API relative
  to the root. Bench events and results the page receives name `<root>`, `<tmp>` and `~`
  instead of absolute paths.
- **Bench results live outside the project.** `saut test` and the Studio write runs to
  `~/.saut/results/<name>--<hash>/<timestamp>/` (`$SAUT_HOME` moves the root; `--out` still
  writes one run anywhere). Traces carry full model transcripts, and a compiled workspace's
  skill directories are sealed by an integrity lock, so neither should receive them. One
  directory per artifact, keyed by its real path, so CLI and Studio runs share a history.
  Earlier runs under `<artifact>/evals/results/` are left where they are.

### Fixed

- **Saving from the Studio form dropped what the form does not show**: `disallowed-tools`,
  `hooks`, `paths`, `license`, comments and TAUT capability-marker branches: the frontmatter
  was re-emitted from the form's fields. An existing file is now saved as text: the form's
  edit is applied field by field (`lib/compose.mts`), a field that differs by branch is refused
  rather than flattened, every save shows the diff, and the write is checked against the hash
  the file was opened with.
- **Line numbers in a TAUT pack pointed at the engine-gated text,** not the file: after a
  capability marker every finding line was off by the lines the marker pass removed. Findings
  are now mapped back to file lines.
- **A JSON content scanner's findings belonged to no artifact.** SkillSpector and Snyk report
  paths relative to what they scanned; unlike the SARIF reader, the JSON reader did not anchor
  them, so their findings were grouped under a path that does not exist.
- **Piped output was cut at 64 KB.** The CLI exited right after writing, before a pipe had
  taken the rest, so `saut lint --json | jq` or `--sarif` into an upload step got a truncated
  document on any tree with more than a screenful of findings. Exit now waits for stdout and
  stderr to drain.
- **Studio lost unsaved edits.** Opening another artifact, starting a new one or reverting
  replaced the form without asking, and only the description and body marked the form as
  edited. Every field now does; an **● unsaved changes** mark sits next to Save, and anything
  that would discard edits asks first.
- **Studio offered no L4.** The bench level list stopped at L3 although the server ran L4; the
  scenario column now shows in the result matrix.
- The docs said the passport updates as you type; it updates on open and on save.
- `saut --help` named the old results directory and the retired `gpt-5.4-mini` bench default.
- `injection-heuristic` flagged prose as a credential read when `echo` and `.env` merely shared a line ("never echo credentials … fill `.taut/local.env`"); the file must now be the command's argument.

#### Enterprise review (2026-09-24)

Security:
- **A before/after bench could write the edit into the project.** The throwaway copy kept a
  symlinked `SKILL.md` (or skill directory) as a link back into the project, and the variant
  was written through it. The copy now holds files, never links, and the variant is created
  exclusively inside it.
- **A model name could reach a harness CLI as a flag** (`--auto` to opencode) from the
  Studio's model picker, a case file's `model:` or `--model`. Model ids are validated
  everywhere (`MODEL_ID`); a case with a flag-shaped model fails loudly.
- **The page, and so the API token, was served to any local process that found the port.**
  `saut studio` now prints an address with a one-time key; the browser trades it for an
  `HttpOnly`, `SameSite=Strict` cookie. The token is accepted in a query only by the event
  stream.
- **Any `.md` under the root could be read and written** through the Studio (a `CLAUDE.md`, a
  command file; `/api/compose` would also show any file as a diff). Every route now takes only
  a skill's `SKILL.md` or an agent file.
- Saves are atomic (temporary file + rename, mode kept), re-check the hash right before the
  rename, and refuse a symlink at the target. Errors, the validate output, the scan note and
  the TAUT note reach the page with paths relative to the root. A non-ASCII token of the right
  length got a 500 instead of a 403.

Correctness:
- **A `safe` fix could corrupt `allowed-tools`:** rewriting a flow list dropped the quotes of
  the entries it did not touch (`"Bash(echo a, b)"` became two tools). Untouched entries keep
  their text, new ones are quoted when they need it, and the list must read back as intended
  or the fix is refused.
- **A form save could corrupt `metadata`:** the whole map was re-emitted (a list of maps under
  it became JSON strings). Only `metadata.taut` is replaced now. A blank line or a comment
  inside a value no longer cuts it short (the old value stayed behind), a quoted key is
  edited in place, and every save is read back: the changed fields must say what the form
  says and every other key what it said before, or the save is refused.
- The `...` frontmatter terminator (which the parser accepts) was not recognised by fixes and
  form saves: a fix could edit the body, a save could write part of it twice.
- `saut lint --json | head` crashed with EPIPE and exit 1 (since the 64 KB drain fix); a closed
  pipe now keeps the command's own exit code.
- The download-and-execute heuristic was quadratic on a long line (a 200 KB line took ~12 s);
  it is linear now.
- Linting one artifact reported every other artifact's suppression as unused.
- A 500-line body was reported as 501 lines; an unreadable `verifiedAt` date read as fresh
  (now stale).
- Two runs started in the same second shared a results directory; run ids carry milliseconds
  and the directory is created exclusively.
- In a TAUT pack, a kept line identical to one in a removed branch could be mapped to the
  removed one; the line map now comes from the engine's own marker pass.
- `--only` with an unknown rule and `--model` with an unknown harness or a mixed form were
  silently ignored; they are usage errors (exit 2).
- A form save of a reordered allowlist reported a change and wrote none.

Studio (browser):
- **Suppress and Lift threw away unsaved edits** (the artifact was re-read from disk); the
  edit now stays and is re-linted.
- A slow live check, review, bench result or case list for one artifact could land on the
  next one opened, and a review's proposal could be applied to it. Each is now tied to the
  artifact it was started for.
- A late suppress preview could re-enable another dialog's Apply; Ctrl/⌘+S worked under an
  open dialog; a double click saved twice; Run and Measure re-enabled while a bench was
  running (the server now also runs one bench at a time). The page behind a dialog is inert,
  and focus returns where it was.
- The review prompt goes to `claude` on stdin, not the command line (visible in `ps`, limited
  by `ARG_MAX`); a prompt over 150 000 tokens is refused, and a reply flagged as an error is
  shown as one.
- `close()` no longer waits for open event streams, and stops a bench child still running.

[0.7.0]: https://github.com/yurgeno/saut/releases/tag/v0.7.0

## [0.6.4] - 2026-09-23

### Fixed

- **Studio opened empty.** Since 0.6.0 every `/api` route requires the session token, reads
  included, but the page sent it only on POST, so its first `GET /api/context` was refused and
  no artifact or harness loaded. Every request now carries the token. A test drives the served
  page's own `api()` against the server; the existing helpers sent the token themselves and
  could not notice.

## [0.6.3] - 2026-09-23

### Added

- **`description-over-spec` (high).** A skill `description` longer than the 1 024 characters the
  Agent Skills specification allows. Loaders accept it today; a stricter one, or a Skills API
  upload, drops or rejects the skill. Separate from the `description-too-long` budget rule.

### Fixed

- **Bench default model for Codex.** `gpt-5.4-mini` was retired on 2026-08-31; the cheap default
  is now `gpt-6-luna` (Codex CLI 0.156.1 or newer).

## [0.6.2] - 2026-09-04

### Added

- **Harness registry: how a skill is invoked there.** `skillInvocation` records the fact that
  decides where usage can be observed at all: `tool+slash` (Claude Code), `read` (Codex: no
  skill tool and no slash invocation; the model opens `SKILL.md`, so an invocation looks like
  a file read), or `null` for a harness where the question has not been measured. An explicit
  null keeps an unanswered question visible instead of letting an absent field read as an
  oversight. `saut harnesses` prints it; a new `CX-NO-SLASH-EXPANSION` degradation records
  what it was measured against.

## [0.6.1] - 2026-09-04

### Fixed

- **Usage was counting the wrong rows.** A workspace's own integrity self-test invokes the
  gate out of band against the first skill in its manifest; those rows were indistinguishable
  from real invocations, so a routinely checked workspace showed a large invented count on
  one arbitrary skill. They are now excluded and reported as a separate `probes` figure,
  identified by their explicit marker on current engines, and on older files by the reserved probe name
  and the row the same self-test wrote in the same second.
- **A zero no longer overstates itself.** Telemetry written before the gate labelled each
  invocation path never recorded direct `/slash` invocations, which are the only path by which a skill
  with `disable-model-invocation: true` can be reached. `saut cost --workspace` now detects
  such files and says the zeros mean "not recorded" rather than "unused". `--json` carries
  `usage.probes` and `usage.pathsRecorded`.

## [0.6.0] - 2026-09-04

Hardening release after an external code review. No new surface; every change closes a
defect that was reproduced first.

### Security

- **Studio**: every `/api` route requires the session token, because reads carry artifact contents,
  and the same-origin policy stops a foreign page, not another local process scanning
  loopback ports. Containment resolves symlinks (a link under the root used to read and
  write outside it) and writes use `O_NOFOLLOW`. The page is served `X-Frame-Options: DENY`
  with a `frame-ancestors 'none'` policy, the token is compared in constant time, the pack
  script runs without a shell and under a timeout, and the bench-job map is bounded.
- **Spawned MCP servers** see a base environment plus the variable *names* the catalog
  declares. They used to inherit everything, including API keys, from a catalog
  auto-discovered out of repository data.
- **Containment by relative path, not string prefix**: a body referencing
  `<skill>-secrets/creds.json` used to be read, and under `--exact` its contents would have
  been sent to the token-counting API. The same fix applies to grader sources and
  `baseline_file`, which is embedded in a judge prompt.
- **Bounded reads** (8 MB) on every file SAUT did not write, bounded child stdout, and
  timeouts on every spawned program.

### Fixed

- `__proto__` in frontmatter crashed the whole run and could set the prototype of the parsed
  data; every map built from file keys is now null-prototype.
- A 264 KB skill body took 24.7 s of CPU in the reference scan (nested quantifier); it takes
  0.2 s.
- Numbers from an eval spec are range-checked; `timeout_seconds: "5m"` used to become `NaN` and
  every run reported a timeout while looking like a real bench.
- A regex grader carrying `g` answered two different questions in one evaluation.
- A grader source that cannot be read fails the grader instead of grading the empty string.
- One unreadable artifact no longer aborts a whole tree walk; symlinked skills are visible;
  a non-markdown target is reported instead of dropped.
- `lint` computes one exit code for text, JSON and SARIF alike; SARIF paths are relative.
- `metadata.taut` branches are compared structurally; key order used to decide a verdict.
- The harness registry hands out copies; the TAUT adapter's overlay used to rewrite the
  module cache for every later call in the process.
- CLI flags are declared: a missing value, a non-numeric or out-of-range number and a
  malformed date are usage errors naming the flag. `--version` and `-V` work.
- The suite no longer executes its own fixtures as tests, and no test mutates the shared
  fixture pack (it was an intermittent failure under parallel runs).

### Added

- `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `NOTICE`, `CITATION.cff`, this
  changelog, CI on Linux and macOS, issue and pull-request templates.
- Adversarial tests: one per reproduced defect above.

[0.6.0]: https://github.com/yurgeno/saut/releases/tag/v0.6.0

## [0.5.0] - 2026-09-03

First public release.

### Added

- **`lint`**: 25 rules over privileges, safety and hygiene, each citing its precedent, plus
  the per-harness enforcement matrix. `--scan` folds an installed content scanner
  (SkillSpector, Snyk Agent Scan, Cisco skill-scanner) into the same stream; with none
  installed it says so rather than implying a clean bill. `--json`, `--sarif`, `--strict`.
- **`cost`**: the token passport: always-on (the listing entry, paid every session) versus
  on-invoke (the body plus the subagents and files it drags in), against budgets. `--exact`
  counts through the Claude token-counting API; `--workspace` adds a *used* column from a
  compiled workspace's local telemetry.
- **`test`**: the bench. L1 compiles the artifact into a scratch workspace (for a TAUT pack,
  the engine compiles it against stub repos and `taut verify` seals it). L2 measures whether
  each harness fires the skill (explicit, implicit, and a control that must not fire),
  reporting `lost to <other-skill>` when a description loses a routing contest. L3 compares
  every observed tool call against the declared allowlist in Claude Code's scoped-rule
  semantics; a refusal is a denial, not a violation. L4 runs scenario graders (`regex`,
  `tool_used`, `tool_order`, `file_exists`, `llm`, `baseline`) in the Claude Code
  `plugin eval` layout, and imports an agentskills `evals.json` suite as cases.
- **`studio`**: a loopback UI over all of it: the form writes frontmatter through the
  emitter, the passport updates as you type, the Compiled tab shows the exact per-harness
  bytes for a TAUT pack, and the bench streams live over SSE.
- **`passport`**, **`preview`**, **`harnesses`**, **`tools`**: the JSON document, the
  compiled bytes of one artifact, the capability registry, and the tool names an allowlist may
  cite (`--live` asks MCP servers over stdio).
- **Harness capability registry**: `lib/harnesses/*.json` for `claude-code`, `codex`,
  `opencode` (with headless runners), `cursor` and `copilot` (registry-only), each carrying
  the documentation URLs it was derived from.
- **TAUT adapter**: with a TAUT engine reachable, skill frontmatter is parsed by the engine
  itself, `metadata.taut` is validated against the pack's real catalog, and compile previews
  come from `taut render`.

[0.5.0]: https://github.com/yurgeno/saut/releases/tag/v0.5.0
