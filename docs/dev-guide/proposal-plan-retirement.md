# proposal/plan 机制退役说明

> **状态：已退役（2026-11-21）。本文是历史说明，不是工作流。**
> 现行唯一权威是 **quay**：任务在 `tasks/`、配置在 `.quay/config.yml`，入口是
> `/quay:init`、`/quay-file-task`、`quay task …`、`/quay:drivers`。
> `docs/proposals/` 与 `docs/plans/` 只是**冻结的历史产物**，不再新增、不再评审、不再驱动实现。

---

## 1. 机制原貌：proposal → plan → 人工审查循环

退役前，插件通过 `feature-developer` skill（repo 内两份拷贝：
`plugin/skills/feature-developer/` 与 `.agents/skills/feature-developer/`）对外分发一套
两文档生命周期：

```
需求/讨论
  └─▶ /feature-to-backlog <feature>
        ├─ Phase 1  Proposal Draft   → docs/proposals/proposal-<slug>.md
        ├─ Phase 2  Proposal Review  → .agents/review/proposal-round-N.done（最多 8 轮）
        ├─ Phase 3  Plan Draft       → docs/plans/plan-NN-<slug>.md
        └─ Phase 4  Plan Review      → .agents/review/plan-round-N.done（最多 4 轮）
              └─▶ backlog 任务卡片（DoD 命令行挂在卡片上，规格正文留在 docs/ 里）
```

配套的旧 L0 队列由 `/backlog-setup` + `/loop-backlog`（backlog CLI 的 Kanban 列）驱动，
非开发任务走 `/task-to-backlog`（只生成 plan，评审上限 4 轮）。设计要点是：

- **规格是自由文本**：proposal/plan 是给人读的 Markdown，没有机器可判定的验收条件；
- **审查是轮次制的**：每轮把 `.agents/review/*-round-N.done` 标记写进工作区；
- **产物与任务分离**：task 卡片只记录 DoD 命令，plan 文档才是"要做什么"的权威描述。

历史细节见 [backlog-workflow.md](backlog-workflow.md)（已加 legacy 横幅，仅作存档）。

---

## 2. 为什么退役

1. **规格与可 gate 的状态分离。** `quay task check` 只能判定 task 正文里的 AC/DoD；
   proposal/plan 是另一份文档，完成与否无法由机械门判定。设计"做完了没有"退回给人和会话记忆。
2. **产物不进版本库。** 审查轮次标记与 proposal/plan 落在工作区但没有被提交，
   `git log` 里查不到，下一次会话也读不到——等于设计规格活在 task store 之外。
3. **审查循环会空转到上限。** 轮次制没有收敛判据，8 轮 proposal + 3 轮 plan 之后
   仍然只是"标记文件数量增加"，而不是"证据变多"。
4. **本仓库自己已经迁到 quay。** `.quay/config.yml`、`tasks/`、promotion/worker driver
   都是现行事实，但 `CLAUDE.md` 和 `docs/dev-guide/` 仍把旧流程写成当前事实，
   下一次会话会照着旧文档开工——这正是本任务要修的 finding。
5. **决策。** 用户 2026-11-21 选择方案 C：从插件彻底退役 proposal/plan 机制，
   只在文档中保留这段历史说明。代码侧退役（不再分发该 skill、删除 canonical 拷贝）
   由兄弟任务 `gap-retire-feature-developer-skill-from-plugin` 执行；
   本任务只负责把 ArchGuard 自己的文档改成 quay 为准。

---

## 3. falcon 的外部证据

退役决策不是只基于本仓库的推断。同期的另一个项目 **falcon**（session `286920cd`）
实际运行了该 skill，留下了可直接核对的三组证据：

| 证据 | 内容 |
|------|------|
| proposal 产物 | `docs/proposals/proposal-colab-production-gpus.md` |
| plan 产物 | `docs/plans/plan-01-colab-production-gpus.md` |
| 审查轮次标记 | `.agents/review/proposal-round-1..8.done`（**8 轮 proposal**）与 `plan-round-1..3.done`（**3 轮 plan**） |

关键读数：

- 上述 proposal、plan 与全部 review 标记**全部是 untracked** —— `git status` 显示为未跟踪，
  从未进入版本库；
- falcon 的 `tasks/` 当时有 **434 个 task**，其中**没有**任何对应 production-GPU 的任务；
- 结论：一份完整的设计规格（含 11 个"已完成"的审查轮次）活在 **task store 之外**，
  没有可 gate 的 AC/DoD，完成与否无法由 `quay task check` 判定。

8 轮恰好等于当时 proposal 评审的上限——即循环耗尽预算也没有产出可判定的状态，
这正是第 2 节"审查循环空转到上限"的实证。

---

## 4. `docs/proposals/` 与 `docs/plans/` 的现状：冻结

- `docs/proposals/`（17 个受版本控制的 `.md`）与 `docs/plans/`（2 个受版本控制的 `.md`）
  是**冻结的历史产物**：不再新增 proposal/plan，不再跑 review 轮次，也不作为任何实现工作的规格来源。
- **不删除**这些文件：其他文档仍以它们为历史依据引用，例如
  `docs/archive/plans/*.md` 的 `Proposal:` 行、`orchestration/escalations.md`
  以及 `docs/analysis/quay-tasks-reconciliation.md` 的分析记录。
  删除会让这些链接断掉，也会抹掉决策轨迹。
- 更早的批次已经归档在 `docs/archive/proposals/` 与 `docs/archive/plans/`
  （例如 `docs/archive/proposals/proposal-l0-agent-queue.md`、
  `docs/archive/plans/plan-121-122-l0-agent-queue.md`）。
- 引用旧目录的现行文档已改为"历史引用 + 冻结标注"，
  见 [l0-agent-queue.md](l0-agent-queue.md) 顶部的 legacy 横幅与其"相关文件"表。

**规则：** 读到 `docs/proposals/*.md` 或 `docs/plans/*.md` 时，只能把它当作历史背景；
任何"下一步要做什么"都必须落成 `tasks/<id>.md` 里的 quay task，并带可执行的 AC/DoD。

---

## 5. 现行工作流：quay 是唯一权威

```bash
/quay:init                                  # 一次性：写出 .quay/config.yml、tasks/、profiles
/quay-file-task <title hint>                # 把新任务写进 tasks/（proposal/plan/finding 形状）
quay task list                              # 读板子
quay task view <task-id>                    # 读单个任务（Status / AC / DoD / Touches）
quay task edit <task-id> --status Ready     # 批准并入队
/quay:drivers                               # 启动 promotion + worker driver（及 Web UI）
```

- **单一事实源**：task 正文（Status / ## Acceptance Criteria / ## Definition of Done /
  ## Touches）就是规格本身，`quay task check` 是机械门。
- **生命周期**：promotion driver 机械地把 `todo → ready`；worker driver 认领 `ready`，
  在隔离 worktree 内实现，机械 fan-in（merge develop → delta → typecheck → scoped 门 →
  全量 suite → ff）在每条 AC/DoD 都有通过证据后才翻 `done`。
- **复现技巧**：以前写在 proposal 里的背景/方案讨论，现在是 task 的 `## Finding` /
  `## Requested action` 段；以前写在 plan 里的 Phase/DoD，现在是同一份 task 的
  `## Acceptance Criteria` / `## Definition of Done`。不再有第二份文档。

---

## 6. 自检（负对照）

```bash
# 冻结目录仍有历史产物（数量不得因本次退役减少）
git ls-files docs/proposals | wc -l   # 17
git ls-files docs/plans     | wc -l   # 2

# 外部引用仍能解析
test -f docs/archive/proposals/proposal-l0-agent-queue.md
test -f docs/archive/plans/plan-121-122-l0-agent-queue.md

# 旧指令不再出现在 CLAUDE.md 的现行段落
grep -nE '/backlog-setup|/feature-to-backlog|/loop-backlog|doc-path: *docs' CLAUDE.md
# → 无命中（退出码 1）
```

相关文档：[backlog-workflow.md](backlog-workflow.md)（legacy）、
[l0-agent-queue.md](l0-agent-queue.md)（legacy）、仓库根 `CLAUDE.md`（现行 quay 入口）。
