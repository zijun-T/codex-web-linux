#!/usr/bin/env node

declare global {
  var __CODEX_SHIM_VALUES__: {
    version: string;
  };
}

import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs as parseCliArgs } from "node:util";
import { WebSocket, WebSocketServer } from "ws";
import Fastify from "fastify";
import fastifyMultipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { installModuleAliasHook } from "./module";
import { createPasswordAuth } from "./auth";
import { registerMobileRoutes } from "./mobile";
import { createMobileHostAdapter, isMobileHostAvailable } from "./mobile-host-adapter";
import { installElectronProcessVersions } from "./electron/process-versions";
import { serialize, deserialize } from "@ungap/structured-clone";
import {
  MessagePortBridge,
  type MessagePortMain,
} from "./electron/message-port";

type ServerOptions = {
  host: string;
  port: number;
};

type RendererToMainMessage =
  | {
      type: "ipc-renderer-invoke";
      requestId: string;
      channel: string;
      args: unknown[];
      sourceUrl: string;
    }
  | {
      type: "ipc-renderer-send";
      channel: string;
      args: unknown[];
      sourceUrl: string;
    }
  | {
      type: "ipc-renderer-post-message";
      channel: string;
      message: unknown;
      portIds: string[];
      sourceUrl?: string;
    }
  | {
      type: "message-port-message";
      portId: string;
      data: ReturnType<typeof serialize>;
      portIds: string[];
    }
  | {
      type: "message-port-close";
      portId: string;
    }
  | {
      type: "workspace-directory-entries-request";
      requestId: string;
      directoryPath: string | null;
      directoriesOnly: boolean;
    }
  | {
      type: "workspace-directory-dialog-result";
      requestId: string;
      canceled: boolean;
      filePaths: string[];
    }
  | {
      type: "renderer-window-focus";
      focused: boolean;
    };

type MainToRendererMessage =
  | {
      type: "ipc-session-hello";
      resumed: boolean;
    }
  | {
      type: "ipc-main-post-message";
      channel: string;
      message: ReturnType<typeof serialize>;
      portIds: string[];
    }
  | {
      type: "ipc-main-event";
      channel: string;
      args: unknown[];
    }
  | {
      type: "ipc-renderer-invoke-result";
      requestId: string;
      ok: true;
      result: unknown;
    }
  | {
      type: "ipc-renderer-invoke-result";
      requestId: string;
      ok: false;
      errorMessage: string;
    }
  | {
      type: "workspace-directory-entries-result";
      requestId: string;
      ok: true;
      result: WorkspaceDirectoryEntries;
    }
  | {
      type: "workspace-directory-entries-result";
      requestId: string;
      ok: false;
      errorMessage: string;
    }
  | {
      type: "message-port-message";
      portId: string;
      data: ReturnType<typeof serialize>;
      portIds: string[];
    }
  | {
      type: "message-port-close";
      portId: string;
    };

type WorkspaceDirectoryEntry = {
  name: string;
  path: string;
  type: "directory" | "file";
};

type WorkspaceDirectoryEntries = {
  directoryPath: string;
  parentPath: string | null;
  entries: WorkspaceDirectoryEntry[];
};

type MessagePortListener = (...args: unknown[]) => void;

type BridgedMessagePort = MessagePortMain;

function workspaceDirectoryEntryTypeRank(
  entry: WorkspaceDirectoryEntry,
): number {
  return entry.type === "directory" ? 0 : 1;
}

function workspaceDirectoryEntryHiddenRank(
  entry: WorkspaceDirectoryEntry,
): number {
  return entry.name.startsWith(".") ? 1 : 0;
}

function compareWorkspaceDirectoryEntries(
  left: WorkspaceDirectoryEntry,
  right: WorkspaceDirectoryEntry,
): number {
  return (
    workspaceDirectoryEntryTypeRank(left) -
      workspaceDirectoryEntryTypeRank(right) ||
    workspaceDirectoryEntryHiddenRank(left) -
      workspaceDirectoryEntryHiddenRank(right) ||
    left.name.localeCompare(right.name)
  );
}

type RendererWindow = {
  id: number;
  webContents: { id: number };
  destroy: () => void;
  isDestroyed: () => boolean;
  once: (event: string, listener: MessagePortListener) => unknown;
};

type IpcMainBridgeState = {
  postToRenderer?: (
    webContentsId: number,
    channel: string,
    message: unknown,
    ports: MessagePortMain[],
  ) => void;
  setRendererWindowFactory?: (factory: () => Promise<RendererWindow>) => void;
  sendToRenderer?: (
    webContentsId: number,
    message: MainToRendererMessage,
  ) => void;
  handleRendererInvoke?: (
    channel: string,
    args: unknown[],
    windowId: number,
  ) => Promise<unknown>;
  handleRendererPostMessage?: (
    channel: string,
    message: unknown,
    ports: BridgedMessagePort[],
    windowId: number,
  ) => void;
  handleRendererSend?: (
    channel: string,
    args: unknown[],
    windowId: number,
  ) => void;
  handleWorkspaceDirectoryDialogResult?: (
    requestId: string,
    result: { canceled: boolean; filePaths: string[] },
  ) => void;
  setBrowserWindowFocus?: (
    webContentsId: number,
    focused: boolean,
  ) => void;
};

function printUsage(): void {
  console.log(
    [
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
    ].join("\n"),
  );
}

function parsePort(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid port: ${raw}`);
  }
  return parsed;
}

function parseServerArgs(args: string[]): ServerOptions {
  const parsed = parseCliArgs({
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

function getIpcMainBridgeState(): IpcMainBridgeState {
  const globals = globalThis as typeof globalThis & {
    __codexElectronIpcBridge?: IpcMainBridgeState;
  };
  if (!globals.__codexElectronIpcBridge) {
    globals.__codexElectronIpcBridge = {};
  }
  return globals.__codexElectronIpcBridge;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }
  return String(error);
}

async function getWorkspaceDirectoryEntries({
  directoryPath,
  directoriesOnly,
}: {
  directoryPath: string | null;
  directoriesOnly: boolean;
}): Promise<WorkspaceDirectoryEntries> {
  const requestedPath = directoryPath?.trim() || os.homedir();
  const resolvedPath = path.resolve(requestedPath);
  const stat = await fs.stat(resolvedPath);
  if (!stat.isDirectory()) {
    throw new Error(`Directory not found: ${requestedPath}`);
  }

  const entries = (await fs.readdir(resolvedPath, { withFileTypes: true }))
    .flatMap((entry): WorkspaceDirectoryEntry[] => {
      const type = entry.isDirectory() ? "directory" : "file";
      if (directoriesOnly && type !== "directory") {
        return [];
      }

      return [
        {
          name: entry.name,
          path: path.join(resolvedPath, entry.name),
          type,
        },
      ];
    })
    .sort(compareWorkspaceDirectoryEntries);

  const rootPath = path.parse(resolvedPath).root;
  const parentPath =
    resolvedPath === rootPath ? null : path.dirname(resolvedPath);

  return {
    directoryPath: resolvedPath,
    parentPath,
    entries,
  };
}

function ensureElectronLikeProcessContext(): void {
  process.env.BUILD_FLAVOR = "prod";
  installElectronProcessVersions();

  const processWithElectronFields = process as NodeJS.Process & {
    getSystemVersion?: () => string;
    resourcesPath?: string;
    type?: string;
  };
  const systemVersion =
    process.platform === "darwin"
      ? execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
          encoding: "utf8",
        }).trim()
      : os.release();
  processWithElectronFields.getSystemVersion ??= () => systemVersion;
  processWithElectronFields.resourcesPath ??= path.resolve(
    __dirname,
    "../../scratch/asar",
  );
  processWithElectronFields.type ??= "browser";
}

async function startIpcBridgeServer(options: ServerOptions): Promise<void> {
  const bridgeState = getIpcMainBridgeState();
  const app = Fastify({ logger: false });
  const websocketServer = new WebSocketServer({ noServer: true });
  const passwordAuth = createPasswordAuth();
  passwordAuth.register(app);
  if (!passwordAuth.enabled) {
    console.log(
      "[auth] password login disabled (set CODEX_WEB_PASSWORD_HASH to enable)",
    );
  }


  await app.register(fastifyMultipart, {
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
  registerMobileRoutes(app, {
    adapter: () =>
      isMobileHostAvailable() ? createMobileHostAdapter() : null,
    hostAvailable: isMobileHostAvailable,
  });

  const uploadRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "codex-web-uploads-"),
  );

  app.post("/__backend/upload", async (request, reply) => {
    if (!request.isMultipart()) {
      return reply.code(400).send({ error: "expected multipart upload body" });
    }

    const files = await Array.fromAsync(
      (async function* () {
        for await (const part of request.files()) {
          const label = part.filename?.trim() || "upload";

          const uploadedPath = path.join(uploadRoot, randomUUID());

          await fs.writeFile(uploadedPath, await part.toBuffer());

          yield {
            label,
            path: uploadedPath,
            fsPath: uploadedPath,
          };
        }
      })(),
    );

    return reply.send({ files });
  });

  await app.register(fastifyStatic, {
    root: "/",
    prefix: "/@fs/",
    decorateReply: false,
  });

  const webviewRoot = path.resolve(__dirname, "../../scratch/asar/webview");
  // Hashed chunks under /assets/async never change, so they may be cached
  // indefinitely. Everything else (entry document, preload sidecar) must
  // revalidate so a rebuild actually reaches clients.
  await app.register(fastifyStatic, {
    root: path.join(webviewRoot, "assets", "async"),
    prefix: "/assets/async/",
    decorateReply: false,
    preCompressed: true,
    maxAge: "365d",
    immutable: true,
  });

  await app.register(fastifyStatic, {
    root: path.join(webviewRoot, "assets"),
    prefix: "/assets/",
    decorateReply: false,
    preCompressed: true,
  });

  await app.register(fastifyStatic, {
    root: webviewRoot,
    prefix: "/",
    preCompressed: true,
  });

  // `preload.js` is not content-hashed, so reference it with its content digest;
  // a rebuilt shim is then fetched even behind a long-lived browser/CDN cache.
  const preloadStamp = (() => {
    try {
      const source = readFileSync(path.join(webviewRoot, "assets", "preload.js"));
      return createHash("sha256").update(source).digest("hex").slice(0, 12);
    } catch {
      return "dev";
    }
  })();
  const indexHtml = readFileSync(
    path.join(webviewRoot, "index.html"),
    "utf8",
  ).replaceAll("./assets/preload.js", `./assets/preload.js?v=${preloadStamp}`);

  // Start downloading the primary runtime chunk as soon as the document is
  // parsed instead of waiting for the entry bundle to request it.
  const runtimePreload = /<meta\s+name="codex-primary-runtime-preload"\s+content="([^"]+)"/.exec(
    indexHtml,
  )?.[1];
  const indexHtmlWithHints =
    runtimePreload &&
    !indexHtml.includes(`rel="modulepreload" href="${runtimePreload}"`)
      ? indexHtml.replace(
          "</head>",
          `<link rel="modulepreload" href="${runtimePreload}" /></head>`,
        )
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

  const rendererSockets = new Map<number, WebSocket>();
  const rendererPorts = new Map<number, MessagePortBridge>();
  const rendererWindowFactory = new Promise<() => Promise<RendererWindow>>(
    (resolve) => {
      bridgeState.setRendererWindowFactory = resolve;
    },
  );
  bridgeState.sendToRenderer = (webContentsId, message): void => {
    const socket = rendererSockets.get(webContentsId);
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };

  bridgeState.postToRenderer = (
    webContentsId,
    channel,
    message,
    ports,
  ): void => {
    const bridge = rendererPorts.get(webContentsId);
    if (!bridge) {
      for (const port of ports) port.close();
      return;
    }
    bridgeState.sendToRenderer?.(webContentsId, {
      type: "ipc-main-post-message",
      channel,
      message: serialize(message),
      portIds: bridge.exportPorts(ports),
    });
  };

  type ViewerSession = {
    viewId: string;
    socket: WebSocket | null;
    window: RendererWindow;
    portBridge: MessagePortBridge;
    expiryTimer: ReturnType<typeof setTimeout> | null;
  };
  const viewerSessions = new Map<string, ViewerSession>();
  const VIEW_SESSION_TTL_MS = Number(
    process.env.CODEX_WEB_VIEW_TTL_MS ?? 12 * 60 * 60 * 1000,
  );
  const MAX_VIEW_SESSIONS = Number(process.env.CODEX_WEB_MAX_VIEWS ?? 8);

  const destroyViewerSession = (session: ViewerSession): void => {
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

  const scheduleSessionExpiry = (session: ViewerSession): void => {
    if (!session.viewId) {
      destroyViewerSession(session);
      return;
    }
    if (session.expiryTimer) clearTimeout(session.expiryTimer);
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

    const resumable =
      !wantsFresh && existing && !existing.window.isDestroyed()
        ? existing
        : undefined;

    let session: ViewerSession | undefined = resumable;
    const resumed = Boolean(resumable);
    const portBridge =
      resumable?.portBridge ??
      new MessagePortBridge((packet) => {
        const activeSocket = session?.socket ?? socket;
        if (activeSocket.readyState === WebSocket.OPEN) {
          activeSocket.send(
            JSON.stringify(
              packet.type === "message-port-message"
                ? { ...packet, data: serialize(packet.data) }
                : packet,
            ),
          );
        }
      });

    let rendererWindow: RendererWindow | undefined = resumable?.window;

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
            if (socket.readyState !== WebSocket.OPEN) {
              portBridge.close();
              return undefined;
            }
            const window = await createWindow();
            if (socket.readyState !== WebSocket.OPEN || window.isDestroyed()) {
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
                let victim: ViewerSession | undefined;
                for (const candidate of viewerSessions.values()) {
                  if (candidate.socket == null) {
                    victim = candidate;
                    break;
                  }
                }
                if (!victim) break;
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
              if (socket.readyState === WebSocket.OPEN) {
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
      if (window && socket.readyState === WebSocket.OPEN) {
        socket.send(
          JSON.stringify({
            type: "ipc-session-hello",
            resumed,
          }),
        );
      }
    });

    const dispatchPostMessage = (
      channel: string,
      message: unknown,
      ports: MessagePortMain[],
      windowId: number,
    ): void => {
      const handler = bridgeState.handleRendererPostMessage;
      if (handler) {
        handler(channel, message, ports, windowId);
        return;
      }

      console.error(
        `[ipc-bridge] no ipcMain postMessage handler for channel ${channel}`,
      );
      for (const port of ports) {
        port.close();
      }
    };

    socket.on("close", () => {
      if (session && session.socket !== socket) return;
      if (session) session.socket = null;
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
        if (session) destroyViewerSession(session);
        else portBridge.close();
        return;
      }
      // Keep the app view alive so a reconnecting tab resumes it without a
      // full page reload; expire it if nothing reconnects.
      scheduleSessionExpiry(session);
    });

    socket.on("message", async (rawData) => {
      const window = await rendererReady;
      if (!window || socket.readyState !== WebSocket.OPEN) return;
      let message: RendererToMainMessage;
      try {
        message = JSON.parse(String(rawData)) as RendererToMainMessage;
      } catch (error) {
        console.error("[ipc-bridge] invalid JSON payload", error);
        return;
      }

      if (message.type === "renderer-window-focus") {
        bridgeState.setBrowserWindowFocus?.(
          window.webContents.id,
          message.focused === true,
        );
        return;
      }

      if (message.type === "ipc-renderer-send") {
        bridgeState.handleRendererSend?.(
          message.channel,
          message.args,
          window.id,
        );
        return;
      }

      if (
        message.type === "ipc-renderer-post-message" ||
        message.type === "message-port-message" ||
        message.type === "message-port-close"
      ) {
        try {
          if (message.type === "ipc-renderer-post-message") {
            const ports = portBridge.importPorts(message.portIds);
            dispatchPostMessage(
              message.channel,
              message.message,
              ports,
              window.id,
            );
          } else if (message.type === "message-port-message") {
            portBridge.receive({ ...message, data: deserialize(message.data) });
          } else {
            portBridge.receive(message);
          }
        } catch (error) {
          console.error("[ipc-bridge] invalid MessagePort payload", error);
          socket.close(1003, "Invalid MessagePort payload");
        }
        return;
      }

      if (message.type === "workspace-directory-entries-request") {
        const { requestId } = message;
        getWorkspaceDirectoryEntries(message)
          .then((result) => {
            const payload: MainToRendererMessage = {
              type: "workspace-directory-entries-result",
              requestId,
              ok: true,
              result,
            };
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify(payload));
            }
          })
          .catch((error) => {
            const payload: MainToRendererMessage = {
              type: "workspace-directory-entries-result",
              requestId,
              ok: false,
              errorMessage: errorMessage(error),
            };
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify(payload));
            }
          });
        return;
      }

      if (message.type === "workspace-directory-dialog-result") {
        const filePaths = Array.isArray(message.filePaths)
          ? message.filePaths.filter(
              (entry: unknown): entry is string => typeof entry === "string",
            )
          : [];
        bridgeState.handleWorkspaceDirectoryDialogResult?.(message.requestId, {
          canceled: message.canceled === true,
          filePaths,
        });
        return;
      }

      if (message.type === "ipc-renderer-invoke") {
        const { channel, requestId, args } = message;
        Promise.resolve(
          bridgeState.handleRendererInvoke?.(channel, args, window.id) ??
            Promise.reject(
              new Error(
                `[ipc-bridge] no ipcMain.handle for channel ${channel}`,
              ),
            ),
        )
          .then((result) => {
            const payload: MainToRendererMessage = {
              type: "ipc-renderer-invoke-result",
              requestId,
              ok: true,
              result,
            };
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify(payload));
            }
          })
          .catch((error) => {
            const payload: MainToRendererMessage = {
              type: "ipc-renderer-invoke-result",
              requestId,
              ok: false,
              errorMessage: errorMessage(error),
            };
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify(payload));
            }
          });
      }
    });
  });

  await app.listen({ host: options.host, port: options.port });
  console.log(`IPC bridge listening at ws://${options.host}:${options.port}`);

  ensureElectronLikeProcessContext();
  installModuleAliasHook();

  const packageJson = JSON.parse(
    await fs.readFile(
      path.resolve(__dirname, "../../scratch/asar/package.json"),
      "utf8",
    ),
  );

  globalThis.__CODEX_SHIM_VALUES__ = {
    version: packageJson.version,
  };

  // The upstream entrypoint initializes network policy and starts the app once.
  require(path.resolve(__dirname, "../../scratch/asar", packageJson.main));

}

async function main(args: string[]) {
  const options = parseServerArgs(args);

  await startIpcBridgeServer(options);
}

main(process.argv.slice(2));
