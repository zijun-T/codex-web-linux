/** Thread view: transcript, streaming bubble, approvals, composer dock. */

import { clockTime, dayLabel, escapeHtml, icon, renderMarkdown } from "./ui.js";

const EFFORT_LABELS = {
  none: "关闭",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最高",
  ultra: "极致",
  persistent: "持久",
};

export function effortLabel(value) {
  return EFFORT_LABELS[value] || value || "";
}

export function effortOptions(current, supported) {
  const base = Array.isArray(supported) && supported.length
    ? supported.filter((value) => typeof value === "string" && value)
    : ["low", "medium", "high"];
  const value = current || "";
  if (value && !base.includes(value)) {
    const order = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
    const idx = order.indexOf(value);
    if (idx >= 0) base.splice(Math.min(idx, base.length), 0, value);
    else base.unshift(value);
  }
  return base;
}

function normalizeOption(option) {
  if (typeof option === "string") return { label: option, value: option };
  if (!option || typeof option !== "object") return null;
  const label = String(option.label ?? option.name ?? option.text ?? option.value ?? option.id ?? "");
  if (!label) return null;
  const value = option.value !== undefined ? String(option.value) : label;
  return { label, value };
}

function normalizeQuestions(approval) {
  const list = Array.isArray(approval.questions) ? approval.questions : [];
  return list
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      text: typeof item.question === "string"
        ? item.question
        : typeof item.prompt === "string"
          ? item.prompt
          : typeof item.text === "string"
            ? item.text
            : "",
      options: (Array.isArray(item.options) ? item.options : []).map(normalizeOption).filter(Boolean),
    }))
    .filter((item) => item.text || item.options.length);
}

function approvalInfo(approval) {
  const kind = String(approval.kind || approval.type || "").toLowerCase();
  const command = typeof approval.command === "string"
    ? approval.command
    : typeof approval.cmd === "string"
      ? approval.cmd
      : "";
  const questions = normalizeQuestions(approval);
  const topOptions = (Array.isArray(approval.options) ? approval.options : []).map(normalizeOption).filter(Boolean);
  const questionText = typeof approval.question === "string"
    ? approval.question
    : typeof approval.prompt === "string"
      ? approval.prompt
      : typeof approval.text === "string"
        ? approval.text
        : "";
  if (!questions.length) {
    if (questionText) questions.push({ text: questionText, options: topOptions });
    else if (topOptions.length && !command) questions.push({ text: "", options: topOptions });
  } else if (topOptions.length && questions.length === 1 && !questions[0].options.length) {
    questions[0].options = topOptions;
  }
  const looksLikeQuestion = /question|ask|input|choice|prompt/.test(kind);
  const isQuestion = looksLikeQuestion || (!command && questions.length > 0);
  const options = questions.length === 1 ? questions[0].options : topOptions;
  const reason = typeof approval.reason === "string"
    ? approval.reason
    : typeof approval.description === "string"
      ? approval.description
      : typeof approval.details === "string"
        ? approval.details
        : "";
  const kindLabels = { command: "运行命令", filechange: "修改文件", permissions: "授予权限", userinput: "回答提问" };
  return { kind, isQuestion, options, questions, command, reason, kindLabel: kindLabels[kind] || "" };
}

export function renderApproval(approval, state) {
  const info = approvalInfo(approval);
  const id = escapeHtml(approval.id);
  const disabled = state.approvalBusy ? " disabled" : "";
  const busy = state.approvalBusy === approval.id;
  const rawTitle = typeof approval.title === "string" ? approval.title.trim() : "";
  const fallbackTitle = info.isQuestion ? "Codex 有一个问题" : info.command ? "确认执行命令" : info.kindLabel || "确认执行此操作";
  const title = rawTitle && rawTitle !== "需要你的回答" ? rawTitle : fallbackTitle;
  const iconName = info.isQuestion ? "question" : "terminal";
  const parts = [];

  parts.push(`
    <article class="approval${busy ? " is-resolved" : ""}" data-testid="approval-card" data-approval-id="${id}" data-kind="${info.isQuestion ? "question" : "command"}" aria-label="${info.isQuestion ? "需要回答" : "需要审批"}">
      <div class="approval__head">
        <span class="approval__glyph" aria-hidden="true">${icon(iconName)}</span>
        <div>
          <p class="approval__kicker">${info.isQuestion ? "需要回答" : "需要审批"}</p>
          <h3 class="approval__title">${escapeHtml(title)}</h3>
        </div>
      </div>`);

  if (info.isQuestion) {
    if (info.questions.length === 1) {
      if (info.questions[0].text) parts.push(`<p class="approval__question">${escapeHtml(info.questions[0].text)}</p>`);
    } else if (info.questions.length > 1) {
      const items = info.questions.map((item) => `<li>${escapeHtml(item.text || item.options.map((option) => option.label).join(" / "))}</li>`).join("");
      parts.push(`<ol class="approval__questions">${items}</ol>`);
    }
  }
  if (info.command) {
    parts.push(`<pre class="approval__cmd">${escapeHtml(info.command)}</pre>`);
  }
  if (info.reason) {
    parts.push(`<p class="approval__reason">${escapeHtml(info.reason)}</p>`);
  }

  if (info.isQuestion) {
    if (info.options.length) {
      const options = info.options.map((option) => `
        <button type="button" class="approval__option" data-action="approval-option" data-approval-id="${id}" data-value="${escapeHtml(option.value)}" data-testid="approval-option"${disabled}>
          <span>${escapeHtml(option.label)}</span>${icon("chevronRight")}
        </button>`).join("");
      parts.push(`<div class="approval__options">${options}</div>`);
    }
    const multi = info.questions.length > 1;
    const placeholder = multi ? "用一段文字回答以上问题…" : info.options.length ? "或输入自定义回答…" : "输入回答…";
    parts.push(`
      <div class="approval__field">
        <input class="approval__input" type="text" data-approval-input data-testid="approval-input" placeholder="${placeholder}" aria-label="回答" enterkeyhint="send" autocomplete="off"${disabled} />
        <button type="button" class="btn btn--primary" data-action="approval-submit" data-approval-id="${id}" data-testid="approval-submit"${disabled}>${busy ? "提交中…" : "提交"}</button>
      </div>
      <div class="approval__actions">
        <button type="button" class="btn btn--ghost" data-action="deny" data-approval-id="${id}" data-testid="reject-button"${disabled}>跳过</button>
      </div>`);
  } else {
    parts.push(`
      <div class="approval__actions">
        <button type="button" class="btn btn--ghost" data-action="deny" data-approval-id="${id}" data-testid="reject-button"${disabled}>拒绝</button>
        <button type="button" class="btn btn--primary" data-action="approve" data-approval-id="${id}" data-testid="approve-button"${disabled}>${busy ? "提交中…" : "批准"}</button>
      </div>`);
  }
  parts.push("</article>");
  return parts.join("");
}

function streamingBlock(state) {
  const streaming = state.streaming;
  const hasText = Boolean(streaming.text);
  return `
    <article class="msg msg--assistant msg--streaming" data-testid="streaming-message" data-role="assistant">
      <div class="msg__meta"><span class="msg__who">CODEX</span></div>
      ${hasText ? `<div class="md" data-stream-body>${renderMarkdown(streaming.text)}</div>` : ""}
      <div class="msg__tail" data-stream-tail>${hasText ? "" : '<span class="dots"><i></i><i></i><i></i></span>'}<span>${hasText ? "生成中" : "思考中"}</span></div>
    </article>`;
}

function errorBlock(error) {
  const code = error && error.code;
  const status = error && error.status;
  let title = "打不开这个会话";
  let text = (error && error.message) || "服务返回了意外的结果。";
  if (code === "thread_not_found" || status === 404) {
    title = "会话不存在";
    text = "它可能已被删除，或属于另一个 Codex 服务。";
  } else if (code === "app_host_unavailable" || status === 503) {
    title = "Codex 还没准备好";
    text = "桌面端服务仍在启动，稍后再试一次。";
  } else if (code === "network_error" || status === 0) {
    title = "连不上 Codex";
    text = "检查网络或服务是否在运行，然后再试一次。";
  }
  return `
    <div class="state">
      <div class="brand-mark brand-mark--lg" aria-hidden="true">${icon("alert")}</div>
      <h2 class="state__title">${escapeHtml(title)}</h2>
      <p class="state__text">${escapeHtml(text)}</p>
      <div class="state__actions">
        <button type="button" class="btn btn--ghost" data-action="back">返回列表</button>
        <button type="button" class="btn btn--primary" data-action="retry-thread" data-testid="retry-thread">重试</button>
      </div>
    </div>`;
}

export function renderThread(state) {
  const thread = state.thread;
  if (thread.status === "loading" && !thread.data) {
    return `<section class="chat" data-testid="thread-view" aria-busy="true"><div class="boot"><div class="dots"><i></i><i></i><i></i></div><p class="boot-text">正在打开会话…</p></div></section>`;
  }
  if (thread.status === "error" && !thread.data) {
    return `<section class="chat" data-testid="thread-view">${errorBlock(thread.error)}</section>`;
  }
  const data = thread.data;
  const messages = (data && data.messages) || [];
  const html = [];
  let lastDay = "";
  for (const message of messages) {
    const label = message.ts ? dayLabel(message.ts) : "";
    if (label && label !== lastDay) {
      html.push(`<div class="day-divider"><span>${escapeHtml(label)}</span></div>`);
      lastDay = label;
    }
    if (message.role === "user") {
      html.push(`<article class="msg msg--user" data-testid="message" data-role="user" data-message-id="${escapeHtml(message.id)}"><div class="msg__bubble">${escapeHtml(message.text)}</div></article>`);
    } else if (message.role === "system") {
      html.push(`<article class="msg msg--system" data-testid="message" data-role="system" data-message-id="${escapeHtml(message.id)}">${escapeHtml(message.text)}</article>`);
    } else {
      html.push(`<article class="msg msg--assistant" data-testid="message" data-role="assistant" data-message-id="${escapeHtml(message.id)}"><div class="msg__meta"><span class="msg__who">CODEX</span>${message.ts ? `<span class="msg__time">${escapeHtml(clockTime(message.ts))}</span>` : ""}</div><div class="md">${renderMarkdown(message.text)}</div></article>`);
    }
  }
  if (state.streaming.active) html.push(streamingBlock(state));
  for (const approval of state.pending) html.push(renderApproval(approval, state));
  if (state.note) {
    html.push(`<article class="msg"><div class="msg__error" role="alert">${icon("alert")}<span>${escapeHtml(state.note)}</span></div></article>`);
  }
  if (!html.length) {
    html.push(`
      <div class="state state--compact">
        <div class="brand-mark brand-mark--lg" aria-hidden="true">&gt;_</div>
        <h2 class="state__title">开始对话</h2>
        <p class="state__text">在下方输入指令，Codex 会在当前线程里回复。</p>
      </div>`);
  }
  return `<section class="chat" data-testid="thread-view" data-thread-id="${escapeHtml((data && data.id) || state.threadId || "")}">${html.join("")}</section>`;
}

/** Patch the streaming bubble in place for each delta (keeps scroll + animation stable). */
export function updateStreamingDom(state) {
  const streaming = state.streaming;
  const node = document.querySelector('[data-testid="streaming-message"]');
  if (!node || !streaming.active) return false;
  const tail = node.querySelector("[data-stream-tail]");
  let body = node.querySelector("[data-stream-body]");
  if (streaming.text) {
    if (!body) {
      body = document.createElement("div");
      body.className = "md";
      body.dataset.streamBody = "";
      node.insertBefore(body, tail);
    }
    body.innerHTML = renderMarkdown(streaming.text);
  } else if (body) {
    body.remove();
  }
  if (tail) {
    tail.innerHTML = `${streaming.text ? "" : '<span class="dots"><i></i><i></i><i></i></span>'}<span>${streaming.text ? "生成中" : "思考中"}</span>`;
  }
  return true;
}

export function renderDock() {
  return `
    <div class="composer">
      <div class="composer__meta">
        <button type="button" class="model-chip" id="model-chip" data-action="open-settings" data-testid="model-chip"></button>
        <span class="composer__status" id="composer-status" aria-live="polite"></span>
      </div>
      <form class="composer__box" id="composer-form" data-testid="composer" novalidate>
        <textarea id="composer-input" class="composer__input" data-testid="composer-input" rows="1" placeholder="给 Codex 发消息…" aria-label="消息内容" enterkeyhint="send" autocomplete="off" spellcheck="false"></textarea>
        <button type="submit" class="send-btn" id="send-button" data-testid="send-button" aria-label="发送消息">${icon("send")}</button>
      </form>
    </div>`;
}

export function autoGrow(input) {
  if (!input) return;
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight || 24, 130)}px`;
}

export function syncDock(state) {
  const input = document.getElementById("composer-input");
  const button = document.getElementById("send-button");
  const status = document.getElementById("composer-status");
  const chip = document.getElementById("model-chip");
  if (!input || !button || !status) return;
  const busy = Boolean(state.sending || state.streaming.active);
  const threadReady = state.thread && state.thread.status === "ready" && Boolean(state.thread.data);
  const locked = busy || !threadReady;
  input.disabled = locked;
  input.placeholder = busy ? "Codex 正在回复…" : threadReady ? "给 Codex 发消息…" : "会话尚未就绪";
  button.disabled = locked || !String(state.draft || "").trim();
  button.innerHTML = busy ? '<span class="spin" aria-hidden="true"></span>' : icon("send");
  button.setAttribute("aria-label", busy ? "正在处理" : "发送消息");
  if (state.sending) {
    status.innerHTML = '<span class="spin" aria-hidden="true"></span><span>发送中…</span>';
  } else if (state.streaming.active) {
    status.innerHTML = `<span class="dots"><i></i><i></i><i></i></span><span>${state.streaming.text ? "生成中…" : "思考中…"}</span>`;
  } else {
    status.innerHTML = "";
  }
  if (chip) {
    const current = state.models.current || {};
    const entry = (state.models.items || []).find((item) => item.id === current.model);
    const model = entry ? entry.label : current.model || "默认模型";
    const effort = current.effort ? effortLabel(current.effort) : "";
    chip.innerHTML = `<span class="model-chip__model">${escapeHtml(model)}</span>${effort ? `<span class="model-chip__effort">· ${escapeHtml(effort)}</span>` : ""}${icon("chevronDown")}`;
    chip.setAttribute("aria-label", `模型 ${model}${effort ? `，推理强度 ${effort}` : ""}，点击切换`);
  }
  autoGrow(input);
}
