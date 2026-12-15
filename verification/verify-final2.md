# t13 最终第二轮验收报告 — ~/codex-web-linux (:8215)

- 验证时间：2026-12-15 03:47 – 04:05（Asia/Shanghai）
- 验证者：verifier（独立于实现者）
- 方法：headless Chromium 152 + CDP **真实鼠标/键盘事件**（Input.dispatchMouseEvent / dispatchKeyEvent / insertText）+ `Runtime.exceptionThrown`/console 采集 + 截图；脚本 `codex-web-linux-verify/cdp.mjs` 与 `g1..g11.json`（操作机）
- 视口 1440×960；截图 `~/codex-web-linux/verification/shots-final2/`（17 张）
- 8214 基线：`codex-web.service` MainPID **307425**，NRestarts **0**，ActiveEnterTimestamp 2026-12-14 23:07:42（全程未变）
- 8215：`codex-web-linux.service` active，MainPID **355133**（since 2026-12-15 03:43:20，t12 修复后由实现方重启；本轮**未再重启**），NRestarts 0

## 1. 逐项结果

| # | 检查项 | 结果 | 关键证据 |
|---|--------|------|----------|
| 1 | 隔离：8214 MainPID 307425、NRestarts=0、HTTP 200；~/codex-web 无本团队写入 | **通过** | 03:47 与 04:0x 两次快照：8214 MainPID=307425 / NRestarts=0 / active since 23:07:42；8214 与 8215 本机 200；`find ~/codex-web -newermt "2026-12-15 03:47" -type f` = 0（本轮无任何写入；历史 00:37 外部改动已在 t5 记录）。 |
| 2 | 8215 active、HTTP 200、日志无致命错误、app-server 0.177.4、CDP exceptionThrown=0、crypto.randomUUID=function | **通过** | active since 03:43:20 MainPID=355133 NRestarts=0；HTTP 200（本机；LAN 同端口监听 0.0.0.0）；journal：`Current reported app-server version: currentVersion=0.177.4` + `Codex CLI initialized`（03:43:23）；journal 无 uncaught/unhandled/ENOENT/Cannot find module/randomUUID，无 bwrap；**11 次 CDP 会话累计 `Runtime.exceptionThrown`=0**，console 仅 Statsig 外网失败与 react-router warning（均与 8214 同源）；`typeof crypto.randomUUID === "function"`、`isSecureContext === false`。 |
| 3 | 首屏/侧栏/Recents 历史 | **通过** | `01-home.png`：侧栏 Projects（t13-accept-proj、t12-probe6/5/3/2、t12-fix3）+ Recents；点击 Recents 历史会话正文可渲染（g1 中从首页点击后进入线程 01a27619…）。 |
| 4 | 新建会话 + 发消息收到回复 | **通过** | 新线程 `01a27619-16b3-7162-bcdd-fb38ad5623d0`；发送 `Reply with exactly FINAL2_OK` → 同分钟 `FINAL2_OK`（`02-new-chat-reply.png`）。 |
| 5 | 模型/强度切换后刷新保持（并恢复 config.toml） | **通过（已恢复原值）** | 线程内 chip 初始 `GPT 6.3 Astra Medium`；打开模型菜单（`03-model-menu.png`）→ 选 GPT 6.2 Sol → `GPT 6.2 Sol Medium`；再开菜单（"GPT 6.2 Sol Standard, 2 of 4"）→ ArrowRight → `GPT 6.2 Sol High`（`04-model-effort-switched.png`）；`Page.reload` 后仍 `GPT 6.2 Sol High` 且 `FINAL2_OK` 仍在（`05-reload-keeps-model.png`）。副作用与恢复：切换经 app-server `config/batchWrite` 于 03:48:38 写共享 `~/.codex/config.toml`（sha256 `9e14a414…`，model=gpt-6.2-sol / effort=medium）；测试后已用本轮先备份的原值副本 `~/.codex/config.toml.bak-20261215-t13-orig` 恢复，**最终 sha256 `102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22`、mtime 2026-12-15 03:16:36、model="gpt-6.3-astra"、model_reasoning_effort="medium"**（见第 9 项）。注：任务给出的 `config.toml.bak-20261215-t11-restore` 的 sha256 实为 `6b9aca48…`（t11 被改写后的版本），不是原值；本轮另行以 `cp -p` 备份原值后再测试。 |
| 6 | 终端面板（Show tabs→New tab→Terminal）打开并执行命令有输出 | **通过** | Show tabs → New tab 面板（Terminal tile）→ 点 Terminal → xterm 挂载，提示符 `user@codex-host:~/Documents/Codex/2026-12-15/reply-with-exactly-final2-ok$`（`06-terminal-open.png`）；输入 `echo t13-term-ok` 回车 → 输出 `t13-term-ok`（`07-terminal-output.png`）。8215 主进程 maps 加载 `scratch/asar/node_modules/node-pty/build/Release/pty.node`（ELF x86-64，sha256 `e78b43cf…`，与 deb unpacked 一致）。 |
| 7 | Create project 全流程成功并出现 Trust/可打开项目对话页；Cancel 不挂起 | **通过** | 全流程：侧栏 `+` → Create project → Local → Next → "Add a folder on this computer" → This computer → Add → 网页 **Select folder**（`/home/user` 列表）→ 选 `codex-web-linux` → Select folder → Source folders 显示 `This computer / codex-web-linux`（`08-create-project-ready.png`）→ 填名 `t13-accept-proj` → Create project → 弹出 **"Trust this folder? /home/user/codex-web-linux"**（`09-trust-prompt.png`）→ 点 **Trust folder** → 对话框关闭，侧栏 Projects 出现 **t13-accept-proj**（`10-project-created.png`）→ 点 "Start new chat in t13-accept-proj" → 进入项目新对话页（标题 Codex，composer 显示项目 `t13-accept-proj`，`11-project-chat-page.png`）。Cancel：Select folder 的 Cancel 点击后选择器 DOM 清空（root children=0，Create project 对话框保留）；Create project 对话框 Cancel 关闭后 `dialogs=0`、composer 正常（`12-picker-cancel.png`、`13-dialog-cancel.png`）——均不挂起。 |
| 8 | 命令执行成功输出；Question 审批卡可 Approve 后继续执行 | **通过** | full-access：发送 `Run the shell command \`echo t13-cmd-ok\` and show me its raw output.` → `Worked for 14秒 / ChatGPT said: t13-cmd-ok`（`14-command-success.png`）。Question 卡：request_user_input 提示 → 卡出现 `1 Approve / 2 Deny / Skip / Send`（线程 01a2761e-869b-7082-85d7-1f1d0e3d3071，`15-question-card.png`）；点 `1 Approve` → 记录 `You said: Run the shell command echo t13-approve-ok? / Approve`（`16-question-approved.png`）→ `Worked for 17秒 / ChatGPT command output: t13-approve-ok`（`17-question-result.png`）。 |
| 9 | config.toml 最终 sha256 与 mtime；sysctl/AppArmor 未改 | **通过（恢复后）** | 最终：`~/.codex/config.toml` **sha256 102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22**、size 1625、**mtime 2026-12-15 03:16:36.410316338 +0800**（与测试前一致，`cp -p` 还原）；`model = "gpt-6.3-astra"`、`model_reasoning_effort = "medium"`。sysctl：`kernel.apparmor_restrict_unprivileged_userns = 1`、`kernel.unprivileged_userns_clone = 1`（同 t9/t11）；`/etc/sysctl.conf` mtime 2024-03-24 未变；`/etc/apparmor.d` 目录 mtime 2026-12-11 15:09 未变。 |
| 10 | 记录共享 ~/.codex 写锁冲突风险 + 8215 无鉴权 + full-access 安全提示 | **已记录** | (a) 两 unit 均 `HOME=/home/user`、`/proc/<pid>/environ` 无 `CODEX_HOME`；共用 `~/.codex/state_5.sqlite(-wal)`（03:45 同时写入）与 `config.toml`。线程写锁：t5 已证 8215 打开线程后 8214 恢复报 `already has an active writer`（UI "This is open in another app"），需重启 8215 释放；本轮 journal `already has an active writer`=0（未同时打开同一线程）。(b) 8215 监听 `0.0.0.0:8215`，纯 HTTP、无鉴权、无 TLS；且 8215 的 codex 以 `sandbox_mode="danger-full-access"` 运行（模型 shell 与终端均以 tao 身份无 bwrap 沙箱执行，可读写家目录、联网）——仅建议在可信 LAN 使用或前置反向代理鉴权/TLS。(c) 恢复 config.toml 后，8215 app-server 进程内仍缓存 `GPT 6.2 Sol / High`，若后续再从 8215 UI 触发任何 config 写（如再次切换模型/信任新项目）会重新把 model/effort 写回共享 config.toml；如需彻底复位应重启 8215（本轮按只读验证未重启）。 |
| 11 | 8215 codex 子进程带 `-c sandbox_mode="danger-full-access"`、8214 无覆盖 | **通过** | 8215：PID 355237（父 355212，app-server-host）命令行 `…/codex -c sandbox_mode="danger-full-access" -c features.code_mode_host=true app-server --analytics-default-enabled -c plugins…`；8214：PID 307523 命令行 `…/codex -c features.code_mode_host=true app-server --analytics-default-enabled -c plugins…`（无覆盖）；两者二进制同一路径 `~/.local/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex`（`readlink -f ~/.local/bin/codex` → `…/@openai/codex/bin/codex.js`）；unit 差异：8215 `CODEX_CLI_PATH=%h/codex-web-linux/scripts/codex-8215`（wrapper `exec codex -c 'sandbox_mode="danger-full-access"' "$@"`），8214 `CODEX_CLI_PATH=%h/.local/bin/codex`。 |

## 2. 备注 / 非阻断观察

1. `~/.codex/vendor_imports/skills/.git/` 下存在遗留锁文件（00:32 的 `index.lock`，03:43 启动时又报 `info/sparse-checkout.lock: File exists`），导致 03:43:22 `recommended-skills` 加载失败一次（推荐 skills 未刷新，非核心功能）。
2. 03:43:26 启动时一条 `Desktop action failed: Cannot read properties of undefined (reading 'x')`（与 t5/t11 相同的窗口上下文初始化噪声），非致命。
3. 日志中若干 `ResizeObserver loop completed with undelivered notifications`（desktop-notifications global-error），非致命。
4. 本轮 `MessagePort message error` / `prewarmed` 为 0（脚本以整页导航为主，连接关闭干净）。
5. 测试数据遗留：线程 01a27619-…（FINAL2_OK）、01a2761e-…（批准流），项目 `t13-accept-proj`（/home/user/codex-web-linux），均写入共享 ~/.codex；本轮另外创建 `~/.codex/config.toml.bak-20261215-t13-orig`（原值备份）。

## 3. 结论

- 清单 11 项**全部通过**（其中第 5 项曾临时写 config.toml，已按原值还原并核对 sha256=102082b3…；第 10 项按要求仅记录风险）。
- 8214 全程未重启、未触碰（MainPID 307425、NRestarts 0、HTTP 200）；8215 本轮未重启、未改服务配置。
- 未发现新的阻断性问题。

## 4. 复现命令摘要

```bash
# 隔离 / 健康
systemctl --user show codex-web.service -p MainPID -p NRestarts -p ActiveState -p ActiveEnterTimestamp
systemctl --user show codex-web-linux.service -p MainPID -p NRestarts -p ActiveState
curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8214/ ; ...:8215/
find ~/codex-web -newermt "2026-12-15 03:47" -type f | wc -l          # 0
# config（测试前备份 → 测试 → 还原）
cp -p ~/.codex/config.toml ~/.codex/config.toml.bak-20261215-t13-orig
#   ... UI 模型/强度切换（写 config）...
cp -p ~/.codex/config.toml.bak-20261215-t13-orig ~/.codex/config.toml
sha256sum ~/.codex/config.toml        # 102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22
sysctl kernel.apparmor_restrict_unprivileged_userns kernel.unprivileged_userns_clone
ps -eo pid,ppid,args | grep -E 'bin/codex .*app-server'
grep -H CODEX_CLI_PATH ~/.config/systemd/user/codex-web*.service
# 浏览器（真实输入）
node cdp.mjs g1.json   # 首页 + 新建会话 + FINAL2_OK
node cdp.mjs g3.json   # 模型切换 + 强度 ArrowRight + reload
node cdp.mjs g4.json   # 终端 Terminal + echo t13-term-ok
node cdp.mjs g6.json   # Create project → Trust folder → 项目出现 → 项目对话页
node cdp.mjs g9.json   # Select folder / Create project Cancel
node cdp.mjs g10.json  # full-access 命令 echo t13-cmd-ok
node cdp.mjs g11.json  # Question 卡 Approve → echo t13-approve-ok
```

## 5. 截图索引（~/codex-web-linux/verification/shots-final2/）

01-home · 02-new-chat-reply · 03-model-menu · 04-model-effort-switched · 05-reload-keeps-model · 06-terminal-open · 07-terminal-output · 08-create-project-ready · 09-trust-prompt · 10-project-created · 11-project-chat-page · 12-picker-cancel · 13-dialog-cancel · 14-command-success · 15-question-card · 16-question-approved · 17-question-result
