import { EventEmitter } from "node:events";
import { MessagePort } from "node:worker_threads";
export type PortMessage = {
    data: unknown;
    ports: MessagePortMain[];
};
/** Electron's EventEmitter interface around a transferable Node MessagePort. */
export declare class MessagePortMain extends EventEmitter {
    private readonly port;
    private started;
    private closed;
    constructor(port: MessagePort);
    postMessage(data: unknown, ports?: MessagePortMain[]): void;
    start(): void;
    close(): void;
    /** Move ownership; Node retains messages queued before start(). */
    detach(): MessagePort;
    private finish;
}
export declare class MessageChannelMain {
    readonly port1: MessagePortMain;
    readonly port2: MessagePortMain;
    constructor();
}
export type PortPacket = {
    type: "message-port-message";
    portId: string;
    data: unknown;
    portIds: string[];
} | {
    type: "message-port-close";
    portId: string;
};
/** Relay transferred endpoints over transports that cannot transfer native ports. */
export declare class MessagePortBridge {
    private readonly send;
    private readonly ports;
    constructor(send: (packet: PortPacket) => void);
    exportPorts(ports: MessagePortMain[]): string[];
    importPorts(ids: string[]): MessagePortMain[];
    receive(packet: PortPacket): void;
    close(): void;
    private bind;
}
//# sourceMappingURL=message-port.d.ts.map