# /m 移动端 API 设计：复用同一 app-host / app-server

- 状态：调研初稿（2026-12-15 17:11 CST），原型验证进行中，见 §9。
- 范围：`src/server/mobile.ts` 的 `MobileAppHostAdapter` 如何接到本进程已有的
  app-host / `codex app-server` 连接；不新增任何 `codex` / app-server 进程。
- 证据来源：本地 `scratch/asar`（已 prepare 的官方构建 26.1209.41427）。下文
  行号基于该构建；chunk hash 随上游版本变化，patch 锚点已同步到当前版本。

## 0. 结论速览

1. renderer 的 `sendRequest(method, params)` **不是 HTTP，也不是直接
   `ipcRenderer` JSON-RPC**。它走 `AppServerManager` 持有的 RPC stub，底层是
   Owl RPC（`RpcStub` / `encodingLevel`），承载在一条
   `MessagePort` 上；该端口由 main 进程通过
   `ipcMain.on("codex_desktop:connect-app-server-manager")` 绑定到
   `app-server-host` utility process，后者再持有唯一的 `codex app-server`
   子进程（stdio JSON-RPC）。
2. **不要从 Node 重新实现 Owl RPC，也不要自己再开 app-server。** codex-web
   的 server main 与上游 Electron main 是**同一个 Node 进程**（`main.ts` 末尾
   `require(scratch/asar 的 main)`）。上游 main 进程里已经有一个
   `AppServerConnection`（`early-bootstrap-916-*.js` 里的 `class yB`），它直接
   暴露了 `sendAppServerRequest(method, params)`、`listThreads`、
   `readThread`、`startTurn`、`resumeThread`、`listModels`、
   `registerInternalNotificationHandler(handler, {methods})`、
   `registerInternalServerRequestHandler({methods, handler})` 等能力。
   拿到它即可零额外进程复用同一个 app-host / app-server。
3. 现在上游 main 没有把这个连接暴露到外面；需要一处**极小 patch**（在
   `early-bootstrap-916-*.js` 的 host 服务构造函数末尾挂到
   `globalThis.__codexMobileHost`）。这是目前唯一需要改asar 产物的地方，约 2 行。
   `src/server/mobile.ts` 的 adapter 通过这些方法实现，不需要知道 Owl RPC。
4. MVP 需要的 app-server JSON-RPC：`thread/list`、`thread/read`（或
   `thread/turns/list` + `thread/items/list`）、`turn/start`、
   `turn/steer` / `turn/interrupt`、`thread/start` / `thread/resume` /
   `thread/unsubscribe`、`model/list`、`config/read` / `config/batchWrite`
   （或 `thread/settings/update`）。通知：`item/agentMessage/delta`、
   `item/completed`、`turn/started`、`turn/completed`、`item/started`、
   `serverRequest/resolved` 等。server request：`item/commandExecution/requestApproval`、
   `item/fileChange/requestApproval`、`item/permissions/requestApproval`、
   `item/tool/requestUserInput`、`mcpServer/elicitation/request`。
5. 事件链路：`AppServerConnection.registerInternalNotificationHandler` /
   `registerInternalServerRequestHandler` → adapter 归一化 → `mobile.ts` 的
   `ThreadEventHub` → HTTP SSE `GET /m/api/threads/:id/events`。无需 WebSocket。

## 1. renderer `sendRequest` 的真实传输路径

以当前构建为例（`scratch/asar`）：

```
webview AppServerRequestClient.sendRequest(method, params, opts)
  webview/assets/async/448563.1b7af03fb0.js:63801
      ↓  this.transport.request(...)   （AppServerManager 的 RPC stub，
      ↓  由 appServices.appServerManagers / Dgwo.V 取得）
preload（renderer 里模拟的 ipcRenderer）
  window.postMessage({type:"codex_desktop:connect-app-server-manager",
                      hostId, generation}, [port])
      ↓
  webview/assets/preload.js:16057
  ipcRenderer.postMessage("codex_desktop:connect-app-server-manager",
                          {hostId, generation}, [port])
      ↓  WebSocket → src/server/main.ts 的 ipc-renderer-post-message
      → bridgeState.handleRendererPostMessage → electron shim
      → 上游 main 的 ipcMain.on("codex_desktop:connect-app-server-manager")
        .vite/build/early-bootstrap-916-d7f9461fabeceed4.js:218347
      → i(e.sender)?.bindManagerRendererPort(hostId, generation, port, sender)
        .vite/build/early-bootstrap-916-d7f9461fabeceed4.js:195407
      → app-server-host utility process（utilityProcess.fork）
      → 唯一一个 `codex app-server` 子进程（stdio JSON-RPC）
```

要点：

- `sendRequest` 是 **Owl RPC**（Cap'n Proto 风格的 RPC 框架，`RpcStub`、
  `onRpcBroken`、`dup()`、`encodingLevel`、pipeline promises 等）。端口上的帧
  不是 JSON-RPC；`patches/app-host-json-rpc.patch` 把 `encodingLevel` 从
  `structuredClonable` 改成 `jsonCompatible`（让 RPC 帧在跨 structured-clone
  传输时保持 JSON 可序列化），但**协议本身仍是 Owl RPC**，Node 端不应试图
  手写。
- renderer 侧不存在「直接给 app-host 发 `thread/list` JSON」的通道。
  `codex_desktop:connect-app-host` 是另一条端口（app-host 服务 RPC），同样
  是 Owl RPC。
- `main.ts` 里的 `bridgeState` 只负责 IPC/MessagePort 转发，本身没有
  app-server 连接；`rendererWindowFactory` 创建的 renderer window 也只是让
  上游把某个 webContents 登记为 app view，不会凭空产生 app-server 连接。

### 1.1 为什么不能「服务端开一个无头 renderer」复用

理论上可以创建一个 `RendererWindow`，再模拟浏览器侧完成
`codex_desktop:connect-app-server-manager` 的端口绑定；但 renderer 侧真正
解析端口帧、调用 `sendRequest` 的是 webview bundle 里的 Owl RPC 客户端
（`AppServerRequestClient`），Node 端没有可用的客户端实现。即使把 webview
chunk 中的 RPC 库抽出来，也要补齐 schema、pipeline、notification 路由，维护
成本远高于下面的「直接取 main 进程已有连接」。因此**不推荐无头 renderer 方案**。

## 2. 复用同一 app-host 的最小代码路径（推荐）

### 2.1 上游 main 里已经有的东西

`early-bootstrap-916-*.js`（prettier 后）：

- `class yB`（`AppServerConnection`，每个 host 一个；local 是 `"local"`）：
  - `sendAppServerRequest(method, params, beforeSendRequest?, ...)`
    （约 40700 行）→ 直接发 JSON-RPC 到 app-server，返回其 `result`，
    失败时抛错。**这是最通用、最少猜测的入口。**
  - `listThreads(params, options?, hook?)`（40681）、
    `readThread(threadId, params?, options?, hook?)`（40687）、
    `listThreadTurns(threadId, params, options?)`（约 40695）、
    `startThread(params, hook?)`、`startTurn(threadId, input, hook?)`、
    `resumeThread(threadId, params?, hook?)`、`forkThread`、
    `interruptTurn`、`listModels`、`getUserSavedConfiguration`、
    `unsubscribeThread`、`setThreadName`、`updateThreadTitle` 等。
  - `registerInternalNotificationHandler(handler, { methods: string[] })`
    （40644）→ 返回 dispose 函数；`handler(notification, meta)`，
    `notification = { method, params }`。
  - `registerInternalServerRequestHandler({ methods, handler })`（40240）→
    返回 dispose 函数。`handler(request)` 返回 `null` 表示不处理、继续交给
    其他处理器 / renderer；返回 Promise<result> 或 result 表示由 main 应答
    app-server。**注册的 methods 会通过
    `observeServerRequestMethods` 自动同步到 app-server-host 的
    `setDesktopServerRequestMethods`，host 会把这些 method 的 server request
    路由到 main。**
  - `handleClientResponse(id, result, hook?)`（40545）。
- `class eL6`（host 服务聚合，约 6854954 行）：持有
  `appServerConnectionRegistry`（187091 行 `new tv.Qjw()`）、
  `hostAppServerManagers`、`appServerManagersService`。取 local 连接：
  ```js
  const conn = host.appServerConnectionRegistry.getConnection("local");
  // conn instanceof yB；main 自身也用它（例如 readThread 记录/收藏）
  ```
  构造末尾锚点（当前构建 195337 行）：
  ```js
  (this.appServerManagersService = new PY(
  ```
- main 在 `bindManagerRendererPort` 里用
  `this.hostAppServerManagers.getCurrent(hostId)` 找该 host 的 manager，
  说明「main 侧持有一份 host 连接」是上游既有设计，不是我们新造的旁路。

### 2.2 需要的一处 patch（已落地：`patches/app-host-mobile-bridge.patch`）

在 `early-bootstrap-916-*.js` 的 host 服务构造函数末尾，把 `this` 暴露出来
（只加 1 行；`this` 在此处已完成 `appServerConnectionRegistry` 与
`hostAppServerManagers` 的赋值）：

```diff
--- a/.vite/build/early-bootstrap-916-d7f9461fabeceed4.js
+++ b/.vite/build/early-bootstrap-916-d7f9461fabeceed4.js
@@ -195338,6 +195338,7 @@
               this.hostAppServerManagers,
               this.hostAppServerAccounts,
             )),
+            (globalThis.__codexMobileHost = this),
             (this.daybreakPreferences = new etP({
               desktopApiOptions: e,
               fetch: (t, r) => e.applicationNetwork.fetch(t, r),
```

- `patches/app-host-mobile-bridge.patch` 已加入 `scripts/prepare_asar`
  （在 `app-host-browser-windows.patch` 之后应用）。
- `scripts/verify_patches` 新增 `app-host-mobile-bridge` 断言；加入双端审批补丁后共 24 项全过。
- 本地重跑 `./scripts/prepare`：EXIT=0，全部 patch rc=0，无 fuzz；新 patch 命中
  原文件 195338 行。

约束与注意：

- 只在 `globalThis` 上挂一个只读引用，**不改动** app-host 的 RPC、不 spawn
  新进程、不触碰其他功能。
- server main 在 `require(scratch/asar main)` 之后才能读到
  `globalThis.__codexMobileHost`。因此 `mobile.ts` 的 adapter 必须是**惰性
  获取**：`registerMobileRoutes(app, { adapter: () => createAdapter() })`
  或在 `mobileModule.setAdapter(...)` 时按需解析；若此刻 host 还没初始化，
  数据路由按现有约定返回 503 `{error:"app_host_unavailable"}`，不影响静态
  `/m` 与健康检查。
- 上游版本升级时该文件 hash 会变（已有 `prepare_asar` 处理），patch 锚点需
  随 `verify_patches` 校验。

### 2.3 被否决的方案

| 方案 | 结论 | 原因 |
| --- | --- | --- |
| 通过 `bridgeState` 直接拿连接 | 不成立 | `bridgeState` 只有 IPC/端口转发；连接在 `eL6` 内部 |
| 无头 renderer + 自实现 Owl RPC | 不推荐 | 需要完整 Owl RPC 客户端；维护成本高 |
| 直接 `require` 上游 main 取 registry | 不可行 | 上游是单文件 IIFE，无模块导出；只能通过 patch 挂 globalThis |
| 另起 `codex app-server` 子进程 | **禁止** | 违反「复用同一 app-host/codex 进程」；会多一份进程与状态 |
| 直接读 app-host 子进程 stdio | 不可行 | stdio 由 app-server-host 独占，且跨进程 IPC 是 RPC |
| 让 /m 浏览器页自己连 app-host | 不可行 | 需要 Owl RPC 客户端与 renderer 上下文；/m 应只走 HTTP/SSE |

## 3. `MobileAppHostAdapter` → `AppServerConnection` 映射

已实现于 `src/server/mobile-host-adapter.ts`（`createMobileHostAdapter()`、
`isMobileHostAvailable()`、`attachMobileHostAdapter()`）。集成方式（backend
已采用）：`main.ts` 在 `registerMobileRoutes(app, { adapter: () =>
isMobileHostAvailable() ? createMobileHostAdapter() : null })` 中用惰性
provider，`mobile.ts` 在请求/订阅时解析并缓存 adapter；上游 host 未就绪时
`/m/api/health` 的 `appHost` 为 false、数据接口 503
`app_host_unavailable`，就绪后无需重启即可用。

`src/server/mobile.ts` 已定义（backend 实现）：

```ts
interface MobileAppHostAdapter {
  listThreads(): Promise<MobileThreadSummary[]>;
  getThread(threadId): Promise<MobileThreadDetail | null>;
  sendMessage(threadId, text, options?): Promise<{ turnId: string }>;
  respondApproval(approvalId, decision, text?): Promise<{ ok, threadId? }>;
  listModels(): Promise<MobileModelsResponse>;
  updateSettings?(patch): Promise<MobileModelsCurrent>;
  subscribe(listener): () => void;
}
```

建议新增 `src/server/mobile-host-adapter.ts`（或放在 `mobile.ts` 内聚）实现它，
`createMobileAdapter()` 从 `globalThis.__codexMobileHost` 惰性取连接：

```ts
type Conn = {
  sendAppServerRequest(method: string, params?: unknown, hook?: unknown): Promise<any>;
  listThreads(params: unknown, options?: unknown, hook?: unknown): Promise<any>;
  readThread(threadId: string, params?: unknown, options?: unknown, hook?: unknown): Promise<any>;
  startTurn(threadId: string, input: unknown, hook?: unknown): Promise<any>;
  startThread(params: unknown, hook?: unknown): Promise<any>;
  resumeThread(threadId: string, params?: unknown, hook?: unknown): Promise<any>;
  registerInternalNotificationHandler(handler: (n: {method: string; params: any}) => void, opts: { methods: string[] }): () => void;
  registerInternalServerRequestHandler(h: { methods: string[]; handler: (req: any) => unknown }): () => void;
};

function getConnection(): Conn {
  const host = (globalThis as any).__codexMobileHost;
  const conn = host?.appServerConnectionRegistry?.getConnection?.("local");
  if (!conn) throw new MobileApiError(503, "app_host_unavailable");
  return conn;
}
```

（`sendAppServerRequest` 对端返回的就是 JSON-RPC `result`，失败抛
`Error`；`mobile.ts` 路由里把 adapter 的 `MobileApiError` 映射成 HTTP 状态，
其他异常映射 502。）

### 3.0 最终 adapter 导出（`src/server/mobile-host-adapter.ts`，已实现）

```ts
// 惰性/可用性探测：每次请求调用，读 globalThis.__codexMobileHost
export function isMobileHostAvailable(): boolean;
export function createMobileHostAdapter(): MobileAppHostAdapter;

// 兼容备用（当前 main.ts 走 registerMobileRoutes 的惰性 provider，不需要它）
export function attachMobileHostAdapter(
  mobile: { setAdapter(adapter: MobileAppHostAdapter | null): void },
  options?: { timeoutMs?: number; onReady?: (adapter: MobileAppHostAdapter) => void },
): () => void;
```

- 连接解析：`globalThis.__codexMobileHost.appServerConnectionRegistry
  .getConnection("local")`；缺失时抛 `MobileApiError(503,"app_host_unavailable")`。
- 所有 JSON-RPC 调用走 `conn.sendAppServerRequest(method, params)`，返回
  JSON-RPC `result`，失败抛错；不新增进程、不经 Owl RPC 端口。
- `subscribe()` 内用 `registerInternalNotificationHandler(handler, {methods})`
  与 `registerInternalServerRequestHandler({methods, handler})` 注册；返回的
  dispose 会注销并拒绝所有未决审批（防止 app-server 挂起）。
- `mobile.ts` 的 `setAdapter` 持有 adapter；HTTP 数据路由每次经 `getAdapter()`
  解析，未就绪返回 503。

### 3.1 各方法

- **listThreads()** → `conn.sendAppServerRequest("thread/list", { archived: false, cursor: null, limit: 50, sortKey: "updated_at", useStateDbOnly: true })`，
  或 `conn.listThreads({archived:false, cursor:null, limit:50, sortKey:"updated_at", useStateDbOnly:true})`。
  返回 `{ data: Thread[], nextCursor: string | null }`。分页按需继续
  （`nextCursor` 传回 `cursor`）；MVP 先取第一页（最多 50/100 条）。
  `Thread` 常见字段（上游类型 `t3` 映射）：`id`、`title`、`createdAt`、
  `updatedAt`、`recencyAt`、`cwd`、`status`、`forkedFromId`、`hostId`、
  `preview`（可能没有）、`hasUnreadTurn`、`gitInfo` 等；映射到
  `MobileThreadSummary`：`id`、`title`（空则 `"未命名会话"`）、
  `updatedAt`（ms 数）、`status`、`preview`、`cwd`（工作目录，原样透传）。
  实现上 `listThreads()` 在归一化后按 `updatedAt` 倒序排序，再应用查询的
  `limit`；Android 客户端解析时也做一次倒序兜底。
- **getThread(id)** → `conn.sendAppServerRequest("thread/read", { threadId: id, includeTurns: true })`
  → `{ thread: { id, title, cwd, turns: [...], status, ... } }`。
  turn 结构：`{ id, status, items: [...] }`；item 里有
  `type`（`agentMessage` / `userMessage` / `reasoning` / `commandExecution` /
  `fileChange` / `plan` / `mcpToolCall` …）与对应文本字段。映射为
  `MobileMessage[]`：
  - `userMessage`：`role:"user"`，文本取自 `content` 数组里的 `{type:"text", text}`（或 `text`）；
  - `agentMessage`：`role:"assistant"`，文本取自 `text`；
  - 其他 item 可按需折叠成简短 `system` 摘要或跳过。
  新版本若支持分页历史（`supportsPaginatedThreadHistory`），改用
  `thread/turns/list`（`{threadId, limit, itemsView, sortDirection}`）与
  `thread/items/read` / `thread/items/list`；MVP 可先用 `thread/read`。
  `thread/read` 也可用于轮询兜底。
- **sendMessage(threadId, text)**：
  - 若线程不存在/未加载，先 `thread/resume { threadId }`（或新建见下）；
  - `conn.sendAppServerRequest("turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }] })`
    → `{ turn: { id, ... } }`，返回 `turnId: turn.id`。
    `text_elements: []` 是 webview 实际发送的形状（见
    `webview/assets/async/931647.e663fdef07.js` 的 gateway 探活示例）。
    需要模型/强度时可在同一 params 里带 `model`、`effort`（见 §4.3）。
  - 若当前 turn 仍在进行，app-server 支持 `turn/steer { threadId, input, ... }`
    追加输入；MVP 可先 `turn/start`，失败/运行中时再走 `turn/steer`。
  - 中断：`turn/interrupt { threadId, turnId }`（可选）。
- **respondApproval(approvalId, decision, text?)**：
  - adapter 内部维护 `pendingApprovals: Map<requestId, {resolve, request, threadId}>`；
  - 收到 server request 时（见 §5.2）创建一个 pending 记录，向 `ThreadEventHub`
    发 `{type:"approval", threadId, approval:{id: request.id, state:"pending", ...}}`，
    并返回一个 Promise 给 main 的 `handleServerRequest`；
  - `respondApproval` 根据 `decision` 把 Promise resolve 成
    `{ decision: "accept" | "acceptForSession" | "decline" }`
    （`approve → accept`，`reject → decline`；`requestUserInput` 则是
    `{ answers: { [questionId]: { answers: [text] } } }`，见 §5.2）；
  - 成功 resolve 后删除 pending 记录，返回 `{ok:true, threadId}`。
- **listModels()** →
  `conn.sendAppServerRequest("model/list", { modelProvider: null, includeHidden: false, cursor: null, limit: 100 })`
  → `{ data: Model[], nextCursor }`。Model 字段（从 webview
  `448563` 的 `tz()` 及模型选择器可见）：`id`、`model`（实际传给
  `turn/start` 的模型名）、`displayName`、`description`、
  `isDefault`、`supportedReasoningEfforts` / `defaultReasoningEffort`、
  `inputModalities`、`hidden`。`MobileModelsResponse.models` 映射
  `{id: m.id, name: m.displayName ?? m.model ?? m.id, ...}`。
- **updateSettings({model, effort})**：优先 `thread/settings/update`
  （若存在，params `{ threadId, model?, effort? }`，只对该线程生效）；全局默认
  则用 `config/batchWrite`：
  `{ edits: [{ keyPath: "model", value: model, mergeStrategy: "upsert" }, ...], expectedVersion: null, filePath: null, reloadUserConfig: true }`
  （`early-bootstrap-916` 的 `config/batchWrite` 调用形状）。MVP 若无活跃线程
  可只保存到 adapter 内存并随 `turn/start` 的 `model`/`effort` 传递；待原型
  验证后再定。`config/read` 读取当前配置。
- **新建/恢复线程**：
  - 新建：`thread/start { cwd?: workspaceRoot, model?, ... }` → `{ thread: {id}, ... }`；
  - 恢复：`thread/resume { threadId }`；
  - 关闭订阅：`thread/unsubscribe { threadId }`（不要随便调用，app-server 侧
    其他客户端可能仍在用）；
  - 重命名：`thread/name/set { threadId, name }`。
- **subscribe(listener)**：注册 §5 的通知与 server request 处理器，返回
  dispose（同时清理 pending approvals，给未决请求 resolve 为 `decline` 或
  reject，避免 app-server 永久挂起）。

## 4. app-server JSON-RPC 方法形状（MVP）

以下为从构建产物/webview 调用点提取的形状；标「待验证」的字段在原型
（§9）里以实际响应为准，接入前以 `docs/mobile-api-design.md` 本节的最终
修订为准。

### 4.1 列表与历史

```jsonc
// → thread/list（已实测；参数形状很关键）
{
  "archived": false,
  "cursor": null,
  "limit": 100,
  "modelProviders": [],       // 必填：缺省会过滤掉大部分线程（实测返回 data: []）
  "sourceKinds": [             // 必填：列出全部来源（即 webview 的 fz.dV）
    "cli", "vscode", "exec", "appServer",
    "subAgent", "subAgentReview", "subAgentCompact",
    "subAgentThreadSpawn", "subAgentOther", "unknown"
  ],
  "useStateDbOnly": true
}
// ← { "data": [Thread], "nextCursor": null, "backwardsCursor": null, "readStates": {} }

// 实测 Thread（简化）：
// { id, sessionId, forkedFromId, attachedToThreadId, parentThreadId,
//   preview: "Reply with exactly: OK", ephemeral, section, sectionEnteredAt,
//   projectId, historyMode: "paginated", modelProvider: "cpa",
//   model: "gpt-6-luna", reasoningEffort: "medium",
//   createdAt: 1797325910, updatedAt: 1797325924, recencyAt: 1797325910, // 单位：秒
//   status: { type: "notLoaded" | "active" | ... }, path, environments, ... }
// 注意：title/name 可能为 null（新线程或被 exec 创建的线程），移动端用
// preview 兜底标题；时间戳为秒，需 ×1000 转毫秒。
```

// → thread/read
{ "threadId": "thr_...", "includeTurns": true }
// ← { "thread": { "id", "title", "cwd", "turns": [ { "id", "status", "items": [...] } ], ... } }

// → thread/turns/list（分页历史，可选）
{ "threadId": "thr_...", "limit": 20, "itemsView": "summary", "sortDirection": "desc" }
// ← { "data": [ { "id", "items": [...], "status": ... } ], "nextCursor": ... }

// → thread/items/list（略）
```

`Thread.status` 的常见形态：`{ type: "idle" }` / `{ type: "active" }` 或
含 `activeFlags` 的对象；移动端只需要「是否有 turn 在跑」。会话是否运行中
也可从 `turn/started` / `turn/completed` 事件维护。

### 4.2 发送与控制

```jsonc
// → turn/start
{
  "threadId": "thr_...",
  "input": [ { "type": "text", "text": "你好", "text_elements": [] } ],
  "model": "gpt-5.1-codex",     // 可选；或放到 thread/settings/update
  "effort": "medium",            // 可选（模型支持的 reasoning effort）
  "cwd": "/path/to/workspace"    // 可选；一般沿用 thread 的 cwd
}
// ← { "turn": { "id": "turn_...", "status": "inProgress" | ... } }

// → turn/steer（对进行中的 turn 追加输入）
{ "threadId": "thr_...", "input": [ { "type": "text", "text": "..." } ],
  "expectedTurnId": "turn_..." }   // 可选字段，以实际错误回包为准

// → turn/interrupt
{ "threadId": "thr_...", "turnId": "turn_..." }
```

### 4.3 模型 / 配置

```jsonc
// → model/list
{ "modelProvider": null, "includeHidden": false, "cursor": null, "limit": 100 }
// ← { "data": [ { "id": "...", "model": "...", "displayName": "...",
//                "description": "...", "isDefault": true,
//                "supportedReasoningEfforts": ["low","medium","high"],
//                "defaultReasoningEffort": "medium",
//                "inputModalities": ["text","image"], "hidden": false } ],
//      "nextCursor": null }

// → config/read
{ "includeLayers": false } // 参数可省略；返回 { config, origins, layers }
// ← { "config": { "model": "...", "model_reasoning_effort": "..." }, "origins": {...}, "layers": null }

// → config/batchWrite
{
  "edits": [ { "keyPath": "model", "value": "gpt-5.1-codex", "mergeStrategy": "upsert" } ],
  "expectedVersion": null,
  "filePath": null,
  "reloadUserConfig": true
}

// → thread/settings/update（按线程设置，可选）
{ "threadId": "thr_...", "model": "...", "effort": "high" }
```

### 4.4 新建/恢复/重命名

```jsonc
// → thread/start
{ "cwd": "/abs/workspace", "model": "..." }   // 其余可选字段以回包为准
// ← { "thread": { "id": "..." }, ... }

// → thread/resume
{ "threadId": "thr_..." }

// → thread/name/set
{ "threadId": "thr_...", "name": "新标题" }
```

## 5. 通知与 server request（app-host → 服务端）

### 5.1 通知（notification，单向）

通过
`conn.registerInternalNotificationHandler((notification, meta) => {...}, { methods: [...] })`
订阅。`notification` 形状：`{ method: string, params: any }`。

MVP 必订：

| method | params 关键字段 | 移动端用途 |
| --- | --- | --- |
| `item/agentMessage/delta` | `threadId`, `turnId`, `itemId`, `delta` | 流式正文 → SSE `delta` |
| `item/reasoning/summaryTextDelta` / `item/reasoning/textDelta` | `threadId`, `turnId`, `itemId`, `delta` | 思考摘要（可选） |
| `item/started` | `threadId`, `turnId`, `item` | 新条目占位 |
| `item/completed` | `threadId`, `turnId`, `item` | 整条 item 最终文本 |
| `turn/started` | `threadId`, `turn: { id, ... }` | 标记运行中 |
| `turn/completed` | `threadId`, `turn: { id, status, error? }` | → SSE `done` |
| `item/plan/delta`、`item/commandExecution/outputDelta`、`item/fileChange/outputDelta` | `threadId`, `turnId`, `itemId`, `delta` | 工具输出（紧凑展示或忽略） |
| `serverRequest/resolved` | `threadId?`, `requestId` | 别处已处理审批 |
| `thread/started` / `thread/closed` / `thread/archived` / `thread/deleted` | thread 信息 | 刷新会话列表（`thread/started` 可带 `thread`） |
| `error` | `threadId`, `turnId`, `error`（`willRetry` 等） | → SSE `error`（可选） |

注意：`registerInternalNotificationHandler` 已按 `{methods: [...]}` 过滤；未
列出的 method 收不到。`meta` 第二参数在构建里只透传、移动端可忽略。

### 5.2 server request（需要应答的请求）

app-server → client 的 JSON-RPC request，形如
`{ id, method, params }`。通过
`conn.registerInternalServerRequestHandler({ methods: [...], handler: (request) => resultOrPromise | null })`
接收。`handler` 返回 `null` 表示不处理；返回 Promise 时 main 会等它 resolve
再应答 app-server。**注册 methods 会自动经
`observeServerRequestMethods` 同步给 app-server-host**（host 的
`setDesktopServerRequestMethods` → `handleDesktopServerRequest`），所以
只要注册就能收到。

| method | params 关键字段 | 应答 result |
| --- | --- | --- |
| `item/commandExecution/requestApproval` | `threadId`, `turnId`, `itemId`, `approvalId?`, `reason?`, `command?`, `cwd?`, `commandActions?` | `{ "decision": "accept" \| "acceptForSession" \| "decline" }`（`cancel` 也可能被上游接受） |
| `item/fileChange/requestApproval` | `threadId`, `turnId`, `itemId`, `reason?`, `grantRoot?` | 同上 `{decision}` |
| `item/permissions/requestApproval` | `threadId`, `turnId`, `itemId`, `reason?`, `permissions?` | 权限授予形状待验证（与 `{decision}` 或 `{permissions}` 相关） |
| `item/tool/requestUserInput` | `threadId`, `turnId`, `itemId`, `questions: [{ id, header?, question, options?: [{label, description?}] , isOther? }]` | `{ "answers": { "<questionId>": { "answers": ["<label>"] } } }` |
| `mcpServer/elicitation/request` | 依 `mode`；`threadId`, `turnId`, `serverName`, ... | 依 elicitation 类型；MVP 可返回 `null` 交给桌面端，或在移动端只支持 command/file 审批 |
| `item/plan/requestApproval`（如有） | `threadId`, `turnId`, ... | `{decision}` 待验证 |

证据：审批应答形状见 `webview/assets/async/448563.1b7af03fb0.js:1179715`
（`a = { id: n, result: { decision: i } }`，`i` 来自
`approve → "accept"` / `approve-for-session → "acceptForSession"` /
`decline → "decline"`，见同 chunk 的 desktop-notifications 代码）；
用户提问应答见
`webview/assets/async/962706.9224023523.js` 的
`replyWithUserInputResponse(..., {answers:{[questionId]:{answers:[label]}}})`。

**双端派发（已实现）**：main 对 server request 的处理是「注册表里第一个
`methods` 命中且返回非 null 的处理器胜出」；host 先问 main 的
`handleDesktopServerRequest`，main 返回未处理（`handled: false`）时才
`dispatchServerRequest` 给 renderer。为了让移动端和桌面端都能看到审批，
`patches/app-host-mobile-dual-dispatch.patch` 修改了 `app-server-host`：

- 对移动端注册的四类 server request（`item/commandExecution/requestApproval`、
  `item/fileChange/requestApproval`、`item/permissions/requestApproval`、
  `item/tool/requestUserInput`），host 在调用 main 的
  `handleDesktopServerRequest` 的同时立即 `dispatchServerRequest` 给桌面渲染端；
- host 在 `handleClientResponse` 中用 `__cwDualServerRequestState` 记录请求状态：
  同一请求只接受**第一个**应答（桌面渲染端或 main 侧移动端 handler），第二个应答
  被丢弃（2 分钟后清理状态）；`handled: false` 时撤销移动端候选，只保留桌面端。
- app-server 在客户端应答后会发送 `serverRequest/resolved`，adapter 收到后结清
  等待中的 Promise 并发出 `resolved` SSE 事件，桌面端也会关闭对应审批卡；
  因此无论哪一端先回答，另一端都会自动关闭卡片。

未决审批在 adapter 销毁时 `decline`，避免 app-server 挂起。实测（本地隔离环境，
真实命令审批，桌面先答与移动端先答两种顺序）见 `verification-dual-approval.md`。

## 6. 事件到 HTTP SSE 的链路

```
app-server (stdio JSON-RPC)
  → app-server-host utility process
  → AppServerConnection (main) 的 notification / server-request 回调
  → MobileAppHostAdapter（src/server/mobile-host-adapter.ts）
       归一化：{type:"delta"|"done"|"approval"|"error", threadId, ...}
  → mobile.ts 的 ThreadEventHub.append(threadId, event)
       owner 序号 / Last-Event-ID 重放 / 内存上限
  → GET /m/api/threads/:id/events （text/event-stream）
```

`mobile.ts` 已经实现了 `ThreadEventHub`（重放、TTL、心跳）与 SSE 路由，以及
`setAdapter`；adapter 只需：

1. 启动时 `subscribe(listener)` 注册通知/请求处理器；
2. 把通知按 `threadId` 归一化后调用 `listener(event)`；
3. 路由 `respondApproval` 时 resolve 对应的 pending server request；
4. 在 SSE 连接建立时（可选）通过 `thread/read` 或 `thread/list` 补齐状态，
   重连用 `Last-Event-ID` 重放增量（`mobile.ts` 已有）。

不需要 WebSocket：移动端只需要单向流 + 普通 POST 发消息/审批。若以后要降低
HTTP 开销，可在同一进程内加 WS 端点复用同一 adapter，不是 MVP 必需。

## 7. 鉴权与安全

- `/m/api/*` 与现有桌面端共用 `createPasswordAuth()` 的 onRequest 鉴权；
  `mobile.ts` 已明确不把 `/m` 放进公开路径。
- adapter 只暴露会话列表/内容、发送、审批、模型/配置；**不**暴露任意
  `sendAppServerRequest` 的 HTTP 透传（避免 /m 成为 app-server 任意方法代理）。
- 审批请求采用双端派发、先答先赢（见 §5.2 与 `patches/app-host-mobile-dual-dispatch.patch`）；
  桌面端与移动端同时看到同一请求，`mcpServer/elicitation/request` 仍只交给桌面端。

## 8. 实现落点与调用顺序

- `src/server/mobile.ts`：backend 已完成静态托管、channels、SSE、路由；
  保持 `MobileAppHostAdapter` 接口不变。
- `src/server/mobile-host-adapter.ts`（已实现）：adapter；从
  `globalThis.__codexMobileHost` 惰性取 local 连接。
- `src/server/main.ts`（backend 已接线）：
  `registerMobileRoutes(app, { adapter: () => isMobileHostAvailable() ?
  createMobileHostAdapter() : null })`；`mobile.ts` 的 `getAdapter()` 在请求/
  订阅时求值并缓存（惰性），所以放在 `require(scratch/asar main)` 之前也安全。
- `patches/app-host-mobile-bridge.patch` + `scripts/prepare_asar`：
  §2.2 的 1 行（已加入应用顺序；加入双端审批补丁后 24 项 verify 通过）。
- `scripts/mobile-probe.mjs`：见 §9。

## 9. 原型与验证状态

目标：`scripts/mobile-probe.mjs` 对着本机运行的 codex-web 服务（同一
app-host / app-server）验证：

1. 通过 bridge 拿到 `globalThis.__codexMobileHost` 的 local 连接；
2. `thread/list` 返回真实会话（证明复用同一 app-server）；
3. （加分）`turn/start` 后在流式通知里收到 `item/agentMessage/delta` 与
   `turn/completed`，并能读出最终 assistant 文本；
4. 记录**没有**新起 `codex app-server` 进程的证据（对比服务启动前后进程树）。

现状（随本文件更新）：见本节末尾的「验证记录」。

实现注意：

- probe 需要服务在进程内加载了 patch 后的 asar；因此先确认
  `scratch/asar/.vite/build/early-bootstrap-916-*.js` 含
  `__codexMobileHost`，`npm run build:server` 后启动服务；
- 服务默认端口 8214；不要占用/干扰 8215。测试用独立端口（如 8214）；
- 若需要启动一个**本地开发** codex-web 服务用于验证，它自身会起一个
  app-server（这是该服务唯一的那一个），只要不另起第二个、不影响 8215 即可；
  验证结束后关闭；
- 若开启 `CODEX_WEB_PASSWORD_HASH`，probe 需先 `POST /__auth/login` 拿 cookie。

验证记录（2026-12-15 17:2x CST，本机 18215 隔离实例，
`scripts/start-local-dev.sh restart` 重启加载新 asar + build）：

- [x] `./scripts/prepare` EXIT=0，全部 patch rc=0；`verify_patches` 24/24 PASS（加入 app-host-mobile-dual-dispatch 后）；
  `early-bootstrap-916` 在 195341 行含 `__codexMobileHost`。
- [x] `GET /m/api/health` → `{"ok":true,"appHost":true,"adapterAttached":true}`。
- [x] `GET /m/api/threads` → 1 条真实会话（id
  `01a278f8-f185-73b2-b8fc-db463cd51825`，标题由 preview 兜底）；原始
  `thread/list` 回包含 `data`、`nextCursor:null`、`backwardsCursor:null`、
  `readStates:{}`。
- [x] `GET /m/api/models` → model/list 正常返回模型目录（同一连接）。
- [x] `GET /m/api/threads/:id` → 200，`messages` 正确解析（user/assistant）。
- [x] `POST /m/api/threads/:id/messages`（`{"text":"Reply with exactly:
  mobile-probe-ok"}`）→ 200 `{"ok":true,"turnId":"01a27904-..."}`；
  SSE `GET /m/api/threads/:id/events` 收到增量 `delta`（text 累计 15 字符 =
  `mobile-probe-ok`）与 `done`（status `completed`）；再次 `thread/read`
  确认持久化 messages=6，最后 assistant 文本 `mobile-probe-ok`。
- [x] 进程对照：本地服务 pid 2438109 下只有 1 个
  `utility-process-child ... app-server-host.js`（pid 2438546）和 1 个
  `codex ... app-server`（pid 2438567）；probe 运行前后没有新增 codex /
  app-server 进程。8215 / 3080 的原有进程未被触碰。
- [x] 审批 server request 端到端：本地隔离环境（`approval_policy=on-request`、
  `sandbox_mode=workspace-write`、关闭 `multi_agent` 功能）用真实模型触发
  `item/commandExecution/requestApproval`；验证了桌面端先答（移动端自动消卡、命令执行、
  turn 完成）与移动端先答（桌面端审批卡自动消失、命令执行、turn 完成）两种顺序，
  见 `verification-dual-approval.md`。
- [x] 新建线程：`POST /m/api/threads`（body `{cwd?, model?}`）→ adapter `startThread` →
  `thread/start`，返回 `{ok, threadId}`；本机实测 `{}` 创建成功并可继续发消息。
- [x] 中断生成：`POST /m/api/threads/:id/interrupt`（`{turnId?}`）→ `turn/interrupt`，
  本机实测运行中的 turn 被中断并返回 200。
- [ ] 真机运行验证（本机无 KVM / 模拟器；Android 客户端通过 `assembleDebug`、
  manifest/静态检查与本地协议级脚本验证）。

复现命令：

```bash
cd /home/user/anything/codex-web-linux
./scripts/prepare && python3 scripts/verify_patches
npm run build:server
scripts/start-local-dev.sh restart
node scripts/mobile-probe.mjs                         # thread/list + thread/read
node scripts/mobile-probe.mjs --send "Reply with exactly: mobile-probe-ok" --sse-seconds 60
```

## 10. 未决问题 / 风险

- `thread/read` 的 item 具体字段随 app-server 版本变化，adapter 需要宽容解析
  （至少 `agentMessage.text`、`userMessage.content`）。已实测解析出
  user/assistant 文本。
- `thread/list` 必须带 `modelProviders: []` 与完整 `sourceKinds`，否则
  app-server 返回空列表（已实测）；调整参数时保留该形状。
- title 为 null 时用 preview 兜底；时间戳为秒（adapter 已转换为毫秒）。
- `item/permissions/requestApproval` 与 `mcpServer/elicitation/request` 的
  result 形状未在本构建中完整确认；MVP 可让 mobile 不注册 `mcpServer/*`（返回
  null 交给桌面端），权限审批按 `{decision}` 试探并记录错误。
- `turn/start` 的 `model`/`effort` 参数名与 `thread/settings/update` 是否可用
  需以原型回包验证；不可用则用 `config/batchWrite`。
- patch 锚点是 `early-bootstrap-916-*.js` 的 prettier 后行号；上游升级后需按
  `scripts/verify_patches` 更新。
- 双端审批已实现（§5.2）：桌面与移动端同时收到请求，第一个应答生效；状态表
  以请求 id 为键，保留到应答后 2 分钟，跨 app-server 重启若出现极小概率的 id
  复用可能丢弃一次非竞速响应（已在补丁注释中记录）。
- 新版本会话历史分页（`thread/turns/list` + `thread/items/read`）与
  `thread/read` 的兼容性：先用 `thread/read`，后续按版本切换。
