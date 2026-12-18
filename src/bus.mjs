import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream";
import {
  OLYMPUS_ROOT,
  OLYMPUS_DATA_DIR,
  OLYMPUS_HOST,
  OLYMPUS_PORT,
} from "./config-paths.mjs";
import { buildPantheonSnapshot, PANTHEON_DEITIES } from "./registry.mjs";
import {
  initHermesEngine,
  shutdownHermesEngine,
  getHermesHeartbeatBrief,
  handleHermesSse,
} from "./hermes/engine.mjs";
import {
  initZeusEngine,
  shutdownZeusEngine,
  getZeusHeartbeatBrief,
  handleZeusSse,
} from "./zeus/engine.mjs";
import { ensureApiToken, guardBusRequest } from "./zeus/guard.mjs";

const PROJECT_ROOT = OLYMPUS_ROOT;
const PUBLIC_DIR = path.join(PROJECT_ROOT, "public");
const DESIGN_DIR = path.join(PROJECT_ROOT, "design-system");
const DATA_DIR = OLYMPUS_DATA_DIR;

fs.mkdirSync(DATA_DIR, { recursive: true });

const PORT = OLYMPUS_PORT;
const HOST = OLYMPUS_HOST;

// Native Node 22 SQLite persistence (0 node_modules)
const db = new DatabaseSync(path.join(DATA_DIR, "olympus.sqlite"));
db.exec("PRAGMA busy_timeout = 5000;");
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS kv_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hestia_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event TEXT NOT NULL,
    bus_rss_mb REAL NOT NULL,
    hestia_rss_mb REAL NOT NULL,
    created_at TEXT NOT NULL
  );
`);

const getStmt = db.prepare("SELECT value FROM kv_state WHERE key = ?");
const setStmt = db.prepare(
  "INSERT INTO kv_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
);
const auditStmt = db.prepare(
  "INSERT INTO hestia_audit (event, bus_rss_mb, hestia_rss_mb, created_at) VALUES (?, ?, ?, ?)"
);
const trimAuditStmt = db.prepare(
  "DELETE FROM hestia_audit WHERE id NOT IN (SELECT id FROM hestia_audit ORDER BY id DESC LIMIT 60)"
);

function readKv(key, fallback) {
  try {
    const row = getStmt.get(key);
    return row ? JSON.parse(row.value) : fallback;
  } catch {
    return fallback;
  }
}

function writeKv(key, val) {
  setStmt.run(key, JSON.stringify(val), new Date().toISOString());
}

const state = {
  theme: readKv("theme", "day"),
  focusedDeity: readKv("focusedDeity", "zeus"),
  lifecycleOverrides: readKv("lifecycleOverrides", {}),
  hestia: {
    daemonRssMb: 12.2,
    busFootprintMb: null,
    uiOpen: false,
    lastHeartbeatAt: null,
    gcCount: 0,
  },
};

const sseClients = new Set();
const lazyDeityModules = new Map();

function busRssMb() {
  if (typeof state.hestia.busFootprintMb === "number" && state.hestia.busFootprintMb > 1) {
    return state.hestia.busFootprintMb;
  }
  // Fallback before first Hestia physical footprint sample: heapTotal + external + arrayBuffers + ~14MB runtime base
  const m = process.memoryUsage();
  const est = (m.heapTotal + m.external + m.arrayBuffers) / (1024 * 1024) + 14.0;
  return Math.round(est * 10) / 10;
}

function detectSystemTimezone() {
  try {
    const link = fs.readlinkSync("/etc/localtime");
    const idx = link.indexOf("zoneinfo/");
    if (idx !== -1) return link.slice(idx + "zoneinfo/".length);
  } catch {
    // ignore
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
}

function describeTimezone(tz) {
  if (tz === "Asia/Shanghai" || tz === "Asia/Chongqing") return "北京时间";
  if (tz === "Asia/Taipei") return "台北时间";
  if (tz === "Asia/Tokyo") return "东京时间";
  if (tz === "Asia/Hong_Kong") return "香港时间";
  if (tz === "America/Los_Angeles" || tz === "America/Vancouver") return "美西时间";
  if (tz === "America/New_York" || tz === "America/Detroit") return "美东时间";
  if (tz.startsWith("America/")) return "美国时间";
  return tz;
}

function buildClockSnapshot() {
  const now = new Date();
  const sysTz = detectSystemTimezone();
  const isDisguised = !(sysTz === "Asia/Shanghai" || sysTz === "Asia/Chongqing");
  const fmtBj = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  let fmtLocal = fmtBj;
  try {
    fmtLocal = new Intl.DateTimeFormat("zh-CN", {
      timeZone: sysTz,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now);
  } catch {
    // fallback
  }
  return {
    beijingText: fmtBj,
    systemTz: sysTz,
    systemLabel: describeTimezone(sysTz),
    systemText: fmtLocal,
    isDisguised,
  };
}

function buildBootstrapPayload() {
  const bRss = busRssMb();
  const hRss = state.hestia.daemonRssMb || 18.4;
  return {
    suite: "OLYMPUS SUITE",
    version: "2.0.0",
    theme: state.theme,
    focusedDeity: state.focusedDeity,
    clock: buildClockSnapshot(),
    hestia: {
      busPid: process.pid,
      busRssMb: bRss,
      daemonRssMb: hRss,
      totalSilentMb: Math.round((bRss + hRss) * 10) / 10,
      silentBudgetMb: 55,
      uiConnectedClients: sseClients.size,
      loadedDeityPacks: Array.from(lazyDeityModules.keys()),
      gcCount: state.hestia.gcCount,
      lastHeartbeatAt: state.hestia.lastHeartbeatAt,
    },
    deities: buildPantheonSnapshot(state.lifecycleOverrides),
  };
}

function broadcastState(event = "state") {
  if (sseClients.size === 0) return;
  const msg = `event: ${event}\ndata: ${JSON.stringify(buildBootstrapPayload())}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(msg);
    } catch {
      sseClients.delete(res);
    }
  }
}

function triggerIdleGc(reason = "idle") {
  if (typeof global.gc === "function") {
    global.gc();
    state.hestia.gcCount += 1;
  }
  try {
    auditStmt.run(reason, busRssMb(), state.hestia.daemonRssMb || 0, new Date().toISOString());
    trimAuditStmt.run();
  } catch {
    // ignore audit write errors
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 256 * 1024) {
        const err = new Error("Payload too large");
        err.statusCode = 413;
        err.code = "PAYLOAD_TOO_LARGE";
        reject(err);
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        err.statusCode = 400;
        err.code = "INVALID_JSON";
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

const MIME_MAP = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttc": "font/collection",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
};

function resolveSystemCalligraphyFont(kind) {
  if (kind === "snell") {
    const p = "/System/Library/Fonts/Supplemental/SnellRoundhand.ttc";
    return fs.existsSync(p) ? p : "";
  }
  if (kind === "xingkai") {
    for (const dir of [
      "/System/Library/AssetsV2/com_apple_MobileAsset_Font8",
      "/System/Library/AssetsV2/com_apple_MobileAsset_Font7",
    ]) {
      if (!fs.existsSync(dir)) continue;
      try {
        for (const sub of fs.readdirSync(dir)) {
          const candidate = path.join(dir, sub, "AssetData", "Xingkai.ttc");
          if (fs.existsSync(candidate)) return candidate;
        }
      } catch {
        // ignore
      }
    }
  }
  return "";
}
const CACHED_FONT_PATHS = {
  snell: resolveSystemCalligraphyFont("snell"),
  xingkai: resolveSystemCalligraphyFont("xingkai"),
};

function serveStaticFile(res, absPath, immutable = false) {
  let st = null;
  try {
    st = fs.existsSync(absPath) ? fs.statSync(absPath) : null;
  } catch {
    st = null;
  }
  if (!st || !st.isFile()) {
    sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "Not found" });
    return;
  }
  const ext = path.extname(absPath).toLowerCase();
  const mime = MIME_MAP[ext] || "application/octet-stream";
  const rs = fs.createReadStream(absPath, { highWaterMark: 16 * 1024 });

  res.on("close", () => {
    if (!rs.destroyed) rs.destroy();
  });

  rs.on("error", () => {
    if (!res.headersSent && !res.destroyed) {
      sendJson(res, 500, { ok: false, code: "STATIC_STREAM_ERROR", error: "Static file stream error" });
    } else if (!res.destroyed) {
      res.destroy();
    }
  });

  rs.once("open", () => {
    if (res.destroyed || res.writableEnded) {
      if (!rs.destroyed) rs.destroy();
      return;
    }
    res.writeHead(200, {
      "Content-Type": mime,
      "Cache-Control": immutable ? "public, max-age=3600" : "no-store, must-revalidate",
    });
    pipeline(rs, res, (err) => {
      if (err) {
        if (!res.headersSent && !res.destroyed) {
          sendJson(res, 500, { ok: false, code: "STATIC_STREAM_ERROR", error: "Static file stream error" });
        } else if (!res.destroyed) {
          res.destroy();
        }
      }
    });
  });
}

const VALID_DEITY_PACKS = new Set(["zeus", "hermes", "muse", "artemis"]);
const ISOLATED_ALLOWED_API_NAMESPACES = new Set(["zeus", "muse", "olympus", "hestia"]);
let activeBoundPort = PORT;

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || "/", `http://${HOST}:${activeBoundPort}`);
    const pathname = urlObj.pathname;

    // Unified Host / Origin / Sec-Fetch-Site / JSON / Zeus UI & Token Guard (covers SSE too)
    guardBusRequest(req, { port: activeBoundPort, pathname });

    // Strict allowlist in isolated test mode: ONLY zeus / muse / olympus / hestia routes are reachable;
    // all other deity packs & SSE streams (e.g. hermes, artemis) return 503 before module import.
    if (process.env.OLYMPUS_BUS_ISOLATED_TEST === "1" && pathname.startsWith("/api/")) {
      const nsMatch = pathname.match(/^\/api\/([^/]+)/);
      const ns = nsMatch ? nsMatch[1].toLowerCase() : "";
      if (!ISOLATED_ALLOWED_API_NAMESPACES.has(ns)) {
        sendJson(res, 503, {
          ok: false,
          code: "ISOLATED_ROUTE_DISABLED",
          error: "隔离测试模式仅放行 zeus / muse / olympus / hestia 路由",
        });
        return;
      }
    }

    // 1. SSE Event Stream (active ONLY while transient OlympusUI window is open)
    if (req.method === "GET" && pathname === "/api/olympus/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      sseClients.add(res);
      state.hestia.uiOpen = true;
      res.write(`event: bootstrap\ndata: ${JSON.stringify(buildBootstrapPayload())}\n\n`);

      req.on("close", () => {
        sseClients.delete(res);
        if (sseClients.size === 0) {
          state.hestia.uiOpen = false;
          // Freeze telemetry & reclaim heap when transient window exits
          setTimeout(() => {
            if (sseClients.size === 0) triggerIdleGc("ui_window_closed");
          }, 500);
        }
      });
      return;
    }

    // 2. Olympus Bootstrap & State Mutation
    if (req.method === "GET" && (pathname === "/api/olympus/bootstrap" || pathname === "/api/olympus/state")) {
      sendJson(res, 200, buildBootstrapPayload());
      return;
    }

    if (req.method === "POST" && pathname === "/api/olympus/state") {
      const body = await readJsonBody(req);
      let changed = false;

      if (body.theme === "day" || body.theme === "night") {
        if (state.theme !== body.theme) {
          state.theme = body.theme;
          writeKv("theme", state.theme);
          changed = true;
        }
      }

      if (typeof body.focusedDeity === "string") {
        const exists = PANTHEON_DEITIES.some((d) => d.id === body.focusedDeity);
        if (exists && state.focusedDeity !== body.focusedDeity) {
          state.focusedDeity = body.focusedDeity;
          writeKv("focusedDeity", state.focusedDeity);
          changed = true;
        }
      }

      if (body.toggleLifecycle && typeof body.toggleLifecycle.id === "string") {
        const { id, lifecycle } = body.toggleLifecycle;
        const target = PANTHEON_DEITIES.find((d) => d.id === id);
        if (target && (lifecycle === "active" || lifecycle === "sealed")) {
          state.lifecycleOverrides[id] = lifecycle;
          writeKv("lifecycleOverrides", state.lifecycleOverrides);
          changed = true;
        }
      }

      if (changed) broadcastState("state");
      sendJson(res, 200, buildBootstrapPayload());
      return;
    }

    if (req.method === "POST" && pathname === "/api/olympus/navigate") {
      const body = await readJsonBody(req);
      const target = typeof body.target === "string" ? body.target.toLowerCase() : "rotunda";
      if (target !== "rotunda" && PANTHEON_DEITIES.some((d) => d.id === target)) {
        state.focusedDeity = target;
        writeKv("focusedDeity", target);
      }
      if (sseClients.size > 0) {
        const msg = `event: navigate\ndata: ${JSON.stringify({ target })}\n\n`;
        for (const client of sseClients) {
          try {
            client.write(msg);
          } catch {
            sseClients.delete(client);
          }
        }
      }
      sendJson(res, 200, { ok: true, target, activeWindows: sseClients.size });
      return;
    }

    // 3. Hestia Watchdog Endpoints (called by pure Swift OlympusDaemon)
    if (req.method === "POST" && pathname === "/api/hestia/heartbeat") {
      const body = await readJsonBody(req);
      if (typeof body.daemonRssMb === "number" && body.daemonRssMb > 0) {
        state.hestia.daemonRssMb = Math.round(body.daemonRssMb * 10) / 10;
      }
      if (typeof body.busFootprintMb === "number" && body.busFootprintMb > 0) {
        state.hestia.busFootprintMb = Math.round(body.busFootprintMb * 10) / 10;
      }
      if (typeof body.mihomoFootprintMb === "number" && body.mihomoFootprintMb >= 0) {
        state.hestia.mihomoFootprintMb = Math.round(body.mihomoFootprintMb * 10) / 10;
      }
      state.hestia.lastHeartbeatAt = new Date().toISOString();
      if (sseClients.size === 0 && busRssMb() > 44) {
        triggerIdleGc("hestia_rss_guard");
      }
      sendJson(res, 200, {
        ok: true,
        busPid: process.pid,
        theme: state.theme,
        focusedDeity: state.focusedDeity,
        busRssMb: busRssMb(),
        daemonRssMb: state.hestia.daemonRssMb,
        mihomoFootprintMb: state.hestia.mihomoFootprintMb || 0,
        hermes: getHermesHeartbeatBrief(),
        zeus: getZeusHeartbeatBrief(),
        clock: buildClockSnapshot(),
        deities: buildPantheonSnapshot(state.lifecycleOverrides).map((d) => ({
          id: d.id,
          latin: d.latin,
          nameZh: d.nameZh,
          lifecycle: d.lifecycle,
        })),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/hestia/gc") {
      triggerIdleGc("manual_hestia_gc");
      broadcastState("state");
      sendJson(res, 200, { ok: true, busRssMb: busRssMb(), gcCount: state.hestia.gcCount });
      return;
    }

    // 4. Hermes & Zeus Live SSE Streams & Lazy-loaded Modular Deity Route Packs (/api/<deity>/*)
    if (req.method === "GET" && pathname === "/api/hermes/stream") {
      handleHermesSse(req, res);
      return;
    }
    if (req.method === "GET" && pathname === "/api/zeus/stream") {
      handleZeusSse(req, res);
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/api/zeus/briefing-image/")) {
      let rawName = "";
      try {
        rawName = decodeURIComponent(pathname.slice("/api/zeus/briefing-image/".length));
      } catch {
        sendJson(res, 400, { error: "Invalid encoding" });
        return;
      }
      if (!/^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(rawName)) {
        sendJson(res, 400, { error: "Invalid briefing image name" });
        return;
      }
      const filesDir = path.resolve(process.env.ZEUS_DATA_DIR || path.join(DATA_DIR, "zeus"), "files");
      const target = path.resolve(filesDir, rawName);
      if (!target.startsWith(filesDir + path.sep) || !fs.existsSync(target)) {
        sendJson(res, 404, { error: "Briefing image not found" });
        return;
      }
      serveStaticFile(res, target, false);
      return;
    }

    const deityMatch = pathname.match(/^\/api\/([a-z]+)(?:\/(.*))?$/);
    if (deityMatch && VALID_DEITY_PACKS.has(deityMatch[1])) {
      const deityId = deityMatch[1];
      let mod = lazyDeityModules.get(deityId);
      if (!mod) {
        mod = await import(`./deities/${deityId}.mjs`);
        lazyDeityModules.set(deityId, mod);
        broadcastState("state");
      }
      const result = await mod.handleDeityRequest(req, urlObj);
      sendJson(res, 200, result);
      return;
    }

    // 5. Canonical Design Tokens & Zero-Copy System Calligraphic Fonts
    if (req.method === "GET" && pathname === "/design-system/olympus-tokens.css") {
      serveStaticFile(res, path.join(DESIGN_DIR, "olympus-tokens.css"), false);
      return;
    }

    if (req.method === "GET" && pathname === "/assets/muse/fonts/snell.ttc" && CACHED_FONT_PATHS.snell) {
      serveStaticFile(res, CACHED_FONT_PATHS.snell, true);
      return;
    }

    if (req.method === "GET" && pathname === "/assets/muse/fonts/xingkai.ttc" && CACHED_FONT_PATHS.xingkai) {
      serveStaticFile(res, CACHED_FONT_PATHS.xingkai, true);
      return;
    }

    // 6. Static UI Assets
    if (req.method === "GET") {
      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const safePath = path.normalize(path.join(PUBLIC_DIR, rel));
      if (!safePath.startsWith(PUBLIC_DIR)) {
        sendJson(res, 403, { error: "Forbidden" });
        return;
      }
      const isSlice = safePath.endsWith(".webp");
      serveStaticFile(res, safePath, isSlice);
      return;
    }

    sendJson(res, 404, { ok: false, code: "UNKNOWN_ENDPOINT", error: "Unknown endpoint" });
  } catch (err) {
    const hasExplicitStatus =
      typeof err?.statusCode === "number" && err.statusCode >= 400 && err.statusCode <= 599;
    const statusCode = hasExplicitStatus
      ? err.statusCode
      : err instanceof SyntaxError
        ? 400
        : 500;
    const safeError = hasExplicitStatus
      ? String(err?.message || "Request rejected")
      : err instanceof SyntaxError
        ? "请求体不是合法 JSON"
        : "Internal server error";
    const payload = {
      ok: false,
      ...(hasExplicitStatus && typeof err?.code === "string" && err.code ? { code: err.code } : {}),
      error: safeError,
    };
    if (!res.headersSent && !res.destroyed) {
      sendJson(res, statusCode, payload);
    } else if (!res.destroyed) {
      res.destroy();
    }
  }
});

async function gracefulShutdown() {
  try {
    await shutdownZeusEngine();
  } catch {
    // ignore
  }
  try {
    await shutdownHermesEngine();
  } catch {
    // ignore
  }
  try {
    server.close();
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.close();
  } catch {
    // ignore
  }
  process.exit(0);
}

process.on("SIGTERM", gracefulShutdown);
process.on("SIGINT", gracefulShutdown);

server.listen(PORT, HOST, () => {
  const boundAddr = server.address();
  const actualPort = typeof boundAddr === "object" && boundAddr ? boundAddr.port : PORT;
  activeBoundPort = actualPort;
  console.log(`[OlympusBus] Listening on http://${HOST}:${actualPort} (PID ${process.pid}, Footprint ~${busRssMb()} MB)`);
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST !== "1") {
    try {
      ensureApiToken();
    } catch (err) {
      console.error("[OlympusBus] api.token init error:", err?.message || err);
    }
    setImmediate(() => {
      initHermesEngine().catch((err) => {
        console.error("[OlympusBus] Hermes background init error:", err?.message || err);
      });
      initZeusEngine().catch((err) => {
        console.error("[OlympusBus] Zeus background init error:", err?.message || err);
      });
    });
  }
});
