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
import { type MobileAppHostAdapter } from "./mobile";
export type MobileHostAdapterWithProbe = MobileAppHostAdapter & {
    /** Diagnostic: raw JSON-RPC request through the same app-host connection. */
    sendRawRequest?(method: string, params?: unknown): Promise<unknown>;
};
export declare function createMobileHostAdapter(): MobileHostAdapterWithProbe;
export declare function isMobileHostAvailable(): boolean;
/**
 * Attach the adapter to the mobile module as soon as the upstream main bundle
 * has created its host services. Returns a stop function.
 */
export declare function attachMobileHostAdapter(mobile: {
    setAdapter(adapter: MobileAppHostAdapter | null): void;
}, options?: {
    timeoutMs?: number;
    onReady?: (adapter: MobileAppHostAdapter) => void;
}): () => void;
//# sourceMappingURL=mobile-host-adapter.d.ts.map