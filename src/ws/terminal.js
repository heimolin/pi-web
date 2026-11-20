import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { safeJoin, expandPath } from "../util.js";

const require = createRequire(import.meta.url);

let pty = null;
try {
  pty = require("node-pty");
} catch {
  pty = null;
}

/** /ws/term?cwd=<dir> — local interactive shell (node-pty, `script` fallback). */
export function handleTerminalSocket(ws, req, url, ctx) {
  const { cfg } = ctx;
  if (cfg.readOnly) {
    ws.send(JSON.stringify({ type: "error", message: "只读模式已禁用终端" }));
    ws.close(1002, "read only");
    return;
  }
  const requested = url.searchParams.get("cwd") || cfg.workspaces[0];
  const cwd = safeJoin(cfg.workspaces, requested);
  if (!cwd) {
    ws.send(
      JSON.stringify({
        type: "error",
        message: `终端目录不在允许的工作区内: ${requested}（可在界面添加为工作区，或启动时加 --workspace）`,
        code: "outside_workspace",
        path: expandPath(requested) || requested,
      }),
    );
    ws.close(1002, "bad cwd");
    return;
  }
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
    ws.send(JSON.stringify({ type: "error", message: `终端目录不存在: ${cwd}`, code: "missing_dir", path: cwd }));
    ws.close(1002, "missing cwd");
    return;
  }
  const cols = Math.max(Number(url.searchParams.get("cols") || 100), 20);
  const rows = Math.max(Number(url.searchParams.get("rows") || 28), 5);
  const shell = process.env.SHELL || "/bin/bash";

  let term = null;
  let mode = "pty";
  try {
    if (pty) {
      term = pty.spawn(shell, ["-i"], {
        name: "xterm-256color",
        cols,
        rows,
        cwd,
        env: { ...process.env, TERM: "xterm-256color", PI_WEB: "1" },
      });
      term.onData((d) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "data", dataB64: Buffer.from(d, "utf8").toString("base64") })));
      term.onExit(({ exitCode, signal }) => {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "exit", exitCode, signal }));
        ws.close(1000, "shell exited");
      });
    } else {
      mode = "script";
      const { spawn } = require("node:child_process");
      const child = spawn(
        "script",
        ["-q", "-c", `TERM=xterm-256color ${shell} -i`, "/dev/null"],
        { cwd, env: { ...process.env, TERM: "xterm-256color" } },
      );
      term = {
        write: (s) => child.stdin.write(s),
        resize: () => {},
        kill: () => child.kill("SIGKILL"),
        onData: (cb) => child.stdout.on("data", (b) => cb(b.toString("utf8"))),
        onExit: (cb) => child.on("exit", (code) => cb({ exitCode: code })),
      };
      term.onData((d) => ws.readyState === 1 && ws.send(JSON.stringify({ type: "data", dataB64: Buffer.from(d, "utf8").toString("base64") })));
      term.onExit(({ exitCode }) => {
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: "exit", exitCode }));
        ws.close(1000, "shell exited");
      });
    }
  } catch (err) {
    ws.send(JSON.stringify({ type: "error", message: `无法启动终端: ${err.message}` }));
    ws.close(1011, "pty error");
    return;
  }

  ws.send(JSON.stringify({ type: "ready", cwd, shell, mode, ptyAvailable: !!pty, hostname: os.hostname(), home: os.homedir() }));

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }
    if (msg.type === "data") {
      const text = msg.dataB64 ? Buffer.from(msg.dataB64, "base64").toString("utf8") : String(msg.data ?? "");
      try {
        term.write(text);
      } catch {}
    } else if (msg.type === "resize") {
      try {
        term.resize(Math.max(Number(msg.cols) || 80, 2), Math.max(Number(msg.rows) || 24, 2));
      } catch {}
    } else if (msg.type === "close") {
      try {
        term.kill();
      } catch {}
      ws.close(1000, "closed");
    }
  });

  const cleanup = () => {
    try {
      term.kill();
    } catch {}
  };
  ws.on("close", cleanup);
  ws.on("error", cleanup);
}

export function defaultShell() {
  return process.env.SHELL || "/bin/bash";
}
export function terminalAvailable() {
  return !!pty;
}
export { path, os };
