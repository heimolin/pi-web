/** 历史翻页：必须能一路追溯到第一句（压缩点之前也要能翻到）
 *  纯服务端逻辑，不起服务器、不花模型 token。用法: node test/history-paging-test.mjs */
import fs from "node:fs";
import assert from "node:assert/strict";
import { readSessionMessages } from "../src/pi/sessionfiles.js";

const DIR = fs.mkdtempSync("/tmp/pi-web-hist-");
const SID = "01a22afb-317a-71a1-8cbc-093e650cac31";
const file = `${DIR}/2026-01-01T00-00-00-000Z_${SID}.jsonl`;

const es = [];
let prev = null;
const push = (e) => { es.push(e); if (e.id) prev = e.id; };
push({ type: "session", version: 3, id: SID, timestamp: "2026-01-01T00:00:00.000Z", cwd: DIR });

// 压缩点之前 300 条
for (let i = 1; i <= 300; i++) {
  push({ type: "message", id: `m${i}`, parentId: prev, timestamp: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
    message: { role: "user", content: [{ type: "text", text: `第 ${i} 句` }], usage: { input: 1, output: 1 } } });
}
// 分支外的一条：挂在 m300 上但不在当前分支（当前分支是文件里最后一个带 id 的条目往回回溯那条）
es.push({ type: "message", id: "offbranch", parentId: "m300", timestamp: "2026-01-01T00:00:59.000Z", message: { role: "user", content: [{ type: "text", text: "分支外的消息" }] } });
// 系统消息不计入可显示条数
push({ type: "message", id: "sys1", parentId: prev, timestamp: "2026-01-01T00:01:00.000Z", message: { role: "system", content: [{ type: "text", text: "系统提示" }] } });
// 第一次压缩：firstKeptEntryId 在它自己上，等于说“之前 300 条都不在上下文里”——历史必须照样翻得到
push({ type: "compaction", id: "c1", parentId: prev, timestamp: "2026-01-01T00:02:00.000Z", summary: "第一次压缩摘要", tokensBefore: 90000, firstKeptEntryId: "m290" });
for (let i = 301; i <= 600; i++) {
  push({ type: "message", id: `m${i}`, parentId: prev, timestamp: `2026-01-01T00:03:00.000Z`,
    message: { role: "user", content: [{ type: "text", text: `第 ${i} 句` }], usage: { input: 1, output: 1 } } });
}
// 第二次压缩
push({ type: "compaction", id: "c2", parentId: prev, timestamp: "2026-01-01T00:04:00.000Z", summary: "第二次压缩摘要", tokensBefore: 150000, firstKeptEntryId: "m590" });
for (let i = 601; i <= 800; i++) {
  push({ type: "message", id: `m${i}`, parentId: prev, timestamp: "2026-01-01T00:05:00.000Z",
    message: { role: "user", content: [{ type: "text", text: `第 ${i} 句` }], usage: { input: 1, output: 1 } } });
}
// 一条被 context_edit 删掉的消息
push({ type: "message", id: "m900", parentId: prev, timestamp: "2026-01-01T00:06:00.000Z", message: { role: "user", content: [{ type: "text", text: "这条被删了" }] } });
push({ type: "context_edit", id: "e1", parentId: prev, timestamp: "2026-01-01T00:06:10.000Z", targetId: "m900", replacement: null });

fs.writeFileSync(file, es.map((e) => JSON.stringify(e)).join("\n") + "\n");

const texts = (ms) => ms.flatMap((m) => (m.content || []).filter((c) => c.type === "text").map((c) => c.text));

try {
  // 1) 一页一页翻到底：必须拿到全部可显示条目，最早的是第 1 句
  let before = null, pages = 0, got = [], older = 0;
  for (;;) {
    const d = readSessionMessages(DIR, file, { limit: 100, before });
    pages++;
    assert.ok(d.messages.length <= 100, `每页不超 limit（第 ${pages} 页 ${d.messages.length} 条）`);
    got.push(...d.messages);
    older = d.olderCount;
    if (!older) break;
    assert.ok(d.oldestEntryId, "还有更早的就必须给游标");
    before = d.oldestEntryId;
    assert.ok(pages < 50, "翻页次数异常");
  }
  const shown = texts(got);
  assert.ok(shown.includes("第 1 句"), "必须能翻到第一句（压缩点之前的条目不能剪掉）");
  assert.ok(shown.includes("第 300 句") && shown.includes("第 301 句"), "压缩点两侧都要能翻到");
  assert.ok(shown.includes("第 800 句"), "最近的消息也要在");
  assert.ok(shown.filter((t) => /^第 \d+ 句$/.test(t)).length === 800, `800 句一条不少（实到 ${shown.filter((t) => /^第 \d+ 句$/.test(t)).length}）`);
  assert.ok(!shown.includes("这条被删了"), "context_edit 删掉的不再出现");
  assert.ok(!shown.includes("分支外的消息"), "当前分支外的条目不混进来");
  const div = got.filter((m) => m.role === "compactionSummary");
  assert.equal(div.length, 2, "两个压缩分隔条都保留");
  console.log(`✓ 翻了 ${pages} 页共 ${got.length} 条，第一句到第 800 句全都在（压缩点不剪历史，2 个压缩分隔条保留）`);

  // 2) 服务端报的总数与 olderCount 自洽
  const first = readSessionMessages(DIR, file, { limit: 100 });
  assert.equal(first.olderCount, 702, `olderCount = 可显示条目 - 本页（实得 ${first.olderCount}）`);
  assert.equal(first.totalMessages, 802, "totalMessages 是全分支可显示条数");
  assert.ok(first.messages.some((m) => /^第 80[0-9] 句$/.test(texts([m])[0] || "")), "默认给最近的一页");
  console.log(`✓ 首页：${first.messages.length} 条、还有 ${first.olderCount} 条更早、total ${first.totalMessages}`);

  // 3) 游标失效要报 409（分支变了让界面重开）
  assert.throws(() => readSessionMessages(DIR, file, { limit: 50, before: "不存在的id" }), (e) => e.status === 409);
  console.log("✓ 游标失效返回 409");

  // 4) 没有压缩的普通会话：limit 只切最近 N 条，翻页同样见底
  const plain = `${DIR}/2026-01-02T00-00-00-000Z_${SID}.jsonl`;
  const pe = [{ type: "session", version: 3, id: SID, timestamp: "2026-01-02T00:00:00.000Z", cwd: DIR }];
  let p2 = null;
  for (let i = 1; i <= 250; i++) { pe.push({ type: "message", id: `p${i}`, parentId: p2, timestamp: "2026-01-02T00:00:01.000Z", message: { role: "user", content: [{ type: "text", text: `P${i}` }] } }); p2 = `p${i}`; }
  fs.writeFileSync(plain, pe.map((e) => JSON.stringify(e)).join("\n") + "\n");
  let b2 = null, n = 0, all = [];
  for (;;) {
    const d = readSessionMessages(DIR, plain, { limit: 100, before: b2 });
    n++; all.push(...d.messages);
    if (!d.olderCount) break;
    b2 = d.oldestEntryId;
  }
  assert.equal(all.length, 250, "无压缩会话也要翻到底");
  assert.ok(texts(all).includes("P1"), "也要能翻到 P1");
  assert.ok(texts(all).includes("P250"), "最近的 P250 也要在");
  console.log(`✓ 无压缩会话：${n} 页拿到全部 250 条，最早 P1`);

  console.log("\n全部通过");
} finally {
  fs.rmSync(DIR, { recursive: true, force: true });
}
