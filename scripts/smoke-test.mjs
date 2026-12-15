#!/usr/bin/env node
// Browser smoke test for codex-web-linux.
//
// Requires a running instance (dev/staging recommended) and Chrome/Chromium
// reachable through CHROME_PATH or a standard system path.
//
//   node scripts/smoke-test.mjs [url]
//   SMOKE_URL=http://127.0.0.1:8215/ node scripts/smoke-test.mjs
//
// Checks: page renders, no page errors, randomUUID polyfill, terminal panel
// opens via Show tabs -> New tab -> Terminal, and the page survives a
// WebSocket drop without a full reload (session resume).

import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const url =
  process.argv.find((arg) => /^https?:\/\//.test(arg)) ??
  process.env.SMOKE_URL ??
  "http://127.0.0.1:8215/";
const loginPassword = process.env.SMOKE_PASSWORD ?? "";

const chromeCandidates = [
  process.env.CHROME_PATH,
  process.env.PUPPETEER_EXECUTABLE_PATH,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) =>
  existsSync(candidate),
);
if (!executablePath) {
  console.error(
    "smoke-test: no Chrome/Chromium found; set CHROME_PATH to a binary",
  );
  process.exit(2);
}

const screenshotDirArg = process.argv.indexOf("--screenshots");
const screenshotDir =
  screenshotDirArg >= 0 ? process.argv[screenshotDirArg + 1] : undefined;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const page = await browser.newPage();
const pageErrors = [];
const consoleErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: String(error) });
    console.log(`FAIL  ${name}: ${error}`);
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

try {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });

  if (loginPassword) {
    const loginBox = await page.$('input[name="password"]');
    if (loginBox) {
      await page.type('input[name="password"]', loginPassword);
      await Promise.all([
        page
          .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 120000 })
          .catch(() => null),
        page.click('button[type="submit"]'),
      ]);
    }
  }

  await check("shell renders", async () => {
    assert(
      !(await page.$('input[name="password"]')),
      "login page is still shown (set SMOKE_PASSWORD when auth is enabled)",
    );
    await page.waitForFunction(
      () => document.body.innerText.includes("What should we work on?"),
      { timeout: 120000 },
    );
    assert(
      (await page.evaluate(() => document.body.innerText.length)) > 100,
      "body text too short",
    );
  });

  await check("no page errors", async () => {
    assert(pageErrors.length === 0, pageErrors.join(" | ").slice(0, 300));
  });

  await check("no unexpected console errors", async () => {
    const unexpected = consoleErrors.filter(
      (text) => !/Statsig|ab\.chatgpt\.com|chatgpt\.com\/ces/i.test(text),
    );
    assert(unexpected.length === 0, unexpected.join(" | ").slice(0, 300));
  });

  await check("crypto.randomUUID available (plain-HTTP LAN)", async () => {
    const kind = await page.evaluate(() => typeof crypto.randomUUID);
    assert(kind === "function", `crypto.randomUUID is ${kind}`);
  });

  await check("terminal panel opens via Show tabs -> Terminal", async () => {
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("button")].some(
          (candidate) =>
            (candidate.getAttribute("aria-label") ||
              candidate.textContent.trim()) === "Show tabs",
        ),
      { timeout: 30000 },
    );
    const clickedTabs = await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) =>
          (candidate.getAttribute("aria-label") || candidate.textContent.trim()) ===
          "Show tabs",
      );
      button?.click();
      return Boolean(button);
    });
    assert(clickedTabs, "Show tabs button not found");
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll("button")].some(
          (candidate) => candidate.textContent.trim() === "Terminal",
        ),
      { timeout: 20000 },
    );
    const clickedTerminal = await page.evaluate(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent.trim() === "Terminal",
      );
      button?.click();
      return Boolean(button);
    });
    assert(clickedTerminal, "Terminal tile not found");
    await page.waitForSelector(".xterm", { timeout: 30000 });
    await page.waitForFunction(
      () => {
        const rows = document.querySelector(".xterm-rows");
        return rows && rows.innerText.length > 0;
      },
      { timeout: 30000 },
    );
  });

  if (screenshotDir) {
    await page.screenshot({
      path: path.join(screenshotDir, "smoke.png"),
    });
  }

  await check("WebSocket drop reconnects without a full page reload", async () => {
    await page.evaluate(() => {
      window.__smokeMarker = "alive";
    });
    const client = await page.createCDPSession();
    await client.send("Network.enable");
    await client.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await sleep(3000);
    await client.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await sleep(8000);
    const state = await page.evaluate(() => ({
      marker: window.__smokeMarker,
      navEntries: performance.getEntriesByType("navigation").length,
      textLength: document.body.innerText.length,
    }));
    assert(
      state.marker === "alive",
      "page reloaded during reconnect (marker lost)",
    );
    assert(state.navEntries === 1, `navigation entries: ${state.navEntries}`);
    assert(state.textLength > 100, "page blank after reconnect");
  });
} finally {
  await browser.close();
}

const failed = results.filter((result) => !result.ok);
console.log("");
console.log(
  `smoke-test: ${results.length - failed.length}/${results.length} passed`,
);
if (failed.length > 0) {
  for (const failure of failed) console.error(`  - ${failure.name}: ${failure.error}`);
  process.exit(1);
}
