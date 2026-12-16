# Codex Mobile（Android 原生客户端）

codex-web 的 Android 原生客户端：界面全部由本地 Android 组件绘制，**不使用 WebView**，
也不加载服务器 `/m` 的网页资源。App 只通过 HTTP/JSON 与 SSE 调用所选 codex-web 服务器的
`/m/api/*` 数据接口（登录用 `POST /api/login`），不另起 codex 进程，也不复制服务端的
业务逻辑。

- 应用名：**Codex Mobile**
- 包名 / applicationId：`com.zijun.codexmobile`
- 版本：`1.2.2`（versionCode 4；会话按最近活动倒序并显示工作目录；含 1.2.1 的布局闪退修复）
- minSdk 26（Android 8.0+），targetSdk / compileSdk 35
- 纯 Java + 平台框架 API，**无第三方依赖**（没有 AndroidX / Material / Kotlin）
- 仅申请 `INTERNET` 权限；`allowBackup="false"`

## 功能

页面流转：`MainActivity`（通道列表）→ `ThreadListActivity`（会话列表）→
`ChatActivity`（对话与审批）；任一接口返回 401 时进入 `LoginActivity`，登录成功后回到
原页面继续加载。模型与推理强度由 `SettingsDialog` 提供。

1. **通道管理（`MainActivity` / `ChannelStore` / `ChannelAdapter`）**
   - 列出已保存通道的「名称 + 地址」，例如 `家里的 codex-web — http://192.0.2.10:8215`；
     最近一次打开的通道带「上次使用」标记。
   - 添加、编辑、删除、点击打开；数据存在 `SharedPreferences`（文件 `codex_mobile`，
     键 `channels` 为 JSON 数组，`selected_url` 记录上次使用的通道）。
   - 删除被选中的通道会同步清掉 `selected_url`；编辑地址时「上次使用」标记跟随新地址。
   - 地址归一化：不写协议默认 `http://`；去掉结尾 `/`；若粘贴了 `.../m` 会自动去掉再
     保存为服务器根地址；只接受 `http://` / `https://` 且必须有 host；URL 里如果带了
     `user:pass@` 会在保存前丢弃；同一地址不能重复添加（忽略大小写）。非法或重复输入
     直接在输入框标错并保持对话框打开。
   - 点击通道卡片进入该通道的会话列表并记录 `selected_url`；不会自动打开未选中的通道。

2. **原生密码登录（`LoginActivity` + `ApiClient` + `CookieStore`）**
   - 任何 `/m/api/*` 请求返回 401 时自动进入登录页；标题显示应用名，副标题为
     `通道名 · 服务器地址`。
   - 输入访问密码点「登录」（或键盘完成键）：后台 `POST /api/login {"password": ...}`，
     期间禁用按钮/输入并显示进度；成功后保存服务器下发的 cookie，返回调用方并重新加载。
   - 错误提示：空密码「请输入密码」；401「密码错误」；429「尝试次数过多，请稍后再试」；
     400「该服务器未启用密码登录」；网络不通或超时「无法连接到服务器，请检查网络」；
     其余「登录失败，请稍后再试」。
   - **不保存密码**。只保存服务器返回的会话 cookie（`Set-Cookie` 的 `name=value` 对），
     存于 `SharedPreferences` 文件 `codex_mobile_cookies`，**按 origin（scheme + authority）**
     分键保存，因此不同通道互不共享登录态；退出登录只清除当前通道 origin 的 cookie。
   - 服务端重启或会话过期后，下一次接口调用会再次触发登录页。

3. **会话列表（`ThreadListActivity`）**
   - 标题栏显示通道名称，副标题显示服务器地址；左上角返回通道列表，右上角刷新与
     `⋮` 菜单（模型与推理强度 / 切换通道 / 退出登录）。
   - 每次回到本页（`onResume`）都会刷新：后台 `GET /m/api/threads?limit=50`，用
     `Models.parseThreads` 解析，`BaseAdapter` 渲染 `item_thread.xml`：标题、预览（为空
     时隐藏）、`工作目录：<cwd>`（为空时隐藏）、`DateUtils.getRelativeTimeSpanString`
     相对时间。列表按 `updatedAt` **倒序**显示，最近的会话排在最前（服务端同样按
     `updatedAt` 倒序返回）。
   - 顶部 3dp 进度条表示加载中；空列表显示「还没有会话」与引导文案；加载失败在列表区域
     显示「加载会话失败」+ 错误信息 +「重试」：503 显示「服务器仍在启动，请稍后再试」，
     网络错误/超时显示「无法连接到服务器，请检查网络后重试」，其他显示服务端返回信息。
   - 401 时跳登录页，成功后自动重载；在登录页按返回则结束本页回到通道列表。
   - 点击会话打开 `ChatActivity`（传入通道名、地址、会话 id、标题）。
   - **新建会话**：底部「＋ 新建会话」弹原生对话框，只有一个可选「工作目录」输入框
     （留空使用服务器默认目录）；非空必须以 `/` 开头，否则在输入框提示
     「请输入绝对路径，例如 /home/user/project」。后台 `POST /m/api/threads`（body
     `{cwd?}`，仅非空时带 `cwd`），成功取 `threadId` 后直接进入聊天页；创建中禁用正按钮
     并显示「正在创建…」；失败 Toast 错误（503 / 网络 / 服务端返回信息）；401 时转去登录。
   - **切换通道**：读取 `ChannelStore.loadChannels()`，排除当前通道后以单选对话框列出
     其余通道；没有其他通道时 Toast 提示先到通道列表添加。选中后更新 `selected_url`，
     以新的通道名/地址启动新的 `ThreadListActivity` 并结束当前页。
   - **退出登录**：确认后后台 `POST /api/logout`（即使请求失败也继续清本地 cookie），
     Toast「已退出登录」并重新加载列表；启用密码的服务器会返回 401 并进入登录页。

4. **聊天页（`ChatActivity`）**
   - 标题栏：返回、会话标题（优先取详情返回的 `thread.title`，否则用列表传入的标题或
     「会话」）、标题下方的当前会话工作目录（`work dir` 来自详情 `thread.cwd`，为空时
     隐藏）、刷新、`⋮`（模型与推理强度 / 刷新）。
   - 历史消息：`GET /m/api/threads/{id}` → `Models.parseThreadDetail`；用户消息右对齐
     气泡（`bg_bubble_user`），助手消息左对齐（`bg_bubble_assistant`）并用
     `Markdown.render` 在本地渲染为 `Spanned` 后交给 `TextView`（支持链接），系统消息
     居中显示；气泡最大宽度约屏宽 85%。空会话显示引导文案；加载失败显示错误与重试
     （404 会话不存在 → 可能已删除或属于其他通道，503 → 服务器仍在启动，网络错误/超时
     → 无法连接，其余 → 通用加载失败）；401 跳登录并在成功后重载。
   - 实时流：`ApiClient.streamEvents` 用 `HttpURLConnection` 连接
     `GET /m/api/threads/{id}/events`（SSE），处理 `ready`（`resync` 时重载详情）、
     `delta`（追加流式助手文本）、`done`（结束流式并重新拉取详情）、`approval`
     （增删审批卡）、`error` 事件。`ApiClient` 在后台线程自动重连（1s 起指数退避，上限
     10s）并携带 `Last-Event-ID`；状态栏显示「发送中… / 生成中… / 连接已断开，正在
     重连…」；`onStop` 关闭事件流，`onStart` 在已加载时重开；401 时关闭事件流并跳登录。
   - 发送与停止：输入框有内容才可发送；`POST /m/api/threads/{id}/messages {"text": ...}`
     成功后清空输入并等待流式回复；发送/生成期间禁用输入，发送按钮切换为「停止」，
     点击 `POST /m/api/threads/{id}/interrupt {}`。409（当前会话正在生成）提示
     「当前会话正在生成中，请稍候」；401 跳登录；其他错误 Toast 失败原因。
   - 自动滚动：新内容到达且用户已在底部附近时滚动到底；用户上翻查看历史时不强制拉回。
   - **审批与提问卡**：详情里的待决审批与 SSE `approval` 事件驱动卡片（`bg_card`）。
     普通审批显示「需要审批」标签、按操作类型生成的标题、待执行命令（等宽字体）与原因，
     底部「批准」「拒绝」，
     分别提交 `POST /m/api/approvals/{id}`，body `{"decision":"approve"}` /
     `{"decision":"reject"}`；提问卡（`Approval.isQuestion()`）显示问题文本、选项按钮与
     自由输入框，底部「提交」（`approve`，`text` 为所选选项或输入内容；两者都为空时
     提示「请选择选项或输入回答」）与「跳过」（`reject`）。提交中禁用按钮，成功
     Toast「已提交」并刷新，失败 Toast「提交失败」，401 跳登录。

5. **模型与推理强度（`SettingsDialog`）**
   - 入口：会话列表 `⋮` 菜单与聊天页 `⋮` 菜单的「模型与推理强度」。
   - 后台 `GET /m/api/models` → `Models.parseModels`（隐藏模型只保留当前模型；efforts
     兼容 `efforts` 与 `supportedReasoningEfforts`）；加载时 Toast「正在读取模型列表…」。
   - 第一级单选对话框列出模型（`current.model` 预选）；若所选模型带 efforts 则弹第二级
     单选对话框（`current.effort` 预选），否则跳过；最终后台 `POST /m/api/settings`，
     body `{"model": ..., "effort": ...}`（无 efforts 时只传 `model`）。成功 Toast
     「已切换」，会话列表重新加载（聊天页无需重建消息）；401 跳登录；其他错误 Toast
     失败原因（503 / 网络 / 服务端信息）；模型列表为空时 Toast「服务器没有返回可用模型」。
   - 设置写入服务端 `CODEX_HOME` 下的用户配置（`model` / `model_reasoning_effort`）并
     热加载，会影响同一 `CODEX_HOME` 的其他客户端，且不按会话隔离。

6. **界面与系统栏**
   - 深色标题栏（#0F172A）+ 浅色内容区，另有 `values-night` 深色配色与 `values-v27`
     浅色导航栏图标；`AppTheme` 基于平台 `Theme.Material.Light.NoActionBar`。
   - Android 15（API 35）强制 edge-to-edge：`SystemBars` 给标题栏（登录页为根布局）加
     状态栏 inset，让深色背景延伸到状态栏后面，并给根布局加导航栏 / IME 底部 inset，
     配合 `adjustResize` 避免输入框被输入法遮挡；Android 14 及以下沿用系统默认行为。
   - 组件全部为平台控件 + 本地 drawable（`bg_*`、`ic_*`），无第三方 UI 库。

## 目录结构

```
android/
├── build.gradle                 # 根构建脚本（AGP 8.7.3）
├── settings.gradle              # google()/mavenCentral() 仓库
├── gradle.properties            # android.useAndroidX=false、enableJetifier=false
├── gradlew / gradlew.bat        # Gradle 8.9 wrapper
├── gradle/wrapper/              # wrapper jar + properties（distribution 走腾讯镜像）
├── local.properties             # 本机 SDK 路径（.gitignore，不入库）
├── .gitignore                   # 忽略 build/、.gradle/、APK、签名文件等
└── app/
    ├── build.gradle             # compileSdk 35 / minSdk 26 / targetSdk 35 / 1.2.2 (4)
    └── src/main/
        ├── AndroidManifest.xml  # 4 个 Activity，无 WebView
        ├── java/com/zijun/codexmobile/
        │   ├── ApiClient.java          # HttpURLConnection JSON + SSE、login/logout、自动重连
        │   ├── CookieStore.java        # 按 origin 保存会话 cookie（codex_mobile_cookies）
        │   ├── Models.java             # 会话/消息/审批/模型数据类 + JSON 解析
        │   ├── Markdown.java           # 轻量 Markdown → Spanned（代码块/行内代码/强调/链接/标题/列表）
        │   ├── Channel.java            # 通道数据模型（name + url）
        │   ├── ChannelStore.java       # 通道持久化 + URL 归一化
        │   ├── ChannelAdapter.java     # 通道列表卡片
        │   ├── MainActivity.java       # 启动页：通道增删改选
        │   ├── ThreadListActivity.java # 会话列表、新建会话、切换通道、退出登录、设置入口
        │   ├── ChatActivity.java       # 对话（历史 + SSE + Markdown）、审批/提问、发送/停止
        │   ├── LoginActivity.java      # 原生密码登录页
        │   ├── SettingsDialog.java     # 模型 / 推理强度两级单选对话框
        │   ├── ChatViews.java          # 聊天气泡、审批/提问卡等原生视图构建
        │   └── SystemBars.java         # Android 15 edge-to-edge insets
        └── res/
            ├── layout/                 # activity_main / activity_threads / item_thread /
            │                           # activity_chat / activity_login / dialog_channel / item_channel
            ├── drawable/               # bg_bubble_user / bg_bubble_assistant / bg_card / bg_input /
            │                           # bg_button_primary / bg_button_secondary / bg_badge / ic_*
            ├── values/                 # colors、strings、themes
            ├── values-night/           # 深色配色与主题
            ├── values-v27/             # 浅色导航栏图标主题
            ├── mipmap-*/               # 自适应与各密度启动图标
            └── xml/network_security_config.xml  # 内网明文 HTTP 配置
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
| Gradle 缓存 | `~/.gradle`（AGP 8.7.3 及传递依赖已下载，可加 `--offline` 构建） |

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

# 依赖已在 ~/.gradle 缓存时直接离线构建（本机推荐）
./gradlew --offline assembleDebug
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`（debug 签名，可直接安装；APK 与
`build/` 已被 `.gitignore` 忽略，不入库）。

其他常用命令：

```bash
./gradlew --offline lintDebug          # 报告在 app/build/reports/lint-results-debug.html
./gradlew --offline clean assembleDebug
```

说明：

- 本机依赖已缓存，用 `./gradlew --offline assembleDebug` 构建；换到一台没有 Gradle 缓存
  的机器时去掉 `--offline`，让 Gradle 先下载 AGP 8.7.3 与传递依赖（仓库为 `google()` /
  `mavenCentral()`），之后同样可以离线构建。
- `gradle/wrapper/gradle-wrapper.properties` 里的 `distributionUrl` 指向腾讯镜像
  （本机访问 `services.gradle.org` 会重定向到 GitHub，实测极慢/超时）。在能直连
  Gradle 官方的环境可以改回 `https\://services.gradle.org/distributions/gradle-8.9-bin.zip`，
  或重新执行 `gradle wrapper --gradle-version 8.9`。
- `local.properties` 不入库；其他机器克隆后用 `ANDROID_HOME` 或自己的 `local.properties`。
- 不需要 Android Studio；不需要联网的模拟器；`JAVA_HOME` 必须指向 JDK 17（系统默认没有 `java`）。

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
| 名称 | `家里的 codex-web` | 必填，显示在通道列表、会话列表标题栏与登录页副标题 |
| 服务器地址 | `http://192.0.2.10:8215` | 必填；`192.0.2.10:8215`、`https://codex.example.com`、`https://example.com/codex` 均可 |

保存后点击通道卡片：服务器启用了访问密码时会先进入原生登录页，登录成功进入会话列表；
未启用密码则直接进入会话列表。服务器需要与手机网络互通（同一局域网 / VPN / 反向代理）。
进入会话列表后，右上角 `⋮` 可切换模型与推理强度、切换通道或退出登录；右上角「↻」刷新
会话列表；「＋ 新建会话」可指定可选的工作目录。

## 验证记录（本机）

- 当前 debug APK（`android/app/build/outputs/apk/debug/app-debug.apk`，不入库）已按
  `1.2.2`（versionCode 4）构建：`146,972 bytes`，SHA256
  `bfd4f2dd1f39251b8e8af8d81a5584d3be738f718f7177824b6480798cdc605a`。`aapt2 dump badging` 实测：package
  `com.zijun.codexmobile`、versionCode 4、versionName 1.2.2、minSdk 26、targetSdk 35、
  compileSdk 35，仅 `android.permission.INTERNET`，应用名 `Codex Mobile`，启动 Activity
  为 `MainActivity`；`aapt2 dump xmltree` 的 `AndroidManifest.xml` 中有 4 个 Activity
  （`MainActivity` / `ThreadListActivity` / `ChatActivity` / `LoginActivity`），
  `usesCleartextTraffic=true`、`allowBackup=false`，没有 WebView 相关声明。
- **2026-12-16 闪退修复（1.2.1）**：`res/layout/activity_threads.xml` 的 `retry_button` 缺少
  `android:layout_height`，点击“打开”进入会话列表时 `LayoutInflater` 抛 `InflateException`
  （Robolectric 复现）。已补 `46dp`；`scripts/check-android-layouts.py` 检查 7 个 layout 通过；临时
  Robolectric（不入仓库依赖）对 MainActivity / ThreadListActivity / LoginActivity / ChatActivity
  的启动与全部 layout inflate 测试在 SDK 26 / 35 均通过。
- **2026-12-16 会话排序/工作目录（1.2.2）**：`GET /m/api/threads` 在 adapter 中按
  `updatedAt` 倒序排序后再应用 `limit`（原先 app-server 的 `thread/list` 顺序不是严格的最近
  活动顺序）；Android `Models.parseThreads` 同样做倒序兜底。`Models` 解析 `cwd`，会话列表每行
  与聊天页标题下显示「工作目录：…」；`/m` 网页会话列表也显示 `目录：…`。临时 Robolectric 的
  `ModelsParseTest`（排序 + cwd）与全部 Activity/layout 在 SDK 26/35 通过；本地协议检查
  50 passed / 0 failed / 2 skipped，`/m` 冒烟 8 passed / 0 failed / 4 skipped。
- `./gradlew lintDebug`：0 errors，19 warnings（`InsecureBaseConfiguration`（有意允许
  内网明文）、`DataExtractionRules`（`allowBackup=false` 的弃用提示）、`Overdraw` ×5、
  `UnusedResources` ×5、`RtlHardcoded` ×4、`HardcodedText` ×2、`UselessParent` ×1）。
- 构建与 `/m/api` 协议验证以实际执行的 `./gradlew --offline assembleDebug` 结果为准；
  完整记录（如已生成）见仓库根 `verification-native-android.md`。本文不写死 APK 大小与
  哈希：APK 不入库，每次重建都会变化。

## 真机验证清单（未做运行验证）

**本机没有 `/dev/kvm`，也不在设备上，未启动模拟器/真机执行安装与点击流程。** 首次真机
安装后建议按下面清单逐项走一遍：

- **安装与启动**：`./gradlew --offline assembleDebug` 成功；`adb install -r` 成功；
  `adb shell am start -n com.zijun.codexmobile/.MainActivity` 打开通道列表。
- **通道管理**：添加、编辑、删除、重复地址/非法地址/带 `.../m` 地址的归一化；杀掉进程
  重开后通道列表与「上次使用」标记仍在；删除选中通道后标记消失。
- **登录**：打开启用密码的通道自动进入登录页；空密码、错密码（401）、连续错误（429）、
  网络不可达、未启用密码（400）的提示；正确密码后进入会话列表；杀掉进程重开免登录；
  `⋮ → 退出登录` 后清除本通道 cookie 并再次要求登录；另一个通道的登录态不受影响。
- **会话列表**：加载/刷新/空态/断网或 503 时的错误文案与「重试」；点会话进入聊天；新建
  会话留空工作目录与填绝对路径各一次，填相对路径时输入框报错；创建中正按钮禁用；401 时
  跳登录并在成功后自动重载。
- **聊天与流式**：历史消息加载、Markdown（代码块/粗体/链接）显示；发送消息后输入框禁用、
  状态显示「发送中…/生成中…」；流式回复结束后重新拉取详情；生成中「停止」生效；断网或
  服务重启时的重连提示与恢复；401 跳登录并重载；长对话自动滚动且上翻历史不被强制拉回。
- **审批与提问**：在服务端配置需要审批的 `approval_policy`/沙箱后触发命令或文件审批，
  「批准」「拒绝」生效并刷新卡片；提问卡选择选项/自由输入后「提交」、以及「跳过」；
  提交中按钮禁用；桌面端对应会话状态同步。
- **模型与推理强度**：会话列表与聊天页两个入口；当前模型预选；带 efforts 的模型弹第二级、
  不带 efforts 的模型直接保存；保存后 Toast 且服务端 `GET /m/api/models` 的 `current`
  变化；空列表/401/失败提示。
- **系统栏与输入法**：Android 15 设备上标题栏不压状态栏、登录页/新建会话对话框/聊天输入
  框不被输入法遮挡；浅色与深色系统主题下颜色正常；聊天页旋转屏幕不丢消息。
- **安全**：HTTP 与 HTTPS 服务器各连一次；HTTPS 证书不受信任时连接失败且没有「继续访问」。

## 安全说明与已知限制

- **明文 HTTP 是有意允许的**（多数内网 codex-web 是 `http://<ip>:<port>`）：
  `usesCleartextTraffic="true"` + `network_security_config.xml` 的
  `base-config cleartextTrafficPermitted="true"`。HTTPS 不跳过证书校验（trust anchors
  仅系统证书），证书错误直接失败，不提供「继续访问」。
- 只申请了 `INTERNET` 权限；`allowBackup="false"`，通道列表与 cookie 不进入系统备份。
- URL 中内嵌的 `user:pass@` 不会保存；**不保存访问密码**。会话 cookie 以明文存于应用
  私有的 `SharedPreferences`（`codex_mobile_cookies`），按 origin 隔离，退出登录只清当前
  origin；未做额外加密（设备已 root 或备份被取出时可读）。
- 服务端仍保留 `/m` 移动网页版给浏览器使用；本 App **不加载 `/m` 网页资源**，只调用
  `/m/api/*`、`/api/login`、`/api/logout`，不打开外部链接。
- **审批/提问双端派发（先答先赢）**：一旦某个 codex-web 服务进程的 `/m/api/*`（含 SSE）
  被访问——使用本 App 或打开浏览器 `/m` 都算——其移动端 adapter 会注册命令执行 /
  文件变更 / 权限审批与 `requestUserInput` 的处理器；`patches/app-host-mobile-dual-dispatch.patch`
  让这些 server request 仍同时派发给桌面渲染端。桌面标签页与本 App 会看到同一张审批卡，
  **任一端先回答即生效**，另一端收到 `serverRequest/resolved` 后自动关闭；
  `mcpServer/elicitation/request` 不接管，仍只给桌面端。未决审批在本 App、桌面端或服务端
  处理前一直保留（SSE 断开本身不会自动拒绝）。
- 会话历史只展示 `userMessage` / `agentMessage` 文本，reasoning、命令输出、文件变更等
  其他 item 不在消息列表里显示；待审批的命令会单独出现在审批卡中。
- 同一会话同一时间只允许一个进行中的 turn：生成期间其他客户端对同一会话的发送会被拒绝
  （客户端显示「当前会话正在生成中，请稍候」）。
- 模型 / 推理强度切换写入服务端 `CODEX_HOME` 的用户配置并热加载，会影响同一
  `CODEX_HOME` 下的其他客户端，不按会话隔离。
- 没有实现文件选择器 / 附件或图片上传（当前只发文本消息）；没有实现下载或保存文件。
- 没有原生推送或后台保活：SSE 只在聊天页存活期间维持（退到后台关闭事件流，回到前台
  重连），长时间处于后台时收不到实时提醒。
- 仅 debug 构建；未配置 release 签名（需要时自行创建 keystore，勿提交）。
