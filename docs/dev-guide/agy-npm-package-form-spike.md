# agy npm 包根形态测量 — 1.5.25（T1–T5）

Status: measurement complete. This document is the **single source of truth for the
archguard agy package's npm-form layout**; `gap-agy-plugin-package` consumes `## 结论`,
and `gap-agy-release-carriers` consumes the tarball / `files` / version findings.

- Date: 2026-12-08
- Host: Linux 6.8.0-124-generic, `HOME=/home/yale`
- agy binary: `/home/yale/.local/bin/agy`
- Read-only boundary: **no** writes under the real `~/.gemini`; every
  `agy plugin install` ran with an isolated temporary `HOME` (plus isolated
  `XDG_CONFIG_HOME` / `XDG_DATA_HOME`, see §0.2). No real user-level MCP was registered.
- Scratch root: `/tmp/agy-npm-spike-YpIt4v/` (one directory per probe; every installed
  plugin lives under a `home-*` subdirectory of this root).

---

## 0. Environment

### 0.1 agy version

```console
$ agy --version
1.5.25
$ echo $?
0
```

### 0.2 Isolated temporary HOME / XDG paths

Every install/query below ran with all three of these set (the shell exported them, not an
agy flag):

| Probe | `HOME` | `XDG_CONFIG_HOME` | `XDG_DATA_HOME` |
|---|---|---|---|
| T1 | `/tmp/agy-npm-spike-YpIt4v/home-t1` | `/tmp/agy-npm-spike-YpIt4v/xdg-t1/config` | `/tmp/agy-npm-spike-YpIt4v/xdg-t1/data` |
| T2 | `/tmp/agy-npm-spike-YpIt4v/home-t2` | `/tmp/agy-npm-spike-YpIt4v/xdg-t2/config` | `/tmp/agy-npm-spike-YpIt4v/xdg-t2/data` |
| T3 | `/tmp/agy-npm-spike-YpIt4v/home-t3` | `/tmp/agy-npm-spike-YpIt4v/xdg-t3/config` | `/tmp/agy-npm-spike-YpIt4v/xdg-t3/data` |
| T3d | `/tmp/agy-npm-spike-YpIt4v/home-t3d` | `/tmp/agy-npm-spike-YpIt4v/xdg-t3d/config` | `/tmp/agy-npm-spike-YpIt4v/xdg-t3d/data` |
| T5 | `/tmp/agy-npm-spike-YpIt4v/home-t5` | `/tmp/agy-npm-spike-YpIt4v/xdg-t5/config` | `/tmp/agy-npm-spike-YpIt4v/xdg-t5/data` |

**Reading (XDG):** agy 1.5.25 **ignores** `XDG_CONFIG_HOME` / `XDG_DATA_HOME`. After the
install, both XDG directories were still empty (`find <xdg> -mindepth 1` printed every
directory itself but no files), while the plugin landed at
`$HOME/.gemini/config/plugins/archguard`. Isolation therefore requires overriding `HOME`
(which the probes do); setting XDG alone does **not** isolate agy state.

**Negative control:** `agy plugin list` under `HOME=/tmp/.../home-t5` reports only
`archguard`; the real `HOME` reports only `quay` (12 skills, 1 MCP server). The two outputs
are different, proving agy really reads the temporary `$HOME`:

```console
$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t5 ... agy plugin list
Installed plugins:
- archguard (enabled, 0.1.45)
    Source:     antigravity
    Components: 2 skills, 1 MCP server

$ agy plugin list            # real HOME
Installed plugins:
- quay (enabled, 0.33.0)
    Source:     antigravity
    Components: 12 skills, 1 MCP server
```

---

## T1 — npm-shaped package root (no `node_modules`)

### T1.1 Layout

The package root carries **both** manifests plus the two canonical skills as real copies
(copied from `plugin/skills/`; directory name == `SKILL.md` `name:`):

```text
/tmp/agy-npm-spike-YpIt4v/t1-npm-root/
├── package.json          (npm metadata)
├── plugin.json           (agy manifest)
├── mcp_config.json       (one MCP server: archguard)
└── skills/
    ├── arch-layer-review/
    │   ├── SKILL.md             (19302 B)
    │   └── references/
    └── project-semantics-discovery/
        ├── SKILL.md             (3127 B)
        └── references/
```

`package.json`:

```json
{
  "name": "@yalehwang/archguard-agy-plugin",
  "version": "0.1.45",
  "description": "ArchGuard agy plugin (npm-form measurement scratch, T1).",
  "type": "module",
  "files": ["plugin.json", "mcp_config.json", "skills/"],
  "engines": { "node": ">=18.0.0" },
  "license": "MIT"
}
```

`plugin.json`:

```json
{
  "name": "archguard",
  "version": "0.1.45",
  "description": "ArchGuard agy plugin npm-form measurement scratch (T1)."
}
```

`mcp_config.json` (strict JSON, no comments):

```json
{
  "mcpServers": {
    "archguard": {
      "command": "node",
      "args": ["/home/yale/.local/share/archguard/archguard.js", "mcp"],
      "env": {}
    }
  }
}
```

### T1.2 `agy plugin validate --strict`

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t1-npm-root --strict
Validating archguard (/tmp/agy-npm-spike-YpIt4v/t1-npm-root/plugin.json)

  · plugin.json: no logo: the plugin shows a generic icon. Add "logo": "assets/logo.svg" (a .png, .svg, .jpg, .jpeg or .webp file inside the plugin)

  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0

✔ Validation passed
$ echo $?
0
```

**Raw warnings:** none. The only finding is a **note** (`·`) about the missing logo, which
does not fail `--strict`. The presence of `package.json` produced **no** "unknown field",
"unrecognized file", or "npm" warning — the validator ignores it and reads only
`plugin.json` + `skills/` + `mcp_config.json`.

JSON form (same exit code 0):

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t1-npm-root --strict --json
{
  "dir": "/tmp/agy-npm-spike-YpIt4v/t1-npm-root",
  "manifest": "plugin.json",
  "name": "archguard",
  "agentPluginsSpec": false,
  "components": { "agents": 0, "hooks": 0, "mcpServers": 1, "rules": 0, "sidecars": 0, "skills": 2 },
  "findings": [
    { "severity": "note", "file": "plugin.json",
      "message": "no logo: the plugin shows a generic icon. Add \"logo\": \"assets/logo.svg\" (a .png, .svg, .jpg, .jpeg or .webp file inside the plugin)" }
  ]
}
```

### T1.3 Install in temporary HOME + list

```console
$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t1 ... agy plugin install /tmp/agy-npm-spike-YpIt4v/t1-npm-root
  [ok]    archguard
          ✔ skills      : 2 installed (arch-layer-review, project-semantics-discovery)
          ✔ mcpServers  : 1 installed (archguard)
          Installed to /tmp/agy-npm-spike-YpIt4v/home-t1/.gemini/config/plugins/archguard
$ echo $?
0

$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t1 ... agy plugin list
Installed plugins:
- archguard (enabled, 0.1.45)
    Source:     antigravity
    Components: 2 skills, 1 MCP server
$ echo $?
0
```

- Install duration: **111 ms** (wall clock, single run).
- Installed size: **116 K**.
- `agy plugin list --json` reports `skills: ["arch-layer-review", "project-semantics-discovery"]`,
  `mcpServers: ["archguard"]` — **2 skills + 1 MCP server**.
- `agy plugin install` copies the **entire package root**, including `package.json` (it is
  present under `.gemini/config/plugins/archguard/package.json`) and the skills'
  `references/` subdirectories. It does **not** apply `package.json.files`.

---

## T2 — package root with a real `node_modules/`

### T2.1 Layout

Copy of T1 plus a real dependency tree: `node_modules/ms` (version 2.1.3, copied from the
archguard checkout's `node_modules/ms`), and `"dependencies": { "ms": "2.1.3" }` added to
`package.json`. Source size: **140 K** total, of which `node_modules/` is **24 K**.

### T2.2 validate

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t2-npm-root --strict
Validating archguard (/tmp/agy-npm-spike-YpIt4v/t2-npm-root/plugin.json)

  · plugin.json: no logo: ...

  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0

✔ Validation passed
$ echo $?
0
```

**Reading:** `validate --strict` does **not** flag `node_modules/` at all (exit 0, only the
logo note). Validation therefore cannot be used to detect an install-bloating dependency
tree.

### T2.3 install: `node_modules` is **copied**, not ignored

```console
$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t2 ... agy plugin install /tmp/agy-npm-spike-YpIt4v/t2-npm-root
  [ok]    archguard
          ✔ skills      : 2 installed (arch-layer-review, project-semantics-discovery)
          ✔ mcpServers  : 1 installed (archguard)
          Installed to /tmp/agy-npm-spike-YpIt4v/home-t2/.gemini/config/plugins/archguard
$ echo $?
0

$ find /tmp/agy-npm-spike-YpIt4v/home-t2/.gemini/config/plugins/archguard
.../archguard/node_modules/ms/index.js
.../archguard/node_modules/ms/license.md
.../archguard/node_modules/ms/package.json
.../archguard/node_modules/ms/readme.md
...
$ test -d /tmp/agy-npm-spike-YpIt4v/home-t2/.gemini/config/plugins/archguard/node_modules && echo YES
YES
```

- `node_modules` handling: **copied verbatim** (neither ignored nor an error).
- Install duration: **108 ms**.
- Installed size: **140 K** (vs **116 K** for the T1 install, which has no
  `node_modules`; the 24 K difference is exactly the dependency tree).
- `agy plugin list`: **2 skills + 1 MCP server** (unchanged).
- `agy plugin list` startup time: **104–108 ms** over 5 runs (see T2 timing below).

```console
$ for i in 1 2 3 4 5; do ...; done
run1 exit=0 106ms
run2 exit=0 105ms
run3 exit=0 108ms
run4 exit=0 104ms
run5 exit=0 107ms
```

**Reading:** installing from a **source directory** copies whatever is on disk, so a
`node_modules/` present in the source is installed into the user's plugin dir and doubles as
unbounded growth. `package.json.files` is an npm-packing boundary only — it does not restrict
`agy plugin install` from a directory. The release/install path must therefore use the
`npm pack` tarball (or a source tree with no `node_modules`).

---

## T3 — `package.json.name` vs `plugin.json.name` mismatch

Two isolates plus one control, so the variable is unambiguous.

### T3a: mismatched, long plugin name

`package.json.name = "@yalehwang/archguard-agy-plugin"`,
`plugin.json.name = "archguard-name-mismatch"`.

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t3-name-mismatch --strict
Validating archguard-name-mismatch (/tmp/agy-npm-spike-YpIt4v/t3-name-mismatch/plugin.json)

  ⚠ mcp_config.json: server "archguard": tools with names longer than 26 characters won't load: their names start with "mcp_archguard-name-mismatch_archguard_" (38 characters), and a tool name can have at most 64. Shorten the plugin or server name
  · plugin.json: no logo: ...

  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0

Error: validation failed in strict mode: 1 warning
$ echo $?
1
```

**This warning is neither an "unknown field" nor a "name conflict".** It is a
**tool-name-length** warning: agy builds MCP tool names as
`mcp_<plugin-name>_<server-name>_<tool-name>` and requires the whole name to be ≤ 64
characters. A 22-character plugin name plus the server name `archguard` yields a 38-character
prefix, so any tool name longer than 26 characters would be dropped. `package.json.name` is
not mentioned anywhere.

### T3b: mismatched, short plugin name (isolates the mismatch)

`package.json.name = "@yalehwang/archguard-agy-plugin"`, `plugin.json.name = "archgd"`:

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t3b-short-name --strict
Validating archgd (/tmp/agy-npm-spike-YpIt4v/t3b-short-name/plugin.json)

  · plugin.json: no logo: ...

  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0

✔ Validation passed
$ echo $?
0
```

**Reading:** with a short plugin name, the `package.json.name` / `plugin.json.name` mismatch
produces **exit 0 and zero warnings**. The name mismatch itself is invisible to agy.

### T3c: matched, long plugin name (control)

`package.json.name == plugin.json.name == "archguard-name-mismatch"`:

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t3c-matched-long --strict
  ⚠ mcp_config.json: server "archguard": tools with names longer than 26 characters won't load: ...
Error: validation failed in strict mode: 1 warning
$ echo $?
1
```

**Reading:** the same warning appears even when the two names match, proving the warning is
caused by the plugin-name length, not by the mismatch. Together with T3b:

- `package.json.name` is **ignored** by agy and need **not** equal `plugin.json.name`.
- `plugin.json.name` is required (see the host-support spike §2.4) and must be short enough
  that `mcp_<plugin>_<server>_` + the longest tool name ≤ 64. With plugin name `archguard`
  and server name `archguard` the prefix is 24 characters, leaving 40 for tool names —
  archguard's longest MCP tool name is 33 (`archguard_get_intrinsic_dimension`,
  `archguard_simulate_refactor_slice`), so no warning and strict exit 0 (T1).

### T3d: version mismatch (extra reading, relevant to release carriers)

`package.json.version = "9.9.9"`, `plugin.json.version = "0.1.45"`:

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t3d-version-mismatch --strict
✔ Validation passed
$ echo $?
0
$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t3d ... agy plugin list
- archguard (enabled, 0.1.45)
```

**Reading:** `package.json.version` is also ignored; `agy plugin list` reports the
**`plugin.json`** version. The version-carrier sync must therefore keep the two equal for
release hygiene, but agy will not detect drift.

---

## T4 — source-directory install vs `npm pack` unpacked-directory install

Same package (the T2 source tree, which contains `node_modules/`), installed two ways.

| Input | install exit | `agy plugin list` | Installed size | `node_modules` in install |
|---|---:|---|---:|---|
| Source directory `/tmp/.../t2-npm-root` | 0 | 2 skills, 1 MCP server | 140 K | **present** (24 K) |
| Tarball unpacked at `/tmp/.../t5-unpacked/package` | 0 | 2 skills, 1 MCP server | 116 K | **absent** |

Raw tarball-install output:

```console
$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t5 ... agy plugin install /tmp/agy-npm-spike-YpIt4v/t5-unpacked/package
  [ok]    archguard
          ✔ skills      : 2 installed (arch-layer-review, project-semantics-discovery)
          ✔ mcpServers  : 1 installed (archguard)
          Installed to /tmp/agy-npm-spike-YpIt4v/home-t5/.gemini/config/plugins/archguard
$ echo $?
0
```

**Reading:** for the plugin content agy cares about, the two inputs behave **identically**
(exit 0; 2 skills + 1 MCP server). The only difference is the file tree each input contains:
the source dir carries `node_modules/` (installed, 140 K), the tarball does not (116 K). Since
`npm pack` honours `files` and `agy plugin install` does not, **the tarball is the correct
install input**.

---

## T5 — `npm pack` file list, tarball SHA256, tarball install

Run in the T2 package root **with `node_modules/` present** (the hard case).

### T5.1 `npm pack --dry-run --json` / `npm pack --json`

```console
$ cd /tmp/agy-npm-spike-YpIt4v/t2-npm-root
$ npm pack --json
[
  {
    "id": "@yalehwang/archguard-agy-plugin@0.1.45",
    "name": "@yalehwang/archguard-agy-plugin",
    "version": "0.1.45",
    "size": 22168,
    "unpackedSize": 72455,
    "shasum": "f6485407807c78bcbf0673084ca2fc44da0a3a0f",
    "integrity": "sha512-PXHsbgE3EGri8t5fI0X1OmgytDIsP901wYEqWZptlauHC3lFBOjDRG9ptGIdkgZrvU9GF/BZUcLpVRo+VMuuXw==",
    "filename": "yalehwang-archguard-agy-plugin-0.1.45.tgz",
    "files": [
      { "path": "mcp_config.json", "size": 165, "mode": 420 },
      { "path": "package.json", "size": 370, "mode": 420 },
      { "path": "plugin.json", "size": 125, "mode": 420 },
      { "path": "skills/arch-layer-review/references/archguard-selfreview-example-output.json", "size": 20779, "mode": 420 },
      { "path": "skills/arch-layer-review/references/goal-030-drift-and-stale-declaration-example.json", "size": 12068, "mode": 420 },
      { "path": "skills/arch-layer-review/references/goal-030-example-output.json", "size": 15203, "mode": 420 },
      { "path": "skills/arch-layer-review/SKILL.md", "size": 19302, "mode": 420 },
      { "path": "skills/project-semantics-discovery/references/archguard-evidence.md", "size": 1316, "mode": 420 },
      { "path": "skills/project-semantics-discovery/SKILL.md", "size": 3127, "mode": 420 }
    ],
    "entryCount": 9,
    "bundled": []
  }
]
$ echo $?
0
```

Required files present:

- `plugin.json` ✅
- `mcp_config.json` ✅
- `skills/arch-layer-review/SKILL.md` ✅
- `skills/project-semantics-discovery/SKILL.md` ✅
- Any `node_modules/` path: **none** ✅ (`entryCount: 9`, `bundled: []`)

### T5.2 Tarball identity

```console
$ sha256sum yalehwang-archguard-agy-plugin-0.1.45.tgz
c425593cf12329ffefae2ce3e24d39f377fa39bb4c8a91d03e66fd8e5b912d21  yalehwang-archguard-agy-plugin-0.1.45.tgz
```

- Tarball size: **22168 B**; unpacked size: **72455 B**.
- Three consecutive `npm pack` runs produced the **same** SHA256
  (`c425593c…b912d21`) on this host — reproducible for a fixed source tree.

`tar tzf` (raw, 9 entries):

```text
package/skills/arch-layer-review/references/archguard-selfreview-example-output.json
package/skills/arch-layer-review/references/goal-030-drift-and-stale-declaration-example.json
package/skills/arch-layer-review/references/goal-030-example-output.json
package/mcp_config.json
package/package.json
package/plugin.json
package/skills/project-semantics-discovery/references/archguard-evidence.md
package/skills/arch-layer-review/SKILL.md
package/skills/project-semantics-discovery/SKILL.md
```

### T5.3 Validate + install from the unpacked tarball

```console
$ agy plugin validate /tmp/agy-npm-spike-YpIt4v/t5-unpacked/package --strict
Validating archguard (.../t5-unpacked/package/plugin.json)
  · plugin.json: no logo: ...
  skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0
✔ Validation passed
$ echo $?
0
```

```console
$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t5 ... agy plugin install /tmp/agy-npm-spike-YpIt4v/t5-unpacked/package
  [ok]    archguard
          ✔ skills      : 2 installed (arch-layer-review, project-semantics-discovery)
          ✔ mcpServers  : 1 installed (archguard)
          Installed to /tmp/agy-npm-spike-YpIt4v/home-t5/.gemini/config/plugins/archguard
$ echo $?
0

$ HOME=/tmp/agy-npm-spike-YpIt4v/home-t5 ... agy plugin list
Installed plugins:
- archguard (enabled, 0.1.45)
    Source:     antigravity
    Components: 2 skills, 1 MCP server
$ echo $?
0
```

`agy plugin list --json` confirms the counts are agy's own reading (not an installer
summary):

```json
[
  {
    "name": "archguard",
    "enabled": true,
    "version": "0.1.45",
    "source": "antigravity",
    "path": "/tmp/agy-npm-spike-YpIt4v/home-t5/.gemini/config/plugins/archguard",
    "skills": ["arch-layer-review", "project-semantics-discovery"],
    "mcpServers": ["archguard"]
  }
]
```

Installed size from the tarball: **116 K**.

---

## 只读证明（read-only proof）

Real `~/.gemini` was snapshotted before the measurement session and again after T5. All three
readings are **identical**.

Before:

```console
$ sha256sum ~/.gemini/config/mcp_config.json
2b3e9a8c4c06f4f3c649188013f5725afc9c8dd8b4d71c148623ed38d51713f5  /home/yale/.gemini/config/mcp_config.json

$ find ~/.gemini/config/plugins -printf '%T@ %s %p\n' | sort | sha256sum
e50f6bcb5598d49209605412ad59e591c09a2d6f94334ac79185c56bc753e948  -

$ agy plugin list
Installed plugins:
- quay (enabled, 0.33.0)
    Source:     antigravity
    Components: 12 skills, 1 MCP server
```

After:

```console
$ sha256sum ~/.gemini/config/mcp_config.json
2b3e9a8c4c06f4f3c649188013f5725afc9c8dd8b4d71c148623ed38d51713f5  /home/yale/.gemini/config/mcp_config.json

$ find ~/.gemini/config/plugins -printf '%T@ %s %p\n' | sort | sha256sum
e50f6bcb5598d49209605412ad59e591c09a2d6f94334ac79185c56bc753e948  -

$ agy plugin list
Installed plugins:
- quay (enabled, 0.33.0)
    Source:     antigravity
    Components: 12 skills, 1 MCP server
```

`diff -u before after` exits 0 for all three. No install ran against the real `HOME`; every
`HOME=` in this document is a `/tmp/agy-npm-spike-YpIt4v/home-*` directory. The real user
`~/.gemini/config/mcp_config.json` still contains only the `quay` server.

---

## 证据补全

本任务（`gap-agy-npm-form-proof-completion`）在一个**新的** scratch 根
`/tmp/agy-proof-Bbt0xs/` 下重跑了全部五项读数，逐项标记 present / missing / not-evaluated，
并贴出原始命令与输出。宿主与 agy 版本不变：`agy --version` → `1.5.25`，Linux
6.8.0-124-generic。所有 install/validate/query 都带 `HOME=/tmp/agy-proof-Bbt0xs/home-*` +
隔离的 `XDG_CONFIG_HOME` / `XDG_DATA_HOME`；真实 `~/.gemini` 未被 install 触碰。

### 汇总

| # | 证据 | 状态 | 读数 |
|---|---|---|---|
| 1 | 隔离三环境变量 | **present** | `HOME` / `XDG_CONFIG_HOME` / `XDG_DATA_HOME` 全部指向 `/tmp/agy-proof-Bbt0xs/` 下（见 §补-1） |
| 2 | 负控制（两次 `agy plugin list` 原文） | **present** | 临时 HOME：`No plugins installed.`（quay=0）；真实 HOME：`quay`（quay=1） |
| 3 | 只读证明（前后两组哈希） | **present** | `mcp_config.json` `2b3e9a8c…13f5`；`config/` 树 `e2f647a1…89b4`；`config/plugins/` 树 `e50f6bcb…e948` — 前后一致 |
| 4 | T2 node_modules / 体积 / 启动耗时 | **present** | 源码目录安装复制 `node_modules/`；源码目录 140 K vs tarball 116 K；`agy plugin list` 103–108 ms |
| 5 | T5 tarball / 文件清单 / agy 原文计数 | **present** | SHA256 `a284d9f8…bdbd5`；9 条 entry；`agy plugin list --json` → 2 skills / 1 MCP server（分开取） |
| 6 | 不可得读数 | **not-evaluated: none** | agy 1.5.25 在位，五项全部取得读数，无 stderr 缺口 |

补测说明：本节的包根是 T2 形态（含真实 `node_modules/ms` 2.1.3）的**重建**，不是原
`/tmp/agy-npm-spike-YpIt4v/` 的复用；因此 tarball SHA256 与 §T5.2 的 `c425593c…` **不同**
（`package.json` 的 `description` 与 `dependencies` 字段不同），但 `entryCount` 同为 **9**、
文件集合相同 —— 这是内容差异，不是漂移。

### 补-1. 隔离环境（present）

```console
$ SCRATCH=$(mktemp -d /tmp/agy-proof-XXXXXX)      # → /tmp/agy-proof-Bbt0xs
$ agy --version
1.5.25

# 每个 probe 都显式导出三者：
HOME=/tmp/agy-proof-Bbt0xs/home-t5
XDG_CONFIG_HOME=/tmp/agy-proof-Bbt0xs/xdg-t5/config
XDG_DATA_HOME=/tmp/agy-proof-Bbt0xs/xdg-t5/data

# 另有 home-src2 / xdg-src2（源码目录安装）与 home-neg / xdg-neg（负控制）
$ find /tmp/agy-proof-Bbt0xs/xdg-t5 -mindepth 1 -type f | wc -l
0
```

XDG 目录在 tarball 安装后仍为 **0 个文件**（两个目录本身存在但为空）——与 §0.2 的结论
一致：agy 1.5.25 忽略 `XDG_CONFIG_HOME` / `XDG_DATA_HOME`，隔离实际由 `HOME` 覆盖提供，
三者仍全部显式设置并记录实际路径。

### 补-2. 负控制（present）

```console
$ HOME=/tmp/agy-proof-Bbt0xs/home-neg \
  XDG_CONFIG_HOME=/tmp/agy-proof-Bbt0xs/xdg-neg/config \
  XDG_DATA_HOME=/tmp/agy-proof-Bbt0xs/xdg-neg/data \
  agy plugin list
No plugins installed.
$ echo $?
0

$ HOME=…/home-neg … agy plugin list --json
[]
$ echo $?
0

$ agy plugin list                                  # real HOME
Installed plugins:
- quay (enabled, 0.33.0)
    Source:     antigravity
    Components: 12 skills, 1 MCP server
$ echo $?
0
```

计数（对 `agy plugin list --json` 数组求长度，不读任何脚本 summary）：临时 HOME
`plugins=0 quay=0`；真实 HOME `plugins=1 quay=1`。两个 HOME 的输出来自 agy 自身且明显不同，
证明 agy 确实读取了被覆盖的 `$HOME`。

### 补-3. 只读证明（present）

在完整一轮 install 电池（validate ×1、tarball install、源码目录 install、tarball list、
真实 `agy plugin list`）前后各取一次快照：

```console
# 前
3d838731eb7a080293f64b5faef8e49d5b7283cc5896e44833097b5d4693cc73  proof-before.tree          # find ~/.gemini
e2f647a16964353a0cef65ccb8e296ea5968f11dc85b06a523e10b6aacc389b4  proof-before-config.tree   # find ~/.gemini/config
e50f6bcb5598d49209605412ad59e591c09a2d6f94334ac79185c56bc753e948  proof-before-plugins.tree  # find ~/.gemini/config/plugins
2b3e9a8c4c06f4f3c649188013f5725afc9c8dd8b4d71c148623ed38d51713f5  proof-before-mcp.sha       # sha256sum ~/.gemini/config/mcp_config.json

# 后
3d838731eb7a080293f64b5faef8e49d5b7283cc5896e44833097b5d4693cc73  proof-after.tree
e2f647a16964353a0cef65ccb8e296ea5968f11dc85b06a523e10b6aacc389b4  proof-after-config.tree
e50f6bcb5598d49209605412ad59e591c09a2d6f94334ac79185c56bc753e948  proof-after-plugins.tree
2b3e9a8c4c06f4f3c649188013f5725afc9c8dd8b4d71c148623ed38d51713f5  proof-after-mcp.sha

$ diff proof-before.tree proof-after.tree;                   echo $?   # 0
$ diff proof-before-config.tree proof-after-config.tree;     echo $?   # 0
$ diff proof-before-plugins.tree proof-after-plugins.tree;   echo $?   # 0
$ diff proof-before-mcp.sha proof-after-mcp.sha;             echo $?   # 0
```

`config/plugins` 树哈希 `e50f6bcb…e948` 与 §只读证明 中 spike 会话的读数**逐字节相同**（跨
会话稳定）。注意：若把整个 `~/.gemini` 纳入快照，宿主 CLI 自己的会话日志
（`~/.gemini/antigravity-cli/**`：`log/`、`brain/`、`conversations/` 等）会在本 agent 运行期间
写入；本次记录中仅出现过一次此类差值，且**全部**落在 `antigravity-cli/` 前缀下，`config/`、
`config/plugins/`、`mcp_config.json` 三处前后完全一致。真实 `mcp_config.json` 仍只含 `quay`
一个 server。

### 补-4. T2 读数（present）

包根 = `package.json` + `plugin.json` + `mcp_config.json` + `skills/`（2 个真实副本）+
`node_modules/ms`（2.1.3），`package.json` 带 `"dependencies": { "ms": "2.1.3" }`。

```console
$ HOME=…/home-src2 … agy plugin install /tmp/agy-proof-Bbt0xs/pkg
  [ok]    archguard
          ✔ skills      : 2 installed (arch-layer-review, project-semantics-discovery)
          ✔ mcpServers  : 1 installed (archguard)
          Installed to /tmp/agy-proof-Bbt0xs/home-src2/.gemini/config/plugins/archguard
$ echo $?
0

$ test -d …/archguard/node_modules && echo YES
YES
$ find …/archguard/node_modules -type f
…/archguard/node_modules/ms/index.js
…/archguard/node_modules/ms/license.md
…/archguard/node_modules/ms/package.json
…/archguard/node_modules/ms/readme.md
```

| 安装输入 | 安装后 `du -sh` | `node_modules/` |
|---|---:|---|
| 源码目录（含 `node_modules/`） | **140 K** | 复制（24 K） |
| tarball 解包目录 | **116 K** | 不存在 |

`agy plugin list` 启动耗时（5 次，隔离 HOME，退出码全 0）：

```console
run1 exit=0 104ms
run2 exit=0 108ms
run3 exit=0 108ms
run4 exit=0 106ms
run5 exit=0 103ms
```

**结论**：`node_modules/` 被**原样复制**（既不忽略也不报错）；`validate --strict` 也不报警
（§T2.2）。安装输入必须是 `npm pack` tarball。

### 补-5. T5 读数（present）

```console
$ cd /tmp/agy-proof-Bbt0xs/pkg && npm pack --json     # entryCount=9, size=22155, unpackedSize=72429
$ sha256sum yalehwang-archguard-agy-plugin-0.1.45.tgz
a284d9f8f3330e672000b9a02a2079333330e5f0fa10896b2764879f001bdbd5  yalehwang-archguard-agy-plugin-0.1.45.tgz
```

`npm pack --json` 的 `files`（9 条，`bundled: []`，无任何 `node_modules/` 路径）：

```text
mcp_config.json
package.json
plugin.json
skills/arch-layer-review/references/archguard-selfreview-example-output.json
skills/arch-layer-review/references/goal-030-drift-and-stale-declaration-example.json
skills/arch-layer-review/references/goal-030-example-output.json
skills/arch-layer-review/SKILL.md
skills/project-semantics-discovery/references/archguard-evidence.md
skills/project-semantics-discovery/SKILL.md
```

tarball 解包并在隔离 HOME 安装后，**agy 自己的输出**：

```console
$ HOME=…/home-t5 … agy plugin install /tmp/agy-proof-Bbt0xs/t5-unpacked/package
  [ok]    archguard
          ✔ skills      : 2 installed (arch-layer-review, project-semantics-discovery)
          ✔ mcpServers  : 1 installed (archguard)
$ echo $?
0

$ HOME=…/home-t5 … agy plugin list
Installed plugins:
- archguard (enabled, 0.1.45)
    Source:     antigravity
    Components: 2 skills, 1 MCP server

$ HOME=…/home-t5 … agy plugin list --json
[
  {
    "name": "archguard",
    "enabled": true,
    "version": "0.1.45",
    "source": "antigravity",
    "path": "/tmp/agy-proof-Bbt0xs/home-t5/.gemini/config/plugins/archguard",
    "skills": ["arch-layer-review", "project-semantics-discovery"],
    "mcpServers": ["archguard"]
  }
]
```

计数取自 `agy plugin list --json` 的 `skills` 与 `mcpServers` **两个数组长度**：
**skills = 2**、**MCP servers = 1**。这两个量是 agy 对已安装插件的读取，不是安装脚本的
summary 行（脚本 summary 仅用于对照，两者一致）。安装后体积 **116 K**。

### 补-6. 不可得读数（not-evaluated）

无。本机 `agy` 1.5.25 可用且五项读数全部取得，没有任何一项需要记 not-evaluated。
其余明确开放项（published tarball 的 registry 安装、真实 MCP server 的 spawn/cwd、其他
操作系统）仍见 `## Not evaluated`，它们不是本任务五项清单的一部分，也不因本节的 present
而被记成通过。

---

## 结论

### C1. npm 包根是否可行

**可行。** A package root that carries `package.json` + `plugin.json` + `mcp_config.json` +
`skills/` (two canonical real copies) passes `agy plugin validate --strict` with **exit 0 and
zero warnings** (only the optional `logo` note), and installs in a temporary `HOME` with
**exit 0 → 2 skills + 1 MCP server** (T1). `package.json` is not interpreted as a plugin
manifest and produces no "unknown field" warning.

### C2. `package.json.files` 必须包含哪些路径

The `files` whitelist must include the three plugin payloads:

```json
"files": ["plugin.json", "mcp_config.json", "skills/"]
```

`package.json` itself is always packed by npm, so it need not (and cannot usefully) be
listed. This produces a tarball containing exactly `plugin.json`, `mcp_config.json`,
`skills/<name>/SKILL.md`, and the skills' `references/` files — and **no `node_modules/`
path** (T5.1). Both required skill manifests are present:
`skills/arch-layer-review/SKILL.md` and `skills/project-semantics-discovery/SKILL.md`.

### C3. `package.json.name` 与 `plugin.json.name` 是否必须一致

**不必须一致。** agy 1.5.25 ignores `package.json.name` entirely: a mismatch produces
`--strict` exit 0 with no warning (T3b), while the long-name warning that *does* appear is
purely a function of `plugin.json.name` length and also appears when the names match (T3a vs
T3c). What *is* required is:

- `plugin.json.name` must exist (see host-support spike §2.4) and must be short enough that
  `mcp_<plugin-name>_<server-name>_` + the longest MCP tool name stays ≤ 64 characters.
  `archguard` + server `archguard` = 24-character prefix, leaving room for archguard's
  33-character longest tool name → no warning (T1).
- `plugin.json.version` is the only version agy reports; `package.json.version` is ignored
  (T3d). Keep them in sync for release hygiene, but agy will not catch drift.

### C4. 安装输入：必须是 tarball，不能是含 `node_modules/` 的源码目录

`agy plugin install <dir>` copies the **entire directory verbatim** — including `node_modules/`
and `package.json` — and ignores `package.json.files` (T2). A source-dir install of the
archguard package with a dependency tree was 140 K versus 116 K from the tarball, with
identical plugin readings (T4). The release/install path must therefore install from the
`npm pack` tarball (whose `files` whitelist excludes `node_modules/`), not from a checkout
that has had `npm install` run in it. Validation cannot substitute for this check: it accepts
`node_modules/` silently (T2.2).

### C5. 给下游任务的硬约束

- `gap-agy-plugin-package`: package root layout `plugin.json` + `mcp_config.json` + `skills/`
  (real copies, canonical directory names); `package.json` with `files: ["plugin.json",
  "mcp_config.json", "skills/"]`; `plugin.json.name` short (`archguard`), `version` present;
  `mcp_config.json` strict JSON.
- `gap-agy-release-carriers`: assert `npm pack --dry-run --json` contains the four required
  paths and **no `node_modules/` path**; install verification must be from the tarball
  unpacked dir, read counts from `agy plugin list` (2 skills / 1 MCP server), and must not
  trust an installer summary. Tarball SHA256 for this exact scratch tree was
  `c425593cf12329ffefae2ce3e24d39f377fa39bb4c8a91d03e66fd8e5b912d21` (not a release value —
  the release tarball will differ with real content).

---

## Not evaluated (explicitly open, not failures)

- Whether a **published** tarball (registry metadata, provenance, `npm publish`) installs the
  same way — this spike only packed and installed a local tarball. Assigned to
  `gap-agy-release-carriers`.
- Live MCP server spawn/cwd from the installed plugin — outside this spike's scope and
  covered by `gap-agy-live-probes` / `gap-agy-user-install-verify`.
- Windows / macOS filesystem behaviour — measured only on Linux 6.8.0-124-generic.

---

## Reproduction

```console
$ SCRATCH=$(mktemp -d /tmp/agy-npm-spike-XXXXXX)
$ mkdir -p "$SCRATCH/t1-npm-root/skills"
$ cp -a <repo>/plugin/skills/arch-layer-review "$SCRATCH/t1-npm-root/skills/"
$ cp -a <repo>/plugin/skills/project-semantics-discovery "$SCRATCH/t1-npm-root/skills/"
# write package.json / plugin.json / mcp_config.json as in T1.1, then:
$ agy plugin validate "$SCRATCH/t1-npm-root" --strict
$ HOME="$SCRATCH/home-t1" agy plugin install "$SCRATCH/t1-npm-root"
$ HOME="$SCRATCH/home-t1" agy plugin list
# T2: cp -a t1-npm-root t2-npm-root; copy a real dep into t2-npm-root/node_modules/ms
# T3/T3b/T3c/T3d: toggle plugin.json.name / package.json.name / versions
# T5: cd t2-npm-root && npm pack --json && tar xzf *.tgz -C "$SCRATCH/t5-unpacked"
#     HOME="$SCRATCH/home-t5" agy plugin install "$SCRATCH/t5-unpacked/package"
```

Scoped test for this task (documentation-only change; no test file in `## Touches`):

```console
$ bash scripts/test.sh --for-task gap-agy-npm-package-form-spike
scoped gate: gap-agy-npm-package-form-spike declares no test file in ## Touches — nothing to run (thin)
$ echo $?
0
```
