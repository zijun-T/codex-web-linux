# codex-web-linux 侦察报告：官方 Linux .deb vs 现有 macOS 基线

- 生成时间：2026-12-14 23:5x CST
- 执行者：analyst（只读侦察）
- 远端主机：codex-host (192.0.2.10)，用户 tao
- 约束遵守：未修改 `~/codex-web`，未重启/改动 8214 服务；所有解包与实验产物都在 `/tmp` 下
- 唯一写入：本文件 `~/codex-web-linux/recon.md`

---

## 0. 结论摘要（TL;DR）

1. **16 个 patch 目标全部可在 Linux 构建中定位**。按“精确文件名”统计，真正缺名的只有 **5 个**（2 个 `early-bootstrap-*` + 3 个 `webview/assets/async/*.js`），不是 12 个。任务描述里的“12 个缺失”是**只解了 app.asar 或未解 webview.asar 时的假象**：10 个 async 目标中有 7 个在 Linux `webview.asar` 里**文件名字节完全相同、sha256 也完全相同**，只有 3 个因内容变化换了 hash。详见 §5。
2. **重定位方法可行且已验证**：用“chunk id 前缀 + 内容锚点”定位，先用仓库自带 prettier 格式化候选文件（patch 都是对 prettier 后的源码生成的），再按顺序 `patch --dry-run`。把 5 个改名路径写回 patch 后，**20/20 个 patch 全部按 prepare_asar 的顺序成功应用，0 失败**；其中 2 个 hunk 为 fuzz 1，已人工核对语义正确。详见 §5.4。
3. **webview/index.html 与 macOS 版高度一致**：原始文件仅 2 行不同，都是构建 hash 引用（448563 与 348410 两个入口 chunk 的 hash）；CSP、title、viewport、启动动画样式、脚本列表全部一致。5 个 index.html patch 可直接复用。详见 §6。
4. **node-pty 在 Linux 包中的路径**：`resources/app.asar.unpacked/node_modules/node-pty/build/Release/pty.node`（解包后对应 `scratch/asar/node_modules/node-pty/build/Release/pty.node`），版本 1.1.0，ELF x86-64；**Linux 包没有 macOS 的 `spawn-helper`**，属正常现象。详见 §7。
5. **发现一个 patch 集之外、但移植必须带走的手工改动**：现有 macOS 工作树 `scratch/asar/webview/index.html` 顶部有 24 行 `crypto.randomUUID` polyfill（用于 plain-HTTP LAN 非安全上下文），它**不在任何 patch 里**，raw macOS asar 里也没有。全量比对证明它是 16 个目标文件里唯一的 patch 外手工改动。8215 通过 HTTP 提供服务，这个 polyfill 必须保留。详见 §8。
6. 主要风险：macOS 基线是 **26.1209.22210 / build 38863**，Linux deb 是 **26.1209.41427 / build 40556**，存在真实代码漂移（224/10140 个 async chunk 改名）；patch 的文本应用已验证，但**运行时语义尚未验证**。另外 codex-web 自身有 darwin/arm64 硬编码（shim、prepare、nix），移植时必须改。详见 §9。

---

## 1. 材料、版本与方法

### 1.1 输入材料

| 项 | 值 |
|---|---|
| Linux deb | `/tmp/chatgpt.deb`，532,449,018 B，amd64，文件时间 2026-12-13 07:21 |
| deb 包版本 | `26.1209.41427`（`dpkg-deb -I`） |
| deb Installed-Size | 1,594,726 KB（约 1.6 GB） |
| deb 资源目录 | `/usr/lib/chatgpt/resources/`（app.asar 27,869,759 B；webview.asar 432,503,578 B） |
| macOS 基线工作树 | `~/codex-web/scratch/asar`（**已打 patch + 已构建前端 + 有人工改动**，版本 26.1209.22210） |
| macOS 原始 asar | `~/codex-web/scratch/ChatGPT.app/Contents/Resources/{app.asar,webview.asar,app.asar.unpacked}`（prepare 只解出这些） |
| 本机 Node | 系统 `node v18.19.1` 不能跑 `@electron/asar@4`（ESM import attributes 语法错误）；必须用 `~/.local/node24/bin/node v24.11.0` |
| 运行中的 8214 | 未触碰；侦察期间 `ss` 仅确认其监听存在 |

> 说明：`~/codex-web/scratch/asar` 不是纯上游，而是“上游 asar + codex-web patches + assets overlay + 构建产物 + 手工 hotfix”。因此做版本对比时，我另把 macOS 原始 asar 解到 `/tmp/macprobe`，避免被已打 patch 的文件误导。

### 1.2 本次产生的临时目录（均为 /tmp，可随时清理）

| 路径 | 内容 |
|---|---|
| `/tmp/linuxprobe/asar` | Linux app.asar + webview.asar 合并解包结果（482 MB，14925 个 webview 文件） |
| `/tmp/linuxprobe/usr/lib/chatgpt/resources/app.asar.unpacked` | 从 deb 单独抽出的原生模块目录（7 个文件） |
| `/tmp/macprobe/app`、`/tmp/macprobe/webview` | macOS 原始 app.asar / webview.asar 解包结果 |
| `/tmp/macprobe/pretty` | macOS 目标文件 prettier 后的副本 |
| `/tmp/linuxprobe/dry`、`dryseq` | Linux 目标文件 prettier 后副本 / 顺序打 patch 的结果 |
| `/tmp/linuxprobe/drypatches` | 把 5 个改名路径写回后的 patch 副本 |
| `/tmp/macprobe/patched` | 用“macOS 原始 asar + prettier + 原 patch”重建的对照树 |
| `/tmp/macref` | macOS app.asar + webview.asar 合并的原始对照树 |
| `/tmp/scratch_vs_macref.txt` | `scratch/asar` 与 macOS 原始树的 diff 清单 |

### 1.3 关键命令（可复现）

```bash
# 1) 从 deb 抽出 app.asar.unpacked（不整包解 1.6GB）
dpkg-deb --fsys-tarfile /tmp/chatgpt.deb | tar -x -C /tmp/linuxprobe \
  --wildcards './usr/lib/chatgpt/resources/app.asar.unpacked/*'

# 2) 解 asar（必须 node24；且 app.asar.unpacked 必须在 app.asar 旁边，否则 ENOENT）
N=~/.local/node24/bin/node; ASAR=~/codex-web/node_modules/.bin/asar
$N $ASAR extract /tmp/linuxprobe/usr/lib/chatgpt/resources/app.asar /tmp/linuxprobe/asar
$N $ASAR extract /tmp/linuxprobe/usr/lib/chatgpt/resources/webview.asar /tmp/linuxprobe/asar

# 3) 解 macOS 原始 asar 作为对照
$N $ASAR extract ~/codex-web/scratch/ChatGPT.app/Contents/Resources/app.asar /tmp/macprobe/app
$N $ASAR extract ~/codex-web/scratch/ChatGPT.app/Contents/Resources/webview.asar /tmp/macprobe/webview

# 4) 用仓库 prettier 格式化候选（顺序、配置与 prepare_asar 一致）
cd ~/codex-web && $N ./node_modules/.bin/prettier --ignore-path /dev/null \
  --ignore-unknown --write /tmp/linuxprobe/dry

# 5) 把 5 个改名路径写回 patch 后，按原顺序 dry-run
patch --batch --forward --strip 1 --directory /tmp/linuxprobe/dryseq < /tmp/linuxprobe/drypatches/<name>.patch
```

---

## 2. 包级目录结构对比

### 2.1 整体布局

| macOS（zip/.app，prepare 只取 resources） | Linux（deb） |
|---|---|
| `ChatGPT.app/Contents/Resources/app.asar` | `/usr/lib/chatgpt/resources/app.asar` |
| `ChatGPT.app/Contents/Resources/app.asar.unpacked/` | `/usr/lib/chatgpt/resources/app.asar.unpacked/` |
| `ChatGPT.app/Contents/Resources/webview.asar` | `/usr/lib/chatgpt/resources/webview.asar` |
| （macOS 侧另有 codex-cli 等，因 prepare 未解出，本基线中没有） | `resources/codex`（300,694,200 B，官方 CLI）、`resources/codex-code-mode-host`（58,927,640 B）、`resources/node`（126,951,512 B）、`resources/rg`、`resources/cua_node/`、`resources/plugins/`、`resources/default_app/`、`resources/native/`、`resources/icon-chatgpt.png`、`resources/*.wav`、`resources/owl-*.json/ini` |
| 可执行文件 `ChatGPT`（Electron） | `/usr/lib/chatgpt/ChatGPT`（339,074,272 B）、`/usr/bin/chatgpt -> ../lib/chatgpt/codex-launcher`，launcher 内容为 `exec "$(dirname "$(readlink -f "$0")")/ChatGPT" "$@"` |
| Info.plist / Frameworks / Sparkle 等 | `etc/apparmor.d/chatgpt`、`usr/share/applications/chatgpt.desktop`、`locales/*.pak`、各种 Electron `.so` |

> 对 codex-web 的移植而言，真正复用的仍是 `app.asar`、`app.asar.unpacked`、`webview.asar` 三件套；`resources/codex` 等是官方 App 的运行时资产，codex-web 目前走外部 `codex` CLI（PATH / `CODEX_CLI_PATH`），可暂不纳入。

### 2.2 app.asar 合并树（Linux vs macOS 原始）

**顶层完全一致**（app + webview 合并后）：

```
.owl-cjs-cache.json
.vite/
node_modules/
native-menu-locales/
package.json
webview/            # 仅 webview.asar 提供
```

文件数量：

| 区域 | macOS 原始 | Linux | 差异说明 |
|---|---:|---:|---|
| app.asar 总文件 | 801 | 871 | Linux 多 70 个，主因 `@parcel/watcher` 源码包；macOS 有 `objc-js` |
| `.vite/build` | 106 | 106 | 文件名仅 2 处不同（见下） |
| `node_modules` | 628 | 698 | mac: `objc-js`；Linux: `@parcel/watcher` + `@parcel/watcher-linux-x64-glibc` |
| `native-menu-locales` | 65 | 65 | 内容逐字节一致（`diff -rq` 无输出） |
| `app.asar.unpacked` | 7 个文件 | 7 个文件 | 平台原生模块集合不同，见 §4 |
| `webview.asar` | 14,927 | 14,925 | 见 §2.3 |

`.vite/build` 文件名差异（其余 52 个 JS 内容逐字节一致）：

```
macOS: early-bootstrap-868-c80a8c56aa1c07c1.js  ->  Linux: early-bootstrap-868-d33c45db72eb3ef9.js
macOS: early-bootstrap-916-acea3364d7c16253.js  ->  Linux: early-bootstrap-916-d7f9461fabeceed4.js
```

**关键**：chunk 编号 868 / 916 不变，只有内容 hash 变。`early-bootstrap.js` 内的动态 chunk map 明确写着：

```js
868:"d33c45db72eb3ef9", 916:"d7f9461fabeceed4"     // Linux
868:"c80a8c56aa1c07c1", 916:"acea3364d7c16253"     // macOS
```

因此“按编号定位 + 用 `early-bootstrap.js` 的 map 校验 hash”是可靠方法。

`.vite/build` 中与 macOS 内容不同的共享 JS 共 5 个：`app-server-host.js`、`early-bootstrap.js`、`sqlite-writer.js`、`thread-catalog-entry-worker.js`、`worker.js`；另有上述 2 个改名文件。

`package.json` 差异（值得注意，但 codex-web 的 vite 只读 `version`）：

```diff
- "version": "26.1209.22210"        + "version": "26.1209.41427"
- "codexChromeSideChat": "hosted"   + "desktopName": "chatgpt.desktop"
- "codexSparkleFeedUrl": "..."
- "codexSparklePublicKey": "..."
  "codexBuildNumber": "38863"       "codexBuildNumber": "40556"
```

`main` 两边都是 `.vite/build/early-bootstrap.js`。

### 2.3 webview.asar

- 顶层结构两边一致：`webview/{apps,assets,images,licenses,service-worker,index.html,detached-window.html,graphics-prewarmer.html}`。
- 文件数：macOS 14,927，Linux 14,925。
- `assets/async`：macOS 10,140，Linux 10,139；**同名文件 9,916 个，全部逐字节相同（0 个内容不同）**。这是内容寻址构建的必然结果：文件名 = chunk id + 内容 hash，同名即同内容。
- 224 个 macOS async chunk 改名、223 个 Linux 新增名（多数是 1:1 改名；另有 66 个 chunk id 在 Linux 消失、65 个新 id，属于构建图变化）。
- 非 async 差异仅 5 处：
  - `assets/348410.46509c92a8.js` → `assets/348410.61fd3a017b.js`（入口 chunk 改名）
  - `assets/357055.885020c48f.js` → `assets/357055.c01cb3fa00.js`
  - Linux 新增 `assets/9e999ec9564d.css`
  - Linux 删除 `assets/c151bc2552a4.css`（与新增 CSS 对应）
  - Linux 删除 `assets/appshot-demo.c1972873e6.mp4`（演示视频，不影响功能）

---

## 3. 与 `~/codex-web/scratch/asar` 的差异（含 codex-web 自身 overlay）

全量 `diff -rq`（macOS 原始树 `/tmp/macref` vs `scratch/asar`）只有 23 行差异，可归为四类：

1. **16 个 patch 目标文件**（全部按预期被改过）。
2. **codex-web 资源 overlay**：`webview/favicon.svg`、`webview/manifest.json`、构建产物 `webview/assets/preload.js`、`preload.js.map`、`webview/assets/pwa-icon-512.png`。
3. **patch 之外唯一的手工改动**：`webview/index.html` 里的 `crypto.randomUUID` polyfill（见 §8），以及旁边的 `webview/index.html.bak` 备份文件（手工编辑痕迹，不应带走）。
4. **`node_modules/better-sqlite3` 被 prepare_asar 删除**（macOS 工作流既有行为）。

> 由此可下结论：现有 patch 集对 macOS 工作树是**完整覆盖**的；Linux 移植时只要复刻 patch 集 + overlay + polyfill，不需要再猜别的隐藏改动。

---

## 4. 原生模块（.node）清单与架构

Linux deb 中 `.node` 共 7 个，真实字节全部位于 `resources/app.asar.unpacked/`（asar 内登记为 unpacked；`asar extract` 会把它们物化到解包树的同名路径，但**前提是 app.asar.unpacked 已解到 app.asar 旁边**，否则报 ENOENT）。全部为 **ELF 64-bit LSB shared object, x86-64**。

| # | 模块 | 相对 `resources/` 的路径 | 大小 (B) | 备注 |
|---|---|---|---:|---|
| 1 | better-sqlite3 | `app.asar.unpacked/node_modules/better-sqlite3/build/Release/better_sqlite3.node` | 2,051,920 | not stripped；现有 prepare_asar 会 `rm -rf scratch/asar/node_modules/better-sqlite3`，移植应保留该行为以避开 Node 24/Electron 42 ABI 差异 |
| 2 | node-pty | `app.asar.unpacked/node_modules/node-pty/build/Release/pty.node` | 49,144 | 详见 §7；**无 spawn-helper** |
| 3 | @parcel/watcher | `app.asar.unpacked/node_modules/@parcel/watcher-linux-x64-glibc/watcher.node` | 523,152 | macOS 对应位置是 `objc-js`（darwin 专用），Linux 才有 @parcel |
| 4 | node-hid (libusb) | `.../@worklouder/.../node-hid/prebuilds/HID-linux-x64/node-napi-v4.node` | 257,456 | Work Louder 键盘设备支持 |
| 5 | node-hid (hidraw) | `.../node-hid/prebuilds/HID_hidraw-linux-x64/node-napi-v4.node` | 241,736 | 同上 |
| 6 | @serialport/bindings-cpp | `.../serialport/.../@serialport/bindings-cpp/prebuilds/linux-x64/node.napi.glibc.node` | 154,928 | Work Louder 串口 |
| 7 | Work Louder device kit | `.../wl-device-kit/dist/native/linux/x64/serial_control.node` | 91,712 | Linux 路径为 `native/linux/x64/`；macOS 为 `native/darwin/permissions.node` |

macOS 侧的对应原生模块（供对照，均为 Mach-O arm64 或 universal）：

```
objc-js/prebuilds/darwin-arm64/node.napi.armv8.node
@worklouder/.../native/darwin/permissions.node
@worklouder/.../node-hid/prebuilds/HID-darwin-arm64/node-napi-v4.node
@worklouder/.../@serialport/bindings-cpp/prebuilds/darwin-x64+arm64/node.napi.node
better-sqlite3/build/Release/better_sqlite3.node
node-pty/build/Release/pty.node
node-pty/build/Release/spawn-helper
```

结论：
- 平台差异集中在 **objc-js（mac）↔ @parcel/watcher（Linux）** 和 **spawn-helper（仅 mac）**。
- Linux 包原生模块齐全、架构正确（host 为 x86_64 Linux），不存在“缺 .node”问题。
- 若按 codex-web 的方式只 `asar extract` 而不解 `app.asar.unpacked`，会直接在解包阶段失败；移植脚本必须把 unpacked 一并以 `--wildcards` 抽出。

---

## 5. patch 目标核对与重定位（本任务核心）

### 5.1 16 个唯一目标文件逐项表

“精确名”= 该 macOS 文件名在 Linux 构建中是否存在；“映射名”= 按 chunk id 找到的 Linux 文件。

| # | macOS 目标路径 | Linux 精确名 | Linux 映射路径 | 字节一致 | dry-run 结果 |
|---:|---|---|---|---|---|
| 1 | `.vite/build/app-server-host.js` | 存在 | 同左 | 否（版本漂移） | 2 个 patch 分别 OK；hunk 52485 / 85349，fuzz 1 |
| 2 | `.vite/build/early-bootstrap-868-c80a8c56aa1c07c1.js` | **缺失** | `.vite/build/early-bootstrap-868-d33c45db72eb3ef9.js` | 否 | 2 个 hunk OK（55070 / 55412，offset 17） |
| 3 | `.vite/build/early-bootstrap-916-acea3364d7c16253.js` | **缺失** | `.vite/build/early-bootstrap-916-d7f9461fabeceed4.js` | 否 | 1 个 hunk OK（210326，offset 28） |
| 4 | `.vite/build/preload.js` | 存在 | 同左 | **是**（sha256 `f2a690710b960fca…`） | OK，无 offset/fuzz |
| 5 | `.vite/build/worker.js` | 存在 | 同左 | 否（仅 3 处小改） | OK，无 offset/fuzz |
| 6 | `webview/index.html` | 存在 | 同左 | 否（仅 2 行 hash 引用） | 5 个 patch 顺序应用全 OK |
| 7 | `webview/assets/async/126753.6e69b8e2d3.js` | 存在 | 同左 | **是** `eadab05cfeb21d6e…` | OK |
| 8 | `webview/assets/async/230294.1ef19c7d5b.js` | 存在 | 同左 | **是** `ce001e23545b0f5b…` | OK |
| 9 | `webview/assets/async/386502.463c4ece70.js` | 存在 | 同左 | **是** `a8a9039bf6e1f204…` | OK |
| 10 | `webview/assets/async/418752.160b91ed69.js` | **缺失** | `webview/assets/async/418752.147ed38093.js` | 否（134,438→134,369 B） | OK（5909，offset -6） |
| 11 | `webview/assets/async/448563.6989a96064.js` | **缺失** | `webview/assets/async/448563.1b7af03fb0.js` | 否（8,827,960→8,836,375 B） | 6 个 patch 全 OK（offset 5/353/400/479） |
| 12 | `webview/assets/async/650231.1e5ae2aa68.js` | 存在 | 同左 | **是** `eecf7129072ddcdf…` | OK |
| 13 | `webview/assets/async/807590.f0d50a69aa.js` | 存在 | 同左 | **是** `6733e9f62f53b724…` | OK |
| 14 | `webview/assets/async/868961.35670e016a.js` | 存在 | 同左 | **是** `d9abfc3467bf64a5…` | OK |
| 15 | `webview/assets/async/923553.d05a4d737c.js` | 存在 | 同左 | **是** `8352a9dbeda763e2…` | OK |
| 16 | `webview/assets/async/925098.bb78be93a0.js` | **缺失** | `webview/assets/async/925098.579bf446a9.js` | 否（1,850,738→1,852,010 B） | 2 个 patch OK（37313 / 37540，offset 51） |

统计：
- 精确名存在：**11 / 16**（其中 7 个 async 文件字节完全一致，index.html 只差 2 行 hash，preload.js 完全一致，app-server-host/worker 有版本漂移但 patch 命中）。
- 精确名缺失：**5 / 16** = 2 个 early-bootstrap + 3 个 async；**全部可映射**。
- 因此 **16 / 16 可定位**。

### 5.2 对“12 个缺失”的确认结论

**不成立（作为“找不到”的结论不成立）**。12 这个数字正好等于“2 个 early-bootstrap + 10 个 async”，与“只解 app.asar、没有解 webview.asar”时的观测完全吻合：app.asar 里本来就没有 webview 的 async chunk。只要把 `webview.asar` 解出来：

- 10 个 async 目标里 **7 个同名同内容**（sha256 逐个校验通过），可直接用原 patch 的路径；
- 只有 3 个（448563、925098、418752）因内容变化换了 hash；
- 2 个 early-bootstrap 是同一 chunk 编号换 hash。

所以正确表述是：**“12 个按精确名不可见里，7 个 async 目标只是没解 webview.asar；真正需要重定位的是 5 个（2 个 early-bootstrap + 3 个 async），重定位后 16/16 可达。”**

### 5.3 重定位方法（可复用）

对每个 macOS patch 目标：

1. **取 chunk id**：`early-bootstrap-<数字>-<hash>.js` 取数字；`webview/assets/async/<id>.<hash>.js` 取 `<id>`（本例 10/10 都有同 id）。
2. **列 Linux 候选**：`asar list webview.asar | grep '/assets/async/<id>\.'`；early-bootstrap 从 `.vite/build/` 列 `early-bootstrap-<数字>-*`。
3. **校验 hash map**（仅 early-bootstrap）：读 Linux `.vite/build/early-bootstrap.js` 里的 `r.u=e=>\`early-bootstrap-${e}-${({...})}\`` 映射，确认 `<id>:"<hash>"` 与文件名一致。本例 `916:"d7f9461fabeceed4"`、`868:"d33c45db72eb3ef9"`。
4. **内容锚点校验**（防止 chunk id 复用/重排）：用 patch 中的短标识符 grep 候选文件。例如：
   - 916：`updateDockIcon`、`setWindowContext`、`isAppServiceWindow`（Linux 均存在；`setWindowContext` 全构建仅此一处）
   - 448563：`beforeBreadcrumb`、`setAppServices`、`app://fs`、`function rv(`、`request>=5`
   - 925098：`toggleSidebar`、`tc.left/ts+6`
   - 418752：`prefillPrompt:j`
   - 868961：`aria-multiline`
   - 126753：`subscribeToLayoutResize`
5. **必须 prettier 后再匹配**：Linux 解包出的 chunk 是**压缩/未格式化**的（如 `encodingLevel="structuredClonable"`、`tc.left/ts+6`），而 `patches/*.patch` 是针对 **prettier 格式化后的源码** 生成的（`encodingLevel = "structuredClonable"`、`tc.left / ts + 6`）。直接 grep patch 原文会 0 命中，不代表代码不存在。移植流水线必须像 `prepare_asar` 那样先对 patch 涉及文件跑仓库的 prettier，再 `patch`。
6. **改名写回**：只改 patch 的 `--- a/` / `+++ b/` 路径（5 个映射），hunk 正文不动。
7. **顺序应用**：`webview/index.html` 的 5 个 patch 有前后依赖（`webview-remove-csp` 必须先于 `webview-preload`；`webview-favicon` 必须先于 `webview-pwa`）。单独 dry-run 时 preload/pwa 会失败，这是顺序问题，不是缺失问题。

### 5.4 可行性验证结果

在 `/tmp/linuxprobe/dryseq`（Linux 候选 + prettier）上，按 `prepare_asar` 的原始顺序应用改名后的 20 个 patch：

```
20 个 patch：全部 rc=0，0 失败
- 无 offset：preload.js、worker.js、230294、807590、923553、386502、650231、868961、126753、index.html 的 remove-csp
- 有 offset：index.html style(+4)/favicon(+2)；126753 精确；448563 initial-route(+5)/sentry-webview(+353)/app-host-services(+353)/atfs(+400)/statsig-override(+479)/statsig-retry(+479)；925098 close-sidebar(+51)/safe-header-left(+51)；418752(-6)；early-868(+17)；early-916(+28)；app-server-host(+13)
- fuzz 1：app-server-host 的 sentry `enabled:!1` 插入、app-server-host 的 `encodingLevel` 替换
```

两个 fuzz-1 hunk 已人工核对：插入点确为 Sentry init 的 `dsn:` 之前；`encodingLevel` 命中的 `class tr`（macOS 为 `class tt`）结构完全相同，且该文件内 `structuredClonable` 仅此 1 处。early-868 内另有 1 处 `structuredClonable`（另一 class），macOS patch 同样未改，行为一致。

把 Linux 顺序打 patch 后的 16 个目标与“macOS 原始 asar + 原 patch 重建树”比对：**15/16 完全一致；唯一差异是 index.html 的 polyfill（§8）**。这进一步证明 patch 集可平移。

### 5.5 变更 chunk 的语义风险（未运行时验证）

虽然 patch 文本 100% 命中上下文，但以下文件与 macOS 版本存在真实漂移，需在实现后做冒烟验证：

| 文件 | 与 macOS 的差异规模 |
|---|---|
| `448563.*` | 234 个 diff hunk / +2,506 −2,097 行（prettier 后） |
| `early-bootstrap-916-*` | 5,714 个 diff hunk（差异规模大，但目标上下文逐行匹配） |
| `app-server-host.js` | 1,512 个 diff hunk / +5,417 −5,404 行 |
| `925098.*` | 1,007 个 diff hunk / +5,820 −5,727 行 |
| `418752.*` | 11 个 diff hunk / +72 −78 行 |
| `worker.js` | 3 个 diff hunk / +4 −4 行 |

注意：diff hunk 数大不等于目标区域变了——patch 的上下文行都能精确匹配；但新版本在这些 chunk 里可能新增了与 codex-web 相关的逻辑（尤其 Sentry/Statsig/路由）。建议在 8215 启动后按原 8214 的验收路径回归，重点看：首屏、登录/设备检查、Statsig 回退、Sentry 是否禁停、线程标题、Prompt 搜索参数、ProseMirror 移动端输入、app://fs 本地文件。

---

## 6. webview/index.html 一致性

| 文件 | sha256 |
|---|---|
| macOS 原始 `webview/index.html` | `1f1cc670b9bc6accf9c962827087a2d6bdec7c6434e721876948c8f32a41093d` |
| Linux 原始 `webview/index.html` | `4859cca858d170ba5bf8c2700d7652d41d15ba5140fb288ef464668b762a5c41` |
| macOS 工作树（已 patch + polyfill） | `59c443c0b6fb554ec89d008bf8f8feac4ebeea2801b179fb506c358547752608` |

原始 mac vs 原始 Linux 的完整 diff 只有 2 行：

```diff
- <meta name="codex-primary-runtime-preload" content="/assets/async/448563.6989a96064.js">
+ <meta name="codex-primary-runtime-preload" content="/assets/async/448563.1b7af03fb0.js">
...
- <script type="module" src="/assets/348410.46509c92a8.js"></script>
+ <script type="module" src="/assets/348410.61fd3a017b.js"></script>
```

其余全部一致：`<meta name="referrer">`、`<!-- PROD_BASE_TAG_HERE -->`、CSP（`webview-remove-csp` 要删的那一整段逐字一致）、`<title>ChatGPT</title>`、viewport、startup logo shimmer 的 `<style>`、`codex-primary-runtime-preload` 之外的 4 个 module script、body/root 结构。结论：**index.html 可直接作为 5 个 patch 的基底**；应用后与 macOS 工作树的差异仅为上述 2 个 hash + polyfill。

---

## 7. node-pty 在 Linux 包中的路径

| 项 | 值 |
|---|---|
| asar 内登记路径 | `/node_modules/node-pty/` |
| 真实 .node | `resources/app.asar.unpacked/node_modules/node-pty/build/Release/pty.node` |
| 解包后使用路径 | `scratch/asar/node_modules/node-pty/build/Release/pty.node`（或 `<asar 解包根>/node_modules/node-pty/build/Release/pty.node`） |
| 大小 / 架构 | 49,144 B；ELF 64-bit LSB shared object, x86-64, not stripped |
| 版本 | node-pty `1.1.0`（`node_modules/node-pty/package.json`） |
| 构建元数据 | `.codex-native-module-build.json`：`runtimeName:"owl"`, `runtimePlatform:"linux"`, `runtimeArch:"x64"`, `runtimeTarget:"42.3.0"`, artifact `build/Release/pty.node` = `e78b43cf26213aec94d0092560e8073fe5d4e3a858e03f5a92cfd17ff5fda817` |
| spawn-helper | **Linux 包没有**；macOS 有 `build/Release/spawn-helper`。`lib/unixTerminal.js` 里 `helperPath = native.dir + '/spawn-helper'` 仍然存在，但 Linux 的 pty.fork 不使用它（官方 Linux 包就是不带此文件），移植时不要从 macOS 拷过来 |
| 备注 | node-pty 属于 `resources/app.asar.unpacked`，asar extract 依赖 unpacked 目录存在；codex-web 当前 roadmap 里 terminal 尚未接入，node-pty 是否会被加载取决于上游代码路径 |

---

## 8. 重要发现：patch 之外的 `crypto.randomUUID` polyfill

`~/codex-web/scratch/asar/webview/index.html` 在 `<head>` 之后、`<meta name="referrer">` 之前，插入了一段 24 行内联脚本（macOS 原始 asar 与任何 patch 中都没有）：

```html
<script>
/* Plain-HTTP LAN access is not a secure context, so crypto.randomUUID is
   absent while the renderer depends on it during startup. */
(function () {
  var c = window.crypto;
  if (!c || typeof c.randomUUID === "function") return;
  if (typeof c.getRandomValues !== "function") return;
  Object.defineProperty(c, "randomUUID", {
    configurable: true,
    writable: true,
    value: function () {
      var b = new Uint8Array(16);
      c.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      var h = [];
      for (var i = 0; i < 16; i++) h.push((b[i] + 0x100).toString(16).slice(1));
      return h.slice(0, 4).join("") + "-" + h.slice(4, 6).join("") + "-" +
        h.slice(6, 8).join("") + "-" + h.slice(8, 10).join("") + "-" +
        h.slice(10, 16).join("");
    },
  });
})();
</script>
```

为什么重要：
- 8215 计划通过 **plain HTTP**（`http://192.0.2.10:8215`）访问，浏览器不把 LAN IP 当 secure context，`crypto.randomUUID` 默认不存在，而 renderer 启动阶段依赖它。
- 这段代码不在 `patches/`、不在 `assets/`、不在 `vite` 构建逻辑里（全仓库 grep 只命中 `scratch/asar/webview/index.html`），是之前手工修的。**移植时如果只复刻 patch 集，会丢掉它**。
- 建议在 `codex-web-linux` 里单独做成一个 patch（例如 `webview-crypto-randomuuid.patch`）或 prepare 阶段的显式注入，避免再次遗漏；`scratch/asar/webview/index.html.bak` 是当时的备份，不应带入新项目。

---

## 9. 风险与对下游的直接提示

### 9.1 版本漂移（中风险）

macOS 基线 26.1209.22210 / build 38863 ≠ Linux 26.1209.41427 / build 40556。虽然 9,916/10,140 个 async chunk 逐字节一致、52/59 个共享 build JS 一致，但仍有真实漂移。patch 文本可应用已完成验证，**运行时未验证**。不要把它当成“同版本平移”。

### 9.2 codex-web 自身 macOS 假设（必须改，且不在上游 asar 内）

- `src/browser/shim.ts:445-446`：`process.arch = "arm64"`、`process.platform = "darwin"` 硬编码。
- `src/server/main.ts:320`：`process.platform === "darwin"` 才走 `sw_vers`，否则 `os.release()`（Linux 已安全）。
- `src/server/main.ts:326-329`：`resourcesPath` 默认 `path.resolve(__dirname, "../../scratch/asar")`；`main.ts:633/643`、`module.ts:6`、`vite.browser.config.ts` 也都假定 `scratch/asar` 布局。新项目保持同样目录名可零改动。
- `scripts/prepare`：写死 `ChatGPT-darwin-arm64-<version>.zip` 下载；`scripts/prepare_asar:21-25` 写死 `ChatGPT.app/Contents/Resources/...`。Linux 版需要改为读本地 `/tmp/chatgpt.deb`（或解包目录）并调整路径。
- `default.nix` / `flake.nix` / `nix/codex/default.nix`：系统列表与下载 URL 都是 darwin（`nix/codex` 里已有 linux npm 目标，但 flake 入口未覆盖）。新项目若不走 nix，可绕开，但不要误用。

### 9.3 asar 解包前置条件（低风险但会直接报错）

`asar extract app.asar` 会因为 marked-unpacked 的 `.node` 去读 `app.asar.unpacked/...`，若未先解出会报 `ENOENT ... watcher.node`（本次已实际遇到）。`prepare_asar` 在 macOS 上把 `app.asar.unpacked/*` 一起解到 `scratch/` 才成功；Linux 也必须 `dpkg-deb --fsys-tarfile | tar -x --wildcards './usr/lib/chatgpt/resources/app.asar.unpacked/*'`，或整包 `dpkg-deb -x`。仅复制两个 .asar 不够。

### 9.4 原生模块策略

- Linux 原生模块架构正确（x86-64 ELF）；host `codex-host` 是 x86_64 Linux。
- 继续执行 `rm -rf scratch/asar/node_modules/better-sqlite3`：上游 better-sqlite3 是 V8 ABI 绑定（非 N-API），而 codex-web 用 Node 24 运行、项目自带 `better-sqlite3@^12.9.0`；保留上游版本有 ABI 风险。
- `@parcel/watcher` 是 Linux 新增（N-API），不要误删；需确认 Node 24 下可加载（上游已带 linux-x64-glibc 预编译）。
- 不要把 macOS 的 `objc-js`、`permissions.node`、`spawn-helper` 带进 Linux 树。

### 9.5 Prettier 与 patch 顺序（高影响，易踩）

- patch 是对 **prettier 格式化后的源码** 生成的；Linux 原始 chunk 是压缩的。任何移植脚本必须对 patch 涉及的文件先跑仓库 prettier（`prettier@3.8.2`，配置随仓库），否则全部 hunk 都可能失配。
- 必须保留 `prepare_asar` 的 patch 顺序，特别是 index.html 的 remove-csp → style → preload → favicon → pwa → ...；顺序颠倒会出现“pwa/preload FAILED”的假失败。
- 改 patch 路径后，`prepare_asar` 中 `awk '/^\+\+\+ b\//...'` 用于挑选 prettier 文件的逻辑会自动跟随新路径，无需另改。

### 9.6 其他观察

- Linux `resources/app.asar` 中 `node_modules` 比 macOS 多 @parcel/watcher 约 100 个源码文件；macOS 的 objc-js ~40 个文件在 Linux 不存在，属预期。
- `webview.asar` 解包 14,925 个文件、432 MB；`448563` prettier 单文件约 1–2 秒、8.8 MB。prepare 阶段耗时可控，但注意磁盘与并行度（原脚本按 `NIX_BUILD_CORES` 并行 prettier）。
- `webview/index.html` 的 5 个 patch 顺序应用后，与 macOS 工作树相比只差 2 个 chunk hash + polyfill（§8），没有其他手工改动。
- 本次未验证运行时（未启动 8215、未构建新项目、未改任何服务）；所有结论限于静态/文本层面，运行时以实际启动与 8214 对照为准。

---

## 10. 一句话交付

**Linux 26.1209.41427 的 asar 结构与 macOS 26.1209.22210 基线高度同构；16 个 patch 目标全部可达，其中 7 个 async chunk 字节相同、5 个按 chunk id 改名（2 early-bootstrap + 3 async），改名后 20/20 patch 顺序应用通过。移植的主要工作不是“找文件”，而是：解包 app.asar.unpacked、按新 hash 更新 patch 路径、保留 prettier→patch 顺序、补上 macOS 工作树里那个未入 patch 的 crypto.randomUUID polyfill，以及改掉 codex-web 自身的 darwin/arm64 硬编码。**
