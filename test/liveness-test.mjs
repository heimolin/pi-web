/**
 * 空闲回收判断的回归测试：不启动 pi，直接喂假的后台子代理状态文件。
 * 用法: node test/liveness-test.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import assert from "node:assert/strict";
import { PiManager } from "../src/pi/manager.js";

const TMP = fs.mkdtempSync("/tmp/pi-web-liveness-");
process.env.PI_SUBAGENTS_TEMP_ROOT = path.join(TMP, "pi-subagents-test");
const RUNS = path.join(process.env.PI_SUBAGENTS_TEMP_ROOT, "async-subagent-runs");
const RESULTS = path.join(process.env.PI_SUBAGENTS_TEMP_ROOT, "async-subagent-results");
const SESSION_FILE = path.join(TMP, "sessions", "2026-01-01T00-00-00-000Z_deadbeef.jsonl");

const cfg = {
  idleShutdownMs: 1000,
  keepSubagentSessions: true,
  subagentHoldMaxMs: 24 * 60 * 60 * 1000,
  eventBuffer: 10,
};

function freshSession(id) {
  return {
    meta: { id, cwd: TMP, sessionFile: SESSION_FILE, openedSession: SESSION_FILE, sessionId: "deadbeef" },
    rpc: { running: true, exited: null, child: { pid: 424242 }, stderrTail: [] },
    ring: { seq: 0, after: () => [] },
    clients: new Set(),
    busy: false,
    partial: null,
    lastActivity: Date.now() - 10 * 60 * 1000, // 空闲 10 分钟，早过 idleShutdownMs
  };
}

function managerWith() {
  const m = new PiManager(cfg);
  m.closed = [];
  m.close = async (id) => {
    m.closed.push(id);
    m.sessions.delete(id);
    return true;
  };
  m.sessions.set("s1", freshSession("s1"));
  return m;
}

let n = 0;
function writeRun(runId, status, { marker = false, markerAgeMs = 0 } = {}) {
  const dir = path.join(RUNS, runId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "status.json"), JSON.stringify(status));
  if (marker) {
    const mk = path.join(RUNS, ".active-runs", runId);
    fs.mkdirSync(path.dirname(mk), { recursive: true });
    fs.writeFileSync(mk, "");
    if (markerAgeMs) {
      const t = new Date(Date.now() - markerAgeMs);
      fs.utimesSync(mk, t, t);
    }
  }
  return dir;
}
function drop(runId) {
  fs.rmSync(path.join(RUNS, runId), { recursive: true, force: true });
  fs.rmSync(path.join(RUNS, ".active-runs", runId), { force: true });
}
function reset() {
  fs.rmSync(RUNS, { recursive: true, force: true });
  fs.rmSync(RESULTS, { recursive: true, force: true });
  fs.mkdirSync(RUNS, { recursive: true });
}

const alive = process.pid; // 肯定活着的 pid

// 1) 没有后台工作 -> 照常回收
reset();
{
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, ["s1"], "没有后台任务时应该照旧回收");
  console.log(`✓ ${++n} 无后台任务：照常回收`);
}

// 2) 后台子代理在跑（runner pid 活着）-> 不回收
reset();
{
  writeRun("run-a", { state: "running", sessionId: SESSION_FILE, pid: alive, startedAt: Date.now() - 60_000, steps: [{ agent: "worker" }] }, { marker: true });
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, [], "有活跃子代理时不能回收");
  const badge = m.publicMeta(m.sessions.get("s1")).liveWork;
  assert.equal(badge.runs, 1);
  assert.match(badge.states[0], /worker:running/);
  console.log(`✓ ${++n} 子代理在跑：不回收，列表带徽标 ${JSON.stringify(badge.states)}`);
  // 子代理结束后恢复回收
  drop("run-a");
  m.liveScanAt = 0;
  m.gcOnce();
  assert.deepEqual(m.closed, ["s1"], "子代理结束后应该恢复回收");
  console.log(`✓ ${++n} 子代理结束：恢复回收`);
}

// 3) runner pid 已死 -> 不算活跃（别被僵尸状态文件永久占住）
reset();
{
  writeRun("run-b", { state: "running", sessionId: SESSION_FILE, pid: 999999, bootId: "different-boot", startedAt: Date.now() - 60_000 }, { marker: true, markerAgeMs: 20 * 60 * 1000 });
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, ["s1"], "runner 进程已退出且 marker 不新，应该回收");
  console.log(`✓ ${++n} runner 已退出：照样回收`);
}

// 4) 只认 ownerPid（会话 fork 后文件路径变了也能对上）
reset();
{
  writeRun("run-c", { state: "running", sessionId: "/some/other/session.jsonl", pid: alive, completionOwnerProcess: { pid: 424242 }, startedAt: Date.now() - 60_000 }, { marker: true });
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, [], "ownerPid 命中本进程时也要保护");
  console.log(`✓ ${++n} 按 ownerPid 匹配（fork 后路径不同也保护）`);
}

// 5) 跑完但结果没送达 -> 不回收
reset();
{
  writeRun("run-d", { state: "complete", sessionId: SESSION_FILE, pid: 999999, startedAt: Date.now() - 600_000 });
  const key = `~sha256-${crypto.createHash("sha256").update(SESSION_FILE).digest("hex")}`;
  const dir = path.join(RESULTS, "result-pending", key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "run-d.json"), "{}");
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, [], "有结果待送达时不能回收");
  assert.equal(m.liveWorkFor(m.sessions.get("s1")).pending, 1);
  console.log(`✓ ${++n} 结果待送达：不回收`);
}

// 6) paused（等 supervisor 回答）-> 不回收
reset();
{
  writeRun("run-e", { state: "paused", sessionId: SESSION_FILE, pid: alive, startedAt: Date.now() - 300_000 }, { marker: true });
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, [], "paused 且 runner 还活着时不能回收");
  console.log(`✓ ${++n} paused 等回答：不回收`);
}

// 7) 状态文件太老（泄漏保护）-> 不再挡回收
reset();
{
  writeRun("run-f", { state: "running", sessionId: SESSION_FILE, pid: alive, startedAt: Date.now() - 30 * 60 * 60 * 1000 });
  const m = managerWith();
  m.gcOnce();
  assert.deepEqual(m.closed, ["s1"], "超过最长保护时间应该放行");
  console.log(`✓ ${++n} 超过 24h 保护上限：放行回收`);
}

// 8) 关掉开关 -> 回到旧行为
reset();
{
  writeRun("run-g", { state: "running", sessionId: SESSION_FILE, pid: alive, startedAt: Date.now() - 60_000 }, { marker: true });
  const m = new PiManager({ ...cfg, keepSubagentSessions: false });
  m.close = async (id) => m.sessions.delete(id);
  m.closed = [];
  m.close = async (id) => {
    m.closed.push(id);
    m.sessions.delete(id);
    return true;
  };
  m.sessions.set("s1", freshSession("s1"));
  m.gcOnce();
  assert.deepEqual(m.closed, ["s1"], "PI_WEB_KEEP_SUBAGENT_SESSIONS=0 时照旧回收");
  console.log(`✓ ${++n} 开关关闭：保留旧行为`);
}

// 9) 孤儿 run：有活跃子代理但唤醒对象已经不在了
reset();
{
  writeRun("run-h", { state: "running", sessionId: "/gone/session.jsonl", pid: alive, completionOwnerProcess: { pid: 999998 }, startedAt: Date.now() - 60_000 }, { marker: true });
  const m = managerWith();
  const rep = m.livenessReport();
  assert.equal(rep.orphans.length, 1, "应该报告找不到唤醒对象的活跃 run");
  assert.equal(rep.orphans[0].runId, "run-h");
  console.log(`✓ ${++n} 孤儿 run 被点名：${rep.orphans[0].runId}（子代理还活着，唤醒对象没了）`);
  // 顺带确认这个孤儿不影响别的会话
  m.gcOnce();
  assert.deepEqual(m.closed, ["s1"], "不属于本会话的 run 不该影响回收");
  console.log(`✓ ${++n} 无关 run 不挡回收`);
}

// 10) 临时会话（没有会话文件）也能靠 ownerPid 判断
reset();
{
  writeRun("run-i", { state: "running", sessionId: "bare-session-id", pid: alive, completionOwnerProcess: { pid: 424242 }, startedAt: Date.now() - 60_000 }, { marker: true });
  const m = new PiManager(cfg);
  m.close = async (id) => {
    m.closed.push(id);
    m.sessions.delete(id);
    return true;
  };
  m.closed = [];
  const s = freshSession("s2");
  s.meta.sessionFile = null;
  s.meta.openedSession = null;
  s.meta.sessionId = "bare-session-id";
  m.sessions.set("s2", s);
  m.gcOnce();
  assert.deepEqual(m.closed, [], "临时会话按 sessionId/ownerPid 也要保护");
  console.log(`✓ ${++n} 临时会话（不写盘）也能保护`);
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n全部通过（${n} 项）`);
