import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  OLYMPUS_ROOT,
  isDemoCapsulesForced,
  resolveMuseHubRoot,
} from "../config-paths.mjs";

const HOME = os.homedir();
const MEMORY_HUB_ROOT = resolveMuseHubRoot();
const DEMO_CAPSULES_PATH = path.join(OLYMPUS_ROOT, "config", "demo-capsules.json");
const HOOKS_JSON_PATH = path.join(HOME, ".gemini", "config", "hooks.json");
const GEMINI_MCP_PATH = path.join(HOME, ".gemini", "config", "mcp_config.json");
const CODEX_HOOKS_PATH = path.join(HOME, ".codex", "hooks.json");
const CODEX_CONFIG_PATH = path.join(HOME, ".codex", "config.toml");
const AGENTS_MD_PATH = path.join(HOME, ".codex", "AGENTS.md");

const COMPANION_LABEL = process.env.MUSE_COMPANION_LABEL || "dev.olympus.muse.companions";
const LEGACY_HUB_LABEL = process.env.MUSE_LEGACY_HUB_LABEL || "dev.olympus.muse.hub";
const COMPANION_PLIST = path.join(HOME, "Library", "LaunchAgents", `${COMPANION_LABEL}.plist`);
const LEGACY_HUB_PLIST = path.join(HOME, "Library", "LaunchAgents", `${LEGACY_HUB_LABEL}.plist`);
const LEGACY_LAUNCHD_JOBS = [
  { label: COMPANION_LABEL, plist: COMPANION_PLIST },
  { label: LEGACY_HUB_LABEL, plist: LEGACY_HUB_PLIST },
];
const ALLOWED_LOCAL_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/;

let hubModulesPromise = null;

function createHttpError(statusCode, code, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function shouldUseDemoCapsules() {
  if (isDemoCapsulesForced()) return true;
  const hubEntry = path.join(MEMORY_HUB_ROOT, "src", "db.mjs");
  if (process.env.MUSE_HUB_ROOT) {
    return !fs.existsSync(hubEntry);
  }
  const hubSqlite = path.join(MEMORY_HUB_ROOT, "data", "memory_hub.sqlite");
  return !fs.existsSync(hubEntry) || !fs.existsSync(hubSqlite);
}

async function loadHubModules() {
  if (!hubModulesPromise) {
    hubModulesPromise = Promise.all([
      import(pathToFileURL(path.join(MEMORY_HUB_ROOT, "src", "db.mjs")).href),
      import(pathToFileURL(path.join(MEMORY_HUB_ROOT, "src", "auth-policy.mjs")).href),
      import(pathToFileURL(path.join(MEMORY_HUB_ROOT, "src", "router-core.mjs")).href),
      import(pathToFileURL(path.join(MEMORY_HUB_ROOT, "src", "relay-engine.mjs")).href),
      import(pathToFileURL(path.join(MEMORY_HUB_ROOT, "src", "muse-catalog.mjs")).href),
    ]).then(([dbMod, authMod, routerMod, relayMod, catalogMod]) => ({
      ...dbMod,
      ...authMod,
      ...routerMod,
      ...relayMod,
      ...catalogMod,
    }));
  }
  return hubModulesPromise;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 128 * 1024) {
        reject(createHttpError(413, "PAYLOAD_TOO_LARGE", "Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(createHttpError(400, "INVALID_JSON", "请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function isProcessRunning(pattern) {
  try {
    const res = spawnSync("/usr/bin/pgrep", ["-f", pattern], { encoding: "utf8" });
    return res.status === 0 && Boolean(res.stdout.trim());
  } catch {
    return false;
  }
}

function inspectGuardStatus({ demoMode = false } = {}) {
  if (demoMode) {
    return {
      demoMode: true,
      preToolUseGuard: true,
      preInvocationSentinel: true,
      autoRelayStopHook: true,
      geminiAutoReady: true,
      codexAutoReady: true,
      decoupledDiscipline: true,
      agentsMdDeduped: true,
      companionRunning: false,
      companionLoaded: false,
      legacyHubLoaded: false,
      companionPlistExists: false,
      legacyHubPlistExists: false,
    };
  }

  let preToolUseGuard = false;
  let preInvocationSentinel = false;
  let autoRelayStopHook = false;
  try {
    if (fs.existsSync(HOOKS_JSON_PATH)) {
      const txt = fs.readFileSync(HOOKS_JSON_PATH, "utf8");
      preToolUseGuard = txt.includes("context-guard-hook.mjs");
      preInvocationSentinel = txt.includes("lifecycle-hook.mjs");
      autoRelayStopHook = txt.includes('"Stop"') && preInvocationSentinel;
    }
  } catch {
    // ignore
  }

  let decoupledDiscipline = false;
  try {
    if (fs.existsSync(AGENTS_MD_PATH)) {
      const txt = fs.readFileSync(AGENTS_MD_PATH, "utf8");
      decoupledDiscipline = txt.includes("切断式开发纪律");
    }
  } catch {
    // ignore
  }

  let geminiMcpReady = false;
  try {
    if (fs.existsSync(GEMINI_MCP_PATH)) {
      geminiMcpReady = fs.readFileSync(GEMINI_MCP_PATH, "utf8").includes('"ai-memory-hub"');
    }
  } catch {}

  let codexHookReady = false;
  let codexMcpReady = false;
  try {
    if (fs.existsSync(CODEX_HOOKS_PATH)) {
      codexHookReady = fs.readFileSync(CODEX_HOOKS_PATH, "utf8").includes("lifecycle-hook.mjs");
    }
    if (fs.existsSync(CODEX_CONFIG_PATH)) {
      codexMcpReady = fs.readFileSync(CODEX_CONFIG_PATH, "utf8").includes("[mcp_servers.ai-memory-hub]");
    }
  } catch {}

  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  const isLaunchdJobLoaded = (label) => {
    try {
      const res = spawnSync("/bin/launchctl", ["print", `gui/${uid}/${label}`], { encoding: "utf8" });
      return res.status === 0;
    } catch {
      return false;
    }
  };

  const companionLoaded = isLaunchdJobLoaded(COMPANION_LABEL);
  const legacyHubLoaded = isLaunchdJobLoaded(LEGACY_HUB_LABEL);
  const companionRunning =
    isProcessRunning("MemoryCompanions.app/Contents/MacOS/MemoryCompanions") ||
    companionLoaded ||
    legacyHubLoaded;
  return {
    preToolUseGuard,
    preInvocationSentinel,
    autoRelayStopHook,
    geminiAutoReady: preInvocationSentinel && geminiMcpReady,
    codexAutoReady: codexHookReady && codexMcpReady,
    decoupledDiscipline,
    agentsMdDeduped: true,
    companionRunning,
    companionLoaded,
    legacyHubLoaded,
    companionPlistExists: fs.existsSync(COMPANION_PLIST) || fs.existsSync(LEGACY_HUB_PLIST),
    legacyHubPlistExists: fs.existsSync(LEGACY_HUB_PLIST),
  };
}

function copyToMacClipboard(text) {
  if (process.env.MUSE_MOCK_CLIPBOARD_FAIL === "1") {
    return false;
  }
  if (process.env.MUSE_MOCK_CLIPBOARD_FILE) {
    try {
      fs.writeFileSync(process.env.MUSE_MOCK_CLIPBOARD_FILE, String(text || ""), "utf8");
      return true;
    } catch {
      return false;
    }
  }
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST === "1" || isDemoCapsulesForced()) {
    return true;
  }
  try {
    const res = spawnSync("/usr/bin/pbcopy", [], {
      input: String(text || ""),
      env: { ...process.env, LANG: "en_US.UTF-8", LC_CTYPE: "UTF-8" },
    });
    return res.status === 0;
  } catch {
    return false;
  }
}

// ============================================================================
// Built-in Demo Sandbox State (`config/demo-capsules.json`, zero external SQLite required)
// ============================================================================
let demoCapsulesStore = null;
const demoWindowTokens = new Map(); // sha256(token) -> { windowId, allowInner, expiresAtMs }

function getDemoCapsulesStore() {
  if (!demoCapsulesStore) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DEMO_CAPSULES_PATH, "utf8"));
      demoCapsulesStore = Array.isArray(parsed?.items) ? structuredClone(parsed.items) : [];
    } catch {
      demoCapsulesStore = [];
    }
  }
  return demoCapsulesStore;
}

function hashDemoToken(raw) {
  return crypto.createHash("sha256").update(String(raw || "")).digest("hex");
}

function verifyDemoWindowToken(rawToken) {
  const clean = String(rawToken || "").trim();
  if (!clean) return { valid: false, windowId: "", allowInner: false, expiresAtMs: 0 };
  const rec = demoWindowTokens.get(hashDemoToken(clean));
  if (!rec || rec.expiresAtMs <= Date.now()) {
    if (rec) demoWindowTokens.delete(hashDemoToken(clean));
    return { valid: false, windowId: "", allowInner: false, expiresAtMs: 0 };
  }
  return { valid: true, ...rec };
}

function wingMetaFor(wingId) {
  if (wingId === "core") return { wing: "core", wingEn: "Core", wingZh: "核心圣龛" };
  if (wingId === "academy") return { wing: "academy", wingEn: "Academy", wingZh: "学术科研" };
  if (wingId === "sanctuary") return { wing: "sanctuary", wingEn: "Sanctuary", wingZh: "私密心绪" };
  return { wing: "atelier", wingEn: "Atelier", wingZh: "工程造物" };
}

async function handleDemoMuseRequest(req, urlObj) {
  const pathname = urlObj.pathname;
  const items = getDemoCapsulesStore();
  const rawToken = String(req.headers["x-muse-window-token"] || "").trim();
  const tokenState = verifyDemoWindowToken(rawToken);
  const callerAllowInner = Boolean(tokenState.valid && tokenState.allowInner === true);
  const guards = inspectGuardStatus({ demoMode: true });

  if (req.method === "POST" && pathname === "/api/muse/window-session") {
    const body = await readJsonBody(req);
    const windowId = String(body.windowId || `demo-win-${Date.now()}`).slice(0, 80);
    const windowToken = `muse_demo_${crypto.randomBytes(24).toString("hex")}`;
    const expiresAtMs = Date.now() + 2 * 3600_000;
    demoWindowTokens.set(hashDemoToken(windowToken), {
      windowId,
      allowInner: false,
      expiresAtMs,
    });
    return {
      ok: true,
      demoMode: true,
      windowToken,
      windowId,
      allowInner: false,
      sanctuaryLocked: true,
      expiresAtMs,
    };
  }

  if (req.method === "POST" && pathname === "/api/muse/window-unlock") {
    const body = await readJsonBody(req);
    if (!tokenState.valid) {
      throw createHttpError(403, "INVALID_WINDOW_TOKEN", "缺少有效窗口会话凭证");
    }
    const h = hashDemoToken(rawToken);
    if (body.revoke) {
      demoWindowTokens.delete(h);
      return { ok: true, demoMode: true, allowInner: false, sanctuaryLocked: true };
    }
    const unlock = Boolean(body.unlock);
    const expiresAtMs = Date.now() + 15 * 60_000;
    demoWindowTokens.set(h, {
      windowId: tokenState.windowId,
      allowInner: unlock,
      expiresAtMs,
    });
    return {
      ok: true,
      demoMode: true,
      allowInner: unlock,
      sanctuaryLocked: !unlock,
      expiresAtMs,
    };
  }

  if (req.method === "GET" && pathname === "/api/muse/status") {
    return {
      deity: "muse",
      mode: "demo_sandbox",
      demoMode: true,
      title: "III · MUSE — 缪斯四舱记忆与无损接力内殿",
      status: "sanctum_active",
      hubRootPresent: false,
      sanctuaryLocked: !callerAllowInner,
      vaults: [
        "global_base（通用底座 · 去重增量）",
        "work_research（科研项目 · 目录严格隔离）",
        "personal_inner（私密圣所 · 默认物理屏蔽）",
        "raw_archive（四端历史冷归档）",
      ],
      guards,
      notes: "当前运行于内置公开演示胶囊沙盘（config/demo-capsules.json），可直接体验 L1 九热区主殿、L2 球柱刚体碰撞圣瓮与双语花体素笺。",
      updatedAt: new Date().toISOString(),
    };
  }

  if (req.method === "GET" && pathname === "/api/muse/catalog") {
    const wing = String(urlObj.searchParams.get("wing") || "all").toLowerCase();
    const q = String(urlObj.searchParams.get("query") ?? urlObj.searchParams.get("q") ?? "").trim().toLowerCase();
    const visible = items.filter((it) => callerAllowInner || (it.wing !== "sanctuary" && Number(it.privacyLock || 0) === 0));

    const wingCounts = {
      all: visible.length,
      core: visible.filter((it) => it.wing === "core" || it.isStarred).length,
      academy: visible.filter((it) => it.wing === "academy").length,
      atelier: visible.filter((it) => it.wing === "atelier").length,
      sanctuary: callerAllowInner ? visible.filter((it) => it.wing === "sanctuary").length : null,
    };

    let filtered = visible;
    if (wing && wing !== "all") {
      if (wing === "sanctuary" && !callerAllowInner) {
        filtered = [];
      } else if (wing === "core") {
        filtered = visible.filter((it) => it.wing === "core" || it.isStarred);
      } else {
        filtered = visible.filter((it) => it.wing === wing);
      }
    }
    if (q) {
      filtered = filtered.filter((it) => {
        const hay = [
          it.spineLabel,
          it.summaryPreview,
          ...(it.summaryParagraphs || []),
          ...(it.keyTakeaways || []),
          it.formula,
          it.marginalia,
          it.platformLabel,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });
    }

    const catalogItems = filtered.map((it) => ({
      key: it.key,
      conversationId: it.conversationId || "",
      wing: it.wing,
      wingEn: it.wingEn,
      wingZh: it.wingZh,
      vault: it.vault,
      date: it.date,
      platform: it.platform,
      platformLabel: it.platformLabel,
      isStarred: Boolean(it.isStarred),
      privacyLock: Number(it.privacyLock || 0),
      spineLabel: it.spineLabel,
      summaryPreview: it.summaryPreview,
      snippet: it.summaryPreview,
    }));

    return {
      ok: true,
      demoMode: true,
      sanctuaryLocked: !callerAllowInner,
      unlockedCount: visible.length,
      lockedCount: null,
      totalDatabaseMemories: visible.length,
      wingCounts,
      guards,
      items: catalogItems,
    };
  }

  if (req.method === "GET" && pathname === "/api/muse/item") {
    const key = String(urlObj.searchParams.get("key") || "").trim();
    const found = items.find((it) => it.key === key);
    if (!found || (!callerAllowInner && (found.wing === "sanctuary" || Number(found.privacyLock || 0) === 1))) {
      throw createHttpError(404, "NOT_FOUND", "未找到对应记忆条目");
    }
    const res = {
      ok: true,
      demoMode: true,
      item: {
        ...found,
        distilledSummary: (found.summaryParagraphs || []).join("\n\n"),
      },
    };
    if (urlObj.searchParams.get("copyPrompt") === "1" && found.continuationPrompt) {
      res.copied = copyToMacClipboard(found.continuationPrompt);
    }
    return res;
  }

  if (req.method === "POST" && pathname === "/api/muse/save-note") {
    const body = await readJsonBody(req);
    if (body.createNew) {
      const targetWing = ["core", "academy", "atelier", "sanctuary"].includes(body.wing) ? body.wing : "core";
      if (targetWing === "sanctuary" && !callerAllowInner) {
        throw createHttpError(403, "SANCTUARY_LOCKED", "私密圣龛未解锁，无法写入私密手札");
      }
      const content = String(body.content || "").trim().slice(0, 2400);
      if (!content) {
        throw createHttpError(400, "EMPTY_CONTENT", "手札内容不能为空");
      }
      const meta = wingMetaFor(targetWing);
      const newKey = `mem:demo_note_${Date.now()}`;
      const newItem = {
        key: newKey,
        ...meta,
        vault: targetWing === "sanctuary" ? "personal_inner" : targetWing === "core" ? "global_base" : "work_research",
        category: "manual_manuscript",
        projectScope: "sandbox-session",
        date: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
        platform: "gemini",
        platformLabel: "Olympus · Manuscript",
        isStarred: Boolean(body.isStarred || targetWing === "core"),
        privacyLock: targetWing === "sanctuary" ? 1 : 0,
        spineLabel: content.slice(0, 26),
        formula: "",
        summaryPreview: content.slice(0, 96),
        summaryParagraphs: content.split(/\n+/).map((s) => s.trim()).filter(Boolean),
        keyTakeaways: [],
        truthFiles: [],
        marginalia: "",
        continuationPrompt: content,
      };
      items.unshift(newItem);
      return { ok: true, demoMode: true, key: newKey, item: newItem };
    }

    const key = String(body.key || "").trim();
    const found = items.find((it) => it.key === key);
    if (!found || (!callerAllowInner && (found.wing === "sanctuary" || Number(found.privacyLock || 0) === 1))) {
      throw createHttpError(404, "NOT_FOUND", "未找到对应记忆条目");
    }
    if (body.wing && body.wing !== "sanctuary" && (found.wing === "sanctuary" || Number(found.privacyLock || 0) === 1)) {
      throw createHttpError(400, "MONOTONIC_PRIVACY_LOCK", "单调隐私锁保护：私密条目禁止降级移出私密圣龛");
    }
    if (typeof body.marginalia === "string") {
      found.marginalia = body.marginalia.slice(0, 2000);
    }
    if (typeof body.isStarred === "boolean") {
      found.isStarred = body.isStarred;
    }
    if (body.wing && ["core", "academy", "atelier", "sanctuary"].includes(body.wing)) {
      Object.assign(found, wingMetaFor(body.wing));
      if (body.wing === "sanctuary") found.privacyLock = 1;
    }
    return { ok: true, demoMode: true, key: found.key, item: found };
  }

  if (req.method === "GET" && pathname === "/api/muse/dashboard") {
    const visible = items.filter((it) => callerAllowInner || (it.wing !== "sanctuary" && Number(it.privacyLock || 0) === 0));
    const globalCount = visible.filter((m) => m.vault === "global_base").length;
    const researchCount = visible.filter((m) => m.vault === "work_research").length;
    const innerStats = callerAllowInner
      ? { locked: false, total: visible.filter((m) => m.vault === "personal_inner").length, attention: 0 }
      : { locked: true };

    const memoryItems = visible.slice(0, 14).map((m) => ({
      id: m.key.replace(/^mem:/, ""),
      vault: m.vault,
      category: m.category,
      project_scope: m.projectScope,
      title: m.spineLabel,
      content: m.summaryPreview,
      needs_attention: 0,
      updated_at: `${m.date.replace(/\./g, "-")}T08:00:00.000Z`,
    }));

    return {
      ok: true,
      demoMode: true,
      sanctuaryLocked: !callerAllowInner,
      activeSession: {
        sessionKey: "demo-sandbox-session",
        client: "olympus-preview",
        intent: "work_code_research",
      },
      toggles: {
        global_base: true,
        work_research: true,
        personal_inner: callerAllowInner,
      },
      vaultStats: {
        global_base: { total: globalCount, attention: 0 },
        work_research: { total: researchCount, attention: 0 },
        personal_inner: innerStats,
        raw_archive: { total: visible.filter((m) => Boolean(m.conversationId)).length, attention: 0 },
      },
      memoryItems,
      guards,
      conversations: [
        {
          conversationId: "11111111-2222-4333-8444-555555555501",
          title: "OLYMPUS & MUSE 零依赖四层解耦架构封版纪要",
          turnCount: 42,
          netDialogueBytes: 120832,
          rawTranscriptBytes: 4718592,
          estimatedContextReductionPct: 97.4,
          hasCompiledRelay: true,
        },
      ],
      updatedAt: new Date().toISOString(),
    };
  }

  if (req.method === "POST" && (pathname === "/api/muse/compile-relay" || pathname === "/api/muse/spawn-relay")) {
    const body = await readJsonBody(req);
    const cid = String(body.conversationId || "").trim();
    const found = items.find((it) => it.conversationId === cid) || items[1] || items[0];
    const prompt = found?.continuationPrompt || "[Demo Lossless Relay Scroll]";
    const copied = copyToMacClipboard(prompt);
    const relay = {
      conversationId: cid || "11111111-2222-4333-8444-555555555501",
      verbatimTurnCount: 42,
      verbatimTurnMatchPct: 100,
      estimatedContextReductionPct: 97.4,
      archiveBytes: 120832,
      continuationPrompt: prompt,
    };
    if (pathname === "/api/muse/spawn-relay") {
      return {
        ok: false,
        demoMode: true,
        error: "沙盘演示模式自动回退为剪贴板接力指令复制",
        relay,
        copied,
      };
    }
    return { ok: true, demoMode: true, copied, relay };
  }

  if (req.method === "POST" && pathname === "/api/muse/copy") {
    const body = await readJsonBody(req);
    return { ok: copyToMacClipboard(String(body.text || "")), demoMode: true };
  }

  if (req.method === "POST" && pathname === "/api/muse/toggle-vault") {
    const body = await readJsonBody(req);
    return {
      ok: true,
      demoMode: true,
      vault: body.vault || "work_research",
      enabled: body.forceState !== false,
    };
  }

  if (req.method === "POST" && pathname === "/api/muse/review-item") {
    return { ok: true, demoMode: true };
  }

  if (req.method === "POST" && pathname === "/api/muse/retire-companion") {
    return {
      ok: true,
      demoMode: true,
      retired: [],
      guards,
      message: "演示沙盘模式：当前无旧版常驻桌宠进程运行。",
    };
  }

  throw createHttpError(404, "UNKNOWN_ENDPOINT", `Unknown MUSE endpoint: ${pathname}`);
}

export async function handleDeityRequest(req, urlObj) {
  const pathname = urlObj.pathname;

  // M13: Strict local Origin verification & CSRF custom header + JSON Content-Type guard
  if (req.headers.origin !== undefined) {
    const origin = String(req.headers.origin || "");
    if (!ALLOWED_LOCAL_ORIGIN_RE.test(origin)) {
      throw createHttpError(403, "FORBIDDEN_ORIGIN", "拒绝非本地来源的跨源访问");
    }
  }

  if (req.method === "POST") {
    const uiHeader = String(req.headers["x-olympus-ui"] || "");
    const contentType = String(req.headers["content-type"] || "");
    if (uiHeader !== "1" || !contentType.toLowerCase().includes("application/json")) {
      throw createHttpError(
        403,
        "CSRF_HEADER_REQUIRED",
        "缺少受信任的内殿请求头 (X-Olympus-UI: 1 与 Content-Type: application/json)"
      );
    }
  }

  if (shouldUseDemoCapsules()) {
    return handleDemoMuseRequest(req, urlObj);
  }

  const hub = await loadHubModules();

  // C01 / M13: Resolve callerAllowInner strictly from per-window capability token on EVERY /api/muse/* request
  const rawToken = String(req.headers["x-muse-window-token"] || "").trim();
  let tokenState = { valid: false, windowId: "", allowInner: false, expiresAtMs: 0 };
  {
    const dbAuth = hub.openHubDb();
    try {
      tokenState = hub.verifyWindowSessionToken(dbAuth, rawToken);
    } finally {
      dbAuth.close();
    }
  }
  const callerAllowInner = Boolean(tokenState.valid && tokenState.allowInner === true);

  if (req.method === "POST" && pathname === "/api/muse/window-session") {
    const body = await readJsonBody(req);
    const db = hub.openHubDb();
    try {
      const issued = hub.issueWindowSessionToken(db, { windowId: body.windowId });
      return {
        ok: true,
        windowToken: issued.windowToken,
        windowId: issued.windowId,
        allowInner: false,
        sanctuaryLocked: true,
        expiresAtMs: issued.expiresAtMs,
      };
    } finally {
      db.close();
    }
  }

  if (req.method === "POST" && pathname === "/api/muse/window-unlock") {
    const body = await readJsonBody(req);
    const db = hub.openHubDb();
    try {
      if (body.revoke) {
        hub.revokeWindowSessionToken(db, rawToken);
        return { ok: true, allowInner: false, sanctuaryLocked: true };
      }
      return hub.setWindowSanctuaryUnlock(db, rawToken, Boolean(body.unlock));
    } finally {
      db.close();
    }
  }

  if (req.method === "GET" && pathname === "/api/muse/status") {
    const guards = inspectGuardStatus();
    return {
      deity: "muse",
      title: "III · MUSE — 缪斯四舱记忆与无损接力内殿",
      status: "sanctum_active",
      hubRootPresent: fs.existsSync(MEMORY_HUB_ROOT),
      sanctuaryLocked: !callerAllowInner,
      vaults: [
        "global_base（通用底座 · 去重增量）",
        "work_research（科研项目 · 目录严格隔离）",
        "personal_inner（私密圣所 · 默认物理屏蔽）",
        "raw_archive（四端历史冷归档）",
      ],
      guards,
      notes: "已激活四舱会话级屏蔽闸、单窗短暂解锁令牌、PreToolUse 原始日志防爆拦截与 100% 原话无损接力锻造台。",
      updatedAt: new Date().toISOString(),
    };
  }

  if (req.method === "GET" && pathname === "/api/muse/catalog") {
    const wing = String(urlObj.searchParams.get("wing") || "all").toLowerCase();
    const query = String(urlObj.searchParams.get("query") ?? urlObj.searchParams.get("q") ?? "");
    const limitRaw = urlObj.searchParams.get("limit");
    const offsetRaw = urlObj.searchParams.get("offset");
    const limit = limitRaw !== null ? Number(limitRaw) : 260;
    const offset = offsetRaw !== null ? Number(offsetRaw) : 0;
    const guards = inspectGuardStatus();
    return hub.getMuseCatalog(
      {
        wing,
        query,
        limit,
        offset,
        callerAllowInner,
        windowToken: rawToken,
        triggerAsyncSync: true,
      },
      guards
    );
  }

  if (req.method === "GET" && pathname === "/api/muse/item") {
    const key = String(urlObj.searchParams.get("key") || "");
    const res = hub.getMuseItemDetail(key, { callerAllowInner });
    if (res.ok && urlObj.searchParams.get("copyPrompt") === "1" && res.item?.continuationPrompt) {
      res.copied = copyToMacClipboard(res.item.continuationPrompt);
    }
    return res;
  }

  if (req.method === "POST" && pathname === "/api/muse/save-note") {
    const body = await readJsonBody(req);
    return hub.saveMuseNote(body, { callerAllowInner });
  }

  if (req.method === "GET" && pathname === "/api/muse/dashboard") {
    const limit = Math.min(16, Math.max(4, Number(urlObj.searchParams.get("limit")) || 10));
    const db = hub.openHubDb();
    let activeCtx;
    const vaultStats = {};
    let memoryItems = [];
    let archiveCount = 0;

    try {
      activeCtx = hub.getActiveSessionContext(db, { windowToken: rawToken });

      const allActiveMemRows = db
        .prepare(
          `SELECT m.id, m.vault, m.category, m.project_scope, m.title, m.content,
                  m.needs_attention, m.privacy_lock, m.updated_at,
                  cn.wing_override AS _wing_override
           FROM memory_items m
           LEFT JOIN capsule_notes cn ON cn.item_key = 'mem:' || m.id
           WHERE m.status = 'active'
           ORDER BY m.needs_attention DESC, m.updated_at DESC`
        )
        .all();

      const visibleMemRows = callerAllowInner
        ? allActiveMemRows
        : allActiveMemRows.filter((m) => !hub.isMemoryRowPrivate(m, { wing_override: m._wing_override }));

      for (const v of ["global_base", "work_research"]) {
        let total = 0;
        let attention = 0;
        for (const m of visibleMemRows) {
          if (m.vault === v) {
            total += 1;
            if (Number(m.needs_attention) === 1) attention += 1;
          }
        }
        vaultStats[v] = { total, attention };
      }

      if (callerAllowInner) {
        let innerTotal = 0;
        let innerAttention = 0;
        for (const m of visibleMemRows) {
          if (hub.isMemoryRowPrivate(m, { wing_override: m._wing_override })) {
            innerTotal += 1;
            if (Number(m.needs_attention) === 1) innerAttention += 1;
          }
        }
        vaultStats.personal_inner = { locked: false, total: innerTotal, attention: innerAttention };
      } else {
        vaultStats.personal_inner = { locked: true };
      }

      if (callerAllowInner) {
        const sessRow = db.prepare(`SELECT COUNT(*) AS cnt FROM sessions WHERE merged_into = ''`).get();
        archiveCount = sessRow ? Number(sessRow.cnt) : 0;
      } else {
        const sessRows = db
          .prepare(
            `SELECT s.id, s.platform, s.vault_tag, s.privacy_lock, s.parent_session_id, cn.wing_override AS _wing_override
             FROM sessions s
             LEFT JOIN capsule_notes cn ON cn.item_key = 'sess:' || s.id
             WHERE s.merged_into = ''`
          )
          .all();
        const brainRoot = process.env.MUSE_BRAIN_ROOT || hub.BRAIN_ROOT;
        const relaysDir = process.env.MUSE_RELAYS_DIR || hub.RELAYS_DIR;
        archiveCount = sessRows.filter((s) => {
          if (hub.isSessionRowPrivate(s, { wing_override: s._wing_override })) return false;
          if (s.platform === "gemini") {
            const cid = String(s.id || "").replace(/^gemini:/, "").toLowerCase();
            if (hub.isValidCanonicalUuid(cid) && hub.isConversationOrAncestorPrivate(db, cid, { brainRoot, relaysDir })) {
              return false;
            }
          }
          return true;
        }).length;
      }

      memoryItems = visibleMemRows.slice(0, 14).map(({ _wing_override, privacy_lock, ...pub }) => pub);
    } finally {
      db.close();
    }

    const conversations = hub.listRecentConversationsAnatomy(limit, "", { callerAllowInner });
    const guards = inspectGuardStatus();

    return {
      ok: true,
      sanctuaryLocked: !callerAllowInner,
      activeSession: activeCtx.activeSession,
      toggles: activeCtx.toggles,
      vaultStats: {
        ...vaultStats,
        raw_archive: { total: archiveCount, attention: 0 },
      },
      memoryItems,
      guards,
      conversations,
      updatedAt: new Date().toISOString(),
    };
  }

  if (req.method === "POST" && pathname === "/api/muse/toggle-vault") {
    const body = await readJsonBody(req);
    const vault = String(body.vault || "").trim();
    if (!["global_base", "work_research", "personal_inner"].includes(vault)) {
      throw createHttpError(400, "INVALID_VAULT", `无效分舱标识: ${vault}`);
    }
    const forceState = typeof body.forceState === "boolean" ? body.forceState : undefined;
    const targetClient = String(body.targetClient || "").trim();
    const targetSessionId = String(body.targetSessionId || "").trim();

    if (vault === "personal_inner" && !targetSessionId) {
      const db = hub.openHubDb();
      try {
        return hub.setWindowSanctuaryUnlock(db, rawToken, Boolean(forceState));
      } finally {
        db.close();
      }
    }

    if (!targetClient || !targetSessionId) {
      throw createHttpError(
        400,
        "TARGET_BINDING_REQUIRED",
        "toggle-vault 必须显式指定 targetClient 与非空 targetSessionId"
      );
    }
    if (vault === "personal_inner" && forceState !== false && !callerAllowInner) {
      throw createHttpError(403, "SANCTUARY_LOCKED", "窗口尚未解锁 SANCTUARY，拒绝定向开启私密圣所");
    }
    return hub.toggleVaultSwitch({ vault, forceState, targetClient, targetSessionId });
  }

  if (req.method === "POST" && pathname === "/api/muse/compile-relay") {
    const body = await readJsonBody(req);
    const cid = hub.assertCanonicalUuid(body.conversationId);
    let relay;
    try {
      relay = hub.compileLosslessRelay(cid, {
        callerAllowInner,
        enforceAuth: true,
        includeMarkdown: Boolean(body.includeMarkdown),
        maxMarkdownBytes: 65536,
      });
    } catch (err) {
      if (!err?.statusCode && String(err?.message || "").startsWith("找不到会话日志")) {
        throw hub.createNotFoundOrLockedError();
      }
      throw err;
    }
    let copied = false;
    if (body.copyPrompt && relay.continuationPrompt) {
      copied = copyToMacClipboard(relay.continuationPrompt);
    }
    return { ok: true, copied, relay };
  }

  if (req.method === "POST" && pathname === "/api/muse/spawn-relay") {
    const body = await readJsonBody(req);
    const cid = hub.assertCanonicalUuid(body.conversationId);
    const spawned = await hub.spawnInheritedConversation(cid, {
      forceManual: true,
      dryRunNoPrompt: Boolean(body.dryRunNoPrompt),
      callerAllowInner,
      enforceAuth: true,
    });
    const copied = spawned.continuationPrompt ? copyToMacClipboard(spawned.continuationPrompt) : false;
    return { ...spawned, copied };
  }

  if (req.method === "POST" && pathname === "/api/muse/copy") {
    const body = await readJsonBody(req);
    const text = String(body.text || "");
    const copied = copyToMacClipboard(text);
    return { ok: copied };
  }

  if (req.method === "POST" && pathname === "/api/muse/review-item") {
    const body = await readJsonBody(req);
    return hub.reviewMemoryItem({ ...body, callerAllowInner });
  }

  if (req.method === "POST" && pathname === "/api/muse/retire-companion") {
    if (!tokenState.valid) {
      throw createHttpError(403, "INVALID_WINDOW_TOKEN", "缺少有效窗口会话凭证");
    }
    if (String(req.headers["x-muse-maintenance"] || "") !== "confirm") {
      throw createHttpError(
        403,
        "MAINTENANCE_CONFIRM_REQUIRED",
        "退役操作需携带确认头 X-Muse-Maintenance: confirm"
      );
    }

    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const retired = [];
    for (const job of LEGACY_LAUNCHD_JOBS) {
      try {
        const printRes = spawnSync("/bin/launchctl", ["print", `gui/${uid}/${job.label}`], {
          encoding: "utf8",
        });
        if (printRes.status === 0) {
          spawnSync("/bin/launchctl", ["bootout", `gui/${uid}/${job.label}`], { encoding: "utf8" });
          retired.push(job.label);
        }
      } catch {
        // ignore
      }
      if (fs.existsSync(job.plist)) {
        try {
          spawnSync("/bin/launchctl", ["bootout", `gui/${uid}`, job.plist], { encoding: "utf8" });
          if (!retired.includes(job.label)) retired.push(job.label);
        } catch {
          // ignore
        }
      }
    }
    try {
      execFileSync("/usr/bin/pkill", ["-f", "MemoryCompanions.app/Contents/MacOS/MemoryCompanions"]);
    } catch {
      // ignore if already stopped
    }
    return {
      ok: true,
      retired,
      guards: inspectGuardStatus(),
      message: "已退役旧桌宠与旧记忆总线常驻进程，释放常驻内存。",
    };
  }

  throw createHttpError(404, "UNKNOWN_ENDPOINT", `Unknown MUSE endpoint: ${pathname}`);
}
