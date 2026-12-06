/** 工具卡片布局的真实几何测试（Headless Chrome + puppeteer）
 *  验的不是 DOM 结构而是“量出来的宽度/行数”：命令自己一行、从最左铺到最右、
 *  收起时折几行、展开后全铺开、窄屏下每行能放多少字。
 *  需要：本机 `pi` 可执行 + 开发依赖 puppeteer（npm i -D puppeteer）。用法: node test/ui-layout-test.mjs */
let puppeteer;
try {
  ({ default: puppeteer } = await import("puppeteer"));
} catch {
  console.log("跳过：这个测试需要 puppeteer（npm i -D puppeteer）");
  process.exit(0);
}
import { spawn } from "node:child_process";
import fs from "node:fs";

const PORT = 8860 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = "/tmp/piweb-layout";
const SESS = `${ROOT}/sessions`;
const WS = `${ROOT}/ws`;

// 单行很长 + 几行短的：既测折行也测换行
const CMD = `set -euo pipefail
rg -n --hidden --glob '!node_modules' "回收空闲|idleShutdownMs|keepSubagentSessions|liveWorkFor|partial|livenessReport" /root/pi-web/src /root/pi-web/public /root/pi-web/docs /root/pi-web/test | head -40
node -e 'const a=[...Array(500)].map((_,i)=>i); console.log(a.filter(x=>x%7===0).length)'   # 这条命令故意拼得很长，用来量收起与展开时每行到底能放下多少个字符
sed -n '380,430p' public/app.css
ls -la node_modules | head -3 && du -sh .`; 

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [WS, SESS, `${ROOT}/data`]) fs.mkdirSync(d, { recursive: true });

const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", WS, "--sessions-dir", SESS, "--data-dir", `${ROOT}/data`, "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write("[srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p) => {
  const r = await fetch(BASE + p);
  if (!r.ok) throw new Error(`${p} -> ${r.status}`);
  return r.json();
};
const ok = (cond, msg) => { if (!cond) throw new Error(msg); console.log("✓ " + msg); };

let browser;
try {
  for (let i = 0; i < 80; i++) { try { await api("/api/health"); break; } catch { await sleep(200); } }

  const sid = "01a22afb-317a-71a1-8cbc-093e650cac31";
  const file = `${SESS}/2026-01-01T00-00-00-000Z_${sid}.jsonl`;
  const t = (n) => `2026-01-01T00:00:0${n}.000Z`;
  fs.writeFileSync(file, [
    JSON.stringify({ type: "session", version: 3, id: sid, timestamp: t(0), cwd: WS }),
    JSON.stringify({ type: "model_change", id: "mc1", parentId: null, timestamp: t(1), provider: "local", modelId: "Qwen4-35B-A3B-UD-Q4_K_XL" }),
    JSON.stringify({ type: "message", id: "u1", parentId: "mc1", timestamp: t(1), message: { role: "user", content: [{ type: "text", text: "跑一下" }], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } }),
    JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: t(2), message: { role: "assistant", provider: "local", model: "Qwen4-35B-A3B-UD-Q4_K_XL", content: [
      { type: "thinking", thinking: Array.from({ length: 80 }, (_, i) => `第 ${i + 1} 行思考：这里值得展开看很久，内容长到把会话撑出滚动条。`).join("\n") },
      { type: "toolCall", id: "call1", name: "bash", arguments: { command: CMD } } ], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse" } }),
    JSON.stringify({ type: "message", id: "r1", parentId: "a1", timestamp: t(3), message: { role: "toolResult", toolCallId: "call1", toolName: "bash", content: [{ type: "text", text: "输出 1\n输出 2" }], isError: false } }),
    JSON.stringify({ type: "message", id: "a2b", parentId: "r1", timestamp: t(3), message: { role: "assistant", provider: "local", model: "Qwen4-35B-A3B-UD-Q4_K_XL", content: [{ type: "thinking", thinking: Array.from({ length: 40 }, (_, i) => `第二个思考块第 ${i + 1} 行：用来验证“已有的块不跟随、只有新产生的跟随偏好”。`).join("\n") }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" } }),
    JSON.stringify({ type: "message", id: "a2", parentId: "a2b", timestamp: t(4), message: { role: "assistant", provider: "local", model: "Qwen4-35B-A3B-UD-Q4_K_XL", content: [{ type: "toolCall", id: "call2", name: "edit", arguments: { path: "/root/pi-web/src/pi/manager.js", edits: [
      { oldText: "if (idleMs > this.cfg.idleShutdownMs) {\n  this.close(s.meta.id);\n}", newText: "const live = this.liveWorkFor(s);\nif (live) return;\nif (idleMs > this.cfg.idleShutdownMs) {\n  this.close(s.meta.id);\n}" },
      { oldText: "旧的一行", newText: "新的行", allowMultiple: true },
    ] } }], usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "toolUse" } }),
    JSON.stringify({ type: "message", id: "r2", parentId: "a2", timestamp: t(5), message: { role: "toolResult", toolCallId: "call2", toolName: "edit", content: [{ type: "text", text: "已编辑 /root/pi-web/src/pi/manager.js" }], isError: false } }),
    JSON.stringify({ type: "message", id: "a3", parentId: "r2", timestamp: t(6), message: { role: "assistant", provider: "local", model: "Qwen4-35B-A3B-UD-Q4_K_XL", content: [{ type: "text", text: Array.from({ length: 60 }, (_, i) => `补充说明第 ${i + 1} 行：这段文本只为把会话撑高，让“滑过思考块”在最大滚动处可达。`).join("\n") }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop" } }),
  ].join("\n") + "\n");

  try {
    browser = await puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  } catch (e) {
    console.log("跳过：本机起不了 Chrome（" + String(e.message).split("\n")[0] + "）");
    process.exit(0);
  }

  const measure = async (pg, sel = "call1") => pg.evaluate((id) => {
    const card = document.querySelector(`.toolcard[data-toolcall="${id}"]`);
    const r = (el) => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }; };
    const args = card.querySelector(".args");
    const cs = getComputedStyle(args);
    // 每行能放多少字符：用同一个字体的 "0" 宽度算
    const probe = document.createElement("span");
    probe.style.cssText = `font:${cs.font};position:absolute;visibility:hidden`;
    probe.textContent = "0000000000";
    args.parentElement.append(probe);
    const ch = probe.getBoundingClientRect().width / 10;
    probe.remove();
    return {
      open: card.open,
      card: r(card), sum: r(card.querySelector("summary")), args: r(args),
      name: r(card.querySelector(".toolname")), meta: r(card.querySelector(".tmeta")),
      scrollH: args.scrollHeight, clamp: cs.webkitLineClamp, lineH: parseFloat(cs.lineHeight) || 17,
      perLine: Math.floor(args.getBoundingClientRect().width / ch),
      text: args.textContent,
      copy: (() => { const b = card.querySelector(".cmd-copy"); const r = b?.getBoundingClientRect(); return b ? { label: b.textContent, title: b.title, w: Math.round(r.width) } : null; })(),
    };
  }, sel);

  const openSession = async (pg) => {
    await pg.goto(BASE + "/", { waitUntil: "domcontentloaded" });
    await pg.waitForSelector('[data-sel-key^="f:"]', { timeout: 15000 });
    await pg.click(`[data-sel-key="f:${file}"]`);
    await pg.waitForSelector('.toolcard[data-toolcall="call1"]', { timeout: 20000 });
    await sleep(600);
  };

  /* ---------- 宽屏 ---------- */
  const pg = await browser.newPage();
  await pg.setViewport({ width: 1280, height: 900 });
  await openSession(pg);

  let m = await measure(pg);
  ok(!m.open, "宽屏：结果已完成的工具卡片默认收起");
  ok(m.clamp === "4", `宽屏收起：命令折 4 行（实际 ${m.clamp}）`);
  ok(m.args.h < m.scrollH, `宽屏收起：只展示前几行（${m.args.h}px / 全文 ${m.scrollH}px）`);
  ok(m.args.h <= 4.4 * m.lineH, `宽屏收起：高度就是 4 行（${m.args.h}px ≈ ${Math.round(m.args.h / m.lineH)} 行）`);
  ok(m.args.t >= m.meta.b - 2, `命令另起一行（在名字/时间那行下面：${m.args.t} > ${m.meta.b}）`);
  ok(m.args.l <= m.sum.l + 10 && m.args.l < m.name.l, `命令从最左开始（${m.args.l}，比名字 ${m.name.l} 还靠左，即 ▸ 那一列）`);
  ok(m.args.r >= m.sum.r - 10, `命令铺到最右（${m.args.r} vs 卡片右缘 ${m.sum.r}）`);
  ok(m.perLine >= 60, `宽屏每行约 ${m.perLine} 个字符`);
  ok(m.meta.r >= m.args.r - 2 && m.meta.r <= m.sum.r + 1, `时间/徽标仍在第一行右侧（${m.meta.r}）`);

  await pg.click('.toolcard[data-toolcall="call1"] summary');
  await sleep(250);
  m = await measure(pg);
  ok(m.open, "点一下可展开");
  ok(m.args.h >= m.scrollH - 1, `展开后同一段全铺开（${m.args.h}px / 内容 ${m.scrollH}px，没有第二块）`);
  ok(m.args.l <= m.sum.l + 10 && m.args.r >= m.sum.r - 10, "展开后同样占满整行宽度");
  const out = await pg.$eval('.toolcard[data-toolcall="call1"] pre.out', (el) => ({ t: Math.round(el.getBoundingClientRect().top), txt: el.textContent }));
  ok(out.t > m.args.b, "输出区接在命令后面");
  ok(/输出 2/.test(out.txt), "输出内容还是输出，没跟命令混在一起");

  /* ---------- edit 等其它工具：同一套布局 + 可读的旧/新 ---------- */
  let e = await measure(pg, "call2");
  ok(!e.open, "edit 卡片默认收起");
  ok(e.args.l <= e.sum.l + 10 && e.args.l < e.name.l && e.args.r >= e.sum.r - 10, `edit：参数也从最左铺到最右（${e.args.l}→${e.args.r}）`);
  ok(e.args.t >= e.meta.b - 2, "edit：参数也在名字/时间下面一行");
  ok(/edits（2 处）:/.test(e.text), "edit：参数列成 edits（2 处）");
  ok(/── 1 ──\n旧:\nif \(idleMs > this\.cfg\.idleShutdownMs\)/.test(e.text), "edit：旧内容原样贴（不缩进、不改样）");
  ok(/新:\nconst live = this\.liveWorkFor\(s\);/.test(e.text), "edit：新内容原样贴");
  ok(e.copy.label === "复制参数" && /复制完整参数/.test(e.copy.title), `edit：右上角是「复制参数」（${e.copy.title}）`);
  await pg.click('.toolcard[data-toolcall="call2"] summary');
  await sleep(250);
  e = await measure(pg, "call2");
  ok(e.open && e.args.h >= e.scrollH - 1, `edit 展开后旧/新全铺开（${e.args.h}px / 内容 ${e.scrollH}px）`);
  ok(/全部替换/.test(e.text), "edit：allowMultiple 也能看见");
  const out2 = await pg.$eval('.toolcard[data-toolcall="call2"] pre.out', (el) => el.textContent);
  ok(/已编辑/.test(out2), "edit 的结果接在参数后面");

  /* ---------- 手机 ---------- */
  const mb = await browser.newPage();
  await mb.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true });
  await openSession(mb);
  ok((await mb.evaluate(() => window.__S?.follow)) === true, "打开会话默认自动跟随（最新一条）");
  m = await measure(mb);
  ok(m.clamp === "3", `手机收起：命令折 3 行（实际 ${m.clamp}）`);
  ok(m.args.w >= 260, `手机：命令行宽 ${m.args.w}px（卡片宽 ${m.card.w}px，占 ${(100 * m.args.w / m.card.w).toFixed(0)}%）`);
  ok(m.perLine >= 30, `手机每行约 ${m.perLine} 个字符（以前只有一竖条）`);
  ok(m.args.l <= m.sum.l + 10 && m.args.r >= m.sum.r - 10, "手机上命令也是从最左到最右");

  await mb.click('.toolcard[data-toolcall="call1"] summary');
  await sleep(250);
  const m2 = await measure(mb);
  ok(m2.args.h >= m2.scrollH - 1, `手机展开后全铺开（${m2.args.h}px）`);
  ok(m2.copy && m2.copy.w > 20, `手机展开时「复制」在右上角可见（${m2.copy.w}px）`);

  // 思考块：默认展开；点 summary 只收/展这一个块 + 记偏好（新产生的同类型块跟随，已有的都不动）
  const thinkN = (i) => mb.evaluate((n) => {
    const ds = [...document.querySelectorAll('#transcript details[data-btype="thinking"]')];
    return ds[n] ? ds[n].open : null;
  }, i);
  const pref = (k) => mb.evaluate((f, key) => (JSON.parse(localStorage.getItem("piweb.blockPref") || "{}")[f] || {})[key], file, k);
  const thinkHandles = await mb.$$('#transcript details[data-btype="thinking"]');
  ok(thinkHandles.length === 2, `fixture 应有两个思考块（实得 ${thinkHandles.length}）`);
  ok((await thinkN(0)) === true && (await thinkN(1)) === true, "思考块默认展开");
  await (await thinkHandles[0].$("summary")).click();
  await sleep(200);
  ok((await thinkN(0)) === false, "点第一个思考块的 summary：只收这一个块");
  ok((await thinkN(1)) === true, "下面已有的第二个思考块不跟着收（已有块不跟随）");
  ok((await pref("thinking")) === false, "并记下偏好（新产生的同类型块才跟随）");
  await (await thinkHandles[0].$("summary")).click();
  await sleep(200);
  ok((await thinkN(0)) === true, "再点一下展开这一个块");
  ok((await pref("thinking")) === true, "偏好更新为展开");

  // 跟随：轻轻上翻脱离，滚回最底恢复
  // （前面点 summary 时 puppeteer 会把页面滚到顶部，此刻已不跟随）
  const follow = () => mb.evaluate(() => window.__S?.follow);
  await mb.evaluate(() => { const t = document.querySelector("#transcript"); t.scrollTop = t.scrollHeight; });
  await sleep(250);
  ok((await follow()) === true, "滚回最底部恢复自动跟随");
  await mb.evaluate(() => { const t = document.querySelector("#transcript"); t.scrollTop = t.scrollTop - 60; });
  await sleep(250);
  ok((await follow()) === false, "轻轻上翻 60px 就脱离跟随，不会被流式内容吸附回去");
  await mb.evaluate(() => { const t = document.querySelector("#transcript"); t.scrollTop = t.scrollHeight; });
  await sleep(250);
  ok((await follow()) === true, "再滚回最底部又恢复跟随");

  // 前面量“展开”时点过工具卡片 summary，这里真点把它收回去（新语义不回溯已有块），
  // 保证浮动开关段落里只有思考块开着
  for (const c of await mb.$$('#transcript details[data-btype="toolcard"]')) {
    if (await mb.evaluate((el) => el.open, c)) await (await c.$("summary")).click();
  }
  await sleep(200);

  const floatState = () => mb.evaluate(() => {
    const b = document.querySelector("#collapseFloat");
    return { hidden: b.classList.contains("hidden"), text: b.textContent.trim(), top: b.style.top };
  });
  // 滑过展开块（块整体到屏幕上方）：不该再有开关——旧逻辑会给上面的块一直显示
  await mb.evaluate(() => { const t = document.querySelector("#transcript"); t.scrollTop = t.scrollHeight; });
  await sleep(300);
  ok((await floatState()).hidden, "滑过展开块（块整体在屏幕上方）后不显示悬浮开关");
  // 停在块内（块顶滚出屏幕、块还占着视口顶那条线）：开关出现，且只针对当前块
  await mb.evaluate(() => {
    const t = document.querySelector("#transcript");
    const d = document.querySelector('#transcript details[data-btype="thinking"]');
    t.scrollTop = d.getBoundingClientRect().top + t.scrollTop + 200;
  });
  await sleep(300);
  const f2 = await floatState();
  ok(!f2.hidden && f2.text === "收起当前展开的块", `停在块内且块顶出屏才显示开关（${f2.text}，top=${f2.top}）`);
  await mb.click("#collapseFloat");
  await sleep(200);
  ok((await thinkN(0)) === false, "点悬浮开关收起当前展开的块");
  const rv = await mb.evaluate(() => {
    const t = document.querySelector("#transcript");
    const d = [...t.querySelectorAll('details[data-btype="thinking"]')][0];
    return { top: Math.round(d.getBoundingClientRect().top), trTop: Math.round(t.getBoundingClientRect().top) };
  });
  ok(rv.top >= rv.trTop - 2, `收起后视口自动回到折叠块标题处（块顶=${rv.top}、视口顶=${rv.trTop}，不用手动往上翻）`);
  ok((await thinkN(1)) === true, "下面已有的思考块不跟着收（只有新产生的跟随偏好）");
  // 收起 #0 后内容上移、视口可能正好落进 #1（开关为当前块再次出现是对的）；
  // 滚到不在任何展开块里（滑过它）的位置，开关才该消失
  await mb.evaluate(() => { const t = document.querySelector("#transcript"); t.scrollTop = t.scrollHeight; });
  await sleep(300);
  ok((await floatState()).hidden, "滑过展开块后开关消失");


  // 统计卡片：点胶囊后要真的可见（以前卡片在顶栏里，被顶栏 overflow-x 裁掉——箭头转了却看不见）
  // 统计是异步加载的，先等胶囊有内容再点，否则点了只是弹 toast
  await mb.waitForFunction(() => (document.querySelector("#ctxCard")?.querySelectorAll("dd").length || 0) > 0, { timeout: 15000 });
  await mb.evaluate(() => document.querySelector("#ctxInfo").click());
  await sleep(250);

  const cardVis = await mb.evaluate(() => {
    const card = document.querySelector("#ctxCard"), pill = document.querySelector("#ctxInfo");
    if (!card) return { ok: false, why: "没有 #ctxCard" };
    const cr = card.getBoundingClientRect(), pr = pill.getBoundingClientRect();
    const cx = cr.left + cr.width / 2, cy = cr.top + Math.min(cr.height / 2, 40);
    const topEl = document.elementFromPoint(cx, cy);
    return { ok: !card.classList.contains("hidden") && cr.top >= pr.bottom - 2 && !!(topEl && (topEl === card || card.contains(topEl))),
      hidden: card.classList.contains("hidden"), belowPill: cr.top >= pr.bottom - 2,
      visible: !!(topEl && (topEl === card || card.contains(topEl))), rows: card.querySelectorAll("dd").length };
  });
  ok(cardVis.ok, `手机点胶囊后统计卡片真的可见（不被顶栏裁掉）：hidden=${cardVis.hidden} 在胶囊下方=${cardVis.belowPill} 可见=${cardVis.visible} ${cardVis.rows} 行`);

  // 偏好按会话存：换一个会话（新会话文件）不受上一个会话的偏好影响
  const file2 = `${SESS}/2026-01-02T00-00-00-000Z_01a22afb-317a-71a1-8cbc-093e650cac99.jsonl`;
  fs.writeFileSync(file2, [
    JSON.stringify({ type: "session", version: 3, id: "01a22afb-317a-71a1-8cbc-093e650cac99", timestamp: "2026-01-02T00:00:00.000Z", cwd: WS }),
    JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: "2026-01-02T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: "新会话" }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } }),
    JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-02T00:00:02.000Z", message: { role: "assistant", provider: "local", model: "Qwen4-35B-A3B-UD-Q4_K_XL", content: [{ type: "thinking", thinking: "新会话的思考块：应该默认展开，不受上一个会话的收起偏好影响。" }] } }),
  ].join("\n") + "\n");
  ok((await pref("thinking")) === false, "上一个会话的思考偏好已记为 false");
  // 手机上侧栏是抽屉：主区点过别处后已收起，先 ☰ 打开再操作里面的按钮
  await mb.evaluate(() => { if (!document.body.classList.contains("nav-open")) document.querySelector("#menuBtn").click(); });
  await sleep(300);
  await mb.click("#sessionRefreshBtn");
  await mb.waitForSelector(`[data-sel-key="f:${file2}"]`, { timeout: 15000 });
  await mb.click(`[data-sel-key="f:${file2}"]`);
  await mb.waitForFunction(() => document.querySelectorAll('#transcript details[data-btype="thinking"]').length > 0, { timeout: 20000 });
  await sleep(500);
  const iso = await mb.evaluate(() => {
    const ds = [...document.querySelectorAll('#transcript details[data-btype="thinking"]')];
    return { n: ds.length, open: ds.map((d) => d.open) };
  });
  ok(iso.n === 1 && iso.open[0] === true, `新会话思考块默认展开（不受上一个会话收起偏好影响）：${JSON.stringify(iso)}`);
  ok((await pref("thinking")) === false, "上一个会话的偏好仍是 false（按会话存，互不串）");

  // 输出中的思考块：带“思考过程”标题和开关；折叠时标题行实时显示最新一行思考
  await mb.evaluate(() => window.__t.setBlockPref("thinking", false));   // 本会话偏好：折叠
  await sleep(100);
  await mb.evaluate(() => {
    const ev = window.__t.onPiEvent;
    ev({ type: "message_start", message: { role: "assistant", provider: "local", model: "m", content: [] } });
    ev({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    ev({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "第一行思考。\n第二行是最新的思考。" } });
  });
  await sleep(300);
  const mid = await mb.evaluate(() => {
    const ds = [...document.querySelectorAll('#transcript details[data-btype="thinking"]')];
    const bare = [...document.querySelectorAll('#transcript .thinking')].filter((d) => d.closest("details") === null).length;
    const last = ds[ds.length - 1];
    const pv = last?.querySelector("summary .think-preview");
    return { n: ds.length, labeled: ds.filter((d) => d.querySelector("summary")?.textContent?.includes("思考过程")).length,
      bare, preview: pv?.textContent ?? null, pvDisplay: pv ? getComputedStyle(pv).display : null, open: last?.open ?? null };
  });
  ok(mid.n >= 2 && mid.labeled === mid.n && mid.bare === 0, `输出中的思考块也带标题与开关（details=${mid.n}、带标题=${mid.labeled}、裸div=${mid.bare}）`);
  ok(mid.open === false && mid.preview === "第二行是最新的思考。", `折叠时标题行实时显示最新一行思考（${mid.preview}）`);
  ok(mid.pvDisplay && mid.pvDisplay !== "none", "折叠时预览可见");
  const liveDetails = await mb.$$('#transcript details[data-btype="thinking"]');
  await (await liveDetails[liveDetails.length - 1].$("summary")).click();
  await sleep(200);
  const mid2 = await mb.evaluate(() => {
    const ds = [...document.querySelectorAll('#transcript details[data-btype="thinking"]')];
    const last = ds[ds.length - 1];
    const pv = last?.querySelector("summary .think-preview");
    return { open: last?.open, pvDisplay: pv ? getComputedStyle(pv).display : null };
  });
  ok(mid2.open === true && mid2.pvDisplay === "none", `展开后隐藏预览、看正文（open=${mid2.open}、预览=${mid2.pvDisplay}）`);
  await mb.evaluate(() => window.__t.onPiEvent({ type: "message_end", message: null }));   // 清掉实时壳
  await sleep(200);

  // 目录下拉：水平居中、贴编辑框正下方（不盖住编辑框）、与编辑并存；点 ▾ 不抢编辑光标
  const dsBox = () => mb.evaluate(() => {
    const b = document.querySelector(".dirsuggest");
    if (!b || b.classList.contains("hidden")) return null;
    const br = b.getBoundingClientRect();
    const ir = document.querySelector("#topCwd").getBoundingClientRect();
    return { top: Math.round(br.top), iBottom: Math.round(ir.bottom),
      centerOff: Math.round(Math.abs((br.left + br.right) / 2 - window.innerWidth / 2)),
      focused: document.activeElement === document.querySelector("#topCwd") };
  });
  await (await mb.$("#topCwd")).click();          // 真鼠标点：mousedown 会聚焦，编辑+列表并存
  await sleep(500);
  const d1 = await dsBox();
  ok(d1 && d1.top >= d1.iBottom - 2, `下拉贴在编辑框正下方、不盖住它（列表顶=${d1?.top}、编辑框底=${d1?.iBottom}）`);
  ok(d1 && d1.centerOff <= 4, `下拉水平居中（距中心 ${d1?.centerOff}px）`);
  ok(d1 && d1.focused, "点编辑框后仍保持焦点、可直接编辑（并存）");
  await mb.evaluate(() => document.body.dispatchEvent(new MouseEvent("click", { bubbles: true })));   // 收起来
  await sleep(250);
  await mb.evaluate(() => document.querySelector("#topCwd").blur());
  await sleep(250);
  const caretH = await mb.evaluateHandle(() => document.querySelector("#topCwd").nextElementSibling);
  await caretH.asElement().click();
  await sleep(500);
  const d2 = await mb.evaluate(() => ({
    open: !document.querySelector(".dirsuggest")?.classList.contains("hidden"),
    focused: document.activeElement === document.querySelector("#topCwd"),
  }));
  ok(d2.open && !d2.focused, "点 ▾ 只出列表、不出现编辑光标");
  // 模拟 iOS 键盘弹出/页面滚动把输入框挪走：下拉每帧重算，仍贴实时位置、不盖住
  await mb.evaluate(() => { const i = document.querySelector("#topCwd"); i.style.position = "relative"; i.style.top = "60px"; });
  await sleep(300);
  const d3 = await dsBox();
  ok(d3 && d3.top >= d3.iBottom - 2, `输入框被挪走后下拉实时跟随、仍不盖住（列表顶=${d3?.top}、编辑框底=${d3?.iBottom}）`);
  await mb.evaluate(() => { const i = document.querySelector("#topCwd"); i.style.position = ""; i.style.top = ""; });
  await sleep(200);
  await mb.evaluate(() => document.body.dispatchEvent(new MouseEvent("click", { bubbles: true })));   // 收尾收起
  await sleep(200);

  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  srv.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
}
