# ArchGuard CLI Usage Guide

Complete reference for ArchGuard command-line interface.

## Table of Contents

- [Installation](#installation)
- [Commands](#commands)
  - [analyze](#analyze)
  - [query](#query)
  - [mcp](#mcp)
  - [init](#init)
  - [cache](#cache)
  - [doctor](#doctor)
  - [host-doctor (repository script)](#host-doctor-repository-script)
- [Configuration](#configuration)
- [Examples](#examples)
- [Best Practices](#best-practices)

## Installation

### Global Installation

```bash
npm install -g archguard
```

### Local Installation

```bash
npm install --save-dev archguard
npx archguard analyze -s ./src
```

## Commands

### analyze

Analyze a project and generate architecture diagrams.

```bash
archguard analyze [options]
```

#### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `-s, --sources <paths...>` | string[] | - | Source directory/directories; triggers auto-detection → multi-diagram output |
| `--diagrams <levels...>` | string[] | all | Filter by level: `package`\|`class`\|`method` (TypeScript); `package`\|`capability`\|`goroutine`\|`flow` (Go Atlas) |
| `--lang <language>` | string | auto | Language plugin: `typescript`\|`go`\|`java`\|`python`\|`cpp`\|`kotlin` |
| `--config <path>` | string | archguard.config.json | Config file path |
| `-f, --format <type>` | string | mermaid | Output format: `mermaid`\|`json` |
| `--output-dir <dir>` | string | `./.archguard` | Output directory (auto-set to `<project>/.archguard` for external paths) |
| `-e, --exclude <patterns...>` | string[] | [] | Glob patterns to exclude |
| `--no-cache` | boolean | false | Disable caching |
| `-c, --concurrency <num>` | number | CPU cores | Parallel processing workers |
| `-v, --verbose` | boolean | false | Verbose output |
| `--mermaid-theme <theme>` | string | default | Mermaid theme: `default`\|`forest`\|`dark`\|`neutral` |
| `--mermaid-renderer <renderer>` | string | isomorphic | Mermaid renderer: `isomorphic`\|`cli` |
| `--work-dir <dir>` | string | `./.archguard` | Work directory for cache and query artifacts |
| `--cache-dir <dir>` | string | `<work-dir>/cache` | Cache directory |
| `--no-atlas` | boolean | false | Disable Go Atlas mode (Go only) |
| `--include-tests` | boolean | false | Run static test analysis after parsing; generates `test/metrics.md` and `test/issues.md` in the output directory |
| `--tests-only` | boolean | false | Skip diagram generation and run test analysis only, using cached ArchJSON (faster for iterative test review) |

#### Default behavior (no flags)

ArchGuard auto-detects your project structure and generates a **3-tier diagram set** when 2+ top-level modules are found:

- `overview/package` — package-level overview
- `class/all-classes` — full class diagram
- `method/<module>` — method-level detail per module

Output goes to `.archguard/` with an `index.md` summary.

#### Project semantics

ArchGuard consumes project semantics; it does not discover them at runtime.

- Durable knowledge: `archguard.config.json.projectSemantics`
- Skill-written sidecar: `.archguard/project-semantics.json`
- Merge priority: config `projectSemantics` > sidecar > built-in defaults
- Failure behavior: malformed config semantics fail config loading; malformed sidecar semantics fail analysis startup

Minimal sidecar example:

```json
{
  "architecturalLayers": {
    "src/analysis": "analysis",
    "src/cli": "cli"
  },
  "additionalTestPatterns": ["tests/**/*.ts"],
  "customAssertionPatterns": ["expect[A-Z]\\w+"]
}
```

#### Examples

**Analyze current project (auto-detect)**

```bash
archguard analyze
```

**Analyze external project (output to that project's `.archguard`)**

```bash
archguard analyze -s /path/to/other-project/src
```

**Filter to specific levels**

```bash
archguard analyze --diagrams class method
archguard analyze -s ./src --diagrams package
```

**Go project with Atlas**

```bash
archguard analyze -s ./src --lang go
# Generates: package, capability, goroutine, flow diagrams
```

**JSON output (fast, no LLM)**

```bash
archguard analyze -f json
```

**High-performance processing**

```bash
archguard analyze -c 8 -v
```

**Custom output directory**

```bash
archguard analyze --output-dir ./docs/diagrams
```

**Include test quality report**

```bash
archguard analyze --include-tests
```

**Refresh test report without re-parsing source (faster)**

```bash
archguard analyze --tests-only
```

#### Output

TypeScript (3-tier, auto-detected with 2+ modules):

```
.archguard/
├── overview/
│   ├── package.mmd / .svg / .png
├── class/
│   ├── all-classes.mmd / .svg / .png
├── method/
│   ├── cli.mmd / .svg / .png
│   ├── parser.mmd / .svg / .png
│   └── ...
├── test/                        # generated with --include-tests or --tests-only
│   ├── metrics.md               # totals, type breakdown, coverage ratio, assertion density
│   ├── issues.md                # zero_assertion, orphan_test, skip_accumulation, assertion_poverty
│   └── coverage-heatmap.md     # four-bucket entity coverage map
└── index.md
```

Go Atlas:

```
.archguard/
├── architecture-package.mmd / .svg / .png
├── architecture-capability.mmd / .svg / .png
├── architecture-goroutine.mmd / .svg / .png
├── architecture-flow.mmd / .svg / .png
└── architecture-atlas.json
```

---

### query

Query persisted architecture entities and relationships.

```bash
archguard query [options]
```

#### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `--arch-dir <dir>` | string | `./.archguard` | ArchGuard work directory |
| `--scope <key>` | string | `global` | Query scope key. Omit to use the persisted global view |
| `--format <type>` | string | text | Output format: `json`\|`text` |
| `--verbose` | boolean | false | For JSON entity queries, return full entities instead of summary |
| `--entity <name>` | string | - | Find entity by exact name |
| `--deps-of <name>` | string | - | Find dependencies of an entity |
| `--used-by <name>` | string | - | Find dependents of an entity |
| `--implementers-of <name>` | string | - | Find implementers of an interface |
| `--subclasses-of <name>` | string | - | Find subclasses of a class |
| `--file <path>` | string | - | Find entities defined in a file |
| `--depth <n>` | number | 1 | BFS depth for dependency queries (must be 1-5) |
| `--cycles` | boolean | false | Show dependency cycles |
| `--summary` | boolean | false | Show scope summary |
| `--list-scopes` | boolean | false | List available query scopes |
| `--type <entityType>` | string | - | Filter entities by type |
| `--high-coupling` | boolean | false | Find high-coupling entities |
| `--threshold <n>` | number | 8 | Coupling threshold (must be >= 1) |
| `--orphans` | boolean | false | Find orphan entities |
| `--in-cycles` | boolean | false | Find entities participating in cycles |

#### Examples

```bash
archguard query --summary
archguard query --entity "QueryEngine"
archguard query --entity "QueryEngine" --format json
archguard query --entity "QueryEngine" --format json --verbose
archguard query --deps-of "DiagramProcessor" --depth 2
archguard query --implementers-of "ILanguagePlugin"
archguard query --list-scopes
```

---

### mcp

Start the ArchGuard MCP server over stdio.

```bash
archguard mcp [options]
```

#### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `--arch-dir <dir>` | string | `./.archguard` | ArchGuard work directory |
| `--scope <key>` | string | `global` | Initial query scope. Omit to use the persisted global view |

The MCP server exposes the query toolset and `archguard_analyze`, which reruns analysis and refreshes query artifacts inside the current MCP session. Query tools return summary entities by default; pass `verbose: true` to receive full entities.

---

### init

Initialize ArchGuard configuration file.

```bash
archguard init
```

Creates `archguard.config.json` with default settings.

---

### cache

Manage ArchGuard cache.

```bash
archguard cache stats   # View cache statistics
archguard cache clear   # Clear all cached data
```

---

### doctor

Verify a built `dist/`: version, build identity, and the presence of key
symbols. This is the executable release precondition — a release whose dist is
missing a symbol the docs announce fails the check instead of shipping.

```bash
archguard doctor [options]
archguard doctor --json
archguard doctor --dist /path/to/dist --json
```

#### Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `--json` | boolean | off | Emit the machine-readable report on stdout (always parseable JSON) |
| `--dist <dir>` | string | this build's `dist/` | Dist directory to inspect; use it to check an arbitrary build artifact |

#### Output

Without `--json` the report is human-readable. With `--json`, stdout is a single
JSON object with these keys:

| Key | Description |
|-----|-------------|
| `version` | `version` from the `package.json` belonging to the inspected dist; `null` when it cannot be read |
| `build.commit` | Value of `ARCHGUARD_BUILD_COMMIT`, or `null` when unset |
| `build.source` | `env` when the commit came from the environment; `not-checked` when it did not (never guessed) |
| `build.distMtime` | ISO-8601 mtime of the inspected dist directory (`null` if absent) |
| `build.reason` | Present for `not-checked`: why the build commit was not checked |
| `symbols[]` | One entry per key symbol: `{ name, kind, required, present, where[] }`, where `where` lists the dist-relative files that declare it |
| `status` | `ok`, `doctor=missing-symbols`, or `doctor=missing-dist` |
| `dist` | Absolute path of the inspected dist |

A symbol counts as present only when its **declaration** is found in one of the
searched dist modules (`index.d.ts`, `cli/query/engine-loader.d.ts`,
`cli/query/engine-loader.js`). A mere mention of the name (for example
`status: StalenessStatus` inside another interface) does not count.

#### Exit codes

| Exit code | Meaning |
|-----------|---------|
| `0` | Every required symbol is present |
| `1` | A required symbol is missing (`doctor=missing-symbols` on stderr) or the dist does not exist (`doctor=missing-dist` on stderr) |

In `--json` mode the cause marker goes to stderr so stdout stays parseable.

### host-doctor (repository script)

Read-only machine-state check for the three supported hosts. Unlike
`scripts/check-host-parity.ts`, which judges the repository delivery surface,
this script judges what the current machine actually installed for a session:

```bash
node --experimental-strip-types scripts/host-doctor.ts          # human output
node --experimental-strip-types scripts/host-doctor.ts --json   # consumable report
```

`--json` emits `{ home, contract, hosts, exitCode }`. Each entry in `hosts` has:

| Field | Type | Description |
|-------|------|-------------|
| `host` | `claude` \| `codex` \| `agy` | The host being judged |
| `verdict` | `compatible` \| `incompatible` \| `not-evaluated` | Three-valued reading; a `not-evaluated` arm is never reported as `compatible` |
| `reason` | string | Why the verdict was reached |
| `evidence` | string[] | Absolute paths read or attempted (HOME install state) |
| `cli` | string \| null | The host CLI resolved from `PATH`, or `null` when absent |

The arms read:

- **claude** — `$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json` (default
  `~/.claude`) for a user-scope `archguard@archguard` entry, then the
  `mcp-launcher.mjs` its `.mcp.json` names.
- **codex** — `$CODEX_HOME/config.toml` (default `~/.codex`) for a
  `[mcp_servers.archguard]` table whose `command` resolves and whose `args` point at
  an existing `dist/cli/index.js`.
- **agy** — `~/.gemini/config/plugins/archguard` for the two canonical skills and
  `~/.gemini/config/mcp_config.json` for a user-level `archguard` registration.
  Plugin-level registrations do not count.

Exit codes: `0` every host `compatible`; `1` at least one `incompatible` (and none
`not-evaluated`); `3` at least one `not-evaluated`. Missing CLI or an unreadable host
file is `not-evaluated`; a present CLI with a missing/wrong install surface is
`incompatible`. Nothing is installed or written.


---

## Configuration

### Configuration File

`archguard.config.json` (or `archguard.config.js`):

```json
{
  "outputDir": "./.archguard",
  "format": "mermaid",
  "exclude": [
    "**/*.test.ts",
    "**/*.spec.ts",
    "**/node_modules/**"
  ],
  "mermaid": {
    "renderer": "isomorphic",
    "theme": "default",
    "transparentBackground": true
  },
  "cli": { "timeout": 180000 },
  "cache": { "enabled": true },
  "concurrency": 8,
  "verbose": false
}
```

### Multi-diagram config (explicit)

```json
{
  "diagrams": [
    { "name": "overview/package", "sources": ["./src"], "level": "package" },
    { "name": "class/all-classes", "sources": ["./src"], "level": "class" },
    { "name": "method/frontend", "sources": ["./src/frontend"], "level": "method" },
    { "name": "method/backend", "sources": ["./src/backend"], "level": "method" }
  ]
}
```

### Configuration priority

1. CLI arguments (highest)
2. Config file
3. Default values

### supportedLevels per language

| Language | Supported levels |
|----------|-----------------|
| TypeScript | `package`, `class`, `method` |
| Go (Atlas) | `package`, `capability`, `goroutine`, `flow` |
| Go (standard) | `package`, `class`, `method` |
| Java | `package`, `class`, `method` |
| Python | `package`, `class`, `method` |
| C++ | `package`, `class` |
| Kotlin/Android | `package`, `class` |

---

## Examples

### Example 1: Analyze current TypeScript project

```bash
archguard analyze
# Output: .archguard/ with 3-tier diagrams + index.md
```

### Example 2: Analyze external project

```bash
archguard analyze -s /home/user/work/web-llm/src
# Output: /home/user/work/web-llm/.archguard/
```

### Example 3: Monorepo — analyze each package

```bash
archguard analyze -s ./packages/auth --output-dir ./docs/auth
archguard analyze -s ./packages/api --output-dir ./docs/api
```

### Example 4: CI/CD Integration

```yaml
# .github/workflows/docs.yml
- run: npm install -g archguard
- run: archguard analyze --output-dir ./docs/diagrams
  env:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
- run: git add docs/diagrams/ && git commit -m "Update architecture diagrams"
```

### Example 5: Query persisted results

```bash
archguard analyze
archguard query --summary
archguard query --used-by "ArchJSON"
```

### Example 6: NPM Scripts

```json
{
  "scripts": {
    "docs": "archguard analyze",
    "docs:class": "archguard analyze --diagrams class",
    "docs:json": "archguard analyze -f json"
  }
}
```

---

## Best Practices

### 1. Use configuration files for teams

```bash
archguard init
git add archguard.config.json
```

### 2. Leverage caching

Cache speeds up repeated analysis significantly. Clear only when needed:

```bash
archguard cache clear
```

### 3. Optimize concurrency

```bash
archguard analyze -c 8   # large projects
archguard analyze -c 2   # small projects
```

### 4. Use JSON format for tooling integration

```bash
archguard analyze -f json  # fast, no LLM required
```
