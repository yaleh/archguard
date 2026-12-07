---
id: gap-agy-release-carriers
title: agy npm 包发布链：8 版本载体 + 2 core pin + publish + 从 tarball 安装并读 agy 原文 + 排除
  node_modules
status: ready
labels:
  - gap
  - agy
  - release
  - build
  - docs
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-plugin-package
  - gap-host-contract-single-source
  - gap-agy-user-install-verify
---
## Proposal

新增 agy 的 npm 交付通道。用户已决定：**新增 npm 包**；不照搬 quay 的 `dist-plugin` orphan 分支模型，也不改变 archguard 现有的 npm publish 模型。可迁移的是 quay 的「版本载体单表 + 生成器 + 判官 + mutation 用例」与「发布件 fail-closed 断言 / 从已发布产物安装验证」，不是它的发布通道。

- 新包 `@yalehwang/archguard-agy-plugin`（`plugin/agy/package.json`），依赖核心 `@yalehwang/archguard` 的 exact version（与 Claude 插件同一 pin 规则）。包布局与 `files` 白名单以 `gap-agy-npm-package-form-spike` 的 `## 结论` 为准。
- 版本载体扩容。现有 6 个 `.version` + 第 7 个 Claude 插件 core pin；本任务再加三项：
  - `plugin/agy/plugin.json` `.version`（agy `--strict` 把 versionless 当失败）；
  - `plugin/agy/package.json` `.version`；
  - `plugin/agy/package.json` `.dependencies["@yalehwang/archguard"]`（第二个 exact pin）。
  生成器 `sync-version-carriers.mjs` / `sync-plugin-core-pin.mjs` 同步写这三项；判官 `check-version-carriers.sh` 逐一比对，并加 mutation 用例（只改 agy carrier 不改 `VERSION` ⇒ 红）。
- `publish.yml` 在 core 与 Claude 插件之后发布 agy 包（OIDC，无 token）。
- `verify-release-install.sh` 装三个包并校验每个的版本，以及 agy 包内两个 skill 的存在。**agy 的安装输入必须是 `npm pack` 产出的 tarball 解包目录，不是 checkout**：从 checkout 安装会让「repo 树绿、tarball 缺文件、安装后红」这一类问题不可见（quay I8）。安装后在临时 HOME 回读 **`agy plugin list` 的原文行**，分别取 skills 数与 MCP server 数（两个量分开），保留原始输出片段；不得用安装脚本 summary 代替。期望 skills=2、MCP server=1；agy 缺失 ⇒ exit 3，不是 0。
- 发布件 fail-closed 断言：`npm pack --dry-run --json` 对 `plugin/agy` 必须包含 `plugin.json`、`mcp_config.json` 与两个 skill 的 `SKILL.md`，且**不含任何 `node_modules/` 路径**（防 npm 形态安装把整棵依赖树带进插件目录）。
- `record-release-run.mjs` 增加 `--agy-plugin-publish` 列；`check-release-ledger.sh` 仍要求原有三列 success（不改 AC-005 语义），agy 列作为附加读数由本任务的新用例核对。

<!-- dedup-ref -->
`gap-agy-plugin-package` 产出包内容；`gap-agy-user-install-verify` 产出可复用的安装入口。本任务只加 npm 元数据、版本载体与发布/安装验证。`gap-archguard-doctor-release-selfcheck` 是符号自检，不覆盖版本载体与安装。

## AC

- [x] `plugin/agy/package.json` 存在，`name` 为 `@yalehwang/archguard-agy-plugin`，`.dependencies["@yalehwang/archguard"]` 是 exact version（无 `^`/`~`）；`node scripts/sync-version-carriers.mjs --check` 与 `node scripts/sync-plugin-core-pin.mjs --check` 都 exit 0，`bash scripts/check-version-carriers.sh` exit 0
- [x] mutation 用例：`npx vitest run tests/unit/scripts/version-carriers-check.test.ts` exit 0，新增用例只改 `plugin/agy/plugin.json`（或 `plugin/agy/package.json`）的 version、保持 `VERSION` 不变 ⇒ `check-version-carriers.sh` exit 1 且 `CAUSE=version-carriers-disagree`；只改 agy 包 core pin ⇒ exit 1 且 `CAUSE=plugin-core-dependency-not-exact`
- [x] `.github/workflows/publish.yml` 在 core 与 Claude 插件 publish 之后包含 agy 包的 `npm publish --provenance --access public`；`tests/unit/scripts/release-workflow.test.ts` 用 js-yaml 解析并断言步骤顺序与命令
- [x] `bash scripts/verify-release-install.sh 9.9.9 --dry-run` 输出三个包的安装计划（core / Claude 插件 / agy 插件）；同一测试文件断言三个包名都出现，且 `install-verify=` 标记仍输出
- [x] `verify-release-install.sh` 的 agy 步骤以 `npm pack` 产物为输入：`npx vitest run tests/unit/scripts/release-install-verify.test.ts` exit 0，断言脚本与测试 fixture 不把 checkout 路径当安装源；tarball 缺一个 skill 的 fixture ⇒ exit 1；`agy` 不在 PATH ⇒ exit 3
- [x] `verify-release-install.sh` 的 agy 判定解析 `agy plugin list` 原文：测试断言它分别取 skills 数与 MCP server 数、保留原始输出片段、且不读取安装脚本自己打印的 summary；fixture 中 skills=2/MCP=1 ⇒ 0，skills=1/MCP=1 ⇒ 1
- [x] `npm pack --dry-run --json`（在 `plugin/agy` 下）包含 `plugin.json`、`mcp_config.json`、`skills/arch-layer-review/SKILL.md`、`skills/project-semantics-discovery/SKILL.md`，且不含任何 `node_modules/` 路径；缺任一必需文件或多出 node_modules 的 fixture 让发布自检 exit 1（测试断言）
- [x] `node scripts/record-release-run.mjs --tag v9.9.9 --cli-publish success --plugin-publish success --install-verify success --agy-plugin-publish success` 写入含该列的一行；`tests/unit/scripts/release-run-ledger.test.ts` 断言旧的三列行仍能通过 `check-release-ledger.sh`（AC-005 不被收紧或放宽）
- [x] `README.md` 的发布/安装章节补 agy 包；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-agy-release-carriers` 通过

## DoD

不是「加了 publish 步骤」。要在一个临时 worktree 里用 `scripts/release.sh` 的同一组载体生成器跑一次 dry 版本同步，读回 8 个 `.version` 与 2 个 core pin 全部等于目标版本；再把 agy carrier 单独改旧，真实看到 `check-version-carriers.sh` 以 `CAUSE=version-carriers-disagree` 变红。对 `plugin/agy` 真实跑 `npm pack`，记录 tarball SHA256 与文件清单（必须无 node_modules）；把它解包到临时目录、在临时 HOME 里安装，回读 `agy plugin list` 原文，分别读出 skills=2 与 MCP server=1——证明安装验证用的是发布产物、且计数来自 agy 自己。最后在 dry-run 模式读 `verify-release-install.sh` 的三包计划。

## Touches

- tasks/gap-agy-release-carriers.md
- plugin/agy/package.json (new)
- scripts/sync-version-carriers.mjs
- scripts/check-version-carriers.sh
- scripts/sync-plugin-core-pin.mjs
- scripts/release.sh
- scripts/verify-release-install.sh
- scripts/record-release-run.mjs
- scripts/check-release-ledger.sh
- .github/workflows/publish.yml
- tests/unit/scripts/version-carriers-check.test.ts
- tests/unit/scripts/release-run-ledger.test.ts
- tests/unit/scripts/release-workflow.test.ts
- tests/unit/scripts/release-install-verify.test.ts (new)
- README.md

## 验证记录

- AC1：`node scripts/sync-version-carriers.mjs --check` → exit 0（`all carriers == 0.1.45`）；`node scripts/sync-plugin-core-pin.mjs --check` → exit 0（`plugin core pin ok: 0.1.45 (plugin/package.json)` 与 `... (plugin/agy/package.json)`）；`bash scripts/check-version-carriers.sh` → exit 0。`plugin/agy/package.json` name=`@yalehwang/archguard-agy-plugin`，pin=`0.1.45`（exact，无 `^`/`~`）。两个新 `.version` 载体在 agy 包成对存在时生效；历史 fixture 无 agy 包时按旧语义跳过（不破坏既有回归契约）。
- AC2：`npx vitest run tests/unit/scripts/version-carriers-check.test.ts` → 31 passed。mutation 实测：只把 `plugin/agy/plugin.json` 的 version 改 0.0.1、VERSION 保持 9.9.9 ⇒ exit 1 `CAUSE=version-carriers-disagree`（`{'plugin/agy/plugin.json': '0.0.1'}`）；只把 agy core pin 改 0.0.1 ⇒ exit 1 `CAUSE=plugin-core-dependency-not-exact`；`^`/`~` 同样拒绝。
- AC3：`npx vitest run tests/unit/scripts/release-workflow.test.ts` → 15 passed；js-yaml 解析 `publish.yml`，步骤顺序 core < Claude plugin < agy plugin，三个 publish run 均含 `npm publish --provenance --access public`。
- AC4：`bash scripts/verify-release-install.sh 9.9.9 --dry-run` → exit 0，输出三包计划（`@yalehwang/archguard` / `@yalehwang/archguard-claude-plugin` / `@yalehwang/archguard-agy-plugin`），末行 `install-verify=success`；release-workflow.test.ts 与 release-install-verify.test.ts 都断言三包名与 marker。
- AC5/AC6：`npx vitest run tests/unit/scripts/release-install-verify.test.ts` → 7 passed。安装源是 `npm pack` 后解包的 `.../package`（断言不等于 fixture 包根）；agy 原文 skills=2/MCP=1 ⇒ exit 0；原文 1 skill ⇒ exit 1（保留 `Components: 1 skill, 1 MCP server` 片段）；tarball 缺一个 skill ⇒ 发布自检 exit 1；files 白名单含 node_modules ⇒ exit 1；agy 不在 PATH ⇒ exit 3。shim 的 installer summary 故意报 9 skills / 9 MCP，脚本仍以 `agy plugin list` 原文判定（exit 0 证明不读 summary）。
- AC7：`plugin/agy` 下 `npm pack --dry-run --json` entryCount=9，含 `plugin.json`、`mcp_config.json`、两个 `SKILL.md`，`node_modules/` 路径 0。
- AC8：`node scripts/record-release-run.mjs --tag v9.9.9 --cli-publish success --plugin-publish success --install-verify success --agy-plugin-publish success --ledger <tmp>` → exit 0，行内含 `agy-plugin-publish`；`check-release-ledger.sh` 对该行 exit 0；旧三列行与 `agy-plugin-publish=failure` 行仍 exit 0（AC-005 不收紧/不放宽）。
- AC9：README「Using with agy → Releasing the agy package」补发布/安装说明；`npm run type-check` → exit 0；`bash scripts/test.sh --for-task gap-agy-release-carriers` → exit 0（host delivery parity OK + 4 files / 79 tests passed）。全量 suite 由机械 fan-in 执行。
- DoD（dry 版本同步）：在 scratch 载体树上用 `release.sh` 同一组生成器（`sync-version-carriers.mjs --from-package` + `sync-plugin-core-pin.mjs --from-package`）同步到 9.9.9，读回 8 个 `.version` 全部 = 9.9.9（`package.json`、`package-lock.json`、`package-lock.json#packages[""]`、`.claude-plugin/marketplace.json`、`plugin/package.json`、`plugin/.claude-plugin/plugin.json`、`plugin/agy/package.json`、`plugin/agy/plugin.json`）与 2 个 core pin 全部 = 9.9.9；`check-version-carriers.sh` exit 0。单独把 `plugin/agy/plugin.json` 改旧 ⇒ `CAUSE=version-carriers-disagree` exit 1；恢复后 exit 0。
- DoD（真实 tarball）：`plugin/agy` 真实 `npm pack` → `yalehwang-archguard-agy-plugin-0.1.45.tgz`，size=22698 / unpackedSize=75329 / entryCount=9，SHA256=`ff92f57a9c270e784aa32e196f9b4158e1f603dda68658faa30dd80b26481f77`；tar 列表 9 项，无 `node_modules/`。解包到临时目录，在隔离临时 HOME 用真实 agy 1.5.25 `plugin install`（exit 0），`agy plugin list` 原文 `- archguard (enabled, 0.1.45)` / `Components: 2 skills, 1 MCP server`；安装副本无 node_modules；真实 `~/.gemini` 未被触碰（全程 HOME/XDG 指向 scratch）。
- DoD（dry-run 三包计划）：`bash scripts/verify-release-install.sh 9.9.9 --dry-run` 输出 core / claude / agy 三行计划与 `agy payload: 4 required paths, no node_modules/`，末行 `install-verify=success`。
- 顺带修正：`scripts/release.sh` 的 `FILES` 加入两个 agy 清单，否则 release commit 不会带上同步后的 agy 载体（已加入 `## Touches`）；对无 agy 包的历史 fixture 因 `[ -f ... ] || continue` 保持兼容。
该轴仍暗,理由:发布/安装链路任务不产生 L_D/L_G 架构读数，验证面是版本载体一致性、tarball 负载与 agy 原文计数。