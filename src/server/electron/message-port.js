"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MessagePortBridge = exports.MessageChannelMain = exports.MessagePortMain = void 0;
const node_crypto_1 = require("node:crypto");
const node_events_1 = require("node:events");
const node_worker_threads_1 = require("node:worker_threads");
/** Electron's EventEmitter interface around a transferable Node MessagePort. */
class MessagePortMain extends node_events_1.EventEmitter {
    port;
    started = false;
    closed = false;
    constructor(port) {
        super();
        this.port = port;
        port.on("close", () => this.finish());
        port.unref();
    }
    postMessage(data, ports = []) {
        if (this.closed)
            return;
        const transferred = ports.map((p) => p.detach());
        this.port.postMessage({ data, ports: transferred }, transferred);
    }
    start() {
        if (this.closed || this.started)
            return;
        this.started = true;
        this.port.on("message", ({ data, ports }) => {
            this.emit("message", {
                data,
                ports: ports.map((p) => new MessagePortMain(p)),
            });
        });
        this.port.unref();
    }
    close() {
        if (this.closed)
            return;
        this.port.close();
        this.finish();
    }
    /** Move ownership; Node retains messages queued before start(). */
    detach() {
        if (this.closed)
            throw new Error("Cannot transfer a closed MessagePort");
        this.closed = true;
        this.port.removeAllListeners();
        this.removeAllListeners();
        return this.port;
    }
    finish() {
        if (this.closed)
            return;
        this.closed = true;
        this.emit("close");
        this.removeAllListeners();
    }
}
exports.MessagePortMain = MessagePortMain;
class MessageChannelMain {
    port1;
    port2;
    constructor() {
        const channel = new node_worker_threads_1.MessageChannel();
        this.port1 = new MessagePortMain(channel.port1);
        this.port2 = new MessagePortMain(channel.port2);
    }
}
exports.MessageChannelMain = MessageChannelMain;
/** Relay transferred endpoints over transports that cannot transfer native ports. */
class MessagePortBridge {
    send;
    ports = new Map();
    constructor(send) {
        this.send = send;
    }
    exportPorts(ports) {
        return ports.map((port) => {
            const id = (0, node_crypto_1.randomUUID)();
            this.bind(id, new MessagePortMain(port.detach()));
            return id;
        });
    }
    importPorts(ids) {
        return ids.map((id) => {
            if (this.ports.has(id))
                throw new Error("Duplicate transferred MessagePort id");
            const channel = new MessageChannelMain();
            this.bind(id, channel.port1);
            return channel.port2;
        });
    }
    receive(packet) {
        const port = this.ports.get(packet.portId);
        if (!port)
            return;
        if (packet.type === "message-port-close") {
            this.ports.delete(packet.portId);
            port.close();
        }
        else {
            port.postMessage(packet.data, this.importPorts(packet.portIds));
        }
    }
    close() {
        const ports = [...this.ports.values()];
        this.ports.clear();
        for (const port of ports)
            port.close();
    }
    bind(id, port) {
        this.ports.set(id, port);
        port.on("message", ({ data, ports }) => {
            this.send({
                type: "message-port-message",
                portId: id,
                data,
                portIds: this.exportPorts(ports),
            });
        });
        port.once("close", () => {
            if (this.ports.delete(id))
                this.send({ type: "message-port-close", portId: id });
        });
        port.start();
    }
}
exports.MessagePortBridge = MessagePortBridge;
//# sourceMappingURL=message-port.js.map