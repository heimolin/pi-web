import { PiRpc } from "./rpc.js";
import { startPartial, applyAssistantEvent } from "./partial.js";
import { RingBuffer, uuid } from "../util.js";

/** Owns the set of live `pi --mode rpc` processes. */
export class PiManager {
  constructor(cfg) {
    this.cfg = cfg;
    this.sessions = new Map(); // id -> { meta, rpc, ring, clients, ... }
    this.gcTimer = null;
  }

  startGc() {
    this.gcTimer = setInterval(() => this.#gc(), 60_000);
    this.gcTimer.unref?.();
  }

  stopGc() {
    if (this.gcTimer) clearInterval(this.gcTimer);
  }

  #gc() {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) {
      const idleMs = now - s.lastActivity;
      // 正在跑任务（busy / partial）的进程不因空闲回收，否则会把任务掉在地上
      if (s.clients.size === 0 && !s.busy && !s.partial && idleMs > this.cfg.idleShutdownMs) {
        console.log(`[pi-web] 回收空闲 pi 进程 ${s.meta.id} (${Math.round(idleMs / 1000)}s)`);
        this.close(s.meta.id);
      }
    }
  }

  list() {
    return [...this.sessions.values()].map((s) => this.publicMeta(s));
  }

  publicMeta(s) {
    return {
      ...s.meta,
      running: s.rpc.running,
      streaming: !!s.partial,
      busy: !!s.busy,
      clientCount: s.clients.size,
      lastActivity: s.lastActivity,
      startedAt: s.startedAt,
      seq: s.ring.seq,
      queue: s.queue || null,
      exit: s.rpc.exited,
      stderrTail: s.rpc.stderrTail.slice(-8),
      state: s.state,
    };
  }

  get(id) {
    return this.sessions.get(id);
  }

  async launch(opts = {}) {
    if (this.sessions.size >= this.cfg.maxSessions) {
      const err = new Error(`已达到最大并发 pi 进程数 (${this.cfg.maxSessions})，请先关闭一些会话`);
      err.status = 429;
      throw err;
    }
    const id = opts.id || uuid();
    const args = [];
    if (opts.sessionPath) args.push("--session", opts.sessionPath);
    if (opts.noSession) args.push("--no-session");
    if (opts.name) args.push("--name", String(opts.name));
    if (opts.provider) args.push("--provider", String(opts.provider));
    if (opts.model) args.push("--model", String(opts.model));
    if (opts.thinking) args.push("--thinking", String(opts.thinking));
    if (Array.isArray(opts.tools) && opts.tools.length) args.push("--tools", opts.tools.join(","));
    if (this.cfg.sessionsDir) args.push("--session-dir", this.cfg.sessionsDir);
    args.push(...(this.cfg.piExtraArgs || []));
    args.push(...(opts.extraArgs || []));

    const rpc = new PiRpc({ cfg: this.cfg, cwd: opts.cwd, args, label: opts.label || id });
    const session = {
      meta: {
        id,
        cwd: opts.cwd,
        label: opts.label || "",
        openedSession: opts.sessionPath || null,
        ephemeral: !!opts.noSession,
      },
      rpc,
      ring: new RingBuffer(this.cfg.eventBuffer),
      partial: null, // 正在流式输出的 assistant 消息（重建副本，供重新接入时补全）
      busy: false,   // agent_start 到 agent_settled 之间：任务在跑，不能被空闲回收
      queue: null,   // 最后一次 queue_update 的完整内容（引导/追加），刷新页面后还能看到
      uiState: { widgets: {}, statuses: {}, title: null, editorText: null },
      clients: new Set(),
      state: null,
      lastActivity: Date.now(),
      startedAt: Date.now(),
    };
    this.sessions.set(id, session);

    rpc.onEvent = (ev) => this.#handleEvent(session, ev);
    rpc.onUiRequest = (rec) => {
      this.#rememberUiState(session, rec);
      this.#broadcast(session, { type: "extension_ui_request", ...rec });
    };
    rpc.onExit = (info) => {
      this.#broadcast(session, { type: "pi_exit", ...info, sessionId: id });
      for (const ws of session.clients) {
        try {
          ws.close(1000, "pi exited");
        } catch {}
      }
      session.clients.clear();
      this.sessions.delete(id);
    };

    await rpc.start();
    // 大会话 pi 启动要几秒（读会话文件），首次 get_state 给足时间，之后按 10s
    await this.refreshState(session, { timeoutMs: 60_000 });
    return this.publicMeta(session);
  }

  async refreshState(session, { timeoutMs = 10_000 } = {}) {
    if (!session.rpc.running) return null;
    try {
      const state = await session.rpc.command({ type: "get_state" }, { timeoutMs });
      session.state = state;
      session.meta.sessionFile = state?.sessionFile || session.meta.sessionFile || null;
      session.meta.sessionId = state?.sessionId || session.meta.sessionId || null;
      session.meta.sessionName = state?.sessionName || null;
      session.meta.model = state?.model ? `${state.model.provider}/${state.model.id}` : null;
      session.meta.thinkingLevel = state?.thinkingLevel || null;
    } catch (err) {
      session.lastError = err.message;
    }
    return session.state;
  }

  #rememberUiState(session, rec) {
    const st = session.uiState;
    switch (rec.method) {
      case "setWidget":
        if (rec.widgetLines) st.widgets[rec.widgetKey] = rec.widgetLines;
        else delete st.widgets[rec.widgetKey];
        break;
      case "setStatus":
        if (rec.statusText) st.statuses[rec.statusKey] = rec.statusText;
        else delete st.statuses[rec.statusKey];
        break;
      case "setTitle":
        st.title = rec.title || null;
        break;
      case "set_editor_text":
        st.editorText = rec.text ?? null;
        break;
      default:
        break;
    }
  }

  #handleEvent(session, ev) {
    session.lastActivity = Date.now();
    const seq = session.ring.push(ev);
    if (ev.type === "message_start" && ev.message?.role === "assistant") {
      session.partial = startPartial(ev.message);
    } else if (ev.type === "message_update") {
      applyAssistantEvent(session.partial, ev.assistantMessageEvent || ev.assistantEvent);
    } else if (ev.type === "message_end") {
      if (ev.message?.role === "assistant") session.partial = null;
    } else if (ev.type === "agent_start") {
      session.busy = true;
    } else if (ev.type === "queue_update") {
      // 事件里带的是完整队列；存下来，页面重新打开时由 hello 一并送回
      session.queue = { steering: ev.steering || [], followUp: ev.followUp || [] };
    } else if (ev.type === "agent_settled") {
      session.busy = false;
      session.partial = null;
    } else if (ev.type === "auto_retry_start" || ev.type === "compaction_start") {
      session.partial = null;
    }
    const known = ["agent_start", "agent_settled", "thinking_level_changed", "session_info_changed", "compaction_end", "auto_retry_end", "turn_end"];
    if (known.includes(ev.type)) {
      if (ev.type === "session_info_changed") session.meta.sessionName = ev.name || null;
      if (ev.type === "thinking_level_changed") session.meta.thinkingLevel = ev.level;
      if (ev.type === "agent_start" || ev.type === "agent_settled") {
        if (session.state) session.state.isStreaming = ev.type === "agent_start";
      }
      this.refreshState(session).then(() => this.#broadcast(session, { type: "state", state: session.state }));
    }
    this.#broadcast(session, { type: "event", seq, event: ev });
  }

  #broadcast(session, msg) {
    const text = JSON.stringify(msg);
    for (const ws of session.clients) {
      if (ws.readyState === 1) ws.send(text);
    }
  }

  attach(id, ws, since = 0) {
    const session = this.sessions.get(id);
    if (!session) return null;
    session.clients.add(ws);
    session.lastActivity = Date.now();
    ws.__piSession = id;
    const replay = session.ring.after(since);
    // 接入时如果正在输出，把重建中的那条消息一并送回去（ring 只存最近 N 个事件，长消息会被丢）
    return { session, replay, uiState: session.uiState, partial: session.partial?.message || null };
  }

  detach(ws) {
    const id = ws.__piSession;
    if (!id) return;
    const session = this.sessions.get(id);
    if (session) session.clients.delete(ws);
    ws.__piSession = null;
  }

  broadcastTo(session, msg) {
    this.#broadcast(session, msg);
  }

  async send(id, cmd) {
    const session = this.sessions.get(id);
    if (!session) {
      const err = new Error("会话进程不存在（可能已回收），请重新打开会话");
      err.status = 404;
      throw err;
    }
    if (!session.rpc.running) {
      const err = new Error(`pi 进程已退出${session.rpc.exited ? ` (code ${session.rpc.exited.code ?? session.rpc.exited.signal})` : ""}`);
      err.status = 502;
      throw err;
    }
    const res = await session.rpc.command(cmd);
    if (cmd?.type === "clear_queue") {
      // pi 会发 queue_update；这里先乐观清空并广播，避免多个标签页里还挂着旧队列
      session.queue = { steering: [], followUp: [] };
      this.#broadcast(session, { type: "queue", queue: session.queue });
    }
    return res;
  }

  respondDialog(id, dialogId, response) {
    const session = this.sessions.get(id);
    if (!session) return false;
    session.rpc.respondDialog(dialogId, response);
    return true;
  }

  async close(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    session.rpc.onExit = () => {};
    this.sessions.delete(id);
    for (const ws of session.clients) {
      try {
        ws.close(1000, "closed");
      } catch {}
    }
    session.clients.clear();
    await session.rpc.close();
    return true;
  }

  async closeAll() {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }
}
