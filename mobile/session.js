/**
 * Live thread session: opening a thread, SSE subscription, sending messages,
 * streaming deltas, approvals and resync after reconnect.
 */

import { isUnauthorized } from "./api.js";
import { toast } from "./ui.js";

const emptyStream = () => ({ active: false, turnId: null, text: "", since: 0 });
const DONE_STATUSES = new Set(["completed", "complete", "success", "done", "ok", ""]);

export function createSession(deps) {
  const { state, api, ui, unauthorized } = deps;
  let closeStream = null;
  let token = 0;
  let resyncTimer = null;
  let localSeq = 0;
  let authCheckedAt = 0;

  function closeEvents() {
    if (!closeStream) return;
    try {
      closeStream();
    } catch {
      /* ignore */
    }
    closeStream = null;
  }

  function detach() {
    closeEvents();
    token += 1;
    clearTimeout(resyncTimer);
    resyncTimer = null;
    state.connection = "idle";
  }

  function applyDetail(detail, initial) {
    const previous = state.thread.data && state.thread.data.messages ? state.thread.data.messages : [];
    const extras = initial
      ? []
      : previous.filter((message) => {
        if (!message.local) return false;
        if (detail.messages.some((item) => item.role === message.role && item.text === message.text)) return false;
        if (message.role === "assistant") {
          // If the server already stored a reply after the matching user message, prefer it.
          let userText = "";
          for (let i = previous.indexOf(message) - 1; i >= 0; i -= 1) {
            if (previous[i].role === "user") {
              userText = previous[i].text;
              break;
            }
          }
          const userIndex = detail.messages.findIndex((item) => item.role === "user" && item.text === userText);
          if (userIndex >= 0 && detail.messages.slice(userIndex + 1).some((item) => item.role === "assistant")) return false;
        }
        return true;
      });
    state.thread.data = { ...detail, messages: [...detail.messages, ...extras] };
    state.pending = (detail.pending || []).filter((item) => item && item.id);
  }

  async function refresh(threadId, currentToken, options = {}) {
    const { initial = false, silent = false } = options;
    if (initial) {
      state.thread = { status: "loading", data: null, error: null };
      ui.renderView();
    }
    try {
      const detail = await api.thread(threadId);
      if (currentToken !== token || state.threadId !== threadId) return;
      applyDetail(detail, initial);
      state.thread.status = "ready";
      state.thread.error = null;
      if (ui.setTitle) ui.setTitle(detail.title);
      ui.renderView();
      ui.syncDock();
      if (initial) ui.scrollToBottom(false);
    } catch (error) {
      if (isUnauthorized(error)) return unauthorized();
      if (currentToken !== token || state.threadId !== threadId) return;
      if (initial || !state.thread.data) {
        state.thread = {
          status: "error",
          data: null,
          error: { code: error && error.code, status: error && error.status, message: error && error.message },
        };
        ui.renderView();
      } else if (!silent) {
        toast((error && error.message) || "刷新会话失败", "error");
      }
    }
  }

  function scheduleResync(threadId, currentToken, delay = 120) {
    clearTimeout(resyncTimer);
    resyncTimer = setTimeout(() => {
      if (currentToken !== token || state.threadId !== threadId) return;
      if (state.thread.status === "loading") return;
      refresh(threadId, currentToken, { silent: true });
    }, delay);
  }

  function verifyAuth() {
    const now = Date.now();
    if (now - authCheckedAt < 4000) return;
    authCheckedAt = now;
    api.health().catch((error) => {
      if (isUnauthorized(error)) unauthorized();
    });
  }

  function handleReady(threadId, currentToken, data) {
    const active = data.activeTurn && typeof data.activeTurn === "object" ? data.activeTurn : null;
    if (Array.isArray(data.pendingApprovals)) {
      state.pending = data.pendingApprovals.filter((item) => item && item.id && item.state !== "resolved");
    }
    if (active) {
      const activeText = typeof active.text === "string" ? active.text : "";
      const activeTurn = typeof active.turnId === "string" && active.turnId ? active.turnId : state.streaming.turnId;
      if (!state.streaming.active || (state.streaming.turnId && state.streaming.turnId !== activeTurn)) {
        state.streaming = { active: true, turnId: activeTurn || null, text: activeText, since: Date.now() };
      } else if (activeText.length >= state.streaming.text.length) {
        state.streaming.text = activeText;
      }
      state.sending = false;
    } else if (state.streaming.active && !state.sending) {
      state.streaming = emptyStream();
    }
    ui.renderView();
    ui.syncDock();
    if (data.resync && state.thread.status === "ready") scheduleResync(threadId, currentToken, 60);
  }

  function handleDelta(data) {
    const text = typeof data.text === "string" ? data.text : "";
    if (!text) return;
    const turnId = typeof data.turnId === "string" && data.turnId ? data.turnId : null;
    const wasActive = state.streaming.active;
    if (!wasActive || (turnId && state.streaming.turnId && state.streaming.turnId !== turnId)) {
      state.streaming = { active: true, turnId: turnId || null, text: "", since: Date.now() };
    }
    if (turnId && !state.streaming.turnId) state.streaming.turnId = turnId;
    state.streaming.text += text;
    state.sending = false;
    state.note = null;
    const stick = ui.isNearBottom();
    if (!wasActive || !ui.updateStreaming()) ui.renderView();
    ui.syncDock();
    if (stick) ui.scrollToBottom(false);
  }

  function handleDone(threadId, currentToken, data) {
    const text = state.streaming.text;
    if (!state.thread.data) {
      state.streaming = emptyStream();
      state.sending = false;
      ui.syncDock();
      return;
    }
    if (text.trim()) {
      const messages = state.thread.data.messages;
      const last = messages[messages.length - 1];
      if (!(last && last.role === "assistant" && last.text === text)) {
        messages.push({
          id: `local-a-${data.turnId || ++localSeq}`,
          role: "assistant",
          text,
          ts: Date.now(),
          local: true,
          turnId: data.turnId || null,
        });
      }
    }
    state.streaming = emptyStream();
    state.sending = false;
    if (data.error) {
      state.note = `回复未完成：${data.error}`;
    } else if (!DONE_STATUSES.has(String(data.status || "").toLowerCase())) {
      state.note = `回复结束：${data.status}`;
    } else {
      state.note = null;
    }
    const stick = ui.isNearBottom();
    ui.renderView();
    ui.syncDock();
    if (stick) ui.scrollToBottom(false);
    scheduleResync(threadId, currentToken, 350);
  }

  function handleApproval(data) {
    const id = typeof data.id === "string" ? data.id : "";
    if (!id) return;
    const previousCount = state.pending.length;
    if (data.state === "resolved") {
      state.pending = state.pending.filter((item) => item.id !== id);
      if (state.approvalBusy === id) state.approvalBusy = null;
    } else {
      const item = { ...data, id, state: "pending" };
      const index = state.pending.findIndex((entry) => entry.id === id);
      if (index >= 0) state.pending = state.pending.map((entry, i) => (i === index ? item : entry));
      else state.pending = [...state.pending, item];
    }
    const stick = ui.isNearBottom();
    ui.renderView();
    ui.syncDock();
    if (stick || state.pending.length > previousCount) ui.scrollToBottom(false);
  }

  function handleStreamError(data) {
    const message = typeof data.message === "string" && data.message
      ? data.message
      : typeof data.error === "string" && data.error
        ? data.error
        : "服务返回了一个错误";
    state.note = message;
    const stick = ui.isNearBottom();
    ui.renderView();
    if (stick) ui.scrollToBottom(false);
    toast(message, "error");
  }

  function connect(threadId, currentToken) {
    closeEvents();
    try {
      closeStream = api.stream(threadId, {
        onStatus(status) {
          if (currentToken !== token) return;
          state.connection = status;
          ui.renderBanner();
          if (status === "reconnecting") verifyAuth();
        },
        onReady(data) {
          if (currentToken !== token) return;
          state.connection = "open";
          ui.renderBanner();
          handleReady(threadId, currentToken, data || {});
        },
        onDelta(data) {
          if (currentToken === token) handleDelta(data || {});
        },
        onDone(data) {
          if (currentToken === token) handleDone(threadId, currentToken, data || {});
        },
        onApproval(data) {
          if (currentToken === token) handleApproval(data || {});
        },
        onError(data) {
          if (currentToken === token) handleStreamError(data || {});
        },
      });
    } catch (error) {
      if (isUnauthorized(error)) unauthorized();
      state.connection = "reconnecting";
      ui.renderBanner();
    }
  }

  function open(threadId) {
    detach();
    const currentToken = token;
    state.threadId = threadId;
    state.thread = { status: "loading", data: null, error: null };
    state.pending = [];
    state.streaming = emptyStream();
    state.sending = false;
    state.note = null;
    state.approvalBusy = null;
    state.connection = "idle";
    ui.renderAll();
    connect(threadId, currentToken);
    refresh(threadId, currentToken, { initial: true });
  }

  async function postMessage(threadId, currentToken, text, localId) {
    try {
      const result = await api.sendMessage(threadId, text);
      if (currentToken !== token || state.threadId !== threadId) return;
      if (!state.streaming.turnId && result && result.turnId) state.streaming.turnId = result.turnId;
      state.sending = false;
      ui.syncDock();
    } catch (error) {
      if (isUnauthorized(error)) return unauthorized();
      if (currentToken !== token || state.threadId !== threadId) return;
      state.sending = false;
      state.streaming = emptyStream();
      if (state.thread.data) {
        state.thread.data.messages = state.thread.data.messages.filter((message) => message.id !== localId);
      }
      let message = (error && error.message) || "发送失败，请重试";
      if (error && error.code === "turn_in_progress") message = "上一条回复还在进行中，请稍候";
      else if (error && error.code === "app_host_unavailable") message = "Codex 还没准备好，请稍后重试";
      else if (error && error.code === "empty_message") message = "消息不能为空";
      const stick = ui.isNearBottom();
      ui.renderView();
      ui.syncDock();
      if (stick) ui.scrollToBottom(false);
      ui.restoreDraft(text);
      toast(message, "error");
    }
  }

  function send(rawText) {
    const text = String(rawText || "").trim();
    if (!text) return false;
    if (state.sending || state.streaming.active) {
      toast("上一条回复还在进行中", "info");
      return false;
    }
    if (state.thread.status !== "ready" || !state.thread.data) {
      toast("会话尚未加载完成", "error");
      return false;
    }
    const threadId = state.threadId;
    const currentToken = token;
    const localId = `local-u-${++localSeq}`;
    state.sending = true;
    state.note = null;
    state.thread.data.messages.push({ id: localId, role: "user", text, ts: Date.now(), local: true });
    state.streaming = { active: true, turnId: null, text: "", since: Date.now() };
    ui.renderView();
    ui.syncDock();
    ui.scrollToBottom(false);
    postMessage(threadId, currentToken, text, localId);
    return true;
  }

  async function respond(approvalId, decision, text) {
    if (!approvalId || state.approvalBusy) return;
    const threadId = state.threadId;
    const currentToken = token;
    state.approvalBusy = approvalId;
    ui.renderView();
    try {
      await api.approve(approvalId, decision, text);
      if (currentToken !== token || state.threadId !== threadId) return;
      state.pending = state.pending.filter((item) => item.id !== approvalId);
      state.approvalBusy = null;
      ui.renderView();
      ui.syncDock();
      const label = decision === "deny" ? (text ? "已跳过" : "已拒绝") : text ? "已回答" : "已批准";
      toast(label, "info");
    } catch (error) {
      if (isUnauthorized(error)) return unauthorized();
      if (currentToken !== token || state.threadId !== threadId) return;
      state.approvalBusy = null;
      ui.renderView();
      toast((error && error.message) || "提交失败，请重试", "error");
    }
  }

  function retry() {
    if (!state.threadId) return;
    const currentToken = token;
    if (state.thread.status === "error") {
      connect(state.threadId, currentToken);
      refresh(state.threadId, currentToken, { initial: true });
    } else {
      refresh(state.threadId, currentToken, {});
    }
  }

  return { open, detach, send, respond, retry };
}
