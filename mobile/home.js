/** Home screen: thread list grouped by recency. */

import { escapeHtml, icon, relativeTime, threadGroup } from "./ui.js";

const GROUP_ORDER = ["今天", "昨天", "近 7 天", "更早"];

function head(count, refreshing) {
  return `
    <div class="home__head">
      <div>
        <h1 class="home__title">会话</h1>
        <span class="home__count">${count}</span>
      </div>
      <div class="home__tools">
        <button type="button" class="icon-btn ${refreshing ? "is-spinning" : ""}" data-action="refresh-threads" data-testid="refresh-threads" aria-label="刷新会话">${icon("refresh")}</button>
      </div>
    </div>`;
}

function skeleton() {
  const rows = Array.from({ length: 4 }, () => `
    <div class="skeleton-row" aria-hidden="true">
      <div class="skel skel--title"></div>
      <div class="skel skel--sub"></div>
    </div>`).join("");
  return `<div class="skeleton-list" aria-label="正在加载会话">${rows}</div>`;
}

function errorText(error) {
  const code = error && error.code;
  const status = error && error.status;
  if (code === "app_host_unavailable" || status === 503) {
    return {
      title: "Codex 还没准备好",
      text: "桌面端服务仍在启动，稍后会自动重试。也可以手动刷新。",
    };
  }
  if (code === "network_error" || status === 0) {
    return { title: "连不上 Codex", text: "检查网络或服务是否在运行，然后再试一次。" };
  }
  return {
    title: "加载会话失败",
    text: (error && error.message) || "服务返回了意外的结果，请稍后再试。",
  };
}

function stateBlock({ title, text, action, testid }) {
  return `
    <div class="state">
      <div class="brand-mark brand-mark--lg" aria-hidden="true">${icon("alert")}</div>
      <h2 class="state__title">${escapeHtml(title)}</h2>
      <p class="state__text">${escapeHtml(text)}</p>
      ${action ? `<button type="button" class="btn btn--primary" data-action="${action}" data-testid="${testid}">重新加载</button>` : ""}
    </div>`;
}

export function renderHome(state) {
  const threads = state.threads;
  const items = threads.items || [];
  const status = threads.status;
  let body = "";

  if ((status === "loading" || status === "idle") && items.length === 0) {
    body = skeleton();
  } else if (status === "error" && items.length === 0) {
    const info = errorText(threads.error);
    body = stateBlock({
      title: info.title,
      text: info.text,
      action: "refresh-threads",
      testid: "retry-threads",
    });
  } else if (items.length === 0) {
    body = `
      <div class="state">
        <div class="brand-mark brand-mark--lg" aria-hidden="true">&gt;_</div>
        <h2 class="state__title">还没有会话</h2>
        <p class="state__text">在桌面端或 Codex 里开始一个会话后，它会出现在这里。</p>
        <button type="button" class="btn btn--ghost" data-action="refresh-threads" data-testid="retry-threads">刷新列表</button>
      </div>`;
  } else {
    const groups = new Map();
    const sorted = [...items].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    for (const thread of sorted) {
      const key = threadGroup(thread.updatedAt || 0);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(thread);
    }
    body = GROUP_ORDER.filter((key) => groups.has(key))
      .map((key) => {
        const rows = groups.get(key).map((thread) => {
          const preview = thread.preview && thread.preview !== thread.title ? thread.preview : "";
          const cwd = typeof thread.cwd === "string" ? thread.cwd.trim() : "";
          return `
            <li>
              <button type="button" class="thread-row" data-action="open-thread" data-thread-id="${escapeHtml(thread.id)}" data-testid="thread-item">
                <span class="thread-row__main">
                  <span class="thread-row__title">${escapeHtml(thread.title)}</span>
                  ${preview ? `<span class="thread-row__preview">${escapeHtml(preview)}</span>` : ""}
                  ${cwd ? `<span class="thread-row__cwd">目录：${escapeHtml(cwd)}</span>` : ""}
                </span>
                <span class="thread-row__side">
                  <span class="thread-row__time">${escapeHtml(relativeTime(thread.updatedAt))}</span>
                  ${icon("chevronRight")}
                </span>
              </button>
            </li>`;
        }).join("");
        return `
          <section class="thread-group">
            <h2 class="thread-group__label">${escapeHtml(key)}</h2>
            <ul class="thread-list">${rows}</ul>
          </section>`;
      })
      .join("");
  }

  const count = (status === "loading" || status === "idle") && items.length === 0
    ? "正在读取…"
    : items.length > 0
      ? `${items.length} 个会话${threads.refreshing ? " · 更新中" : ""}`
      : "0 个会话";

  return `
    <section class="home" data-testid="home-view">
      ${head(count, Boolean(threads.refreshing))}
      ${body}
    </section>`;
}
