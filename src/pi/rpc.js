import { spawn } from "node:child_process";
import { createLineSplitter, piChildEnv, uuid } from "../util.js";

/**
 * Long-lived `pi --mode rpc` subprocess.
 * Protocol: JSONL commands in, JSONL responses + session events out.
 */
export class PiRpc {
  constructor({ cfg, cwd, args = [], label = "" }) {
    this.cfg = cfg;
    this.cwd = cwd;
    this.args = args;
    this.label = label;
    this.child = null;
    this.pending = new Map();
    this.dialogs = new Map();
    this.seq = 0;
    this.startedAt = Date.now();
    this.exited = null;
    this.stderrTail = [];
    this.onEvent = () => {};
    this.onUiRequest = () => {};
    this.onExit = () => {};
    this.onState = () => {};
  }

  async start() {
    const args = ["--mode", "rpc", ...this.args];
    const bin = this.cfg.piBin;
    let child;
    try {
      child = spawn(bin, args, { cwd: this.cwd, env: piChildEnv(this.cfg), stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      throw new Error(`无法启动 ${bin}: ${err.message}`);
    }
    this.child = child;
    this.argv = args;

    child.stdout.on("data", createLineSplitter((line) => this.#handleLine(line)));
    child.stderr.on("data", (d) => {
      const text = d.toString("utf8");
      for (const l of text.split("\n")) {
        if (l.trim()) {
          this.stderrTail.push(l);
          if (this.stderrTail.length > 60) this.stderrTail.shift();
        }
      }
    });
    child.on("error", (err) => {
      this.stderrTail.push(`spawn error: ${err.message}`);
    });
    child.on("exit", (code, signal) => {
      this.exited = { code, signal };
      for (const [, p] of this.pending) p.reject(new Error(`pi 进程已退出 (${code ?? signal})`));
      this.pending.clear();
      this.onExit({ code, signal });
    });
    return this;
  }

  #handleLine(line) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      return;
    }
    if (rec.type === "response") {
      const p = rec.id ? this.pending.get(rec.id) : null;
      if (p) {
        this.pending.delete(rec.id);
        if (rec.success) p.resolve(rec.data ?? null);
        else {
          const err = new Error(rec.error || `${rec.command} 执行失败`);
          err.command = rec.command;
          p.reject(err);
        }
      }
      return;
    }
    if (rec.type === "extension_ui_request") {
      if (["select", "confirm", "input", "editor"].includes(rec.method)) this.dialogs.set(rec.id, rec);
      this.onUiRequest(rec);
      return;
    }
    this.seq += 1;
    this.onEvent(rec);
  }

  /** Send one RPC command; resolves with `data`, rejects with the protocol error. */
  command(cmd, { timeoutMs = 0 } = {}) {
    if (!this.child || this.exited) {
      return Promise.reject(new Error(`pi 进程未运行${this.exited ? ` (退出码 ${this.exited.code ?? this.exited.signal})` : ""}`));
    }
    const id = cmd.id || uuid();
    return new Promise((resolve, reject) => {
      let timer;
      const done = (fn) => {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        fn();
      };
      this.pending.set(id, {
        resolve: (v) => done(() => resolve(v)),
        reject: (e) => done(() => reject(e)),
      });
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`命令 ${cmd.type} 超时`));
        }, timeoutMs);
        timer.unref?.();
      }
      const payload = JSON.stringify({ ...cmd, id });
      this.child.stdin.write(payload + "\n", (err) => {
        if (err) done(() => reject(err));
      });
    });
  }

  respondDialog(id, response) {
    this.dialogs.delete(id);
    if (!this.child || this.exited) return;
    this.child.stdin.write(JSON.stringify({ type: "extension_ui_response", id, ...response }) + "\n");
  }

  pendingDialogs() {
    return [...this.dialogs.values()];
  }

  get running() {
    return !!this.child && !this.exited;
  }

  /** Ask pi to shut down cleanly, then force kill. */
  async close({ forceMs = 4000 } = {}) {
    if (!this.child || this.exited) return;
    try {
      this.child.stdin.end();
    } catch {}
    await new Promise((resolve) => {
      const t = setTimeout(() => {
        try {
          this.child.kill("SIGKILL");
        } catch {}
        resolve();
      }, forceMs);
      this.child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  kill() {
    try {
      this.child?.kill("SIGKILL");
    } catch {}
  }
}
