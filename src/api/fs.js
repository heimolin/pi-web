import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { send, sendError, safeJoin, humanBytes, guessMime, isTextFile, outsideWorkspaceError } from "../util.js";
import { addWorkspace, removeWorkspace, storePath } from "../workspaces.js";

const SKIP_DIRS = new Set(["node_modules", ".git", ".hg", ".svn", "dist", "build", ".next", "__pycache__", ".cache"]);

function roots(cfg) {
  return [...cfg.workspaces, cfg.sessionsDir];
}

function guardWrite(cfg) {
  if (cfg.readOnly) {
    const err = new Error("只读模式，禁止写操作");
    err.status = 403;
    throw err;
  }
}

function resolvePath(cfg, p, action = "访问") {
  const abs = safeJoin(roots(cfg), p || "");
  if (!abs) throw outsideWorkspaceError(p || "(空)", action);
  return abs;
}

function entryInfo(root, name) {
  const full = path.join(root, name);
  const st = fs.statSync(full);
  return {
    name,
    path: full,
    type: st.isDirectory() ? "dir" : st.isSymbolicLink() ? "link" : "file",
    size: st.size,
    sizeText: humanBytes(st.size),
    modified: st.mtimeMs,
    mode: (st.mode & 0o777).toString(8),
    text: st.isFile() && isTextFile(full, st.size),
  };
}

async function handleUpload(req, res, cfg, url) {
  const target = resolvePath(cfg, url.searchParams.get("path"));
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const max = cfg.uploadMaxBytes;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(target, { flags: "w" });
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > max) {
        const err = new Error(`上传超过上限 ${humanBytes(max)}`);
        err.status = 413;
        out.destroy();
        reject(err);
      }
    });
    req.on("error", reject);
    out.on("error", reject);
    out.on("finish", resolve);
    req.pipe(out);
  });
  const st = fs.statSync(target);
  send(res, 200, { path: target, size: st.size, sizeText: humanBytes(st.size) });
}

export async function handleFs(req, res, url, ctx) {
  const cfg = ctx.cfg;
  const seg = url.pathname.replace("/api/fs/", "");
  try {
    if (seg === "roots") {
      return send(res, 200, {
        workspaces: cfg.workspaces.map((w) => ({
          path: w,
          exists: fs.existsSync(w),
          dynamic: (cfg.dynamicWorkspaces || []).includes(w),
        })),
        sessionsDir: cfg.sessionsDir,
        readOnly: cfg.readOnly,
        workspaceStore: storePath(cfg),
        home: os.homedir(),   // 前端用它把家目录下的路径显示成 ~/xxx，芯片标签更短
      });
    }

    if (seg === "workspace/add" && req.method === "POST") {
      guardWrite(cfg);
      const body = await readJson(req);
      return send(res, 200, addWorkspace(cfg, body.path));
    }

    if (seg === "workspace/remove" && req.method === "POST") {
      guardWrite(cfg);
      const body = await readJson(req);
      return send(res, 200, removeWorkspace(cfg, body.path));
    }

    if (seg === "list") {
      const dir = resolvePath(cfg, url.searchParams.get("path") || cfg.workspaces[0]);
      const st = fs.statSync(dir);
      if (!st.isDirectory()) {
        const err = new Error("不是目录");
        err.status = 400;
        throw err;
      }
      const names = fs.readdirSync(dir);
      const entries = [];
      for (const name of names) {
        try {
          entries.push(entryInfo(dir, name));
        } catch {}
      }
      entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
      return send(res, 200, { path: dir, parent: path.dirname(dir), entries });
    }

    if (seg === "dirs") {
      // 给路径输入框的下拉用：只列目录，按输入前缀过滤
      const raw = String(url.searchParams.get("path") || "").trim();
      const limit = Math.min(Number(url.searchParams.get("limit") || 300), 2000);
      const workspaces = cfg.workspaces.map((w) => ({ path: w, exists: fs.existsSync(w) }));
      if (!raw) return send(res, 200, { path: "", parent: null, prefix: "", entries: [], workspaces });
      const abs = safeJoin(roots(cfg), raw);
      if (!abs) throw outsideWorkspaceError(raw, "列出目录");
      let dir = abs;
      let prefix = "";
      let st = null;
      try {
        st = fs.statSync(abs);
      } catch {}
      if (!st || !st.isDirectory()) { dir = path.dirname(abs); prefix = path.basename(abs); }   // 输入到一半：把末段当前缀
      let names = null;
      try {
        names = fs.readdirSync(dir, { withFileTypes: true });
      } catch (err) {
        if (err.code === "ENOENT" || err.code === "ENOTDIR") {
          const e = new Error(`不存在: ${abs}`);
          e.status = 404;
          e.code = "missing_dir";
          e.path = abs;
          throw e;
        }
        throw err;
      }
      const pl = prefix.toLowerCase();
      const entries = [];
      for (const d of names) {
        if (pl && !d.name.toLowerCase().startsWith(pl)) continue;
        let isDir = d.isDirectory();
        if (!isDir && d.isSymbolicLink()) {
          try {
            isDir = fs.statSync(path.join(dir, d.name)).isDirectory();
          } catch {}
        }
        if (!isDir) continue;
        entries.push({ name: d.name, path: path.join(dir, d.name) });
      }
      // 普通目录在前、隐藏目录在后，字典序；超过 limit 就截断并告知
      entries.sort((a, b) => {
        const ad = a.name.startsWith(".") ? 1 : 0;
        const bd = b.name.startsWith(".") ? 1 : 0;
        return ad - bd || a.name.localeCompare(b.name);
      });
      const truncated = entries.length > limit;
      return send(res, 200, { path: dir, parent: path.dirname(dir), prefix, entries: entries.slice(0, limit), truncated, workspaces });
    }

    if (seg === "stat") {
      const p = resolvePath(cfg, url.searchParams.get("path"));
      const st = fs.statSync(p);
      return send(res, 200, {
        path: p,
        type: st.isDirectory() ? "dir" : "file",
        size: st.size,
        sizeText: humanBytes(st.size),
        modified: st.mtimeMs,
        mode: (st.mode & 0o777).toString(8),
        text: st.isFile() && isTextFile(p, st.size),
      });
    }

    if (seg === "search") {
      const q = (url.searchParams.get("q") || "").toLowerCase();
      const base = resolvePath(cfg, url.searchParams.get("path") || cfg.workspaces[0]);
      const limit = Math.min(Number(url.searchParams.get("limit") || 200), 1000);
      const maxDepth = Math.min(Number(url.searchParams.get("depth") || 6), 12);
      const out = [];
      const stack = [[base, 0]];
      while (stack.length && out.length < limit) {
        const [dir, depth] = stack.pop();
        if (depth > maxDepth) continue;
        let names = [];
        try {
          names = fs.readdirSync(dir);
        } catch {
          continue;
        }
        for (const name of names) {
          if (SKIP_DIRS.has(name)) continue;
          const full = path.join(dir, name);
          let st;
          try {
            st = fs.statSync(full);
          } catch {
            continue;
          }
          if (name.toLowerCase().includes(q)) out.push({ path: full, type: st.isDirectory() ? "dir" : "file", size: st.size });
          if (st.isDirectory()) stack.push([full, depth + 1]);
          if (out.length >= limit) break;
        }
      }
      return send(res, 200, { query: q, results: out });
    }

    if (seg === "read") {
      const p = resolvePath(cfg, url.searchParams.get("path"));
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        const err = new Error("是目录，不能读取");
        err.status = 400;
        throw err;
      }
      const maxBytes = 2 * 1024 * 1024;
      const fd = fs.openSync(p, "r");
      const len = Math.min(st.size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, 0);
      fs.closeSync(fd);
      return send(res, 200, {
        path: p,
        content: buf.toString("utf8"),
        size: st.size,
        sizeText: humanBytes(st.size),
        truncated: st.size > maxBytes,
      });
    }

    if (seg === "raw") {
      const p = resolvePath(cfg, url.searchParams.get("path"));
      const st = fs.statSync(p);
      if (st.isDirectory()) {
        const err = new Error("是目录，不能下载");
        err.status = 400;
        throw err;
      }
      const inline = url.searchParams.get("inline") === "1";
      res.writeHead(200, {
        "Content-Type": guessMime(p),
        "Content-Length": st.size,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${encodeURIComponent(path.basename(p))}"`,
      });
      fs.createReadStream(p).pipe(res);
      return;
    }

    if (seg === "upload") {
      guardWrite(cfg);
      return await handleUpload(req, res, cfg, url);
    }

    if (seg === "write") {
      guardWrite(cfg);
      const body = await readJson(req);
      const p = resolvePath(cfg, body.path);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, String(body.content ?? ""));
      const st = fs.statSync(p);
      return send(res, 200, { path: p, size: st.size, sizeText: humanBytes(st.size) });
    }

    if (seg === "mkdir") {
      guardWrite(cfg);
      const body = await readJson(req);
      const p = resolvePath(cfg, body.path);
      fs.mkdirSync(p, { recursive: true });
      return send(res, 200, { path: p });
    }

    if (seg === "rename") {
      guardWrite(cfg);
      const body = await readJson(req);
      const from = resolvePath(cfg, body.from);
      const to = resolvePath(cfg, body.to);
      fs.renameSync(from, to);
      return send(res, 200, { from, to });
    }

    if (seg === "delete") {
      guardWrite(cfg);
      const body = await readJson(req);
      const p = resolvePath(cfg, body.path);
      const st = fs.statSync(p);
      if (st.isDirectory()) fs.rmSync(p, { recursive: true, force: true });
      else fs.unlinkSync(p);
      return send(res, 200, { path: p, removed: st.isDirectory() ? "dir" : "file" });
    }

    const err = new Error(`未知端点 /api/fs/${seg}`);
    err.status = 404;
    throw err;
  } catch (err) {
    if (err.code === "ENOENT") {
      err.status = 404;
      err.path = err.path || url.searchParams.get("path") || "";
      err.code = "missing_dir";   // 让界面能识别这个错，问“要不要现在创建”
      err.message = `不存在: ${err.path}`;
    }
    return sendError(res, err);
  }
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
