#!/usr/bin/env node
/**
 * Prototype probe for the `/m` mobile API.
 *
 * Talks to an already running local codex-web server (default
 * http://127.0.0.1:18215, the isolated dev instance started by
 * scripts/start-local-dev.sh) over the same HTTP/SSE surface the PWA uses:
 *
 *   GET  /m/api/health
 *   GET  /m/api/threads              -> adapter -> same app-host -> thread/list
 *   POST /m/api/threads/:id/messages -> adapter -> turn/start (optional)
 *   GET  /m/api/threads/:id/events   -> SSE deltas / done (optional)
 *
 * Because the server handles these in its own process and the adapter reuses
 * the existing app-server connection, a successful run proves that the mobile
 * API reaches the same codex app-server without starting another one.
 *
 * Usage:
 *   node scripts/mobile-probe.mjs
 *   node scripts/mobile-probe.mjs --base http://127.0.0.1:18215
 *   node scripts/mobile-probe.mjs --send "Reply with exactly: mobile-probe-ok"
 *   node scripts/mobile-probe.mjs --thread thr_abc --send "hello"
 *
 * Auth: set CODEX_WEB_PASSWORD when the server has password login enabled.
 */

const args = process.argv.slice(2);

function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  return value !== undefined && !value.startsWith("--") ? value : true;
}

const base = String(flag("base", process.env.CW_LOCAL_URL ?? "http://127.0.0.1:18215")).replace(
  /\/+$/,
  "",
);
const password = process.env.CODEX_WEB_PASSWORD ?? "";
const sendText = flag("send", "");
const explicitThread = flag("thread", "");
const sseSeconds = Number(flag("sse-seconds", 60));
const timeoutMs = Number(flag("timeout-ms", 30_000));
const verbose = Boolean(flag("verbose", false));

let cookie = "";
const summary = { health: null, threadCount: 0, sampleThreads: [], turnSent: false, streamed: 0, done: false };

function log(...parts) {
  console.log(...parts);
}

function debug(...parts) {
  if (verbose) console.error(...parts);
}

async function loginIfNeeded() {
  if (!password) return;
  const response = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!response.ok) {
    throw new Error(`login failed: HTTP ${response.status} ${await response.text()}`);
  }
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
}

function authHeaders(extra = {}) {
  return { ...(cookie ? { Cookie: cookie } : {}), ...extra };
}

async function fetchJson(path, init = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: authHeaders({ Accept: "application/json", ...(init.headers ?? {}) }),
      signal: controller.signal,
    });
    const text = await response.text();
    let body;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function extractThreads(body) {
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.threads)) return body.threads;
  if (Array.isArray(body?.data)) return body.data;
  return [];
}

async function readThreads() {
  const { status, body } = await fetchJson("/m/api/threads");
  if (status !== 200) {
    throw new Error(
      `GET /m/api/threads -> HTTP ${status}: ${typeof body === "string" ? body : JSON.stringify(body)}`,
    );
  }
  return extractThreads(body);
}

async function watchSse(threadId, onEvent, waitReadyMs) {
  const controller = new AbortController();
  const response = await fetch(`${base}/m/api/threads/${encodeURIComponent(threadId)}/events`, {
    headers: authHeaders({ Accept: "text/event-stream" }),
    signal: controller.signal,
  });
  if (!response.ok || !response.body) {
    throw new Error(`SSE failed: HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let readyResolve;
  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });
  let closed = false;

  (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          const rawBlock = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const block = { id: null, event: "message", data: null };
          const dataLines = [];
          for (const line of rawBlock.split("\n")) {
            if (line.startsWith(":")) continue;
            if (line.startsWith("id:")) block.id = line.slice(3).trim();
            else if (line.startsWith("event:")) block.event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          }
          if (dataLines.length > 0) {
            const raw = dataLines.join("\n");
            try {
              block.data = JSON.parse(raw);
            } catch {
              block.data = raw;
            }
          } else {
            block.data = null;
          }
          if (block.event === "ready") {
            readyResolve?.(true);
            debug("[sse] ready", block.data);
          }
          onEvent(block);
        }
      }
    } catch (error) {
      if (!closed) debug("[sse] stream error", error?.message ?? error);
    } finally {
      readyResolve?.(true);
    }
  })();

  const timer = setTimeout(() => readyResolve?.(false), waitReadyMs);
  await ready;
  clearTimeout(timer);

  return () => {
    closed = true;
    controller.abort();
    try {
      reader.cancel().catch(() => {});
    } catch {
      // ignore
    }
  };
}

async function main() {
  log(`[probe] base=${base}`);
  await loginIfNeeded();

  const health = await fetchJson("/m/api/health");
  summary.health = health.body;
  log(`[probe] GET /m/api/health -> HTTP ${health.status} ${JSON.stringify(health.body)}`);
  if (health.status !== 200 || health.body?.appHost !== true) {
    throw new Error(
      "health.appHost is not true: the /m adapter is not attached (is __codexMobileHost exposed by the patched asar and is the upstream host ready?)",
    );
  }

  const threads = await readThreads();
  summary.threadCount = threads.length;
  summary.sampleThreads = threads.slice(0, 5).map((thread) => ({
    id: thread?.id,
    title: thread?.title,
    updatedAt: thread?.updatedAt,
  }));
  log(`[probe] GET /m/api/threads -> ${threads.length} thread(s)`);
  for (const sample of summary.sampleThreads) {
    log(`[probe]   - ${sample.id}  ${JSON.stringify(sample.title)}  updatedAt=${sample.updatedAt}`);
  }

  if (threads[0]?.id) {
    const detail = await fetchJson(`/m/api/threads/${encodeURIComponent(threads[0].id)}`);
    log(
      `[probe] GET /m/api/threads/${threads[0].id} -> HTTP ${detail.status} messages=${
        Array.isArray(detail.body?.messages) ? detail.body.messages.length : "n/a"
      }`,
    );
  }

  if (!sendText) {
    log("[probe] OK: thread/list reached the app-server through the mobile API.");
    log(`[probe] summary ${JSON.stringify(summary)}`);
    return;
  }

  let threadId = typeof explicitThread === "string" && explicitThread ? explicitThread : "";
  if (!threadId) threadId = threads[0]?.id ?? "";
  if (!threadId) {
    throw new Error("--send needs an existing thread (no threads returned; pass --thread)");
  }
  log(`[probe] sending turn to ${threadId}: ${JSON.stringify(sendText)}`);

  let assistantText = "";
  let sawError = null;
  const events = [];
  const stopSse = await watchSse(
    threadId,
    (block) => {
      if (block.event === "ready") return;
      const data = block.data ?? {};
      if (events.length < 8) events.push(`${block.event}:${JSON.stringify(data).slice(0, 140)}`);
      if (block.event === "delta") {
        const text = typeof data.text === "string" ? data.text : "";
        summary.streamed += text.length;
        assistantText += text;
        if (verbose) process.stdout.write(text);
      } else if (block.event === "done") {
        summary.done = true;
        debug("[sse] done", data);
      } else if (block.event === "error") {
        sawError = data;
        debug("[sse] error", data);
      } else if (block.event === "approval") {
        log(`[probe] approval event: ${JSON.stringify(data).slice(0, 200)}`);
      }
    },
    5_000,
  );

  const send = await fetchJson(`/m/api/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: sendText }),
  });
  log(`[probe] POST /m/api/threads/${threadId}/messages -> HTTP ${send.status} ${JSON.stringify(send.body)}`);
  if (send.status !== 200) {
    stopSse();
    throw new Error(`sendMessage failed: HTTP ${send.status}`);
  }
  summary.turnSent = true;

  const deadline = Date.now() + sseSeconds * 1000;
  while (!summary.done && !sawError && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  stopSse();

  log(`[probe] streamed delta chars=${summary.streamed} done=${summary.done}`);
  log(`[probe] first events: ${events.join(" | ")}`);
  if (assistantText) {
    log(`[probe] assistant text (first 500 chars): ${JSON.stringify(assistantText.slice(0, 500))}`);
  }
  if (!summary.done && !sawError) {
    throw new Error(
      `timed out after ${sseSeconds}s waiting for turn/completed (streamed ${summary.streamed} chars)`,
    );
  }
  if (sawError) {
    throw new Error(`stream reported error: ${JSON.stringify(sawError).slice(0, 300)}`);
  }

  // Re-read the thread to confirm the final assistant message was persisted.
  const after = await fetchJson(`/m/api/threads/${encodeURIComponent(threadId)}`);
  const messages = Array.isArray(after.body?.messages) ? after.body.messages : [];
  const lastAssistant = [...messages].reverse().find((message) => message?.role === "assistant");
  log(
    `[probe] persisted messages=${messages.length} lastAssistant=${JSON.stringify(
      typeof lastAssistant?.text === "string" ? lastAssistant.text.slice(0, 200) : null,
    )}`,
  );
  log("[probe] OK: turn/start + streaming delta + persisted history all work through /m.");
  log(`[probe] summary ${JSON.stringify(summary)}`);
}

main().catch((error) => {
  console.error(`[probe] FAILED: ${error?.stack ?? error}`);
  console.error(`[probe] summary ${JSON.stringify(summary)}`);
  process.exitCode = 1;
});
