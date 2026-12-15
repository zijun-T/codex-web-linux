# t2 → t3 交接：Linux 解包树、prepare 管线与 patch 现状

- 生成时间：2026-12-15 00:2x CST
- 执行者：builder（t2）
- 目标机：192.0.2.10，全部文件以 `sudo -u tao -H` 落地，属主 tao
- 约束遵守：未修改 `~/codex-web`（仅读取与 `git status`），未触碰 8214 进程；8215 目前空闲

---

## 1. t2 已完成的东西

### 1.1 新项目 `~/codex-web-linux`

- 源码来源：`git -C ~/codex-web archive --format=tar HEAD | tar -x -C ~/codex-web-linux`
  - 即上游 HEAD `d1a0a46` 的 62 个受控文件（含 `patches/`、`src/`、`scripts/`、`assets/`、`package.json`、`package-lock.json`、`vite.*.ts`、文档、nix 文件）。
  - 已排除：`scratch/`、`node_modules/`、`.git/`、`artifact-sessions/`、`sentry/`、`statsig-state.json*`、以及 `src/server/**/*.js|d.ts|map` 构建产物。
  - `recon.md` 保留在 `~/codex-web-linux/recon.md`。
- 依赖：`cd ~/codex-web-linux && npm ci --ignore-scripts` 完成（340 包，node_modules ≈ 202M）。
  - **注意：`--ignore-scripts` 导致 `node_modules/better-sqlite3/build/Release/*.node` 不存在**，t4 运行服务前需 `npm rebuild better-sqlite3`（或手动跑其 install 脚本）确认 Node 24 可用；`sharp`、`prettier`、`@electron/asar`、`vite`、`tsc` 均已可用。
  - 不能用 `npm ci` 直接跑：package.json 的 `prepare` 生命周期会触发完整 prepare 流程。
- 新项目相对 `~/codex-web` 的差异只有 3 个文件（其余源码逐字节相同）：
  1. `scripts/prepare`（重写，见 §2）
  2. `scripts/prepare_asar`（改造，见 §2）
  3. `src/browser/shim.ts:445-446`：`arch: "arm64"` → `"x64"`、`platform: "darwin"` → `"linux"`（按 captain 指示对齐 Linux）
  - `nix/`、`flake.*`、`default.nix` 原样保留未动（不参与本次移植）；`src/server/main.ts` 无 darwin 硬编码问题（320 行是 `process.platform === "darwin"` 条件分支，Linux 走 `os.release()`，安全）。

### 1.2 解包产物（t2 验收物）

- `scratch/deb/usr/lib/chatgpt/resources/`（443M）：从 `/tmp/chatgpt.deb` 选择性抽出的 `app.asar`（27,869,759 B）、`webview.asar`（432,503,578 B）、`app.asar.unpacked/`。
- `scratch/asar/`（483M，**15,799** 个文件；`webview/` 下 14,928 个文件 = 上游 14,925 + 3 个 assets overlay）。
- 7 个原生 .node 全部物化到 `scratch/asar`（全部 ELF x86-64）：
  - `node_modules/node-pty/build/Release/pty.node`（49,144 B；无 spawn-helper，属正常）
  - `node_modules/@parcel/watcher-linux-x64-glibc/watcher.node`（523,152 B）
  - `node_modules/better-sqlite3/build/Release/better_sqlite3.node`（2,051,920 B，**仅当前中止状态残留**，完整 prepare 末尾会删除）
  - node-hid ×2、@serialport bindings ×1、wl-device-kit serial_control ×1
- 当前 `scratch/asar` 的状态：**半处理**——完整 prepare 在 prettier 阶段退出（见 §3），因此 11 个存在的 patch 目标已被 prettier 格式化，但 20 个 patch 一个都没应用（除 prettier 副作用外与原始解包一致）。t3 重跑 `./scripts/prepare` 时会 `rm -rf scratch/asar` 全量重建，无需手工清理。

---

## 2. prepare / prepare_asar 改造说明

### 2.1 `scripts/prepare`（新逻辑）

默认本地源（不联网）：

```bash
./scripts/prepare            # 读 /tmp/chatgpt.deb，自动 dpkg-deb -f 取 Version
CODEX_WEB_DEB=/path/x.deb ./scripts/prepare
```

- 只解出 `./usr/lib/chatgpt/resources/{app.asar,webview.asar,app.asar.unpacked/*}` 到 `scratch/deb`（`dpkg-deb --fsys-tarfile | tar -x --wildcards`），不整包解 1.6GB。
- 版本号来自 `dpkg-deb -f "$DEB_PATH" Version`（当前 `26.1209.41427`），不写死。
- 可选分支：
  - `CODEX_APP_SOURCE=download APP_VERSION=<ver>`：下载 `CODEX_WEB_DEB_URL`（默认 `https://persistent.oaistatic.com/codex-app-prod/ChatGPT-linux-x64-<ver>.deb`，该 URL 未实际联网验证）。
  - `CODEX_APP_SOURCE=macos-zip APP_VERSION=<ver>`：保留原有 macOS zip 下载路径（原 26.1209.22210 URL），走 prepare_asar 的 legacy 分支。
- 两个脚本都会自动把 `$HOME/.local/node24/bin` 与 `$PWD/node_modules/.bin` 前置进 PATH（可用 `CODEX_WEB_NODE_DIR` 覆盖），直接 `./scripts/prepare` 无需手工 export。

### 2.2 `scripts/prepare_asar`（新逻辑）

- 新增 Linux 源分支：`CODEX_APP_RESOURCES=<dir>`；要求 `app.asar`、`webview.asar`、`app.asar.unpacked/` 三者共存，**先确认 unpacked 在 asar 同侧再 `asar extract`**（否则 ENOENT on native modules）。
- legacy 分支保留：`HOSTED_CODEX_APP_ZIP` + `scratch/ChatGPT.app/Contents/Resources/`。
- extract 前 `rm -rf scratch/asar`，避免旧版本残留。
- 新增 `CODEX_PREPARE_STAGE=extract`：解包 + assets overlay + PWA 图标生成后即退出（t2 验证用；默认 `all` 继续 prettier + patch）。
- prettier 文件清单仍由 `awk '/^\+\+\+ b\//...' patches/*.patch` 自动生成——t3 改写 patch 路径后无需额外改脚本。
- 20 个 patch 的调用顺序、`rm -rf scratch/asar/node_modules/better-sqlite3` 均原样保留；`@parcel/watcher` 不在删除列表，保留。

---

## 3. 当前运行结果

### 3.1 extract 阶段（已验证通过）

```bash
cd ~/codex-web-linux
CODEX_PREPARE_STAGE=extract ./scripts/prepare   # exit 0
```

### 3.2 完整 prepare（当前预期失败于 prettier）

```bash
./scripts/prepare    # exit 123，停在 prettier 步骤
```

prettier 报了 5 个“找不到文件”，对应 5 个改名的旧目标名：

```
[error] No files matching the pattern were found: "scratch/asar/webview/assets/async/448563.6989a96064.js".
[error] No files matching the pattern were found: "scratch/asar/webview/assets/async/418752.160b91ed69.js".
[error] No files matching the pattern were found: "scratch/asar/.vite/build/early-bootstrap-916-acea3364d7c16253.js".
[error] No files matching the pattern were found: "scratch/asar/.vite/build/early-bootstrap-868-c80a8c56aa1c07c1.js".
[error] No files matching the pattern were found: "scratch/asar/webview/assets/async/925098.bb78be93a0.js".
```

因为 `set -e`，patch 循环未执行。已存在的 11 个目标被正常 prettier。

---

## 4. patch 目标核对（基于 t2 解包树实测）

### 4.1 16 个唯一目标：11 个同名存在，5 个改名

| # | patch 里的旧路径（相对 `scratch/asar/`） | Linux 现状 | 新候选路径（相对 `scratch/asar/`） | 定位/校验证据 |
|---:|---|---|---|---|
| 1 | `.vite/build/app-server-host.js` | 存在 | 同左 | 版本漂移，上下文命中 |
| 2 | `.vite/build/early-bootstrap-868-c80a8c56aa1c07c1.js` | **缺失** | `.vite/build/early-bootstrap-868-d33c45db72eb3ef9.js` | `.vite/build/early-bootstrap.js` 映射 `868:"d33c45db72eb3ef9"`；文件 1,608,898 B |
| 3 | `.vite/build/early-bootstrap-916-acea3364d7c16253.js` | **缺失** | `.vite/build/early-bootstrap-916-d7f9461fabeceed4.js` | 映射 `916:"d7f9461fabeceed4"`；锚点 `updateDockIcon`(9) `setWindowContext`(2) `isAppServiceWindow`(8)；文件 4,736,069 B |
| 4 | `.vite/build/preload.js` | 存在 | 同左 | 与 macOS 字节一致 |
| 5 | `.vite/build/worker.js` | 存在 | 同左 | 仅 3 处小改，patch 精确命中 |
| 6 | `webview/index.html` | 存在 | 同左 | 仅 2 行入口 hash 不同（448563、348410）；5 个 index patch 全 OK |
| 7 | `webview/assets/async/126753.6e69b8e2d3.js` | 存在 | 同左 | 与 macOS 原版同名同 sha256（t1 已核，raw 树） |
| 8 | `webview/assets/async/230294.1ef19c7d5b.js` | 存在 | 同左 | 同上 |
| 9 | `webview/assets/async/386502.463c4ece70.js` | 存在 | 同左 | 同上 |
| 10 | `webview/assets/async/418752.160b91ed69.js` | **缺失** | `webview/assets/async/418752.147ed38093.js` | 同 chunk id `418752`；锚点 `prefillPrompt`(12)；134,369 B |
| 11 | `webview/assets/async/448563.6989a96064.js` | **缺失** | `webview/assets/async/448563.1b7af03fb0.js` | 同 chunk id；锚点 `beforeBreadcrumb`(2) `setAppServices`(1) `app://fs`(1)；8,836,375 B |
| 12 | `webview/assets/async/650231.1e5ae2aa68.js` | 存在 | 同左 | 与 macOS 原版同名同 sha256 |
| 13 | `webview/assets/async/807590.f0d50a69aa.js` | 存在 | 同左 | 同上 |
| 14 | `webview/assets/async/868961.35670e016a.js` | 存在 | 同左 | 同上 |
| 15 | `webview/assets/async/923553.d05a4d737c.js` | 存在 | 同左 | 同上 |
| 16 | `webview/assets/async/925098.bb78be93a0.js` | **缺失** | `webview/assets/async/925098.579bf446a9.js` | 同 chunk id；锚点 `toggleSidebar`(7)；1,852,010 B |

> 注：t2 解包树里 7 个 “同名同 sha256” 文件已被 prettier 重排过，直接用 `sha256sum` 与 macOS 原版比会不同（格式化副作用）；raw 字节一致性以 t1 报告为准。t3 全量重建后先 prettier 再 patch，不受影响。

### 4.2 需要改写的 patch 文件与其中的旧路径

**只有 5 个旧路径需要改，分散在 8 个 patch 文件里**（多文件 patch 注意别漏改）：

| 旧路径 | 需改写的 patch |
|---|---|
| `.vite/build/early-bootstrap-868-c80a8c56aa1c07c1.js` | `sentry-disable-shell.patch`、`app-host-json-rpc.patch` |
| `.vite/build/early-bootstrap-916-acea3364d7c16253.js` | `app-host-browser-windows.patch` |
| `webview/assets/async/448563.6989a96064.js` | `webview-initial-route.patch`、`webview-use-atfs-for-local-files.patch`、`webview-statsig-override-adapter.patch`、`webview-statsig-bootstrap-retry.patch`、`sentry-disable-webview.patch`、`webview-app-host-services.patch` |
| `webview/assets/async/925098.bb78be93a0.js` | `webview-electron-shim-close-sidebar.patch`、`webview-safe-header-left.patch` |
| `webview/assets/async/418752.160b91ed69.js` | `webview-prompt-search-param.patch` |

多文件 patch 清单（`---`/`+++` 出现多组，只改 `a/`、`b/` 路径，hunk 正文不动）：
- `app-host-json-rpc.patch`：230294、807590、923553、app-server-host、early-bootstrap-868
- `sentry-disable-shell.patch`：worker.js、early-bootstrap-868、app-server-host
- `webview-prompt-search-param.patch`：386502、418752、650231

改写命令示例（t3 可复制）：

```bash
cd ~/codex-web-linux/patches
sed -i \
  -e 's/early-bootstrap-868-c80a8c56aa1c07c1\.js/early-bootstrap-868-d33c45db72eb3ef9.js/g' \
  -e 's/early-bootstrap-916-acea3364d7c16253\.js/early-bootstrap-916-d7f9461fabeceed4.js/g' \
  -e 's/418752\.160b91ed69\.js/418752.147ed38093.js/g' \
  -e 's/448563\.6989a96064\.js/448563.1b7af03fb0.js/g' \
  -e 's/925098\.bb78be93a0\.js/925098.579bf446a9.js/g' \
  *.patch
```

---

## 5. 实测结果：as-is 8/20，改名后 20/20

### 5.1 不改 patch 直接按原顺序打（在副本 `/tmp/t2-probe-a/asar` 上，11 个存在目标已 prettier）

结果 **8 OK / 12 FAIL**（失败原因均为“找不到旧路径文件”，不是上下文不匹配）：

| 结果 | patch | 说明 |
|---|---|---|
| OK | webview-remove-csp / webview-style / webview-preload / webview-favicon / webview-pwa | 全打 `webview/index.html` |
| OK | webview-thread-title | 126753（同名存在） |
| OK | webview-prosemirror-inputmode | 868961（同名存在） |
| OK | preload-disable-device-check | preload.js |
| **FAIL** | webview-initial-route | 缺 `448563.6989a96064.js` |
| **FAIL** | webview-electron-shim-close-sidebar | 缺 `925098.bb78be93a0.js` |
| **FAIL** | webview-use-atfs-for-local-files | 缺 `448563.6989a96064.js` |
| **FAIL** | webview-statsig-override-adapter | 缺 `448563.6989a96064.js` |
| **FAIL** | webview-statsig-bootstrap-retry | 缺 `448563.6989a96064.js` |
| **FAIL** | webview-prompt-search-param | 386502 成功，缺 `418752.160b91ed69.js` |
| **FAIL** | sentry-disable-shell | worker.js 成功，缺 `early-bootstrap-868-*.js`（app-server-host 也未处理到） |
| **FAIL** | sentry-disable-webview | 缺 `448563.6989a96064.js` |
| **FAIL** | webview-safe-header-left | 缺 `925098.bb78be93a0.js` |
| **FAIL** | app-host-json-rpc | 230294/807590/923553 成功，缺 early-bootstrap-868 等 |
| **FAIL** | webview-app-host-services | 缺 `448563.6989a96064.js` |
| **FAIL** | app-host-browser-windows | 缺 `early-bootstrap-916-*.js` |

### 5.2 把 5 个新候选复制到旧名 + prettier 后按原顺序打（副本 `/tmp/t2-probe-b2`）

**20/20 全部 rc=0，0 失败。** 带 offset/fuzz 的 hunk：

| patch | hunk 情况 |
|---|---|
| webview-initial-route | 3 hunks: offset +5（111951 / 111971 / 137828） |
| webview-electron-shim-close-sidebar | offset +51（37313） |
| webview-use-atfs-for-local-files | offset +400（457244） |
| webview-statsig-override-adapter | offset +479（249413） |
| webview-statsig-bootstrap-retry | offset +479（248262） |
| webview-prompt-search-param | 386502 精确；418752 offset -6（5909） |
| sentry-disable-shell | worker.js 精确；early-868 hunk offset +17（55412）；app-server-host hunk **fuzz 1** offset +13（85349） |
| sentry-disable-webview | offset +353（424924） |
| webview-safe-header-left | offset +51（37540） |
| app-host-json-rpc | 230294 **fuzz 1** offset +13（52485）；early-868 offset +17（55070） |
| webview-app-host-services | offset +353（419194） |
| app-host-browser-windows | 916 offset +28（210326） |
| 其余 8 个（5 个 index、thread-title、prosemirror、preload） | 全部无 offset/fuzz |

`fuzz 1` 的两个 hunk 与 t1 §5.4 的人工核对结论一致（Sentry 初始化点插入、`encodingLevel` 替换），语义已核对。逐 patch 完整日志在 `/tmp/t2-probe-b2/logs/*.log`（临时目录，t6 可清）。

> 这正是 t3 需要达到的状态：改 patch 路径并依赖 prepare_asar 现有的“先 prettier 再 patch”流程，无需复制改名文件。

---

## 6. crypto.randomUUID polyfill（必须作为独立 patch 纳入）

- 来源：现有 macOS 工作树 `/home/user/codex-web/scratch/asar/webview/index.html` 顶部手工插入的 24 行内联脚本；不在任何上游 patch / raw asar 中。
- 作用：`http://192.0.2.10:8215` 非安全上下文没有 `crypto.randomUUID`，renderer 启动依赖它。
- 已生成可直接使用的 patch 文件：**`~/codex-web-linux/handoff-t3-webview-crypto-randomuuid.patch`**（内容见下，t3 复制到 `patches/webview-crypto-randomuuid.patch`）。
- 验证情况：在“已应用 5 个 index.html patch 的 prettier 后 `index.html`”上 `patch --batch --forward --strip 1` rc=0（在 `/tmp/t2-probe-a/asar` 上实测；上下文锚定 `<head>` / `<meta name="referrer">`，不受 remove-csp 等影响）。
- 建议顺序：放在 `webview-pwa.patch` 之后（或 5 个 index patch 之后任意位置，最后统一放在 20 个 patch 之后也可），**不要**放在 remove-csp 之前以免上下文变化。建议追加在 `webview-pwa.patch` 之后：
  ```bash
  patch --batch --forward --strip 1 --directory scratch/asar < patches/webview-crypto-randomuuid.patch
  ```
- 注意：`index.html` 在 prettier 文件清单里（由 `webview-*.patch` 的 `+++ b/webview/index.html` 提供），所以该 patch 在 prettier 之后应用，其插入的脚本不会被再次格式化，无需额外处理。
- **不要**带走 `index.html.bak`（macOS 工作树遗留备份）。

Patch 文件内容（与 `handoff-t3-webview-crypto-randomuuid.patch` 相同）：

```diff
--- a/webview/index.html
+++ b/webview/index.html
@@ -1,6 +1,39 @@
 <!doctype html>
 <html lang="en" data-build="<!-- PROD_BUILD_TAG_HERE -->">
   <head>
+    <script>
+      /* Plain-HTTP LAN access is not a secure context, so crypto.randomUUID is
+         absent while the renderer depends on it during startup. */
+      (function () {
+        var c = window.crypto;
+        if (!c || typeof c.randomUUID === "function") return;
+        if (typeof c.getRandomValues !== "function") return;
+        Object.defineProperty(c, "randomUUID", {
+          configurable: true,
+          writable: true,
+          value: function () {
+            var b = new Uint8Array(16);
+            c.getRandomValues(b);
+            b[6] = (b[6] & 0x0f) | 0x40;
+            b[8] = (b[8] & 0x3f) | 0x80;
+            var h = [];
+            for (var i = 0; i < 16; i++)
+              h.push((b[i] + 0x100).toString(16).slice(1));
+            return (
+              h.slice(0, 4).join("") +
+              "-" +
+              h.slice(4, 6).join("") +
+              "-" +
+              h.slice(6, 8).join("") +
+              "-" +
+              h.slice(8, 10).join("") +
+              "-" +
+              h.slice(10, 16).join("")
+            );
+          },
+        });
+      })();
+    </script>
     <meta name="referrer" content="origin" />
     <!-- PROD_BASE_TAG_HERE -->
     <base href="/" />
```

（该版本为 prettier 风格排版；效果与 recon §8 的原始手工版本等价，逻辑逐行一致。）

---

## 7. t3 TODO 清单（可直接照做）

1. 改写 `patches/*.patch` 里 5 个旧路径（§4.2 的 sed 命令，覆盖 8 个 patch 文件）。
2. `cp handoff-t3-webview-crypto-randomuuid.patch patches/webview-crypto-randomuuid.patch`。
3. 在 `scripts/prepare_asar` 中合适位置（建议 `webview-pwa.patch` 之后）追加该 patch 的 `patch` 调用；`awk` prettier 清单会自动带上 `webview/index.html`，无需改。
4. 重跑完整流程并确认 exit 0：
   ```bash
   cd ~/codex-web-linux
   ./scripts/prepare
   ```
   验收断言：
   ```bash
   test ! -e scratch/asar/node_modules/better-sqlite3                    # 保留上游删除行为
   test -f scratch/asar/node_modules/@parcel/watcher-linux-x64-glibc/watcher.node  # Linux 新增保留
   test -f scratch/asar/node_modules/node-pty/build/Release/pty.node
   test ! -e scratch/asar/node_modules/node-pty/build/Release/spawn-helper  # 不应出现
   grep -q "crypto.randomUUID" scratch/asar/webview/index.html
   test ! -e scratch/asar/webview/index.html.bak
   test ! -e scratch/asar/webview/index.html.orig
   find scratch/asar -name '*.rej' -o -name '*.orig' | wc -l   # 期望 0
   ```
5. 如遇 hunk 偏移/fuzz 变化：先确认是否忘了对 5 个改名候选跑 prettier（prepare_asar 会自动做，只要 patch 的 `+++ b/` 路径已改对）。
6. 之后 t4：构建前先 `npm rebuild better-sqlite3`（或确认其二进制存在），再 `npm run build:browser && npm run build:server`，端口 8215 启动，切勿动 8214。**t3 不要启动服务。**

---

## 8. 注意事项 / 已知风险

- **版本漂移**：Linux deb `26.1209.41427`（build 40556）≠ macOS 基线 `26.1209.22210`（build 38863）。patch 文本可应用≠运行时语义正确，回归留给 t5；不要再做“对齐版本差异”的大改。
- **prettier 顺序不可变**：patch 针对 prettier 格式化后的源码；`prepare_asar` 必须先 prettier 后 patch。`index.html` 5 个 patch 顺序（remove-csp → style → preload → favicon → pwa）不可随意调。
- **t2 留下的半成品状态**：`scratch/asar` 已 prettier 了 11 个目标、未打任何 patch；`scratch/deb` 是原始 deb 解包资源。t3 重跑 prepare 会自动重建 `scratch/asar`（`rm -rf scratch/asar`），无需手工清理。
- **不要**从 macOS 版拷 `spawn-helper`、`objc-js`、`permissions.node`。
- **隔离**：全程 `sudo -u tao -H` 操作，`~/codex-web-linux` 全树无 root/其他属主文件（`find . -not -the service user` = 0）。不要用 codex-host 直接写 `/home/user` 下文件（会造成属主错乱）。
- **8214 / 服务现状**：`8214` 由 tao 用户手工启动的进程持有（PID 307425，`node src/server/main.js --host 0.0.0.0 --port 8214`，自 2026-12-14 23:07:42 起运行，`http://127.0.0.1:8214/` 返回 200），**本机不存在 `codex-web.service` systemd 单元**（`systemctl status codex-web` → Unit could not be found，且无任何 *codex* unit）。8215 当前空闲。不要 kill/重启 307425 及其子进程。
- **临时产物**（t6 可清理，不影响项目）：`/tmp/t2-probe-a`、`/tmp/t2-probe-b`、`/tmp/t2-probe-b2`、`/tmp/t2-single`、`/tmp/t2-probe-c`、`/tmp/t2-full-prepare.log`、`/tmp/webview-crypto-randomuuid.patch`、`/tmp/index.before.html`；以及 t1 的 `/tmp/linuxprobe`、`/tmp/macprobe`、`/tmp/macref`、`/tmp/scratch_vs_macref.txt`。其中 probe-a 副本含失败 patch 留下的 `.orig` 文件，仅用于探测，不属于交付树。

---

## 9. 隔离性验证记录（t2 收尾时）

- `~/codex-web` 工作树：`git status --porcelain` 仍只有 38 个未跟踪的 `src/server/**/*.js|d.ts|map` 编译产物（与 t2 开始前一致），**0 个已跟踪文件修改/删除**。
- `find ~/codex-web -newermt '2026-12-15 00:00' -not -path '*/.git/*'`：空（无工作树文件在 t2 期间被写入）；仅 `.git` 目录 mtime 因只读 `git status` 刷新到 00:06。
- 路径隔离：`/home/user/codex-web`（inode 9052938）与 `/home/user/codex-web-linux`（inode 9321569）是两个独立目录（同一文件系统 /dev/mapper/ubuntu--vg-ubuntu--lv，无符号链接/硬链接共享）。
- 进程/端口：8214 仍由 PID 307425 监听（elapsed 01:07+，`curl http://127.0.0.1:8214/` → 200）；其子进程（app-data / app-server-host / worker）仍在；8215 未被占用；未创建/修改任何 systemd 单元。
