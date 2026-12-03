import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 会话“还活着”的判断：pi-subagents 的后台子代理是脱离主会话进程的 runner，
 * 跑完只把通知投递给启动它的那个 pi 进程。主会话进程被空闲回收，唤醒就永久丢了
 * （子代理的活没丢，丢的是通知）。所以回收前必须问一句：这个会话还有后台任务在跑吗？
 *
 * 判断依据一律用磁盘上的运行状态，不用事件流量：长时间安静的子代理几乎不发事件。
 *  目录约定（$TMPDIR/pi-subagents-开头的那个临时目录下）：
 *   async-subagent-runs/<runId>/status.json —— state / sessionId / pid
 *   async-subagent-runs/.active-runs/<runId> —— queued|running 时存在的空 marker
 *   async-subagent-results/result-pending/<会话键>/ —— 跑完但还没送达的结果
 */

const ACTIVE_STATES = new Set(["queued", "running"]);
const STATUS_MAX_BYTES = 4 * 1024 * 1024; // 单个 status.json 读到这里为止，再大只按 marker 判断
const MAX_RUN_DIRS = 400;                 // 每次扫描最多看多少个 run 目录（按最近改动排序）
const IDLE_DIR_MS = 6 * 60 * 60 * 1000;   // 没有 active marker 的目录，超过这个时间不去读 status
const RESPAWN_GRACE_MS = 3 * 60 * 1000;   // runner pid 没了但 marker 很新：等 reconciler 收尾
const PAUSED_HOLD_MS = 60 * 60 * 1000;    // paused（等 supervisor 回复）最多这么久的宽限

let bootIdCache;
/** 本机 boot id：status.json 里记的 pid 只在同一次开机内有效。 */
function hostBootId() {
  if (bootIdCache === undefined) {
    try {
      bootIdCache = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    } catch {
      bootIdCache = "";
    }
  }
  return bootIdCache;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function mtime(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function readJsonSafe(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** pi-subagents 的临时根目录：$PI_SUBAGENTS_TEMP_ROOT，或 TMPDIR 下所有 pi-subagents-* 。 */
function tempRoots(env) {
  const direct = String(env.PI_SUBAGENTS_TEMP_ROOT || "").trim();
  if (direct) return [path.resolve(direct)];
  const tmp = env.TMPDIR || os.tmpdir();
  let names = [];
  try {
    names = fs.readdirSync(tmp, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  return names.filter((n) => n.startsWith("pi-subagents-")).map((n) => path.join(tmp, n));
}

export function livenessRoots(env = process.env) {
  return tempRoots(env).map((r) => ({
    temp: r,
    runs: path.join(r, "async-subagent-runs"),
    results: path.join(r, "async-subagent-results"),
  })).filter((r) => isDir(r.runs) || isDir(r.results));
}

function activeRunIds(runsRoot) {
  const ids = new Set();
  try {
    for (const e of fs.readdirSync(path.join(runsRoot, ".active-runs"), { withFileTypes: true })) {
      if (e.isFile()) ids.add(e.name);
    }
  } catch {
    // 没有索引目录就退回逐个读 status.json
  }
  return ids;
}

function agentsOf(status) {
  const out = [];
  for (const step of status?.steps || []) {
    if (typeof step?.agent === "string") out.push(step.agent);
    for (const p of step?.parallel || []) if (typeof p?.agent === "string") out.push(p.agent);
    if (out.length >= 4) break;
  }
  return out;
}

/** 扫一遍所有后台子代理的运行状态。同步读盘，但只读 marker 命中或最近改动过的目录。 */
export function scanAsyncRuns(env = process.env, now = Date.now()) {
  const runs = [];
  for (const root of livenessRoots(env)) {
    if (!isDir(root.runs)) continue;
    const markers = activeRunIds(root.runs);
    let names;
    try {
      names = fs.readdirSync(root.runs);
    } catch {
      continue;
    }
    const dirs = names.filter((n) => !n.startsWith(".") && isDir(path.join(root.runs, n)));
    dirs.sort((a, b) => mtime(path.join(root.runs, b)) - mtime(path.join(root.runs, a)));
    for (const runId of dirs.slice(0, MAX_RUN_DIRS)) {
      const dir = path.join(root.runs, runId);
      const marked = markers.has(runId);
      const statusPath = path.join(dir, "status.json");
      let st = null;
      try {
        st = fs.statSync(statusPath);
      } catch {
        continue;
      }
      const statusAgeMs = now - st.mtimeMs;
      if (!marked && statusAgeMs > IDLE_DIR_MS) continue;
      const status = st.size <= STATUS_MAX_BYTES ? readJsonSafe(statusPath) : null;
      runs.push({
        runId,
        dir,
        marked,
        markerAgeMs: marked ? Math.max(0, now - mtime(path.join(root.runs, ".active-runs", runId))) : null,
        statusAgeMs,
        statusTooBig: st.size > STATUS_MAX_BYTES,
        state: typeof status?.state === "string" ? status.state : "unknown",
        sessionId: typeof status?.sessionId === "string" ? status.sessionId : null,
        agents: status ? agentsOf(status) : [],
        pid: num(status?.pid),
        ownerPid: num(status?.completionOwnerProcess?.pid),
        ownerPidAlive: num(status?.completionOwnerProcess?.pid) ? pidAlive(status.completionOwnerProcess.pid) : null,
        bootId: typeof status?.bootId === "string" ? status.bootId : null,
        startedAt: num(status?.startedAt),
        deadlineAt: num(status?.deadlineAt),
      });
    }
  }
  return runs;
}

/**
 * 这个 run 还算不算“在跑”。优先信 runner pid（安静的长工具调用里 lastUpdate 是旧的），
 * 文件年龄只作为没有 pid 时的兜底，并且窗口给得很宽。
 */
export function classifyRun(run, { now = Date.now(), holdMaxMs = 24 * 60 * 60 * 1000 } = {}) {
  const boot = hostBootId();
  const sameBoot = !run.bootId || !boot || run.bootId === boot;
  const ageMs = run.startedAt ? now - run.startedAt : run.statusAgeMs;
  if (run.startedAt && now - run.startedAt > holdMaxMs) {
    return { live: false, why: `跑了 ${Math.round((now - run.startedAt) / 3600000)}h，超过最长保护，不再挡回收` };
  }
  if (ACTIVE_STATES.has(run.state)) {
    if (run.pid != null) {
      if (sameBoot && pidAlive(run.pid)) return { live: true, why: `state=${run.state}，runner pid ${run.pid} 还活着` };
      if (run.markerAgeMs != null && run.markerAgeMs < RESPAWN_GRACE_MS) {
        return { live: true, why: `runner pid ${run.pid} 不在，marker 才 ${Math.round(run.markerAgeMs / 1000)}s，等 reconcile 收尾` };
      }
      return { live: false, why: `state=${run.state}，但 runner pid ${run.pid} 已退出` };
    }
    const fallback = run.markerAgeMs ?? run.statusAgeMs;
    if (fallback < holdMaxMs) {
      return { live: true, why: `state=${run.state}，没记 pid，按文件新鲜度判断（${Math.round(fallback / 1000)}s）` };
    }
    return { live: false, why: `state=${run.state}，没 pid 且状态文件太旧` };
  }
  if (run.state === "paused") {
    // 子代理用 contact_supervisor 求助时 run 会停在 paused；reconcile 写 complete/failed 之前别回收
    if (run.pid != null && sameBoot && pidAlive(run.pid)) return { live: true, why: "paused，runner 进程还在（多半在等人回答）" };
    if (run.markerAgeMs != null && run.markerAgeMs < PAUSED_HOLD_MS) {
      return { live: true, why: `paused，marker ${Math.round(run.markerAgeMs / 1000)}s 前还在，等 reconcile` };
    }
    return { live: false, why: "paused 且没有活跃 runner" };
  }
  if (run.state === "unknown") {
    if (run.statusTooBig) return { live: run.markerAgeMs != null, why: "status.json 太大没读，按 active marker 判断" };
    return { live: false, why: "读不到状态" };
  }
  return { live: false, why: `state=${run.state}` };
}

/** 一个运行中的 pi 进程对应的会话标识：会话文件路径（原样 + 绝对化）和会话 id。 */
export function sessionIdentityKeys(s) {
  const keys = new Set();
  const file = s?.meta?.sessionFile || s?.meta?.openedSession;
  if (file) {
    keys.add(file);
    keys.add(path.resolve(file));
  }
  if (s?.meta?.sessionId) keys.add(s.meta.sessionId);
  return keys;
}

/** run 属于这个会话吗？ownerPid 命中本进程是最强的证据（完成通知就是投给它的）。 */
export function runMatchesSession(run, keys, selfPid) {
  if (selfPid && run.ownerPid === selfPid) return "ownerPid";
  if (!run.sessionId) return null;
  if (keys.has(run.sessionId)) return "sessionId";
  if (run.sessionId.endsWith(".jsonl") && keys.has(path.resolve(run.sessionId))) return "sessionId";
  return null;
}

/** 跑完了但还没送到主会话的结果目录（result-pending/<会话键>/），全扫一次给多个会话复用。 */
export function pendingResultDirs(env = process.env) {
  const out = [];
  for (const root of livenessRoots(env)) {
    if (!isDir(root.results)) continue;
    const dir = path.join(root.results, "result-pending");
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      let n = 0;
      try {
        n = fs.readdirSync(path.join(dir, e.name)).length;
      } catch {}
      if (n) out.push({ segment: e.name, count: n });
    }
  }
  return out;
}

/** 会话对应的 result-pending 目录名：原样、~sha256-<hex>、URI 编码（旧写法）都试。 */
export function pendingSegmentKeys(keys) {
  const segments = new Set();
  for (const k of keys) {
    segments.add(k);
    segments.add(`~sha256-${crypto.createHash("sha256").update(k).digest("hex")}`);
    try {
      segments.add(encodeURIComponent(k));
    } catch {}
  }
  return segments;
}

/** 这个会话有多少条“跑完但没送达”的结果 */
export function matchPending(dirs, keys) {
  const segments = pendingSegmentKeys(keys);
  const found = dirs.filter((d) => segments.has(d.segment));
  return { count: found.reduce((s, d) => s + d.count, 0), found };
}

// 回收/退出决策的环形日志：journald 常常是 volatile，重启就没证据了，这里留一份在内存里
// 供 /api/sessions/liveness 查，好区分“被 pi-web 回收”还是“被内核 OOM 杀掉”。
const AUDIT_MAX = 80;
const auditLog = [];
export function audit(type, detail) {
  auditLog.push({ ts: Date.now(), type, ...detail });
  if (auditLog.length > AUDIT_MAX) auditLog.splice(0, auditLog.length - AUDIT_MAX);
}
export function recentAudit() {
  return [...auditLog];
}
