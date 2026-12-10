/* pi-web 前端 */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

/* ---------------- utils ---------------- */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function h(tag, attrs = {}, ...kids) {
  const [name, ...cls] = String(tag).split(".");
  const el = document.createElement(name || "div");
  if (cls.length) el.className = cls.join(" ");
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = (el.className + " " + v).trim();
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "style") el.setAttribute("style", v);
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(3)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function shellSplit(s) {
  const out = [];
  let cur = "";
  let q = null;
  for (const ch of String(s || "")) {
    if (q) { if (ch === q) { q = null; } else cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if (/\s/.test(ch)) { if (cur) { out.push(cur); cur = ""; } continue; }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const fmtTime = (ms) => new Date(ms).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
// 会话里每条消息/事件的时间戳：完整年月日时分秒
const fmtStamp = (ms) => {
  const n = Number(ms);
  if (!n || !Number.isFinite(n)) return "";
  const d = new Date(n);
  if (isNaN(d)) return "";
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};
// 消息自带 timestamp（毫秒）；从会话文件重建的历史另有 _ts（条目时间）
const msgTs = (m) => Number(m?.timestamp) || Number(m?._ts) || 0;
const fmtAgo = (ms) => {
  const s = Math.max(0, (Date.now() - Number(ms || Date.now())) / 1000);
  if (s < 60) return "刚刚";
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
};
const fmtNum = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n | 0));
const bytes = (n) => (n > 1e6 ? (n / 1048576).toFixed(1) + " MB" : n > 1000 ? (n / 1024).toFixed(1) + " KB" : `${n} B`);
const basename = (p) => String(p).replace(/\/+$/, "").split("/").pop() || "/";
const dirname = (p) => String(p).replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";

// 流式输出时的收尾：去掉末尾那段还没闭合的行内标记，不让半截 ** / ` 卡在屏幕上
function liveSafe(s) {
  return String(s ?? "").replace(/(\*\*\*|\*\*|\*|~~~|~~|___|__|_|`)$/u, "");
}

// 流式渲染节流：每 ~110ms 把累积的文本重排一次 markdown（而不是等 text_end 一次性渲染）
const liveDirty = new Set();
let liveTimer = 0, lastLivePaint = 0;
function paintLive(force = false) {
  if (!liveDirty.size) return;
  const now = performance.now();
  if (!force && now - lastLivePaint < 110) {
    if (!liveTimer) liveTimer = setTimeout(() => { liveTimer = 0; paintLive(true); }, 110);
    return;
  }
  lastLivePaint = now;
  for (const b of liveDirty) {
    if (b.kind === "text") b.el.innerHTML = md(liveSafe(b.text));
    else b.el.textContent = b.text;
  }
  liveDirty.clear();
}
function dropLive(b) {
  liveDirty.delete(b);
  if (!liveDirty.size && liveTimer) { clearTimeout(liveTimer); liveTimer = 0; }
}

/** Minimal, escaping-safe markdown subset. */
function md(src) {
  const lines = String(src ?? "").split("\n");
  const out = [];
  let inCode = false;
  let listType = null;
  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/(^|\W)\*([^*\n]+)\*/g, "$1<i>$2</i>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  for (let line of lines) {
    if (/^\s*```/.test(line)) {
      if (listType) { out.push(`</${listType}>`); listType = null; }
      out.push(inCode ? "</code></pre>" : "<pre><code>");
      inCode = !inCode;
      continue;
    }
    if (inCode) { out.push(esc(line) + "\n"); continue; }
    const l = line.trimEnd();
    if (!l.trim()) {
      if (listType) { out.push(`</${listType}>`); listType = null; }
      continue;
    }
    const head = l.match(/^(#{1,4})\s+(.*)$/);
    if (head) {
      if (listType) { out.push(`</${listType}>`); listType = null; }
      out.push(`<h${head[1].length}>${inline(head[2])}</h${head[1].length}>`);
      continue;
    }
    const ul = l.match(/^\s*[-*+]\s+(.*)$/);
    const ol = l.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      const want = ul ? "ul" : "ol";
      if (listType !== want) {
        if (listType) out.push(`</${listType}>`);
        out.push(`<${want}>`);
        listType = want;
      }
      out.push(`<li>${inline((ul || ol)[1])}</li>`);
      continue;
    }
    if (listType) { out.push(`</${listType}>`); listType = null; }
    out.push(`<p>${inline(l)}</p>`);
  }
  if (inCode) out.push("</code></pre>");
  if (listType) out.push(`</${listType}>`);
  return out.join("");
}

// 非安全上下文（局域网 http 访问）下 navigator.clipboard 不可用，退回 execCommand
async function copyText(t) {
  try {
    if (window.isSecureContext && navigator.clipboard?.writeText) { await navigator.clipboard.writeText(t); return true; }
  } catch {}
  try {
    const ta = h("textarea", { style: "position:fixed;top:0;left:-9999px;opacity:0" }, t);
    document.body.append(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function toast(msg, kind = "") {
  const host = $("#toastHost");
  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    el.classList.add("out");
    setTimeout(() => el.remove(), 200);
  };
  const el = h("div.toast" + (kind ? "." + kind : ""), { role: kind === "err" ? "alert" : "status", onclick: dismiss },
    h("span.t-ico", {}, kind === "err" ? "✕" : kind === "warn" ? "⚠" : "✓"),
    h("span.t-msg", {}, String(msg)),
    h("button.t-x", { title: "关闭", onclick: (e) => { e.stopPropagation(); dismiss(); } }, "×"),
  );
  while (host.children.length >= 5) host.firstElementChild.remove();
  host.append(el);
  setTimeout(dismiss, kind === "err" ? 15_000 : kind === "warn" ? 10_000 : 4_000);
  return dismiss;
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    body: opts.body !== undefined ? (typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body)) : undefined,
    headers: opts.body && typeof opts.body !== "string" ? { "Content-Type": "application/json" } : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `${res.status} ${res.statusText}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/* ---------------- modal ---------------- */
let modalResolve = null;
function openModal({ title, body, actions = [], width }) {
  const host = $("#modalHost");
  const modal = $("#modal");
  modal.innerHTML = "";
  if (width) modal.style.width = width;
  if (title) modal.append(h("h3", {}, title));
  modal.append(body);
  if (actions.length) {
    modal.append(h("div.modal-row", {}, actions.map((a) => h(`button.btn${a.primary ? ".primary" : ""}${a.danger ? ".danger" : ""}`, { onclick: () => a.onClick?.() }, a.label))));
  }
  host.classList.remove("hidden");
  const first = modal.querySelector("input,textarea,select,button");
  // 自动聚焦打个标记：目录下拉的 focus 处理器跳过这一次，弹窗打开时不立即弹子目录列表
  if (first) setTimeout(() => { first.__autoFocus = true; first.focus(); delete first.__autoFocus; }, 30);
  return new Promise((resolve) => (modalResolve = resolve));
}
function closeModal(value) {
  $("#modalHost").classList.add("hidden");
  const r = modalResolve;
  modalResolve = null;
  r?.(value);
}
$("#modalHost").addEventListener("click", (e) => { if (e.target.id === "modalHost") closeModal(null); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("#modalHost").classList.contains("hidden")) closeModal(null);
    else closeNav();
  }
});

function ask(title, { placeholder = "", value = "", multiline = false, suggest = false } = {}) {
  const body = multiline ? h("textarea", { rows: 8, id: "mIn", placeholder }, value) : h("input", { id: "mIn", placeholder, value });
  const shown = openModal({
    title,
    body: h("div", {}, body),
    actions: [
      { label: "取消", onClick: () => closeModal(null) },
      { label: "确定", primary: true, onClick: () => closeModal($("#mIn").value) },
    ],
  });
  // 路径类输入接上目录下拉（可以选子目录，不用手打全路径）
  if (suggest && !multiline) attachDirSuggest($("#mIn"));
  return shown;
}

/* ---------------- state ---------------- */
const S = {
  tab: "chat",
  current: null,        // { id, cwd, sessionFile, ... }
  conn: null,
  running: [],
  disk: [],
  groups: [],
  models: [],
  levels: [],
  commands: [],
  images: [],
  follow: true,           // 自动跟随最新消息；用户向上翻页时自动关掉
  tail: 80,               // 大会话先只渲染最近 N 条，更早的分块补
  older: [],              // 还没渲染的更早消息
  cwdPref: "",            // 用户刚在顶栏改过的工作目录（新建会话默认值）
  wsFilter: "",   // 只看某个工作区（含子目录）里的会话；空 = 全部
  hiddenWs: (() => {
    try { return JSON.parse(localStorage.getItem("piweb.hiddenWs") || "[]"); } catch { return []; }
  })(),           // 从顶栏筛选条里隐藏的配置工作区

  fsRoot: null,
  roots: null,
  selMode: false,
  sel: new Set(),     // 多选："f:<会话文件>" / "r:<进程 id>"
  fsCurrentFile: null,
  saveAction: null,
  activeWorkspace: null,
  // 会话历史来源：优先服务端读会话文件（快、不靠 pi），失败才退回 RPC get_messages
  hist: { source: null, file: null, older: 0, cursor: null, error: null },
  settingsKey: localStorage.getItem("piweb.settings") || "runtime",
  terms: new Map(),
};

/* ---------------- pi websocket connection ---------------- */
class PiConn {
  constructor(sessionId) {
    this.id = sessionId;
    this.ws = null;
    this.pending = new Map();
    this.seq = 0;
    this.n = 0;
    this.closed = false;
    this.retry = 0;
    this.queued = [];   // 连接没就绪时排队等发的命令
  }
  flushQueued() {
    const q = this.queued; this.queued = [];
    for (const it of q) { clearTimeout(it.timer); it.resolve(it.send()); }   // 注意要把 send() 的结果接回外层 promise
  }
  failQueued(msg) {
    const q = this.queued; this.queued = [];
    for (const it of q) { clearTimeout(it.timer); it.reject(new Error(msg)); }
  }
  connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    this.ws = new WebSocket(`${proto}://${location.host}/ws/pi/${this.id}?since=${this.seq}`);
    this.ws.onopen = () => { this.retry = 0; setstatus("idle"); };
    this.ws.onmessage = (e) => this.#handle(JSON.parse(e.data));
    this.ws.onclose = () => {
      setstatus("dead");
      this.failQueued("连接已关闭");
      if (this.closed) return;
      if (this.retry < 4) {
        this.retry++;
        setTimeout(() => { if (!this.closed && S.current?.id === this.id) { this.connect(); } }, 800 * this.retry);
      } else {
        toast("会话连接已断开", "err");
        api("/api/auth")
          .then((a) => {
            if (a.required && !a.authorized) showLogin(a);
          })
          .catch(() => {});
      }
    };
    this.ws.onerror = () => {};
  }
  cmd(command, timeoutMs = 60_000) {
    const send = () => {
      const id = `c${++this.n}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("命令超时")); }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        this.ws.send(JSON.stringify({ type: "cmd", id, command }));
      });
    };
    if (this.ws && this.ws.readyState === 1) return send();
    if (!this.ws || this.ws.readyState === 3) return Promise.reject(new Error("未连接"));
    // 正在连接：排队等就绪（接入会话时不用为了 ws 就绪死等几百毫秒）
    return new Promise((resolve, reject) => {
      const item = { resolve, reject, send };
      item.timer = setTimeout(() => {
        const i = this.queued.indexOf(item);
        if (i >= 0) this.queued.splice(i, 1);
        reject(new Error("连接超时"));
      }, 8000);
      this.queued.push(item);
    });
  }
  uiRespond(id, resp) { this.ws?.send(JSON.stringify({ type: "ui_response", id, ...resp })); }
  close() { this.closed = true; try { this.ws?.close(); } catch {} }
  async #handle(m) {
    switch (m.type) {
      case "hello":
        S.current = { ...S.current, ...m.session };
        paintSessionBar();
        for (const e of m.events || []) { this.seq = e.seq; if (e.event) onPiEvent(e.event); }
        // ring 只存最近几个事件：正在流式输出的那条消息用服务端重建的副本补上
        if (m.partial && !live) startLive(m.partial);
        if (m.uiState) applyUiState(m.uiState);
        (m.pendingDialogs || []).forEach(renderDialog);
        paintQueue((m.session && m.session.queue) || {});   // 刷新页面后把还在队里的内容重新列出来
        setstatus(S.current.streaming || S.current.busy || S.current.state?.isStreaming ? "run" : "idle");
        // hello 是服务端接入完成后才发的：命令排队到这里再发（比固定 sleep 250ms 快且不会抢跑）
        this.flushQueued();
        break;
      case "event":
        if (m.seq > this.seq) this.seq = m.seq;
        onPiEvent(m.event);
        break;
      case "queue":   // 服务端在 clear_queue 后乐观广播的队列快照
        paintQueue(m.queue || {});
        queueBadgeRefresh();
        break;
      case "state":
        applyState(m.state);
        if (m.state) { fillModelSelect(m.state.model); fillThinkingSelect(m.state.thinkingLevel); }
        paintSessionBar();
        break;
      case "cmd_result": {
        const p = this.pending.get(m.id);
        if (p) {
          this.pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.ok) p.resolve(m.data);
          else p.reject(new Error(m.error));
        }
        break;
      }
      case "extension_ui_request":
        renderDialog(m);
        break;
      case "pi_exit":
        toast(`pi 进程退出 (code ${m.code ?? m.signal})`, "warn");
        setstatus("dead");
        break;
      case "error":
        toast(m.message, "err");
        break;
      default:
        break;
    }
  }
}

/* ---------------- status ---------------- */
function setstatus(kind) {
  const d = $("#statusDot");
  d.className = "dot " + kind;
  paintRunState(kind);
}

/** get_state 的结果归一到 S.current（ws 推的 state 和主动调用都走这里） */
function applyState(state) {
  if (!S.current) return;
  S.current.state = state || S.current.state;
  const st = state || {};
  S.current.model = st.model ? `${st.model.provider}/${st.model.id}` : S.current.model || null;
  if (st.thinkingLevel !== undefined) S.current.thinkingLevel = st.thinkingLevel;
  if (st.sessionFile) S.current.sessionFile = st.sessionFile;
  if (st.sessionName !== undefined) S.current.sessionName = st.sessionName || null;
  if (st.sessionId) S.current.sessionId = st.sessionId;
}

/** “停止”只在真的在跑任务时可点；同时把运行状态写成一个显式标签 */
function paintRunState(kind) {
  const run = kind === "run" && !!S.conn;
  const abort = $("#abortBtn");
  if (abort) {
    abort.disabled = !run;
    abort.title = run ? "中止当前运行" : S.conn ? "当前没有进行中的任务" : "未打开会话";
  }
  const badge = $("#runState");
  if (badge) {
    const label = !S.conn ? "未打开会话" : kind === "dead" ? "连接已断开" : run ? "运行中" : kind === "idle" ? "空闲" : "未连接";
    badge.textContent = label;
    badge.className = "runstate " + (!S.conn ? "off" : kind === "dead" ? "dead" : run ? "run" : "idle");
  }
}

/* ---------------- session list ---------------- */
async function loadSessions() {
  const q = $("#sessionSearch").value.trim();
  const data = await api(`/api/sessions?q=${encodeURIComponent(q)}&limit=120${S.wsFilter ? `&ws=${encodeURIComponent(S.wsFilter)}` : ""}`);
  S.disk = data.sessions || [];
  S.running = data.running || [];
  S.groups = data.groups || [];
  const list = $("#sessionList");
  list.innerHTML = "";
  const runningFiles = new Set(S.running.map((r) => r.sessionFile));
  const cbx = (key) => h("span.cbx" + (S.sel.has(key) ? ".on" : ""), { title: "选中/取消", onclick: (e) => { e.stopPropagation(); toggleSel(key); } });
  if (S.running.length) {
    list.append(h("div.list-title", {}, `运行中的 pi 进程 (${S.running.length})`));
    for (const r of S.running) {
      const key = "r:" + r.id;
      list.append(
        h("div.item" + (S.current?.id === r.id ? ".active" : "") + (S.sel.has(key) ? ".selected" : ""), { "data-sel-key": key, onclick: () => (S.selMode ? toggleSel(key) : attachRunning(r)) },
        h("div.t", {}, ...(S.selMode ? [cbx(key)] : []), r.sessionName || r.label || ("会话 " + String(r.sessionId || r.id).slice(0, 8))),
          h("div.s", {}, r.cwd + (r.sessionFile ? "" : (r.ephemeral ? " · 临时会话（不写盘）" : " · 还没发过消息，尚未写盘"))),
          h("div.meta", {},
            h("span.run-badge" + (r.busy || r.streaming ? "" : ".idle"), {}, r.busy || r.streaming ? "● 任务进行中" : "○ 进程空闲"),
            (r.queue && (r.queue.steering.length + r.queue.followUp.length))
              ? h("span.q-badge", { title: `引导 ${r.queue.steering.length} 条、追加 ${r.queue.followUp.length} 条` }, `队列 ${r.queue.steering.length + r.queue.followUp.length}`)
              : null,
            r.liveWork
              ? h("span.sub-badge", {
                  title: `后台子代理还没结束，这个进程不会被空闲回收：${(r.liveWork.states || []).join(", ")}` +
                    (r.liveWork.pending ? `；另有 ${r.liveWork.pending} 条结果待送达` : ""),
                }, `后台子代理 ${r.liveWork.runs}${r.liveWork.pending ? ` · 待送达 ${r.liveWork.pending}` : ""}`)
              : null,
            h("span", {}, fmtAgo(r.startedAt)),
            h("span", {}, `${r.clientCount} 连接`),
            h("span", {}, r.model || ""),
          ),
          ...(S.selMode ? [] : [h("div.meta.actions", {},
            h("button.btn.sm.danger", { onclick: async (e) => {
              e.stopPropagation();
              const qn = (r.queue?.steering?.length || 0) + (r.queue?.followUp?.length || 0);
              if (!confirm(`关闭该 pi 进程？会话文件会保留。${qn ? `\n\n注意：还有 ${qn} 条引导/追加没执行，关掉进程会把它们丢弃。` : ""}`)) return;
              await api("/api/close", { method: "POST", body: { id: r.id } }).catch((err) => toast(err.message, "err"));
              if (S.current?.id === r.id) { S.conn?.close(); S.conn = null; S.current = null; clearTranscript(); paintSessionBar(); }
              loadSessions();
            } }, "关闭进程"),
          )]),
        ),
      );
    }
  }
  list.append(h("div.list-title", {}, `磁盘会话 (${S.disk.length})`));
  const runningByFile = new Map(S.running.map((r) => [r.sessionFile, r]));
  for (const s of S.disk) {
    const key = "f:" + s.file;
    const run = runningByFile.get(s.file);
    const item = h("div.item" + (run ? ".running" : "") + (S.sel.has(key) ? ".selected" : ""), { "data-sel-key": key, onclick: () => (S.selMode ? toggleSel(key) : openDiskSession(s)) },
      h("div.t", {}, ...(S.selMode ? [cbx(key)] : []), s.name || s.firstUserMessage || "未命名会话"),
      h("div.s", {}, s.lastPreview || s.cwd || ""),
      h("div.meta", {},
        run ? h("span.run-badge" + (run.busy || run.streaming ? "" : ".idle"), {}, run.busy || run.streaming ? "● 任务进行中" : "● 进程已打开") : null,
        h("span", {}, fmtTime(s.modified)),
        h("span", {}, `${s.messageCount} 条`),
        s.tokens.total ? h("span", {}, fmtNum(s.tokens.total) + " tk") : null,
        s.cost ? h("span", {}, "$" + s.cost.toFixed(3)) : null,
      ),
      ...(S.selMode ? [] : [h("div.meta.actions", {},
        h("button.btn.sm", { onclick: async (e) => { e.stopPropagation(); await openDiskSession(s); } }, "打开"),
        h("button.btn.sm", { onclick: (e) => { e.stopPropagation(); location.href = `/api/sessions/download?path=${encodeURIComponent(s.file)}`; } }, "下载"),
        h("button.btn.sm", { onclick: async (e) => {
          e.stopPropagation();
          const n = await ask("重命名会话", { value: s.name || "" });
          if (n === null) return;
          await api("/api/sessions/rename", { method: "POST", body: { path: s.file, name: n } }).catch((err) => toast(err.message, "err"));
          loadSessions();
        } }, "重命名"),
        h("button.btn.sm.danger", { onclick: async (e) => {
          e.stopPropagation();
          if (!confirm(`删除会话 ${s.name || basename(s.file)} ？此操作会删除会话文件。`)) return;
          await api(`/api/sessions?path=${encodeURIComponent(s.file)}`, { method: "DELETE" }).catch((err) => toast(err.message, "err"));
          toast("已删除会话");
          loadSessions();
        } }, "删除"),
      )]),
    );
    list.append(item);
  }
  if (!S.running.length && !S.disk.length) {
    list.append(
      h("div.list-empty", {}, S.wsFilter ? `这个目录下没有会话（${S.wsFilter}）` : "还没有会话，点上面「新建会话」开始"),
      S.wsFilter
        ? h("div.list-empty-act", {}, h("button.btn.sm", { onclick: () => { S.wsFilter = ""; loadSessions(); } }, "看全部工作区"))
        : null,
    );
  }
  renderBatchBar();
  renderWsChips();
  renderWorkspaceOptions();
}

/* ---------------- 会话多选 / 批量操作 ---------------- */
function toggleSelMode() {
  S.selMode = !S.selMode;
  if (!S.selMode) S.sel.clear();
  const btn = $("#selModeBtn");
  if (btn) {
    btn.classList.toggle("primary", S.selMode);
    btn.textContent = S.selMode ? "退出多选" : "多选";
  }
  loadSessions();
}

function toggleSel(key) {
  if (S.sel.has(key)) S.sel.delete(key);
  else S.sel.add(key);
  repaintSel();
}

function repaintSel() {
  for (const el of $$("#sessionList .item[data-sel-key]")) {
    const on = S.sel.has(el.dataset.selKey);
    el.classList.toggle("selected", on);
    el.querySelector(".cbx")?.classList.toggle("on", on);
  }
  renderBatchBar();
}

function visibleKeys() {
  return $$("#sessionList .item[data-sel-key]").map((el) => el.dataset.selKey);
}

function renderBatchBar() {
  const bar = $("#batchBar");
  if (!bar) return;
  if (!S.selMode) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = "";
  const keys = visibleKeys();
  const ids = [...S.sel].filter((k) => k.startsWith("r:")).map((k) => k.slice(2));
  const paths = [...S.sel].filter((k) => k.startsWith("f:")).map((k) => k.slice(2));
  const all = keys.length > 0 && keys.every((k) => S.sel.has(k));
  bar.append(
    ...[
      h("span.muted", {}, `已选 ${S.sel.size}`),
      h("button.btn.sm", { onclick: () => { if (all) keys.forEach((k) => S.sel.delete(k)); else keys.forEach((k) => S.sel.add(k)); repaintSel(); } }, all ? "取消全选" : "全选"),
      h("button.btn.sm", { onclick: () => { for (const k of keys) S.sel.has(k) ? S.sel.delete(k) : S.sel.add(k); repaintSel(); } }, "反选"),
      ids.length ? h("button.btn.sm", { title: "关闭选中会话的 pi 进程（会话文件保留）", onclick: () => batchClose(ids) }, `关闭进程 ${ids.length}`) : null,
      paths.length ? h("button.btn.sm.danger", { title: "删除选中的会话文件（不可恢复）", onclick: () => batchDelete(paths) }, `删除 ${paths.length}`) : null,
      S.sel.size ? h("button.btn.sm", { onclick: () => { S.sel.clear(); repaintSel(); } }, "清空选择") : null,
    ].filter(Boolean),
  );
}

async function batchClose(ids) {
  if (!confirm(`关闭 ${ids.length} 个 pi 进程？会话文件会保留。`)) return;
  const r = await api("/api/sessions/batch", { method: "POST", body: { action: "close", ids } }).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error, "err");
  for (const id of ids) if (S.current?.id === id) { S.conn?.close(); S.conn = null; S.current = null; clearTranscript(); paintSessionBar(); setstatus("dead"); }
  ids.forEach((id) => S.sel.delete("r:" + id));
  toast(`已关闭 ${r.done} 个进程${r.failed ? `，失败 ${r.failed} 个` : ""}`, r.failed ? "warn" : "");
  loadSessions();
}

async function batchDelete(paths) {
  const withProc = paths.filter((p) => S.running.some((r) => r.sessionFile === p)).length;
  if (!confirm(`删除 ${paths.length} 个会话文件？此操作不可恢复${withProc ? `（其中 ${withProc} 个会先关掉对应的 pi 进程）` : ""}`)) return;
  const r = await api("/api/sessions/batch", { method: "POST", body: { action: "delete", paths } }).catch((e) => ({ error: e.message }));
  if (r.error) return toast(r.error, "err");
  if (S.current?.sessionFile && paths.includes(S.current.sessionFile)) {
    S.conn?.close();
    S.conn = null;
    S.current = null;
    clearTranscript();
    paintSessionBar();
    setstatus("dead");
  }
  paths.forEach((p) => S.sel.delete("f:" + p));
  toast(`已删除 ${r.done} 个会话${r.failed ? `，失败 ${r.failed} 个：` + (r.results || []).filter((x) => !x.ok).map((x) => x.error).join("; ") : ""}`, r.failed ? "warn" : "");
  loadSessions();
}

function renderWsChips() {
  const box = $("#wsChips");
  if (!box) return;
  box.innerHTML = "";
  const dirs = chipDirs();
  const paths = dirs.map((d) => d.path);
  box.append(h("span.chip" + (S.wsFilter ? "" : ".active"), { title: "显示所有工作区的会话（这个选项不能删）", onclick: () => { S.wsFilter = ""; loadSessions(); } }, "全部"));
  for (const d of dirs) {
    const tips = {
      cur: "当前会话 / 当前目录（切目录后默认只看这里的会话）",
      dyn: "界面添加的工作区（可移除）",
      cfg: "来自 config.json / 启动参数（不能删，只能隐藏）",
      sess: "会话里出现过的目录",
    };
    box.append(
      h("span.chip" + (S.wsFilter === d.path ? ".active" : "") + (d.kind === "dyn" ? ".dyn" : ""), {
        title: `${d.path} · ${tips[d.kind] || ""}`,
        // 选中芯片 = “现在在这个工作区”：清掉旧的顶栏目录偏好，让新建会话默认落到芯片目录
        onclick: () => { S.wsFilter = d.path; S.cwdPref = ""; loadSessions(); },
      },
        wsLabel(d.path, paths),
        h("button.chip-x", {
          title: d.kind === "dyn" ? "移除这个工作区" : d.kind === "cfg" ? "从筛选条隐藏（配置里的工作区不能在这里删）" : "从筛选条隐藏这个目录",
          onclick: (e) => { e.stopPropagation(); dropChip(d); },
        }, "✕"),
      ),
    );
  }
  if (S.hiddenWs.length) {
    box.append(h("span.chip.dim", { title: "恢复被隐藏的筛选项", onclick: () => { S.hiddenWs = []; try { localStorage.removeItem("piweb.hiddenWs"); } catch {} renderWsChips(); loadSessions(); } }, `已隐藏 ${S.hiddenWs.length} · 恢复`));
  }
  box.append(h("span.chip.add", { title: "把任意目录加进工作区（写进 workspaces.json，重启后仍有效）", onclick: addWorkspacePrompt }, "+ 加工作区"));
}

// 筛选条上的「+ 加工作区」：输个目录就加，不用去改配置、也不用先碰壁
async function addWorkspacePrompt() {
  const p = await ask("添加工作区目录（支持 ~，可从下拉选子目录）", { placeholder: "/path/to/目录", value: S.current?.cwd || S.cwdPref || "", suggest: true });
  if (p === null || !String(p).trim()) return;
  if (await addWorkspaceFlow(String(p).trim(), "要加入工作区的目录")) {
    await refreshWorkspaces();
    renderWsChips();
    loadSessions().catch(() => {});
  }
}

// 芯片行 = 全部 + 当前会话所在目录 + 当前工作目录 + 每个工作区 + 其它会话所在的目录
// （注意：会话目录就算在某个工作区里面也要有自己的芯片，否则“当前会话在 ~/pi-web，却只有 ~ 一个标签”）
function chipDirs() {
  const hidden = new Set(S.hiddenWs);
  const wsList = S.roots?.workspaces || [];
  const mine = [S.current?.cwd, S.cwdPref, S.fsRoot].filter(Boolean);
  const kindOf = (p) => {
    const w = wsList.find((x) => x.path === p);
    if (w) return w.dynamic ? "dyn" : "cfg";
    return mine.includes(p) ? "cur" : "sess";
  };
  const dirs = [];
  const push = (p, kind) => {
    if (p && !hidden.has(p) && !dirs.some((d) => d.path === p)) dirs.push({ path: p, kind });
  };
  for (const p of mine) push(p, kindOf(p));
  for (const w of wsList) push(w.path, w.dynamic ? "dyn" : "cfg");
  const seen = new Map();
  for (const s of [...S.running, ...S.disk]) {
    if (!s.cwd || dirs.some((d) => d.path === s.cwd)) continue;
    if (!seen.has(s.cwd)) seen.set(s.cwd, s.modified || 0);
  }
  for (const [p] of [...seen].sort((a, b) => b[1] - a[1]).slice(0, 6)) push(p, kindOf(p));
  return dirs;
}

// 标签用 ~ 代替家目录，芯片短且不会歧义（<home> → ~，<home>/pi-web → ~/pi-web）
function shortPath(p) {
  const home = S.roots?.home || "";
  if (!p) return "";
  if (home && p === home) return "~";
  if (home && p.startsWith(home + "/")) return "~" + p.slice(home.length);
  return basename(p) || p;
}

// 同名时（比如 ~/a/test 与 /tmp/b/test）退到完整路径，不让人猜
function wsLabel(p, all) {
  const base = shortPath(p);
  return all.filter((x) => shortPath(x) === base).length <= 1 ? base : p;
}

async function dropChip(d) {
  if (d.kind === "dyn") {
    if (!confirm(`移除工作区 ${d.path}？\n（界面添加的工作区；移除后这个目录不能再访问，会话记录不会删）`)) return;
    try {
      await api("/api/fs/workspace/remove", { method: "POST", body: { path: d.path } });
      if (S.wsFilter === d.path) S.wsFilter = "";
      await refreshWorkspaces();
      // 当前目录在被移除的工作区里 → 退到还能用的工作区，不然文件/终端会一路 403
      const cur = S.cwdPref || S.fsRoot;
      if (cur && inWs(cur, d.path)) {
        const roots = (S.roots?.workspaces || []).map((w) => w.path);
        const home = roots.filter((p) => inWs(cur, p)).sort((a, b) => b.length - a.length)[0] || roots[0] || "";
        if (home) setCurrentDir(home);
      }
      renderWsChips();
      loadSessions();
      toast(`已移除工作区 ${d.path}`);
    } catch (e) { toast(`移除失败: ${e.message}`, "err"); }
    return;
  }
  const why = d.kind === "cfg" ? "它来自 config.json / 启动参数，不能在这里删除。\n\n先从筛选条里隐藏？（设置 → 运行时 仍能看到，也可以恢复）" : `从筛选条里隐藏 ${d.path}？（只是不显示这个筛选项，会话和工作区都不动）`;
  if (!confirm(why)) return;
  S.hiddenWs = [...new Set([...S.hiddenWs, d.path])];
  if (S.wsFilter === d.path) S.wsFilter = "";
  try { localStorage.setItem("piweb.hiddenWs", JSON.stringify(S.hiddenWs)) } catch {}
  renderWsChips();
  loadSessions();
}

async function attachRunning(r) {
  S.current = r;
  S.cwdPref = "";
  paintSessionBar();
  connectWs(r.id);
  paintLoading("正在接入会话…");
  await afterAttach();
}

async function attachLaunched(session, created = false) {
  S.current = session;
  S.cwdPref = "";
  paintSessionBar();
  connectWs(session.id);
  await afterAttach();
  const label = session.sessionName || session.label || ("会话 " + String(session.sessionId || session.id).slice(0, 8));
  if (created) toast(`已创建会话 ${label} · ${session.cwd}`);
  // 搜索 / 工作区筛选会把刚建的会话过滤掉，造成“好像没创建”的错觉
  const q = ($("#sessionSearch")?.value || "").trim().toLowerCase();
  if ((S.wsFilter && !inWs(session.cwd, S.wsFilter)) || (q && !`${session.sessionName || ""} ${session.sessionFile || ""}`.toLowerCase().includes(q))) {
    S.wsFilter = "";
    if ($("#sessionSearch")) $("#sessionSearch").value = "";
  }
  loadSessions();
}

async function openDiskSession(s) {
  // 大会话载入要上秒（读文件 + 序列化 + 渲染），先给标题和提示，别一直显示“未打开会话”
  $("#sessionTitle").textContent = s.name || s.firstUserMessage || "会话";
  $("#sessionMeta").textContent = [s.cwd, s.messageCount ? `正在载入 ${s.messageCount} 条历史` : "正在打开…"].join(" · ");
  $("#topSession").textContent = s.name || "正在打开会话…";
  clearTranscript();
  paintLoading(`正在打开会话${s.messageCount ? ` · 共 ${s.messageCount} 条` : ""}…`);
  try {
    const data = await api("/api/launch", { method: "POST", body: { sessionPath: s.file } });
    await attachLaunched(data.session, !data.reused);
    if (data.reused) toast("该会话已有 pi 进程在跑，已直接接入");
  } catch (e) {
    clearLoading();
    clearTranscript();
    toast(`打开会话失败: ${e.message}`, "err");
  }
}

/* ---------------- 目录：筛列表 / 在其他目录新建会话 / 顺手加工作区 ----------------
   左栏列表默认只看当前目录的会话；想碰别的目录的会话，以前只能改顶栏工作目录
   （那会把当前会话脱离）。这里给一个不动当前会话的入口。 */
async function dirFlow() {
  let cwds = [];
  try {
    cwds = (await api("/api/sessions/cwds?limit=2000")).cwds || [];
  } catch (e) {
    toast(`目录列表没加载出来：${e.message}`, "err");
  }
  const here = S.wsFilter || S.current?.cwd || S.cwdPref || "";
  const input = h("input", {
    placeholder: here ? `当前 ${here}；输个目录名筛一下，或直接输路径（支持 ~）` : "输入目录（支持 ~）",
    spellcheck: "false", autocomplete: "off", class: "df-input",
  });
  const listEl = h("div.df-list");
  const hint = h("div.df-hint", {});
  const filterBtn = h("button.btn.sm.primary", {}, "只看这个目录的会话");
  const newBtn = h("button.btn.sm", {}, "在这个目录新建会话");
  const clearBtn = h("button.btn.sm", { onclick: () => { S.wsFilter = ""; loadSessions(); closeModal(null); } }, "清除筛选（看全部）");
  const body = h("div.df", {},
    input,
    h("div.df-row", {}, filterBtn, newBtn, S.wsFilter ? clearBtn : null),
    hint,
    listEl,
  );

  const norm = (p) => String(p || "").trim().replace(/\/+$/, "") || "/";
  const target = () => String(input.value || "").trim() || here;
  function paintHint() {
    const dir = norm(target());
    hint.innerHTML = "";
    if (!dir || dir === "/") { hint.textContent = "空 = 不限定目录"; return; }
    const inside = (S.roots?.workspaces || []).some((w) => inWs(dir, w.path));
    const hit = cwds.find((c) => norm(c.cwd) === dir);
    hint.append(
      h("span", {}, hit ? `${dir} 里有 ${hit.count} 个会话` : `${dir} 里没记录过会话`),
      inside ? h("span.df-ok", {}, "已在工作区内") : h("span.df-warn", {}, "不在工作区内：新建会话或打开文件时会询问加入"),
    );
  }

  function paintList() {
    const q = norm(input.value).toLowerCase();
    listEl.innerHTML = "";
    const rows = q && q !== "/" ? cwds.filter((c) => c.cwd.toLowerCase().includes(q)) : cwds;
    if (!rows.length) {
      listEl.append(h("div.empty", {}, cwds.length ? "没匹配到目录" : "会话里还没出现过其他目录；上面的输入框可以直接输路径"));
      return;
    }
    for (const c of rows.slice(0, 60)) {
      const on = norm(S.wsFilter) === norm(c.cwd);
      listEl.append(h("div.df-item" + (on ? ".on" : ""), { onclick: async () => { input.value = c.cwd; if (await applyFilter()) closeModal(null); } },
        h("span.df-name", {}, c.cwd.split("/").filter(Boolean).pop() || c.cwd),
        h("span.df-cnt", {}, `${c.count} 个会话`),
        c.latest ? h("span.df-when", {}, fmtTime(c.latest)) : null,
        on ? h("span.df-tag", {}, "正在看") : null,
        h("span.df-full", {}, c.cwd),
      ));
    }
  }

  async function applyFilter() {
    const raw = target();
    if (!raw) { S.wsFilter = ""; renderWsChips(); await loadSessions(); closeModal(null); return true; }
    const dir = await canEnterDir(raw);      // 不在工作区 / 不存在：问用户加工作区或建目录
    if (!dir) return false;
    S.wsFilter = dir;
    S.hiddenWs = (S.hiddenWs || []).filter((p) => p !== dir);
    try { localStorage.setItem("piweb.hiddenWs", JSON.stringify(S.hiddenWs)); } catch {}
    renderWsChips();
    await loadSessions();
    toast(`列表只看 ${dir} 里的会话（点筛选条上的「全部」看其它）`);
    return true;
  }

  filterBtn.onclick = async () => { if (await applyFilter()) closeModal(null); };
  newBtn.onclick = async () => {
    const dir = await canEnterDir(target());
    if (!dir) return;
    S.cwdPref = dir;
    closeModal(null);
    newSessionDialog();
  };
  input.addEventListener("input", () => { paintHint(); paintList(); });
  input.addEventListener("change", () => { paintHint(); paintList(); });
  paintHint();
  paintList();
  const shown = openModal({ title: "选目录 · 筛会话列表 / 新建会话", body, width: "620px", actions: [{ label: "关闭", onClick: () => closeModal(null) }] });
  attachDirSuggest(input);   // 进了 DOM 再接下拉（否则找不到父节点）
  await shown;
}

/* ---------------- 换会话：工作目录不变，只换会话 ----------------
   从列表打开会话会跳到它记录的工作目录；想“就在当前目录接着干、换个会话”只能
   先手动关进程。这里做反向操作：默认只列同目录的会话（跨目录的也能选，
   打开时强制用当前目录），并在执行前说清楚要关哪个进程。 */
async function switchSessionFlow() {
  const here = S.current?.cwd || "";
  if (!here) return toast("先打开一个会话，再换会话", "err");
  const oldId = S.current.id;
  const oldName = S.current.sessionName || S.current.label || ("会话 " + String(S.current.sessionId || S.current.id || "").slice(0, 8));
  const oldRunning = (S.running || []).find((r) => r.id === oldId) || null;
  const oldBusy = !!(oldRunning && (oldRunning.busy || oldRunning.streaming));
  await loadSessions().catch(() => {});

  let onlyHere = true;
  let closeOld = !oldBusy;
  let armed = null; // 待二次确认的目标会话文件
  let timer = null;

  const search = h("input", { placeholder: "搜会话标题 / 摘要 / 路径", oninput: () => { clearTimeout(timer); timer = setTimeout(render, 250); } });
  const scopeBox = h("input", { type: "checkbox", checked: true, onchange: (e) => { onlyHere = e.target.checked; render(); } });
  const closeBox = h("input", { type: "checkbox", checked: closeOld, onchange: (e) => { closeOld = e.target.checked; paintFoot(); } });
  const listEl = h("div.sw-list");
  const foot = h("div.sw-foot");
  const body = h("div.sw", {},
    h("div.sw-head", {}, search, h("label.sw-ck", {}, scopeBox, "只看当前目录")),
    listEl,
    foot,
  );

  function labelOf(s) {
    return s.name || s.firstUserMessage || "未命名会话";
  }

  function paintFoot() {
    foot.innerHTML = "";
    if (!oldRunning) {
      foot.append(h("span.sw-note", {}, "当前会话没有在跑的 pi 进程，只需打开目标会话"));
      return;
    }
    closeBox.disabled = false;
    foot.append(
      h("label.sw-ck", {}, closeBox, `先关掉当前会话「${oldName}」的 pi 进程`),
      oldBusy ? h("span.sw-warn", {}, "该会话正在跑任务，关掉会打断当前回合") : null,
    );
  }

  function pick(s) {
    if (s.file === S.current?.sessionFile) return toast("这已经是当前会话", "err");
    if (armed !== s.file) {
      armed = s.file;
      paintRows();
      return;
    }
    closeModal({ file: s.file });
  }

  let rows = [];
  function paintRows() {
    listEl.innerHTML = "";
    if (!rows.length) {
      listEl.append(h("div.empty", {}, onlyHere ? `当前目录下没找到别的会话（取消“只看当前目录”可看全部）` : "没找到匹配的会话"));
      return;
    }
    for (const s of rows) {
      const cur = s.file === S.current?.sessionFile;
      const sameDir = s.cwd === here;
      const run = (S.running || []).find((r) => r.sessionFile === s.file);
      const item = h("div.sw-item" + (cur ? ".cur" : "") + (armed === s.file ? ".armed" : ""), { onclick: () => pick(s) },
        h("div.sw-t", {}, labelOf(s)),
        h("div.sw-m", {},
          cur ? h("span.sw-tag.cur", {}, "当前") : null,
          run ? h("span.sw-tag", {}, run.busy || run.streaming ? "进程在跑·忙" : "进程已开") : null,
          !sameDir ? h("span.sw-tag.dir", {}, "其他目录") : null,
          h("span", {}, fmtTime(s.modified)),
          h("span", {}, `${s.messageCount} 条`),
          h("span.sw-cwd", {}, s.cwd || ""),
        ),
        armed === s.file
          ? h("div.sw-confirm", {},
              h("span", {},
                run
                  ? `它已有 pi 进程在 ${run.cwd || "?"} 跑着，切过去就用那个目录（换会话不会改它的目录）`
                  : (closeOld && oldRunning ? `将先关掉「${oldName}」的进程，再在 ${here} 打开`
                    : `将在 ${here} 打开`)
                  + (!run && !sameDir ? `（这个会话原本在 ${s.cwd || "?"}）` : "")),
              h("button.btn.sm.primary", { onclick: (e) => { e.stopPropagation(); closeModal({ file: s.file }); } }, "确认换过去"),
              h("button.btn.sm", { onclick: (e) => { e.stopPropagation(); armed = null; paintRows(); } }, "算了"),
            )
          : null,
      );
      listEl.append(item);
    }
  }

  async function render() {
    const q = (search.value || "").trim();
    try {
      const data = await api(`/api/sessions?q=${encodeURIComponent(q)}&limit=300`);
      rows = (data.sessions || []).filter((s) => s.file !== S.current?.sessionFile);
      if (onlyHere) rows = rows.filter((s) => s.cwd === here);
      // 同目录优先、再按改动时间，让“接着干的会话”排在前面
      rows.sort((a, b) => (Number(b.cwd === here) - Number(a.cwd === here)) || (new Date(b.modified) - new Date(a.modified)));
      rows = rows.slice(0, 120);
    } catch (e) {
      rows = [];
      listEl.innerHTML = "";
      listEl.append(h("div.empty", {}, "会话列表没加载出来：" + (e.message || e)));
      return;
    }
    paintRows();
  }

  paintFoot();
  render();
  const res = await openModal({ title: `换会话 · 工作目录保持 ${here}`, body, width: "640px", actions: [{ label: "取消", onClick: () => closeModal(null) }] });
  if (!res?.file) return;
  const target = rows.find((s) => s.file === res.file) || { file: res.file };
  if (closeOld && oldRunning) {
    await api("/api/close", { method: "POST", body: { id: oldId } }).catch((e) => toast("关掉原进程失败：" + e.message, "err"));
  }
  try {
    let data = null;
    try {
      data = await api("/api/launch", { method: "POST", body: { sessionPath: target.file, cwd: here } });
    } catch (e) {
      // 当前目录不在工作区内（工作区只管文件/终端/启动这里）：问一句就重试
      if (isOutsideError(e) && here && await addWorkspaceFlow(here, "当前目录不在工作区内")) {
        data = await api("/api/launch", { method: "POST", body: { sessionPath: target.file, cwd: here } });
      } else throw e;
    }
    closeNav();   // 换过去就直接看会话，收齐左侧列表（手机抽屉）
    await attachLaunched(data.session, !data.reused);
    toast(`已换到 ${data.session.sessionName || data.session.label || "会话"} · 目录 ${here}` +
      (closeOld && oldRunning ? "（原进程已关）" : "（原进程保留，列表可再打开）"));
  } catch (e) {
    toast(`打开会话失败: ${e.message}`, "err");
  }
}

/* ---------------- 工作区（可输入路径 + 下拉建议） ---------------- */
function workspaceCandidates() {
  const out = [];
  const push = (value, label) => {
    const v = String(value || "").trim();
    if (v && !out.some((o) => o.value === v)) out.push({ value: v, label });
  };
  for (const w of S.roots?.workspaces || []) push(w.path, w.dynamic ? "工作区（界面添加）" : w.exists ? "工作区" : "工作区（不存在）");
  push(S.current?.cwd, "当前会话目录");
  for (const r of S.running || []) push(r.cwd, "运行中会话");
  for (const s of S.disk || []) push(s.cwd, "历史会话");
  return out.slice(0, 80);
}

function renderWorkspaceOptions() {
  const dl = $("#wsOptions");
  if (!dl) return;
  dl.innerHTML = "";
  for (const o of workspaceCandidates()) dl.append(h("option", { value: o.value, label: o.label }, `${o.value} — ${o.label}`));
}

/* ---------------- 路径输入框的目录下拉 ----------------
   原生 datalist 只会重复已知工作区，输入 /root/ 再点箭头什么也不给。
   这里换成自己的下拉：输入什么路径就列那个目录下的子目录（末段当前缀），
   点箭头/方向键都能开，选中就是那个目录。 */
const DS = { box: null, input: null, items: [], idx: -1, timer: 0, seq: 0 };

function dsEnsure() {
  if (DS.box) return DS.box;
  DS.box = h("div.dirsuggest.hidden");
  document.body.append(DS.box);
  const reposition = () => { if (DS.input && !DS.box.classList.contains("hidden")) dsPosition(); };
  window.addEventListener("resize", reposition);
  document.addEventListener("scroll", reposition, true);
  document.addEventListener("click", (e) => {
    if (!DS.box || DS.box.classList.contains("hidden")) return;
    if (DS.box.contains(e.target) || DS.input === e.target) return;
    if (e.target.closest(".path-caret")) return;
    dsClose();
  }, true);
  return DS.box;
}

function dsPosition() {
  if (!DS.input || !DS.box) return;
  const r = DS.input.getBoundingClientRect();
  // iOS 键盘弹出后页面会被滚动、visualViewport 才是真正可见的视口：水平居中与高度预算都按它算；
  // top 用输入框实时 rect（fixed 与 rect 同在 layout viewport 坐标系，天然对齐，见 dsTrack 每帧重算）
  const vv = window.visualViewport || null;
  const vwW = vv?.width || window.innerWidth;
  const vwH = vv?.height || window.innerHeight;
  const offX = vv?.offsetLeft || 0;
  const offY = vv?.offsetTop || 0;
  const w = Math.min(560, Math.max(280, vwW - 32));
  DS.box.style.width = `${w}px`;
  DS.box.style.left = `${Math.round(offX + (vwW - w) / 2)}px`;
  DS.box.style.top = `${r.bottom + 6}px`;   // 贴编辑框正下方，不盖住它
  DS.box.style.maxHeight = `${Math.max(140, vwH - (r.bottom - offY) - 16)}px`;
}

// 打开期间每帧重算位置：iOS 键盘弹出/页面滚动/布局变化后输入框会移动，
// 只定位一次就会出现“列表盖住编辑框”“位置偏掉”这类问题
let dsTrackRaf = 0;
const dsRaf = (cb) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : setTimeout(cb, 16));   // jsdom 默认没有 rAF
function dsTrack() {
  if (!DS.box || DS.box.classList.contains("hidden") || DS.box.classList.contains("inline")) { dsTrackRaf = 0; return; }
  dsPosition();
  dsTrackRaf = dsRaf(dsTrack);
}
function dsStartTrack() { if (!dsTrackRaf) dsTrackRaf = dsRaf(dsTrack); }

function dsClose() {
  if (!DS.box) return;
  DS.box.classList.add("hidden");
  DS.box.innerHTML = "";
  DS.items = [];
  DS.idx = -1;
  DS.input = null;
}

function dsRow(input, item, note = "") {
  return h("div.ds-item", {
    onmousedown: (e) => e.preventDefault(),                 // 不让输入框先失焦（blur 会关掉下拉）
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); dsPick(input, item); },
  },
    h("span.ds-name", {}, item.name || basename(item.path)),
    h("span.ds-path", {}, item.path),
    note ? h("span.ds-badge", {}, note) : null,
  );
}

async function dsShow(input, opts = {}) {
  DS.input = input;
  const box = dsEnsure();
  const seq = ++DS.seq;
  const raw = String(input.value || "").trim();
  let d = null, err = null;
  try {
    d = await api(`/api/fs/dirs?path=${encodeURIComponent(raw)}&limit=400`);
  } catch (e) {
    err = e;
  }
  if (DS.seq !== seq || DS.input !== input) return;   // 输入框已换 / 已有更新的请求
  box.innerHTML = "";
  DS.items = [];
  DS.idx = -1;
  if (err) {
    const alt = workspaceCandidates();
    box.append(h("div.ds-note", {}, `${err.message || err}${alt.length ? "；先给几个已知目录：" : ""}`));
    for (const o of alt.slice(0, 20)) { const it = { path: o.value, name: basename(o.value) }; DS.items.push(it); box.append(dsRow(input, it, o.label)); }
  } else {
    const ws = (d.workspaces || []).filter((w) => !raw || inWs(w.path, d.path) || inWs(d.path, w.path));
    if (!d.entries.length && ws.length) {
      box.append(h("div.ds-head", {}, "工作区"));
      for (const w of ws) { DS.items.push({ path: w.path, name: basename(w.path) }); box.append(dsRow(input, { path: w.path, name: basename(w.path) }, "工作区")); }
    } else {
      if (ws.length) {
        box.append(h("div.ds-head", {}, "工作区"));
        for (const w of ws.slice(0, 6)) { DS.items.push({ path: w.path, name: basename(w.path) }); box.append(dsRow(input, { path: w.path, name: basename(w.path) }, "工作区")); }
      }
      if (d.parent && d.parent !== d.path) { const up = { path: d.parent, name: ".." }; DS.items.push(up); box.append(dsRow(input, up, "上一级")); }
      box.append(h("div.ds-head", {}, `${d.path} · ${d.entries.length} 个目录${d.truncated ? "（已截断，输入更长的前缀缩小范围）" : ""}`));
      for (const e of d.entries) { DS.items.push(e); box.append(dsRow(input, e)); }
    }
  }
  box.classList.remove("hidden");
  const inModal = !!input.closest(".modal");
  const wrap = input.closest(".path-suggest-wrap");
  box.classList.toggle("inline", inModal);
  if (inModal && wrap) {
    // 弹窗里走文档流：列表插在输入框正后方，跟着弹窗一起滚——物理上不可能盖住编辑框，
    // 也完全绕开 iOS 键盘那套 fixed/visualViewport 坐标对不上的问题；满宽=视觉上水平居中
    wrap.parentNode.insertBefore(box, wrap.nextSibling);
    box.style.width = ""; box.style.left = ""; box.style.top = ""; box.style.maxHeight = "";
  } else {
    if (box.parentNode !== document.body) document.body.append(box);
    dsPosition();
    dsStartTrack();
  }
  if (opts.selectFirst) dsMove(1);   // ↓ / 点箭头 开开下拉：先高亮第一项，接着按 Enter 就能选
}

function dsMove(delta) {
  if (!DS.items.length) return;
  DS.idx = Math.max(0, Math.min(DS.items.length - 1, DS.idx + delta));
  DS.box.querySelectorAll(".ds-item").forEach((el, i) => el.classList.toggle("on", i === DS.idx));
  DS.box.querySelectorAll(".ds-item")[DS.idx]?.scrollIntoView?.({ block: "nearest" });
}

function dsPick(input, item) {
  input.value = item.path;
  dsClose();
  if (input.dataset.dsNoApply !== "1") input.dispatchEvent(new Event("change", { bubbles: true }));
}

function dsKeys(e, input) {
  const open = !!DS.box && !DS.box.classList.contains("hidden") && DS.input === input;
  if (e.key === "ArrowDown" && !open && input.dataset.dsArrowOpen === "1") {
    e.preventDefault(); e.stopImmediatePropagation();
    dsShow(input, { selectFirst: true });
    return;
  }
  if (!open) return;
  if (e.key === "ArrowUp") { e.preventDefault(); e.stopImmediatePropagation(); dsMove(-1); }
  else if (e.key === "ArrowDown") { e.preventDefault(); e.stopImmediatePropagation(); dsMove(1); }
  else if (e.key === "Enter" && DS.idx >= 0) { e.preventDefault(); e.stopImmediatePropagation(); dsPick(input, DS.items[DS.idx]); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); dsClose(); }
}

function attachDirSuggest(input, { apply = true } = {}) {
  if (!input || input.__dsAttached) return null;
  if (!input.parentNode) return null;   // 还没入 DOM（弹窗里的输入框要在 openModal 后再接）
  input.__dsAttached = true;
  input.removeAttribute("list");        // 原生 datalist 换成自绘下拉
  input.dataset.dsNoApply = apply ? "0" : "1";
  input.dataset.dsArrowOpen = "1";
  input.title = `${input.title || ""} · 点右侧 ▾ 或按 ↓ 列出这个目录下的子目录`.trim();
  const wrap = h("div.path-suggest-wrap");
  if (input.classList.contains("grow")) wrap.classList.add("path-grow");   // 不用 .grow：窄屏下 .grow 会被 CSS 隐藏
  if (input.style && input.style.width === "100%") wrap.style.width = "100%";
  input.parentNode.insertBefore(wrap, input);
  wrap.append(input);
  const caret = h("button.path-caret", { type: "button", title: "列出这个目录下的子目录" }, "▾");
  caret.addEventListener("mousedown", (e) => e.preventDefault());
  caret.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (DS.input === input && DS.box && !DS.box.classList.contains("hidden")) { dsClose(); return; }
    // 不 input.focus()：点 ▾ 只出列表，不出现编辑光标
    dsShow(input, { selectFirst: true });
  });
  wrap.append(caret);
  // 弹窗打开时的自动聚焦不弹列表（不然一进弹窗就糊一层下拉）；点输入框或打字才列
  input.addEventListener("focus", () => { if (input.__autoFocus) return; dsShow(input); });
  input.addEventListener("click", () => dsShow(input));
  input.addEventListener("input", () => { clearTimeout(DS.timer); DS.timer = setTimeout(() => dsShow(input), 200); });
  input.addEventListener("blur", () => setTimeout(() => { if (DS.input === input) dsClose(); }, 200));
  input.addEventListener("keydown", (e) => dsKeys(e, input));
  return wrap;
}

/** 顶栏、文件面板、终端、新建会话弹窗里的路径框都接上目录下拉 */
function wirePathInputs() {
  attachDirSuggest($("#topCwd"));
  attachDirSuggest($("#fsRoot"));
  attachDirSuggest($("#termCwd"), { apply: false });
}

const isOutsideError = (e) => (e?.code || e?.data?.code) === "outside_workspace";
// 某个 cwd 是否属于某个工作区（含子目录）
const inWs = (cwd, ws) => !!ws && (cwd === ws || String(cwd || "").startsWith(ws.replace(/\/+$/, "") + "/"));
// 目录不存在：新版服务端会带 code: "missing_dir"；兼容旧响应体（404 + “不存在:”）
const isMissingDirError = (e) =>
  (e?.code || e?.data?.code) === "missing_dir" || (e?.status === 404 && /不存在/.test(e?.message || ""));

/** 粗略判断某个已记住的路径是否仍在已知工作区内（仅用于选默认值，不用于鉴权） */
const inKnownRoot = (p) =>
  (S.roots?.workspaces || []).some((w) => {
    const root = String(w.path).replace(/\/+$/, "") || "/";
    const q = String(p || "").replace(/\/+$/, "");
    return !!q && (q === root || q.startsWith(root + "/"));
  });

async function refreshWorkspaces() {
  S.roots = (await api("/api/fs/roots").catch(() => S.roots)) || S.roots;
  settingsData = null;
  renderWorkspaceOptions();
  renderWsChips();
}

/** Ask before whitelisting a typed path, then add it through the API. Returns true when added. */
async function addWorkspaceFlow(p, hint = "该目录不在允许的工作区内") {
  const dir = String(p || "").trim();
  if (!dir) return false;
  const store = S.roots?.workspaceStore || "data/workspaces.json";
  if (!confirm(`${hint}：\n\n${dir}\n\n要把它加入工作区吗？\n（写入 ${store}，重启后仍有效；文件与终端面板也会放开该目录）`)) return false;
  try {
    const r = await api("/api/fs/workspace/add", { method: "POST", body: { path: dir } });
    await refreshWorkspaces();
    toast(r.note ? `${r.note}（${r.path}）` : `已添加工作区 ${r.path}`);
    return true;
  } catch (e) {
    const code = e?.data?.code;
    toast(code === "missing_dir" ? `目录不存在，无法添加为工作区: ${e.data.path}` : code === "not_a_dir" ? `不是目录，无法添加为工作区: ${e.data.path}` : e.message, "err");
    return false;
  }
}

/** 输入的目录不存在时：询问并创建，然后重试 */
async function mkdirFlow(p, hint = "这个目录不存在") {
  const dir = String(p || "").trim();
  if (!dir) return false;
  if (!confirm(`${hint}：\n\n${dir}\n\n要现在创建吗？`)) return false;
  const doMkdir = async () => {
    await api("/api/fs/mkdir", { method: "POST", body: { path: dir } });
    toast(`已创建目录 ${dir}`);
    return true;
  };
  try {
    return await doMkdir();
  } catch (e) {
    if (isOutsideError(e) && (await addWorkspaceFlow(e.data?.path || dir, "该目录不在工作区内"))) {
      try { return await doMkdir(); } catch (e2) { toast(e2.message, "err"); }
      return false;
    }
    toast(e.message, "err");
    return false;
  }
}

/* 统一的启动入口：不在工作区 / 目录不存在时走确认流程并重试 */
async function launchSession(b) {
  let retried = 0;
  for (;;) {
    try {
      return await api("/api/launch", { method: "POST", body: b });
    } catch (e) {
      const code = e?.data?.code;
      const dir = e?.data?.path || b.cwd;
      if (retried < 2 && code === "outside_workspace" && (await addWorkspaceFlow(dir, "该目录不在工作区内"))) { retried++; continue; }
      if (retried < 2 && code === "missing_dir" && (await mkdirFlow(dir, "这个目录不存在"))) { retried++; continue; }
      throw e;
    }
  }
}

async function newSessionDialog() {
  const initialCwd = S.cwdPref || S.wsFilter || S.current?.cwd || S.fsRoot || (S.roots?.workspaces?.[0]?.path ?? "");
  const errLine = h("div.error.hidden", {}, "");
  const form = h("div.form", {},
    h("label", {}, "工作目录"),
    h("div", {},
      h("input", { id: "nsCwd", class: "path-input", list: "wsOptions", value: initialCwd, placeholder: "可直接输入目录（支持 ~）", spellcheck: "false", autocomplete: "off", style: "width:100%" }),
      h("div.muted", { style: "font-size:12px" }, "可自由输入；不在工作区内会询问加工作区，目录不存在会询问创建"),
    ),
    h("label", {}, "会话名称"), h("input", { id: "nsName", placeholder: "可选" }),
    h("label", {}, "模型"), h("select", { id: "nsModel" }, h("option", { value: "" }, "默认")),
    h("label", {}, "思考强度"), h("select", { id: "nsThink" }, ["", "off", "minimal", "low", "medium", "high", "xhigh", "max"].map((v) => h("option", { value: v }, v || "默认"))),
    h("label", {}, "附加 pi 参数"), h("input", { id: "nsArgs", placeholder: "如 -e ./ext.ts --tools read,bash" }),
    h("label", {}, "持久化"), h("label.full", {}, h("label", {}, h("input", { type: "checkbox", id: "nsEph" }), " 临时会话（--no-session，不写盘）")),
  );
  // 填充模型列表（不阻塞对话框）
  api("/api/pi/models")
    .then((m) => form.querySelector("#nsModel")?.append(...(m.models || []).map((mm) => h("option", { value: `${mm.provider}/${mm.id}` }, `${mm.provider}/${mm.id}`))))
    .catch(() => {});

  let goBtn = null;
  const showErr = (msg) => { errLine.classList.remove("hidden"); errLine.textContent = msg; };
  const launch = async () => {
    const b = {
      cwd: String($("#nsCwd")?.value || "").trim(),
      name: String($("#nsName")?.value || "").trim(),
      model: $("#nsModel")?.value || "",
      thinking: $("#nsThink")?.value || "",
      noSession: !!$("#nsEph")?.checked,
      extraArgs: shellSplit($("#nsArgs")?.value || ""),
    };
    if (!b.cwd) return showErr("请先填写工作目录（支持 ~）");
    if (b.model) { const [p, ...rest] = b.model.split("/"); b.provider = p; b.model = rest.join("/"); }
    if (!b.name) delete b.name;
    if (!b.thinking) delete b.thinking;
    try { localStorage.setItem("piweb.cwd", b.cwd); } catch {}
    errLine.classList.add("hidden");
    if (goBtn) { goBtn.disabled = true; goBtn.textContent = "启动中…"; }
    try {
      const data = await launchSession(b);
      // 先关对话框再接入会话（接入要加载消息/工作区，会耗时间；
      // 拖着不关会导致 Esc 与后续 closeModal 相互踩踏）
      closeModal(true);
      // 创建成功就直接进会话界面：切到会话页 + 收齐左侧会话列表（手机抽屉；桌面是常设列，no-op）
      switchTab("chat");
      closeNav();
      await attachLaunched(data.session, true);
    } catch (e) {
      // 失败时不关弹窗：原因直接写在表单下方，右上角 toast 作为补充
      showErr("创建失败：" + (e?.message || e));
      toast("创建会话失败：" + (e?.message || e), "err");
    } finally {
      if (goBtn && goBtn.isConnected) { goBtn.disabled = false; goBtn.textContent = "启动"; }
    }
  };

  const wrap = h("div", {}, form, errLine);
  attachDirSuggest(wrap.querySelector("#nsCwd"), { apply: false });
  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches("input") && !e.target.matches("[type=checkbox]")) { e.preventDefault(); launch(); }
  });
  openModal({
    title: "新建 pi 会话",
    body: wrap,
    actions: [
      { label: "取消", onClick: () => closeModal(null) },
      { label: "启动", primary: true, onClick: () => launch() },
    ],
  });
  goBtn = document.querySelector(".modal-row .btn.primary");
}

/* 载入提示：点会话/接入会话时立刻显示，消息画完自动消失 */
function paintLoading(text) {
  const t = $("#transcript");
  clearLoading();
  t.append(
    h("div.loadhint", {}, h("span.spinner"), h("span", {}, text)),
    h("div.skel"), h("div.skel", { style: "width:78%" }), h("div.skel", { style: "width:52%" }),
  );
}
function clearLoading() {
  for (const el of document.querySelectorAll("#transcript .loadhint, #transcript .skel")) el.remove();
}

function connectWs(id) {
  S.conn?.close();
  S.conn = new PiConn(id);
  S.conn.connect();
  clearTranscript();
  paintQueue({});           // 切会话时先清掉上一个会话的队列
  setFollow(true);        // 新接入一个会话时从最新一条开始看
  unhideDir(S.current?.cwd);   // 刚打开的会话的目录不该是被隐藏状态
  renderWsChips();
}

// 用户切到/打开某个目录时，自动取消对它的“隐藏”（隐藏只是筛选项不显示）
function unhideDir(p) {
  if (!p || !S.hiddenWs.includes(p)) return;
  S.hiddenWs = S.hiddenWs.filter((x) => x !== p);
  try { localStorage.setItem("piweb.hiddenWs", JSON.stringify(S.hiddenWs)); } catch {}
}

async function afterAttach() {
  const c = S.conn;
  if (!c) return;
  // 大会话的历史要上秒，先给个载入提示，别让人觉得“没打开会话”
  if (!$("#transcript").querySelector(".msg, .empty, .loadhint, .histerr")) paintLoading("正在载入会话历史…");
  try {
    const [models, levels, cmds, st] = await Promise.all([
      c.cmd({ type: "get_available_models" }).catch(() => ({ models: [] })),
      c.cmd({ type: "get_available_thinking_levels" }).catch(() => ({ levels: ["off"] })),
      c.cmd({ type: "get_commands" }).catch(() => ({ commands: [] })),
      // 先拿一次 get_state：拿到当前会话文件（fork/clone 后会变），历史才能读到对的文件
      c.cmd({ type: "get_state" }, 60_000).catch(() => null),
    ]);
    S.models = models.models || [];
    S.levels = levels.levels || ["off"];
    S.commands = cmds.commands || [];
    if (st) applyState(st);
    fillModelSelect(st?.model || S.current?.state?.model);
    fillThinkingSelect(st?.thinkingLevel || S.current?.state?.thinkingLevel);
    await loadHistory(c);
    c.cmd({ type: "get_session_stats" }, 120_000).then(paintStats).catch(() => {});
    if (S.current?.state?.steeringMode) $("#steeringSelect").value = S.current.state.steeringMode;
    if (typeof S.current?.state?.autoCompactionEnabled === "boolean") $("#autoCompactChk").checked = S.current.state.autoCompactionEnabled;
    setstatus(S.current?.streaming || S.current?.busy || S.current?.state?.isStreaming ? "run" : "idle");
  } catch (e) { toast(e.message, "err"); }
  clearLoading();
}

/* ---------------- 会话历史 ----------------
   长会话的 RPC get_messages 要几十秒、响应几十 MB，浏览器等不到就会误显示“还没有消息”。
   默认走服务端的 /api/sessions/messages（直接读会话文件，图片另取），比 RPC 快两个量级；
   没有会话文件（临时会话）或读不通时才退回 get_messages。 */
const HIST_PAGE = 300;

async function loadHistory(c) {
  S.hist = { source: null, file: null, older: 0, cursor: null, error: null, fileError: null, fetching: false };
  resetSpeed();   // 换会话/重载历史：速度累加器重新从这条会话的消息算
  if (!c) return;
  // 会话文件：pi 报的当前文件优先；get_state 没通时用“就是从哪个文件打开的”（meta.openedSession）
  const file = S.current?.sessionFile || S.current?.openedSession;
  if (file) {
    try {
      const d = await api(`/api/sessions/messages?path=${encodeURIComponent(file)}&limit=${HIST_PAGE}`);
      S.hist = { source: "file", file: d.file, older: d.olderCount || 0, cursor: d.oldestEntryId || null, error: null, fileError: null, fetching: false };
      renderMessages(d.messages || []);
      if (d.olderCount) paintLoading(`历史共 ${d.totalMessages} 条，已画最近 ${(d.messages || []).length} 条…`);
      return;
    } catch (e) {
      S.hist.fileError = e.message;
    }
  }
  try {
    const msgs = await c.cmd({ type: "get_messages" }, 180_000);
    S.hist.source = "rpc";
    renderMessages(msgs.messages || []);
    if (S.hist.fileError) toast(`读会话文件失败（${S.hist.fileError}），已改从 pi 进程取历史`);
  } catch (e) {
    S.hist.error = e.message || String(e);
    if (S.hist.fileError) S.hist.error += `（读会话文件也不通：${S.hist.fileError}）`;
    clearLoading();
    renderInto([]);   // 由 renderInto 画错误块（不会抹掉正在流式输出的那条）
  }
}

/* ---------------- session bar / model selects ---------------- */
function paintSessionBar() {
  const s = S.current;
  // 没打开会话时，顶栏的模型 / 思考强度 / 引导 / 统计胶囊都是空的（或只有占位符），
  // 看着像坏了 —— 直接收起来，打开会话再出现
  for (const sel of ["#modelSelect", "#thinkingSelect", "#steeringSelect"]) $(sel)?.classList.toggle("hidden", !s);
  const cwdBox = $("#topCwd");
  if (cwdBox && document.activeElement === cwdBox) { /* 用户正在输入，别打断 */ }
  else if (cwdBox) cwdBox.value = s ? s.cwd : (S.cwdPref || S.fsRoot || "");
  if (!s) {
    $("#sessionTitle").textContent = "未打开会话";
    $("#sessionMeta").textContent = "";
    $("#topSession").textContent = "未打开会话";
    $("#topSession").classList.remove("clickable");
    $("#switchSessionBtn").hidden = true;
    paintStats(null);   // 统计胶囊也收起来（.ctx:empty 会隐藏）
    return;
  }
  $("#sessionTitle").textContent = s.sessionName || s.label || ("会话 " + String(s.sessionId || s.id).slice(0, 8));
  $("#sessionMeta").textContent = [s.cwd, s.sessionId ? String(s.sessionId).slice(0, 8) : "", s.ephemeral ? "临时" : ""].filter(Boolean).join(" · ");
  $("#topSession").textContent = s.sessionName || s.label || ("会话 " + String(s.sessionId || s.id).slice(0, 8));
  $("#topSession").classList.add("clickable");
  $("#topSession").title = "当前会话（点这里换会话）";
  $("#switchSessionBtn").hidden = false;
}

/* 先看能不能进入这个目录：不在工作区 / 不存在时问用户加工作区 / 建目录，重试几轮。
   返回服务端规范化后的路径（已展开 ~），进不去则返回 null。 */
async function canEnterDir(p) {
  for (let i = 0; i < 3; i++) {
    try {
      const d = await api(`/api/fs/list?path=${encodeURIComponent(p)}`);
      return d.path;
    } catch (e) {
      const target = e?.data?.path || p;
      if (isOutsideError(e)) { if (await addWorkspaceFlow(target, "这个目录不在工作区内")) continue; return null; }
      if (isMissingDirError(e)) { if (await mkdirFlow(target, "这个目录不存在")) continue; return null; }
      toast(e?.message || String(e), "err");
      return null;
    }
  }
  return null;
}

/* 只是脱离会话（pi 进程继续跑），不是关进程 */
function detachSession() {
  S.conn?.close();
  S.conn = null;
  S.current = null;
  clearTranscript();
  paintSessionBar();
  setstatus("");
  loadSessions();
}

/* 顶栏工作目录：回车 = 切换工作区。
   切换本身不动任何会话：只是把文件面板 / 终端 / 新建会话的默认目录改成它；
   已打开的会话会脱离（变成“未打开会话”），它的 pi 进程仍在运行，从左侧列表可以再打开。 */
let applyingCwd = false;
// 当前目录（顶栏那个输入框）的统一设置处：文件面板、新建会话默认值都跟着它
function setCurrentDir(dir) {
  S.cwdPref = dir;
  S.fsRoot = dir;
  unhideDir(dir);
  try { localStorage.setItem("piweb.fsRoot", dir); localStorage.setItem("piweb.cwd", dir); } catch {}
  const box = $("#topCwd");
  if (box) box.value = dir;
  if (S.tab === "files") fsList(dir).catch(() => {});
}

async function applyTopCwd() {
  if (applyingCwd) return;
  applyingCwd = true;
  try {
    const box = $("#topCwd");
    if (!box) return;
    const raw = String(box.value || "").trim();
    const prev = S.current?.cwd || S.cwdPref || S.fsRoot || "";
    if (!raw || raw === prev) { box.value = prev; return; }
    const dir = await canEnterDir(raw);
    if (!dir) { box.value = prev; return; }   // 用户不批准加工作区/建目录，或出错 → 不切
    setCurrentDir(dir);
    const was = S.current ? S.current.sessionName || S.current.label || ("会话 " + String(S.current.sessionId || S.current.id).slice(0, 8)) : null;
    if (S.current) detachSession();
    await refreshWorkspaces();
    // 切了目录就只看这个目录（含子目录）里的会话；筛选条里会自动出现它，点「全部」看其它
    S.hiddenWs = S.hiddenWs.filter((p) => p !== dir);
    try { localStorage.setItem("piweb.hiddenWs", JSON.stringify(S.hiddenWs)); } catch {}
    S.wsFilter = dir;
    renderWsChips();
    loadSessions().catch(() => {});
    const bits = [`已切换工作区 ${dir}`];
    bits.push(`列表只看这里的会话（点「全部」看其它）`);
    if (was) bits.push(`“${was}”的进程仍在运行，点左侧列表可继续`);
    toast(bits.join("；"));
    box.value = dir;
  } finally { applyingCwd = false; }
}

function fillModelSelect(active) {
  const sel = $("#modelSelect");
  if (!S.models.length) return;
  sel.innerHTML = "";
  sel.append(h("option", { value: "" }, "模型"));
  for (const m of S.models) {
    sel.append(h("option", { value: `${m.provider}/${m.id}` }, `${m.provider}/${m.id}${m.reasoning ? " ∞" : ""}`));
  }
  if (active) sel.value = `${active.provider}/${active.id}`;
}

// 当前模型的 thinkingLevelMap（get_available_models 里带）。用来把思考档位过滤成“用户真正配了的”。
function currentThinkingMap() {
  const cur = S.current?.model;   // "provider/id"
  if (!cur || !S.models?.length) return null;
  const [p, ...rest] = String(cur).split("/");
  const m = S.models.find((x) => x.provider === p && x.id === rest.join("/"));
  return m?.thinkingLevelMap ?? null;
}

function fillThinkingSelect(level) {
  const sel = $("#thinkingSelect");
  if (!S.levels.length) return;
  // pi 默认会把没配的档位（如 high）也塞进来；这里只显示用户在 thinkingLevelMap 里真正配了（非 null）的。
  // 没配 map 的模型（或拿不到）就照 pi 给的来，不误伤。
  const map = currentThinkingMap();
  const levels = map ? S.levels.filter((l) => map[l] != null) : S.levels;
  const list = levels.length ? levels : (map ? S.levels.filter((l) => l === "off") : S.levels);
  sel.innerHTML = "";
  for (const l of list) sel.append(h("option", { value: l }, l === "off" ? "思考 off" : "思考 " + l));
  if (level) sel.value = level;
}

// 刷新顶栏统计胶囊。回合中途（每条消息 / 每个工具跑完）也要更新，
// 不用等整回合结束或刷新页面。带节流避免每个事件都打 RPC，
// 但用“保底刷新”保证最后一次事件的值一定会被画上去（不会漏掉最新状态）。
let _statsAt = 0, _statsTimer = null;
function refreshStats() {
  if (!S.conn) return;
  const now = Date.now();
  const fire = () => {
    _statsAt = Date.now();
    S.conn.cmd({ type: "get_session_stats" }, 30_000).then(paintStats).catch(() => {});
  };
  if (now - _statsAt >= 1000) { fire(); return; }
  if (_statsTimer) return;                 // 已经排了保底刷新，不重复排
  _statsTimer = setTimeout(() => { _statsTimer = null; fire(); }, 1000 - (now - _statsAt));
}

/* 同类型块的展开偏好，**按会话存**（key = 会话文件 / 会话 id）：
   - 新会话没有记录 → 用各自默认（thinking 默认展开、toolcard 默认收起），不受别的会话影响；
   - 某个会话里的展开/关闭只写它自己的记录，只影响**该会话后续新渲染**的同类型块；
   - 不回溯改已有的块（上面下面的都不动）。 */
const BLOCK_PREF_KEY = "piweb.blockPref";
const blockPrefStore = () => {
  try { const v = JSON.parse(localStorage.getItem(BLOCK_PREF_KEY) || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
};
const blockPrefKey = () => S.current?.sessionFile || S.current?.id || "__eph";
const curBlockPref = () => blockPrefStore()[blockPrefKey()] || {};
function setBlockPref(type, open) {
  const store = blockPrefStore();
  const key = blockPrefKey();
  store[key] = { ...(store[key] || {}), [type]: open };
  const ks = Object.keys(store);
  while (ks.length > 30) delete store[ks.shift()];   // 只留最近 30 个会话的偏好
  try { localStorage.setItem(BLOCK_PREF_KEY, JSON.stringify(store)); } catch {}
  updateCollapseFloat();
}

/* 收起一个起始位置在屏幕上方的块之后，把视口移回块标题处（留 8px），
   不然收起后界面停在块下方一点，得手动往上翻才看得到折叠结果 */
function revealCollapsed(el) {
  if (!el || el.open) return;
  const t = $("#transcript");
  if (!t) return;
  const d = el.getBoundingClientRect().top - t.getBoundingClientRect().top;
  if (d < 0) t.scrollTop = Math.max(0, t.scrollTop + d - 8);
}

/* 展开块太长时：当前正被读的块顶滚出屏幕后，在会话区左上方给一个固定的“收起”开关。
   只认“当前块”：块顶已滚出屏幕、但块还占着视口顶那条线；整体滑过去了（块底也在
   视口顶之上）就不该再有开关，更上面的块更不相干。不改同类型默认。 */
let collapseFloatList = [];
function updateCollapseFloat() {
  const t = $("#transcript"), btn = $("#collapseFloat");
  if (!t || !btn) return;
  const tr = t.getBoundingClientRect();
  // 按钮贴在会话区左上方：top 按当前面板的 panel-bar 底边算（窄屏会换行，高度不固定）
  const bar = t.closest(".panel")?.querySelector(".panel-bar");
  const main = $("#main");
  if (bar && main) btn.style.top = `${Math.round(bar.getBoundingClientRect().bottom - main.getBoundingClientRect().top + 6)}px`;
  collapseFloatList = [...t.querySelectorAll("details[data-btype]")].filter((d) => {
    if (!d.open) return false;
    const r = d.getBoundingClientRect();
    return r.top < tr.top - 4 && r.bottom > tr.top + 4;   // 块顶在屏幕上、块还占着视口顶：当前正读它
  });
  btn.classList.toggle("hidden", collapseFloatList.length === 0);
  if (collapseFloatList.length) btn.textContent = "收起当前展开的块";
}
let collapseFloatRaf = 0;
function scheduleCollapseFloat() {
  if (collapseFloatRaf) return;
  collapseFloatRaf = requestAnimationFrame(() => { collapseFloatRaf = 0; updateCollapseFloat(); });
}

function paintStats(st) {
  const el = $("#ctxInfo");
  if (!st) { el.innerHTML = ""; el.title = ""; return; }
  const cu = st.contextUsage || {};
  const t = st.tokens || {};
  const pct = cu.percent != null ? (Number(cu.percent) || 0).toFixed(1) : null;
  el.innerHTML = "";
  const part = (cls, text) => { if (text) el.append(h(`span.${cls}`, {}, text)); };
  part("ctx-pct", pct != null ? `上下文 ${pct}%` : null);
  part("ctx-win", cu.tokens != null ? `${fmtNum(cu.tokens)}/${fmtNum(cu.contextWindow)} tk` : null);
  part("ctx-io", `in ${fmtNum(t.input)} / out ${fmtNum(t.output)} / cache ${fmtNum(t.cacheRead)}`);
  part("ctx-cost", `$${(st.cost || 0).toFixed(3)}`);

  // 展开后的完整数字：卡片挂在 body（#ctxCard，wireCtxInfo 建的），不在胶囊里——
  // 在胶囊里的话会被顶栏的 overflow-x 裁掉。这里只更新内容，不动它的显隐/位置。
  let card = $("#ctxCard");
  if (!card) {
    card = h("div.ctx-card.hidden", {}, h("div.ctx-card-h", {}, "会话统计（再点收起）"), h("dl", {}));
    card.id = "ctxCard";
    document.body.append(card);
  }
  const rows = [
    ["上下文占用", pct != null ? `${pct}%` : null],
    ["上下文 tokens", cu.tokens != null ? `${fmtNum(cu.tokens)} / ${fmtNum(cu.contextWindow)}` : null],
    ["输入 tokens", t.input != null ? fmtNum(t.input) : null],
    ["输出 tokens", t.output != null ? fmtNum(t.output) : null],
    ["缓存读", t.cacheRead != null ? fmtNum(t.cacheRead) : null],
    ["tokens 合计", t.total != null ? fmtNum(t.total) : null],
    ["费用", `$${st.cost}`],
    ["消息 / 工具调用", st.totalMessages != null ? `${st.totalMessages} 条 / ${st.toolCalls} 次` : null],
  ].filter(([, v]) => v != null);
  const dl = card.querySelector("dl");
  // 成对更新：键不变就只换值（标签顺序变了就重建）
  const dds = [...dl.children].filter((x) => x.tagName === "DD");
  const keyOk = dds.length === rows.length && dds.every((dd, i) => dd.textContent === rows[i][0]);
  if (!keyOk) {
    dl.innerHTML = "";
    for (const [k, v] of rows) dl.append(h("dd", {}, k), h("dt", {}, v));
  } else rows.forEach(([k, v], i) => {
    const dt = dl.children[i * 2 + 1];
    if (dt.textContent !== v) dt.textContent = v;
  });
  el.title = `上下文 ${cu.tokens ?? "?"}/${cu.contextWindow ?? "?"} (${cu.percent ?? "?"}%)
全会话 tokens：in ${t.input} / out ${t.output} / cacheRead ${t.cacheRead} / 合计 ${t.total}
费用：$${st.cost}
消息 ${st.totalMessages} 条 · 工具调用 ${st.toolCalls} 次
点一下可以看全部数字`;
}

// 手机上没有悬停：点统计胶囊把完整数字展开成一张卡片（再点收起）
function wireCtxInfo() {
  const el = $("#ctxInfo");
  el.classList.add("clickable");
  el.setAttribute("role", "button");
  el.setAttribute("aria-expanded", "false");
  // 卡片挂到 body、fixed 定位到胶囊下方：顶栏在窄屏是 overflow-x:auto 的滚动容器，
  // 卡片若留在顶栏里会被它裁掉（箭头转了但看不到内容就是这个原因）
  let card = $("#ctxCard");
  if (!card) {
    card = h("div.ctx-card.hidden", {}, h("div.ctx-card-h", {}, "会话统计（再点收起）"), h("dl", {}));
    card.id = "ctxCard";
    document.body.append(card);
  }
  const place = () => {
    const r = el.getBoundingClientRect();
    card.style.top = `${r.bottom + 7}px`;
    // 手机贴左、其余跟胶囊右缘对齐；都不超出视口
    const mobile = window.matchMedia("(max-width: 480px)").matches;
    const w = card.offsetWidth || 280;
    card.style.left = mobile ? "8px" : `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
  };
  el.onclick = () => {
    const has = card.querySelector("dl")?.children.length;
    if (!has) return toast("还没有统计信息（打开会话并发一轮后才会有）", "warn");
    const open = card.classList.toggle("hidden");
    el.classList.toggle("open", !open);   // 胶囊上的小箭头跟着转
    el.setAttribute("aria-expanded", String(!open));
    if (!open) place();
  };
  // 点卡片里的内容不要顺手把卡片收起来（方便选中数字复制）
  card.addEventListener("click", (e) => e.stopPropagation());
  document.addEventListener("click", (e) => {
    if (e.target.closest("#ctxInfo") || e.target.closest("#ctxCard")) return;
    if (!card.classList.contains("hidden")) { card.classList.add("hidden"); el.classList.remove("open"); el.setAttribute("aria-expanded", "false"); }
  }, true);
  window.addEventListener("resize", () => { if (!card.classList.contains("hidden")) place(); }, { passive: true });
}

/* ---------------- transcript rendering ---------------- */
function clearTranscript() {
  $("#transcript").innerHTML = "";
  resetSpeed();
  live = null;
  pinnedTop = 0;    // 切会话时重置位置基准（否则接入瞬间的增量误判成“用户上翻了”）
  collapseFloatList = [];
  $("#collapseFloat")?.classList.add("hidden");
  S.older = [];
  S.hist = { source: null, file: null, older: 0, cursor: null, error: null, fileError: null, fetching: false };
}

/* ---------------- 自动跟随最新消息 ----------------
   只在“用户停在底部”时随新内容滚到底；向上翻阅历史时不再被拉回底部，
   滚回底部（或点“回到最新”）后重新开启跟随。
   判断不靠 scroll 事件（它是异步的，会被流式增量抢跑），而是锚定“贴底时的
   scrollTop”：下次贴底前先检查位置是否还在那里，被挪走了就退出跟随。 */
const FOLLOW_GAP = 80;
let pinnedTop = null;
function atBottom() {
  const t = $("#transcript");
  return t.scrollHeight - t.scrollTop - t.clientHeight <= FOLLOW_GAP;
}
function paintFollowBtn() {
  const b = $("#jumpLatest");
  if (b) b.classList.toggle("hidden", S.follow);
}
function setFollow(on) {
  if (S.follow === on) return;
  S.follow = on;
  paintFollowBtn();
}
function scrollToEnd(force = false) {
  const t = $("#transcript");
  if (force) {
    setFollow(true);
    t.scrollTop = t.scrollHeight;
    pinnedTop = t.scrollTop;
    return;
  }
  if (!S.follow) return;
  // 位置已经被移走（用户上翻 / 拖滚动条 / 程序赋值）→ 不再拉回底部
  if (pinnedTop !== null && t.scrollTop < pinnedTop - 8) { setFollow(false); return; }
  t.scrollTop = t.scrollHeight;
  pinnedTop = t.scrollTop;
}

function msgShell(role, label) {
  const el = h(`div.msg.${role}`, {}, h("div.who", {}, h("span", {}, label)), h("div.body", {}));
  return el;
}

/** 消息头右侧的完整时间（年月日时分秒） */
function addStamp(el, ts) {
  if (!ts) return;
  const who = el.querySelector(".who");
  if (!who || who.querySelector(".when")) return;
  who.append(h("span.when", { title: new Date(ts).toLocaleString() }, fmtStamp(ts)));
}

/** 图片块的地址：历史消息用 ref（服务端从会话文件现取，不进历史 JSON），流式消息用内联 base64 */
function imgSrc(b) {
  if (!b) return "";
  if (b.ref) {
    const f = S.hist.file || S.current?.sessionFile;
    if (f) return `/api/sessions/image?path=${encodeURIComponent(f)}&entry=${encodeURIComponent(b.ref.entry)}&index=${encodeURIComponent(b.ref.index)}`;
    return "";
  }
  if (b.data) return `data:${b.mimeType || "image/png"};base64,${b.data}`;
  return "";
}

/** 图片块 → 可点击预览的缩略图 */
function imageThumb(b, title = "图片") {
  const src = imgSrc(b);
  const size = b?.bytes ? ` · ${bytes(Math.round((b.bytes * 3) / 4))}` : "";
  if (!src) return h("span.badge", {}, `[${b?.mimeType || "image"}]`);
  return h("img.tool-img", { src, alt: title, title: `${title}${size}（点击放大）`, onclick: () => openImagePreview(src, `${title}${size}`) });
}

function openImagePreview(src, title = "图片") {
  if (!src) return toast("没有可预览的图片", "warn");
  const body = h("div.img-preview", {}, h("img.preview-img", { src, alt: title }));
  return openModal({
    title,
    body,
    width: "min(1150px, 96vw)",
    actions: [
      { label: "新标签打开", onClick: () => window.open(src, "_blank", "noopener") },
      { label: "下载", onClick: () => { const a = h("a", { href: src, download: basename(title) || "image" }); a.click(); } },
      { label: "关闭", primary: true, onClick: () => closeModal(null) },
    ],
  });
}

/* 展开前要折起来的文本：靠 CSS 折行，DOM 里存全文
   （只挡住极端大的参数，否则一张卡片里塞几百 KB 没意义） */
const capText = (s, n = 8000) => {
  const t = String(s ?? "");
  return t.length > n ? `${t.slice(0, n)}\n…（参数过长，已省略中间部分，共 ${t.length} 字）` : t;
};

/* 参数 → 一段可读文本：主参数（命令/路径/查询）在第一行，短标量跟在后面，长文本与数组/对象各自成块
   （bash 的命令、edit 的 edits[]、write 的 content 都能看全）。内容原样贴，不缩进，代码才能直接看懂。
   展开时就是这一段直接铺开，不另起一块。 */
function argsText(a) {
  if (!a || typeof a !== "object") return "";
  const MAIN = ["command", "path", "file_path", "pattern", "query", "url", "prompt"];
  const mainKey = MAIN.find((k) => typeof a[k] === "string" && a[k]);
  const head = mainKey ? String(a[mainKey]) : "";
  const short = [];
  const blocks = [];
  for (const k of Object.keys(a)) {
    if (k === mainKey || a[k] == null || k.startsWith("_")) continue;   // _xxx 是内部标记，别渲染进参数区
    const v = a[k];
    if (typeof v === "number" || typeof v === "boolean") short.push(`${k}=${v}`);
    else if (typeof v === "string") {
      if (v.length <= 60 && !v.includes("\n")) short.push(`${k}=${v}`);
      else blocks.push(`${k}（${v.length} 字）:\n${v}`);
    } else if (Array.isArray(v)) {
      if (!v.length) continue;
      if (v.every((x) => x == null || ["string", "number", "boolean"].includes(typeof x))) {
        const one = v.map((x) => (typeof x === "string" ? x : String(x))).join(", ");
        if (one.length <= 60) short.push(`${k}=${one}`);
        else blocks.push(`${k}（${v.length} 项）:\n` + v.map((x) => String(x)).join("\n"));
      } else {
        blocks.push(`${k}（${v.length} 处）:\n` + v.map((x, i) => `── ${i + 1} ──\n${fmtItem(x)}`).join("\n"));
      }
    } else blocks.push(`${k}:\n${JSON.stringify(v, null, 2)}`);
  }
  const first = [head, short.join("  ")].filter(Boolean).join("  ");
  return [first, ...blocks].filter(Boolean).join("\n");
}

/* 数组项：edit 的 {oldText,newText} 这种写成人能读的“旧/新”，其余退到 JSON */
function fmtItem(x) {
  if (!x || typeof x !== "object") return String(x);
  if (typeof x.oldText === "string" || typeof x.newText === "string") {
    const p = [];
    if (x.oldText != null) p.push(`旧:\n${x.oldText}`);
    if (x.newText != null) p.push(`新:\n${x.newText}`);
    if (x.allowMultiple) p.push("全部替换");
    return p.join("\n");
  }
  return JSON.stringify(x, null, 2);
}

const fullCommandOf = (a) => (a && typeof a.command === "string" ? a.command : "");
const txtNote = (c) => `${c.includes("\n") ? `${c.split("\n").length} 行 / ` : ""}${c.length} 字`;

/* 展开后才出现的“复制整段参数”（收起时不占位） */
function argsCopyEl(fullText, isCommand) {
  const what = isCommand ? "命令" : "参数";
  return h("button.cmd-copy", {
    title: `复制完整${what}（${txtNote(fullText)}）`,
    onclick: async (e) => {
      e.preventDefault();
      e.stopPropagation();   // 不顶开/收起卡片
      const ok = await copyText(fullText);
      toast(ok ? `已复制${what}（${txtNote(fullText)}）` : "复制失败，请手动选择", ok ? "" : "err");
    },
  }, "复制" + what);
}

/* 改动统计：edit 跑完后拿 pi 给的 details.diff 数实际行数（权威）；
   执行中（参数在 toolcall_end 时就齐了）先从参数估算，write 只能这么算（pi 自不给 diff）。
   pi 的 diff 行是 `+ 96   内容` / `- 96   内容` 这种带行号前缀的。 */
function diffStats(diff) {
  if (!diff || typeof diff !== "string") return null;
  let add = 0, del = 0;
  for (const line of diff.split("\n")) {
    if (/^\+\s*\d/.test(line)) add++;
    else if (/^-\s*\d/.test(line)) del++;
  }
  return add || del ? { add, del } : null;
}
const lineCount = (s) => (typeof s === "string" && s ? s.split("\n").length : 0);
function argsStats(name, a, opt = {}) {
  if (!a || typeof a !== "object") return null;
  if (Array.isArray(a.edits)) {
    let add = 0, del = 0;
    for (const e of a.edits) { add += lineCount(e?.newText); del += lineCount(e?.oldText); }
    const n = a._editsSeen || a.edits.length;
    return { add, del, est: !opt.partial, approx: !!opt.partial, note: `${n} 处` };
  }
  if (typeof a.content === "string" && a.content) return { lines: lineCount(a.content), bytes: a.content.length, approx: !!opt.partial };
  return null;
}
function statEl(st) {
  if (!st) return null;
  const p = st.approx ? "≈" : "";
  if (st.lines != null) {
    return h(`span.stat${st.approx ? ".est" : ""}`,
      { title: `${st.approx ? "已收到（还在流）" : "写入"} ${st.lines} 行 / ${st.bytes} 字节` }, `${p}${st.lines} 行`);
  }
  const kids = [];
  if (st.add) kids.push(h("span.add", {}, `${p}+${st.add}`));
  if (st.del) kids.push(h("span.del", {}, `${p}\u2212${st.del}`));
  if (st.note) kids.push(h("span.note", {}, st.note));
  if (!kids.length) return null;
  return h(`span.stat${st.est || st.approx ? ".est" : ""}`, {
    title: st.approx ? `参数还在传输，这是已收到的部分：新增 ${st.add} 行、替换掉 ${st.del} 行`
      : st.est ? `按参数估算（跑完以实际 diff 为准）：新增 ${st.add} 行、替换掉 ${st.del} 行`
      : `实际改动：新增 ${st.add} 行、删除 ${st.del} 行`,
  }, ...kids);
}

/* 参数还在流式传输中时，先把能认的字段扣出来（JSON 还不完整）。
   pi 用 toolcall_delta 逐段推参数，不等它流完就能给用户看“正在写哪个文件、已经写了多少”。 */
const unquotePartial = (s) => {
  const t = s.replace(/\\$/, "");                 // 末尾半个转义序列，丢掉再试
  try { return JSON.parse(`"${t}"`); } catch { return t; }
};
function partialArgs(raw) {
  const s = String(raw || "");
  try { return JSON.parse(s); } catch { /* 还不完整，往下抽 */ }
  const a = {};
  // 取最后一处：那正是正在流的那一块（matchAll 需要 g 标志，没 g 的 exec 循环不会前进）
  const lastMatch = (src, flags) => { let out = null; for (const m of s.matchAll(new RegExp(src, flags))) out = m; return out; };
  for (const k of ["path", "file_path", "command", "pattern", "query", "url", "prompt", "content", "oldText", "newText"]) {
    const m = lastMatch(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`, "g");
    if (m) a[k] = unquotePartial(m[1]);
    else {
      const n = lastMatch(`"${k}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?|true|false|null)`, "g");
      if (n) a[k] = n[1] === "true" ? true : n[1] === "false" ? false : n[1] === "null" ? null : Number(n[1]);
    }
  }
  // edit：edits[] 没闭合前把当前这一块凑成一个，顺带数已经出现了几处
  const seen = (s.match(/"oldText"\s*:/g) || []).length;
  if (/"edits"\s*:/.test(s) && (a.oldText != null || a.newText != null)) {
    a.edits = [{ oldText: a.oldText || "", newText: a.newText || "" }];
    delete a.oldText; delete a.newText;
    if (seen > 1) a._editsSeen = seen;
  }
  return a;
}

function toolCardEl(name, args, toolCallId, ts) {
  const isCmd = !!fullCommandOf(args);
  // 顶行：名字 + 徒章/时间（靠右）；参数自己一行，从最左铺到最右
  const argsEl = h("span.args", {}, capText(argsText(args)));
  const badge = h("span.badge", {}, "运行中");
  const when = h("span.when", { title: ts ? new Date(ts).toLocaleString() : "" }, fmtStamp(ts));
  const meta = h("span.tmeta", {}, badge, when);
  const pre = h("pre.out", {}, "…");
  const imgs = h("div.tool-imgs.hidden");
  let copyBtn = null;
  const setCopy = (text, cmd) => {
    if (copyBtn) copyBtn.remove();
    copyBtn = text ? argsCopyEl(text, cmd) : null;
    if (copyBtn) meta.insertBefore(copyBtn, badge);
  };
  setCopy(argsEl.textContent, isCmd);
  // 统计徽章：执行中就能看见“写了多少行 / 改了几处”，跑完用 diff 校准成实际 +A −D
  let statNow = null;
  const setStat = (st) => {
    if (statNow) statNow.remove();
    statNow = statEl(st);
    if (statNow) meta.insertBefore(statNow, meta.firstChild);
  };
  setStat(argsStats(name, args));
  const card = h("details.toolcard", { "data-toolcall": toolCallId || "", "data-btype": "toolcard" },
    h("summary", {}, h("span.toolname", {}, name || "tool"), argsEl, meta),
    pre,
    imgs,
  );
  // 流式工具调用在 start 时还没有参数，end 时回填：参数得马上能看到
  card.setArgs = (a, opt = {}) => {
    argsEl.textContent = capText(argsText(a));
    setCopy(argsEl.textContent, fullCommandOf(a));
    setStat(argsStats(name, a, opt));
  };
  // 工具结果里的 details（edit 带 diff）一到就把估算值换成实际行数
  card.setDetails = (d) => {
    const s = diffStats(d && typeof d === "object" ? d.diff : d);
    if (s) setStat(s);
  };
  // 展开后要在参数区里选文本 / 滚动（几万字时它有内部滚动条）：
  // 这一区域内的 click 不收起卡片，想收起点名字那行就行
  card.addEventListener("click", (e) => {
    if (!card.open || !e.target.closest("summary")) return;
    const sel = window.getSelection?.();
    const selecting = sel && !sel.isCollapsed && sel.anchorNode && argsEl.contains(sel.anchorNode);
    const scrollable = argsEl.scrollHeight > argsEl.clientHeight + 2;
    if (e.target.closest(".args") && (selecting || scrollable)) e.preventDefault();
  }, true);
  card.update = (text, kind) => {
    pre.textContent = text;
    badge.textContent = kind === "err" ? "错误" : kind === "run" ? "运行中" : "完成";
    badge.className = "badge " + (kind === "err" ? "err" : kind === "ok" ? "ok" : "");
    // 完成后默认收起；用户设过同类型偏好就听偏好的
    if (kind !== "run") { const p = curBlockPref().toolcard; card.open = p != null ? p : false; }
  };
  card.setTs = (t) => {
    if (!t) return;
    when.textContent = fmtStamp(t);
    when.title = new Date(t).toLocaleString();
  };
  card.setImages = (blocks) => {
    imgs.innerHTML = "";
    const list = (blocks || []).filter((c) => c && c.type === "image");
    if (!list.length) { imgs.classList.add("hidden"); return; }
    imgs.classList.remove("hidden");
    list.forEach((b, i) => imgs.append(imageThumb(b, `${name || "工具"} 图片 ${i + 1}`)));
  };
  return card;
}

/** 工具/消息内容里的图片块 */
const imageBlocks = (content) => (Array.isArray(content) ? content : []).filter((c) => c && c.type === "image");
const textOf = (content) => (Array.isArray(content) ? content : []).map((c) => (c.type === "text" ? c.text : c.type === "image" ? "" : `[${c.mimeType || c.type}]`)).join("\n");

/* 思考块折叠时，标题行实时显示最新一行思考内容（展开时隐藏，看正文） */
const lastThinkLine = (s) => {
  const t = String(s || "").trim();
  const i = t.lastIndexOf("\n");
  const line = (i >= 0 ? t.slice(i + 1) : t).replace(/\s+/g, " ").trim();
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
};
const thinkPreviewEl = (text) => h("span.think-preview", {}, lastThinkLine(text));
const syncThinkPreview = (inner) => {
  const d = inner.closest?.("details");
  const pv = d?.querySelector("summary .think-preview");
  if (pv) pv.textContent = lastThinkLine(inner.textContent);
};

/* 平均吞吐：只统计**已完成**的 assistant 消息（有 durationMs + usage.output），
   正在流式输出的那条要等 message_end 渲染后才计入。Σ输出 tokens ÷ Σ生成秒数。 */
let speedTok = 0, speedMs = 0;
function resetSpeed() { speedTok = 0; speedMs = 0; updateRunSpeed(); }
function accSpeed(m) {
  const d = m?.durationMs, o = m?.usage?.output;
  if (typeof d === "number" && d > 0 && typeof o === "number" && o > 0) { speedTok += o; speedMs += d; updateRunSpeed(); }
}
const speedTokPerSec = () => (speedMs > 0 ? speedTok / (speedMs / 1000) : null);
// 速度显示在输入框下“运行中”胶囊右边；没数据（没会话/没已完成消息）就隐藏
function updateRunSpeed() {
  const el = $("#runSpeed");
  if (!el) return;
  const v = speedTokPerSec();
  if (v == null) { el.classList.add("hidden"); return; }
  el.querySelector(".rs-val").textContent = `${v.toFixed(1)} token/s`;
  el.classList.remove("hidden");
}

function renderMessage(m) {
  const wrap = document.createElement("div");
  switch (m?.role) {
    case "user": {
      const el = msgShell("user", "用户");
      const body = el.querySelector(".body");
      const parts = Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }];
      for (const p of parts) {
        if (p.type === "text") body.append(h("div", { html: md(p.text) }));
        else if (p.type === "image") body.append(imageThumb(p, "用户附图"));
      }
      addStamp(el, msgTs(m));
      wrap.append(el);
      break;
    }
    case "assistant": {
      const el = msgShell("assistant", `${m.provider || ""}/${m.model || ""}${m.thinkingLevel ? " · " + m.thinkingLevel : ""}`);
      const body = el.querySelector(".body");
      for (const c of m.content || []) {
        if (c.type === "text" && c.text.trim()) body.append(h("div", { html: md(c.text) }));
        else if (c.type === "thinking") body.append(h("details.thinkblock", { "data-btype": "thinking", ...(curBlockPref().thinking !== false ? { open: "" } : {}) }, h("summary.muted", {}, "思考过程", thinkPreviewEl(c.thinking)), h("div.thinking", {}, c.thinking || "")));
        else if (c.type === "toolCall") body.append(toolCardEl(c.name, c.arguments, c.id, msgTs(m)));
      }
      if (m.errorMessage) body.append(h("div.error", {}, m.errorMessage));
      accSpeed(m);   // 已完成的 assistant 消息计入平均吞吐
      const u = m.usage;
      if (u) el.querySelector(".who").append(h("span.badge", {}, `in ${fmtNum(u.input)} out ${fmtNum(u.output)} $${(u.cost?.total || 0).toFixed(4)}`));
      if (m.stopReason === "aborted") el.querySelector(".who").append(h("span.badge.err", {}, "已中止"));
      if (m.stopReason === "error") el.querySelector(".who").append(h("span.badge.err", {}, "错误"));
      addStamp(el, msgTs(m));
      wrap.append(el);
      break;
    }
    case "toolResult": {
      const ts = msgTs(m);
      const imgs = imageBlocks(m.content);
      const text = textOf(m.content);
      const card = $(`[data-toolcall="${m.toolCallId}"]`);
      if (card?.update) {
        card.update((m.isError ? "错误: " : "") + (text || (imgs.length ? "（图片结果）" : "")), m.isError ? "err" : "ok");
        card.setDetails?.(m.details);
        card.setImages?.(imgs);
        card.setTs?.(ts);
      } else {
        const card2 = toolCardEl(m.toolName || "result", null, m.toolCallId, ts);
        card2.update((m.isError ? "错误: " : "") + (text || (imgs.length ? "（图片结果）" : "")), m.isError ? "err" : "ok");
        card2.setDetails?.(m.details);
        card2.setImages?.(imgs);
        card2.open = m.isError;
        wrap.append(card2);
      }
      break;
    }
    case "bashExecution": {
      const ts = msgTs(m);
      const card = toolCardEl("bash", { command: m.command }, "bash-" + (m.timestamp || Date.now()), ts);
      card.update(m.output || "(无输出)", m.exitCode ? "err" : "ok");
      { const p = curBlockPref().toolcard; card.open = p != null ? p : true; }
      wrap.append(card);
      break;
    }
    case "custom": {
      if (m.display === false) break;
      const el = msgShell("system", `扩展 · ${m.customType || ""}`);
      const txt = Array.isArray(m.content) ? m.content.map((c) => c.text || "").join("\n") : String(m.content ?? "");
      el.querySelector(".body").append(h("div", { html: md(txt) }));
      for (const b of imageBlocks(m.content)) el.querySelector(".body").append(imageThumb(b, "扩展图片"));
      addStamp(el, msgTs(m));
      wrap.append(el);
      break;
    }
    case "compactionSummary": {
      const el = msgShell("divider", "上下文压缩");
      el.querySelector(".body").append(h("b", {}, `压缩前 ${fmtNum(m.tokensBefore)} tokens，下面是对话摘要`), h("div.thinking", {}, m.summary || ""));
      addStamp(el, msgTs(m));
      wrap.append(el);
      break;
    }
    case "branchSummary": {
      const el = msgShell("divider", "分支摘要");
      el.querySelector(".body").append(h("b", {}, "刚离开的分支小结"), h("div.thinking", {}, m.summary || ""));
      addStamp(el, msgTs(m));
      wrap.append(el);
      break;
    }
    case "system":
      break;
    default:
      wrap.append(h("div.msg.system", {}, h("div.body", {}, `[${m?.role || "unknown"}] ${esc(JSON.stringify(m).slice(0, 400))}`)));
  }
  return [...wrap.childNodes];
}

function renderMessages(msgs) {
  const tail = msgs.slice(-S.tail);
  S.older = msgs.slice(0, -tail.length);
  renderInto(tail);   // 里面会清空 #transcript（“正在载入”提示也随之消失）
  paintOlderChip();
  pumpOlder();
}

function renderInto(msgs) {
  const t = $("#transcript");
  // live 只在该消息还在流式输出时存在（message_end 会清掉），所以重画历史时要把这个节点留着，
  // 否则关掉页面再打开，正在输出的那段内容会写到已摘除的节点上，永远看不见。
  const keep = live?.el || null;
  const prevTop = t.scrollTop;
  t.innerHTML = "";
  for (const m of msgs) {
    for (const el of renderMessage(m)) t.append(el);
  }
  if (keep) t.append(keep);
  else if (!msgs.length && !S.older.length && S.hist.error) t.append(historyErrorEl(S.hist.error));
  else if (!msgs.length && !S.older.length) t.append(h("div.empty", {}, "会话已打开，还没有消息——在下方输入内容即可开始。"));
  if (S.follow) t.scrollTop = t.scrollHeight;
  else t.scrollTop = Math.max(0, Math.min(prevTop, t.scrollHeight - t.clientHeight));   // 在向上翻历史时重画，保持原来看的位置
  pinnedTop = t.scrollTop;
}

/** 历史没加载出来：把原因说清楚，给重试按钮（以前这里会误显示“还没有消息”，看着像历史丢了） */
function historyErrorEl(msg) {
  return h("div.empty.histerr", {},
    h("div", {}, "会话历史没加载出来：", msg || "未知错误"),
    h("div.muted", { style: "margin-top:8px;font-size:12.5px" },
      "历史没丢，就在会话文件里；通常是会话太大、pi 响应太慢或连接断了。"),
    h("div.histerr-acts", {},
      h("button.btn.sm.primary", { onclick: () => { paintLoading("正在重新载入会话历史…"); loadHistory(S.conn); } }, "重新载入"),
      S.current?.sessionFile
        ? h("a.btn.sm", { href: `/api/sessions/download?path=${encodeURIComponent(S.current.sessionFile)}` }, "下载会话文件")
        : null,
    ),
  );
}

/* 大会话：先画最近几条，更早的分块在后台补到顶部（用户向上翻时自动暂停，不抢位置）。
   内存里补完了还不够，就按 entryId 游标向服务端要更早的一页。 */
function paintOlderChip() {
  const t = $("#transcript");
  $("#olderChip")?.remove();
  const n = S.older.length + (S.hist.source === "file" ? S.hist.older : 0);
  if (!n) return;
  t.prepend(h("button", {
    id: "olderChip", title: "点击加载更早的消息（不等也行，贴着底部时它会在后台自动补完）",
    onclick: () => loadOlderNow(),
  }, `↑ 加载更早的 ${n} 条消息`));
}

function pumpOlder() {
  if (!S.older.length || !S.follow) { paintOlderChip(); return; }   // 用户在向上翻：暂停
  requestAnimationFrame(() => {
    if (!S.older.length || !S.follow) { paintOlderChip(); return; }
    const t = $("#transcript");
    prependBatch(t);
    t.scrollTop = t.scrollHeight;
    pinnedTop = t.scrollTop;
    if (S.older.length) pumpOlder();
  });
}

async function loadOlderNow() {
  if (!S.older.length) await fetchOlderPage();
  if (!S.older.length) { paintOlderChip(); return; }
  const t = $("#transcript");
  const beforeH = t.scrollHeight, beforeTop = t.scrollTop;
  prependBatch(t);
  t.scrollTop = beforeTop + (t.scrollHeight - beforeH);   // 保持正在看的那几条
  pinnedTop = t.scrollTop;
  paintOlderChip();
}

/** 内存里的更早消息用完了：按当前最早那条的 entryId 向服务端要下一页 */
async function fetchOlderPage() {
  if (S.hist.source !== "file" || !S.hist.older || !S.hist.cursor || S.hist.fetching) return;
  S.hist.fetching = true;
  const btn = $("#olderChip");
  if (btn) btn.textContent = "正在加载更早的消息…";
  try {
    const d = await api(`/api/sessions/messages?path=${encodeURIComponent(S.hist.file)}&limit=${HIST_PAGE}&before=${encodeURIComponent(S.hist.cursor)}`);
    S.older = d.messages || [];
    S.hist.older = d.olderCount || 0;
    S.hist.cursor = d.oldestEntryId || S.hist.cursor;
  } catch (e) {
    toast(`加载更早的消息失败: ${e.message}`, "err");
    if (e.status === 409) { S.hist.older = 0; S.hist.cursor = null; }   // 分支变了，旧游标失效
  } finally {
    S.hist.fetching = false;
  }
}

function prependBatch(t) {
  // S.older 是时间顺序（旧→新）；splice(-150) 取的是靠近已渲染部分的那几条。
  // 这里**不能** reverse：`t.prepend(frag)` 会保留 fragment 内部顺序，
  // 倒过一次就把整批插反——每批最新的那条跳到最上面，看起来像“第一条消息不见了”。
  const batch = S.older.splice(-150);
  const frag = document.createDocumentFragment();
  for (const m of batch) for (const el of renderMessage(m)) frag.append(el);
  $("#olderChip")?.remove();
  t.prepend(frag);                                // 整段贴到顶上，内部旧→新不变
  paintOlderChip();
  scheduleCollapseFloat();
}

function appendMsg(m) {
  const t = $("#transcript");
  clearLoading();
  if (m && !m.timestamp) m.timestamp = Date.now();   // 事件里没给时间就用本地时间
  for (const el of renderMessage(m)) t.append(el);
  scrollToEnd();
  scheduleCollapseFloat();
}

/* ---------------- live streaming ---------------- */
let live = null; // {el, blocks:Map}

function startLive(message = {}) {
  clearLoading();   // 已经有实时内容可看了，载入提示该消失
  const el = msgShell("assistant", `${message.provider || ""}/${message.model || ""}${message.thinkingLevel ? " · " + message.thinkingLevel : ""}`);
  const body = el.querySelector(".body");
  live = { el, body, blocks: new Map(), ts: msgTs(message) || Date.now() };
  liveDirty.clear();
  // 重新接入时 partial 里已经积累了内容，先画出来，再接后续增量
  for (const [i, c] of (message.content || []).entries()) {
    if (c.type === "text") {
      const d = h("div", { html: md(c.text || "") });
      body.append(d);
      live.blocks.set(i, { kind: "text", el: d, text: c.text || "" });
    } else if (c.type === "thinking") {
      const d = h("div.thinking", {}, c.thinking || "");
      body.append(h("details.thinkblock", { "data-btype": "thinking", ...(curBlockPref().thinking !== false ? { open: "" } : {}) }, h("summary.muted", {}, "思考过程", thinkPreviewEl(c.thinking)), d));
      live.blocks.set(i, { kind: "thinking", el: d, text: c.thinking || "" });
    } else if (c.type === "toolCall") {
      const card = toolCardEl(c.name || "tool", c.arguments, c.id, live.ts);
      card.update(JSON.stringify(c.arguments || {}, null, 2), "run");
      body.append(card);
      live.blocks.set(i, { kind: "tool", el: card, card, id: c.id });
    }
  }
  el.querySelector(".who").append(h("span.badge.run", {}, "输出中…"));
  addStamp(el, live.ts);
  $("#transcript").append(el);
  scrollToEnd();
}

function liveUpdate(ev) {
  if (!live) startLive({});
  const i = ev.contentIndex ?? 0;
  let b = live.blocks.get(i);
  const ensure = (kind) => {
    if (b && b.kind === kind) return b;
    let nel, inner;
    if (kind === "text") { nel = h("div", {}); inner = nel; }
    else if (kind === "thinking") {
      // 和历史/重连路径同结构：details + summary，输出中也带“思考过程”标题和折叠开关；
      // 增量写进内层 div（el），不能写 details 否则会把 summary 抹掉
      inner = h("div.thinking", {});
      nel = h("details.thinkblock", { "data-btype": "thinking", ...(curBlockPref().thinking !== false ? { open: "" } : {}) }, h("summary.muted", {}, "思考过程", thinkPreviewEl("")), inner);
    } else { nel = h("div", {}); inner = nel; }
    live.body.append(nel);
    const nb = { kind, el: inner, text: "" };
    if (!b) live.blocks.set(i, nb);   // 同一个 contentIndex 已是别的类型（工具卡）：不顶掉它，另起一块
    return nb;
  };
  switch (ev.type) {
    case "text_start": ensure("text"); break;
    case "text_delta": { const bb = ensure("text"); bb.text += ev.delta || ""; liveDirty.add(bb); paintLive(); break; }
    case "text_end": { const bb = ensure("text"); bb.text = ev.content ?? bb.text; dropLive(bb); bb.el.innerHTML = md(bb.text); break; }
    case "thinking_start": ensure("thinking"); break;
    case "thinking_delta": { const bb = ensure("thinking"); bb.text += ev.delta || ""; liveDirty.add(bb); paintLive(); syncThinkPreview(bb.el); break; }
    case "thinking_end": { const bb = ensure("thinking"); dropLive(bb); bb.el.textContent = ev.content ?? bb.text; syncThinkPreview(bb.el); break; }
    case "toolcall_start": {
      const card = toolCardEl(ev.toolName || "tool", null, ev.id, Date.now());
      live.body.append(card);
      live.blocks.set(i, { kind: "tool", el: card, card, id: ev.id, raw: "", paintAt: null });
      break;
    }
    case "toolcall_delta": {
      // 参数是一段一段流过来的：边流边显示（文件路径、已收到的 content/newText、行数计数），
      // 不然 write 这种“执行只几毫秒”的工具整个过程看上去什么都没有。
      const bb = live.blocks.get(i);
      if (!bb?.card) break;
      bb.raw += ev.delta || "";
      if (bb.paintAt) break;
      bb.paintAt = setTimeout(() => {
        bb.paintAt = null;
        bb.card.setArgs?.(partialArgs(bb.raw), { partial: true });
        bb.card.update("正在接收参数…", "run");
      }, 120);
      break;
    }
    case "toolcall_end": {
      const bb = live.blocks.get(i);
      if (bb?.card) {
        if (bb.paintAt) { clearTimeout(bb.paintAt); bb.paintAt = null; }
        bb.card.setArgs?.(ev.toolCall?.arguments);
        // 参数已进摘要行/命令块，输出区就只说状态，不再把参数 JSON 贴一遍
        bb.card.update("运行中…", "run");
        bb.card.setTs?.(Date.now());
      }
      break;
    }
    default: break;
  }
  scrollToEnd();
}

/* ---------------- pi events ---------------- */
function onPiEvent(ev) {
  try {
    window.__piEvents = window.__piEvents || [];
    window.__piEvents.push(ev.type + (ev.message ? ":" + ev.message.role : ""));
    if (window.__piEvents.length > 800) window.__piEvents.splice(0, 300);
  } catch {}
  switch (ev.type) {
    case "agent_start": setstatus("run"); break;
    case "agent_settled":
      setstatus("idle");
      refreshStats();
      loadSessions().catch(() => {});
      break;
    case "turn_start": break;
    case "turn_end": break;
    case "message_start":
      if (ev.message?.role === "assistant") startLive(ev.message);
      break;
    case "message_update": liveUpdate(ev.assistantMessageEvent || {}); break;
    case "message_end": {
      liveDirty.clear();
      if (live) { live.el.remove(); live = null; }
      if (ev.message) appendMsg(ev.message);
      refreshStats();   // 每条消息完成都刷新统计（tokens/上下文变了），不用等整回合结束
      break;
    }
    case "tool_execution_start": {
      const card = $(`[data-toolcall="${ev.toolCallId}"]`);
      if (!card) appendMsg({ role: "toolResult", toolCallId: ev.toolCallId, toolName: ev.toolName, content: [{ type: "text", text: "运行中…"}], isError: false, timestamp: Date.now() });
      break;
    }
    case "tool_execution_update": {
      const card = $(`[data-toolcall="${ev.toolCallId}"]`);
      const p = textOf(ev.partialResult?.content);
      if (card?.update && p) { card.update(p, "run"); card.setTs?.(Date.now()); }
      break;
    }
    case "tool_execution_end": {
      const card = $(`[data-toolcall="${ev.toolCallId}"]`);
      const blocks = ev.result?.content || [];
      const imgs = imageBlocks(blocks);
      const text = textOf(blocks);
      if (card?.update) {
        card.update(text || (imgs.length ? "（图片结果）" : ""), ev.isError ? "err" : "ok");
        card.setDetails?.(ev.result?.details);
        card.setImages?.(imgs);
        card.setTs?.(Date.now());
      }
      refreshStats();   // 每个工具跑完刷新统计
      break;
    }
    case "queue_update": paintQueue(ev); queueBadgeRefresh(); break;
    case "queue": paintQueue(m.queue || {}); queueBadgeRefresh(); break;
    case "compaction_start": toast(`正在压缩上下文（${ev.reason}）…`); break;
    case "compaction_end": toast(ev.aborted ? "压缩被中止" : ev.errorMessage ? `压缩失败: ${ev.errorMessage}` : "压缩完成", ev.aborted || ev.errorMessage ? "warn" : ""); break;
    case "auto_retry_start":
      toast(`自动重试 ${ev.attempt}/${ev.maxAttempts}（${ev.errorMessage}）`, "warn");
      showRetryButton();
      break;
    case "auto_retry_end":
      toast(ev.success ? "重试成功" : `重试失败: ${ev.finalError || ""}`, ev.success ? "" : "err");
      hideRetryButton();
      break;
    case "session_info_changed": if (S.current) { S.current.sessionName = ev.name || null; paintSessionBar(); } break;
    case "thinking_level_changed": fillThinkingSelect(ev.level); break;
    case "bash_execution_update": {
      const card = document.querySelector(`[data-bash-id="${ev.id}"]`);
      if (card) card.appendOutput(ev.delta || "");
      break;
    }
    case "extension_error": toast(`扩展错误: ${ev.error}`, "err"); break;
    default: break;
  }
}

function showRetryButton() {
  const bar = $("#retryBar");
  bar.classList.remove("hidden");
  if (bar.querySelector("button")) return;
  bar.append(h("span", {}, "自动重试中…"), h("button.btn.sm.danger", { onclick: async () => { try { await S.conn.cmd({ type: "abort_retry" }); toast("已停止自动重试"); } catch (e) { toast(e.message, "err"); } hideRetryButton(); } }, "停止自动重试"));
}
function hideRetryButton() { const b = $("#retryBar"); b.classList.add("hidden"); b.innerHTML = ""; }

/* 引导/追加队列：内容完整列出（长文本包行 + 框内滚动），不截断。
   队列存在 pi 进程里；服务端把最后一次 queue_update 留下来，重新接入时由 hello 送回。 */
let queueState = { steering: [], followUp: [] };
let queueOpen = localStorage.getItem("piweb.queueOpen") !== "0";

// 队列一变，左侧列表的“队列 N”徽标也跟上（防翻，避免每个事件都拉一次列表）
let queueBadgeTimer = null;
function queueBadgeRefresh() {
  clearTimeout(queueBadgeTimer);
  queueBadgeTimer = setTimeout(() => loadSessions().catch(() => {}), 500);
}

function paintQueue(q) {
  queueState = { steering: (q && q.steering) || [], followUp: (q && q.followUp) || [] };
  if (S.current) S.current.queue = queueState;   // 让“关闭进程”的确认能提醒队列会被丢弃
  const panel = $("#queuePanel");
  const items = [
    ...queueState.steering.map((t) => ({ kind: "引导", cls: "steer", text: String(t ?? "") })),
    ...queueState.followUp.map((t) => ({ kind: "追加", cls: "follow", text: String(t ?? "") })),
  ];
  if (!items.length) { panel.classList.add("hidden"); $("#queueList").innerHTML = ""; return; }
  panel.classList.remove("hidden");
  panel.classList.toggle("closed", !queueOpen);
  $("#queueToggleBtn").textContent = queueOpen ? "收起" : "展开";
  const chips = $("#queueChips");
  chips.innerHTML = "";
  if (queueState.steering.length) chips.append(h("span.qp-chip.steer", {}, `引导 ${queueState.steering.length}`));
  if (queueState.followUp.length) chips.append(h("span.qp-chip.follow", {}, `追加 ${queueState.followUp.length}`));
  const list = $("#queueList");
  list.innerHTML = "";
  items.forEach((it, i) =>
    list.append(
      h("div.qp-item." + it.cls, {},
        h("span.qp-kind", {}, it.kind),
        h("span.qp-idx", {}, "#" + (i + 1)),
        h("span.qp-text", {}, it.text),
      ),
    ));
}

/* ---------------- dialogs from extensions ---------------- */
function renderDialog(req) {
  const mid = req.id;
  const respond = (resp) => { closeModal(null); S.conn?.uiRespond(mid, resp); };
  if (req.method === "select") {
    const body = h("div", {}, h("p.muted", {}, req.message || ""), ...(req.options || []).map((o) =>
      h("button.btn", { style: "display:block;width:100%;margin:4px 0;text-align:left", onclick: () => respond({ value: o }) }, o)));
    return openModal({ title: req.title || "请选择", body, actions: [{ label: "取消", onClick: () => respond({ cancelled: true }) }] });
  }
  if (req.method === "confirm") {
    const body = h("div", {}, h("p", {}, req.message || ""));
    return openModal({ title: req.title || "确认", body, actions: [
      { label: "取消", onClick: () => respond({ cancelled: true }) },
      { label: "确定", primary: true, onClick: () => respond({ confirmed: true }) },
      { label: "否", danger: true, onClick: () => respond({ confirmed: false }) },
    ] });
  }
  if (req.method === "input" || req.method === "editor") {
    const body = req.method === "editor"
      ? h("textarea", { id: "mIn", rows: 12 }, req.prefill || "")
      : h("input", { id: "mIn", placeholder: req.placeholder || "", value: req.prefill || "" });
    return openModal({ title: req.title || "请输入", body, actions: [
      { label: "取消", onClick: () => respond({ cancelled: true }) },
      { label: "提交", primary: true, onClick: () => respond({ value: $("#mIn").value }) },
    ] });
  }
  if (req.method === "notify") return toast(`${req.title || ""} ${req.message || ""}`.trim(), req.notifyType === "error" ? "err" : req.notifyType === "warning" ? "warn" : "");
  if (req.method === "set_editor_text") { $("#input").value = req.text || ""; return; }
  if (req.method === "setStatus" || req.method === "setWidget") {
    const st = (S.current && (S.current.uiState ||= {})) || {};
    if (req.method === "setWidget") { if (req.widgetLines) (st.widgets ||= {})[req.widgetKey] = req.widgetLines; else (st.widgets ||= {})[req.widgetKey] = null; }
    else { if (req.statusText) (st.statuses ||= {})[req.statusKey] = req.statusText; else (st.statuses ||= {})[req.statusKey] = null; }
    applyUiState(st);
    return;
  }
  if (req.method === "setTitle") { if (S.current) (S.current.uiState ||= {}).title = req.title; document.title = req.title || "pi-web"; }
  if (req.method === "set_editor_text") { if (S.current) (S.current.uiState ||= {}).editorText = req.text; }
}

/** 扩展状态条 / 标题 / 编辑器预填 */
function applyUiState(st) {
  if (!st) return;
  if (st.title) document.title = st.title;
  if (st.editorText) $("#input").value = st.editorText;
  const lines = [
    ...Object.entries(st.widgets || {}).filter(([, v]) => v).map(([k, v]) => v.join(" | ")),
    ...Object.entries(st.statuses || {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`),
  ];
  const bar = $("#extBar");
  if (!lines.length) { bar.classList.add("hidden"); bar.innerHTML = ""; return; }
  bar.classList.remove("hidden");
  bar.innerHTML = "";
  bar.append(h("div.muted", {}, lines.join("  ·  ")));
}

/* ---------------- composer ---------------- */
function addImage(file) {
  return new Promise((resolve) => {
    const fr = new FileReader();
    fr.onload = () => {
      S.images.push({ type: "image", data: String(fr.result).split(",")[1], mimeType: file.type || "image/png" });
      paintAttach();
      resolve();
    };
    fr.readAsDataURL(file);
  });
}
function paintAttach() {
  const row = $("#attachRow");
  row.innerHTML = "";
  S.images.forEach((img, i) => {
    row.append(h("div.att", {}, h("img", { src: `data:${img.mimeType};base64,${img.data}` }), h("span", {}, img.mimeType), h("button.btn.sm", { onclick: () => { S.images.splice(i, 1); paintAttach(); } }, "×")));
  });
}

async function sendPrompt(kind) {
  const inp = $("#input");
  const text = inp.value;
  if (!S.conn) return toast("请先打开会话", "warn");
  if (!text.trim() && !S.images.length) return;
  const isBash = text.startsWith("!") && !text.slice(1).trim().startsWith("/");
  scrollToEnd(true);   // 自己发了消息，回到最新
  if (isBash) {
    const bashId = "b" + Math.random().toString(36).slice(2, 10);
    const cmd = { type: "bash", command: text.slice(1), id: bashId };
    inp.value = "";
    const card = toolCardEl("bash", { command: cmd.command }, bashId, Date.now());
    card.setAttribute("data-bash-id", bashId);
    { const p = curBlockPref().toolcard; card.open = p != null ? p : true; }
    card.update("", "run");
    const pre = card.querySelector("pre.out");
    card.appendOutput = (d) => { pre.textContent += d; scrollToEnd(); };
    $("#transcript").append(card);
    try {
      const data = await S.conn.cmd(cmd, 300_000);
      card.update((data.output || "") || "(无输出)", data.exitCode ? "err" : "ok");
      card.open = false;
    } catch (e) { card.update(e.message, "err"); }
    return;
  }
  const payload = { type: kind, message: text };
  if (S.images.length) payload.images = S.images;
  if (kind === "prompt") {
    const streaming = S.current?.state?.isStreaming;
    if (streaming) payload.streamingBehavior = "steer";
  }
  inp.value = "";
  S.images = [];
  paintAttach();
  try {
    const data = await S.conn.cmd(payload);
    if (data?.disposition === "handled") toast("命令已被扩展处理");
  } catch (e) {
    toast(`发送失败: ${e.message}`, "err");
    inp.value = text;
  }
}

function wireComposer() {
  const inp = $("#input");
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendPrompt("prompt"); return; }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendPrompt("prompt"); }
    if (e.key === "/" && inp.value === "") setTimeout(() => showCommands(), 0);
    if (e.key === "Tab" && inp.value.startsWith("/")) { e.preventDefault(); acceptCompletion(); }
  });
  inp.addEventListener("input", () => { if (inp.value.startsWith("/")) showCommands(); else $("#cmdHint").textContent = ""; });
  inp.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); files.forEach(addImage); }
  });
  $("#sendBtn").onclick = () => sendPrompt("prompt");
  $("#steerBtn").onclick = () => sendPrompt("steer");
  $("#followupBtn").onclick = () => sendPrompt("follow_up");
  $("#abortBtn").onclick = async () => { try { await S.conn?.cmd({ type: "abort" }); toast("已发送中止"); } catch (e) { toast(e.message, "err"); } };
  $("#clearQueueBtn").onclick = async () => {
    try {
      const d = await S.conn?.cmd({ type: "clear_queue" });
      const rest = [...(d.steering || []), ...(d.followUp || [])];
      if (rest.length) $("#input").value = rest.join("\n");
      paintQueue({});
      toast("已清空队列");
    } catch (e) { toast(e.message, "err"); }
  };
  $("#queueToggleBtn").onclick = () => {
    queueOpen = !queueOpen;
    try { localStorage.setItem("piweb.queueOpen", queueOpen ? "1" : "0"); } catch {}
    paintQueue(queueState);
  };
  $("#queueClearBtn").onclick = () => $("#clearQueueBtn")?.click();
  $("#attachBtn").onclick = () => {
    const f = h("input", { type: "file", accept: "image/*", multiple: true, style: "display:none" });
    document.body.append(f);
    f.onchange = () => { [...f.files].forEach(addImage); f.remove(); };
    f.click();
  };

  // 自动跟随最新消息：向上滚就放开跟随，滚回底部又开启
  const t = $("#transcript");
  let olderAutoAt = 0;
  t.addEventListener("scroll", () => {
    // 只有滚回最底才恢复自动跟随；往上翻哪怕几像素也脱离跟随——
    // 以前用 80px 容差，轻轻上划一下又被判成“在底部”，流式增量立刻把它吸附回去
    const dist = t.scrollHeight - t.scrollTop - t.clientHeight;
    setFollow(dist <= 8);
    pinnedTop = t.scrollTop;      // 以用户现在的位置为下一次贴底的基准
    scheduleCollapseFloat();
    // 往上翻快见底（顶）了：自动接着加载更早的一页——不点芯片也不会“翻到一半就到底”
    if (S.follow || t.scrollTop > 260) return;
    const now = Date.now();
    if (now - olderAutoAt < 500) return;
    olderAutoAt = now;
    loadOlderNow();
  }, { passive: true });
  // 滚轮向上时立即退出跟随（不等 scroll 事件），避免被流式增量抢回去
  t.addEventListener("wheel", (e) => { if (e.deltaY < 0) setFollow(false); }, { passive: true });
  t.addEventListener("keydown", (e) => {
    if (["ArrowUp", "PageUp", "Home"].includes(e.key)) setFollow(false);
  });
  // 点块的 summary：记下这个类型的展开/收起偏好，全类（含以后新渲染的）跟随
  t.addEventListener("click", (e) => {
    const sum = e.target.closest("summary");
    if (!sum) return;
    const d = sum.closest("details[data-btype]");
    if (!d) return;
    if (e.target.closest("button")) return;               // 复制等按钮有自己的处理
    const args = d.querySelector(".args");
    if (args && args.contains(e.target)) {
      // 在参数区选文本/滚动：不收起（捕获阶段那个处理器已经 preventDefault 了默认收起）
      const sel = window.getSelection?.();
      const selecting = sel && !sel.isCollapsed && sel.anchorNode && args.contains(sel.anchorNode);
      if (selecting || args.scrollHeight > args.clientHeight + 2) return;
    }
    // 让这一个块原生收/展；只把偏好记下来，给以后新渲染的同类型块用
    const wasOpen = d.open;
    setBlockPref(d.dataset.btype, !d.open);
    if (wasOpen) requestAnimationFrame(() => revealCollapsed(d));   // 原生 toggle 在默认行为里，下一帧再回滚视口
  });
  // 浮动的“收起当前展开的块”：只给当前正被读的块显示；点它收起当前块，并记偏好给新块
  $("#collapseFloat")?.addEventListener("click", () => {
    const first = collapseFloatList[0];
    if (first) {
      first.open = false;
      setBlockPref(first.dataset.btype, false);
      revealCollapsed(first);
    }
    collapseFloatList = [];
    updateCollapseFloat();
  });
  $("#jumpLatest")?.addEventListener("click", () => scrollToEnd(true));
  paintFollowBtn();
}

let cmdChoices = [];
function showCommands() {
  const q = $("#input").value.slice(1).toLowerCase();
  cmdChoices = S.commands.filter((c) => c.name.toLowerCase().includes(q));
  $("#cmdHint").textContent = cmdChoices.length ? `命令: ${cmdChoices.slice(0, 8).map((c) => "/" + c.name).join(" ")}  (Tab 补全)` : "";
}
function acceptCompletion() {
  if (!cmdChoices.length) return;
  $("#input").value = "/" + cmdChoices[0].name + " ";
  $("#cmdHint").textContent = cmdChoices[0].description || "";
}

/* ---------------- session actions ---------------- */
async function sessionAction(fn, ...args) {
  if (!S.conn) return toast("未连接会话", "warn");
  try { return await fn(...args); } catch (e) { toast(e.message, "err"); }
}

function wireSessionActions() {
  $("#newSessionBtn").onclick = newSessionDialog;
  $("#switchSessionBtn").onclick = () => switchSessionFlow();
  $("#topSession").onclick = () => { if (S.current) switchSessionFlow(); };
  $("#sessionSearch").addEventListener("input", () => { clearTimeout(wireSessionActions._t); wireSessionActions._t = setTimeout(loadSessions, 250); });
  $("#renameBtn").onclick = async () => {
    const name = await ask("重命名会话", { value: S.current?.sessionName || "" });
    if (name === null) return;
    await sessionAction(async () => {
      await S.conn.cmd({ type: "set_session_name", name });
      if (S.current?.sessionFile) await api("/api/sessions/rename", { method: "POST", body: { path: S.current.sessionFile, name } }).catch(() => {});
      S.current.sessionName = name;
      paintSessionBar();
      loadSessions();
    });
  };
  $("#forkBtn").onclick = async () => {
    await sessionAction(async () => {
      const d = await S.conn.cmd({ type: "get_fork_messages" });
      const list = d.messages || [];
      if (!list.length) return toast("没有可 fork 的消息");
      const body = h("div", {}, list.map((m) => h("button.btn", { style: "display:block;width:100%;text-align:left;margin:4px 0", onclick: () => closeModal(m) }, m.text.slice(0, 160))));
      const pick = await openModal({ title: "选择要 fork 的消息", body, actions: [{ label: "取消", onClick: () => closeModal(null) }] });
      if (!pick) return;
      const fr = await S.conn.cmd({ type: "fork", entryId: pick.entryId });
      if (fr?.text) $("#input").value = fr.text;
      toast("已 fork，原文已放入输入框");
      await afterAttach();
    });
  };
  $("#cloneBtn").onclick = () => sessionAction(async () => { await S.conn.cmd({ type: "clone" }); toast("已克隆当前分支到新会话"); await afterAttach(); loadSessions(); });
  $("#treeBtn").onclick = () => sessionAction(async () => {
    const d = await S.conn.cmd({ type: "get_tree" });
    const lines = [];
    const walk = (nodes, depth) => {
      for (const n of nodes || []) {
        const e = n.entry || {};
        const label = e.type === "message" ? `${e.message?.role}: ${String(e.message?.content ?? "").slice(0, 60)}` : e.type;
        lines.push(h(`div.tree-line${e.id === d.leafId ? ".leaf" : ""}`, { style: `padding-left:${depth * 16}px` }, `${e.id === d.leafId ? "● " : "· "}${e.id}  ${label}`));
        walk(n.children, depth + 1);
      }
    };
    walk(d.tree, 0);
    await openModal({ title: "会话分支树（● = 当前位置）", body: h("div", {}, lines), actions: [{ label: "关闭", onClick: () => closeModal(null) }] });
  });
  $("#compactBtn").onclick = async () => {
    const ci = await ask("压缩上下文（可写自定义指令）", { placeholder: "留空即默认压缩", multiline: true });
    if (ci === null) return;
    await sessionAction(async () => {
      toast("正在压缩…");
      const d = await S.conn.cmd({ type: "compact", ...(ci ? { customInstructions: ci } : {}) }, 180_000);
      toast(`压缩完成：${fmtNum(d.tokensBefore)} → ${fmtNum(d.estimatedTokensAfter)} tokens`);
      S.conn.cmd({ type: "get_session_stats" }).then(paintStats).catch(() => {});
    });
  };
  $("#exportBtn").onclick = () => sessionAction(async () => {
    // 导出路径：优先用会话文件同目录；否则用服务报告的会话目录（/api/pi/info）
    const sdir = (S.info?.sessionsDir || "").replace(/\/+$/, "");
    const out = S.current.sessionFile
      ? S.current.sessionFile.replace(/\.jsonl$/, ".html")
      : (sdir ? `${sdir}/piweb-${S.current.id}.html` : null);
    toast("正在导出 HTML…");
    const d = await S.conn.cmd({ type: "export_html", ...(out ? { outputPath: out } : {}) }, 120_000);
    const url = `/api/fs/raw?path=${encodeURIComponent(d.path)}&inline=1`;
    const body = h("div", {},
      h("div.muted", { style: "margin-bottom:6px" }, d.path),
      h("iframe", { src: url, style: "width:100%;height:60vh;border:1px solid var(--border);border-radius:6px;background:#fff" }),
    );
    await openModal({ title: "会话导出", body, width: "min(1100px, 95vw)", actions: [
      { label: "下载 HTML", onClick: () => { location.href = `/api/fs/raw?path=${encodeURIComponent(d.path)}`; } },
      { label: "关闭", primary: true, onClick: () => closeModal(null) },
    ] });
    toast("已导出: " + d.path);
  });
  $("#autoCompactChk").onchange = async (e) => { await sessionAction(async () => { await S.conn.cmd({ type: "set_auto_compaction", enabled: e.target.checked }); toast("自动压缩: " + (e.target.checked ? "开" : "关")); }); };
  $("#autoRetryChk").onchange = async (e) => { await sessionAction(async () => { await S.conn.cmd({ type: "set_auto_retry", enabled: e.target.checked }); toast("自动重试: " + (e.target.checked ? "开" : "关")); }); };
  $("#copyLastBtn").onclick = async () => {
    const t = await sessionAction(async () => (await S.conn.cmd({ type: "get_last_assistant_text" }))?.text || "");
    if (typeof t === "string" && t) {
      const ok = await copyText(t);
      toast(ok ? "已复制助手回复" : "此浏览器环境不允许复制（需要 HTTPS 或 localhost）", ok ? "" : "err");
    }
    else if (t === "") toast("没有助手回复");
  };
  $("#closeSessionBtn").onclick = async () => {
    if (!S.current) return;
    const qn = (S.current.queue?.steering?.length || 0) + (S.current.queue?.followUp?.length || 0);
    if (!confirm(`关闭 pi 进程 ${String(S.current.id).slice(0, 8)}？会话文件会保留。${qn ? `\n\n注意：还有 ${qn} 条引导/追加没执行，关掉进程会把它们丢弃。` : ""}`)) return;
    await api("/api/close", { method: "POST", body: { id: S.current.id } });
    detachSession();
  };
  $("#modelSelect").onchange = async (e) => {
    const [p, ...rest] = e.target.value.split("/");
    if (!p) return;
    await sessionAction(async () => { await S.conn.cmd({ type: "set_model", provider: p, modelId: rest.join("/") }); toast("已切换模型"); await afterAttach(); });
  };
  $("#thinkingSelect").onchange = async (e) => { if (!e.target.value) return; await sessionAction(async () => { await S.conn.cmd({ type: "set_thinking_level", level: e.target.value }); }); };
  $("#steeringSelect").onchange = async (e) => { await sessionAction(async () => { await S.conn.cmd({ type: "set_steering_mode", mode: e.target.value }); }); };
}

/* ---------------- files panel ---------------- */
async function loadFsRoots() {
  S.roots = await api("/api/fs/roots");
  renderWorkspaceOptions();
  const first = (S.roots.workspaces.find((w) => w.exists) || S.roots.workspaces[0])?.path || "";
  const inp = $("#fsRoot");
  const term = $("#termCwd");
  let savedFs = "", savedTerm = "";
  try { savedFs = localStorage.getItem("piweb.fsRoot") || ""; savedTerm = localStorage.getItem("piweb.termCwd") || ""; } catch {}
  if (!inp.value) inp.value = (savedFs && inKnownRoot(savedFs) ? savedFs : "") || first;
  if (!term.value) term.value = (savedTerm && inKnownRoot(savedTerm) ? savedTerm : "") || first;
  S.fsRoot = inp.value;
  const top = $("#topCwd");
  if (top && !top.value && !S.current) top.value = S.fsRoot;   // 开机就把当前工作区显示在顶栏
  renderWsChips();
  await fsList(S.fsRoot);
}

async function fsList(dir) {
  try {
    const d = await api(`/api/fs/list?path=${encodeURIComponent(dir)}`);
    $("#fsPathLabel").textContent = d.path;
    S.fsRoot = d.path;
    const inp = $("#fsRoot");
    if (document.activeElement !== inp) inp.value = d.path;
    try { localStorage.setItem("piweb.fsRoot", d.path); } catch {}
    const tree = $("#fsTree");
    tree.innerHTML = "";
    if (d.parent && d.parent !== d.path) tree.append(h("div.item.up", { onclick: () => fsList(d.parent) }, h("div.t", {}, ".."), h("div.s", {}, d.parent)));
    for (const e of d.entries) {
      const row = h("div.item", { "data-path": e.path, onclick: (ev) => { ev.stopPropagation(); if (e.type === "dir") fsList(e.path); else openFile(e.path); } },
        h("div.t" + (e.type === "dir" ? ".dir" : ""), {}, e.name),
        h("div.meta", {}, e.type === "file" ? h("span", {}, e.sizeText) : null, h("span", {}, fmtTime(e.modified))),
      );
      tree.append(row);
    }
  } catch (e) {
    const tree = $("#fsTree");
    tree.innerHTML = "";
    const msg = e?.message || String(e);
    if (isOutsideError(e)) {
      if (await addWorkspaceFlow(e.data?.path || dir, "该目录不在工作区内")) return fsList(dir);
      tree.append(h("div.empty.error", {}, "无法打开：" + msg));
      return;
    }
    if (isMissingDirError(e)) {
      const p = e.data?.path || dir;
      tree.append(
        h("div.empty.error", {}, "目录不存在：" + p),
        h("div.modal-row", {}, h("button.btn.primary", { onclick: async () => { if (await mkdirFlow(p, "目录不存在")) await fsList(p); } }, "创建这个目录")),
      );
      return;
    }
    tree.append(h("div.empty.error", {}, "无法打开：" + msg));
    toast(msg, "err");
  }
}

async function openFile(path) {
  try {
    const st = await api(`/api/fs/stat?path=${encodeURIComponent(path)}`);
    S.fsCurrentFile = st;
    $("#filePath").textContent = st.path;
    const view = $("#fileView");
    view.innerHTML = "";
    if (st.type === "dir") { view.append(h("div.empty", {}, "目录")); return fsList(path); }
    if (!st.text) {
      view.append(h("div.empty", {}, `二进制文件 ${st.sizeText}`), h("div", { style: "text-align:center" }, h("a.btn", { href: `/api/fs/raw?path=${encodeURIComponent(path)}` }, "下载")));
      S.saveAction = null;
      return;
    }
    const d = await api(`/api/fs/read?path=${encodeURIComponent(path)}`);
    if (/\.(png|jpe?g|gif|webp|svg)$/i.test(path)) {
      view.append(h("img.inline-img", { src: `/api/fs/raw?path=${encodeURIComponent(path)}&inline=1`, style: "max-width:80%" }));
    }
    const ta = h("textarea.code", { spellcheck: "false" }, d.content);
    view.append(h("div.muted", { style: "margin-bottom:6px" }, `${bytes(st.size)}${d.truncated ? "（已截断显示）" : ""}`), ta);
    S.saveAction = async () => {
      await api("/api/fs/write", { method: "POST", body: { path, content: ta.value } });
      toast("已保存 " + path);
    };
  } catch (e) { toast(e.message, "err"); }
}

function wireFilesPanel() {
  const gotoRoot = () => {
    const v = $("#fsRoot").value.trim();
    if (!v) return;
    S.fsRoot = v;
    try { localStorage.setItem("piweb.fsRoot", v); } catch {}
    fsList(v);
  };
  $("#fsGoBtn").onclick = gotoRoot;
  $("#fsRoot").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); gotoRoot(); } });
  $("#fsRoot").addEventListener("change", gotoRoot);
  $("#fileSaveBtn").onclick = () => S.saveAction?.().catch((e) => toast(e.message, "err"));
  $("#fileDownloadBtn").onclick = () => { if (S.fsCurrentFile) location.href = `/api/fs/raw?path=${encodeURIComponent(S.fsCurrentFile.path)}`; };
  $("#fileDeleteBtn").onclick = async () => {
    if (!S.fsCurrentFile || !confirm(`删除 ${S.fsCurrentFile.path} ?`)) return;
    await api("/api/fs/delete", { method: "POST", body: { path: S.fsCurrentFile.path } }).catch((e) => toast(e.message, "err"));
    toast("已删除");
    $("#fileView").innerHTML = "";
    fsList(dirname(S.fsCurrentFile.path));
  };
  $("#fileRenameBtn").onclick = async () => {
    if (!S.fsCurrentFile) return;
    const to = await ask("新的完整路径（可从下拉选子目录）", { value: S.fsCurrentFile.path, suggest: true });
    if (!to) return;
    await api("/api/fs/rename", { method: "POST", body: { from: S.fsCurrentFile.path, to } }).catch((e) => toast(e.message, "err"));
    toast("已重命名");
    fsList(dirname(to));
  };
  $("#fileNewBtn").onclick = async () => {
    const p = await ask("新建文件（完整路径，可从下拉选子目录）", { value: `${$("#fsPathLabel").textContent}/new-file.txt`, suggest: true });
    if (!p) return;
    await api("/api/fs/write", { method: "POST", body: { path: p, content: "" } }).catch((e) => toast(e.message, "err"));
    fsList(dirname(p));
    openFile(p);
  };
  $("#fsMkdirBtn").onclick = async () => {
    const p = await ask("新建目录（完整路径，可从下拉选子目录）", { value: `${$("#fsPathLabel").textContent}/new-dir`, suggest: true });
    if (!p) return;
    await api("/api/fs/mkdir", { method: "POST", body: { path: p } }).catch((e) => toast(e.message, "err"));
    fsList(p);
  };
  $("#fileUpload").addEventListener("change", async (e) => {
    const dir = $("#fsPathLabel").textContent;
    for (const f of e.target.files) {
      try {
        const r = await fetch(`/api/fs/upload?path=${encodeURIComponent(dir + "/" + f.name)}`, { method: "POST", body: f });
        if (!r.ok) throw new Error((await r.json()).error || r.statusText);
        toast(`已上传 ${f.name}`);
      } catch (err) { toast(`上传失败 ${f.name}: ${err.message}`, "err"); }
    }
    e.target.value = "";
    fsList(dir);
  });
  $("#fsSearch").addEventListener("input", () => {
    clearTimeout(fsSearch._t);
    fsSearch._t = setTimeout(async () => {
      const q = $("#fsSearch").value.trim();
      if (!q) return fsList($("#fsPathLabel").textContent);
      const d = await api(`/api/fs/search?path=${encodeURIComponent(S.fsRoot)}&q=${encodeURIComponent(q)}`).catch(() => ({ results: [] }));
      const tree = $("#fsTree");
      tree.innerHTML = "";
      tree.append(h("div.list-title", {}, `搜索 “${q}” (${d.results.length})`));
      for (const r of d.results) {
        tree.append(h("div.item", { onclick: () => (r.type === "dir" ? fsList(r.path) : openFile(r.path)) },
          h("div.t" + (r.type === "dir" ? ".dir" : ""), {}, basename(r.path)), h("div.s", {}, r.path)));
      }
    }, 300);
  });
}

/* ---------------- terminal ---------------- */
function makeTerm(box) {
  const term = new Terminal({ convertEol: false, fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontSize: 13, theme: { background: "#101317" }, scrollback: 5000 });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(box);
  fit.fit();
  return { term, fit };
}

function wsTerm(box, url) {
  const { term, fit } = makeTerm(box);
  const ws = new WebSocket(url);
  ws.binaryType = "arraybuffer";
  const dec = new TextDecoder();
  ws.onopen = () => { term.reset(); sendResize(); setTimeout(() => term.focus(), 100); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "data") term.write(new Uint8Array(Buffer_b64(m.dataB64)));
    else if (m.type === "ready") { term.writeln(`\x1b[90m# ${m.shell} @ ${m.hostname}  (${m.cwd})${m.ptyAvailable ? "" : "  [无 node-pty，使用 script 回退]"}\x1b[0m`); }
    else if (m.type === "error") {
      term.writeln("\x1b[31m" + m.message + "\x1b[0m");
      if (m.code === "outside_workspace" && m.path) {
        setTimeout(async () => { if (await addWorkspaceFlow(m.path, "终端目录不在工作区内")) openLocalTerm(); }, 50);
      } else if (m.code === "missing_dir" && m.path) {
        setTimeout(async () => { if (await mkdirFlow(m.path, "终端目录不存在")) openLocalTerm(); }, 50);
      }
    }
    else if (m.type === "exit") term.writeln(`\x1b[90m# shell 已退出 (code ${m.exitCode})\x1b[0m`);
  };
  ws.onclose = () => term.write("\r\n\x1b[90m[连接已关闭]\x1b[0m");
  const send = (data) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "data", dataB64: b64enc(dec2bytes(data)) }));
  term.onData(send);
  term.onBinary((s) => send(s));
  const sendResize = () => { fit.fit(); ws.readyState === 1 && ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows })); };
  const ro = new ResizeObserver(() => sendResize());
  ro.observe(box);
  return { term, fit, ws, sendResize, dispose: () => { ro.disconnect(); try { ws.send(JSON.stringify({ type: "close" })); } catch {} ws.close(); term.dispose(); } };
}

function Buffer_b64(b64) { return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)); }
function b64enc(u8) {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  return btoa(s);
}
function dec2bytes(str) { const out = new Uint8Array(str.length); for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff; return out; }

function openLocalTerm() {
  const box = $("#terminalBox");
  S.terms.get("local")?.dispose();
  const cwd = $("#termCwd").value.trim() || S.current?.cwd || S.fsRoot || S.roots?.workspaces?.[0]?.path || "";
  $("#termCwd").value = cwd;
  try { localStorage.setItem("piweb.termCwd", cwd); } catch {}
  S.terms.set("local", wsTerm(box, `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws/term?cwd=${encodeURIComponent(cwd)}&cols=100&rows=30`));
  $("#termInfo").textContent = "cwd: " + cwd;
}

/* ---------------- settings ---------------- */
let settingsData = null;
let settingsToken = 0;    // 并发渲染时只让最后一次生效（避免追加出两个区块）
const SETTINGS_SECTIONS = [
  ["runtime", "运行时"],
  ["models", "可用模型"],
  ["settings", "settings.json"],
  ["modelsjson", "models.json"],
  ["packages", "扩展包"],
  ["auth", "凭据状态"],
  ["restart", "鉴权与监听"],
];

async function loadSettings(section) {
  settingsData = settingsData || (await api("/api/pi/info"));
  if (section) S.settingsKey = section;
  if (!S.settingsKey) S.settingsKey = "runtime";
  const nav = $("#settingsNav");
  nav.innerHTML = "";
  nav.append(h("div.list-title", {}, "pi 配置"));
  for (const [k, label] of SETTINGS_SECTIONS) {
    nav.append(h("div.item" + (k === S.settingsKey ? ".active" : ""), { onclick: () => settingsSection(k) }, h("div.t", {}, label)));
  }
  await settingsSection(S.settingsKey, settingsData);
}

function runtimeCard(info) {
  return sectionCard("运行时", h("div.kv", {},
    h("b", {}, "pi 版本"), h("span", {}, String(info.piVersion)),
    h("b", {}, "pi 可执行文件"), h("span", {}, info.piBin),
    h("b", {}, "配置目录"), h("span", {}, info.agentDir),
    h("b", {}, "会话目录"), h("span", {}, info.sessionsDir),
    h("b", {}, "工作区"), wsEditor(info),
    h("b", {}, "监听地址"), h("span", {}, `${location.host}（在 config.json / 命令行中修改后重启）`),
    h("b", {}, "最大并发 pi 进程"), h("span", {}, String(info.maxSessions)),
    h("b", {}, "只读模式"), h("span", {}, info.readOnly ? "开启" : "关闭"),
  ));
}

/** 工作区列表：展示 + 输入添加 + 移除（只限于界面添加的条目） */
function wsEditor(info) {
  const details = info.workspaceDetails || (info.workspaces || []).map((p) => ({ path: p, exists: true, dynamic: false }));
  const list = h("div.ws-list");
  for (const w of details) {
    list.append(h("span.chip" + (w.exists ? "" : ".missing"), { title: `${w.path}（${w.dynamic ? "界面添加" : "配置"}）` },
      w.path,
      w.dynamic && !info.readOnly
        ? h("button.ws-x", {
            title: "移除该工作区",
            onclick: async () => {
              if (!confirm(`从工作区列表移除 ${w.path} ？（只移除界面添加的条目）`)) return;
              try {
                await api("/api/fs/workspace/remove", { method: "POST", body: { path: w.path } });
                await refreshWorkspaces();
                await loadSettings("runtime");
                toast("已移除 " + w.path);
              } catch (e) { toast(e.message, "err"); }
            },
          }, "✕")
        : null,
    ));
  }
  if (info.readOnly) return h("div.ws-edit", {}, list, h("div.muted", { style: "font-size:12px" }, "只读模式下不能修改工作区"));
  const inp = h("input.path-input", { placeholder: "输入目录后添加（支持 ~）", spellcheck: "false", autocomplete: "off" });
  const add = async () => {
    const v = inp.value.trim();
    if (!v) return;
    try {
      const r = await api("/api/fs/workspace/add", { method: "POST", body: { path: v } });
      inp.value = "";
      await refreshWorkspaces();
      await loadSettings("runtime");
      toast(r.note ? `${r.note}（${r.path}）` : `已添加工作区 ${r.path}`);
    } catch (e) { toast(e.message, "err"); }
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
  attachDirSuggest(inp, { apply: false });
  return h("div.ws-edit", {},
    list,
    h("div", { style: "display:flex;gap:6px;flex-wrap:wrap" }, inp, h("button.btn.sm.primary", { onclick: add }, "添加工作区")),
    h("div.muted", { style: "font-size:12px" }, `界面添加的工作区写入 ${info.workspaceStore || "data/workspaces.json"}，重启后仍有效；来自 config.json / --workspace 的条目请在配置里改。`),
  );
}

function sectionCard(title, ...kids) {
  const el = h("section", {}, h("h3", {}, title));
  el.append(...kids.flat());
  return el;
}

async function settingsSection(key, info = settingsData) {
  key = key || "runtime";
  S.settingsKey = key;
  try { localStorage.setItem("piweb.settings", key); } catch {}
  const body = $("#settingsBody");
  const token = ++settingsToken;
  const frag = document.createDocumentFragment();
  const out = { append: (...a) => frag.append(...a) };   // 先建内容，最后一次性换进去
  S.saveAction = null;
  $$("#settingsNav .item").forEach((el) => el.classList.toggle("active", el.querySelector(".t")?.textContent === (SETTINGS_SECTIONS.find(([k]) => k === key) || [null, "运行时"])[1]));
  if (key === "runtime") {
    settingsData = settingsData || (await api("/api/pi/info"));
    out.append(runtimeCard(settingsData));
  } else if (key === "models") {
    const d = await api("/api/pi/models").catch((e) => ({ models: [], error: e.message }));
    const table = h("table.t", {}, h("tr", {}, ["Provider", "Model", "Context", "Max", "Reasoning", "输入", "费用/M"].map((x) => h("th", {}, x))));
    for (const m of d.models || []) {
      table.append(h("tr", {},
        h("td", {}, m.provider), h("td", {}, m.id), h("td", {}, m.contextWindow ?? ""), h("td", {}, m.maxTokens ?? ""),
        h("td", {}, m.reasoning ? "✓" : ""), h("td", {}, (m.input || []).join(",")),
        h("td", {}, m.cost ? `$${m.cost.input}/${m.cost.output}` : "")));
    }
    out.append(sectionCard("可用模型（来自 get_available_models）", table, d.error ? h("div.error", {}, d.error) : null));
  } else if (key === "settings" || key === "modelsjson") {
    const pathName = key === "settings" ? "settings" : "models-config";
    const d = await api(`/api/pi/${pathName}`);
    const ta = h("textarea", { spellcheck: "false" }, d.raw || "{}");
    out.append(sectionCard(`${d.path}${d.exists ? "" : "（不存在）"}${d.error ? " · JSON 解析错误: " + d.error : ""}`, ta,
      h("div.muted", {}, "保存前会校验 JSON，并写入同目录 .bak 备份")));
    S.saveAction = async () => {
      JSON.parse(ta.value);
      await api(`/api/pi/${pathName}`, { method: "PUT", body: { raw: ta.value } });
      toast("已保存 " + d.path);
      settingsData = null;
      loadSettings();
    };
  } else if (key === "packages") {
    const d = await api("/api/pi/packages");
    const pre = h("pre.plain", {}, d.output || "(无扩展包)");
    const src = h("input", { placeholder: "npm:pi-foo 或 ./local-ext.ts" });
    out.append(sectionCard("已安装扩展/资源包 (pi list)", pre, h("div", { style: "display:flex;gap:6px;margin-top:8px" }, src,
      h("button.btn.sm.primary", { onclick: async () => { const r = await api("/api/pi/packages/install", { method: "POST", body: { source: src.value } }); toast(r.output.slice(0, 400)); loadSettings("packages"); } }, "安装"),
      h("button.btn.sm.danger", { onclick: async () => { const r = await api("/api/pi/packages/remove", { method: "POST", body: { source: src.value } }); toast(r.output.slice(0, 400)); loadSettings("packages"); } }, "移除"),
    )));
  } else if (key === "auth") {
    const d = await api("/api/pi/auth");
    const table = h("table.t", {}, h("tr", {}, ["Provider", "Base URL", "状态", "输出"].map((x) => h("th", {}, x))));
    for (const c of d.checks || []) {
      table.append(h("tr", {}, h("td", {}, c.provider), h("td", {}, c.baseUrl), h("td", {}, c.ok ? "✓" : "✗"), h("td", {}, c.output)));
    }
    const envTable = h("table.t", {}, h("tr", {}, ["环境变量", "值（已掩码）"].map((x) => h("th", {}, x))));
    for (const e of d.envKeys || []) envTable.append(h("tr", {}, h("td", {}, e.name), h("td", {}, e.value)));
    out.append(
      sectionCard("Provider 凭据检查 (pi auth check)", table.children.length > 1 ? table : h("div.muted", {}, "models.json 中没有 provider")),
      sectionCard("环境变量中的密钥", envTable.children.length > 1 ? envTable : h("div.muted", {}, "无")),
      h("div.muted", {}, d.note || ""),
    );
  } else if (key === "restart") {
    const st = await api("/api/auth").catch(() => ({}));
    const kv = h("div.kv", {},
      h("b", {}, "鉴权模式"), h("span", {}, ({ auto: "auto（回环 + 受信网段免登录，其他来源需密码）", always: "always（所有来源都要密码）", off: "off（完全不鉴权）" })[st.mode] || st.mode || "?"),
      h("b", {}, "我的来源 IP"), h("span", {}, String(st.clientIp || "?")),
      h("b", {}, "本连接是否要求登录"), h("span", {}, st.required ? "是" : "否"),
      h("b", {}, "受信网段"), h("span", {}, (st.trustedNetworks || []).join(", ") || "—"),
      h("b", {}, "信任 X-Forwarded-For"), h("span", {}, st.trustProxy ? "是（仅当确实在可信反代之后）" : "否"),
    );
    out.append(sectionCard("鉴权", kv,
      h("div.muted", {}, "命令行 --auth auto|always|off、--trusted-networks 127.0.0.0/8,192.168.0.0/16、--trust-proxy、--password；环境变量 PI_WEB_AUTH / PI_WEB_TRUSTED_NETWORKS；config.json 里 auth / trustedNetworks / trustProxy / password。"),
      h("div", { style: "margin-top:8px" }, h("button.btn.sm", { onclick: async () => { await api("/api/logout", { method: "POST" }); location.href = "/"; } }, "退出登录")),
    ));
    out.append(sectionCard("监听地址与端口",
      h("div.kv", {},
        h("b", {}, "当前访问"), h("span", {}, location.host),
        h("b", {}, "命令行"), h("span", {}, "node server.js --host 0.0.0.0 --port 8787 --workspace ~/code"),
        h("b", {}, "环境变量"), h("span", {}, "PI_WEB_HOST PI_WEB_PORT PI_WEB_AUTH PI_WEB_TRUSTED_NETWORKS PI_WEB_PASSWORD PI_WEB_WORKSPACES"),
        h("b", {}, "配置文件"), h("span", {}, "pi-web/config.json（host / port / auth / trustedNetworks / password / workspaces / piBin）"),
      ),
      h("div.muted", {}, "修改后需要重启 pi-web 进程才生效。"),
    ));
  }
  if (token !== settingsToken) return;   // 已有更新的渲染在跑：丢掉这一份
  body.innerHTML = "";                   // 只渲染当前子菜单，不追加
  body.append(frag);
  $("#settingsTitle").textContent = (SETTINGS_SECTIONS.find(([k]) => k === key) || [, "设置"])[1];
  $("#settingsSaveBtn").classList.toggle("hidden", !S.saveAction);
  $("#settingsBody").scrollTop = 0;
}

/* ---------------- tabs ---------------- */
function switchTab(name) {
  S.tab = name;
  $$(".rail-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".panel").forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== name));
  $$(".side-panel").forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== name));
  if (name === "term") { $("#sidebar").style.display = ""; if (!S.terms.get("local")) openLocalTerm(); else S.terms.get("local").fit.fit(); }
  if (name === "files") { S.saveAction = S.fsCurrentFile && S.fsCurrentFile.text ? S.saveAction : null; }
  if (name === "settings") loadSettings();
  if (name === "chat") loadSessions();
  // 手机端：侧栏是抽屉，切到需要侧栏的标签时自动打开
  if (matchMedia("(max-width: 880px)").matches) {
    const wants = name === "files" || name === "settings" || name === "term" || (name === "chat" && !S.current);
    document.body.classList.toggle("nav-open", wants);
  } else closeNav();
}

function closeNav() { document.body.classList.remove("nav-open"); }

function showLogin(info = {}) {
  $("#login").classList.remove("hidden");
  $("#loginHint").textContent =
    info.mode === "always"
      ? "此实例开启了强制鉴权（--auth always），请输入访问密码"
      : info.clientIp
        ? `来源 ${info.clientIp} 不在受信网段（${(info.trustedNetworks || []).join(", ")}），请输入访问密码`
        : "请输入访问密码";
  $("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: $("#loginPassword").value }) });
    if (r.ok) location.reload();
    else $("#loginError").classList.remove("hidden");
  };
}

/* ---------------- boot ---------------- */
async function boot() {
  const a = await api("/api/auth").catch(() => ({ required: false, authorized: true }));
  S.authInfo = a;
  if (a.required && !a.authorized) {
    showLogin(a);
    return;
  }
  $("#app").classList.remove("hidden");
  if (matchMedia("(prefers-color-scheme: dark)").matches) document.documentElement.dataset.theme = "dark";
  $("#themeBtn").onclick = () => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; };

  $$(".rail-btn").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
  wireComposer();
  // 先接上目录下拉：它的 keydown 要排在顶栏工作目录的 Enter 处理之前（否则 Enter 会先切工作区）
  wirePathInputs();
  wireSessionActions();
  wireFilesPanel();
  $("#termNewBtn").onclick = openLocalTerm;
  $("#termOpenBtn").onclick = openLocalTerm;
  $("#termCwd").onchange = openLocalTerm;
  $("#termCwd").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); openLocalTerm(); } });
  $("#termClearBtn").onclick = () => S.terms.get("local")?.term.clear();
  $("#termKillBtn").onclick = () => { S.terms.get("local")?.dispose(); S.terms.delete("local"); };
  $("#settingsSaveBtn").onclick = () => S.saveAction?.().catch((e) => toast(e.message, "err"));

  // 手机端：侧栏抽屉
  $("#menuBtn").onclick = () => document.body.classList.toggle("nav-open");
  $("#navBackdrop").onclick = closeNav;
  // 捕获阶段监听：文件/会话条目里的 stopPropagation 不影响它
  document.addEventListener(
    "click",
    (e) => {
      if (!document.body.classList.contains("nav-open")) return;
      const item = e.target.closest("#sidebar .item");
      if (!item) return;
      // 点条目里的按钮/输入框（打开、下载、重命名、删除、关闭进程、多选复选框）时不要收起侧栏
      if (e.target.closest("button, input, select, a, .cbx, .chip, .actions")) return;
      // 文件树里点“进入目录”时保持抽屉打开；点文件（要看内容）才关闭
      if (item.closest("#fsTree") && item.querySelector(".t.dir")) return;
      closeNav();
    },
    true,
  );
  const tb = $(".topbar");
  const setTopbarH = () => document.documentElement.style.setProperty("--topbar-h", tb.offsetHeight + "px");
  setTopbarH();
  new ResizeObserver(setTopbarH).observe(tb);
  $("#sessionRefreshBtn").onclick = loadSessions;
  $("#dirBtn").onclick = () => dirFlow();
  wireCtxInfo();
  $("#selModeBtn").onclick = toggleSelMode;

  // 顶栏工作目录：回车应用，Esc 回到当前值
  $("#topCwd").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); applyTopCwd(); e.target.blur(); }
    else if (e.key === "Escape") { e.target.value = S.current?.cwd || S.cwdPref || S.fsRoot || ""; e.target.blur(); }
  });
  $("#topCwd").addEventListener("change", () => applyTopCwd());

  switchTab("chat");
  // 先把顶栏画出来（没会话就收起空胶囊），别等下面可能很慢的 /api/pi/info / loadSettings
  paintSessionBar();
  try {
    await Promise.all([loadSessions(), loadFsRoots(), api("/api/pi/info").then((i) => (S.info = i)).catch(() => {}), loadSettings().catch(() => {})]);
  } catch { /* 某个慢接口挂了也不影响顶栏和会话列表 */ }
  setstatus("");
}

boot().catch((e) => { console.error(e); toast("启动失败: " + e.message, "err"); });

// 给界面测试用：把状态和几个纯函数暴露出来（和 __piEvents 一个路数，不影响使用）
window.__S = S;
window.__t = { ...(window.__t || {}), fillThinkingSelect, currentThinkingMap, paintStats, wireCtxInfo, partialArgs, toolCardEl, argsText, argsStats, setBlockPref, onPiEvent, renderMessage, appendMsg };
