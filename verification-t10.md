# t10 验证记录：`scripts/prepare` 默认下载 URL 修复

- 时间：2026-12-15 02:43–02:47 CST
- 仅修改 `~/codex-web-linux/scripts/prepare`、`README-linux.md`；未改 `~/codex-web`、8214、系统配置

## 1. 问题与修复

原下载分支拼的是 `https://persistent.oaistatic.com/codex-app-prod/ChatGPT-linux-x64-$APP_VERSION.deb`，实测 HTTP 404。

新逻辑（`scripts/prepare`）：

- `CODEX_APP_SOURCE=download` 且设置 `CODEX_WEB_DEB_URL` → 用覆盖 URL；
- 否则若设置 `APP_VERSION` → `https://persistent.oaistatic.com/codex-app-prod/linux/deb/pool/main/c/chatgpt/chatgpt_${APP_VERSION}_amd64.deb`；
- 否则 → latest：`https://persistent.oaistatic.com/codex-app-prod/linux/deb/latest/chatgpt_amd64.deb`；
- 下载后用 `dpkg-deb -f` 校验：
  - `Package` 必须为 `chatgpt`；
  - `Architecture` 必须等于宿主架构（`dpkg --print-architecture`，当前 `amd64`）；
  - 若请求时给了 `APP_VERSION`，`Version` 必须与之一致；
  - 失败时输出包含实际值/期望值与 URL 的明确错误并退出非 0；
- 校验通过后 `APP_VERSION` 采用包内 `Version` 并传给 `prepare_asar`；本地 deb 分支与 `macos-zip` 旧分支保持原样。

## 2. 真实网络验证（未重新下载 532MB）

HEAD（2026-12-15 02:43 CST）：

| URL | 状态 | content-length | 备注 |
|---|---|---:|---|
| `.../linux/deb/pool/main/c/chatgpt/chatgpt_26.1209.41427_amd64.deb` | **HTTP 200** | 532,449,018 | content-type `application/vnd.debian.binary-package`，immutable |
| `.../linux/deb/latest/chatgpt_amd64.deb` | **HTTP 200** | 533,806,770 | last-modified 2026-12-14 16:47 UTC（与 41427 不同包，应为更新版本） |
| 旧地址 `.../codex-app-prod/ChatGPT-linux-x64-26.1209.41427.deb` | HTTP 404 | — | 确认原缺陷 |

小范围下载（range GET 0-63 字节）：

- versioned URL：`HTTP/2 206`，`content-range: bytes 0-63/532449018`，首 64 字节为 `!<arch>\ndebian-binary ...`（合法 deb/ar 头）。
- latest URL：`HTTP/2 206`，首 64 字节同样为 `!<arch>\ndebian-binary ...`。

## 3. 全流程逻辑验证（/tmp 沙盒，stub curl + stub prepare_asar + 合成最小 deb）

为避免重新下载 532MB 且不干扰运行中的 8215，在 `/tmp/t10-test` 复制 `scripts/prepare`（与项目内同内容），用 stub `curl`
（记录 URL，把 `STUB_DEB` 复制到 `-o` 目标）+ stub `prepare_asar`（打印环境变量），并用 `dpkg-deb --build` 生成最小测试包：

| 用例 | 条件 | 期望 | 结果 |
|---|---|---|---|
| T1 latest | `CODEX_APP_SOURCE=download`，无 `APP_VERSION` | URL=latest；校验通过；`APP_VERSION=26.1209.41427` 传给 prepare_asar | PASS |
| T2 versioned | `CODEX_APP_SOURCE=download APP_VERSION=26.1209.41427` | URL=`.../pool/main/c/chatgpt/chatgpt_26.1209.41427_amd64.deb` | PASS |
| T3 override | `CODEX_WEB_DEB_URL=https://example.invalid/custom.deb` | 使用覆盖 URL 并校验通过 | PASS |
| T4 版本不匹配 | `APP_VERSION=26.1209.99999` + 41427 包 | 非 0，报错含 `does not match requested APP_VERSION` | PASS |
| T5 架构不匹配 | `STUB_DEB=arm64.deb` | 非 0，报错含 `does not match host architecture` | PASS |
| T6 包名不匹配 | `STUB_DEB=badpkg.deb`（Package: notchatgpt） | 非 0，报错含 `not the ChatGPT deb` | PASS |
| T7 本地分支 | `CODEX_WEB_DEB=<good.deb>`，不设 `CODEX_APP_SOURCE` | 正常解包并调用 prepare_asar，`APP_VERSION=26.1209.41427` | PASS |
| T8 macOS zip 旧分支 | `CODEX_APP_SOURCE=macos-zip APP_VERSION=26.1209.22210` | 请求 `ChatGPT-darwin-arm64-26.1209.22210.zip` 并调用 prepare_asar | PASS |
| T9 本地缺失提示 | `CODEX_WEB_DEB` 指向不存在文件 | 非 0，报错提示可用 `CODEX_APP_SOURCE=download` | PASS |

汇总：`pass=9 fail=0`。脚本 `bash -n` 语法检查通过。运行中的 8215/8214 未被触碰。

## 4. 备注

- latest 通道当前包（533,806,770 B）比 `26.1209.41427`（532,449,018 B）大且更新时间更晚，说明 latest 已是更新版本；
  脚本会从下载包读取版本并校验架构，因此用 latest 重建会得到该新版本（是否兼容现有 22 个 patch 需另行回归）。
- 真实完整 532MB 下载未重复执行（遵循任务“可先只验证 HEAD/小范围下载”）；HEAD + range GET + 沙盒全流程（真实 `curl -fL`
  参数由 stub 代跑）已覆盖 URL 拼接、下载调用、校验与分支逻辑。
