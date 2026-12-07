---
id: gap-host-doctor-machine-state
title: 三宿主机器态 doctor：claude/codex/agy 的 compatible/incompatible/not-evaluated
  读数并接入 archguard doctor --json
status: todo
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
  - gap-archguard-doctor-release-selfcheck
---
## Proposal

三宿主机器态 doctor：`scripts/host-doctor.ts`（只读）按 `plugin/hosts.json` 判 claude / codex / agy 在本机的 user-space 安装是否给会话同等能力。它与 `check-host-parity.ts` 分工不同：后者判「仓库发布面」，前者判「这台机器实际装了什么」。

- claude：读 `~/.claude/plugins/installed_plugins.json`（或 settings 中的插件实例），确认 `archguard@archguard` 存在且 MCP launcher 可解析。
- codex：读 `~/.codex/config.toml` 的 `[mcp_servers.archguard]`，command/args 必须指向真实存在的核心入口；不把 `default_tools_approval_mode` 的存在当成通过条件。
- agy：读 `~/.gemini/config/plugins/archguard` 的插件目录与两个 canonical skill，以及 `~/.gemini/config/mcp_config.json` 的 user-level `archguard` 注册；plugin-level server 只作 bootstrap，不作为通过条件（其 cwd 是插件目录）。
- 三值：`compatible` / `incompatible` / `not-evaluated`，退出码 `0/1/3`。CLI 缺失、未登录、文件不可读 ⇒ not-evaluated；CLI 存在但安装面缺失/错误 ⇒ incompatible。
- 只读：不安装、不写任何宿主配置；前后快照必须一致。
- 接入 `archguard doctor --json`：新增 `hosts` 键，复用同一个纯判定函数（`gap-archguard-doctor-release-selfcheck` 已建立 doctor 骨架）。

<!-- dedup-ref -->
`gap-agy-user-install-verify` 负责安装；`gap-agy-live-probes` 负责 agy 的能力测量；`gap-host-contract-single-source` 负责仓库发布面。本任务只做机器态三值判定与 doctor 集成。

## AC

- [ ] `node --experimental-strip-types scripts/host-doctor.ts --json` 在本机 exit 0 或 3（按真实安装态），每个宿主输出 `verdict` 与它读取的证据路径；不得把任一项 not-evaluated 写成 compatible
- [ ] agy 臂（临时 HOME fixture）：安装目录含 2 个 canonical skill + user-level `archguard` MCP 注册 ⇒ compatible；删掉一个 skill ⇒ incompatible；`agy` 不在 PATH ⇒ not-evaluated
- [ ] codex 臂（临时 HOME fixture）：`[mcp_servers.archguard]` 的 args 指向真实存在的入口 ⇒ compatible；指向不存在路径 ⇒ incompatible；`codex` 不在 PATH ⇒ not-evaluated
- [ ] claude 臂（临时 HOME fixture）：`installed_plugins.json` 含 `archguard@archguard` 且 launcher 可解析 ⇒ compatible；插件缺失但 `claude` 存在 ⇒ incompatible；`claude` 不在 PATH ⇒ not-evaluated
- [ ] `npx vitest run tests/unit/scripts/host-doctor.test.ts` exit 0，覆盖上述 9 个分支；并断言 doctor 与 parity 的证据来源不同（前者读 HOME，后者读 repo）
- [ ] `node dist/cli/index.js doctor --json` 的输出新增 `hosts` 键，含三个宿主 verdict；fixture HOME 下 agy 缺失时该臂为 `not-evaluated` 且整体退出码按 0/1/3 规则
- [ ] 只读证明：运行前后 `~/.claude`、`~/.codex`、`~/.gemini` 的相关文件 SHA256/树未变；`README.md` 与 `docs/user-guide/cli-usage.md` 补 `doctor --json` 的 hosts 字段；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-host-doctor-machine-state` 通过

## DoD

在本机真实跑 `scripts/host-doctor.ts --json` 与 `node dist/cli/index.js doctor --json`，读回三个宿主各自的 verdict 与证据路径；在本机当前状态下 agy 已装但 archguard 未注册，因此 agy 臂必须是 incompatible 或 not-evaluated（取决于安装面是否可读），不能是 compatible。再把三宿主分别用临时 HOME fixture 造出 compatible / incompatible / not-evaluated 三种读数，证明判定不是恒真；全程不改真实宿主配置（前后快照一致）。

## Touches

- tasks/gap-host-doctor-machine-state.md
- scripts/host-doctor.ts (new)
- tests/unit/scripts/host-doctor.test.ts (new)
- src/cli/commands/doctor.ts
- docs/user-guide/cli-usage.md
- README.md
