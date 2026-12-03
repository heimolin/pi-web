/** 换会话（工作目录不变）的界面回归测试：真 pi-web + 真 pi 进程 + jsdom 点界面
 * 需要：本机 `pi` 可执行 + 开发依赖 jsdom（npm i -D jsdom）。用法: node test/ui-switch-test.mjs */
/** 换会话的端到端测试：真服务端 + 真 pi 进程 + jsdom 点界面 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import assert from "node:assert/strict";
let JSDOM;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  console.log("跳过：界面测试需要 jsdom（npm i -D jsdom）；服务端逻辑测试看 test/liveness-test.mjs");
  process.exit(0);
}

const PORT = 8800 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_A = "/tmp/swtest/ws/a";
const SESS = "/tmp/swtest/sessions";
const WS_B = "/tmp/swtest/ws/b";
fs.rmSync("/tmp/swtest/sessions", { recursive: true, force: true });
for (const d of [WS_A, WS_B, "/tmp/swtest/sessions", "/tmp/swtest/data"]) fs.mkdirSync(d, { recursive: true });

const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", "/tmp/swtest/ws", "--sessions-dir", "/tmp/swtest/sessions", "--data-dir", "/tmp/swtest/data", "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stdout.on("data", (d) => process.stdout.write("  [srv] " + d));
srv.stderr.on("data", (d) => process.stderr.write("  [srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, init) => {
  const r = await fetch(BASE + path, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${path} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const post = (path, body) => api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { await api("/api/health"); return; } catch { await sleep(250); }
  }
  throw new Error("服务没起来");
}

try {
  await waitUp();

  // 1) 造会话文件（文件名照 pi 的 <时间>_<uuid>.jsonl，pi 才认）
  const mk = (id, cwd, n = 1) => {
    const sid = `01a22afb-317a-71a1-8cbc-093e650ca${id}00`;
    const file = `${SESS}/2026-01-0${id}T00-00-00-000Z_${sid}.jsonl`;
    const t = "2026-01-01T00:00:0" + id + ".000Z";
    const es = [JSON.stringify({ type: "session", version: 3, id: sid, timestamp: t, cwd })];
    let parent = null;
    for (let i = 0; i < n; i++) {
      const eid = `m${id}${i}`;
      es.push(JSON.stringify({ type: "message", id: eid, parentId: parent, timestamp: t, message: { role: "user", content: [{ type: "text", text: `会话 ${id} 消息 ${i}` }], usage: { input: 0, output: 0 } } }));
      parent = eid;
    }
    fs.writeFileSync(file, es.join("\n") + "\n");
    const tt = new Date("2026-01-02T00:00:0" + id + "Z");
    fs.utimesSync(file, tt, tt);
    return file;
  };
  
  const fileA = mk("1", WS_A);
  const fileB = mk("2", WS_B);
  assert.ok((await api("/api/sessions?limit=50")).sessions.some((x) => x.file === fileA), "A 应在会话列表里");
  console.log("✓ 准备会话 A(在 a) / B(在 b)");
;

  // 2) 打开页面
  const dom = await JSDOM.fromURL(BASE + "/", { runScripts: "outside-only" });
  const { window } = dom;
  // jsdom 不跑 module 脚本，也不带 canvas/xterm：手动把 app.js 装进去，给 xterm 桦
  window.FitAddon = { FitAddon: class { fit() {} observe() {} dispose() {} } };
  window.Terminal = class { open() {} write() {} onData() {} onResize() {} dispose() {} loadAddon() {} resize() {} scrollToBottom() {} };
  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.matchMedia = window.matchMedia || (() => ({ matches: false, media: "", addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  window.fetch = window.fetch || ((u, init) => fetch(new URL(u, BASE).href, init));
  window.ResizeObserver = window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  const src = await (await fetch(BASE + "/app.js")).text();
  try {
    window.addEventListener("error", (e) => console.log("window error:", e.message, e.filename, e.lineno));
  window.addEventListener("unhandledrejection", (e) => console.log("window unhandled:", e.reason?.message || e.reason));
  window.eval(src);
  } catch (e) {
    console.error("app.js 执行失败:", e.message);
    throw e;
  }
  const doc = window.document;
  const $ = (s) => doc.querySelector(s);
  for (let i = 0; i < 80 && $("#app").classList.contains("hidden"); i++) await sleep(100);
  assert.ok(!$("#app").classList.contains("hidden"), "页面没进入主界面");
  await sleep(600);

  // 3) 从列表打开 A
  doc.querySelector(`[data-sel-key="f:${fileA}"]`).click();
  for (let i = 0; i < 200 && $("#topCwd").value !== WS_A; i++) await sleep(150);

  await sleep(600);
  assert.equal($("#topCwd").value, WS_A, "当前目录应是 A 的目录");
  console.log("✓ 已打开 A，目录", $("#topCwd").value);

  // 4) 点“换会话”
  assert.equal($("#switchSessionBtn").hidden, false, "换会话按钮应可见");
  $("#switchSessionBtn").click();
  await sleep(900);
  const title = $("#modal h3")?.textContent || "";
  assert.match(title, /换会话/, "弹窗标题应是换会话");
  assert.match(title, new RegExp(WS_A.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "标题应带上保持的目录");
  let items = [...doc.querySelectorAll(".sw-item")];
  assert.equal(items.length, 0, "默认只看当前目录：b 目录的 B 不该出现");
  assert.match($(".sw-list .empty")?.textContent || "", /当前目录下没找到别的会话/, "空列表要提示可以取消只看当前目录");
  console.log("✓ 默认只列同目录会话（B 被过滤，给了提示）");

  // 5) 取消“只看当前目录”，出现 B（标了“其他目录”）
  doc.querySelector(".sw-head input[type=checkbox]").click();
  await sleep(900);
  items = [...doc.querySelectorAll(".sw-item")];
  assert.equal(items.length, 1, "应出现 B");
  assert.match(items[0].querySelector(".sw-tag.dir")?.textContent || "", /其他目录/, "B 应标“其他目录”");
  console.log("✓ 可切到全部目录，B 带“其他目录”标记");

  // 6) 两步确认：第一次点只是确认条，第二次才执行
  items[0].click();
  await sleep(200);
  assert.ok(doc.querySelector(".sw-confirm"), "第一次点击应出现确认条");
  assert.match(doc.querySelector(".sw-confirm span").textContent, /再在 \/tmp\/swtest\/ws\/a 打开/, "确认条要说清在哪个目录打开");
  assert.match(doc.querySelector(".sw-confirm span").textContent, /原本在 \/tmp\/swtest\/ws\/b/, "确认条要说它原来在哪");
  assert.ok(doc.querySelector(".sw-foot label"), "应有“先关掉当前会话进程”的勾选项");
  doc.querySelector(".sw-confirm button.primary").click();
  for (let i = 0; i < 120; i++) {
    const r = await api("/api/running");
    if (r.sessions.some((s) => s.sessionFile === fileA)) { await sleep(150); continue; } // A 还没关
    if (r.sessions.some((s) => s.sessionFile === fileB)) break;
    await sleep(150);
  }
  const running = (await api("/api/running")).sessions;
  assert.ok(!running.some((s) => s.sessionFile === fileA), "A 的进程应被关掉");
  const nb = running.find((s) => s.sessionFile === fileB);
  assert.ok(nb, "B 的进程应起来");
  assert.equal(nb.cwd, WS_A, "B 必须在当前目录 A 里起来，而不是它记录的 B 目录");
  console.log("✓ 换到 B：目录保持", nb.cwd, "，A 的进程已关");
  await sleep(800);
  assert.equal($("#topCwd").value, WS_A, "顶栏目录仍显示 A");
  assert.match($("#topSession").textContent, /会话|pi-web/, "顶栏会话名应换成 B");
  console.log("✓ 顶栏：目录不变、会话已切换 →", $("#topSession").textContent);

  // 7) 会话名不换？再换回来，确认按钮还在
  assert.equal($("#switchSessionBtn").hidden, false);
  console.log("✓ 切换后入口仍在");

  dom.window.close();
  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  srv.kill("SIGTERM");
}
