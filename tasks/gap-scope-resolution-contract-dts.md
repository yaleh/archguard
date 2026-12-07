---
id: gap-scope-resolution-contract-dts
title: query scope 解析结果对外契约：scopeKey/generatedAt/staleness 从 dist/index.d.ts
  导出，并加「文档字段必须存在于类型」的测试
status: needs-human
labels:
  - gap
  - cli
  - query
  - docs
  - contract
parent: null
children: []
extra:
  schema: execution
---
## Proposal

下游（quay 的架构探针）按文档里的 `staleScope` 字段写判据，但该字段在 `src/` 与已发布 0.1.45 的 `dist/` 中都是 0 命中——下游判据因此静默恒假（字段不存在既不报错也不返回 false 形态）。真实的 scope 解析结果在 `src/cli/query/engine-loader.ts`：`StalenessStatus`（:47）、`StalenessInfo`（:56）、`computeStaleness`（:113），并由 `ResolvedScopeInfo.scopeInfo` 在 :389 / :465 暴露 `key` / `generatedAt` / `staleness`。但这些类型没有从包入口 `src/index.ts` 导出，消费者只能读源码猜字段。

修法：把 scope 解析结果升级为「有版本、可发现」的对外契约。

- 在 `src/index.ts` 重新导出 staleness/scope 解析类型与函数，使 `dist/index.d.ts` 携带这些符号：至少 `StalenessStatus`、`StalenessInfo`、`computeStaleness`、`resolveScope`，以及一个带 `scopeKey` / `generatedAt` / `staleness` 的契约类型。解析结果补一个 `scopeKey` 别名（`scopeKey === key`），让下游惯用的 `scopeKey` 名字真实存在，而不是只在文档里存在。
- 新增契约页 `docs/user-guide/query-scope-contract.md`：字段清单（`scopeKey`、`generatedAt`、`staleness.status`、可选 `staleness.hint`）、每个字段的语义、`fresh | stale | not-checked` 三态，以及一句「不存在 `staleScope` 布尔字段；判断新鲜度请读 `staleness.status`」。
- 加一条机械测试：契约页里有机器可读的字段块（固定标记 `scope-resolution-contract`），测试把这些字段与导出类型逐字段比对；任一方多出/缺少一个字段即红。测试里同时放一个把 `staleScope` 当字段的负对照，证明该比对不是空转。

<!-- dedup-ref -->
`gap-query-stale-snapshot-warning`（done）建立的是 staleness 读数本身；本任务不改读数语义，只把它变成可发现、可机械校验的对外契约。`gap-multi-source-scope-visibility-mcp-desc`（done）是单条 MCP 参数描述，机制不同。

## AC

- [x] `src/index.ts` 从 `src/cli/query/engine-loader.ts` 导出 `StalenessStatus`、`StalenessInfo`、`computeStaleness`、`resolveScope` 与一个带 `scopeKey` / `generatedAt` / `staleness` 的契约类型；`npm run build` 后 `grep -Eq 'StalenessStatus|StalenessInfo' dist/index.d.ts` exit 0，且 `grep -q 'scopeKey' dist/index.d.ts` exit 0
- [x] 解析结果的运行时形态含 `scopeKey` 且 `scopeKey === key`：`npx vitest run tests/unit/cli/query/engine-loader.test.ts` exit 0，新增用例在真实夹具上断言两者相等，并断言 `staleness.status` 属于 `fresh | stale | not-checked`
- [x] `docs/user-guide/query-scope-contract.md` 存在，含机器可读字段块（标记 `scope-resolution-contract`）与「不存在 `staleScope` 字段」的说明；同一测试文件中的用例解析该字段块，并与 `src/index.ts` 导出的契约类型的属性集合逐字段比对，多一个或少一个即红
- [x] 负对照：同一测试文件中断言比对函数对字段集合 `["scopeKey", "generatedAt", "staleScope"]`（相对真实类型多出 `staleScope`）返回不匹配——证明「文档宣布了不存在的字段」会让检查变红，而不是恒绿
- [x] `npm run type-check` exit 0，且 `bash scripts/test.sh --for-task gap-scope-resolution-contract-dts` 通过

## DoD

不是「加了类型声明」就算完成。要在真实构建产物上读到契约：`npm run build` 后，`dist/index.d.ts` 里能 grep 到 `StalenessStatus` / `StalenessInfo` 与 `scopeKey`；用真实夹具调用 query 入口，打印出的 `scopeInfo` 同时含 `scopeKey === key` 与 `staleness.status`；契约页的字段块被测试逐字段对齐，且负对照（多一个 `staleScope`）在同一测试文件里真实变红。

## Touches

- tasks/gap-scope-resolution-contract-dts.md
- src/index.ts
- src/cli/query/engine-loader.ts
- docs/user-guide/query-scope-contract.md (new)
- tests/unit/cli/query/engine-loader.test.ts

## ADR-007 暗轴

- 该轴仍暗,理由:本任务只新增包入口的契约类型/函数重导出与一页契约文档，未改变 src/ 的模块分层方向，也未产出 L_D/L_G 计量读数

## Blocker

**2026-12-07T17:13:43.884Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：a0ff0618-bf18-4bc8-9cb1-fc3d3173009e

## Needs-Human

**执行 2026-12-07T17:19:18.104Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed 失败无法归因（基建/契约疑似，非实现缺陷）——停止重派，⛔ 不再拿新会话撞同一堵墙：suite red could not be attributed to any failing test file in 2 consecutive rounds (bounded to at most one retry) — infra/contract suspected, not an implementable defect (parser extracted 0 of 0 failing lines and attributed none to a file); stopping instead of spending another worker session
- 失败步/判词：step=suite: suite red
- run_id：wk-prod-anchor
- session_id：2d623214-38ec-4a70-b2f5-1642552712fd
- suite 日志：/data/home/yale/work/archguard/.quay/fan-in-suite-gap-scope-resolution-contract-dts~wk-prod-anchor~1796663772960-521790.log
- fan-in 日志：/data/home/yale/work/archguard/.quay/fan-in-gap-scope-resolution-contract-dts-wk-prod-anchor.log
