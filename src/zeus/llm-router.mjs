/**
 * I · ZEUS — Multi-Provider OpenAI-Compatible LLM Router & 4-Tier Quota Firewall (0 node_modules)
 * - Native HTTP/HTTPS client + optional II · HERMES (:17897) CONNECT tunnel for overseas endpoints
 * - Direct connections for domestic APIs (api.deepseek.com, feishu.cn, etc.) for minimum latency
 * - Supports DeepSeek <think> / reasoning_content extraction, Function Calling, 429 Failover,
 *   hard daily/monthly USD budget caps, AbortController instant preemption, and on-demand Local Codex CLI.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { decryptSecret, encryptSecret, getZeusKv, maskSecret, setZeusKv, zeusDb } from "./store.mjs";
import { getHomeDayKey, getHomeMonthKey } from "./time.mjs";

const HERMES_PROXY_PORT = Number(process.env.HERMES_PROXY_PORT || 17897);
const CODEX_BIN = process.env.CODEX_BIN || "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";

const DOMESTIC_DIRECT_HOSTS = [
  "deepseek.com",
  "volces.com",
  "aliyuncs.com",
  "moonshot.cn",
  "bigmodel.cn",
  "siliconflow.cn",
  "feishu.cn",
  "larksuite.com",
  "127.0.0.1",
  "localhost",
];

let activeAbortControllers = new Set();
const modelCooldowns = new Map(); // `${baseUrl}::${modelId}` -> { untilMs, statusCode, reason }
let cachedSovereignModels = { baseUrl: "", fetchedAtMs: 0, models: [] };

export const SOVEREIGN_MODEL_ALIASES = {
  carbon: "gemini-4-carbon",
  neon: "gemini-4-neon",
  hydrogen: "gemini-4-hydrogen",
  pro: "gemini-3.1-pro-preview",
  flash: "gemini-2.5-flash",
  deepseek: "deepseek-chat",
  reasoner: "deepseek-reasoner",
  r1: "deepseek-reasoner",
};

export function inferModelCapabilities(modelId) {
  const raw = String(modelId || "").trim();
  const m = raw.toLowerCase();
  const isImageGeneratorOnly = /(?:nano-banana|imagen|dall-e|flux|stable-diffusion|gemini-[a-z0-9.-]*-image)/i.test(m);
  const isTextOnly =
    isImageGeneratorOnly ||
    (/^deepseek-(?:chat|reasoner|coder|v\d|r\d)/i.test(m) && !/vl|vision/i.test(m)) ||
    (/^(?:qwen-coder|codestral|o1-mini|qwq)/i.test(m) && !/vl|vision/i.test(m));
  const vision = !isTextOnly && Boolean(
    /gemini|gpt-4o|gpt-4\.1|gpt-5|gpt-6|claude-3|claude-4|vl|vision|omni|pixtral/i.test(m)
  );
  const tools = !isImageGeneratorOnly;
  return {
    modelId: raw,
    vision,
    tools,
    imageGeneratorOnly: isImageGeneratorOnly,
  };
}

export function getModelCooldownSnapshot(nowMs = Date.now()) {
  const active = [];
  for (const [key, entry] of modelCooldowns.entries()) {
    if (entry.untilMs > nowMs) {
      active.push({
        key,
        remainingSec: Math.ceil((entry.untilMs - nowMs) / 1000),
        statusCode: entry.statusCode,
        reason: entry.reason,
      });
    } else {
      modelCooldowns.delete(key);
    }
  }
  return active;
}

export function clearModelCooldownsForTest() {
  modelCooldowns.clear();
  cachedSovereignModels = { baseUrl: "", fetchedAtMs: 0, models: [] };
}

export function abortAllInFlightLlm() {
  let count = 0;
  for (const ac of activeAbortControllers) {
    try {
      ac.abort();
      count += 1;
    } catch {
      // ignore
    }
  }
  activeAbortControllers.clear();
  return count;
}

function shouldBypassProxy(hostname) {
  const h = String(hostname || "").toLowerCase();
  return DOMESTIC_DIRECT_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}

function checkLocalPortOpen(port, timeoutMs = 220) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
  });
}

function redactSecretFragments(msg) {
  return String(msg || "")
    .replace(/Bearer\s+[A-Za-z0-9._\-]{8,}/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_\-]{8,}/g, "sk-[REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_\-]{12,}/g, "AIza[REDACTED]");
}

function connectViaHttpProxy({ proxyPort, targetHost, targetPort, timeoutMs = 15000, signal = null }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let rawSock = null;
    let tlsSock = null;
    let req = null;

    const cleanup = () => {
      clearTimeout(deadlineTimer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      try { tlsSock?.destroy(); } catch {}
      try { rawSock?.destroy(); } catch {}
      try { req?.destroy(); } catch {}
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const onAbort = () => fail(new Error("Proxy CONNECT aborted"));
    const deadlineTimer = setTimeout(() => fail(new Error(`Proxy CONNECT timeout (${timeoutMs}ms)`)), timeoutMs);
    if (deadlineTimer.unref) deadlineTimer.unref();

    if (signal) {
      if (signal.aborted) {
        fail(new Error("Proxy CONNECT aborted"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      req = http.request({
        host: "127.0.0.1",
        port: proxyPort,
        method: "CONNECT",
        path: `${targetHost}:${targetPort}`,
        timeout: timeoutMs,
      });
    } catch (err) {
      fail(err);
      return;
    }

    req.once("connect", (res, socket) => {
      rawSock = socket;
      if (settled) {
        try { socket.destroy(); } catch {}
        return;
      }
      if (res.statusCode !== 200) {
        fail(new Error(`Proxy CONNECT failed with HTTP ${res.statusCode}`));
        return;
      }
      socket.once("error", (e) => fail(e));
      socket.once("close", () => {
        if (!settled) fail(new Error("Proxy socket closed before TLS handshake"));
      });
      try {
        tlsSock = tls.connect({ socket, servername: targetHost });
      } catch (err) {
        fail(err);
        return;
      }
      tlsSock.once("secureConnect", () => {
        if (settled) {
          try { tlsSock.destroy(); } catch {}
          return;
        }
        settled = true;
        cleanup();
        resolve(tlsSock);
      });
      tlsSock.once("error", (e) => fail(e));
      tlsSock.once("close", () => {
        if (!settled) fail(new Error("TLS socket closed before handshake completed"));
      });
    });
    req.once("timeout", () => fail(new Error(`Proxy CONNECT timeout (${timeoutMs}ms)`)));
    req.once("error", (e) => fail(e));
    req.end();
  });
}

export async function rawHttpJsonRequest({
  url,
  method = "GET",
  headers = {},
  bodyObj = null,
  timeoutMs = 45000,
  maxBytes = 1024 * 1024,
  signal = null,
}) {
  const u = new URL(url);
  const isHttps = u.protocol === "https:";
  const port = Number(u.port || (isHttps ? 443 : 80));
  const bodyStr = bodyObj !== null ? JSON.stringify(bodyObj) : null;

  const finalHeaders = {
    Accept: "application/json",
    "User-Agent": "Olympus-Zeus/2.5",
    ...headers,
  };
  if (bodyStr !== null) {
    finalHeaders["Content-Type"] = "application/json";
    finalHeaders["Content-Length"] = Buffer.byteLength(bodyStr);
  }

  let customAgent = undefined;
  let proxySock = null;
  if (isHttps && !shouldBypassProxy(u.hostname)) {
    const hermesUp = await checkLocalPortOpen(HERMES_PROXY_PORT);
    if (hermesUp) {
      proxySock = await connectViaHttpProxy({
        proxyPort: HERMES_PROXY_PORT,
        targetHost: u.hostname,
        targetPort: port,
        timeoutMs: Math.min(timeoutMs, 10000),
        signal,
      });
      customAgent = new https.Agent({ keepAlive: false });
      customAgent.createConnection = () => proxySock;
    }
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;

    const cleanup = () => {
      clearTimeout(deadlineTimer);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (customAgent) {
        try { customAgent.destroy(); } catch {}
      }
      if (proxySock && !proxySock.destroyed) {
        try { proxySock.destroy(); } catch {}
      }
    };
    const finishOk = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      try { req?.destroy(); } catch {}
      cleanup();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const onAbort = () => finishErr(new Error("Aborted by user"));
    const deadlineTimer = setTimeout(() => finishErr(new Error(`Request deadline exceeded (${timeoutMs}ms)`)), timeoutMs);
    if (deadlineTimer.unref) deadlineTimer.unref();

    if (signal) {
      if (signal.aborted) {
        finishErr(new Error("Aborted"));
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const transport = isHttps ? https : http;
    try {
      req = transport.request(
        {
          protocol: u.protocol,
          hostname: u.hostname,
          port,
          path: `${u.pathname}${u.search}`,
          method,
          headers: finalHeaders,
          agent: customAgent,
          timeout: timeoutMs,
        },
        (res) => {
          const chunks = [];
          let total = 0;
          res.on("data", (c) => {
            total += c.length;
            if (total > maxBytes) {
              finishErr(Object.assign(new Error(`响应体超过上限 (${maxBytes} bytes)`), { code: "RESPONSE_TOO_LARGE" }));
              try { res.destroy(); } catch {}
              return;
            }
            chunks.push(c);
          });
          res.once("aborted", () => finishErr(new Error("远端连接中途断开 (aborted)")));
          res.once("error", (e) => finishErr(e));
          res.once("close", () => {
            if (!settled && !res.complete) {
              finishErr(new Error("远端响应未完整结束即关闭"));
            }
          });
          res.once("end", () => {
            const raw = Buffer.concat(chunks).toString("utf8");
            let parsed = null;
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = null;
            }
            finishOk({
              statusCode: res.statusCode || 500,
              headers: res.headers,
              raw,
              json: parsed,
            });
          });
        }
      );
    } catch (err) {
      finishErr(err);
      return;
    }

    req.once("timeout", () => finishErr(new Error(`Request timeout (${timeoutMs}ms)`)));
    req.once("error", (e) => finishErr(e));
    if (bodyStr !== null) req.write(bodyStr);
    req.end();
  });
}

function makeBadRequest(code, message) {
  return Object.assign(new Error(message), { statusCode: 400, code });
}

// IMPORTANT: Do NOT add ::ffff:0:0/96 here — Node's net.BlockList maps all IPv4 addresses
// through ::ffff:0:0/96, which would block public IPv4 (e.g., 8.8.8.8). IPv4-mapped IPv6
// addresses (::ffff:a00:1, ::ffff:a9fe:a9fe, ::ffff:7f00:1) are automatically matched against
// the IPv4 subnets below.
const BLOCKED_PROVIDER_NETS = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
]) {
  BLOCKED_PROVIDER_NETS.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["2002::", 16],
]) {
  BLOCKED_PROVIDER_NETS.addSubnet(addr, prefix, "ipv6");
}

const DISALLOWED_REBINDING_HOST_RE =
  /(?:^|\.)(?:nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|vcap\.me|internal|local)$/i;

function isDisallowedPrivateOrSpecialHost(hostname) {
  const raw = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!raw) return true;
  if (raw === "localhost" || raw === "127.0.0.1") return false;
  if (raw.endsWith(".localhost") || DISALLOWED_REBINDING_HOST_RE.test(raw)) {
    return true;
  }
  const ipVer = net.isIP(raw);
  if (ipVer === 4 || ipVer === 6) {
    return BLOCKED_PROVIDER_NETS.check(raw, ipVer === 6 ? "ipv6" : "ipv4");
  }
  return false;
}

export function validateProviderBaseUrl(rawUrl) {
  const rawInput = String(rawUrl || "").trim();
  if (!rawInput) {
    throw makeBadRequest("INVALID_BASE_URL", "Base URL 不能为空");
  }
  if (rawInput.includes("?") || rawInput.includes("#")) {
    throw makeBadRequest("INVALID_BASE_URL", "Base URL 不允许包含 query 或 fragment");
  }
  let u;
  try {
    u = new URL(rawInput);
  } catch {
    throw makeBadRequest("INVALID_BASE_URL", "Base URL 格式无效");
  }
  if (u.username || u.password) {
    throw makeBadRequest("INVALID_BASE_URL", "Base URL 不允许包含 userinfo 凭据");
  }
  if (u.search || u.hash) {
    throw makeBadRequest("INVALID_BASE_URL", "Base URL 不允许包含 query 或 fragment");
  }

  const host = u.hostname.toLowerCase();
  if (!host || host.endsWith(".")) {
    throw makeBadRequest("INVALID_BASE_URL", "Base URL 主机名无效（不允许尾点域名）");
  }

  const isLoopbackHttpAllowed = host === "127.0.0.1" || host === "localhost";
  if (u.protocol === "https:") {
    // allowed unless private/special IP or rebinding domain
  } else if (u.protocol === "http:" && isLoopbackHttpAllowed) {
    // allowed for explicit local 127.0.0.1 / localhost endpoints
  } else {
    throw makeBadRequest("INVALID_BASE_URL", "仅允许 https:// 接口地址，或 127.0.0.1 / localhost 的 http:// 地址");
  }

  if (isDisallowedPrivateOrSpecialHost(host)) {
    throw makeBadRequest("PRIVATE_IP_FORBIDDEN", "禁止使用内网、链路本地、映射地址或泛解析域名作为接口地址");
  }

  const normalizedPath = u.pathname.replace(/\/+$/, "");
  return `${u.origin}${normalizedPath}`;
}

function canonicalizeBaseForCompare(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    const normalizedPath = u.pathname.replace(/\/+$/, "");
    return `${u.origin}${normalizedPath}`;
  } catch {
    return s.replace(/\/+$/, "");
  }
}

function normalizeOpenAiBase(baseUrl) {
  return canonicalizeBaseForCompare(baseUrl || "https://api.deepseek.com/v1");
}

export function getPublicSlotsSnapshot() {
  const rows = zeusDb.prepare("SELECT * FROM llm_slots ORDER BY CASE slot_id WHEN 'sovereign' THEN 1 WHEN 'aquila' THEN 2 ELSE 3 END").all();
  return rows.map((r) => {
    const dec = decryptSecret(r.api_key_enc);
    const decBackup = decryptSecret(r.backup_api_key_enc);
    return {
      slotId: r.slot_id,
      labelEn: r.label_en,
      labelZh: r.label_zh,
      providerName: r.provider_name,
      baseUrl: r.base_url,
      hasKey: Boolean(dec),
      maskedKey: r.slot_id === "sapper" ? "ChatGPT Team Keychain" : maskSecret(dec),
      modelId: r.model_id,
      backupBaseUrl: r.backup_base_url,
      hasBackupKey: Boolean(decBackup),
      maskedBackupKey: maskSecret(decBackup),
      backupModelId: r.backup_model_id,
      enabled: Boolean(r.enabled),
      lastLatencyMs: r.last_latency_ms,
      lastStatus: r.slot_id === "sapper"
        ? (fs.existsSync(CODEX_BIN) ? "standby_0mb" : "not_found")
        : (dec ? (r.last_status === "awaiting_key" ? "ready" : r.last_status) : "awaiting_key"),
      lastError: r.last_error,
      capabilities: inferModelCapabilities(r.model_id),
      updatedAt: r.updated_at,
    };
  });
}

export function updateLlmSlotConfig({
  slotId,
  providerName,
  baseUrl,
  apiKey,
  modelId,
  backupBaseUrl,
  backupApiKey,
  backupModelId,
  enabled,
}) {
  const existing = zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = ?").get(slotId);
  if (!existing) throw makeBadRequest("UNKNOWN_SLOT", `Unknown slot: ${slotId}`);

  const isSapper = slotId === "sapper";
  const existingBaseCanon = isSapper ? String(existing.base_url || "").trim() : canonicalizeBaseForCompare(existing.base_url);
  const existingBackupCanon = isSapper ? String(existing.backup_base_url || "").trim() : canonicalizeBaseForCompare(existing.backup_base_url);

  const nextBaseUrl = baseUrl !== undefined
    ? (isSapper ? String(baseUrl).trim() : validateProviderBaseUrl(baseUrl))
    : existingBaseCanon;

  const rawBackupBase = backupBaseUrl !== undefined ? String(backupBaseUrl || "").trim() : String(existing.backup_base_url || "").trim();
  const nextBackupBaseUrl = !isSapper && rawBackupBase
    ? validateProviderBaseUrl(rawBackupBase)
    : rawBackupBase;

  const trimmedApiKey = typeof apiKey === "string" ? apiKey.trim() : "";
  const trimmedBackupKey = typeof backupApiKey === "string" ? backupApiKey.trim() : "";

  // P0-2: Changing baseUrl when a key is already stored MUST re-submit apiKey (or explicitly __CLEAR__)
  if (!isSapper && nextBaseUrl !== existingBaseCanon && existing.api_key_enc) {
    if (!trimmedApiKey) {
      throw makeBadRequest("KEY_REBIND_REQUIRED", "修改 Base URL 时必须同时重新提交 API Key（或填 __CLEAR__ 清除旧密钥）");
    }
  }
  if (!isSapper && nextBackupBaseUrl !== existingBackupCanon && existing.backup_api_key_enc) {
    if (!trimmedBackupKey) {
      throw makeBadRequest("BACKUP_KEY_REBIND_REQUIRED", "修改备用 Base URL 时必须同时重新提交备用 API Key（或填 __CLEAR__）");
    }
  }

  const nextKeyEnc = typeof apiKey === "string"
    ? (trimmedApiKey === "__CLEAR__" ? "" : (trimmedApiKey ? encryptSecret(trimmedApiKey) : existing.api_key_enc))
    : existing.api_key_enc;

  const nextBackupEnc = typeof backupApiKey === "string"
    ? (trimmedBackupKey === "__CLEAR__" ? "" : (trimmedBackupKey ? encryptSecret(trimmedBackupKey) : existing.backup_api_key_enc))
    : existing.backup_api_key_enc;

  const hasKeyNow = Boolean(decryptSecret(nextKeyEnc));
  const nextStatus = isSapper
    ? (fs.existsSync(CODEX_BIN) ? "standby_0mb" : "not_found")
    : (hasKeyNow ? "ready" : "awaiting_key");

  zeusDb.prepare(`
    UPDATE llm_slots
    SET provider_name = ?,
        base_url = ?,
        api_key_enc = ?,
        model_id = ?,
        backup_base_url = ?,
        backup_api_key_enc = ?,
        backup_model_id = ?,
        enabled = ?,
        last_status = ?,
        last_error = '',
        updated_at = ?
    WHERE slot_id = ?
  `).run(
    providerName ?? existing.provider_name,
    nextBaseUrl,
    nextKeyEnc,
    modelId !== undefined ? String(modelId).trim() : existing.model_id,
    nextBackupBaseUrl,
    nextBackupEnc,
    backupModelId !== undefined ? String(backupModelId).trim() : existing.backup_model_id,
    enabled !== undefined ? (enabled ? 1 : 0) : existing.enabled,
    nextStatus,
    new Date().toISOString(),
    slotId
  );

  return getPublicSlotsSnapshot();
}

function classifyGatewayFamily(baseUrl) {
  const b = String(baseUrl || "").toLowerCase();
  if (b.includes(":2048") || b.includes("generativelanguage.googleapis.com")) {
    return "gemini_gateway";
  }
  if (b.includes("api.deepseek.com")) {
    return "deepseek_gateway";
  }
  return "generic_openai";
}

function filterChatCandidateModels(rawList) {
  const denyRe = /(?:embedding|embed|tts|whisper|moderation|aqa|imagen|nano-banana|veo|lyria|rerank|gemini-[a-z0-9.-]*-image)/i;
  const out = [];
  const seen = new Set();
  for (const id of rawList || []) {
    const clean = String(id || "").replace(/^models\//, "").trim();
    if (!clean || denyRe.test(clean)) continue;
    if (seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export async function listSovereignSwitchableModels({ probeLive = true } = {}) {
  const row = zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = 'sovereign'").get();
  if (!row) {
    return { ok: false, error: "未找到 sovereign 槽位", choices: [] };
  }
  const baseUrl = normalizeOpenAiBase(row.base_url);
  const family = classifyGatewayFamily(baseUrl);
  const key = decryptSecret(row.api_key_enc);

  let liveModels = [];
  const nowMs = Date.now();
  if (cachedSovereignModels.baseUrl === baseUrl && nowMs - cachedSovereignModels.fetchedAtMs < 60_000 && cachedSovereignModels.models.length > 0) {
    liveModels = cachedSovereignModels.models;
  } else if (probeLive && key) {
    try {
      const res = await rawHttpJsonRequest({
        url: `${baseUrl}/models`,
        method: "GET",
        headers: { Authorization: `Bearer ${key}` },
        timeoutMs: 2500,
      });
      if (res.statusCode >= 200 && res.statusCode < 300 && Array.isArray(res.json?.data)) {
        liveModels = filterChatCandidateModels(res.json.data.map((m) => m.id || m.name));
        if (liveModels.length > 0) {
          cachedSovereignModels = { baseUrl, fetchedAtMs: nowMs, models: liveModels };
        }
      }
    } catch {
      // fall back to curated list
    }
  }

  const curated = family === "deepseek_gateway"
    ? ["deepseek-chat", "deepseek-reasoner"]
    : [
        "gemini-4-carbon",
        "gemini-4-neon",
        "gemini-4-hydrogen",
        "gemini-3.1-pro-preview",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
      ];

  const merged = [];
  const seen = new Set();
  const pushChoice = (id) => {
    const clean = String(id || "").trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    merged.push(clean);
  };
  if (row.model_id) pushChoice(row.model_id);
  for (const c of curated) {
    if (liveModels.length === 0 || liveModels.includes(c) || family === "gemini_gateway" || family === "deepseek_gateway") {
      pushChoice(c);
    }
  }
  for (const m of liveModels.slice(0, 12)) {
    pushChoice(m);
  }

  const aliasReverse = {};
  for (const [alias, target] of Object.entries(SOVEREIGN_MODEL_ALIASES)) {
    if (!aliasReverse[target]) aliasReverse[target] = alias;
  }

  const choices = merged.slice(0, 12).map((id, idx) => ({
    index: idx + 1,
    modelId: id,
    alias: aliasReverse[id] || "",
    active: id === row.model_id,
    capabilities: inferModelCapabilities(id),
  }));

  return {
    ok: true,
    currentModel: row.model_id,
    backupModel: row.backup_model_id || "",
    baseUrl: row.base_url,
    family,
    capabilities: inferModelCapabilities(row.model_id),
    cooldowns: getModelCooldownSnapshot(nowMs),
    choices,
  };
}

export async function switchSovereignModelQuick(rawTarget, { probeLive = false } = {}) {
  const input = String(rawTarget || "").trim();
  if (!input) {
    return { ok: false, error: "请指定目标模型简称、编号或模型 ID（如 carbon / neon / hydrogen / 1）" };
  }
  const row = zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = 'sovereign'").get();
  if (!row) {
    return { ok: false, error: "未找到 sovereign 主力槽位" };
  }

  const menu = await listSovereignSwitchableModels({ probeLive });
  let resolved = "";
  const numMatch = input.match(/^#?(\d{1,2})$/);
  if (numMatch) {
    const idx = Number(numMatch[1]);
    const picked = menu.choices.find((c) => c.index === idx);
    if (!picked) {
      return { ok: false, error: `编号 #${idx} 超出当前可选范围（1–${menu.choices.length}），请先发「换模型」查看菜单` };
    }
    resolved = picked.modelId;
  } else {
    const lower = input.toLowerCase();
    resolved = SOVEREIGN_MODEL_ALIASES[lower] || input;
  }

  if (!/^[a-zA-Z0-9._:/-]{2,80}$/.test(resolved)) {
    return { ok: false, error: `模型标识格式非法: ${resolved}` };
  }

  const caps = inferModelCapabilities(resolved);
  if (caps.imageGeneratorOnly) {
    return {
      ok: false,
      code: "IMAGE_ONLY_MODEL",
      error: `${resolved} 为纯生图专用模型，不可设为主力对话统帅槽位（生图请直接要求画图，系统会自动调用它）。`,
    };
  }

  const family = classifyGatewayFamily(row.base_url);
  if (family === "gemini_gateway" && /^deepseek/i.test(resolved)) {
    const liveHasIt = cachedSovereignModels.baseUrl === normalizeOpenAiBase(row.base_url)
      && cachedSovereignModels.models.includes(resolved);
    if (!liveHasIt) {
      return {
        ok: false,
        code: "INCOMPATIBLE_PROVIDER_MODEL",
        error: `当前主力网关 (${row.base_url}) 为 Gemini 通道，不支持写入 ${resolved}（已拦截防槽位瘫痪）。请先在「IV · Aegis」配置 DeepSeek 网关与密钥，或切换至当前通道可用模型（如 carbon / neon / hydrogen）。`,
      };
    }
  }
  if (family === "deepseek_gateway" && /^gemini/i.test(resolved)) {
    return {
      ok: false,
      code: "INCOMPATIBLE_PROVIDER_MODEL",
      error: `当前主力网关 (${row.base_url}) 为 DeepSeek 官方通道，不支持写入 ${resolved}（已拦截防槽位瘫痪）。`,
    };
  }

  const prevModel = row.model_id;
  const nowIso = new Date().toISOString();
  zeusDb.prepare(`
    UPDATE llm_slots
    SET model_id = ?, last_error = '', updated_at = ?
    WHERE slot_id = 'sovereign'
  `).run(resolved, nowIso);

  return {
    ok: true,
    previousModel: prevModel,
    modelId: resolved,
    baseUrl: row.base_url,
    capabilities: caps,
  };
}

export function formatSovereignModelMenuMarkdown(menu) {
  if (!menu?.ok) {
    return `获取模型清单失败：${menu?.error || "未知错误"}`;
  }
  const curCaps = menu.capabilities || { vision: false, tools: true };
  const capBadge = `${curCaps.vision ? "视觉✓" : "纯文本(看图自动走LA兜底)"} · ${curCaps.tools ? "工具✓" : "无工具"}`;
  const lines = [
    `【I · Sovereign 主力统帅模型切换台】`,
    `• 当前生效：${menu.currentModel}（${capBadge}）`,
    `• 网关通道：${menu.baseUrl}${menu.backupModel ? `（备用: ${menu.backupModel}）` : ""}`,
  ];
  if (Array.isArray(menu.cooldowns) && menu.cooldowns.length > 0) {
    lines.push(`• 冷却避让中：${menu.cooldowns.map((c) => `${c.key.split("::")[1]} (${c.remainingSec}s)`).join(", ")}`);
  }
  lines.push("", "可选主力模型（回复「换模型 编号」或「换模型 简称」即刻切换）：");
  for (const c of menu.choices || []) {
    const mark = c.active ? "✦ [当前]" : "  ";
    const aliasHint = c.alias ? ` (简称: ${c.alias})` : "";
    const vTag = c.capabilities?.vision ? "视觉+工具" : "纯文本+工具";
    lines.push(`${mark} #${c.index} ${c.modelId}${aliasHint} — ${vTag}`);
  }
  return lines.join("\n");
}

export async function probeSlotAndListModels({ slotId, baseUrl, apiKey }) {
  const row = slotId ? zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = ?").get(slotId) : null;
  const rawCandidate = baseUrl !== undefined && String(baseUrl).trim() !== "" ? String(baseUrl).trim() : (row?.base_url || "");

  if (slotId === "sapper" || rawCandidate.startsWith("local://")) {
    const ok = fs.existsSync(CODEX_BIN);
    return {
      ok,
      latencyMs: 0,
      models: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
      note: ok ? "本地 Codex CLI 特种工兵已就绪（待机 0 MB）" : "未检出 ChatGPT Codex CLI 二进制",
    };
  }

  const targetBase = validateProviderBaseUrl(rawCandidate);
  const storedBase = row ? canonicalizeBaseForCompare(row.base_url) : "";
  const explicitKey = typeof apiKey === "string" ? apiKey.trim() : "";

  // P0-2: If probing a baseUrl different from the stored one, NEVER fall back to stored decrypted key!
  let key = "";
  if (explicitKey) {
    key = explicitKey;
  } else if (row && storedBase && targetBase === storedBase) {
    key = decryptSecret(row.api_key_enc);
  } else if (row && storedBase && targetBase !== storedBase) {
    throw makeBadRequest("PROBE_KEY_REQUIRED", "探测新 Base URL 时不会沿用库中已存密钥，请显式填入对应 API Key");
  }

  if (!key) {
    throw makeBadRequest("MISSING_API_KEY", "请先填入 API Key 再执行握手验真");
  }

  const t0 = Date.now();
  try {
    const res = await rawHttpJsonRequest({
      url: `${targetBase}/models`,
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      timeoutMs: 12000,
    });
    const latencyMs = Date.now() - t0;
    if (res.statusCode >= 200 && res.statusCode < 300 && res.json) {
      const list = Array.isArray(res.json.data)
        ? res.json.data.map((m) => m.id || m.name).filter(Boolean)
        : [];
      if (row && !apiKey) {
        zeusDb.prepare("UPDATE llm_slots SET last_latency_ms = ?, last_status = 'ready', last_error = '', updated_at = ? WHERE slot_id = ?")
          .run(latencyMs, new Date().toISOString(), row.slot_id);
      }
      return { ok: true, latencyMs, models: list.slice(0, 60) };
    }
    const errMsg = res.json?.error?.message || `HTTP ${res.statusCode}`;
    if (row && !apiKey) {
      zeusDb.prepare("UPDATE llm_slots SET last_status = 'error', last_error = ?, updated_at = ? WHERE slot_id = ?")
        .run(errMsg.slice(0, 120), new Date().toISOString(), row.slot_id);
    }
    return { ok: false, latencyMs, error: errMsg, models: [] };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    const msg = String(err?.message || err);
    return { ok: false, latencyMs, error: msg, models: [] };
  }
}

export function loadBudget(now = new Date()) {
  const monthKey = getHomeMonthKey(now);
  const dayKey = getHomeDayKey(now);
  const b = getZeusKv("budget_config", {
    monthlyLimitUsd: 50.0,
    spentMonthUsd: 0.0,
    spentTodayUsd: 0.0,
    dailyScoutCapUsd: 1.5,
    monthKey,
    dayKey,
  });
  let changed = false;
  if (b.monthKey !== monthKey) {
    b.monthKey = monthKey;
    b.spentMonthUsd = 0;
    changed = true;
  }
  if (b.dayKey !== dayKey) {
    b.dayKey = dayKey;
    b.spentTodayUsd = 0;
    changed = true;
  }
  if (changed) setZeusKv("budget_config", b);
  return b;
}

function recordTokenSpend(tier, usage) {
  const promptTokens = Number(usage?.prompt_tokens || 0);
  const compTokens = Number(usage?.completion_tokens || 0);
  if (!promptTokens && !compTokens) return;

  // Conservative realistic blend estimate ($0.35/1M for scout/DeepSeek, $1.60/1M for sovereign)
  const ratePerM = tier === "aquila" ? 0.35 : 1.5;
  const costUsd = ((promptTokens * 0.6 + compTokens * 1.4) / 1_000_000) * ratePerM;

  const b = loadBudget();
  b.spentMonthUsd = Math.round((b.spentMonthUsd + costUsd) * 10000) / 10000;
  b.spentTodayUsd = Math.round((b.spentTodayUsd + costUsd) * 10000) / 10000;
  setZeusKv("budget_config", b);
}

export function splitThinkTag(rawContent) {
  const text = String(rawContent || "");
  const reasons = [];
  let rest = text;
  // Extract all closed <think>...</think> blocks (tolerating leading whitespace & multiple blocks)
  rest = rest.replace(/<think>([\s\S]*?)<\/think>/gi, (_m, inner) => {
    const t = String(inner || "").trim();
    if (t) reasons.push(t);
    return "";
  });
  // Handle unclosed trailing <think>... (e.g. truncated by max_tokens)
  const unclosedIdx = rest.search(/<think>/i);
  if (unclosedIdx !== -1) {
    const tail = rest.slice(unclosedIdx).replace(/^<think>/i, "").trim();
    if (tail) reasons.push(tail);
    rest = rest.slice(0, unclosedIdx);
  }
  return {
    reasoning: reasons.join("\n\n").trim(),
    cleanText: rest.trim(),
  };
}

export async function callZeusChatCompletion({
  tier = "sovereign",
  messages,
  tools = [],
  maxTokens = 1400,
  temperature = 0.35,
  signal = null,
  registerGlobalAbort = true,
}) {
  if (signal?.aborted) {
    const abortErr = new Error("TASK_ABORTED");
    abortErr.name = "AbortError";
    abortErr.aborted = true;
    throw abortErr;
  }
  const b = loadBudget();
  if (b.spentMonthUsd >= b.monthlyLimitUsd) {
    throw new Error(`已触及月度金库硬上限 ($${b.monthlyLimitUsd.toFixed(2)})，可在「IV · Aegis」调整游标放行`);
  }
  if (tier === "aquila" && b.spentTodayUsd >= (b.dailyScoutCapUsd || 1.5)) {
    throw new Error(`已触及今日巡狩轻骑日耗上限 ($${(b.dailyScoutCapUsd || 1.5).toFixed(2)})`);
  }

  let row = zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = ?").get(tier);
  // If aquila slot has no dedicated key yet, gracefully share sovereign key
  if (tier === "aquila" && (!row || !decryptSecret(row.api_key_enc))) {
    const sov = zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = 'sovereign'").get();
    if (sov && decryptSecret(sov.api_key_enc)) {
      row = sov;
    }
  }

  const primaryKey = row ? decryptSecret(row.api_key_enc) : "";
  const studio = process.platform === 'linux' && process.env.ZEUS_OUTPOST_SERVICE === '1'
    && row?.backup_base_url === 'https://generativelanguage.googleapis.com/v1beta/openai';
  const backupKey = (studio && process.env.AI_STUDIO_API_KEY?.trim()) || (row ? decryptSecret(row.backup_api_key_enc) : "");

  if (!primaryKey && !backupKey) {
    const err = new Error("NO_API_KEY_CONFIGURED");
    err.code = "NO_API_KEY";
    throw err;
  }

  const primaryBase = row ? normalizeOpenAiBase(row.base_url) : "";
  const backupBase = row?.backup_base_url ? normalizeOpenAiBase(row.backup_base_url) : primaryBase;
  const sameGatewayBackupKey =
    !backupKey && primaryKey && backupBase === primaryBase && row?.backup_model_id && row.backup_model_id !== row.model_id
      ? primaryKey
      : "";
  const effectiveBackupKey = backupKey || sameGatewayBackupKey;

  const rawCandidates = [];
  if (primaryKey) {
    rawCandidates.push({
      baseUrl: primaryBase,
      apiKey: primaryKey,
      model: row.model_id,
      isPrimary: true,
    });
  }
  if (effectiveBackupKey && backupBase && row?.backup_model_id) {
    if (backupBase !== primaryBase || row.backup_model_id !== row.model_id) {
      rawCandidates.push({
        baseUrl: backupBase,
        apiKey: effectiveBackupKey,
        model: row.backup_model_id,
        isPrimary: false,
      });
    }
  }

  // Respect 60s cooldown table: if primary is cooling down and backup is healthy, try backup first (max 2 candidates, 0 loop)
  const nowCooldownMs = Date.now();
  const isCoolingDown = (c) => {
    const entry = modelCooldowns.get(`${c.baseUrl}::${c.model}`);
    if (!entry) return false;
    if (entry.untilMs <= nowCooldownMs) {
      modelCooldowns.delete(`${c.baseUrl}::${c.model}`);
      return false;
    }
    return true;
  };
  let candidates = rawCandidates;
  if (rawCandidates.length > 1 && isCoolingDown(rawCandidates[0]) && !isCoolingDown(rawCandidates[1])) {
    candidates = [rawCandidates[1]];
  }

  // Deduplicate tool definitions by function name (prevents DeepSeek / Moonshot 400 error, per anteros lesson)
  const seenTools = new Set();
  const uniqueTools = [];
  for (const t of tools || []) {
    const fnName = t?.function?.name;
    if (fnName && !seenTools.has(fnName)) {
      seenTools.add(fnName);
      uniqueTools.push(t);
    }
  }

  const ac = new AbortController();
  if (registerGlobalAbort !== false) {
    activeAbortControllers.add(ac);
  }
  const onParentAbort = () => {
    try { ac.abort(); } catch {}
  };
  if (signal) {
    if (signal.aborted) {
      ac.abort();
    } else {
      signal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  try {
    let lastErr = null;
    for (const cand of candidates) {
      const t0 = Date.now();
      const payload = {
        model: cand.model,
        messages,
        max_tokens: maxTokens,
        temperature,
      };
      if (uniqueTools.length > 0) {
        payload.tools = uniqueTools;
        payload.tool_choice = "auto";
      }

      try {
        const res = await rawHttpJsonRequest({
          url: `${cand.baseUrl}/chat/completions`,
          method: "POST",
          headers: { Authorization: `Bearer ${cand.apiKey}` },
          bodyObj: payload,
          timeoutMs: 55000,
          signal: ac.signal,
        });
        const latencyMs = Date.now() - t0;

        if (res.statusCode >= 200 && res.statusCode < 300 && res.json?.choices?.[0]) {
          const choice = res.json.choices[0];
          const msg = choice.message || {};
          const { reasoning: tagReason, cleanText } = splitThinkTag(msg.content || "");
          const reasoning = String(msg.reasoning_content || tagReason || "").trim();
          const finalContent = cleanText
            || (choice.finish_reason === "length"
              ? "（模型回复达到长度上限被截断，请缩小问题范围后重试）"
              : "");

          recordTokenSpend(tier, res.json.usage);

          if (row && cand.isPrimary) {
            zeusDb.prepare("UPDATE llm_slots SET last_latency_ms = ?, last_status = 'ready', last_error = '', updated_at = ? WHERE slot_id = ?")
              .run(latencyMs, new Date().toISOString(), row.slot_id);
          }

          return {
            content: finalContent,
            reasoning,
            toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
            finishReason: choice.finish_reason || "stop",
            modelUsed: cand.model,
            latencyMs,
            usage: res.json.usage || {},
            failoverUsed: !cand.isPrimary,
          };
        }

        const errText = redactSecretFragments(res.json?.error?.message || `HTTP ${res.statusCode}`);
        lastErr = new Error(errText);
        if ([429, 502, 503, 504].includes(Number(res.statusCode))) {
          modelCooldowns.set(`${cand.baseUrl}::${cand.model}`, {
            untilMs: Date.now() + 60_000,
            statusCode: Number(res.statusCode),
            reason: errText.slice(0, 120),
          });
        }
        // Retry next candidate on 429 / 5xx (at most 1 backup switch)
        if (res.statusCode === 429 || res.statusCode >= 500) {
          continue;
        }
        break;
      } catch (e) {
        lastErr = new Error(redactSecretFragments(e?.message || e));
        if (ac.signal.aborted) break;
      }
    }

    if (ac.signal.aborted || signal?.aborted) {
      const abortErr = new Error("TASK_ABORTED");
      abortErr.name = "AbortError";
      abortErr.aborted = true;
      throw abortErr;
    }
    if (row && lastErr) {
      zeusDb.prepare("UPDATE llm_slots SET last_status = 'error', last_error = ?, updated_at = ? WHERE slot_id = ?")
        .run(redactSecretFragments(lastErr.message || lastErr).slice(0, 120), new Date().toISOString(), row.slot_id);
    }
    throw lastErr || new Error("LLM 调用未返回结果");
  } finally {
    if (signal) {
      try { signal.removeEventListener("abort", onParentAbort); } catch {}
    }
    activeAbortControllers.delete(ac);
  }
}

/**
 * Tier 4 On-Demand Local Sapper: Codex CLI (0 MB idle, explicit fast flags bypassing heavy CUA MCPs)
 */
export async function invokeLocalCodexSapper(promptText, cwd = process.env.HOME, { signal = null } = {}) {
  if (signal?.aborted) {
    return { ok: false, aborted: true, error: "TASK_ABORTED" };
  }
  const slot = zeusDb.prepare("SELECT * FROM llm_slots WHERE slot_id = 'sapper'").get();
  if (slot && !slot.enabled) {
    return { ok: false, error: "本地 Codex 工兵槽当前已锁定关闭，可在「IV · Aegis」开启" };
  }
  if (!fs.existsSync(CODEX_BIN)) {
    return { ok: false, error: `未找到 Codex CLI: ${CODEX_BIN}` };
  }

  const hermesUp = await checkLocalPortOpen(HERMES_PROXY_PORT);
  const env = { ...process.env };
  if (hermesUp) {
    env.HTTP_PROXY = `http://127.0.0.1:${HERMES_PROXY_PORT}`;
    env.HTTPS_PROXY = `http://127.0.0.1:${HERMES_PROXY_PORT}`;
  }

  const model = slot?.model_id || "gpt-6.2-astra";
  const args = [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--json",
    "-m",
    model,
    "-c",
    "mcp_servers={}",
    "-c",
    "notify=[]",
    "-c",
    'model_reasoning_effort="low"',
    "-",
  ];

  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(CODEX_BIN, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    let outBuf = "";
    let errBuf = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch {}
    }, 60000);
    const onSignalAbort = () => {
      try { child.kill("SIGTERM"); } catch {}
    };
    if (signal) {
      if (signal.aborted) {
        onSignalAbort();
      } else {
        signal.addEventListener("abort", onSignalAbort, { once: true });
      }
    }

    child.stdout.on("data", (d) => {
      if (outBuf.length < 256 * 1024) outBuf += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      if (errBuf.length < 32 * 1024) errBuf += d.toString("utf8");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (signal) {
        try { signal.removeEventListener("abort", onSignalAbort); } catch {}
      }
      if (signal?.aborted) {
        resolve({ ok: false, aborted: true, error: "TASK_ABORTED", latencyMs: Date.now() - t0 });
        return;
      }
      const ms = Date.now() - t0;
      const lines = outBuf.split("\n").filter(Boolean);
      let finalMsg = "";
      for (const line of lines) {
        try {
          const ev = JSON.parse(line);
          if (ev?.item?.type === "agent_message" && ev.item.text) {
            finalMsg = ev.item.text;
          } else if (ev?.msg?.type === "agent_message" && ev.msg.message) {
            finalMsg = ev.msg.message;
          } else if (typeof ev?.text === "string") {
            finalMsg = ev.text;
          }
        } catch {
          // plain text fallback
        }
      }
      if (!finalMsg) finalMsg = outBuf.trim() || errBuf.trim();
      zeusDb.prepare("UPDATE llm_slots SET last_latency_ms = ?, last_status = 'standby_0mb', updated_at = ? WHERE slot_id = 'sapper'")
        .run(ms, new Date().toISOString());
      resolve({
        ok: code === 0 || Boolean(finalMsg),
        output: finalMsg.slice(0, 4000),
        latencyMs: ms,
      });
    });

    child.stdin.write(String(promptText || ""));
    child.stdin.end();
  });
}
