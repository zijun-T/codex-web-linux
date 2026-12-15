import { type ForkOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { type MessagePortMain, type PortPacket } from "./message-port";
export type UtilityPacket = PortPacket | {
    type: "utility-message";
    data: unknown;
    portIds: string[];
};
type UtilityOptions = Pick<ForkOptions, "cwd" | "env" | "execArgv"> & {
    serviceName?: string;
    stdio?: "pipe" | "ignore" | "inherit";
};
declare class UtilityProcess extends EventEmitter {
    private readonly child;
    private readonly bridge;
    private exited;
    constructor(modulePath: string, args: string[], options: UtilityOptions);
    get pid(): number | undefined;
    get stdout(): import("node:stream").Readable | null;
    get stderr(): import("node:stream").Readable | null;
    kill(): boolean;
    postMessage(data: unknown, ports?: MessagePortMain[]): void;
    private send;
}
export declare const utilityProcess: {
    fork(modulePath: string, args?: string[], options?: UtilityOptions): UtilityProcess;
};
export {};
//# sourceMappingURL=utility-process.d.ts.map