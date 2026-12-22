# ArchGuard MCP Usage Guide

ArchGuard exposes its architecture query capabilities as an MCP (Model Context Protocol) server. This lets AI assistants such as Claude query structural information about a codebase in real time, without needing the full source text in context.

## Prerequisites

Run analysis at least once to generate query artifacts:

```bash
archguard analyze
```

This writes query data to `.archguard/query/`. The MCP server reads from this directory.

## Installation

### Claude Code

Use the `claude mcp add` command. The `--` separator distinguishes the server name from the command passed to the server.

**Project scope** (stored in `.mcp.json`, applies only to this project):

```bash
claude mcp add --scope project archguard -- archguard mcp
```

**User scope** (available across all projects):

```bash
claude mcp add --scope user archguard -- archguard mcp
```

Claude Code stores user-scope MCP servers in `~/.claude/mcp.json`. A registered
ArchGuard entry looks like this:

```json
{
  "mcpServers": {
    "archguard": {
      "command": "archguard",
      "args": ["mcp"]
    }
  }
}
```

If you are installing from a local ArchGuard checkout, the helper script runs
the full npm-source marketplace flow at user scope:

```bash
bash scripts/install-claude-user-scope.sh
```

That script performs these user-scope steps:

1. Removes any legacy ArchGuard entry (the global-binary registration written
   by older installers) from the deprecated `~/.claude/mcp.json`, preserving
   unrelated MCP entries and other keys; it never writes registrations to
   that file.
2. Adds (or updates) the `archguard` marketplace registration from your
   checkout (`--marketplace-source yaleh/archguard` uses the GitHub source
   instead).
3. Installs (or updates) the `archguard@archguard` plugin at user scope —
   Claude Code resolves `@yalehwang/archguard-claude-plugin` and its exact
   `@yalehwang/archguard` runtime dependency from npm, so no global
   `archguard` binary is installed or required.
4. Verifies that exactly one enabled plugin instance remains.

The script is idempotent: re-running it after pulling a new version upgrades
the plugin in place. It does not install, build, or globally mutate native
Tree-sitter runtime or grammar packages — the installed runtime is the
deterministic WASM baseline, with native acceleration opt-in at runtime (see
[Parser Runtime Selection](parser-runtime.md)).

**Custom work directory** (when artifacts are not in the default `.archguard`):

```bash
claude mcp add --scope project archguard -- archguard mcp --arch-dir /path/to/project/.archguard
```

Verify the server was added:

```bash
claude mcp list
claude mcp get archguard
```

Remove if needed:

```bash
claude mcp remove archguard
```

### Codex

Codex does not consume Claude plugin manifests, so its MCP configuration must
launch an ArchGuard installation that owns its own runtime dependency closure.
The user-scope installer writes exactly one TOML-safe
`[mcp_servers.archguard]` table into the Codex user config
(`~/.codex/config.toml`, or `$CODEX_HOME/config.toml`) pointing at the
npm-installed `@yalehwang/archguard` CLI — never Claude's versioned plugin
cache (`~/.claude/plugins/cache/**`) and never the source checkout:

```bash
# Register the global npm install (discovered via `npm root -g`):
bash scripts/install-codex-user-scope.sh

# Or target a specific npm-installed root and parser-runtime policy:
bash scripts/install-codex-user-scope.sh \
  --archguard-root "$(npm root -g)" \
  --parser-runtime wasm
```

The installer is idempotent: re-running it updates the single archguard table
in place (never duplicates it) and leaves all unrelated top-level keys and
other `[mcp_servers.*]` tables byte-for-byte intact. It writes this shape:

```toml
[mcp_servers.archguard]
command = "node"
args = ["<npm-install>/@yalehwang/archguard/dist/cli/index.js", "mcp"]
env = { ARCHGUARD_PARSER_RUNTIME = "auto" }
startup_timeout_sec = 30
tool_timeout_sec = 120
```

With a custom work directory, pass `--arch-dir` to the installer (it appends
`--arch-dir <dir>` to `args`), or configure the table manually:

```toml
[mcp_servers.archguard]
command = "node"
args = ["<npm-install>/@yalehwang/archguard/dist/cli/index.js", "mcp", "--arch-dir", "/path/to/project/.archguard"]
```

A plain global-binary registration also works when `archguard` is on Codex's
`PATH`:

```bash
codex mcp add archguard -- archguard mcp
```

#### Parser-runtime diagnostics through Codex

The installer forwards the same `auto|native|wasm` policy as the CLI (see
[Parser Runtime Selection](parser-runtime.md)) by setting
`ARCHGUARD_PARSER_RUNTIME` in the server's `env` table. Query-only tools work
under any policy; analysis falls back to the portable WASM baseline when native
Tree-sitter is unavailable (`auto`), or fails loudly under `native`. To change
the policy, re-run the installer with a different `--parser-runtime` — it
updates the existing table rather than adding a second one.

#### Verifying the Codex connection

```bash
codex mcp list            # human-readable
codex mcp list --json     # machine-readable; archguard should be enabled
codex mcp get archguard
```

Or type `/mcp` in the Codex TUI. `codex mcp list --json` should report an
`archguard` entry with `enabled: true`, `transport.command: "node"`, and
`transport.env.ARCHGUARD_PARSER_RUNTIME` set to your chosen policy.

### agy

ArchGuard ships an **agy plugin package** under `plugin/agy/` (published as
`@yalehwang/archguard-agy-plugin`). It carries two canonical skills and an MCP
server declaration:

- `arch-layer-review` — Phase D1 semantic architecture review.
- `project-semantics-discovery` — writes repository-specific `ProjectSemanticsInput`.

Directory names match each `SKILL.md`'s `name:` field: agy 1.5.25's
`--strict` validator requires canonical naming, a non-empty `version` in
`plugin.json`, and a skill body of at most 24000 bytes.

**Prerequisites**

- `agy` ≥ 1.5.25.
- Node.js ≥ 18 (the server is started as `node <archguard>/dist/cli/index.js mcp`).
- ArchGuard installed first — `npm install -g @yalehwang/archguard`, or point the
  server at a checkout that has been built (`npm run build`).
- Install the plugin from the **npm tarball**, not from a source checkout that has
  run `npm install`: `agy plugin install <dir>` copies the entire input tree
  verbatim (including `node_modules/`), while `npm pack` honours the `files`
  whitelist. Validate before installing:

  ```bash
  npm pack --dry-run --json   # run inside plugin/agy; no node_modules/ paths
  agy plugin validate --strict plugin/agy
  agy plugin install ./yalehwang-archguard-agy-plugin-<version>.tgz
  ```

**User-level MCP registration is required**

Register the ArchGuard MCP server at **user scope** (agy's user config is
`~/.gemini/config/mcp_config.json`), not only through the plugin's bundled
`mcp_config.json`. ArchGuard analyses the **session workspace**, and a
plugin-level server's working directory is the plugin directory — analysing the
plugin's own files instead of the project you are working on. The shipped
`plugin/agy/mcp_config.json` uses the same user-level `mcpServers` shape so it can
be installed there (strict JSON — no `//` or `/* */` comments; agy's validator
tolerates comments but the installer `JSON.parse`s the file and would silently
drop a commented declaration).

**Self-check**

```bash
agy plugin list            # archguard: 2 skills, 1 MCP server
agy mcp list               # archguard registered; COMMAND/URL shows the node entry
```

`agy mcp list` must show `archguard`; if it is missing, the server was never
registered at user scope (plugin-level registration alone is not enough).


### Custom Work Directory

If your analysis artifacts are not in the default `.archguard` directory, pass `--arch-dir` to the server command (see examples above).

### Refreshing Without Restarting

Call `archguard_analyze` from within the MCP session to reparse the project and update query artifacts without restarting the server.

---

## Available Tools

### `archguard_summary`

Return a high-level summary of the analyzed project: entity counts, relation counts, scope list, and top-level statistics.

**Use when**: starting an architecture review, or when you don't know what queries are useful yet.

```
archguard_summary()
```

---

### `archguard_find_entity`

Look up a specific named entity (class, interface, function, enum).

**Parameters**:
- `name` — entity name (exact or partial match)

```
archguard_find_entity(name: "DiagramProcessor")
```

---

### `archguard_get_dependencies`

Return what a given entity depends on — its outgoing relationships.

**Parameters**:
- `name` — entity name
- `depth` — traversal depth (default: 1; use 1–2 to avoid oversized results)

```
archguard_get_dependencies(name: "DiagramProcessor", depth: 2)
```

**Good fit for**: blast-radius estimation before refactoring.

---

### `archguard_get_dependents`

Return which entities depend on a given entity — its incoming relationships (reverse lookup).

**Parameters**:
- `name` — entity name
- `depth` — traversal depth (default: 1)

```
archguard_get_dependents(name: "ArchJSON", depth: 1)
```

**Good fit for**: finding all consumers of a core type or interface.

> **Note**: `depth: 2` on widely-used types can return very large results. Start with `depth: 1`.

---

### `archguard_find_implementers`

Find all classes that implement a given interface.

**Parameters**:
- `name` — interface name

```
archguard_find_implementers(name: "ILanguagePlugin")
```

**Good fit for**: auditing extension points, validating plugin architecture.

---

### `archguard_find_subclasses`

Find all classes that extend a given base class.

**Parameters**:
- `name` — base class name

```
archguard_find_subclasses(name: "BaseExtractor")
```

---

### `archguard_get_file_entities`

Return all entities defined in a specific source file.

**Parameters**:
- `name` — file path relative to the project root (e.g. `src/cli/mcp/mcp-server.ts`)

```
archguard_get_file_entities(name: "src/types/index.ts")
```

> **Note**: Use the path as it appears in the project, including the `src/` prefix. Omitting the prefix causes a lookup failure.

---

### `archguard_detect_cycles`

Detect circular dependencies in the analyzed scope.

**Parameters**: none required

```
archguard_detect_cycles()
```

**Good fit for**: layer violation review, pre-release cleanup.

---

### `archguard_analyze`

Rerun analysis for the current project and refresh query artifacts in place. Call this after meaningful code changes to keep MCP results current.

```
archguard_analyze()
```

To include test analysis alongside architecture parsing, pass `includeTests: true`:

```
archguard_analyze(includeTests: true)
```

This is required before calling any of the four test analysis tools below.

---

### Test Analysis Tools

These four tools provide static test quality analysis. They require test data to be present: call `archguard_analyze(includeTests: true)` at least once before using them.

**Required call sequence:**

1. `archguard_analyze(includeTests: true)` — parse source and run test analysis
2. `archguard_detect_test_patterns()` — inspect detected frameworks and suggested config
3. `archguard_get_test_metrics()` / `archguard_get_test_issues()` / `archguard_get_entity_coverage()` — query results

---

### `archguard_detect_test_patterns`

Detect test frameworks and conventions in the project. Returns detected framework names, confidence levels, and a suggested `patternConfig` for review.

**Use when**: starting test analysis, or when auto-detected patterns may be wrong for the project.

```
archguard_detect_test_patterns()
```

Example output:
```json
{
  "detectedFrameworks": [{ "name": "vitest", "confidence": "high" }],
  "suggestedPatternConfig": { "assertionPatterns": ["\\bexpect\\s*\\("] },
  "notes": ["Detected 166 test files. Pattern config source: auto."]
}
```

> **Note**: The `patternConfig` returned here is informational. It describes what was detected at analyze time. Passing it to the query tools does not currently re-run the analysis with a different config — see [Known Limitations](#known-limitations).

---

### `archguard_get_test_metrics`

Return a summary of test quality metrics: file counts by type, entity coverage ratio, assertion density, skip ratio, and issue counts.

**Parameters**:
- `patternConfig` *(optional)* — from `archguard_detect_test_patterns`; currently informational only
- `includePackageBreakdown` *(optional, boolean)* — when `true`, appends a `packageCoverage` array to the response

```
archguard_get_test_metrics()
archguard_get_test_metrics(includePackageBreakdown: true)
```

Key fields in the response:

| Field | Meaning |
|-------|---------|
| `totalTestFiles` | Number of test files discovered |
| `byType` | Breakdown: unit / integration / e2e / performance / debug / unknown |
| `entityCoverageRatio` | Fraction of source entities linked to at least one test |
| `assertionDensity` | Average assertions per test case across all test files |
| `skipRatio` | Fraction of test cases marked skip/todo |
| `issueCount` | Count per issue type |

When `includePackageBreakdown: true`, the response also includes a `packageCoverage` array sorted ascending by `coverageRatio` (worst-covered packages first). Example entry:

```json
{
  "package": "lmdeploy/pytorch",
  "totalEntities": 1281,
  "coveredEntities": 203,
  "coverageRatio": 0.158,
  "testFileIds": ["tests/pytorch/test_ops.py"]
}
```

---

### `archguard_get_test_issues`

Return the list of quality issues detected in test files.

**Parameters**:
- `patternConfig` *(optional)* — from `archguard_detect_test_patterns`
- `severity` *(optional)* — filter by `"warning"` or `"info"`

```
archguard_get_test_issues()
archguard_get_test_issues(severity: "warning")
```

Issue types:

| Type | Severity | Meaning |
|------|----------|---------|
| `zero_assertion` | warning | Test file has test cases but no detected assertions |
| `orphan_test` | info | Test file has no detected link to any source entity |
| `assertion_poverty` | info | Assertion density below 1.0 per test case |
| `skip_accumulation` | info | More than 20% of test cases are skipped |

---

### `archguard_get_entity_coverage`

Return coverage detail for a single source entity: coverage score, list of test file IDs that cover it, and key metadata for each test file.

**Parameters**:
- `entityId` — dotted-path or slash-separated entity ID (e.g. `lmdeploy.pytorch.models.LlamaModel`); use the exact ID from `archguard_find_entity` or `archguard_get_test_metrics`
- `projectRoot` *(optional)* — project root directory

```
archguard_get_entity_coverage(entityId: "lmdeploy.pytorch.models.LlamaModel")
```

Example response:

```json
{
  "entityId": "lmdeploy.pytorch.models.LlamaModel",
  "found": true,
  "coverageScore": 0.85,
  "coveredByTestIds": ["tests/pytorch/test_llama.py"],
  "testFileDetails": [
    {
      "id": "tests/pytorch/test_llama.py",
      "path": "tests/pytorch/test_llama.py",
      "testType": "unit",
      "testCaseCount": 12,
      "assertionCount": 48,
      "assertionDensity": 4.0,
      "frameworks": ["pytest"]
    }
  ]
}
```

When `found: false`, the entity ID is not present in the analysis data — either a typo or the entity was added after the last analysis run. Coverage score is computed from two layers:
- **Import analysis** (weight 0.85): test file imports source file → entities in that file are linked
- **Path-convention** (weight 0.6): `foo.test.ts` → `foo.ts`, `test_foo.py` → `foo.py`, `foo_test.go` → `foo.go`

---

---

## Git History Analysis

ArchGuard's git history tools provide evolutionary insights about your codebase — change risk,
co-change patterns, and ownership concentration — without exposing raw git commands.

### Workflow

Git history analysis is a separate opt-in step:

1. **Analyze structure** (if not done): `archguard_analyze`
2. **Analyze git history**: `archguard_analyze_git`
3. **Query history signals**: use the four history query tools

### `archguard_analyze_git`

Scans recent git history and persists aggregated evolution data under `.archguard/query/git-history`.

```json
{
  "tool": "archguard_analyze_git",
  "arguments": {
    "projectRoot": "/path/to/project",
    "sinceDays": 90,
    "maxCommits": 500,
    "includeMerges": false
  }
}
```

Returns a compact summary of the analyzed window (commit count, date range, output location).

---

### `archguard_get_change_context`

Get the full pre-edit context for a file or package: churn, ownership, co-change neighbors,
and risk hints in one call.

```json
{
  "tool": "archguard_get_change_context",
  "arguments": {
    "projectRoot": "/path/to/project",
    "targetType": "file",
    "target": "src/parser/typescript-parser.ts"
  }
}
```

---

### `archguard_get_cochange`

Return the strongest co-change neighbors. Co-change strength is normalized Jaccard similarity;
it is an evolutionary signal, not proof of static or runtime dependency.

```json
{
  "tool": "archguard_get_cochange",
  "arguments": {
    "targetType": "package",
    "target": "src/parser",
    "topN": 5
  }
}
```

---

### `archguard_get_change_risk`

Return an explainable risk score (0–1) broken into five factors: churn, author count,
owner concentration, co-change breadth, and recency.

```json
{
  "tool": "archguard_get_change_risk",
  "arguments": {
    "targetType": "file",
    "target": "src/cli/mcp/mcp-server.ts"
  }
}
```

---

### `archguard_get_ownership`

Return ranked contributors, primary owner share, active maintainers count, and bus-factor proxy.

```json
{
  "tool": "archguard_get_ownership",
  "arguments": {
    "targetType": "package",
    "target": "src/cli"
  }
}
```

---

### V1 Limitations

- History operates at **file and package** granularity only; entity-level (method/class) tracking is not supported.
- Results reflect only the **analyzed time window** (default: last 90 days).
- Analysis runs on the **current branch HEAD** only; branch topology and cross-branch history are not tracked.
- Rename detection is approximate; renamed files may appear as new files in the history index.
- Co-change is an **evolutionary signal**, not a dependency declaration.
- Risk scores are heuristic approximations, not predictive defect models.

---

## Typical Usage Patterns

### Orientation — what can I query?

```
archguard_summary()
```

Review entity counts and scope list to understand what data is available, then choose the right query.

### Who consumes a core type?

```
archguard_get_dependents(name: "ArchJSON", depth: 1)
```

Lists all classes and functions that directly reference `ArchJSON`.

### What does a component depend on?

```
archguard_get_dependencies(name: "QueryEngine", depth: 2)
```

Shows the full dependency chain for `QueryEngine`, two levels deep.

### What implements an interface?

```
archguard_find_implementers(name: "ILanguagePlugin")
```

Lists every plugin implementation registered in the codebase.

### What entities does a file contain?

```
archguard_get_file_entities(name: "src/types/index.ts")
```

Returns classes, interfaces, enums, and functions defined in that file.

### Are there circular dependencies?

```
archguard_detect_cycles()
```

Returns the set of entities participating in dependency cycles.

### Combined architecture review workflow

1. `archguard_summary()` — map the codebase
2. `archguard_detect_cycles()` — check for structural problems
3. `archguard_find_implementers(name: "ILanguagePlugin")` — audit extension points
4. `archguard_get_dependents(name: "<CoreType>", depth: 1)` — trace usage
5. `archguard_analyze()` — refresh after code changes

### Test quality review workflow

1. `archguard_analyze(includeTests: true)` — parse and run test analysis
2. `archguard_detect_test_patterns()` — check detected frameworks and config
3. `archguard_get_test_metrics()` — review coverage ratio and assertion density
4. `archguard_get_test_issues(severity: "warning")` — address warnings first
5. `archguard_get_test_issues()` — review all issues including orphan tests
6. `archguard_get_test_metrics(includePackageBreakdown: true)` — identify which packages lack coverage
7. `archguard_get_entity_coverage(entityId: "<id>")` — drill into a specific entity's coverage detail

### Pre-edit risk review workflow

1. `archguard_analyze_git()` — analyze git history (run once, then re-run after significant elapsed time)
2. `archguard_get_change_context(targetType: "file", target: "src/cli/mcp/mcp-server.ts")` — full pre-edit snapshot
3. `archguard_get_cochange(targetType: "file", target: "...", topN: 5)` — which other files tend to change alongside it
4. `archguard_get_change_risk(targetType: "file", target: "...")` — explainable risk score before editing
5. `archguard_get_ownership(targetType: "file", target: "...")` — check who maintains the file (bus-factor proxy)

### Analyzing a project that is not the current working directory

Ask the AI to analyze any path. `archguard_analyze` accepts an absolute source path and writes results under `<project>/.archguard/`:

> Use archguard MCP to analyze the architecture of `/home/user/work/my-other-project`.

The AI will call:

```
archguard_analyze(source: "/home/user/work/my-other-project")
```

No CLI pre-step or config file is needed. After the call returns, follow-up queries target the newly written artifacts automatically.

If the MCP server was started without a `--arch-dir` argument and you need to point it at a different project's existing artifacts, restart the server with:

```bash
archguard mcp --arch-dir /path/to/project/.archguard
```

### Querying from an existing analysis cache

Query artifacts written by a previous `archguard analyze` run or `archguard_analyze` call persist in `.archguard/query/`. They remain valid as long as the source files have not changed. You can start querying immediately without re-running analysis:

> Show me what depends on `UserService` in this project. Use the existing archguard cache — no need to re-analyze.

The AI will call query tools directly against the persisted index:

```
archguard_summary()
archguard_get_dependents(name: "UserService", depth: 1)
```

Call `archguard_analyze()` only when you know the code has changed since the last run. The built-in SHA-256 file cache means re-analysis is fast (unchanged files are skipped), but skipping it entirely is faster still when the code has not changed.

### Suggesting refactoring directions

Combine structural queries to give the AI enough data to reason about refactoring. A typical prompt:

> Using archguard MCP, analyze this project's architecture and suggest refactoring directions.

The AI will typically sequence:

```
archguard_summary()                                    # get overall shape
archguard_detect_cycles()                              # find circular dependencies
archguard_get_dependents(name: "<high-coupling>", depth: 1)  # trace hotspots
archguard_find_implementers(name: "<interface>")       # check extension points
```

Then synthesize findings into concrete suggestions — for example:

- Extract a shared interface where cycles exist between two modules
- Split a class that has too many incoming dependents (god object)
- Move orphaned helpers into a more appropriate package
- Consolidate scattered implementations of an interface

You can guide the AI more specifically:

> Based on the archguard analysis, which classes have the most incoming dependencies? Suggest how to reduce coupling.

> The archguard cycle detector found a cycle between `parser` and `mermaid`. Suggest how to break it.

---

## Common Issues

| Symptom | Cause | Fix |
|---------|-------|-----|
| Result too large / truncated | `depth` too high on a widely-used entity | Reduce to `depth: 1` |
| Entity not found | Wrong name casing or wrong file path format | Check with `archguard_summary()` first, then match exact name |
| File entity lookup fails | Path missing `src/` prefix or wrong separator | Use the full relative path as it appears in the project |
| Stale results after code changes | Query artifacts not refreshed | Call `archguard_analyze()` or re-run `archguard analyze` |
| MCP server fails to start | Analysis artifacts not generated yet | Run `archguard analyze` first |
| Test tools return "No test analysis data" | `archguard_analyze` was called without `includeTests: true` | Call `archguard_analyze(includeTests: true)` then retry |
| Git history tools return "No git history data found" | `archguard_analyze_git` has not been run yet | Call `archguard_analyze_git({ projectRoot: "..." })` first |
| Git history query returns "Target not found" | Path does not match any entry in the analyzed index | Check the path against `archguard_summary()` or verify the path format |

---

## Known Limitations

### Test Analysis

**`patternConfig` is accepted but not re-applied at query time.**
The `patternConfig` parameter on `archguard_get_test_metrics` and `archguard_get_test_issues` is part of the tool schema but is not currently used at query time. All results come from data computed during the `archguard_analyze(includeTests: true)` call. Changing `patternConfig` at query time has no effect on the returned data.

Workaround: if the auto-detected patterns are wrong, re-run analysis with a corrected config via the CLI `--include-tests` flag and a custom `archguard.config.json`.

**TypeScript `orphan_test` false positives with ESM-style `.js` imports.**
Test files that import source using the TypeScript ESM convention (`from '../foo.js'`) may be incorrectly reported as `orphan_test`. The import resolver preserves the `.js` extension, which does not match the `.ts` entity file path stored in the index. This affects most TypeScript projects using standard ESM module resolution.

**`zero_assertion` false positives in tests with long setup.**
Assertion counting uses a 20-line sliding window from each `it()`/`test()` call. Tests that contain long mock setup before their `expect()` calls may be reported as having zero assertions even when they do not.

**Third-party test files inside `tests/poc/**/node_modules/`.**
Test discovery recursively scans the `tests/` directory without excluding sub-`node_modules` folders. POC directories that have their own `node_modules` may contribute third-party test files to the results. These appear as `orphan_test` entries. Use `testFileGlobs` in your config to scope discovery if needed.

---

## archguard_get_cognitive_summary

Returns a compact structural digest for each requested entity name, read from existing `.archguard/` artifacts. No LLM calls are made — this is a pure mechanical aggregator intended to give an AI assistant just enough context about a class or interface without loading full source text.

**Schema**

```
entities  : string[]   — 1 to 20 entity names (exact match)
archDir?  : string     — path to .archguard directory (default: <projectRoot>/.archguard)
projectRoot? : string  — project root (default: MCP server startup cwd)
```

**Per-entity output**

| Field | Type | Notes |
|-------|------|-------|
| `name` | string | The requested name |
| `found` | boolean | `false` when the entity is not in the index |
| `entityId` | string? | Fully-qualified dotted-path ID |
| `methodCount` | number? | Methods + constructors |
| `fieldCount` | number? | Properties + fields |
| `inDegree` | number? | Count of internal relations where this entity is the target (fan-in) |
| `outDegree` | number? | Count of internal relations where this entity is the source (fan-out) |
| `topDependents` | `{name,type}[]` | Up to 5 entities that depend on this entity |
| `topDependencies` | `{name,type}[]` | Up to 5 entities this entity depends on |
| `testCoverageRatio` | number \| null | Static coverage score [0–1]; `null` when test artifacts absent |
| `gitRiskLevel` | string \| null | `'low'|'medium'|'high'|'critical'`; `null` when git artifacts absent |

**Example input**

```json
{
  "entities": ["QueryEngine"],
  "archDir": ".archguard"
}
```

**Example output**

```json
[
  {
    "name": "QueryEngine",
    "found": true,
    "entityId": "cli/query/query-engine.ts.QueryEngine",
    "methodCount": 18,
    "fieldCount": 5,
    "inDegree": 12,
    "outDegree": 6,
    "topDependents": [
      { "name": "AnalyzeCommand", "type": "class" },
      { "name": "McpServer", "type": "class" }
    ],
    "topDependencies": [
      { "name": "ArchIndex", "type": "interface" },
      { "name": "EntityQueryService", "type": "class" }
    ],
    "testCoverageRatio": 0.85,
    "gitRiskLevel": "medium"
  }
]
```

**Graceful nulls**

- `testCoverageRatio` is `null` when `archguard_analyze(includeTests: true)` has not been run or when the entity is not tracked by the test index.
- `gitRiskLevel` is `null` when `archguard_analyze_git` has not been run or when the entity's source file is not in the git history index.
- An entity that is not found in the ArchJSON index returns `{ name: "...", found: false }` without throwing.

**Payload size**

The tool caps `topDependents` and `topDependencies` at 5 entries each to ensure each entry stays well under 2 KB, making it safe to include multiple summaries in a single LLM context window.

---

## Related

- [Architecture Checking Scenarios](./architecture-checking-scenarios.md)
- [CLI Usage Guide](./cli-usage.md)
- [Configuration Reference](./configuration.md)
