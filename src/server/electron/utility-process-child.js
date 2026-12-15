"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_events_1 = require("node:events");
const module_1 = require("../module");
const message_port_1 = require("./message-port");
const process_versions_1 = require("./process-versions");
function send(packet) {
    if (process.connected)
        process.send?.(packet, () => { });
}
class ParentPort extends node_events_1.EventEmitter {
    pending = [];
    receive(message) {
        if (this.listenerCount("message"))
            this.emit("message", message);
        else
            this.pending.push(message);
    }
    on(event, listener) {
        super.on(event, listener);
        if (event === "message")
            queueMicrotask(() => {
                while (this.pending.length && this.listenerCount("message"))
                    this.emit("message", this.pending.shift());
            });
        return this;
    }
    postMessage(data) {
        send({ type: "utility-message", data, portIds: [] });
    }
}
const parentPort = new ParentPort();
const bridge = new message_port_1.MessagePortBridge(send);
Object.assign(process, { parentPort, type: "utility" });
process.on("message", (packet) => {
    if (packet.type === "utility-message")
        parentPort.receive({
            data: packet.data,
            ports: bridge.importPorts(packet.portIds),
        });
    else
        bridge.receive(packet);
});
process.once("disconnect", () => {
    bridge.close();
    parentPort.emit("close");
    setImmediate(() => process.exit(0));
});
const entrypoint = process.argv[2];
if (!entrypoint)
    throw new Error("Missing utility process entrypoint");
process.argv.splice(1, 1);
(0, process_versions_1.installElectronProcessVersions)();
(0, module_1.installModuleAliasHook)();
require(entrypoint);
//# sourceMappingURL=utility-process-child.js.map