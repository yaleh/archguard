---
id: gap-agy-user-install-verify
title: agy 安装入口 install-agy-user-scope：staging 解引用+排除 node_modules + user-level
  MCP + strict-JSON/agy 原文回读 + 三值
status: ready
labels:
  - gap
  - agy
  - install
  - docs
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-plugin-package
  - gap-host-contract-single-source
---
## Proposal

给 agy 一个**可重复、可验证、默认只动自己创建的状态**的安装入口：`scripts/install-agy-user-scope.sh`（薄包装）+ `scripts/install-agy-user-scope.mjs`（实现）。

行为：
- 默认 install：把 `plugin/agy/` 复制到临时 staging（`cp -RL` 解引用 symlink，agy 拒绝逃出插件根的链接；**staging 必须排除 `node_modules/`**，否则从开发检出安装会把整棵依赖树复制进插件目录）→ `agy plugin install <staging>` → 以 **user-level** 方式注册 archguard MCP（`agy mcp add`，仅当 `agy mcp list` 中不存在）→ 用与 `--verify` 相同的读数判结果。
- 为什么必须 user-level：agy 的 plugin-level server 以插件安装目录为 cwd，user-level server 继承会话 cwd；archguard 的 MCP 需要工作区作为分析对象，plugin-level 会分析错目录。
- 解析真实 core 入口（与 `install-codex-user-scope.mjs` 同一思路：`--archguard-root` / `$ARCHGUARD_INSTALL_ROOT` / `npm root -g`），把绝对路径写进安装副本的 `mcp_config.json`，不写 `~` 形态的死路径。
- **strict JSON 回读**：agy 的 validator 接受注释，但 installer 按 strict JSON 读并静默丢弃声明后仍 exit 0（quay 的 I1 事故）。安装器必须在安装后读回安装态声明，确认它可 `JSON.parse` 且点名 `archguard` server；否则判 1 而不是放行。
- **计数取自 agy**：`--verify` 除读安装目录外，还必须解析 `agy plugin list` 的原文行，分别取 skills 数与 MCP server 数（两者是两个量，不用一个正则一起匹配），并保留原始输出片段；不得只信安装脚本自己打印的 summary。
- 模式：`--dry-run` 只打印命令、零写；`--verify` 判已有安装；`--uninstall` 只卸载 plugin，默认**不删除** pre-existing user-level MCP 注册；`--unregister` 才删自己注册的。
- 三值退出：0 = 全部读数通过；1 = 有读数不一致；2 = 用法错误；3 = 无法评估（agy 缺失、目录不可读、core 入口解析不到）。

测试用 fake `agy` shim + 临时 HOME，绝不改真实 `~/.gemini`；真机安装读数留给探针任务。

<!-- dedup-ref -->
`gap-agy-plugin-package` 产出包；本任务只写安装/验证入口。真机探针在 `gap-agy-live-probes`；发布在 `gap-agy-release-carriers`。

## AC

- [x] `--dry-run` 在临时 HOME + fake agy shim 下打印将执行的命令并 exit 0；`npx vitest run tests/unit/scripts/install-agy-user-scope.test.ts` 断言临时 HOME 下 `plugins/` 与 `mcp_config.json` 的树与字节均未变化，且 shim 记录中没有 `plugin install` / `mcp add`
- [x] install 路径：fake 已安装包（2 个 canonical skill + MCP 声明）下 `--verify` exit 0；删掉一个 skill 后 `--verify` exit 1；`agy` 不在 PATH 时 exit 3
- [x] strict JSON 回读：fixture 的 `mcp_config.json` 带 `//` 注释时，install/verify 必须 exit 1 并指出声明不可解析；不带注释且点名 `archguard` 时 exit 0。测试断言安装器真的读回安装态文件，而不是只信源包
- [x] 计数取自 agy：fake `agy plugin list` 输出「2 skills, 1 MCP server」时 `--verify` exit 0；输出「1 skill, 1 MCP server」时 exit 1；测试断言解析的是 agy 原文行、skills 与 MCP 两个数分开取，且不依赖脚本 summary
- [x] staging 排除 `node_modules/`：源包目录含 node_modules 时，安装副本中不得出现 node_modules；测试断言 `test -d <installed>/node_modules` 为假，且安装后目录体积与无 node_modules 时一致（记录 `du -sh`）
- [x] `--uninstall` 不删除 pre-existing user-level MCP 注册：fixture 中先放一条既有注册，卸载后它仍在；只有 `--uninstall --unregister` 才删除
- [x] staging 解引用 symlink：fixture 包含一个指向包外的 symlink，安装副本中该路径必须是真实文件（`test -L` 为假）；测试断言没有指向包外的链接
- [x] 安装副本的 `mcp_config.json` 含解析出的 core 入口绝对路径，且该路径在 fixture 中真实存在；`--verify` 会重新解析并比对，路径不存在 ⇒ 1
- [x] `README.md` 的安装章节补 agy 步骤与 `agy mcp list` 自查；`npm run type-check` exit 0，`bash scripts/test.sh --for-task gap-agy-user-install-verify` 通过

## DoD

不是「脚本能跑」。要在临时 HOME 上真实执行一次 install（fake agy shim 记录参数），读回：插件目录里有且只有 2 个 canonical skill、无 node_modules、user-level MCP 注册恰一条、安装副本的 mcp_config 是 strict JSON 且指向真实存在的 core 入口；再执行 `--uninstall`，确认既有 MCP 注册仍在；最后用 `--verify` 对「缺 skill / 缺 core 路径 / 带注释的 mcp_config / agy 原文计数为 1 skill」四种 fixture 分别读到 exit 1。全程不改真实 `~/.gemini`（前后快照一致）。

## Touches

- tasks/gap-agy-user-install-verify.md
- scripts/install-agy-user-scope.sh (new)
- scripts/install-agy-user-scope.mjs (new)
- tests/unit/scripts/install-agy-user-scope.test.ts (new)
- README.md

## 验证记录

- 实现：`scripts/install-agy-user-scope.sh`（薄包装）+ `scripts/install-agy-user-scope.mjs`（staging `cp -RL` 解引用 / 剪除 `node_modules/`、core 入口解析、user-level `agy mcp add`、strict-JSON 与 `agy plugin list` 原文回读、三值退出）+ `tests/unit/scripts/install-agy-user-scope.test.ts`（16 tests）+ README 安装章节。
- `npx vitest run tests/unit/scripts/install-agy-user-scope.test.ts` → 16 passed；负向读数：缺 skill ⇒ 1、安装副本 mcp_config 带 `//` ⇒ 1（指出 strict JSON 不可解析）、core 路径不存在 ⇒ 1、`agy` 不在 PATH ⇒ 3。
- `npm run type-check` → exit 0；`bash scripts/test.sh --for-task gap-agy-user-install-verify` → exit 0（host delivery parity OK + 16 passed）。
- 真机 agy 1.5.25（隔离临时 HOME；真实 `~/.gemini` 前后快照一致）：install exit 0 → `agy plugin list` = 2 skills, 1 MCP server；安装副本无 `node_modules/`、无 symlink；`mcp_config.json` 为 strict JSON 且 `args[0]` 指向真实存在的 core 入口；user-level MCP 恰一条；`--uninstall` 后既有注册仍在，`--uninstall --unregister` 后 `mcpServers` 为空。
- `du -sh`：含 `node_modules/` 的源包安装副本 24K，与无 `node_modules/` 的对照 24K 一致（staging 已剪枝）。
- 真实 `~/.gemini/config/plugins` 树 sha256 `e50f6bcb…e948` 与 `~/.gemini/config/mcp_config.json` sha256 `2b3e9a8c…13f5` 前后完全一致。
- 该轴仍暗,理由:本任务是 agy 安装/验证入口（脚本 + 测试 + README），不改变 L_D（doc/code 行比）或 L_G（guard 基线）读数。
