#!/usr/bin/env node
"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_child_process_1 = require("node:child_process");
const node_crypto_1 = require("node:crypto");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_fs_1 = require("node:fs");
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const node_util_1 = require("node:util");
const ws_1 = require("ws");
const fastify_1 = __importDefault(require("fastify"));
const multipart_1 = __importDefault(require("@fastify/multipart"));
const static_1 = __importDefault(require("@fastify/static"));
const module_1 = require("./module");
const auth_1 = require("./auth");
const mobile_1 = require("./mobile");
const mobile_host_adapter_1 = require("./mobile-host-adapter");
const process_versions_1 = require("./electron/process-versions");
const structured_clone_1 = require("@ungap/structured-clone");
const message_port_1 = require("./electron/message-port");
function workspaceDirectoryEntryTypeRank(entry) {
    return entry.type === "directory" ? 0 : 1;
}
function workspaceDirectoryEntryHiddenRank(entry) {
    return entry.name.startsWith(".") ? 1 : 0;
}
function compareWorkspaceDirectoryEntries(left, right) {
    return (workspaceDirectoryEntryTypeRank(left) -
        workspaceDirectoryEntryTypeRank(right) ||
        workspaceDirectoryEntryHiddenRank(left) -
            workspaceDirectoryEntryHiddenRank(right) ||
        left.name.localeCompare(right.name));
}
function printUsage() {
    console.log([
        "Usage:",
        "  server [--host <host>] [--port <port>]",
        "",
        "Defaults:",
        "  --host 127.0.0.1",
        "  --port 8214",
        "",
        "Examples:",
        "  yarn server",
        "  yarn server --port 9000",
    ].join("\n"));
}
function parsePort(raw) {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        throw new Error(`Invalid port: ${raw}`);
    }
    return parsed;
}
function parseServerArgs(args) {
    const parsed = (0, node_util_1.parseArgs)({
        args,
        allowPositionals: false,
        options: {
            help: {
                short: "h",
                type: "boolean",
            },
            host: {
                type: "string",
            },
            port: {
                type: "string",
            },
        },
        strict: true,
    });
    if (parsed.values.help) {
        printUsage();
        process.exit(0);
    }
    return {
        host: parsed.values.host ?? "127.0.0.1",
        port: parsed.values.port ? parsePort(parsed.values.port) : 8214,
    };
}
function getIpcMainBridgeState() {
    const globals = globalThis;
    if (!globals.__codexElectronIpcBridge) {
        globals.__codexElectronIpcBridge = {};
    }
    return globals.__codexElectronIpcBridge;
}
function errorMessage(error) {
    if (error instanceof Error) {
        return error.stack ?? error.message;
    }
    return String(error);
}
async function getWorkspaceDirectoryEntries({ directoryPath, directoriesOnly, }) {
    const requestedPath = directoryPath?.trim() || node_os_1.default.homedir();
    const resolvedPath = node_path_1.default.resolve(requestedPath);
    const stat = await promises_1.default.stat(resolvedPath);
    if (!stat.isDirectory()) {
        throw new Error(`Directory not found: ${requestedPath}`);
    }
    const entries = (await promises_1.default.readdir(resolvedPath, { withFileTypes: true }))
        .flatMap((entry) => {
        const type = entry.isDirectory() ? "directory" : "file";
        if (directoriesOnly && type !== "directory") {
            return [];
        }
        return [
            {
                name: entry.name,
                path: node_path_1.default.join(resolvedPath, entry.name),
                type,
            },
        ];
    })
        .sort(compareWorkspaceDirectoryEntries);
    const rootPath = node_path_1.default.parse(resolvedPath).root;
    const parentPath = resolvedPath === rootPath ? null : node_path_1.default.dirname(resolvedPath);
    return {
        directoryPath: resolvedPath,
        parentPath,
        entries,
    };
}
function ensureElectronLikeProcessContext() {
    process.env.BUILD_FLAVOR = "prod";
    (0, process_versions_1.installElectronProcessVersions)();
    const processWithElectronFields = process;
    const systemVersion = process.platform === "darwin"
        ? (0, node_child_process_1.execFileSync)("/usr/bin/sw_vers", ["-productVersion"], {
            encoding: "utf8",
        }).trim()
        : node_os_1.default.release();
    processWithElectronFields.getSystemVersion ??= () => systemVersion;
    processWithElectronFields.resourcesPath ??= node_path_1.default.resolve(__dirname, "../../scratch/asar");
    processWithElectronFields.type ??= "browser";
}
async function startIpcBridgeServer(options) {
    const bridgeState = getIpcMainBridgeState();
    const app = (0, fastify_1.default)({ logger: false });
    const websocketServer = new ws_1.WebSocketServer({ noServer: true });
    const passwordAuth = (0, auth_1.createPasswordAuth)();
    passwordAuth.register(app);
    if (!passwordAuth.enabled) {
        console.log("[auth] password login disabled (set CODEX_WEB_PASSWORD_HASH to enable)");
    }
    await app.register(multipart_1.default, {
        limits: {
            fileSize: Infinity,
        },
    });
    // `/m` mobile UI + `/m/api/*`. Registered after the auth hook so all mobile
    // routes are covered by the same password login as the desktop client, and
    // before the root static/not-found handling so `/m/*` keeps its own
    // fallback rules.
    // Adapter resolution is lazy: the upstream Electron main (which owns the
    // single app-host/app-server connection) is only required after Fastify
    // starts listening, so the getter is evaluated on the first data request.
    // Desktop-only usage therefore never registers mobile handlers.
    (0, mobile_1.registerMobileRoutes)(app, {
        adapter: () => (0, mobile_host_adapter_1.isMobileHostAvailable)() ? (0, mobile_host_adapter_1.createMobileHostAdapter)() : null,
        hostAvailable: mobile_host_adapter_1.isMobileHostAvailable,
    });
    const uploadRoot = await promises_1.default.mkdtemp(node_path_1.default.join(node_os_1.default.tmpdir(), "codex-web-uploads-"));
    app.post("/__backend/upload", async (request, reply) => {
        if (!request.isMultipart()) {
            return reply.code(400).send({ error: "expected multipart upload body" });
        }
        const files = await Array.fromAsync((async function* () {
            for await (const part of request.files()) {
                const label = part.filename?.trim() || "upload";
                const uploadedPath = node_path_1.default.join(uploadRoot, (0, node_crypto_1.randomUUID)());
                await promises_1.default.writeFile(uploadedPath, await part.toBuffer());
                yield {
                    label,
                    path: uploadedPath,
                    fsPath: uploadedPath,
                };
            }
        })());
        return reply.send({ files });
    });
    await app.register(static_1.default, {
        root: "/",
        prefix: "/@fs/",
        decorateReply: false,
    });
    const webviewRoot = node_path_1.default.resolve(__dirname, "../../scratch/asar/webview");
    // Hashed chunks under /assets/async never change, so they may be cached
    // indefinitely. Everything else (entry document, preload sidecar) must
    // revalidate so a rebuild actually reaches clients.
    await app.register(static_1.default, {
        root: node_path_1.default.join(webviewRoot, "assets", "async"),
        prefix: "/assets/async/",
        decorateReply: false,
        preCompressed: true,
        maxAge: "365d",
        immutable: true,
    });
    await app.register(static_1.default, {
        root: node_path_1.default.join(webviewRoot, "assets"),
        prefix: "/assets/",
        decorateReply: false,
        preCompressed: true,
    });
    await app.register(static_1.default, {
        root: webviewRoot,
        prefix: "/",
        preCompressed: true,
    });
    // `preload.js` is not content-hashed, so reference it with its content digest;
    // a rebuilt shim is then fetched even behind a long-lived browser/CDN cache.
    const preloadStamp = (() => {
        try {
            const source = (0, node_fs_1.readFileSync)(node_path_1.default.join(webviewRoot, "assets", "preload.js"));
            return (0, node_crypto_1.createHash)("sha256").update(source).digest("hex").slice(0, 12);
        }
        catch {
            return "dev";
        }
    })();
    const indexHtml = (0, node_fs_1.readFileSync)(node_path_1.default.join(webviewRoot, "index.html"), "utf8").replaceAll("./assets/preload.js", `./assets/preload.js?v=${preloadStamp}`);
    // Start downloading the primary runtime chunk as soon as the document is
    // parsed instead of waiting for the entry bundle to request it.
    const runtimePreload = /<meta\s+name="codex-primary-runtime-preload"\s+content="([^"]+)"/.exec(indexHtml)?.[1];
    const indexHtmlWithHints = runtimePreload &&
        !indexHtml.includes(`rel="modulepreload" href="${runtimePreload}"`)
        ? indexHtml.replace("</head>", `<link rel="modulepreload" href="${runtimePreload}" /></head>`)
        : indexHtml;
    app.get("/", async (_request, reply) => {
        return reply
            .header("Cache-Control", "no-cache")
            .type("text/html; charset=utf-8")
            .send(indexHtmlWithHints);
    });
    app.setNotFoundHandler((request, reply) => {
        if (request.url.startsWith("/@fs/")) {
            return reply.code(404).send({ error: "Not Found" });
        }
        if (request.method === "GET") {
            return reply
                .header("Cache-Control", "no-cache")
                .type("text/html; charset=utf-8")
                .send(indexHtmlWithHints);
        }
        return reply.code(404).send({ error: "Not Found" });
    });
    app.server.on("upgrade", (request, socket, head) => {
        const requestUrl = request.url ?? "/";
        const host = request.headers.host ?? "localhost";
        const url = new URL(requestUrl, `http://${host}`);
        if (url.pathname !== "/__backend/ipc") {
            socket.destroy();
            return;
        }
        if (!passwordAuth.isAuthorized(request)) {
            socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
            socket.destroy();
            return;
        }
        websocketServer.handleUpgrade(request, socket, head, (upgradedSocket) => {
            websocketServer.emit("connection", upgradedSocket, request);
        });
    });
    const rendererSockets = new Map();
    const rendererPorts = new Map();
    const rendererWindowFactory = new Promise((resolve) => {
        bridgeState.setRendererWindowFactory = resolve;
    });
    bridgeState.sendToRenderer = (webContentsId, message) => {
        const socket = rendererSockets.get(webContentsId);
        if (socket?.readyState === ws_1.WebSocket.OPEN) {
            socket.send(JSON.stringify(message));
        }
    };
    bridgeState.postToRenderer = (webContentsId, channel, message, ports) => {
        const bridge = rendererPorts.get(webContentsId);
        if (!bridge) {
            for (const port of ports)
                port.close();
            return;
        }
        bridgeState.sendToRenderer?.(webContentsId, {
            type: "ipc-main-post-message",
            channel,
            message: (0, structured_clone_1.serialize)(message),
            portIds: bridge.exportPorts(ports),
        });
    };
    const viewerSessions = new Map();
    const VIEW_SESSION_TTL_MS = Number(process.env.CODEX_WEB_VIEW_TTL_MS ?? 12 * 60 * 60 * 1000);
    const MAX_VIEW_SESSIONS = Number(process.env.CODEX_WEB_MAX_VIEWS ?? 8);
    const destroyViewerSession = (session) => {
        if (session.expiryTimer) {
            clearTimeout(session.expiryTimer);
            session.expiryTimer = null;
        }
        if (session.viewId && viewerSessions.get(session.viewId) === session) {
            viewerSessions.delete(session.viewId);
        }
        if (!session.window.isDestroyed()) {
            const webContentsId = session.window.webContents.id;
            if (rendererSockets.get(webContentsId) === session.socket) {
                rendererSockets.delete(webContentsId);
            }
            if (rendererPorts.get(webContentsId) === session.portBridge) {
                rendererPorts.delete(webContentsId);
            }
            session.window.destroy();
        }
        session.portBridge.close();
    };
    const scheduleSessionExpiry = (session) => {
        if (!session.viewId) {
            destroyViewerSession(session);
            return;
        }
        if (session.expiryTimer)
            clearTimeout(session.expiryTimer);
        session.expiryTimer = setTimeout(() => {
            destroyViewerSession(session);
        }, VIEW_SESSION_TTL_MS);
        session.expiryTimer.unref?.();
    };
    websocketServer.on("connection", (socket, request) => {
        const connectionUrl = new URL(request.url ?? "/", "http://localhost");
        const viewId = connectionUrl.searchParams.get("view") ?? "";
        const wantsFresh = connectionUrl.searchParams.get("fresh") === "1";
        const existing = viewId ? viewerSessions.get(viewId) : undefined;
        if (wantsFresh && existing) {
            destroyViewerSession(existing);
        }
        const resumable = !wantsFresh && existing && !existing.window.isDestroyed()
            ? existing
            : undefined;
        let session = resumable;
        const resumed = Boolean(resumable);
        const portBridge = resumable?.portBridge ??
            new message_port_1.MessagePortBridge((packet) => {
                const activeSocket = session?.socket ?? socket;
                if (activeSocket.readyState === ws_1.WebSocket.OPEN) {
                    activeSocket.send(JSON.stringify(packet.type === "message-port-message"
                        ? { ...packet, data: (0, structured_clone_1.serialize)(packet.data) }
                        : packet));
                }
            });
        let rendererWindow = resumable?.window;
        if (resumable) {
            if (resumable.expiryTimer) {
                clearTimeout(resumable.expiryTimer);
                resumable.expiryTimer = null;
            }
            resumable.socket = socket;
            viewerSessions.delete(viewId);
            viewerSessions.set(viewId, resumable);
            rendererSockets.set(resumable.window.webContents.id, socket);
            rendererPorts.set(resumable.window.webContents.id, portBridge);
        }
        // Each tab is a real registered app view, with its own IPC client and ownership.
        const rendererReady = resumable
            ? Promise.resolve(resumable.window)
            : rendererWindowFactory
                .then(async (createWindow) => {
                if (socket.readyState !== ws_1.WebSocket.OPEN) {
                    portBridge.close();
                    return undefined;
                }
                const window = await createWindow();
                if (socket.readyState !== ws_1.WebSocket.OPEN || window.isDestroyed()) {
                    window.destroy();
                    portBridge.close();
                    socket.close(1012, "Renderer window closed");
                    return undefined;
                }
                rendererWindow = window;
                session = {
                    viewId,
                    socket,
                    window,
                    portBridge,
                    expiryTimer: null,
                };
                if (viewId) {
                    while (viewerSessions.size >= MAX_VIEW_SESSIONS) {
                        let victim;
                        for (const candidate of viewerSessions.values()) {
                            if (candidate.socket == null) {
                                victim = candidate;
                                break;
                            }
                        }
                        if (!victim)
                            break;
                        destroyViewerSession(victim);
                    }
                    viewerSessions.set(viewId, session);
                }
                // Workspace changes can close an app view while its browser is
                // connected. Let the browser reconnect instead of dispatching IPC
                // to a dead window.
                window.once("closed", () => {
                    if (session && viewerSessions.get(session.viewId) === session) {
                        viewerSessions.delete(session.viewId);
                    }
                    if (socket.readyState === ws_1.WebSocket.OPEN) {
                        socket.close(1012, "Renderer window closed");
                    }
                });
                rendererSockets.set(window.webContents.id, socket);
                rendererPorts.set(window.webContents.id, portBridge);
                return window;
            })
                .catch((error) => {
                console.error("[ipc-bridge] failed to create renderer window", error);
                portBridge.close();
                socket.close(1011, "Renderer initialization failed");
                return undefined;
            });
        void rendererReady.then((window) => {
            if (window && socket.readyState === ws_1.WebSocket.OPEN) {
                socket.send(JSON.stringify({
                    type: "ipc-session-hello",
                    resumed,
                }));
            }
        });
        const dispatchPostMessage = (channel, message, ports, windowId) => {
            const handler = bridgeState.handleRendererPostMessage;
            if (handler) {
                handler(channel, message, ports, windowId);
                return;
            }
            console.error(`[ipc-bridge] no ipcMain postMessage handler for channel ${channel}`);
            for (const port of ports) {
                port.close();
            }
        };
        socket.on("close", () => {
            if (session && session.socket !== socket)
                return;
            if (session)
                session.socket = null;
            if (rendererWindow) {
                const webContentsId = rendererWindow.webContents.id;
                if (rendererSockets.get(webContentsId) === socket) {
                    rendererSockets.delete(webContentsId);
                }
                if (rendererPorts.get(webContentsId) === portBridge) {
                    rendererPorts.delete(webContentsId);
                }
            }
            if (!session || !session.viewId || !rendererWindow) {
                if (session)
                    destroyViewerSession(session);
                else
                    portBridge.close();
                return;
            }
            // Keep the app view alive so a reconnecting tab resumes it without a
            // full page reload; expire it if nothing reconnects.
            scheduleSessionExpiry(session);
        });
        socket.on("message", async (rawData) => {
            const window = await rendererReady;
            if (!window || socket.readyState !== ws_1.WebSocket.OPEN)
                return;
            let message;
            try {
                message = JSON.parse(String(rawData));
            }
            catch (error) {
                console.error("[ipc-bridge] invalid JSON payload", error);
                return;
            }
            if (message.type === "renderer-window-focus") {
                bridgeState.setBrowserWindowFocus?.(window.webContents.id, message.focused === true);
                return;
            }
            if (message.type === "ipc-renderer-send") {
                bridgeState.handleRendererSend?.(message.channel, message.args, window.id);
                return;
            }
            if (message.type === "ipc-renderer-post-message" ||
                message.type === "message-port-message" ||
                message.type === "message-port-close") {
                try {
                    if (message.type === "ipc-renderer-post-message") {
                        const ports = portBridge.importPorts(message.portIds);
                        dispatchPostMessage(message.channel, message.message, ports, window.id);
                    }
                    else if (message.type === "message-port-message") {
                        portBridge.receive({ ...message, data: (0, structured_clone_1.deserialize)(message.data) });
                    }
                    else {
                        portBridge.receive(message);
                    }
                }
                catch (error) {
                    console.error("[ipc-bridge] invalid MessagePort payload", error);
                    socket.close(1003, "Invalid MessagePort payload");
                }
                return;
            }
            if (message.type === "workspace-directory-entries-request") {
                const { requestId } = message;
                getWorkspaceDirectoryEntries(message)
                    .then((result) => {
                    const payload = {
                        type: "workspace-directory-entries-result",
                        requestId,
                        ok: true,
                        result,
                    };
                    if (socket.readyState === ws_1.WebSocket.OPEN) {
                        socket.send(JSON.stringify(payload));
                    }
                })
                    .catch((error) => {
                    const payload = {
                        type: "workspace-directory-entries-result",
                        requestId,
                        ok: false,
                        errorMessage: errorMessage(error),
                    };
                    if (socket.readyState === ws_1.WebSocket.OPEN) {
                        socket.send(JSON.stringify(payload));
                    }
                });
                return;
            }
            if (message.type === "workspace-directory-dialog-result") {
                const filePaths = Array.isArray(message.filePaths)
                    ? message.filePaths.filter((entry) => typeof entry === "string")
                    : [];
                bridgeState.handleWorkspaceDirectoryDialogResult?.(message.requestId, {
                    canceled: message.canceled === true,
                    filePaths,
                });
                return;
            }
            if (message.type === "ipc-renderer-invoke") {
                const { channel, requestId, args } = message;
                Promise.resolve(bridgeState.handleRendererInvoke?.(channel, args, window.id) ??
                    Promise.reject(new Error(`[ipc-bridge] no ipcMain.handle for channel ${channel}`)))
                    .then((result) => {
                    const payload = {
                        type: "ipc-renderer-invoke-result",
                        requestId,
                        ok: true,
                        result,
                    };
                    if (socket.readyState === ws_1.WebSocket.OPEN) {
                        socket.send(JSON.stringify(payload));
                    }
                })
                    .catch((error) => {
                    const payload = {
                        type: "ipc-renderer-invoke-result",
                        requestId,
                        ok: false,
                        errorMessage: errorMessage(error),
                    };
                    if (socket.readyState === ws_1.WebSocket.OPEN) {
                        socket.send(JSON.stringify(payload));
                    }
                });
            }
        });
    });
    await app.listen({ host: options.host, port: options.port });
    console.log(`IPC bridge listening at ws://${options.host}:${options.port}`);
    ensureElectronLikeProcessContext();
    (0, module_1.installModuleAliasHook)();
    const packageJson = JSON.parse(await promises_1.default.readFile(node_path_1.default.resolve(__dirname, "../../scratch/asar/package.json"), "utf8"));
    globalThis.__CODEX_SHIM_VALUES__ = {
        version: packageJson.version,
    };
    // The upstream entrypoint initializes network policy and starts the app once.
    require(node_path_1.default.resolve(__dirname, "../../scratch/asar", packageJson.main));
}
async function main(args) {
    const options = parseServerArgs(args);
    await startIpcBridgeServer(options);
}
main(process.argv.slice(2));
//# sourceMappingURL=main.js.map