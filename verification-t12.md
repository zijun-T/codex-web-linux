# t12 验证记录：Create project 提交无反应（多窗口焦点）修复

- 时间：2026-12-15 03:16–03:47 CST
- 范围：只改 `~/codex-web-linux`（src、README、本文件）；未改 `~/codex-web`、8214、`~/.codex/config.toml`（仍为 sha256 `102082b3…`，mtime 03:16）

## 1. 复现（修复前）

- 03:19：8215 页面走 Create project → Local → Next → Add → 选择 `/home/user/t12-test-proj` → 填 `t12-fix-proj` → Create project：
  Create 按钮变为 disabled，对话框不动，无 toast/console 错误；等待 50s 无变化，Trust 不出现，项目列表无新项目。
- 03:25（重启后加 `CODEX_WEB_DEBUG_SHIM=1` 再试 `t12-fix2`）：同样禁用无响应；journal 只有周期性心跳日志，无错误。
- 用 `WebSocket.prototype.send` 记录到点击时 renderer 发出的请求（TF 端口 `message_port_ipc_bridge_3`）：
  `["push",["pipeline",-108,["createLocal"],[{"appearance":null,"initializeDefaultWorkspaceGitRepository":false,"name":"t12-fix2","setActive":true,"sources":[["/home/user/t12-test-proj"]]}]]]`
- 临时在 `src/server/main.ts` 的端口桥接加 `[ipc-debug]`（`CODEX_WEB_DEBUG_IPC=1`，已移除）后看到完整链路：
  - 03:29:00 renderer→main：`pipeline -108 createLocal` → main→renderer：`pipeline -62 [] {hostName:null, folders:[["/home/user/t12-test-proj"]], explicitlyUntrusted:false}`（Trust 回调请求，等 renderer 响应）
  - 成功用例里 renderer 弹出 Trust 对话框；失败用例里该请求被发给了别的窗口（见根因）。

## 2. 根因

1. 主进程 `projectsManager.createLocal()`（asar `early-bootstrap-916` 约 163616 行）先调用
   `confirmProjectFolders("local", roots)` → `eRe.confirm`（约 163044 行）。
2. `confirm()` 用 `const h = BrowserWindow.getFocusedWindow()` 选窗口；若该窗口已注册 trust 订阅（`#ac`）就直接选它，
   否则 `ensureWindow()`；随后 `p.show()` 并 `m.callback({folders, ...})` 把 Trust 对话框请求发到该窗口的端口。
3. codex-web 的 BrowserWindow 替身（`src/server/electron/index.ts`）没有真实焦点：
   - 构造器无条件 `BrowserWindow.focusedWindow = window`（最后创建的窗口）；
   - `getFocusedWindow()` 返回它。
4. codex-web 中**每个 WebSocket 连接**（每个浏览器标签页/客户端，`ss -tn` 实测同时有 4–9 条来自操作机的连接）都会经
   `rendererWindowFactory` → `createPrimaryWindow` 新建一个 BrowserWindow。多标签/多客户端时，`getFocusedWindow()` 返回的
   是“最后创建/被 focus 的窗口”，不一定是用户正在点击 Create 的那个标签页。
5. 结果：Trust 请求被发到另一个标签页/隐藏窗口（那个窗口的 renderer 会显示 Trust 对话框或无人确认），点击 Create 的标签页
   永远等不到回调 → Create 按钮保持 disabled、无 toast/日志、项目不创建。与 t11 现象完全一致；t8 当时成功是因为当时最后创建的
   窗口恰好就是操作页。
6. 佐证：修复前的 stub 日志显示 `getFocusedWindow` 后走 `#N.isDestroyed … #N.show`（`ensureWindow()` 回退路径）；
   修复后（03:42:10，先由一个原始 WS 连接在 03:41:58 创建了更晚的窗口 #4）点击 Create：
   ```
   03:41:58 [electron-main-stub] new BrowserWindow [ { width: 1280, height: 820, ... } ]   # 另一连接新建的窗口 #4
   03:42:10 [electron-main-stub] BrowserWindow.getFocusedWindow []
   03:42:10 [electron-main-stub] BrowserWindow#3.show []                                    # 直接选中本页窗口 #3
   ```
   随后本页出现 Trust 对话框。

## 3. 修复内容（全部在 src）

- `src/browser/shim.ts`：
  - RendererToMainMessage 增加 `{type:"renderer-window-focus"; focused:boolean}`；
  - `installWindowFocusReporting()`：`window` 的 `focus`/`blur`、`document.visibilitychange`、以及
    `pointerdown`/`keydown`/`click` 捕获监听（真实鼠标或 JS `.click()` 都会上报 focused=true），页面加载后上报一次初始状态；
    通过现有 IPC 队列发送（socket 未开时排队）。
- `src/server/main.ts`：
  - RendererToMainMessage 增加 `renderer-window-focus`；IpcMainBridgeState 增加 `setBrowserWindowFocus`；
  - 收到后调用 `bridgeState.setBrowserWindowFocus(window.webContents.id, message.focused === true)`。
- `src/server/electron/index.ts`：
  - 新增 `activeBrowserWebContentsId` 与 `setBrowserWindowFocus()`（focused=true 记录，focused=false 仅清除匹配项）；
  - `BrowserWindow.getFocusedWindow()` 优先返回 active webContents 对应的存活窗口；无 active 时保持原回退逻辑；
  - `isFocused()` 在存在 active 时按 active 判断；`destroy()` 清理 active；
  - 模块加载时把 setter 挂到共享的 `__codexElectronIpcBridge`。
- 重建：`npm run build:server`（tsc + vite）、`npm run build:browser`（preload.js 687,198B）；重启 `codex-web-linux.service`。
- 调试用 `CODEX_WEB_DEBUG_SHIM` / `CODEX_WEB_DEBUG_IPC` 环境变量及 main.ts 临时 `[ipc-debug]` 代码已全部移除/还原。

## 4. 修复后验证

调试环境阶段（03:29–03:42，MainPID 353474，DEBUG_SHIM+DEBUG_IPC）：

1. 03:29:00 新建 `/home/user/t12-test-proj` → `t12-fix3`：Trust 对话框出现 → Trust folder → 项目创建。
2. 03:33:09 新建 `/home/user/t12-test-proj2` → `t12-probe2`：同上成功。
3. 03:37:06 新建 `/home/user/t12-test-proj3` → `t12-probe3`：同上成功。
4. 03:42:06 新建 `/home/user/t12-test-proj5` → `t12-probe5`；点击前先用原始 WebSocket 连接（`/tmp/t12_ws.js`，
   03:41:58 open，25s 后关闭）制造一个更晚创建的窗口 #4；点击 Create（pilot 真实鼠标，触发 pointerdown/click 上报焦点）
   → Trust 对话框出现在本页（stub 日志证明 `getFocusedWindow` 直接返回本页 #3，而非 #4 / 回退路径）→ Trust folder → 项目创建。

干净环境最终验证（移除调试 env、恢复 unit 仅 `CODEX_CLI_PATH=scripts/codex-8215`、重启 MainPID 355133）：

5. 刷新页面（03:44），走完整流程：Add new project → Local → Next → Add → 选择 `/home/user/t12-test-proj6` → 填 `t12-probe6`
   → 用**纯 JS `.click()`** 点 Create project → 本页出现 Trust 对话框（截图 `/tmp/t12-trust-dialog.png`）
   → Trust folder → 左侧 Projects 出现 `t12-probe6`（截图 `/tmp/t12-project-created.png`）。
6. 点击 “Start new chat in t12-probe6” → 打开该项目的新对话页（侧栏 t12-probe6 高亮，截图 `/tmp/t12-new-project-chat.png`）。
7. 期间 journal 无 create/project 相关错误（仅有基线已有的隐藏窗口 `Desktop action failed … reading 'x'` 噪声，与本问题无关）。

## 5. 测试留下的项目（可保留）

通过应用正常创建并留在 `~/.codex` 的项目条目：
- `t12-fix3` → `/home/user/t12-test-proj`
- `t12-probe2` → `/home/user/t12-test-proj2`
- `t12-probe3` → `/home/user/t12-test-proj3`
- `t12-probe5` → `/home/user/t12-test-proj5`
- `t12-probe6` → `/home/user/t12-test-proj6`

（t8 创建的 `t8-codex-web-linux`、`codex-web-linux` 仍存在于 app-server 的 `project/list`，但已从 `.codex-global-state.json`
的 `local-projects` 缓存中消失——疑似 8214 旧内存状态覆盖共享 global-state 文件所致，与本 bug 无关，已在 README §4.9 备注。）

## 6. 隔离检查

- 8215：active，MainPID 355133，NRestarts 0，HTTP 200；8214：MainPID 307425 未变、NRestarts 0、HTTP 200。
- `~/.codex/config.toml`：sha256 `102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22`，mtime 03:16（未改）。
- t12 期间（03:16 之后）`~/codex-web` 修改文件数 0；`~/codex-web-linux` 内非 tao 属主文件 0。
- 临时调试：unit 备份/还原（`/tmp/t12-unit.bak`），main.ts 从 `/tmp/t12-main.ts.bak` 还原后再应用正式修改，源码已无 `ipc-debug`。
