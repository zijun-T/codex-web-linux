# t9 验证记录：bwrap 受限下的命令执行与审批链路

- 时间：2026-12-15 02:16–02:24 CST
- 目标：不改系统配置（sysctl / AppArmor）、不改 `~/codex-web` 与 8214，让 8215 浏览器中的 shell 命令可执行，并验证审批链路可用

## 1. 宿主限制与根因（证据）

宿主 sysctl：

```
kernel.unprivileged_userns_clone = 1
kernel.apparmor_restrict_unprivileged_userns = 1   # Ubuntu 24.04 AppArmor 限制非特权 userns
```

CLI 复现：

```
$ codex sandbox -- bash -c 'echo baseline-hi'
bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted

$ codex -c sandbox_mode="danger-full-access" sandbox -- bash -c 'echo dfa-hi'
dfa-hi
```

`~/.codex/config.toml`（共享，未改）：`approval_policy="on-request"`、`approvals_reviewer="auto_review"`、
`sandbox_mode="workspace-write"`、`[sandbox_workspace_write] network_access=true, writable_roots=["/home/user"]`。
codex 的 workspace-write 沙箱用 bwrap 创建工作区隔离；宿主 AppArmor 拦截非特权 userns，bwrap 配置 loopback 失败，命令直接报错、
也不会进入需要沙箱升级审批的路径。

应用 UI 的权限菜单（聊天输入框 “Change permissions”）只提供：
- “Ask for approval”（对应 agent-mode `auto` → `:workspace` + `workspace-write` 沙箱，仍会走 bwrap → 仍失败）
- “Custom (config.toml)”（当前默认，✓）
不提供 “Full access” 档位（Work 模式下隐藏），因此候选 (a) UI 切换 full access 不可行。

## 2. 所做改动（仅 8215，不改共享配置）

1. 新增 `~/codex-web-linux/scripts/codex-8215`（权限 775）：

```bash
#!/usr/bin/env bash
exec /home/user/.local/bin/codex -c 'sandbox_mode="danger-full-access"' "$@"
```

2. `~/.config/systemd/user/codex-web-linux.service`：
   `Environment=CODEX_CLI_PATH=%h/codex-web-linux/scripts/codex-8215`（原 `%h/.local/bin/codex`）。
   `systemctl --user daemon-reload && systemctl --user restart codex-web-linux.service`。

效果核对：

- 8215 codex 进程（重启后）：`codex -c sandbox_mode="danger-full-access" -c features.code_mode_host=true app-server ...`（PID 348465）。
- 8214 codex 进程：`codex -c features.code_mode_host=true app-server ...`（PID 307523，无覆盖，未变）。
- 8215 journal turn 日志：`requestSandboxPolicyType=dangerFullAccess resolvedApprovalPolicy=on-request resolvedApprovalsReviewer=auto_review`。
- `~/.codex/config.toml` 未改：sha256 `102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22`，mtime 仍 00:46。

## 3. 浏览器验证（`http://192.0.2.10:8215/`）

1. 旧线程 “Reply with exactly PONG”：发 `Run the shell command \`echo t9-browser-ok\` and show me its raw output.`
   → 2:17 回复 `Worked for 17秒`，`ChatGPT said: t9-browser-ok`（不再出现 bwrap 报错）。
   截图 `/tmp/t9-command-success.png`。
2. 新线程：`Use the shell tool to run \`echo t9-approval-ok\`. Before running it, request my approval and wait for me to approve.`
   → 浏览器出现 Question 卡（Approve / Do not run），随后 `Command completed successfully: t9-approval-ok`。
   截图 `/tmp/t9-approval-flow-result.png`。
3. 新线程：`Use the request_user_input tool to ask me: "Run the shell command echo t9-card-2?" with options "Approve" and "Deny"...`
   → 出现 Question 审批卡（`1 Approve` / `2 Deny` + `Skip` / `Send`），截图 `/tmp/t9-approval-card.png`；
   选择 Approve 并 Send 后，模型执行命令并返回 `Command output: t9-card-2`（截图 `/tmp/t9-approval-card-answered.png`，2:23）。
4. journal（02:16 之后）无 bwrap / `operation_not_permitted` 记录。

## 4. 安全含义 / 剩余限制

- 8215 下模型 shell 以 `tao` 身份无 bwrap 沙箱执行（可读写家目录、联网），与终端面板、`codex` CLI `danger-full-access` 同级。
  8215 为无鉴权 plain HTTP（LAN），建议仅在可信网络使用或前置鉴权。
- 仅 8215 的 codex 子进程受影响（经 `CODEX_CLI_PATH` 包装脚本）；8214 未改，仍使用原生 CLI（其 workspace-write 沙箱仍会受宿主限制）。
- 审批策略保持 `on-request` + `auto_review`（共享 config 未改）；full-access 下不产生沙箱升级审批（pending approval），
  浏览器中可操作的是模型的 Question/request_user_input 审批卡（Approve/Deny → 模型再执行命令）。
- 若在 8215 权限菜单切到 “Ask for approval” 等档位，会显式下发 workspace-write 沙箱策略，可能重新触发 bwrap 失败；保持默认 “Custom (config.toml)”。
- 未改 sysctl / AppArmor / `~/codex-web` / 8214；未写共享 `~/.codex/config.toml`。
