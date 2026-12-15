# t11 最终全功能回归验证报告 — ~/codex-web-linux (:8215)

- 验证时间：2026-12-15 02:45 – 03:20（Asia/Shanghai）
- 验证者：verifier（独立于实现者）
- 方法：headless Chromium 152 + CDP **真实鼠标/键盘事件**（Input.dispatchMouseEvent / dispatchKeyEvent / insertText）+ 控制台与页面异常采集 + 截图；脚本见操作机 `codex-web-linux-verify/cdp.mjs` 与 `f1..f40.json`
- 视口：1440×960；截图存 `~/codex-web-linux/verification/shots-final/`（本机同批在 `codex-web-linux-verify/shots-final/`）
- 8214 基线：`codex-web.service` MainPID **307425**，NRestarts **0**，ActiveEnterTimestamp 2026-12-14 23:07:42（全程未变）

## 1. 逐项结果

| # | 检查项 | 结果 | 关键证据 |
|---|--------|------|----------|
| 1 | 隔离：8214 未被重启、HTTP 200；~/codex-web 无本团队写入 | **通过** | 8214 MainPID=307425 / NRestarts=0 / active since 23:07:42（02:45 与 03:14 两次快照一致）；8214 与 8215 本机/LAN 均 200；`find ~/codex-web -newermt "2026-12-15 02:45" -type f` = 0；`git -C ~/codex-web status --porcelain` 跟踪文件 0 修改（39 个未跟踪编译产物为既存）。注：00:37 曾有本团队之外的进程改动 ~/codex-web/scratch/asar/webview/{index.html,modern-api-shim.js}（t5 已记录），发生在 t11 之前、与 t11 无关。 |
| 2 | 8215 服务 active、HTTP 200、日志无致命错误、app-server 0.177.4、控制台无 randomUUID 类异常 | **通过** | `codex-web-linux.service` active since 02:16:56，MainPID=348362，NRestarts=0；HTTP 200（本机+LAN）；journal：`Current reported app-server version: currentVersion=0.177.4`、`Codex CLI initialized`；journal 无 uncaught/unhandled/fatal/ENOENT/Cannot find module；控制台 `Runtime.exceptionThrown`=0，仅 Statsig 外网失败（ab.chatgpt.com / chatgpt.com 不可达）与 react-router warning；`typeof crypto.randomUUID === "function"` 且 `window.isSecureContext === false`（http 明文下 polyfill 生效）。 |
| 3 | 页面真实渲染：首屏、侧栏、Recents 历史加载 | **通过** | 1440×960 截图 `01-home.png`：侧栏（Projects: codex-web-linux、t8-codex-web-linux；Recents 13 条）+ composer + 模型 chip；点击 Recents "Reply with exactly PONG" → 历史会话正文渲染（`02-recent-thread-history.png`）。 |
| 4 | 新建会话 + 发消息收到回复 | **通过** | 新建线程 `01a275e1-81b5-75d0-b38d-08553f01af6a`（标题 "Reply with exactly FINAL_OK"）；发送 `Reply with exactly FINAL_OK` → 同分钟 assistant 回复 `FINAL_OK`（`03-new-chat-composed.png`、`04-send-reply.png`）。 |
| 5 | 模型切换与推理强度切换，刷新后保持 | **通过** | 模型菜单可见（GPT 6.3 Astra / GPT 6.2 Sol / 6 Luna / DeepSeek V4.1 Flash 1017；菜单含 power 档位说明）；GPT 6.3 Astra Extra High → **GPT 6.2 Sol** Extra High（model 切换后档位映射为 4 of 4）→ ArrowLeft → **High**（"Extended, 3 of 4"）；Page.reload 后 chip 仍为 **GPT 6.2 Sol High**（`05-model-menu.png`、`05-model-effort-switched.png`、`06-reload-keeps-model.png`）。**注意：切换经 app-server `config/batchWrite` 写入了共享 ~/.codex/config.toml，见第 9 项。** |
| 6 | 终端面板（Show tabs → New tab → Terminal）打开并执行命令有输出 | **通过** | Show tabs → "New tab" 面板（Open / Terminal）→ 点 Terminal → xterm 挂载，提示符 `user@codex-host:~/Documents/Codex/2026-12-15/reply-with-exactly-final-ok$`；键入 `echo t11-terminal-ok` 回车 → 输出 `t11-terminal-ok`（`07-show-tabs-panel.png`、`08-terminal-open.png`、`09-terminal-output.png`）。8215 主进程 348362 的 `/proc/<pid>/maps` 加载 `…/scratch/asar/node_modules/node-pty/build/Release/pty.node`（4 处映射）；该文件 ELF 64-bit x86-64、49,144B、sha256 `e78b43cf…`（与 deb app.asar.unpacked 一致）。 |
| 7 | 目录选择器（Create project → Local → Next → Add → 网页选择目录 → Trust）能选目录并出现项目；Cancel 不挂起 | **部分失败（选目录通过；创建项目/Trust 未通过）** | 通过部分：Create project 对话框 → 选 Local → Next → 步骤2（Name / Source folders）；"Add a folder on this computer → This computer → Add" 弹出网页版 **Select folder** 对话框（路径输入框 `/home/user`，列表 anything / codex-web / codex-web-linux / codex-webui / deepseek-harness …）；点选 `codex-web-linux` → Select folder → 回到 Create project，Source folders 显示 `This computer / codex-web-linux`（`10-create-project-dialog.png`、`11-create-project-step2.png`、`12-select-folder-dialog.png`、`13-select-folder-selected.png`、`14-folder-added.png`）。失败部分：填项目名后点击 **Create project 无任何反应**——真实鼠标中心点击（按钮 rect 中心）、JS `.click()`、输入框 Enter 三种方式都试过：对话框保持打开、无 toast/alert 文案、无 console 报错、无 journal 错误、无新网络请求、无新窗口、无双页 target；换源目录（codex-web-linux / codex-webui / 选到 `tao`）与换名称（t11-final-proj / t11-proj-c / t11-final-project）结果相同；侧栏 Projects 与刷新后均无新项目，**"Trust this folder?" 提示从未出现**；仅一次真实点击后对话框关闭但同样未产生项目。与实现方 t8 记录（02:04 成功创建 t8-codex-web-linux）不一致，构建产物 02:00 之后未变（仅 sentry queue 变动），疑为本轮状态/冲突检测静默失败，需实现方复核。Cancel：Select folder 的 Cancel/Close 与 Create project 的 Cancel 均可关闭且页面不挂起（`17-picker-cancel.png`、`18-dialog-cancel.png`）。另外，Select folder 路径输入框改为 `/tmp` 回车后列表未变化（仍为 /home/user），选择结果变成 `tao`——路径输入提交未生效（`20-picker-path.png`）。 |
| 8 | 命令执行（full-access）成功输出；审批/Question 卡片出现并可 Approve 后继续执行 | **通过** | 命令：发送 `Run the shell command \`echo t11-cmd-ok\` and show me its raw output.` → `Worked for 21秒 / ChatGPT said: t11-cmd-ok`（`23-command-success.png`）。Question 卡：发送 request_user_input 指令 → 出现 Approve/Deny 卡片（`Question | Run the shell command echo t11-approve-ok? | 1 Approve / 2 Deny / Skip / Send`，`24-question-card.png`；重开线程后以 "Answer question" 按钮折叠，点击可展开）；点 `1 Approve` → 自动提交（`You said: … Approve`，assistant：`You chose Approve, so I'm running the command now.`，`25-question-approved.png`）→ `Worked for 2m 57s / Command output: t11-approve-ok`（`26-question-result.png`）。 |
| 9 | 确认 ~/.codex/config.toml 未被改、sysctl 未被改 | **sysctl 通过；config.toml 失败（被本次验证的 UI 模型切换改写）** | sysctl：`kernel.apparmor_restrict_unprivileged_userns = 1`、`kernel.unprivileged_userns_clone = 1`，与 t9 记录一致；/etc/sysctl.conf（2024-03-24）与 /etc/sysctl.d/*（2024）mtime 未变。config.toml：当前 mtime **2026-12-15 02:49:57**、size 1622、sha256 **6b9aca48731981d35eb7b425215c5793543794394e9d6d9a119b69afb83794d7**；t9 记录 02:24 时 sha256 为 102082b3… → **已变更**。journal 显示 02:49:57 一次 `config/batchWrite`，来源正是本验证第 5 项在 8215 UI 的模型/强度切换；结果：`model_reasoning_effort = "xhigh"`（第2行）、`model = "gpt-6.2-sol"`（第15行）被改写。其余关键项未变且与 t9 描述一致：`approval_policy="on-request"`、`approvals_reviewer="auto_review"`、`sandbox_mode="workspace-write"`、`[sandbox_workspace_write] network_access=true, writable_roots=["/home/user"]`。验证前未留副本，按只读约束**未回滚**；建议 captain 决定恢复方式（按 t9 记录调整这两行或从备份还原）。 |
| 10 | 记录共享 ~/.codex 写锁冲突与当前处置（未做 CODEX_HOME 隔离） | **已记录（风险项，未修复）** | 两 unit 均 `HOME=/home/user`，`/proc/<pid>/environ` 中 **CODEX_HOME 均未设置**（8214 PID 307425、8215 PID 348362）；共用 ~/.codex/state_5.sqlite、logs_2.sqlite（mtime 03:14 同时写入）、config.toml。已知冲突（t5，01:00）：8215 打开线程 01a27324-… 后，8214 恢复报 `thread 01a27324-403f-7891-9392-bc8aa56ef7f8 already has an active writer`，UI 显示 "This is open in another app / Close it there to continue here"，重启 8215（仅新服务）后释放、8214 恢复正常。当前处置：**未做 CODEX_HOME 隔离**。t11 期间未在两实例同时打开同一线程，未复现该冲突。 |
| 11 | 8215 的 CODEX_CLI_PATH 包装脚本 vs 8214 原生 codex 子进程差异（隔离证明） | **通过** | unit：8214 `CODEX_CLI_PATH=%h/.local/bin/codex`；8215 `CODEX_CLI_PATH=%h/codex-web-linux/scripts/codex-8215`。wrapper 内容：`exec /home/user/.local/bin/codex -c 'sandbox_mode="danger-full-access"' "$@"`。进程：8215 codex PID 348465 实际命令行 `…/codex -c sandbox_mode="danger-full-access" -c features.code_mode_host=true app-server …`；8214 codex PID 307523 `…/codex -c features.code_mode_host=true app-server …`（无覆盖）。两者最终二进制同一路径 `~/.local/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex`（`readlink -f ~/.local/bin/codex` → `…/@openai/codex/bin/codex.js`）。8214 保持 workspace-write（受宿主 bwrap 限制），仅 8215 走 full-access。 |

## 2. 失败项与风险

1. **[高] ~/.codex/config.toml 被改写**（02:49:57，model / model_reasoning_effort）。原因：共享 ~/.codex 下，8215 UI 切换模型/推理强度会经 app-server `config/batchWrite` 写共享默认，影响 8214 新建会话默认模型。与第 9 项验收冲突；未回滚。
2. **[中] Create project 提交无反应/不产生项目，Trust 提示未出现**——与 t8 记录不一致，需实现方复核；目录选择器本身可用。
3. **[中] 共享 ~/.codex 线程写锁**（active writer）未解决；两实例同时打开同一线程时后者只读并需重启 8215 释放。
4. **[低] 陈旧 git 锁**：`~/.codex/vendor_imports/skills/.git/index.lock`（00:32 遗留，0 字节）导致 02:16 重启时 `recommended-skills` `git reset failed`（skills 推荐未刷新，不影响核心功能）。
5. **[低] Select folder 对话框路径输入框回车不生效**（列表不变，选择结果变成 `tao`）。
6. **[低] 日志噪声**：断连浏览器时 `[window-manager] Failed to notify app view … MessagePort message error`（34 次）与 `Failed to clear prewarmed threads (Timed out)`（34 次）；`Desktop action failed … reading 'x'` 一条（02:17，窗口上下文初始化，t5 时也出现过），均非致命。

## 3. 8215 日志错误分类统计（since 02:16:56）

| 模式 | 次数 | 判定 |
|---|---|---|
| bwrap / operation_not_permitted | 0 | 已解决（full-access wrapper 生效） |
| Desktop action failed | 1 | 非致命（'x' undefined，窗口初始化） |
| MessagePort message error | 34 | 浏览器 CDP 断开时通知失败（噪声） |
| prewarmed threads 超时 | 34 | 噪声 |
| StatsigTransportError（journal） | 0 | 浏览器侧外网失败（console，非致命） |
| recommended-skills git reset failed | 1 | 陈旧 index.lock（低） |

## 4. 复现摘要（命令）

```bash
# 隔离
systemctl --user show codex-web.service -p MainPID -p NRestarts -p ActiveState -p ActiveEnterTimestamp
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8214/ ; ...:8215/
find ~/codex-web -newermt "2026-12-15 02:45" -type f | wc -l   # 0
git -C ~/codex-web status --porcelain | grep -v '^??'          # 无输出

# config / sysctl / wrapper
stat -c '%y %s' ~/.codex/config.toml ; sha256sum ~/.codex/config.toml
sysctl kernel.apparmor_restrict_unprivileged_userns kernel.unprivileged_userns_clone
ps -eo pid,args | grep 'codex .*app-server'
grep -H CODEX_CLI_PATH ~/.config/systemd/user/codex-web*.service
grep -c pty.node /proc/$(systemctl --user show codex-web-linux.service -p MainPID --value)/maps   # 4

# 浏览器（真实输入）
node cdp.mjs f2.json   # 历史/新建/发送
node cdp.mjs f5.json   # 模型切换 + 刷新（写 config/batchWrite）
node cdp.mjs f6.json   # 推理强度 + 刷新
node cdp.mjs f9.json   # 终端打开 + echo t11-terminal-ok
node cdp.mjs f18.json  # 目录选择器选目录（Add 文件夹）
node cdp.mjs f33.json  # Create project 提交（无反应）
node cdp.mjs f35.json  # full-access 命令输出 t11-cmd-ok
node cdp.mjs f39.json  # Question 卡 Approve → 命令执行
node cdp.mjs f40.json  # 审批后结果 t11-approve-ok
```

## 5. 截图索引（~/codex-web-linux/verification/shots-final/）

- 01-home.png — 8215 首屏/侧栏/Projects/Recents
- 02-recent-thread-history.png — Recents 历史会话加载
- 03-new-chat-composed.png、04-send-reply.png — 新建会话 + FINAL_OK 回复
- 05-model-menu.png、05-model-effort-switched.png、06-reload-keeps-model.png — 模型/强度切换与刷新保持
- 07-show-tabs-panel.png、08-terminal-open.png、09-terminal-output.png — 终端面板与命令输出
- 10-create-project-dialog.png、10-create-project-local-selected.png、11-create-project-step2.png — Create project 流程
- 12-select-folder-dialog.png、13-select-folder-selected.png、14-folder-added.png、15-project-named.png — 目录选择器
- 16-after-create-click.png、19-home-after-create.png、21-created-project.png、22-create-result.png — Create project 提交后（对话框仍在 / 无新项目）
- 17-picker-cancel.png、18-dialog-cancel.png — Cancel 不挂起
- 20-picker-path.png — 路径输入框
- 23-command-success.png — full-access 命令输出
- 24-question-card.png、25-question-approved.png、26-question-result.png — Question 卡 → Approve → 命令输出
