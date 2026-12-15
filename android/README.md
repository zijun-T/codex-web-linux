# Codex Mobile（Android WebView 壳）

`/m` 轻量移动端客户端的 Android 外壳：一个极简的原生通道列表 + WebView，不复制任何
移动端业务逻辑，也不另起 codex 进程。页面、登录、SSE、通道信息全部来自所选 codex-web
服务器自己的 `/m`。

- 应用名：**Codex Mobile**
- 包名 / applicationId：`com.zijun.codexmobile`
- 版本：`1.0.0`（versionCode 1）
- minSdk 26（Android 8.0+），targetSdk / compileSdk 35
- 纯 Java + 平台框架 API，**无第三方依赖**（没有 AndroidX / Material / Kotlin）

## 功能

1. **启动页（通道管理）**
   - 列出已保存通道的「名称 + 地址」，例如 `家里的 codex-web — http://192.0.2.10:8215`。
   - 添加、编辑、删除、点击选择通道；数据存在 `SharedPreferences`
     （文件 `codex_mobile`，键 `channels` 为 JSON 数组，`selected_url` 记录上次使用的通道）。
   - 删除被选中的通道会同步清掉 `selected_url`；编辑地址时「上次使用」标记跟随新地址。
   - 地址归一化：不写协议默认 `http://`；去掉结尾 `/`；若粘贴了 `.../m` 会自动去掉
     再保存为服务器根地址；只接受 `http://` / `https://` 且必须有 host；URL 里如果带了
     `user:pass@` 会在保存前丢弃；同一地址不能重复添加。
   - 未选中的通道不会自动打开；每次进入 WebView 都由用户点击卡片触发。
2. **WebView（`WebViewActivity`）**
   - JavaScript、DOM storage 开启；`CookieManager` 接受 cookie 并允许第三方 cookie；
     暂停时 `flush()` 落盘，`HttpOnly` 的登录 cookie 由 WebView 自动携带。
   - 允许明文 HTTP：`usesCleartextTraffic="true"` + `network_security_config.xml`
     的 `base-config cleartextTrafficPermitted="true"`（通道是任意的内网/自建地址，
     默认 http，见「安全说明」）。
   - 地址栏策略：`<通道地址>/m`。**同 host** 的 http(s) 导航（`/m`、`/login`、
     `/api/login`、静态资源、服务端 302）都留在 WebView 内；其他 host 的链接以及
     `mailto:` / `tel:` 等交给系统浏览器/对应 App（没有可处理的应用时 Toast 提示）。
     `target="_blank"` / `window.open` 走 `onCreateWindow`，按同一策略路由，不会弹新窗口。
   - 返回键：WebView 有历史则 `goBack()`；历史到头再返回就结束 WebView 回到通道列表
     （在通道列表再按返回退出应用）。左上角「←」任何时候直接回通道列表，右上角「↻」刷新当前页。
   - 登录：服务器 401/302 -> `/login?next=/m` 的页面与 `fetch("/api/login")` 都在
     WebView 内完成，cookie 写入后回到 `/m`，无需 App 侧处理密码。
   - 加载中显示顶部 3dp 进度条；主文档加载失败显示错误页（找不到服务器 / 连接失败 /
     超时 / HTTPS 握手失败等）和「重试」按钮；HTTPS 证书错误一律 `handler.cancel()`
     阻止继续，不提供「继续访问」。
   - 标题栏显示通道名称与通道地址；状态栏图标为浅色、与深色标题栏一致。
   - UA 追加 `CodexMobile/<versionName>`。
   - 屏幕旋转不重建 Activity；进程被杀后恢复 WebView 状态（`saveState` / `restoreState`）。
   - 调试包（debuggable）自动开启 `WebView.setWebContentsDebuggingEnabled(true)`，可用
     `chrome://inspect` 调试；release 构建不开启。
3. **移动端适配**
   - 深色标题栏 + 浅色内容区；Android 15（API 35）强制 edge-to-edge 时，通过
     `SystemBars` 给标题栏加状态栏 inset（深色背景延伸到状态栏后面）、给根布局加
     导航栏 / IME 底部 inset（`adjustResize` + IME inset），不会出现内容被状态栏或输入法遮挡；
     Android 14 及以下沿用系统默认 fitSystemWindows 行为。
   - 状态栏颜色：#0F172A；浅色导航栏图标（API 27+）；`allowBackup="false"`。

## 目录结构

```
android/
├── build.gradle                 # 根构建脚本（AGP 8.7.3）
├── settings.gradle              # google()/mavenCentral() 仓库
├── gradle.properties
├── gradlew / gradlew.bat        # Gradle 8.9 wrapper
├── gradle/wrapper/              # wrapper jar + properties（distribution 走腾讯镜像）
├── local.properties             # 本机 SDK 路径（.gitignore，不入库）
├── .gitignore                   # 忽略 build/、.gradle/、APK、签名文件等
└── app/
    ├── build.gradle
    └── src/main/
        ├── AndroidManifest.xml
        ├── java/com/zijun/codexmobile/
        │   ├── Channel.java          # 数据模型（name + url）
        │   ├── ChannelStore.java     # SharedPreferences 持久化 + URL 归一化
        │   ├── ChannelAdapter.java   # 通道列表卡片
        │   ├── MainActivity.java     # 启动页：通道增删改选
        │   ├── WebViewActivity.java  # WebView 壳：导航 / cookie / 外链 / 错误页
        │   └── SystemBars.java       # Android 15 edge-to-edge insets
        └── res/                      # layout、drawable、mipmap 图标、主题、网络安全配置
```

## 本机工具链位置

本机原本没有 Java / Android SDK，工具链全部装在用户可写目录
`~/android-toolchain`（未使用 sudo，也未改动系统目录）：

| 组件 | 位置 / 版本 |
| --- | --- |
| JDK 17 | `~/android-toolchain/jdk17`（OpenJDK 17.0.21，Temurin 下载超时后改用本机已有的 FRC 便携 JDK 17 副本） |
| Android SDK | `~/android-toolchain/sdk` |
| cmdline-tools | `~/android-toolchain/sdk/cmdline-tools/latest`（commandlinetools-linux-11076708） |
| platform-tools（adb） | `~/android-toolchain/sdk/platform-tools` |
| platforms | `~/android-toolchain/sdk/platforms/android-35` |
| build-tools | `~/android-toolchain/sdk/build-tools/35.0.0`（含 aapt2 / apksigner） |
| Gradle | wrapper 固定 8.9，发行包：`https://mirrors.cloud.tencent.com/gradle/gradle-8.9-bin.zip`；另有一份解压好的 `~/android-toolchain/gradle/gradle-8.9` |
| Gradle 缓存 | `~/.gradle`（AGP 8.7.3 及传递依赖已下载） |

> 本机 JDK 注意事项：`jdk17/lib/security/cacerts` 原来是 Ubuntu 的符号链接，指向不存在的
> `/etc/ssl/certs/java/cacerts`，导致 `sdkmanager` / Gradle 报
> `trustAnchors parameter must be non-empty`。已用系统 CA 包
> `/etc/ssl/certs/ca-certificates.crt` 中的 112 张证书重新生成 **JKS** 格式的
> `cacerts`（PKCS12 格式在这个 JDK 上同样不被 SSL 信任管理器识别为 trust anchors）。
> 重装 JDK 时需要重复这一步。

## 构建

```bash
export JAVA_HOME="$HOME/android-toolchain/jdk17"
export ANDROID_HOME="$HOME/android-toolchain/sdk"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/platform-tools:$PATH"
cd android

# 本机首次：写入 SDK 路径（local.properties 已被 .gitignore 忽略）
echo "sdk.dir=$ANDROID_HOME" > local.properties

./gradlew assembleDebug
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`（约 110 KB，debug 签名，可直接安装）。

其他常用命令：

```bash
./gradlew lintDebug          # 报告在 app/build/reports/lint-results-debug.html
./gradlew clean assembleDebug
```

说明：

- `gradle/wrapper/gradle-wrapper.properties` 里的 `distributionUrl` 指向腾讯镜像
  （本机访问 `services.gradle.org` 会重定向到 GitHub，实测极慢/超时）。在能直连
  Gradle 官方的环境可以改回 `https\://services.gradle.org/distributions/gradle-8.9-bin.zip`，
  或重新执行 `gradle wrapper --gradle-version 8.9`。
- `local.properties` 不入库；其他机器克隆后用 `ANDROID_HOME` 或自己的 `local.properties`。
- 不需要 Android Studio；不需要联网的模拟器；`JAVA_HOME` 必须指向 JDK 17（系统默认
  没有 `java`）。

## 安装到手机

```bash
export PATH="$HOME/android-toolchain/sdk/platform-tools:$PATH"
adb devices                        # 确认设备已连接（USB 调试或 adb connect <手机 IP>:5555）
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n com.zijun.codexmobile/.MainActivity
```

首次启动进入「Codex Mobile」通道列表页。点「＋ 添加通道」：

| 字段 | 示例 | 说明 |
| --- | --- | --- |
| 名称 | `家里的 codex-web` | 必填，显示在列表和 WebView 标题栏 |
| 服务器地址 | `http://192.0.2.10:8215` | 必填；`192.0.2.10:8215`、`https://codex.example`、`https://example.com/codex` 均可 |

保存后点击通道卡片，应用打开 `服务器地址 + "/m"`。如果服务器启用了访问密码，
会在 WebView 内跳到 `/login?next=/m`，输入密码登录后自动回到 `/m`。服务器需要与手机
网络互通（同一局域网 / VPN / 反向代理）。

应用内切换通道：点左上角「←」回到通道列表，点另一个通道即可；同一通道内刷新点右上角「↻」。
调试 WebView：`chrome://inspect`（仅 debug 包开启）。

## 验证记录（本机）

```text
$ ./gradlew assembleDebug
BUILD SUCCESSFUL
app/build/outputs/apk/debug/app-debug.apk  (debug 签名，v2 scheme)

$ aapt2 dump badging app-debug.apk
package: name='com.zijun.codexmobile' versionCode='1' versionName='1.0.0' compileSdkVersion='35'
minSdkVersion:'26'
targetSdkVersion:'35'
uses-permission: name='android.permission.INTERNET'
application-label:'Codex Mobile'
launchable-activity: name='com.zijun.codexmobile.MainActivity'

$ aapt2 dump xmltree --file AndroidManifest.xml app-debug.apk
package="com.zijun.codexmobile"
usesCleartextTraffic=true
networkSecurityConfig=@0x7f080000   # base-config cleartextTrafficPermitted=true
enableOnBackInvokedCallback=false
MainActivity: exported=true, MAIN/LAUNCHER
WebViewActivity: exported=false, adjustResize
```

`./gradlew lintDebug` 只剩 5 条有意保留的 warning：`InsecureBaseConfiguration`
（明确允许内网明文）、`DataExtractionRules`（`allowBackup=false` 的弃用提示）、
2 条 `Overdraw`、1 条 `UselessParent`；没有 Error。

**未做运行时验证**：本机没有 `/dev/kvm`，也不在设备上，未启动模拟器/真机执行安装与
点击流程；上述结论来自编译、APK 清单/签名检查与代码审阅。首次真机安装后建议按
「添加通道 → 打开 /m → 登录 → 返回通道列表 → 切换通道 → 刷新 → 返回键」走一遍。

## 安全说明与已知限制

- 明文 HTTP 是**有意允许**的（多数内网 codex-web 是 `http://<ip>:<port>`）；
  通道也可能是 `https://` 自签/内网证书。App 不跳过 HTTPS 证书校验，证书错误直接阻止。
- 只申请了 `INTERNET` 权限；`allowBackup="false"`，通道列表不会进入系统备份。
- URL 中内嵌的账号密码不会保存；登录由服务器 `/login` 负责，App 不接触密码。
- 外链交给系统浏览器打开，不会把 WebView 的 cookie 带过去；第三方登录回调如果依赖
  本机 WebView 的会话，需要回到同 host 页面完成。
- 没有实现 `<input type="file">` 文件选择器（`/m` 当前只发文本消息）；如以后 `/m` 需要上传
  附件/图片，需在 `WebChromeClient.onShowFileChooser` 里接入系统文件选择器。
- 没有实现下载链接（Content-Disposition / blob）保存；没有原生推送/后台保活，
  应用退到后台后 SSE 由 WebView 生命周期管理。
- 仅 debug 构建；未配置 release 签名（需要时自行创建 keystore，勿提交）。
