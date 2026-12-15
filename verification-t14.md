# t14 验证记录：清理测试残留并复位 8215 状态

- 时间：2026-12-15 03:57–04:07 CST
- 范围：只动 `~/.codex` 应用数据、`/tmp`、`~/codex-web-linux` 文档；**未触碰** `~/codex-web`、`codex-web.service`（8214）、`~/.codex/config.toml`
- 备份：`/tmp/t14-backup/`（`codex-global-state.json(.bak).before`、`state_5.sqlite.before`、`thread_history_1.sqlite.before`、`turn_metadata_1.sqlite.before`、`codex.db.before`、`sessions/` 下 7 个测试 rollout jsonl、`manifest-before.txt`）

## 1. 清理前状态（2026-12-15 03:57 核对）

- 服务：8215 MainPID 355133 active；8214 MainPID 307425 active（自 23:07 未重启）。
- 配置：`~/.codex/config.toml` sha256 `102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22`，mtime 03:16。
- 项目（app-server `project/list`，8 个，全为测试）：
  - `codex-web-linux` (`01a275b9…`)、`t8-codex-web-linux` (`01a275aa…`)、`t13-accept-proj` (`01a2761b…`)、`t12-probe6` (`01a27616…`)、`t12-probe5` (`01a27614…`)、`t12-probe3` (`01a27611…`)、`t12-probe2` (`01a2760c…`)、`t12-fix3` (`01a27608…`)
- 线程（app-server `thread/list`，16 个顶层用户线程 = 9 真实 + 7 测试；DB `threads` 表共 51 行含 35 个 subagent/guardian）：
  - 测试 7 个：`Reply with exactly PONG` (`01a27570…`)、`Request approval for shell command` (`01a275c8…`)、`Request shell command approval` (`01a275c9…`)、`Reply with exactly FINAL_OK` (`01a275e1…`)、`Request approval for echo command` (`01a275f7…`)、`Reply with FINAL2_OK` (`01a27619…`)、`Request approval then run echo` (`01a2761e…`)
  - 真实 9 个：`测试`、`同时启动三个子代理`、`检查本目录当前工作`、`查看本仓库本地、git、生产服务器代码之间的一致性，并了解本项目`、`Define strategy` ×2、`继续推进`、`阅读指定对话`、`阅读指定对话 (2)`
- `.codex-global-state.json`：`local-projects={}`、无 `project-order`、无测试项目/线程引用（t13 后已干净）。
- 线程侧栏缓存 `~/.codex/sqlite/codex.db` → `local_thread_catalog`：**16 行**（含 7 个已删测试线程；这是重启 8215 后 UI 仍显示旧 Recents 的原因）。
- 文件系统：`/home/user/t12-test-proj{,2,3,4,5,6}` 6 个空目录；锁 `~/.codex/vendor_imports/skills/.git/info/sparse-checkout.lock` 存在（`index.lock` 不存在）；`~/.codex/sessions/2026/12/15/` 11 个 rollout（7 个测试）；`/tmp` 下 t3/t7/t8/t9/t10/t11/t12/t13 临时文件若干。
- config 备份：`config.toml.bak-2024…` 实为 `bak-2026-12-14`、`bak-20261214-132503`、`bak-20261215-t11-restore`、`bak-20261215-t13-orig`。

## 2. 执行过程

1. 备份（见上）→ `systemctl --user stop codex-web-linux.service`（8215 inactive；8214 始终 active 307425）。
2. 独立 app-server（`codex -c features.code_mode_host=true app-server`，initialize 带 `experimentalApi:true`）逐个调用：
   - `project/delete {projectId}` × 8 → 全部 `OK`；随后 `project/list` → `{"data": [], "nextCursor": null}`。
   - `thread/delete {threadId}` × 7 → 全部 `OK`；随后 `thread/list` → `count=9`（仅真实线程）。
3. DB 核对（`state_5.sqlite`）：`projects=0`、`project_roots=0`、`threads=44`（51→44，仅删 7 测试）、`source='vscode'`=9、7 个测试线程 id 均 0 行、`thread_read_receipts` 16→9；rollout 文件仅剩 4 个真实/子线程文件（7 个测试 jsonl 由 app-server 自动删除）。
4. `.codex-global-state.json` 核验：`local-projects={}`、`project-order` 无、无测试项目/线程/名称引用（未编辑该文件）。
5. 线程目录缓存：停服后备份 `~/.codex/sqlite/codex.db` → 事务删除 `local_thread_catalog` 中 7 个测试线程行（16→9），并 `UPDATE local_thread_catalog_sync_state SET last_full_reconciled_at=NULL WHERE host_id='local'` 触发重扫；提交后核对 9 行仅真实线程。
6. 文件清理：`rmdir` 6 个 `/home/user/t12-test-proj*` 空目录；`rm -f` sparse-checkout.lock（index.lock 已不存在）；`/tmp` 删除 t3/t7/t8/t9/t10/t11/t12/t13 相关文件与目录、`probe_appserver*.py`、`prepare.new`、`codex-8215-wrapper`、`webview-terminal-browser.patch`、`codex-web-linux.service.bak-t9`；保留 `/tmp/t14-backup`、`/tmp/chatgpt.deb`、`/tmp/linuxprobe`。
7. `systemctl --user start codex-web-linux.service` → MainPID **357755**（NRestarts 0），8215 HTTP 200；8214 MainPID 307425、HTTP 200。
8. 浏览器验证（pilot，`http://192.0.2.10:8215/`）：刷新后 URL 自动回到 `/`；侧栏 `Projects → No projects`，`Recents` 仅 9 个真实线程（无 PONG/FINAL_OK/FINAL2_OK/t9/t11/t13 条目），模型选择器显示 `GPT 6.3 Astra / Medium`。
9. 独立 app-server 复核（04:06）：`project/list count: 0 []`；`thread/list count: 9`（全部为真实线程）。
10. 最终隔离核对：`~/.codex/config.toml` sha256 `102082b3…`；`~/codex-web` 04:00 后修改 0；项目 non-tao 0。

## 3. 清理前后对比

| 项 | 清理前 | 清理后 |
|---|---|---|
| app-server 项目 | 8（全测试） | **0** |
| 顶层用户线程 | 16（9 真实 + 7 测试） | **9 真实** |
| DB `threads` 行 | 51（含 35 子线程） | 44（35 子线程随真实线程保留） |
| `local_thread_catalog` 行 | 16 | 9 |
| `state_5.sqlite` 项目表 | projects 8 / roots 8 | 0 / 0（idempotency_keys 8 墓碑保留） |
| 测试 rollout jsonl | 7 | 0（4 个真实文件保留） |
| `t12-test-proj*` 目录 | 6 | 0 |
| 锁文件 | sparse-checkout.lock | 0 |
| `/tmp` t3/t7–t13 残留 | 约 50+ 项 | 0（仅 `/tmp/t14-backup` 备份） |
| 8215 MainPID | 355133（清理前）→ 357294 → **357755**（最终） | active，HTTP 200 |
| 8214 MainPID | 307425 | **307425（未变）**，HTTP 200 |

## 4. 保留项与说明

- 9 个真实线程及其 35 个 subagent/guardian 线程、`state_5.sqlite` 真实会话数据保留。
- `~/.codex/config.toml` 未改（sha256 `102082b3…`，mtime 03:16）；config 备份全部保留（含任务要求保留的 `config.toml.bak-20261215-t13-orig`；另有 `bak-20261215-t11-restore`、`bak-2026-12-14`、`bak-20261214-132503` 未删）。
- `/tmp/t14-backup/`：清理前快照（含测试数据副本），供回滚/核对；确认无误后可删。
- `/tmp/chatgpt.deb`、`/tmp/linuxprobe/`：按 §12 继续暂留（非本次测试残留）。
- 7 个测试线程的 cwd 目录（`/home/user/Documents/Codex/2026-12-15/{reply-with-exactly-pong,reply-with-exactly-final-ok,reply-with-exactly-final2-ok,use-the-request-user-input-tool,use-the-request-user-input-tool-2,use-the-request-user-input-tool-3,use-the-shell-tool-to-run}/`）按任务约束 b 未删（仅允许删 `t12-test-proj*`），均为空/仅 outputs。
- `local_thread_catalog` 的 7 行由清理脚本直接删除（SQLite 事务，备份 `codex.db.before`）；原因：通过独立 app-server `thread/delete` 删除后 8215 主进程的 catalog 缓存不会收到通知，UI Recents 仍显示旧条目（重启后实测仍显示 16 项），故按“安全编辑应用状态”处理。
- `~/.codex/logs_2.sqlite`、`thread_history_1.sqlite`、`turn_metadata_1.sqlite` 中仍有历史日志/历史记录（未手动清理，属日志/历史归档；`state_5.sqlite` 的会话索引已清理）。
- 预期残留：首次新开 8215 页面时，若浏览器仍停在已删线程 URL，会先出现一次 `Failed to resume conversation ... no rollout found` 日志并自动跳回 `/`（观察到一次，属正常）。

## 5. 最终状态（2026-12-15 04:07 CST）

- 8215 `codex-web-linux.service`：active/running，MainPID **357755**，NRestarts 0，HTTP 200（13,060 B）。
- 8214 `codex-web.service`：active/running，MainPID **307425**（自 23:07 未重启），NRestarts 0，HTTP 200（12,845 B）。
- 8215 侧栏：Projects `No projects`；Recents 9 个真实会话；模型 `GPT 6.3 Astra / Medium`（截图见本地 `/home/service4tao/anything/t14-cleaned-home.png`）。
- `~/.codex/config.toml` sha256 `102082b3f132cabf54d483175a351f9f85fed56004e8bdab246cc1453754be22`。
- `~/codex-web` 04:00 后修改文件 0；`~/codex-web-linux` 非 tao 属主 0。
