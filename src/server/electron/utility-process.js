"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.utilityProcess = void 0;
const node_child_process_1 = require("node:child_process");
const node_events_1 = require("node:events");
const node_path_1 = __importDefault(require("node:path"));
const message_port_1 = require("./message-port");
class UtilityProcess extends node_events_1.EventEmitter {
    child;
    bridge;
    exited = false;
    constructor(modulePath, args, options) {
        super();
        const output = options.stdio ?? "inherit";
        this.child = (0, node_child_process_1.fork)(node_path_1.default.join(__dirname, "utility-process-child.js"), [node_path_1.default.resolve(modulePath), ...args], {
            cwd: options.cwd,
            env: options.env,
            execArgv: options.execArgv ?? [],
            serialization: "advanced",
            stdio: ["ignore", output, output, "ipc"],
        });
        this.bridge = new message_port_1.MessagePortBridge((packet) => this.send(packet));
        this.child.on("message", (packet) => {
            if (packet.type === "utility-message")
                this.emit("message", packet.data);
            else
                this.bridge.receive(packet);
        });
        this.child.on("spawn", () => this.emit("spawn"));
        this.child.on("error", (error) => this.emit("error", error));
        this.child.on("disconnect", () => this.bridge.close());
        this.child.on("exit", (code) => {
            this.exited = true;
            this.bridge.close();
            this.emit("exit", code ?? -1);
        });
    }
    get pid() {
        return this.exited ? undefined : this.child.pid;
    }
    get stdout() {
        return this.child.stdout;
    }
    get stderr() {
        return this.child.stderr;
    }
    kill() {
        return this.child.kill();
    }
    postMessage(data, ports = []) {
        if (!this.child.connected)
            return;
        this.send({
            type: "utility-message",
            data,
            portIds: this.bridge.exportPorts(ports),
        });
    }
    send(packet) {
        if (!this.child.connected)
            return;
        this.child.send(packet, (error) => {
            if (error && this.child.connected)
                this.emit("error", error);
        });
    }
}
exports.utilityProcess = {
    fork(modulePath, args = [], options = {}) {
        return new UtilityProcess(modulePath, args, options);
    },
};
//# sourceMappingURL=utility-process.js.map