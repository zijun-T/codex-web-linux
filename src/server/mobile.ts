/**
 * `/m` lightweight mobile client: static hosting + JSON/SSE API.
 *
 * Design notes:
 * - `/m` and `/m/api/*` are intentionally NOT added to the auth public paths:
 *   the existing onRequest auth hook covers them just like the desktop client.
 * - This module never spawns a codex/app-server process. All data comes from a
 *   MobileAppHostAdapter which is expected to talk to the app-host of the same
 *   codex-web process. When no adapter is attached every data endpoint answers
 *   503 `{ error: "app_host_unavailable" }`.
 * - Realtime updates are delivered with Server-Sent Events. Events are
 *   numbered per thread, buffered in memory (bounded), and can be replayed via
 *   the standard `Last-Event-ID` header or `?since=<id>` query parameter.
 */

import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

export type MobileMessageRole = "user" | "assistant" | "system";

export type MobileChannel = {
  id: string;
  name: string;
  url: string;
  current?: boolean;
};

export type MobileChannelsResponse = {
  channels: MobileChannel[];
  current: string;
};

export type MobileThreadSummary = {
  id: string;
  title: string;
  updatedAt: number;
  preview?: string;
  status?: string;
  [key: string]: unknown;
};

export type MobileMessage = {
  id: string;
  role: MobileMessageRole;
  text: string;
  /** Epoch milliseconds. `createdAt` is kept as an alias of `ts`. */
  ts?: number;
  createdAt?: number;
  turnId?: string;
  [key: string]: unknown;
};

export type MobileApproval = {
  id: string;
  state: "pending" | "resolved";
  kind?: string;
  title?: string;
  command?: string;
  reason?: string;
  decision?: "approve" | "reject";
  text?: string;
  [key: string]: unknown;
};

export type MobileThreadDetail = MobileThreadSummary & {
  messages: MobileMessage[];
  pendingApprovals?: MobileApproval[];
  activeTurnId?: string | null;
  [key: string]: unknown;
};

export type MobileModel = {
  id: string;
  name: string;
  [key: string]: unknown;
};

export type MobileModelsCurrent = {
  model?: string;
  effort?: string;
  [key: string]: unknown;
};

export type MobileModelsResponse = {
  models: MobileModel[];
  current?: MobileModelsCurrent;
};

export type MobileSettingsPatch = {
  model?: string;
  effort?: string;
};

export type MobileEventType = "delta" | "done" | "approval" | "error";

export type MobileThreadEvent = {
  type: MobileEventType;
  threadId: string;
  [key: string]: unknown;
};

export type MobileApprovalDecision = "approve" | "reject";

/**
 * Error that an adapter can throw to produce a specific HTTP response.
 */
export class MobileApiError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message?: string) {
    super(message ?? code);
    this.name = "MobileApiError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Adapter boundary between the `/m` HTTP/SSE surface and the codex app-host.
 *
 * Adapters must not spawn a codex/app-server process. They should reuse the
 * app-host connection owned by the running codex-web process.
 *
 * `subscribe` receives normalized events. The adapter is responsible for
 * mapping app-host notifications to delta/done/approval/error events. It
 * should not emit the `approval` resolved event for `respondApproval`; the
 * mobile route publishes that itself after a successful decision.
 */
export interface MobileAppHostAdapter {
  listThreads(options?: { limit?: number }): Promise<MobileThreadSummary[]>;
  getThread(threadId: string): Promise<MobileThreadDetail | null>;
  sendMessage(
    threadId: string,
    text: string,
    options?: { clientId?: string },
  ): Promise<{ turnId: string }>;
  respondApproval(
    approvalId: string,
    decision: MobileApprovalDecision,
    text?: string,
  ): Promise<{ ok: boolean; threadId?: string }>;
  listModels(): Promise<MobileModelsResponse>;
  updateSettings?(settings: MobileSettingsPatch): Promise<MobileModelsCurrent>;
  startThread?(options: { cwd?: string; model?: string }): Promise<{ threadId: string }>;
  interruptTurn?(threadId: string, turnId?: string): Promise<{ ok: boolean }>;
  subscribe(listener: (event: MobileThreadEvent) => void): () => void;
}

export type MobileLogger = {
  warn?: (message: string, ...args: unknown[]) => void;
  error?: (message: string, ...args: unknown[]) => void;
};

export type RegisterMobileOptions = {
  /** Mobile UI root directory. Defaults to `<repo>/mobile`. */
  mobileRoot?: string;
  /** Raw CODEX_WEB_CHANNELS value; defaults to reading the env var. */
  channelsRaw?: string;
  /** Adapter or lazy adapter getter. May be attached later via module.setAdapter. */
  adapter?: MobileAppHostAdapter | null | (() => MobileAppHostAdapter | null);
  /** Optional cheap check used by /m/api/health; does not attach the adapter. */
  hostAvailable?: () => boolean;
  /** Max time health waits for the upstream host to appear (default 5000ms). */
  healthHostWaitMs?: number;
  /**
   * Right after startup the lazy adapter provider may briefly return null
   * while the upstream host is still initialising. Data requests wait up to
   * this long (default 4000ms) during the first 15s of the server's life.
   */
  adapterWaitMs?: number;
  logger?: MobileLogger;
  heartbeatMs?: number;
  replayLimit?: number;
  replayTtlMs?: number;
  clock?: () => number;
};

export type MobileModule = {
  setAdapter(adapter: MobileAppHostAdapter | null): void;
  getAdapter(): MobileAppHostAdapter | null;
  getChannels(): MobileChannel[];
  dispose(): void;
  /** Exposed for tests / diagnostics. */
  hub: ThreadEventHub;
};

// ---------------------------------------------------------------------------
// channels
// ---------------------------------------------------------------------------

const DEFAULT_CHANNEL_ID = "local";
const DEFAULT_CHANNEL_NAME = "本机";

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function parseHttpUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Parse `CODEX_WEB_CHANNELS`: a JSON array of `{id, name, url}`.
 * Invalid entries are ignored (a warning is logged); a missing or malformed
 * value yields an empty list, which makes the caller fall back to the local
 * channel.
 */
export function parseChannelsConfig(
  raw: string | undefined,
  logger: MobileLogger = console,
): MobileChannel[] {
  if (raw === undefined || raw.trim().length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    logger.warn?.(
      `[mobile] CODEX_WEB_CHANNELS is not valid JSON; using local channel: ${String(error)}`,
    );
    return [];
  }
  if (!Array.isArray(parsed)) {
    logger.warn?.(
      "[mobile] CODEX_WEB_CHANNELS must be a JSON array; using local channel",
    );
    return [];
  }

  const channels: MobileChannel[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of parsed.entries()) {
    if (entry === null || typeof entry !== "object") {
      logger.warn?.(`[mobile] CODEX_WEB_CHANNELS[${index}] is not an object; ignored`);
      continue;
    }
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const url = parseHttpUrl(record.url);
    if (!id || id === "." || id === ".." || !name || !url) {
      logger.warn?.(
        `[mobile] CODEX_WEB_CHANNELS[${index}] needs a non-empty id/name and an http(s) url; ignored`,
      );
      continue;
    }
    if (seen.has(id)) {
      logger.warn?.(`[mobile] duplicate channel id "${id}" in CODEX_WEB_CHANNELS; ignored`);
      continue;
    }
    seen.add(id);
    channels.push({
      id,
      name,
      url: stripTrailingSlashes(url.toString()),
    });
  }
  return channels;
}

function firstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return firstHeaderValue(value[0]);
  if (typeof value !== "string") return undefined;
  const first = value.split(",")[0]?.trim();
  return first && first.length > 0 ? first : undefined;
}

function requestOrigin(request: FastifyRequest): string {
  const forwardedProto = firstHeaderValue(request.headers["x-forwarded-proto"]);
  const protocol =
    forwardedProto === "http" || forwardedProto === "https"
      ? forwardedProto
      : request.protocol === "https"
        ? "https"
        : "http";
  const forwardedHost = firstHeaderValue(request.headers["x-forwarded-host"]);
  const host =
    forwardedHost ??
    firstHeaderValue(request.headers.host) ??
    `${request.hostname}`;
  const origin = parseHttpUrl(`${protocol}://${host}`);
  if (origin) {
    return stripTrailingSlashes(origin.origin);
  }
  // Fall back to a sane local origin if the Host header is malformed.
  return `${protocol}://${host}`;
}

function channelOrigin(url: string): string | null {
  const parsed = parseHttpUrl(url);
  return parsed ? parsed.origin : null;
}

/**
 * Resolve the configured channels for a request and mark the current one by
 * comparing origins. If no configured channel matches the request origin an
 * implicit local channel is appended so the UI always has a current channel.
 */
export function resolveChannels(
  configured: MobileChannel[],
  origin: string,
): MobileChannelsResponse {
  const channels: MobileChannel[] = configured.map((channel) => ({
    ...channel,
    current: false,
  }));
  let currentId: string | null = null;
  for (const channel of channels) {
    if (channelOrigin(channel.url) === origin) {
      channel.current = true;
      currentId = channel.id;
      break;
    }
  }
  if (currentId === null) {
    const local: MobileChannel = {
      id: DEFAULT_CHANNEL_ID,
      name: DEFAULT_CHANNEL_NAME,
      url: origin,
      current: true,
    };
    // Avoid dup ids if the config already used "local" for another origin.
    if (channels.some((channel) => channel.id === local.id)) {
      let suffix = 2;
      while (channels.some((channel) => channel.id === `local-${suffix}`)) {
        suffix += 1;
      }
      local.id = `local-${suffix}`;
    }
    channels.push(local);
    currentId = local.id;
  }
  return { channels, current: currentId };
}

// ---------------------------------------------------------------------------
// static hosting
// ---------------------------------------------------------------------------

const MOBILE_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".manifest": "text/cache-manifest; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export function defaultMobileRoot(): string {
  const override = process.env.CODEX_WEB_MOBILE_DIR?.trim();
  if (override) return path.resolve(override);
  // Compiled file lives in src/server; the mobile UI lives in <repo>/mobile.
  return path.resolve(__dirname, "../../mobile");
}

function safeDecodePath(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

async function readFileIfExists(filePath: string): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
}

function sendJsonError(reply: FastifyReply, statusCode: number, error: string, message?: string) {
  const payload: Record<string, unknown> = { error };
  if (message) payload.message = message;
  return reply.code(statusCode).header("Cache-Control", "no-store").send(payload);
}

// ---------------------------------------------------------------------------
// event hub (SSE fan-out + replay)
// ---------------------------------------------------------------------------

export type StoredThreadEvent = {
  id: number;
  type: MobileEventType;
  data: Record<string, unknown>;
  ts: number;
};

type Subscriber = {
  send: (chunk: string) => void;
  close: () => void;
};

type ThreadState = {
  nextId: number;
  events: StoredThreadEvent[];
  subscribers: Set<Subscriber>;
  activeTurn: { turnId: string; text: string } | null;
  pendingApprovals: Map<string, MobileApproval>;
};

const KNOWN_EVENT_TYPES = new Set<MobileEventType>([
  "delta",
  "done",
  "approval",
  "error",
]);

export function formatSseChunk(fields: {
  id?: number;
  event?: string;
  data?: unknown;
}): string {
  let chunk = "";
  if (fields.id !== undefined) chunk += `id: ${fields.id}\n`;
  if (fields.event) chunk += `event: ${fields.event}\n`;
  if (fields.data !== undefined) {
    chunk += `data: ${JSON.stringify(fields.data)}\n`;
  }
  return `${chunk}\n`;
}

export class ThreadEventHub {
  private readonly threads = new Map<string, ThreadState>();
  private readonly replayLimit: number;
  private readonly replayTtlMs: number;
  private readonly clock: () => number;
  private readonly logger: MobileLogger;

  constructor(options: {
    replayLimit?: number;
    replayTtlMs?: number;
    clock?: () => number;
    logger?: MobileLogger;
  } = {}) {
    this.replayLimit = options.replayLimit ?? 500;
    this.replayTtlMs = options.replayTtlMs ?? 15 * 60 * 1000;
    this.clock = options.clock ?? (() => Date.now());
    this.logger = options.logger ?? console;
  }

  private state(threadId: string): ThreadState {
    let state = this.threads.get(threadId);
    if (!state) {
      state = {
        nextId: 1,
        events: [],
        subscribers: new Set(),
        activeTurn: null,
        pendingApprovals: new Map(),
      };
      this.threads.set(threadId, state);
    }
    return state;
  }

  private prune(state: ThreadState, now: number): void {
    while (
      state.events.length > 0 &&
      (state.events.length > this.replayLimit ||
        now - (state.events[0]?.ts ?? now) > this.replayTtlMs)
    ) {
      state.events.shift();
    }
  }

  publish(event: MobileThreadEvent): StoredThreadEvent | null {
    if (!KNOWN_EVENT_TYPES.has(event.type)) {
      this.logger.warn?.(`[mobile] dropping unknown event type: ${String(event.type)}`);
      return null;
    }
    if (typeof event.threadId !== "string" || event.threadId.length === 0) {
      this.logger.warn?.("[mobile] dropping event without threadId");
      return null;
    }
    const threadId = event.threadId;
    const state = this.state(threadId);
    const now = this.clock();
    this.prune(state, now);

    const data: Record<string, unknown> = { ...event };
    // Avoid leaking the routing key twice in a weird shape; it is already in `data`.
    delete (data as Record<string, unknown>).threadId;
    data.threadId = threadId;
    data.type = event.type;

    if (event.type === "delta") {
      const turnId = typeof event.turnId === "string" ? event.turnId : "";
      const text = typeof event.text === "string" ? event.text : "";
      if (turnId) {
        if (!state.activeTurn || state.activeTurn.turnId !== turnId) {
          state.activeTurn = { turnId, text: "" };
        }
        state.activeTurn.text += text;
      }
    } else if (event.type === "done") {
      const turnId = typeof event.turnId === "string" ? event.turnId : "";
      if (!turnId || state.activeTurn?.turnId === turnId) {
        state.activeTurn = null;
      }
    } else if (event.type === "approval") {
      const id = typeof event.id === "string" ? event.id : "";
      if (id) {
        const approval: MobileApproval = {
          ...(event as unknown as MobileApproval),
          id,
          state: event.state === "resolved" ? "resolved" : "pending",
        };
        if (approval.state === "pending") {
          state.pendingApprovals.set(id, approval);
        } else {
          state.pendingApprovals.delete(id);
        }
      }
    }

    const stored: StoredThreadEvent = {
      id: state.nextId,
      type: event.type,
      data,
      ts: now,
    };
    state.nextId += 1;
    state.events.push(stored);
    this.prune(state, now);

    for (const subscriber of Array.from(state.subscribers)) {
      try {
        subscriber.send(formatSseChunk({ id: stored.id, event: stored.type, data: stored.data }));
      } catch {
        state.subscribers.delete(subscriber);
      }
    }
    return stored;
  }

  activeTurn(threadId: string): { turnId: string; text: string } | null {
    return this.threads.get(threadId)?.activeTurn ?? null;
  }

  pendingApprovals(threadId: string): MobileApproval[] {
    const state = this.threads.get(threadId);
    if (!state) return [];
    return Array.from(state.pendingApprovals.values());
  }

  threadForApproval(approvalId: string): string | null {
    for (const [threadId, state] of this.threads) {
      if (state.pendingApprovals.has(approvalId)) return threadId;
    }
    return null;
  }

  /**
   * Add an SSE subscriber. Returns the Last-Event-ID handling result so the
   * caller can decide whether a resync snapshot is needed.
   */
  subscribe(
    threadId: string,
    lastEventId: number | null,
    subscriber: Subscriber,
  ): { replayed: number; resync: boolean; ready: Record<string, unknown> } {
    const state = this.state(threadId);
    const now = this.clock();
    this.prune(state, now);
    state.subscribers.add(subscriber);

    const lastStoredId = state.nextId - 1;
    const firstStoredId = state.events[0]?.id ?? state.nextId;
    let resync = false;
    const replay: StoredThreadEvent[] = [];

    if (lastEventId === null) {
      resync = true;
    } else if (lastEventId > lastStoredId) {
      resync = true;
    } else if (lastEventId < firstStoredId - 1) {
      resync = true;
    } else {
      for (const stored of state.events) {
        if (stored.id > lastEventId) replay.push(stored);
      }
    }

    const ready: Record<string, unknown> = {
      threadId,
      resync,
      lastEventId: lastStoredId,
      activeTurn: state.activeTurn,
      pendingApprovals: Array.from(state.pendingApprovals.values()),
    };

    try {
      subscriber.send(formatSseChunk({ event: "ready", data: ready }));
      for (const stored of replay) {
        subscriber.send(
          formatSseChunk({ id: stored.id, event: stored.type, data: stored.data }),
        );
      }
    } catch {
      state.subscribers.delete(subscriber);
    }
    return { replayed: replay.length, resync, ready };
  }

  unsubscribe(threadId: string, subscriber: Subscriber): void {
    this.threads.get(threadId)?.subscribers.delete(subscriber);
  }
}

// ---------------------------------------------------------------------------
// route registration
// ---------------------------------------------------------------------------

function errorPayload(error: unknown): { statusCode: number; body: Record<string, unknown> } {
  if (error instanceof MobileApiError) {
    return {
      statusCode: error.statusCode,
      body: { error: error.code, message: error.message },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  if (
    typeof (error as { code?: unknown })?.code === "string" &&
    ((error as { code: string }).code === "app_host_unavailable" ||
      (error as { code: string }).code === "app_host_not_connected")
  ) {
    return {
      statusCode: 503,
      body: { error: "app_host_unavailable", message },
    };
  }
  // Errors coming from the app-host / app-server are upstream failures, not
  // bugs in the mobile layer. Validation and not-found cases are raised as
  // MobileApiError by the adapter/routes.
  return { statusCode: 502, body: { error: "app_host_error", message } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function registerMobileRoutes(
  app: FastifyInstance,
  options: RegisterMobileOptions = {},
): MobileModule {
  const logger = options.logger ?? console;
  const mobileRoot = options.mobileRoot ?? defaultMobileRoot();
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const clock = options.clock ?? (() => Date.now());
  let adapter: MobileAppHostAdapter | null = null;
  let adapterProvider: (() => MobileAppHostAdapter | null) | null =
    typeof options.adapter === "function" ? options.adapter : null;
  let adapterUnsubscribe: (() => void) | null = null;
  let disposed = false;

  const hub = new ThreadEventHub({
    replayLimit: options.replayLimit,
    replayTtlMs: options.replayTtlMs,
    clock,
    logger,
  });

  /**
   * Resolve the adapter lazily: upstream main (which exposes the app-host
   * connection) is only loaded after `registerMobileRoutes` runs, so the
   * provider must be called at request/subscribe time rather than at startup.
   * Failed resolutions are not cached; every data request retries, so /m
   * starts working as soon as the app-host connection is available.
   */
  const startedAt = clock();
  function getAdapter(): MobileAppHostAdapter | null {
    if (adapter) return adapter;
    if (!adapterProvider) return null;
    try {
      const next = adapterProvider();
      if (next) {
        setAdapter(next);
        return adapter;
      }
    } catch (error) {
      logger.warn?.(`[mobile] adapter is not ready yet: ${String(error)}`);
    }
    return null;
  }

  async function resolveAdapter(): Promise<MobileAppHostAdapter | null> {
    const ready = getAdapter();
    if (ready) return ready;
    // Only apply the startup grace period shortly after boot; once the server
    // has been running, a missing host should fail fast with 503.
    if (clock() - startedAt > 15_000) return null;
    const waitMs = options.adapterWaitMs ?? 4000;
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const next = getAdapter();
      if (next) return next;
    }
    return null;
  }

  function detachAdapter(): void {
    if (adapterUnsubscribe) {
      try {
        adapterUnsubscribe();
      } catch (error) {
        logger.warn?.(`[mobile] adapter unsubscribe failed: ${String(error)}`);
      }
      adapterUnsubscribe = null;
    }
  }

  function setAdapter(next: MobileAppHostAdapter | null): void {
    if (disposed) return;
    detachAdapter();
    adapter = next;
    if (next && typeof next.subscribe === "function") {
      try {
        adapterUnsubscribe = next.subscribe((event) => {
          if (disposed) return;
          // Guard against malformed adapter events so one bad event cannot
          // take down the shared event stream.
          if (!isRecord(event) || typeof event.type !== "string") return;
          hub.publish(event as MobileThreadEvent);
        });
      } catch (error) {
        logger.error?.(`[mobile] adapter subscribe failed: ${String(error)}`);
        adapterUnsubscribe = null;
      }
    }
  }

  if (options.adapter && typeof options.adapter !== "function") {
    setAdapter(options.adapter);
  }

  function readChannels(): MobileChannel[] {
    const raw =
      options.channelsRaw !== undefined
        ? options.channelsRaw
        : process.env.CODEX_WEB_CHANNELS;
    return parseChannelsConfig(raw, logger);
  }

  // --- files -----------------------------------------------------------------
  /**
   * Mobile pages are served at `/m` (no trailing slash) and hash-routed, so
   * relative asset URLs in `index.html` need a `<base href="/m/">` to resolve
   * under `/m/` regardless of whether the address bar ends with a slash.
   */
  function injectBaseHref(html: string): string {
    if (/<base[\s>]/i.test(html)) return html;
    const baseTag = '<base href="/m/" />';
    const headOpen = /<head[^>]*>/i.exec(html);
    if (headOpen && headOpen.index !== undefined) {
      const insertAt = headOpen.index + headOpen[0].length;
      return `${html.slice(0, insertAt)}${baseTag}${html.slice(insertAt)}`;
    }
    return `${baseTag}${html}`;
  }

  async function serveIndex(reply: FastifyReply): Promise<FastifyReply> {
    const index = await readFileIfExists(path.join(mobileRoot, "index.html"));
    if (!index) {
      return reply
        .code(503)
        .header("Cache-Control", "no-store")
        .type("text/plain; charset=utf-8")
        .send(
          "mobile UI is not installed (missing mobile/index.html).\n",
        );
    }
    return reply
      .code(200)
      .header("Cache-Control", "no-cache")
      .header("X-Content-Type-Options", "nosniff")
      .type("text/html; charset=utf-8")
      .send(injectBaseHref(index.toString("utf8")));
  }

  async function serveMobileFile(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply> {
    const rawUrl = (request.url ?? "/m").split("?")[0] ?? "/m";
    const decodedPath = safeDecodePath(rawUrl);
    if (decodedPath === null) {
      return reply.code(400).type("text/plain; charset=utf-8").send("Bad Request");
    }

    // Everything strictly under /m/api/ is API; never fall back to HTML there.
    if (decodedPath === "/m/api" || decodedPath.startsWith("/m/api/")) {
      return sendJsonError(reply, 404, "not_found");
    }

    const relative = decodedPath === "/m"
      ? ""
      : decodedPath.startsWith("/m/")
        ? decodedPath.slice(3)
        : "";
    if (relative.includes("\0") || relative.split("/").includes("..")) {
      return reply.code(400).type("text/plain; charset=utf-8").send("Bad Request");
    }

    // /m, /m/, trailing slash routes and SPA routes serve index.html.
    if (relative === "" || relative.endsWith("/")) {
      return serveIndex(reply);
    }

    const resolvedRoot = path.resolve(mobileRoot);
    const filePath = path.resolve(resolvedRoot, relative);
    const insideRoot =
      filePath === resolvedRoot || filePath.startsWith(resolvedRoot + path.sep);
    if (!insideRoot) {
      return reply.code(404).type("text/plain; charset=utf-8").send("Not Found");
    }

    // Do not expose dotfiles over the mobile surface.
    const relFromRoot = path.relative(resolvedRoot, filePath);
    if (relFromRoot.split(path.sep).some((segment) => segment.startsWith("."))) {
      return reply.code(404).type("text/plain; charset=utf-8").send("Not Found");
    }

    const body = await readFileIfExists(filePath);
    if (body) {
      const ext = path.extname(filePath).toLowerCase();
      const isHtml = ext === ".html" || ext === ".htm";
      return reply
        .code(200)
        .header("Cache-Control", isHtml ? "no-cache" : "public, max-age=300")
        .header("X-Content-Type-Options", "nosniff")
        .type(MOBILE_MIME_TYPES[ext] ?? "application/octet-stream")
        .send(body);
    }

    // Missing asset (has a file extension): never answer with index.html,
    // otherwise the browser would try to parse HTML as JS/CSS.
    if (path.extname(relative) !== "") {
      return reply.code(404).type("text/plain; charset=utf-8").send("Not Found");
    }

    // Hash/HTML5 SPA route: fall back to index.html.
    return serveIndex(reply);
  }

  // --- routes: channels ------------------------------------------------------
  app.get("/m/api/channels", async (request, reply) => {
    const configured = readChannels();
    const origin = requestOrigin(request);
    return reply
      .header("Cache-Control", "no-store")
      .send(resolveChannels(configured, origin));
  });

  // --- routes: health --------------------------------------------------------
  app.get("/m/api/health", async (_request, reply) => {
    let appHost = adapter !== null;
    if (options.hostAvailable) {
      // The upstream host services are created asynchronously right after
      // the server starts listening. Give health checks a short grace period
      // instead of reporting a transient false negative.
      const deadline = Date.now() + (options.healthHostWaitMs ?? 5000);
      for (;;) {
        try {
          appHost = options.hostAvailable();
        } catch {
          appHost = false;
        }
        if (appHost || Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    return reply.header("Cache-Control", "no-store").send({
      ok: true,
      appHost,
      adapterAttached: adapter !== null,
    });
  });

  // --- routes: threads -------------------------------------------------------
  app.post("/m/api/threads", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    if (typeof current.startThread !== "function") {
      return sendJsonError(
        reply,
        501,
        "start_thread_not_supported",
        "starting threads is not supported by this app-host adapter",
      );
    }
    const body = isRecord(request.body) ? request.body : {};
    const cwd = typeof body.cwd === "string" ? body.cwd.trim() : "";
    if (cwd.length > 0 && (!cwd.startsWith("/") || cwd.length > 4096)) {
      return sendJsonError(reply, 400, "invalid_cwd", "cwd must be an absolute path");
    }
    const model = typeof body.model === "string" ? body.model.trim() : "";
    try {
      const result = await current.startThread({
        ...(cwd.length > 0 ? { cwd } : {}),
        ...(model.length > 0 ? { model } : {}),
      });
      return reply
        .header("Cache-Control", "no-store")
        .send({ ok: true, threadId: result.threadId });
    } catch (error) {
      const { statusCode, body: errorBody } = errorPayload(error);
      logger.warn?.(`[mobile] startThread failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(errorBody);
    }
  });

  app.get("/m/api/threads", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    const query = (request.query ?? {}) as Record<string, unknown>;
    const rawLimit = typeof query.limit === "string" ? Number(query.limit) : NaN;
    const limit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.floor(rawLimit), 200)
      : undefined;
    try {
      const threads = await current.listThreads(limit !== undefined ? { limit } : undefined);
      return reply.header("Cache-Control", "no-store").send({ threads });
    } catch (error) {
      const { statusCode, body } = errorPayload(error);
      logger.warn?.(`[mobile] listThreads failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(body);
    }
  });

  app.get("/m/api/threads/:id", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    const threadId = (request.params as { id?: string }).id?.trim() ?? "";
    if (!threadId) return sendJsonError(reply, 400, "invalid_thread_id");
    try {
      const thread = await current.getThread(threadId);
      if (!thread) return sendJsonError(reply, 404, "thread_not_found");
      const messages = Array.isArray(thread.messages) ? thread.messages : [];
      // Merge pending approvals known to the event hub (fresher) over the
      // snapshot returned by the adapter.
      const pending = new Map<string, MobileApproval>();
      for (const approval of thread.pendingApprovals ?? []) {
        if (approval && typeof approval.id === "string") pending.set(approval.id, approval);
      }
      for (const approval of hub.pendingApprovals(threadId)) {
        pending.set(approval.id, approval);
      }
      const pendingList = Array.from(pending.values());
      const { messages: _messages, pendingApprovals: _pendingApprovals, ...summary } = thread;
      return reply.header("Cache-Control", "no-store").send({
        // `thread` keeps the full detail (including messages/pending) for
        // clients that read nested fields; top-level aliases match the
        // lightweight client contract.
        thread: { ...summary, messages, pendingApprovals: pendingList, pending: pendingList },
        threadId,
        messages,
        pending: pendingList,
      });
    } catch (error) {
      const { statusCode, body } = errorPayload(error);
      logger.warn?.(`[mobile] getThread(${threadId}) failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(body);
    }
  });

  app.post("/m/api/threads/:id/messages", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    const threadId = (request.params as { id?: string }).id?.trim() ?? "";
    if (!threadId) return sendJsonError(reply, 400, "invalid_thread_id");
    const body = isRecord(request.body) ? request.body : {};
    const text =
      typeof body.text === "string"
        ? body.text
        : typeof body.message === "string"
          ? body.message
          : "";
    if (text.trim().length === 0) {
      return sendJsonError(reply, 400, "empty_message", "text must be a non-empty string");
    }
    if (text.length > 100_000) {
      return sendJsonError(reply, 413, "message_too_large");
    }
    const clientId =
      typeof body.clientId === "string" && body.clientId.trim().length > 0
        ? body.clientId.trim().slice(0, 200)
        : undefined;
    if (hub.activeTurn(threadId)) {
      return sendJsonError(reply, 409, "turn_in_progress");
    }
    try {
      const result = await current.sendMessage(threadId, text, { clientId });
      const turnId =
        typeof result?.turnId === "string" && result.turnId.length > 0
          ? result.turnId
          : `${threadId}:${clock()}`;
      return reply
        .header("Cache-Control", "no-store")
        .send({ ok: true, threadId, turnId });
    } catch (error) {
      const { statusCode, body: errorBody } = errorPayload(error);
      logger.warn?.(`[mobile] sendMessage(${threadId}) failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(errorBody);
    }
  });

  app.post("/m/api/threads/:id/interrupt", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    if (typeof current.interruptTurn !== "function") {
      return sendJsonError(
        reply,
        501,
        "interrupt_not_supported",
        "interrupting turns is not supported by this app-host adapter",
      );
    }
    const threadId = (request.params as { id?: string }).id?.trim() ?? "";
    if (!threadId) return sendJsonError(reply, 400, "invalid_thread_id");
    const body = isRecord(request.body) ? request.body : {};
    const turnId = typeof body.turnId === "string" && body.turnId.trim().length > 0
      ? body.turnId.trim()
      : undefined;
    try {
      await current.interruptTurn(threadId, turnId);
      return reply
        .header("Cache-Control", "no-store")
        .send({ ok: true, threadId, ...(turnId ? { turnId } : {}) });
    } catch (error) {
      const { statusCode, body: errorBody } = errorPayload(error);
      logger.warn?.(`[mobile] interruptTurn(${threadId}) failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(errorBody);
    }
  });

  // --- routes: approvals -----------------------------------------------------
  app.post("/m/api/approvals/:id", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    const approvalId = (request.params as { id?: string }).id?.trim() ?? "";
    if (!approvalId) return sendJsonError(reply, 400, "invalid_approval_id");
    const body = isRecord(request.body) ? request.body : {};
    const rawDecision =
      typeof body.decision === "string"
        ? body.decision
        : typeof body.action === "string"
          ? body.action
          : "";
    let decision: MobileApprovalDecision;
    if (rawDecision === "approve" || rawDecision === "approved" || rawDecision === "accept") {
      decision = "approve";
    } else if (rawDecision === "reject" || rawDecision === "rejected" || rawDecision === "deny") {
      decision = "reject";
    } else {
      return sendJsonError(
        reply,
        400,
        "invalid_decision",
        "decision must be 'approve' or 'reject'",
      );
    }
    const text =
      typeof body.text === "string"
        ? body.text
        : typeof body.answer === "string"
          ? body.answer
          : undefined;
    try {
      const result = await current.respondApproval(approvalId, decision, text);
      const threadId =
        (typeof result?.threadId === "string" && result.threadId) ||
        hub.threadForApproval(approvalId);
      if (threadId) {
        const resolved = {
          id: approvalId,
          state: "resolved" as const,
          decision,
          ...(text !== undefined ? { text } : {}),
        };
        hub.publish({
          type: "approval",
          threadId,
          ...resolved,
          approval: resolved,
        });
      }
      return reply
        .header("Cache-Control", "no-store")
        .send({ ok: true, id: approvalId, decision, ...(threadId ? { threadId } : {}) });
    } catch (error) {
      const { statusCode, body: errorBody } = errorPayload(error);
      logger.warn?.(`[mobile] respondApproval(${approvalId}) failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(errorBody);
    }
  });

  // --- routes: models / settings ---------------------------------------------
  app.get("/m/api/models", async (_request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    try {
      const models = await current.listModels();
      const normalized = (Array.isArray(models?.models) ? models.models : []).map((model) => ({
        ...model,
        name: model.name ?? model.label ?? model.id,
        label: model.label ?? model.name ?? model.id,
      }));
      return reply.header("Cache-Control", "no-store").send({
        models: normalized,
        ...(models?.current ? { current: models.current } : {}),
      });
    } catch (error) {
      const { statusCode, body } = errorPayload(error);
      logger.warn?.(`[mobile] listModels failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(body);
    }
  });

  app.post("/m/api/settings", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    if (typeof current.updateSettings !== "function") {
      return sendJsonError(
        reply,
        501,
        "settings_not_supported",
        "settings are not supported by this app-host adapter",
      );
    }
    const body = isRecord(request.body) ? request.body : {};
    const patch: MobileSettingsPatch = {};
    if (body.model !== undefined) {
      if (typeof body.model !== "string" || body.model.trim().length === 0) {
        return sendJsonError(reply, 400, "invalid_model");
      }
      patch.model = body.model.trim();
    }
    if (body.effort !== undefined) {
      if (typeof body.effort !== "string" || body.effort.trim().length === 0) {
        return sendJsonError(reply, 400, "invalid_effort");
      }
      patch.effort = body.effort.trim();
    }
    if (patch.model === undefined && patch.effort === undefined) {
      return sendJsonError(reply, 400, "empty_settings");
    }
    try {
      const updated = await current.updateSettings(patch);
      return reply.header("Cache-Control", "no-store").send({
        ok: true,
        current: updated ?? { ...patch },
      });
    } catch (error) {
      const { statusCode, body: errorBody } = errorPayload(error);
      logger.warn?.(`[mobile] updateSettings failed: ${String(error)}`);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(errorBody);
    }
  });

  // --- routes: SSE events ----------------------------------------------------
  app.get("/m/api/threads/:id/events", async (request, reply) => {
    const current = await resolveAdapter();
    if (!current) return sendJsonError(reply, 503, "app_host_unavailable");
    const threadId = (request.params as { id?: string }).id?.trim() ?? "";
    if (!threadId) return sendJsonError(reply, 400, "invalid_thread_id");

    try {
      const thread = await current.getThread(threadId);
      if (!thread) return sendJsonError(reply, 404, "thread_not_found");
    } catch (error) {
      const { statusCode, body } = errorPayload(error);
      return reply.code(statusCode).header("Cache-Control", "no-store").send(body);
    }

    const headerId = firstHeaderValue(request.headers["last-event-id"]);
    const query = (request.query ?? {}) as Record<string, unknown>;
    const rawSince =
      headerId ?? (typeof query.since === "string" ? query.since : undefined);
    let lastEventId: number | null = null;
    if (rawSince !== undefined && rawSince !== "") {
      const parsed = Number(rawSince);
      if (Number.isFinite(parsed) && parsed >= 0) lastEventId = Math.floor(parsed);
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    raw.flushHeaders?.();

    let closed = false;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    const subscriber: Subscriber = {
      send(chunk) {
        if (closed || raw.writableEnded || raw.destroyed) {
          throw new Error("stream closed");
        }
        raw.write(chunk);
      },
      close() {
        cleanup();
        try {
          raw.end();
        } catch {
          // ignore
        }
      },
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      hub.unsubscribe(threadId, subscriber);
    };

    request.raw.on("close", cleanup);
    request.raw.on("error", cleanup);
    reply.raw.on("error", cleanup);

    hub.subscribe(threadId, lastEventId, subscriber);

    if (heartbeatMs > 0) {
      heartbeat = setInterval(() => {
        try {
          subscriber.send(": ping\n\n");
        } catch {
          cleanup();
        }
      }, heartbeatMs);
      heartbeat.unref?.();
    }
  });

  // --- static UI -------------------------------------------------------------
  app.get("/m", serveMobileFile);
  app.get("/m/", serveMobileFile);
  app.get("/m/*", serveMobileFile);

  return {
    setAdapter,
    getAdapter,
    getChannels: readChannels,
    hub,
    dispose() {
      if (disposed) return;
      disposed = true;
      detachAdapter();
      adapter = null;
    },
  };
}
