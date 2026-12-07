---
id: gap-agy-npm-package-form-spike
title: agy npm 形态包根测量：package.json / node_modules / tarball 对 validate 与 install
  的影响（T1–T5）
status: ready
labels:
  - gap
  - agy
  - spike
  - release
  - docs
parent: null
children: []
extra:
  schema: execution
---
## Proposal

用户已决定 archguard 的 agy 交付走**新增 npm 包**。这与 quay 的 agy 包形态不同：quay 的 `plugin/agy/` 只有 `plugin.json` + `mcp_config.json` + `skills/`，**没有 npm `package.json`、没有 node_modules**；peer 确认这种「npm 形态包根」在 quay 是零实测。因此需要一次独立的只读测量，回答 npm 包根对 `agy plugin validate --strict` / `agy plugin install` 的影响。

测量矩阵（每条记录 agy 自己的输出、退出码与完整 warning，不记录脚本意图）：

- **T1**：scratch 包根同时含 `package.json` + `plugin.json` + `mcp_config.json` + `skills/`（两个 canonical 副本）。跑 `agy plugin validate --strict`，记录 exit code 与全部 warning；再在临时 HOME 里 `agy plugin install`，用 `agy plugin list` 读 skills/MCP 计数。
- **T2**：在 T1 基础上加一个真实 `node_modules/`（放一个小依赖）。记录 install 是复制、忽略还是报错；安装耗时与安装后目录体积；`agy plugin list` 是否仍正常。
- **T3**：`package.json` 的 `name` 与 `plugin.json` 的 `name` 不一致时 validate 的反应。
- **T4**：`agy plugin install` 面对「npm tarball 解包目录」与「源码目录」的行为是否一致。
- **T5**：`package.json` 的 `files` / `.npmignore` 是否把 `plugin.json`、`mcp_config.json`、`skills/` 带进 tarball；`npm pack` 产物的文件清单与 SHA256；从 tarball 解包目录安装后，`agy plugin list` 的 skills/MCP 计数。

只读边界：不写真实 `~/.gemini`、不注册真实 user-level MCP。所有 install 都在 `HOME=<tmp>` 的临时 HOME 里执行；真实宿主文件前后 SHA256/树必须一致。agy 缺失或未登录的项记 not-evaluated。

<!-- dedup-ref -->
`gap-agy-readonly-measurement-spike` 测的是 agy 自身的插件/技能/MCP 机制（quay 同形态包根）；本任务只测 npm 形态包根与 tarball 安装。两者并行，`gap-agy-plugin-package` 必须同时消费两份结论。

## AC

- [x] `docs/dev-guide/agy-npm-package-form-spike.md` 存在，记录 agy 版本、T1–T5 的完整命令、退出码、原始 warning 与临时 HOME 路径
- [x] T1：含 `package.json` 的包根跑 `agy plugin validate --strict`，记录 exit code 与全部 warning 文本；临时 HOME 安装后 `agy plugin list` 能读到 2 skills + 1 MCP server（或记录具体的失败读数）
- [x] T2：加入 `node_modules/` 后重复 T1，记录 install 对 node_modules 的处理（复制/忽略/报错）、耗时、安装后体积与 `agy plugin list` 计数
- [x] T3：`package.json.name` 与 `plugin.json.name` 不一致时，记录 validate 的 exit code 与 warning；若触发 warning，写明是「未知字段」还是「名称冲突」
- [x] T4：同一包分别从源码目录与 `npm pack` 解包目录安装，记录两次 `agy plugin list` 的 skills/MCP 计数与 install 退出码是否一致
- [x] T5：`npm pack --json` 的文件清单包含 `plugin.json`、`mcp_config.json`、`skills/arch-layer-review/SKILL.md`、`skills/project-semantics-discovery/SKILL.md`；从该 tarball 解包目录在临时 HOME 安装后 `agy plugin list` 为 2 skills + 1 MCP server；记录 tarball SHA256
- [x] 只读证明：测量前后真实 `~/.gemini/config/mcp_config.json` 与 `~/.gemini/config/plugins` 的 SHA256/树完全一致；所有 install 的 HOME 都是临时目录
- [x] 文档含 `## 结论`：npm 包根是否可行、`package.json.files` 必须包含哪些路径、`package.json.name` 与 `plugin.json.name` 是否必须一致；`gap-agy-plugin-package` 与 `gap-agy-release-carriers` 以该节为准
- [x] `bash scripts/test.sh --for-task gap-agy-npm-package-form-spike` 通过（本任务无代码改动）

## DoD

必须在本机真实 agy 上跑完 T1–T5，并给出：validate 的 exit code 与 warning 原文、install 对 node_modules 的处理、tarball 文件清单与 SHA256、tarball 安装后 `agy plugin list` 的 skills/MCP 计数。若 agy 缺失、未登录或某一步读不到，记录 not-evaluated 并保留原始 stderr，不能用 quay 的读数代替。真实宿主在测量前后必须逐字节不变。

## ADR-007 dark axis

该轴仍暗,理由:本任务只产出只读测量与结论文档，无代码/架构改动，L_D/L_G 无可测读数（全部 install 在临时 HOME 与 /tmp scratch 中执行）。

## Touches

- tasks/gap-agy-npm-package-form-spike.md
- docs/dev-guide/agy-npm-package-form-spike.md (new)
