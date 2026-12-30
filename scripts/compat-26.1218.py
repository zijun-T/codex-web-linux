#!/usr/bin/env python3
"""Small compatibility edits for official ChatGPT 26.1218 assets.

The upstream Linux bundle renamed and merged several Rspack chunks.  The
historic patch series is still attempted first; this pass carries the edits
whose surrounding source changed enough that a normal unified diff cannot
locate them.
"""
from pathlib import Path
import re

ROOT = Path("scratch/asar")


def edit(path: Path, transform):
    text = path.read_text(encoding="utf-8", errors="surrogateescape")
    new = transform(text)
    if new != text:
        path.write_text(new, encoding="utf-8")
        return True
    return False


def index_fix(text: str) -> str:
    # Plain HTTP is intentionally supported by codex-web; keep the browser
    # shim and preload entry while dropping the desktop-only CSP.
    text = re.sub(
        r"\n\s*<meta\s+http-equiv=\"Content-Security-Policy\"\s+content=\".*?\"\s*/>",
        "",
        text,
        flags=re.S,
    )
    if '<base href="/" />' not in text:
        text = text.replace(
            "    <!-- PROD_BASE_TAG_HERE -->",
            '    <!-- PROD_BASE_TAG_HERE -->\n    <base href="/" />\n    <script type="module" src="./assets/preload.js"></script>',
            1,
        )
    return text


edit(ROOT / "webview/index.html", index_fix)

# Disable the Linux Sentry IPC transport, matching the original shell patch.
early = ROOT / ".vite/build/early-bootstrap-53-2fe7e61b4dc85734.js"
edit(
    early,
    lambda s: re.sub(
        r"(a\.M6\(\{\n)(\s*)ipcMode:", r"\1\2enabled: !1,\n\2ipcMode:", s, count=1
    ),
)

# The new browser bundle contains the same terminal menu entries with renamed
# variables. Remove desktop/access gating and expose the terminal action.
async_dir = ROOT / "webview/assets/async"
for path in async_dir.glob("*.js"):
    def terminal_fix(s):
        s = re.sub(
            r"(\b\w+\s*=\s*)(?:\w+\s*&&\s*)+(\w+)\.canOpenTerminalPanelTab\((\w+)\)",
            r"\1!!\2.canOpenTerminalPanelTab(\3)",
            s,
        )
        s = re.sub(
            r"(terminalTabType,[\s\S]{0,500}?requiresCodexAccess:\s*)!0",
            r"\1!1",
            s,
        )
        return s
    edit(path, terminal_fix)

# Make the mobile bridge visible to the /m adapter after the host manager is
# constructed. This is deliberately limited to the known 601 bootstrap chunk.
mobile_host = ROOT / ".vite/build/early-bootstrap-601-98ea7790e6956d34.js"
def mobile_fix(s):
    if "globalThis.__codexMobileHost" in s:
        return s
    pattern = r"(\(this\.appServerManagersService\s*=\s*new [\s\S]*?\),)(\s*\(this\.daybreakPreferences\s*=)"
    return re.sub(pattern, r"\1\n            (globalThis.__codexMobileHost = this),\2", s, count=1)
edit(mobile_host, mobile_fix)

# The browser-window factory hook moved into setWindowContext. Add it only if
# the new source still exposes the old BrowserWindow enumeration.
def window_factory_fix(s):
    if "setRendererWindowFactory" in s:
        return s
    pat = r"(setWindowContext:\s*\(e\)\s*=>\s*\{)\s*for \(let t of \(\(I = e\), tP\.BrowserWindow\.getAllWindows\(\)\)\)"
    repl = (
        r"\1\n              I = e;\n"
        r"              globalThis.__codexElectronIpcBridge?.setRendererWindowFactory(() =>\n"
        r"                x.createPrimaryWindow({ show: !1 }),\n"
        r"              );\n"
        r"              for (let t of tP.BrowserWindow.getAllWindows())"
    )
    return re.sub(pat, repl, s, count=1)
edit(mobile_host, window_factory_fix)

# Keep JSON-RPC transport compatible with browser IPC in all copies of the
# vendored transport library (the three copies were merged/rehashed upstream).
for relative in (
    ".vite/build/app-server-host.js",
    "webview/assets/async/925132.e5682e0cfd.js",
    "webview/assets/async/183223.e3b78e64d7.js",
    "webview/assets/async/923553.f020da408e.js",
):
    path = ROOT / relative
    if path.exists():
        edit(path, lambda s: s.replace('encodingLevel = "structuredClonable";', 'encodingLevel = "jsonCompatible";'))

# Disable webview Sentry beforeBreadcrumb initialization when the old hunk was
# moved into the large merged renderer chunk.
merged = ROOT / "webview/assets/async/509236.83f99fbcdc.js"
if merged.exists():
    edit(
        merged,
        lambda s: re.sub(
            r"(\n\s*)(beforeBreadcrumb:)", r"\1enabled: !1,\1\2", s, count=1
        ),
    )

# Remove reject files left by the compatibility patch pass.
for reject in ROOT.rglob("*.rej"):
    reject.unlink(missing_ok=True)
for orig in ROOT.rglob("*.orig"):
    orig.unlink(missing_ok=True)

print("compat-26.1218: applied")
