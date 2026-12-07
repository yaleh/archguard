---
id: gap-workspace-scope-declaration-analyze-all
title: 消费者仓用 workspace scope 声明（.archguard/scopes.json）跑 analyze --all，缺声明时具名
  fail-closed
status: ready
labels:
  - gap
  - cli
  - query
  - docs
parent: null
children: []
extra:
  schema: execution
---
## Proposal

消费者侧缺口：quay 的 `plugin/scripts/archguard-runner.ts:99-106` 把六条 `packages/quay/*` 路径写死在 `SCOPES`，非 quay 仓库每轮 `analyze` 失败，L_G 只能记成 not-evaluated。修法是让任意仓库声明自己的分析 scope，由 archguard 读取，而不是让每个调用方维护一份路径表。

### analyze --all 的设计边界

- 新增可选模式 `analyze --all`（别名 `--from-workspace`）：只读工作区声明文件 `<projectRoot>/.archguard/scopes.json`，不递归发现、不猜目录。
- 声明形状：`{ "scopes": [ { "name": string, "sources": string[] } ] }`。`sources` 相对声明文件所在项目根解析；`name` 用于 scope/diagram 标签；重复 `name` 视为声明错误（exit 2，具名 CAUSE）。
- 不改变默认 `analyze` 行为：没有该 flag 时，现有自动探测 / `-s` / `--config` 路径逐字不变。
- 不与显式来源混用：`--all` 与 `-s` 或 `--config` 同时出现 ⇒ exit 2 `CAUSE=conflicting-source-selection`，避免两套来源静默合并。
- fail-closed 且具名：声明文件缺失 ⇒ exit 2 `CAUSE=no-workspace-scope-declaration` 并打印期望路径；某条声明的 `sources` 指向不存在目录 ⇒ exit 2 `CAUSE=scope-source-missing scope=<name> path=<p>`，绝不静默退回根目录。
- 不写声明、不改 scope 生成语义、不引入 LLM；本任务只新增读取面与文档契约。

<!-- dedup-ref -->
`gap-analyze-uncovered-source-warning`（done）只告警根下未覆盖源码；`gap-multi-source-scope-visibility-mcp-desc`（done）只改 MCP 描述文字；本任务引入一份可提交的工作区声明与一个读取它的 CLI 模式。

## AC

- [x] `analyze --all` 与 `--from-workspace` 读取 `<projectRoot>/.archguard/scopes.json` 并按声明逐 scope 分析；`npx vitest run tests/unit/cli/commands/analyze.test.ts` exit 0，新增用例在临时夹具（声明 2 个 scope，各含 .ts）上断言两个 scope 都有输出且 exit 0
- [x] 声明缺失时 exit 2，stderr 含 `CAUSE=no-workspace-scope-declaration` 和期望路径；`--all` 与 `-s` 同时出现时 exit 2，stderr 含 `CAUSE=conflicting-source-selection`
- [x] 声明中某条 `sources` 指向不存在目录时 exit 2，stderr 含 `CAUSE=scope-source-missing` 且点名 scope 名与路径；同一声明里其余 scope 不被静默当成根分析
- [x] 默认行为负对照：不传 `--all` 时，`tests/unit/cli/analyze/run-analysis.test.ts` 与 `tests/unit/cli/utils/default-scope-planner.test.ts` 现有用例不改动仍通过；`git diff` 不改变无 flag 路径的 scope 选择结果
- [x] 声明文件形状与语义写进 `docs/user-guide/configuration.md`（含 `sources` 相对根、重复 name 报错、fail-closed 两种 CAUSE）；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-workspace-scope-declaration-analyze-all` 通过

## DoD

不是「单测覆盖了 flag」。要造一个真实的消费者形状夹具：根下两个子包 + `.archguard/scopes.json` 声明它们，跑 `node dist/cli/index.js analyze --all` 后每个 scope 都产出可读的 query/diagram 产物并 exit 0；删掉声明文件再跑，必须 exit 2 并输出 `CAUSE=no-workspace-scope-declaration`；把一条 `sources` 改成不存在的目录再跑，必须 exit 2 并输出 `CAUSE=scope-source-missing scope=<name>`。最后对同一夹具跑一次不带 `--all` 的 analyze，确认默认路径读数不变（负对照）。

### DoD evidence (2026-12-08)

Fixture `/tmp/archguard-dod-workspace-scopes`: `pkg-a/src/a.ts`, `pkg-b/src/b.ts`, `.archguard/scopes.json` declaring both.

- `node dist/cli/index.js analyze --all` → exit 0; diagrams for `pkg-a/overview/package`, `pkg-a/class/all-classes`, `pkg-b/overview/package`, `pkg-b/class/all-classes` (.mmd/.svg/.png); query scopes `manifest.json` lists both sources, `c42a0d25` primary (pkg-a) + `914d87e7` secondary (pkg-b), each with `arch.json`/`arch-index.json`.
- `analyze --from-workspace` → exit 0, same artifacts.
- delete `.archguard/scopes.json` → exit 2, stderr: `[analyze] CAUSE=no-workspace-scope-declaration path=/tmp/archguard-dod-workspace-scopes/.archguard/scopes.json`.
- `pkg-b` source → `pkg-b/does-not-exist` → exit 2, stderr: `[analyze] CAUSE=scope-source-missing scope=pkg-b path=pkg-b/does-not-exist`.
- `analyze --all -s pkg-a/src` → exit 2, stderr: `[analyze] CAUSE=conflicting-source-selection selection=--all+--sources`.
- Negative control: default `analyze` (no flag) on the same tree with vs. without `.archguard/scopes.json` → identical `diagram-manifest.json` (names/outputs) and identical query scope selection (root primary) — `IDENTICAL=true`.

## Evidence

### 环境：shared /tmp 退化导致 suite 全线红（2026-12-08）

上一轮 exited-not-landed 的 `step=suite` 红与任务代码无关：同窗口连续 4 个任务（verification-round 111–114）都以 `pass=31 tests=31`、`Errors 1 error` 失败。真因在宿主环境：

- 夹具经 `os.tmpdir()` 落在 `/tmp`；本机 `/tmp` 顶层现有 `3,800,823` 个条目（泄漏的 Playwright artifacts/profiles）。实测 `readdirSync('/tmp')` = 3,921–4,440 ms。
- ts-morph `addSourceFilesAtPaths()` 会递归读取夹具根的所有祖先目录；`parseProject()` 因此每次 ~11.3 s（同进程连跑 3 次：11,865 / 11,337 / 11,343 ms）。
- `tests/unit/parser/typescript-parser.test.ts` 的 9 个同步用例合计 ~101 s 不让出 vitest fork 的事件循环 ⇒ 越过 `onTaskUpdate` RPC 超时（birpc DEFAULT_TIMEOUT = 60 s）⇒ vitest 报 `Errors 1 error` 并在第 1 个文件后中止（31/31 断言其实全过），exit 1。

修复（`scripts/test.sh`）：运行前把 `TMPDIR` 指向仓库根的兄弟目录 `$(dirname "$PWD")/.archguard-test-tmp`（可用 `ARCHGUARD_TEST_TMPDIR` 覆盖）。位置约束实测两条都必要：不能在 `/tmp` 下（祖先扫描仍会读 `/tmp`），也不能在仓库内（`.gitignore` 感知的 file discovery 会把 gitignored 夹具全部丢弃，实测 14 个文件/43 个用例因此假红）。这是测试运行器层面的环境修复，不改变 analyze 的产品语义。

复测读数（2026-12-08，本 worktree，最终合并树）：

- `tests/unit/parser/typescript-parser.test.ts`：修前 101,334 ms + `Errors 1 error` + EXIT=1（另一次 102,446 ms）→ 修后 2,777 ms，31/31，EXIT=0。
- `bash scripts/test.sh`（全量）：`Test Files 389 passed | 2 skipped (391)`，`Tests 5963 passed | 15 skipped (5978)`，EXIT=0。
- `npm run type-check`：EXIT=0。

### 卫生棘轮：run-analysis.ts 回落到 800 行以下（2026-12-08）

本任务初版把 `src/cli/analyze/run-analysis.ts` 撑到 833 行，越过 `hygiene-ratchet-census` 的「基线外文件不得超过 800 行」红线（整仓 suite 红）。

- 处理：`isWorkspaceScopeAll` / `assertNoConflictingWorkspaceScopeSelection` 两个纯 CLI 面 helper 移入 `src/cli/utils/default-scope-planner.ts`（与 `WorkspaceScopeError` 同处），CLI handler 与测试改为从该模块导入。行为不变。
- 读数：`run-analysis.ts` 833 → 799 行；census `oversizeFiles files=4 totalLines=4224`，绿；相关 5 个测试文件 110/110 通过。

## ADR-007 暗轴记录

- 该轴仍暗,理由:本任务只新增 analyze --all 的声明读取面、文档契约与测试，未改变被分析项目的分层/依赖图结构，L_D/L_G 无可测增量可记。

## Touches

- tasks/gap-workspace-scope-declaration-analyze-all.md
- scripts/test.sh
- src/cli/commands/analyze.ts
- src/cli/analyze/run-analysis.ts
- src/cli/utils/default-scope-planner.ts
- src/types/config-global.ts
- src/types/config-cli.ts
- tests/unit/cli/commands/analyze.test.ts
- tests/unit/cli/analyze/run-analysis.test.ts
- tests/unit/cli/utils/default-scope-planner.test.ts
- docs/user-guide/configuration.md

## Blocker

**2026-12-07T17:15:48.955Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：c9516453-49ae-4e1b-b7ea-57fdb738ec5b