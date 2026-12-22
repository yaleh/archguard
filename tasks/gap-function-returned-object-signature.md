---
id: gap-function-returned-object-signature
title: 函数实体缺返回值签名：factory/闭包 owner 的返回对象边界无法被下游表达
status: ready
labels:
  - gap
  - parser
  - archjson
  - typescript
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**现象（Cloudpit 真实会话，2026-12-22）**：Cloudpit 后端约 389 个 `export function create*` 工厂（`factory + 闭包返回 typed 对象`，其 module standards 明确允许），这是该项目的主要抽象单元。ArchGuard 把它们一律记成普通 `function`，且不携带返回值信息：`arch.json` 里只能看到一堆 `create…` 名字，看不到返回对象的方法、字段与 owner 边界。Cloudpit 的 Architecture tab 因此无法表达本项目的组件单元；他们的消费面（`server/modules/architecture/service.ts` 读 sibling `arch.json`、`generator.ts` 的 `EntityDetail` 已含 `kind/members`）已经就绪，缺的只是上游字段。

**本仓根因（逐条核对）**：

- `src/parser/function-extractor.ts:76`：函数实体只有 `members: this.extractParamsAsMembers(...)`；`:266` 该私有方法只把参数映射成 `Member`，没有返回类型。
- `src/parser/relation-extractor.ts:310,322`：对函数声明与箭头函数都调用了 `getReturnType()`，但只用于 `:292` 造 `dependency` 边，结果被丢弃。
- `src/parser/class-extractor.ts:156` 与 `interface-extractor.ts:145` 会把方法返回类型写进 `Member.returnType`，但函数实体不走这条路径。
- `src/types/index.ts:136`：`Entity` 没有签名字段；`Member` 的字段语义只服务类/接口成员。
- `src/core/query/arch-index-builder.ts:47`：只写 `entityTypes[id] = type`，索引本身不含签名。
- 全仓 `rg TypeAliasDeclaration src` 无命中：`type X = { ... }` 不建实体，下游无法按别名回查成员。
- 两条解析路径共用 `FunctionExtractor.extract`（`typescript-parser.ts:129` 与 `:232`），一处改动即可同时覆盖 `parseCode` 与 `parseProject`。

**确认后的设计（additive，零既有语义变更）**：

```ts
export interface ReturnedMemberParameter {
  name: string;
  type?: string; // 注解原文；未标注则省略，不伪造 unknown
}

export interface ReturnedMember {
  name: string;
  kind: 'method' | 'field'; // 语法事实：属性初始化器是函数/方法声明 => method
  type?: string;            // 方法=返回类型，字段=声明类型
  parameters?: ReturnedMemberParameter[];
}

export interface FunctionSignature {
  returnType?: string;              // 非内联 TypeLiteral 的注解原文，空白归一化
  isAsync?: boolean;
  returnsObjectLiteral?: boolean;   // 解开括号 / as / satisfies / Object.freeze 后是 ObjectLiteral
  returnedMembers?: ReturnedMember[];
  returnedMembersComplete?: boolean;// 成员名覆盖面是否完整（spread/computed/多返回/extends => false）
}

export interface Entity {
  // ...
  signature?: FunctionSignature;    // 仅 type === 'function' 且存在可读事实时出现
}
```

**判定规则（全部语法可判，不依赖 TypeChecker，不猜）**：

| 形态 | returnType | returnsObjectLiteral | returnedMembers |
|---|---|---|---|
| `function f(): XService { return {...} }`（同文件 type alias=TypeLiteral） | `XService` | true | alias 成员 |
| `function f(): IFace`（同文件 interface，无 extends） | `IFace` | 视实现体 | interface 直接成员 |
| `function f(): { run(): void }` | 不填 | true | 字面量成员 |
| `const f = (deps) => ({...})` / `Object.freeze({...})` / `({...} satisfies X)` / `({...} as const)` | 不填 | true | 成员 |
| `function f(): Promise<T>` / `IFace \| null` | 注解原文 | false | 不填（无法静态解出成员） |
| `memo(NamedFn)`（HOC 命名引用） | 整个 `signature` 省略 | | |
| 多返回 / spread / computed / interface extends | 照常 | 视情况 | 只列可静态确定成员 + `complete:false` |
| 无返回注解、非 async、无对象字面量 | 整个 `signature` 省略（避免给每个函数加噪声） | | |

**与最初建议的 6 处差异（已确认）**：

1. 不用 `getReturnType().getText()`：探针实测同文件 `XService` 会得到 `import("/a").XService`（真实路径下带路径段），且 `parseCode` 无 TypeChecker。改用 `getReturnTypeNode()?.getText()`，两条解析路径结果一致、可复现。
2. `returnType` 填「非内联 TypeLiteral 的注解原文」而非仅命名类型，保留 `IFace | null` / `Promise<T>` 信息；内联 `{...}` 由 `returnedMembers` 承载。
3. 返回成员统一 `type?: string`（方法=返回类型，字段=声明类型），参数为 `{ name: string; type?: string }`，未标注不伪造。
4. 新增 `returnedMembersComplete?: boolean`：spread、computed key、多返回、interface `extends` 时成员清单可能不完整，必须显式标记，禁止静默少列。
5. 缓存必须一起失效：`src/cli/cache/arch-json-disk-cache.ts:7` 的 `CACHE_VERSION` 1.0.0→1.1.0；否则升级后未改动文件命中旧缓存、签名静默缺失，下游会误判功能未发布。同时 `ARCHJSON_SCHEMA_VERSION` 1.1→1.2（`src/types/index.ts:104` 既有策略：非破坏性字段追加升 minor）。
6. 本任务不把签名镜像进 `arch-index`：下游读 sibling `arch.json`，MCP `find_entity` / `get_file_entities` 经 `entity-query-service.ts:25` 直接返回 `arch.json` 实体，新字段自动透出。arch-index 扩字段另立任务。

**实现位置**：新增 `src/parser/function-signature-extractor.ts`（唯一导出 `extractFunctionSignature(sourceFile, fn)`，不 import class/interface extractor），在 `FunctionExtractor.extract` 的实体构造处挂 `signature`；类型与常量改 `src/types/index.ts`。`canonicalizeArchJson` 的 `...entity` 已保留新字段；`returnedMembers` 保持声明顺序（owner 呈现需要），不参与成员排序。

**范围边界**：不建 `type_alias` 实体；不统一既有 `Member.returnType` 的 checker 文本；不猜 HOC 包装形态；不新增 CLI 子命令或配置开关；不改 Mermaid/图生成；字段为 TypeScript 解析专属，其他语言插件不受影响。

**遗留不一致（需告知下游）**：`signature.returnType` 用源码文本（`XService`），既有 `Member.returnType` 用 checker 文本（可能是 `import("...").XService`）。下游若按名字 join，需按末段名匹配；是否统一属于另一个 breaking 改动，不并入本任务。

## AC

- [ ] `Entity.signature?: FunctionSignature` 与 `ReturnedMember` / `ReturnedMemberParameter` 按 Proposal 落地；仅 `type === 'function'` 的实体可能出现该字段；`npm run type-check` exit 0
- [ ] `npx vitest run tests/unit/parser/function-signature-extractor.test.ts` exit 0，覆盖命名 interface、同文件 type alias TypeLiteral、内联 TypeLiteral 注解、箭头表达式体、function 声明单 return、括号/as/satisfies/Object.freeze、async、普通无返回函数，共 ≥12 例
- [ ] 负臂：`memo(NamedFn)` 无 `signature`；spread/computed/多返回/interface extends 只列静态可确定成员且 `returnedMembersComplete=false`；嵌套函数返回的对象字面量不归属外层函数
- [ ] `returnType` 只填非内联 TypeLiteral 的注解原文；多行注解 `IFace |\n null` 归一化为单空格；`Promise<T>` 原样保留；内联 `{ ... }` 不填
- [ ] 同文件 named 类型解析：type alias TypeLiteral 与无 extends interface 的成员逐一匹配声明；class 返回类型只填 `returnType`、不复制成员；HOC 不猜
- [ ] `parseCode` 与 `parseProject` 对同一源码产出完全相同的 `signature`（`tests/unit/parser/typescript-parser.test.ts` 覆盖路径一致）
- [ ] 输出信封：无返回注解、非 async、无对象字面量的函数不带 `signature` 键；async 工厂 `isAsync=true`
- [ ] 确定性：同一输入连续解析两次，函数实体的 `signature` 深度相等，序列化顺序一致（`returnedMembers` 保留声明顺序）
- [ ] additive：既有 suite 全绿；`ARCHJSON_SCHEMA_VERSION` 1.1→1.2 且 `tests/unit/parser/parallel-parser.test.ts` 两处版本断言更新；`ARCH_INDEX_VERSION` 不变，arch-index 产物无新键
- [ ] 缓存失效：`CACHE_VERSION` 1.0.0→1.1.0；`tests/unit/cli/cache/arch-json-disk-cache.test.ts` 证明旧版本条目被拒绝、新条目保留 signature
- [ ] 下游读面：`QueryEngine.findEntity` / `getFileEntities` 返回的实体带 `signature`（`tests/unit/cli/query/query-engine.test.ts`），且无需修改 arch-index
- [ ] 文档与门：`docs/dev-guide/plugin-development-guide.md` 的 Entity 形状 + “Function signatures” 段更新；`docs/user-guide/golang-plugin-usage.md` 样例 `version` 更新为 1.2；`bash scripts/test.sh --for-task gap-function-returned-object-signature` 与 `npm run type-check` 通过

## DoD

不是「类型里多了一个可选字段」就算完成。要在仓库外构造一个 Cloudpit 形态的 fixture（`factory + 闭包返回 typed 对象`），用真实 `archguard analyze`（不是单测桩）产出 `arch.json`，读回至少五类真实读数：命名 interface 返回、同文件 type alias 返回、内联字面量返回、箭头工厂、HOC 包装（后者必须无签名）。用主检出改前 `dist` 作基线，对同一 fixture 证明改前没有 `signature`、改后字段值与源码一致；再用 `archguard query --entity <factory> --format json` 读回同一实体，证明下游读面（query/MCP 共用实体）拿到签名而无需 arch-index 变更。最后验证缓存升级路径：旧 `CACHE_VERSION` 缓存条目存在时不被复用。全程不修改 Cloudpit 仓库、不改 arch-index、不把 HOC 形态猜成 owner。

## Touches

- tasks/gap-function-returned-object-signature.md
- src/types/index.ts
- src/parser/function-extractor.ts
- src/parser/function-signature-extractor.ts (new)
- src/cli/cache/arch-json-disk-cache.ts
- tests/unit/parser/function-signature-extractor.test.ts (new)
- tests/unit/parser/function-extractor.test.ts
- tests/unit/parser/typescript-parser.test.ts
- tests/unit/parser/parallel-parser.test.ts
- tests/unit/cli/cache/arch-json-disk-cache.test.ts
- tests/unit/cli/query/query-engine.test.ts
- docs/dev-guide/plugin-development-guide.md
- docs/user-guide/golang-plugin-usage.md
- tests/core/plugin-registry.integration.test.ts
- tests/integration/archjson-schema-version.test.ts
- tests/integration/archguard-self-test.test.ts
- tests/integration/cli/user-entry-contract.test.ts
- tests/integration/plugins/plugin-registry-e2e.test.ts
- tests/integration/plugins/java-plugin.integration.test.ts
- tests/integration/e2e/full-workflow.test.ts
- tests/plugins/java/java-plugin.test.ts
- tests/plugins/cpp/cpp-plugin.test.ts
- tests/plugins/golang/go-plugin.test.ts
- tests/plugins/typescript/index.test.ts
- tests/fixtures/mock-plugin/index.ts

