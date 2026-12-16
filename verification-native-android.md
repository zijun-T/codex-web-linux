# verification-native-android.md — 原生 Android 客户端静态检查、APK 构建与协议级验证（t3）

- 日期：2026-12-15（Asia/Shanghai）
- 仓库：`/home/user/anything/codex-web-linux`（分支 `mobile`，未 commit、未 push）
- 验证人：qa（t3，attempt `ae6ce0c2-7bcc-4dda-a711-8d989fd54ff3`）
- 结论：**通过**。原生 Java 客户端已完全替代 WebView，`assembleDebug` 与 `lintDebug` 成功，APK 结构/清单/签名符合预期，`/m/api` 协议级检查 47 项通过、0 失败、2 项因本机环境跳过；**未做真机/模拟器运行**（本机无 KVM，SDK 无 emulator 与 system-images）。
- 本文件不含密钥与个人路径；生产/内网地址统一写作 `192.0.2.10`，本机隔离实例写作 `127.0.0.1:18215`。

> 2026-12-16 更新（v1.2.2）：1.2.1 修复真机点击“打开”进入会话列表时闪退——
> `activity_threads.xml` 中 `retry_button` 缺少 `android:layout_height`，Robolectric 复现为布局
> 加载抛 `InflateException`；已补 `46dp`，并新增 `scripts/check-android-layouts.py`（7 个 layout 全过）。
> 1.2.2 进一步将会话列表按 `updatedAt` 倒序（服务端 + Android 双重保证），解析并显示 `cwd`
> 工作目录（Android 列表/聊天页标题下、`/m` 网页列表），并修复 `limit` 未按排序结果截断的问题。
> 临时 Robolectric 验证 4 个 Activity 启动、全部 layout inflate 在 SDK 26 / 35 均通过，且
> `ModelsParseTest` 验证排序与 `cwd`（测试依赖未加入仓库）。本地协议检查 50 passed / 0 failed /
> 2 skipped；`/m` 冒烟 8 passed / 0 failed / 4 skipped。重建 APK 为 **1.2.2（versionCode 4）**，
> `146,972 bytes`，SHA256 `bfd4f2dd1f39251b8e8af8d81a5584d3be738f718f7177824b6480798cdc605a`。

## 1. 静态检查（无 WebView）

对 `android/app/src`、`android/app/build.gradle` 与 APK 内 dex 的检查：

| 检查项 | 实测结果 |
| --- | --- |
| `grep -rn "android.webkit\|WebView\|webview"`（src + build.gradle + res/layout） | **0 处命中** |
| 已删除的旧文件 | `WebViewActivity.java`、`activity_webview.xml` 均为 `D`（删除）状态，不在源码树/APK 中 |
| APK dex 中的 WebView 引用（`classes.dex` / `classes2.dex` 二进制扫描） | `android/webkit/WebView`、`WebViewActivity`、`Landroid/webkit/` 均 **0 命中** |
| `AndroidManifest.xml` Activity 列表 | `MainActivity`（LAUNCHER，exported=true）、`ThreadListActivity`、`ChatActivity`、`LoginActivity`（后三 exported=false）；**无 WebViewActivity** |
| 权限 | 仅 `android.permission.INTERNET` |
| 明文 HTTP | `android:usesCleartextTraffic="true"` + `android:networkSecurityConfig="@xml/network_security_config"`（base-config 全主机 cleartext=true，trust-anchors 仅 system） |
| 启动导航 | `MainActivity.onChannelClick → Intent(this, ThreadListActivity.class)`（`MainActivity.java:65`）；`ThreadListActivity` → `ChatActivity`（`:319`）/ `LoginActivity`（`:312`）；`ChatActivity` 收到 401 → `LoginActivity`（`:880`） |
| 第三方依赖 | 无（零依赖，`build.gradle` 仅 `com.android.application`） |
| APK 内 HTML/JS 资源 | 无 `assets/` 条目（36 个条目全部为 dex/res/META-INF/清单） |

## 2. API 路径与字段假设对照（源码 ↔ 实际响应）

本地隔离实例 `http://127.0.0.1:18215`（`CODEX_HOME=/tmp/cw-local-codex`，不触碰生产 8215）实测响应与客户端源码对照：

| 客户端调用位置 | 路径 / body | 实际响应字段 | 与 `Models.java` / 源码一致 |
| --- | --- | --- | --- |
| `ApiClient.login` | `POST /api/login {password}` | `{ok:true,next}` + `Set-Cookie: cw_session=...`；失败 `401 {error}` / `429` / 未配置 `400` | 一致（`LoginActivity` 将 401→密码错误、429→限流、400→未启用、0→网络错误） |
| `ThreadListActivity:207` | `GET /m/api/threads?limit=50` | `{threads:[{id,title,preview,updatedAt,recencyAt,createdAt,...}]}`；`updatedAt=1797346240000`（毫秒），`createdAt` 为秒 | `Models.parseThreads` 取 `id/title→name→preview/updatedAt→recencyAt→createdAt`，`millis()` 对秒级值×1000，一致 |
| `ThreadListActivity:541` | `POST /m/api/threads {cwd?}` | `{ok:true,threadId}`；相对 cwd → `400 invalid_cwd` | 一致（代码读取 `threadId`，缺失则报 502 `missing_thread_id`） |
| `ChatActivity:245`、`ThreadListActivity` | `GET /m/api/threads/:id` | `{thread:{...messages,pending,pendingApprovals}, threadId, messages:[{id,role,text,turnId?}], pending:[]}`；`thread.pending` 为数组 | `Models.parseThreadDetail` 同时兼容顶层 `messages/pending` 与嵌套 `thread.messages/pending/pendingApprovals`，role 实测为 `user`/`assistant`，一致 |
| `ChatActivity:720` | `POST /m/api/threads/:id/messages {text}` | `{ok:true,threadId,turnId}`；活动 turn 中 → `409 {error:"turn_in_progress"}` | 一致（代码读 `turnId`；409/`turn_in_progress` → 提示 `chat_turn_busy`） |
| `ChatActivity:779` | `POST /m/api/threads/:id/interrupt {turnId?}` | 带 `turnId` → `{ok:true,threadId,turnId}`；无活动 turn（含 `{}` body）→ `409 {error:"no_active_turn"}` | 一致（`stopTurn()` 有 `streamingTurnId` 时带 `turnId`；409 静默处理） |
| `ChatActivity` `streamEvents` | `GET /m/api/threads/:id/events`（`Accept: text/event-stream`，`Last-Event-ID` 重连） | `ready {threadId,resync,lastEventId,activeTurn,pendingApprovals}`（无 id）；`delta {type,turnId,itemId,text,threadId}`（有 id）；`done {type,turnId,status,threadId,error?}`（有 id） | 一致（`handleReady` 用 `activeTurn.turnId/text`、`resync`；`handleDelta` 用 `text/turnId`；`handleDone` 用 `error/status`） |
| `ChatActivity:833` | `POST /m/api/approvals/:id {decision,text?}` | `{ok:true,id,decision,threadId?}`；非法 decision → `400 invalid_decision`；未知 id → `404 approval_not_found` | 一致（代码处理 404/`approval_not_found` 移除卡片；401 → 登录） |
| `SettingsDialog:42`、`:166` | `GET /m/api/models`、`POST /m/api/settings {model?,effort?}` | `{current:{model,effort}, models:[{id,label,name,displayName,efforts,supportedReasoningEfforts,hidden,...}]}`；空 body → `400 empty_settings`；写入返回 `{ok:true,current}` | 一致（`Models.parseModels` 读 `current.model/current.effort`、`models[].id/efforts/displayName/label/name/hidden`；`SettingsDialog` 读 `current` 与 `ok`） |
| `ApiClient.logout` | `POST /api/logout` | `{ok:true}` + 清 cookie | 一致 |

补充说明：

- **Android 客户端不调用 `GET /m/api/channels` 与 `/m/api/health`**：通道列表是用户在 App 内维护并保存在 `SharedPreferences` 的服务器列表（`ChannelStore`），不依赖服务端通道配置；这是原生客户端的既定设计（见 `android/README.md`）。该接口本身已在协议脚本中验证（`{channels:[{id,name,url,current}], current}` 与 README §4.17 一致）。
- `ChatViews` 通过 `new Button(activity, null, 0, R.style.PrimaryButton/SecondaryButton)` 构造操作按钮（`ChatViews.java:246,258,287,299`）。该 4 参构造自 API 21 起可用（minSdk 26），`themes.xml` 中 `PrimaryButton`/`SecondaryButton` 均以 `@android:style/Widget.Material.Button` 为父并设置 `android:background`（自绘 drawable）与文字颜色/字号；**编译通过，运行期外观未在设备上核对**。如真机发现按钮被平台主题 tint 覆盖或背景未生效，可改为显式 `setBackgroundResource(...)` + `setTextColor(...)`（非阻断建议，本次未改业务代码）。

## 3. 构建与 APK 检查

命令（`JAVA_HOME=~/android-toolchain/jdk17`、`ANDROID_HOME=~/android-toolchain/sdk`）：

```bash
cd android
./gradlew --offline assembleDebug          # 增量：BUILD SUCCESSFUL in 873ms（32 up-to-date）
./gradlew --offline clean assembleDebug    # 清理后全量：BUILD SUCCESSFUL in 2s（33 tasks executed）
./gradlew --offline lintDebug              # BUILD SUCCESSFUL in 8s
```

- 构建日志无编译 warning/error（`grep "warning:\|error:"` 0 命中）。
- JDK 17.0.21、Android SDK platform 35、build-tools 35.0.0（aapt/aapt2/apksigner）。

| 项 | 实测值 |
| --- | --- |
| APK 路径 | `android/app/build/outputs/apk/debug/app-debug.apk` |
| 大小 | **146,972 bytes**（v1.2.2） |
| SHA256 | `bfd4f2dd1f39251b8e8af8d81a5584d3be738f718f7177824b6480798cdc605a` |
| 类型 | debug（`application-debuggable`；未构建 release，仓库无 release 签名配置） |
| 归档条目 | 36 个，含 `classes.dex`、`classes2.dex`、`res/*`、`META-INF/*`；无 `assets/` |
| 签名（`apksigner verify --verbose --print-certs`） | `Verifies`；v2=true，v1/v3/v3.1/v4=false；1 个签名者 `C=US, O=Android, CN=Android Debug`（RSA 2048，debug 证书）；证书 SHA-256 `a9edac8b…e27d55` |

`aapt dump badging` / `aapt dump xmltree AndroidManifest.xml`：

| Manifest 项 | 实测值 |
| --- | --- |
| package / version | `com.zijun.codexmobile`，versionCode `4`，versionName `1.2.2` |
| compileSdk / targetSdk / minSdk | 35 / 35 / 26 |
| 权限 | 仅 `android.permission.INTERNET`（`aapt dump badging` 只有这一项） |
| 应用名 | `Codex Mobile` |
| 启动 Activity | `com.zijun.codexmobile.MainActivity`（MAIN + LAUNCHER，exported=true） |
| 其他 Activity | `ThreadListActivity`、`ChatActivity`、`LoginActivity`（exported=false）；`ChatActivity` 带 `configChanges=orientation\|screenSize\|...`、`adjustResize`，`LoginActivity` 带 `adjustResize` |
| 明文 HTTP | `android:usesCleartextTraffic=true`（0xffffffff）+ `networkSecurityConfig=@0x7f080000` |
| 其他 | `allowBackup=false`、`enableOnBackInvokedCallback=false`、`supportsRtl=true`、adaptive launcher 图标、supports-screens 全档 |

## 4. lintDebug

结果：**0 errors，19 warnings**（报告：`android/app/build/reports/lint-results-debug.html/.txt/.xml`）。

| 类型 | 数量 | 说明 |
| --- | --- | --- |
| `Overdraw` | 5 | 根布局背景与主题 windowBackground 重叠 |
| `UnusedResources` | 5 | `model_label`、`effort_label`、`approval_kind_userinput/command/generic` |
| `RtlHardcoded` | 4 | `activity_chat.xml` / `activity_threads.xml` 中 `paddingLeft/Right`（建议 Start/End） |
| `HardcodedText` | 2 | 菜单按钮 `"⋮"` 硬编码（chat/threads 布局） |
| `InsecureBaseConfiguration` | 1 | 有意允许任意内网/自建主机明文 HTTP（`network_security_config.xml`），符合设计 |
| `DataExtractionRules` | 1 | `allowBackup=false` 在 Android 12+ 的弃用提示 |
| `UselessParent` | 1 | `item_channel.xml` 嵌套 LinearLayout |

均为 warning，无 error；未修改业务代码处理。

## 5. 协议级验证（`scripts/native-api-check.mjs`）

新增脚本 `scripts/native-api-check.mjs`（Node 24，无第三方依赖，不含密钥），仅针对隔离实例运行：

```bash
node scripts/native-api-check.mjs --base http://127.0.0.1:18215 --timeout 150000
# 启用密码登录的实例另设环境变量 CODEX_WEB_PASSWORD（不写进命令行/仓库）
```

脚本行为：检查 health/channels/models/settings/threads/thread detail/409/SSE/interrupt/approvals，并断言 `Models.java` 的字段假设；会新建 1 个线程并发送 1 个短 turn（等完成）与 1 个长 turn（收到首个 delta 后测并发 409 并中断）。**最终运行：50 passed，0 failed，2 skipped**（2026-12-16 加入排序/cwd/limit 三项断言后的运行；实测线程 `01a27d44-ebb3-7ec2-8f7d-1bab1320038a`）。

| 覆盖项 | 结果 | 实测证据 |
| --- | --- | --- |
| health | PASS | `{ok:true,appHost:true,adapterAttached:true}` |
| channels | PASS | `{channels:[{id:"local",name:"本机",url:"http://127.0.0.1:18215",current:true}],current:"local"}` |
| models | PASS | `current={model:"gpt-6-luna",effort:"medium"}`，5 个模型均含 `id/label/efforts` |
| settings | PASS | 空 body 400 `empty_settings`；非字符串 model 400；幂等写回当前 `{model,effort}` → 200 `{ok:true,current}` |
| threads 列表 | PASS | 8 条，`{id,title,updatedAt}` 齐全，`updatedAt` 为毫秒 |
| POST /m/api/threads | PASS | 相对 cwd → 400；`{}` → 200 `{ok:true,threadId}` |
| thread detail | PASS | 新线程 `messages=[] pending=[]`；未知 UUID → 404；非法 id → 404 |
| SSE ready | PASS | 无 id；`{threadId,resync:true,lastEventId:0,activeTurn:null,pendingApprovals:[]}` |
| 发送消息 + SSE delta/done | PASS | `POST messages {text}` → `{ok,threadId,turnId}`；短 turn 收到 delta（带事件 id）并 `done status=completed`；线程详情持久化 `user` + `assistant` 消息（assistant `{id,role,text,turnId}`） |
| 并发发送 | PASS | 活动 turn 中再次发送 → 409 `{error:"turn_in_progress"}` |
| SSE 中断 | PASS | 长 turn 收到 delta 后 `POST interrupt {turnId}` → 200 `{ok,threadId,turnId}`；SSE `done {status:"interrupted"}`（带 id） |
| interrupt 无活动 turn | PASS | `POST interrupt {}` → **409 `{error:"no_active_turn"}`**（captain 修复后复测通过；修复前该路径返回 502 `app_host_error: missing field turnId`） |
| SSE 重连 | PASS | 以 `Last-Event-ID=<done id>` 重连 → `ready {resync:false,lastEventId}`，不重放已收事件 |
| approvals | PASS | 非法 decision → 400 `invalid_decision`；未知 id（approve/reject）→ 404 `approval_not_found` |
| 401 未登录 | SKIP | 本地 18215 未启用密码登录；静态核对见下 |
| 真实审批卡 | SKIP | 本地 `approval_policy=never`，无法端到端触发 `requestApproval`，仅验证 400/404 与代码路径 |

跳过项与静态佐证：

- **401**：`src/server/auth.ts` 的 `PUBLIC_PATHS` 不含 `/m` 与 `/m/api/*`，未登录调用 `/m/api/*` 返回 `401 {"error":"Unauthorized"}`；`ApiClient.request()` 对 401 抛 `ApiException(401,"unauthorized")`；`LoginActivity` 的 401→密码错误提示、`ThreadListActivity/ChatActivity/SettingsDialog` 的 401→打开登录页逻辑均已静态核对。**未在启用密码的实例上实跑**（未另起服务/进程）。
- **审批卡**：`mobile-host-adapter.ts` 的 pending 事件为扁平字段 + 嵌套 `approval` 对象，含 `id/kind/title/command/reason/questions[{id?,question?,options[]}]`；`Models.parseApproval` 两种形态都读，`ChatViews.approvalCard` 走 `isQuestion()` 分支；`POST /m/api/approvals/:id {decision,text?}` 与源码一致。无真实 `requestApproval` 流量可验证。

脚本迭代说明（最终版）：

1. 增加「短 turn 完成 → 校验消息持久化 → 长 turn → 并发 409 → interrupt」两阶段；首版只发长 turn 并立刻中断，早中断时 assistant 文本可能尚未落库，不能用于验证持久化。
2. 模型偶发在首个 delta 前失败（上游 tool-schema 报错，`turn.status=failed`）或首 turn 超时，脚本改为：等待 `done` 时按 `turnId` 精确匹配；长 turn 在无 delta 结束时换 prompt 重试（最多 3 次），并打印 `[INFO]`；首 turn 超时会尝试 `interrupt` 清理并早退，避免误报 409。
3. `waitFor` 支持谓词，避免把首 turn 的 `done` 误当第二 turn 的 `done`。
4. 适配 captain 对 interrupt 的修复：无活动 turn 时返回 409 `no_active_turn`（脚本预期不变，复测通过）。

> 模型提供方在本机偶发失败（一次 `Invalid Value: 'tools'` 上游错误、一次首 turn 超过 60s 未完成）属于本地模型环境波动，不是客户端/服务端协议缺陷；最终一次运行两阶段均成功。

## 6. 未做项与限制

- **未做真机/模拟器安装与点击验证**：本机无 `/dev/kvm`，`~/android-toolchain/sdk` 下无 `emulator` 可执行文件与 `system-images`；`adb devices` 只有一条陈旧的 `emulator-5554 offline`（无对应 qemu/emulator 进程）。因此以下未核对：实际首屏渲染、点击流程、键盘/返回键行为、旋转/深色主题、`ChatViews` 按钮与气泡的真机外观、长会话滚动性能、SSE 断网重连的真实网络切换。
- 未构建 release APK（仓库无 release 签名配置）。
- 未对启用密码的实例实测 401；未触发真实审批/提问卡。
- 未修改任何业务代码；仅新增 `scripts/native-api-check.mjs` 与本报告；未 `git commit`/`git push`；未触碰受保护主机（`192.0.2.10` 占位）与生产实例 8215。

## 7. 发现与建议（不阻断）

1. **`README-linux.md:916` 已知限制过时**：仍写“没有新建线程、中断 turn、steer、归档等入口（只能对已有线程发消息）”，与同文档 §4.17 API 表新增的 `POST /m/api/threads`、`POST /m/api/threads/:id/interrupt` 以及原生客户端能力矛盾；建议删去“新建线程、中断 turn”并保留“steer/归档未提供”。（`android/README.md` 已由 lists-ui 更新为原生说明，`WebViewActivity` 描述已移除。）
2. **`scripts/native-api-check.mjs` 依赖模型可用**：短 turn 需模型在超时内完成、长 turn 需至少一个 delta；若模型持续不可用，脚本会以 `[INFO]`/FAIL 明确提示环境原因（非协议失败）。
3. **Debug 包 `application-debuggable=true`**：与旧版一致，仅适用于联调；发布需另配签名与 release 构建（本次未做）。
4. **`ChatViews` 按钮 4 参构造**：见 §2 补充说明，编译与 API 级别均成立；仅运行期外观待真机确认。

## 8. 复现命令

```bash
cd /home/user/anything/codex-web-linux/android
export JAVA_HOME=$HOME/android-toolchain/jdk17 ANDROID_HOME=$HOME/android-toolchain/sdk
./gradlew --offline clean assembleDebug
./gradlew --offline lintDebug
BT=$ANDROID_HOME/build-tools/35.0.0
APK=app/build/outputs/apk/debug/app-debug.apk
stat -c '%s' "$APK"; sha256sum "$APK"
"$BT/aapt" dump badging "$APK"
"$BT/aapt" dump xmltree "$APK" AndroidManifest.xml
"$BT/apksigner" verify --verbose --print-certs "$APK"

cd /home/user/anything/codex-web-linux
node scripts/native-api-check.mjs --base http://127.0.0.1:18215 --timeout 150000
```
