import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const COOKIE = "piweb";
const TTL_MS = 7 * 24 * 3600 * 1000;

/** 免鉴权的来源网段（回环地址始终受信）。 */
export const DEFAULT_TRUSTED = [
  "127.0.0.0/8",
  "::1/128",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "fc00::/7",
  "fe80::/10",
];

function normalizeIp(ip) {
  if (!ip) return "";
  let s = String(ip).trim();
  if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
  if (s.toLowerCase().startsWith("::ffff:")) {
    const rest = s.slice(7);
    if (rest.includes(".") || /^[0-9]+$/.test(rest)) return rest;
  }
  return s;
}

function v4(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const x = Number(p);
    if (!Number.isInteger(x) || x < 0 || x > 255) return null;
    n = (n << 8) | x;
  }
  return n >>> 0;
}

function v6(ip) {
  let s = String(ip);
  if (!s.includes(":")) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const expand = (str) => (str === "" ? [] : str.split(":").map((h) => parseInt(h, 16)));
  let groups;
  if (halves.length === 2) {
    const head = expand(halves[0]);
    const tail = expand(halves[1]);
    const fill = Math.max(0, 8 - head.length - tail.length);
    if (head.length + tail.length > 8) return null;
    groups = [...head, ...Array(fill).fill(0), ...tail];
  } else {
    groups = expand(s);
  }
  if (groups.length !== 8 || groups.some((g) => !Number.isFinite(g) || g < 0 || g > 0xffff)) return null;
  let n = 0n;
  for (const g of groups) n = (n << 16n) | BigInt(g);
  return n;
}

export function ipInCidr(ipRaw, cidr) {
  const ip = normalizeIp(ipRaw);
  const [baseRaw, prefixRaw] = String(cidr).split("/");
  const base = normalizeIp(baseRaw);
  if (!ip || !base) return false;
  const prefix = prefixRaw === undefined ? null : Number(prefixRaw);

  const a4 = v4(ip);
  const b4 = v4(base);
  if (a4 !== null && b4 !== null) {
    if (prefix === null) return a4 === b4;
    if (!(prefix >= 0 && prefix <= 32)) return false;
    const mask = prefix === 0 ? 0 : ((~0 << (32 - prefix)) >>> 0);
    return (a4 & mask) === (b4 & mask);
  }
  const a6 = v6(ip);
  const b6 = v6(base);
  if (a6 !== null && b6 !== null) {
    if (prefix === null) return a6 === b6;
    if (!(prefix >= 0 && prefix <= 128)) return false;
    const shift = BigInt(128 - prefix);
    return (a6 >> shift) === (b6 >> shift);
  }
  return false;
}

export class Auth {
  constructor(cfg) {
    this.cfg = cfg;
    this.mode = cfg.authMode || "auto"; // auto | always | off
    this.trusted = (cfg.trustedNetworks && cfg.trustedNetworks.length ? cfg.trustedNetworks : DEFAULT_TRUSTED).filter(Boolean);
    this.trustProxy = !!cfg.trustProxy;
    this.secretFile = path.join(cfg.dataDir, "secret.key");
    this.secret = this.#loadSecret();
    this.generated = false;

    if (cfg.password === "" ) {
      this.password = null; // --no-auth
    } else if (cfg.password === null || cfg.password === undefined) {
      // 需要给非受信来源留一个可用密码（仅本次启动）
      if (this.mode !== "off") {
        this.password = crypto.randomBytes(9).toString("base64url");
        this.generated = true;
      } else {
        this.password = null;
      }
    } else {
      this.password = String(cfg.password);
    }
  }

  #loadSecret() {
    try {
      if (fs.existsSync(this.secretFile)) return fs.readFileSync(this.secretFile, "utf8").trim();
    } catch {}
    const s = crypto.randomBytes(32).toString("hex");
    try {
      fs.mkdirSync(path.dirname(this.secretFile), { recursive: true });
      fs.writeFileSync(this.secretFile, s, { mode: 0o600 });
    } catch {}
    return s;
  }

  clientIp(req) {
    if (this.trustProxy) {
      const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
      if (xff) return normalizeIp(xff);
    }
    return normalizeIp(req.socket?.remoteAddress || req.connection?.remoteAddress || "");
  }

  isTrusted(req) {
    const ip = this.clientIp(req);
    if (!ip) return false;
    return this.trusted.some((cidr) => ipInCidr(ip, cidr));
  }

  /** 该请求是否需要鉴权。 */
  requiredFor(req) {
    if (this.mode === "off" || !this.password) return false;
    if (this.mode === "always") return true;
    return !this.isTrusted(req); // auto
  }

  #sign(exp) {
    return crypto.createHmac("sha256", this.secret).update(String(exp)).digest("base64url");
  }

  makeToken() {
    const exp = Date.now() + TTL_MS;
    return `${exp}.${this.#sign(exp)}`;
  }

  validToken(token) {
    if (!token || typeof token !== "string") return false;
    const [expPart, sigPart] = token.split(".");
    const exp = Number(expPart);
    if (!Number.isFinite(exp) || exp < Date.now()) return false;
    const expected = this.#sign(exp);
    try {
      return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sigPart || ""));
    } catch {
      return false;
    }
  }

  parseCookies(req) {
    const out = {};
    for (const part of (req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
  }

  /** 同源校验（也防 DNS rebinding 打本机）。 */
  originOk(req) {
    const origin = req.headers.origin || (req.headers.referer ? safeReferer(req.headers.referer) : null);
    if (!origin) return true;
    try {
      return new URL(origin).host === (req.headers.host || "");
    } catch {
      return false;
    }
  }

  authorize(req, url) {
    if (!this.originOk(req)) return false;
    if (!this.requiredFor(req)) return true;
    const token = url?.searchParams?.get("access_token") || this.parseCookies(req)[COOKIE];
    return this.validToken(token);
  }

  status(req) {
    const required = this.requiredFor(req);
    const token = this.parseCookies(req)[COOKIE];
    return {
      mode: this.mode,
      enabled: !!this.password && this.mode !== "off",
      required,
      authorized: !required || this.validToken(token),
      trustedNetworks: this.trusted,
      clientIp: this.clientIp(req),
      trustProxy: this.trustProxy,
    };
  }

  login(req, res, body) {
    if (!this.password) return { ok: false, error: "未启用鉴权" };
    const given = String(body?.password ?? "");
    const ok = (() => {
      try {
        return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(this.password));
      } catch {
        return false;
      }
    })();
    if (!ok) return { ok: false };
    const token = this.makeToken();
    res.setHeader(
      "Set-Cookie",
      `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(TTL_MS / 1000)}`,
    );
    return { ok: true };
  }

  logout(req, res) {
    res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return { ok: true };
  }
}

function safeReferer(referer) {
  try {
    return new URL(referer).origin;
  } catch {
    return null;
  }
}
