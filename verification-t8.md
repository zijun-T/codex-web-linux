# t8 验证记录：浏览器目录选择器修复

- 时间：2026-12-15 02:0x CST
- 任务：让“Create project → Add a folder on this computer → This computer”的目录选择在浏览器可用，并成功创建/打开项目
- 约束：只改 `~/codex-web-linux`（src 内）；不改 `~/codex-web`、8214、系统配置

## 1. 定位过程

1. 复现：8215 浏览器 Create project → Local → Next → Add，界面无任何反应；浏览器 console 无报错。
2. 查看 8215 journal 发现真实错误：

```
Desktop action failed errorMessage="th.dialog.showOpenDialog is not a function" errorName=TypeError
```

3. 代码链路：
   - 主进程（asar `early-bootstrap-916`）`projectFolderPicker.pickProjectSources()` → `dialog.showOpenDialog(window, {properties:["openDirectory","createDirectory"],title:"Select Project Root"})`；
   - codex-web 主进程替身 `src/server/electron/index.ts` 的 `dialog` 对象只有 `showMessageBox`，没有 `showOpenDialog`；
   - renderer 侧已有可复用的目录选择器 `src/browser/workspace-root-dialog.tsx` 与目录列举 IPC `workspace-directory-entries-request`，但当前上游不再发送旧的 `electron-pick-workspace-root-option` 消息，所以原拦截逻辑从未触发。

## 2. 修复

- `src/server/electron/index.ts`：新增 `dialog.showOpenDialog(...)`：识别 `(window, options)` / `(options)` 两种签名；仅处理 `properties` 含 `openDirectory` 的请求（其它立即返回 canceled，不挂起）；通过 `bridgeState.sendToRenderer` 向目标窗口 webContents 发送 `ipc-main-event`（channel `codex-web:workspace-directory-dialog`，payload `{requestId,title,defaultPath}`）；等待 `handleWorkspaceDirectoryDialogResult`；5 分钟超时自动 canceled。
- `src/server/main.ts`：新增 renderer→main 消息 `workspace-directory-dialog-result`，校验 `filePaths` 后调用 `bridgeState.handleWorkspaceDirectoryDialogResult`。
- `src/browser/shim.ts`：新增 renderer→main 消息类型；`ipc-main-event` 收到 `codex-web:workspace-directory-dialog` 时调用 `openSelectWorkspaceRootDialog({listDirectory: requestWorkspaceDirectoryEntries, mode:"pick", initialDirectoryPath: defaultPath})`，把 `root` 转为 `{canceled,filePaths}` 回传；异常时回传 canceled 并打印。
- `src/browser/workspace-root-dialog.tsx`：`WorkspaceRootDialogOptions` 增加 `initialDirectoryPath?: string`，作为目录列表初始路径。

## 3. 构建与验证

```bash
cd ~/codex-web-linux
export PATH="$HOME/.local/node24/bin:$PATH"
./scripts/prepare            # exit 0（22/22 patch；不触碰 src）
python3 scripts/verify_patches   # 22/22 PASS
npm run build:server         # tsc + vite，exit 0
npm run build:browser        # preload.js 686,201B，exit 0
systemctl --user restart codex-web-linux.service   # MainPID 346767，active
```

浏览器端到端（操作机 Chrome）：

1. 刷新 `http://192.0.2.10:8215/` → 左侧 Projects “+” → Create project → 选 Local → Next。
2. 点 “Add a folder on this computer” 的 Add → 弹出网页版 “Select folder” 对话框，标题/路径输入框/目录列表正常，
   初始目录 `/home/user`，列出 anything、codex-web、codex-web-linux 等。
3. 点选 `codex-web-linux` → Select folder → 返回 Create project，Source folders 显示 `codex-web-linux`。
4. 填项目名 `t8-codex-web-linux` → Create project → 弹出 “Trust this folder? /home/user/codex-web-linux” → Trust folder。
5. 左侧 Projects 出现 `t8-codex-web-linux`（No chats）；点击 “Start new chat in t8-codex-web-linux” 打开该项目的新对话页
   （侧栏项目高亮、展开）。项目创建/打开成功。
6. 随后重跑 `./scripts/prepare` + 两个 build + restart 后重复步骤 2–4（项目名留空，复用同一目录），
   仍能弹出选择器、选目录并创建（因项目已存在，提示 Trust 后选中已有项目）。证明修复不依赖手工 scratch 状态。

修复后 journal 不再出现 `dialog.showOpenDialog is not a function`。

## 4. 截图（操作机本地）

- `/tmp/t8-dir-dialog.png`：网页版 Select folder 对话框（/home/user 目录列表）。
- `/tmp/t8-folder-selected.png`：选择 codex-web-linux 后回到 Create project（Source folders 已含该目录）。
- `/tmp/t8-project-created.png`：创建时 Trust this folder 提示。
- `/tmp/t8-project-created-final.png`：创建完成，Projects 出现 t8-codex-web-linux。
- `/tmp/t8-project-open-chat.png`：打开项目的新对话页。
- `/tmp/t8-final-created.png`：prepare 重建后的再次创建（Trust 提示）。

## 5. 备注 / 限制

- 共享 `~/.codex`：测试创建了项目条目 `t8-codex-web-linux` 与 `codex-web-linux`（同一目录两次创建，8214 也会看到这两个项目条目）；
  这是通过应用正常创建的用户数据，未手工改 `~/.codex`。
- `showOpenDialog` 的 `openFile` / 多选模式未桥接（目录选择器为单选）；附件选择继续走原有 `vscode://codex/pick-file` 上传路径。
- 未改 `~/codex-web`（t8 期间 0 文件修改）；8214（codex-web.service）MainPID 307425 未变、HTTP 200。
