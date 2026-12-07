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

- [x] `plugin/agy/plugin.json` 存在，声明 `name`（archguard）与 `version`（versionless 在 agy `--strict` 下是失败），其余字段按测量与证据补全的结论；在装有 agy 的机器上运行 `agy plugin validate --strict plugin/agy`（包根含 npm-form spike 决定的 `package.json` 形态），记录 agy 版本与 exit 0
- [x] `plugin/agy/skills/` 恰好包含 `arch-layer-review` 与 `project-semantics-discovery` 两个目录，目录名与各自 SKILL.md 的 `name:` 相等；`npx vitest run tests/unit/scripts/agy-plugin-package.test.ts` exit 0，新增用例断言名称集合、每个 body ≤ 24000 字节
- [x] skill 单一源：测试断言 `plugin/agy/skills/<name>/SKILL.md` 与 `plugin/skills/<name>/SKILL.md` 字节 SHA256 相同；若采用 symlink，`readlink -f` 必须指向 `plugin/skills/<name>` 且不得逃逸包根；仓库里不存在第三份独立副本
- [x] `plugin/agy/mcp_config.json` 用 `JSON.parse` 可解析（含注释即失败），并按 spike 实测的 user-level 兼容形态声明 archguard stdio server；测试断言 server 名为 `archguard`、args 非空、文件不含 `//` 与 `/*` 注释标记
- [x] 布局与 `package.json` 的 `files` 白名单按 npm-form spike 的 `## 结论` 与 `## 证据补全` 落地；测试断言 `npm pack --dry-run --json`（在包根）包含 `plugin.json`、`mcp_config.json`、两个 skill 的 SKILL.md，且**不含任何 `node_modules/` 路径**
- [x] 若 T2/证据补全显示 node_modules 被复制且体积/耗时显著，`package.json.files` 必须显式排除 `node_modules/`；测试断言包根即使存在 node_modules 也不被带入 tarball
- [x] `docs/user-guide/mcp-usage.md` 增加 agy 一节：安装前置、skill 集合、**user-level 注册是必需的**（plugin-level server 的 cwd 是插件目录，archguard 会分析错目录）、以及 `agy mcp list` 的自查命令
- [x] `npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-agy-plugin-package` 通过

## DoD

不是「文件存在」就算完成。要在本机真实 agy 上运行 `agy plugin validate --strict plugin/agy` 并记录版本与退出码；用 `find plugin/agy/skills -name SKILL.md` 证明恰好两个 skill；用 `sha256sum` 证明包内 skill 与 `plugin/skills/` 同源；用 `node -e "JSON.parse(...)"` 证明 `mcp_config.json` 是 strict JSON；用 `npm pack --dry-run --json` 读到必需文件且无 `node_modules/`；`agy mcp list` 证明当前没有 archguard 注册（安装前基线）。所有布局决定必须引用证据补全任务的读数，不得在 T2 读数缺失时先定结论。若 agy 缺失或未登录，记录 not-evaluated，不把该项写成通过。

## 验证记录

本任务实现于 worktree `task/gap-agy-plugin-package`（基线 develop `90851485`），提交 `d1ddf1fa`。包结构严格按
`agy-host-support-spike.md` 的 `## 包结构决定` 与 `agy-npm-package-form-spike.md` 的 `## 结论` / `## 证据补全` 落地：
真实副本（非 symlink）、canonical 目录名、strict JSON、`files: ["plugin.json","mcp_config.json","skills/"]`。

读数（原始命令在 worktree 内执行，agy = `/home/yale/.local/bin/agy`）：

- **agy 版本**：`agy --version` → `1.5.25`。
- **strict validate**：`agy plugin validate plugin/agy --strict` → exit `0`，输出
  `skills 2 · agents 0 · rules 0 · hooks 0 · mcpServers 1 · sidecars 0`，唯一 finding 是
  `· plugin.json: no logo`（note 非 warning，`--strict` 下不失败）。包根同时含
  `package.json`（npm 形态），未产生 unknown-field/npm warning（与 npm-form spike C1 一致）。
- **skill 目录**：`find plugin/agy/skills -maxdepth 1 -mindepth 1 -type d` → 恰好
  `arch-layer-review`、`project-semantics-discovery`；两者 SKILL.md 的 `name:` 分别等于目录名。
- **body 字节**：`arch-layer-review` body=`18750` B（总 `19302` B）；
  `project-semantics-discovery` body=`2710` B（总 `3127` B）——均 ≤ 24000 B 上限。
- **单一源 SHA256**：`plugin/skills/<name>/SKILL.md` 与 `plugin/agy/skills/<name>/SKILL.md` 相同：
  `arch-layer-review` = `e9677a27…548211`，`project-semantics-discovery` = `29c13f54…27e0dd`；
  测试并断言两个 skill 目录下**全部**文件（含 references）逐字节一致，且仓库中所有同名 SKILL.md
  副本都与 canonical 同 SHA（不存在独立/漂移的第三份）。
- **mcp_config.json**：`JSON.parse` 成功，`mcpServers` 仅 `archguard`，
  `args = ["/opt/archguard/dist/cli/index.js","mcp"]`（非空；安装器按测量结论覆写为真实绝对路径）；
  原文不含 `//`、`/*`（测试断言）。
- **npm tarball**：在 `plugin/agy` 运行 `npm pack --dry-run --json` → `entryCount=9`，包含
  `plugin.json`、`mcp_config.json`、两个 `SKILL.md` 及 4 个 references 文件；
  `node_modules/` 路径计数 `0`。测试另在复制出的包根里注入合成 `node_modules/` 后重跑，产物同样无
  `node_modules/` 路径。
- **安装前 MCP 基线**：`agy mcp list` → 仅 `quay`（`node /home/yale/.local/share/quay/quay.js mcp`），
  无 `archguard`；证明本任务未在真实宿主注册 MCP（`agy plugin install` 归 `gap-agy-user-install-verify`）。
- **门**：`npm run type-check` exit `0`；`bash scripts/test.sh --for-task gap-agy-plugin-package`
  → `tests/unit/scripts/agy-plugin-package.test.ts` 14 passed，exit `0`。

注：`plugin/agy/skills/arch-layer-review/references/archguard-selfreview-example-output.json` 命中
`.gitignore:53 archguard*.json`，已按仓库既有做法 `git add -f` 纳入提交；`git ls-files plugin/agy`
为 9 个文件，工作树干净。

## ADR-007 dark axis

该轴仍暗,理由:本任务只新增 agy 插件包（JSON/技能副本）与测试/用户文档，未改 src/ 代码或模块依赖，L_D/L_G 无可测增量。

## Touches

- tasks/gap-agy-plugin-package.md
- plugin/agy/ (new)
- docs/user-guide/mcp-usage.md
- tests/unit/scripts/agy-plugin-package.test.ts (new)
