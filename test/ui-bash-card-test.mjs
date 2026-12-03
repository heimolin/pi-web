/** 工具卡片里的命令显示（bash 长命令）与窄屏上下文统计的回归测试
 *  需要：本机 `pi` 可执行 + 开发依赖 jsdom（npm i -D jsdom）。用法: node test/ui-bash-card-test.mjs */
let JSDOM;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  console.log("跳过：界面测试需要 jsdom（npm i -D jsdom）；服务端逻辑测试看 test/liveness-test.mjs");
  process.exit(0);
}
import { spawn } from "node:child_process";
import fs from "node:fs";
import assert from "node:assert/strict";

const PORT = 8950 + (process.pid % 60);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = "/tmp/piweb-bashcard";
const SESS = `${ROOT}/sessions`;
const WS = `${ROOT}/ws`;

// 一条真实的难看命令：多行 + 很长 + 带引号
const CMD = `set -euo pipefail
rg -n "回收空闲|idleShutdownMs" src | head -20
node -e 'const a=[...Array(400)].map((_,i)=>i);console.log(a.filter(x=>x%3===0).join(","))'   # 这条命令故意拼得很长：既要验证收起时不会把命令挤成一竖条，也要验证展开后能一字不差地看到完整命令，还要验证多行 heredoc 与引号也不会被吞掉
grep -c "partial" public/app.js && echo done && ls -la node_modules | head -5 && du -sh .`;

fs.rmSync(ROOT, { recursive: true, force: true });
for (const d of [WS, SESS, `${ROOT}/data`]) fs.mkdirSync(d, { recursive: true });

const srv = spawn("node", ["/root/pi-web/server.js", "--host", "127.0.0.1", "--port", String(PORT),
  "--workspace", WS, "--sessions-dir", SESS, "--data-dir", `${ROOT}/data`, "--no-auth"],
{ stdio: ["ignore", "pipe", "pipe"] });
srv.stderr.on("data", (d) => process.stderr.write("[srv!] " + d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (p, init) => {
  const r = await fetch(BASE + p, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${p} -> ${r.status} ${JSON.stringify(j)}`);
  return j;
};

try {
  for (let i = 0; i < 80; i++) { try { await api("/api/health"); break; } catch { await sleep(200); } }

  const sid = "01a22afb-317a-71a1-8cbc-093e650ca700";
  const file = `${SESS}/2026-01-01T00-00-00-000Z_${sid}.jsonl`;
  const t = (n) => `2026-01-01T00:00:0${n}.000Z`;
  const es = [
    JSON.stringify({ type: "session", version: 3, id: sid, timestamp: t(0), cwd: WS }),
    JSON.stringify({ type: "message", id: "u1", parentId: null, timestamp: t(1), message: { role: "user", content: [{ type: "text", text: "跑一下这个命令" }], usage: { input: 0, output: 0 } } }),
    JSON.stringify({
      type: "message", id: "a1", parentId: "u1", timestamp: t(2),
      message: {
        role: "assistant", provider: "local", model: "test", content: [
          { type: "text", text: "执行中" },
          { type: "toolCall", id: "call1", name: "bash", arguments: { command: CMD } },
        ], usage: { input: 10, output: 5 }, stopReason: "toolUse",
      },
    }),
    JSON.stringify({
      type: "message", id: "r1", parentId: "a1", timestamp: t(3),
      message: { role: "toolResult", toolCallId: "call1", toolName: "bash", content: [{ type: "text", text: "命令输出 1\n命令输出 2" }], isError: false },
    }),
  ];
  fs.writeFileSync(file, es.join("\n") + "\n");

  // 服务端历史里命令要完整（不能被截断）
  const hist = await api(`/api/sessions/messages?path=${encodeURIComponent(file)}&limit=50`);
  const call = hist.messages.flatMap((m) => m.content || []).find((c) => c.type === "toolCall");
  assert.ok(call, "历史里应有 toolCall");
  assert.equal(call.arguments.command, CMD, "服务端不该截断命令");

  const dom = await JSDOM.fromURL(BASE + "/", { runScripts: "outside-only" });
  const { window } = dom;
  const doc = window.document;
  const $ = (s) => doc.querySelector(s);
  window.Terminal = class { open() {} write() {} onData() {} onResize() {} dispose() {} loadAddon() {} };
  window.FitAddon = { FitAddon: class { fit() {} observe() {} dispose() {} } };
  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
  window.fetch = window.fetch || ((u, i) => fetch(new URL(u, BASE).href, i));
  window.ResizeObserver = window.ResizeObserver || class { observe() {} unobserve() {} disconnect() {} };
  window.eval(await (await fetch(BASE + "/app.js")).text());
  for (let i = 0; i < 80 && $("#app").classList.contains("hidden"); i++) await sleep(100);
  await sleep(500);

  doc.querySelector(`[data-sel-key="f:${file}"]`).click();
  for (let i = 0; i < 200 && !doc.querySelector('.toolcard[data-toolcall="call1"]'); i++) await sleep(150);

  const card = doc.querySelector('.toolcard[data-toolcall="call1"]');
  assert.ok(card, "bash 工具卡片应渲染出来");
  const args = card.querySelector(".args");
  assert.ok(args, "摘要行应有命令");
  assert.match(args.textContent, /set -euo pipefail/);
  assert.ok(args.textContent.length > 200, `摘要行应带出足够长的命令，实际 ${args.textContent.length} 字`);
  assert.match(args.textContent, /展开看全/);
  const cmdBox = card.querySelector(".tool-cmd pre");
  assert.ok(cmdBox, "展开后要有完整命令块");
  assert.equal(cmdBox.textContent, CMD, "完整命令必须一字不差");
  assert.match(card.querySelector(".tool-cmd-head").textContent, /4 行/);
  assert.match(card.querySelector(".tool-cmd-head").textContent, /完整命令/);
  assert.ok(card.querySelector(".tool-cmd-head button"), "完整命令要能一键复制");
  assert.match(card.querySelector("pre.out").textContent, /命令输出 2/, "输出区仍是输出，不会被命令顶掉");
  console.log(`✓ bash 卡片：摘要行带 ${args.textContent.length} 字命令，展开后有完整 ${CMD.length} 字命令块（含复制）`);

  // CSS：命令不再被单行 nowrap 挤扁；窄屏不再隐藏上下文统计
  const css = await (await fetch(BASE + "/app.css")).text();
  const argsRule = /\.toolcard \.args \{[^}]*\}/.exec(css)?.[0] || "";
  assert.ok(argsRule.includes("-webkit-line-clamp"), ".args 应允许多行");
  assert.ok(!argsRule.includes("white-space: nowrap"), ".args 不该再是单行省略");
  const m880 = /@media \(max-width: 880px\) \{[\s\S]*?\n\}/.exec(css)?.[0] || "";
  assert.ok(!/\.ctx \{ display: none/.test(m880), "880px 下不能再隐藏 .ctx");
  assert.ok(/\.ctx \{[\s\S]*?display: inline-flex/.test(m880), "880px 下 .ctx 要显示（短版）");
  console.log("✓ CSS：.args 多行显示；≤880px 显示精简版上下文统计，≤480px 只剩百分比与费用");

  // 真实 pi：跑一条 ! 命令（本地执行，不花 token），看实时卡片也要带完整命令
  const inp = $("#input");
  inp.value = "!rg -n 'idleShutdownMs|回收空闲' /root/pi-web/src/pi/manager.js | head -3";
  inp.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  for (let i = 0; i < 160 && !doc.querySelector("[data-bash-id]")?.querySelector("pre.out")?.textContent.trim(); i++) await sleep(250);
  const bc = doc.querySelector("[data-bash-id]");
  assert.ok(bc, "! 命令的卡片没出现");
  assert.match(bc.querySelector(".toolname").textContent, /^bash$/);
  assert.ok(bc.querySelector(".tool-cmd pre")?.textContent.includes("rg -n"), "! 命令也要有完整命令块");
  assert.match(bc.querySelector("pre.out").textContent, /idleShutdownMs|回收空闲/, "! 命令输出要落在输出区");
  console.log("✓ 实时 ! 命令：卡片带完整命令块，输出落在输出区");

  window.close();
  console.log("\n全部通过");
} catch (e) {
  console.error("✗ 失败:", e.message);
  process.exitCode = 1;
} finally {
  srv.kill("SIGTERM");
  setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
}
