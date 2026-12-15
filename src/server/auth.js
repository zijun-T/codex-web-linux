"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPasswordAuth = createPasswordAuth;
const node_fs_1 = require("node:fs");
const node_crypto_1 = require("node:crypto");
const COOKIE_NAME = "cw_session";
const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 60_000;
const PUBLIC_PATHS = new Set(["/login", "/api/login", "/api/logout", "/logout", "/favicon.ico", "/favicon.svg", "/manifest.json", "/assets/pwa-icon-512.png"]);
function parseCookie(header, name) {
    if (typeof header !== "string" || header.length === 0)
        return undefined;
    for (const part of header.split(";")) {
        const separator = part.indexOf("=");
        if (separator < 0)
            continue;
        const key = part.slice(0, separator).trim();
        if (key !== name)
            continue;
        try {
            return decodeURIComponent(part.slice(separator + 1).trim());
        }
        catch {
            return undefined;
        }
    }
    return undefined;
}
function sanitizeNext(raw) {
    if (typeof raw !== "string")
        return "/";
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\"))
        return "/";
    return raw;
}
function parsePasswordHash(raw) {
    const parts = raw.trim().split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt")
        return null;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], "hex");
    const hash = Buffer.from(parts[5], "hex");
    if (!Number.isInteger(N) ||
        !Number.isInteger(r) ||
        !Number.isInteger(p) ||
        N <= 0 ||
        r <= 0 ||
        p <= 0 ||
        salt.length === 0 ||
        hash.length !== 64) {
        return null;
    }
    return { N, r, p, salt, hash };
}
function verifyPassword(configured, password) {
    if (!configured)
        return false;
    try {
        const actual = (0, node_crypto_1.scryptSync)(password, configured.salt, configured.hash.length, {
            N: configured.N,
            r: configured.r,
            p: configured.p,
            maxmem: 256 * 1024 * 1024,
        });
        return actual.length === configured.hash.length && (0, node_crypto_1.timingSafeEqual)(actual, configured.hash);
    }
    catch {
        return false;
    }
}
function readConfiguredHash() {
    const fromEnv = process.env.CODEX_WEB_PASSWORD_HASH;
    if (fromEnv && fromEnv.trim().length > 0)
        return fromEnv.trim();
    const filePath = process.env.CODEX_WEB_PASSWORD_HASH_FILE;
    if (filePath) {
        try {
            return (0, node_fs_1.readFileSync)(filePath, "utf8").trim();
        }
        catch (error) {
            console.error(`[auth] failed to read ${filePath}: ${String(error)}`);
        }
    }
    return "";
}
function renderLoginPage(next) {
    const nextLiteral = JSON.stringify(next);
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>登录 · Codex Web</title>
<style>
  :root { color-scheme: light dark; }
  body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif;
    background:#f5f5f5; color:#111; }
  @media (prefers-color-scheme: dark) { body { background:#111; color:#eee; } .card { background:#1c1c1c; } input { background:#111; color:#eee; border-color:#333; } }
  .card { background:#fff; padding:32px 28px; border-radius:14px; box-shadow:0 8px 30px rgba(0,0,0,.12); width:min(340px, 86vw); }
  h1 { margin:0 0 6px; font-size:20px; font-weight:600; }
  p.sub { margin:0 0 22px; font-size:13px; opacity:.6; }
  label { display:block; font-size:13px; margin-bottom:6px; }
  input[type=password] { width:100%; box-sizing:border-box; padding:11px 12px; font-size:16px; border:1px solid #d0d0d0; border-radius:9px; outline:none; }
  input[type=password]:focus { border-color:#777; }
  button { width:100%; margin-top:16px; padding:11px 12px; font-size:15px; border:0; border-radius:9px; background:#111; color:#fff; cursor:pointer; }
  button:disabled { opacity:.5; cursor:default; }
  .err { min-height:18px; margin-top:12px; font-size:13px; color:#d33; }
</style>
</head>
<body>
<form class="card" id="login-form" autocomplete="off">
  <h1>Codex Web</h1>
  <p class="sub">输入访问密码继续</p>
  <label for="password">密码</label>
  <input id="password" name="password" type="password" autofocus autocomplete="current-password" required />
  <button type="submit" id="submit">登录</button>
  <div class="err" id="error" role="alert"></div>
</form>
<script>
  const NEXT = ${nextLiteral};
  const form = document.getElementById("login-form");
  const input = document.getElementById("password");
  const error = document.getElementById("error");
  const submit = document.getElementById("submit");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    submit.disabled = true;
    try {
      const response = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: input.value, next: NEXT }),
      });
      if (response.ok) {
        const data = await response.json().catch(() => ({}));
        location.href = typeof data.next === "string" ? data.next : NEXT;
        return;
      }
      if (response.status === 429) error.textContent = "尝试次数过多，请稍后再试";
      else if (response.status === 401) error.textContent = "密码错误";
      else error.textContent = "登录失败，请重试";
    } catch {
      error.textContent = "网络错误，请重试";
    }
    submit.disabled = false;
    input.select();
  });
</script>
</body>
</html>`;
}
function createPasswordAuth() {
    const configuredHash = parsePasswordHash(readConfiguredHash());
    const enabled = process.env.CODEX_WEB_PASSWORD_HASH !== undefined ||
        process.env.CODEX_WEB_PASSWORD_HASH_FILE !== undefined;
    const ttlMs = (() => {
        const parsed = Number(process.env.CODEX_WEB_SESSION_TTL_MS);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SESSION_TTL_MS;
    })();
    if (enabled && !configuredHash) {
        console.error("[auth] CODEX_WEB_PASSWORD_HASH is set but is not a valid scrypt hash; all logins will fail");
    }
    const sessions = new Map();
    const failures = new Map();
    function cleanupExpired(now) {
        for (const [token, expiresAt] of sessions) {
            if (expiresAt <= now)
                sessions.delete(token);
        }
    }
    function createSession() {
        const now = Date.now();
        cleanupExpired(now);
        const token = `${(0, node_crypto_1.randomUUID)()}${(0, node_crypto_1.randomUUID)()}`.replace(/-/g, "");
        sessions.set(token, now + ttlMs);
        return token;
    }
    function isAuthorized(headers) {
        if (!enabled)
            return true;
        const token = parseCookie(headers.cookie, COOKIE_NAME);
        if (!token)
            return false;
        const expiresAt = sessions.get(token);
        if (expiresAt === undefined)
            return false;
        if (expiresAt <= Date.now()) {
            sessions.delete(token);
            return false;
        }
        return true;
    }
    function cookieFor(token, maxAgeSeconds) {
        return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
    }
    function clientKey(request) {
        const forwarded = request.headers["cf-connecting-ip"];
        if (typeof forwarded === "string" && forwarded.length > 0)
            return forwarded;
        return request.ip;
    }
    function recentlyFailed(key, now) {
        const list = (failures.get(key) ?? []).filter((time) => now - time < FAILURE_WINDOW_MS);
        failures.set(key, list);
        return list.length >= MAX_FAILURES;
    }
    function recordFailure(key, now) {
        const list = (failures.get(key) ?? []).filter((time) => now - time < FAILURE_WINDOW_MS);
        list.push(now);
        failures.set(key, list);
    }
    function clearFailures(key) {
        failures.delete(key);
    }
    return {
        enabled,
        isAuthorized(request) {
            return isAuthorized(request.headers);
        },
        register(app) {
            app.addHook("onRequest", async (request, reply) => {
                if (!enabled)
                    return;
                const path = (request.url ?? "/").split("?")[0] ?? "/";
                if (PUBLIC_PATHS.has(path))
                    return;
                if (isAuthorized(request.headers))
                    return;
                const acceptsHtml = (request.headers.accept ?? "").includes("text/html");
                if (request.method === "GET" && acceptsHtml) {
                    reply
                        .code(302)
                        .header("Location", `/login?next=${encodeURIComponent(request.url ?? "/")}`)
                        .header("Cache-Control", "no-store")
                        .send();
                    return reply;
                }
                reply.code(401).header("Cache-Control", "no-store").send({ error: "Unauthorized" });
                return reply;
            });
            app.get("/login", async (request, reply) => {
                if (!enabled) {
                    reply.code(302).header("Location", "/").send();
                    return reply;
                }
                if (isAuthorized(request.headers)) {
                    reply.code(302).header("Location", "/").send();
                    return reply;
                }
                const query = (request.query ?? {});
                reply
                    .header("Cache-Control", "no-store")
                    .type("text/html; charset=utf-8")
                    .send(renderLoginPage(sanitizeNext(query.next)));
                return reply;
            });
            app.post("/api/login", async (request, reply) => {
                if (!enabled) {
                    reply.code(400).send({ error: "password login is not configured" });
                    return reply;
                }
                const body = (request.body ?? {});
                const password = typeof body.password === "string" ? body.password : "";
                const next = sanitizeNext(body.next);
                const key = clientKey(request);
                const now = Date.now();
                if (recentlyFailed(key, now)) {
                    reply.code(429).header("Retry-After", "60").send({ error: "too many attempts" });
                    return reply;
                }
                if (!verifyPassword(configuredHash, password)) {
                    recordFailure(key, now);
                    reply.code(401).send({ error: "invalid password" });
                    return reply;
                }
                clearFailures(key);
                const token = createSession();
                reply
                    .header("Set-Cookie", cookieFor(token, Math.floor(ttlMs / 1000)))
                    .header("Cache-Control", "no-store")
                    .send({ ok: true, next });
                return reply;
            });
            app.post("/api/logout", async (request, reply) => {
                const token = parseCookie(request.headers.cookie, COOKIE_NAME);
                if (token)
                    sessions.delete(token);
                reply
                    .header("Set-Cookie", cookieFor("", 0))
                    .header("Cache-Control", "no-store")
                    .send({ ok: true });
                return reply;
            });
            app.get("/logout", async (request, reply) => {
                const token = parseCookie(request.headers.cookie, COOKIE_NAME);
                if (token)
                    sessions.delete(token);
                reply
                    .header("Set-Cookie", cookieFor("", 0))
                    .header("Cache-Control", "no-store")
                    .code(302)
                    .header("Location", "/login")
                    .send();
                return reply;
            });
        },
    };
}
//# sourceMappingURL=auth.js.map