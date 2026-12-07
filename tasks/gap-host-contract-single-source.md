---
id: gap-host-contract-single-source
title: 三宿主交付契约单一来源 plugin/hosts.json + Host mapping + 仓内 parity 检查接入静态门
status: ready
labels:
  - gap
  - host
  - plugin
  - static-gate
  - docs
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-plugin-package
---
## Proposal

把「同一能力在三个宿主各交付一遍」收敛成一份可检查的声明，消除已经存在的双份 skill 源。

- 新增 `plugin/hosts.json`（唯一声明）：`claude` / `codex` / `agy` 三个宿主；`portableSkills` 只有 `arch-layer-review`、`project-semantics-discovery` 两个；`hostOnlySkills` 列出 `.claude/skills/` 的四个（cognitive-analysis、cognitive-prep、feature-to-issues、refactoring-lifecycle-management）及其不移植理由；每个宿主声明 `skills.delivery`、`mcp.kind`、`userInstall`、`verify`。agy 条目指向 `plugin/agy/`，声明 `skillBodyLimitBytes: 24000`，并声明 MCP 只支持 user-level（plugin-level 的 cwd 是安装目录，看不到工作区）。
- 每个 portable SKILL.md 必须带 `## Host mapping` 一节，覆盖 `claude` / `codex` / `agy` 三个宿主；这是 quay 的 `hostMappingCoversAllHosts` 对应物，防止「技能能装但宿主调用语法没写」。
- 新增 `scripts/check-host-parity.ts`（只读、三值）：按声明检查每个宿主包是否带齐 skill、目录名是否与 `name:` 一致、body 是否 ≤ 24000、`## Host mapping` 是否覆盖三宿主、MCP 声明文件是否存在；`.agents/skills/<name>` 与 `plugin/skills/<name>` 的 SKILL.md 必须字节一致（前者是 workspace 发现面，后者是插件包源）。
- 接进静态门：`scripts/test.sh` 在跑 vitest 前执行 parity 检查，让每次全量 suite / scoped gate 都看到漂移；检查器红即 suite 红。
- 本任务不搬目录、不引入 symlink；先把双份源用字节一致性钉住，避免大改现有发现路径。

<!-- dedup-ref -->
`gap-agy-plugin-package` 产出 `plugin/agy/`；本任务把它纳入三宿主声明与仓内 parity 检查。`gap-agy-user-install-verify` 与 `gap-host-doctor-machine-state` 分别覆盖机器安装态与机器读数。

## AC

- [x] `plugin/hosts.json` 是合法 JSON，含恰好 3 个宿主；`portableSkills` 恰为 `arch-layer-review` 与 `project-semantics-discovery`；`hostOnlySkills` 恰为 `.claude/skills/` 的 4 个且每个有非空理由；agy 条目含 `skillBodyLimitBytes: 24000`、MCP kind 为 user-level、包路径指向 `plugin/agy/`
- [x] `node --experimental-strip-types scripts/check-host-parity.ts --json` 在本仓 exit 0，输出每个宿主的 skill 存在性、名称一致性、body 字节数、Host mapping 覆盖；`npx vitest run tests/unit/scripts/host-parity-check.test.ts` exit 0
- [x] 负对照（同一测试文件，fixture 仓）：缺一个声明 skill ⇒ exit 1；body 超过 24000 字节 ⇒ exit 1；缺 `mcp_config.json` ⇒ exit 1；某个 portable SKILL.md 的 `## Host mapping` 少一个宿主 ⇒ exit 1；`hosts.json` 不可读 ⇒ exit 3（不是 1、更不是 0）
- [x] 双源一致：检查器断言 `.agents/skills/<name>/SKILL.md` 与 `plugin/skills/<name>/SKILL.md` 的 SHA256 相同；`plugin/agy/skills/<name>` 若为 symlink，`readlink -f` 必须指向 `plugin/skills/<name>`，若为副本则 SHA256 相同；fixture 中改一个字节 ⇒ 检查器 exit 1
- [x] 静态门接线：`scripts/test.sh` 在 vitest 之前执行 `check-host-parity.ts`；`tests/unit/scripts/host-parity-check.test.ts` 断言该调用存在，且检查器非零时 suite 非零
- [x] `README.md` 增加三宿主交付说明（Claude plugin / Codex user MCP / agy package）；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-host-contract-single-source` 通过

## DoD

不是「多了一个 JSON」。要在本仓真实跑 `check-host-parity.ts --json` 并读到三个宿主各自的 skill 列表、body 字节数与 Host mapping 覆盖，且 `.agents/skills` 与 `plugin/skills` 的 SHA 逐项相等；再用一个临时 fixture 仓真实制造「缺 skill / 超 24000 / 缺 MCP / Host mapping 缺宿主」四种红，分别看到 exit 1；把 `hosts.json` 改成坏 JSON 看到 exit 3。最后跑一次完整的 `bash scripts/test.sh`，确认 parity 检查真的在 vitest 之前执行。

## ADR-007 dark axis

该轴仍暗,理由:本任务只收敛三宿主交付声明、只读 parity 检查与 skill/README 文档，未改动 src/ 下任何源文件，ArchGuard 的程序/依赖图前后一致。

## Touches

- tasks/gap-host-contract-single-source.md
- plugin/hosts.json (new)
- scripts/check-host-parity.ts (new)
- tests/unit/scripts/host-parity-check.test.ts (new)
- scripts/test.sh
- .agents/skills/arch-layer-review/SKILL.md
- .agents/skills/project-semantics-discovery/SKILL.md
- plugin/skills/arch-layer-review/SKILL.md
- plugin/skills/project-semantics-discovery/SKILL.md
- plugin/agy/skills/arch-layer-review/SKILL.md
- plugin/agy/skills/project-semantics-discovery/SKILL.md
- README.md
