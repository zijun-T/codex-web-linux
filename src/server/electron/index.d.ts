import { NetRequest } from "./net-request";
import { MessageChannelMain } from "./message-port";
import { utilityProcess } from "./utility-process";
type StubListener = (...args: unknown[]) => void;
declare function createEmitterStub(label: string): {
    addListener: (event: string, listener: StubListener) => unknown;
    emit: (event: string, ...args: unknown[]) => boolean;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    once: (event: string, listener: StubListener) => unknown;
    removeListener: (event: string, listener: StubListener) => unknown;
};
declare const appBase: {
    name: string;
    isPackaged: boolean;
    getName(): string;
    getVersion(): string;
    getLocale(): string;
    getSystemLocale(): string;
    getPreferredSystemLanguages(): string[];
    getPath(name: string): string;
    getAppMetrics(): unknown[];
    getAppPath(): string;
    getGPUInfo(infoLevel: string): Promise<{
        gpuDevice: unknown[];
    }>;
    setName(name: string): void;
    setPath(name: string, value: string): void;
    setAppUserModelId(value: string): void;
    requestSingleInstanceLock(): boolean;
    isReady(): boolean;
    whenReady(): Promise<void>;
    commandLine: {
        appendSwitch(name: string, value?: string): void;
        appendArgument(value: string): void;
        getSwitchValue(name: string): string;
        hasSwitch(name: string): boolean;
        removeSwitch(name: string): void;
    };
    on(event: string, listener: (...args: unknown[]) => void): unknown;
    once(event: string, listener: (...args: unknown[]) => void): unknown;
    quit(): void;
    exit(code?: number): void;
    addListener: (event: string, listener: StubListener) => unknown;
    emit: (event: string, ...args: unknown[]) => boolean;
    off: (event: string, listener: StubListener) => unknown;
    removeListener: (event: string, listener: StubListener) => unknown;
};
declare const app: typeof appBase;
declare class BrowserWindow {
    static isInputShapeSupported(): boolean;
    static isSystemBackdropSupported(): boolean;
    static fromId(id: number): BrowserWindow | null;
    static nextId: number;
    static allWindows: BrowserWindow[];
    static focusedWindow: BrowserWindow | null;
    id: number;
    private destroyed;
    private readyToShow;
    private visible;
    private title;
    private bounds;
    webContents: Record<string, unknown>;
    private readonly emitter;
    constructor(...args: unknown[]);
    static getAllWindows(): BrowserWindow[];
    static getFocusedWindow(): BrowserWindow | null;
    static fromWebContents(webContents: {
        id?: unknown;
    } | null | undefined): BrowserWindow | null;
    on(event: string, listener: StubListener): unknown;
    once(event: string, listener: StubListener): unknown;
    off(event: string, listener: StubListener): unknown;
    removeListener(event: string, listener: StubListener): unknown;
    loadURL(url: string): Promise<void>;
    close(): void;
    destroy(): void;
    isDestroyed(): boolean;
    isFocused(): boolean;
    isVisible(): boolean;
    removeMenu(): void;
    getTitle(): string;
    setTitle(nextTitle: string): void;
    getBounds(): {
        height: number;
        width: number;
        x: number;
        y: number;
    };
    getNormalBounds(): {
        height: number;
        width: number;
        x: number;
        y: number;
    };
    setBounds(nextBounds: {
        height?: number;
        width?: number;
        x?: number;
        y?: number;
    }): void;
    show(): void;
    hide(): void;
    focus(): void;
}
declare class WebContentsView {
    constructor(...args: unknown[]);
}
declare class Menu {
    static applicationMenu: Menu | null;
    items: MenuItem[];
    constructor(items?: MenuItem[]);
    static buildFromTemplate(template: unknown[]): Menu;
    static setApplicationMenu(menu: Menu | null): void;
    static getApplicationMenu(): Menu | null;
    getMenuItemById(id: string): MenuItem | undefined;
    append(item: MenuItem): void;
    insert(pos: number, item: MenuItem): void;
    popup(...args: unknown[]): void;
}
declare class MenuItem {
    checked?: boolean;
    click?: (...args: unknown[]) => unknown;
    enabled?: boolean;
    id?: string;
    label?: string;
    role?: string;
    submenu?: Menu;
    type?: string;
    visible?: boolean;
    constructor(...args: unknown[]);
}
declare class Tray {
    constructor(...args: unknown[]);
}
declare class Notification {
    constructor(...args: unknown[]);
    show(): void;
}
declare const dialog: {
    showMessageBox(...args: unknown[]): Promise<{
        response: number;
    }>;
    showOpenDialog(...args: unknown[]): Promise<{
        canceled: boolean;
        filePaths: string[];
        bookmarks: string[];
    }>;
};
declare const crashReporter: {
    start(...args: unknown[]): void;
};
declare const net: {
    isOnline(): boolean;
    fetch(input: string | URL, init?: RequestInit): Promise<Response>;
    request(options: ConstructorParameters<typeof NetRequest>[0]): NetRequest;
};
declare const autoUpdater: {
    addListener: (event: string, listener: StubListener) => unknown;
    emit: (event: string, ...args: unknown[]) => boolean;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    once: (event: string, listener: StubListener) => unknown;
    removeListener: (event: string, listener: StubListener) => unknown;
};
declare const ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => void;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    removeHandler: (channel: string) => void;
};
declare const nativeTheme: {
    shouldUseDarkColors: boolean;
    shouldUseDarkColorsForSystemIntegratedUI: boolean;
    shouldUseHighContrastColors: boolean;
    shouldUseInvertedColorScheme: boolean;
    themeSource: string;
    addListener: (event: string, listener: StubListener) => unknown;
    emit: (event: string, ...args: unknown[]) => boolean;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    once: (event: string, listener: StubListener) => unknown;
    removeListener: (event: string, listener: StubListener) => unknown;
};
declare const nativeImage: {
    createEmpty(): {
        isEmpty: () => boolean;
    };
    createFromPath(imagePath: string): {
        isEmpty: () => boolean;
    };
};
declare const powerMonitor: {
    getSystemIdleState(_idleThreshold: number): string;
    getSystemIdleTime(): number;
    isOnBatteryPower(): boolean;
    addListener: (event: string, listener: StubListener) => unknown;
    emit: (event: string, ...args: unknown[]) => boolean;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    once: (event: string, listener: StubListener) => unknown;
    removeListener: (event: string, listener: StubListener) => unknown;
};
declare const globalShortcut: {
    register(...args: unknown[]): boolean;
    isRegistered(_accelerator: string): boolean;
    unregister(...args: unknown[]): void;
    unregisterAll(): void;
};
declare const powerSaveBlocker: {
    start(type: string): number;
    stop(id: number): void;
    isStarted(_id: number): boolean;
};
declare const screen: {
    isCursorScreenPointSupported(): boolean;
    getAllDisplays(): Array<{
        id: number;
        scaleFactor: number;
        size: {
            height: number;
            width: number;
        };
        workArea: {
            height: number;
            width: number;
            x: number;
            y: number;
        };
        workAreaSize: {
            height: number;
            width: number;
        };
        bounds: {
            height: number;
            width: number;
            x: number;
            y: number;
        };
    }>;
    getDisplayMatching(): {
        id: number;
        scaleFactor: number;
        size: {
            height: number;
            width: number;
        };
        workArea: {
            height: number;
            width: number;
            x: number;
            y: number;
        };
        workAreaSize: {
            height: number;
            width: number;
        };
        bounds: {
            height: number;
            width: number;
            x: number;
            y: number;
        };
    };
    getPrimaryDisplay(): {
        id: number;
        scaleFactor: number;
        size: {
            height: number;
            width: number;
        };
        workArea: {
            height: number;
            width: number;
            x: number;
            y: number;
        };
        workAreaSize: {
            height: number;
            width: number;
        };
        bounds: {
            height: number;
            width: number;
            x: number;
            y: number;
        };
    };
    addListener: (event: string, listener: StubListener) => unknown;
    emit: (event: string, ...args: unknown[]) => boolean;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    once: (event: string, listener: StubListener) => unknown;
    removeListener: (event: string, listener: StubListener) => unknown;
};
declare const protocol: {
    registerSchemesAsPrivileged(...args: unknown[]): void;
    handle(...args: unknown[]): void;
    registerStringProtocol(...args: unknown[]): void;
};
declare function createSessionStub(label: string): {
    cookies: ReturnType<typeof createEmitterStub> & {
        get: (...args: unknown[]) => Promise<unknown[]>;
        remove: (...args: unknown[]) => Promise<void>;
        set: (...args: unknown[]) => Promise<void>;
    };
    getUserAgent: () => string;
    getDownloadHistory: () => Promise<unknown[]>;
    loadExtension: (extensionPath: string) => Promise<{
        id: string;
        name: string;
        path: string;
        version: string;
    }>;
    off: (event: string, listener: StubListener) => unknown;
    on: (event: string, listener: StubListener) => unknown;
    once: (event: string, listener: StubListener) => unknown;
    protocol: typeof protocol;
    removeListener: (event: string, listener: StubListener) => unknown;
    setDownloadWarningHandler: (...args: unknown[]) => void;
    setOpenURLHandler: (...args: unknown[]) => void;
    setWebContentsActivationHandler: (...args: unknown[]) => void;
    setPermissionCheckHandler: (...args: unknown[]) => void;
    setPermissionRequestHandler: (...args: unknown[]) => void;
    setPermissionPromptHandler: (...args: unknown[]) => void;
    setPreferredLanguages: (languages: string[]) => void;
    setWebsiteReportingEnabled: (enabled: boolean) => void;
    webRequest: {
        onBeforeRequest: (...args: unknown[]) => void;
        onBeforeSendHeaders: (...args: unknown[]) => void;
    };
};
declare const session: {
    defaultSession: {
        cookies: ReturnType<typeof createEmitterStub> & {
            get: (...args: unknown[]) => Promise<unknown[]>;
            remove: (...args: unknown[]) => Promise<void>;
            set: (...args: unknown[]) => Promise<void>;
        };
        getUserAgent: () => string;
        getDownloadHistory: () => Promise<unknown[]>;
        loadExtension: (extensionPath: string) => Promise<{
            id: string;
            name: string;
            path: string;
            version: string;
        }>;
        off: (event: string, listener: StubListener) => unknown;
        on: (event: string, listener: StubListener) => unknown;
        once: (event: string, listener: StubListener) => unknown;
        protocol: typeof protocol;
        removeListener: (event: string, listener: StubListener) => unknown;
        setDownloadWarningHandler: (...args: unknown[]) => void;
        setOpenURLHandler: (...args: unknown[]) => void;
        setWebContentsActivationHandler: (...args: unknown[]) => void;
        setPermissionCheckHandler: (...args: unknown[]) => void;
        setPermissionRequestHandler: (...args: unknown[]) => void;
        setPermissionPromptHandler: (...args: unknown[]) => void;
        setPreferredLanguages: (languages: string[]) => void;
        setWebsiteReportingEnabled: (enabled: boolean) => void;
        webRequest: {
            onBeforeRequest: (...args: unknown[]) => void;
            onBeforeSendHeaders: (...args: unknown[]) => void;
        };
    };
    fromPartition(partition: string): ReturnType<typeof createSessionStub>;
};
declare const webContents: {
    fromId(id: number): Record<string, unknown> | undefined;
    getAllWebContents(): Record<string, unknown>[];
    getFocusedWebContents(): Record<string, unknown> | null;
};
declare const electronModule: Record<string, unknown>;
export { app, autoUpdater, BrowserWindow, ipcMain, Menu, MenuItem, MessageChannelMain, net, nativeImage, nativeTheme, Notification, powerMonitor, powerSaveBlocker, globalShortcut, protocol, screen, session, Tray, utilityProcess, WebContentsView, webContents, crashReporter, dialog, };
export default electronModule;
//# sourceMappingURL=index.d.ts.map