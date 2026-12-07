---
id: gap-agy-plugin-package
title: agy 安装包 plugin/agy：两个 canonical skill + mcp_config + plugin.json（按 spike 结构决定）
status: todo
labels:
  - gap
  - agy
  - plugin
  - docs
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-readonly-measurement-spike
---
## Proposal

按 `gap-agy-readonly-measurement-spike` 的 `## 包结构决定` 落地 archguard 的 agy 安装包（包根 `plugin/agy/`）。交付物是「可被 `agy plugin install` 安装的插件包」，npm 发布元数据（`package.json`、exact core pin）归 `gap-agy-release-carriers`。

已定的约束：
- portable skill 只带 `plugin/skills/` 的两个：`arch-layer-review`、`project-semantics-discovery`；`.claude/skills/` 里的 4 个不移植。
- 目录名必须与 SKILL.md 的 `name:` 一致（agy `--strict` 规则），不采用 Codex 的 `init → quay-init` 式改名。
- 不新增第三份 skill 副本：要么 symlink 到 `plugin/skills/`，要么由安装步骤从单一源生成；具体形式以 spike 的实测为准。

<!-- dedup-ref -->
`gap-agy-readonly-measurement-spike` 产出测量与结构决定；本任务只落地包。安装器在 `gap-agy-user-install-verify`；发布在 `gap-agy-release-carriers`。

## AC

- [ ] `plugin/agy/plugin.json` 存在，声明 `name`（archguard）与 `version`，其余字段按 spike 的 `## 包结构决定`；在装有 agy 的机器上运行 `agy plugin validate --strict plugin/agy`，记录 agy 版本与 exit 0
- [ ] `plugin/agy/skills/` 恰好包含 `arch-layer-review` 与 `project-semantics-discovery` 两个目录，目录名与各自 SKILL.md 的 `name:` 相等；`npx vitest run tests/unit/scripts/agy-plugin-package.test.ts` exit 0，新增用例断言名称集合、每个 body ≤ 24000 字节
- [ ] skill 单一源：测试断言 `plugin/agy/skills/<name>/SKILL.md` 与 `plugin/skills/<name>/SKILL.md` 要么是同一 symlink 目标，要么字节 SHA 相同；仓库里不存在第三份独立副本
- [ ] `plugin/agy/mcp_config.json` 存在且是合法 JSON，按 spike 实测的 user-level 兼容形态声明 archguard stdio server（`node` + 运行入口）；测试断言 server 名为 `archguard` 且 args 非空
- [ ] `docs/user-guide/mcp-usage.md` 增加 agy 一节：安装前置、skill 集合、**user-level 注册是必需的**（plugin-level server 的 cwd 是插件目录，archguard 会分析错目录）、以及 `agy mcp list` 的自查命令
- [ ] `npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-agy-plugin-package` 通过

## DoD

不是「文件存在」就算完成。要在本机真实 agy 上运行 `agy plugin validate --strict plugin/agy` 并记录版本与退出码；用 `find plugin/agy/skills -name SKILL.md` 证明恰好两个 skill；用 `sha256sum` 或 `readlink -f` 证明包内 skill 与 `plugin/skills/` 同源；`agy mcp list` 证明当前没有 archguard 注册（安装前基线），为后续安装任务留出可比较的读数。若 agy 缺失或未登录，记录 not-evaluated，不把该项写成通过。

## Touches

- tasks/gap-agy-plugin-package.md
- plugin/agy/ (new)
- docs/user-guide/mcp-usage.md
- tests/unit/scripts/agy-plugin-package.test.ts (new)
