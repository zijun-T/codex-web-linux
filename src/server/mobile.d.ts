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
import type { FastifyInstance } from "fastify";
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
export declare class MobileApiError extends Error {
    readonly statusCode: number;
    readonly code: string;
    constructor(statusCode: number, code: string, message?: string);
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
    listThreads(options?: {
        limit?: number;
    }): Promise<MobileThreadSummary[]>;
    getThread(threadId: string): Promise<MobileThreadDetail | null>;
    sendMessage(threadId: string, text: string, options?: {
        clientId?: string;
    }): Promise<{
        turnId: string;
    }>;
    respondApproval(approvalId: string, decision: MobileApprovalDecision, text?: string): Promise<{
        ok: boolean;
        threadId?: string;
    }>;
    listModels(): Promise<MobileModelsResponse>;
    updateSettings?(settings: MobileSettingsPatch): Promise<MobileModelsCurrent>;
    startThread?(options: {
        cwd?: string;
        model?: string;
    }): Promise<{
        threadId: string;
    }>;
    interruptTurn?(threadId: string, turnId?: string): Promise<{
        ok: boolean;
    }>;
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
/**
 * Parse `CODEX_WEB_CHANNELS`: a JSON array of `{id, name, url}`.
 * Invalid entries are ignored (a warning is logged); a missing or malformed
 * value yields an empty list, which makes the caller fall back to the local
 * channel.
 */
export declare function parseChannelsConfig(raw: string | undefined, logger?: MobileLogger): MobileChannel[];
/**
 * Resolve the configured channels for a request and mark the current one by
 * comparing origins. If no configured channel matches the request origin an
 * implicit local channel is appended so the UI always has a current channel.
 */
export declare function resolveChannels(configured: MobileChannel[], origin: string): MobileChannelsResponse;
export declare function defaultMobileRoot(): string;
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
export declare function formatSseChunk(fields: {
    id?: number;
    event?: string;
    data?: unknown;
}): string;
export declare class ThreadEventHub {
    private readonly threads;
    private readonly replayLimit;
    private readonly replayTtlMs;
    private readonly clock;
    private readonly logger;
    constructor(options?: {
        replayLimit?: number;
        replayTtlMs?: number;
        clock?: () => number;
        logger?: MobileLogger;
    });
    private state;
    private prune;
    publish(event: MobileThreadEvent): StoredThreadEvent | null;
    activeTurn(threadId: string): {
        turnId: string;
        text: string;
    } | null;
    pendingApprovals(threadId: string): MobileApproval[];
    threadForApproval(approvalId: string): string | null;
    /**
     * Add an SSE subscriber. Returns the Last-Event-ID handling result so the
     * caller can decide whether a resync snapshot is needed.
     */
    subscribe(threadId: string, lastEventId: number | null, subscriber: Subscriber): {
        replayed: number;
        resync: boolean;
        ready: Record<string, unknown>;
    };
    unsubscribe(threadId: string, subscriber: Subscriber): void;
}
export declare function registerMobileRoutes(app: FastifyInstance, options?: RegisterMobileOptions): MobileModule;
export {};
//# sourceMappingURL=mobile.d.ts.map