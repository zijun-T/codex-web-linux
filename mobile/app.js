/**
 * Codex /m mobile client controller: boot, routing, rendering, data loading
 * and event wiring. Live thread behaviour lives in session.js.
 */

import { createHttpApi, isUnauthorized } from "./api.js";
import { createDemoApi } from "./demo.js";
import { autoGrow, renderDock, renderThread, syncDock, updateStreamingDom } from "./chat.js";
import { renderHome } from "./home.js";
import { createSession } from "./session.js";
import { renderChannelSheet, renderSettingsSheet } from "./sheets.js";
import { copyText, escapeHtml, icon, toast } from "./ui.js";

const params = new URLSearchParams(location.search);
const demo = params.get("demo") === "1" || params.get("demo") === "true";
const api = demo ? createDemoApi() : createHttpApi();

const app = document.getElementById("app");
const topbar = document.getElementById("topbar");
const banner = document.getElementById("banner");
const view = document.getElementById("view");
const dock = document.getElementById("dock");
const layers = document.getElementById("layers");

const THEME_KEY = "cw-mobile-theme";
const emptyStream = () => ({ active: false, turnId: null, text: "", since: 0 });

function loadTheme() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    return saved === "light" || saved === "dark" ? saved : "auto";
  } catch {
    return "auto";
  }
}

const state = {
  demo,
  view: "home",
  threadId: null,
  threads: { items: [], status: "idle", error: null, refreshing: false, fetchedAt: 0 },
  channels: { items: [], currentId: null, status: "idle", error: "" },
  thread: { status: "idle", data: null, error: null },
  pending: [],
  streaming: emptyStream(),
  sending: false,
  note: null,
  approvalBusy: null,
  connection: "idle",
  models: { status: "idle", items: [], current: { model: "", effort: "" }, supported: true, error: "", saving: false },
  theme: loadTheme(),
  sheet: null,
  draft: "",
};

const darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
let lastFocused = null;
let lastViewKey = "";
let redirecting = false;
let threadsRetryTimer = null;

/* ------------------------------------------------------------- theme + auth */

function applyTheme() {
  const dark = state.theme === "dark" || (state.theme === "auto" && darkQuery && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#090b0e" : "#f3f1ea");
}

function setTheme(value) {
  state.theme = value === "light" || value === "dark" ? value : "auto";
  try {
    localStorage.setItem(THEME_KEY, state.theme);
  } catch {
    /* private mode */
  }
  applyTheme();
  renderLayers();
}

function unauthorized() {
  if (demo || redirecting) return;
  redirecting = true;
  const next = location.pathname + location.search + location.hash;
  location.replace(`/login?next=${encodeURIComponent(next || "/m")}`);
}

function errorLabel(error) {
  if (!error) return "";
  if (error.code === "app_host_unavailable") return "Codex 还没准备好";
  if (error.code === "network_error") return "连不上服务器";
  if (error.code === "settings_not_supported") return "当前服务端不支持保存设置";
  return error.message || "未知错误";
}

/* ---------------------------------------------------------------- rendering */

function channelPill() {
  const current = state.channels.items.find((item) => item.current)
    || state.channels.items.find((item) => item.id === state.channels.currentId);
  const name = current ? current.name : state.channels.status === "error" ? "通道" : "本机";
  const warn = state.channels.status === "error" || state.connection === "reconnecting";
  return `<button type="button" class="channel-pill" data-action="open-channels" data-testid="channel-pill" aria-label="切换通道，当前 ${escapeHtml(name)}"><span class="signal${warn ? " signal--warn" : ""}"></span><span class="channel-pill__name">${escapeHtml(name)}</span>${icon("chevronDown")}</button>`;
}

function settingsButton() {
  return `<button type="button" class="icon-btn" data-action="open-settings" data-testid="settings-button" aria-label="模型与外观设置">${icon("sliders")}</button>`;
}

function renderTopbar() {
  if (state.view === "thread") {
    const title = (state.thread.data && state.thread.data.title) || "会话";
    topbar.innerHTML = `
      <button type="button" class="icon-btn" data-action="back" data-testid="back-button" aria-label="返回会话列表">${icon("back")}</button>
      <h1 class="topbar__title">${escapeHtml(title)}</h1>
      <div class="topbar__actions">${channelPill()}${settingsButton()}</div>`;
  } else {
    topbar.innerHTML = `
      <button type="button" class="brand" data-action="home" data-testid="brand" aria-label="Codex，回到会话列表"><span class="brand-mark" aria-hidden="true">&gt;_</span><span class="brand-word">Codex</span></button>
      <div class="topbar__actions">${channelPill()}${settingsButton()}</div>`;
  }
}

function renderBanner() {
  if (state.view === "thread" && state.connection === "reconnecting") {
    banner.hidden = false;
    banner.className = "banner";
    banner.innerHTML = `${icon("refresh", "banner__spin")}<span>连接已断开，正在重连…</span>`;
  } else {
    banner.hidden = true;
    banner.innerHTML = "";
  }
  const signal = topbar.querySelector(".channel-pill .signal");
  if (signal) signal.classList.toggle("signal--warn", state.channels.status === "error" || state.connection === "reconnecting");
}

function ensureDock() {
  if (state.view === "thread" && state.threadId) {
    dock.hidden = false;
    if (dock.dataset.threadId !== state.threadId) {
      dock.dataset.threadId = state.threadId;
      dock.innerHTML = renderDock();
      state.draft = "";
    }
    syncDock(state);
  } else {
    dock.hidden = true;
    if (dock.firstChild) dock.innerHTML = "";
    dock.dataset.threadId = "";
  }
}

function renderView() {
  const key = state.view === "thread" ? `thread:${state.threadId}` : "home";
  const keepScroll = key === lastViewKey;
  const previousTop = keepScroll ? view.scrollTop : 0;
  view.innerHTML = state.view === "thread" ? renderThread(state) : renderHome(state);
  view.scrollTop = previousTop;
  lastViewKey = key;
  updateJumpButton();
}

function renderLayers() {
  if (!state.sheet) {
    layers.innerHTML = "";
    return;
  }
  layers.innerHTML = state.sheet === "channels" ? renderChannelSheet(state) : renderSettingsSheet(state);
}

function renderAll() {
  app.dataset.view = state.view;
  renderTopbar();
  renderBanner();
  ensureDock();
  renderView();
  renderLayers();
  applyTheme();
}

/* -------------------------------------------------------------- scroll utils */

function isNearBottom() {
  return view.scrollHeight - view.scrollTop - view.clientHeight < 96;
}

function scrollToBottom(smooth) {
  const top = view.scrollHeight;
  if (smooth && typeof view.scrollTo === "function") view.scrollTo({ top, behavior: "smooth" });
  else view.scrollTop = top;
}

const jumpButton = document.createElement("button");
jumpButton.type = "button";
jumpButton.className = "jump-down";
jumpButton.dataset.action = "jump-bottom";
jumpButton.dataset.testid = "jump-bottom";
jumpButton.setAttribute("aria-label", "跳到最新消息");
jumpButton.hidden = true;
jumpButton.innerHTML = icon("arrowDown");
app.appendChild(jumpButton);

function updateJumpButton() {
  jumpButton.hidden = !(state.view === "thread" && state.thread.status === "ready" && !isNearBottom());
}

view.addEventListener("scroll", updateJumpButton, { passive: true });

/* ---------------------------------------------------------------- data loads */

async function loadChannels() {
  state.channels.status = "loading";
  state.channels.error = "";
  renderTopbar();
  if (state.sheet === "channels") renderLayers();
  try {
    const result = await api.channels();
    state.channels = { items: result.channels || [], currentId: result.current || null, status: "ready", error: "" };
  } catch (error) {
    if (isUnauthorized(error)) return unauthorized();
    state.channels = { ...state.channels, status: "error", error: errorLabel(error) };
  }
  renderTopbar();
  if (state.sheet === "channels") renderLayers();
}

async function loadThreads() {
  if (state.threads.refreshing) return;
  clearTimeout(threadsRetryTimer);
  const hasItems = state.threads.items.length > 0;
  state.threads.status = hasItems ? "ready" : "loading";
  state.threads.error = null;
  state.threads.refreshing = true;
  if (state.view === "home") renderView();
  try {
    const items = await api.threads(50);
    state.threads = { items, status: "ready", error: null, refreshing: false, fetchedAt: Date.now() };
  } catch (error) {
    if (isUnauthorized(error)) return unauthorized();
    state.threads.refreshing = false;
    state.threads.error = { code: error && error.code, status: error && error.status, message: error && error.message };
    if (state.threads.items.length > 0) {
      toast(errorLabel(error) || "刷新会话失败", "error");
    } else {
      state.threads.status = "error";
      if (error && (error.code === "app_host_unavailable" || error.status === 503)) {
        threadsRetryTimer = setTimeout(() => {
          if (state.view === "home" && state.threads.refreshing === false) loadThreads();
        }, 5000);
      }
    }
  }
  if (state.view === "home") renderView();
}

async function loadModels() {
  state.models.status = "loading";
  state.models.error = "";
  if (state.sheet === "settings") renderLayers();
  try {
    const result = await api.models();
    state.models = {
      ...state.models,
      status: "ready",
      items: result.models || [],
      current: result.current || { model: "", effort: "" },
      error: "",
    };
  } catch (error) {
    if (isUnauthorized(error)) return unauthorized();
    const unsupported = Boolean(error && (error.status === 404 || error.status === 501 || error.code === "settings_not_supported"));
    state.models = { ...state.models, status: "error", error: errorLabel(error), supported: !unsupported };
  }
  if (state.sheet === "settings") renderLayers();
  if (state.view === "thread") syncDock(state);
}

/* ------------------------------------------------------------- settings save */

async function saveModels(patch) {
  if (state.models.saving) return;
  const previous = { ...state.models.current };
  state.models.saving = true;
  state.models.current = { ...state.models.current, ...patch };
  if (state.sheet === "settings") renderLayers();
  if (state.view === "thread") syncDock(state);
  try {
    const result = await api.saveSettings(patch);
    const current = (result && result.current) || {};
    state.models.current = {
      model: current.model || state.models.current.model,
      effort: current.effort || state.models.current.effort,
    };
    state.models.supported = true;
    state.models.saving = false;
    toast(patch.model ? "已切换模型" : "已切换推理强度", "info");
  } catch (error) {
    if (isUnauthorized(error)) return unauthorized();
    state.models.saving = false;
    state.models.current = previous;
    if (error && (error.status === 501 || error.code === "settings_not_supported")) {
      state.models.supported = false;
      toast("当前服务端不支持切换模型与推理强度", "error");
    } else {
      toast(errorLabel(error) || "保存失败", "error");
    }
  }
  if (state.sheet === "settings") renderLayers();
  if (state.view === "thread") syncDock(state);
}

/* ------------------------------------------------------------- sheets + nav */

function openSheet(name) {
  lastFocused = document.activeElement;
  state.sheet = name;
  renderLayers();
  const sheet = layers.querySelector(".sheet");
  if (sheet) sheet.focus({ preventScroll: true });
  if (name === "channels" && state.channels.status !== "ready" && state.channels.status !== "loading") loadChannels();
  if (name === "settings" && state.models.status !== "ready" && state.models.status !== "loading") loadModels();
}

function closeSheet(immediate = false) {
  if (!state.sheet) return;
  state.sheet = null;
  if (immediate) {
    layers.innerHTML = "";
    lastFocused = null;
    return;
  }
  const layer = layers.querySelector(".layer");
  if (layer) {
    layer.classList.add("is-closing");
    setTimeout(() => {
      if (!state.sheet) layers.innerHTML = "";
    }, 170);
  } else {
    layers.innerHTML = "";
  }
  if (lastFocused && document.contains(lastFocused)) {
    try {
      lastFocused.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
  }
  lastFocused = null;
}

function parseRoute() {
  const match = /^#\/t\/(.+)$/.exec(location.hash || "");
  if (match) {
    let id = match[1];
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep raw */
    }
    if (id) return { view: "thread", threadId: id };
  }
  return { view: "home", threadId: null };
}

let threadPushedFromHome = false;

function clearThreadState() {
  state.threadId = null;
  state.thread = { status: "idle", data: null, error: null };
  state.pending = [];
  state.streaming = emptyStream();
  state.sending = false;
  state.note = null;
  state.approvalBusy = null;
  state.draft = "";
  state.connection = "idle";
}

function route() {
  const next = parseRoute();
  if (next.view === "thread") {
    if (state.view === "thread" && state.threadId === next.threadId) return;
    closeSheet(true);
    state.view = "thread";
    state.threadId = next.threadId;
    state.thread = { status: "loading", data: null, error: null };
    state.pending = [];
    state.streaming = emptyStream();
    state.sending = false;
    state.note = null;
    state.approvalBusy = null;
    state.draft = "";
    state.connection = "idle";
    document.title = "会话 · Codex";
    if (state.models.status !== "ready" && state.models.status !== "loading") loadModels();
    session.open(next.threadId);
    return;
  }
  session.detach();
  closeSheet(true);
  const wasThread = state.view === "thread";
  state.view = "home";
  clearThreadState();
  document.title = "Codex";
  app.dataset.view = "home";
  renderAll();
  view.scrollTop = 0;
  if (state.threads.fetchedAt === 0 || wasThread) {
    loadThreads();
  } else if (Date.now() - state.threads.fetchedAt > 20000) {
    loadThreads();
  }
}

function openThread(id) {
  threadPushedFromHome = state.view === "home";
  history.pushState(null, "", `#/t/${encodeURIComponent(id)}`);
  route();
}

function goHome() {
  if (state.view !== "thread") {
    if (location.hash && location.hash !== "#/") {
      history.replaceState(null, "", location.pathname + location.search + "#/");
      route();
    }
    return;
  }
  if (threadPushedFromHome && history.length > 1) {
    threadPushedFromHome = false;
    history.back();
    return;
  }
  history.replaceState(null, "", location.pathname + location.search + "#/");
  route();
}

/* -------------------------------------------------------------- ui interface */

const ui = {
  renderAll,
  renderView,
  renderBanner,
  setTitle(title) {
    const node = topbar.querySelector(".topbar__title");
    if (node) node.textContent = title || "会话";
    document.title = title ? `${title} · Codex` : "Codex";
  },
  syncDock: () => syncDock(state),
  updateStreaming: () => updateStreamingDom(state),
  scrollToBottom,
  isNearBottom,
  restoreDraft(text) {
    state.draft = text;
    const input = document.getElementById("composer-input");
    if (input) {
      input.value = text;
      autoGrow(input);
    }
    syncDock(state);
  },
};

const session = createSession({ state, api, ui, unauthorized });

/* ------------------------------------------------------------------ actions */

async function handleApproval(actionEl) {
  const id = actionEl.dataset.approvalId || "";
  const action = actionEl.dataset.action;
  if (action === "approve" || action === "deny") {
    await session.respond(id, action, "");
    return;
  }
  if (action === "approval-option") {
    await session.respond(id, "approve", actionEl.dataset.value || "");
    return;
  }
  const card = actionEl.closest('[data-testid="approval-card"]');
  const input = card ? card.querySelector("[data-approval-input]") : null;
  const value = input ? input.value.trim() : "";
  if (!value) {
    toast("先输入回答再提交", "info");
    if (input) input.focus();
    return;
  }
  await session.respond(id, "approve", value);
}

async function handleCopy(actionEl) {
  const block = actionEl.closest(".code-block");
  const code = block ? block.querySelector("pre code") : null;
  if (!code) return;
  const ok = await copyText(code.textContent || "");
  const label = actionEl.querySelector("span");
  if (ok) {
    if (label) label.textContent = "已复制";
    setTimeout(() => {
      if (label && document.contains(label)) label.textContent = "复制";
    }, 1500);
  } else {
    toast("复制失败，请长按代码手动复制", "error");
  }
}

function submitComposer() {
  const input = document.getElementById("composer-input");
  if (!input) return;
  const text = input.value;
  if (!text.trim()) return;
  if (session.send(text)) {
    input.value = "";
    state.draft = "";
    autoGrow(input);
    syncDock(state);
  }
}

document.addEventListener("click", (event) => {
  const actionEl = event.target.closest("[data-action]");
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  switch (action) {
    case "channel-link": {
      if (!demo) return;
      event.preventDefault();
      const channel = state.channels.items.find((item) => item.id === actionEl.dataset.channelId);
      const name = channel ? channel.name : "该通道";
      toast(channel && channel.current ? `当前已在「${name}」` : `演示模式：将跳转到「${name}」`, "info");
      closeSheet();
      return;
    }
    case "close-sheet":
      event.preventDefault();
      closeSheet();
      return;
    case "open-channels":
      openSheet("channels");
      return;
    case "open-settings":
      openSheet("settings");
      return;
    case "back":
    case "home":
      goHome();
      return;
    case "open-thread":
      openThread(actionEl.dataset.threadId || "");
      return;
    case "refresh-threads":
    case "retry-threads":
      loadThreads();
      return;
    case "retry-thread":
      session.retry();
      return;
    case "retry-channels":
      loadChannels();
      return;
    case "retry-models":
      loadModels();
      return;
    case "choose-model":
      saveModels({ model: actionEl.dataset.modelId });
      return;
    case "choose-effort":
      saveModels({ effort: actionEl.dataset.effort });
      return;
    case "choose-theme":
      setTheme(actionEl.dataset.themeValue);
      return;
    case "approve":
    case "deny":
    case "approval-option":
    case "approval-submit":
      handleApproval(actionEl);
      return;
    case "copy-code":
      handleCopy(actionEl);
      return;
    case "jump-bottom":
      scrollToBottom(true);
      return;
    default:
      return;
  }
});

document.addEventListener("submit", (event) => {
  if (!event.target.closest || !event.target.closest("#composer-form")) return;
  event.preventDefault();
  submitComposer();
});

document.addEventListener("input", (event) => {
  const target = event.target;
  if (target && target.id === "composer-input") {
    state.draft = target.value;
    syncDock(state);
  }
});

const finePointer = window.matchMedia ? window.matchMedia("(pointer: fine)") : null;

document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (event.key === "Escape" && state.sheet) {
    closeSheet();
    return;
  }
  if (!target || !target.matches) return;
  if (target.matches("[data-approval-input]") && event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    const card = target.closest('[data-testid="approval-card"]');
    const button = card ? card.querySelector('[data-action="approval-submit"]') : null;
    if (button) button.click();
    return;
  }
  if (target.id === "composer-input" && event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && finePointer && finePointer.matches) {
    event.preventDefault();
    submitComposer();
  }
});

window.addEventListener("popstate", () => {
  threadPushedFromHome = false;
  route();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.view === "home" && state.threads.status === "ready" && !state.threads.refreshing && Date.now() - state.threads.fetchedAt > 30000) {
    loadThreads();
  }
});

if (darkQuery && typeof darkQuery.addEventListener === "function") {
  darkQuery.addEventListener("change", () => {
    if (state.theme === "auto") applyTheme();
  });
}

window.addEventListener("pagehide", () => session.detach());

// If the page is restored from the back/forward cache, the SSE stream was
// closed by pagehide: reopen the current route so it reconnects and resyncs.
window.addEventListener("pageshow", (event) => {
  if (!event.persisted) return;
  if (state.view === "thread" && state.threadId) {
    state.view = "home";
    state.threadId = null;
    threadPushedFromHome = false;
    route();
  } else if (state.view === "home") {
    loadThreads();
    loadChannels();
  }
});

/* --------------------------------------------------------------------- boot */

applyTheme();
route();
loadChannels();
loadModels();
if (state.threads.status === "idle") loadThreads();
