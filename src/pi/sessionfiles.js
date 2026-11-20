import fs from "node:fs";
import path from "node:path";
import { createLineSplitter, shortId, inRoots } from "../util.js";

const cache = new Map();

function* walk(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.isFile() && e.name.endsWith(".jsonl")) yield p;
  }
}

function summarizeLines(file, lines, headerSeen) {
  const info = {
    file,
    id: null,
    cwd: null,
    version: null,
    created: null,
    parentSession: null,
    name: null,
    firstUserMessage: null,
    lastPreview: null,
    messageCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    toolCalls: 0,
    compactions: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    lastEntryId: null,
    lastEntryType: null,
  };
  for (const entry of lines) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.type === "session") {
      info.id = entry.id || null;
      info.cwd = entry.cwd || null;
      info.version = entry.version || 1;
      info.created = entry.timestamp || null;
      info.parentSession = entry.parentSession || null;
      continue;
    }
    if (entry.id) info.lastEntryId = entry.id;
    info.lastEntryType = entry.type || null;
    switch (entry.type) {
      case "session_info":
        if (entry.name) info.name = entry.name;
        break;
      case "message": {
        const m = entry.message || {};
        info.messageCount += 1;
        if (m.role === "user") {
          info.userMessages += 1;
          const text = typeof m.content === "string" ? m.content : (m.content || []).find((c) => c.type === "text")?.text;
          if (text && !info.firstUserMessage) info.firstUserMessage = String(text).slice(0, 300);
          if (text) info.lastPreview = String(text).slice(0, 200);
        } else if (m.role === "assistant") {
          info.assistantMessages += 1;
          const parts = (m.content || []).filter((c) => c.type === "text").map((c) => c.text);
          if (parts.length) info.lastPreview = parts.join(" ").slice(0, 200);
          info.toolCalls += (m.content || []).filter((c) => c.type === "toolCall").length;
          const u = m.usage;
          if (u) {
            info.tokens.input += u.input || 0;
            info.tokens.output += u.output || 0;
            info.tokens.cacheRead += u.cacheRead || 0;
            info.tokens.cacheWrite += u.cacheWrite || 0;
            info.tokens.total += u.totalTokens || 0;
            info.cost += u.cost?.total || 0;
          }
        } else if (m.role === "toolResult") {
          info.toolCalls += 1;
        }
        break;
      }
      case "compaction":
        info.compactions += 1;
        if (entry.usage) info.cost += entry.usage.cost?.total || 0;
        break;
      case "usage":
        if (entry.usage) {
          info.tokens.total += entry.usage.totalTokens || 0;
          info.cost += entry.usage.cost?.total || 0;
        }
        break;
      default:
        break;
    }
  }
  info.cost = Math.round(info.cost * 1e6) / 1e6;
  return info;
}

function readSummary(file, st) {
  const cached = cache.get(file);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.info;
  const lines = [];
  const fd = fs.openSync(file, "r");
  const max = Math.min(st.size, 6 * 1024 * 1024);
  let readBytes = 0;
  try {
    const buf = Buffer.alloc(max);
    readBytes = fs.readSync(fd, buf, 0, buf.length, 0);
    for (const line of buf.toString("utf8", 0, readBytes).split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        lines.push(JSON.parse(t));
      } catch {}
    }
  } finally {
    fs.closeSync(fd);
  }
  const info = summarizeLines(file, lines);
  info.size = st.size;
  info.modified = st.mtimeMs;
  info.truncated = readBytes < st.size;
  cache.set(file, { mtimeMs: st.mtimeMs, size: st.size, info });
  return info;
}

export function sessionGroups(sessionsDir) {
  const groups = [];
  if (!fs.existsSync(sessionsDir)) return groups;
  for (const e of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(sessionsDir, e.name);
    let count = 0;
    try {
      count = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).length;
    } catch {}
    if (count) groups.push({ dirName: e.name, dir, count });
  }
  return groups.sort((a, b) => b.count - a.count);
}

export function listSessions(sessionsDir, { q = "", cwd = "", ws = "", limit = 200 } = {}) {
  if (!fs.existsSync(sessionsDir)) return [];
  const out = [];
  for (const file of walk(sessionsDir)) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    let info;
    try {
      info = readSummary(file, st);
    } catch {
      continue;
    }
    if (cwd && info.cwd !== cwd) continue;
    if (ws && (!info.cwd || !inRoots([ws], info.cwd))) continue;   // 按目录筛（含子目录）
    if (q) {
      const hay = `${info.name || ""} ${info.firstUserMessage || ""} ${info.lastPreview || ""} ${info.id || ""} ${info.cwd || ""}`.toLowerCase();
      if (!hay.includes(q.toLowerCase())) continue;
    }
    out.push(info);
    if (out.length >= limit * 4) break;
  }
  out.sort((a, b) => (b.modified || 0) - (a.modified || 0));
  return out.slice(0, limit);
}

export function readSessionEntries(sessionsDir, file) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(sessionsDir)) || !resolved.endsWith(".jsonl")) {
    const err = new Error("非法会话路径");
    err.status = 400;
    throw err;
  }
  if (!fs.existsSync(resolved)) {
    const err = new Error("会话文件不存在");
    err.status = 404;
    throw err;
  }
  const raw = fs.readFileSync(resolved, "utf8");
  const entries = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      entries.push(JSON.parse(t));
    } catch {}
  }
  return { file: resolved, entries };
}

export function deleteSession(sessionsDir, file) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(sessionsDir)) || !resolved.endsWith(".jsonl")) {
    const err = new Error("非法会话路径");
    err.status = 400;
    throw err;
  }
  if (!fs.existsSync(resolved)) {
    const err = new Error("会话文件不存在");
    err.status = 404;
    throw err;
  }
  fs.unlinkSync(resolved);
  cache.delete(resolved);
  return true;
}

/** Append a session_info entry so offline sessions can be renamed too. */
export function renameSession(sessionsDir, file, name) {
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(sessionsDir)) || !resolved.endsWith(".jsonl")) {
    const err = new Error("非法会话路径");
    err.status = 400;
    throw err;
  }
  if (!fs.existsSync(resolved)) return null;
  const st = fs.statSync(resolved);
  const info = readSummary(resolved, st);
  const entry = {
    type: "session_info",
    id: shortId(),
    parentId: info.lastEntryId,
    timestamp: new Date().toISOString(),
    name: String(name || "").slice(0, 120),
  };
  fs.appendFileSync(resolved, JSON.stringify(entry) + "\n");
  cache.delete(resolved);
  return entry;
}

export function invalidateCache(file) {
  cache.delete(path.resolve(file));
}
