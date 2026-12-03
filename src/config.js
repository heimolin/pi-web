import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandPath } from "./util.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const DEFAULTS = {
  host: "127.0.0.1",
  port: 8787,
  piBin: "pi",
  piExtraArgs: [],
  piEnv: {},
  sessionsDir: path.join(os.homedir(), ".pi", "agent", "sessions"),
  workspaces: [os.homedir()],
  dataDir: path.join(HERE, "..", "data"),
  password: null,
  auth: "auto",
  trustedNetworks: null,
  trustProxy: false,
  maxSessions: 6,
  idleShutdownMs: 30 * 60 * 1000,
  keepSubagentSessions: true,
  subagentHoldMaxMs: 24 * 60 * 60 * 1000,
  eventBuffer: 400,
  uploadMaxBytes: 200 * 1024 * 1024,
  readOnly: false,
};

function parseArgs(argv) {
  const out = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--host" || a === "-H") out.host = next();
    else if (a === "--port" || a === "-p") out.port = Number(next());
    else if (a === "--pi-bin") out.piBin = next();
    else if (a === "--sessions-dir") out.sessionsDir = next();
    else if (a === "--workspace" || a === "-w") {
      out.workspaces = (out.workspaces || []).concat(next());
    }
    else if (a === "--data-dir") out.dataDir = next();
    else if (a === "--password") out.password = next();
    else if (a === "--no-auth") out.password = "";
    else if (a === "--auth") out.auth = next();
    else if (a === "--trusted-networks") out.trustedNetworks = next();
    else if (a === "--trust-proxy") out.trustProxy = true;
    else if (a === "--max-sessions") out.maxSessions = Number(next());
    else if (a === "--idle-minutes") out.idleShutdownMs = Number(next()) * 60 * 1000;
    else if (a === "--no-keep-subagent-sessions") out.keepSubagentSessions = false;
    else if (a === "--subagent-hold-hours") out.subagentHoldMaxMs = Number(next()) * 60 * 60 * 1000;
    else if (a === "--read-only") out.readOnly = true;
    else if (a === "--config") out.configFile = next();
    else if (a === "--help" || a === "-h") out.help = true;
    else rest.push(a);
  }
  return { opts: out, rest };
}

function expand(p) {
  if (!p) return p;
  return expandPath(p) ?? path.resolve(String(p));
}

const USAGE = `pi-web — 在浏览器中控制本地 pi

用法: pi-web [选项]

  -H, --host <ip>        监听地址 (默认 127.0.0.1)
  -p, --port <port>      监听端口 (默认 8787)
  -w, --workspace <dir>  允许访问的工作目录，可重复（界面上也可直接输入并添加）
      --sessions-dir <d> pi 会话目录 (默认 ~/.pi/agent/sessions)
      --pi-bin <path>    pi 可执行文件 (默认 pi)
      --data-dir <dir>   pi-web 数据目录 (默认 ./data)
      --password <pw>    访问密码
      --no-auth          完全关闭鉴权
      --auth <mode>      鉴权模式 auto|always|off (默认 auto)
                         auto: 回环 + 受信网段免鉴权，其他来源需要密码
      --trusted-networks <list>  受信网段(CIDR)，逗号分隔，覆盖默认值
      --trust-proxy      信任 X-Forwarded-For 里的客户端 IP（反向代理后）
      --max-sessions <n> 最大并发 pi 进程数 (默认 6)
      --idle-minutes <n> 空闲 pi 进程回收时间，分钟 (默认 30)
      --no-keep-subagent-sessions  即使有后台子代理在跑也照空闲回收（默认不回收）
      --subagent-hold-hours <n>    后台子代理最长可挡回收多少小时 (默认 24)
      --read-only        只读模式（禁止写文件/删除/执行）
      --config <file>    指定配置文件 (默认 ./config.json)

环境变量: PI_WEB_HOST PI_WEB_PORT PI_WEB_PASSWORD PI_WEB_WORKSPACES
          PI_WEB_PI_BIN PI_WEB_SESSIONS_DIR PI_WEB_DATA_DIR PI_WEB_CONFIG
          PI_WEB_AUTH PI_WEB_TRUSTED_NETWORKS PI_WEB_TRUST_PROXY
          PI_WEB_MAX_SESSIONS PI_WEB_IDLE_MINUTES PI_WEB_READ_ONLY
          PI_WEB_KEEP_SUBAGENT_SESSIONS PI_WEB_SUBAGENT_HOLD_MAX_HOURS
`;

export function loadConfig(argv = process.argv.slice(2)) {
  const { opts } = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const configFile = opts.configFile || process.env.PI_WEB_CONFIG || path.join(process.cwd(), "config.json");
  let fileCfg = {};
  if (fs.existsSync(configFile)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(configFile, "utf8"));
    } catch (err) {
      console.warn(`[pi-web] 配置文件解析失败 ${configFile}: ${err.message}`);
    }
  }

  const env = process.env;
  const envWorkspaces = env.PI_WEB_WORKSPACES
    ? env.PI_WEB_WORKSPACES.split(path.delimiter).filter(Boolean)
    : undefined;
  const fileAuth = typeof fileCfg.auth === "string" ? fileCfg.auth : fileCfg.auth?.mode;
  const fileNets = Array.isArray(fileCfg.trustedNetworks)
    ? fileCfg.trustedNetworks
    : typeof fileCfg.auth === "object"
      ? fileCfg.auth.trustedNetworks
      : undefined;

  const pick = (key, ...sources) => {
    for (const s of sources) if (s !== undefined && s !== null) return s;
    return DEFAULTS[key];
  };

  const cfg = {
    configFile,
    host: pick("host", opts.host, env.PI_WEB_HOST, fileCfg.host),
    port: pick("port", opts.port, env.PI_WEB_PORT ? Number(env.PI_WEB_PORT) : undefined, fileCfg.port),
    piBin: pick("piBin", opts.piBin, env.PI_WEB_PI_BIN, fileCfg.piBin),
    piExtraArgs: fileCfg.piExtraArgs || [],
    piEnv: fileCfg.piEnv || {},
    sessionsDir: expand(pick("sessionsDir", opts.sessionsDir, env.PI_WEB_SESSIONS_DIR, fileCfg.sessionsDir)),
    dataDir: expand(pick("dataDir", opts.dataDir, env.PI_WEB_DATA_DIR, fileCfg.dataDir)),
    workspaces: (opts.workspaces || envWorkspaces || fileCfg.workspaces || DEFAULTS.workspaces).map(expand),
    password: pick("password", opts.password, env.PI_WEB_PASSWORD, fileCfg.password),
    authMode: pick("auth", opts.auth, env.PI_WEB_AUTH, fileAuth),
    trustedNetworks: (opts.trustedNetworks
      ? opts.trustedNetworks.split(",").map((s) => s.trim()).filter(Boolean)
      : env.PI_WEB_TRUSTED_NETWORKS
        ? env.PI_WEB_TRUSTED_NETWORKS.split(",").map((s) => s.trim()).filter(Boolean)
        : fileNets) || null,
    trustProxy: opts.trustProxy || env.PI_WEB_TRUST_PROXY === "1" || !!fileCfg.trustProxy,
    maxSessions: pick("maxSessions", opts.maxSessions,
      env.PI_WEB_MAX_SESSIONS ? Number(env.PI_WEB_MAX_SESSIONS) : undefined, fileCfg.maxSessions),
    idleShutdownMs: pick("idleShutdownMs", opts.idleShutdownMs,
      env.PI_WEB_IDLE_MINUTES ? Number(env.PI_WEB_IDLE_MINUTES) * 60 * 1000 : undefined, fileCfg.idleShutdownMs),
    keepSubagentSessions: opts.keepSubagentSessions !== undefined
      ? !!opts.keepSubagentSessions
      : env.PI_WEB_KEEP_SUBAGENT_SESSIONS !== undefined
        ? !/^(0|false|no|off)$/i.test(String(env.PI_WEB_KEEP_SUBAGENT_SESSIONS).trim())
        : fileCfg.keepSubagentSessions !== undefined
          ? !!fileCfg.keepSubagentSessions
          : DEFAULTS.keepSubagentSessions,
    subagentHoldMaxMs: pick("subagentHoldMaxMs", opts.subagentHoldMaxMs,
      env.PI_WEB_SUBAGENT_HOLD_MAX_HOURS ? Number(env.PI_WEB_SUBAGENT_HOLD_MAX_HOURS) * 60 * 60 * 1000 : undefined,
      fileCfg.subagentHoldMaxMs),
    eventBuffer: fileCfg.eventBuffer || DEFAULTS.eventBuffer,
    uploadMaxBytes: fileCfg.uploadMaxBytes || DEFAULTS.uploadMaxBytes,
    readOnly: opts.readOnly || env.PI_WEB_READ_ONLY === "1" || !!fileCfg.readOnly,
  };

  if (!cfg.workspaces.length) cfg.workspaces = [os.homedir()];
  cfg.workspaces = [...new Set(cfg.workspaces)];

  if (opts.password === "") cfg.authMode = "off";
  if (!["auto", "always", "off"].includes(cfg.authMode)) {
    console.warn(`[pi-web] 未知鉴权模式 "${cfg.authMode}"，已回退为 auto（可选 auto|always|off）`);
    cfg.authMode = "auto";
  }
  cfg.isLoopback = ["127.0.0.1", "localhost", "::1"].includes(cfg.host);
  if (cfg.authMode === "off") cfg.password = "";
  return cfg;
}

export { USAGE, expand };
