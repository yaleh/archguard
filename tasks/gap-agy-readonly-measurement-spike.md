---
id: gap-agy-readonly-measurement-spike
title: agy 1.5.25 只读测量 spike：strict validate / skill body 上限 / MCP 配置位置，并产出包结构决定
status: ready
labels:
  - gap
  - agy
  - spike
  - docs
parent: null
children: []
extra:
  schema: execution
---
## Proposal

决定：先做一次**只读测量**，用本机已安装的 agy（当前 1.5.25）实测其插件 / 技能 / MCP 行为，再据此决定 archguard agy 包的结构。quay 的读数是 1.5.22/1.5.25 上得到的，但 archguard 不能把别人的读数当自己的证据。

要回答的问题：

1. `agy plugin validate --strict` 是否接受 canonical 目录名（目录名 == SKILL.md 的 `name:`）？对 versionless `plugin.json` 是否红？
2. agy 1.5.25 的 skill body 读取上限是否仍是 24000 B？archguard 两个 skill（arch-layer-review 19302 B、project-semantics-discovery 3127 B）是否触发截断或警告？
3. agy 1.5.25 是否仍没有 project-scoped MCP 配置（`.mcp.json` / `.agents/mcp_config.json` 被忽略）？user-level 配置文件的真实路径是什么？
4. 包结构决定：`plugin/agy/` 下 skills 用 symlink 还是生成副本？`mcp_config.json` 用哪种形态？`plugin.json` 需要哪些字段？

**只读边界**：不执行 `agy plugin install`，不执行 `agy mcp add`，不写 `~/.gemini`。所有 scratch 包建在 /tmp 独立目录；需要 HOME 隔离时用临时 HOME。观察不到的项目一律记 not-evaluated，不猜。

<!-- dedup-ref -->
本任务只产出测量与结构决定，不创建 `plugin/agy/` 包、不写安装器。包、安装器、探针、发布分别由后续任务实现；它们都消费本任务的 `## 包结构决定`。

## AC

- [x] `docs/dev-guide/agy-host-support-spike.md` 存在，记录 `agy --version` 的原始输出（本机应为 1.5.25）与 `agy plugin validate --strict` 的实测命令、退出码与全部 warning/error
- [x] 在 /tmp scratch 目录构造含两个 skill 的候选包（skill 从 `plugin/skills/` 复制，目录名与 `name:` 一致），对其运行 `agy plugin validate --strict` 并记录退出码；同时记录两个 SKILL.md 的字节数与 agy 的 body 上限结论（截断/警告有无）
- [x] 在一个临时项目里放 `.mcp.json` 与 `.agents/mcp_config.json`，从该项目 cwd 运行 `agy mcp list`，记录这些 project-scoped 文件是否被读取；记录 user-level 配置文件路径与当前已注册 server（archguard 应不在其中）
- [x] 只读证明：文档含 `## 只读证明`，给出测量前后 `sha256sum ~/.gemini/config/mcp_config.json` 与 `find ~/.gemini/config/plugins -maxdepth 3` 的两组读数，必须完全一致；并明确本任务未执行 `agy plugin install` / `agy mcp add`
- [x] 文档含 `## 包结构决定`，逐项写明：包根路径、skills 的表示方式（symlink/生成副本）、mcp_config 形态、plugin.json 必需字段，以及支撑每项决定的实测读数；后续包任务以该节为准
- [x] `bash scripts/test.sh --for-task gap-agy-readonly-measurement-spike` 通过（本任务无代码改动；scoped 选择为空时按项目现有 fail-closed 行为处理）

## DoD

读数必须来自本机真实 agy 进程，并带版本号：`agy --version`、strict validate 的退出码与原始 warning、body 上限结论、MCP 配置是否被读取。若 agy 缺失、未登录或某一步读不到，就把该项记为 not-evaluated 并保留原始 stderr——不能把 not-evaluated 写成通过，也不能用 quay 的旧读数填充。只读证明要与测量前快照逐字节一致。

## ADR-007 dark axis

该轴仍暗,理由:本任务只产出只读测量与结构决定文档，无代码或架构改动，L_D/L_G 无可测读数。

## Touches

- tasks/gap-agy-readonly-measurement-spike.md
- docs/dev-guide/agy-host-support-spike.md (new)

## Blocker

**2026-12-07T17:34:31.847Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：a17f5c90-5d99-4359-9820-e462c3e8adfd
