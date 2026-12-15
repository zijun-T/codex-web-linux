# t3 验证记录：Linux 构建补丁适配

- 生成时间：2026-12-15 00:35 CST
- 基线：ChatGPT Linux deb 26.1209.41427（/tmp/chatgpt.deb）
- 执行：`cd ~/codex-web-linux && ./scripts/prepare`（完整流水线）
- 隔离：未修改 ~/codex-web；8214（codex-web.service user unit，MainPID 307425）保持 active

## 1. prepare 全流程

- `./scripts/prepare` exit 0（从空 scratch/asar 重建：解包 -> assets overlay -> PWA 图标 -> prettier -> 21 个 patch -> 删除 better-sqlite3）
- 21 个 patch 调用 / 29 个文件 section，全部 rc=0
- `fuzz` 出现次数：0；无 FAILED、无 can't find file、无 .rej/.orig/.bak
- 保留行为：`scratch/asar/node_modules/better-sqlite3` 已删除；`@parcel/watcher-linux-x64-glibc/watcher.node` 保留；无 macOS spawn-helper

## 2. 逐个 patch 的 rc / fuzz / offset（手工顺序重放，独立于 prepare）

```
01 rc=0 fuzz=0 offset_hunks=0 patches/webview-remove-csp.patch
02 rc=0 fuzz=0 offset_hunks=0 patches/webview-style.patch
03 rc=0 fuzz=0 offset_hunks=0 patches/webview-preload.patch
04 rc=0 fuzz=0 offset_hunks=0 patches/webview-favicon.patch
05 rc=0 fuzz=0 offset_hunks=0 patches/webview-pwa.patch
06 rc=0 fuzz=0 offset_hunks=0 patches/webview-crypto-randomuuid.patch
07 rc=0 fuzz=0 offset_hunks=0 patches/webview-thread-title.patch
08 rc=0 fuzz=0 offset_hunks=3 patches/webview-initial-route.patch
09 rc=0 fuzz=0 offset_hunks=1 patches/webview-electron-shim-close-sidebar.patch
10 rc=0 fuzz=0 offset_hunks=0 patches/webview-prosemirror-inputmode.patch
11 rc=0 fuzz=0 offset_hunks=1 patches/webview-use-atfs-for-local-files.patch
12 rc=0 fuzz=0 offset_hunks=1 patches/webview-statsig-override-adapter.patch
13 rc=0 fuzz=0 offset_hunks=1 patches/webview-statsig-bootstrap-retry.patch
14 rc=0 fuzz=0 offset_hunks=1 patches/webview-prompt-search-param.patch
15 rc=0 fuzz=0 offset_hunks=2 patches/sentry-disable-shell.patch
16 rc=0 fuzz=0 offset_hunks=1 patches/sentry-disable-webview.patch
17 rc=0 fuzz=0 offset_hunks=0 patches/preload-disable-device-check.patch
18 rc=0 fuzz=0 offset_hunks=1 patches/webview-safe-header-left.patch
19 rc=0 fuzz=0 offset_hunks=2 patches/app-host-json-rpc.patch
20 rc=0 fuzz=0 offset_hunks=1 patches/webview-app-host-services.patch
21 rc=0 fuzz=0 offset_hunks=1 patches/app-host-browser-windows.patch
```

> offset 来自版本漂移（Linux 26.1209.41427 vs macOS 26.1209.22210），上下文全部精确命中；fuzz 已全部消除。

## 3. 等价性证明

把“extract + 同一 prettier 清单 + 手工顺序执行 21 个 patch”的树与 `./scripts/prepare` 的产物比较：

```
diff -r -x better-sqlite3 /tmp/t3-work scratch/asar   -> 完全一致
```

说明 prepare_asar 的 prettier/patch 顺序与手工重放完全等价，且脚本中的 21 条 patch 调用逐一执行成功（set -e 下 exit 0 即全部 rc=0）。

## 4. 语义核对（scripts/verify_patches，21/21 PASS）

```
PASS webview-remove-csp                         :: index.html 无 Content-Security-Policy / default-src none
PASS webview-style                              :: index.html 含 safe-header-left 变量 + 启动 logo overflow:hidden + 448563 新 hash 引用
PASS webview-preload                            :: index.html 注入 <base href="/"> 与 preload.js module script
PASS webview-favicon                            :: index.html 含 favicon link 且 webview/favicon.svg 存在
PASS webview-pwa                                :: index.html 含 manifest link 且 manifest.json、pwa-icon-512.png 存在
PASS webview-crypto-randomuuid                  :: index.html 含 randomUUID polyfill（非安全上下文）
PASS webview-thread-title                       :: 126753 含 hostedThreadTitle 并设置 document.title
PASS webview-initial-route                      :: 448563 初始路由/导航回调/初始侧栏状态生效
PASS webview-electron-shim-close-sidebar        :: 925098 暴露 __ELECTRON_SHIM__.closeSidebar
PASS webview-prosemirror-inputmode              :: 868961 含 pointerInput/setPointerInput/inputmode:none 逻辑
PASS webview-use-atfs-for-local-files           :: 448563 去掉 app://fs 前缀（本地文件走 atfs）
PASS webview-statsig-override-adapter           :: 448563 将 overrideAdapter 注入 Statsig 初始化
PASS webview-statsig-bootstrap-retry            :: 448563 首次 bootstrap 失败即回退（request >= 0）
PASS webview-prompt-search-param                :: 三文件 ?prompt= 搜索参数回填生效
PASS sentry-disable-shell                       :: worker.js/app-server-host 在 dsn 前、early-868 在 ipcMode 前插入 enabled:!1
PASS sentry-disable-webview                     :: 448563 webview Sentry 初始化前插入 enabled:!1（beforeBreadcrumb）
PASS preload-disable-device-check               :: preload.js deviceCheckSupported 固定 false
PASS webview-safe-header-left                   :: 925098 安全区左偏移固定 0px
PASS app-host-json-rpc                          :: 230294/807590/923553/app-server-host 的 encodingLevel 改 jsonCompatible；early-868 目标类改 jsonCompatible 且保留 1 处上游未改的另一类
PASS webview-app-host-services                  :: 448563 合并 __ELECTRON_SHIM__.services 到 appServices
PASS app-host-browser-windows                   :: 916 注册 setRendererWindowFactory 并创建主窗口

SUMMARY: 21 checks, 21 passed, 0 failed
```

16 个唯一目标文件全覆盖：index.html、early-bootstrap-868/916、app-server-host.js、worker.js、preload.js、448563、925098、418752、386502、650231、126753、230294、807590、923553、868961。

## 5. 补丁改动摘要

- 5 个改名目标：patch 头路径重写（868/916 由 early-bootstrap.js 的 hash map 校验；448563/925098/418752 按 chunk id + 内容锚点定位）。
- webview-style.patch 中 index.html 的 `codex-primary-runtime-preload` 上下文行同步改为 448563 新 hash。
- 2 处 fuzz 消除（仅上下文行）：sentry-disable-shell 的 app-server-host `po(` -> `pa(`；app-host-json-rpc 的 app-server-host `class tt` -> `class tr`。
- 新增 patches/webview-crypto-randomuuid.patch（plain-HTTP LAN 的 crypto.randomUUID polyfill），在 webview-pwa 之后应用。
- patch 调用统一加 `--no-backup-if-mismatch`，避免 offset 场景产生 .orig 垃圾文件（不改语义）。
- 未发现“不适用/需重新设计”的补丁：20 个上游 patch 全部按原语义应用。

## 6. 复跑方式

```bash
cd ~/codex-web-linux
./scripts/prepare                  # full pipeline, expect exit 0
python3 scripts/verify_patches     # 21/21 PASS
```
