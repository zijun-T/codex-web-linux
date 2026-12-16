"use strict";
/**
 * Bridges the `/m` HTTP/SSE API (`mobile.ts`) to the codex app-server
 * connection that already lives in this process.
 *
 * The codex-web server main process and the upstream Electron main bundle run
 * in the same Node process. The upstream host services own the single
 * app-server connection through `appServerConnectionRegistry`; the small
 * `patches/app-host-mobile-bridge.patch` exposes that object as
 * `globalThis.__codexMobileHost`. Nothing here spawns a codex process.
 *
 * See docs/mobile-api-design.md for the protocol notes.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.createMobileHostAdapter = createMobileHostAdapter;
exports.isMobileHostAvailable = isMobileHostAvailable;
exports.attachMobileHostAdapter = attachMobileHostAdapter;
const mobile_1 = require("./mobile");
const NOTIFICATION_METHODS = [
    "item/agentMessage/delta",
    "item/plan/delta",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/textDelta",
    "item/commandExecution/outputDelta",
    "item/started",
    "item/completed",
    "turn/started",
    "turn/completed",
    "serverRequest/resolved",
    "error",
];
const SERVER_REQUEST_METHODS = [
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/permissions/requestApproval",
    "item/tool/requestUserInput",
];
function getLocalConnection() {
    const host = globalThis.__codexMobileHost;
    const connection = host?.appServerConnectionRegistry?.getConnection?.("local");
    if (!connection || typeof connection.sendAppServerRequest !== "function") {
        throw new mobile_1.MobileApiError(503, "app_host_unavailable", "app-host connection is not available yet");
    }
    return connection;
}
function tryGetLocalConnection() {
    try {
        return getLocalConnection();
    }
    catch {
        return null;
    }
}
function toMillis(value) {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
    }
    if (typeof value === "string" && value.trim().length > 0) {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed))
            return parsed;
    }
    return undefined;
}
function pickString(...values) {
    for (const value of values) {
        if (typeof value === "string" && value.trim().length > 0)
            return value;
    }
    return "";
}
function textFromContent(content) {
    if (typeof content === "string")
        return content;
    if (Array.isArray(content)) {
        return content
            .map((part) => {
            if (typeof part === "string")
                return part;
            if (part && typeof part === "object") {
                const record = part;
                if (typeof record.text === "string")
                    return record.text;
                if (typeof record.value === "string")
                    return record.value;
            }
            return "";
        })
            .join("");
    }
    if (content && typeof content === "object") {
        const record = content;
        if (typeof record.text === "string")
            return record.text;
    }
    return "";
}
function normalizeItem(item, turnId, index) {
    if (!item || typeof item !== "object")
        return null;
    const type = typeof item.type === "string" ? item.type : "";
    const id = pickString(item.id, `${turnId ?? "turn"}:${index}`);
    if (type === "userMessage") {
        const text = pickString(textFromContent(item.content), typeof item.text === "string" ? item.text : "");
        if (!text)
            return null;
        const timestamp = item.createdAt != null || item.ts != null
            ? toMillis(item.createdAt ?? item.ts)
            : undefined;
        return {
            id,
            role: "user",
            text,
            ...(turnId ? { turnId } : {}),
            ...(timestamp !== undefined ? { createdAt: timestamp, ts: timestamp } : {}),
        };
    }
    if (type === "agentMessage") {
        const text = pickString(typeof item.text === "string" ? item.text : "", textFromContent(item.content));
        const timestamp = item.createdAt != null || item.ts != null
            ? toMillis(item.createdAt ?? item.ts)
            : undefined;
        return {
            id,
            role: "assistant",
            text,
            ...(turnId ? { turnId } : {}),
            ...(timestamp !== undefined ? { createdAt: timestamp, ts: timestamp } : {}),
        };
    }
    // Reasoning / command / file change / plan items are intentionally not
    // rendered as chat messages in the lightweight client for now.
    return null;
}
function normalizeThreadSummary(thread) {
    const id = pickString(thread?.id, thread?.threadId);
    const preview = pickString(typeof thread?.preview === "string" ? thread.preview : "", typeof thread?.preview?.text === "string" ? thread.preview.text : "", typeof thread?.firstUserMessage === "string" ? thread.firstUserMessage : "");
    // Thread lists often have no title yet (title is null until the app-server
    // names the thread); fall back to the first user message preview like the
    // desktop sidebar does.
    const title = pickString(thread?.title, thread?.name, preview, "未命名会话");
    const updatedAt = toMillis(thread?.updatedAt) ?? toMillis(thread?.recencyAt) ?? toMillis(thread?.createdAt) ?? 0;
    const status = typeof thread?.status === "string"
        ? thread.status
        : typeof thread?.status?.type === "string"
            ? thread.status.type
            : undefined;
    return {
        ...thread,
        id,
        title,
        updatedAt,
        ...(preview ? { preview } : {}),
        ...(status ? { status } : {}),
    };
}
function approvalKindForMethod(method) {
    switch (method) {
        case "item/commandExecution/requestApproval":
            return "command";
        case "item/fileChange/requestApproval":
            return "fileChange";
        case "item/permissions/requestApproval":
            return "permissions";
        case "item/tool/requestUserInput":
            return "userInput";
        default:
            return method;
    }
}
function approvalFromRequest(request) {
    const params = (request.params ?? {});
    const kind = approvalKindForMethod(request.method);
    const title = kind === "command"
        ? "请求执行命令"
        : kind === "fileChange"
            ? "请求修改文件"
            : kind === "permissions"
                ? "请求权限"
                : kind === "userInput"
                    ? "需要你的回答"
                    : request.method;
    return {
        id: String(request.id),
        state: "pending",
        kind,
        title,
        ...(typeof params.reason === "string" ? { reason: params.reason } : {}),
        ...(typeof params.command === "string" ? { command: params.command } : {}),
        ...(Array.isArray(params.command) ? { command: params.command.join(" ") } : {}),
        ...(typeof params.cwd === "string" ? { cwd: params.cwd } : {}),
        ...(typeof params.itemId === "string" ? { itemId: params.itemId } : {}),
        ...(typeof params.turnId === "string" ? { turnId: params.turnId } : {}),
        ...(params.questions != null ? { questions: params.questions } : {}),
        ...(params.permissions != null ? { permissions: params.permissions } : {}),
    };
}
function resultForDecision(pending, decision, text) {
    if (pending.method === "item/tool/requestUserInput") {
        const answers = {};
        const questions = pending.questions ?? [];
        const questionIds = questions
            .map((question) => question.id)
            .filter((id) => typeof id === "string" && id.length > 0);
        if (questionIds.length === 0) {
            answers.default = { answers: [text ?? (decision === "approve" ? "ok" : "")] };
        }
        else {
            for (const questionId of questionIds) {
                answers[questionId] = { answers: [text ?? ""] };
            }
        }
        return { answers };
    }
    return {
        decision: decision === "approve"
            ? "accept"
            : "decline",
    };
}
function createMobileHostAdapter() {
    const pendingApprovals = new Map();
    const pendingByThread = new Map();
    const activeTurns = new Map();
    const listeners = new Set();
    let lastModelsCurrent;
    let disposed = false;
    function emit(event) {
        for (const listener of Array.from(listeners)) {
            try {
                listener(event);
            }
            catch {
                // A failing listener must not break the notification pump.
            }
        }
    }
    function notifyThreads() {
        emit({ type: "error", threadId: "__threads__", code: "threads_changed" });
    }
    function addPending(threadId, id) {
        let set = pendingByThread.get(threadId);
        if (!set) {
            set = new Set();
            pendingByThread.set(threadId, set);
        }
        set.add(id);
    }
    function removePending(id) {
        const pending = pendingApprovals.get(id);
        if (!pending)
            return undefined;
        pendingApprovals.delete(id);
        pendingByThread.get(pending.threadId)?.delete(id);
        return pending;
    }
    function handleNotification(notification) {
        if (!notification || typeof notification.method !== "string")
            return;
        const params = (notification.params ?? {});
        const threadId = typeof params.threadId === "string"
            ? params.threadId
            : typeof params.thread?.id === "string"
                ? params.thread.id
                : undefined;
        switch (notification.method) {
            case "item/agentMessage/delta": {
                if (!threadId || typeof params.delta !== "string")
                    return;
                if (typeof params.turnId === "string" && params.turnId.length > 0) {
                    activeTurns.set(threadId, params.turnId);
                }
                emit({
                    type: "delta",
                    threadId,
                    turnId: typeof params.turnId === "string" ? params.turnId : undefined,
                    itemId: typeof params.itemId === "string" ? params.itemId : undefined,
                    text: params.delta,
                });
                return;
            }
            case "turn/started": {
                if (!threadId)
                    return;
                const startedTurn = params.turn ?? {};
                const startedId = typeof startedTurn.id === "string"
                    ? startedTurn.id
                    : typeof params.turnId === "string"
                        ? params.turnId
                        : "";
                if (startedId)
                    activeTurns.set(threadId, startedId);
                return;
            }
            case "turn/completed": {
                if (!threadId)
                    return;
                const turn = params.turn ?? {};
                const completedTurnId = typeof params.turnId === "string"
                    ? params.turnId
                    : typeof turn.id === "string"
                        ? turn.id
                        : undefined;
                if (!completedTurnId || activeTurns.get(threadId) === completedTurnId) {
                    activeTurns.delete(threadId);
                }
                const errorSource = turn.error ?? params.error;
                const errorText = typeof errorSource === "string"
                    ? errorSource
                    : typeof errorSource?.message === "string"
                        ? errorSource.message
                        : undefined;
                emit({
                    type: "done",
                    threadId,
                    turnId: completedTurnId,
                    status: typeof turn.status === "string"
                        ? turn.status
                        : typeof params.status === "string"
                            ? params.status
                            : "completed",
                    ...(errorText ? { error: errorText } : {}),
                });
                return;
            }
            case "serverRequest/resolved": {
                const id = params.requestId != null ? String(params.requestId) : "";
                if (!id)
                    return;
                const pending = removePending(id);
                const resolvedThreadId = pending?.threadId ?? threadId;
                if (pending) {
                    // The request was already resolved (e.g. cancelled by the server or
                    // answered by another client). Resolve our waiting handler with a
                    // safe decline so the main-process waiter does not hang forever.
                    try {
                        pending.resolve(resultForDecision(pending, "reject"));
                    }
                    catch {
                        // ignore
                    }
                }
                if (!resolvedThreadId)
                    return;
                const resolved = { id, state: "resolved" };
                emit({
                    type: "approval",
                    threadId: resolvedThreadId,
                    ...resolved,
                    approval: resolved,
                });
                return;
            }
            case "error": {
                if (!threadId)
                    return;
                emit({
                    type: "error",
                    threadId,
                    turnId: typeof params.turnId === "string" ? params.turnId : undefined,
                    message: typeof params.error?.message === "string"
                        ? params.error.message
                        : typeof params.message === "string"
                            ? params.message
                            : "app-server error",
                    ...(params.error != null ? { error: params.error } : {}),
                });
                return;
            }
            case "thread/started":
            case "thread/closed":
            case "thread/archived":
            case "thread/deleted": {
                if (threadId) {
                    emit({
                        type: "error",
                        threadId,
                        code: "thread_changed",
                        method: notification.method,
                    });
                }
                return;
            }
            default:
                return;
        }
    }
    function handleServerRequest(request) {
        if (!request || typeof request.method !== "string")
            return null;
        if (!SERVER_REQUEST_METHODS.includes(request.method))
            return null;
        const params = (request.params ?? {});
        const threadId = typeof params.threadId === "string" ? params.threadId : "";
        const id = String(request.id);
        const approval = approvalFromRequest(request);
        const questions = Array.isArray(params.questions) ? params.questions : undefined;
        return new Promise((resolve) => {
            pendingApprovals.set(id, {
                id,
                threadId,
                method: request.method,
                resolve,
                ...(questions ? { questions } : {}),
            });
            if (threadId) {
                addPending(threadId, id);
                emit({
                    type: "approval",
                    threadId,
                    ...approval,
                    approval,
                });
            }
            else {
                // Without a thread we cannot route the event to an SSE stream; fail
                // closed so the app-server is not left waiting forever.
                pendingApprovals.delete(id);
                resolve(resultForDecision({ id, threadId, method: request.method, resolve }, "reject"));
            }
        });
    }
    return {
        async listThreads(options) {
            const connection = getLocalConnection();
            // `modelProviders: []` + `sourceKinds` listing every thread source are
            // required: without them the app-server filters out most threads (the
            // desktop calls the same shape). See docs/mobile-api-design.md §4.1.
            const result = await connection.sendAppServerRequest("thread/list", {
                archived: false,
                cursor: null,
                limit: 100,
                modelProviders: [],
                sourceKinds: [
                    "cli",
                    "vscode",
                    "exec",
                    "appServer",
                    "subAgent",
                    "subAgentReview",
                    "subAgentCompact",
                    "subAgentThreadSpawn",
                    "subAgentOther",
                    "unknown",
                ],
                useStateDbOnly: true,
            });
            if (process.env.CODEX_WEB_MOBILE_DEBUG === "1") {
                console.error("[mobile-adapter] thread/list raw result:", JSON.stringify(result).slice(0, 2000));
            }
            const data = Array.isArray(result?.data) ? result.data : [];
            const threads = data
                .map(normalizeThreadSummary)
                .filter((thread) => typeof thread.id === "string" && thread.id.length > 0)
                // The app-server's thread/list order is not strictly by last activity.
                // The mobile and web lists (and the `limit` query) expect the most
                // recently active conversations first.
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            if (options?.limit != null && Number.isFinite(options.limit)) {
                return threads.slice(0, Math.max(0, Math.floor(options.limit)));
            }
            return threads;
        },
        async getThread(threadId) {
            const connection = getLocalConnection();
            let result;
            const notFoundPattern = /not found|no such thread|unknown thread|does not exist|invalid thread id|invalid character|no rollout/i;
            const tryRead = () => connection.sendAppServerRequest("thread/read", {
                threadId,
                includeTurns: true,
            });
            try {
                result = await tryRead();
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (/thread not loaded/i.test(message) && !/invalid/i.test(message)) {
                    // A known thread may simply not be loaded in this app-server
                    // process yet; resume it once and retry before reporting 404.
                    try {
                        await connection.sendAppServerRequest("thread/resume", { threadId });
                        result = await tryRead();
                    }
                    catch (resumeError) {
                        const resumeMessage = resumeError instanceof Error ? resumeError.message : String(resumeError);
                        if (notFoundPattern.test(resumeMessage) || /thread not loaded/i.test(resumeMessage)) {
                            return null;
                        }
                        throw resumeError;
                    }
                }
                else if (notFoundPattern.test(message)) {
                    return null;
                }
                else {
                    throw error;
                }
            }
            const thread = result?.thread;
            if (!thread)
                return null;
            const messages = [];
            const turns = Array.isArray(thread.turns) ? thread.turns : [];
            for (const turn of turns) {
                const turnId = typeof turn?.id === "string" ? turn.id : undefined;
                const items = Array.isArray(turn?.items) ? turn.items : [];
                items.forEach((item, index) => {
                    const message = normalizeItem(item, turnId, index);
                    if (message)
                        messages.push(message);
                });
            }
            const pendingIds = pendingByThread.get(threadId);
            const pendingApprovalsForThread = [];
            if (pendingIds) {
                for (const id of pendingIds) {
                    const pending = pendingApprovals.get(id);
                    if (pending) {
                        pendingApprovalsForThread.push({
                            id,
                            state: "pending",
                            kind: approvalKindForMethod(pending.method),
                        });
                    }
                }
            }
            const lastTurn = turns[turns.length - 1];
            const active = lastTurn && (lastTurn.status === "inProgress" || lastTurn.status === "active");
            const summary = normalizeThreadSummary(thread);
            return {
                ...summary,
                id: pickString(summary.id, threadId),
                messages,
                ...(pendingApprovalsForThread.length > 0
                    ? { pendingApprovals: pendingApprovalsForThread }
                    : {}),
                ...(active && typeof lastTurn.id === "string" ? { activeTurnId: lastTurn.id } : {}),
            };
        },
        async sendMessage(threadId, text, _options) {
            if (activeTurns.has(threadId)) {
                throw new mobile_1.MobileApiError(409, "turn_in_progress", "a turn is already running for this thread");
            }
            const connection = getLocalConnection();
            const input = [{ type: "text", text, text_elements: [] }];
            const errorText = (error) => error instanceof Error ? error.message : String(error);
            const busyPattern = /turn.*(already|in progress|active)|already.*(turn|running)|active turn|thread.*busy|is busy/i;
            const notLoadedPattern = /not loaded|not found|not resumed|unknown thread|inactive|no rollout|not currently loaded/i;
            const invalidThreadPattern = /invalid thread id|invalid character/i;
            let result;
            try {
                result = await connection.sendAppServerRequest("turn/start", {
                    threadId,
                    input,
                });
            }
            catch (error) {
                const message = errorText(error);
                if (busyPattern.test(message)) {
                    throw new mobile_1.MobileApiError(409, "turn_in_progress", message);
                }
                if (!notLoadedPattern.test(message)) {
                    throw error;
                }
                // Threads that are not currently loaded need a resume before a turn
                // can start. Retry once.
                try {
                    await connection.sendAppServerRequest("thread/resume", { threadId });
                }
                catch (resumeError) {
                    const resumeMessage = errorText(resumeError);
                    if (/not found|no such thread|unknown thread|does not exist|not loaded|no rollout/i.test(resumeMessage) ||
                        invalidThreadPattern.test(resumeMessage)) {
                        throw new mobile_1.MobileApiError(404, "thread_not_found", resumeMessage);
                    }
                    throw resumeError;
                }
                try {
                    result = await connection.sendAppServerRequest("turn/start", {
                        threadId,
                        input,
                    });
                }
                catch (retryError) {
                    const retryMessage = errorText(retryError);
                    if (busyPattern.test(retryMessage)) {
                        throw new mobile_1.MobileApiError(409, "turn_in_progress", retryMessage);
                    }
                    throw retryError;
                }
            }
            const turnId = typeof result?.turn?.id === "string"
                ? result.turn.id
                : typeof result?.turnId === "string"
                    ? result.turnId
                    : "";
            if (!turnId) {
                throw new mobile_1.MobileApiError(502, "turn_start_failed", "turn/start returned no turn id");
            }
            activeTurns.set(threadId, turnId);
            return { turnId };
        },
        async startThread(options) {
            const connection = getLocalConnection();
            const params = {};
            if (options.cwd)
                params.cwd = options.cwd;
            if (options.model)
                params.model = options.model;
            const result = await connection.sendAppServerRequest("thread/start", params);
            const threadId = typeof result?.thread?.id === "string"
                ? result.thread.id
                : typeof result?.threadId === "string"
                    ? result.threadId
                    : "";
            if (!threadId) {
                throw new mobile_1.MobileApiError(502, "thread_start_failed", "thread/start returned no thread id");
            }
            return { threadId };
        },
        async interruptTurn(threadId, turnId) {
            const connection = getLocalConnection();
            let activeTurnId = turnId ?? activeTurns.get(threadId);
            if (!activeTurnId) {
                // The turn may have been started before this adapter instance attached
                // (or the client reconnected and lost the id); look it up once.
                try {
                    const read = await connection.sendAppServerRequest("thread/read", {
                        threadId,
                        includeTurns: true,
                    });
                    const turns = Array.isArray(read?.thread?.turns) ? read.thread.turns : [];
                    const last = turns[turns.length - 1];
                    if (last &&
                        (last.status === "inProgress" || last.status === "active") &&
                        typeof last.id === "string") {
                        activeTurnId = last.id;
                    }
                }
                catch {
                    // Fall through to the no_active_turn error below.
                }
            }
            if (!activeTurnId) {
                throw new mobile_1.MobileApiError(409, "no_active_turn", "no active turn for this thread");
            }
            const params = { threadId, turnId: activeTurnId };
            try {
                await connection.sendAppServerRequest("turn/interrupt", params);
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (/no active turn|no active|not running|not found|missing field.*turnId/i.test(message)) {
                    throw new mobile_1.MobileApiError(409, "no_active_turn", message);
                }
                throw error;
            }
            if (activeTurns.get(threadId) === activeTurnId)
                activeTurns.delete(threadId);
            return { ok: true };
        },
        async respondApproval(approvalId, decision, text) {
            const pending = pendingApprovals.get(approvalId);
            if (!pending) {
                throw new mobile_1.MobileApiError(404, "approval_not_found");
            }
            removePending(approvalId);
            pending.resolve(resultForDecision(pending, decision, text));
            return {
                ok: true,
                ...(pending.threadId ? { threadId: pending.threadId } : {}),
            };
        },
        async listModels() {
            const connection = getLocalConnection();
            const result = await connection.sendAppServerRequest("model/list", {
                modelProvider: null,
                includeHidden: false,
                cursor: null,
                limit: 100,
            });
            const data = Array.isArray(result?.data) ? result.data : [];
            const models = data.map((model) => {
                const canonical = pickString(model?.model, model?.id);
                return {
                    ...model,
                    id: canonical,
                    model: canonical,
                    serverId: typeof model?.id === "string" ? model.id : undefined,
                    name: pickString(model?.displayName, model?.name, model?.model, model?.id),
                    label: pickString(model?.displayName, model?.name, model?.model, model?.id),
                    efforts: Array.isArray(model?.supportedReasoningEfforts)
                        ? model.supportedReasoningEfforts
                            .map((effort) => typeof effort === "string"
                            ? effort
                            : pickString(effort?.reasoningEffort, effort?.value, effort?.effort, effort?.id))
                            .filter((effort) => effort.length > 0)
                        : [],
                };
            });
            try {
                const configResult = await connection.sendAppServerRequest("config/read", {
                    includeLayers: false,
                });
                const config = configResult?.config ?? {};
                const model = pickString(config.model);
                const effort = pickString(config.model_reasoning_effort);
                if (model || effort) {
                    lastModelsCurrent = {
                        ...(model ? { model } : {}),
                        ...(effort ? { effort } : {}),
                    };
                }
            }
            catch {
                // config/read is best-effort; the model list is still useful without it.
            }
            return {
                models,
                ...(lastModelsCurrent ? { current: lastModelsCurrent } : {}),
            };
        },
        async updateSettings(settings) {
            const connection = getLocalConnection();
            const edits = [];
            if (typeof settings.model === "string" && settings.model.length > 0) {
                edits.push({ keyPath: "model", value: settings.model, mergeStrategy: "upsert" });
            }
            if (typeof settings.effort === "string" && settings.effort.length > 0) {
                edits.push({
                    keyPath: "model_reasoning_effort",
                    value: settings.effort,
                    mergeStrategy: "upsert",
                });
            }
            if (edits.length > 0) {
                await connection.sendAppServerRequest("config/batchWrite", {
                    edits,
                    expectedVersion: null,
                    filePath: null,
                    reloadUserConfig: true,
                });
                lastModelsCurrent = {
                    ...(lastModelsCurrent ?? {}),
                    ...(settings.model ? { model: settings.model } : {}),
                    ...(settings.effort ? { effort: settings.effort } : {}),
                };
            }
            // Prefer the effective values read back from config so callers always
            // get both model and effort even if only one of them was patched.
            try {
                const configResult = await connection.sendAppServerRequest("config/read", {
                    includeLayers: false,
                });
                const config = configResult?.config ?? {};
                const model = pickString(config.model);
                const effort = pickString(config.model_reasoning_effort);
                if (model || effort) {
                    lastModelsCurrent = {
                        ...(lastModelsCurrent ?? {}),
                        ...(model ? { model } : {}),
                        ...(effort ? { effort } : {}),
                    };
                }
            }
            catch {
                // fall back to the in-memory values above
            }
            return lastModelsCurrent ?? {};
        },
        subscribe(listener) {
            listeners.add(listener);
            const connection = tryGetLocalConnection();
            if (!connection) {
                return () => {
                    listeners.delete(listener);
                };
            }
            let disposedOnce = false;
            const disposers = [];
            try {
                disposers.push(connection.registerInternalNotificationHandler((notification) => {
                    if (disposed)
                        return;
                    handleNotification(notification);
                }, { methods: NOTIFICATION_METHODS }));
            }
            catch {
                // Notifications are optional if the host is not ready; polling
                // endpoints still work.
            }
            try {
                disposers.push(connection.registerInternalServerRequestHandler({
                    methods: SERVER_REQUEST_METHODS,
                    handler: (request) => {
                        if (disposed)
                            return null;
                        return handleServerRequest(request);
                    },
                }));
            }
            catch {
                // Same as above.
            }
            return () => {
                if (disposedOnce)
                    return;
                disposedOnce = true;
                listeners.delete(listener);
                for (const dispose of disposers) {
                    try {
                        dispose();
                    }
                    catch {
                        // ignore
                    }
                }
                // Do not leave the app-server blocked on approvals nobody can answer.
                for (const [id, pending] of Array.from(pendingApprovals)) {
                    pendingApprovals.delete(id);
                    try {
                        pending.resolve(resultForDecision(pending, "reject"));
                    }
                    catch {
                        // ignore
                    }
                }
                pendingByThread.clear();
                activeTurns.clear();
            };
        },
        async sendRawRequest(method, params) {
            return getLocalConnection().sendAppServerRequest(method, params);
        },
    };
}
function isMobileHostAvailable() {
    return tryGetLocalConnection() !== null;
}
/**
 * Attach the adapter to the mobile module as soon as the upstream main bundle
 * has created its host services. Returns a stop function.
 */
function attachMobileHostAdapter(mobile, options = {}) {
    let stopped = false;
    let timer = null;
    const timeoutMs = options.timeoutMs ?? 120_000;
    const startedAt = Date.now();
    const attempt = () => {
        if (stopped)
            return;
        if (isMobileHostAvailable()) {
            const adapter = createMobileHostAdapter();
            mobile.setAdapter(adapter);
            options.onReady?.(adapter);
            return;
        }
        if (Date.now() - startedAt > timeoutMs)
            return;
        timer = setTimeout(attempt, 200);
        timer.unref?.();
    };
    attempt();
    return () => {
        stopped = true;
        if (timer)
            clearTimeout(timer);
        mobile.setAdapter(null);
    };
}
//# sourceMappingURL=mobile-host-adapter.js.map