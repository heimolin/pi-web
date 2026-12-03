/** sessionCwds（哪些目录里有会话）的回归测试。用法: node test/cwds-test.mjs */
import fs from "node:fs";
import assert from "node:assert/strict";
import { sessionCwds } from "../src/pi/sessionfiles.js";

const TMP = fs.mkdtempSync("/tmp/pi-web-cwds-");
let n = 0;

function mk(id, cwd, when) {
  const file = `${TMP}/${id}.jsonl`;
  const lines = [JSON.stringify({ type: "session", version: 3, id, timestamp: new Date(when).toISOString(), cwd })];
  lines.push(JSON.stringify({ type: "message", id: `${id}m`, parentId: null, timestamp: new Date(when).toISOString(), message: { role: "user", content: [{ type: "text", text: `会话 ${id}` }], usage: { input: 0, output: 0 } } }));
  fs.writeFileSync(file, lines.join("\n") + "\n");
  // 列表排序用的是文件 mtime（不是里面的时间戳），测试里要显式刷时间，不然同一毫秒内不稳定
  const t = new Date(when);
  fs.utimesSync(file, t, t);
}

const T0 = Date.parse("2026-01-01T00:00:00Z");
mk("a1", "/work/a", T0);
mk("b1", "/work/b", T0 + 1000);
mk("b2", "/work/b", T0 + 2000);
mk("c1", "/work/x/y", T0 + 3000);

const cwds = sessionCwds(TMP);
assert.deepEqual(cwds.map((c) => c.cwd), ["/work/x/y", "/work/b", "/work/a"], "按最近改动排序");
assert.deepEqual(cwds.map((c) => c.count), [1, 2, 1], "每个目录的会话数要对");
assert.ok(cwds[1].latest >= T0 + 2000, "latest 要带上最近时间");
console.log(`✓ ${++n} 统计与排序正确：${cwds.map((c) => `${c.cwd}(${c.count})`).join(" ")}`);

// 上限：limit 只影响扫到的会话数
const two = sessionCwds(TMP, { limit: 2 });
assert.ok(two.length >= 1 && two.reduce((s, c) => s + c.count, 0) <= 2, "limit 要生效");
console.log(`✓ ${++n} limit 生效（limit=2 时共 ${two.reduce((s, c) => s + c.count, 0)} 条）`);

// 没有会话目录时不炸
assert.deepEqual(sessionCwds(`${TMP}/nope`), [], "目录不存在要返回空");
console.log(`✓ ${++n} 目录不存在返回空`);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n全部通过（${n} 项）`);
