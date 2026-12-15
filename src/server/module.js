"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.installModuleAliasHook = installModuleAliasHook;
const node_child_process_1 = __importDefault(require("node:child_process"));
const node_module_1 = __importDefault(require("node:module"));
const node_path_1 = __importDefault(require("node:path"));
const node_worker_threads_1 = __importDefault(require("node:worker_threads"));
const desktopAppPrefix = node_path_1.default.resolve(__dirname, "../../scratch/asar") + node_path_1.default.sep;
const workerPreloadPath = node_path_1.default.join(__dirname, "electron/worker-preload.js");
const childProcessWithHiddenWindows = {
    ...node_child_process_1.default,
    spawn(command, args, options) {
        const [argv, spawnOptions] = Array.isArray(args) || args == null ? [args ?? [], options] : [[], args];
        return node_child_process_1.default.spawn(command, argv, {
            ...spawnOptions,
            windowsHide: true,
        });
    },
};
const desktopWorkerThreads = {
    ...node_worker_threads_1.default,
    Worker: new Proxy(node_worker_threads_1.default.Worker, {
        construct(target, args, newTarget) {
            const options = args[1];
            const execArgv = options?.execArgv ?? process.execArgv;
            if (!execArgv.includes(workerPreloadPath)) {
                args[1] = {
                    ...options,
                    execArgv: [...execArgv, "--require", workerPreloadPath],
                };
            }
            return Reflect.construct(target, args, newTarget);
        },
    }),
};
function installModuleAliasHook() {
    const moduleWithLoad = node_module_1.default;
    const originalLoad = moduleWithLoad._load;
    moduleWithLoad._load = function moduleAliasLoad(request, parent, isMain) {
        if (request === "original-fs") {
            return originalLoad.call(this, "node:fs", parent, isMain);
        }
        if (request === "node:child_process" || request === "child_process") {
            return childProcessWithHiddenWindows;
        }
        if ((request === "node:worker_threads" || request === "worker_threads") &&
            parent?.filename.startsWith(desktopAppPrefix)) {
            return desktopWorkerThreads;
        }
        if (request === "electron") {
            return originalLoad.call(this, node_path_1.default.resolve(node_path_1.default.resolve(__dirname, "../.."), "src/server/electron/index.js"), parent, isMain);
        }
        return originalLoad.call(this, request, parent, isMain);
    };
}
//# sourceMappingURL=module.js.map