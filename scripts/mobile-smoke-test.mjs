#!/usr/bin/env node
// End-to-end smoke test for the /m lightweight mobile client.
//
// Runs against a local codex-web instance (same process/app-host as the
// desktop client). Uses puppeteer-core + a system Chromium.
//
//   node scripts/mobile-smoke-test.mjs [baseUrl] [--screenshots dir] [--auth-url url]
//
// Environment:
//   SMOKE_MOBILE_URL        base URL (default http://127.0.0.1:18215)
//   SMOKE_AUTH_URL          second instance with CODEX_WEB_PASSWORD_HASH set
//                           (optional; enables login-redirect/401 checks)
//   SMOKE_PASSWORD          password for SMOKE_AUTH_URL
//   SMOKE_PROMPT            chat prompt (default "Reply with exactly: PONG")
//   SMOKE_REPLY_EXPECT      expected reply token (default "PONG")
//   SMOKE_REPLY_TIMEOUT_MS  reply timeout (default 120000)
//   SMOKE_SKIP_MODEL=1      skip the chat/turn checks (UI-only run)
//   SMOKE_CHANNELS_EXPECT   comma separated channel ids expected from
//                           /m/api/channels (default: whatever the server says)
//   CHROME_PATH             Chromium binary (default /usr/bin/chromium)
//
// Checks: mobile shell renders, PWA manifest, channel switcher jump, thread
// list, open thread, send message and receive a streamed reply (SSE + DOM),
// approval/ask card (only if one is already visible), model switching, 401 ->
// login redirect, no requests to the production host.
//
// Exit code: 0 when no check failed, 1 otherwise. Skipped checks are reported
// with SKIP and do not fail the run.

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import puppeteer from "puppeteer-core";

const argv = process.argv.slice(2);
function flagValue(name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}
const positionalUrl = argv.find((arg) => /^https?:\/\//.test(arg));
const stripSlash = (value) => String(value || "").replace(/\/+$/, "");

const baseUrl = stripSlash(
  positionalUrl ?? process.env.SMOKE_MOBILE_URL ?? process.env.SMOKE_URL ?? "http://127.0.0.1:18215",
);
const authBaseUrl = stripSlash(flagValue("--auth-url") ?? process.env.SMOKE_AUTH_URL ?? "");
const password = process.env.SMOKE_PASSWORD ?? "";
const screenshotDir = flagValue("--screenshots") ?? process.env.SMOKE_SCREENSHOT_DIR ?? "";
// A fresh token per run: a fixed token can match an older message in the
// thread history and mask a reply that never arrived.
const replyToken = process.env.SMOKE_REPLY_TOKEN ?? `E2E${Date.now().toString(36).toUpperCase()}`;
const prompt = process.env.SMOKE_PROMPT ?? `Reply with exactly: ${replyToken}`;
const replyExpect = process.env.SMOKE_REPLY_EXPECT ?? replyToken;
const replyTimeoutMs = Number(process.env.SMOKE_REPLY_TIMEOUT_MS ?? 120000);
const skipModel = process.env.SMOKE_SKIP_MODEL === "1";
const expectedChannelIds = (process.env.SMOKE_CHANNELS_EXPECT ?? "")
  .split(",")
  .map((id) => id.trim())
  .filter(Boolean);
const productionHost = process.env.SMOKE_PRODUCTION_HOST ?? "192.0.2.10";

const chromeCandidates = [
  process.env.CHROME_PATH,
  process.env.PUPPETEER_EXECUTABLE_PATH,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) => existsSync(candidate));
if (!executablePath) {
  console.error("mobile-smoke-test: no Chrome/Chromium found; set CHROME_PATH");
  process.exit(2);
}

if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
let screenshotSeq = 0;
async function shot(page, name) {
  if (!screenshotDir) return;
  screenshotSeq += 1;
  try {
    await page.screenshot({
      path: path.join(screenshotDir, `${String(screenshotSeq).padStart(2, "0")}-${name}.png`),
      fullPage: false,
    });
  } catch {
    // Screenshots are evidence only; never fail a check on them.
  }
}

const results = [];
const notes = [];
let pageErrors = [];
let consoleErrors = [];
let pageRequests = [];

class SkipError extends Error {}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: "passed", detail: detail ?? "" });
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (error) {
    if (error instanceof SkipError) {
      results.push({ name, status: "skipped", detail: error.message });
      console.log(`SKIP  ${name} — ${error.message}`);
      notes.push(`${name}: ${error.message}`);
      return;
    }
    results.push({ name, status: "failed", detail: String(error?.message ?? error) });
    console.log(`FAIL  ${name} — ${String(error?.message ?? error)}`);
  }
}
async function skip(name, reason) {
  results.push({ name, status: "skipped", detail: reason });
  console.log(`SKIP  ${name} — ${reason}`);
  notes.push(`${name}: ${reason}`);
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DEBUG = process.env.SMOKE_DEBUG === "1";
function dbg(...parts) {
  if (DEBUG) console.error("[debug]", ...parts);
}

// ---------------------------------------------------------------------------
// DOM discovery helpers (adaptive: data-testid first, then accessible names)
// ---------------------------------------------------------------------------

const CLICKABLE_SELECTOR = [
  "button",
  "a",
  "[role='button']",
  "[role='link']",
  "[role='menuitem']",
  "[role='option']",
  "[role='tab']",
  "[role='switch']",
  "[data-testid]",
  "summary",
  "label",
].join(",");

async function collect(page, selector, filterVisible = true) {
  const handles = await page.$$(selector);
  const items = [];
  for (const handle of handles) {
    let info;
    try {
      info = await handle.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        return {
          tag: el.tagName.toLowerCase(),
          text: text.slice(0, 300),
          aria: el.getAttribute("aria-label") || "",
          title: el.getAttribute("title") || "",
          placeholder: el.getAttribute("placeholder") || "",
          testid: el.getAttribute("data-testid") || "",
          role: el.getAttribute("role") || "",
          href: el.getAttribute("href") || "",
          value: el.value ?? "",
          disabled: Boolean(el.disabled),
          visible:
            rect.width > 0 &&
            rect.height > 0 &&
            style.visibility !== "hidden" &&
            style.display !== "none" &&
            style.opacity !== "0",
          rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
        };
      });
    } catch {
      continue;
    }
    if (!filterVisible || info.visible) items.push({ handle, ...info });
  }
  return items;
}

function describe(item) {
  return `[${item.tag}${item.testid ? ` data-testid=${item.testid}` : ""}${item.aria ? ` aria=${item.aria}` : ""}] "${(item.text || item.title || item.placeholder || "").slice(0, 50)}"`;
}

async function elementMatchesText(page, item, needles) {
  const haystack = `${item.testid} ${item.aria} ${item.title} ${item.text} ${item.href} ${item.value}`.toLowerCase();
  return needles.some((needle) => needle && haystack.includes(String(needle).toLowerCase()));
}

async function queryApi(pathname, options) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // keep null
  }
  return { status: response.status, headers: response.headers, text, json };
}

// Records EventSource traffic + DOM probes on every document before page JS.
async function installHooks(page) {
  await page.evaluateOnNewDocument(() => {
    window.__smokeEvents = [];
    try {
      const Original = window.EventSource;
      if (Original) {
        const wrapped = new Proxy(Original, {
          construct(target, args) {
            const source = new target(...args);
            const originalAdd = source.addEventListener.bind(source);
            source.addEventListener = function addEventListener(type, listener, options) {
              const interesting =
                type === "delta" || type === "done" || type === "ready" || type === "approval" || type === "error";
              if (interesting && typeof listener === "function") {
                originalAdd(
                  type,
                  (event) => {
                    try {
                      window.__smokeEvents.push({
                        type,
                        at: Date.now(),
                        data: String(event.data ?? "").slice(0, 4000),
                      });
                    } catch {
                      // ignore
                    }
                    return listener.call(source, event);
                  },
                  options,
                );
                return;
              }
              return originalAdd(type, listener, options);
            };
            return source;
          },
        });
        window.EventSource = wrapped;
      }
    } catch {
      // event recording is best-effort
    }
  });
}

function wirePage(page) {
  page.on("pageerror", (error) => pageErrors.push(String(error)));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("request", (request) => {
    try {
      pageRequests.push({ url: request.url(), method: request.method(), page: page.url() });
    } catch {
      // ignore
    }
  });
}

const IGNORED_CONSOLE = /Statsig|ab\.chatgpt\.com|chatgpt\.com\/ces|chat\.openai\.com|telemetry|Failed to load resource.*favicon/i;
function unexpectedConsoleErrors() {
  return consoleErrors.filter((text) => !IGNORED_CONSOLE.test(text));
}

async function bodyText(page) {
  return page.evaluate(() => document.body?.innerText ?? "");
}
async function waitForText(page, needle, timeout = 15000) {
  await page.waitForFunction(
    (want) => (document.body?.innerText ?? "").includes(want),
    { timeout, polling: 100 },
    needle,
  );
}
async function waitForUrlPrefix(page, prefix, timeout = 20000) {
  await page.waitForFunction(
    (want) => location.href.startsWith(want),
    { timeout, polling: 100 },
    prefix,
  );
}

async function findChannelSwitcher(page) {
  const testid = await collect(page, "[data-testid*='channel' i], [aria-label*='channel' i], [aria-label*='通道']", false);
  const visible = testid.filter((item) => item.visible);
  if (visible.length > 0) return visible;
  const clickables = await collect(page, CLICKABLE_SELECTOR);
  return clickables.filter((item) => /channel|通道|切换|server|节点/i.test(`${item.testid} ${item.aria} ${item.title} ${item.text}`));
}

const INTERACTIVE_TAGS = new Set(["a", "button", "summary", "label", "input", "textarea", "option", "select"]);
const INTERACTIVE_ROLES = new Set(["button", "link", "menuitem", "option", "tab", "switch", "checkbox", "radio"]);

async function findClickableByText(page, needles, selector = CLICKABLE_SELECTOR) {
  const items = await collect(page, selector);
  // Prefer real controls; containers such as <section data-testid="channel-sheet">
  // only contain the label text and must never swallow the click.
  const candidates = items.filter(
    (item) => INTERACTIVE_TAGS.has(item.tag) || INTERACTIVE_ROLES.has(item.role),
  );
  for (const item of candidates) {
    if (await elementMatchesText(page, item, needles)) return item;
  }
  return null;
}

async function findChannelOption(page, target) {
  const items = await collect(page, "[data-testid='channel-option'], a[href]");
  return (
    items.find(
      (item) =>
        item.href.replace(/\/+$/, "") === `${target.url}/m` ||
        item.href.startsWith(target.url) ||
        item.text.includes(target.name),
    ) ?? null
  );
}

async function findComposer(page) {
  const selectors = [
    "[data-testid='composer'] textarea",
    "[data-testid='composer'] [contenteditable='true']",
    "textarea[data-testid*='composer' i]",
    "textarea[data-testid*='input' i]",
    "textarea",
    "input[type='text']",
    "[contenteditable='true']",
  ];
  for (const selector of selectors) {
    const items = await collect(page, selector);
    if (items.length > 0) {
      // Prefer a large, bottom-positioned input.
      items.sort((a, b) => b.rect.y - a.rect.y || b.rect.w * b.rect.h - a.rect.w * a.rect.h);
      return items[0];
    }
  }
  return null;
}

async function findSendButton(page) {
  const candidates = await collect(page, CLICKABLE_SELECTOR);
  const scored = [];
  for (const item of candidates) {
    const label = `${item.testid} ${item.aria} ${item.title} ${item.text}`.toLowerCase();
    let score = 0;
    if (/send|发送|submit|提交/.test(label)) score += 3;
    if (item.tag === "button" && /send|发送/.test(label)) score += 2;
    if (item.rect.y > 0 && item.rect.y > 200) score += 1;
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.item ?? null;
}

async function typeInto(page, item, text) {
  const handle = item.handle;
  await handle.click({ delay: 20 }).catch(() => {});
  // Select-all + delete to start clean, then type with real key events.
  await page.keyboard.down("Control");
  await page.keyboard.press("KeyA");
  await page.keyboard.up("Control");
  await page.keyboard.press("Backspace");
  await handle.type(text, { delay: 10 });
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

let context;
try {
  // Phase A: unauthenticated local instance (baseUrl).
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await installHooks(page);
  wirePage(page);

  let channelsPayload = null;
  let threadsPayload = null;
  let activeThreadId = null;
  let activeThreadDetail = null;

  try {
    await page.goto(`${baseUrl}/m`, { waitUntil: "domcontentloaded", timeout: 60000 });
  } catch (error) {
    console.error(`mobile-smoke-test: cannot open ${baseUrl}/m: ${error}`);
    process.exitCode = 2;
    throw error;
  }

  // --- 1. shell renders -----------------------------------------------------
  await check("mobile shell renders at /m", async () => {
    assert(!(await page.$('input[name="password"]')), "login page shown without auth configured");
    await page.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 40, { timeout: 30000 });
    const info = await page.evaluate(() => ({
      textLength: (document.body?.innerText ?? "").trim().length,
      title: document.title,
      viewportMeta: document.querySelector('meta[name="viewport"]')?.getAttribute("content") ?? "",
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      url: location.href,
    }));
    assert(info.textLength > 40, `body text too short (${info.textLength})`);
    assert(info.viewportMeta.includes("width=device-width"), `viewport meta missing/invalid: ${info.viewportMeta}`);
    assert(info.overflowX <= 2, `horizontal overflow ${info.overflowX}px at 412px viewport`);
    await shot(page, "mobile-shell");
    return `title="${info.title}", text=${info.textLength}, overflowX=${info.overflowX}`;
  });

  // --- 2. PWA manifest ------------------------------------------------------
  await check("PWA manifest linked and served", async () => {
    const manifestHref = await page.evaluate(
      () => document.querySelector('link[rel="manifest"]')?.getAttribute("href") ?? "",
    );
    assert(manifestHref, "no <link rel=manifest> in /m HTML");
    const manifestUrl = new URL(manifestHref, `${baseUrl}/m/`).toString();
    const response = await fetch(manifestUrl);
    assert(response.ok, `manifest ${manifestUrl} -> HTTP ${response.status}`);
    const manifest = await response.json();
    assert(manifest && typeof manifest === "object", "manifest is not JSON");
    assert(Array.isArray(manifest.icons) && manifest.icons.length > 0, "manifest has no icons");
    return `${manifestUrl} (${response.status}), icons=${manifest.icons.length}`;
  });

  // --- 3. channels API + switcher -------------------------------------------
  let channelSwitch = null;
  await check("channel switcher visible and jumps to another channel", async () => {
    const channelsRes = await queryApi("/m/api/channels");
    assert(channelsRes.status === 200, `/m/api/channels -> HTTP ${channelsRes.status}`);
    channelsPayload = channelsRes.json;
    assert(channelsPayload && Array.isArray(channelsPayload.channels), "channels payload has no channels[]");
    const channels = channelsPayload.channels;
    assert(channels.length >= 2, `only ${channels.length} channel(s) configured; need >=2 for the jump test`);
    assert(
      channels.some((channel) => channel.current === true),
      "no channel marked current:true",
    );
    assert(
      channelsPayload.current === channels.find((channel) => channel.current)?.id,
      `current "${channelsPayload.current}" does not match flagged channel`,
    );
    if (expectedChannelIds.length > 0) {
      for (const id of expectedChannelIds) {
        assert(channels.some((channel) => channel.id === id), `expected channel id "${id}" missing from /m/api/channels`);
      }
    }
    const current = channels.find((channel) => channel.current);
    const target = channels.find((channel) => !channel.current);
    assert(target, "no non-current channel to switch to");
    channelSwitch = { current, target };

    // The switcher UI must expose the channel names (or a control labelled 通道/channel).
    const deadline = Date.now() + 10000;
    let trigger = null;
    let targetEl = null;
    while (Date.now() < deadline) {
      const switchers = await findChannelSwitcher(page);
      const pageText = await bodyText(page);
      const namesShown = channels.every((channel) => pageText.includes(channel.name));
      const targetVisible = await findChannelOption(page, target);
      if (targetVisible) {
        targetEl = targetVisible;
        break;
      }
      if (switchers.length > 0) {
        trigger = switchers[0];
        // open a collapsed switcher if needed: click and look again
        await trigger.handle.click().catch(() => {});
        // Let the bottom sheet finish its entrance animation: clicking a
        // moving element by coordinates can land on the backdrop instead.
        await sleep(900);
        const afterOpen = await findChannelOption(page, target);
        if (afterOpen) {
          targetEl = afterOpen;
          break;
        }
        await shot(page, "channels-open");
        await page.keyboard.press("Escape").catch(() => {});
      } else if (namesShown) {
        // Channel names are rendered directly and the target name may be an
        // <option> in a native select; try <select> below.
        break;
      }
      await sleep(300);
    }

    if (!targetEl) {
      // Try a native <select> channel control.
      const selects = await page.$$("select");
      for (const select of selects) {
        const options = await select.$$eval("option", (nodes) =>
          nodes.map((node) => ({ value: node.value, text: (node.textContent ?? "").trim() })),
        );
        const match = options.find(
          (option) =>
            option.text.includes(target.name) ||
            option.value === target.id ||
            option.value.startsWith(target.url),
        );
        if (match) {
          const pagesBefore = await browser.pages();
          await select.select(match.value);
          const navigated = await Promise.race([
            waitForUrlPrefix(page, target.url, 8000).then(() => true).catch(() => false),
            sleep(1000).then(async () => {
              const after = (await browser.pages()).filter((candidate) => !pagesBefore.includes(candidate));
              return after.some((candidate) => candidate.url().startsWith(target.url));
            }),
          ]);
          assert(navigated, `selecting channel "${target.name}" did not navigate to ${target.url}`);
          const newPages = (await browser.pages()).filter((candidate) => !pagesBefore.includes(candidate));
          if (newPages.length > 0) {
            const popup = newPages[0];
            await popup.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 20, { timeout: 15000 }).catch(() => {});
            assert(popup.url().startsWith(target.url), `popup opened ${popup.url()}, expected ${target.url}/m`);
            await popup.close();
          }
          return `native <select> switched to ${target.name} (${target.url})`;
        }
      }
      assert(false, "channel switcher/channel target not found in /m DOM");
    }

    if (!trigger) await shot(page, "channels-open").catch(() => {});
    dbg(
      "channel click target:",
      JSON.stringify({
        trigger: trigger ? describe(trigger) : null,
        target: describe(targetEl),
        rect: targetEl.rect,
        href: targetEl.href,
        url: page.url(),
      }),
    );
    const pagesBefore = await browser.pages();
    const navPromise = page
      .waitForNavigation({ waitUntil: "domcontentloaded", timeout: 12000 })
      .catch(() => null);
    await targetEl.handle.click().catch((error) => dbg("click threw:", String(error)));
    // Same-tab navigation resolves navPromise; a popup shows up in browser.pages().
    await Promise.race([navPromise, sleep(2500)]);
    dbg("url after channel click:", page.url(), "sheets open:", await page.evaluate(() => Boolean(document.querySelector("[data-testid='channel-sheet']"))));
    if (!page.url().startsWith(target.url)) {
      const newPages = (await browser.pages()).filter((candidate) => !pagesBefore.includes(candidate));
      if (newPages.length > 0) {
        const popup = newPages[0];
        await popup
          .waitForFunction((want) => location.href.startsWith(want), { timeout: 10000, polling: 100 }, target.url)
          .catch(() => {});
        assert(popup.url().startsWith(target.url), `popup opened ${popup.url()}, expected ${target.url}/m`);
        await popup.close();
        return `channel jump opened ${target.url} in a new tab`;
      }
      await waitForUrlPrefix(page, target.url, 10000);
    }
    await page.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 20, { timeout: 15000 }).catch(() => {});
    assert(!page.url().startsWith("chrome-error://"), `navigation error page for ${target.url}`);
    const contextText = await page.evaluate(() => (document.body?.innerText ?? "").trim());
    if (/input\[name="password"\]/.test(await page.content())) {
      throw new Error(`channel "${target.name}" redirected to a login page; expected an unauthenticated target for the jump test`);
    }
    assert(contextText.length > 20, `channel target ${target.url} rendered an empty page`);
    await shot(page, "channel-switched");
    await page.goto(`${baseUrl}/m`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 40, { timeout: 30000 });
    return `${current.id} -> ${target.id} (${target.url})`;
  });

  // --- 4. thread list loads -------------------------------------------------
  await check("thread list loads", async () => {
    const res = await queryApi("/m/api/threads?limit=50");
    assert(res.status === 200, `/m/api/threads -> HTTP ${res.status} ${res.text.slice(0, 120)}`);
    threadsPayload = res.json;
    assert(threadsPayload && Array.isArray(threadsPayload.threads), "threads payload has no threads[]");
    if (threadsPayload.threads.length === 0) {
      return "API returned 0 threads (isolated CODEX_HOME has no history)";
    }
    activeThreadId = threadsPayload.threads[0].id;
    const titles = threadsPayload.threads.map((thread) => thread.title).filter(Boolean);
    const deadline = Date.now() + 12000;
    let shown = false;
    while (Date.now() < deadline) {
      const text = await bodyText(page);
      if (titles.some((title) => title && text.includes(title.slice(0, Math.min(title.length, 24))))) {
        shown = true;
        break;
      }
      const items = await collect(page, "[data-testid*='thread' i], [data-thread-id], a[href*='thread']");
      if (items.length > 0) {
        shown = true;
        break;
      }
      await sleep(250);
    }
    assert(shown, `no thread titles/items visible in /m (API returned ${threadsPayload.threads.length})`);
    await shot(page, "thread-list");
    return `API threads=${threadsPayload.threads.length}, first="${threadsPayload.threads[0].title ?? activeThreadId}"`;
  });

  // --- 5. open thread -------------------------------------------------------
  await check("open a thread and show history", async () => {
    assert(activeThreadId, "no thread id available from the list check");
    const detailRes = await queryApi(`/m/api/threads/${encodeURIComponent(activeThreadId)}`);
    assert(detailRes.status === 200, `/m/api/threads/:id -> HTTP ${detailRes.status}`);
    activeThreadDetail = detailRes.json;
    const messages = activeThreadDetail.messages ?? activeThreadDetail.thread?.messages ?? [];
    assert(Array.isArray(messages), "thread detail has no messages[]");
    const firstTitle = threadsPayload?.threads?.[0]?.title ?? "";
    const unique = (value) => value.replace(/\s+/g, " ").trim().slice(0, 28);

    // Find and click the thread item (by title, else data-testid, else hash link).
    let target =
      (firstTitle && (await findClickableByText(page, [unique(firstTitle)]))) ||
      (await findClickableByText(page, [activeThreadId])) ||
      null;
    if (!target) {
      const itemSelectors = [
        "[data-testid='thread-item']",
        "[data-testid*='thread' i]",
        "[data-thread-id]",
        "a[href*='thread']",
        "li",
      ];
      for (const selector of itemSelectors) {
        const items = await collect(page, selector);
        const filtered = items.filter((item) => !/new|新|create|创建/i.test(item.text));
        if (filtered.length > 0) {
          target = filtered[0];
          break;
        }
      }
    }
    const canNavigateByHash = await page.evaluate(() => /thread|chat/.test(location.hash) || location.pathname !== "/m");
    if (target) {
      await target.handle.click();
      await sleep(500);
    }
    // Some clients open the thread only via URL hash; try that if the click did nothing.
    const composerEarly = await findComposer(page);
    const urlNow = page.url();
    if (!composerEarly && !canNavigateByHash) {
      const hashCandidates = [`#/thread/${activeThreadId}`, `#thread/${activeThreadId}`, `#/t/${activeThreadId}`, `?thread=${activeThreadId}`];
      for (const suffix of hashCandidates) {
        await page.goto(`${baseUrl}/m/${suffix}`, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
        await sleep(800);
        if (await findComposer(page)) break;
      }
    } else if (!composerEarly) {
      const hashCandidates = [`#/thread/${activeThreadId}`, `#thread/${activeThreadId}`, `#/t/${activeThreadId}`, `?thread=${activeThreadId}`];
      for (const suffix of hashCandidates) {
        await page.evaluate((nextHash) => {
          if (nextHash.startsWith("#")) location.hash = nextHash;
          else history.replaceState(null, "", nextHash);
        }, suffix);
        await sleep(600);
        if (await findComposer(page)) break;
      }
    }

    // Wait for the composer (thread view) and at least one historical message
    // snippet when the thread has messages.
    let composer = null;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      composer = await findComposer(page);
      if (composer) break;
      await sleep(300);
    }
    assert(composer, `composer not found after opening thread ${activeThreadId} (url=${page.url()})`);
    const snippets = messages
      .map((message) => unique(message.text ?? ""))
      .filter((snippet) => snippet.length >= 4)
      .slice(-4);
    if (snippets.length > 0) {
      let matched = false;
      const textDeadline = Date.now() + 8000;
      while (Date.now() < textDeadline) {
        const text = (await bodyText(page)).replace(/\s+/g, " ");
        if (snippets.some((snippet) => text.includes(snippet))) {
          matched = true;
          break;
        }
        await sleep(300);
      }
      assert(matched, `opened thread does not show any of its ${messages.length} historical messages`);
    }
    await shot(page, "thread-open");
    return `thread=${activeThreadId}, messages=${messages.length}, url=${page.url()}`;
  });

  // --- 6. send message + streaming reply ------------------------------------
  const streamState = { sent: false, replySeen: false, deltaEvents: 0, doneStatus: null, errorText: "" };
  if (skipModel) {
    await skip("send message and receive streamed reply", "SMOKE_SKIP_MODEL=1");
  } else if (!activeThreadId) {
    await skip("send message and receive streamed reply", "no thread available to send into");
  } else {
    await check("send message and receive a streamed reply", async () => {
      const composer = await findComposer(page);
      assert(composer, "composer input not found");
      // Reset observation windows.
      await page.evaluate(() => {
        window.__smokeEvents = [];
        window.__smokeProbe = { samples: [], active: true };
        const tick = () => {
          const probe = window.__smokeProbe;
          if (!probe.active) return;
          const text = document.body?.innerText ?? "";
          probe.samples.push({ t: Date.now(), len: text.length, tail: text.slice(-120) });
          if (probe.samples.length > 2400) probe.active = false;
          else setTimeout(tick, 100);
        };
        tick();
      });

      await typeInto(page, composer, prompt);
      const responsePromise = page
        .waitForResponse(
          (response) =>
            response.url().includes(`/m/api/threads/${encodeURIComponent(activeThreadId)}/messages`) &&
            response.request().method() === "POST",
          { timeout: 20000 },
        )
        .catch(() => null);
      let sendButton = await findSendButton(page);
      if (sendButton) {
        await sendButton.handle.click();
      } else {
        await page.keyboard.press("Enter");
      }
      const response = await responsePromise;
      if (response) {
        const status = response.status();
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          // ignore
        }
        assert(status === 200 && payload?.ok !== false, `POST messages -> HTTP ${status} ${JSON.stringify(payload)}`);
        streamState.sent = true;
      } else {
        // Some clients may not issue the POST via fetch we can intercept (e.g.
        // EventSource-only); fall back to checking the UI state.
        await sleep(1500);
      }

      // Poll for the reply token in ASSISTANT output only (the prompt itself
      // contains the token, so whole-body text would always match), and wait
      // for the turn to settle (`done` + composer re-enabled).
      const deadline = Date.now() + replyTimeoutMs;
      let finalText = "";
      let replyAt = 0;
      while (Date.now() < deadline) {
        const state = await page.evaluate(() => ({
          text: document.body?.innerText ?? "",
          events: (window.__smokeEvents ?? []).map((event) => ({ type: event.type, at: event.at, data: event.data })),
          assistantText: Array.from(
            document.querySelectorAll(
              "[data-testid='message'][data-role='assistant'], [data-testid='streaming-message']",
            ),
          )
            .map((el) => el.innerText ?? "")
            .join("\n"),
          streaming: Boolean(document.querySelector("[data-testid='streaming-message']")),
          inputDisabled: Boolean(
            document.querySelector("[data-testid='composer-input'], textarea")?.disabled,
          ),
        }));
        finalText = state.text;
        const events = state.events;
        streamState.deltaEvents = events.filter((event) => event.type === "delta").length;
        const doneEvent = events.find((event) => event.type === "done");
        if (doneEvent) {
          try {
            const parsed = JSON.parse(doneEvent.data);
            streamState.doneStatus = parsed.status ?? parsed.state ?? "done";
            if (parsed.error) streamState.errorText = String(parsed.error);
          } catch {
            streamState.doneStatus = "done";
          }
        }
        const errorEvent = events.find((event) => event.type === "error");
        if (errorEvent) {
          try {
            const parsed = JSON.parse(errorEvent.data);
            streamState.errorText = String(parsed.message ?? parsed.error ?? errorEvent.data);
          } catch {
            streamState.errorText = errorEvent.data;
          }
        }
        if (!streamState.replySeen && state.assistantText.includes(replyExpect)) {
          streamState.replySeen = true;
          replyAt = Date.now();
        }
        if (streamState.replySeen) {
          const settled = !state.streaming && state.inputDisabled === false;
          if (settled && (doneEvent || Date.now() - replyAt > 2500)) break;
          if (Date.now() - replyAt > 30000) break;
        }
        await sleep(400);
      }

      const probe = await page.evaluate(() => {
        const p = window.__smokeProbe;
        if (p) p.active = false;
        const samples = p?.samples ?? [];
        const distinct = new Set();
        let firstAt = null;
        let lastAt = null;
        let lastLen = -1;
        for (const sample of samples) {
          if (firstAt === null) firstAt = sample.t;
          // count only length increases as streaming growth
          if (sample.len !== lastLen) {
            distinct.add(sample.len);
            lastAt = sample.t;
            lastLen = sample.len;
          }
        }
        return {
          sampleCount: samples.length,
          distinctLengths: distinct.size,
          spanMs: firstAt !== null && lastAt !== null ? lastAt - firstAt : 0,
          events: (window.__smokeEvents ?? []).map((event) => ({ type: event.type, at: event.at })),
        };
      });
      await shot(page, "chat-reply");

      // Server-side thread state must contain the reply as an assistant message.
      let serverReply = false;
      try {
        const detailRes = await queryApi(`/m/api/threads/${encodeURIComponent(activeThreadId)}`);
        if (detailRes.status === 200) {
          const detail = detailRes.json;
          const messages = detail.messages ?? detail.thread?.messages ?? [];
          activeThreadDetail = detail;
          serverReply = messages.some(
            (message) => message.role === "assistant" && String(message.text ?? "").includes(replyExpect),
          );
        }
      } catch {
        // ignore; UI evidence below still decides
      }

      if (!streamState.replySeen) {
        const uiError = await bodyText(page);
        const hint = /error|失败|不可用|unavailable|network|网络|timeout|超时/i.test(uiError + " " + streamState.errorText)
          ? "model/stream error"
          : "no reply before timeout";
        if (streamState.errorText || streamState.doneStatus === "error" || streamState.doneStatus === "failed") {
          throw new Error(`reply failed (${hint}): ${streamState.errorText || streamState.doneStatus}`);
        }
        const uiSnippet = uiError.replace(/\s+/g, " ").slice(-240);
        await writeFile(
          path.join(screenshotDir || "/tmp", "mobile-smoke-failure.txt"),
          `prompt=${prompt}\nreplyExpect=${replyExpect}\nsse=${JSON.stringify(probe.events)}\nbodyTail=${uiSnippet}\n`,
        ).catch(() => {});
        throw new Error(
          `no reply containing "${replyExpect}" within ${replyTimeoutMs}ms ` +
            `(sse=${JSON.stringify(probe.events)}, bodyTail=${JSON.stringify(uiSnippet)})`,
        );
      }

      const streamed = streamState.deltaEvents > 0 || probe.distinctLengths >= 3;
      assert(streamed, `reply arrived but no incremental streaming evidence (deltaEvents=${streamState.deltaEvents}, distinctDomLengths=${probe.distinctLengths})`);
      const doneSeen = probe.events.some((event) => event.type === "done");
      return (
        `reply="${replyExpect}" seen; sse delta=${streamState.deltaEvents} done=${doneSeen} status=${streamState.doneStatus ?? "n/a"}; ` +
        `dom growth=${probe.distinctLengths} samples/${probe.spanMs}ms; serverAssistantMessage=${serverReply}`
      );
    });
  }

  // Let the chat view settle (composer re-enabled, streaming bubble gone)
  // before touching the model/settings sheet.
  if (!skipModel && activeThreadId) {
    await page
      .waitForFunction(
        () => {
          const input = document.querySelector("[data-testid='composer-input'], textarea");
          const streaming = document.querySelector("[data-testid='streaming-message']");
          return (!input || !input.disabled) && !streaming;
        },
        { timeout: 15000, polling: 200 },
      )
      .catch(() => {});
    await sleep(300);
  }

  // --- 7. approval / ask card ------------------------------------------------
  // Triggering a real approval requires the model to ask for one; with the
  // isolated config (approval_policy=never) that does not happen on its own.
  // If a card is on screen (pending approval/question), verify it renders.
  {
    const approvalSelectors = [
      "[data-testid*='approval' i]",
      "[data-testid*='question' i]",
      "[data-approval-id]",
      "[role='dialog']",
    ].join(",");
    const cards = await collect(page, approvalSelectors);
    const visibleCards = cards.filter((item) => item.visible && item.text.length > 0);
    const text = await bodyText(page);
    const hasApprovalWording = /(批准|允许|拒绝|同意|审批|approve|reject|deny)/i.test(text);
    if (visibleCards.length > 0 || hasApprovalWording) {
      await check("approval / question card renders", async () => {
        await shot(page, "approval-card");
        const decisionButtons = (await collect(page, CLICKABLE_SELECTOR)).filter((item) =>
          /(批准|允许|拒绝|同意|approve|reject|deny|allow)/i.test(`${item.text} ${item.aria} ${item.title}`),
        );
        assert(decisionButtons.length > 0, "approval card visible but no approve/reject control found");
        return `visible cards=${visibleCards.length}, decision buttons=${decisionButtons.length}`;
      });
    } else {
      await skip(
        "live approval / question card",
        "no pending approval in this run: threads here use approval_policy=never, and a thread with " +
          "on-request + restricted sandbox fails before any tool call with provider error " +
          "\"collaboration.wait_agent is reserved ... schema mismatch\". Card UI is covered by the " +
          "demo-fixtures check below; POST /m/api/approvals/:id is covered by 404/400 validation / notes.",
      );
    }
  }

  // Live approval requests cannot be raised in this local setup: threads with
  // a saved on-request policy + restricted sandbox get their tool list rejected
  // by the CPA provider before any tool call ("collaboration.wait_agent is
  // reserved ... schema mismatch"). The approval card UI is therefore verified
  // against the frontend's built-in demo fixtures (pure static, no backend
  // state), while the approval API itself is validated by the 404/400 checks
  // recorded in verification notes.
  if (process.env.SMOKE_SKIP_DEMO_APPROVAL !== "1") {
    await check("approval / question cards render and resolve (demo fixtures)", async () => {
      const demoPage = await browser.newPage();
      await demoPage.setViewport({ width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      wirePage(demoPage);
      try {
        await demoPage.goto(`${baseUrl}/m/?demo=1#/t/demo-channel`, { waitUntil: "domcontentloaded", timeout: 30000 });
        await demoPage.waitForSelector('[data-testid="approval-card"]', { timeout: 10000 });
        const cmd = await demoPage.evaluate(() => {
          const card = document.querySelector('[data-testid="approval-card"]');
          return {
            kind: card?.getAttribute("data-kind") ?? "",
            text: (card?.innerText ?? "").replace(/\s+/g, " ").slice(0, 120),
            approve: Boolean(card?.querySelector('[data-testid="approve-button"]')),
            reject: Boolean(card?.querySelector('[data-testid="reject-button"]')),
          };
        });
        assert(
          cmd.kind === "command" && cmd.approve && cmd.reject,
          `command approval card incomplete: ${JSON.stringify(cmd)}`,
        );
        await shot(demoPage, "approval-demo-command");
        await demoPage.click('[data-testid="approve-button"]');
        await demoPage.waitForFunction(() => !document.querySelector('[data-testid="approval-card"]'), {
          timeout: 5000,
        });
        const toastAfter = await demoPage.evaluate(() => document.getElementById("toast")?.innerText ?? "");
        assert(/批准/.test(toastAfter), `no approval confirmation toast: "${toastAfter}"`);

        await demoPage.goto(`${baseUrl}/m/?demo=1#/t/demo-deploy`, { waitUntil: "domcontentloaded", timeout: 30000 });
        await demoPage.waitForSelector('[data-testid="approval-card"]', { timeout: 10000 });
        const question = await demoPage.evaluate(() => {
          const card = document.querySelector('[data-testid="approval-card"]');
          return {
            kind: card?.getAttribute("data-kind") ?? "",
            options: card ? card.querySelectorAll('[data-testid="approval-option"]').length : 0,
            input: Boolean(card?.querySelector('[data-testid="approval-input"]')),
            submit: Boolean(card?.querySelector('[data-testid="approval-submit"]')),
          };
        });
        assert(
          question.kind === "question" && question.options > 0,
          `question approval card incomplete: ${JSON.stringify(question)}`,
        );
        await shot(demoPage, "approval-demo-question");
        await demoPage.evaluate(() => document.querySelector('[data-testid="approval-option"]').click());
        await demoPage.waitForFunction(() => !document.querySelector('[data-testid="approval-card"]'), {
          timeout: 5000,
        });
        const toastAfterAnswer = await demoPage.evaluate(() => document.getElementById("toast")?.innerText ?? "");
        assert(/回答/.test(toastAfterAnswer), `no answer confirmation toast: "${toastAfterAnswer}"`);
        return `command card kind=command approve+reject ok; question card kind=question options=${question.options} input=${question.input} ok`;
      } finally {
        await demoPage.close().catch(() => {});
      }
    });
  }

  // --- 8. model switching ---------------------------------------------------
  const modelsRes = await queryApi("/m/api/models").catch((error) => ({ status: 0, json: null, text: String(error) }));
  if (skipModel) {
    await skip("model switching", "SMOKE_SKIP_MODEL=1");
  } else if (modelsRes.status === 503 || modelsRes.status === 501) {
    await skip(
      "model switching",
      `/m/api/models -> HTTP ${modelsRes.status} ${modelsRes.text.slice(0, 100)}`,
    );
  } else if (modelsRes.status !== 200 || !modelsRes.json) {
    await check("model switching", async () => {
      throw new Error(`/m/api/models -> HTTP ${modelsRes.status} ${modelsRes.text.slice(0, 120)}`);
    });
  } else {
    await check("model switching (API + UI)", async () => {
      const payload = modelsRes.json;
      const models = Array.isArray(payload.models) ? payload.models : [];
      const before = await queryApi("/m/api/models");
      const beforeCurrent = before.json?.current ?? payload.current ?? {};
      const beforeKey = beforeCurrent.model ?? beforeCurrent.modelId ?? "";
      assert(models.length > 0, "models[] is empty");
      assert(beforeKey, "current model missing from /m/api/models");

      // The UI should expose the current model / a model control somewhere.
      const deadline = Date.now() + 8000;
      let modelTrigger = null;
      while (Date.now() < deadline) {
        const text = await bodyText(page);
        const testidControl = (
          await collect(page, "[data-testid*='model' i], select[aria-label*='model' i], select[aria-label*='模型']")
        ).find((item) => item.visible);
        const control = await findClickableByText(page, ["模型", "model", beforeKey]);
        const textMentionsModel = models.some((model) => text.includes(model.label ?? model.name ?? model.id));
        if (testidControl || control) {
          modelTrigger = testidControl ?? control;
          break;
        }
        if (textMentionsModel && /模型|model/i.test(text)) {
          // text is visible but not clickable; keep polling briefly
        }
        await sleep(250);
      }
      const uiExposesModel = Boolean(modelTrigger);
      if (modelTrigger) await shot(page, "models-control");

      // Try switching through the UI first (select or click -> option).
      let uiObservedChange = false;
      let uiNote = "";
      if (modelTrigger) {
        const otherModel = models.find((model) => {
          const id = model.id ?? model.model;
          return id && id !== beforeKey && id !== beforeCurrent.modelId;
        });
        if (modelTrigger.tag === "select") {
          const options = await modelTrigger.handle.$$eval("option", (nodes) =>
            nodes.map((node) => ({ value: node.value, text: (node.textContent ?? "").trim() })),
          );
          const other = options.find(
            (option) => option.value && option.value !== beforeKey && !option.text.includes(beforeKey),
          );
          if (other) {
            await modelTrigger.handle.select(other.value);
            await sleep(1200);
          }
        } else {
          await modelTrigger.handle.click().catch(() => {});
          await sleep(400);
          await shot(page, "models-open");
          if (otherModel) {
            const option = await findClickableByText(page, [
              otherModel.label ?? otherModel.name ?? otherModel.id,
              otherModel.id,
            ]);
            if (option) {
              const settingsResponse = page
                .waitForResponse(
                  (response) =>
                    response.url().includes("/m/api/settings") && response.request().method() === "POST",
                  { timeout: 8000 },
                )
                .catch(() => null);
              await option.handle.click();
              const settings = await settingsResponse;
              if (settings) {
                uiNote = `POST settings -> HTTP ${settings.status()}`;
              }
            } else {
              await page.keyboard.press("Escape").catch(() => {});
            }
          } else {
            await page.keyboard.press("Escape").catch(() => {});
          }
        }
        await sleep(600);
        const afterUi = await queryApi("/m/api/models");
        const beforeCurrentJson = JSON.stringify(beforeCurrent);
        const afterCurrentJson = JSON.stringify(afterUi.json?.current ?? {});
        uiObservedChange = afterUi.status === 200 && afterCurrentJson !== beforeCurrentJson;
      }

      // Restore the original model/effort before exiting so later runs are stable.
      const restore = async () => {
        try {
          const res = await queryApi("/m/api/settings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              ...(beforeCurrent.model ? { model: beforeCurrent.model } : {}),
              ...(beforeCurrent.effort ? { effort: beforeCurrent.effort } : {}),
            }),
          });
          return res.status;
        } catch {
          return 0;
        }
      };

      if (!uiExposesModel) {
        // API-level switching still needs to work; the missing UI entry is a
        // finding on its own (the UI contract includes model switching when
        // the API supports it).
        const otherModel = models.find((model) => {
          const id = model.id ?? model.model;
          return id && id !== beforeKey && id !== beforeCurrent.modelId;
        });
        if (!otherModel) throw new SkipError("only one model available; nothing to switch to");
        const switchRes = await queryApi("/m/api/settings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: otherModel.id ?? otherModel.model }),
        });
        if (switchRes.status === 501 || switchRes.status === 503) {
          throw new SkipError(`/m/api/settings -> HTTP ${switchRes.status} (adapter does not support switching)`);
        }
        assert(switchRes.status === 200, `POST /m/api/settings -> HTTP ${switchRes.status} ${switchRes.text.slice(0, 140)}`);
        const after = await queryApi("/m/api/models");
        assert(
          after.status === 200 && JSON.stringify(after.json?.current ?? {}) !== JSON.stringify(beforeCurrent),
          "settings POST succeeded but /m/api/models current did not change",
        );
        const restored = await restore();
        throw new Error(
          `model switching works via API (${beforeKey} -> ${after.json?.current?.model ?? "?"}, restore HTTP ${restored}) ` +
            `but /m UI exposes no model selector/control`,
        );
      }

      assert(
        uiObservedChange,
        `UI model control (${describe(modelTrigger)}) clicked but /m/api/models current did not change; ${uiNote}`,
      );
      const restored = await restore();
      await shot(page, "models-switched");
      return `models=${models.length}, current=${beforeKey}, ${uiNote || "switched via UI"}; restore HTTP ${restored}`;
    });
  }

  // --- 9. no production host traffic ---------------------------------------
  await check("no requests to production host", async () => {
    const offending = pageRequests.filter((request) => request.url.includes(productionHost) || /:8215(\/|$)/.test(request.url));
    assert(
      offending.length === 0,
      `mobile page requested production endpoints: ${offending.slice(0, 3).map((request) => request.url).join(", ")}`,
    );
    const hosts = [...new Set(pageRequests.map((request) => { try { return new URL(request.url).host; } catch { return request.url; } }))];
    return `${pageRequests.length} requests, hosts=${hosts.join(",")}`;
  });

  // --- 10. page health ------------------------------------------------------
  await check("no uncaught page errors or unexpected console errors", async () => {
    assert(pageErrors.length === 0, pageErrors.join(" | ").slice(0, 400));
    const unexpected = unexpectedConsoleErrors();
    assert(unexpected.length === 0, unexpected.join(" | ").slice(0, 400));
    return "0 page errors, 0 unexpected console errors";
  });

  // --- 11. auth (optional second instance) ----------------------------------
  if (!authBaseUrl) {
    await skip("401 / login redirect", "SMOKE_AUTH_URL not set (password auth disabled on the local instance)");
  } else if (!password) {
    await skip("401 / login redirect", "SMOKE_AUTH_URL set but SMOKE_PASSWORD missing");
  } else {
    await check("401 JSON for API and /m redirects to login when auth enabled", async () => {
      const apiRes = await fetch(`${authBaseUrl}/m/api/threads`, { redirect: "manual" });
      const apiBody = await apiRes.text();
      assert(apiRes.status === 401, `GET ${authBaseUrl}/m/api/threads -> HTTP ${apiRes.status} (expected 401)`);
      assert(/json/.test(apiRes.headers.get("content-type") ?? ""), `401 content-type is not JSON: ${apiRes.headers.get("content-type")}`);
      let apiJson = null;
      try {
        apiJson = JSON.parse(apiBody);
      } catch {
        // ignore
      }
      assert(apiJson?.error, `401 body has no error field: ${apiBody.slice(0, 100)}`);

      const channelsRes = await fetch(`${authBaseUrl}/m/api/channels`, { redirect: "manual" });
      assert(channelsRes.status === 401, `GET ${authBaseUrl}/m/api/channels -> HTTP ${channelsRes.status} (expected 401)`);

      const htmlRes = await fetch(`${authBaseUrl}/m`, {
        redirect: "manual",
        headers: { accept: "text/html" },
      });
      const location = htmlRes.headers.get("location") ?? "";
      assert(
        (htmlRes.status === 302 || htmlRes.status === 303) && location.startsWith("/login?next="),
        `GET ${authBaseUrl}/m -> HTTP ${htmlRes.status} location=${location} (expected 302 /login?next=...)`,
      );
      return `API 401 JSON, channels 401, /m -> ${htmlRes.status} ${location}`;
    });

    await check("log in through the mobile login flow and return to /m", async () => {
      context = await browser.createBrowserContext();
      const authPage = await context.newPage();
      try {
        await authPage.setViewport({ width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
        wirePage(authPage);
        await authPage.goto(`${authBaseUrl}/m`, { waitUntil: "domcontentloaded", timeout: 60000 });
        await authPage.waitForFunction(
          () => location.pathname.startsWith("/login") || Boolean(document.querySelector('input[name="password"]')),
          { timeout: 15000, polling: 100 },
        );
        const loginUrl = authPage.url();
        await authPage.waitForSelector('input[name="password"]', { timeout: 10000 });
        await authPage.type('input[name="password"]', password);
        await Promise.all([
          authPage.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => null),
          authPage.click('button[type="submit"]'),
        ]);
        await authPage.waitForFunction(() => (document.body?.innerText ?? "").trim().length > 40, { timeout: 30000 });
        const afterLogin = authPage.url();
        const pathAfter = new URL(afterLogin).pathname;
        assert(!pathAfter.startsWith("/login"), `still on login page after submitting: ${afterLogin}`);
        assert(pathAfter.startsWith("/m"), `login did not return to /m: ${afterLogin}`);
        await authPage.screenshot({ path: screenshotDir ? path.join(screenshotDir, "auth-after-login.png") : "/tmp/auth-after-login.png" }).catch(() => {});
        await shot(authPage, "auth-after-login");
        return `login page=${loginUrl}; after login=${afterLogin}`;
      } finally {
        await authPage.close().catch(() => {});
        await context.close().catch(() => {});
        context = null;
      }
    });
  }
} catch (error) {
  console.error(`mobile-smoke-test: aborted: ${error?.stack ?? error}`);
  results.push({ name: "fatal", status: "failed", detail: String(error?.message ?? error) });
} finally {
  await browser.close().catch(() => {});
}

const failed = results.filter((result) => result.status === "failed");
const skipped = results.filter((result) => result.status === "skipped");
const passed = results.filter((result) => result.status === "passed");
console.log("");
console.log(
  `mobile-smoke: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped (total ${results.length})`,
);
for (const failure of failed) console.error(`  - FAILED ${failure.name}: ${failure.detail}`);
for (const skippedItem of skipped) console.log(`  - SKIPPED ${skippedItem.name}: ${skippedItem.detail}`);
if (screenshotDir) {
  await writeFile(
    path.join(screenshotDir, "mobile-smoke-summary.json"),
    JSON.stringify({ baseUrl, authBaseUrl: authBaseUrl || undefined, at: new Date().toISOString(), results }, null, 2),
  ).catch(() => {});
}
if (failed.length > 0) process.exit(1);
