/**
 * I · ZEUS / OLYMPUS — Local Bus Request Guard & Machine-Local API Token (0 node_modules)
 * - Parameterized Host allowlist bound to active OLYMPUS_BUS_PORT (never hardcoded to 17880)
 * - Origin allowlist pinned to exact http://127.0.0.1:{port} and http://localhost:{port};
 *   missing Origin (native URLSession) allowed
 * - Rejects cross-site Sec-Fetch-Site & emits ZERO Access-Control-Allow-* headers on OPTIONS
 * - Enforces application/json on all non-GET/HEAD requests (415 otherwise)
 * - Enforces X-Olympus-UI: 1 on /api/zeus/* non-GET/HEAD and GET /api/zeus/session-token
 * - Default-deny token policy: ALL mutating /api/zeus/* requests require X-Olympus-Token
 *   (only explicit exemptions such as GET /api/zeus/session-token are excluded)
 * - Atomic tmp + link/rename self-healing for corrupt/truncated api.token; never echoes file paths
 * - Threat-model note: GET /api/zeus/session-token + X-Olympus-Token defends against browser-class
 *   attacks (CSRF / DNS rebinding) as defense-in-depth, NOT against other local same-user processes.
 * - Lazy token creation: NEVER touches disk on module import!
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_TOKEN_PATH = path.join(os.homedir(), "Library", "Application Support", "Olympus", "api.token");

const TOKEN_EXEMPT_MUTATING_ZEUS_PATHS = new Set([]);

let cachedTokenPath = "";
let cachedTokenValue = "";

function resolveTokenPath() {
  if (process.env.OLYMPUS_API_TOKEN_PATH) return process.env.OLYMPUS_API_TOKEN_PATH;
  if (process.env.OLYMPUS_SANDBOX_PREVIEW === "1" && process.env.OLYMPUS_DATA_DIR) {
    return path.join(process.env.OLYMPUS_DATA_DIR, "api.token");
  }
  return DEFAULT_TOKEN_PATH;
}

function makeHttpError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

function constantTimeEqualUtf8(expected, provided) {
  const expBuf = Buffer.from(expected, "utf8");
  const provBuf = Buffer.from(provided, "utf8");
  if (provBuf.length !== expBuf.length) {
    // Perform dummy equal-length compare to keep timing uniform without throwing RangeError
    crypto.timingSafeEqual(expBuf, expBuf);
    return false;
  }
  return crypto.timingSafeEqual(provBuf, expBuf);
}

/**
 * Lazily loads, creates, or atomically self-heals the 32-byte random hex api.token (dir 0700, file 0600).
 * Never invoked at module import time; never echoes filesystem paths in errors.
 */
export function ensureApiToken() {
  const tokenPath = resolveTokenPath();
  if (cachedTokenValue && cachedTokenPath === tokenPath) {
    return cachedTokenValue;
  }

  let needsCreateOrHeal = false;
  if (fs.existsSync(tokenPath)) {
    try {
      const existing = fs.readFileSync(tokenPath, "utf8").trim();
      if (existing.length >= 32) {
        try { fs.chmodSync(tokenPath, 0o600); } catch {}
        cachedTokenPath = tokenPath;
        cachedTokenValue = existing;
        return cachedTokenValue;
      }
      // File exists but is empty / truncated / corrupted -> atomic self-heal below
      needsCreateOrHeal = true;
    } catch {
      throw makeHttpError(500, "TOKEN_IO_ERROR", "本机鉴权令牌不可读取");
    }
  } else {
    needsCreateOrHeal = true;
  }

  if (!needsCreateOrHeal) {
    throw makeHttpError(500, "TOKEN_IO_ERROR", "本机鉴权令牌状态异常");
  }

  const dir = path.dirname(tokenPath);
  const fresh = crypto.randomBytes(32).toString("hex");
  const tmp = `${tokenPath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;

  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.chmodSync(dir, 0o700); } catch {}

    fs.writeFileSync(tmp, `${fresh}\n`, { mode: 0o600, flag: "wx" });
    try { fs.chmodSync(tmp, 0o600); } catch {}

    try {
      fs.linkSync(tmp, tokenPath);
      try { fs.chmodSync(tokenPath, 0o600); } catch {}
      cachedTokenPath = tokenPath;
      cachedTokenValue = fresh;
      return cachedTokenValue;
    } catch (linkErr) {
      if (!linkErr || linkErr.code !== "EEXIST") {
        throw linkErr;
      }
      const current = fs.readFileSync(tokenPath, "utf8").trim();
      if (current.length >= 32) {
        try { fs.chmodSync(tokenPath, 0o600); } catch {}
        cachedTokenPath = tokenPath;
        cachedTokenValue = current;
        return cachedTokenValue;
      }
      // Corrupt/short token file -> atomically overwrite via rename(tmp, tokenPath)
      fs.renameSync(tmp, tokenPath);
      try { fs.chmodSync(tokenPath, 0o600); } catch {}
      cachedTokenPath = tokenPath;
      cachedTokenValue = fresh;
      return cachedTokenValue;
    }
  } catch (err) {
    if (err && typeof err.statusCode === "number" && err.code === "TOKEN_IO_ERROR") {
      throw err;
    }
    throw makeHttpError(500, "TOKEN_IO_ERROR", "本机鉴权令牌初始化失败");
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

export function verifyApiTokenConstantTime(providedRaw) {
  const provided = String(providedRaw || "").trim();
  const expected = ensureApiToken();
  if (constantTimeEqualUtf8(expected, provided)) {
    return true;
  }
  // Re-read once in case token file was rotated or self-healed on disk
  cachedTokenPath = "";
  cachedTokenValue = "";
  const reloaded = ensureApiToken();
  return constantTimeEqualUtf8(reloaded, provided);
}

export function isPrivilegedZeusPath(pathname) {
  const isZeus = pathname === "/api/zeus" || pathname.startsWith("/api/zeus/");
  return isZeus && !TOKEN_EXEMPT_MUTATING_ZEUS_PATHS.has(pathname);
}

/**
 * Unified request guard called at the top of src/bus.mjs before ALL routes (including SSE).
 */
export function guardBusRequest(req, { port, pathname }) {
  const activePort = Number(port || process.env.OLYMPUS_PORT || process.env.OLYMPUS_BUS_PORT || 17880);
  const allowedHosts = new Set([`127.0.0.1:${activePort}`, `localhost:${activePort}`]);
  const host = String(req.headers.host || "").trim().toLowerCase();
  if (!allowedHosts.has(host)) {
    throw makeHttpError(403, "BAD_HOST", "Host 不在本地白名单内");
  }

  // Never grant CORS preflight (no Access-Control-Allow-* headers emitted)
  if (req.method === "OPTIONS") {
    throw makeHttpError(403, "PREFLIGHT_FORBIDDEN", "不允许跨站预检请求");
  }

  // Exact port-pinned local Origin check (missing Origin allowed for native URLSession)
  if (req.headers.origin !== undefined) {
    const origin = String(req.headers.origin || "").trim();
    const allowedOrigins = new Set([
      `http://127.0.0.1:${activePort}`,
      `http://localhost:${activePort}`,
    ]);
    if (!allowedOrigins.has(origin)) {
      throw makeHttpError(403, "FORBIDDEN_ORIGIN", "拒绝非本地来源的跨源访问");
    }
  }

  // Sec-Fetch-Site check (block cross-site browser requests including SSE & simple POST)
  const sfs = String(req.headers["sec-fetch-site"] || "").trim().toLowerCase();
  if (sfs && sfs !== "same-origin" && sfs !== "none") {
    throw makeHttpError(403, "CROSS_SITE", "拒绝跨站浏览器请求");
  }

  const isMutating = req.method !== "GET" && req.method !== "HEAD";
  const isZeusApi = pathname === "/api/zeus" || pathname.startsWith("/api/zeus/");

  // Enforce JSON Content-Type on all non-GET/HEAD requests across the bus
  if (isMutating) {
    const ct = String(req.headers["content-type"] || "").trim();
    if (!/^application\/json(?:\s*;|$)/i.test(ct)) {
      throw makeHttpError(415, "UNSUPPORTED_MEDIA_TYPE", "仅接受 application/json 请求体");
    }
  }

  // Enforce X-Olympus-UI: 1 on /api/zeus/* mutating endpoints and GET /api/zeus/session-token
  if (isZeusApi && (isMutating || pathname === "/api/zeus/session-token")) {
    if (String(req.headers["x-olympus-ui"] || "") !== "1") {
      throw makeHttpError(403, "CSRF_HEADER_REQUIRED", "缺少受信任的内殿请求头 X-Olympus-UI: 1");
    }
  }

  // Default-deny: ALL mutating /api/zeus/* endpoints require machine-local api.token
  if (isMutating && isPrivilegedZeusPath(pathname)) {
    const tok = req.headers["x-olympus-token"];
    if (!verifyApiTokenConstantTime(tok)) {
      throw makeHttpError(401, "INVALID_API_TOKEN", "缺少或无效的本机鉴权令牌 X-Olympus-Token");
    }
  }
}
