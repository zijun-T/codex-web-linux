# codex-web-linux 运维手册

> Linux port of [0xcaff/codex-web](https://github.com/0xcaff/codex-web) (MIT).
> See [NOTICE.md](NOTICE.md) for provenance and [SECURITY.md](SECURITY.md) for the deployment security model.

本文件是 `~/codex-web-linux`（端口 **8215**）的独立运维、重建与上游同步文档。项目是把上游
[codex-web](https://github.com/0xcaff/codex-web)（本机基线 `~/codex-web`，commit `d1a0a46`）移植到
**官方 ChatGPT Linux `.deb`** 的独立实例，与现有 `~/codex-web`（端口 8214）并行运行、互不替换。

- 主机：`codex-host` / `192.0.2.10`，用户 `tao`
- 访问地址：**<http://192.0.2.10:8215/>**（本机 <http://127.0.0.1:8215/>，监听 `0.0.0.0:8215`）
- systemd user unit：`codex-web-linux.service`
- 运行目录：`/home/user/codex-web-linux`

> 安全提示：8215 是**无鉴权的 plain HTTP**，任何能访问该端口的人都能以 `tao` 身份操作 Codex、读写该用户可访问的文件。只在可信网络使用；需要鉴权请在前面加反向代理 / WireGuard / SSH 隧道。

---

> **2026-12-30 更新**：已切换到官方 Linux deb `26.1218.102019`（540,888,730 字节，sha256 `1b51bd484ca2c148fd7bee1f10254dce95750dc8c8853d6e8aa9c10072b6e90b`）。由于该版本重命名并合并了 Rspack chunks，旧 patch 中仍有部分功能在 `scripts/compat-26.1218.py` 中做兼容迁移；重建时会对无法定位的历史 hunk 输出 warning，但不会阻断构建。

## 1. 来源包（官方 Linux .deb）

| 项 | 值 |
|---|---|
| 包名 | `chatgpt` |
| 版本 | **26.1218.102019**（官方 latest，`amd64`） |
| 架构 | `amd64`（x86-64） |
| 文件大小 | 540,888,730 字节 |
| 文件时间 | 官方 latest `last-modified: Mon, 28 Dec 2026 16:18:18 GMT` |
| 已校验 sha256 | `1b51bd484ca2c148fd7bee1f10254dce95750dc8c8853d6e8aa9c10072b6e90b` |
| 官方版本化 URL | 官方 latest 通道（下载时解析版本为 `26.1218.102019`） |
| 官方 latest 通道 | `https://persistent.oaistatic.com/codex-app-prod/linux/deb/latest/chatgpt_amd64.deb`（2026-12-30 校验） |
| 官方下载说明 | <https://learn.chatgpt.com/docs/linux/linux-app> |

- 本地副本：`/tmp/chatgpt.deb`（**2026-12-15 修复期间暂留**，尺寸/版本与官方版本化 URL 一致；重建不依赖它也能先从 `scratch/deb` 运行 `prepare_asar`，见 §5）。
- 解出的资源保存在项目内：`scratch/deb/usr/lib/chatgpt/resources/{app.asar,webview.asar,app.asar.unpacked/}`（约 443 MB）；`scratch/asar/` 是应用 overlay + prettier + patches 后的运行树（约 501 MB）。
- macOS 对照基线为 `~/codex-web` 的 `ChatGPT 26.1209.22210`（build 38863），**不要**用它的 patch 文件名直接套 Linux。

### 下载来源（`CODEX_APP_SOURCE=download`，t10 已修复）

`scripts/prepare` 的下载分支默认地址已改为官方 Linux deb 路径（2026-12-15 实测均为 HTTP 200）：

- 已知版本（`APP_VERSION=<version>`）：
  `https://persistent.oaistatic.com/codex-app-prod/linux/deb/pool/main/c/chatgpt/chatgpt_<version>_amd64.deb`
  （`26.1209.41427`：532,449,018 B；range GET 返回 206，首字节 `!<arch>\ndebian-binary`）
- 未指定版本：latest 通道
  `https://persistent.oaistatic.com/codex-app-prod/linux/deb/latest/chatgpt_amd64.deb`
  （当前 533,806,770 B；版本以下载后 `dpkg-deb -f Version` 为准）
- `CODEX_WEB_DEB_URL` 仍可完全覆盖下载地址。
- 下载完成后脚本用 `dpkg-deb -f` 校验：`Package=chatgpt`、`Architecture` 与宿主架构一致、若指定了 `APP_VERSION` 则
  `Version` 必须匹配；不匹配立即失败并输出包含期望/实际值与 URL 的报错。

```bash
# 方式 A：用本地 deb（离线可复现）
CODEX_WEB_DEB=/tmp/chatgpt.deb ./scripts/prepare
# 方式 B：按版本下载（默认版本化 URL）
CODEX_APP_SOURCE=download APP_VERSION=26.1209.41427 ./scripts/prepare
# 方式 C：latest 通道（省略 APP_VERSION）
CODEX_APP_SOURCE=download ./scripts/prepare
# 方式 D：显式覆盖 URL
CODEX_APP_SOURCE=download CODEX_WEB_DEB_URL=https://example.com/chatgpt.deb ./scripts/prepare
```

---

## 2. 最终目录结构

```
~/codex-web-linux/                        约 1.2 GB
├── README.md                             上游 README + 已追加 "linux port" 小节
├── README-linux.md                       本文件（运维手册）
├── ARCHITECTURE.md / UPGRADING.md        上游文档（保留）
├── recon.md                              t1 侦察报告（deb vs macOS 基线、patch 重定位方法）
├── handoff-t3.md / verification-t3.md    t2→t3 交接与 t3 patch 验证记录
├── handoff-t3-webview-crypto-randomuuid.patch  polyfill 交接副本（与 patches/ 内文件同源）
├── verification/
│   ├── verify-t5.md                      t5 独立验证报告
│   └── shots/                            10 张验证截图
├── assets/                               favicon.svg、manifest.json（overlay，进 webview/）
├── patches/                              **24 个 patch**（20 个上游 + 4 个本移植新增：polyfill、浏览器终端入口、移动端 host 桥、双端审批）
├── scripts/
│   ├── prepare                           读 deb → 解资源 → 调 prepare_asar
│   ├── prepare_asar                      解 asar、overlay、prettier、按顺序打 patch
│   ├── verify_patches                    24 条语义断言（python3）
│   ├── codex_remote_proxy                上游保留
│   └── fetch_updates/                    上游保留
├── src/                                  上游源码；仅 src/browser/shim.ts 改了 arch/platform
├── node_modules/                         约 204 MB（npm ci --ignore-scripts + rebuild better-sqlite3）
├── package.json / package-lock.json      与上游一致
├── vite.browser.config.ts / vite.server.config.ts  与上游一致
├── default.nix / flake.nix / flake.lock / nix/     上游原样保留，本实例不使用
├── scratch/
│   ├── deb/usr/lib/chatgpt/resources/    deb 内资源原始抽取（443 MB）
│   │   ├── app.asar
│   │   ├── webview.asar
│   │   └── app.asar.unpacked/            7 个 Linux 原生 .node（ELF x86-64）
│   └── asar/                             运行树（501 MB，约 15,799 个文件）
│       ├── .vite/build/                  含 early-bootstrap-868-d33c…、916-d7f9… 等
│       ├── node_modules/                 含 node-pty、@parcel/watcher、node-hid 等
│       ├── webview/                      index.html、assets/、favicon.svg、manifest.json 等
│       ├── native-menu-locales/
│       ├── package.json                  version 26.1209.41427
│       └── .owl-cjs-cache.json
├── src/server/**/*.js                    build:server 产物（服务实际入口）
├── artifact-sessions/、sentry/、statsig-state.json*   运行时状态（保留，勿当临时文件删）
└── (无 .git)                             由 `git archive` 导出，不与 ~/codex-web 共享仓库
```

临时/工作产物：

- `/tmp/chatgpt.deb`：官方 26.1209.41427 deb，**修复期间暂留**；可由 §1 的版本化 URL 重新下载（sha256 如上）。
- `/tmp/linuxprobe/`：Linux asar 原始解包（`asar/` + `usr/lib/chatgpt/resources/`），与 `scratch/deb` 等价，**修复期间暂留**；可由 `scratch/deb` 重新生成，修复完成后可删除。
- 其余 t2/t3 调试日志与中间目录已不在 `/tmp`；需要时可按 §5/§10 重跑生成。

---

## 3. 与上游 codex-web 的差异

源码基线：`git -C ~/codex-web archive --format=tar HEAD | tar -x -C ~/codex-web-linux`（HEAD `d1a0a46`），
新项目不是 git 仓库，不修改 `~/codex-web`。

相对上游（`~/codex-web`）只改了这些：

| 文件/项 | 差异 |
|---|---|
| `scripts/prepare` | 重写为读取本地 `/tmp/chatgpt.deb`（或 `CODEX_WEB_DEB`）的 Linux 流程；保留 download / macos-zip 分支；自动前置 Node 24 与 `node_modules/.bin` |
| `scripts/prepare_asar` | 新增 Linux `CODEX_APP_RESOURCES` 分支；先确保 `app.asar.unpacked` 在 asar 旁再 `asar extract`；新增 `CODEX_PREPARE_STAGE=extract`；prettier 清单自动由 patch 头生成；patch 调用 `--no-backup-if-mismatch`；删除 `scratch/asar/node_modules/better-sqlite3`，保留 `@parcel/watcher` |
| `patches/*` | 20 个上游 patch 适配 Linux（5 个目标文件改路径、2 个上下文行去掉 fuzz）；新增 `webview-crypto-randomuuid.patch`、`webview-terminal-browser.patch`、`app-host-mobile-bridge.patch`、`app-host-mobile-dual-dispatch.patch`；共 24 个，顺序与原上游一致（新增 polyfill 紧随 `webview-pwa`；其余追加在末尾，双端审批补丁最后应用） |
| `scripts/verify_patches` | 新增（上游没有），24 条语义断言，覆盖 16 个 patch 目标文件 + 4 个终端入口 chunk + 移动端 host 桥/双端审批 |
| `src/browser/shim.ts` | `process.arch: "arm64" → "x64"`，`process.platform: "darwin" → "linux"`（第 445-446 行附近） |
| `README.md` | 末尾追加 `## linux port (this fork: codex-web-linux)` 小节 |
| `README-linux.md`、`recon.md`、`handoff-*`、`verification*` | 本移植新增的文档/证据 |
| `build:browser`、`build:server` 产物 | `src/server/**/*.js`、`scratch/asar/webview/assets/preload.js` 等生成物 |
| 运行形态 | 独立 user unit `codex-web-linux.service`、端口 8215、独立 `~/codex-web-linux` 目录 |

未改动：`package.json`、`package-lock.json`、`vite.browser.config.ts`、`vite.server.config.ts`、`ARCHITECTURE.md`、
`UPGRADING.md`、`default.nix`、`flake.*`、`nix/`、`src/` 其余源码、`assets/`。

运行期差异（不是文件改动）：

- 8215 使用 Linux deb 解出的 `webview.asar`/`app.asar`（版本 26.1209.41427），8214 使用 macOS 包（26.1209.22210）。
- 两个服务共用 `~/.codex` 与同一个 `~/.local/bin/codex`（CLI 0.177.4）。因此历史/线程/账号状态共享，见 §8、§9。

---

## 4. 改造点

### 4.1 `scripts/prepare`

默认流程（不联网）：

```bash
cd ~/codex-web-linux
./scripts/prepare                                   # 读取 /tmp/chatgpt.deb
CODEX_WEB_DEB=/path/to/chatgpt_<ver>_amd64.deb ./scripts/prepare
```

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `CODEX_WEB_DEB` | `/tmp/chatgpt.deb` | 本地 deb 路径（`CODEX_APP_SOURCE=local` 时使用） |
| `CODEX_APP_SOURCE` | `local` | `local`（本地 deb）、`download`（按 URL 下载 deb）、`macos-zip`（上游旧流程） |
| `APP_VERSION` | 由 `dpkg-deb -f Version` 读取 | `download` 时可选（已知→版本化 URL；省略→latest；若指定则校验包内 `Version` 必须一致）；`macos-zip` 时必填；`local` 时可省 |
| `CODEX_WEB_DEB_URL` | 未设置（按 `APP_VERSION` 选版本化 URL 或 latest URL） | `download` 时覆盖下载地址；仍会做 Package/Architecture/Version 校验 |
| `CODEX_WEB_NODE_DIR` | `$HOME/.local/node24/bin` | 覆盖优先使用的 Node 24 目录 |
| `CODEX_PREPARE_STAGE` | `all` | `extract` 时解包 + overlay 后停止，不跑 prettier/patch |
| `DEV=1` | 未设置 | 对整棵 `scratch/asar` 跑 prettier（调试用） |

流程要点：

1. 用 `dpkg-deb --fsys-tarfile` + `tar --wildcards` **只**抽 `usr/lib/chatgpt/resources/{app.asar,webview.asar,app.asar.unpacked/*}` 到 `scratch/deb/`，不解整个 1.6 GB 包。
2. `APP_VERSION` 来自 `dpkg-deb -f "$DEB_PATH" Version`，不写死。
3. 断言 `app.asar`、`webview.asar`、`app.asar.unpacked/` 三者存在后，调用 `prepare_asar` 并传入 `CODEX_APP_RESOURCES`。

### 4.2 `scripts/prepare_asar`

- 输入：`CODEX_APP_RESOURCES=<resources 目录>`（Linux）或 `HOSTED_CODEX_APP_ZIP=<zip>`（上游 macOS legacy）。
- `rm -rf scratch/asar` 后执行两次 `asar extract`（app.asar、webview.asar 到同一目录）。
  **`app.asar.unpacked` 必须在 `app.asar` 同侧**，否则物化 7 个原生 `.node` 时报 `ENOENT`（如 `watcher.node`）。
- `cp assets/* scratch/asar/webview/`（favicon.svg、manifest.json）。
- 用 `sharp` 从 `webview/assets/app.7771f23f03.png` 生成 `pwa-icon-512.png`。
- `CODEX_PREPARE_STAGE=extract` 可在此停下。
- 对 `patches/*.patch` 里 `+++ b/` 列出的目标文件先跑仓库 `prettier`（原始 chunk 是压缩代码，patch 是对 prettier 后源码生成的；不跑 prettier 会全部失配）。
- 按固定顺序执行 24 个 patch（见 §4.3），`--batch --forward --no-backup-if-mismatch --strip 1`。
- 末尾 `rm -rf scratch/asar/node_modules/better-sqlite3`；**保留** Linux 新增的 `@parcel/watcher`、`@parcel/watcher-linux-x64-glibc`。

### 4.3 patch 适配（重定位）

5 个目标文件因 build hash 变化改名，已写回 patch 头（chunk id 稳定）：

| macOS 目标（上游 patch 内路径） | Linux 目标（当前 patch 内路径） |
|---|---|
| `.vite/build/early-bootstrap-868-c80a8c56aa1c07c1.js` | `.vite/build/early-bootstrap-868-d33c45db72eb3ef9.js` |
| `.vite/build/early-bootstrap-916-acea3364d7c16253.js` | `.vite/build/early-bootstrap-916-d7f9461fabeceed4.js` |
| `webview/assets/async/418752.160b91ed69.js` | `webview/assets/async/418752.147ed38093.js` |
| `webview/assets/async/448563.6989a96064.js` | `webview/assets/async/448563.1b7af03fb0.js` |
| `webview/assets/async/925098.bb78be93a0.js` | `webview/assets/async/925098.579bf446a9.js` |

依据：`early-bootstrap.js` 的 `868:"d33c45db72eb3ef9"` / `916:"d7f9461fabeceed4"` 动态 chunk map；
3 个 async chunk 用稳定 chunk id + 内容锚点（`beforeBreadcrumb`/`setAppServices`/`app://fs`、`toggleSidebar`、`prefillPrompt`）确认。
`webview-style.patch` 的 index.html 上下文中的 448563 引用也同步改成新 hash。

2 处上下文修正（仅为去掉 `fuzz 1`，不改语义）：
- `sentry-disable-shell.patch`（app-server-host）：`let t = po(e.bufferSize ?? 64);` → `let t = pa(e.bufferSize ?? 64);`
- `app-host-json-rpc.patch`（app-server-host）：`class tt {` → `class tr {`

新增 patch：`webview-crypto-randomuuid.patch`。plain-HTTP LAN 不是 secure context，`crypto.randomUUID` 缺失而 renderer 启动依赖它；
该 24 行 polyfill 原先只存在于 macOS 工作树 `scratch/asar/webview/index.html`，现在作为 patch 在 `webview-pwa` 之后应用。
应用顺序保持上游：`webview-remove-csp → style → preload → favicon → pwa → crypto-randomuuid → thread-title → initial-route → electron-shim-close-sidebar → prosemirror-inputmode → use-atfs-for-local-files → statsig-override-adapter → statsig-bootstrap-retry → prompt-search-param → sentry-disable-shell → sentry-disable-webview → preload-disable-device-check → webview-safe-header-left → app-host-json-rpc → webview-app-host-services → app-host-browser-windows`。

验证记录：21 个上游/polyfill patch 在 26.1209.41427 上全部 `rc=0`、`fuzz=0`、无 `.rej/.orig`；其中 9 个 invocation offset=0，其余仅行号偏移。
新增的 `webview-terminal-browser.patch`（见 §4.6）同样 `rc=0`、`fuzz=0`。
`python3 scripts/verify_patches` 应输出 22 项全部 PASS（语义断言覆盖 16 个上游目标文件 + 4 个终端入口 chunk）。

### 4.4 shim 平台

`src/browser/shim.ts` 注入给 webview 的 `process` 全局改为：

```ts
arch: "x64",
platform: "linux",
```

`src/server/main.ts` 的 `process.platform === "darwin"` 是条件分支，Linux 自动走 `os.release()`，无需改。

### 4.5 systemd user unit

文件：`~/.config/systemd/user/codex-web-linux.service`（当前 `enabled`，`active (running)`）：

```ini
[Unit]
Description=codex-web-linux (official Codex Desktop UI in browser, linux .deb port, :8215)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=%h/codex-web-linux
Environment=PATH=%h/.local/node24/bin:%h/.local/bin:/usr/local/bin:/usr/bin:/bin
Environment=CODEX_CLI_PATH=%h/codex-web-linux/scripts/codex-8215
ExecStart=%h/.local/node24/bin/node src/server/main.js --host 0.0.0.0 --port 8215
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

与原 `codex-web.service` 的差异在 `Description`、`WorkingDirectory`（`%h/codex-web-linux`）、`ExecStart` 端口（8215），
以及 `CODEX_CLI_PATH` 指向 8215 专用包装脚本 `scripts/codex-8215`（见 §4.8，用于注入 `-c sandbox_mode="danger-full-access"`）。
安装/更新 unit 后：

```bash
systemctl --user daemon-reload
systemctl --user enable --now codex-web-linux.service
```

---

### 4.6 浏览器终端入口（`webview-terminal-browser.patch`）

上游把终端面板做成“桌面 coding 模式专属”功能，且入口只挂在 Electron 原生菜单 / 命令菜单上：

- 命令注册 gate（`FOiT` 里的 `toggleTerminal`）：`enabled = t1 && hostReady && canOpenTerminalPanelTab(route)`；
  `t1 = !proseMode && codexLocalAccess==="allowed"`，在 ChatGPT Work / everyday 模式下恒为 false，命令菜单里搜不到 “terminal”。
- 新标签页 launcher 的 Terminal 项：`tO = aqTO.nl && canOpenTerminalPanelTab(route)`，并且 `requiresCodexAccess:!0`
  还要过 `eM` 的 access 过滤 —— Work 模式下同样被隐藏。
- 浏览器里没有 Electron 原生菜单（`View → Open Terminal` / `Ctrl+\`` / `CmdOrCtrl+J` 均不可用）。

修复（只改 webview 静态 chunk，不动原生层；上游 `node-pty` 终端服务本身已可用）：

| 文件（`scratch/asar/webview/assets/async/`） | 改动 |
|---|---|
| `340857.23bd43c672.js` | 去掉 `toggleTerminal` 命令的 `t1` 门控；New tab launcher 的 Terminal 门控 `eH &&` → `!!`；Terminal 项 `requiresCodexAccess:!0` → `!1` |
| `619901.8ef293e44b.js` | 去掉 `toggleTerminal` 命令的 `t1` 门控 |
| `784169.cf32471514.js` | New tab launcher 的 Terminal 门控 `eJ &&` → `!!`；Terminal 项 `requiresCodexAccess:!0` → `!1` |
| `916431.9ec7bb5138.js` | 同上（另一 surface 的 launcher 副本：`eZ &&` → `!!`，`requiresCodexAccess:!1`） |

说明：

- `canOpenTerminalPanelTab(route)` 本身保留（只对 `home` / `local-thread` 路由返回 true），不会在其它页面误开。
- 仅对 Terminal 这一项取消 `requiresCodexAccess`，没有改动全局 access 过滤，其它受限项（Files/Changes/Desktop 等）行为不变。
- patch 追加在 `prepare_asar` patch 列表末尾（`app-host-browser-windows.patch` 之后），并把 4 个 chunk 加入
  `verify_patches` 的断言（第 22 项 `webview-terminal-browser`）。重跑 `./scripts/prepare` 后仍然生效。
- **浏览器入口**：打开任一聊天 → 点右上角 split-view 图标（Show tabs）→ 右侧 “New tab” 面板中点击 **Terminal**，
  终端标签出现并进入 shell（默认 cwd 为该对话的 workspace 目录）；关闭标签即结束会话。命令菜单搜索也会注册
  `toggleTerminal`（若账号 access 状态允许）。

验证（2026-12-15，8215）：重建 prepare → `npm run build:browser` → 重启 `codex-web-linux.service` 后，
在浏览器打开 `http://192.0.2.10:8215/thread/...`，经 New tab → Terminal 打开终端面板，
输入 `echo t7-ok` 输出 `t7-ok`；输入 `echo ok` 输出 `ok`。截图与记录见 `verification-t7.md`。

### 4.7 浏览器目录选择器（t8）

**现象**：Create project → Local → “Add a folder on this computer” → “Add” 后浏览器不弹目录选择器；
8214 与 8215 同样表现（基线问题）。8215 journal 中可见：

```
Desktop action failed errorMessage="th.dialog.showOpenDialog is not a function"
    at e.evaluateImpl (webview/assets/async/230294...js)
```

**根因**：上游主进程 `pickProjectSources()`（以及 chooseDirectory / chooseDownloadDirectory 等）直接调用
Electron 原生 `dialog.showOpenDialog`。codex-web 的 `src/server/electron/index.ts` 里 `dialog` 只实现了
`showMessageBox`，`showOpenDialog` 不存在 → 主进程 RPC handler 抛 TypeError，renderer 收不到任何
`workspacePicked` / `workspaceAddCanceled` 消息，UI 表现为“点了没反应”。

**修复**（全部在 `src/`，不改 scratch 产物）：

| 文件 | 改动 |
|---|---|
| `src/server/electron/index.ts` | 实现 `dialog.showOpenDialog(windowOrOptions, options?)`：只处理 `openDirectory` 请求；按 `webContents.id` 向对应 renderer 发送 `codex-web:workspace-directory-dialog` 请求（携带 requestId/title/defaultPath），等待 `workspace-directory-dialog-result`；超时 5 分钟或取消时返回 `{ canceled: true, filePaths: [] }`；非目录请求立即返回 canceled |
| `src/server/main.ts` | 新增 renderer→main 消息 `workspace-directory-dialog-result`，转交 `bridgeState.handleWorkspaceDirectoryDialogResult` 完成 Promise |
| `src/browser/shim.ts` | 收到 main→renderer 的 `codex-web:workspace-directory-dialog` 事件后，复用现有 `openSelectWorkspaceRootDialog()`（目录列表走 `workspace-directory-entries-request`）打开网页版目录选择器，并把选择结果回传 |
| `src/browser/workspace-root-dialog.tsx` | 新增 `initialDirectoryPath` 选项，支持主进程传入的 `defaultPath` 作为初始目录 |

**重建/部署**（prepare 只重建 asar；src 改动通过构建产物生效，重跑 prepare 后需重新 build）：

```bash
cd ~/codex-web-linux
export PATH="$HOME/.local/node24/bin:$PATH"
./scripts/prepare                 # 若刚重建过 asar
npm run build:server              # tsc + vite（src/server）
npm run build:browser             # 重新生成 scratch/asar/webview/assets/preload.js（含 shim）
systemctl --user restart codex-web-linux.service
```

**入口/验证**：刷新 `http://192.0.2.10:8215/` → Projects “+” → Create project → Local → Next →
“Add a folder on this computer” → Add → 网页版 “Select folder” 对话框列出 `/home/user`（可上下级导航）→
选择目录 → Select folder → 填项目名 → Create project → （首次会提示 Trust this folder）→ 项目出现在左侧 Projects。
已验证创建 `t8-codex-web-linux`（root `/home/user/codex-web-linux`）成功，截图与步骤见 `verification-t8.md`。

注意：该桥接只实现了目录选择；`openFile` 类 `showOpenDialog`（附件等）不走这里（附件仍走 `vscode://codex/pick-file`
的浏览器文件选择 + `/__backend/upload`）。多选目录暂按单选返回。

### 4.8 命令执行与审批（bwrap 受限，t9）

**现象**：在 8215 发“执行 shell 命令”请求时，assistant 只回显
`bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`，命令无法执行；journal 里 codex 侧报 sandbox 失败。

**根因（宿主限制，非 codex-web 缺陷）**：宿主为 Ubuntu 24.04，`kernel.unprivileged_userns_clone=1` 但
`kernel.apparmor_restrict_unprivileged_userns=1`，AppArmor 限制非特权 user namespace；codex 的
`workspace-write` 沙箱使用 bwrap 创建隔离环境，在配置 loopback 时失败（`RTM_NEWADDR Operation not permitted`）。
CLI 复现：`codex sandbox -- bash -c 'echo hi'` 必现；`codex -c sandbox_mode="danger-full-access" sandbox -- bash -c 'echo hi'` 正常输出。

**约束内的方案**：不改 sysctl / 不加 AppArmor profile、不改共享 `~/.codex/config.toml`（8214 也在用）、不改 `~/codex-web`：

- 新增 `scripts/codex-8215`（8215 专用包装脚本）：
  ```bash
  #!/usr/bin/env bash
  exec /home/user/.local/bin/codex -c 'sandbox_mode="danger-full-access"' "$@"
  ```
- `~/.config/systemd/user/codex-web-linux.service`：`Environment=CODEX_CLI_PATH=%h/codex-web-linux/scripts/codex-8215`
  （仅 8215 的 codex 子进程带此覆盖；8214 的 `codex-web.service` 仍用 `%h/.local/bin/codex`）。
- 效果（journal 证据）：8215 启动的 codex 命令行为
  `codex -c sandbox_mode="danger-full-access" -c features.code_mode_host=true app-server ...`；
  turn 日志 `requestSandboxPolicyType=dangerFullAccess resolvedApprovalPolicy=on-request resolvedApprovalsReviewer=auto_review`；
  8214 的 codex 进程仍为 `codex -c features.code_mode_host=true app-server ...`（无覆盖）。
- 审批策略保持 `~/.codex/config.toml` 的 `approval_policy="on-request"` / `approvals_reviewer="auto_review"`（未改）。

**验证**（2026-12-15 02:17–02:23，8215 浏览器）：

1. 线程内发 “Run the shell command `echo t9-browser-ok` and show me its raw output.” →
   `Worked for 17秒` / `ChatGPT said: t9-browser-ok`（无 bwrap 报错）。
2. 新线程发 “Use the shell tool to run `echo t9-approval-ok`. Before running it, request my approval...” →
   浏览器出现 Question 卡（Approve / Do not run），随后 `Command completed successfully: t9-approval-ok`。
3. 新线程要求用 `request_user_input` 先征询再执行 → 出现 Question 卡（`1 Approve` / `2 Deny` + `Send`），
   选择 Approve 并 Send 后模型执行 `echo t9-card-2`，输出 `t9-card-2`。截图见 `verification-t9.md`。

**安全含义 / 注意**：

- 8215 实例下模型发起的 shell 命令以 `tao` 身份**无 bwrap 沙箱**执行（可读写家目录、联网），与终端面板（§4.6）、
  `codex` CLI 的 `danger-full-access` 同等级别；8215 为无鉴权 plain HTTP（§开头），请仅在可信网络使用，
  需要时前置反代鉴权 / SSH 隧道。
- 仅影响 8215 启动的 codex 进程；共享 `~/.codex/config.toml` 未改（sha256 `102082b3…`，mtime 仍为 00:46），
  8214 的默认策略与行为不变（仍受 bwrap 限制）。
- `pending approval`（沙箱升级审批）在 full-access 下不会出现；浏览器可操作的是模型的 Question/request_user_input 审批卡。
  若在 8215 的权限菜单切到 “Ask for approval” 等档位，会显式下发 `workspace-write` 沙箱策略，可能重新触发 bwrap 失败；
  保持默认 “Custom (config.toml)” 即可（`-c sandbox_mode` 默认值生效）。
- 文案/审批仍受 `approvals_reviewer="auto_review"` 影响：危险操作可能由 auto-review 判定而不弹给用户；该配置属共享 `~/.codex`，本次未改。

### 4.9 Create project 提交无反应（多窗口焦点，t12）

**现象**：Create project → Local → Next → Add → 选目录 → 填名 → 点 “Create project” 后对话框不关闭、
Create 按钮保持禁用、无 toast/alert/console/journal 错误，Trust 提示不出现、项目未创建（t11 在 02:50–03:10 反复复现；
t12 在 03:19、03:25 也复现）。目录选择链路正常。

**根因**：主进程 `projectsManager.createLocal()` 在 `confirmProjectFolders()` 里用
`BrowserWindow.getFocusedWindow()` 选择渲染 “Trust this folder?” 的窗口（asar `eRe.confirm`，见
`early-bootstrap-916` 约 163044 行），再通过该窗口的 app-host 端口发起 trust 回调。codex-web 的浏览器 renderer 侧
默认订阅了该回调（`#ac`），所以只要选中的窗口有订阅，trust 请求就会发到它。

而 `src/server/electron/index.ts` 的 BrowserWindow 替身把 `BrowserWindow.focusedWindow` 设为**每个新建的
BrowserWindow**（构造器 `this.focusedWindow = window`），并没有真实浏览器焦点信息。codex-web 里每个 WebSocket
连接（每个浏览器标签页 / 其他客户端）都会经 `rendererWindowFactory` 创建一个 BrowserWindow；多标签或多客户端时，
`getFocusedWindow()` 可能返回**另一个标签/窗口**（最后创建或被 focus 的那个）。于是：

- Trust 回调发到了别人的窗口/隐藏窗口（那边的页面显示 Trust 对话框，或无人处理）；
- 点击 Create 的那个标签页里 `createLocal` 的 Promise 一直 pending → 按钮禁用、对话框不动、无任何报错（服务端只是在等用户确认）。

t8 成功、t11 失败是因为当时/后来 8215 同时连着多个浏览器窗口/客户端（`ss -tn` 可见多条来自操作机的 WS 连接），
“最后创建/聚焦”的窗口不再等于用户正在操作的标签页。

**修复（`src/` 内，不改主应用 asar）**：

| 文件 | 改动 |
|---|---|
| `src/browser/shim.ts` | 向主进程上报浏览器窗口焦点：`window` focus/blur、`visibilitychange`、`pointerdown`/`keydown`/`click` 捕获监听（用户或 JS 点击任意 UI 都会把焦点拉回本页），消息类型 `renderer-window-focus {focused}`；页面加载后先上报一次初始状态 |
| `src/server/main.ts` | socket 收到 `renderer-window-focus` 时调用 `bridgeState.setBrowserWindowFocus(window.webContents.id, focused)`；socket 关闭/窗口销毁时由 shim 清理 |
| `src/server/electron/index.ts` | 记录 `activeBrowserWebContentsId`；`BrowserWindow.getFocusedWindow()` 优先返回该 webContents 对应的存活窗口（没有焦点上报时回退旧逻辑）；`isFocused()` 同步使用它；`destroy()` 清理 |

**验证**（详见 `verification-t12.md`）：

- 修复前：点击 Create 后主进程无任何 project/confirm 日志，renderer 的 `createLocal` 停在等待；
- 修复后（保留 DEBUG 日志复现）：先用原始 WebSocket 连接新建一个更晚的窗口 #4（03:41:58），再在本页点 Create；
  stub 日志 03:42:10 `BrowserWindow.getFocusedWindow []` → `BrowserWindow#3.show []`（直接选中本页窗口，未再走
  `ensureWindow` 回退）；本页出现 Trust 对话框 → Trust folder → 项目创建成功；
- 清掉调试环境后再重启（MainPID 355133），刷新页面用纯 JS `.click()` 走完整流程（t12-probe6）同样成功，见截图。

**备注**：多实例共享 `~/.codex/.codex-global-state.json` 时，`local-projects` 缓存可能被另一个实例（8214）的旧内存状态
覆盖：t12 期间观察到 t8 创建的 `t8-codex-web-linux`/`codex-web-linux` 从侧栏缓存消失（app-server `project/list` 仍有记录），
与本 bug 无关，但属于共享 `~/.codex` 的已知限制（见 §9-1）。

### 4.10 测试残留清理与状态复位（t14）

2026-12-15 04:00–04:05 CST 按 captain 要求清理了移植/验证过程留下的测试数据，只动 `~/.codex` 应用数据、`/tmp` 与 `~/codex-web-linux` 文档；未触碰 `~/codex-web`、`codex-web.service`（8214）与 `~/.codex/config.toml`。

**清理前 → 清理后**：

| 对象 | 清理前 | 清理后 | 方式 |
|---|---|---|---|
| 项目（app-server `project/list`） | 8 个测试项目：`t8-codex-web-linux`、`codex-web-linux`、`t12-fix3`、`t12-probe2/3/5/6`、`t13-accept-proj` | **0**（`data: []`） | 逐个调用 app-server `project/delete {projectId}`（8215 停服时执行，与 8214 无关） |
| 线程（app-server `thread/list`） | 16 个用户线程（9 真实 + 7 测试） | **9 个真实线程** | 7 个测试线程逐个调用 `thread/delete {threadId}`：`Reply with exactly PONG`、`Request approval for shell command`、`Request shell command approval`、`Reply with exactly FINAL_OK`、`Request approval for echo command`、`Reply with FINAL2_OK`、`Request approval then run echo` |
| 线程缓存（`~/.codex/sqlite/codex.db` 的 `local_thread_catalog`） | 16 行（含 7 测试） | 9 行；`local_thread_catalog_sync_state.last_full_reconciled_at` 重置为 NULL 触发重扫 | 停服后 SQLite 事务删除 7 行（先备份 `codex.db`） |
| `.codex-global-state.json` | `local-projects={}`、`project-order` 无（t13 后已是干净状态） | 保持干净；无测试线程/项目引用 | 只读核验（未编辑） |
| 测试目录 `/home/user/t12-test-proj*` | 6 个空目录（proj ~ proj6） | 已删除 | `rmdir`（逐个确认空目录） |
| git 锁 | `~/.codex/vendor_imports/skills/.git/info/sparse-checkout.lock`（`index.lock` 已不存在） | 已删除 | `rm -f`（无 git 进程持有） |
| `/tmp` 测试残留 | `/tmp/t3_verify*`、`t7-*`、`t8-*`、`t9-*`、`t10*`、`t11*`、`t12*`、`t13*`、`probe_appserver*.py`、`prepare.new`、`codex-8215-wrapper`、`webview-terminal-browser.patch`、`codex-web-linux.service.bak-t9`、测试 `.png`（部分已被 t13 清掉） | 已删除 | 先列清单后按前缀删除；`/tmp/t14-backup` 为回滚备份保留 |
| 测试会话 rollout 文件（`~/.codex/sessions/2026/12/15/`） | 11 个（含 7 测试） | 4 个（真实会话 + 其 subagent/guardian） | 由 `thread/delete` 自动删除（备份在 `/tmp/t14-backup/sessions/`） |

**保留项**：

- 9 个真实线程：`测试`（`/home/user/anything`）、`同时启动三个子代理`（`/home/user/anything`）、`检查本目录当前工作`、`查看本仓库本地、git、生产服务器代码之间的一致性，并了解本项目`、`Define strategy` ×2、`继续推进`、`阅读指定对话`、`阅读指定对话 (2)`（`/home/user/Strategy` 等）；以及属于这些线程的 35 个 subagent/guardian 线程。
- `~/.codex/config.toml`（sha256 `102082b3…`，mtime 03:16，未改）；config 备份全部保留：`config.toml.bak-20261215-t13-orig`（要求保留）、`config.toml.bak-20261215-t11-restore`、`config.toml.bak-2026-12-14`、`config.toml.bak-20261214-132503`。
- `/tmp/chatgpt.deb`（官方 deb）、`/tmp/linuxprobe/`（§12 暂留）、`/tmp/t14-backup/`（t14 清理前快照：global-state、`state_5.sqlite`、`thread_history_1.sqlite`、`turn_metadata_1.sqlite`、`codex.db`、7 个测试 rollout jsonl、manifest；确认无误后可删）。
- 测试线程使用过的 cwd 目录 `/home/user/Documents/Codex/2026-12-15/{reply-with-exactly-pong,reply-with-exactly-final-ok,reply-with-exactly-final2-ok,use-the-request-user-input-tool,use-the-request-user-input-tool-2,use-the-request-user-input-tool-3,use-the-shell-tool-to-run}/`：按任务约束 b（只删明确列举的 `t12-test-proj*`）**未删除**，均为空/仅 outputs 目录。
- `state_5.sqlite` 的 `project_idempotency_keys` 8 行墓碑记录保留（app-server 幂等键，无害；代表已删项目）。

**复位**：停/启 `codex-web-linux.service`（只动 8215）；重启后 8215 的 app-server 为全新进程，`~/.codex/config.toml` 值生效（UI 显示 `GPT 6.3 Astra / Medium`），`config.toml` sha256 仍为 `102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22`。清理后核对：8215 active/HTTP 200（MainPID 357755），8214 MainPID 307425 未变/HTTP 200，`~/codex-web` 修改 0。

## 5. 构建与部署流程

Node 24 是本移植的运行/构建工具链（系统 Node 18 不能跑 `@electron/asar@4`）；`npm ci` 必须带 `--ignore-scripts`，
避免 `prepare` 生命周期在安装时触发完整解包/构建。

```bash
export PATH="$HOME/.local/node24/bin:$HOME/.local/bin:$PATH"
cd ~/codex-web-linux

# 0) 首次或依赖变更时
npm ci --ignore-scripts
npm rebuild better-sqlite3          # 关键：上游 better-sqlite3 已从 scratch/asar 删除，本项目自建此模块

# 1) 从 deb 重新生成 scratch/asar（22 patch + prettier）
CODEX_WEB_DEB=/tmp/chatgpt.deb ./scripts/prepare
#    或：CODEX_APP_SOURCE=download APP_VERSION=<ver> ./scripts/prepare   # 版本化 URL
#    或：CODEX_APP_SOURCE=download ./scripts/prepare                    # latest 通道
#    或：CODEX_WEB_DEB_URL=<url> CODEX_APP_SOURCE=download ./scripts/prepare

# 2) 构建浏览器 shim 产物（preload.js 等）与服务端
npm run build:browser
npm run build:server

# 3) 校验 patch 语义
python3 scripts/verify_patches

# 4) 重启本服务（只动 8215）
export XDG_RUNTIME_DIR=/run/user/1001 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus
systemctl --user restart codex-web-linux.service
```

说明：

- `prepare` 会 `rm -rf scratch/asar` 全量重建，**不要**在 8215 运行中执行（避免运行树被删/半写）；应先停服务或重建后立即重启。`prepare` 只操作 `~/codex-web-linux`，不碰 `~/codex-web`，所以对 8214 无影响。
- `npm run prepare` 会依次执行 `scripts/prepare && build:browser && build:server`；等价于上面 1-2 步，但不会自动重启服务。
- 只重建前端（例如只改了 shim）可跳过 `./scripts/prepare`：`npm run build:browser && systemctl --user restart codex-web-linux.service`。
- 只从已抽取资源重放 patch（不重新读 deb）：`CODEX_APP_RESOURCES=$PWD/scratch/deb/usr/lib/chatgpt/resources ./scripts/prepare_asar`；调试可加 `CODEX_PREPARE_STAGE=extract`。
- `scratch/deb` 保留原始抽取（443 MB），便于不重新下载 deb 就重建；`/tmp/chatgpt.deb` 可用于从全新 deb 重建。

---

## 6. 启动、重启、日志与状态命令

在交互式登录会话中可直接用 `systemctl --user`；通过 root/sudo/非会话 shell 操作时需带 tao 的运行时环境：

```bash
export XDG_RUNTIME_DIR=/run/user/1001
export DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus
# 或以 root 身份：
# sudo -u tao -H env XDG_RUNTIME_DIR=/run/user/1001 \
#   DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus systemctl --user ...
```

```bash
# 状态 / 启停
systemctl --user status codex-web-linux.service
systemctl --user start codex-web-linux.service
systemctl --user restart codex-web-linux.service
systemctl --user stop codex-web-linux.service
systemctl --user enable --now codex-web-linux.service
systemctl --user disable --now codex-web-linux.service

# 核心状态
systemctl --user show codex-web-linux.service \
  -p MainPID -p ActiveState -p SubState -p NRestarts -p ActiveEnterTimestamp --no-pager

# 日志（实时 / 最近 200 行）
journalctl --user -u codex-web-linux.service -f
journalctl --user -u codex-web-linux.service -n 200 --no-pager
journalctl --user -u codex-web-linux.service --since "10 min ago" --no-pager

# 端口与 HTTP 冒烟
ss -ltnp | grep -E ':(8172|8214|8215)\b'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8215/
curl -s -o /dev/null -w '%{http_code}\n' http://192.0.2.10:8215/
```

- 健康日志标志：`[AppServerConnection] Codex CLI initialized`、`Current reported app-server version: currentVersion=0.177.4`、`app routes mounted after ...ms`。
- 当前状态（2026-12-15 04:05 CST 核对，t14 清理后）：`codex-web-linux.service` active/running，MainPID **357755**，NRestarts 0；`ss` 显示 `0.0.0.0:8215` 由 357755 监听；本机与 LAN `curl` 均 HTTP 200、13,060 B 首页；侧栏 Projects 为空（`No projects`）、Recents 仅 9 个真实会话；模型默认 `GPT 6.3 Astra / Medium`（来自 `~/.codex/config.toml`）。
- **不要**对 `codex-web.service`（8214）执行 restart/stop/disable；排障隔离验证只动 `codex-web-linux.service`。必要时只读查看：

```bash
systemctl --user status codex-web.service --no-pager
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8214/
journalctl --user -u codex-web.service -n 50 --no-pager
```

---

## 7. 访问地址

| 地址 | 说明 |
|---|---|
| <http://192.0.2.10:8215/> | LAN 访问（推荐给同网段浏览器） |
| <http://127.0.0.1:8215/> | 主机本机访问 / SSH 隧道转发后访问 |
| 监听地址 | `0.0.0.0:8215`（`src/server/main.js --host 0.0.0.0 --port 8215`） |
| 版本 | 上游 `openai-codex-electron 26.1209.41427`（build 40556）；codex CLI `0.177.4` |

---

## 8. 与已有 8172、8214 服务的关系

| 端口 | unit | 工作目录 | 当前状态（2026-12-15 04:05） | 与本项目的关系 |
|---:|---|---|---|---|
| **8215** | `codex-web-linux.service` | `~/codex-web-linux` | enabled / active (running)，MainPID 357755（t14 清理后重启，NRestarts 0） | **本移植**，使用 Linux deb（26.1209.41427） |
| **8214** | `codex-web.service` | `~/codex-web` | enabled / active (running)，MainPID 307425，自 23:07:42 起未重启 | 原上游实例（macOS 包 26.1209.22210），**独立运行、不可改动**；本移植不 restart/stop 它 |
| **8172** | `codex-webui.service` | `~/codex-webui` | **disabled / inactive (dead)**，2026-12-14 23:35 起停止，8172 未监听 | 另一个无关的 NestJS WebUI（`pnpm start:prod`，`PORT=8172`）；不属于本项目，未启动/未修改 |

关系要点：

- 三个 unit 都是 `tao` 的 **user unit**，互不依赖；`codex-web-linux.service` 是独立副本，不是 `codex-web.service` 的 alias/override。
- 8214 与 8215 **共享同一个 `~/.codex` 和同一个 `~/.local/bin/codex`**（CLI 0.177.4），所以账号、Recents、线程数据是共享的；这带来跨实例线程写锁，见 §9-1。
- 本项目没有修改 `~/codex-web` 的源码、patches、unit 或端口。`~/codex-web` 的任何变动都不属于本移植范围。
- 8172 的 `codex-webui.service` 已 disabled，不要把它当作 8215 的依赖或替代；若未来启动它，会额外占用 8172（与 8214/8215 独立）。

隔离约束（运维必须遵守）：

1. 部署/重建/重启只作用于 `~/codex-web-linux` 与 `codex-web-linux.service`；不改 `~/codex-web`、`~/codex-webui` 的配置与文件。
2. 不用 `kill` 8214 的进程；不执行 `systemctl --user restart codex-web`。
3. 不在 `~/codex-web-linux` 中运行 nix 的 darwin 流程（`default.nix`/`flake.*` 仅上游原样保留，未适配）。

---

## 9. 已知限制

1. **共享 `~/.codex` 导致跨实例线程写锁**：8214 与 8215 共用同一个 `~/.codex` 与同一 codex CLI。一个实例打开某线程后，另一个实例再打开会报
   `thread ... already has an active writer` / UI 显示 **"This is open in another app / Close it there to continue here"**。
   - 临时办法：重启其中一个服务释放写锁（**只**能重启 `codex-web-linux.service`；不要重启 8214）。
   - 长期方案：给 8215 指定独立 `CODEX_HOME`（代价是失去与 8214 共享的历史记录/登录态）。当前未改。

2. **宿主 AppArmor 限制非特权 userns，影响 codex 的 bwrap 沙箱**：宿主
   `kernel.apparmor_restrict_unprivileged_userns=1` 使 codex 的 bwrap 沙箱报
   `bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted`，命令执行受影响、审批卡也无法正常触发
   （journal 有 `codex_sandboxing::violation ... operation_not_permitted`）。
   - 这是宿主/CLI 沙箱环境问题，与 8215 移植代码无关（8214 使用同一 CLI）。
   - **t9 已处理（仅 8215）**：8215 通过 `scripts/codex-8215` 注入 `-c sandbox_mode="danger-full-access"`，
     命令不再经过 bwrap，可正常执行；8214 仍用原生 CLI，行为不变（见 §4.8）。

3. **中文界面依赖登录后从服务端获取翻译**：`~/.codex/config.toml` 里有 `[desktop] localeOverride="zh-CN"`，
   但界面文案需要登录 ChatGPT 账号后从服务端获取翻译；**未登录时为英文**。这属于上游行为，不是 8215 移植缺陷。

4. **8214 与 8215 的底层差异**：8214 基于 macOS 包（原生模块为 Mach-O，终端不可用）；8215 基于 Linux deb
   （原生模块为 ELF x86-64，`node-pty` 可用，已验证可 load + spawn）。8215 的浏览器终端 UI 入口已由
   `webview-terminal-browser.patch` 打通（见 §4.6）：在聊天页打开 split-view 的 **“New tab” → “Terminal”** 即可，
   可执行真实命令（已实测 `echo ok` → `ok`）。

5. **上级基线同样存在的 UI 限制（t5 验证，判为与 8214 同源，不是移植回归）**：
   - ~~文件浏览 UI 入口~~：已由 §4.7 修复（浏览器内弹出 Select folder 目录选择器，可创建/打开项目）。
   - ~~终端面板 UI 入口~~：已由 §4.6 的 `webview-terminal-browser.patch` 修复（浏览器入口为 New tab → Terminal）。
   - **审批交互**：8215 在 full-access 覆盖下可正常执行命令；模型的审批询问以 Question 卡片（Approve/Deny + Send）在浏览器呈现并可操作（见 §4.8）。
     8214 仍受宿主 bwrap 限制，沙箱审批卡无法触发。

6. **下载分支默认 URL（t10 已修复）**：旧地址 `.../codex-app-prod/ChatGPT-linux-x64-<ver>.deb` 实测 404；现已改为官方
   版本化路径 `.../linux/deb/pool/main/c/chatgpt/chatgpt_<ver>_amd64.deb`（默认 latest 为
   `.../linux/deb/latest/chatgpt_amd64.deb`），并新增 `dpkg-deb -f` 的 Package/Architecture/Version 校验；
   `CODEX_WEB_DEB_URL` 仍可覆盖。实测记录见 `verification-t10.md`。`CODEX_APP_SOURCE=macos-zip` 保留给上游旧流程，不是本项目的运行路径。

7. **其它**：8215 无鉴权且为 HTTP（§开头安全提示）；`~/codex-web-linux` 不是 git 仓库，变更需自行备份/记录；
   `artifact-sessions/`、`sentry/`、`statsig-state.json*` 属运行时状态不要误删。

---

## 10. 后续同步上游的方法

### 10.1 同步 codex-web 源码（上游仓库更新）

上游基线与改动点很小（见 §3），建议用“重新导出 + 只重放差异”的方式：

```bash
# 1) 记录当前本地改动（prepare/prepare_asar/shim.ts/patches/README 等），或直接沿用当前文件
# 2) 取上游新代码到临时目录并覆盖非本地改动文件
git -C ~/codex-web archive --format=tar HEAD | tar -x -C /tmp/codex-web-new
# 3) 只把新代码中未本地改造的文件同步进 ~/codex-web-linux（保留 scripts/*、patches/*、README-linux.md 等）
# 4) 重新构建
cd ~/codex-web-linux
export PATH="$HOME/.local/node24/bin:$HOME/.local/bin:$PATH"
npm ci --ignore-scripts && npm rebuild better-sqlite3
CODEX_WEB_DEB=/tmp/chatgpt.deb ./scripts/prepare
npm run build:browser && npm run build:server
python3 scripts/verify_patches
systemctl --user restart codex-web-linux.service
```

注意：上游更新可能改 `src/browser/shim.ts` 的 `arch/platform` 或 `package.json` 依赖；合并后检查 §4.4 与 `npm ci --ignore-scripts`。

### 10.2 同步新版 ChatGPT Linux deb（主要升级路径）

1. **下载并校验新包**：
   ```bash
   # 示例：版本化官方 URL；或先用 .../linux/deb/latest/chatgpt_amd64.deb 查最新版本
   curl -fL --retry 3 -o /tmp/chatgpt.deb \
     https://persistent.oaistatic.com/codex-app-prod/linux/deb/pool/main/c/chatgpt/chatgpt_<NEWVER>_amd64.deb
   dpkg-deb -f /tmp/chatgpt.deb Package Version Architecture
   sha256sum /tmp/chatgpt.deb
   ```
2. **重建运行树并探测 patch**：
   ```bash
   cd ~/codex-web-linux
   export PATH="$HOME/.local/node24/bin:$HOME/.local/bin:$PATH"
   systemctl --user stop codex-web-linux.service   # 避免运行中删树
   CODEX_WEB_DEB=/tmp/chatgpt.deb ./scripts/prepare 2>&1 | tee /tmp/prepare-<NEWVER>.log
   ```
   - 如果全部 21 patch 成功（`rc=0`、无 `.rej`、最好 `fuzz=0`）：继续。
   - 如果 patch 因目标文件改名/上下文变化失败：按 `recon.md` §5.3 处理：
     1) `early-bootstrap-<数字>-<hash>.js` 用 chunk id 找新文件，并用 `scratch/asar/.vite/build/early-bootstrap.js` 内的 `r.u=e=>...` chunk map 校验 hash；
     2) `webview/assets/async/<id>.<hash>.js` 用 chunk id 找候选文件，用 patch 里的短标识符做内容锚点；
     3) 候选文件先 prettier（patch 是对 prettier 后的源码生成的），on the copy 做 `patch --dry-run`；只改 patch 头路径/最小上下文，保持 hunk 语义与调用顺序；
     4) 若新版本改了被测逻辑，更新 `patches/<name>.patch` 并同步改 `scripts/verify_patches` 断言。
3. **验证并上线**：
   ```bash
   python3 scripts/verify_patches            # 期望 21/21 PASS
   npm run build:browser && npm run build:server
   systemctl --user start codex-web-linux.service
   # 冒烟
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8215/
   journalctl --user -u codex-web-linux.service -n 100 --no-pager | grep -E 'Codex CLI initialized|app-server version|error' | tail -20
   # 基线隔离检查（只读）
   systemctl --user show codex-web.service -p MainPID -p NRestarts -p ActiveEnterTimestamp
   curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8214/
   ```
   - 重点回归：首屏、登录/设备检查、Statsig 回退、Sentry 是否禁停、线程标题、`?prompt=`、ProseMirror 移动端输入、`app://fs` 本地文件、原生 `pty.node`/`better-sqlite3` 加载（见 `verification/verify-t5.md`）。
4. 更新 `README-linux.md`/`README.md`/`recon.md` 中的版本、hash/文件映射与限制；把新 `verify_patches` 断言补上。
5. 如新版本改变 `app.asar.unpacked` 的原生模块（尤其更好的 sqlite3、node-pty、@parcel/watcher），确认 prepare 末尾删除策略仍成立：
   保留 `@parcel/watcher`（N-API，Linux 必需），删除上游 `better-sqlite3` 并使用本项目 `npm rebuild better-sqlite3`。

### 10.3 回滚

- 保留旧版 deb（或旧 `scratch/asar` 副本）与旧 `patches/`；按 §5 用旧 deb 重建即可回到旧版本。
- 任何回滚只影响 `~/codex-web-linux` 与 `codex-web-linux.service`，不触碰 8214。

---

## 11. 验证材料与快速自检

| 材料 | 内容 |
|---|---|
| `verification/verify-t5.md` | t5 独立验证：隔离性、页面渲染、历史/新建/收发、模型切换、刷新保持、版本与 node-pty；三个基线限制 |
| `verification/shots/` | 10 张截图（01-home、03-thread-deeplink、05-perm-menu-real、08-thread-after-cmd、15-file-browser、17-reload-persistence、19/20-8214、21-8215-home-final、verify-8215-model-picker） |
| `verification-t3.md`、`handoff-t3.md` | t3 patch 适配与手工重放记录 |
| `recon.md` | deb vs macOS asar 结构差异、原生模块清单、patch 目标重定位方法与 12 缺失澄清 |
| `scripts/verify_patches` | 24 条语义断言（覆盖 16 个 patch 目标文件 + 4 个终端入口 chunk + 移动端 host 桥/双端审批） |

最短自检：

```bash
# 本服务在跑
systemctl --user is-active codex-web-linux.service
ss -ltnp | grep ':8215 '
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8215/
# 8214 未被影响
systemctl --user show codex-web.service -p MainPID -p NRestarts -p ActiveEnterTimestamp
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8214/
# patch 语义完整
cd ~/codex-web-linux && python3 scripts/verify_patches
```

当前基线（2026-12-15 04:05 核对）：`8215 → HTTP 200（13,060 B）`，`8214 → HTTP 200（12,845 B）`；`8215` MainPID 357755，`8214` MainPID 307425（未变动）；
`codex-webui.service`（8172）disabled/inactive、未监听。

---

## 12. 临时文件清理状态

- **t14 清理后（2026-12-15 04:05）**：`/tmp` 下 t3/t7/t8/t9/t10/t11/t12/t13 的临时脚本、日志、中间目录与截图已全部删除（测试项目/线程/目录/锁的清理见 §4.10）；当前 `/tmp` 仅保留下方“修复期间暂留”两项以及回滚备份 `/tmp/t14-backup/`（确认状态无误后可删）。
- **修复期间暂留（按 captain 2026-12-15 指示先不删）**：
  - `/tmp/chatgpt.deb`：26.1209.41427 deb（532,449,018 B，sha256 `f5b16493…`，可由 §1 版本化 URL 重新获取）。
  - `/tmp/linuxprobe/`：Linux asar 原始解包（`usr/lib/chatgpt/resources/` 与 `asar/`），可由 `scratch/deb` 重建。
- 修复完成后可删除：`/tmp/chatgpt.deb`、`/tmp/linuxprobe/`（删除前确认无进程引用、无后续修复任务需要；`scratch/deb` 仍在项目内，不影响运行中的 8215）。
- 之前 t2/t3 阶段的临时日志/中间目录（`/tmp/t2-*`、`/tmp/t3-*` 等）以及 `/tmp/macprobe`、`/tmp/macref`（macOS 原始 asar 对照解包）已不在 `/tmp`；它们只是过程产物，可按 `recon.md` §1.3 从 `~/codex-web/scratch/ChatGPT.app/Contents/Resources/*.asar` 或本手册 §5/§10 重新生成。
- 不要删除运行中实例使用的 `/tmp/codex-web-uploads-*`、`/tmp/codex-app-tools-*`、`/tmp/codex-bwrap-synthetic-mount-targets-*` 等运行时目录。

## §4.11 性能：源站预压缩、长缓存与 preload 版本戳

- 预压缩：`node scripts/precompress-assets.mjs`（或 `pnpm precompress`）为 webview 资产生成 `.br` 旁路文件，`@fastify/static` 以 `preCompressed: true` 直接命中。实测 291.1 MB → 82.6 MB（8294 个文件）。
- 缓存策略：`/assets/async/*`（内容哈希）→ `Cache-Control: public, max-age=31536000, immutable`；`/assets/preload.js`（非哈希）→ `max-age=0`，并在 `index.html` 中以 `?v=<preload.js sha256 前 12 位>` 引用；`index.html` → `no-cache`。
- Statsig：`src/browser/shim.ts` 对 `ab.chatgpt.com`、`api.statsig.com`、`statsigapi.net`、`featuregates.org` 的 `fetch` 立即拒绝，避免启动时等待跨境超时；控制台仍可能保留一条 Statsig 网络错误日志（预期行为）。
- 重建顺序：`./scripts/prepare` → `pnpm build:browser && pnpm build:server` → `pnpm precompress` → 重启 `codex-web-linux.service`。`prepare` 会重置 `scratch/asar`，所以每次解包后都必须重新预压缩。
- 实测（域名单文件，Cloudflare HIT）：`448563…js` 3.13 MB br，30.4 s → 3.3 s；重复访问 182/184 个资源命中缓存，`DOMContentLoaded` 约 1.0 s；冷加载（全新浏览器）约 25 s 内首屏可见（旧行为 >45 s 仍可能是空白）。

## §4.12 重连不整页刷新（视图会话恢复）

原版 `shim.ts` 在 IPC WebSocket 断开后重连会 `window.location.reload()`（因为 app view 的 MessagePort 一次性移交）。现改为“视图会话恢复”：

- 渲染端在 `sessionStorage` 生成并保存 `codex-web:view-id`；首次连接带 `?view=<id>&fresh=1`，断线重连带 `?view=<id>`（不带 fresh）。
- 主进程（`src/server/main.ts`）用 `ViewerSession {viewId, socket, window, portBridge, expiryTimer}` 保存 app view：socket 断开时不再立即销毁窗口和 portBridge，而是保留并启动过期定时器；收到同 `viewId` 的重连时把新 socket 重新绑定到同一 window/portBridge，不新建窗口。
- 握手：主进程连接建立后发 `{type:"ipc-session-hello", resumed:boolean}`；渲染端收到 `resumed:true` 才允许 flush 队列（`bridgeReady`），并保留 outboundQueue 与 MessagePort 端点；收到 `resumed:false` 且此前连过才 reload（服务端重启/会话过期/视图被 evict 时的回退）。
- 调优：`CODEX_WEB_VIEW_TTL_MS`（默认 12 小时，断开后保留多久）、`CODEX_WEB_MAX_VIEWS`（默认 8，只淘汰已断开的旧会话，不踢正在连接的标签）。
- 已知取舍：断线期间在途的 IPC 请求仍会 reject（错误提示可见）；服务重启 / 超过 TTL / 超过上限被淘汰 / 工作区关闭视图后会回退为一次整页刷新；窗口保留期间占用一个 app view 会话（app-server 连接与线程状态）。
- 验证（2026-12-15）：重启 `cloudflared-dsh.service` 断开 WS 后，页面无 reload（`performance.getEntriesByType('navigation').length` 保持 1、`window` 标记与输入框草稿保留），恢复后终端面板可正常打开并拿到提示符；重启 `codex-web-linux.service` 时走回退路径整页刷新并正常渲染。

> Provenance, third-party attribution, and the pre-publication checklist are documented in [NOTICE.md](NOTICE.md).

## §4.13 升级与回滚（scripts/upgrade.mjs）

升级官方 `.deb` 时不要手工改 `scratch/`，用升级脚本：

```bash
# 已有本地 deb（推荐，离线可用）
node scripts/upgrade.mjs --deb /tmp/chatgpt_<version>_amd64.deb --keep

# 从官方通道下载指定版本
node scripts/upgrade.mjs --version <version>

# 生产切换：停服务 → 升级 → 启动 → 冒烟；任何一步失败自动回滚到旧 scratch/
node scripts/upgrade.mjs --deb /tmp/chatgpt.deb --apply --service codex-web-linux \
  --smoke-url http://127.0.0.1:8215/
```

行为：
- 开始时把现有 `scratch/` 改名备份为 `scratch.prev/`（保留上一版 deb + asar + `.br`）；
- 依次执行 `scripts/prepare` → `build:browser` → `build:server` → `precompress --force` → `verify_patches`；
- `--apply` 时用 `systemctl --user stop/start <service>` 管理服务；`--smoke-url` 会在启动后用 `scripts/smoke-test.mjs` 检查浏览器侧；
- 任一步失败（prepare/构建/补丁校验/健康检查/冒烟）自动把 `scratch.prev/` 换回并重启旧服务；
- 成功后默认删除备份；`--keep` 保留一份上一版，便于手工回退；
- `node scripts/upgrade.mjs --rollback --apply` 可手工切回 `scratch.prev/`。

注意：升级会替换 `scratch/asar/webview`，运行中的服务在构建窗口内会短暂读到不完整文件，因此生产升级请带 `--apply` 让服务先停后启。无 `--apply` 时脚本只重建文件，需要自行重启服务。

## §4.14 冒烟测试（scripts/smoke-test.mjs）

`puppeteer-core` 作为 devDependency 提供无头浏览器测试（不下载浏览器，使用系统 Chromium）：

```bash
npm ci                          # 需要 devDependencies
CHROME_PATH=/usr/bin/chromium node scripts/smoke-test.mjs http://127.0.0.1:8216/
```

检查项（全部通过才退出 0）：
1. 页面渲染出 “What should we work on?”；
2. 无 `pageerror`；
3. 无意外 console error（已忽略 Statsig 的 `ab.chatgpt.com` 网络错误）；
4. `crypto.randomUUID` 在非安全上下文可用（LAN 直连 HTTP 的 polyfill）；
5. `Show tabs -> Terminal` 打开终端面板并有 xterm 输出；
6. CDP 置离线 3 秒再恢复：WebSocket 断线重连后页面不整页刷新（`__smokeMarker` 与 `navigation` 条目保持不变）。

建议对 dev/staging 实例运行，不要在生产实例上执行（会打开终端并触发会话恢复测试）。测试实例建议使用独立的 `CODEX_HOME`，并确认已跳过首次引导（否则页面停在 “What type of work do you do?” 引导页，测试会超时）。`--screenshots <dir>` 可保存一张测试截图。

## §4.15 首屏性能说明（2026-12-15）

- `scripts/precompress-assets.mjs` 对大文件（≥1 MB）使用 Brotli quality 9，其余保持 5，可用 `BROTLI_QUALITY` 覆盖；`--force` 强制重建全部 `.br`。主包 `448563…js` 由 3.13 MB 降到 2.91 MB。
- `src/server/main.ts` 在返回的 `index.html` 中为 `codex-primary-runtime-preload` 指向的 chunk 注入 `<link rel="modulepreload">`，让主包从 HTML 解析阶段就开始下载（实测开始时间 227 ms → 24 ms，局域网首屏约 7.6 s → 5.6 s）。
- 真正把主包拆成按需加载需要在官方 webview 的源码/构建层做代码分割，本仓库只有官方构建产物，不能安全完成：主包被启动链 `import()` 依赖，屏蔽该包会导致白屏（`Failed to fetch dynamically imported module`）。此限制在 FE 侧无法绕过。


## §4.16 可选：密码登录（默认关闭）

默认不设环境变量时完全保持旧行为（无登录）。启用：

```bash
read -rs PW && printf '%s' "$PW" | node scripts/set-password.mjs
# 输出 scrypt$N$r$p$salt$hash，写入 unit 的 Environment=CODEX_WEB_PASSWORD_HASH=...
```

或在 unit 里用 `Environment=CODEX_WEB_PASSWORD_HASH_FILE=/path/to/hash` 引用文件。实现要点：

- 除 `/login`、`/api/login`、`/api/logout`、`/logout`、`/favicon.*` 外，所有路由都需要会话，包括 `/@fs/`、`/assets/*`、`index` 及 WebSocket `/__backend/ipc` 握手；
- 密码以 scrypt 哈希保存（脚本生成），校验用常量时间比较；每分钟同一来源（优先 `CF-Connecting-IP`，否则直连 IP）失败 5 次后返回 429；
- 会话是服务端内存中的随机 token，cookie `cw_session` 为 HttpOnly + SameSite=Lax，默认 30 天（`CODEX_WEB_SESSION_TTL_MS` 可调）；服务重启后需要重新登录；
- 源端口保持 HTTP，不强制 HTTPS（内网直连友好）；cookie 不设 Secure，因此 HTTP 直连和经 Cloudflare 的 HTTPS 都能用。同网段可嗅探密码与 cookie，这是按“内网、低安全要求”接受的取舍；
- 登录页是自包含 HTML（内联 CSS/JS，无外部资源），登录后回到 `?next=` 指定的原路径；登出用 `GET /logout` 或 `POST /api/logout`；
- 冒烟测试需要登录时设置 `SMOKE_PASSWORD`，脚本会自动在登录页填密码。

## §4.17 轻量移动端 `/m`、原生 Android 客户端与通道切换

`/m` 是同一个 codex-web 服务进程内新增的轻量移动端页面与 API（不是新的服务、不另起 codex/app-server 进程）：

- 访问 `http://<host>:<port>/m`（或 `/m/`）即可；静态文件来自仓库根目录 `mobile/`（可用 `CODEX_WEB_MOBILE_DIR` 覆盖）。
- `/m` 与无扩展名的 `/m/*` GET 请求回退到 `mobile/index.html`；`/m/` 下的相对资源（`app.js`、`api.js`、`ui.js`、`demo.js`、`base.css`、`screens.css`、`controls.css`、`manifest.webmanifest`、`icons/` 等）直接从 `mobile/` 提供；缺失的带扩展名资源返回 404，不会回退成 HTML。返回 `index.html` 时若其中没有 `<base>`，服务端会补一个 `<base href="/m/" />`，因此直接从 `/m`（无尾斜杠）打开时相对资源与 hash 路由也都正确。
- `/m/api/*` 不匹配时返回 JSON 404，不会被桌面端的 SPA 回退吞掉。
- 目标运行环境是 Android WebView（同源、纯 HTTP 内网可用）。`/m` 不依赖 Service Worker 或安全上下文，不要求 Secure cookie。
- 仅面向 Android，不做 iOS 专用界面。

### 鉴权

`/m` 与 `/m/api/*` **没有**加入公开路径，复用现有密码登录钩子（见 §4.16）：

- 启用 `CODEX_WEB_PASSWORD_HASH` / `CODEX_WEB_PASSWORD_HASH_FILE` 后，未登录访问 `GET /m`（带 `Accept: text/html`）会 302 到 `/login?next=/m`，登录后回到 `/m`；
- 未登录调用 `/m/api/*` 返回 `401 {"error":"Unauthorized"}`（JSON）；
- 未启用密码登录时行为与桌面端一致，直接可访问；
- 会话 cookie `cw_session` 为 HttpOnly + SameSite=Lax，不设 Secure，因此 HTTP 内网直连与 HTTPS 反向代理都能用；服务重启后需重新登录。

### 通道配置（`CODEX_WEB_CHANNELS`）

通道列表由环境变量 `CODEX_WEB_CHANNELS` 提供，内容是 JSON 数组，每项 `{ "id": string, "name": string, "url": string }`（`url` 只接受 http/https，会去掉尾部斜杠）。未设置或解析失败时退回到“本机”一个通道，其 `url` 为当前请求的 origin。

```bash
export CODEX_WEB_CHANNELS='[
  {"id":"local","name":"本机","url":"http://192.0.2.10:8215"},
  {"id":"office","name":"办公室","url":"http://10.0.0.8:8215"},
  {"id":"prod","name":"生产","url":"https://codex.example.com"}
]'
```

`GET /m/api/channels` 返回：

```json
{
  "channels": [
    {"id":"local","name":"本机","url":"http://192.0.2.10:8215","current":true},
    {"id":"office","name":"办公室","url":"http://10.0.0.8:8215","current":false}
  ],
  "current": "local"
}
```

- “当前通道”由请求 origin 判定：依次取 `X-Forwarded-Proto` / `X-Forwarded-Host`（存在时），否则用连接协议与 `Host`，再与各通道 `url` 的 origin 比较；第一个匹配的通道标 `current: true`。
- 如果配置里没有任何通道匹配当前 origin（例如用新 IP 访问），响应会追加一个 `id: "local"` 的当前通道（id 冲突时自动改成 `local-2` 等），保证界面始终有当前项。
- 切换通道是客户端行为（导航到目标通道的 `/m` 或由 Android 端保存服务器列表）；服务端不代理其他通道的请求。每条通道的登录态属于各自 origin，切换后可能需要重新登录。
- 无效条目（缺 id/name、非 http(s) url、重复 id）会被忽略并在服务日志中给出 `[mobile]` 警告。

### API 一览

除 `GET /m`、静态资源与 `GET /m/api/channels` 外，其余数据接口复用**当前 codex-web 进程内**的 app-host 连接（同一个 codex app-server，不新起进程），不经过 Owl RPC 端口、不调用 `codex`/app-server 命令行：

- 上游 Electron main 里的 host 服务通过 `patches/app-host-mobile-bridge.patch`（在 host 构造函数末尾挂一行 `globalThis.__codexMobileHost = this`）暴露给同进程的 server；`src/server/mobile-host-adapter.ts` 从 `__codexMobileHost.appServerConnectionRegistry.getConnection("local")` 取连接，只调用文档化的 `sendAppServerRequest` 与内部通知/server-request 注册接口。
- adapter 是**惰性**的：服务启动后第一次访问数据接口 / SSE 时才 attach（只访问桌面端不会挂载 adapter，也不注册任何移动端处理器）。attach 前若上游 host 还在启动，数据请求最多等待约 4 秒；仍不可用则返回 `503 {"error":"app_host_unavailable"}`。
- 通知订阅：`item/agentMessage/delta`、`turn/started`、`turn/completed`、`serverRequest/resolved`、`error`（另有 `item/*` 等但当前只处理这些）；server request：`item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`、`item/tool/requestUserInput`。
- server request 双端派发：`patches/app-host-mobile-dual-dispatch.patch` 修改 `app-server-host` 的 server request 路由，使得主进程注册了处理器的审批/提问仍会派发给桌面渲染端；`handleClientResponse` 对同一请求只接受第一个应答（桌面或移动端），另一端由 `serverRequest/resolved` 关闭。
- `/m` **不提供**任意 app-server 方法透传；只暴露下表的少量能力。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/m/api/channels` | 通道列表与当前通道（不依赖 app-host） |
| GET | `/m/api/health` | 服务可用性：`{ok, appHost, adapterAttached}`；`appHost` 在上游 host 尚未启动时最多等待约 5 秒再返回 `false`，不触发 adapter attach |
| GET | `/m/api/threads?limit=50` | 线程列表 `{threads:[{id,title,updatedAt,cwd,...}]}`，按 `updatedAt` 倒序（最近活动在前），排序后应用 `limit`（可选，上限 200）；`updatedAt` 为 epoch 毫秒；保留 app-server 原始字段，包含工作目录 `cwd`；无 `title` 时用 `preview` 截断兜底，再退回 `"未命名会话"`。底层 `thread/list` 必须带 `modelProviders: []` 与完整 `sourceKinds`（否则 app-server 会过滤掉线程） |
| GET | `/m/api/threads/:id` | 线程详情：`{thread:{...messages,pending,pendingApprovals}, threadId, messages:[{id,role,text,ts?,createdAt?,turnId?}], pending:[...]}`（同时保留嵌套在 `thread` 里的 messages/pending 以兼容不同客户端）；只映射 `userMessage`/`agentMessage` 文本，reasoning/命令/文件变更等 item 不进入消息列表；不存在的有效 UUID 或非法 id 返回 404 JSON |
| POST | `/m/api/threads` | 新建线程，body `{cwd?, model?}`（`cwd` 必须为绝对路径，省略用服务默认目录）；调用同一 app-host 的 `thread/start`，返回 `{ok:true, threadId}`；adapter 不支持时 501 `start_thread_not_supported` |
| POST | `/m/api/threads/:id/messages` | 发送消息，body `{text, clientId?}`，返回 `{ok, threadId, turnId}`；`message` 可作 `text` 别名。同一线程已有活动 turn 时返回 409 `{error:"turn_in_progress"}`（adapter 记录 `turn/start` 结果与 `turn/started`/`turn/completed` 事件，不依赖首条 delta 到达）；线程未加载时先 `thread/resume` 重试一次，未知线程返回 404 |
| POST | `/m/api/threads/:id/interrupt` | 停止当前生成，body `{turnId?}`（省略用 adapter 记录的活动 turn）；调用 `turn/interrupt`，返回 `{ok:true, threadId, turnId?}`；无活动 turn 返回 409 `no_active_turn`；不支持时 501 `interrupt_not_supported` |
| GET | `/m/api/threads/:id/events` | SSE 事件流：`ready` / `delta` / `done` / `approval` / `error`，支持 `Last-Event-ID` / `?since=` 重连回放 |
| POST | `/m/api/approvals/:id` | 处理待决审批/提问，body `{decision:"approve"|"reject", text?}`（别名：`approved`/`rejected`/`accept`/`deny`；`text` 也可写作 `answer`）。命令/文件/权限审批映射为 `{decision:"accept"|"decline"}`；`requestUserInput` 映射为 `{answers:{<questionId>:{answers:[text]}}}`（无 `text` 时用空字符串，`reject` 时回答空集合）；id 不存在或已处理返回 404 `{error:"approval_not_found"}` |
| GET | `/m/api/models` | 模型列表与当前选择 `{models:[{id,label,name,model,efforts,supportedReasoningEfforts,isDefault,...}], current:{model, effort}}`；`id` 统一为传给 `turn/start`/配置的规范模型名（`model.model`），`label`/`name` 取 `displayName`；`efforts` 是从 `supportedReasoningEfforts`（对象数组）抽出的字符串数组；`current` 来自 `config/read` |
| POST | `/m/api/settings` | 切换模型/推理强度，body `{model?, effort?}`；通过 `config/batchWrite` 写入 `model` / `model_reasoning_effort` 并 `reloadUserConfig`，随后 `config/read` 回读，返回 `{ok, current:{model, effort}}`；写入的是服务进程 `CODEX_HOME` 下的用户配置 |

### SSE 事件与断线重连

- 事件名：`ready`（连接就绪快照，无 `id`）、`delta`（`{type:"delta", threadId, turnId, itemId?, text}` 增量文本，来自 `item/agentMessage/delta`）、`done`（`{type:"done", threadId, turnId, status, error?}`，来自 `turn/completed`，`status` 常见 `completed`/`interrupted`/`failed`）、`approval`、`error`（`{type:"error", threadId, turnId?, message, error?, ...}`，来自 `error` 通知）。
- `approval` 事件：`state:"pending"` 时 data 同时给出扁平字段与嵌套对象，如 `{type:"approval", threadId, id, state:"pending", kind:"command"|"fileChange"|"permissions"|"userInput", title, command?, reason?, cwd?, turnId?, itemId?, questions?, permissions?, approval:{...同字段}}`；`state:"resolved"` 时带 `decision?`（`approve`→`accept`、`reject`→`decline`），或由 `serverRequest/resolved` 触发的 `{id, state:"resolved"}`；`serverRequest/resolved` 到达时会用 decline/空回答结清对应的等待 Promise，避免 app-server 永久挂起。
- `error` 通知只在带 `threadId` 时推送到对应线程；没有 `threadId` 的错误会丢弃（不会广播到所有线程）。
- 每个线程在服务端内存中保留最近 500 条事件、最长 15 分钟（按先到者淘汰），事件 `id` 按线程递增。
- 断线重连时浏览器 `EventSource` 会自动带 `Last-Event-ID` 头；也支持 `?since=<id>`。若该 id 仍在缓冲窗口内，服务端只补发缺失事件；若缓冲已淘汰、id 超前（如服务重启）或首次不带 id 连接，`ready` 事件中 `resync: true`，并附带 `activeTurn`（当前活动 turn 与已累积文本）与 `pendingApprovals` 快照，客户端应重新拉取一次线程详情对齐状态。`ready` 还带 `lastEventId`（该线程最新事件号）与 `threadId`。
- 服务每 15 秒发送一次 SSE 注释心跳（`: ping`）；支持 `X-Accel-Buffering: no` 以便反向代理关闭缓冲。服务重启后内存中的缓冲与活动 turn 状态会丢失，属于已知限制。

### 手动测试命令

```bash
# 本地隔离实例（端口 18215，CODEX_HOME=/tmp/cw-local-codex，不碰 8214/8215）
scripts/start-local-dev.sh restart
BASE=http://127.0.0.1:18215

curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$BASE/m"
curl -s "$BASE/m/api/channels" | head -c 500; echo
curl -s "$BASE/m/api/health"; echo
curl -s "$BASE/m/api/threads?limit=5" | head -c 500; echo
curl -s "$BASE/m/api/models" | head -c 500; echo
curl -sN "$BASE/m/api/threads/<threadId>/events" | head -n 20   # 另开终端观察 ready/delta/done

# 端到端探针：复用同一 app-host/app-server 的 thread/list + turn/start + SSE 流
node scripts/mobile-probe.mjs --base "$BASE"
node scripts/mobile-probe.mjs --base "$BASE" --send "Reply with exactly: mobile-probe-ok" --verbose

# 启用密码登录时验证：未登录 GET /m 应是 302 到 /login?next=/m；API 应是 401 JSON
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H 'Accept: text/html' "$BASE/m"
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/m/api/threads"
```

> 审批/提问的手动触发取决于 `CODEX_HOME` 的 `approval_policy`/沙箱配置：本地 `approval_policy=never`（danger-full-access）时普通命令不会产生 `requestApproval`，因此本机默认环境通常只能验证审批 handler 代码路径与 `POST /m/api/approvals/:id` 的 404/校验行为，无法端到端触发真实审批卡。

### 已知限制

- 只覆盖轻量浏览/对话/审批/模型切换，以及新建线程（`POST /m/api/threads`）与中断当前 turn（`POST /m/api/threads/:id/interrupt`）；桌面端的终端、文件树、工作区选择等能力不在 `/m` 中，仍使用桌面端。没有 steer、归档等入口。
- 同一线程同一时间只允许一个活动 turn（客户端需在发送期间禁用输入并等待 `done`）；移动端发出的 turn 结束前，其他客户端对同一线程的发送也会被拒绝。
- **审批/提问双端派发（先答先赢）**：一旦 `/m` 数据接口/SSE 被访问，adapter 就向当前进程的 app-server 连接注册 `commandExecution`/`fileChange`/`permissions` 审批与 `requestUserInput` 的处理器；`patches/app-host-mobile-dual-dispatch.patch` 让 `app-server-host` 同时把这几类 server request 派发给桌面渲染端，**移动端与桌面端看到同一请求，任一端先回答即生效**，另一端收到 `serverRequest/resolved` 后自动关闭审批卡。`mcpServer/elicitation/request` 未注册，仍只给桌面端。adapter 在当前进程生命周期内不会卸载；未决审批只有在任一端处理或收到 `serverRequest/resolved` 后才会结清，SSE 断开本身不会自动拒绝。实测流程见 `verification-dual-approval.md`。
- 会话历史只映射 `userMessage`/`agentMessage` 文本，reasoning/command/fileChange 等 item 不展示；`thread/read` 一次取回整个线程，长会话较大。
- `POST /m/api/settings` 通过 `config/batchWrite` 修改当前 `CODEX_HOME` 的用户配置（`model`、`model_reasoning_effort`）并热加载，会影响同一 `CODEX_HOME` 下的其他客户端；模型切换不按线程隔离。
- 事件缓冲、active turn 与待决审批仅保存在进程内存中，服务重启即丢失；多实例之间不共享。非 `thread/read` 能映射的字段（item 时间戳等）可能缺失。
- 通道切换不代理、不共享登录态；每个通道独立登录。
- `GET /m/api/channels` 的当前通道判定信任代理传入的 `X-Forwarded-*` 头，仅用于标注“当前”项，不参与鉴权。

### Android App

`android/` 是零第三方依赖的 Java 原生客户端（应用名 `Codex Mobile`，包名 `com.zijun.codexmobile`，minSdk 26 / targetSdk 35）。界面全部由本地 Android 组件渲染：通道列表、密码登录、会话列表（按最近活动倒序并显示工作目录）、对话页（轻量 Markdown，标题下显示工作目录）、审批/提问卡、模型与推理强度切换；**不使用 WebView**，只通过 HTTP/JSON 与 SSE 调用服务器的 `/m/api/*` 数据接口（登录用 `POST /api/login`），因此不会加载 `/m` 网页资源。每个通道的登录 cookie 独立保存在本机。构建、安装与真机验证清单见 `android/README.md`；APK 构建产物（`android/app/build/`、`local.properties`）不提交到仓库。
