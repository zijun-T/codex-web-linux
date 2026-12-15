# Provenance, attribution, and licensing notes

This repository is a **Linux port** of [0xcaff/codex-web](https://github.com/0xcaff/codex-web).
It reuses that project's source tree, build scripts, and patch set, and adds a
Linux (official `.deb`/`.rpm`) asset pipeline plus browser-side fixes.

## Upstream project

- Source: `https://github.com/0xcaff/codex-web`
- Base commit: `d1a0a46` ("Upgrade Codex Desktop to 26.1209.22210")
- License: **MIT**, as declared in the upstream `package.json`
  (`"license": "MIT"`, author `martin <martincharles07@gmail.com>`).
  At the time of this import the upstream tree did **not** contain a `LICENSE`
  file (GitHub API reports `license: null`); the MIT declaration in
  `package.json` is the basis for the license in `LICENSE` here.
- Files copied verbatim (or with only porting edits) include: `package.json`,
  `package-lock.json`, `vite.*.config.ts`, `nix/`, `flake.*`, `default.nix`,
  `ARCHITECTURE.md`, `README.md`, `UPGRADING.md`, `assets/favicon.svg`,
  `assets/manifest.json`, `src/` (except the files listed below), and the
  upstream patch set in `patches/`.

## OpenAI ChatGPT / Codex desktop application (NOT redistributed)

The runtime UI is the web build of the official **ChatGPT desktop application**
by OpenAI. It is proprietary and is **not** included in this repository.

- `scripts/prepare` / `scripts/prepare_asar` download the official installer
  (`https://persistent.oaistatic.com/codex-app-prod/...`) from OpenAI's CDN at
  build time, or consume a copy the user already obtained legally.
- `patches/*.patch` are unified diffs against files extracted from that
  official package. They therefore contain **excerpts of proprietary code**.
  They are provided for interoperability with a locally obtained copy only.
- Do not redistribute the official package, its extracted assets (`scratch/`),
  or a build that bundles them. `scratch*/`, `node_modules/`, `sentry/`, and
  generated `.br` sidecars are git-ignored for this reason.
- "ChatGPT", "Codex", "OpenAI" are trademarks of OpenAI. This project is not
  affiliated with, endorsed by, or supported by OpenAI.

## Changes specific to this port

- `src/server/main.ts` — Linux static serving (precompressed sidecars, cache
  policy, `preload.js` content stamp), directory-dialog bridge, view-session
  resume (keep app view across WebSocket drops), `.deb` tooling groundwork.
- `src/browser/shim.ts` — `crypto`/Statsig fail-fast, view id + session-hello
  handshake, focus reporting, retained MessagePorts on reconnect.
- `scripts/prepare`, `scripts/prepare_asar` — official Linux package source.
- `patches/` — 5 targets re-pinned by chunk id, 2 context-line fixes,
  `webview-crypto-randomuuid.patch` (new), `webview-terminal-browser.patch`
  (new).
- `scripts/verify_patches`, `scripts/precompress-assets.mjs`,
  `scripts/codex-8215` (new).
- `README-linux.md`, `recon.md`, `handoff-t3.md`, `verification-t*.md`,
  `verification/` (new).

## Verification artifacts

`verification/` and `verification-t*.md` contain screenshots and logs captured
while testing. They depict the official UI and include local environment
details (absolute paths such as `/home/user`, private IPs such as
private IPv4 ranges, hostnames, port numbers). They are kept for engineering
evidence and **should be reviewed or stripped before any public release**.

## Pre-publication checklist (completed)

1. **License** — MIT `LICENSE` included, preserving the upstream MIT terms for
   upstream-derived files.
2. **Patches** — kept, matching the upstream project's distribution model
   (the upstream repository publishes its patch set publicly). The patches
   contain only diffs needed for interoperability with a copy of the official
   application that the user supplies; the official application itself is not
   redistributed. Review this decision for your jurisdiction before reuse.
3. **Sanitization** — absolute home paths, private IP addresses, hostnames,
   and SSH aliases were rewritten to neutral placeholders in all tracked
   documentation and scripts.
4. **Screenshots** — removed from the published tree; `verification/README.md`
   explains that the Markdown reports remain.
5. **SECURITY.md** — added, documenting the unauthenticated / full-access
   deployment model and recommended hardening.
6. **Attribution** — upstream project, author, commit and MIT declaration are
   listed above and linked from the README.
