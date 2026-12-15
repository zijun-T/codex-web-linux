# verification-mobile.md — `/m` 移动端与通道切换端到端验证（t5）

- 日期：2026-12-15（Asia/Shanghai）
- 仓库：`/home/user/anything/codex-web-linux`，分支 `mobile`（未 commit、未 push）
- 验证人：tester（t5，attempt `1ceb3c94-9293-478b-af24-8dae5cffc8af`）
- 结论：**通过**。移动端自动化 12 passed / 0 failed / 1 skipped（共 13 项；真实审批卡未能在本机触发，见 §5）；桌面端回归 6/6 通过；`/` 与 `/m` 均为 200；全程未触碰 192.0.2.10 生产与 8215 服务。

> 本文件不含密钥。测试口令、`CODEX_WEB_PASSWORD_HASH` 仅存在于 `/tmp` 临时文件与环境变量中，未写入仓库。

## 1. 环境与实例

| 项 | 值 |
| --- | --- |
| Node / npm | v24.23.0 / 11.21.3 |
| Chromium | `/usr/bin/chromium`（152.0.7977.75），`puppeteer-core`（devDependencies） |
| codex CLI | `/home/user/.npm-global/bin/codex`，codex-cli 0.177.4 |
| 启动脚本 | `scripts/start-local-dev.sh`（`start|stop|restart|status`，支持 `CW_LOCAL_HOME/CW_LOCAL_PORT/CW_LOCAL_LOG/CW_LOCAL_PIDFILE` 覆盖） |
| 数据目录 | 全部在 `/tmp/cw-local-codex*`，由 `~/.codex` 复制并按需改写路径；未向 `~/.codex` 写入测试数据 |

本次验证使用的 4 个隔离实例（同一份仓库/构建产物，各自独立 `CODEX_HOME`）：

| 实例 | 端口 | CODEX_HOME | 配置 | 用途 / 现状 |
| --- | --- | --- | --- | --- |
| A | 127.0.0.1:18215 | `/tmp/cw-local-codex` | `CODEX_WEB_CHANNELS` = 本机(18215) + 备用节点(18216)；无密码 | 主 E2E 实例；**当前保持运行** |
| B | 127.0.0.1:18216 | `/tmp/cw-local-codex-b` | 同上双通道；无密码 | 通道切换目标（真实第二通道）；**当前保持运行** |
| C | 127.0.0.1:18217 | `/tmp/cw-local-codex-c` | 同上双通道；`CODEX_WEB_PASSWORD_HASH` 启用密码 | 401 / 登录跳转验证；**当前保持运行** |
| D | 127.0.0.1:18218 | `/tmp/cw-local-codex-d` | `approval_policy="on-request"` + `sandbox_mode="workspace-write"` | 审批卡触发尝试；**验证后已停止** |

A 的启动命令（B/C 以 `CW_LOCAL_HOME/CW_LOCAL_PORT/...` 覆盖）：

```bash
CH='[{"id":"local","name":"本机","url":"http://127.0.0.1:18215"},{"id":"alt","name":"备用节点","url":"http://127.0.0.1:18216"}]'
CODEX_WEB_CHANNELS="$CH" ./scripts/start-local-dev.sh restart
# C（启用密码，口令不入库）：
CW_LOCAL_HOME=/tmp/cw-local-codex-c CW_LOCAL_PORT=18217 \
CW_LOCAL_LOG=/tmp/cw-local-server-c.log CW_LOCAL_PIDFILE=/tmp/cw-local-server-c.pid \
CODEX_WEB_CHANNELS="$CH" CODEX_WEB_PASSWORD_HASH="$HASH" ./scripts/start-local-dev.sh start
```

## 2. 自动化验证脚本

新增 `scripts/mobile-smoke-test.mjs`（puppeteer-core + 系统 Chromium，移动视口 412x915、DSF=2、`isMobile/hasTouch`）：

```bash
SMOKE_PASSWORD=<C 的本地测试口令> CHROME_PATH=/usr/bin/chromium \
node scripts/mobile-smoke-test.mjs http://127.0.0.1:18215 \
  --screenshots /tmp/cw-mobile-smoke --auth-url http://127.0.0.1:18217
```

- 结果：**exit 0，12 passed / 0 failed / 1 skipped**（日志 `/tmp/mobile-smoke.log`、摘要 `/tmp/cw-mobile-smoke/mobile-smoke-summary.json`、截图 `/tmp/cw-mobile-smoke/01…11-*.png`）。
- 每轮聊天使用唯一回复令牌（如 `E2EMXOJH7F6`），只匹配 assistant 输出（`[data-testid=message][data-role=assistant]` 与 `[data-testid=streaming-message]`），避免命中历史消息或用户自己的 prompt。
- 流式证据同时采集：页面内 EventSource 事件记录（`ready/delta/done/approval/error`）+ 100ms DOM 文本长度探针（`window.__smokeProbe`）+ 服务端持久化消息回读。

| # | 检查项 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 | `/m` 移动端界面渲染 | PASS | `title="Codex"`, body text=96, 无横向溢出（overflowX=0），截图 `01-mobile-shell.png` |
| 2 | PWA manifest | PASS | `<link rel=manifest>` 指向 `/m/manifest.webmanifest`，HTTP 200，icons=4 |
| 3 | 通道切换器显示并可点击跳转 | PASS | `GET /m/api/channels` 2 通道、current 判定正确；点击 `channel-pill` → `channel-sheet` → `channel-option`（备用节点）跳到 `http://127.0.0.1:18216/m`，目标页渲染 1 个会话（截图 `02-channel-switched.png`）；返回 18215 后继续 |
| 4 | 会话列表加载 | PASS | `GET /m/api/threads?limit=50` → 2 个线程，首项 `Reply with exactly: MOBILE-E2E-SEED`；UI 显示 `thread-item`（截图 `03-thread-list.png`） |
| 5 | 打开会话并显示历史 | PASS | 点击 `thread-item` → `/m/#/t/<id>`，`thread-view`/composer 出现，历史消息片段可见；API 详情 `messages=15`（截图 `04-thread-open.png`） |
| 6 | 发送消息并收到流式回复 | PASS | 唯一令牌 `E2EMXOJH7F6` 在 assistant 输出中出现；SSE `delta=9`、`done=true status=completed`；DOM 增长 4 个不同长度/15339ms；服务端线程详情含对应 assistant 消息（`serverAssistantMessage=true`）；POST `/m/api/threads/:id/messages` → 200。截图 `05-chat-reply.png` |
| 7 | 真实审批/提问卡 | SKIP | 见 §5：本机默认 `approval_policy=never`，受限沙箱线程被模型提供商拒绝工具 schema，无法产生真实审批请求 |
| 8 | 审批/提问卡 UI（demo fixtures） | PASS | `/m/?demo=1#/t/demo-channel`：command 卡含 运行命令/拒绝/批准，点批准 → 卡片消失、toast「已批准」、后续 assistant 文本出现；`#/t/demo-deploy`：question 卡含 2 个选项 + 输入框 + 提交/跳过，点选项 → 卡片消失、toast「已回答」。截图 `06-approval-demo-command.png`、`07-approval-demo-question.png` |
| 9 | 模型切换（API + UI） | PASS | `GET /m/api/models` 5 个模型、current `gpt-6-luna/medium`；点 `model-chip` 打开 `settings-sheet`，选其他模型触发 `POST /m/api/settings` → 200，`/m/api/models` current 变化；随后恢复原模型（restore HTTP 200）。截图 `08-models-control.png`、`09-models-open.png`、`10-models-switched.png` |
| 10 | 无生产主机请求 | PASS | 页面共 73 个请求，host 仅 `127.0.0.1:18215`、`127.0.0.1:18216`，无 192.0.2.10 / 8215 |
| 11 | 无未捕获页面错误/异常控制台错误 | PASS | 0 page errors，0 unexpected console errors（过滤 Statsig/telemetry 噪声） |
| 12 | 密码启用时 401 JSON 与 `/m` 跳登录 | PASS | C：`GET /m`（Accept text/html）→ 302 `/login?next=%2Fm`；`GET /m/api/threads` → 401 JSON `{"error":"Unauthorized"}`；`GET /m/api/channels` → 401 |
| 13 | 移动端登录流程 | PASS | 浏览器打开 C 的 `/m` → 跳 `/login?next=%2Fm`；填口令提交后回到 `http://127.0.0.1:18217/m` 并渲染会话列表（截图 `11-auth-after-login.png`） |

## 3. 接口/静态托管补充实测

- 静态托管与回退：
  - `/m`、`/m/`、`/m/threads/abc` → 200 `text/html`（无扩展名回退 index.html；响应注入 `<base href="/m/" />`）
  - `/m/app.js`、`/m/ui.js` → 200 `text/javascript`；`/m/base.css` → 200 `text/css`；`/m/manifest.webmanifest` → 200 `application/manifest+json`；`/m/icons/icon-192.png` → 200 `image/png`
  - `/m/missing.js` → 404 `text/plain`（不会回退 HTML）；`/m/api/nope` → 404 JSON
- `/m/api/health`：A `{"ok":true,"appHost":true,"adapterAttached":true}`（首次数据请求后 adapter 才挂载；启动早期可能短暂 503）。
- 双通道当前判定：A → `current:"local"`；B → `current:"alt"`（同配置、按请求 origin 判定）。
- 后端数据面（`node scripts/mobile-probe.mjs --base http://127.0.0.1:18215 --thread <id> --send "Reply with exactly: mobile-probe-ok"`）：POST 200、SSE 逐字 delta（15 字符）→ done `completed`、assistant 文本持久化；日志 `/tmp/mobile-probe-run.log`。
- 模型设置：`POST /m/api/settings` 往返成功；最终 A 恢复为 `{model:"gpt-6-luna", effort:"medium"}`（已核对）。
- 审批 API 校验（A，存在 adapter）：`POST /m/api/approvals/does-not-exist {"decision":"approve"}` → 404 `{"error":"approval_not_found"}`；`{"decision":"maybe"}` → 400 `{"error":"invalid_decision"}`；服务端日志 `[mobile] respondApproval(does-not-exist) failed: MobileApiError: approval_not_found`（符合预期）。
- 同进程/同 app-server 复用：A 进程树只有 1 个 `app-server-host` 子进程、其下 1 个 `codex ... app-server` 进程（环境 `CODEX_HOME=/tmp/cw-local-codex`）；`/m` 的 adapter 通过 `globalThis.__codexMobileHost` 复用该连接，**未新增 codex 进程**。

## 4. 回归

- 桌面端：`CHROME_PATH=/usr/bin/chromium node scripts/smoke-test.mjs http://127.0.0.1:18215/ --screenshots /tmp/cw-local-smoke` → **6/6 PASS**（shell renders / no page errors / no unexpected console errors / crypto.randomUUID / 终端面板 / WebSocket 断线重连），截图 `/tmp/cw-local-smoke/smoke.png`；`GET /` → 200 `text/html`（日志 `/tmp/local-smoke-final.log`）。
- 桌面端中途一次失败说明（非最终状态）：
  - 有人重新执行 `scripts/prepare`/`prepare_asar` 后，`scratch/asar/webview/assets/preload.js` 被清掉，桌面首屏模块脚本落到 HTML 回退（MIME text/html）导致失败；执行 `npm run build:browser` 恢复 `preload.js` 后即通过。
  - 恢复后首次运行出现一条偶发 `net::ERR_CONNECTION_REFUSED` 控制台错误，随后连续 2 次运行均 6/6 通过，未复现。
- 回归时桌面与移动端共用同一服务进程（18215），两者均正常。

## 5. 真实审批/提问卡无法在本机触发（仅报告，不修）

- 实例 A（默认隔离配置）线程 `approval_mode=never`，普通命令不会产生 `requestApproval`，无卡片可测。
- 为触发真实审批另建实例 D（`/tmp/cw-local-codex-d`，`approval_policy="on-request"`、`sandbox_mode="workspace-write"`），并用 `codex exec`（on-request 配置）新建线程（DB `approval_mode='on-request'`、`sandbox_policy` 为 restricted + network restricted）。在 `/m` 中发送需要提权的命令请求（`curl …` + `sandbox_permissions=require_escalated`）：
  - 在 `sandbox=workspace-write` + `approval=on-request` 的线程上，任何 turn 都在工具调用前被模型提供商拒绝：
    `{"error":{"message":"Invalid Value: 'tools'. Function 'collaboration.wait_agent' is reserved for use by this model and must match the configured schema.","type":"invalid_request_error"}}`
  - 已在 `gpt-6-luna`、`gpt-6.3-astra`、`deepseek-v4.1-flash` 三个模型上复现同样错误，故不是某个模型的问题，而是该受限沙箱/审批策略线程的工具列表与当前 CPA 提供商不兼容；因此**无法通过 `/m` 产生真实审批请求**，`approval` SSE 事件与 `/m/api/approvals/:id` 的真实 resolve 路径未能在本机端到端实测。
  - 注意：该限制同样会阻止桌面端在此类线程上发起 turn，属于本地模型提供商/配置层限制，不是 `/m` 适配器独有。
- 已替代验证的部分：审批卡片渲染与交互（demo fixtures，见 §2 #8）、审批 API 的 404/400 校验（§3）。真实审批链路建议在审批策略/提供商可用的环境（例如正式可审批的 app-server）补测。
- 观察到的其它非阻断项：
  - 模型回复本机耗时约 15–35s（思考阶段长，delta 在接近结束时成批到达，如 9 个 delta + done 集中在约 1s 内）；流式事件与 done 均正常，不影响功能。
  - `/m/api/health` 实际返回 `{ok, appHost, adapterAttached}`，README §4.17 的 API 表只写了 `{ok, appHost}`（文档与实现的小差异）。
  - 测试过程中前端曾处于中间状态出现 `TypeError: Cannot read properties of undefined (reading 'sending')`（17:47 前后），frontend2 后续更新后已消失；最终验证（18:08–18:09）无任何页面错误。

## 6. 未触碰生产/隔离核对

- 生产 8215 服务：`ss -ltnp` 仍为 `0.0.0.0:8215 pid=2393633`（与 t4 记录一致，未重启/未改动）。
- 四个测试实例端口只监听 `127.0.0.1`；通道配置只含 `127.0.0.1:18215/18216`。
- 服务日志（A/B/C）中 `192.0.2.10` 出现次数 0；移动端页面请求 host 仅 `127.0.0.1:18215/18216`。
- `scripts/mobile-smoke-test.mjs` 中唯一出现 `192.0.2.10` 的地方是断言守卫常量 `productionHost`（用于检查页面是否请求了生产地址），不会发起请求。
- 未执行 `git commit` / `git push`；tester 新增/修改文件：`scripts/mobile-smoke-test.mjs`（新增）、`scripts/start-local-dev.sh`（新增，t4 起；本次补充了密码实例的 readiness 判定）、`verification-mobile.md`（本文件）。其余工作树改动来自 architect/frontend/backend/android 任务及 t4 的 `package-lock.json`。

## 7. 复现命令

```bash
cd /home/user/anything/codex-web-linux
# 1) 启动双通道实例（A）与第二通道（B，如未运行）
CH='[{"id":"local","name":"本机","url":"http://127.0.0.1:18215"},{"id":"alt","name":"备用节点","url":"http://127.0.0.1:18216"}]'
CODEX_WEB_CHANNELS="$CH" ./scripts/start-local-dev.sh restart
CW_LOCAL_HOME=/tmp/cw-local-codex-b CW_LOCAL_PORT=18216 \
  CW_LOCAL_LOG=/tmp/cw-local-server-b.log CW_LOCAL_PIDFILE=/tmp/cw-local-server-b.pid \
  CODEX_WEB_CHANNELS="$CH" ./scripts/start-local-dev.sh start
# 2) 移动端 E2E（auth-url 可选，需对应密码实例）
SMOKE_PASSWORD=<本地测试口令> CHROME_PATH=/usr/bin/chromium \
  node scripts/mobile-smoke-test.mjs http://127.0.0.1:18215 \
  --screenshots /tmp/cw-mobile-smoke --auth-url http://127.0.0.1:18217
# 3) 桌面端回归
CHROME_PATH=/usr/bin/chromium node scripts/smoke-test.mjs http://127.0.0.1:18215/ --screenshots /tmp/cw-local-smoke
```

截图与日志（临时目录，重启/清理后可能丢失）：`/tmp/cw-mobile-smoke/*.png`、`/tmp/cw-mobile-smoke/mobile-smoke-summary.json`、`/tmp/mobile-smoke.log`、`/tmp/cw-local-smoke/smoke.png`、`/tmp/local-smoke-final.log`、`/tmp/cw-local-server*.log`。
