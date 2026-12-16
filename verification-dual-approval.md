# verification-dual-approval.md — 审批/提问双端派发与对话共享验证

- 日期：2026-12-16（Asia/Shanghai）
- 验证范围：`patches/app-host-mobile-dual-dispatch.patch`、`scripts/prepare_asar`、`scripts/verify_patches`，以及本地原生 Android 客户端 / `/m` 与桌面网页的并发行为
- 结论：**通过**。真实 `item/commandExecution/requestApproval` 请求同时出现在桌面网页与移动端（`/m/api`/SSE）；桌面先答与移动端先答两种顺序均由**先答的一方生效**，另一端自动关闭审批卡，命令与 turn 正常完成；对话与消息在两端一致。未触碰生产 8215/22 服务器（本次验证只在本地隔离实例进行）。

## 1. 环境

```text
构建：本地仓库，npm run build:browser/build:server 均通过；patches 校验 24/24 PASS
基线实例：http://127.0.0.1:18215（默认本地配置，approval_policy=never）
审批实例：http://127.0.0.1:18218（独立 CODEX_HOME=/tmp/cw-approval-codex，隔离端口）
可用工作区：/tmp/cw-approval-workspace
桌面渲染端：Chromium + 官网页面的 /thread/<id> 路由
移动端：/m/api + SSE（与 Android 原生客户端使用同一套接口；另已对原生 App 做构建/静态验证）
```

审批实例的测试配置（只用于本地复现，不影响生产/宿主 `~/.codex`）：

```toml
approval_policy = "on-request"
sandbox_mode = "workspace-write"

[features]
multi_agent = false
multi_agent_v2 = false
```

> 关闭多代理功能是为了避开本地 CPA 模型提供方对保留函数名
> `collaboration.wait_agent` 的 schema 校验错误（该错误与双端派发无关）。
> 生产配置仍是 `approval_policy="never"` / `approvals_reviewer="auto_review"`。

## 2. 真实审批触发方式

1. 在审批实例创建线程：`POST /m/api/threads {"cwd":"/tmp/cw-approval-workspace"}`。
2. 发送消息（要求模型在执行工作区外的命令前先请求批准）：

   ```text
   Run the shell command `touch /tmp/cw-approval-outside-file` with escalated
   permissions (outside the workspace). Before running it, ask me for approval.
   ```

3. 模型执行工具调用时，app-server 发出
   `item/commandExecution/requestApproval`；桌面网页出现 **Allow once / Deny** 审批卡，
   同时移动端 `/m/api/threads/<id>` 的 `pending` 与 SSE `approval` 事件出现同一请求。

## 3. 测试 A：桌面端先回答

| 步骤 | 实际结果 |
| --- | --- |
| 桌面端打开会话 | 页面显示 `Ask permission` 与 `Allow once`；侧栏该会话显示 `Needs approval` |
| 移动端同时观察 | `/m/api/threads/<id>` 返回 pending `{id:"0", kind:"command", command:"/bin/bash -lc 'touch /tmp/cw-approval-outside-file'"}`；SSE `ready.activeTurn` 与 `pendingApprovals` 均指向同一请求 |
| 在桌面端点击 `Allow once` | 桌面端审批卡消失；命令开始执行（页面显示 `Running command`） |
| 移动端重新读取 | `pending` 变为 `[]`；SSE 继续收到 `delta`；最终历史消息出现 `Created /tmp/cw-approval-outside-file successfully.` |
| 命令副作用 | `/tmp/cw-approval-outside-file` 已创建 |
| 服务端日志 | 无 `Desktop server request handler failed` / `Internal server request handler failed` |

结论：桌面端先答时，移动端自动收到 `serverRequest/resolved` 并撤下审批卡，没有悬空 Promise 或重复应答。

## 4. 测试 B：移动端先回答

1. 新建线程后先在桌面浏览器打开 `/thread/<id>`，再通过 `/m/api` 发送要求审批的消息。
2. 等待两端同时出现：

   ```text
   mobile pending: id="1", kind="command", reason="May I create the requested file outside the workspace ..."
   desktop UI: Allow once 按钮出现（与移动端为同一请求）
   ```

3. 通过移动端应答（与 Android 原生 App 的审批 POST 相同）：

   ```bash
   curl -s -X POST -H 'Content-Type: application/json' \
     -d '{"decision":"approve"}' \
     "http://127.0.0.1:18218/m/api/approvals/1"
   # -> 200 {"ok":true,"id":"1","decision":"approve","threadId":"..."}
   ```

| 检查 | 实际结果 |
| --- | --- |
| 移动端 pending | 变为 `[]` |
| 桌面端审批卡 | `Allow once` 按钮消失（`desktopCardAfter=false`） |
| 命令副作用 | `/tmp/cw-approval-outside-file-3` 已创建 |
| 桌面端后续显示 | 页面显示命令执行（`Running command`）与最终回复；正文包含 `cw-approval-outside-file-3` |
| 服务端日志 | 无 handler 失败/重复应答错误 |

结论：移动端先答时，桌面端审批卡自动关闭，命令与 turn 继续完成。

## 5. 对话共享（两端同时查看/继续）

- 通过 `/m/api` 发送的消息和工具执行结果会在已打开的桌面会话页面实时出现；桌面端的操作与
  状态也会通过移动端 SSE（`ready`/`delta`/`done`）反映出来。
- 同一会话同一时刻仍只允许一个进行中的 turn：任一端生成期间，另一端发送会被服务端以
  `409 turn_in_progress` 拒绝（这是 app-server 的单 turn 约束，不是客户端独占访问）。
- 两端均可读取同一会话历史；审批请求采用双端派发、先答先赢（以上测试 A/B）。

## 6. 基线回归

```text
scripts/smoke-test.mjs（桌面端，18215）              6/6 PASS
scripts/mobile-smoke-test.mjs（/m，SKIP_MODEL=1，双通道）  8 passed / 0 failed / 4 skipped
python3 scripts/verify_patches                        24 checks, 24 passed
npm run build:browser / npm run build:server          exit 0
```

## 7. 限制与注意事项

- 本次只验证了 `item/commandExecution/requestApproval` 的真实端到端；`fileChange`、`permissions`、
  `requestUserInput` 与 `mcpServer/elicitation/request` 的路由逻辑同属补丁覆盖范围（前三个已在
  `/m` handler 测试中验证过 400/404 路径，`elicitation` 保持只给桌面端），未单独触发真实请求。
- 双端审批状态表以请求 id 为键，在首次应答后保留 2 分钟再清理，用于丢弃另一端可能迟到的
  应答；若同一 app-server 进程内 2 分钟内出现相同 id 的**非竞速**请求响应，理论上存在极小概率
  被当作重复应答丢弃。
- 生产环境配置为 `approval_policy="never"`、`approvals_reviewer="auto_review"`；日常使用不会
  主动产生审批请求。需要人工审批时可切换审批策略；届时桌面网页与 Android App 将同时显示。
- 测试使用真实模型提供方，偶发受上游 schema/超时影响；一次测试中出现过
  `collaboration.wait_agent` 保留函数名错误（重试后成功，与本次补丁无关）。

## 8. 复现命令（本地隔离环境）

```bash
# 1. 独立 CODEX_HOME（复制现有测试配置并改为 on-request + workspace-write）
#    关闭 multi_agent 功能，避免本地模型提供方对保留工具名的 schema 校验错误
CODEX_HOME=/tmp/cw-approval-codex ~/.npm-global/bin/codex features list

# 2. 启动隔离实例
CW_LOCAL_HOME=/tmp/cw-approval-codex CW_LOCAL_PORT=18218 \
  scripts/start-local-dev.sh restart

# 3. 创建线程并发送要求审批的消息（用手机 App 或 curl 均可）
BASE=http://127.0.0.1:18218
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"cwd":"/tmp/cw-approval-workspace"}' "$BASE/m/api/threads"

# 4. 桌面浏览器打开 http://127.0.0.1:18218/thread/<threadId>
# 5. 发送消息触发 tool 审批，观察桌面 Allow once 与
#    GET $BASE/m/api/threads/<threadId> 的 pending 同时出现；
#    任一端应答后另一端应自动关闭。
```
