/** 工具卡片的改动统计（write 行数 / edit ±行数）回归测试
 *  需要：本机 `pi` 可执行 + 开发依赖 jsdom。用法: node test/ui-stats-test.mjs */
let JSDOM;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  console.log("跳过：界面测试需要 jsdom（npm i -D jsdom）");
  process.exit(0);
}
import { spawn } from "node:child_process";
import fs from "node:fs";
import assert from "node:assert/strict";
let window;

const PORT = 8970 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = "/tmp/piweb-stats";
const SESS = `${ROOT}/sessions`, WS = `${ROOT}/ws`;

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [WS, SESS, `${ROOT}/data`]) fs.mkdirSync(d, { recursive: true });
const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", WS, "--sessions-dir", SESS, "--data-dir", `${ROOT}/data`, "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write("[srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { await sleep(200); } }

  const sid = "01a22afb-317a-71a1-8cbc-093e650cac31";
  const file = `${SESS}/2026-01-01T00-00-00-000Z_${sid}.jsonl`;
  const t = (n) => `2026-01-01T00:00:0${n}.000Z`;
  const CONTENT = "第一行\n第二行\n第三行\n第四行\n第五行\n";      // 6 行（末尾换行算一行）
  const DIFF = [
    "     ...",
    "- 10   旧的一行",
    "+ 10   新内容 a",
    "+ 11   新内容 b",
    "+ 12   新内容 c",
    "  13   上下文行",
  ].join("\n");
  const es = [
    { type: "session", version: 3, id: sid, timestamp: t(0), cwd: WS },
    { type: "message", id: "u1", parentId: null, timestamp: t(1), message: { role: "user", content: [{ type: "text", text: "改文件" }], usage: { input: 0, output: 0 } } },
    { type: "message", id: "aw", parentId: "u1", timestamp: t(2), message: { role: "assistant", provider: "local", model: "t", content: [{ type: "toolCall", id: "w1", name: "write", arguments: { path: "/tmp/a.md", content: CONTENT } }], usage: { input: 1, output: 1 }, stopReason: "toolUse" } },
    { type: "message", id: "rw", parentId: "aw", timestamp: t(3), message: { role: "toolResult", toolCallId: "w1", toolName: "write", content: [{ type: "text", text: "Successfully wrote to /tmp/a.md" }], isError: false } },
    { type: "message", id: "ae", parentId: "rw", timestamp: t(4), message: { role: "assistant", provider: "local", model: "t", content: [{ type: "toolCall", id: "e1", name: "edit", arguments: { path: "/tmp/b.md", edits: [{ oldText: "旧的一行", newText: "新内容 a\n新内容 b\n新内容 c" }] } }], usage: { input: 1, output: 1 }, stopReason: "toolUse" } },
    { type: "message", id: "re", parentId: "ae", timestamp: t(5), message: { role: "toolResult", toolCallId: "e1", toolName: "edit", content: [{ type: "text", text: "已编辑 /tmp/b.md" }], details: { diff: DIFF, patch: "", firstChangedLine: 10 }, isError: false } },
    // 还在跑的 edit：没有结果，只能按参数估算
    { type: "message", id: "ae2", parentId: "re", timestamp: t(6), message: { role: "assistant", provider: "local", model: "t", content: [{ type: "toolCall", id: "e2", name: "edit", arguments: { path: "/tmp/c.md", edits: [{ oldText: "x", newText: "1\n2\n3" }] } }], usage: { input: 1, output: 1 }, stopReason: "toolUse" } },
  ];
  fs.writeFileSync(file, es.map((x) => JSON.stringify(x)).join("\n") + "\n");

  // 服务端得把 details 带出来（历史里也要能算 ± 行数）
  const hist = await (await fetch(`${BASE}/api/sessions/messages?path=${encodeURIComponent(file)}&limit=50`)).json();
  const tr = hist.messages.find((m) => m.role === "toolResult" && m.toolCallId === "e1");
  assert.ok(tr?.details?.diff, "服务端历史要保留 toolResult.details（里面有 diff）");
  console.log("✓ 历史里保留了 edit 的 details.diff");

  const dom = await JSDOM.fromURL(BASE + "/", { runScripts: "outside-only" });
  ({ window } = dom);
  const doc = window.document;
  window.Terminal = class { open() {} write() {} onData() {} onResize() {} dispose() {} loadAddon() {} };
  window.FitAddon = { FitAddon: class { fit() {} observe() {} dispose() {} } };
  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
  window.fetch = window.fetch || ((u, i) => fetch(new URL(u, BASE).href, i));
  window.ResizeObserver = window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  window.eval(await (await fetch(BASE + "/app.js")).text());
  for (let i = 0; i < 80 && doc.querySelector("#app").classList.contains("hidden"); i++) await sleep(100);
  await sleep(500);
  doc.querySelector(`[data-sel-key="f:${file}"]`).click();
  for (let i = 0; i < 200 && !doc.querySelector('.toolcard[data-toolcall="e1"] .stat'); i++) await sleep(150);

  const w1 = doc.querySelector('.toolcard[data-toolcall="w1"]');
  const s1 = w1.querySelector(".stat");
  assert.ok(s1, "write 卡片要有统计");
  assert.equal(s1.textContent.trim(), "6 行");
  assert.match(s1.title, /写入 6 行 \/ \d+ 字节/);
  console.log(`✓ write：摘要行直接显示「${s1.textContent.trim()}」（${s1.title}）`);

  const e1 = doc.querySelector('.toolcard[data-toolcall="e1"]');
  const s2 = e1.querySelector(".stat");
  assert.ok(!e1.querySelector(".stat.est"), "有结果后估算徽章要被实际值替换");
  assert.match(s2.querySelector(".add").textContent, /^\+3$/);
  assert.match(s2.querySelector(".del").textContent, /^−1$/);
  assert.match(s2.title, /实际改动：新增 3 行、删除 1 行/);
  console.log(`✓ edit（已完成）：显示实际 ${s2.querySelector(".add").textContent} ${s2.querySelector(".del").textContent}，来自 pi 的 diff`);

  const e2 = doc.querySelector('.toolcard[data-toolcall="e2"]');
  const s3 = e2.querySelector(".stat.est");
  assert.ok(s3, "还在跑的 edit 要有估算徽章");
  assert.match(s3.querySelector(".add").textContent, /^\+3$/);
  assert.match(s3.querySelector(".del").textContent, /^−1$/);
  assert.match(s3.querySelector(".note").textContent, /1 处/);
  assert.match(s3.title, /按参数估算/);
  console.log(`✓ edit（执行中）：按参数估算显示 ${s3.textContent.trim()}，tooltip 说明会被实际 diff 校准`);

  // 命令行仍然是主角：统计只是徽章
  assert.match(w1.querySelector(".args").textContent, /^\/tmp\/a\.md/);
  assert.match(w1.querySelector(".args").textContent, /content（\d+ 字）:/);
  console.log("✓ 参数行照旧完整（路径 + content 全文），统计只是右上角徽章");


  // ---- 流式阶段：pi 用 toolcall_delta 一段段推参数，边流就要边有信息 ----
  // 只取 app.js 里那几个纯函数（不执行 app.js 的顶层初始化，免得第二份 websocket/定时器把测试挂住）
  const probe = await (await fetch(BASE + "/app.js")).text();
  const from = probe.indexOf("/* 展开前要折起来的文本");
  const to = probe.indexOf("function renderMessage(");
  assert.ok(from > 0 && to > from, "app.js 里要能切出参数统计这一段（改了注释或顺序就同步这里）");
  const body = probe.slice(from, to) + "\n;return { partialArgs, toolCardEl, argsText };";
  // h() / fmtStamp() 的等价实现（toolCardEl 需要它们）
  const hStub = (tag, attrs, ...kids) => {
    const [name, ...cls] = String(tag).split(".");
    const el = doc.createElement(name || "div");
    for (const c of cls) el.classList.add(c);
    if (attrs && !(attrs instanceof window.Node) && typeof attrs === "object") {
      for (const [k, v] of Object.entries(attrs)) {
        if (typeof v === "function") el.addEventListener(k.replace(/^on/, ""), v);
        else if (k === "html") el.innerHTML = v;
        else if (v != null) el.setAttribute(k, String(v));
      }
    } else if (attrs != null) kids.unshift(attrs);
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof window.Node ? kid : doc.createTextNode(String(kid)));
    }
    return el;
  };
  const { partialArgs: pArgs, toolCardEl: mkCard } =
    new Function("h", "fmtStamp", "copyText", "toast", "window", body)(hStub, (t) => (t ? new Date(t).toISOString() : ""), async () => true, () => {}, window);
  assert.ok(pArgs && mkCard, "app.js 里的 partialArgs / toolCardEl 要能取到");

  // 一段写了一半的 write 参数（JSON 还没闭合）
  const frag = '{"path": "/root/pi-web/public/ap' +
    '"content": "line one\nline two\nline three\n还写到一半的第四';
  const got = pArgs(frag);
  assert.equal(got.path, "/root/pi-web/public/ap");
  assert.match(got.content || "", /line one/);
  assert.match(got.content || "", /第四$/);
  console.log(`✓ partialArgs：JSON 没闭合也能抠出 path(${got.path}) 和已收到的 content（${(got.content || "").split("\n").length} 行）`);

  // 卡片在流式阶段就该显示内容片段 + ≈ 行数
  const card = mkCard("write", null, "stream1", Date.now());
  card.setArgs(pArgs(frag), { partial: true });
  const st = card.querySelector(".stat");
  assert.ok(st && card.querySelector(".stat.est"), "流式中要有估算统计");
  assert.match(st.textContent, /^≈\d+ 行$/);
  assert.match(card.querySelector(".args").textContent, /line one/);
  assert.match(card.querySelector(".args").textContent, /content（\d+ 字）:/);
  assert.match(st.title, /已收到（还在流）/);
  console.log(`✓ write 流式中：参数区已贴出收到的内容片段，统计显示「${st.textContent.trim()}」`);

  // edit 流式中：凑出当前这一块 + 已见处数
  const efrag = '{"path": "/x/y.js", "edits": [{"oldText": "aaa", "newText": "1\n2\n3"}, {"oldText": "bbb", "newText": "9\n8';
  const ea = pArgs(efrag);
  assert.ok(Array.isArray(ea.edits) && ea._editsSeen === 2, `edit 流式中凑出 edits 并数到 2 处（实得 ${ea._editsSeen}）`);
  const card2 = mkCard("edit", null, "stream2", Date.now());
  card2.setArgs(ea, { partial: true });
  assert.match(card2.querySelector(".stat").textContent, /≈\+2/);   // 只流到 "9\n8" 两处，就该算 2 行
  assert.match(card2.querySelector(".stat").textContent, /2 处/);
  assert.match(card2.querySelector(".args").textContent, /── 1 ──\n旧:\nbbb\n新:\n9/);
  assert.doesNotMatch(card2.querySelector(".args").textContent, /_editsSeen/, "内部标记不该漏进参数区");
  console.log(`✓ edit 流式中：显示「${card2.querySelector(".stat").textContent.trim()}」并贴出正在写的 newText`);

  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  // jsdom 里 app.js 的 startClock 等定时器会让进程挂住；post-close 的异步任务也会报 document 已销毁
  process.on("unhandledRejection", () => {});
  window?.close?.();
  srv.kill("SIGTERM");
  await sleep(150);
  process.exit(process.exitCode || 0);
}
