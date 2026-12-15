/** Small shared UI helpers: escaping, icons, time, markdown, toast. */

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const ICON_PATHS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  sliders: '<path d="M4 7h9M19 7h1M4 17h2M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/>',
  chevronDown: '<path d="M6 9.5l6 6 6-6"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.4 6.4M20 5v6h-6"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a1 1 0 0 1 1-1h9"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.4v.2"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  terminal: '<path d="M5 7l5 5-5 5M12 17h7"/>',
  question: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9.3a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2.9-1.2 1.7M12 16.8v.2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
};

export function icon(name, cls = "") {
  const paths = ICON_PATHS[name] || "";
  return `<svg class="icon${cls ? " " + cls : ""}" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

export function safeHttpUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

const DAY = 86_400_000;

function startOfDay(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function clockTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function relativeTime(ts) {
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const today = startOfDay(Date.now());
  const day = startOfDay(ts);
  if (day === today) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (day === today - DAY) return `昨天 ${clockTime(ts)}`;
  const d = new Date(ts);
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function dayLabel(ts) {
  if (!ts) return "";
  const today = startOfDay(Date.now());
  const day = startOfDay(ts);
  if (day === today) return "今天";
  if (day === today - DAY) return "昨天";
  const d = new Date(ts);
  if (d.getFullYear() === new Date().getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function threadGroup(ts) {
  const today = startOfDay(Date.now());
  if (ts >= today) return "今天";
  if (ts >= today - DAY) return "昨天";
  if (ts >= today - 7 * DAY) return "近 7 天";
  return "更早";
}

/* ---------------------------------------------------------------- markdown */

function inlineMarkdown(raw) {
  const codes = [];
  let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = text
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, href) => {
      return `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    })
    .replace(/\u0000(\d+)\u0000/g, (_, index) => codes[Number(index)] ?? "");
  return text;
}

function codeBlockHtml(lang, code) {
  return `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(lang || "code")}</span><button type="button" class="code-copy" data-action="copy-code">${icon("copy")}<span>复制</span></button></div><pre><code>${escapeHtml(code)}</code></pre></div>`;
}

/**
 * Minimal, safe markdown for assistant replies: fenced code, lists, headings,
 * quotes, bold, inline code and links. Everything else stays as plain text.
 */
export function renderMarkdown(source) {
  let text = String(source ?? "").replace(/\r\n?/g, "\n");
  const blocks = [];
  const stash = (lang, code) => {
    blocks.push(codeBlockHtml(lang, code));
    return `\n\u0001${blocks.length - 1}\u0001\n`;
  };
  text = text.replace(/```([\w+#.-]*)[ \t]*\n?([\s\S]*?)```/g, (_, lang, code) => stash(lang, code.replace(/\n$/, "")));
  const open = text.indexOf("```");
  if (open !== -1) {
    const rest = text.slice(open + 3);
    const newline = rest.indexOf("\n");
    const lang = newline === -1 ? rest : rest.slice(0, newline);
    const code = newline === -1 ? "" : rest.slice(newline + 1);
    text = text.slice(0, open) + stash(lang, code);
  }

  const out = [];
  const lines = text.split("\n");
  let paragraph = [];
  let list = null; // "ul" | "ol"
  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(inlineMarkdown).join("<br>")}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };
  for (const line of lines) {
    const stashMatch = /^\u0001(\d+)\u0001$/.exec(line.trim());
    if (stashMatch) {
      flushParagraph();
      flushList();
      out.push(blocks[Number(stashMatch[1])] ?? "");
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = Math.min(4, heading[1].length + 1);
      out.push(`<h${level}>${inlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        flushList();
        list = kind;
        out.push(`<${kind}>`);
      }
      out.push(`<li>${inlineMarkdown((bullet || numbered)[1])}</li>`);
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      flushList();
      out.push(`<blockquote>${inlineMarkdown(quote[1])}</blockquote>`);
      continue;
    }
    if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
      flushParagraph();
      flushList();
      out.push("<hr>");
      continue;
    }
    flushList();
    paragraph.push(line);
  }
  flushParagraph();
  flushList();
  return out.join("\n");
}

/* ------------------------------------------------------------------- toast */

let toastTimer = null;
export function toast(message, kind = "info") {
  const node = document.getElementById("toast");
  if (!node) return;
  node.textContent = message;
  node.dataset.kind = kind;
  node.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("is-visible"), kind === "error" ? 3600 : 2400);
}

export function copyText(value) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(value).then(() => true, () => fallbackCopy(value));
  }
  return Promise.resolve(fallbackCopy(value));
}

function fallbackCopy(value) {
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
