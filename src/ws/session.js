import { send } from "../util.js";

/** /ws/pi/<sessionId> — live bridge to one `pi --mode rpc` process. */
export function handlePiSocket(ws, req, url, ctx) {
  const { manager } = ctx;
  const sessionId = decodeURIComponent(url.pathname.slice("/ws/pi/".length));
  const since = Number(url.searchParams.get("since") || 0);

  const attached = manager.attach(sessionId, ws, since);
  if (!attached) {
    ws.send(JSON.stringify({ type: "error", message: "会话进程不存在（可能已回收），请在会话列表中重新打开" }));
    ws.close(1002, "no such session");
    return;
  }
  const { session, replay, uiState, partial } = attached;
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  ws.send(
    JSON.stringify({
      type: "hello",
      session: manager.publicMeta(session),
      events: replay.items.map((x) => ({ seq: x.seq, event: x.item })),
      dropped: replay.dropped,
      partial,
      uiState,
      pendingDialogs: session.rpc.pendingDialogs(),
    }),
  );
  if (session.state) ws.send(JSON.stringify({ type: "state", state: session.state }));

  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    try {
      if (msg.type === "cmd") {
        const data = await manager.send(sessionId, msg.command || {});
        ws.send(JSON.stringify({ type: "cmd_result", id: msg.id, ok: true, data }));
      } else if (msg.type === "ui_response") {
        manager.respondDialog(sessionId, msg.id, {
          value: msg.value,
          confirmed: msg.confirmed,
          cancelled: !!msg.cancelled,
        });
      } else if (msg.type === "refresh") {
        const state = await manager.refreshState(session);
        ws.send(JSON.stringify({ type: "state", state }));
      } else if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
      }
    } catch (err) {
      ws.send(JSON.stringify({ type: "cmd_result", id: msg.id, ok: false, error: err.message }));
    }
  });

  ws.on("close", () => manager.detach(ws));
  ws.on("error", () => manager.detach(ws));
}

/** Keep dead sockets from accumulating. */
export function startWsHeartbeat(wss) {
  const t = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        try {
          ws.terminate();
        } catch {}
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {}
    }
  }, 30_000);
  t.unref?.();
  return t;
}

export { send };
