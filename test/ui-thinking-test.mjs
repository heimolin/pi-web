/** 思考强度下拉只列用户配置的档位：按当前模型的 thinkingLevelMap 过滤，
 *  pi 默认塞进来的未配置档位（如 high）不显示。需要 jsdom。用法: node test/ui-thinking-test.mjs */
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

const PORT = 8981 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = "/tmp/piweb-thinking";
const SESS = `${ROOT}/sessions`, WS = `${ROOT}/ws`;
fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [WS, SESS, `${ROOT}/data`]) fs.mkdirSync(d, { recursive: true });
const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", WS, "--sessions-dir", SESS, "--data-dir", `${ROOT}/data`, "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write("[srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) throw new Error(m); console.log("✓ " + m); };

let window;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch { await sleep(200); } }

  const sid = "01a22afb-317a-71a1-8cbc-093e650cac31";
  const file = `${SESS}/2026-01-01T00-00-00-000Z_${sid}.jsonl`;
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
  fs.writeFileSync(file, [
    JSON.stringify({ type: "session", version: 3, id: sid, timestamp: "2026-01-01T00:00:00.000Z", cwd: WS }),
    JSON.stringify({ type: "model_change", id: "mc1", parentId: null, timestamp: "2026-01-01T00:00:01.000Z", provider: "local", modelId: "Qwen4-35B-A3B-UD-Q4_K_XL" }),
    JSON.stringify({ type: "message", id: "u1", parentId: "mc1", timestamp: "2026-01-01T00:00:02.000Z", message: { role: "user", content: [{ type: "text", text: "hi" }], usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost } } }),
    JSON.stringify({ type: "message", id: "a1", parentId: "u1", timestamp: "2026-01-01T00:00:03.000Z", message: { role: "assistant", provider: "local", model: "Qwen4-35B-A3B-UD-Q4_K_XL", content: [{ type: "text", text: "hello" }], usage: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0, cost }, stopReason: "stop" } }),
  ].join("\n") + "\n");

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
  await sleep(800);

  const { fillThinkingSelect, currentThinkingMap } = window.__t;
  const S = window.__S;
  ok(fillThinkingSelect && currentThinkingMap && S, "页面里能取到 fillThinkingSelect / currentThinkingMap / S");

  const opts = () => [...doc.querySelectorAll("#thinkingSelect option")].map((o) => o.value);

  // pi 给的完整档位（含用户没配的 high / minimal / max）
  const piLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  S.levels = piLevels;

  // 用户配的模型：thinkingLevelMap 只有 off/low/medium/xhigh（没配 high）
  S.models = [{ provider: "local", id: "Qwen4-35B-A3B-UD-Q4_K_XL", reasoning: true,
    thinkingLevelMap: { off: "none", low: "low", medium: "medium", xhigh: "xhigh" } }];
  S.current = { model: "local/Qwen4-35B-A3B-UD-Q4_K_XL" };

  ok(currentThinkingMap() != null, "能按当前模型找到 thinkingLevelMap");
  fillThinkingSelect("xhigh");
  const list = opts();
  ok(!list.includes("high"), `下拉里没有用户没配的 high（实际：${list.join(",")}）`);
  ok(!list.includes("minimal") && !list.includes("max"), "也没塞 minimal / max");
  assert.deepEqual(list, ["off", "low", "medium", "xhigh"], "下拉正好是用户配的四档");
  console.log(`✓ 配置了 off/low/medium/xhigh → 下拉就是这四档：${list.join(",")}（high 等未配置的不出现）`);

  // 显式 null 的档位也排除
  S.models[0].thinkingLevelMap = { off: "none", low: "low", medium: null, xhigh: "xhigh" };
  fillThinkingSelect("xhigh");
  ok(!opts().includes("medium"), "显式设为 null 的 medium 也被排除");
  console.log(`✓ 显式 null 的档位排除：${opts().join(",")}`);

  // 没有 thinkingLevelMap 的模型：不误伤，照 pi 给的来
  S.models = [{ provider: "local", id: "noMap", reasoning: true }];
  S.current = { model: "local/noMap" };
  ok(currentThinkingMap() == null, "没配 map 的模型 currentThinkingMap 为 null");
  fillThinkingSelect("off");
  assert.deepEqual(opts(), piLevels, "没 map 时照 pi 给的完整档位显示");
  console.log("✓ 没配 thinkingLevelMap 的模型不误伤，照 pi 给的来");

  // 切到别的模型，下拉跟着换
  S.models = [
    { provider: "local", id: "A", reasoning: true, thinkingLevelMap: { off: "none", low: "low" } },
    { provider: "local", id: "B", reasoning: true, thinkingLevelMap: { off: "none", high: "high", xhigh: "xhigh" } },
  ];
  S.current = { model: "local/B" };
  fillThinkingSelect("off");
  assert.deepEqual(opts(), ["off", "high", "xhigh"], "切到模型 B 显示 B 的档位");
  S.current = { model: "local/A" };
  fillThinkingSelect("off");
  assert.deepEqual(opts(), ["off", "low"], "切到模型 A 显示 A 的档位");
  console.log("✓ 切换模型，下拉跟着显示各自配置的档位");

  // 「+ 加工作区」弹窗的输入框也接目录下拉（可以选子目录，不用手打全路径）
  const chip = doc.querySelector("#wsChips .chip.add");
  assert.ok(chip, "筛选条上应有「+ 加工作区」芯片");
  chip.click();
  await sleep(300);
  const inp = doc.querySelector("#mIn");
  assert.ok(inp, "弹窗应打开");
  assert.ok(inp.__dsAttached, "加工作区弹窗的输入框接上了目录下拉（attachDirSuggest）");
  assert.ok(doc.querySelector(".path-suggest-wrap"), "下拉容器（.path-suggest-wrap）已包上输入框");
  console.log("✓ 「+ 加工作区」弹窗输入框带目录下拉，不再只能手打");
  [...doc.querySelectorAll("#modal .btn")].find((b) => b.textContent === "取消")?.click();
  await sleep(100);

  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  process.on("unhandledRejection", () => {});
  window?.close?.();
  srv.kill("SIGTERM");
  await sleep(150);
  fs.rmSync(ROOT, { recursive: true, force: true });
  process.exit(process.exitCode || 0);
}
