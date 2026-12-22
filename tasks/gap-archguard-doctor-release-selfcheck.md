---
id: gap-archguard-doctor-release-selfcheck
title: archguard doctor --json：版本 + 构建 + 关键符号存在性，并接入 release 前置自检
status: ready
labels:
  - gap
  - cli
  - release
  - docs
parent: null
children: []
extra:
  schema: execution
---
## Proposal

「已发布 ≠ 已修好」的核对目前靠人工：0.1.45 的 `dist/` 里 `resolveScopeWithManifest` / `scopeInfo` / `generatedAt` 都在，但文档宣布的 `staleScope` 字段从未存在过。需要一条命令把「版本 + 构建 + 关键符号存在性」变成可执行的发布前置。

方案：

- 新增顶层子命令 `archguard doctor --json`（`src/cli/commands/doctor.ts`，在 `src/cli/index.ts` 注册）：
  - `version`：读 `package.json` 的 version；
  - `build`：`{ commit: string | null, source: 'env' | 'not-checked', distMtime }`，commit 取 `ARCHGUARD_BUILD_COMMIT`，未设置时显式 `not-checked` 并给原因，绝不猜；
  - `symbols`：对一份声明式关键符号清单（至少 `StalenessStatus`、`StalenessInfo`、`computeStaleness`、`resolveScope`）在类型声明文件（`dist/index.d.ts` 与 `dist/cli/query/engine-loader.d.ts`）和运行时模块（`dist/cli/query/engine-loader.js`）中做存在性检查，每项输出 `{ name, present, where[] }`；
  - 退出码：全部存在 ⇒ 0；任一 required 缺失 ⇒ 1 并输出 `doctor=missing-symbols`；
  - `--dist <dir>` 覆盖 dist 路径（供测试与发布前检查任意构建产物）。
- 接入发布前置：`.github/workflows/release.yml` 的 verify job 在 Build 之后运行 `node dist/cli/index.js doctor --json`，缺符号即让发布 job 红。
- 关键符号清单的维护成本：清单写在 doctor 模块的常量里，并加一条测试断言清单里每个名字都能在 `src/cli/query/engine-loader.ts` 找到具名导出/声明，避免清单自己漂移。

<!-- dedup-ref -->
`gap-release-workflow-advance-master-ff-only`（done）建的是 release workflow 与 master ff 判据；`gap-aux-artifacts-staleness-signal`（done）是产物过期信号。本任务是发布件符号自检，机制不同。

## AC

- [x] `src/cli/index.ts` 注册 `doctor` 子命令；`npm run build` 后 `node dist/cli/index.js doctor --json` exit 0，stdout 是可解析 JSON，含 `version`、`build`、`symbols` 三个键
- [x] `tests/unit/cli/commands/doctor.test.ts` 新增用例：用临时 dist 夹具（含全部关键符号）⇒ exit 0；删掉 `StalenessStatus` 一处声明后 ⇒ exit 1、JSON `symbols` 中该项 `present:false`、输出含 `doctor=missing-symbols`
- [x] 同一测试文件断言关键符号清单里的每个名字都能在 `src/cli/query/engine-loader.ts` 找到具名导出/声明，防止清单宣布不存在或已删除的符号
- [x] `.github/workflows/release.yml` 的 verify job 在 Build 之后包含 `node dist/cli/index.js doctor --json`；`tests/unit/scripts/release-workflow.test.ts` 用 js-yaml 解析并断言该步骤存在
- [x] `docs/user-guide/cli-usage.md` 记录 `doctor --json` 的输出字段与退出码；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-archguard-doctor-release-selfcheck` 通过

## DoD

不是「命令能打印」就算完成。要在真实构建上运行 `node dist/cli/index.js doctor --json`：输出里 version 与 package.json 一致、build.commit 在未设置 env 时显式为 not-checked、symbols 每一项 present 与 `dist/` 实际内容一致；再把 dist 指向一个删掉 `StalenessStatus` 的副本，命令必须 exit 1 并输出 `doctor=missing-symbols`。同时 release.yml 的 verify 步骤能被 js-yaml 解析并读到该命令，证明它真的在发布前执行。

## ADR-007 dark axis

该轴仍暗,理由:本任务新增 doctor 子命令与发布前置检查，未改动依赖图，未产出 L_D/L_G 读数

## Touches

- tasks/gap-archguard-doctor-release-selfcheck.md
- src/cli/index.ts
- src/cli/commands/doctor.ts (new)
- tests/unit/cli/commands/doctor.test.ts (new)
- tests/unit/scripts/release-workflow.test.ts
- .github/workflows/release.yml
- docs/user-guide/cli-usage.md

## Evidence

2026-12-22 续做轮（复用 worktree，未重做既有 4 个 commit；merge develop 一次，解决 2 处内容冲突为语义并集）：

- AC1 — merge 后重新 `npm run build`（含 postbuild check:runtime-deps OK），在 worktree 真实 `dist/` 上跑 `node dist/cli/index.js doctor --json`：exit 0，stdout 为可解析 JSON，含 `version`/`build`/`symbols`；`version=0.1.45` 与 `package.json` 一致，`build.commit=null`、`source=not-checked` + reason，4 个符号 present=true 且 `where` 与实际 dist 文件一致。
- AC2 — `npx vitest run tests/unit/cli/commands/doctor.test.ts tests/unit/scripts/release-workflow.test.ts`：2 files / 21 tests 全绿（5.73s）。负臂在 merge 后真实 dist 副本上复核：删除 `cli/query/engine-loader.d.ts` 的 `export type StalenessStatus` 行后 `doctor --dist <copy> --json` exit 1，`status=doctor=missing-symbols`，该项 `present:false, where:[]`，stderr 输出 `doctor=missing-symbols`（`StalenessInfo` 里的 `status: StalenessStatus` 提及不算存在）。
- AC3 — `doctor.test.ts` 的清单/声明同步用例通过：4 个名字均在 `src/cli/query/engine-loader.ts` 找到具名导出/声明。
- AC4 — `release.yml` verify job `Build` 之后含 `- name: Verify built dist (doctor)` / `run: node dist/cli/index.js doctor --json`；`release-workflow.test.ts` 16 tests 绿（含 js-yaml 解析断言 doctor 步骤在 `npm run build` 之后），与 develop 侧新增的 publish.yml / verify-release-install 用例共存。
- AC5 — `docs/user-guide/cli-usage.md` 记录 doctor 输出字段与退出码（与 develop 新增 host-doctor 节做并集，目录两项都保留）；`npm run type-check` exit 0；`bash scripts/test.sh --for-task gap-archguard-doctor-release-selfcheck` 2 files / 21 tests 通过（2.89s）。
- DoD — 正向真实 dist + 负向删符号副本均按上文复现（exit 0 / exit 1 + `doctor=missing-symbols`）。
- 合并与前置检查：`git merge develop` 冲突仅 `docs/user-guide/cli-usage.md`（TOC + doctor/host-doctor 两节）与 `tests/unit/scripts/release-workflow.test.ts`（doctor describe 与 develop 的 publish/verify-install describe），均按语义并集解决，`git commit --no-edit` 完成 merge。anti-drift Touches 检查 OK（6 实际文件全在 7 个 glob 内）。
- registry-bare-filename-scan `--check` 在本 worktree 与 develop 主检出返回完全相同的 exit 1（`known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`）；`plugin/scripts/quay-deliver.ts` 在 develop/master/HEAD 均不存在，属基线态而非本任务 delta 的 bare-pin，故不在本任务内改。
- 上一轮 suite red 判读（沿用）：`singleFork` 全量套件只完成 392 个测试文件中的 1 个（typescript-parser，105s）后以 `Errors 1 error` 结束，日志无任何 failing line；宿主 load average ≈20–40。本轮 merge develop 已带入 `scripts/test.sh` 的 TMPDIR 兄弟目录修复，delta 两个测试文件单跑全绿，按 [[parser-pool-suite-flake-under-load]] 不重实现、不改断言、不扩 Touches。

2026-12-08 续做轮（复用 worktree，未重做既有 2 个 commit）：

- AC1 — 在 worktree 的真实 `dist/` 上运行 `node dist/cli/index.js doctor --json`：exit 0，stdout 为可解析 JSON，含 `version` / `build` / `symbols` 三个键；`version=0.1.45` 与 `package.json` 一致。
- AC2 — `bash scripts/test.sh tests/unit/cli/commands/doctor.test.ts tests/unit/scripts/release-workflow.test.ts`：2 files / 18 tests 全绿（3.04s）。负臂在真实 dist 副本上复核：删掉 `engine-loader.d.ts` 的 `export type StalenessStatus` 行后 `doctor --dist <copy>` exit 1，`status=doctor=missing-symbols`，该项 `present:false, where:[]`，stderr 输出 `doctor=missing-symbols`（名字仍被 `StalenessInfo` 引用，子串搜索会漏）。
- AC3 — `declarationPattern` 在 `src/cli/query/engine-loader.ts` 上逐一命中：`export type StalenessStatus` / `export interface StalenessInfo` / `export function computeStaleness` / `export async function resolveScope`。
- AC4 — `release-workflow.test.ts` 13 tests 绿；js-yaml 解析 release.yml 断言 verify job 中 doctor 步骤位于 `npm run build` 之后。
- AC5 — `docs/user-guide/cli-usage.md` 已记录输出字段与退出码；fan-in typecheck exit 0（3.5s）；`--for-task` 作用域运行即上面两个测试文件，通过。
- DoD 负臂 — 真实 dist 副本删声明 ⇒ exit 1 + `doctor=missing-symbols`（见 AC2）。
- 上一轮 suite red 判读：`singleFork` 全量套件只完成 392 个测试文件中的 1 个（typescript-parser，105s）后以 `Errors 1 error` 结束，日志无任何 failing line，`rerun`/`baseline-red` 均为 `no-failing-lines-in-suite-log`；同一时刻另一任务的 suite 日志只有 RUN 行，宿主 load average ≈40。本任务 delta 的两个测试文件单跑全绿，判定为宿主负载导致的 fork 死亡（非 delta 回归），按 [[parser-pool-suite-flake-under-load]] 不重实现、不改断言。

## Blocker

**2026-12-07T17:11:54.615Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：1ddfa43d-163f-49fd-b76b-7fe564957ecb

## Needs-Human

**执行 2026-12-07T17:17:33.116Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed 失败无法归因（基建/契约疑似，非实现缺陷）——停止重派，⛔ 不再拿新会话撞同一堵墙：suite red could not be attributed to any failing test file in 2 consecutive rounds (bounded to at most one retry) — infra/contract suspected, not an implementable defect (parser extracted 0 of 0 failing lines and attributed none to a file); stopping instead of spending another worker session
- 失败步/判词：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：115b198c-3ac8-4a0c-ba43-c2939252c255
- suite 日志：/data/home/yale/work/archguard/.quay/fan-in-suite-gap-archguard-doctor-release-selfcheck~wk-prod-anchor~1796663682342-10955c.log
- fan-in 日志：/data/home/yale/work/archguard/.quay/fan-in-gap-archguard-doctor-release-selfcheck-wk-prod-anchor.log