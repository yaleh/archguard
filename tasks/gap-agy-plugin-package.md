---
id: gap-agy-plugin-package
title: agy 安装包 plugin/agy：两个 canonical skill + strict-JSON mcp_config +
  plugin.json（按测量+证据补全结论，排除 node_modules）
status: ready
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
  - gap-agy-npm-package-form-spike
  - gap-agy-npm-form-proof-completion
---
## Proposal

按两份测量及其证据补全落地 archguard 的 agy 安装包（包根 `plugin/agy/`）：
- `gap-agy-readonly-measurement-spike` 的 `## 包结构决定`（agy 机制）；
- `gap-agy-npm-package-form-spike` 的 `## 结论`（npm 形态包根、tarball、package.json 与 plugin.json 的关系）；
- `gap-agy-npm-form-proof-completion` 的 `## 证据补全`（XDG 隔离、负控制、只读哈希、T2 体积/耗时、T5 agy 原文计数）。

交付物是「可被 `agy plugin install` 安装的插件包」，npm 发布元数据（`package.json`、exact core pin）归 `gap-agy-release-carriers`。

已定的约束：
- portable skill 只带 `plugin/skills/` 的两个：`arch-layer-review`、`project-semantics-discovery`；`.claude/skills/` 里的 4 个不移植。
- 目录名必须与 SKILL.md 的 `name:` 一致（agy `--strict` 规则），不采用 Codex 的 `init → quay-init` 式改名。
- **不新增第三份独立 skill 副本**。archguard 的 agy 包是独立 npm 包，`plugin/skills` 不在包内，symlink 会逃逸包根并被 `agy plugin install` 拒绝（quay I2）。默认提交**真实副本**，由 parity 检查钉住与 `plugin/skills/<name>/SKILL.md` 的 SHA256 一致。
- `plugin/agy/mcp_config.json` 必须是 strict JSON：不带 `//` 或 `/* */` 注释。agy 的 validator 接受注释，但 installer 按 strict JSON 读并静默丢弃声明后仍 exit 0（quay I1）。
- 若 npm-form spike 的 T1/T3 表明包根的 `package.json` 会触发 `--strict` warning（warning 即失败），必须按该结论调整布局（例如把 agy 插件内容放进子目录并在安装时 staging），而不是忽略 warning。
- **node_modules 体积风险**：按 T2 与证据补全的读数决定 `package.json.files`；若 agy 会复制包根 `node_modules/` 且体积/耗时显著，`files` 必须显式排除，且 `npm pack` 产物里不得出现任何 `node_modules/` 路径；不得依赖 agy 自己忽略它。

<!-- dedup-ref -->
两份 spike 与证据补全任务分别产出 agy 机制、npm 形态结论与完整证据；本任务只落地包。安装器在 `gap-agy-user-install-verify`；发布在 `gap-agy-release-carriers`；三宿主 parity 在 `gap-host-contract-single-source`。

## AC

- [ ] `plugin/agy/plugin.json` 存在，声明 `name`（archguard）与 `version`（versionless 在 agy `--strict` 下是失败），其余字段按测量与证据补全的结论；在装有 agy 的机器上运行 `agy plugin validate --strict plugin/agy`（包根含 npm-form spike 决定的 `package.json` 形态），记录 agy 版本与 exit 0
- [ ] `plugin/agy/skills/` 恰好包含 `arch-layer-review` 与 `project-semantics-discovery` 两个目录，目录名与各自 SKILL.md 的 `name:` 相等；`npx vitest run tests/unit/scripts/agy-plugin-package.test.ts` exit 0，新增用例断言名称集合、每个 body ≤ 24000 字节
- [ ] skill 单一源：测试断言 `plugin/agy/skills/<name>/SKILL.md` 与 `plugin/skills/<name>/SKILL.md` 字节 SHA256 相同；若采用 symlink，`readlink -f` 必须指向 `plugin/skills/<name>` 且不得逃逸包根；仓库里不存在第三份独立副本
- [ ] `plugin/agy/mcp_config.json` 用 `JSON.parse` 可解析（含注释即失败），并按 spike 实测的 user-level 兼容形态声明 archguard stdio server；测试断言 server 名为 `archguard`、args 非空、文件不含 `//` 与 `/*` 注释标记
- [ ] 布局与 `package.json` 的 `files` 白名单按 npm-form spike 的 `## 结论` 与 `## 证据补全` 落地；测试断言 `npm pack --dry-run --json`（在包根）包含 `plugin.json`、`mcp_config.json`、两个 skill 的 SKILL.md，且**不含任何 `node_modules/` 路径**
- [ ] 若 T2/证据补全显示 node_modules 被复制且体积/耗时显著，`package.json.files` 必须显式排除 `node_modules/`；测试断言包根即使存在 node_modules 也不被带入 tarball
- [ ] `docs/user-guide/mcp-usage.md` 增加 agy 一节：安装前置、skill 集合、**user-level 注册是必需的**（plugin-level server 的 cwd 是插件目录，archguard 会分析错目录）、以及 `agy mcp list` 的自查命令
- [ ] `npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-agy-plugin-package` 通过

## DoD

不是「文件存在」就算完成。要在本机真实 agy 上运行 `agy plugin validate --strict plugin/agy` 并记录版本与退出码；用 `find plugin/agy/skills -name SKILL.md` 证明恰好两个 skill；用 `sha256sum` 证明包内 skill 与 `plugin/skills/` 同源；用 `node -e "JSON.parse(...)"` 证明 `mcp_config.json` 是 strict JSON；用 `npm pack --dry-run --json` 读到必需文件且无 `node_modules/`；`agy mcp list` 证明当前没有 archguard 注册（安装前基线）。所有布局决定必须引用证据补全任务的读数，不得在 T2 读数缺失时先定结论。若 agy 缺失或未登录，记录 not-evaluated，不把该项写成通过。

## Touches

- tasks/gap-agy-plugin-package.md
- plugin/agy/ (new)
- docs/user-guide/mcp-usage.md
- tests/unit/scripts/agy-plugin-package.test.ts (new)
