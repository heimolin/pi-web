import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export function uuid() {
  return crypto.randomUUID();
}

export function shortId() {
  return crypto.randomBytes(4).toString("hex");
}

/** Strict JSONL framing: split on LF only (never on U+2028/U+2029). */
export function createLineSplitter(onLine) {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      let line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line.trim()) onLine(line);
    }
  };
}

export class RingBuffer {
  constructor(limit = 400) {
    this.limit = limit;
    this.items = [];
    this.seq = 0;
  }
  push(item) {
    this.seq += 1;
    this.items.push({ seq: this.seq, item });
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit);
    return this.seq;
  }
  after(seq) {
    const idx = this.items.findIndex((x) => x.seq > seq);
    if (idx === -1) return { dropped: this.seq > seq && this.items.length > 0, items: [] };
    const items = this.items.slice(idx);
    return { dropped: items[0].seq > seq + 1, items };
  }
}

export async function readJsonBody(req, limit = 8 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) {
      const err = new Error("请求体过大");
      err.status = 413;
      throw err;
    }
    chunks.push(c);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    const err = new Error("JSON 解析失败");
    err.status = 400;
    throw err;
  }
}

/** Expand ~ / ~/x into an absolute path; returns null for empty input. */
export function expandPath(p) {
  if (typeof p !== "string") return null;
  const s = p.trim();
  if (!s) return null;
  if (s === "~") return path.resolve(os.homedir());
  if (s.startsWith("~/")) return path.resolve(path.join(os.homedir(), s.slice(2)));
  return path.resolve(s);
}

/** True when `abs` is inside one of `roots` (or equal to one). */
export function inRoots(roots, abs) {
  return roots.some((root) => {
    const rel = path.relative(root, abs);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}

/** Resolve a path and make sure it stays inside one of the allowed roots. */
export function safeJoin(roots, p) {
  if (typeof p !== "string" || !roots.length) return null;
  const s = p.trim();
  if (!s) return path.resolve(roots[0]);
  const abs = s.startsWith("/") || s === "~" || s.startsWith("~/") ? expandPath(s) : path.resolve(path.join(roots[0], s));
  return inRoots(roots, abs) ? abs : null;
}

/** 403 error telling the client the path is outside the workspace allowlist. */
export function outsideWorkspaceError(p, action = "访问") {
  const err = new Error(`该路径不在允许的工作区内，无法${action}: ${p}（可在界面点“添加工作区”，或启动时加 --workspace <目录>）`);
  err.status = 403;
  err.code = "outside_workspace";
  err.path = expandPath(p) || p;
  return err;
}

export function inside(p, root) {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function humanBytes(n) {
  if (n === null || n === undefined) return "";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v.toFixed(1)} ${u[i]}`;
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".wasm": "application/wasm",
};
export function guessMime(p) {
  return MIME[path.extname(p).toLowerCase()] || "application/octet-stream";
}

export function isTextFile(p, size) {
  if (size > 4 * 1024 * 1024) return false;
  const ext = path.extname(p).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".zip", ".gz", ".tar", ".pdf", ".wasm", ".so", ".node", ".bin", ".exe"].includes(ext)) return false;
  return true;
}

export function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...headers,
  });
  res.end(payload);
}

export function sendError(res, err) {
  const status = err.status || 500;
  if (status >= 500) console.error("[pi-web]", err);
  const body = { error: err.message || String(err) };
  if (err.code) body.code = err.code;
  if (err.path) body.path = err.path;
  send(res, status, body);
}

export function piChildEnv(cfg) {
  const env = { ...process.env, ...cfg.piEnv };
  // Never leak this process' pi session markers into child pi processes.
  for (const k of [
    "PI_SESSION_ID",
    "PI_SESSION_FILE",
    "PI_PROVIDER",
    "PI_MODEL",
    "PI_REASONING_LEVEL",
    "PI_CODING_AGENT",
    "AI_AGENT",
  ]) {
    delete env[k];
  }
  env.PI_SKIP_VERSION_CHECK = env.PI_SKIP_VERSION_CHECK || "1";
  return env;
}
