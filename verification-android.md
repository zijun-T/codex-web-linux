# verification-android.md — Android APK 与 WebView 通道/登录行为验证（t7）

- 日期：2026-12-15（Asia/Shanghai）
- 仓库：`/home/user/anything/codex-web-linux`，分支 `mobile`（未 commit、未 push）
- 验证人：tester（t7，attempt `5036a56e-9960-449e-934d-562138220319`）
- 结论：**通过（含 1 项需处理的重要发现：当前 APK 早于源码脱敏改动，发布前需重建）**。APK 结构/manifest/签名符合预期；Android 源码实现覆盖通道列表、SharedPreferences、WebView 配置、返回键、`<url>/m`、登录与 401 跳转；Chromium 移动视口替代验证 16/16 通过；无密钥/大文件/构建产物进入待提交文件。本机无 KVM/模拟器/真机，未做真机安装启动。
- 本文件不含密钥；生产内网地址按仓库脱敏约定写作 `192.0.2.10`（不重复写入真实内网地址）。

## 1. APK 产物检查

| 项 | 实测值 |
| --- | --- |
| 路径 | `android/app/build/outputs/apk/debug/app-debug.apk`（另有 `output-metadata.json`） |
| 大小 | **111,907 bytes**（`ls -l`） |
| SHA256 | `edf0cd0eccace66a3c636cb9256edff8492c19514cc6b16e67492cb3f3eedfd6` |
| 构建时间 | 2026-12-15 17:41:09（**早于** 18:14:41 的 strings.xml/README 脱敏改动，见 §5 发现 1） |
| 归档内容 | 31 个条目，解压总计 121,421 bytes；`classes.dex` 5,548 B + `classes2.dex` 30,812 B；`res/` 为原生布局/drawable/mipmap/xml；**无 HTML/JS 资源**（页面全部来自所选服务器的 `/m`）；最大条目 30,812 B |
| 签名 | `apksigner verify`：`Verifies`；v2 scheme=true，v1/v3/v3.1/v4=false；1 个签名者 `C=US, O=Android, CN=Android Debug`（RSA 2048，debug 自动密钥）；证书 SHA-256 `a9edac8b…e27d55` |
| 构建类型 | debug（`application-debuggable=true`；`build.gradle` 仅定义 release 无签名/无 minify；`android/.gitignore` 排除 `*.apk`/`*.jks`/`*.keystore`） |

`aapt dump badging` / `aapt dump xmltree AndroidManifest.xml` 实测：

| Manifest 项 | 实测值 |
| --- | --- |
| package / version | `com.zijun.codexmobile`，versionCode `1`，versionName `1.0.0` |
| compileSdk / targetSdk / minSdk | 35 / 35 / **26** |
| 权限 | 仅 `android.permission.INTERNET`（`aapt dump permissions` 只有这一项） |
| 应用名 | `application-label:'Codex Mobile'`（`strings.xml` 的 `app_name`） |
| 启动 Activity | `com.zijun.codexmobile.MainActivity`（MAIN + LAUNCHER，`exported=true`） |
| 第二 Activity | `com.zijun.codexmobile.WebViewActivity`（`exported=false`，`configChanges=orientation\|screenSize\|...`，`windowSoftInputMode=adjustResize`） |
| 明文 HTTP | `android:usesCleartextTraffic=true`（0xffffffff）+ `android:networkSecurityConfig=@0x7f080000` |
| network_security_config | APK 内 `res/xml/network_security_config.xml`：`base-config cleartextTrafficPermitted=true`，`trust-anchors` 仅 `system` |
| 主题/标签 | `AppTheme`、`application-icon` 为 adaptive launcher 资源；`supports-screens` 全档 |

## 2. Android 工程代码检查

工程：`android/`（Gradle 8.9 wrapper → 腾讯镜像，AGP；纯 Java 17，无第三方依赖；`android/app/src/main/java/com/zijun/codexmobile/` 6 个类 + 资源）。

### 启动页（通道列表 / SharedPreferences）— `MainActivity` + `ChannelAdapter` + `ChannelStore`

- 启动页 `activity_main.xml`：`channel_list`（ListView）+ `empty_view` + `add_channel`；条目 `item_channel.xml` 显示 `channel_name`、`channel_url`、`channel_badge`（上次使用）以及编辑/删除按钮；新增/编辑弹窗 `dialog_channel.xml`（`edit_name`、`edit_url`）。
- 持久化：`ChannelStore` 使用 `SharedPreferences("codex_mobile", MODE_PRIVATE)`，键 `channels` 为 `[{name,url}]` JSON 数组，`selected_url` 记录上次使用；解析失败回退空列表不崩溃。
- 增删改：`MainActivity.showChannelDialog` 校验名称/URL 必填、地址归一化、重复地址拦截（忽略大小写）；编辑被选中通道时同步更新 `selected_url`；删除被选中通道会清空 `selected_url`；`onResume` 重新加载刷新。
- 地址归一化 `ChannelStore.normalizeBaseUrl`：缺协议补 `http://`；仅接受 `http(s)` 且必须有 host；去掉尾部 `/`；粘贴 `.../m` 会自动剥掉；URL 内 `user:pass@` 会被丢弃不落盘。
- 选择通道：点击条目 `store.setSelectedUrl(channel.url)` → `startActivity(WebViewActivity)`，Intent 携带 `EXTRA_NAME`/`EXTRA_URL`；**打开地址 = `ChannelStore.mobileUrl(baseUrl)` = `<base>/m`**。

### WebView（`WebViewActivity`）

- 初始 URL：`startUrl = ChannelStore.mobileUrl(baseUrl)`；无效/缺 host/非 http(s) 显示错误页；`onSaveInstanceState` 保存 `lastUrl` 与 `webView.saveState`，重建时恢复。
- JS/DOM storage/cookies：`setJavaScriptEnabled(true)`、`setDomStorageEnabled(true)`、`setDatabaseEnabled(true)`、`setJavaScriptCanOpenWindowsAutomatically(true)`、`setSupportMultipleWindows(true)`、`setUseWideViewPort(true)`、`setLoadWithOverviewMode(true)`、`setSupportZoom(false)`、`setMixedContentMode(MIXED_CONTENT_COMPATIBILITY_MODE)`、UA 追加 ` CodexMobile/<versionName>`；`CookieManager.setAcceptCookie(true)`、`setAcceptThirdPartyCookies(webView, true)`、`onPause` 时 `CookieManager.flush()`；debug 构建启用 `WebView.setWebContentsDebuggingEnabled(true)`。
- 导航策略 `handleNavigation`：同 host 的 `http(s)`（`/m`、`/login`、`/api/login`、静态资源、服务端 302）返回 false → 留在 WebView 内；不同 host 的 `http(s)` 及 `mailto:`/`tel:` 等交给系统 `ACTION_VIEW`（无应用时 Toast）；`about/javascript/data/blob` 放行；`target="_blank"`/`window.open` 经 `onCreateWindow` 建临时 WebView 按同一策略路由后销毁，不弹窗。
- 返回键：`onBackPressed` → `webView.canGoBack()` 时 `goBack()`，否则 `super.onBackPressed()`（结束 WebViewActivity 回到通道列表）；左上角「←」直接 `finish()` 回列表；右上角「↻」`reload()`。
- 错误/安全：主文档 `onReceivedError` 显示错误页 + 重试；`onReceivedSslError` 一律 `handler.cancel()` 并提示，不提供继续访问；顶部进度条；`retry_button` 重连。
- 登录流程：登录页 `/login?next=…` 与 `fetch('/api/login')` 与后续跳回 `/m` 均同 host，留在 WebView；`HttpOnly` 的 `cw_session` 由 WebView CookieManager 自动携带与落盘；页面内 401 应用逻辑 `location.replace('/login?next=...')` 同样同 host，在 WebView 内完成。
- Android 15（targetSdk 35）edge-to-edge：`SystemBars.apply` 对 API 35+ 处理状态栏/IME insets（top bar 顶部落入状态栏区域、底部避让导航栏/输入法）。

## 3. 运行时验证：本机无法跑模拟器 → Chromium 移动视口替代

### 模拟器/真机尝试（未强求）

- `/dev/kvm` 不存在；`~/android-toolchain/sdk` 只有 `build-tools/cmdline-tools/licenses/platform-tools/platforms`，**无 `emulator`、无 `system-images`**；`~/.android/avd` 不存在；`adb devices` 仅有陈旧的 `emulator-5554 offline`（无对应 emulator/qemu 进程）。
- `adb -s emulator-5554 shell getprop ro.build.version.release` → `adb: device offline`；`adb -s emulator-5554 install -r android/app/build/outputs/apk/debug/app-debug.apk` → `adb: device offline`。
- 因此**未进行真机/模拟器安装与启动**，以下为 WebView 内容层替代验证（Chromium 152，UA 模拟 Android 14 Pixel 8 + `CodexMobile/1.0.0`，视口 412x915、DSF=2、`isMobile/hasTouch`）。

### 替代验证结果（16/16 通过，脚本 `/tmp/android-webview-substitute.cjs` 为临时文件未入库）

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| `<url>/m` 在 WebView 类 UA 下渲染 | PASS | 18215：`title=Codex`、`channel-pill=本机`、2 个 `thread-item`、`viewport=width=device-width...`、overflowX=0、UA 含 `CodexMobile/1.0.0`；截图 `01-webview-home.png` |
| DOM storage（localStorage） | PASS | 设置 sheet 选「深色」→ `cw-mobile-theme=dark`，重载后 `html[data-theme=dark]` 与 localStorage 均保持；随后恢复「跟随系统」 |
| 通道 sheet + 同 host 切换 | PASS | sheet 列出 本机(`/18215/m`, current) / 备用节点(`/18216/m`)；点击备用节点 → 同标签页到 `http://127.0.0.1:18216/m`，标题胶囊「备用节点」、列出 1 个会话（对应 Android `handleNavigation` 同 host 留在 WebView 的策略）；截图 `02-webview-channels.png`、`03-webview-channel-switched.png` |
| 返回（历史存在） | PASS | `goBack` 回到 `http://127.0.0.1:18215/m` 且 `home-view` 渲染（对应返回键 `canGoBack→goBack`） |
| 密码通道 `/m` → 登录页 | PASS | 18217（C 实例，`CODEX_WEB_PASSWORD_HASH` 启用）：同标签页 302 到 `http://127.0.0.1:18217/login?next=%2Fm`；截图 `04-webview-login.png` |
| 登录后回 `/m` | PASS | 填口令提交 → `http://127.0.0.1:18217/m`，`home-view` + 1 个会话；截图 `05-webview-after-login.png` |
| 登录 cookie HttpOnly | PASS | 页面 `document.cookie=""`（不暴露 `cw_session`），但刷新 `/m` 仍保持登录、`fetch('/m/api/threads')` 返回 200（cookie 自动携带） |
| 会话失效 401 跳登录 | PASS | 清除 cookie 后点刷新 → 应用跳 `http://127.0.0.1:18217/login?next=%2Fm`（当前路径保留）；截图 `06-webview-401-redirect.png` |
| 页面错误 | PASS | A/C 两场景 0 page errors、0 异常控制台错误 |

- 局限：Chromium 不是 Android System WebView，以上只证明**网页内容**在移动 UA/视口下的渲染、DOM storage、cookie/登录、401 跳转与通道链接行为；不覆盖 Android 原生层（SharedPreferences 持久化、返回键、cleartext 策略实际执行、insets、WebView 版本差异）。这些通过 §2 代码检查确认，仍建议真机补测（见 §5）。

## 4. 仓库干净度（APK / Android 工程未带入密钥、大文件、非目标内容）

- `git status --short --untracked-files=all android`：仅 47 个源码/配置/资源文件（`.gitignore`、`README.md`、Gradle 脚本/wrapper、`app/src/main/**`），**无 APK、无 `build/`、无 `.gradle/`、无 `local.properties`、无 keystore**。
- `git check-ignore -v`：`app-debug.apk` 与 `intermediates` → `android/.gitignore:8:**/build/`；`local.properties` → `:3:local.properties`；`.gradle` → `:2:.gradle/`。`git status --ignored android` 仅显示 `.gradle/`、`app/build/`、`local.properties` 三项被忽略。
- 密钥扫描：`android/**`（排除 build/.gradle）`password|secret|token|api[_-]?key|BEGIN .*PRIVATE|scrypt|cpa.key|<旧生产IP>` 0 命中；无 `.jks/.keystore/.p12/.pem/.key`；APK 内条目按关键字扫描无密钥内容（唯一命中见 §5 发现 1 的旧地址字符串）。
- 体积：源码树 `android/app/src` 268K、`gradle/` 56K、`README.md` 12K；最大工程文件为 `gradle-wrapper.jar` 43,504 B；`android/app/build` 5.6M 与 `android/.gradle` 688K 均被忽略。
- `android/.gitignore` 明确排除 `**/build/`、`*.apk`、`*.aab`、`*.ap_`、`*.dex`、`*.jks`、`*.keystore`、`local.properties`、`.gradle/`；`gradle-wrapper.properties` 的 distributionUrl 指向 `mirrors.cloud.tencent.com`（第三方镜像，若公开仓库在意可改回官方源）。
- 未执行 `git commit` / `git push`。tester 仅新增 `verification-android.md`；未修改 Android 源码或 APK。

## 5. 发现（只报告，不修）

1. **【重要】当前 APK 早于源码脱敏改动，发布/安装前需重建**：
   - APK 构建于 17:41:09；`android/app/src/main/res/values/strings.xml` 与 `android/README.md` 在 18:14:41 被改为脱敏示例地址 `http://192.0.2.10:8215`。
   - 实测 APK 的 `resources.arsc` 中 `dialog_url_hint` 仍为**脱敏前的内网生产地址** `http://<旧内网IP>:8215`（本报告不复述该 IP；在仓库文本中已 0 处出现），`android/app/build/intermediates/**` 亦残留旧串（已忽略）。
   - 影响：t6 交付的 APK 与当前源码不一致，且输入框提示会把用户导向旧生产地址；APK 被 `.gitignore` 忽略、**不会进 GitHub**，但分发/安装前应执行 `cd android && ./gradlew assembleDebug` 重建，并重新计算大小/SHA256（届时哈希会变化，不再是 `edf0cd0e…`）。仓库文本中的旧 IP 已清除。
2. **跨 host 通道切换会跳出 App（设计/体验提示）**：`WebViewActivity.handleNavigation` 只比较 host。同 host（含不同端口，如本机 18215→18216）留在 WebView 内切换（替代验证已覆盖）；不同 host 的 `/m` 通道链接会交给系统浏览器，不在 App 内切换。App 内切换不同服务器的路径是「返回通道列表 → 选择另一通道」（符合 README 设计，但若期望在 `/m` 内直接切换跨主机通道，当前行为是跳出 App）。
3. **未做真机/模拟器运行时验证**：无 `/dev/kvm`、无 emulator/system-images/AVD，`adb` 设备 `emulator-5554` 为 offline 陈旧条目。需在真机或支持 KVM 的环境补测：APK 安装启动、SharedPreferences 持久化、系统返回键、cleartext HTTP 实际放行、WebView 内登录/cookie、Android 15 insets、`<input type=file>`（当前未实现，`/m` 仅文本消息，t6 已注明）。
4. **次要/信息项**：
   - `setMixedContentMode(MIXED_CONTENT_COMPATIBILITY_MODE)` 允许 HTTPS 页面加载部分 HTTP 子资源（为内网 HTTP 兼容；安全备注）。
   - debug 构建带 `application-debuggable` 并在 debug 时开启 WebView 远程调试（预期；正式分发需签名 release 包，签名材料不在仓库）。
   - `onCreateWindow` 创建的临时 popup WebView 仅开启 JS、未开 DOM storage，仅用于路由后立即销毁，一般不影响；`grep` 时 `networkSecurityConfig` 字符串不在 dex（在 manifest/资源中），属正常。

## 6. 复现命令

```bash
cd /home/user/anything/codex-web-linux
APK=android/app/build/outputs/apk/debug/app-debug.apk
BT=~/android-toolchain/sdk/build-tools/35.0.0
ls -l "$APK"; sha256sum "$APK"
$BT/aapt dump badging "$APK" | head -20
$BT/aapt dump permissions "$APK"
$BT/aapt dump xmltree "$APK" AndroidManifest.xml | grep -E "usesCleartextTraffic|networkSecurityConfig|INTERNET|MainActivity|WebViewActivity|minSdk|targetSdk"
PATH="$HOME/android-toolchain/jdk17/bin:$PATH" $BT/apksigner verify --verbose --print-certs "$APK"
python3 -c "import zipfile;z=zipfile.ZipFile('$APK');print(len(z.infolist()));[print(i.file_size,i.filename) for i in z.infolist()]"
# 旧 APK 中残留 hint（应仅重建前出现）：
python3 -c "import zipfile,re;d=zipfile.ZipFile('$APK').read('resources.arsc');print([m.group().decode() for m in re.finditer(rb'http://[0-9a-zA-Z.:/_-]+', d)])"
# 仓库干净度：
git status --short --untracked-files=all android
git check-ignore -v "$APK" android/local.properties android/.gradle
# 替代验证（需本机 18215/18216/18217 实例在运行；脚本为临时文件）：
node /tmp/android-webview-substitute.cjs
```

替代验证截图：`/tmp/cw-android-substitute/01-webview-home.png` … `06-webview-401-redirect.png`；日志 `/tmp/android-substitute.log`。

## 后续（captain，已处理 t7 的待办项）

- 源码脱敏后已重建 APK：`android/app/build/outputs/apk/debug/app-debug.apk`（111,907 bytes，SHA256 `1cb873a3bb75b5b28e2e0fadf96d2cb0ede5f56187a59c65033ab536c99e0b2e`）；`resources.arsc` 中旧内网地址计数为 0，`dialog_url_hint` 为 `http://192.0.2.10:8215`；`apksigner verify` v2 通过。
- 本报告上文记录的 `edf0cd0e…` 是重建前 APK 的 SHA，仅用于对照。
- 变更与报告已提交到仓库（main/mobile 同一提交）。
