/**
 * Single adapter layer between the UI and the /m backend.
 * Endpoints follow README-linux.md §4.17. Shapes are normalized here so the
 * view code never has to care about field aliases.
 */

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code || `HTTP ${status}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code || "http_error";
  }
}

/** True when a JSON response is missing auth and the page should jump to /login. */
export function isUnauthorized(error) {
  return error instanceof ApiError && error.status === 401;
}

async function request(path, options = {}) {
  const { method = "GET", body, signal } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: signal || controller.signal,
    });
  } catch (error) {
    if (error && error.name === "AbortError" && signal) throw error;
    throw new ApiError(0, "network_error", "请求超时或无法连接到服务器");
  } finally {
    clearTimeout(timer);
  }
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json().catch(() => ({}))
    : await response.text().catch(() => "");
  if (!response.ok) {
    const code = payload && typeof payload === "object" ? payload.error : "";
    const message =
      payload && typeof payload === "object" && typeof payload.message === "string"
        ? payload.message
        : "";
    if (response.status === 401) {
      throw new ApiError(401, "unauthorized", "登录已失效");
    }
    throw new ApiError(response.status, code || `http_${response.status}`, message || code || "");
  }
  return payload;
}

function normalizeChannels(payload) {
  const list = Array.isArray(payload?.channels) ? payload.channels : [];
  const currentId = typeof payload?.current === "string" ? payload.current : "";
  const channels = list
    .filter((c) => c && typeof c.id === "string" && typeof c.url === "string")
    .map((c) => ({
      id: c.id,
      name: typeof c.name === "string" && c.name ? c.name : c.id,
      url: c.url.replace(/\/+$/, ""),
      current: c.current === true || (payload?.current === undefined && c.id === currentId),
    }));
  if (!channels.some((c) => c.current) && channels.length === 1) channels[0].current = true;
  return { channels, current: channels.find((c) => c.current)?.id ?? currentId ?? null };
}

function normalizeThread(detail) {
  const root = detail && typeof detail === "object" ? detail : {};
  const thread = root.thread && typeof root.thread === "object" ? root.thread : root;
  const rawMessages = Array.isArray(root.messages)
    ? root.messages
    : Array.isArray(thread.messages)
      ? thread.messages
      : [];
  const rawPending = Array.isArray(root.pending)
    ? root.pending
    : Array.isArray(thread.pending)
      ? thread.pending
      : Array.isArray(thread.pendingApprovals)
        ? thread.pendingApprovals
        : Array.isArray(root.pendingApprovals)
          ? root.pendingApprovals
          : [];
  return {
    id: String(thread.id ?? root.threadId ?? root.id ?? ""),
    title: typeof thread.title === "string" && thread.title.trim() ? thread.title : "未命名会话",
    cwd: typeof thread.cwd === "string" ? thread.cwd.trim() : typeof root.cwd === "string" ? root.cwd.trim() : "",
    activeTurnId: thread.activeTurnId ?? root.activeTurnId ?? null,
    messages: rawMessages
      .filter((m) => m && typeof m === "object")
      .map((m, index) => ({
        id: String(m.id ?? `msg-${index}`),
        role: m.role === "user" ? "user" : m.role === "system" ? "system" : "assistant",
        text: typeof m.text === "string" ? m.text : "",
        ts: Number(m.ts ?? m.createdAt ?? 0) || 0,
        turnId: m.turnId,
      }))
      .filter((m) => m.text.length > 0),
    pending: rawPending
      .filter((p) => p && typeof p.id === "string")
      .map((p) => ({ ...p, state: p.state === "resolved" ? "resolved" : "pending" }))
      .filter((p) => p.state === "pending"),
  };
}

export function createHttpApi() {
  return {
    mode: "live",

    async channels() {
      return normalizeChannels(await request("/m/api/channels"));
    },

    async health() {
      return request("/m/api/health");
    },

    async threads(limit = 50) {
      const payload = await request(`/m/api/threads?limit=${encodeURIComponent(limit)}`);
      const list = Array.isArray(payload?.threads) ? payload.threads : [];
      return list
        .filter((t) => t && typeof t.id === "string")
        .map((t) => ({
          id: t.id,
          title: typeof t.title === "string" && t.title.trim() ? t.title : "未命名会话",
          preview: typeof t.preview === "string" ? t.preview : "",
          cwd: typeof t.cwd === "string" ? t.cwd.trim() : "",
          updatedAt: Number(t.updatedAt ?? t.createdAt ?? 0) || 0,
          status: typeof t.status === "string" ? t.status : "",
        }));
    },

    async thread(id) {
      return normalizeThread(await request(`/m/api/threads/${encodeURIComponent(id)}`));
    },

    async sendMessage(id, text) {
      const payload = await request(`/m/api/threads/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        body: { text },
      });
      return { turnId: String(payload?.turnId ?? "") };
    },

    async approve(id, decision, text) {
      const body = { decision };
      if (typeof text === "string" && text.length > 0) body.text = text;
      return request(`/m/api/approvals/${encodeURIComponent(id)}`, { method: "POST", body });
    },

    async models() {
      const payload = await request("/m/api/models");
      const list = Array.isArray(payload?.models) ? payload.models : [];
      const current = payload?.current && typeof payload.current === "object" ? payload.current : {};
      const currentModel = typeof current.model === "string" ? current.model : "";
      const models = list
        .filter((m) => m && typeof m.id === "string")
        .filter((m) => m.hidden !== true || m.id === currentModel)
        .map((m) => {
          const rawEfforts = Array.isArray(m.efforts)
            ? m.efforts
            : Array.isArray(m.supportedReasoningEfforts)
              ? m.supportedReasoningEfforts.map((e) => (typeof e === "string" ? e : e && (e.reasoningEffort || e.value || e.id)))
              : [];
          return {
            id: m.id,
            label: typeof m.label === "string" && m.label
              ? m.label
              : typeof m.displayName === "string" && m.displayName
                ? m.displayName
                : typeof m.name === "string" && m.name
                  ? m.name
                  : m.id,
            efforts: rawEfforts.filter((e) => typeof e === "string" && e.length > 0),
          };
        });
      return {
        models,
        current: {
          model: currentModel,
          effort: typeof current.effort === "string" ? current.effort : "",
        },
      };
    },

    async saveSettings(patch) {
      const payload = await request("/m/api/settings", { method: "POST", body: patch });
      return { current: payload?.current ?? patch };
    },

    /**
     * Subscribe to a thread's SSE stream. Returns a close function.
     * EventSource handles Last-Event-ID replay on its own.
     */
    stream(threadId, handlers) {
      const source = new EventSource(
        `/m/api/threads/${encodeURIComponent(threadId)}/events`,
      );
      const parse = (event) => {
        try {
          return JSON.parse(event.data || "{}");
        } catch {
          return {};
        }
      };
      const bind = (name, fn) => {
        source.addEventListener(name, (event) => fn(parse(event)));
      };
      source.onopen = () => handlers.onStatus?.("open");
      // The server also names its error frames `error`, so the same event type
      // covers both "connection lost" (no data) and "turn error" (JSON data).
      source.onerror = (event) => {
        if (event && typeof event.data === "string" && event.data.length > 0) {
          handlers.onError?.(parse(event));
          return;
        }
        handlers.onStatus?.("reconnecting");
      };
      bind("ready", (data) => handlers.onReady?.(data));
      bind("delta", (data) => handlers.onDelta?.(data));
      bind("done", (data) => handlers.onDone?.(data));
      bind("approval", (data) => handlers.onApproval?.(data));
      return () => source.close();
    },
  };
}
