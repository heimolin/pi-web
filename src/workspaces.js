import fs from "node:fs";
import path from "node:path";
import { atomicWrite, expandPath, inRoots } from "./util.js";

/**
 * Workspaces come from two places:
 *  - config (config.json / --workspace / PI_WEB_WORKSPACES)  -> read-only here
 *  - runtime additions made in the UI, persisted to <dataDir>/workspaces.json
 */

function storePath(cfg) {
  return path.join(cfg.dataDir, "workspaces.json");
}

function readStore(cfg) {
  try {
    const raw = JSON.parse(fs.readFileSync(storePath(cfg), "utf8"));
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.workspaces) ? raw.workspaces : [];
    return list.map((p) => expandPath(p)).filter(Boolean);
  } catch {
    return [];
  }
}

function writeStore(cfg) {
  try {
    atomicWrite(storePath(cfg), JSON.stringify({ workspaces: cfg.dynamicWorkspaces }, null, 2) + "\n");
    return true;
  } catch (err) {
    console.warn(`[pi-web] 无法保存工作区列表 ${storePath(cfg)}: ${err.message}`);
    return false;
  }
}

/** Merge runtime workspaces (data/workspaces.json) into cfg. Call once at startup. */
export function initWorkspaces(cfg) {
  cfg.configWorkspaces = [...cfg.workspaces];
  cfg.dynamicWorkspaces = readStore(cfg).filter((p) => !cfg.configWorkspaces.includes(p));
  cfg.workspaces = [...cfg.configWorkspaces, ...cfg.dynamicWorkspaces];
  return cfg.workspaces;
}

function bad(message, status = 400, extra = {}) {
  const err = new Error(message);
  err.status = status;
  Object.assign(err, extra);
  return err;
}

/** Add a directory to the runtime workspace list (validated + persisted). */
export function addWorkspace(cfg, p) {
  const abs = expandPath(typeof p === "string" ? p : "");
  if (!abs) throw bad("请提供目录路径（支持 ~ 开头）");
  let st;
  try {
    st = fs.statSync(abs);
  } catch {
    throw bad(`目录不存在: ${abs}`, 400, { path: abs, code: "missing_dir" });
  }
  if (!st.isDirectory()) throw bad(`不是目录: ${abs}`, 400, { path: abs, code: "not_a_dir" });

  const fromConfig = cfg.configWorkspaces.includes(abs);
  const already = cfg.workspaces.includes(abs);
  const covered = !already && inRoots(cfg.workspaces, abs);
  if (!already && !covered) {
    cfg.workspaces.push(abs);
    if (!fromConfig) cfg.dynamicWorkspaces.push(abs);
  }
  const persisted = !fromConfig ? writeStore(cfg) : true;
  const effective = covered || already;
  return {
    path: abs,
    dynamic: !fromConfig,
    already,
    covered,
    persisted,
    workspaces: [...cfg.workspaces],
    note: effective ? `该目录已经在现有工作区内，无需单独添加` : undefined,
  };
}

/** Remove a runtime-added workspace. Config workspaces must be removed in config. */
export function removeWorkspace(cfg, p) {
  const abs = expandPath(typeof p === "string" ? p : "");
  if (!abs) throw bad("请提供目录路径");
  if (cfg.configWorkspaces.includes(abs)) {
    throw bad("该工作区来自 config.json / 命令行 / 默认值，请在配置中移除", 400, { path: abs });
  }
  const before = cfg.dynamicWorkspaces.length;
  cfg.dynamicWorkspaces = cfg.dynamicWorkspaces.filter((x) => x !== abs);
  cfg.workspaces = [...cfg.configWorkspaces, ...cfg.dynamicWorkspaces];
  writeStore(cfg);
  return { removed: cfg.dynamicWorkspaces.length !== before, path: abs, workspaces: [...cfg.workspaces] };
}

export { storePath };
