/**
 * Built-in fake backend for ?demo=1 previews (no network, no login).
 * Implements the same surface as createHttpApi() in api.js.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const now = Date.now();

function text(id, role, body, ago) {
  return { id, role, text: body, ts: now - ago };
}

const threads = new Map([
  [
    "demo-auth",
    {
      id: "demo-auth",
      title: "修复登录态过期后的跳转",
      updatedAt: now - 4 * MIN,
      preview: "把 /m 的 401 处理成跳转 /login?next=…",
      messages: [
        text("m1", "user", "移动端登录过期后只会一直报错，帮我改成自动跳登录页。", 3 * HOUR),
        text(
          "m2",
          "assistant",
          "看过 `app.js` 的请求封装了。原因是 401 被当成普通错误吞掉了。\n\n改法：\n\n1. 在统一的请求层识别 401\n2. 用当前路径（含 hash）拼出 `next`\n3. 跳转 `/login?next=…`\n\n```js\nif (res.status === 401) {\n  const next = location.pathname + location.search + location.hash;\n  location.replace(\"/login?next=\" + encodeURIComponent(next));\n}\n```\n\n改完后我会跑一遍冒烟测试。",
          2.8 * HOUR,
        ),
        text("m3", "user", "好，顺便把 503 的提示文案改清楚一点。", 25 * MIN),
        text(
          "m4",
          "assistant",
          "已改成「后端还没准备好，稍后重试」，并保留自动重试。现在 401 和 503 是两条独立的处理路径了。",
          22 * MIN,
        ),
      ],
      pending: [],
    },
  ],
  [
    "demo-channel",
    {
      id: "demo-channel",
      title: "给移动端加通道切换",
      updatedAt: now - 2 * HOUR,
      preview: "顶部胶囊选择服务器，切换后跳到目标 /m",
      messages: [
        text("c1", "user", "给 /m 顶部加一个通道切换器。", 2.4 * HOUR),
        text(
          "c2",
          "assistant",
          "通道列表从 `GET /m/api/channels` 读，当前通道用主色点亮。切换时直接跳 `url + '/m'`，不代理请求。\n\n我先跑一下类型检查。",
          2.2 * HOUR,
        ),
      ],
      pending: [
        {
          id: "demo-approval-cmd",
          state: "pending",
          kind: "command",
          title: "运行命令",
          command: "npm run typecheck",
          reason: "确认新增的通道模块没有类型错误",
        },
      ],
    },
  ],
  [
    "demo-sqlite",
    {
      id: "demo-sqlite",
      title: "排查 SQLite 锁等待",
      updatedAt: now - 26 * HOUR,
      preview: "WAL 模式下偶发 busy，定位到长事务",
      messages: [
        text("s1", "user", "线上偶尔报 database is locked，帮我看下日志。", 2 * DAY),
        text(
          "s2",
          "assistant",
          "日志显示写事务在执行 `VACUUM` 时持锁超过了 5 秒，读请求的 busy_timeout 只有 1 秒，于是集中报错。\n\n建议把 `busy_timeout` 调到 5000，并把备份任务挪到低峰期。",
          2 * DAY + 2 * HOUR,
        ),
      ],
      pending: [],
    },
  ],
  [
    "demo-deploy",
    {
      id: "demo-deploy",
      title: "整理部署脚本",
      updatedAt: now - 3 * DAY,
      preview: "发布方式要更新到哪个分支？",
      messages: [
        text("d1", "user", "整理一下部署脚本，把重复的环境检查合并。", 3 * DAY + HOUR),
        text(
          "d2",
          "assistant",
          "脚本已经合并成公共的 `check_env`，但发布目标需要你确认一下。",
          3 * DAY,
        ),
      ],
      pending: [
        {
          id: "demo-approval-q",
          state: "pending",
          kind: "question",
          title: "选择发布方式",
          question: "部署脚本要更新到哪个分支？",
          options: [
            { label: "mobile 分支", value: "mobile" },
            { label: "main 分支", value: "main" },
          ],
        },
      ],
    },
  ],
  [
    "demo-boot",
    {
      id: "demo-boot",
      title: "优化首屏耗时",
      updatedAt: now - 9 * DAY,
      preview: "首屏 2.1s → 0.8s",
      messages: [
        text("b1", "user", "首屏太慢了，能从 2 秒压到 1 秒以内吗？", 9 * DAY + HOUR),
        text(
          "b2",
          "assistant",
          "把运行时预加载提前，再给静态资源开 brotli。压测三次中位数 0.78s，已经进到 1 秒以内。",
          9 * DAY,
        ),
      ],
      pending: [],
    },
  ],
]);

const channels = [
  { id: "local", name: "本机", url: "http://192.0.2.10:8300", current: true },
  { id: "office", name: "办公室", url: "http://10.0.0.8:8300", current: false },
  { id: "prod", name: "生产", url: "https://codex.example.com", current: false },
];

const models = {
  models: [
    { id: "gpt-5.2-codex", label: "GPT-5.2 Codex" },
    { id: "gpt-5.2", label: "GPT-5.2" },
    { id: "gpt-5.2-mini", label: "GPT-5.2 mini" },
  ],
  current: { model: "gpt-5.2-codex", effort: "medium" },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let seq = 0;
const uid = (prefix) => `${prefix}-${++seq}`;

export function createDemoApi() {
  const listeners = new Map();
  const turnState = new Map();

  function emit(threadId, event) {
    for (const handlers of listeners.get(threadId) || []) {
      if (event.type === "delta") handlers.onDelta?.(event);
      else if (event.type === "done") handlers.onDone?.(event);
      else if (event.type === "approval") handlers.onApproval?.(event);
      else if (event.type === "error") handlers.onError?.(event);
    }
  }

  function streamText(threadId, turnId, full, finish) {
    turnState.set(threadId, { turnId, text: "" });
    const chunks = full.match(/[\s\S]{1,3}/g) || [full];
    let i = 0;
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      if (i >= chunks.length) {
        turnState.delete(threadId);
        finish();
        return;
      }
      const piece = chunks[i++];
      const state = turnState.get(threadId);
      if (state) state.text += piece;
      emit(threadId, { type: "delta", threadId, turnId, text: piece });
      setTimeout(tick, 32);
    };
    setTimeout(tick, 260);
    return () => {
      cancelled = true;
    };
  }

  function replyFor(input) {
    if (/审批|命令|运行|执行/.test(input)) {
      return { needsApproval: true, lead: "好，需要先运行一条命令确认，收到审批后继续。", end: "命令已通过，检查完成，没有发现错误。" };
    }
    if (/部署|发布/.test(input)) {
      return { needsApproval: false, full: "发布脚本已经准备好。\n\n```bash\n./scripts/start-local-dev.sh --port 8300\n```\n\n需要我把它同步到分支上吗？" };
    }
    return {
      needsApproval: false,
      full: "收到。\n\n我先按你的思路处理，有需要确认的地方会直接弹在对话下面。",
    };
  }

  return {
    mode: "demo",

    async channels() {
      return { channels: channels.map((c) => ({ ...c })), current: "local" };
    },

    async health() {
      return { ok: true, appHost: true };
    },

    async threads() {
      return Array.from(threads.values())
        .map((t) => ({
          id: t.id,
          title: t.title,
          preview: t.preview,
          updatedAt: t.updatedAt,
          status: "",
        }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async thread(id) {
      const t = threads.get(id);
      if (!t) throw new Error("thread_not_found");
      await sleep(180);
      return {
        id: t.id,
        title: t.title,
        activeTurnId: null,
        messages: t.messages.map((m) => ({ ...m })),
        pending: t.pending.map((p) => ({ ...p })),
      };
    },

    async sendMessage(threadId, input) {
      const t = threads.get(threadId);
      if (!t) throw new Error("thread_not_found");
      const turnId = uid("turn");
      const userMsg = { id: uid("m"), role: "user", text: input, ts: Date.now() };
      t.messages.push(userMsg);
      t.updatedAt = Date.now();
      t.preview = input.slice(0, 60);
      const reply = replyFor(input);
      const finish = () => {
        if (reply.needsApproval) {
          const approval = {
            id: uid("approval"),
            state: "pending",
            kind: "command",
            title: "运行命令",
            command: "npm run typecheck",
            reason: "检查刚才的改动是否引入了类型错误",
          };
          t.pending.push(approval);
          emit(threadId, { type: "approval", threadId, ...approval });
          return;
        }
        t.messages.push({ id: uid("m"), role: "assistant", text: reply.full, ts: Date.now() });
        emit(threadId, { type: "done", threadId, turnId, status: "completed" });
      };
      if (reply.needsApproval) {
        streamText(threadId, turnId, reply.lead, () => {
          t.messages.push({ id: uid("m"), role: "assistant", text: reply.lead, ts: Date.now() });
          const approval = {
            id: uid("approval"),
            state: "pending",
            kind: "command",
            title: "运行命令",
            command: "npm run typecheck",
            reason: "检查刚才的改动是否引入了类型错误",
          };
          t.pending.push(approval);
          emit(threadId, { type: "approval", threadId, ...approval });
        });
      } else {
        streamText(threadId, turnId, reply.full, finish);
      }
      return { turnId };
    },

    async approve(id, decision, answer) {
      let found = null;
      let threadId = "";
      for (const t of threads.values()) {
        const item = t.pending.find((p) => p.id === id);
        if (item) {
          found = item;
          threadId = t.id;
          break;
        }
      }
      if (!found) throw new Error("approval_not_found");
      await sleep(220);
      const t = threads.get(threadId);
      t.pending = t.pending.filter((p) => p.id !== id);
      emit(threadId, { type: "approval", threadId, id, state: "resolved", decision });
      const turnId = uid("turn");
      const isQuestion = found.kind === "question";
      let result;
      if (isQuestion) {
        result = decision === "approve"
          ? `收到，按「${answer || "你的选择"}」处理。`
          : "好的，先不更改发布分支。";
      } else {
        result = decision === "approve"
          ? "命令已通过，检查完成，没有发现错误。"
          : "已取消本次命令，没有对工作区做任何改动。";
      }
      if (decision === "approve" || isQuestion) {
        streamText(threadId, turnId, result, () => {
          t.messages.push({ id: uid("m"), role: "assistant", text: result, ts: Date.now() });
          emit(threadId, { type: "done", threadId, turnId, status: "completed" });
        });
      } else {
        t.messages.push({ id: uid("m"), role: "assistant", text: result, ts: Date.now() });
        emit(threadId, { type: "approval", threadId, id, state: "resolved", decision });
      }
      return { ok: true, id, decision };
    },

    async models() {
      return { models: models.models.map((m) => ({ ...m })), current: { ...models.current } };
    },

    async saveSettings(patch) {
      await sleep(200);
      if (patch.model) models.current.model = patch.model;
      if (patch.effort) models.current.effort = patch.effort;
      return { current: { ...models.current } };
    },

    stream(threadId, handlers) {
      if (!listeners.has(threadId)) listeners.set(threadId, new Set());
      listeners.get(threadId).add(handlers);
      const timer = setTimeout(() => {
        handlers.onStatus?.("open");
        const t = threads.get(threadId);
        const active = turnState.get(threadId);
        handlers.onReady?.({
          threadId,
          resync: true,
          lastEventId: 0,
          activeTurn: active ? { turnId: active.turnId, text: active.text } : null,
          pendingApprovals: t ? t.pending.map((p) => ({ ...p })) : [],
        });
      }, 120);
      return () => {
        clearTimeout(timer);
        listeners.get(threadId)?.delete(handlers);
      };
    },
  };
}
