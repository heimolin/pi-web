import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { createLineSplitter, shortId, inRoots } from "../util.js";

const cache = new Map();
// 解析过的会话条目（分页、图片取块都会再读同一个文件）；只在文件没变且足够小时复用
const entriesCache = new Map();
const ENTRIES_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const ENTRIES_CACHE_TTL_MS = 15_000;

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

/** 哪些目录里有会话、各多少条、最近一次什么时候：给“按目录筛选 / 在其他目录新建会话”用。 */
export function sessionCwds(sessionsDir, { limit = 1000 } = {}) {
  const map = new Map();
  for (const s of listSessions(sessionsDir, { limit })) {
    if (!s.cwd) continue;
    const e = map.get(s.cwd) || { cwd: s.cwd, count: 0, latest: 0 };
    e.count += 1;
    e.latest = Math.max(e.latest, s.modified || 0);
    map.set(s.cwd, e);
  }
  return [...map.values()].sort((a, b) => b.latest - a.latest);
}

/** 校验会话路径必须落在会话目录里（防止越权读任意 .jsonl）。 */
export function resolveSessionFile(sessionsDir, file) {
  const resolved = path.resolve(String(file || ""));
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
  return resolved;
}

function parseLines(raw) {
  const entries = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      entries.push(JSON.parse(t));
    } catch {}
  }
  return entries;
}

/** 读会话条目；文件没变（mtime+size）时短 TTL 内复用上次结果。 */
function loadEntries(resolved) {
  const st = fs.statSync(resolved);
  const hit = entriesCache.get(resolved);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && Date.now() - hit.at < ENTRIES_CACHE_TTL_MS) return hit.entries;
  const entries = parseLines(fs.readFileSync(resolved, "utf8"));
  if (st.size <= ENTRIES_CACHE_MAX_BYTES) entriesCache.set(resolved, { mtimeMs: st.mtimeMs, size: st.size, entries, at: Date.now() });
  return entries;
}

export function readSessionEntries(sessionsDir, file) {
  const resolved = resolveSessionFile(sessionsDir, file);
  return { file: resolved, entries: loadEntries(resolved) };
}

/* ---------- 由会话文件重建可显示消息（不经过 pi 进程） ----------
   pi 的 get_messages 对大会话要几十秒、响应几十 MB，浏览器等不到就直接显示“还没有消息”。
   这里按 pi 的 context 构建规则（活动分支 + 压缩边界 + context_edit）在本地重建，
   并把图片块换成引用（/api/sessions/image），响应只有文本，几百毫秒就能画出来。 */

/** 从叶子（文件里最后一个带 id 的条目）回溯到根，得到当前分支。 */
function branchFromLeaf(entries) {
  const byId = new Map();
  for (const e of entries) if (e && e.id) byId.set(e.id, e);
  let leaf = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i] && entries[i].id) { leaf = entries[i]; break; }
  }
  const out = [];
  const seen = new Set();
  let cur = leaf;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.push(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return { path: out.reverse(), leafId: leaf ? leaf.id : null };
}

/** 分支上若有压缩条目，用它替换被摘要掉的早期条目（照搬 pi 的 buildContextEntries）。 */
function applyCompaction(path) {
  let compaction = null;
  for (const e of path) if (e.type === "compaction") compaction = e;
  if (!compaction) return path;
  const idx = path.indexOf(compaction);
  if (idx < 0) return path;
  const out = [compaction];
  let keep = false;
  for (let i = 0; i < idx; i++) {
    const e = path[i];
    if (e.id === compaction.firstKeptEntryId) keep = true;
    if (keep && !(e.type === "message" && e.message?.role === "system")) out.push(e);
  }
  out.push(...path.slice(idx + 1));
  return out;
}

function entryTs(entry) {
  const t = Date.parse(entry?.timestamp || "");
  return Number.isFinite(t) ? t : null;
}

/** 这条 entry 会产出几条可显示消息（用于按条数开窗，不实例化整个会话）。 */
function displayCount(entry, edits) {
  if (entry.type === "message") {
    const m = entry.message;
    if (!m || m.role === "system") return 0;
    if (edits.get(entry.id)?.replacement === null) return 0;
    return 1;
  }
  if (entry.type === "compaction" || entry.type === "branch_summary") return 1;
  if (entry.type === "custom_message") return entry.display === false ? 0 : 1;
  return 0;
}

/** 图片块不换引用会让历史响应变成几十 MB；这里换成 { ref }，由 /api/sessions/image 现取。 */
function refImageBlocks(content, entryId) {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const out = content.map((c, i) => {
    if (c && c.type === "image" && typeof c.data === "string") {
      changed = true;
      return { type: "image", mimeType: c.mimeType || "image/png", bytes: c.data.length, ref: { entry: entryId, index: i } };
    }
    return c;
  });
  return changed ? out : content;
}

function entryToMessages(entry, edits) {
  const ts = entryTs(entry);
  const base = { _entryId: entry.id, _ts: ts };
  if (entry.type === "message") {
    let m = entry.message;
    if (!m || m.role === "system") return [];
    const edit = edits.get(entry.id);
    if (edit) {
      if (edit.replacement === null) return [];
      const rep = edit.replacement || {};
      const content = (m.role === "assistant" || m.role === "toolResult") && typeof rep.content === "string"
        ? [{ type: "text", text: rep.content }]
        : (rep.content ?? rep);
      m = { ...m, content };
    }
    return [{ ...m, ...base, content: refImageBlocks(m.content, entry.id) }];
  }
  if (entry.type === "compaction") {
    return [{ role: "compactionSummary", summary: entry.summary || "", tokensBefore: entry.tokensBefore || 0, timestamp: ts, ...base }];
  }
  if (entry.type === "branch_summary") {
    return [{ role: "branchSummary", summary: entry.summary || "", fromId: entry.fromId || null, timestamp: ts, ...base }];
  }
  if (entry.type === "custom_message") {
    if (entry.display === false) return [];
    const content = typeof entry.content === "string" ? [{ type: "text", text: entry.content }] : refImageBlocks(entry.content, entry.id);
    return [{ role: "custom", customType: entry.customType || "", content, display: entry.display !== false, timestamp: ts, ...base }];
  }
  return [];
}

/**
 * 会话历史（供界面直接渲染）：默认只取最近 limit 条，更早的按 before 游标翻页。
 * 返回 { file, messages, olderCount, newerCount, oldestEntryId, newestEntryId, leafId, totalMessages }
 */
export function readSessionMessages(sessionsDir, file, { limit = 300, before = null } = {}) {
  const resolved = resolveSessionFile(sessionsDir, file);
  const entries = loadEntries(resolved);
  const { path: branch, leafId } = branchFromLeaf(entries);
  const ctx = applyCompaction(branch);
  const edits = new Map();
  for (const e of ctx) if (e.type === "context_edit" && e.targetId) edits.set(e.targetId, e);

  const counts = ctx.map((e) => displayCount(e, edits));
  let total = 0;
  for (const c of counts) total += c;

  let end = ctx.length;
  if (before) {
    const i = ctx.findIndex((e) => e.id === before);
    if (i < 0) {
      const err = new Error("分页位置已失效（会话分支变了），请重新打开会话");
      err.status = 409;
      throw err;
    }
    end = i;
  }
  const budget = Math.min(Math.max(Number(limit) || 300, 1), 2000);
  let start = end;
  let shown = 0;
  while (start > 0 && shown + counts[start - 1] <= budget) {
    shown += counts[start - 1];
    start -= 1;
  }
  if (start === end && end > 0) { start = end - 1; shown = counts[end - 1]; }   // 单条就超预算时也给一条

  const messages = [];
  for (let i = start; i < end; i++) messages.push(...entryToMessages(ctx[i], edits));

  let olderCount = 0;
  for (let i = 0; i < start; i++) olderCount += counts[i];
  let newerCount = 0;
  for (let i = end; i < ctx.length; i++) newerCount += counts[i];

  return {
    file: resolved,
    messages,
    olderCount,
    newerCount,
    oldestEntryId: ctx[start]?.id ?? null,
    newestEntryId: ctx[end - 1]?.id ?? null,
    leafId,
    totalMessages: total,
  };
}

/** 按 entry id + 块序号取一个图片块的内容（历史里的图片走这条，不进历史 JSON）。 */
export async function readImageBlock(sessionsDir, file, entryId, index) {
  const resolved = resolveSessionFile(sessionsDir, file);
  if (!entryId) {
    const err = new Error("缺少 entry");
    err.status = 400;
    throw err;
  }
  let entry = null;
  const hit = entriesCache.get(resolved);
  if (hit) entry = hit.entries.find((e) => e && e.id === entryId) || null;
  if (!entry) {
    // 没缓存：流式扫，命中就停；大文件不必整份 parse
    const rl = readline.createInterface({ input: fs.createReadStream(resolved, { encoding: "utf8" }), crlfDelay: Infinity });
    for await (const line of rl) {
      const t = line.trim();
      if (!t || !t.includes(entryId)) continue;
      let e;
      try {
        e = JSON.parse(t);
      } catch {
        continue;
      }
      if (e && e.id === entryId) { entry = e; break; }
    }
    rl.close();
  }
  const blocks = entry?.message?.content ?? entry?.content;
  const block = Array.isArray(blocks) ? blocks[Number(index) || 0] : null;
  if (!block || block.type !== "image" || typeof block.data !== "string") {
    const err = new Error("这个位置没有图片块");
    err.status = 404;
    throw err;
  }
  return { buf: Buffer.from(block.data, "base64"), mimeType: block.mimeType || "image/png" };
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
  entriesCache.delete(resolved);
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
  entriesCache.delete(resolved);
  return entry;
}

export function invalidateCache(file) {
  cache.delete(path.resolve(file));
  entriesCache.delete(path.resolve(file));
}
