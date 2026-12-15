# t5 独立验证报告 — ~/codex-web-linux (:8215)

验证时间：2026-12-15 00:33 – 01:07（Asia/Shanghai）
验证者：verifier（独立于实现者；浏览器侧以真实 headless Chromium/152 + CDP 真实鼠标事件驱动，非模拟 click）
远端：user@192.0.2.10，主项目 ~/codex-web-linux，基线 ~/codex-web（:8214，未改动配置）

## 1. 结论速览（逐项）

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | 隔离性：8214 服务/端口/页面前后正常 | **通过** | MainPID=307425、NRestarts=0、ActiveEnterTimestamp 23:07:42 全程未变；curl 8214 本机/LAN 均 200（00:33:47 与 01:05:45 两次快照一致） |
| 2 | 部署验证：8215 页面真实渲染、非白屏 | **通过** | 1440×960 截图 shots/01-home.png、21-8215-home-final.png；body 文本 333 字符、侧栏/输入区/模型 chip 齐全 |
| 3 | 控制台无 crypto.randomUUID 等致命错误 | **通过** | CDP 采集：Runtime.exceptionThrown = 0；仅 Statsig 外网失败（ab.chatgpt.com / chatgpt.com 不可达）与 1 条 react-router warning；`typeof crypto.randomUUID === "function"`，http 非安全上下文成立（polyfill 生效，index.html 内 3 处 randomUUID） |
| 4 | 引导与主界面加载 | **通过** | 首页 "What should we work on?" + 侧栏 Recents 8 条 + 模型 chip；无 onboarding 阻塞 |
| 5 | 会话列表/历史加载 | **通过** | 侧栏点击历史线程 → /thread/01a27324… 完整渲染用户与 assistant 消息（markdown 列表/行内代码）shots/03-thread-deeplink.png；深链直接打开也正常 |
| 6 | 新建会话 | **通过** | 新会话创建为 thread 01a27570-f592-7b10-bd40-56079039192b，URL 变为 /thread/…，标题自动生成 |
| 7 | 发送消息并收到回复 | **通过** | 发送 "Reply with exactly: PONG" → 同分钟收到 "PONG"（scripts 见 §4）；会话可再次追加提问 |
| 8 | 模型与推理强度切换 | **通过** | 模型 GPT 6.3 Astra → GPT 6.2 Sol（chip 即时变化，输入框 model menu 列表：GPT 6.3 Astra / GPT 6.2 Sol / 6 Luna / DeepSeek V4.1 Flash 1017）；推理强度 Medium → High（"Extended, 3 of 5"）→ 回 Medium（"Standard, 2 of 4"）shots/verify-8215-model-picker.png |
| 9 | 文件浏览 | **部分失败（与 8214 基线一致）** | 项目选择器 → New project → Create project 对话框渲染正常；但 "Add a folder on this computer → This computer" 在 8215 与 8214 上均不弹出目录选择器（真实鼠标事件验证，Radix 菜单已展开并含 "This computer" 项）。底层目录列举 RPC 两端均正常：`ws://…/__backend/ipc` + `workspace-directory-entries-request` → ok=true，9 个目录项（见 §4）。shots/15-file-browser.png |
| 10 | 审批交互 | **未通过（环境阻断，无法触发）** | 权限菜单可正常打开（"How should ChatGPT actions be approved? / Ask for approval / Custom (config.toml)"，shots/05-perm-menu-real.png）。但要求执行 `echo hi-from-8215` 时，agent 直接返回 "bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted"，journal 记录 `codex_sandboxing::violation … linux_sandbox operation_not_permitted`，审批卡片从未出现。属 codex CLI 在本宿主的 sandbox（bwrap loopback）能力问题，与 8215 移植无关（8214 用同一 CLI 二进制） |
| 11 | 终端面板 | **未通过（UI/feature-gate 链路未接通；原生模块正常）** | 未找到可用入口：浏览器端不渲染 Electron 原生应用菜单（View 菜单点开无下拉，8214 同样）、Ctrl+\` 无反应、Show tabs 只有 "New tab"。代码层面 terminal 受 app-shell `terminalEnabled` 开关控制（early-bootstrap-916: `toggleTerminal: a?.terminalEnabled === !0`）。原生侧已证明可用：node-pty 1.1.0 以 ELF x86-64 成功加载并 spawn（见 §4），`pty.node` 未出现在主进程 maps 中（未打开终端，属懒加载） |
| 12 | 刷新后状态保持 | **通过** | Page.reload 后：URL/title 不变，PONG 与后续回答仍在，侧栏选中态保留（[aria-current=page] 存在）shots/17-reload-persistence.png |
| 13 | 日志：app-server initialized / 版本 | **通过** | `[AppServerConnection] Codex CLI initialized`、`Current reported app-server version: currentVersion=0.177.4`；桌面应用版本 `openai-codex-electron 26.1209.41427`（Linux .deb 源版本；8214 基线为 26.1209.22210，符合预期差异） |
| 14 | node-pty 以 Linux ELF 加载 | **通过（模块级）** | `file` 显示 ELF 64-bit LSB shared object, x86-64；49,144 B；sha256 e78b43cf…（与 deb app.asar.unpacked 内同名文件一致）；require+spawn 输出 "PTY_OK_8215\r\nx86_64"，exitCode=0 |
| 15 | 截图留证 | **通过** | ~/codex-web-linux/verification/shots/ 共 10 张（本机同一批文件在 codex-web-linux-verify/shots/） |

总结：部署与主流程（加载/历史/新建/收发/模型切换/刷新保持/版本与原生模块）全部通过，未发现移植引入的回归；
审批交互因宿主 bwrap sandbox 不可用而无法触发，终端面板因 feature-gate/UI 入口未接通而不可用——两者在 8214 基线上同为不可用或同源，判为基线/环境限制，非 8215 缺陷。

## 2. 隔离性（前后对照）

| 项目 | 验证前 00:33:47 | 验证后 01:05:45 |
|---|---|---|
| codex-web.service MainPID | 307425 | 307425（未变） |
| codex-web.service NRestarts / ActiveEnterTimestamp | 0 / Mon 2026-12-14 23:07:42 | 0 / 同（未重启） |
| 8214 HTTP（127.0.0.1 与 192.0.2.10） | 200 / 200 | 200 / 200 |
| 8214 页面渲染 | 正常（侧栏+历史线程正文） | 正常（shots/20-8214-home-final.png、19-8214-after-restart.png） |
| codex-web-linux.service MainPID | 327664 | 330091（仅因 §3 释放线程写锁而重启本服务） |
| 8215 HTTP | 200 | 200 |

- 两个 unit 仅 WorkingDirectory/端口不同，均 `Environment=HOME=/home/user`、`CODEX_CLI_PATH=%h/.local/bin/codex`，即**共享同一个 ~/.codex**（同一账号的 CLI 状态）。因此 8215 新建的会话会同时出现在 8214 的 Recents 中（观察到的现象，符合"同一 Codex 用户"的设计）。
- 因共享 ~/.codex，出现跨实例线程写锁：8215 在 00:35 打开线程 01a27324 后，8214 恢复该线程报 `thread … already has an active writer`（UI 显示 "This is open in another app / Close it there to continue here"）。重启**仅** codex-web-linux.service（01:04:58，PID 327664→330091）后，8214 立刻恢复正常打开该线程。建议：若要求两实例互不干扰同一线程，需为 8215 指定独立 CODEX_HOME（本次未改，属建议）。
- 验证期间（00:37:34–00:37:49）观测到 ~/codex-web/scratch/asar/webview/{index.html,modern-api-shim.js} 与 ~/codex-web/patch_index_shim.py 被**本会话之外**的进程改动（本会话对 8214 只发 HTTP/浏览器请求，不写文件；8214 PID 未变、服务健康）。此点提交 captain 判断，不属于本移植工作的改动。

## 3. 为释放线程写锁所做的唯一动作

```
systemctl --user restart codex-web-linux.service     # 01:04:58, PID 327664 -> 330091
```
- 仅重启新项目服务，未改任何 unit/配置，未触碰 8214。
- 重启后：8215 HTTP 200、`Codex CLI initialized`、app-server 0.177.4、`ss -ltnp` 显示 8215 由 330091 监听；随后 8214 可正常 resume 该线程（`openInAnotherApp:false`，正文完整）。

## 4. 关键命令证据

```bash
# 版本 / 启动
python3 -c "import json;d=json.load(open('~/codex-web-linux/scratch/asar/package.json'));print(d['name'],d['version'])"
#  -> openai-codex-electron 26.1209.41427      （8214 基线：26.1209.22210）
journalctl --user -u codex-web-linux.service | grep -E "Codex CLI initialized|app-server version"
#  -> [AppServerConnection] Current reported app-server version: currentVersion=0.177.4
#  -> [AppServerConnection] Codex CLI initialized

# node-pty 原生模块（与 deb unpacked 同 sha256）
file ~/codex-web-linux/scratch/asar/node_modules/node-pty/build/Release/pty.node
#  -> ELF 64-bit LSB shared object, x86-64, BuildID[xxHash]=ee65ec55a2710692, not stripped
sha256sum ~/codex-web-linux/scratch/asar/node_modules/node-pty/build/Release/pty.node \
          ~/codex-web-linux/scratch/deb/usr/lib/chatgpt/resources/app.asar.unpacked/node_modules/node-pty/build/Release/pty.node
#  -> e78b43cf26213aec94d0092560e8073fe5d4e3a858e03f5a92cfd17ff5fda817（两处一致）
node -e "const p=require('…/scratch/asar/node_modules/node-pty'); const t=p.spawn('/bin/bash',['-lc','echo PTY_OK_8215; uname -m'],{name:'xterm-color',cols:80,rows:24,cwd:'/tmp'}); …"
#  -> node-pty require OK, version= 1.1.0 ; spawn output= "PTY_OK_8215\r\nx86_64" exitCode= 0

# 目录列举 RPC（文件浏览后端）
node wstest.mjs 8215   # ws://127.0.0.1:8215/__backend/ipc + workspace-directory-entries-request
#  -> 8215: ok=true dir=/home/user/codex-web-linux count=9
#  -> 8214: ok=true dir=/home/user/codex-web-linux count=9（同结果）

# 命令执行被宿主 sandbox 阻断
journalctl --user -u codex-web-linux.service | grep "sandbox violation"
#  -> recorded sandbox violation: resource=filesystem backend=linux_sandbox reason=operation_not_permitted path=unknown
#  线程内 assistant 消息原文：bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted
```

浏览器控制台（CDP，页面加载 + 上述全部交互期间）：
- `Runtime.exceptionThrown`: **0 条**
- console/Log error：仅 `[Statsig] A networking error … https://ab.chatgpt.com/v1/initialize`、`https://chatgpt.com/ces/v1/rgstr`（外网不可达，与本移植无关）
- warning：`Matched leaf route at location "/" does not have an element or Component`（react-router；8214 同样出现）

## 5. 判定（终端不可用的归因）

- 原生模块：**正常**。node-pty 1.1.0 与 Linux deb 内的 pty.node 字节一致，可加载、可 spawn、返回 x86_64 结果。
- UI 链路：**未接通**。终端入口受 `terminalEnabled`（app-shell shortcut state / feature gate）控制；浏览器端不渲染 Electron 原生菜单（View 无下拉，8214 同），Ctrl+\` 与 "Show tabs" 均不能打开终端。
- 结论：属于 **UI/feature-gate 链路问题**，不是原生模块问题；如需启用，应改 webview/shim 的 gate 覆盖或补充面板入口（本次按约定不修复）。

## 6. 复现与产物

- 自动化脚本：codex-web-linux-verify/cdp.mjs（真实鼠标/键盘 CDP 驱动 + 控制台采集 + 截图）、wstest.mjs（目录列举 RPC）。steps1..20.json 为各场景步骤。
- 截图：~/codex-web-linux/verification/shots/
  - 01-home.png（8215 首页 1440×960）
  - 03-thread-deeplink.png（深链打开历史会话）
  - 05-perm-menu-real.png（审批/权限菜单）
  - 08-thread-after-cmd.png（命令被 bwrap 阻断的 assistant 回显）
  - 15-file-browser.png（Create project 文件夹入口）
  - 17-reload-persistence.png（刷新后状态保持）
  - 19-8214-after-restart.png、20-8214-home-final.png（基线 8214 复检）
  - 21-8215-home-final.png（重启后 8215 首页）
  - verify-8215-model-picker.png（模型/推理强度选择器）

## 7. 对实现方的建议（非阻断）

1. 若希望"终端面板"可用：在 shim/overrideAdapter 里把 terminal 相关 gate 强制为 true，并确认 app-shell shortcut state 的 `terminalEnabled` 能被浏览器端设置。
2. 若希望"文件浏览（选择文件夹）"可用：`electron-add-new-workspace-root-option` 需要 webview 侧真正发消息；当前 "This computer" 选择后无任何 IPC 往返（8214 同），可在 shim 里对 menu 选择直接调用 `openSelectWorkspaceRootDialog`。
3. 共享 ~/.codex 带来跨实例线程写锁（already has an active writer）：如需要严格隔离，给 8215 单独 CODEX_HOME。
4. 命令执行受宿主 bwrap（loopback RTM_NEWADDR）限制，与本次移植无关；自动化验证命令执行需在支持 netns/loopback 的宿主上进行。
