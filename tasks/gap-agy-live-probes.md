---
id: gap-agy-live-probes
title: agy 真机探针：skill 发现/展开正控 + MCP 配置位置、spawn cwd 与 JSON-RPC 握手（三值，argv 记录）
status: ready
labels:
  - gap
  - agy
  - probe
  - testing
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-user-install-verify
---
## Proposal

把 spike 的一次性手工测量固化成两条可重复运行的真机探针，随仓库测试与安装验证一起使用：

- `plugin/scripts/agy-compat-probe.ts`：读 `plugin/hosts.json` 的 `portableSkills`，对每个声明 skill 判「包内存在 + body ≤ 24000」，并对一个代表 skill 做**真机 live 检查**——spawn `agy`，从 `--log-file` 读 `expanded slash command "<skill>" (skill)`；同时跑一个正控 skill，避免「没有 expansion 行」与「仪器坏了」同形。
  - live eval 的 argv 按 agy 1.5.25 的实测形态构造：`--output-format json --print-timeout <n>s --sandbox --log-file <path> -p=/<skill> <suffix>`，并带 `--dangerously-skip-permissions`（headless `-p` 默认自动拒绝 command 权限，不带它 live eval 无法执行）；**不传 `--model`**——agy 自选，没有模型映射。argv 必须原样记录进报告。
- `plugin/scripts/agy-mcp-path-probe.ts`：测量 agy 1.5.25 的 MCP 配置位置（user-level vs project-scoped）、user-level server 的 spawn cwd（必须是会话工作区，而不是插件目录），并对配置的 archguard server 做 `server/discover` → `initialize`（-32601 回退）→ `notifications/initialized` → `tools/list` 的 JSON-RPC 握手。

两者都是三值：`compatible / incompatible / not-evaluated`，退出码 `0/1/3`；agy 缺失、未登录、读不到记录一律 3，绝不折成 0。live eval 只在临时 fixture workspace 里跑，不写用户工作区。

<!-- dedup-ref -->
`gap-agy-readonly-measurement-spike` 是手工测量；`gap-agy-user-install-verify` 用 fake agy 验证安装逻辑。本任务把真机读数固化为可重复探针。`gap-host-doctor-machine-state` 复用这些读数。

## AC

- [x] `node --experimental-strip-types plugin/scripts/agy-compat-probe.ts --json` 在本机 exit 0，报告 `agy.version`（应为 1.5.25）、每个声明 skill 的 `present`/`bodyBytes`/`verdict`，以及一次真实 slash-command 展开记录；代表 skill 与正控 skill 都出现 expansion 行
- [x] 报告原样记录 live eval 的 argv，测试断言它含 `--sandbox` 与 `--dangerously-skip-permissions`、且**不含** `--model`；live eval 的 workspace 是临时 fixture（报告里记录其路径），不写用户工作区
- [x] 正控负臂：把正控 skill 从包中拿掉后，probe 不能把「没有 expansion 行」判成 compatible；`npx vitest run tests/unit/scripts/agy-probes.test.ts` 断言「无 expansion 行」与「agy 缺失」分别落到 incompatible / not-evaluated，而不是 0
- [x] `node --experimental-strip-types plugin/scripts/agy-mcp-path-probe.ts --project <fixture> --cwd <fixture> --json` 记录：project-scoped 候选文件是否被读取、user-level 配置路径、user-level server 的 spawn cwd、archguard server 握手结果；读不到时 exit 3
- [x] `agy` 不在 PATH 的 shim 环境下，两条 probe 都 exit 3 且 JSON 的 `verdict === 'not-evaluated'`；测试断言退出码与 verdict 一致
- [x] 探针改为从 `plugin/hosts.json` 读 skill 集合（不硬编码 2 个名字）；测试用 3 个 skill 的 fixture 断言 probe 报告 3 项、多出的第 3 项按规则判红
- [x] `docs/dev-guide/agy-host-support-spike.md` 的测量结论被更新为探针的最终读数（含版本、命令、argv、摘要）；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-agy-live-probes` 通过

## DoD

在本机真实 agy 上分别运行两条 probe，读回机器自己的记录：compat probe 的 expansion 行、每个 skill 的 body 字节数与 verdict、live eval 的 argv；mcp-path probe 的 user-level 配置路径、spawn cwd、archguard 握手结果。再把 `agy` 从 PATH 移走重跑，两条都必须是 exit 3 且 `verdict=not-evaluated`。不接受只跑 fixture 或把 quay 的旧读数粘贴过来。

## Touches

- tasks/gap-agy-live-probes.md
- plugin/scripts/agy-compat-probe.ts (new)
- plugin/scripts/agy-mcp-path-probe.ts (new)
- tests/unit/scripts/agy-probes.test.ts (new)
- docs/dev-guide/agy-host-support-spike.md

## 验证记录

- 实现：`plugin/scripts/agy-compat-probe.ts`（hosts.json 驱动静态读数 + 代表 skill/正控 skill 真机 expansion + 三值退出）、`plugin/scripts/agy-mcp-path-probe.ts`（project-scoped 消费判定 + user-level 配置路径 + isolated-HOME recorder 测 spawn cwd + archguard JSON-RPC 握手）、`tests/unit/scripts/agy-probes.test.ts`（12 tests，fake agy shim）、文档 §9 更新。
- `npx vitest run tests/unit/scripts/agy-probes.test.ts` → 12 passed；负向读数：无 expansion 行 ⇒ incompatible (1)、未登录 ⇒ not-evaluated (3)、agy 缺失 ⇒ not-evaluated (3)、3-skill fixture 的第 3 项超 24000B ⇒ incompatible 且报告 3 项、project-scoped 被 agy 读取 ⇒ incompatible、spawn cwd 不等于会话工作区 ⇒ incompatible、archguard 未配置/配置不可读 ⇒ 3。
- `npm run type-check` → exit 0；`bash scripts/test.sh --for-task gap-agy-live-probes` → exit 0（host delivery parity OK + 12 passed）。
- 真机读数组 1（compat，agy 1.5.25 `/home/yale/.local/bin/agy`）：exit 0，verdict compatible；bodyBytes `arch-layer-review=19853`、`project-semantics-discovery=3863`（均 ≤24000）；代表与正控均读到 `printmode.go:965] Print mode: expanded slash command "<skill>" (skill)`；fixture workspace `/tmp/archguard-agy-compat-probe-x5iXin`（临时，跑完删除）；argv 原样含 `--sandbox`、`--dangerously-skip-permissions`、`-p=/<skill> Reply with the single token OK and nothing else.`，不含 `--model`。
- 真机读数组 2（mcp-path，隔离 HOME 内用 install-agy-user-scope 真实注册 archguard）：exit 0，verdict compatible；user-level 配置路径 `<tmp-home>/.gemini/config/mcp_config.json`，serverNames=`["archguard"]`，entry=`<archguard checkout>/dist/cli/index.js mcp` 存在；project-scoped `.mcp.json` / `.agents/mcp_config.json` 的 probe server 未出现在 `agy mcp list`（consumed=false）；user-level server spawn cwd = 会话工作区 `/tmp/agy-live-real-gmLzPw/ws`（不是插件目录）；握手 `server/discover` −32601 → `initialize`（protocolVersion 2025-06-18，archguard 1.0.0）→ `notifications/initialized` → `tools/list` = 38 tools，`hasArchguardTool=true`。
- 真机负臂：`PATH=<node dir>`（agy 不在 PATH）重跑两条 probe → 均 exit 3、`verdict=not-evaluated`、`agy.available=false`。

## ADR-007 dark axis

该轴仍暗,理由:本任务新增两条只读真机探针与其测试，不改变产品代码结构或守卫基线，L_D/L_G 无可测读数。
