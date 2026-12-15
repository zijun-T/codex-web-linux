# t7 验证记录：浏览器终端面板入口修复

- 时间：2026-12-15 01:35 CST
- 目标：在 `http://192.0.2.10:8215/` 的浏览器界面里打开终端面板并执行真实命令

## 1. 根因（t5 现象 → 代码定位）

上游把终端当作“桌面 coding 模式专属”功能，浏览器（ChatGPT Work / everyday 模式 + 无 Electron 原生菜单）下有三层门控都关闭：

1. **命令注册门控**：`FOiT` chunk 里的 `toggleTerminal` 命令：
   `enabled = t1 && hostReady && canOpenTerminalPanelTab(route)`；其中 `t1 = !everydayMode && codexLocalAccess === "allowed"`。
   当前账号/模式是 `ChatGPT Work`（everyday/prose），`t1=false` → 命令不 enabled，命令面板搜 `terminal` 显示 “No matches”。
2. **New tab launcher 门控**：Terminal 项 `tO = aqTO.nl && canOpenTerminalPanelTab(route)`；`aqTO.nl` 在 prose 模式下要求 git/worktree 或文件数 >0，
   本项目线程是 projectless → false；另外该条目 `requiresCodexAccess: !0` 还要过 `eM` 的 access 过滤。
3. **浏览器无原生菜单**：上游默认快捷键只在 `electron.defaultKeybindings`（`Control+\`` / `CmdOrCtrl+J`），`View → Open Terminal` 不渲染 →
   浏览器完全无入口。

原生终端服务本身正常（`node-pty` ELF 可加载、app-host 提供 `terminal` 服务），阻塞只在 UI 门控与入口。

## 2. 修复（patch，不手工改 scratch）

新增 `patches/webview-terminal-browser.patch`（由 prepare_asar 在 patch 列表末尾自动应用，prettier 先行）：

| chunk（`webview/assets/async/`） | 改动 |
|---|---|
| `340857.23bd43c672.js` | `toggleTerminal` 命令门控去掉 `t1`（`e = s && c && …` → `e = c && …`）；launcher 门控 `Q = eH && …` → `Q = !!…`；Terminal 项 `requiresCodexAccess: !0` → `!1` |
| `619901.8ef293e44b.js` | `toggleTerminal` 命令门控去掉 `t1`（`e = o && d && …` → `e = d && …`） |
| `784169.cf32471514.js` | launcher 门控 `$ = eJ && …` → `$ = !!…`；Terminal 项 `requiresCodexAccess: !0` → `!1` |
| `916431.9ec7bb5138.js` | launcher 门控 `J = eZ && …` → `J = !!…`；Terminal 项 `requiresCodexAccess: !0` → `!1` |

保留 `canOpenTerminalPanelTab(route)`（只允许 `home` / `local-thread` 路由），只对 Terminal 项豁免 `requiresCodexAccess`，未改全局 access 过滤，其它受限项行为不变。

配套改动：
- `scripts/prepare_asar`：追加 `patch … < patches/webview-terminal-browser.patch`（在 `app-host-browser-windows.patch` 之后）。
- `scripts/verify_patches`：新增第 22 项断言 `webview-terminal-browser`（4 个 chunk 的门控与 `requiresCodexAccess: !1` 均生效）。
- `README-linux.md`：新增 §4.6，更新 patch 计数 21→22、PID 等。

## 3. 重建与验证步骤

```bash
cd ~/codex-web-linux
export PATH="$HOME/.local/node24/bin:$PATH"
./scripts/prepare                    # exit 0；22 个 patch 全部 rc=0、fuzz=0
python3 scripts/verify_patches       # 22/22 PASS
npm run build:browser                # 重新生成 scratch/asar/webview/assets/preload.js
export XDG_RUNTIME_DIR=/run/user/1001 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus
systemctl --user restart codex-web-linux.service
```

浏览器验证（操作机 Chrome，访问 `http://192.0.2.10:8215/thread/01a27570-f592-7b10-bd40-56079039192b`）：

1. 打开聊天页（ChatGPT Work 模式、projectless 线程）。
2. 点击聊天右上角 split-view 图标（Show tabs）。
3. 点右侧 `New tab` 面板的 **Terminal** 磁贴（launcher 的 “Open” 分组出现 Terminal 项）。
4. 右侧出现终端标签，提示符为 `user@codex-host:~/Documents/Codex/2026-12-15/reply-with-exactly-pong$`。
5. 输入 `echo t7-ok` 回车 → 输出 `t7-ok`；此前测试还输入 `echo ok` → 输出 `ok`。
6. 关闭终端标签后会话结束。

结果：终端面板 UI 可打开、可交互、真实命令有输出；刷新/重启服务（MainPID 343560）后仍可复现。

## 4. 隔离与未改动项

- `~/codex-web` 未写入（git status 仍 38 个未跟踪编译产物，跟踪文件 0 修改）。
- `codex-web.service`（8214）未 restart/stop：MainPID 307425 不变，`http://127.0.0.1:8214/` = 200。
- 8215 `codex-web-linux.service` active/running，`http://127.0.0.1:8215/` = 200、LAN 200；8214/8215 进程树各自指向各项目。
- 未改系统 sysctl、未改 `/home/user/codex-web-linux` 之外的项目文件。

## 5. 复跑断言

```bash
cd ~/codex-web-linux
python3 scripts/verify_patches | tail -3    # SUMMARY: 22 checks, 22 passed, 0 failed
grep -c "requiresCodexAccess: !1" scratch/asar/webview/assets/async/{340857.23bd43c672,784169.cf32471514,916431.9ec7bb5138}.js  # 各 1
grep -c "e = d && (0, j.canOpenTerminalPanelTab)(i)" scratch/asar/webview/assets/async/619901.8ef293e44b.js  # 1
```
