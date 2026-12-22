---
id: gap-implicit-scope-and-root-fan-readings
title: implicit scope 回落显式标记 scopeResolution + (root) 包 fan 指标结构性归零（读数不可判读）
status: ready
labels:
  - gap
  - cli
  - query
  - mcp
  - typescript
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-scope-resolution-contract-dts
---
## Proposal

两条「读数不可判读」：

1. **implicit scope 回落无标记。** `resolveScopeWithManifest` 在没有 `scopeKey` 时自动选最宽的 parsed scope（`src/cli/query/engine-loader.ts:218` 注释明写），响应里没有说明这是隐式选择；而 quay 的探针文档声称它会 refuse 一个 stale 的 implicit default。实测是静默选最宽（2026-11-04 的旧快照），文档与实现不一致。
   修法：解析结果新增 `scopeResolution: 'explicit' | 'implicit' | 'global' | 'merged'`，implicit 回落固定标 `implicit`，并继续带出 `staleness.status`；契约页同步改为「implicit 只报告、不拒绝」，删除「refuse stale implicit default」式声明。选择「报告而不是拒绝」是为了不破坏现有消费者：拒绝会让所有不传 scope 的调用直接失败，而现有行为是可用但不可判读。

2. **`(root)` 桶 fan 指标结构性归零。** `src/cli/mcp/tools/atlas-analytics-tools.ts:87` 的 `buildTypeScriptGodPackageMetrics` 用 `extractPackageName(entityId)` 生成 fan map 的键（根级文件得到 `foo.ts`），而输出名来自 `engine.getPackageStats()`（根级文件被归到 `(root)`）；两个命名空间不相交，于是 `fanIn.get('(root)') ?? 0` 恒等于 0——「0 耦合」与「结构上算不出」同形。
   修法（二选一，优先前者）：把 relation 端点按与 `getPackageStats` 相同的目录/桶规则归一化（根级文件 → `(root)`）后再计数；若某类端点无法归一化，则在输出里把该包的 fan 标为 `not-evaluated`，而不是 0。

<!-- dedup-ref -->
`gap-ts-package-stats-root-prefix-and-count-semantics`（done）修的是 package stats 的 entityCount/fileCount 口径，不含 fanIn/fanOut；`gap-query-stale-snapshot-warning`（done）只加 staleness 读数，不改 implicit 选择标记。契约页由 `gap-scope-resolution-contract-dts` 建立，本任务在其上加 implicit 语义（已用 depends_on 表达）。

## AC

- [x] `tests/unit/cli/query/engine-loader.test.ts` 新增用例：不传 scopeKey ⇒ `scopeInfo.scopeResolution === 'implicit'`；传显式 key ⇒ `'explicit'`；传 `global` ⇒ `'global'`；三种情况都带 `staleness.status`，且 `scopeKey` 与 `key` 相等
- [x] `tests/unit/cli/mcp/atlas-analytics-tools.test.ts` 新增 TS 夹具：根级 `a.ts` 与 `sub/b.ts` 互相 import，`buildTypeScriptGodPackageMetrics`（经由工具或导出的纯函数）返回的 `(root)` 与 `sub` 的 fanIn/fanOut 等于跨包边数（例如 `(root).fanOut=1`、`sub.fanIn=1`，反向边同理），任一读数不再是 0/0；同包内自环不计入
- [x] 契约页 `docs/user-guide/query-scope-contract.md` 写明 implicit 回落会返回 `scopeResolution: "implicit"` 且不拒绝 stale 快照；`tests/unit/cli/query/engine-loader.test.ts` 断言该页含 `scopeResolution` 与 `implicit`，且不含字符串 `refuses a stale implicit default`
- [x] `npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-implicit-scope-and-root-fan-readings` 通过

## DoD

在真实夹具上读到两条读数：查询一个 `generatedAt` 早于 HEAD 的 scope（不传 scopeKey）时，响应里 `scopeResolution === "implicit"` 且 `staleness.status === "stale"`；同一 TS 夹具的 `(root)` 包 fan 读数与手工数出的跨包边一致（修前 0/0，修后等于边数），或在无法归一化时明确为 not-evaluated 而非 0。并且契约页的 implicit 语义与实现逐字一致（测试断言），quay 文档中「refuse stale implicit default」的错误声明不再被 archguard 契约页复制。

- 读数（dist + 真实 git 夹具）：`scope=(none) -> scopeResolution=implicit staleness=stale`；`before (root)=0/0`，`after (root)=1/1 sub=1/1`（一条跨包边各向 + 一条同包自环不计）。
- 该轴仍暗,理由:本任务只新增 scope 解析标记与 TS fan 计数读数，不改变分层依赖轴，L_D/L_G 无基线。

## Touches

- tasks/gap-implicit-scope-and-root-fan-readings.md
- src/cli/query/engine-loader.ts
- src/cli/mcp/tools/atlas-analytics-tools.ts
- src/analysis/package-metrics-analysis.ts
- src/index.ts
- tests/unit/cli/query/engine-loader.test.ts
- tests/unit/cli/mcp/atlas-analytics-tools.test.ts
- docs/user-guide/query-scope-contract.md
