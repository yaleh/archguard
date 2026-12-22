# agy Host Support Spike — 1.5.25 (read-only measurement + live probes)

Status: measurement complete; the live probes' final readings are recorded in §9.
This document is the **single source of truth for the archguard agy package structure**;
`gap-agy-plugin-package` consumes `## 包结构决定`.

- Date: 2026-12-08
- Host: Linux 6.8.0-124-generic, `HOME=/home/yale`
- agy binary: `/home/yale/.local/bin/agy`
- Read-only boundary: **no** `agy plugin install`, **no** `agy mcp add`, **no** writes under
  `~/.gemini`. All scratch packages were built in an isolated `/tmp/agy-readonly-spike-<pid>/`
  directory; isolated-HOME probes used a temporary `$HOME` under the same scratch tree.

---

## 1. Version

Command and raw output (byte-for-byte, one line):

```console
$ agy --version
1.5.25
$ echo $?
0
```

All measurements below were taken against this binary in the same session.

---

## 2. `agy plugin validate --strict`

### 2.1 Canonical two-skill candidate package

Scratch layout (skills copied from the repo, directory name == `name:`):

```text
/tmp/agy-readonly-spike-2968729/candidate/
├── plugin.json
└── skills/
    ├── arch-layer-review/        (copied from plugin/skills/arch-layer-review)
    │   ├── SKILL.md
    │   └── references/
    └── project-semantics-discovery/  (copied from plugin/skills/project-semantics-discovery)
        ├── SKILL.md
        └── references/
```

`plugin.json`:

```json
{
  "name": "archguard",
  "version": "0.0.0",
  "description": "archguard agy plugin candidate (measurement spike scratch)"
}
```

Command:

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/candidate --strict
Validating archguard (/tmp/agy-readonly-spike-2968729/candidate/plugin.json)

  · plugin.json: no logo: the plugin shows a generic icon. Add "logo": "assets/logo.svg" (a .png, .svg, .jpg, .jpeg or .webp file inside the plugin)

  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 0 · sidecars 0

✔ Validation passed
$ echo $?
0
```

**Reading.** Canonical directory names (`dir name == SKILL.md name:`) are accepted by
`--strict`: exit 0, 2 skills discovered, **zero warnings or errors**. `no logo` is a note
(`·`), not a warning, and does not fail `--strict`.

### 2.2 Canonical name is required (negative arm)

Renaming one skill directory (`arch-layer-review` → `arch-layer-review-renamed`) produces a
warning and `--strict` exits 1:

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/noncanonical --strict
  ⚠ skills/arch-layer-review-renamed/SKILL.md: name "arch-layer-review" doesn't match its folder "arch-layer-review-renamed"
  ...
Error: validation failed in strict mode: 1 warning
$ echo $?
1
```

**Reading.** Folder name must equal the SKILL.md `name:` — canonical naming only.

### 2.3 Versionless `plugin.json` fails strict

With the `version` field removed (same two canonical skills):

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/versionless --strict
  ⚠ plugin.json: no version: the plugin marketplace in Antigravity doesn't list a plugin without one. Add a "version", such as "1.0.0"
  ...
Error: validation failed in strict mode: 1 warning
$ echo $?
1
```

Non-strict mode prints the same warning but exits 0 (`✔ Validation passed with 1 warning`).

**Reading.** A versionless `plugin.json` is **rejected by `--strict`** (warning-level), so
`version` is mandatory for this repo's strict gate.

### 2.4 `plugin.json` field behaviour

Probed with the same two skills, toggling one field at a time:

| Variant | `--strict` | Reading |
|---|---|---|
| `name` only (no version) | exit 1 | `⚠ plugin.json: no version ...` |
| no `name` | exit 1 | `⚠ plugin.json: no name: the plugin is named after its folder, "no-name", and `plugin install` refuses it` |
| no `description` | exit 0 | `description` is optional — no warning |
| `"version": "not-semver"` | exit 0 | version **format is not validated**; use semver anyway |
| `author`/`license`/`homepage`/`repository`/`keywords` | exit 0 | accepted, no warning |
| Claude-style `"commands": [...]` | exit 1 | `⚠ plugin.json: unknown field "commands" is ignored`; 0 skills discovered |
| no `logo` | exit 0 | note only (`·`), never a strict failure |

**Reading.** Required under `--strict`: `name` and `version`. Skills are discovered from the
`skills/<name>/SKILL.md` directory tree — **not** from a Claude-style `commands` array (that
field is ignored and reds strict mode).

### 2.5 Skill body limit is 24000 bytes (exact threshold)

Probe package with valid skills at exact body sizes (body = bytes after the closing `---`
frontmatter fence), validated non-strict to see all warnings:

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/threshold
Validating threshold (.../plugin.json)

  ⚠ skills/t-24001/SKILL.md: the body is 24001 bytes; only the first 24000 are loaded
  ⚠ skills/t-24002/SKILL.md: the body is 24002 bytes; only the first 24000 are loaded
  · plugin.json: no logo: ...
  skills 4 · ... 

✔ Validation passed with 2 warnings
$ echo $?
0
```

Bodies of 23999 B and 24000 B produced **no** warning; 24001 B and 24002 B did. A 50000 B
probe reported `the body is 49999 bytes; only the first 24000 are loaded`.

**Reading.** In agy 1.5.25 the loaded skill body is capped at **exactly 24000 bytes**;
anything above is truncated to the first 24000 and warns. Under `--strict` that warning is a
failure (the size-probe package exited 1).

Both archguard skills are under the cap and therefore produce no truncation warning. The
current probe readings (`agy-compat-probe`, §9) supersede the earlier hand-measured body
sizes — the SKILL.md bodies were edited after this table was first written:

| Skill | SKILL.md total bytes | Frontmatter bytes | Body bytes | `--strict` |
|---|---:|---:|---:|---|
| `arch-layer-review` | 20405 | 552 | 19853 | pass, no warning |
| `project-semantics-discovery` | 4280 | 417 | 3863 | pass, no warning |

The 24000-byte cap therefore remains the package invariant (and is testable mechanically in
`gap-agy-plugin-package`).

---

## 3. MCP configuration: user-level only, project-scoped ignored

### 3.1 Project-scoped candidate files are not read

Temp project containing both candidate files:

```text
/tmp/agy-readonly-spike-2968729/mcpproj/
├── .mcp.json                       → server "probe-dot-mcp-json"
└── .agents/mcp_config.json         → server "probe-dot-agents-mcp-config"
```

```console
$ cd /tmp/agy-readonly-spike-2968729/mcpproj
$ agy mcp list
NAME  TYPE   STATUS   COMMAND/URL
quay  stdio  enabled  node /home/yale/.local/share/quay/quay.js mcp
$ echo $?
0
```

**Reading.** Neither project-scoped file was read: the probe servers do not appear. Only the
user-level registration (`quay`) is listed.

`agy mcp add --help` exposes **no scope flag** (only `--type`, `--env`, `--header`), which
corroborates that there is no project-scoped MCP configuration surface in 1.5.25.

### 3.2 User-level config path and current servers

- User-level path: **`~/.gemini/config/mcp_config.json`** (top-level `mcpServers` map).
- Current registered servers: **`quay` only** — `node ~/.local/share/quay/quay.js mcp`,
  type `stdio`, `enabled`.
- **`archguard` is not registered.** `grep -ci archguard` over the list output = 0.

Isolated-HOME control: with `HOME=/tmp/agy-readonly-spike-2968729/fakehome`,
`agy mcp list` printed `No MCP servers configured.` (exit 0) and created **no files** under
that HOME. This confirms the user-level path is `$HOME/.gemini/config/mcp_config.json` and
that `agy mcp list` itself writes nothing.

### 3.3 Plugin-level `mcp_config.json` is counted; comments are silently tolerated

Adding a plugin-level `mcp_config.json` to a canonical package is read by the validator:

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/mcpok --strict
  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0
✔ Validation passed
$ echo $?
0
```

Repeating with a `//` comment inside `mcp_config.json`:

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/mcpcomment --strict
  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0
✔ Validation passed
$ echo $?
0
$ node -e 'JSON.parse(fs.readFileSync(process.argv[1],"utf8"))' .../mcp_config.json
JSON.parse FAILED: Expected property name or '}' in JSON at position 4 (line 2 column 3)
```

**Reading.** This reproduces the quay I1 hazard on 1.5.25: the validator **accepts**
`//` comments, still reports `mcpServers 1`, and exits 0, while a strict `JSON.parse` fails.
`mcp_config.json` must therefore be written as **strict JSON** (no comments) and the installer
must read the installed copy back with `JSON.parse`.

---

## 4. Skills representation: symlink vs generated copy

### 4.1 `agy plugin validate --strict` follows symlinks

Both an individual-skill symlink layout and a whole-`skills`-directory symlink pointing at
`/data/home/yale/work/archguard/plugin/skills/` validated cleanly:

```console
$ agy plugin validate /tmp/agy-readonly-spike-2968729/symlinks --strict
  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 0 · sidecars 0
✔ Validation passed
$ echo $?
0
```

The same exit 0 was observed for a symlinked `skills/` directory. Note the link targets live
**outside** the candidate package root and were still accepted.

**Reading.** Validation alone cannot distinguish symlink from copy — and it does not reject
escaping symlinks. The read-only boundary forbids `agy plugin install`, so install-time
symlink handling is **not-evaluated** in this spike.

### 4.2 Distribution control: `npm pack` silently drops symlinked skills

The archguard agy package is an independent npm package that does **not** contain
`plugin/skills/`, so links would point outside the package. Measured with the same `files`
allowlist (`["plugin.json", "skills/"]`):

| Layout | `npm pack --dry-run --json` packed files |
|---|---:|
| `skills/<name>` as symlinks to repo `plugin/skills/` | **2** files — `package.json`, `plugin.json` (skills **omitted**) |
| `skills/<name>` as real copies | **8** files — both `SKILL.md` plus all `references/` JSON/evidence files |

**Reading.** A symlinked representation would ship an empty `skills/` in the npm package while
`agy plugin validate` still says green — a green light over a broken artifact. Copies are the
only representation proven shippable by this spike.

---

## 5. 只读证明

Before/after snapshots bracket the entire measurement session. The two readings are identical
(byte-for-byte `diff` exit 0).

Before:

```console
$ sha256sum ~/.gemini/config/mcp_config.json
2b3e9a8c4c06f4f3c649188013f5725afc9c8dd8b4d71c148623ed38d51713f5  /home/yale/.gemini/config/mcp_config.json
$ find ~/.gemini/config/plugins -maxdepth 3 | sort
/home/yale/.gemini/config/plugins
/home/yale/.gemini/config/plugins/quay
/home/yale/.gemini/config/plugins/quay/mcp_config.json
/home/yale/.gemini/config/plugins/quay/plugin.json
/home/yale/.gemini/config/plugins/quay/skills
/home/yale/.gemini/config/plugins/quay/skills/drivers
/home/yale/.gemini/config/plugins/quay/skills/execute
/home/yale/.gemini/config/plugins/quay/skills/extension-point-refactor
/home/yale/.gemini/config/plugins/quay/skills/init
/home/yale/.gemini/config/plugins/quay/skills/loop-driver
/home/yale/.gemini/config/plugins/quay/skills/quay-directive
/home/yale/.gemini/config/plugins/quay/skills/quay-file-task
/home/yale/.gemini/config/plugins/quay/skills/quay-native-methodology
/home/yale/.gemini/config/plugins/quay/skills/quay-recover-dispatch
/home/yale/.gemini/config/plugins/quay/skills/quay-task-operator
/home/yale/.gemini/config/plugins/quay/skills/quay-task-to-plan
/home/yale/.gemini/config/plugins/quay/skills/quay-webui-bootstrap-methodology
```

After:

```console
$ sha256sum ~/.gemini/config/mcp_config.json
2b3e9a8c4c06f4f3c649188013f5725afc9c8dd8b4d71c148623ed38d51713f5  /home/yale/.gemini/config/mcp_config.json
$ find ~/.gemini/config/plugins -maxdepth 3 | sort
(same 17 lines as above)
$ diff -u before.txt after.txt && echo IDENTICAL
IDENTICAL
```

The sha256 and the `find` tree are unchanged. This task did **not** execute
`agy plugin install` and did **not** execute `agy mcp add`; no file under `~/.gemini` was
written. Every mutation experiment happened in an isolated `/tmp/agy-readonly-spike-<pid>/`
scratch tree, and the isolated-HOME probe used a temporary `$HOME` there.

---

## 6. 包结构决定

Each item is normative for `gap-agy-plugin-package`; the cited readings are from the sections
above.

### 6.1 Package root

- **Decision:** repo-relative root **`plugin/agy/`**, laid out as:

  ```text
  plugin/agy/
  ├── plugin.json
  ├── mcp_config.json
  └── skills/
      ├── arch-layer-review/
      │   ├── SKILL.md
      │   └── references/
      └── project-semantics-discovery/
          ├── SKILL.md
          └── references/
  ```

- **Readings:** §2.1 — this exact skills tree validates with `skills 2` and strict exit 0;
  §2.4 — skills are discovered from `skills/` only, so the root must contain that directory.
  A package root is a directory whose `plugin.json` is at `<root>/plugin.json` (the validator
  takes a directory or that file).

### 6.2 Skills representation — **generated real copies** (not symlinks)

- **Decision:** commit real copies of `plugin/skills/{arch-layer-review,project-semantics-discovery}`
  under `plugin/agy/skills/<name>/`, byte-identical to the canonical source. No symlinks, and
  no third independent copy: `plugin/skills/<name>/` stays canonical and the agy copies are
  generated/synced assets pinned by SHA256.
- **Readings:**
  - §4.1 — `agy plugin validate --strict` passes for symlinks (even escaping the package
    root), so validation cannot be used as evidence that symlinks are installable.
  - §4.2 — `npm pack` with symlinked skills packs **2 files (skills dropped)** vs **8 files**
    with real copies. Since the agy package is an independent npm package with no
    `plugin/skills/` inside it, a symlink would ship an empty skills directory.
  - Install-time symlink handling is **not-evaluated** (read-only boundary); copies avoid
    depending on that unmeasured behaviour.
- **Invariant for the package task:** each `plugin/agy/skills/<name>/SKILL.md` has the same
  SHA256 as `plugin/skills/<name>/SKILL.md`, and every skill body is ≤ 24000 bytes (§2.5).

### 6.3 `mcp_config.json` form — strict JSON, user-level compatible

- **Decision:** ship `plugin/agy/mcp_config.json` as **strict JSON** (no `//` or `/* */`
  comments) with the user-level shape:

  ```json
  {
    "mcpServers": {
      "archguard": {
        "command": "node",
        "args": ["<absolute path to the resolved archguard MCP entry>"],
        "env": {}
      }
    }
  }
  ```

  `type` may be omitted (stdio is the default). `args` must be non-empty and must be written
  as a concrete absolute path **at install time**; the repo source carries a non-empty
  placeholder that `scripts/install-agy-user-scope.mjs` overwrites with the resolved core
  entry. Never ship a `~`-shaped dead path.
- **Readings:**
  - §3.1 — there is no project-scoped MCP config in 1.5.25; only
    `~/.gemini/config/mcp_config.json` is read by `agy mcp list`.
  - §3.2 — that user-level file uses the same top-level `mcpServers` map; currently only
    `quay` is registered and `archguard` is absent.
  - §3.3 — a plugin-level `mcp_config.json` is counted (`mcpServers 1`), but the validator
    tolerates comments while `JSON.parse` fails (quay I1). Strict JSON is mandatory and the
    installer must read the installed copy back.
  - Because archguard's MCP server analyses the **session workspace**, user-level registration
    is required for correct cwd. The plugin-level server's actual spawn cwd is
    **not-evaluated** here (`agy plugin install` is out of this spike's boundary) and is the
    subject of `gap-agy-live-probes`; the config *form* above is the user-level one either way.

### 6.4 `plugin.json` required fields

- **Decision:** include `name` = `"archguard"`, `version` (semver), and `description`.
  Do **not** copy Claude-only fields — in particular no `commands` array. Optional metadata
  (`author`, `license`, `homepage`, `repository`, `keywords`, `logo`) is accepted; `logo` is
  optional (note only).
- **Readings:** §2.3 — no `version` fails `--strict` (exit 1). §2.4 — no `name` fails
  `--strict` and `plugin install` refuses the folder-named plugin; `commands` is an unknown
  field (warning, 0 skills) and reds strict mode; `description` missing is tolerated;
  `author`/`license`/`homepage`/`repository`/`keywords` produce no warning and strict exit 0.
  Version format is not validated (`not-semver` passed) but semver is still the correct
  contract for the marketplace.

---

## 7. Not evaluated (explicitly open, not failures)

These items were outside the **read-only** boundary and are recorded as `not-evaluated`; they
must not be read as passing. **All three are now measured by the live probes in §9** — the
readings there are the final ones:

- `agy plugin install` acceptance of a package containing symlinks (including links escaping
  the package root) — assigned to `gap-agy-user-install-verify` (staging dereference) and the
  live probes. *Status: real install in an isolated HOME succeeds with the staged copy
  (§9.2).*
- The spawn cwd of a plugin-level vs user-level MCP server — assigned to
  `gap-agy-live-probes` (JSON-RPC handshake + cwd measurement). *Status: a user-level server
  spawns with cwd = the session workspace (§9.2).*
- Live slash-command/skill expansion in a real session (validate reports loader rules but the
  runtime expansion record is a live-probe reading) — assigned to `gap-agy-live-probes`.
  *Status: both the declared representative skill and the positive control produced
  `expanded slash command "…" (skill)` records (§9.1).*

---

## 8. Reproduction notes

All commands above are side-effect-free w.r.t. agy's user state. Scratch root used in this
session: `/tmp/agy-readonly-spike-2968729/` (candidate, versionless, noncanonical, sizeprobe,
threshold, mcpproj, mcpok, mcpcomment, final-shape, symlinks, symlinkdir, npmpack,
npmpack-copy, fakehome). To reproduce, rebuild the same directories under a fresh
`/tmp/agy-readonly-spike-<pid>/` and run the commands recorded in §2–§4; compare
`sha256sum ~/.gemini/config/mcp_config.json` and `find ~/.gemini/config/plugins -maxdepth 3`
before/after.

Scoped test for this task (no code change; empty scoped selection):

```console
$ bash scripts/test.sh --for-task gap-agy-readonly-measurement-spike
scoped gate: gap-agy-readonly-measurement-spike declares no test file in ## Touches — nothing to run (thin)
$ echo $?
0
```

---

## 9. Live probe readings (`gap-agy-live-probes`, 2026-12-08)

Two repeatable probes turn §2–§4 and §7's open items into machine readings. Both are
three-valued and always exit `3` (`not-evaluated`) rather than `0` on doubt:

- `plugin/scripts/agy-compat-probe.ts` — static skill readings from `plugin/hosts.json` +
  real print-mode slash-command expansion (representative skill **and** a synthesized positive
  control, so "no expansion line" cannot be confused with "the instrument is broken").
- `plugin/scripts/agy-mcp-path-probe.ts` — project-scoped candidate consumption, user-level
  config path, user-level server spawn cwd, and the archguard JSON-RPC handshake.

All readings below are from this host's real `agy` 1.5.25 at
`/home/yale/.local/bin/agy`, not from the fake-`agy` unit fixtures.

### 9.1 Compat probe — exit 0, verdict `compatible`

```console
$ node --experimental-strip-types plugin/scripts/agy-compat-probe.ts --json
# verdict: compatible · exitCode: 0
```

Version and static readings (from `plugin/hosts.json` `portableSkills`; body limit 24000):

| skill | present | bodyBytes | withinBodyLimit | verdict |
|---|---|---:|---|---|
| `arch-layer-review` | true | 19853 | true | compatible |
| `project-semantics-discovery` | true | 3863 | true | compatible |

Live expansion record (both lines were read back from agy's own `--log-file`):

```text
printmode.go:965] Print mode: expanded slash command "arch-layer-review" (skill)
printmode.go:965] Print mode: expanded slash command "archguard-probe-control" (skill)
```

The live eval ran in a temporary fixture workspace
(`/tmp/archguard-agy-compat-probe-x5iXin`, removed afterwards; the user's workspace was never
the cwd). Representative argv, recorded verbatim in the report:

```text
--output-format json --print-timeout 120s --sandbox \
  --log-file /tmp/archguard-agy-compat-probe-x5iXin/logs/arch-layer-review.log \
  --dangerously-skip-permissions \
  "-p=/arch-layer-review Reply with the single token OK and nothing else."
```

The positive control differs only in the skill name and log file. `--model` is absent by
construction (agy selects the model). Negative arm: without agy on PATH the same command exits
`3` with `verdict: "not-evaluated"` and `agy.available: false`.

### 9.2 MCP path probe — exit 0, verdict `compatible`

The user-level registration was produced by the real installer in an isolated HOME (the
user's real `~/.gemini` was not modified):

```console
$ HOME=/tmp/agy-live-real-gmLzPw/home bash scripts/install-agy-user-scope.sh \
    --archguard-root <archguard checkout>
# skills=2 (agy raw), mcpServers=1 (agy raw)

$ node --experimental-strip-types plugin/scripts/agy-mcp-path-probe.ts \
    --project /tmp/agy-live-real-gmLzPw/ws --cwd /tmp/agy-live-real-gmLzPw/ws \
    --home /tmp/agy-live-real-gmLzPw/home --json
# verdict: compatible · exitCode: 0
```

Readings:

- **User-level config path:** `/tmp/agy-live-real-gmLzPw/home/.gemini/config/mcp_config.json`,
  readable, `serverNames: ["archguard"]`, configured as
  `node /data/home/yale/work/archguard/dist/cli/index.js mcp` (entry exists).
- **Project-scoped candidates ignored:** the fixture contained `.mcp.json`
  (`probe-dot-mcp-json`) and `.agents/mcp_config.json`
  (`probe-dot-agents-mcp-config`). `agy mcp list` listed only `archguard`; neither probe
  server appeared — `consumed: false`. This re-confirms §3.1 on 1.5.25.
- **User-level spawn cwd:** measured with a recorder server registered in an isolated HOME.
  agy spawned it with `cwd = /tmp/agy-live-real-gmLzPw/ws` — the **session workspace**, not the
  plugin install directory. agy argv for the measurement:

  ```text
  --output-format json --print-timeout 60s \
    --log-file /tmp/archguard-agy-mcp-cwd-dGs6EF/agy.log \
    --dangerously-skip-permissions \
    "-p=Reply with the single token OK and nothing else."
  ```

- **archguard handshake:** spawned `node /data/home/yale/work/archguard/dist/cli/index.js mcp`
  with cwd = the session workspace.

  | step | reading |
  |---|---|
  | `server/discover` | error `-32601` (Method not found) → fallback to `initialize` |
  | `initialize` | protocolVersion `2025-06-18`, serverInfo `{name: "archguard", version: "1.0.0"}` |
  | `notifications/initialized` | sent |
  | `tools/list` | 38 tools, `hasArchguardTool: true` |

Negative arm: without agy on PATH the probe exits `3` with `verdict: "not-evaluated"`
(`agy.available: false`) — it never degrades to `0`.

### 9.3 Test gate

```console
$ npx vitest run tests/unit/scripts/agy-probes.test.ts
# 12 passed
```

The unit fixtures use a fake `agy` shim and throw-away HOMEs; they pin the negative arms
(no expansion line → `incompatible`; auth failure / missing agy → `not-evaluated`; a 3-skill
`hosts.json` fixture reports 3 and reds the oversized skill; project-scoped consumption and a
spawn cwd outside the workspace → `incompatible`).
