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
import { readFileSync } from "node:fs";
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
    // 两条已完成的 assistant 消息，带 durationMs + output：平均吞吐 =(100+200)/((2000+4000)/1000)=50 tok/s
    { type: "message", id: "as1", parentId: "ae2", timestamp: t(7), message: { role: "assistant", provider: "local", model: "t", content: [{ type: "text", text: "第一段回复" }], usage: { input: 5, output: 100 }, durationMs: 2000, stopReason: "stop" } },
    { type: "message", id: "as2", parentId: "as1", timestamp: t(8), message: { role: "assistant", provider: "local", model: "t", content: [{ type: "text", text: "第二段回复" }], usage: { input: 5, output: 200 }, durationMs: 4000, stopReason: "stop" } },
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



  // ---- 直接用页面里 boot 过的那份 app.js：把要测的函数显式挂到 window 上再调用 ----
  // （app.js 是 window.eval 跑的，顶层 function 不会自动进 window；只挂这几个，别改 app.js）
  // 挂之前先确认服务端给的这份就是最新的（缓存/旧副本会让断言指向一份不存在的实现）
  const served = await (await fetch(`${BASE}/app.js`)).text();
  assert.ok(served.includes("ctx-card") && served.includes("keyOk"),
    "服务端给的 app.js 不是最新版（缺 ctx-card/keyOk）——重启 pi-web 或清缓存");
  window.eval(`;window.__t = { paintStats, wireCtxInfo, partialArgs, toolCardEl, argsText, argsStats, speedTokPerSec: () => speedTokPerSec() };`);
  const { partialArgs: pArgs, toolCardEl: mkCard, wireCtxInfo, paintStats } = window.__t;
  assert.ok(pArgs && mkCard && wireCtxInfo && paintStats, "页面里要能取到这几个函数（改了名字就同步这里）");
  // ---- 统计卡片：胶囊上看不全的数字，点一下全在（手机端就是靠这个）----
  const stats = { contextUsage: { percent: 37.4, tokens: 74800, contextWindow: 200000 },
    tokens: { input: 61234, output: 8901, cacheRead: 23456, total: 93591 }, cost: 0.1234,
    totalMessages: 421, toolCalls: 96 };
  paintStats(stats);
  const pill = doc.querySelector("#ctxInfo");
  const statCard = doc.querySelector("#ctxCard");   // 卡片挂在 body（不再在胶囊里，否则会被顶栏 overflow 裁掉）
  assert.ok(statCard, "统计卡片 #ctxCard 应挂在 body 上");
  assert.ok(statCard.classList.contains("hidden"), "统计卡片默认收起");
  // label() 每次都现读 DOM：刷新后 dd/dt 会重排，缓存住旧引用就看不到新值
  const label = (k) => { const i = [...statCard.querySelectorAll("dd")].findIndex((x) => x.textContent === k); return i < 0 ? null : statCard.querySelectorAll("dt")[i]?.textContent; };
  assert.equal(label("上下文占用"), "37.4%");
  assert.equal(label("上下文 tokens"), "74.8k / 200.0k");
  assert.equal(label("输入 tokens"), "61.2k");
  assert.equal(label("输出 tokens"), "8.9k");
  assert.equal(label("缓存读"), "23.5k");   // fmtNum 是 (n/1000).toFixed(1)
  assert.equal(label("tokens 合计"), "93.6k");
  assert.equal(label("费用"), "$0.1234");
  assert.equal(label("消息 / 工具调用"), "421 条 / 96 次");
  console.log("✓ 统计卡片 8 项数字齐全（上下文占用/窗口 tokens/in/out/缓存读/合计/费用/消息与工具调用）");

  // ---- 平均吞吐：显示在输入框下“运行中”右边（#runSpeed），只统计已完成的 assistant 消息 ----
  {
    // 等历史里的 assistant 消息渲染完（速度累加发生在 renderMessage）
    for (let i = 0; i < 200 && !doc.querySelector(".msg.assistant"); i++) await sleep(100);
    await sleep(300);
    const rs = doc.querySelector("#runSpeed");
    assert.ok(rs, "应有 #runSpeed 胶囊（在 #runState 右边）");
    assert.ok(!rs.classList.contains("hidden"), "有已完成消息时速度胶囊应显示");
    assert.equal(rs.querySelector(".rs-val")?.textContent.trim(), "50.0 token/s", "速度 =(100+200)/((2000+4000)/1000)=50.0 token/s");
    assert.match(rs.querySelector(".rs-label")?.textContent || "", /平均吞吐/, "标签应是「平均吞吐：」");
    // 位置：紧跟在 #runState 后面
    assert.ok(doc.querySelector("#runState"), "应有 #runState");
    assert.equal(rs.previousElementSibling?.id, "runState", "#runSpeed 应紧跟在 #runState 右边");
    // 统计卡片里不再有速度行（已挪走）
    assert.equal(label("平均输出速度"), null, "统计卡片里不应再有速度行");
    console.log("✓ 「运行中」右边纯文字显示 平均吞吐：50.0 token/s（标签稍淡、数值加粗，只算已完成消息）");
  }

  // 点胶囊展开，点别处收起；展开状态下再来一次统计更新不会把卡片重建（也不会被重置）
  pill.click();   // jsdom 没有 HTMLElement.click() 之外的派发方式；MouseEvent 构造里的 target 也不会被覆盖
  assert.ok(!statCard.classList.contains("hidden"), "点一下展开");
  assert.equal(pill.getAttribute("aria-expanded"), "true");
  paintStats({ contextUsage: { percent: 40.1, tokens: 80200, contextWindow: 200000 },
    tokens: { input: 66000, output: 9100, cacheRead: 24000, total: 99100 }, cost: 0.1400, totalMessages: 430, toolCalls: 99 });
  assert.ok(!statCard.classList.contains("hidden"), "统计更新时不把展开的卡片重置掉");
  assert.ok(doc.body.contains(statCard), "统计更新时卡片本身被保住（不是删掉重建——否则展开状态会丢）");
  assert.equal(label("上下文占用"), "40.1%");
  assert.equal(statCard.querySelectorAll("dd").length, 8, `刷新后仍是 8 行（实得 ${statCard.querySelectorAll("dd").length}）`);
  assert.equal(label("tokens 合计"), "99.1k");
  assert.equal(label("费用"), "$0.14");
  doc.body.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.ok(statCard.classList.contains("hidden"), "点别处收起");
  console.log("✓ 点胶囊展开/收起、统计刷新不重置卡片");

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
