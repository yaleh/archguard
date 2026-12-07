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

## ADR-007 暗轴记录

- 该轴仍暗,理由:本任务只新增 analyze --all 的声明读取面、文档契约与测试，未改变被分析项目的分层/依赖图结构，L_D/L_G 无可测增量可记。

## Touches

- tasks/gap-workspace-scope-declaration-analyze-all.md
- src/cli/commands/analyze.ts
- src/cli/analyze/run-analysis.ts
- src/cli/utils/default-scope-planner.ts
- src/types/config-global.ts
- src/types/config-cli.ts
- tests/unit/cli/commands/analyze.test.ts
- docs/user-guide/configuration.md

## Blocker

**2026-12-07T17:15:48.955Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：c9516453-49ae-4e1b-b7ea-57fdb738ec5b
