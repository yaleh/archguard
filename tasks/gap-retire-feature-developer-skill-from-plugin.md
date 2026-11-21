---
id: gap-retire-feature-developer-skill-from-plugin
title: 插件彻底退役 feature-developer（proposal/plan）技能：不再分发、删除 canonical 拷贝、同步测试与描述
status: ready
labels:
  - gap
  - plugin
  - release
parent: null
children: []
extra:
  schema: execution
---
## Finding

**背景**：ArchGuard 自身已转为 quay 驱动（`.quay/config.yml` + `tasks/`），proposal/plan 不再是本项目的工作流；但插件仍通过 `feature-developer` skill 对外分发一套 `docs/proposals/` → `docs/plans/` → review marker 的生命周期。

**外部证据（falcon，session 286920cd）**：`archguard:feature-developer` 在 falcon 产生 `docs/proposals/proposal-colab-production-gpus.md`、`docs/plans/plan-01-colab-production-gpus.md`、`.agents/review/proposal-round-1..8.done` 与 `plan-round-1..3.done`；三者全部 untracked，而 falcon 的 `tasks/` 有 434 个 task、没有对应的 production-gpu 任务。结果是设计规格活在 task store 之外，没有可 gate 的 AC/DoD，完成与否无法由 `quay task check` 判定。

**决策**：按用户 2026-11-21 的选择（方案 C），从插件彻底退役 proposal/plan 机制：不再分发 `feature-developer`，并删除 canonical 拷贝。架构分析能力保留在 `project-semantics-discovery`、`arch-layer-review` 和 archguard MCP 查询工具中；历史说明由兄弟任务 `gap-archguard-docs-proposal-plan-retirement` 落到 docs，本任务不写叙述性文档。

**范围边界**：`npm publish` / `git tag` 不在本任务。本任务只保证 repo 与 npm 包内容不再含该 skill；下一次 release 自然把退役带到已安装的插件。

## Requested action

删除 `plugin/skills/feature-developer/` 与 `.agents/skills/feature-developer/`；从 `plugin/.claude-plugin/plugin.json` 的 commands 移除该条目；同步 `plugin/package.json`、`.claude-plugin/marketplace.json`、`README.md` 的描述为两个 skill；把 `plugin/sync.sh` 的同步清单改为 `project-semantics-discovery` 与 `arch-layer-review`；更新 `tests/unit/packaging/plugin-package.test.ts` 与 `tests/integration/plugin-install.test.ts`，断言只打包两个 skill 且 feature-developer 不存在。不要顺手改 `project-semantics-discovery` / `arch-layer-review` 的内容。

## Acceptance Criteria

- [ ] `test ! -e plugin/skills/feature-developer && test ! -e .agents/skills/feature-developer` 通过
- [ ] `grep -rn "feature-developer" plugin/ .agents/ README.md .claude-plugin/`（排除 node_modules）无命中
- [ ] `plugin/.claude-plugin/plugin.json` 的 commands 恰好登记 `project-semantics-discovery` 与 `arch-layer-review`；`plugin/package.json` 与 `.claude-plugin/marketplace.json` 的描述不再提 feature-developer
- [ ] `bash plugin/sync.sh` 幂等，且 `git diff --exit-code plugin/` 为 0（plugin/skills 无 stale 拷贝）
- [ ] `npx vitest run tests/unit/packaging/plugin-package.test.ts tests/integration/plugin-install.test.ts` 全绿
- [ ] `cd plugin && npm pack --dry-run` 的文件清单不含 feature-developer
- [ ] `npm run type-check` 通过
- [ ] anti-drift：`git diff --name-only`（含删除）⊆ 本任务 `## Touches`

## Definition of Done

- [ ] standard DoD（inherited-core）：构建/类型检查通过，相关测试真实执行并贴出通过行，无 secret、无临时文件
- [ ] 证据：贴出 `npm pack --dry-run` 的 before/after（after 不含 feature-developer）、grep 无命中输出、scoped tests 的真实计数
- [ ] 反漂移：实际改动文件全部在 Touches 内；任务文件自身更新
- [ ] 负对照：证明 `project-semantics-discovery` 与 `arch-layer-review` 仍随包分发（pack 清单与 plugin.json 均在）
- [ ] 明确记录“发布不在本任务”，避免用 pack 通过冒充已发布
- [ ] 交给 quay fan-in 的全量 suite/doc-check 绿（或按 fan-in 规则由 driver 判定）

## Touches

- tasks/gap-retire-feature-developer-skill-from-plugin.md
- plugin/.claude-plugin/plugin.json
- plugin/package.json
- plugin/sync.sh
- plugin/skills/feature-developer/SKILL.md
- .agents/skills/feature-developer/SKILL.md
- .claude-plugin/marketplace.json
- README.md
- tests/unit/packaging/plugin-package.test.ts
- tests/integration/plugin-install.test.ts
