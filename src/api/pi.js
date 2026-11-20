import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { send, sendError, atomicWrite, piChildEnv } from "../util.js";
import { storePath } from "../workspaces.js";
import { PiRpc } from "../pi/rpc.js";

export function piAgentDir(cfg) {
  return process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
}

function runPi(cfg, args, { timeoutMs = 30_000, cwd } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cfg.piBin, args, { cwd: cwd || process.cwd(), env: piChildEnv(cfg) });
    } catch (err) {
      resolve({ ok: false, stdout: "", stderr: err.message });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, stdout, stderr: stderr + e.message });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

function readJsonFile(p) {
  if (!fs.existsSync(p)) return { exists: false, raw: "", json: null, path: p };
  const raw = fs.readFileSync(p, "utf8");
  let json = null;
  let error = null;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    error = e.message;
  }
  return { exists: true, raw, json, error, path: p };
}

function maskValue(v) {
  const s = String(v ?? "");
  if (s.length <= 8) return "*".repeat(s.length);
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

function maskDeep(obj) {
  if (Array.isArray(obj)) return obj.map(maskDeep);
  if (obj && typeof obj === "object") {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (/(key|token|secret|password|credential)/i.test(k)) out[k] = maskValue(v);
      else out[k] = maskDeep(v);
    }
    return out;
  }
  return obj;
}

let modelsCache = { at: 0, data: null };

async function fetchAvailableModels(cfg) {
  if (modelsCache.data && Date.now() - modelsCache.at < 20_000) return modelsCache.data;
  const rpc = new PiRpc({ cfg, cwd: process.cwd(), args: ["--no-session"], label: "models-probe" });
  await rpc.start();
  try {
    const data = await rpc.command({ type: "get_available_models" }, { timeoutMs: 25_000 });
    modelsCache = { at: Date.now(), data };
    return data;
  } finally {
    await rpc.close();
  }
}

export async function handlePiApi(req, res, url, ctx) {
  const { cfg, manager } = ctx;
  const seg = url.pathname.replace("/api/pi/", "");
  const agentDir = piAgentDir(cfg);
  const settingsPath = path.join(agentDir, "settings.json");
  const modelsPath = path.join(agentDir, "models.json");
  const authPath = path.join(agentDir, "auth.json");

  try {
    if (seg === "info") {
      const v = await runPi(cfg, ["--version"], { timeoutMs: 10_000 });
      return send(res, 200, {
        piVersion: v.ok ? v.stdout.trim() : `错误: ${v.stderr}`,
        piBin: cfg.piBin,
        agentDir,
        sessionsDir: cfg.sessionsDir,
        workspaces: cfg.workspaces,
        workspaceDetails: cfg.workspaces.map((w) => ({
          path: w,
          exists: fs.existsSync(w),
          dynamic: (cfg.dynamicWorkspaces || []).includes(w),
        })),
        workspaceStore: storePath(cfg),
        maxSessions: cfg.maxSessions,
        readOnly: cfg.readOnly,
        running: manager.list(),
        files: {
          settings: { path: settingsPath, exists: fs.existsSync(settingsPath) },
          models: { path: modelsPath, exists: fs.existsSync(modelsPath) },
          auth: { path: authPath, exists: fs.existsSync(authPath) },
        },
      });
    }

    if (seg === "settings" && req.method === "GET") return send(res, 200, readJsonFile(settingsPath));
    if (seg === "settings" && req.method === "PUT") {
      if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
      const body = await readJson(req);
      const text = typeof body.raw === "string" ? body.raw : JSON.stringify(body.json ?? {}, null, 2);
      JSON.parse(text);
      if (fs.existsSync(settingsPath)) fs.copyFileSync(settingsPath, `${settingsPath}.bak`);
      atomicWrite(settingsPath, text);
      return send(res, 200, { ok: true, path: settingsPath });
    }

    if (seg === "models-config" && req.method === "GET") return send(res, 200, readJsonFile(modelsPath));
    if (seg === "models-config" && req.method === "PUT") {
      if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
      const body = await readJson(req);
      const text = typeof body.raw === "string" ? body.raw : JSON.stringify(body.json ?? {}, null, 2);
      JSON.parse(text);
      if (fs.existsSync(modelsPath)) fs.copyFileSync(modelsPath, `${modelsPath}.bak`);
      atomicWrite(modelsPath, text);
      modelsCache = { at: 0, data: null };
      return send(res, 200, { ok: true, path: modelsPath });
    }

    if (seg === "models") {
      const live = manager.list().find((s) => s.running);
      if (live) {
        const data = await manager.send(live.id, { type: "get_available_models" });
        modelsCache = { at: Date.now(), data };
        return send(res, 200, { models: data?.models || [], source: "session", session: live.id });
      }
      const data = await fetchAvailableModels(cfg);
      return send(res, 200, { models: data?.models || [], source: "probe" });
    }

    if (seg === "auth") {
      const authFile = readJsonFile(authPath);
      const modelsFile = readJsonFile(modelsPath);
      const providers = Object.entries(modelsFile.json?.providers || {});
      const checks = [];
      for (const [name, def] of providers.slice(0, 8)) {
        const modelId = def.models?.[0]?.id;
        const args = ["auth", "check", "--provider", name];
        if (modelId) args.push("--model", modelId);
        const r = await runPi(cfg, args, { timeoutMs: 20_000 });
        checks.push({ provider: name, baseUrl: def.baseUrl || "", ok: r.ok, output: (r.stdout || r.stderr || "").trim().split("\n").slice(0, 6).join("\n") });
      }
      const envKeys = Object.keys(process.env)
        .filter((k) => /_(API_KEY|API_TOKEN|ACCESS_TOKEN|KEY|TOKEN)$/i.test(k) && /^(ANTHROPIC|OPENAI|GEMINI|GOOGLE|XAI|MISTRAL|DEEPSEEK|MOONSHOT|Z.AI|ZAI|GROQ|OPENROUTER|LOCAL)/i.test(k))
        .map((k) => ({ name: k, value: maskValue(process.env[k]) }));
      return send(res, 200, {
        checks,
        envKeys,
        authFile: authFile.exists ? maskDeep(authFile.json ?? {}) : null,
        note: "在终端使用 pi auth … 或在 models.json 中配置 providers",
      });
    }

    if (seg === "packages" && req.method === "GET") {
      const r = await runPi(cfg, ["list"], { timeoutMs: 25_000 });
      return send(res, 200, { ok: r.ok, output: (r.stdout || r.stderr || "").trim() });
    }

    if (seg === "packages/install" && req.method === "POST") {
      if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
      const body = await readJson(req);
      const source = String(body.source || "").trim();
      if (!source) return send(res, 400, { error: "缺少 source" });
      const r = await runPi(cfg, ["install", source], { timeoutMs: 180_000 });
      return send(res, r.ok ? 200 : 500, { ok: r.ok, output: (r.stdout || "") + (r.stderr || "") });
    }

    if (seg === "packages/remove" && req.method === "POST") {
      if (cfg.readOnly) return send(res, 403, { error: "只读模式" });
      const body = await readJson(req);
      const source = String(body.source || "").trim();
      if (!source) return send(res, 400, { error: "缺少 source" });
      const r = await runPi(cfg, ["remove", source], { timeoutMs: 120_000 });
      return send(res, r.ok ? 200 : 500, { ok: r.ok, output: (r.stdout || "") + (r.stderr || "") });
    }

    if (seg === "commands") {
      const live = manager.list().find((s) => s.running);
      if (!live) return send(res, 200, { commands: [] });
      const data = await manager.send(live.id, { type: "get_commands" });
      return send(res, 200, { commands: data?.commands || [] });
    }

    const err = new Error(`未知端点 /api/pi/${seg}`);
    err.status = 404;
    throw err;
  } catch (err) {
    return sendError(res, err);
  }
}

async function readJson(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
