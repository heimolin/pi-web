#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

import { loadConfig, USAGE } from "./src/config.js";
import { initWorkspaces } from "./src/workspaces.js";
import { Auth } from "./src/auth.js";
import { PiManager } from "./src/pi/manager.js";
import { handleFs } from "./src/api/fs.js";
import { handlePiApi } from "./src/api/pi.js";
import { handleSessionsApi } from "./src/api/sessions.js";
import { handlePiSocket, startWsHeartbeat } from "./src/ws/session.js";
import { handleTerminalSocket, terminalAvailable } from "./src/ws/terminal.js";
import { send, sendError, guessMime } from "./src/util.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(HERE, "public");

const cfg = loadConfig();
fs.mkdirSync(cfg.dataDir, { recursive: true });
initWorkspaces(cfg);

const auth = new Auth(cfg);
const manager = new PiManager(cfg);
manager.startGc();
const ctx = { cfg, manager, auth };

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: "forbidden" });
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    if (!path.extname(file)) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(fs.readFileSync(path.join(PUBLIC, "index.html")));
    }
    return send(res, 404, { error: "not found" });
  }
  // 内部工具：改完就希望立刻生效，直接 no-store 永不缓存（no-cache 仍可能被浏览器拿旧副本糊弄）。
  // 文件都很小（app.js ~130KB），每次现取不心疼；ETag/Last-Modified 也不发，免得 304 又命中旧缓存。
  res.writeHead(200, { "Content-Type": guessMime(file), "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  try {
    if (!auth.originOk(req)) return send(res, 403, { error: "跨源请求被拒绝" });

    if (url.pathname === "/api/auth" && req.method === "GET") {
      return send(res, 200, auth.status(req));
    }
    if (url.pathname === "/api/login" && req.method === "POST") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {}
      const r = auth.login(req, res, body);
      return send(res, r.ok ? 200 : 401, r);
    }
    if (url.pathname === "/api/logout" && req.method === "POST") {
      return send(res, 200, auth.logout(req, res));
    }
    if (url.pathname === "/api/health") return send(res, 200, { ok: true, host: cfg.host, port: cfg.port });

    if (url.pathname.startsWith("/api/")) {
      if (!auth.authorize(req, url)) return send(res, 401, { error: "未授权", needAuth: auth.enabled });
      if (url.pathname.startsWith("/api/fs/")) return await handleFs(req, res, url, ctx);
      if (url.pathname.startsWith("/api/pi/")) return await handlePiApi(req, res, url, ctx);
      if (
        url.pathname === "/api/sessions" ||
        url.pathname.startsWith("/api/sessions/") ||
        url.pathname === "/api/launch" ||
        url.pathname === "/api/close" ||
        url.pathname === "/api/running"
      ) {
        return await handleSessionsApi(req, res, url, ctx);
      }
      return send(res, 404, { error: `未知端点 ${url.pathname}` });
    }

    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "method not allowed" });
    return serveStatic(req, res, url);
  } catch (err) {
    return sendError(res, err);
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
startWsHeartbeat(wss);

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  if (!url.pathname.startsWith("/ws/")) {
    socket.destroy();
    return;
  }
  if (!auth.authorize(req, url)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    try {
      if (url.pathname.startsWith("/ws/pi/")) handlePiSocket(ws, req, url, ctx);
      else if (url.pathname === "/ws/term") handleTerminalSocket(ws, req, url, ctx);
      else {
        ws.send(JSON.stringify({ type: "error", message: "未知的 websocket 路径" }));
        ws.close(1002, "unknown path");
      }
    } catch (err) {
      try {
        ws.send(JSON.stringify({ type: "error", message: err.message }));
        ws.close(1011, "error");
      } catch {}
    }
  });
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[pi-web] 端口 ${cfg.port} 已被占用；请使用 --port 指定其它端口，或先停止占用进程。`);
  } else if (err.code === "EACCES") {
    console.error(`[pi-web] 无权限监听 ${cfg.host}:${cfg.port}（端口 <1024 需要 root 或 CAP_NET_BIND_SERVICE）。`);
  } else {
    console.error("[pi-web] 服务错误:", err.message);
  }
  process.exit(1);
});

server.on("clientError", (err, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

server.listen(cfg.port, cfg.host, () => {
  const shownHost = cfg.host === "0.0.0.0" || cfg.host === "::" ? "127.0.0.1" : cfg.host;
  const url = `http://${shownHost}:${cfg.port}/`;
  console.log("pi-web 已启动");
  console.log(`  界面:     ${url}`);
  console.log(`  监听:     ${cfg.host}:${cfg.port}`);
  console.log(`  pi:       ${cfg.piBin}`);
  console.log(`  工作区:   ${cfg.workspaces.join(", ")}${cfg.dynamicWorkspaces.length ? `（其中 ${cfg.dynamicWorkspaces.length} 个来自 data/workspaces.json）` : ""}`);
  console.log(`  会话目录: ${cfg.sessionsDir}`);
  console.log(`  终端:     ${terminalAvailable() ? "node-pty 可用" : "node-pty 不可用（回退 script）"}`);
  if (auth.mode === "off") {
    console.log("  鉴权:     已关闭（任何来源都无需密码）");
  } else if (auth.mode === "always") {
    console.log("  鉴权:     强制开启（所有来源都需要密码）");
    console.log(`  密码:     ${auth.password}${auth.generated ? "（随机，仅本次启动）" : ""}`);
  } else {
    console.log("  鉴权:     auto（回环 + 受信网段免鉴权，其他来源需要密码）");
    console.log(`  受信网段: ${auth.trusted.join(", ")}`);
    if (auth.generated) console.log(`  密码:     ${auth.password}（随机生成，仅本次启动；在 config.json 里设 password 可固定）`);
    else if (auth.password) console.log("  密码:     已配置（仅非受信来源需要）");
    if (auth.trustProxy) console.log("  代理:     信任 X-Forwarded-For（仅在确实处于可信反代后面时开启）");
  }
  if (auth.mode !== "off" && !cfg.isLoopback) {
    console.log("  提醒:     终端与文件面板等同于 shell，请确认网络边界安全");
  }
  if (cfg.readOnly) console.log("  模式:     只读");
});

let closing = false;
async function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n[pi-web] 收到 ${signal}，正在关闭 ${manager.list().length} 个 pi 进程…`);
  try {
    await manager.closeAll();
  } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000);
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

if (process.env.PI_WEB_PRINT_USAGE) process.stdout.write(USAGE);
