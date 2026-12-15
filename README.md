# codex-web

a browser frontend for codex desktop, running on a machine you control.

https://github.com/user-attachments/assets/0a33cbd8-741c-412c-9e75-46dfe9324596

## motivation

the agents were never meant to stay trapped in a terminal window for long.
codex desktop brought the power of agents to your local computer, where your
files, credentials, and tools already live.

codex-web brings codex desktop to the browser while keeping the backend on a
machine you control (a linux box in the cloud, your home lab, or a desktop / mac
mini). agents keep running after your laptop closes. you can reconnect from any
device with a browser.

this project aims to be as thin a wrapper as possible to ensure upstream changes
to the codex desktop app can be integrated quickly.

## usage

`codex-web` serves the browser client and hosts the desktop-side bridge. by
default, it listens on `127.0.0.1:8214`.

it will use `codex` from `PATH` if available, or `CODEX_CLI_PATH` if you set
it.

run it with `npx`:

```bash
npx --yes github:0xcaff/codex-web
```

or with nix:

```bash
nix run github:0xcaff/codex-web
```

then open <http://127.0.0.1:8214> in a browser.

Electron shim call tracing is disabled by default. Set
`CODEX_WEB_DEBUG_SHIM=1` to enable bounded diagnostic traces; these can contain
request data. Application warnings and errors remain enabled.

### sign in

ensure the codex cli on the host machine is signed in before starting the
server.

```bash
codex login --device-auth
```

### proxying to app-server (advanced usage)

it’s often useful to run the app server separately, so a crash or restart of
codex-web doesn’t interrupt the codex process executing commands.

it's possible to hook codex-web up to an already-running app server using the
`codex_remote_proxy` script.

start a long-lived app server somewhere:

```bash
mkdir -p /tmp/codex-app-server
cd /tmp/codex-app-server
codex app-server --listen unix://codex-app-server.sock
```

then run `codex-web` with the proxy helper:

```bash
nix shell github:0xcaff/codex-web github:0xcaff/codex-web#codex_remote_proxy -c bash -lc '
  export CODEX_UNIX_SOCKET=/tmp/codex-app-server/codex-app-server.sock
  export CODEX_CLI_PATH="$(command -v codex_remote_proxy)"
  codex-web
'
```

`codex app-server proxy --sock ...` is a raw stdio protocol bridge for another
program to use; when run directly in a terminal it will wait for protocol input
rather than opening an interactive prompt.

## security

run `codex-web` only on trusted networks. treat anyone who can reach the
`codex-web` server as someone who can operate codex on the host machine as the
same user running the server.

if you need authn or authz, implement it outside of `codex-web`: proxy it through
wireguard, tailscale, or an ssh tunnel and put an authentication gateway or
reverse proxy in front.

someone with access to the web ui may be able to:

- run commands on the host, limited only by the permissions of the `codex-web`
  server process.
- read or modify files, environment variables, credentials, ssh keys, and other
  local resources that are accessible to that process.
- use the codex / chatgpt account already signed in on the host. this may
  consume usage quota or billing credits, and may expose account metadata shown
  by the app or cli, such as name or email address.

## features

- hostable on macOS, Linux (and anything codex cli + node will run on)
- reachable from the browser
- thin wrapper, so updates should land fast
- working today:
  - subagents
  - inline images
  - editor sidepanel
  - transcription

## roadmap

some parts of the desktop experience are not wired up yet:

- browser panel support, likely rebuilt around iframes
- computer use on linux, which could become a very powerful feature
- terminal support
- git worker integration
- whatever else people find and file issues for

## issues welcome

if something is broken, missing, or rough around the edges, please file an
issue.

using `codex-web` in an interesting way? post about it on x and tag me
[@0xcaff](https://x.com/0xcaff).

using this at a company and need something more tailored? email me and we can
talk.

## alternatives

* [davej/pocodex](https://github.com/davej/pocodex) i used this until the wheels fell off. i needed subagents
  and an inline image viewer. this didn't have them and was having a hard time
  keeping up with upstream codex updates.
* the native codex remote feature (behind a feature flag) is great for
  connecting to remote codex hosts over ssh to manage long running tasks but
  this only works if you have codex desktop on your client device. this means it
  doesn't work on mobile.
* upcoming first party mobile app from openai. `codex-web` exists and works
  today. i can't wait for the mobile app but judging by the other openai mobile
  apps, i'm a little bit skeptical about the quality of the mobile experience.
  time will tell.


## linux port (this fork: codex-web-linux)

this tree is a linux port of codex-web built from the official ChatGPT Linux
`.deb` instead of the macOS `.app` zip. current base:
`ChatGPT 26.1209.41427` (deb build 40556), extracted from `/tmp/chatgpt.deb`.
it is a separate checkout/service from the original `~/codex-web` (port 8214)
and runs on port 8215.

> 运维、重建、systemd、已知限制与上游同步的完整说明见 [README-linux.md](./README-linux.md)。

### prepare from a local .deb

`scripts/prepare` reads the `.deb` directly (no network by default) and
`scripts/prepare_asar` unpacks `app.asar`, `webview.asar` and
`app.asar.unpacked` into `scratch/asar`:

```bash
CODEX_WEB_DEB=/tmp/chatgpt.deb ./scripts/prepare   # full: unpack + prettier + patches
CODEX_PREPARE_STAGE=extract ./scripts/prepare      # unpack only (debug)
```

`app.asar.unpacked` is extracted next to `app.asar` before `asar extract`,
otherwise native `.node` files trigger `ENOENT`. the app version is read from
the package (`dpkg-deb -f "$DEB" Version`), never hardcoded. the download
branches are still available: `CODEX_APP_SOURCE=download APP_VERSION=<ver>`
(`CODEX_WEB_DEB_URL` overrides the URL) and the legacy
`CODEX_APP_SOURCE=macos-zip`.

### how the patch set was ported

the upstream patches were authored against macOS `26.1209.22210`, so the port
keeps every hunk body and only re-anchors the files/context to the linux build.
this is the preferred "rewrite patch headers" approach from the migration task;
no patch was regenerated from scratch and none was judged inapplicable.

1. **5 renamed target files** (chunk id is stable, content hash differs) were
   rewritten in the patch headers:

   | macOS target (in patches) | linux target |
   |---|---|
   | `.vite/build/early-bootstrap-868-c80a8c56aa1c07c1.js` | `.vite/build/early-bootstrap-868-d33c45db72eb3ef9.js` |
   | `.vite/build/early-bootstrap-916-acea3364d7c16253.js` | `.vite/build/early-bootstrap-916-d7f9461fabeceed4.js` |
   | `webview/assets/async/418752.160b91ed69.js` | `webview/assets/async/418752.147ed38093.js` |
   | `webview/assets/async/448563.6989a96064.js` | `webview/assets/async/448563.1b7af03fb0.js` |
   | `webview/assets/async/925098.bb78be93a0.js` | `webview/assets/async/925098.579bf446a9.js` |

   basis: the two `early-bootstrap-*` hashes were confirmed against the
   `868:"<hash>"` / `916:"<hash>"` dynamic-chunk map in
   `.vite/build/early-bootstrap.js`; the three async chunks were located by
   their stable chunk id and confirmed with content anchors
   (`beforeBreadcrumb`/`setAppServices`/`app://fs`, `toggleSidebar`,
   `prefillPrompt`). the same substitution was also applied to one
   `webview/index.html` context line in `webview-style.patch`
   (`codex-primary-runtime-preload` references the renamed 448563 chunk).

2. **2 context lines were corrected to remove `fuzz 1`** (change lines and hunk
   semantics untouched):
   - `sentry-disable-shell.patch`: app-server-host hunk context
     `let t = po(e.bufferSize ?? 64);` -> `let t = pa(e.bufferSize ?? 64);`
     (renamed minified local in the newer build).
   - `app-host-json-rpc.patch`: app-server-host hunk context
     `class tt {` -> `class tr {` (class renamed by the newer build).
   `app-server-host.js` also keeps one unrelated `encodingLevel = "structuredClonable"`
   in another class, exactly as the macOS build does; the patch only converts
   the JSON-RPC transport class.

3. **`webview-crypto-randomuuid.patch` is new** (not in upstream). plain-HTTP
   LAN access is not a secure context, so `crypto.randomUUID` is missing while
   the renderer depends on it during startup. the snippet existed only as a
   manual edit in the macOS working tree; it is now a patch applied right after
   `webview-pwa.patch` so re-running prepare cannot lose it. provenance: the
   macOS working tree `scratch/asar/webview/index.html`.

4. **application order is unchanged** from upstream (index.html: remove-csp ->
   style -> preload -> favicon -> pwa; then the rest). `prepare_asar` still runs
   prettier over every patched target before applying patches; `patch` is
   invoked with `--forward --no-backup-if-mismatch`.

result on `26.1209.41427`: 21 patch invocations, 29 file sections, exit 0, no
failed hunks, **no fuzz**, no `.rej`/`.orig`. nine of the 21 invocations apply
at offset 0 (the six `index.html` patches: remove-csp, style, preload, favicon,
pwa, polyfill; plus `webview-thread-title`, `webview-prosemirror-inputmode`,
`preload-disable-device-check`); the remaining targets are line-shifted by the
newer build but every context line matched exactly, so `patch` reports offsets
only. the two
upstream-deletion behaviours are preserved: `node_modules/better-sqlite3` is
removed from the unpacked tree, and linux-only `@parcel/watcher` is kept.

### verify the patched tree

```bash
python3 scripts/verify_patches
```

checks 21 semantic assertions (one per patch, covering all 16 target files):
CSP removal, preload/base/favicon/manifest injection, randomUUID polyfill,
thread title, initial route + navigation callback, closeSidebar,
ProseMirror inputmode, atfs local files, statsig override/retry,
`?prompt=` prefill in three chunks, sentry `enabled:!1` in worker/
early-bootstrap/app-server-host/webview, `deviceCheckSupported:false`,
safe-header-left `0px`, `encodingLevel:"jsonCompatible"` in five chunks,
app-host services merge, and the electron window factory bridge.

### running as a systemd user unit

the port runs as a separate user unit, alongside (never replacing) the original
`codex-web.service`:

```bash
# ~/.config/systemd/user/codex-web-linux.service
#   WorkingDirectory=%h/codex-web-linux
#   ExecStart=%h/.local/node24/bin/node src/server/main.js --host 0.0.0.0 --port 8215
#   Environment=CODEX_CLI_PATH=%h/.local/bin/codex
export XDG_RUNTIME_DIR=/run/user/1001 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1001/bus
systemctl --user enable --now codex-web-linux.service
systemctl --user status codex-web-linux.service
```

`codex-web.service` (port 8214) stays owned by the original checkout; do not
restart or stop it when deploying this port.

### notes for building/running

- use Node 24 (`~/.local/node24/bin`); `npm ci --ignore-scripts` was used here,
  so run `npm rebuild better-sqlite3` before starting the server.
- the existing 8214 instance belongs to the `codex-web.service` user unit
  (`systemctl --user`, `XDG_RUNTIME_DIR=/run/user/1001`); this port must use its
  own unit name (`codex-web-linux.service`) and port 8215, and must not restart
  or kill the 8214 unit.
