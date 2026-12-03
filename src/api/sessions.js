import fs from "node:fs";
import path from "node:path";
import { send, sendError, safeJoin, expandPath, outsideWorkspaceError, inRoots } from "../util.js";
import { listSessions, sessionGroups, sessionCwds, readSessionEntries, readSessionMessages, readImageBlock, deleteSession, renameSession } from "../pi/sessionfiles.js";

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** 会话文件路径：?id= 取运行中 pi 进程的当前会话文件（避免 fork/clone 后用错文件），否则用 ?path=。 */
function sessionFileFromRequest(url, manager) {
  const id = url.searchParams.get("id") || "";
  if (id) {
    const s = manager.get(id);
    if (!s) {
      const err = new Error("会话进程不存在（可能已回收）");
      err.status = 404;
      throw err;
    }
    const f = s.meta.sessionFile;
    if (!f) {
      const err = new Error("该会话没有会话文件（临时会话）");
      err.status = 404;
      throw err;
    }
    return f;
  }
  return url.searchParams.get("path") || "";
}

export async function handleSessionsApi(req, res, url, ctx) {
  const { cfg, manager } = ctx;
  const seg = url.pathname.replace("/api/sessions", "").replace(/^\//, "");

  try {
    if (url.pathname === "/api/running" && req.method === "GET") {
      return send(res, 200, { sessions: manager.list() });
    }

    if (url.pathname === "/api/launch" && req.method === "POST") {
      const body = await readJson(req);
      let cwd = cfg.workspaces[0];
      if (body.sessionPath) {
        const p = path.resolve(body.sessionPath);
        if (!p.startsWith(path.resolve(cfg.sessionsDir))) {
          const err = new Error("会话路径不在会话目录内");
          err.status = 403;
          throw err;
        }
        const info = readSessionEntries(cfg.sessionsDir, p);
        const header = info.entries.find((e) => e.type === "session");
        // 已经有 pi 进程在跑这个会话（例如另一个标签页）：直接复用，避免同一个会话文件起两个进程
        const existing = manager.list().find((s) => s.sessionFile && path.resolve(s.sessionFile) === p);
        if (existing) return send(res, 200, { session: existing, reused: true });
        // 显式给了 cwd（界面上的“换会话”会带上当前目录）就用它，不再跳回会话记录的目录
        const requested = String(body.cwd || "").trim();
        const fromSession = expandPath(header?.cwd || "");
        if (requested) {
          const t = safeJoin(cfg.workspaces, requested);
          if (!t) {
            const err = new Error(`目录不在工作区内: ${requested}`);
            err.status = 400;
            err.code = "outside_workspace";
            err.path = expandPath(requested) || requested;
            throw err;
          }
          if (!fs.existsSync(t) || !fs.statSync(t).isDirectory()) {
            const err = new Error(`目录不存在: ${t}`);
            err.status = 400;
            err.code = "missing_dir";
            err.path = t;
            throw err;
          }
          cwd = t;
        } else if (fromSession && fs.existsSync(fromSession) && fs.statSync(fromSession).isDirectory()) {
          cwd = fromSession;
        } else {
          const t = safeJoin(cfg.workspaces, fromSession || "");
          if (!t) {
            const err = new Error(
              `会话记录的工作目录不存在: ${header?.cwd || "(无)"}；请提供一个存在的目录（可在界面添加为工作区）`,
            );
            err.status = 400;
            err.code = "outside_workspace";
            err.path = expandPath(body.cwd || "") || header?.cwd || "";
            throw err;
          }
          cwd = t;
        }
        return send(res, 200, { session: await manager.launch({ ...body, cwd, sessionPath: p }) });
      }
      const requested = String(body.cwd || cfg.workspaces[0]);
      const target = safeJoin(cfg.workspaces, requested);
      if (!target) throw outsideWorkspaceError(requested, "在该目录新建会话");
      if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
        const err = new Error(`目录不存在: ${target}`);
        err.status = 400;
        err.code = "missing_dir";
        err.path = target;
        throw err;
      }
      return send(res, 200, { session: await manager.launch({ ...body, cwd: target }) });
    }

    if (url.pathname === "/api/close" && req.method === "POST") {
      const body = await readJson(req);
      const ok = await manager.close(body.id);
      return send(res, ok ? 200 : 404, { ok });
    }

    // 批量操作会话：{ action: "delete" | "close", paths: [...], ids: [...] }
    if (url.pathname === "/api/sessions/batch" && req.method === "POST") {
      const body = await readJson(req);
      const action = body.action;
      const results = [];
      if (action === "delete") {
        if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
        for (const p of (body.paths || []).slice(0, 500)) {
          try {
            for (const s of manager.list()) if (s.sessionFile === path.resolve(p)) await manager.close(s.id);
            deleteSession(cfg.sessionsDir, p);
            results.push({ path: p, ok: true });
          } catch (err) {
            results.push({ path: p, ok: false, error: err.message });
          }
        }
      } else if (action === "close") {
        for (const id of (body.ids || []).slice(0, 500)) {
          try {
            results.push({ id, ok: await manager.close(id) });
          } catch (err) {
            results.push({ id, ok: false, error: err.message });
          }
        }
      } else {
        return send(res, 400, { error: `未知批量操作: ${action}` });
      }
      const done = results.filter((r) => r.ok).length;
      return send(res, 200, { action, done, failed: results.length - done, results });
    }

    if (seg === "" && req.method === "GET") {
      const ws = url.searchParams.get("ws") || "";
      const sessions = listSessions(cfg.sessionsDir, {
        q: url.searchParams.get("q") || "",
        cwd: url.searchParams.get("cwd") || "",
        ws,
        limit: Math.min(Number(url.searchParams.get("limit") || 200), 1000),
      });
      return send(res, 200, {
        sessions,
        groups: sessionGroups(cfg.sessionsDir),
        running: manager.list().filter((s) => !ws || (s.cwd && inRoots([ws], s.cwd))),   // 运行进程也按当前目录筛
        sessionsDir: cfg.sessionsDir,
      });
    }

    // 哪些目录里有会话（给“目录…”入口用：筛列表 / 在其他目录新建会话）
    if (seg === "cwds" && req.method === "GET") {
      return send(res, 200, { cwds: sessionCwds(cfg.sessionsDir, { limit: Math.min(Number(url.searchParams.get("limit") || 1000), 3000) }) });
    }

    if (seg === "entries" && req.method === "GET") {
      const data = readSessionEntries(cfg.sessionsDir, url.searchParams.get("path") || "");
      return send(res, 200, data);
    }

    // 会话历史（不走 pi 进程）：大会话用 get_messages 要几十秒，这里直接读文件，几百毫秒出结果
    if (seg === "messages" && req.method === "GET") {
      const file = sessionFileFromRequest(url, manager);
      const data = readSessionMessages(cfg.sessionsDir, file, {
        limit: Number(url.searchParams.get("limit") || 300),
        before: url.searchParams.get("before") || null,
      });
      return send(res, 200, data);
    }

    // 历史消息里的图片块：不进 JSON，缩略图/预览时现取（长会话的 base64 否则会把响应撑爆）
    if (seg === "image" && req.method === "GET") {
      const file = sessionFileFromRequest(url, manager);
      const img = await readImageBlock(cfg.sessionsDir, file, url.searchParams.get("entry") || "", url.searchParams.get("index") || 0);
      res.writeHead(200, {
        "Content-Type": img.mimeType,
        "Content-Length": img.buf.length,
        "Cache-Control": "private, max-age=3600",
      });
      res.end(img.buf);
      return;
    }

    // 空闲回收的现场：这个会话为什么没被回收 / 活跃 run 有没有找不到唤醒对象
    if (seg === "liveness" && req.method === "GET") {
      return send(res, 200, manager.livenessReport());
    }

    if (seg === "rename" && req.method === "POST") {
      if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
      const body = await readJson(req);
      const target = path.resolve(body.path || "");
      let entry = null;
      let viaSession = false;
      for (const s of manager.list()) {
        if (s.sessionFile === target) {
          try {
            await manager.send(s.id, { type: "set_session_name", name: String(body.name) });
            viaSession = true;
          } catch {}
        }
      }
      if (!viaSession) entry = renameSession(cfg.sessionsDir, target, body.name);
      return send(res, 200, { ok: true, entry, viaSession, note: entry === null && !viaSession ? "会话文件尚未创建" : undefined });
    }

    if (seg === "download" && req.method === "GET") {
      const p = readSessionEntries(cfg.sessionsDir, url.searchParams.get("path") || "").file;
      const st = fs.statSync(p);
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson",
        "Content-Length": st.size,
        "Content-Disposition": `attachment; filename="${encodeURIComponent(path.basename(p))}"`,
      });
      fs.createReadStream(p).pipe(res);
      return;
    }

    if (seg === "" && req.method === "DELETE") {
      if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
      deleteSession(cfg.sessionsDir, url.searchParams.get("path") || "");
      return send(res, 200, { ok: true });
    }

    const err = new Error(`未知端点 ${url.pathname}`);
    err.status = 404;
    throw err;
  } catch (err) {
    return sendError(res, err);
  }
}
