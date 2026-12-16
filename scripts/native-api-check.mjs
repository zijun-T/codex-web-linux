#!/usr/bin/env node
/**
 * Protocol-level compatibility check for the native Android client
 * (android/app/src/main/java/com/zijun/codexmobile). It exercises the same
 * HTTP/JSON + SSE endpoints the app uses against a running codex-web server:
 *
 *   - GET  /m/api/health, /m/api/channels
 *   - GET  /m/api/models, POST /m/api/settings
 *   - GET  /m/api/threads, POST /m/api/threads, GET /m/api/threads/:id
 *   - POST /m/api/threads/:id/messages
 *   - GET  /m/api/threads/:id/events  (SSE: ready/delta/done)
 *   - POST /m/api/threads/:id/interrupt
 *   - POST /m/api/approvals/:id
 *
 * It also asserts the JSON field assumptions made by Models.java
 * (parseThreads / parseThreadDetail / parseModels / parseApproval).
 *
 * The check creates one new thread on the target server and sends one short
 * turn (interrupted as soon as the first delta arrives). Only run it against
 * an isolated/local instance, never against production.
 *
 * Usage:
 *   node scripts/native-api-check.mjs --base http://127.0.0.1:18215
 *   node scripts/native-api-check.mjs --base http://192.0.2.10:8215 --timeout 90
 *
 * Auth: set CODEX_WEB_PASSWORD when the target has password login enabled.
 * Never pass or print a password on the command line.
 */

const args = process.argv.slice(2);

function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  return value !== undefined && !value.startsWith("--") ? value : true;
}

const base = String(flag("base", process.env.CW_LOCAL_URL ?? "http://127.0.0.1:18215")).replace(/\/+$/, "");
const password = process.env.CODEX_WEB_PASSWORD ?? "";
const timeoutMs = Number(flag("timeout", 120_000));
const verbose = Boolean(flag("verbose", false));

const results = [];
let cookie = "";

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const mark = ok === true ? "PASS" : ok === "skip" ? "SKIP" : "FAIL";
  console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ""}`);
}

function debug(...parts) {
  if (verbose) console.error(...parts);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function http(method, path, body, extraHeaders = {}) {
  const headers = { Accept: "application/json", ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  let payload;
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: payload,
    signal: AbortSignal.timeout(30_000),
  });
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) {
    const pair = setCookie.split(";")[0];
    if (pair.includes("=")) cookie = pair;
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON body (e.g. HTML login redirect) — keep null
  }
  debug(`${method} ${path} -> ${response.status} ${text.slice(0, 300)}`);
  return { status: response.status, headers: response.headers, text, json };
}

function expectStatus(name, res, expected) {
  const list = Array.isArray(expected) ? expected : [expected];
  const ok = list.includes(res.status);
  record(name, ok, `HTTP ${res.status}${ok ? "" : ` (expected ${list.join("/")}): ${res.text.slice(0, 200)}`}`);
  return ok;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;

/* ------------------------------------------------------------------ auth */

async function checkAuth() {
  if (!password) {
    record("auth: 401 without session", "skip",
      "no CODEX_WEB_PASSWORD set; local instance has password login disabled");
    return;
  }
  const before = await http("GET", "/m/api/threads?limit=1");
  record("auth: 401 without session", before.status === 401,
    `HTTP ${before.status}${before.json?.error ? ` ${before.json.error}` : ""}`);
  const login = await http("POST", "/api/login", { password });
  record("auth: POST /api/login sets session", login.status === 200 && cookie.length > 0,
    `HTTP ${login.status} cookie=${cookie ? "set" : "missing"}`);
  const wrong = await http("POST", "/api/login", { password: `${password}-wrong` });
  record("auth: wrong password rejected", wrong.status === 401 || wrong.status === 400,
    `HTTP ${wrong.status}`);
  // Re-login to restore the valid cookie wiped by the failed attempt.
  await http("POST", "/api/login", { password });
  const after = await http("GET", "/m/api/threads?limit=1");
  record("auth: session accepted after login", after.status === 200, `HTTP ${after.status}`);
}

/* ---------------------------------------------------------------- health */

async function checkHealthAndChannels() {
  const health = await http("GET", "/m/api/health");
  expectStatus("health: HTTP 200", health, 200);
  record("health: {ok, appHost, adapterAttached}",
    isObject(health.json) && health.json.ok === true &&
      typeof health.json.appHost === "boolean" && typeof health.json.adapterAttached === "boolean",
    JSON.stringify(health.json));

  const channels = await http("GET", "/m/api/channels");
  expectStatus("channels: HTTP 200", channels, 200);
  const ch = channels.json;
  const ok = isObject(ch) && Array.isArray(ch.channels) && ch.channels.length > 0 &&
    isNonEmptyString(ch.current) &&
    ch.channels.every((c) => isObject(c) && isNonEmptyString(c.id) && isNonEmptyString(c.name) &&
      /^https?:\/\//.test(c.url || "") && typeof c.current === "boolean") &&
    ch.channels.some((c) => c.current === true);
  record("channels: {channels:[{id,name,url,current}], current}", ok, JSON.stringify(ch).slice(0, 300));
}

/* ---------------------------------------------------------------- models */

async function checkModels() {
  const res = await http("GET", "/m/api/models");
  if (!expectStatus("models: HTTP 200", res, 200)) return null;
  const j = res.json;
  const ok = isObject(j) && Array.isArray(j.models) && j.models.length > 0 &&
    isObject(j.current) && isNonEmptyString(j.current.model) &&
    typeof j.current.effort === "string" &&
    j.models.every((m) => isObject(m) && isNonEmptyString(m.id) && Array.isArray(m.efforts) &&
      m.efforts.every((e) => typeof e === "string")) &&
    j.models.some((m) => m.id === j.current.model);
  record("models: {current:{model,effort}, models:[{id,label,efforts}]} (Models.parseModels)", ok,
    `current=${j?.current?.model}/${j?.current?.effort} models=${j?.models?.length}`);
  const labels = (j?.models ?? []).map((m) => m.displayName || m.label || m.name || m.id);
  record("models: every model has a display label", labels.every(isNonEmptyString),
    labels.slice(0, 3).join(" | "));
  return j;
}

async function checkSettings(models) {
  const empty = await http("POST", "/m/api/settings", {});
  expectStatus("settings: empty body → 400", empty, 400);
  record("settings: empty body error is empty_settings", empty.json?.error === "empty_settings",
    JSON.stringify(empty.json));

  const bad = await http("POST", "/m/api/settings", { model: 123 });
  expectStatus("settings: non-string model → 400", bad, 400);

  if (!models) return;
  const current = { model: models.current.model, effort: models.current.effort };
  const noop = await http("POST", "/m/api/settings", current);
  const ok = noop.status === 200 && noop.json?.ok === true && isObject(noop.json?.current) &&
    noop.json.current.model === current.model && noop.json.current.effort === current.effort;
  record("settings: idempotent write of current {model,effort} → {ok,current}", ok,
    `HTTP ${noop.status} ${JSON.stringify(noop.json)}`);
}

/* --------------------------------------------------------------- threads */

function checkThreadSummary(t) {
  return isObject(t) && isNonEmptyString(t.id) && typeof t.title === "string" &&
    typeof t.updatedAt === "number";
}

async function checkThreadsList() {
  const res = await http("GET", "/m/api/threads?limit=5");
  if (!expectStatus("threads: GET HTTP 200", res, 200)) return;
  const list = res.json?.threads;
  const ok = Array.isArray(list) && list.length > 0 && list.slice(0, 5).every(checkThreadSummary);
  record("threads: {threads:[{id,title,updatedAt}]} (Models.parseThreads)", ok,
    `count=${Array.isArray(list) ? list.length : "n/a"}`);
  if (Array.isArray(list) && list.length > 0) {
    const sample = list.find((t) => typeof t.title === "string");
    const ms = list.every((t) => t.updatedAt === 0 || t.updatedAt >= 1e11);
    record("threads: updatedAt is epoch milliseconds", ms,
      `sample id=${sample?.id} updatedAt=${sample?.updatedAt} title=${JSON.stringify(sample?.title)}`);
    const sorted = list.every((t, i) => i === 0 || (list[i - 1].updatedAt || 0) >= (t.updatedAt || 0));
    record("threads: sorted by updatedAt desc", sorted,
      `updatedAt=[${list.slice(0, 5).map((t) => t.updatedAt).join(", ")}]`);
    const limited = list.length <= 5;
    record("threads: limit=5 is honored", limited, `count=${list.length}`);
    const cwdSample = list.find((t) => typeof t.cwd === "string" && t.cwd.length > 0);
    record("threads: includes cwd (working directory)", Boolean(cwdSample),
      `cwd=${JSON.stringify(cwdSample?.cwd ?? null)}`);
  }
}

async function createThread() {
  const badCwd = await http("POST", "/m/api/threads", { cwd: "relative/path" });
  expectStatus("threads: POST relative cwd → 400", badCwd, 400);

  const res = await http("POST", "/m/api/threads", {});
  if (!expectStatus("threads: POST new thread → 200", res, 200)) return null;
  const ok = res.json?.ok === true && isNonEmptyString(res.json?.threadId);
  record("threads: POST response {ok, threadId} (Models uses threadId)", ok,
    JSON.stringify(res.json));
  return res.json?.threadId ?? null;
}

async function checkThreadDetail(threadId) {
  const res = await http("GET", `/m/api/threads/${encodeURIComponent(threadId)}`);
  if (!expectStatus("thread detail: HTTP 200", res, 200)) return;
  const j = res.json;
  const ok = isObject(j) && j.threadId === threadId && isObject(j.thread) &&
    j.thread.id === threadId && Array.isArray(j.messages) && Array.isArray(j.pending) &&
    Array.isArray(j.thread.pendingApprovals) && Array.isArray(j.thread.messages) &&
    (Array.isArray(j.thread.pending) || isObject(j.thread.pending));
  record("thread detail: {thread,threadId,messages,pending} + nested thread copies", ok,
    `keys=${Object.keys(j || {}).join(",")}`);
  record("thread detail: new thread has empty messages/pending",
    Array.isArray(j?.messages) && j.messages.length === 0 &&
      Array.isArray(j?.pending) && j.pending.length === 0,
    `messages=${j?.messages?.length} pending=${j?.pending?.length}`);
  const msg = (j?.messages ?? [])[0];
  if (msg) {
    record("thread detail: message roles use user/assistant (Models.Message)",
      ["user", "assistant"].includes(msg.role) && typeof msg.text === "string",
      JSON.stringify(msg).slice(0, 200));
  }
}

async function checkNotFound() {
  const missing = await http("GET", "/m/api/threads/00000000-0000-0000-0000-000000000000");
  expectStatus("thread detail: unknown uuid → 404", missing, 404);

  const invalid = await http("GET", "/m/api/threads/not-a-valid-id!!");
  expectStatus("thread detail: invalid id → 400/404", invalid, [400, 404]);
}

/* -------------------------------------------------------------------- SSE */

/**
 * Opens an SSE stream and returns helpers to await named events.
 * Events look like:
 *   event: delta\nid: 3\ndata: {...}\n\n
 * plus `: ping` comment heartbeats.
 */
async function openSse(threadId, { lastEventId, since } = {}) {
  const headers = { Accept: "text/event-stream", "Cache-Control": "no-store" };
  if (cookie) headers.Cookie = cookie;
  if (lastEventId !== undefined) headers["Last-Event-ID"] = String(lastEventId);
  const params = since !== undefined ? `?since=${encodeURIComponent(since)}` : "";
  const controller = new AbortController();
  const response = await fetch(`${base}/m/api/threads/${encodeURIComponent(threadId)}/events${params}`, {
    headers,
    signal: controller.signal,
  });
  if (response.status !== 200) {
    const text = await response.text();
    return { ok: false, status: response.status, text, close() { controller.abort(); } };
  }
  const events = [];
  const waiters = [];
  let buffer = "";
  let closed = false;

  const dispatch = (event) => {
    events.push(event);
    debug("SSE", JSON.stringify(event).slice(0, 300));
    for (const waiter of [...waiters]) {
      if (waiter.match(event)) {
        waiters.splice(waiters.indexOf(waiter), 1);
        clearTimeout(waiter.timer);
        waiter.resolve(event);
      }
    }
  };

  const pump = (async () => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf("\n\n")) !== -1) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          let name = "message";
          let id;
          const dataLines = [];
          for (const line of block.split("\n")) {
            if (line.startsWith(":")) continue;
            if (line.startsWith("event:")) name = line.slice(6).trim();
            else if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
          }
          if (dataLines.length === 0) continue;
          let data = null;
          try {
            data = JSON.parse(dataLines.join("\n"));
          } catch {
            data = dataLines.join("\n");
          }
          dispatch({ event: name, id, data });
        }
      }
    } catch {
      // aborted or network error — handled by caller timeouts
    } finally {
      closed = true;
    }
  })();

  function waitFor(name, timeout = timeoutMs, predicate = null) {
    const matches = (e) => e.event === name && (predicate === null || predicate(e));
    const existing = events.find(matches);
    if (existing) return Promise.resolve(existing);
    if (closed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const waiter = {
        match: matches,
        resolve,
        timer: setTimeout(() => {
          const i = waiters.indexOf(waiter);
          if (i !== -1) waiters.splice(i, 1);
          resolve(null);
        }, timeout),
      };
      waiters.push(waiter);
    });
  }

  return {
    ok: true,
    status: 200,
    events,
    waitFor,
    async close() {
      controller.abort();
      try {
        await pump;
      } catch {
        // ignore
      }
    },
  };
}

async function checkSseAndMessages(threadId) {
  const sse = await openSse(threadId);
  if (!sse.ok) {
    record("SSE: stream opens (200 text/event-stream)", false, `HTTP ${sse.status} ${sse.text.slice(0, 200)}`);
    return;
  }
  record("SSE: stream opens (200 text/event-stream)", true, "");

  const ready = await sse.waitFor("ready", 10_000);
  const readyOk = Boolean(ready) && ready.id === undefined && ready.data?.threadId === threadId &&
    typeof ready.data?.lastEventId === "number" && typeof ready.data?.resync === "boolean" &&
    Array.isArray(ready.data?.pendingApprovals) &&
    (ready.data?.activeTurn === null || typeof ready.data?.activeTurn === "object");
  record("SSE: ready event {threadId,lastEventId,resync} with no id", readyOk,
    JSON.stringify(ready?.data));

  /* --- turn 1: short completed turn (delta + done + persistence) --------- */
  const shortPrompt = "Reply with exactly: native-api-check-ok. Do not use tools.";
  const sent1 = await http("POST", `/m/api/threads/${encodeURIComponent(threadId)}/messages`, {
    text: shortPrompt,
  });
  if (!expectStatus("messages: POST text → 200", sent1, 200)) {
    await sse.close();
    return;
  }
  record("messages: response {ok, threadId, turnId}",
    sent1.json?.ok === true && sent1.json?.threadId === threadId && isNonEmptyString(sent1.json?.turnId),
    JSON.stringify(sent1.json));

  const turn1 = sent1.json?.turnId;
  const done1 = await sse.waitFor("done", timeoutMs, (e) => e.data?.turnId === turn1);
  if (!done1) {
    record("SSE: completed turn emits done within timeout", false,
      `no done within ${timeoutMs} ms (model may be slow/unavailable); turnId=${turn1}`);
    // Best-effort cleanup so the thread is not left with an active turn.
    const cleanup = await http("POST", `/m/api/threads/${encodeURIComponent(threadId)}/interrupt`, {
      turnId: turn1,
    });
    console.log(`[INFO] cleanup interrupt after timeout: HTTP ${cleanup.status} ${JSON.stringify(cleanup.json)}`);
    await sse.close();
    return;
  }
  const doneOk = done1.data?.type === "done" && done1.data?.threadId === threadId &&
    done1.data?.status === "completed" && typeof done1.id === "string";
  record("SSE: done {type,threadId,status=completed} with event id", doneOk,
    `id=${done1.id} ${JSON.stringify(done1.data).slice(0, 200)}`);
  if (done1.data?.status !== "completed") {
    record("completed turn for persistence/interrupt stage", "skip",
      `first turn ended with status=${done1.data?.status}`);
    await sse.close();
    return;
  }

  const deltas1 = sse.events.filter((e) => e.event === "delta");
  const firstDelta = deltas1[0];
  const deltaOk = Boolean(firstDelta) && firstDelta.data?.type === "delta" &&
    firstDelta.data?.threadId === threadId && isNonEmptyString(firstDelta.data?.text) &&
    isNonEmptyString(firstDelta.data?.turnId) && typeof firstDelta.id === "string";
  record("SSE: delta {type,threadId,turnId,text} with event id", deltaOk,
    firstDelta ? `id=${firstDelta.id} ${JSON.stringify(firstDelta.data).slice(0, 140)}` : "no delta seen");
  const streamed1 = deltas1.map((e) => e.data?.text ?? "").join("");
  record("SSE: delta accumulation is non-empty", streamed1.length > 0,
    `${deltas1.length} deltas, ${streamed1.length} chars`);

  // Thread detail after a completed turn: both roles persisted.
  const detail1 = await http("GET", `/m/api/threads/${encodeURIComponent(threadId)}`);
  if (detail1.status === 200) {
    const messages = detail1.json?.messages ?? [];
    const assistant = messages.filter((m) => m.role === "assistant");
    record("thread detail: user + assistant messages persisted after completed turn",
      messages.some((m) => m.role === "user" && m.text === shortPrompt) && assistant.length > 0,
      `messages=${messages.map((m) => `${m.role}:${String(m.text).length}`).join(",")}`);
    record("thread detail: assistant message keys {id,role,text} (Models.Message)",
      assistant.length > 0 && assistant.every((m) =>
        typeof m.id === "string" && isNonEmptyString(m.role) && typeof m.text === "string"),
      JSON.stringify(assistant[0] ?? null).slice(0, 160));
    record("thread detail: title populated after first message",
      isNonEmptyString(detail1.json?.thread?.title ?? detail1.json?.title ?? ""),
      `title=${JSON.stringify(detail1.json?.thread?.title ?? detail1.json?.title)}`);
  }

  /* --- turn 2: long turn, 409 while active, interrupt with turnId -------- */
  // The model occasionally fails a turn before emitting any delta (upstream
  // tool-schema error in some environments). Retry with another prompt so the
  // interrupt/409 protocol checks can still run; report the upstream failure.
  const longPrompts = [
    "Count from 1 to 300 slowly, one number per line.",
    "Write a detailed 200-word description of how clouds form.",
    "List the numbers from 1 to 200, one per line.",
  ];
  let turnId = null;
  let delta2 = null;
  let sent2 = null;
  for (let attempt = 0; attempt < longPrompts.length && !delta2; attempt++) {
    const prompt = longPrompts[attempt];
    sent2 = await http("POST", `/m/api/threads/${encodeURIComponent(threadId)}/messages`, {
      text: prompt,
    });
    if (!expectStatus(`messages: long turn POST #${attempt + 1} → 200`, sent2, 200)) break;
    turnId = sent2.json?.turnId;
    record(`messages: long turn #${attempt + 1} response {ok, threadId, turnId}`,
      sent2.json?.ok === true && sent2.json?.threadId === threadId && isNonEmptyString(turnId),
      JSON.stringify(sent2.json));
    if (!isNonEmptyString(turnId)) break;

    const deadline = Date.now() + timeoutMs;
    let endedEarly = null;
    while (Date.now() < deadline) {
      delta2 = sse.events.find((e) => e.event === "delta" && e.data?.turnId === turnId);
      if (delta2) break;
      endedEarly = sse.events.find((e) => (e.event === "done" || e.event === "error") &&
        e.data?.turnId === turnId);
      if (endedEarly) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!delta2) {
      console.log(`[INFO] long turn #${attempt + 1} ended before any delta: ` +
        `${endedEarly ? `${endedEarly.event} ${JSON.stringify(endedEarly.data).slice(0, 240)}` : "timeout"}`);
    }
  }
  record("SSE: delta for long turn received", Boolean(delta2),
    delta2 ? `id=${delta2.id} text=${JSON.stringify(delta2.data?.text).slice(0, 60)}` : "none (see INFO)");
  if (!delta2) {
    await sse.close();
    return;
  }

  // A second message while the turn is active must be rejected with 409.
  const conflict = await http("POST", `/m/api/threads/${encodeURIComponent(threadId)}/messages`, {
    text: "should be rejected",
  });
  expectStatus("messages: concurrent send → 409", conflict, 409);
  record("messages: concurrent send error is turn_in_progress",
    conflict.json?.error === "turn_in_progress", JSON.stringify(conflict.json));

  // Interrupt using the turnId returned by POST /messages (what the app does).
  const interrupt = await http("POST", `/m/api/threads/${encodeURIComponent(threadId)}/interrupt`, {
    turnId,
  });
  const interruptOk = interrupt.status === 200 && interrupt.json?.ok === true &&
    interrupt.json?.threadId === threadId;
  record("interrupt: POST {turnId} → {ok,threadId,turnId}", interruptOk,
    `HTTP ${interrupt.status} ${JSON.stringify(interrupt.json)}`);

  const done2 = await sse.waitFor("done", 30_000, (e) => e.data?.turnId === turnId);
  if (done2) {
    const doneOk = done2.data?.type === "done" && done2.data?.threadId === threadId &&
      isNonEmptyString(done2.data?.status) && typeof done2.id === "string";
    record("SSE: done after interrupt has type/threadId/status/id", doneOk,
      `id=${done2.id} ${JSON.stringify(done2.data).slice(0, 200)}`);
    record("SSE: interrupted turn resolves with status interrupted",
      done2.data?.status === "interrupted", `status=${done2.data?.status}`);
  } else {
    record("SSE: done event received after interrupt", false, "no matching done within 30 s");
  }

  const lastDoneId = done2?.id;
  await sse.close();

  // After the turn ends, a second interrupt without turnId should be 409.
  const again = await http("POST", `/m/api/threads/${encodeURIComponent(threadId)}/interrupt`, {});
  if (again.status === 409 && again.json?.error === "no_active_turn") {
    record("interrupt: no active turn ({} body) → 409 no_active_turn", true, JSON.stringify(again.json));
  } else {
    record("interrupt: no active turn ({} body) → 409 no_active_turn", false,
      `HTTP ${again.status} ${JSON.stringify(again.json)} ` +
      "(Android must send a turnId, or adapter must map the app-server error to 409)");
  }

  // Informational: partial assistant text after an early interrupt may not be
  // persisted by app-server; the SSE deltas remain the source of truth.
  const detail2 = await http("GET", `/m/api/threads/${encodeURIComponent(threadId)}`);
  if (detail2.status === 200) {
    const roles = (detail2.json?.messages ?? []).map((m) => `${m.role}:${String(m.text).length}`);
    console.log(`[INFO] thread detail after early interrupt: messages=${roles.join(",") || "none"}`);
  }

  // Reconnect replay: Last-Event-ID of done yields ready without replaying done.
  if (lastDoneId) {
    const replay = await openSse(threadId, { lastEventId: lastDoneId });
    if (replay.ok) {
      const r = await replay.waitFor("ready", 8000);
      const replayedDone = replay.events.some((e) => e.event === "done");
      const ok = Boolean(r) && r.data?.threadId === threadId &&
        typeof r.data?.lastEventId === "number" && r.data?.resync === false && !replayedDone;
      record("SSE: reconnect with Last-Event-ID → ready (no duplicate events)", ok,
        JSON.stringify(r?.data));
      await replay.close();
    } else {
      record("SSE: reconnect with Last-Event-ID → ready (no duplicate events)", false,
        `HTTP ${replay.status}`);
    }
  }
}

/* -------------------------------------------------------------- approvals */

async function checkApprovals() {
  const bad = await http("POST", "/m/api/approvals/nonexistent-approval-id", { decision: "maybe" });
  expectStatus("approvals: invalid decision → 400", bad, 400);
  record("approvals: invalid decision error is invalid_decision",
    bad.json?.error === "invalid_decision", JSON.stringify(bad.json));

  const missing = await http("POST", "/m/api/approvals/nonexistent-approval-id", { decision: "approve" });
  expectStatus("approvals: unknown id → 404", missing, 404);
  record("approvals: unknown id error is approval_not_found",
    missing.json?.error === "approval_not_found", JSON.stringify(missing.json));

  const reject = await http("POST", "/m/api/approvals/nonexistent-approval-id", { decision: "reject", text: "no" });
  expectStatus("approvals: reject on unknown id → 404", reject, 404);

  record("approvals: live pending approval card", "skip",
    "local CODEX_HOME uses approval_policy=never; can only verify 400/404 without a real requestApproval");
}

/* ------------------------------------------------------------------- main */

async function main() {
  console.log(`native-api-check against ${base}`);
  console.log(`timeout=${timeoutMs}ms auth=${password ? "password" : "none"}\n`);
  try {
    const health = await fetch(`${base}/m/api/health`, { signal: AbortSignal.timeout(10_000) });
    if (!health.ok) throw new Error(`health HTTP ${health.status}`);
  } catch (error) {
    console.error(`cannot reach ${base}: ${error.message}`);
    process.exit(2);
  }

  await checkAuth();
  await checkHealthAndChannels();
  const models = await checkModels();
  await checkSettings(models);
  await checkThreadsList();
  const threadId = await createThread();
  if (threadId) {
    await checkThreadDetail(threadId);
    await checkNotFound();
    await checkSseAndMessages(threadId);
  } else {
    record("thread flow", false, "could not create a thread; skipped detail/SSE/interrupt checks");
  }
  await checkApprovals();

  const failed = results.filter((r) => r.ok === false);
  const skipped = results.filter((r) => r.ok === "skip");
  const passed = results.filter((r) => r.ok === true);
  console.log(`\nsummary: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
  if (failed.length > 0) {
    console.log("failures:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
  }
  if (threadId) console.log(`thread used for the live turn: ${threadId}`);
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("native-api-check crashed:", error);
  process.exit(2);
});
