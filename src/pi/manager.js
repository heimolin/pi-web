import { PiRpc } from "./rpc.js";
import { startPartial, applyAssistantEvent } from "./partial.js";
import { RingBuffer, uuid } from "../util.js";
import {
  scanAsyncRuns,
  classifyRun,
  sessionIdentityKeys,
  runMatchesSession,
  pendingResultDirs,
  matchPending,
  audit,
  recentAudit,
  livenessRoots,
} from "./liveness.js";

/** Owns the set of live `pi --mode rpc` processes. */
export class PiManager {
  constructor(cfg) {
    this.cfg = cfg;
    this.sessions = new Map(); // id -> { meta, rpc, ring, clients, ... }
    this.gcTimer = null;
    this.liveRuns = [];     // 后台子代理运行状态（pi-subagents 落盘的 status.json）
    this.pendingDirs = [];  // 跑完但还没送达的结果目录
    this.liveScanAt = 0;
  }

  startGc() {
    this.gcTimer = setInterval(() => this.#gc(), 60_000);
    this.gcTimer.unref?.();
  }

  stopGc() {
    if (this.gcTimer) clearInterval(this.gcTimer);
  }

  /** 跑一轮回收判断（定时器和测试都走这里） */
  gcOnce() {
    this.#gc();
  }

  /** pi 子进程看到的环境（config.piEnv 会覆盖），pi-subagents 的临时目录由它决定 */
  #livenessEnv() {
    return this.cfg.piEnv && Object.keys(this.cfg.piEnv).length ? { ...process.env, ...this.cfg.piEnv } : process.env;
  }

  /** 后台子代理状态扫描（15s 缓存；同步读盘，但只读活跃目录，列表刷新不会被它拖慢） */
  #liveScan(now = Date.now(), force = false) {
    if (force || now - this.liveScanAt > 15_000) {
      const env = this.#livenessEnv();
      try {
        this.liveRuns = scanAsyncRuns(env, now);
      } catch {
        this.liveRuns = [];
      }
      try {
        this.pendingDirs = pendingResultDirs(env);
      } catch {
        this.pendingDirs = [];
      }
      this.liveScanAt = now;
    }
    return { runs: this.liveRuns, pendingDirs: this.pendingDirs };
  }

  /**
   * 这个会话还有没有“后台子代理的工作”。后台子代理是脱离会话进程的 runner，
   * 跑完只把唤醒投给启动它的那个 pi 进程；进程被回收，唤醒就永久丢掉。
   * 返回 null 表示该会话无法判断（临时会话）或功能已关。
   */
  liveWorkFor(s, { now = Date.now(), force = false } = {}) {
    if (this.cfg.keepSubagentSessions === false) return null;
    const keys = sessionIdentityKeys(s);
    if (!keys.size) return null;
    const selfPid = s.rpc?.child?.pid || null;
    const { runs: allRuns, pendingDirs } = this.#liveScan(now, force);
    const runs = [];
    for (const run of allRuns) {
      const via = runMatchesSession(run, keys, selfPid);
      if (!via) continue;
      const verdict = classifyRun(run, { now, holdMaxMs: this.cfg.subagentHoldMaxMs });
      if (!verdict.live) continue;
      runs.push({
        runId: run.runId,
        state: run.state,
        agents: run.agents,
        via,
        why: verdict.why,
        pid: run.pid,
        marked: run.marked,
        startedAt: run.startedAt,
        deadlineAt: run.deadlineAt,
      });
    }
    const pending = matchPending(pendingDirs, keys);
    return { runs, pending: pending.count, pendingDetail: pending.found };
  }

  #gc() {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) {
      const idleMs = now - s.lastActivity;
      // 正在跑任务（busy / partial）的进程不因空闲回收，否则会把任务掉在地上。
      // 但“没在输出”不等于“没事干”：挂着后台子代理的会话正是这种状态，
      // 按 busy/partial 判断会恰好回收掉那个等着被唤醒的进程。
      if (s.clients.size === 0 && !s.busy && !s.partial && idleMs > this.cfg.idleShutdownMs) {
        const held = this.liveWorkFor(s, { now });
        const waiting = held ? held.runs.length + held.pending : 0;
        if (waiting > 0) {
          const sig = `${held.runs.map((r) => r.runId).join(",")}|p${held.pending}`;
          if (s.holdSig !== sig) {
            s.holdSig = sig;
            const detail = [
              ...held.runs.map((r) => `${(r.agents && r.agents.join("/")) || r.runId.slice(0, 8)}:${r.state}`),
              held.pending ? `${held.pending} 条结果待送达` : null,
            ].filter(Boolean).join(", ");
            console.log(`[pi-web] 会话 ${s.meta.id} 空闲 ${Math.round(idleMs / 1000)}s，但后台子代理还没结束（${detail}），不回收`);
            audit("hold", { id: s.meta.id, sessionFile: s.meta.sessionFile, runs: held.runs.length, pending: held.pending, idleSeconds: Math.round(idleMs / 1000) });
          }
          continue;
        }
        if (s.holdSig) {
          console.log(`[pi-web] 会话 ${s.meta.id} 的后台子代理都结束了，恢复空闲回收`);
          audit("release", { id: s.meta.id, sessionFile: s.meta.sessionFile });
          s.holdSig = null;
        }
        console.log(`[pi-web] 回收空闲 pi 进程 ${s.meta.id} (${Math.round(idleMs / 1000)}s)`);
        audit("reap", { id: s.meta.id, sessionFile: s.meta.sessionFile, idleSeconds: Math.round(idleMs / 1000) });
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
      liveWork: this.#liveWorkBadge(s),
    };
  }

  /** 列表用的轻量信息：后台子代理数量 + 待送达结果数 */
  #liveWorkBadge(s) {
    const w = this.liveWorkFor(s);
    if (!w || (!w.runs.length && !w.pending)) return null;
    return {
      runs: w.runs.length,
      pending: w.pending,
      states: w.runs.map((r) => `${(r.agents && r.agents.join("/")) || r.runId.slice(0, 8)}:${r.state}`),
    };
  }

  /** 回收判断的现场快照，给 /api/sessions/liveness 用 */
  livenessReport() {
    const now = Date.now();
    this.#liveScan(now, true);
    const sessions = [];
    for (const s of this.sessions.values()) {
      const w = this.liveWorkFor(s, { now });
      sessions.push({
        id: s.meta.id,
        cwd: s.meta.cwd,
        sessionFile: s.meta.sessionFile || s.meta.openedSession || null,
        sessionId: s.meta.sessionId || null,
        pid: s.rpc?.child?.pid || null,
        running: s.rpc.running,
        busy: !!s.busy,
        clientCount: s.clients.size,
        idleSeconds: Math.round((now - s.lastActivity) / 1000),
        held: w ? w.runs : null,
        pendingResults: w ? w.pending : null,
      });
    }
    const live = [];
    for (const run of this.liveRuns) {
      const verdict = classifyRun(run, { now, holdMaxMs: this.cfg.subagentHoldMaxMs });
      if (!verdict.live) continue;
      live.push({
        runId: run.runId,
        state: run.state,
        agents: run.agents,
        sessionId: run.sessionId,
        runnerPid: run.pid,
        ownerPid: run.ownerPid,
        ownerPidAlive: run.ownerPidAlive,
        marked: run.marked,
        startedAt: run.startedAt,
        deadlineAt: run.deadlineAt,
        why: verdict.why,
      });
    }
    return {
      now,
      idleShutdownMs: this.cfg.idleShutdownMs,
      keepSubagentSessions: this.cfg.keepSubagentSessions !== false,
      subagentHoldMaxMs: this.cfg.subagentHoldMaxMs,
      roots: livenessRoots(this.#livenessEnv()),
      sessions,
      liveRuns: live,
      // 不属于任何在跑进程的活跃 run：子代理的活还在，但唤醒对象已经没了（被回收 / 进程被杀）
      orphans: live.filter((r) => !this.#ownerOf(r, now)).map((r) => ({
        runId: r.runId,
        sessionId: r.sessionId,
        state: r.state,
        agents: r.agents,
        runnerPid: r.runnerPid,
        ownerPid: r.ownerPid,
        ownerPidAlive: r.ownerPidAlive,
      })),
      recent: recentAudit(),
    };
  }

  #ownerOf(run, now) {
    for (const s of this.sessions.values()) {
      if (runMatchesSession(run, sessionIdentityKeys(s), s.rpc?.child?.pid || null)) return s.meta.id;
    }
    return null;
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
      // 不是 pi-web 主动关的（close() 会先把 onExit 清空）：崩溃 / 被 OOM 杀 / pi 自己退出。
      // 记下 code/signal，方便区分“被空闲回收”和“被内核杀掉”。
      const held = this.liveWorkFor(session, { force: true });
      console.log(`[pi-web] pi 进程退出 ${id} code=${info?.code ?? "-"} signal=${info?.signal ?? "-"}${held && (held.runs.length || held.pending) ? `（还有 ${held.runs.length} 个后台子代理在跑、${held.pending} 条结果待送达）` : ""}`);
      audit("pi_exit", {
        id,
        sessionFile: session.meta.sessionFile || session.meta.openedSession || null,
        code: info?.code ?? null,
        signal: info?.signal ?? null,
        liveRuns: held ? held.runs.length : null,
        pendingResults: held ? held.pending : null,
      });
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
