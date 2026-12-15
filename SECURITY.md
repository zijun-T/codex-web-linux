# Security model and deployment

Read this before exposing the service to anyone else.

## What this software is

This is a browser front-end to the Codex desktop application's UI. The server
runs the official Codex binary (`codex app-server`) **on the machine where the
service is deployed**, with the privileges of the account that runs the service.
Chats, file access, terminals and shell commands all execute locally on that
machine.

## Out-of-the-box posture

- **No authentication.** The HTTP server and the `/__backend/ipc` WebSocket are
  unauthenticated; anyone who can reach the port can use the full UI.
- **Plain HTTP.** TLS is terminated by a reverse proxy / tunnel if you deploy
  one; do not expose the port directly to the internet.
- **Model shell commands may be unsandboxed.** In the tested deployment the
  service runs with `sandbox_mode="danger-full-access"` because the host's
  AppArmor policy blocks the bubblewrap sandbox. In that mode a model command
  runs as the service user with access to that user's filesystem and network.

Treat access to the port as equivalent to a shell as the service user.

## Recommended deployment

1. Bind the server to `127.0.0.1` (or a private interface) and put it behind a
   reverse proxy that enforces authentication and TLS (for example Cloudflare
   Access, or nginx/Caddy with basic auth).
2. Run the service under a dedicated, low-privilege user.
3. Restrict the home directory and SSH keys of that user.
4. Keep `sandbox_mode` as restrictive as the host allows; only use
   `danger-full-access` when you accept the risk and the service is isolated.
5. Do not commit `~/.codex`, credentials, SSH keys, or session databases.
6. Keep the repository's runtime assets out of version control (`scratch/`,
   `node_modules/`), as `.gitignore` already does.

## Notes on this port

- The upstream project (`0xcaff/codex-web`) is also unauthenticated; this port
  does not add an auth layer.
- The Linux port adds browser-side fixes (directory picker, terminal entry,
  view-session resume, static asset compression). None of them add transport
  security.

## Reporting

Please report security issues through GitHub's private vulnerability reporting
for this repository rather than a public issue.


## Optional password login

The server can be protected with a single password by setting
`CODEX_WEB_PASSWORD_HASH` (see `scripts/set-password.mjs`). When it is unset,
the service is unauthenticated as described above. With a password set, every
route (including `/@fs/`, static assets and the IPC WebSocket) requires a
session cookie; the login page and `/api/login` stay public.

The source port remains plain HTTP: over the LAN this means passwords and
session cookies can be captured by someone on the same network. That trade-off
is deliberate for the intended private-LAN deployment; use a TLS reverse proxy
or a tunnel if that is not acceptable.
