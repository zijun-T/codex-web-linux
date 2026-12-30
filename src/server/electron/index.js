"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dialog = exports.crashReporter = exports.webContents = exports.WebContentsView = exports.utilityProcess = exports.Tray = exports.session = exports.screen = exports.protocol = exports.globalShortcut = exports.powerSaveBlocker = exports.powerMonitor = exports.Notification = exports.nativeTheme = exports.nativeImage = exports.net = exports.MessageChannelMain = exports.MenuItem = exports.Menu = exports.ipcMain = exports.BrowserWindow = exports.autoUpdater = exports.app = void 0;
const node_util_1 = require("node:util");
const net_request_1 = require("./net-request");
const message_port_1 = require("./message-port");
Object.defineProperty(exports, "MessageChannelMain", { enumerable: true, get: function () { return message_port_1.MessageChannelMain; } });
const utility_process_1 = require("./utility-process");
Object.defineProperty(exports, "utilityProcess", { enumerable: true, get: function () { return utility_process_1.utilityProcess; } });
let activeBrowserWebContentsId = null;
function setBrowserWindowFocus(webContentsId, focused) {
    if (focused) {
        activeBrowserWebContentsId = webContentsId;
        return;
    }
    if (activeBrowserWebContentsId === webContentsId) {
        activeBrowserWebContentsId = null;
    }
}
function getIpcMainBridgeState() {
    const globals = globalThis;
    if (!globals.__codexElectronIpcBridge) {
        globals.__codexElectronIpcBridge = {};
    }
    return globals.__codexElectronIpcBridge;
}
const debugShim = process.env.CODEX_WEB_DEBUG_SHIM === "1";
function log(method, args) {
    if (!debugShim)
        return;
    const details = (0, node_util_1.inspect)(args, {
        depth: 2,
        maxArrayLength: 10,
        maxStringLength: 200,
        breakLength: Infinity,
        compact: true,
    }).replaceAll("\n", " ");
    console.log(`[electron-main-stub] ${method} ${details}`.slice(0, 2000));
}
function createDeepStub(pathLabel) {
    const fn = (...args) => {
        log(`${pathLabel}()`, args);
        return undefined;
    };
    return new Proxy(fn, {
        apply(_target, _thisArg, argArray) {
            log(`${pathLabel}()`, argArray);
            return undefined;
        },
        construct(_target, argArray) {
            log(`new ${pathLabel}()`, argArray);
            return {};
        },
        get(_target, prop) {
            // Upstream binds Electron methods before invoking them. Keep the native
            // function helpers so binding a stub still returns a callable function.
            if (prop === "bind" || prop === "call" || prop === "apply") {
                return Reflect.get(_target, prop);
            }
            if (prop === "then") {
                return undefined;
            }
            if (prop === Symbol.toPrimitive) {
                return () => pathLabel;
            }
            return createDeepStub(`${pathLabel}.${String(prop)}`);
        },
    });
}
function createEmitterStub(label) {
    const listeners = new Map();
    const api = {
        on(event, listener) {
            log(`${label}.on`, [event, listener]);
            const eventListeners = listeners.get(event) ?? new Set();
            eventListeners.add(listener);
            listeners.set(event, eventListeners);
            return api;
        },
        once(event, listener) {
            log(`${label}.once`, [event, listener]);
            const wrapped = (...args) => {
                api.removeListener(event, wrapped);
                listener(...args);
            };
            return api.on(event, wrapped);
        },
        addListener(event, listener) {
            log(`${label}.addListener`, [event, listener]);
            return api.on(event, listener);
        },
        removeListener(event, listener) {
            log(`${label}.removeListener`, [event, listener]);
            listeners.get(event)?.delete(listener);
            return api;
        },
        off(event, listener) {
            log(`${label}.off`, [event, listener]);
            return api.removeListener(event, listener);
        },
        emit(event, ...args) {
            log(`${label}.emit`, [event, ...args]);
            for (const listener of listeners.get(event) ?? []) {
                listener(...args);
            }
            return true;
        },
    };
    return api;
}
function createIpcMainEvent(windowId, ports = []) {
    const window = BrowserWindow.fromId(windowId);
    if (!window || window.isDestroyed()) {
        throw new Error(`[electron-main-stub] Renderer window ${windowId} is closed`);
    }
    const sender = window.webContents;
    return {
        returnValue: undefined,
        processId: windowId,
        frameId: 1,
        sender,
        senderFrame: sender.mainFrame,
        ports,
        reply: (channel, ...args) => {
            sender.send(channel, ...args);
        },
    };
}
function createIpcMainStub() {
    const emitter = createEmitterStub("ipcMain");
    const handlers = new Map();
    const bridgeState = getIpcMainBridgeState();
    const pendingPostMessages = new Map();
    const registeredPostMessageChannels = new Set();
    bridgeState.handleRendererPostMessage = (channel, message, ports, windowId) => {
        if (registeredPostMessageChannels.has(channel)) {
            emitter.emit(channel, createIpcMainEvent(windowId, ports), message);
            return;
        }
        const pending = pendingPostMessages.get(channel) ?? [];
        pending.push({ message, ports, windowId });
        pendingPostMessages.set(channel, pending);
    };
    bridgeState.handleRendererInvoke = async (channel, args, windowId) => {
        const handler = handlers.get(channel);
        if (!handler) {
            throw new Error(`[electron-main-stub] No ipcMain.handle for ${channel}`);
        }
        const event = createIpcMainEvent(windowId);
        return await Promise.resolve(handler(event, ...args));
    };
    bridgeState.handleRendererSend = (channel, args, windowId) => {
        const event = createIpcMainEvent(windowId);
        emitter.emit(channel, event, ...args);
    };
    return {
        on(channel, listener) {
            const result = emitter.on(channel, listener);
            registeredPostMessageChannels.add(channel);
            const pending = pendingPostMessages.get(channel);
            if (pending) {
                pendingPostMessages.delete(channel);
                for (const { message, ports, windowId } of pending) {
                    if (!BrowserWindow.fromId(windowId))
                        continue;
                    emitter.emit(channel, createIpcMainEvent(windowId, ports), message);
                }
            }
            return result;
        },
        off: emitter.off,
        handle(channel, handler) {
            log("ipcMain.handle", [channel, handler]);
            handlers.set(channel, handler);
        },
        removeHandler(channel) {
            log("ipcMain.removeHandler", [channel]);
            handlers.delete(channel);
        },
    };
}
let appReady = false;
const commandLineSwitches = new Map();
const commandLineArguments = [];
const appBase = {
    ...createEmitterStub("app"),
    name: "Codex",
    isPackaged: false,
    getName() {
        log("app.getName", []);
        return "Codex";
    },
    getVersion() {
        return globalThis.__CODEX_SHIM_VALUES__.version;
    },
    getLocale() {
        log("app.getLocale", []);
        return "en-US";
    },
    getSystemLocale() {
        log("app.getSystemLocale", []);
        return "en-US";
    },
    getPreferredSystemLanguages() {
        log("app.getPreferredSystemLanguages", []);
        return ["en-US"];
    },
    getPath(name) {
        log("app.getPath", [name]);
        return process.cwd();
    },
    getAppMetrics() {
        log("app.getAppMetrics", []);
        return [];
    },
    getAppPath() {
        log("app.getAppPath", []);
        return process.cwd();
    },
    async getGPUInfo(infoLevel) {
        log("app.getGPUInfo", [infoLevel]);
        return { gpuDevice: [] };
    },
    setName(name) {
        log("app.setName", [name]);
    },
    setPath(name, value) {
        log("app.setPath", [name, value]);
    },
    setAppUserModelId(value) {
        log("app.setAppUserModelId", [value]);
    },
    requestSingleInstanceLock() {
        log("app.requestSingleInstanceLock", []);
        return true;
    },
    isReady() {
        log("app.isReady", []);
        return appReady;
    },
    whenReady() {
        log("app.whenReady", []);
        appReady = true;
        return Promise.resolve();
    },
    commandLine: {
        appendSwitch(name, value) {
            log("app.commandLine.appendSwitch", [name, value]);
            commandLineSwitches.set(name, value ?? "");
        },
        appendArgument(value) {
            log("app.commandLine.appendArgument", [value]);
            commandLineArguments.push(value);
        },
        getSwitchValue(name) {
            log("app.commandLine.getSwitchValue", [name]);
            return commandLineSwitches.get(name) ?? "";
        },
        hasSwitch(name) {
            log("app.commandLine.hasSwitch", [name]);
            return commandLineSwitches.has(name);
        },
        removeSwitch(name) {
            log("app.commandLine.removeSwitch", [name]);
            commandLineSwitches.delete(name);
        },
    },
    on(event, listener) {
        log("app.on", [event, listener]);
        return app;
    },
    once(event, listener) {
        log("app.once", [event, listener]);
        return app;
    },
    quit() {
        log("app.quit", []);
    },
    exit(code) {
        log("app.exit", [code]);
    },
};
const app = new Proxy(appBase, {
    get(target, prop) {
        if (prop in target) {
            return target[prop];
        }
        return createDeepStub(`app.${String(prop)}`);
    },
});
exports.app = app;
class BrowserWindow {
    static isInputShapeSupported() {
        return false;
    }
    static isSystemBackdropSupported() {
        return false;
    }
    static fromId(id) {
        return (BrowserWindow.getAllWindows().find((window) => window.id === id) ?? null);
    }
    static nextId = 1;
    static allWindows = [];
    static focusedWindow = null;
    id;
    destroyed = false;
    readyToShow = false;
    visible = true;
    title = "Codex";
    bounds = { x: 0, y: 0, width: 1280, height: 820 };
    webContents;
    emitter;
    constructor(...args) {
        log("new BrowserWindow", args);
        this.visible = args[0]?.show !== false;
        this.id = BrowserWindow.nextId++;
        this.emitter = createEmitterStub(`BrowserWindow#${this.id}`);
        const webContentsEmitter = createEmitterStub(`BrowserWindow#${this.id}.webContents`);
        this.webContents = new Proxy({
            ...webContentsEmitter,
            id: this.id * 1000 + 1,
            mainFrame: {
                url: "",
                ipc: createEmitterStub(`BrowserWindow#${this.id}.webContents.mainFrame.ipc`),
            },
            getURL: () => {
                log(`BrowserWindow#${this.id}.webContents.getURL`, []);
                return String(this.webContents.mainFrame?.url ??
                    "");
            },
            isDestroyed: () => this.destroyed,
            loadURL: async (url) => {
                log(`BrowserWindow#${this.id}.webContents.loadURL`, [url]);
                await this.loadURL(url);
            },
            loadFile: async (...loadFileArgs) => {
                log(`BrowserWindow#${this.id}.webContents.loadFile`, loadFileArgs);
            },
            openDevTools: (...openDevToolsArgs) => {
                log(`BrowserWindow#${this.id}.webContents.openDevTools`, openDevToolsArgs);
            },
            postMessage: (channel, message, ports = []) => {
                getIpcMainBridgeState().postToRenderer?.(this.webContents.id, channel, message, ports);
            },
            send: (...sendArgs) => {
                log(`BrowserWindow#${this.id}.webContents.send`, sendArgs);
                if (sendArgs.length === 0 || typeof sendArgs[0] !== "string") {
                    return;
                }
                const [channel, ...args] = sendArgs;
                getIpcMainBridgeState().sendToRenderer?.(this.webContents.id, {
                    type: "ipc-main-event",
                    channel,
                    args,
                });
            },
        }, {
            get: (target, prop) => {
                // Async Electron APIs can return this proxy; it must not be thenable.
                if (prop === "then") {
                    return undefined;
                }
                if (prop in target) {
                    return target[prop];
                }
                return createDeepStub(`BrowserWindow#${this.id}.webContents.${String(prop)}`);
            },
        });
        const window = new Proxy(this, {
            get: (target, prop) => {
                if (prop === "then") {
                    return undefined;
                }
                if (prop in target) {
                    return target[prop];
                }
                return createDeepStub(`BrowserWindow#${target.id}.${String(prop)}`);
            },
        });
        BrowserWindow.allWindows.push(window);
        BrowserWindow.focusedWindow = window;
        return window;
    }
    static getAllWindows() {
        log("BrowserWindow.getAllWindows", []);
        return BrowserWindow.allWindows.filter((window) => !window.destroyed);
    }
    static getFocusedWindow() {
        log("BrowserWindow.getFocusedWindow", []);
        if (activeBrowserWebContentsId != null) {
            const active = BrowserWindow.getAllWindows().find((window) => window.webContents.id === activeBrowserWebContentsId);
            if (active) {
                return active;
            }
            activeBrowserWebContentsId = null;
        }
        if (BrowserWindow.focusedWindow && !BrowserWindow.focusedWindow.destroyed) {
            return BrowserWindow.focusedWindow;
        }
        return BrowserWindow.getAllWindows()[0] ?? null;
    }
    static fromWebContents(webContents) {
        log("BrowserWindow.fromWebContents", [webContents]);
        if (!webContents) {
            return null;
        }
        return (BrowserWindow.getAllWindows().find((window) => window.webContents === webContents ||
            window.webContents.id === webContents.id) ?? null);
    }
    on(event, listener) {
        return this.emitter.on(event, listener);
    }
    once(event, listener) {
        return this.emitter.once(event, listener);
    }
    off(event, listener) {
        return this.emitter.off(event, listener);
    }
    removeListener(event, listener) {
        return this.emitter.removeListener(event, listener);
    }
    async loadURL(url) {
        log(`BrowserWindow#${this.id}.loadURL`, [url]);
        this.webContents.mainFrame.url = url;
        await new Promise((resolve) => setImmediate(resolve));
        if (this.destroyed)
            return;
        this.webContents.emit("did-finish-load");
        if (!this.readyToShow) {
            this.readyToShow = true;
            this.emitter.emit("ready-to-show");
        }
    }
    close() {
        log(`BrowserWindow#${this.id}.close`, []);
        this.emitter.emit("close", {
            preventDefault: () => undefined,
        });
        this.destroy();
    }
    destroy() {
        log(`BrowserWindow#${this.id}.destroy`, []);
        if (this.destroyed)
            return;
        this.destroyed = true;
        this.webContents.emit("destroyed");
        BrowserWindow.allWindows = BrowserWindow.allWindows.filter((window) => window !== this);
        if (BrowserWindow.focusedWindow === this) {
            BrowserWindow.focusedWindow = null;
        }
        if (activeBrowserWebContentsId === this.webContents.id) {
            activeBrowserWebContentsId = null;
        }
        this.emitter.emit("closed");
    }
    isDestroyed() {
        log(`BrowserWindow#${this.id}.isDestroyed`, []);
        return this.destroyed;
    }
    isFocused() {
        log(`BrowserWindow#${this.id}.isFocused`, []);
        if (this.destroyed) {
            return false;
        }
        if (activeBrowserWebContentsId != null) {
            return this.webContents.id === activeBrowserWebContentsId;
        }
        return BrowserWindow.focusedWindow === this;
    }
    isVisible() {
        return this.visible && !this.destroyed;
    }
    removeMenu() {
        log(`BrowserWindow#${this.id}.removeMenu`, []);
    }
    getTitle() {
        log(`BrowserWindow#${this.id}.getTitle`, []);
        return this.title;
    }
    setTitle(nextTitle) {
        log(`BrowserWindow#${this.id}.setTitle`, [nextTitle]);
        this.title = nextTitle;
    }
    getBounds() {
        log(`BrowserWindow#${this.id}.getBounds`, []);
        return { ...this.bounds };
    }
    getNormalBounds() {
        return this.getBounds();
    }
    setBounds(nextBounds) {
        log(`BrowserWindow#${this.id}.setBounds`, [nextBounds]);
        this.bounds = {
            x: nextBounds.x ?? this.bounds.x,
            y: nextBounds.y ?? this.bounds.y,
            width: nextBounds.width ?? this.bounds.width,
            height: nextBounds.height ?? this.bounds.height,
        };
    }
    show() {
        log(`BrowserWindow#${this.id}.show`, []);
        this.visible = true;
    }
    hide() {
        log(`BrowserWindow#${this.id}.hide`, []);
        this.visible = false;
    }
    focus() {
        log(`BrowserWindow#${this.id}.focus`, []);
        BrowserWindow.focusedWindow = this;
        this.emitter.emit("focus");
    }
}
exports.BrowserWindow = BrowserWindow;
class WebContentsView {
    constructor(...args) {
        log("new WebContentsView", args);
    }
}
exports.WebContentsView = WebContentsView;
class Menu {
    static applicationMenu = null;
    items = [];
    constructor(items = []) {
        this.items = items;
    }
    static buildFromTemplate(template) {
        log("Menu.buildFromTemplate", [template]);
        const items = template.map((entry) => new MenuItem(entry));
        return new Menu(items);
    }
    static setApplicationMenu(menu) {
        log("Menu.setApplicationMenu", [menu]);
        Menu.applicationMenu = menu;
    }
    static getApplicationMenu() {
        log("Menu.getApplicationMenu", []);
        return Menu.applicationMenu;
    }
    getMenuItemById(id) {
        log("Menu.getMenuItemById", [id]);
        const queue = [...this.items];
        while (queue.length > 0) {
            const candidate = queue.shift();
            if (!candidate) {
                continue;
            }
            if (candidate.id === id) {
                return candidate;
            }
            if (candidate.submenu) {
                queue.push(...candidate.submenu.items);
            }
        }
        return undefined;
    }
    append(item) {
        log("Menu.append", [item]);
        this.items.push(item);
    }
    insert(pos, item) {
        log("Menu.insert", [pos, item]);
        const index = Math.max(0, Math.min(pos, this.items.length));
        this.items.splice(index, 0, item);
    }
    popup(...args) {
        log("Menu.popup", args);
    }
}
exports.Menu = Menu;
class MenuItem {
    checked;
    click;
    enabled;
    id;
    label;
    role;
    submenu;
    type;
    visible;
    constructor(...args) {
        log("new MenuItem", args);
        const [options] = args;
        if (!options || typeof options !== "object") {
            return;
        }
        this.checked =
            typeof options.checked === "boolean" ? options.checked : undefined;
        this.click =
            typeof options.click === "function"
                ? options.click
                : undefined;
        this.enabled =
            typeof options.enabled === "boolean" ? options.enabled : undefined;
        this.id = typeof options.id === "string" ? options.id : undefined;
        this.label = typeof options.label === "string" ? options.label : undefined;
        this.role = typeof options.role === "string" ? options.role : undefined;
        this.type = typeof options.type === "string" ? options.type : undefined;
        this.visible =
            typeof options.visible === "boolean" ? options.visible : undefined;
        const submenu = options.submenu;
        if (Array.isArray(submenu)) {
            this.submenu = Menu.buildFromTemplate(submenu);
            return;
        }
        if (submenu instanceof Menu) {
            this.submenu = submenu;
        }
    }
}
exports.MenuItem = MenuItem;
class Tray {
    constructor(...args) {
        log("new Tray", args);
    }
}
exports.Tray = Tray;
class Notification {
    constructor(...args) {
        log("new Notification", args);
    }
    show() {
        log("Notification.show", []);
    }
}
exports.Notification = Notification;
const pendingWorkspaceDirectoryDialogs = new Map();
let workspaceDirectoryDialogCounter = 0;
function settleWorkspaceDirectoryDialog(requestId, result) {
    const resolve = pendingWorkspaceDirectoryDialogs.get(requestId);
    if (!resolve) {
        return;
    }
    pendingWorkspaceDirectoryDialogs.delete(requestId);
    resolve(result);
}
function isRecordLike(value) {
    return typeof value === "object" && value !== null;
}
function isBrowserWindowLike(value) {
    if (!isRecordLike(value) || !("webContents" in value)) {
        return false;
    }
    const webContents = value.webContents;
    return (isRecordLike(webContents) &&
        typeof webContents.id === "number");
}
const dialog = {
    async showMessageBox(...args) {
        log("dialog.showMessageBox", args);
        return { response: 0 };
    },
    async showOpenDialog(...args) {
        log("dialog.showOpenDialog", args);
        const emptyResult = {
            canceled: true,
            filePaths: [],
            bookmarks: [],
        };
        let targetWindow = null;
        let rawOptions = {};
        if (isBrowserWindowLike(args[0])) {
            targetWindow = args[0];
            if (isRecordLike(args[1])) {
                rawOptions = args[1];
            }
        }
        else if (isRecordLike(args[0])) {
            rawOptions = args[0];
        }
        const properties = Array.isArray(rawOptions.properties)
            ? rawOptions.properties.map(String)
            : [];
        // The browser bridge only presents a directory chooser.
        if (!properties.includes("openDirectory")) {
            return emptyResult;
        }
        const bridgeState = getIpcMainBridgeState();
        const window = targetWindow ??
            BrowserWindow.getFocusedWindow() ??
            BrowserWindow.getAllWindows()[0] ??
            null;
        if (!window || !bridgeState.sendToRenderer) {
            return emptyResult;
        }
        const requestId = `workspace_directory_dialog_${++workspaceDirectoryDialogCounter}`;
        bridgeState.handleWorkspaceDirectoryDialogResult =
            settleWorkspaceDirectoryDialog;
        const result = await new Promise((resolve) => {
            const timeout = setTimeout(() => {
                if (pendingWorkspaceDirectoryDialogs.delete(requestId)) {
                    resolve({ canceled: true, filePaths: [] });
                }
            }, 5 * 60_000);
            pendingWorkspaceDirectoryDialogs.set(requestId, (value) => {
                clearTimeout(timeout);
                resolve(value);
            });
            bridgeState.sendToRenderer?.(window.webContents.id, {
                type: "ipc-main-event",
                channel: "codex-web:workspace-directory-dialog",
                args: [
                    {
                        requestId,
                        title: typeof rawOptions.title === "string"
                            ? rawOptions.title
                            : undefined,
                        defaultPath: typeof rawOptions.defaultPath === "string"
                            ? rawOptions.defaultPath
                            : undefined,
                    },
                ],
            });
        });
        return {
            canceled: result.canceled,
            filePaths: result.canceled ? [] : result.filePaths,
            bookmarks: [],
        };
    },
};
exports.dialog = dialog;
const crashReporter = {
    start(...args) {
        log("crashReporter.start", args);
    },
};
exports.crashReporter = crashReporter;
const net = {
    isOnline() {
        // There is no Chromium network monitor in the headless host. Let transports
        // attempt reconnects and determine connectivity from their own results.
        return true;
    },
    async fetch(input, init) {
        // log("net.fetch", [input, init]);
        if (typeof globalThis.fetch === "function") {
            return globalThis.fetch(input, init);
        }
        return new Response("", { status: 204 });
    },
    request(options) {
        return new net_request_1.NetRequest(options);
    },
};
exports.net = net;
const autoUpdater = createEmitterStub("autoUpdater");
exports.autoUpdater = autoUpdater;
const ipcMain = createIpcMainStub();
exports.ipcMain = ipcMain;
const nativeTheme = {
    ...createEmitterStub("nativeTheme"),
    shouldUseDarkColors: false,
    shouldUseDarkColorsForSystemIntegratedUI: false,
    shouldUseHighContrastColors: false,
    shouldUseInvertedColorScheme: false,
    themeSource: "system",
};
exports.nativeTheme = nativeTheme;
const nativeImage = {
    createEmpty() {
        log("nativeImage.createEmpty", []);
        return {
            isEmpty: () => true,
        };
    },
    createFromPath(imagePath) {
        log("nativeImage.createFromPath", [imagePath]);
        return {
            // Image decoding is unsupported in the headless host.
            isEmpty: () => true,
        };
    },
};
exports.nativeImage = nativeImage;
const powerMonitor = {
    ...createEmitterStub("powerMonitor"),
    getSystemIdleState(_idleThreshold) {
        return "unknown";
    },
    getSystemIdleTime() {
        return 0;
    },
    isOnBatteryPower() {
        return false;
    },
};
exports.powerMonitor = powerMonitor;
// Desktop shortcuts and sleep inhibitors have no native window in the web host.
const globalShortcut = {
    register(...args) {
        log("globalShortcut.register", args);
        return false;
    },
    isRegistered(_accelerator) {
        return false;
    },
    unregister(...args) {
        log("globalShortcut.unregister", args);
    },
    unregisterAll() { },
};
exports.globalShortcut = globalShortcut;
const powerSaveBlocker = {
    start(type) {
        log("powerSaveBlocker.start", [type]);
        return 0;
    },
    stop(id) {
        log("powerSaveBlocker.stop", [id]);
    },
    isStarted(_id) {
        return false;
    },
};
exports.powerSaveBlocker = powerSaveBlocker;
const screen = {
    ...createEmitterStub("screen"),
    isCursorScreenPointSupported() {
        return false;
    },
    getAllDisplays() {
        log("screen.getAllDisplays", []);
        return [this.getPrimaryDisplay()];
    },
    getDisplayMatching() {
        log("screen.getDisplayMatching", []);
        return this.getPrimaryDisplay();
    },
    getPrimaryDisplay() {
        log("screen.getPrimaryDisplay", []);
        return {
            id: 1,
            scaleFactor: 2,
            size: { width: 1440, height: 900 },
            workArea: { x: 0, y: 0, width: 1440, height: 900 },
            workAreaSize: { width: 1440, height: 900 },
            bounds: { x: 0, y: 0, width: 1440, height: 900 },
        };
    },
};
exports.screen = screen;
const protocol = {
    registerSchemesAsPrivileged(...args) {
        log("protocol.registerSchemesAsPrivileged", args);
    },
    handle(...args) {
        log("protocol.handle", args);
    },
    registerStringProtocol(...args) {
        log("protocol.registerStringProtocol", args);
    },
};
exports.protocol = protocol;
function createSessionStub(label) {
    const emitter = createEmitterStub(label);
    return {
        cookies: {
            ...createEmitterStub(`${label}.cookies`),
            async get(...args) {
                log(`${label}.cookies.get`, args);
                return [];
            },
            async remove(...args) {
                log(`${label}.cookies.remove`, args);
            },
            async set(...args) {
                log(`${label}.cookies.set`, args);
            },
        },
        async getDownloadHistory() {
            return [];
        },
        async loadExtension(extensionPath) {
            log(`${label}.loadExtension`, [extensionPath]);
            return {
                id: "stub-extension",
                name: "Stub Extension",
                path: extensionPath,
                version: "0.0.0",
            };
        },
        getUserAgent() {
            log(`${label}.getUserAgent`, []);
            return "Mozilla/5.0 AppleWebKit/537.36 Chrome/120 Safari/537.36";
        },
        off: emitter.off,
        on: emitter.on,
        once: emitter.once,
        protocol,
        removeListener: emitter.removeListener,
        // Browser downloads are managed by the client, not an Electron session.
        setDownloadWarningHandler(...args) {
            log(`${label}.setDownloadWarningHandler`, args);
        },
        setOpenURLHandler(...args) {
            log(`${label}.setOpenURLHandler`, args);
        },
        setWebContentsActivationHandler(...args) {
            log(`${label}.setWebContentsActivationHandler`, args);
        },
        setPermissionCheckHandler(...args) {
            log(`${label}.setPermissionCheckHandler`, args);
        },
        setPermissionRequestHandler(...args) {
            log(`${label}.setPermissionRequestHandler`, args);
        },
        setPermissionPromptHandler(...args) {
            log(`${label}.setPermissionPromptHandler`, args);
        },
        setPreferredLanguages(languages) {
            log(`${label}.setPreferredLanguages`, [languages]);
        },
        setWebsiteReportingEnabled(enabled) {
            log(`${label}.setWebsiteReportingEnabled`, [enabled]);
        },
        webRequest: {
            onBeforeRequest(...args) {
                log(`${label}.webRequest.onBeforeRequest`, args);
            },
            onBeforeSendHeaders(...args) {
                log(`${label}.webRequest.onBeforeSendHeaders`, args);
            },
        },
    };
}
const partitionSessions = new Map();
const session = {
    defaultSession: createSessionStub("session.defaultSession"),
    fromPartition(partition) {
        log("session.fromPartition", [partition]);
        let partitionSession = partitionSessions.get(partition);
        if (!partitionSession) {
            partitionSession = createSessionStub(`session.fromPartition(${partition})`);
            partitionSessions.set(partition, partitionSession);
        }
        return partitionSession;
    },
};
exports.session = session;
const webContents = {
    fromId(id) {
        log("webContents.fromId", [id]);
        return BrowserWindow.getAllWindows().find((window) => window.webContents.id === id)?.webContents;
    },
    getAllWebContents() {
        log("webContents.getAllWebContents", []);
        return BrowserWindow.getAllWindows().map((window) => window.webContents);
    },
    getFocusedWebContents() {
        log("webContents.getFocusedWebContents", []);
        return BrowserWindow.getFocusedWindow()?.webContents ?? null;
    },
};
exports.webContents = webContents;
const electronModule = new Proxy({
    app,
    BrowserWindow,
    ipcMain,
    autoUpdater,
    crashReporter,
    MessageChannelMain: message_port_1.MessageChannelMain,
    Menu,
    MenuItem,
    net,
    nativeImage,
    nativeTheme,
    Notification,
    powerMonitor,
    powerSaveBlocker,
    globalShortcut,
    protocol,
    screen,
    session,
    Tray,
    utilityProcess: utility_process_1.utilityProcess,
    WebContentsView,
    webContents,
    dialog,
}, {
    get(target, prop) {
        if (prop in target) {
            return target[prop];
        }
        return createDeepStub(`electron.${String(prop)}`);
    },
});
getIpcMainBridgeState().setBrowserWindowFocus = setBrowserWindowFocus;
exports.default = electronModule;
//# sourceMappingURL=index.js.map