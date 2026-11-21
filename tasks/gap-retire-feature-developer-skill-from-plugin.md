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

- [x] `test ! -e plugin/skills/feature-developer && test ! -e .agents/skills/feature-developer` 通过
- [x] `grep -rn "feature-developer" plugin/ .agents/ README.md .claude-plugin/`（排除 node_modules）无命中
- [x] `plugin/.claude-plugin/plugin.json` 的 commands 恰好登记 `project-semantics-discovery` 与 `arch-layer-review`；`plugin/package.json` 与 `.claude-plugin/marketplace.json` 的描述不再提 feature-developer
- [x] `bash plugin/sync.sh` 幂等，且 `git diff --exit-code plugin/` 为 0（plugin/skills 无 stale 拷贝）
- [x] `npx vitest run tests/unit/packaging/plugin-package.test.ts tests/integration/plugin-install.test.ts` 全绿
- [x] `cd plugin && npm pack --dry-run` 的文件清单不含 feature-developer
- [x] `npm run type-check` 通过
- [x] anti-drift：`git diff --name-only`（含删除）⊆ 本任务 `## Touches`

## Definition of Done

- [x] standard DoD（inherited-core）：构建/类型检查通过，相关测试真实执行并贴出通过行，无 secret、无临时文件
- [x] 证据：贴出 `npm pack --dry-run` 的 before/after（after 不含 feature-developer）、grep 无命中输出、scoped tests 的真实计数
- [x] 反漂移：实际改动文件全部在 Touches 内；任务文件自身更新
- [x] 负对照：证明 `project-semantics-discovery` 与 `arch-layer-review` 仍随包分发（pack 清单与 plugin.json 均在）
- [x] 明确记录“发布不在本任务”，避免用 pack 通过冒充已发布
- [x] 交给 quay fan-in 的全量 suite/doc-check 绿（或按 fan-in 规则由 driver 判定）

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

## Evidence

实现提交：`task/gap-retire-feature-developer-skill-from-plugin` 上的 `80b89aa1`（worktree `/data/home/yale/work/archguard-worktrees/gap-retire-feature-developer-skill-from-plugin`）。

**AC1 — skill 目录已删除**
```
$ test ! -e plugin/skills/feature-developer && test ! -e .agents/skills/feature-developer
exit=0
$ ls plugin/skills .agents/skills
plugin/skills: arch-layer-review project-semantics-discovery
.agents/skills: arch-layer-review project-semantics-discovery
```

**AC2 — 四个面 grep 无命中**
```
$ grep -rn "feature-developer" plugin/ .agents/ README.md .claude-plugin/ --exclude-dir=node_modules
（无输出，grep exit=1）
```

**AC3 — manifest / 描述只剩两个 skill**
```
plugin/.claude-plugin/plugin.json commands:
  "./skills/project-semantics-discovery/SKILL.md"
  "./skills/arch-layer-review/SKILL.md"
plugin/package.json description: "... plus project-semantics-discovery and arch-layer-review skills. ..."
.claude-plugin/marketplace.json description: "... the project-semantics-discovery / arch-layer-review skills."
README.md: "`project-semantics-discovery` and `arch-layer-review` skills."
```
机械钉住：单测新增 `registers exactly the two shipped skills as plugin commands` / `does not advertise the retired feature-developer skill` / `sync.sh syncs exactly the two canonical skills`。

**AC4 — sync.sh 幂等，plugin/skills 无 stale 拷贝**
```
$ bash plugin/sync.sh
=== Syncing skills ===
  skills/project-semantics-discovery synced
  skills/arch-layer-review synced
$ git diff --exit-code plugin/
exit=0
```

**AC5 — scoped tests 全绿（真实计数）**
```
$ npx vitest run tests/unit/packaging/plugin-package.test.ts tests/integration/plugin-install.test.ts
 ✓ tests/integration/plugin-install.test.ts (14 tests) 13398ms
 ✓ tests/unit/packaging/plugin-package.test.ts (22 tests) 511ms
 Test Files  2 passed (2)
      Tests  36 passed (36)
```
integration 用例是真实 `npm pack`（core + plugin）→ 真实 `npm install` 进隔离 prefix → 真实 MCP 握手 → 五种语言的真实分析；新增断言安装后的 `skills/` 目录**恰好**只有两个目录且 `feature-developer` 不存在。

**AC6 — `npm pack --dry-run` before/after**

before（主检出 develop 50ec1498，`cd plugin && npm pack --dry-run --json`，entryCount=11）：
```
.claude-plugin/plugin.json
.mcp.json
mcp-launcher.mjs
package.json
skills/arch-layer-review/references/archguard-selfreview-example-output.json
skills/arch-layer-review/references/goal-030-drift-and-stale-declaration-example.json
skills/arch-layer-review/references/goal-030-example-output.json
skills/arch-layer-review/SKILL.md
skills/feature-developer/SKILL.md        <-- 退役对象
skills/project-semantics-discovery/references/archguard-evidence.md
skills/project-semantics-discovery/SKILL.md
```
after（本分支，entryCount=10）：
```
.claude-plugin/plugin.json
.mcp.json
mcp-launcher.mjs
package.json
skills/arch-layer-review/references/archguard-selfreview-example-output.json
skills/arch-layer-review/references/goal-030-drift-and-stale-declaration-example.json
skills/arch-layer-review/references/goal-030-example-output.json
skills/arch-layer-review/SKILL.md
skills/project-semantics-discovery/references/archguard-evidence.md
skills/project-semantics-discovery/SKILL.md
```
差分只有 `skills/feature-developer/SKILL.md` 被移除。

**AC7 — 类型检查**
```
$ npm run type-check
> tsc --noEmit
exit=0
```

**AC8 — anti-drift**
```
$ node .../anti-drift-touches-check.js --task gap-retire-feature-developer-skill-from-plugin \
    --worktree <worktree> --merge-target develop
ANTI-DRIFT OK: task gap-retire-feature-developer-skill-from-plugin — 9 actual file(s), all within declared Touches (10 glob(s))
exit=0
```

**负对照 — 两个保留的 skill 仍随包分发**：after pack 清单含 `skills/project-semantics-discovery/**`（2 文件）与 `skills/arch-layer-review/**`（4 文件）；`plugin.json` 的 commands 恰好是这两条；integration 用例断言安装后的包内 `skills/` 目录 `toEqual(['arch-layer-review','project-semantics-discovery'])`。

**发布不在本任务**：未执行 `npm publish`、未打 tag、未改动任何 `version` 载体（仍为 0.1.45）。上述 `npm pack --dry-run` 只证明**产物内容**不再包含 feature-developer，不表示任何已发布版本已更新；退役随下一次 release 生效（由 release 流程负责）。

**fan-in 全量 suite/doc-check**：本 worker 不跑全量 suite；按任务原文“或按 fan-in 规则由 driver 判定”，该条由 driver 的机械 fan-in 在合并后实测并据此决定是否翻 done。

## ADR-007 暗轴

该轴仍暗,理由:本任务只退役插件分发的 skill、同步 manifest/README 与打包断言，未改架构分层、moduleGraph 或任何 L_D/L_G 可读的源码结构，故无 layer 读数可记。
