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

## Blocker

**2026-12-07T17:11:54.615Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：1ddfa43d-163f-49fd-b76b-7fe564957ecb
