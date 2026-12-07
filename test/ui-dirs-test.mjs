/** 侧栏「目录…」（按目录筛 / 在其他目录新建会话 / 加工作区）的界面回归测试
 * 需要：本机 `pi` 可执行 + 开发依赖 jsdom（npm i -D jsdom）。用法: node test/ui-dirs-test.mjs */
/** 「目录…」入口的端到端测试：真服务端 + 真会话文件 + jsdom */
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

const PORT = 8900 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_A = "/tmp/swtest2/ws/a";
const SESS = "/tmp/swtest2/sessions";
const WS_B = "/tmp/swtest2/ws/b";
const WS_NEW = "/tmp/swtest2/ws/c";   // 有目录、没会话
fs.rmSync("/tmp/swtest2/sessions", { recursive: true, force: true });
for (const d of [WS_A, WS_B, WS_NEW, SESS, "/tmp/swtest2/data"]) fs.mkdirSync(d, { recursive: true });

const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", "/tmp/swtest2/ws", "--sessions-dir", "/tmp/swtest2/sessions", "--data-dir", "/tmp/swtest2/data", "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write("[srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, init) => {
  const r = await fetch(BASE + p, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

async function boot() {
  for (let i = 0; i < 80; i++) { try { await api("/api/health"); return; } catch { await sleep(200); } }
  throw new Error("服务没起来");
}

try {
  await boot();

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
  const fileB1 = mk("2", WS_B);
  const fileB2 = mk("3", WS_B, 3);

  // /api/sessions/cwds
  const { cwds } = await api("/api/sessions/cwds");
  assert.deepEqual(cwds.map((c) => c.cwd).sort(), [WS_A, WS_B].sort(), "cwds 应列出两个目录");
  assert.equal(cwds.find((c) => c.cwd === WS_B).count, 2, "b 目录应有 2 个会话");
  console.log("✓ GET /api/sessions/cwds:", cwds.map((c) => `${c.cwd}(${c.count})`).join(" "));

  const dom = await JSDOM.fromURL(BASE + "/", { runScripts: "outside-only" });
  const w = dom.window;
  const doc = w.document;
  const $ = (s) => doc.querySelector(s);
  w.Terminal = class { open() {} write() {} onData() {} onResize() {} dispose() {} loadAddon() {} };
  w.FitAddon = { FitAddon: class { fit() {} observe() {} dispose() {} } };
  w.HTMLCanvasElement.prototype.getContext = () => null;
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
  w.fetch = w.fetch || ((u, i) => fetch(new URL(u, BASE).href, i));
  w.ResizeObserver = w.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  w.confirm = () => true;
  w.eval(await (await fetch(BASE + "/app.js")).text());
  for (let i = 0; i < 80 && $("#app").classList.contains("hidden"); i++) await sleep(100);
  await sleep(500);

  // 没打开会话时：模型 / 思考强度 / 引导 / 统计胶囊都是空的，应直接收起（不显示空胶囊）
  {
    // 下拉靠 .hidden 类隐藏；统计胶囊靠 .ctx:empty（没内容就 display:none），两种都算“不显示”
    const selHidden = ["#modelSelect", "#thinkingSelect", "#steeringSelect"].every((sel) => $(sel)?.classList.contains("hidden"));
    const ctxEmpty = !$("#ctxInfo") || $("#ctxInfo").children.length === 0;
    assert.ok(selHidden && ctxEmpty, `无会话时顶栏胶囊应不显示（下拉隐藏=${selHidden}、统计为空=${ctxEmpty}）`);
    console.log("✓ 无会话时模型/思考/引导/统计胶囊都不显示（没有空胶囊）");
  }

  // 打开 A：列表默认只看当前目录
  doc.querySelector(`[data-sel-key="f:${fileA}"]`).click();
  for (let i = 0; i < 120 && $("#topCwd").value !== WS_A; i++) await sleep(150);
  await sleep(600);
  assert.equal($("#topCwd").value, WS_A);
  let items = [...doc.querySelectorAll("#sessionList .item")];
  assert.ok(items.some((e) => e.dataset.selKey === `f:${fileA}`));
  assert.ok(items.some((e) => e.dataset.selKey === `f:${fileB1}`), "默认（全部）下也该看到别的目录的会话");
  console.log("✓ 打开 A：默认「全部」筛选，列表里本来就有别的目录的会话");

  // 点「目录…」
  $("#dirBtn").click();
  await sleep(700);
  assert.match($("#modal h3").textContent, /选目录/);
  let rows = [...doc.querySelectorAll(".df-item")];
  assert.equal(rows.length, 2, "应列出两个有会话的目录");
  assert.match(rows.find((r) => r.textContent.includes("b")).textContent, /2 个会话/);
  console.log("✓ 弹窗列出有会话的目录 + 数量");

  // 输入一个没会话但在工作区内的目录
  const input = $(".df-input");
  input.value = WS_NEW;
  input.dispatchEvent(new w.Event("input", { bubbles: true }));
  await sleep(200);
  assert.match($(".df-hint").textContent, /没记录过会话/);
  assert.match($(".df-hint").textContent, /已在工作区内/);
  console.log("✓ 输入 c 目录：提示没会话、但已在工作区内");

  // 「在这个目录新建会话」应带着这个目录打开新建弹窗
  [...doc.querySelectorAll(".df-row button")].find((b) => b.textContent.includes("新建会话")).click();
  for (let i = 0; i < 40 && $("#modal .form"); i++) await sleep(100);
  await sleep(300);
  assert.ok($("#nsCwd") || !$("#modal").classList.contains("hidden"), "应出现新建会话弹窗");
  if ($("#nsCwd")) {
    assert.equal($("#nsCwd").value, WS_NEW, "新建会话弹窗应预填 c 目录");
    console.log("✓ 「在这个目录新建会话」预填了", $("#nsCwd").value);
  }
  // 关掉新建弹窗
  [...doc.querySelectorAll(".modal-row button")].find((b) => /取消|关闭/.test(b.textContent))?.click();
  await sleep(300);

  // 再用「目录…」筛选到 b，然后打开 b 里的会话
  $("#dirBtn").click();
  await sleep(700);
  rows = [...doc.querySelectorAll(".df-item")];
  rows.find((r) => r.textContent.includes("/b")).click();
  for (let i = 0; i < 40 && !doc.querySelector("#wsChips .chip.active:not([title*='所有'])"); i++) await sleep(150);
  await sleep(800);
  items = [...doc.querySelectorAll("#sessionList .item")];
  const keys = items.map((e) => e.dataset.selKey);
  assert.ok(keys.includes(`f:${fileB1}`) && keys.includes(`f:${fileB2}`), "筛选后应看到 b 目录的两个会话");
  assert.ok(!keys.includes(`f:${fileA}`), "a 目录的会话应被筛掉");
  console.log("✓ 筛选到 b：列表只剩 b 目录的两个会话，A 被筛掉");
  assert.match($("#sessionList").textContent, /会话 2|会话 3/);

  // 打开 b 里的会话（正常语义：会跳到它的目录）
  doc.querySelector(`[data-sel-key="f:${fileB2}"]`).click();
  for (let i = 0; i < 80; i++) {
    const r = await api("/api/running");
    if (r.sessions.some((s) => s.sessionFile === fileB2)) break;
    await sleep(150);
  }
  const run = (await api("/api/running")).sessions.find((s) => s.sessionFile === fileB2);
  assert.ok(run, "b 里的会话应能打开");
  assert.equal(run.cwd, WS_B, "从列表打开仍是原来的语义：用它自己的目录");
  console.log("✓ 从筛选后的列表打开 b 目录的会话，进程在", run.cwd);

  // 「+ 加工作区」芯片
  const addChip = doc.querySelector("#wsChips .chip.add");
  assert.ok(addChip, "筛选条上要有「+ 加工作区」");
  addChip.click();
  await sleep(400);
  assert.match($("#modal h3")?.textContent || "", /添加工作区目录/);
  $("#mIn").value = "/tmp/swtest2/ws/b";
  [...doc.querySelectorAll(".modal-row button")].find((b) => !/取消/.test(b.textContent)).click();
  await sleep(700);
  const wsAfter = (await api("/api/fs/list?path=/tmp/swtest2/ws/b")).path;
  assert.equal(wsAfter, "/tmp/swtest2/ws/b", "加完工作区后该目录应可访问");
  const chips = [...doc.querySelectorAll("#wsChips .chip")].map((c) => c.textContent);
  assert.ok(chips.some((t) => t.includes("b")), "筛选条应出现新工作区芯片");
  console.log("✓ 「+ 加工作区」：输入目录即加，芯片行同步");

  // 点工作区芯片后，「新建会话」默认在该芯片目录下（旧的顶栏目录偏好被清掉）
  {
    w.__S.cwdPref = WS_A;   // 模拟“刚在顶栏改过工作目录”的残留状态
    const chipB = doc.querySelector(`#wsChips .chip[title^="${WS_B}"]`);
    assert.ok(chipB, "筛选条上应有 b 目录的芯片");
    chipB.click();
    await sleep(400);
    assert.equal(w.__S.wsFilter, WS_B, "点芯片应选中该工作区");
    assert.equal(w.__S.cwdPref, "", "点芯片应清掉旧的顶栏目录偏好");
    $("#newSessionBtn").click();
    await sleep(400);
    assert.ok($("#modal").classList.contains("hidden") === false || $("#nsCwd"), "新建会话弹窗应打开");
    assert.equal($("#nsCwd").value, WS_B, `选中芯片后新建会话默认该目录（实得 ${$("#nsCwd").value}）`);
    // 弹窗打开时（自动聚焦）不默认弹子目录列表；点了输入框才列
    { const b = doc.querySelector(".dirsuggest"); assert.ok(!b || b.classList.contains("hidden"), "弹窗打开时不默认弹子目录列表"); }
    $("#nsCwd").click();
    await sleep(500);
    assert.ok(!doc.querySelector(".dirsuggest")?.classList.contains("hidden"), "点输入框后才列出子目录");
    // 弹窗里的列表走文档流（inline）：插在输入框 wrap 正后方，不设 left/top
    const dsBoxEl = doc.querySelector(".dirsuggest");
    assert.ok(dsBoxEl.classList.contains("inline"), "弹窗内列表为文档流模式（inline）");
    assert.ok($("#nsCwd").closest(".path-suggest-wrap").nextSibling === dsBoxEl, "列表插在输入框 wrap 正后方（流式、在下方）");
    assert.equal(dsBoxEl.style.left, "", "inline 模式不设 left/top");
    console.log("✓ 新建会话弹窗：子目录列表点输入框才弹，打开时不弹");
    console.log("✓ 点工作区芯片后，新建会话默认在芯片目录下（", $("#nsCwd").value, "）");
    [...doc.querySelectorAll("#modal .btn")].find((b) => b.textContent === "取消")?.click();
    await sleep(200);
  }

  // 新建会话成功后：直接进会话界面 + 收齐左侧会话列表（手机抽屉）
  {
    w.document.body.classList.add("nav-open");   // 模拟手机上抽屉开着的状态
    const before = w.__S.current?.sessionFile || "";
    $("#newSessionBtn").click();
    await sleep(400);
    $("#nsCwd").value = WS_A;
    [...doc.querySelectorAll(".modal-row button")].find((b) => !/取消/.test(b.textContent)).click();
    // 等会话文件真的换成新建的那个（用旧 current 判断会假通过；启动 pi 要几秒）
    for (let i = 0; i < 200 && (w.__S.current?.sessionFile || "") === before; i++) await sleep(100);
    assert.ok((w.__S.current?.sessionFile || "") !== before && w.__S.current?.sessionFile, "新建会话应已接入（会话文件已换新）");
    assert.ok(!w.document.body.classList.contains("nav-open"), "新建成功后应收齐左侧会话列表");
    const shown = ["#modelSelect", "#thinkingSelect", "#steeringSelect"]
      .map((sel) => $(sel) && !$(sel).classList.contains("hidden"));
    assert.ok(shown.every(Boolean), `有会话后模型/思考/引导胶囊应出现（实见 ${shown}）`);
    console.log("✓ 新建会话成功后直接进会话界面并收齐左侧列表，顶栏胶囊出现");
  }

  dom.window.close();
  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  srv.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
  process.exit(process.exitCode || 0);
}
