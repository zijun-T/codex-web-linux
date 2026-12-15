/** Bottom sheets: channel switcher and model / appearance settings. */

import { escapeHtml, icon, safeHttpUrl } from "./ui.js";
import { effortLabel, effortOptions } from "./chat.js";

const THEME_OPTIONS = [
  { value: "auto", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

function sheetFrame({ testid, label, title, sub, body }) {
  return `
    <div class="layer" data-layer>
      <div class="layer__backdrop" data-action="close-sheet" aria-hidden="true"></div>
      <section class="sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(label)}" data-testid="${testid}" tabindex="-1">
        <div class="sheet__grab" aria-hidden="true"></div>
        <div class="sheet__head">
          <div>
            <h2 class="sheet__title">${escapeHtml(title)}</h2>
            ${sub ? `<p class="sheet__sub">${escapeHtml(sub)}</p>` : ""}
          </div>
          <button type="button" class="icon-btn icon-btn--sm" data-action="close-sheet" data-testid="sheet-close" aria-label="关闭">${icon("close")}</button>
        </div>
        ${body}
      </section>
    </div>`;
}

function channelsBody(state) {
  const channels = state.channels;
  if (channels.status === "loading" && channels.items.length === 0) {
    return '<div class="sheet__note">正在读取通道…</div>';
  }
  if (channels.status === "error" && channels.items.length === 0) {
    return `
      <div class="sheet__note sheet__note--warn">读取通道失败${channels.error ? `：${escapeHtml(channels.error)}` : "，请稍后重试。"}</div>
      <button type="button" class="btn btn--ghost btn--block sheet__action" data-action="retry-channels" data-testid="retry-channels">重新加载</button>`;
  }
  if (channels.items.length === 0) {
    return '<div class="sheet__note">没有可用的通道，服务端未配置 CODEX_WEB_CHANNELS。</div>';
  }
  const rows = channels.items.map((channel) => {
    const base = safeHttpUrl(channel.url);
    const href = base ? `${base.replace(/\/+$/, "")}/m` : "";
    const host = base
      ? base.replace(/^https?:\/\//, "").replace(/\/+$/, "")
      : channel.url;
    const isCurrent = Boolean(channel.current);
    return `
      <a class="choice${isCurrent ? " is-current" : ""}" href="${escapeHtml(href || "#")}" data-action="channel-link" data-channel-id="${escapeHtml(channel.id)}" data-testid="channel-option"${isCurrent ? ' aria-current="page"' : ""}>
        <span class="choice__main">
          <span class="choice__name">${escapeHtml(channel.name)}</span>
          <span class="choice__meta">${escapeHtml(host)}</span>
        </span>
        ${isCurrent ? '<span class="choice__tag">当前</span>' : ""}
        <span class="choice__radio" aria-hidden="true">${icon("check")}</span>
      </a>`;
  }).join("");
  return `
    <div class="choice-list" data-testid="channel-list">${rows}</div>
    <p class="sheet__note">切换后会跳到目标服务器的 /m。各通道登录态独立，可能需要重新登录。</p>`;
}

export function renderChannelSheet(state) {
  return sheetFrame({
    testid: "channel-sheet",
    label: "切换通道",
    title: "通道",
    sub: "选择要连接的 Codex 服务",
    body: channelsBody(state),
  });
}

function modelsBody(state) {
  const models = state.models;
  const current = models.current || {};
  const parts = [];
  const saving = Boolean(models.saving);
  const disabled = saving ? " disabled" : "";

  if (models.status === "loading" && models.items.length === 0) {
    parts.push('<div class="sheet__note">正在读取模型列表…</div>');
  } else if (models.status === "error" && models.items.length === 0) {
    if (models.supported === false) {
      parts.push('<div class="sheet__note sheet__note--warn">当前服务端不支持切换模型与推理强度。</div>');
    } else {
      parts.push(`
        <div class="sheet__note sheet__note--warn">模型列表暂时读不到${models.error ? `：${escapeHtml(models.error)}` : "。"}</div>
        <button type="button" class="btn btn--ghost btn--block sheet__action" data-action="retry-models" data-testid="retry-models">重新加载</button>`);
    }
  }

  if (models.items.length > 0) {
    const ordered = [...models.items].sort((a, b) => Number(b.id === current.model) - Number(a.id === current.model));
    const rows = ordered.map((model) => {
      const active = model.id === current.model;
      return `
        <button type="button" class="choice${active ? " is-current" : ""}" data-action="choose-model" data-model-id="${escapeHtml(model.id)}" data-testid="model-option"${active ? ' aria-pressed="true"' : ' aria-pressed="false"'}${disabled}>
          <span class="choice__main">
            <span class="choice__name">${escapeHtml(model.label)}</span>
            ${model.label !== model.id ? `<span class="choice__meta">${escapeHtml(model.id)}</span>` : ""}
          </span>
          <span class="choice__radio" aria-hidden="true">${icon("check")}</span>
        </button>`;
    }).join("");
    parts.push(`<p class="sheet__section">模型</p><div class="choice-list${saving ? " is-busy" : ""}">${rows}</div>`);
  }

  if (current.effort || models.items.length > 0 || current.model) {
    const selected = models.items.find((model) => model.id === current.model);
    const options = effortOptions(current.effort, selected && selected.efforts);
    const items = options.map((value) => {
      const active = value === current.effort;
      return `<button type="button" class="seg__item${active ? " is-active" : ""}" data-action="choose-effort" data-effort="${escapeHtml(value)}" data-testid="effort-option" aria-pressed="${active ? "true" : "false"}"${disabled}>${escapeHtml(effortLabel(value))}</button>`;
    }).join("");
    parts.push(`<p class="sheet__section">推理强度</p><div class="seg seg--grid" role="group" aria-label="推理强度">${items}</div>`);
  }

  if (models.supported === false && models.items.length > 0) {
    parts.push('<div class="sheet__note sheet__note--warn">当前服务端不支持保存模型设置。</div>');
  }

  const themeItems = THEME_OPTIONS.map((option) => {
    const active = option.value === state.theme;
    return `<button type="button" class="seg__item${active ? " is-active" : ""}" data-action="choose-theme" data-theme-value="${option.value}" data-testid="theme-option" aria-pressed="${active ? "true" : "false"}">${option.label}</button>`;
  }).join("");
  parts.push(`<p class="sheet__section">外观</p><div class="seg" role="group" aria-label="外观">${themeItems}</div>`);

  return parts.join("");
}

export function renderSettingsSheet(state) {
  return sheetFrame({
    testid: "settings-sheet",
    label: "模型与外观设置",
    title: "设置",
    sub: "模型与推理强度对当前 Codex 服务生效",
    body: modelsBody(state),
  });
}
