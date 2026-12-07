---
id: gap-agy-npm-form-proof-completion
title: agy npm 形态测量的证据补全：XDG 隔离 + 隔离 HOME 负控制 + 只读哈希 + T2 体积/耗时 + T5 agy 原文计数
status: ready
labels:
  - gap
  - agy
  - spike
  - evidence
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-npm-package-form-spike
---
## Proposal

`gap-agy-npm-package-form-spike` 的 done 门不会因为「XDG 隔离、隔离 HOME 负控制、只读证明、T2 体积/耗时、T5 原文计数」缺失而变红。本任务是**硬依赖**：消费该 spike 的 `docs/dev-guide/agy-npm-package-form-spike.md`，逐项核对证据；缺什么就在本任务内补测并追加，保证这些读数是有人欠着、可机械判的，而不是一句「下游会补」。

核对清单（每项都要有原始命令、原始输出与读数）：

1. **隔离环境**：所有 install/查询均在 `HOME=<tmp>` + `XDG_CONFIG_HOME=<tmp>/config` + `XDG_DATA_HOME=<tmp>/data` 下执行；记录三者的实际路径。
2. **负控制**：临时 HOME 下 `agy plugin list` 中 quay 插件计数为 0，真实 HOME 下非 0；两次原始输出都要贴出，证明 agy 确实看见了隔离 HOME。
3. **只读证明**：真实 `~/.gemini` 在测量前后各取一次 `find ~/.gemini -printf '%T@ %s %p\n' | sort | sha256sum` 与 `sha256sum ~/.gemini/config/mcp_config.json`，两组必须完全相同。
4. **T2 读数**：`node_modules` 是复制/忽略/报错，安装后 `du -sh` 体积、`agy plugin list` 启动耗时。
5. **T5 读数**：tarball SHA256、`npm pack` 文件清单、tarball 安装后 `agy plugin list` 原文中的 skills 数与 MCP server 数（两个量分开取）。

补测边界与 spike 相同：不写真实 `~/.gemini`、不注册真实 user-level MCP；所有 install 走临时 HOME/XDG。若某项无法取得（agy 缺失、未登录），记 not-evaluated 并保留原始 stderr，**不得**用「下游会用」把缺口抹平。

<!-- dedup-ref -->
`gap-agy-npm-package-form-spike` 负责首次测量；本任务只做证据完整性核对与缺口补测。`gap-agy-plugin-package` 依赖本任务，因此在其 done 之前不会落地包结构结论。

## AC

- [x] `docs/dev-guide/agy-npm-package-form-spike.md` 新增 `## 证据补全` 节，逐项标记 present / missing / not-evaluated，并附每项的原始命令与输出
- [x] 隔离环境：文档记录 `HOME`、`XDG_CONFIG_HOME`、`XDG_DATA_HOME` 三者都指向临时目录的实际值；负控制两次 `agy plugin list` 原文可见（临时=0，真实非 0）
- [x] 只读证明：真实 `~/.gemini` 的前后 `find … | sort | sha256sum` 与 `mcp_config.json` SHA256 两组读数完全一致
- [x] T2：文档含 node_modules 处理结论、安装后 `du -sh` 体积、`agy plugin list` 启动耗时；若 spike 原文缺失，本任务补测并贴出读数
- [x] T5：文档含 tarball SHA256、`npm pack` 文件清单、tarball 安装后 `agy plugin list` 原文的 skills 数与 MCP server 数（2 / 1，分开取），且明确计数来自 agy 而非脚本 summary
- [x] 任一必需读数确实不可得 ⇒ 该行写 not-evaluated 并保留原始 stderr；本任务不得把这些缺口记成通过，也不得据此关闭包结构结论
- [x] `bash scripts/test.sh --for-task gap-agy-npm-form-proof-completion` 通过（本任务只改文档与证据）

## DoD

打开 `docs/dev-guide/agy-npm-package-form-spike.md` 的 `## 证据补全`，五项逐项能读到原始命令与读数：隔离三环境变量、负控制两次原文、前后两组哈希、T2 体积/耗时、T5 原文 2 skills / 1 MCP。若某行是补测出来的，要能看到补测前后的文档差异与原始输出；若某行 not-evaluated，要能看到原始 stderr。不能只写「已确认」。

## ADR-007 dark axis

该轴仍暗,理由:本任务只新增证据补全文档（原始命令与读数），无 src/ 代码或架构改动，L_D/L_G 无可测增量。

## Touches

- tasks/gap-agy-npm-form-proof-completion.md
- docs/dev-guide/agy-npm-package-form-spike.md
