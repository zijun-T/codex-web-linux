#!/usr/bin/env node
// Upgrade to a newer official ChatGPT desktop .deb, with backup and rollback.
//
//   node scripts/upgrade.mjs --deb /path/to/chatgpt_<ver>_amd64.deb
//   node scripts/upgrade.mjs --version 26.1209.41427
//   node scripts/upgrade.mjs --apply --service codex-web-linux \
//        --smoke-url http://127.0.0.1:8215/
//   node scripts/upgrade.mjs --rollback --apply
//
// Without --apply the script only rebuilds in place (the running service picks
// up the new build on its next restart). With --apply it stops the user unit,
// upgrades, starts it again and (optionally) runs the browser smoke test; a
// failed prepare/build/patch-verification/smoke triggers an automatic rollback
// to the previous scratch/ tree.

import { spawnSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratch = path.join(repo, "scratch");
const backup = path.join(repo, "scratch.prev");

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const debPath = option("--deb");
const version = option("--version");
const debUrl = option("--url");
const source = option("--source", debPath ? "local" : "download");
const service = option("--service", "codex-web-linux");
const smokeUrl = option("--smoke-url");
const apply = flag("--apply");
const keep = flag("--keep");
const rollback = flag("--rollback");

const home = process.env.HOME ?? os.homedir();
const env = {
  ...process.env,
  PATH: [
    process.env.CODEX_WEB_NODE_DIR,
    `${home}/.local/node24/bin`,
    `${repo}/node_modules/.bin`,
    `${home}/.local/bin`,
    process.env.PATH ?? "",
  ]
    .filter(Boolean)
    .join(":"),
  CODEX_APP_SOURCE: source,
  CODEX_WEB_DEB: debPath ?? "/tmp/chatgpt.deb",
};
if (version) env.APP_VERSION = version;
if (debUrl) env.CODEX_WEB_DEB_URL = debUrl;

const systemdEnv = (() => {
  const out = { ...env };
  if (!out.XDG_RUNTIME_DIR) out.XDG_RUNTIME_DIR = `/run/user/${process.getuid()}`;
  if (!out.DBUS_SESSION_BUS_ADDRESS) {
    out.DBUS_SESSION_BUS_ADDRESS = `unix:path=${out.XDG_RUNTIME_DIR}/bus`;
  }
  return out;
})();

function run(label, command, commandArgs, extraEnv = env) {
  console.log(`\n== ${label}`);
  const result = spawnSync(command, commandArgs, {
    cwd: repo,
    stdio: "inherit",
    env: extraEnv,
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${result.status ?? "signal"})`);
  }
}

function systemctl(action) {
  const result = spawnSync("systemctl", ["--user", action, service], {
    cwd: repo,
    stdio: "inherit",
    env: systemdEnv,
  });
  return result.status === 0;
}

function wasActive() {
  const result = spawnSync("systemctl", ["--user", "is-active", service], {
    cwd: repo,
    env: systemdEnv,
    encoding: "utf8",
  });
  return result.stdout?.trim() === "active";
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForHttp(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { method: "GET" });
      if (response.ok) return true;
    } catch {}
    await sleep(1000);
  }
  return false;
}

function backupScratch() {
  if (!existsSync(scratch)) return false;
  rmSync(backup, { recursive: true, force: true });
  renameSync(scratch, backup);
  console.log(`backup: ${backup}`);
  return true;
}

function restoreScratch() {
  if (!existsSync(backup)) {
    console.error("rollback: no scratch.prev backup present");
    return false;
  }
  rmSync(scratch, { recursive: true, force: true });
  renameSync(backup, scratch);
  console.log("rollback: restored previous scratch/ tree");
  return true;
}

function finish(success) {
  if (success && !keep) {
    rmSync(backup, { recursive: true, force: true });
    console.log("cleanup: removed scratch.prev");
  }
  process.exit(success ? 0 : 1);
}

async function main() {
  console.log(`repo: ${repo}`);
  console.log(
    `source: ${source}${debPath ? ` deb=${debPath}` : ""}${version ? ` version=${version}` : ""}`,
  );
  console.log(`service: ${service} apply=${apply} rollback=${rollback}`);

  if (rollback) {
    if (!existsSync(backup)) {
      console.error("rollback: nothing to restore");
      process.exit(1);
    }
    if (apply && wasActive()) systemctl("stop");
    const restored = restoreScratch();
    if (apply) {
      systemctl("start");
      if (smokeUrl) {
        await waitForHttp(smokeUrl);
        run("smoke test", "node", ["scripts/smoke-test.mjs", smokeUrl]);
      }
    }
    finish(restored);
  }

  const serviceWasActive = apply ? wasActive() : false;
  if (apply && serviceWasActive) {
    if (!systemctl("stop")) {
      console.error("upgrade: could not stop service; aborting before modifying scratch/");
      process.exit(1);
    }
  }

  let backedUp = false;
  let applied = false;
  try {
    backedUp = backupScratch();
    if (!backedUp) {
      console.warn(
        "warning: scratch/ did not exist; no backup is available for rollback",
      );
    }

    run("prepare (download/unpack/patches)", "bash", ["scripts/prepare"]);
    run("build:browser", "npm", ["run", "build:browser"]);
    run("build:server", "npm", ["run", "build:server"]);
    run("precompress", "node", ["scripts/precompress-assets.mjs", "--force"]);
    run("verify patches", "python3", ["scripts/verify_patches"]);

    if (apply) {
      if (!systemctl("start")) {
        throw new Error("could not start service after upgrade");
      }
      applied = true;
      const healthUrl = smokeUrl ?? "http://127.0.0.1:8215/";
      if (!(await waitForHttp(healthUrl))) {
        throw new Error(`service did not become healthy at ${healthUrl}`);
      }
      if (smokeUrl) {
        run("smoke test", "node", ["scripts/smoke-test.mjs", smokeUrl]);
      }
    }
    finish(true);
  } catch (error) {
    console.error(`\nupgrade failed: ${error.message}`);
    if (applied && apply) systemctl("stop");
    if (backedUp) {
      restoreScratch();
      if (apply && serviceWasActive) systemctl("start");
    }
    finish(false);
  }
}

await main();
