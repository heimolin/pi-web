/** 界面向上翻历史：滚到顶要自动接着加载，能一路追溯到第一句（真 pi-web + 真 Chrome）
 *  需要开发依赖 puppeteer（npm i -D puppeteer）。用法: node test/ui-history-test.mjs */
let puppeteer;
try {
  ({ default: puppeteer } = await import("puppeteer"));
} catch {
  console.log("跳过：这个测试需要 puppeteer（npm i -D puppeteer）");
  process.exit(0);
}
import { spawn } from "node:child_process";
import fs from "node:fs";

const PORT = 8901 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = "/tmp/piweb-histui";
const SESS = `${ROOT}/sessions`, WS = `${ROOT}/ws`;
const N = 900;                       // 会话里 900 条；界面一页 300 条

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [WS, SESS, `${ROOT}/data`]) fs.mkdirSync(d, { recursive: true });
const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", WS, "--sessions-dir", SESS, "--data-dir", `${ROOT}/data`, "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write("[srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error(m); console.log("✓ " + m); };

try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + "/api/health")).ok) break; } catch { await sleep(200); } }

  const sid = "01a22afb-317a-71a1-8cbc-093e650cac31";
  const file = `${SESS}/2026-01-01T00-00-00-000Z_${sid}.jsonl`;
  const es = [{ type: "session", version: 3, id: sid, timestamp: "2026-01-01T00:00:00.000Z", cwd: WS }];
  let prev = null;
  for (let i = 1; i <= N; i++) {
    const id = `m${i}`;
    es.push({ type: "message", id, parentId: prev, timestamp: `2026-01-01T00:00:00.000Z`,
      message: { role: "user", content: [{ type: "text", text: `第 ${i} 句 —— 用来数翻到哪了` }], usage: { input: 1, output: 1 } } });
    prev = id;
  }
  fs.writeFileSync(file, es.map((e) => JSON.stringify(e)).join("\n") + "\n");

  const b = await puppeteer.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const pg = await b.newPage();
  await pg.setViewport({ width: 1100, height: 800 });
  await pg.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await pg.waitForSelector('[data-sel-key^="f:"]', { timeout: 15000 });
  await pg.click(`[data-sel-key="f:${file}"]`);
  await pg.waitForFunction(() => document.querySelectorAll("#transcript .msg").length >= 300, { timeout: 30000 });
  await sleep(600);

  let st = await pg.evaluate(() => ({
    shown: document.querySelectorAll("#transcript .msg").length,
    chip: document.querySelector("#olderChip")?.textContent || null,
    first: document.querySelector("#transcript .msg .body")?.textContent?.trim().slice(0, 12) || null,
    has1: [...document.querySelectorAll("#transcript .msg")].some((el) => el.textContent.includes("第 1 句")),
  }));
  ok(st.shown >= 300 && st.shown < 400, `开局只画最近 ${st.shown} 条（一页 ${300}）`);
  ok(st.chip && /600/.test(st.chip), `顶部芯片写着还剩更早的：${st.chip}`);
  ok(!st.has1, "第一句还没画出来");

  // 关键：只滚动，不点芯片
  const topText = () => pg.evaluate(() => {
    const t = document.querySelector("#transcript");
    const r = t.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + 40);
    return el?.closest(".msg")?.textContent?.trim().slice(0, 14) || null;
  });
  const wasVisible = await topText();
  // 往上加载时不能把正在看的那几条顶走：加载一页后，刚才在顶部的那条还得在视野里
  await pg.evaluate(() => { document.querySelector("#transcript").scrollTop = 0; });
  await sleep(900);
  const still = await pg.evaluate((txt) => {
    const t = document.querySelector("#transcript").getBoundingClientRect();
    return [...document.querySelectorAll("#transcript .msg")].some((el) => {
      const r = el.getBoundingClientRect();
      return el.textContent.includes(txt) && r.bottom > t.top && r.top < t.bottom;
    });
  }, wasVisible);
  ok(still, `加载更早的消息时没把正在看的顶走（“${wasVisible}”还在视野里）`);

  for (let i = 0; i < 12; i++) {
    await pg.evaluate(() => { const t = document.querySelector("#transcript"); t.scrollTop = 0; });
    await sleep(900);
    st = await pg.evaluate(() => ({
      shown: document.querySelectorAll("#transcript .msg").length,
      chip: document.querySelector("#olderChip")?.textContent || null,
      has1: [...document.querySelectorAll("#transcript .msg")].some((el) => el.textContent.includes("第 1 句")),
    }));
    if (st.has1) break;
  }
  ok(st.shown > 400, `只滚动就自动加载到 ${st.shown} 条（没点过一次芯片）`);
  ok(st.has1, "一直追溯到第一句");
  ok(!st.chip, "到底了，芯片消失");

  // 插进去的那几批必须是时间顺序（prependBatch 里多一个 reverse 就会整批倒序）
  const order = await pg.evaluate(() => [...document.querySelectorAll("#transcript .msg")]
    .map((el) => { const m = el.textContent.match(/第 (\d+) 句/); return m ? +m[1] : null; })
    .filter((n) => n !== null));
  let bad = 0;
  for (let i = 1; i < order.length; i++) if (order[i] < order[i - 1]) bad++;
  ok(order.length === N, `900 条全在 DOM 里（实到 ${order.length}）`);
  ok(bad === 0, `顺序是按时间递增的，没有乱序批次（乱序处 ${bad} 个）`);
  ok(order[0] === 1, `最上面那条就是第一条用户消息（第 ${order[0]} 句）`);
  ok(order[order.length - 1] === N, `最下面那条是最新的第 ${order[order.length - 1]} 句`);

  await b.close();
  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  srv.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
}
