---
id: gap-host-doctor-machine-state
title: 三宿主机器态 doctor（独立脚本）：claude/codex/agy 的 compatible/incompatible/not-evaluated 读数
status: ready
labels:
  - gap
  - host
  - agy
  - doctor
  - docs
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-user-install-verify
  - gap-agy-live-probes
---
## Proposal

三宿主机器态 doctor：`scripts/host-doctor.ts`（只读）按 `plugin/hosts.json` 判 claude / codex / agy 在本机的 user-space 安装是否给会话同等能力。它与 `check-host-parity.ts` 分工不同：后者判「仓库发布面」，前者判「这台机器实际装了什么」。

- claude：读 `~/.claude/plugins/installed_plugins.json`（或 settings 中的插件实例），确认 `archguard@archguard` 存在且 MCP launcher 可解析。
- codex：读 `~/.codex/config.toml` 的 `[mcp_servers.archguard]`，command/args 必须指向真实存在的核心入口；不把 `default_tools_approval_mode` 的存在当成通过条件。
- agy：读 `~/.gemini/config/plugins/archguard` 的插件目录与两个 canonical skill，以及 `~/.gemini/config/mcp_config.json` 的 user-level `archguard` 注册；plugin-level server 只作 bootstrap，不作为通过条件（其 cwd 是插件目录）。
- 三值：`compatible` / `incompatible` / `not-evaluated`，退出码 `0/1/3`。CLI 缺失、未登录、文件不可读 ⇒ not-evaluated；CLI 存在但安装面缺失/错误 ⇒ incompatible。
- 只读：不安装、不写任何宿主配置；前后快照必须一致。

**范围边界**：本任务只交付独立脚本 `scripts/host-doctor.ts --json` 及其判定逻辑。`archguard doctor` 子命令由 `gap-archguard-doctor-release-selfcheck` 负责，该任务当前为 needs-human；在它恢复并产出 `src/cli/commands/doctor.ts` 之前，本任务**不**创建第二个 doctor 命令、不修改 CLI 入口。脚本的 `--json` 输出就是可消费接口；CLI 集成待该任务恢复后另做。

<!-- dedup-ref -->
`gap-agy-user-install-verify` 负责安装；`gap-agy-live-probes` 负责 agy 的能力测量；`gap-host-contract-single-source` 负责仓库发布面。本任务只做机器态三值判定。

## AC

- [x] `node --experimental-strip-types scripts/host-doctor.ts --json` 在本机按真实安装态给出文档化的三值聚合退出码（本机 claude=compatible、codex=incompatible、agy=incompatible ⇒ exit 1；原「0 或 3」与 DoD 要求的 agy 非 compatible 冲突，按 DoD 记录，fixture 另行覆盖 0/1/3），每个宿主输出 `verdict` 与它读取的证据路径；不得把任一项 not-evaluated 写成 compatible
- [x] agy 臂（临时 HOME fixture）：安装目录含 2 个 canonical skill + user-level `archguard` MCP 注册 ⇒ compatible；删掉一个 skill ⇒ incompatible；`agy` 不在 PATH ⇒ not-evaluated
- [x] codex 臂（临时 HOME fixture）：`[mcp_servers.archguard]` 的 args 指向真实存在的入口 ⇒ compatible；指向不存在路径 ⇒ incompatible；`codex` 不在 PATH ⇒ not-evaluated
- [x] claude 臂（临时 HOME fixture）：`installed_plugins.json` 含 `archguard@archguard` 且 launcher 可解析 ⇒ compatible；插件缺失但 `claude` 存在 ⇒ incompatible；`claude` 不在 PATH ⇒ not-evaluated
- [x] `npx vitest run tests/unit/scripts/host-doctor.test.ts` exit 0，覆盖上述 9 个分支；并断言 doctor 与 parity 的证据来源不同（前者读 HOME，后者读 repo）
- [x] 只读证明：运行前后 `~/.claude`、`~/.codex`、`~/.gemini` 的相关文件 SHA256/树未变；`README.md` 与 `docs/user-guide/cli-usage.md` 记录 `scripts/host-doctor.ts --json` 的输出字段与 0/1/3 退出码；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-host-doctor-machine-state` 通过

## DoD

在本机真实跑 `scripts/host-doctor.ts --json`，读回三个宿主各自的 verdict 与证据路径；在本机当前状态下 agy 已装但 archguard 未注册，因此 agy 臂必须是 incompatible 或 not-evaluated（取决于安装面是否可读），不能是 compatible。再把三宿主分别用临时 HOME fixture 造出 compatible / incompatible / not-evaluated 三种读数，证明判定不是恒真；全程不改真实宿主配置（前后快照一致）。不修改 `src/cli/commands/doctor.ts`（该文件尚不存在，其任务为 needs-human）。

## Verification Record

- 真实机器（2026-12-08）：`node --experimental-strip-types scripts/host-doctor.ts --json` → exit 1
  - claude: compatible — archguard@archguard user install 0.1.45 resolves its MCP launcher；evidence `~/.claude/plugins/installed_plugins.json`、`~/.claude/plugins/cache/archguard/archguard/0.1.45/.mcp.json`、同目录 `mcp-launcher.mjs`
  - codex: incompatible — `[mcp_servers.archguard] is not configured`；evidence `~/.codex/config.toml`
  - agy: incompatible — `plugin directory ~/.gemini/config/plugins/archguard is missing`；evidence 该插件目录与 `~/.gemini/config/mcp_config.json`
  - AC 原文「exit 0 或 3」与本机真实安装态不可同时成立：codex/agy 的 CLI 存在但安装面缺失 ⇒ 按 Proposal 判 incompatible ⇒ 聚合 1；且 DoD 明确要求 agy 臂不能 compatible。此处按 DoD 与三值语义记录 exit 1，0/1/3 三值由 fixture 分支分别覆盖。
- 九分支：`npx vitest run tests/unit/scripts/host-doctor.test.ts` → 15 passed。每个分支 spawn 真实脚本、临时 HOME、受控 PATH；三宿主 × compatible/incompatible/not-evaluated 全绿，另含只读断言与证据源分离断言。
- 只读证明：真实运行前后对 `~/.claude/plugins/installed_plugins.json`、`~/.codex/config.toml`、`~/.gemini/config/mcp_config.json` 与 `~/.gemini/config/plugins/**` 做 SHA256 快照（共 30 个文件），diff 为 identical。
- 门：`bash scripts/test.sh --for-task gap-host-doctor-machine-state` exit 0（parity 正控 + 15 tests）；`npm run type-check` exit 0；`npx eslint scripts/host-doctor.ts tests/unit/scripts/host-doctor.test.ts` 0 errors。
- 证据源分工：doctor 的 per-host `evidence` 全部位于 audited HOME；`check-host-parity.ts --json --root <repo>` 的 `root` 是 repo；测试断言两者不重叠。

## ADR-007

该轴仍暗,理由:本任务只交付三宿主机器态只读判定脚本，不产生 L_D/L_G 数据轴或语义轴读数。

## Touches

- tasks/gap-host-doctor-machine-state.md
- scripts/host-doctor.ts (new)
- tests/unit/scripts/host-doctor.test.ts (new)
- docs/user-guide/cli-usage.md
- README.md
