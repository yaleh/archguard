---
id: gap-archguard-docs-proposal-plan-retirement
title: ArchGuard 文档切到 quay：退役 proposal/plan 现行描述并留下历史说明
status: ready
labels:
  - gap
  - docs
parent: null
children: []
extra:
  schema: execution
---
## Finding

ArchGuard 已经实际运行在 quay 上（`.quay/config.yml`、`tasks/`、promotion/worker driver），但仓库里的工作流文档仍把旧的 backlog + proposal/plan 流程写成当前事实：

- `CLAUDE.md` 的 “Autonomous Task Queue” 仍列 `/backlog-setup`、`/feature-to-backlog`、`/loop-backlog`，并保留 `doc-path: docs`（proposal/plan 根）；
- `docs/dev-guide/backlog-workflow.md` 仍以 `docs/proposals/proposal-<slug>.md` + `docs/plans/plan-NN-<slug>.md` 为标准产物；
- `docs/dev-guide/l0-agent-queue.md` 仍引用 `docs/proposals/proposal-l0-agent-queue.md` 作为设计依据。

用户在 2026-11-21 明确选择方案 C：从插件彻底退役 proposal/plan 机制，只在文档中说明这段历史。代码侧退役由兄弟任务 `gap-retire-feature-developer-skill-from-plugin` 执行；本任务只负责把 archguard 自己的文档改成 quay 为准，并留下历史说明，避免下一次会话再按旧文档开工。

## Requested action

把 `CLAUDE.md` 的 “Autonomous Task Queue” 改写成 quay 工作流（`/quay:init`、`quay task`、`/quay:file-task`、`/quay:drivers`/drivers、`tasks/` 与 `.quay/config.yml`），删除 `/feature-to-backlog`、`/backlog-setup`、`/loop-backlog` 等旧指令和 `doc-path: docs` 配置；在 `docs/dev-guide/backlog-workflow.md` 顶部加 legacy 横幅并指向 quay 与退役说明；更新 `docs/dev-guide/l0-agent-queue.md` 中把 proposals 当现行设计的句子；新增 `docs/dev-guide/proposal-plan-retirement.md`，说明 proposal/plan 机制曾经是什么、为什么退役、falcon 的外部证据，以及 `docs/proposals/`、`docs/plans/` 现在只是冻结的历史产物、不是工作流。不要删除历史 proposal/plan 文件（其他文档仍引用它们），也不要改插件代码。

## Acceptance Criteria

- [ ] `CLAUDE.md` 不再把 `/backlog-setup`、`/feature-to-backlog`、`/loop-backlog` 或 `doc-path: docs` 写成现行指令；同时包含 quay 的现行入口（`/quay:init`、`quay task`、`/quay:file-task`、drivers 或等价命令）与 `.quay/config.yml` / `tasks/` 的说明
- [ ] `docs/dev-guide/proposal-plan-retirement.md` 存在，且写明：机制原貌、退役原因、falcon 证据（8 轮 proposal + 3 轮 plan、产物 untracked、无对应 quay task）、`docs/proposals/` 与 `docs/plans/` 的冻结状态
- [ ] `docs/dev-guide/backlog-workflow.md` 顶部有 legacy 横幅，指向 quay 工作流与 `proposal-plan-retirement.md`
- [ ] `docs/dev-guide/l0-agent-queue.md` 不再把 `docs/proposals/proposal-l0-agent-queue.md` 当作现行设计依据（可改为历史引用并标注冻结）
- [ ] 历史 `docs/proposals/*.md` 与 `docs/plans/*.md` 未被删除，引用它们的外部文档链接仍可解析
- [ ] `git diff --name-only` ⊆ 本任务 `## Touches`；无代码/测试/插件改动

## Definition of Done

- [ ] standard DoD（inherited-core）：无 secret、无临时文件；文档改动真实落地
- [ ] 证据：贴出 `grep` 结果，证明旧指令已从现行段落移除；贴出新退役说明的关键段落
- [ ] 反漂移：实际改动文件全部在 Touches 内；任务文件自身更新
- [ ] 负对照：`docs/proposals/` 与 `docs/plans/` 的文件数未减少；外部引用路径仍存在
- [ ] 明确 quay 是唯一现行权威，proposal/plan 只作为冻结历史被引用
- [ ] 交给 quay fan-in 的全量 suite/doc-check 绿（doc-check 若因文档链接失败需修到绿）

## Touches

- tasks/gap-archguard-docs-proposal-plan-retirement.md
- CLAUDE.md
- docs/dev-guide/backlog-workflow.md
- docs/dev-guide/l0-agent-queue.md
- docs/dev-guide/proposal-plan-retirement.md
