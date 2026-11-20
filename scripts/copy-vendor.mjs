// 把 xterm.js 的 UMD 资源复制到 public/vendor，避免依赖 CDN
import fs from "node:fs";
import path from "node:path";
const root = path.join(import.meta.dirname, "..");
const out = path.join(root, "public", "vendor");
fs.mkdirSync(out, { recursive: true });
const files = [
  ["node_modules/@xterm/xterm/lib/xterm.js", "xterm.js"],
  ["node_modules/@xterm/xterm/css/xterm.css", "xterm.css"],
  ["node_modules/@xterm/addon-fit/lib/addon-fit.js", "addon-fit.js"],
];
for (const [src, dst] of files) {
  const from = path.join(root, src);
  if (!fs.existsSync(from)) {
    console.warn(`跳过 ${src}（未安装，请先 npm install）`);
    continue;
  }
  fs.copyFileSync(from, path.join(out, dst));
  console.log("复制", src, "->", "public/vendor/" + dst);
}
