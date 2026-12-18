/**
 * I · ZEUS — HarmonyOS 7 Feishu Personal Bot Bridge (Outbound WS + Transactional Outbox)
 * - Strictly bound ONLY to authorized personal bot (configured via `ZEUS_FEISHU_APP_ID` / `ZEUS_FEISHU_PROFILE`)
 *   and single authorized owner (`ZEUS_FEISHU_OWNER_OPEN_ID`); automatically runs in `local_sovereign` mode when unset.
 * - Enforces single-owner p2p-only isolation (physically rejects --chat-id / non-owner --user-id / group events)
 * - Keeps stdin pipe open for `lark-cli event consume`; closes stdin on graceful shutdown (0 orphan processes)
 * - Supports 0-Token instant Feishu commands ("准" / "驳" / "截屏" / "状态" / "巡狩" / "停")
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveBinaryInPath } from "../config-paths.mjs";
import { ZEUS_FILES_DIR, zeusDb } from "./store.mjs";

const LARK_BIN = resolveBinaryInPath("lark-cli", process.env.ZEUS_LARK_BIN);
const LARK_CONFIG_PATH = process.env.ZEUS_LARK_CONFIG_PATH || path.join(os.homedir(), ".lark-cli", "config.json");
const ENV_FEISHU_APP_ID = String(process.env.ZEUS_FEISHU_APP_ID || "").trim();
const ENV_FEISHU_OWNER_ID = String(process.env.ZEUS_FEISHU_OWNER_OPEN_ID || "").trim();
export const FEISHU_CONFIGURED = Boolean((ENV_FEISHU_APP_ID && ENV_FEISHU_OWNER_ID) || process.env.ZEUS_LARK_CONFIG_PATH);
const PERSONAL_APP_ID = ENV_FEISHU_APP_ID || "cli_mock_demo_app";
const PERSONAL_PROFILE_NAME = String(process.env.ZEUS_FEISHU_PROFILE || "olympus-personal").trim() || "olympus-personal";
export const PERSONAL_USER_OPEN_ID = ENV_FEISHU_OWNER_ID || "ou_mock_demo_owner";
const FORBIDDEN_IDENTIFIERS = [];

let resolvedProfileFlag = null; // Strictly ["--profile", PERSONAL_PROFILE_NAME | PERSONAL_APP_ID] only after verified probe
let eventChild = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let shuttingDown = false;
let generation = 0;
let canReceive = () => process.env.ZEUS_OUTPOST_SERVICE !== '1';
export const personalAppMatches = id => Boolean(id && id === PERSONAL_APP_ID);
export function setFeishuLeaseGateForTest(fn) {
  canReceive = typeof fn === "function" ? fn : () => process.env.ZEUS_OUTPOST_SERVICE !== "1";
}
export function isFeishuLeaseAllowed() {
  try {
    return Boolean(canReceive());
  } catch {
    return false;
  }
}

export async function cloudFeishuChannel(receive, status, load = () => import('@larksuite/channel')) {
  const { FEISHU_APP_ID:appId, FEISHU_APP_SECRET:appSecret } = process.env;
  if (!personalAppMatches(appId) || !appSecret) throw Error('personal bot unavailable');
  const { createLarkChannel } = await load();
  const ch = createLarkChannel({appId,appSecret,policy:{dmMode:'allowlist',dmAllowlist:[PERSONAL_USER_OPEN_ID]}});
  ch.on('message', msg => {
    if (msg.chatType !== 'p2p' || msg.senderId !== PERSONAL_USER_OPEN_ID || msg.senderIsBot ||
        (msg.senderType && msg.senderType !== 'user') || !msg.messageId) return;
    return receive(msg);
  });
  ch.on('reconnecting',()=>status('offline'));
  ch.on('reconnected',()=>status('online'));
  return ch;
}
export async function resumeFeishu(onInboundMessage, allowed) {
  canReceive = allowed;
  if (!allowed()) return;
  shuttingDown = false;
  if (!reconnectTimer) await startFeishuOutboundConsumer({onInboundMessage});
}
let inboundQueue = Promise.resolve();
let bridgeState = {
  online: false,
  mode: FEISHU_CONFIGURED ? "feishu_bridge" : "local_sovereign",
  configured: FEISHU_CONFIGURED,
  appId: FEISHU_CONFIGURED ? PERSONAL_APP_ID : "local_only",
  profileName: PERSONAL_PROFILE_NAME,
  ownerOpenId: FEISHU_CONFIGURED ? PERSONAL_USER_OPEN_ID : "local_commander",
  lastEventAt: null,
  lastError: "",
  stopError: "",
  receivedCount: 0,
  sentCount: 0,
};

const recentMsgIds = new Set();
const BODY_VALUE_FLAGS = new Set(["--text", "--markdown", "--content"]);
const FORBIDDEN_IDENTITY_FLAGS = new Set(["--profile", "--config", "--app-id", "--app-secret", "--domain"]);

function buildCleanLarkEnv() {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(LARK|FEISHU)/i.test(k)) continue;
    clean[k] = v;
  }
  clean.LARK_CLI_NO_PROXY = "1";
  return clean;
}

/**
 * P0-8 Strict Whitelist Assertion:
 * - Must explicitly begin with ["--profile", PERSONAL_PROFILE_NAME | PERSONAL_APP_ID]
 * - Rejects --profile=, --config=, --app-id=, --app-secret=, --domain= and duplicate identity flags
 * - Enforces --user-id strictly equals PERSONAL_USER_OPEN_ID (and rejects --chat-id)
 * - Intentionally skips message body values (--text / --markdown / --content) to avoid false positives
 */
export function assertPersonalOnlyArgs(args) {
  if (!Array.isArray(args) || args.length < 3) {
    throw new Error("SECURITY_HALT: lark-cli 参数列表非法");
  }
  if (args[0] !== "--profile" || (args[1] !== PERSONAL_PROFILE_NAME && args[1] !== PERSONAL_APP_ID)) {
    throw new Error(`SECURITY_HALT: 必须显式以 --profile ${PERSONAL_PROFILE_NAME} 开头`);
  }

  for (let i = 2; i < args.length; i += 1) {
    const token = String(args[i] ?? "");
    const lower = token.toLowerCase();

    // Skip message body payloads so prose mentioning lab names does not false-trigger
    if (BODY_VALUE_FLAGS.has(lower)) {
      i += 1;
      continue;
    }
    if (/^--(text|markdown|content)=/i.test(token)) {
      continue;
    }

    // Reject --flag=value variants for any identity/config flag
    const eqIdx = lower.indexOf("=");
    const flagName = eqIdx === -1 ? lower : lower.slice(0, eqIdx);
    if (FORBIDDEN_IDENTITY_FLAGS.has(flagName)) {
      throw new Error(`SECURITY_HALT: 禁止额外或等号形式的身份参数 ${flagName}`);
    }

    if (flagName === "--chat-id") {
      throw new Error("SECURITY_HALT: 物理禁止向群聊 chat-id 发送消息");
    }

    if (flagName === "--user-id") {
      const targetUser = eqIdx === -1 ? String(args[i + 1] ?? "") : token.slice(eqIdx + 1);
      if (targetUser !== PERSONAL_USER_OPEN_ID) {
        throw new Error(`SECURITY_HALT: 接收人 ${targetUser} 非个人唯一授权 ID`);
      }
      if (eqIdx === -1) i += 1;
      continue;
    }

    for (const bad of FORBIDDEN_IDENTIFIERS) {
      if (lower.includes(bad.toLowerCase())) {
        throw new Error(`SECURITY_HALT: 非正文参数命中实验室禁区标识 ${bad}`);
      }
    }
  }
}

async function detectPersonalProfileFlag() {
  if (resolvedProfileFlag !== null) return resolvedProfileFlag;

  let cfg;
  try {
    const cfgRaw = fs.readFileSync(LARK_CONFIG_PATH, "utf8");
    cfg = JSON.parse(cfgRaw);
  } catch (err) {
    throw new Error(`读取飞书配置失败，拒绝回退空 profile: ${err?.message || err}`);
  }

  const appEntry = (cfg?.apps || []).find((a) => a && a.appId === PERSONAL_APP_ID);
  if (!appEntry) {
    throw new Error(`未在飞书配置中检出个人机器人 ${PERSONAL_APP_ID}，拒绝调用 lark-cli`);
  }
  const profileKey = appEntry.name || PERSONAL_PROFILE_NAME;
  const candidateFlags = ["--profile", profileKey];
  const probeArgs = [
    ...candidateFlags,
    "im",
    "+messages-send",
    "--user-id",
    PERSONAL_USER_OPEN_ID,
    "--text",
    "ping",
    "--as",
    "bot",
    "--dry-run",
  ];
  const testExplicit = await runLarkCliRaw(probeArgs, ZEUS_FILES_DIR, 4000);
  if (!testExplicit.ok) {
    // Fail-closed: NEVER fall back to [] and NEVER cache failure!
    throw new Error(`个人飞书 profile 显式校验失败: ${testExplicit.error || "dry-run failed"}`);
  }

  resolvedProfileFlag = candidateFlags;
  return resolvedProfileFlag;
}

function runLarkCliRaw(args, cwd = ZEUS_FILES_DIR, timeoutMs = 18000) {
  assertPersonalOnlyArgs(args);
  return new Promise((resolve) => {
    if (!fs.existsSync(LARK_BIN)) {
      resolve({ ok: false, error: "本机未找到 lark-cli 二进制" });
      return;
    }
    execFile(
      LARK_BIN,
      args,
      { cwd, env: buildCleanLarkEnv(), timeout: timeoutMs, maxBuffer: 512 * 1024 },
      (err, stdout, stderr) => {
        const out = String(stdout || "").trim();
        const errStr = String(stderr || err?.message || "").trim();
        if (err) {
          resolve({ ok: false, error: errStr || out || "lark-cli 调用失败", raw: out });
          return;
        }
        let parsed = null;
        try { parsed = JSON.parse(out); } catch {}
        resolve({ ok: true, json: parsed, raw: out });
      }
    );
  });
}

export function getFeishuBridgeSnapshot() {
  return { ...bridgeState };
}

/**
 * Synchronously persist a Feishu outbound message into SQLite outbox as `queued` (attempts = 0).
 * Safe to invoke inside a short SQLite transaction alongside business markers (reminders / dawn / weather).
 */
export function enqueueFeishuOutboxMessage(
  text,
  { markdown = false, idempotencyKey = "", expiresAt = "", meta = null, nowMs = Date.now() } = {}
) {
  const clean = String(text || "").trim();
  if (!clean) return { ok: false, error: "空消息" };

  const nowIso = new Date(nowMs).toISOString();
  const key = String(idempotencyKey || "").trim() || `zeus-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    kind: markdown ? "markdown" : "text",
    text: clean,
    idempotencyKey: key,
  };
  const expIso = expiresAt ? String(expiresAt) : "";
  const metaJson = meta && typeof meta === "object" ? JSON.stringify(meta) : "{}";

  const ins = zeusDb.prepare(`
    INSERT OR IGNORE INTO outbox (
      channel, payload_json, status, attempts, idempotency_key, expires_at, meta_json, created_at, updated_at
    ) VALUES ('feishu', ?, 'queued', 0, ?, ?, ?, ?, ?)
  `).run(JSON.stringify(payload), key, expIso, metaJson, nowIso, nowIso);

  if (ins.changes === 0) {
    const existing = zeusDb.prepare("SELECT id, status FROM outbox WHERE idempotency_key = ?").get(key);
    return {
      ok: true,
      duplicate: true,
      outboxId: existing?.id || null,
      status: existing?.status || "queued",
      idempotencyKey: key,
    };
  }

  return {
    ok: true,
    duplicate: false,
    outboxId: Number(ins.lastInsertRowid),
    status: "queued",
    idempotencyKey: key,
  };
}

/**
 * Synchronously persist a Feishu local image message into SQLite outbox as `queued` (attempts = 0).
 * Copies the file into ZEUS_FILES_DIR (lark-cli rejects absolute paths and `..`).
 */
export function enqueueFeishuImageOutboxMessage(
  absFilePath,
  { idempotencyKey = "", expiresAt = "", meta = null, bypassDnd = false, nowMs = Date.now() } = {}
) {
  const srcPath = String(absFilePath || "").trim();
  if (!srcPath || !fs.existsSync(srcPath)) {
    return { ok: false, error: `图片文件不存在: ${srcPath || "(empty)"}` };
  }
  const safeName = path.basename(srcPath).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
  if (!safeName) {
    return { ok: false, error: "图片文件名非法" };
  }
  const targetInBox = path.join(ZEUS_FILES_DIR, safeName);
  if (path.resolve(srcPath) !== path.resolve(targetInBox)) {
    fs.copyFileSync(srcPath, targetInBox);
  }

  const nowIso = new Date(nowMs).toISOString();
  const key = String(idempotencyKey || "").trim() || `zeus-img-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    kind: "image",
    fileName: safeName,
    bypassDnd: Boolean(bypassDnd),
    idempotencyKey: key,
  };
  const expIso = expiresAt ? String(expiresAt) : "";
  const metaJson = meta && typeof meta === "object" ? JSON.stringify(meta) : "{}";

  const ins = zeusDb.prepare(`
    INSERT OR IGNORE INTO outbox (
      channel, payload_json, status, attempts, idempotency_key, expires_at, meta_json, created_at, updated_at
    ) VALUES ('feishu', ?, 'queued', 0, ?, ?, ?, ?, ?)
  `).run(JSON.stringify(payload), key, expIso, metaJson, nowIso, nowIso);

  if (ins.changes === 0) {
    const existing = zeusDb.prepare("SELECT id, status FROM outbox WHERE idempotency_key = ?").get(key);
    return {
      ok: true,
      duplicate: true,
      outboxId: existing?.id || null,
      status: existing?.status || "queued",
      idempotencyKey: key,
      fileName: safeName,
    };
  }

  return {
    ok: true,
    duplicate: false,
    outboxId: Number(ins.lastInsertRowid),
    status: "queued",
    idempotencyKey: key,
    fileName: safeName,
  };
}

/**
 * Synchronously persist a Feishu local file attachment (PDF / DOCX / XLSX / MD / etc.) into SQLite outbox as `queued`.
 * Enforces <= 20 MB limit and copies into ZEUS_FILES_DIR so `lark-cli --file <safeName>` receives a clean relative filename.
 */
export function enqueueFeishuFileOutboxMessage(
  absFilePath,
  {
    idempotencyKey = "",
    expiresAt = "",
    meta = null,
    bypassDnd = false,
    maxBytes = 20 * 1024 * 1024,
    nowMs = Date.now(),
  } = {}
) {
  const srcPath = String(absFilePath || "").trim();
  if (!srcPath || !fs.existsSync(srcPath)) {
    return { ok: false, error: `附件文件不存在: ${srcPath || "(empty)"}` };
  }
  let st;
  try {
    st = fs.statSync(srcPath);
  } catch (err) {
    return { ok: false, error: `读取文件状态失败: ${err?.message || err}` };
  }
  if (!st.isFile()) {
    return { ok: false, error: "目标路径不是普通文件" };
  }
  if (st.size <= 0) {
    return { ok: false, error: "附件文件为空 (0 字节)" };
  }
  if (st.size > maxBytes) {
    return { ok: false, error: `附件文件超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限` };
  }
  const safeName = path.basename(srcPath).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
  if (!safeName || safeName === "." || safeName === "..") {
    return { ok: false, error: "附件文件名非法" };
  }
  const targetInBox = path.join(ZEUS_FILES_DIR, safeName);
  if (path.resolve(srcPath) !== path.resolve(targetInBox)) {
    fs.copyFileSync(srcPath, targetInBox);
  }

  const nowIso = new Date(nowMs).toISOString();
  const key = String(idempotencyKey || "").trim() || `zeus-file-${nowMs}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    kind: "file",
    fileName: safeName,
    sizeBytes: st.size,
    bypassDnd: Boolean(bypassDnd),
    idempotencyKey: key,
  };
  const expIso = expiresAt ? String(expiresAt) : "";
  const metaJson = meta && typeof meta === "object" ? JSON.stringify(meta) : "{}";

  const ins = zeusDb.prepare(`
    INSERT OR IGNORE INTO outbox (
      channel, payload_json, status, attempts, idempotency_key, expires_at, meta_json, created_at, updated_at
    ) VALUES ('feishu', ?, 'queued', 0, ?, ?, ?, ?, ?)
  `).run(JSON.stringify(payload), key, expIso, metaJson, nowIso, nowIso);

  if (ins.changes === 0) {
    const existing = zeusDb.prepare("SELECT id, status FROM outbox WHERE idempotency_key = ?").get(key);
    return {
      ok: true,
      duplicate: true,
      outboxId: existing?.id || null,
      status: existing?.status || "queued",
      idempotencyKey: key,
      fileName: safeName,
    };
  }

  return {
    ok: true,
    duplicate: false,
    outboxId: Number(ins.lastInsertRowid),
    status: "queued",
    idempotencyKey: key,
    fileName: safeName,
  };
}

function isRowExpired(row, nowMs) {
  if (!row?.expires_at) return false;
  const expMs = Date.parse(row.expires_at);
  return Number.isFinite(expMs) && expMs > 0 && nowMs >= expMs;
}

let outboxConfirmedHook = null;
export function setOutboxConfirmedHook(fn) {
  outboxConfirmedHook = typeof fn === "function" ? fn : null;
}

export function expirePendingOutboxByIdempotencyKey(idempotencyKey, reason = "delivered_by_outpost_la", nowMs = Date.now()) {
  const key = String(idempotencyKey || "").trim();
  if (!key) return 0;
  const nowIso = new Date(nowMs).toISOString();
  const safeReason = String(reason || "expired").slice(0, 120);
  const res = zeusDb.prepare(`
    UPDATE outbox
    SET status = 'expired', error = ?, updated_at = ?
    WHERE channel = 'feishu' AND idempotency_key = ? AND status IN ('queued', 'failed')
  `).run(safeReason, nowIso, key);
  return Number(res?.changes || 0);
}

function applyConfirmedMetaSideEffects(row) {
  if (!row?.meta_json) return;
  try {
    const meta = JSON.parse(row.meta_json);
    const stmt = zeusDb.prepare("UPDATE aquila_intel SET pushed_feishu = 1 WHERE dedup_hash = ?");
    if (meta?.aquilaDedupHash) {
      stmt.run(String(meta.aquilaDedupHash));
    }
    if (Array.isArray(meta?.aquilaDedupHashes)) {
      for (const h of meta.aquilaDedupHashes) {
        if (h) stmt.run(String(h));
      }
    }
    if (outboxConfirmedHook) {
      try {
        outboxConfirmedHook(meta, row);
      } catch {
        // non-fatal hook error
      }
    }
  } catch {
    // ignore malformed meta
  }
}

async function claimAndDeliverOutboxRow(row, { nowMs = Date.now(), expectedStatus = row.status } = {}) {
  if (!isFeishuLeaseAllowed()) {
    return { ok: false, queued: true, delivered: false, status: row.status, outboxId: row.id, leaseBlocked: true };
  }

  const nowIso = new Date(nowMs).toISOString();
  if (isRowExpired(row, nowMs)) {
    zeusDb.prepare("UPDATE outbox SET status = 'expired', error = 'ttl_expired', updated_at = ? WHERE id = ? AND status = ?")
      .run(nowIso, row.id, expectedStatus);
    return { ok: false, expired: true, delivered: false, status: "expired", outboxId: row.id, error: "ttl_expired" };
  }

  let payload;
  try {
    payload = JSON.parse(row.payload_json || "{}");
  } catch {
    zeusDb.prepare("UPDATE outbox SET status = 'dead', error = 'invalid_payload', updated_at = ? WHERE id = ? AND status = ?")
      .run(nowIso, row.id, expectedStatus);
    return { ok: false, delivered: false, status: "dead", outboxId: row.id, error: "invalid_payload" };
  }

  const isImage = payload?.kind === "image";
  const isFile = payload?.kind === "file";
  const isMedia = isImage || isFile;
  const clean = isMedia ? "" : String(payload?.text || "").trim();
  const safeMediaName = isMedia ? path.basename(String(payload?.fileName || "").trim()) : "";
  if (isMedia) {
    if (!safeMediaName || !fs.existsSync(path.join(ZEUS_FILES_DIR, safeMediaName))) {
      zeusDb.prepare("UPDATE outbox SET status = 'dead', error = 'missing_media_file', updated_at = ? WHERE id = ? AND status = ?")
        .run(nowIso, row.id, expectedStatus);
      return { ok: false, delivered: false, status: "dead", outboxId: row.id, error: "missing_media_file" };
    }
  } else if (!clean) {
    zeusDb.prepare("UPDATE outbox SET status = 'dead', error = 'empty_payload', updated_at = ? WHERE id = ? AND status = ?")
      .run(nowIso, row.id, expectedStatus);
    return { ok: false, delivered: false, status: "dead", outboxId: row.id, error: "empty_payload" };
  }

  const claim = zeusDb.prepare(
    "UPDATE outbox SET status = 'in_flight', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = ?"
  ).run(nowIso, row.id, expectedStatus);
  if (claim.changes !== 1) {
    return { ok: false, skipped: true, delivered: false, outboxId: row.id };
  }

  const nextAttempts = Number(row.attempts || 0) + 1;
  const idemKey = String(row.idempotency_key || payload.idempotencyKey || `zeus-retry-${row.id}`);

  // Re-check lease right before invoking lark-cli; if lease disappeared pre-send, release back to queued without consuming attempts.
  let pFlags;
  try {
    pFlags = await detectPersonalProfileFlag();
  } catch (err) {
    const finNow = new Date().toISOString();
    const errMsg = String(err?.message || err).slice(0, 240);
    const nextStatus = nextAttempts >= 5 ? "dead" : "failed";
    zeusDb.prepare("UPDATE outbox SET status = ?, error = ?, updated_at = ? WHERE id = ?")
      .run(nextStatus, errMsg, finNow, row.id);
    bridgeState.lastError = errMsg.slice(0, 140);
    return { ok: false, delivered: false, status: nextStatus, outboxId: row.id, error: errMsg };
  }

  if (!isFeishuLeaseAllowed()) {
    zeusDb.prepare(
      "UPDATE outbox SET status = ?, attempts = ?, updated_at = ? WHERE id = ? AND status = 'in_flight'"
    ).run(expectedStatus, Number(row.attempts || 0), new Date().toISOString(), row.id);
    return { ok: false, queued: expectedStatus === "queued", delivered: false, status: expectedStatus, outboxId: row.id, leaseBlocked: true };
  }

  let res;
  try {
    const args = isMedia
      ? [
          ...pFlags,
          "im",
          "+messages-send",
          "--user-id",
          PERSONAL_USER_OPEN_ID,
          "--as",
          "bot",
          "--idempotency-key",
          idemKey,
          isImage ? "--image" : "--file",
          safeMediaName,
        ]
      : [
          ...pFlags,
          "im",
          "+messages-send",
          "--user-id",
          PERSONAL_USER_OPEN_ID,
          "--as",
          "bot",
          "--idempotency-key",
          idemKey,
          payload.kind === "markdown" ? "--markdown" : "--text",
          clean,
        ];
    const cliTimeout = isFile ? 45000 : (isImage ? 25000 : 15000);
    res = await runLarkCliRaw(args, ZEUS_FILES_DIR, cliTimeout);
  } catch (err) {
    res = { ok: false, error: String(err?.message || err) };
  }

  const finNow = new Date().toISOString();
  if (res.ok) {
    zeusDb.prepare("UPDATE outbox SET status = 'confirmed', error = '', updated_at = ? WHERE id = ?")
      .run(finNow, row.id);
    applyConfirmedMetaSideEffects(row);
    bridgeState.sentCount += 1;
    return { ok: true, delivered: true, status: "confirmed", outboxId: row.id, response: res.json };
  }

  const nextStatus = nextAttempts >= 5 ? "dead" : "failed";
  const errStr = String(res.error || "").slice(0, 240);
  zeusDb.prepare("UPDATE outbox SET status = ?, error = ?, updated_at = ? WHERE id = ?")
    .run(nextStatus, errStr, finNow, row.id);
  bridgeState.lastError = errStr.slice(0, 140);
  return { ok: false, delivered: false, status: nextStatus, outboxId: row.id, error: errStr };
}

/**
 * Persist-first Feishu sender:
 * 1. Persists row as `queued` (attempts = 0) with deterministic idempotencyKey (or uses caller-enqueued id).
 * 2. If lease is unavailable, keeps row `queued` without consuming attempts and returns explicit queued result.
 * 3. If lease is active, immediately claims (`queued -> in_flight -> confirmed/failed`) and sends.
 */
export async function sendFeishuTextMessage(
  text,
  { markdown = false, idempotencyKey = "", expiresAt = "", meta = null, nowMs = Date.now(), alreadyEnqueuedId = null } = {}
) {
  let outboxId = alreadyEnqueuedId;
  if (!outboxId) {
    const enq = enqueueFeishuOutboxMessage(text, { markdown, idempotencyKey, expiresAt, meta, nowMs });
    if (!enq.ok) return enq;
    outboxId = enq.outboxId;
    if (enq.duplicate && (enq.status === "confirmed" || enq.status === "in_flight" || enq.status === "unknown")) {
      return {
        ok: enq.status === "confirmed",
        duplicate: true,
        delivered: enq.status === "confirmed",
        status: enq.status,
        outboxId,
      };
    }
  }

  const row = zeusDb.prepare("SELECT * FROM outbox WHERE id = ?").get(outboxId);
  if (!row) return { ok: false, error: "outbox 记录不存在" };
  if (row.status === "confirmed") {
    return { ok: true, delivered: true, status: "confirmed", outboxId: row.id };
  }

  if (!isFeishuLeaseAllowed()) {
    return {
      ok: false,
      queued: true,
      delivered: false,
      status: row.status,
      outboxId: row.id,
      error: "Mac 飞书租约暂不可用，已入队等待补发",
    };
  }

  if (row.status !== "queued" && row.status !== "failed") {
    return { ok: false, delivered: false, status: row.status, outboxId: row.id };
  }

  return claimAndDeliverOutboxRow(row, { nowMs, expectedStatus: row.status });
}

export async function sendFeishuFileMessage(
  absFilePath,
  {
    idempotencyKey = "",
    expiresAt = "",
    meta = null,
    bypassDnd = false,
    maxBytes = 20 * 1024 * 1024,
    nowMs = Date.now(),
    alreadyEnqueuedId = null,
  } = {}
) {
  let outboxId = alreadyEnqueuedId;
  if (!outboxId) {
    const enq = enqueueFeishuFileOutboxMessage(absFilePath, { idempotencyKey, expiresAt, meta, bypassDnd, maxBytes, nowMs });
    if (!enq.ok) return enq;
    outboxId = enq.outboxId;
    if (enq.duplicate && (enq.status === "confirmed" || enq.status === "in_flight" || enq.status === "unknown")) {
      return {
        ok: enq.status === "confirmed",
        duplicate: true,
        delivered: enq.status === "confirmed",
        status: enq.status,
        outboxId,
        fileName: enq.fileName,
      };
    }
  }

  const row = zeusDb.prepare("SELECT * FROM outbox WHERE id = ?").get(outboxId);
  if (!row) return { ok: false, error: "outbox 记录不存在" };
  if (row.status === "confirmed") {
    return { ok: true, delivered: true, status: "confirmed", outboxId: row.id };
  }

  if (!isFeishuLeaseAllowed()) {
    return {
      ok: false,
      queued: true,
      delivered: false,
      status: row.status,
      outboxId: row.id,
      error: "Mac 飞书租约暂不可用，文件已入队等待补发",
    };
  }

  if (row.status !== "queued" && row.status !== "failed") {
    return { ok: false, delivered: false, status: row.status, outboxId: row.id };
  }

  return claimAndDeliverOutboxRow(row, { nowMs, expectedStatus: row.status });
}

export async function sendFeishuImageMessage(
  absFilePath,
  { idempotencyKey = "", expiresAt = "", meta = null, bypassDnd = false, nowMs = Date.now(), alreadyEnqueuedId = null } = {}
) {
  let outboxId = alreadyEnqueuedId;
  if (!outboxId) {
    const enq = enqueueFeishuImageOutboxMessage(absFilePath, { idempotencyKey, expiresAt, meta, bypassDnd, nowMs });
    if (!enq.ok) return enq;
    outboxId = enq.outboxId;
    if (enq.duplicate && (enq.status === "confirmed" || enq.status === "in_flight" || enq.status === "unknown")) {
      return {
        ok: enq.status === "confirmed",
        duplicate: true,
        delivered: enq.status === "confirmed",
        status: enq.status,
        outboxId,
      };
    }
  }

  const row = zeusDb.prepare("SELECT * FROM outbox WHERE id = ?").get(outboxId);
  if (!row) return { ok: false, error: "outbox 记录不存在" };
  if (row.status === "confirmed") {
    return { ok: true, delivered: true, status: "confirmed", outboxId: row.id };
  }

  if (!isFeishuLeaseAllowed()) {
    return {
      ok: false,
      queued: true,
      delivered: false,
      status: row.status,
      outboxId: row.id,
      error: "Mac 飞书租约暂不可用，图片已入队等待补发",
    };
  }

  if (row.status !== "queued" && row.status !== "failed") {
    return { ok: false, delivered: false, status: row.status, outboxId: row.id };
  }

  return claimAndDeliverOutboxRow(row, { nowMs, expectedStatus: row.status });
}

let outboxRetryInFlight = false;

/**
 * Outbox consumer for BOTH `queued` (waiting for lease / startup recovery) and due `failed` rows.
 * - Re-checks lease before EVERY row so a mid-batch lease loss stops delivery immediately.
 * - `queued` rows are NOT dropped by `failed` attempt caps; time-sensitive rows with `expires_at` expire cleanly.
 * - During DND (`inDnd = true`), only drains rows explicitly marked `payload.bypassDnd === true`.
 * - NEVER replays `unknown` or `in_flight` rows.
 */
export async function retryFailedFeishuOutbox({ nowMs = Date.now(), maxBatch = 10, inDnd = false } = {}) {
  if (!isFeishuLeaseAllowed()) {
    return { ok: false, queued: true, retried: 0, confirmed: 0, expired: 0, error: "Mac 飞书租约失效" };
  }
  if (outboxRetryInFlight) {
    return { ok: true, skipped: "in_flight", retried: 0, confirmed: 0, expired: 0 };
  }
  outboxRetryInFlight = true;
  let retried = 0;
  let confirmed = 0;
  let expired = 0;
  let leaseStopped = false;
  try {
    // Prioritize unsent `queued` rows first, then due `failed` rows; strictly exclude `unknown`/`in_flight`/`confirmed`/`dead`/`expired`.
    const rows = zeusDb.prepare(`
      SELECT * FROM outbox
      WHERE channel = 'feishu' AND status IN ('queued', 'failed')
      ORDER BY CASE status WHEN 'queued' THEN 0 ELSE 1 END, id ASC
      LIMIT ?
    `).all(maxBatch);

    for (const row of rows) {
      if (!isFeishuLeaseAllowed()) {
        leaseStopped = true;
        break;
      }

      if (inDnd) {
        let bypass = false;
        try {
          bypass = Boolean(JSON.parse(row.payload_json || "{}")?.bypassDnd);
        } catch {
          bypass = false;
        }
        if (!bypass) continue;
      }

      if (isRowExpired(row, nowMs)) {
        zeusDb.prepare("UPDATE outbox SET status = 'expired', error = 'ttl_expired', updated_at = ? WHERE id = ? AND status = ?")
          .run(new Date(nowMs).toISOString(), row.id, row.status);
        expired += 1;
        continue;
      }

      if (row.status === "failed") {
        const createdMs = Date.parse(row.created_at) || 0;
        const updatedMs = Date.parse(row.updated_at) || createdMs;
        const attempts = Number(row.attempts || 1);
        if ((createdMs > 0 && nowMs - createdMs > 12 * 3600_000) || attempts >= 5) {
          zeusDb.prepare("UPDATE outbox SET status = 'dead', updated_at = ? WHERE id = ? AND status = 'failed'")
            .run(new Date(nowMs).toISOString(), row.id);
          continue;
        }
        const backoffMs = Math.min(15 * 60_000, 60_000 * Math.pow(2, Math.max(0, attempts - 1)));
        if (nowMs - updatedMs < backoffMs) continue;
      }

      const res = await claimAndDeliverOutboxRow(row, { nowMs, expectedStatus: row.status });
      if (res.leaseBlocked) {
        leaseStopped = true;
        break;
      }
      if (res.expired) {
        expired += 1;
        continue;
      }
      if (!res.skipped) {
        retried += 1;
        if (res.ok) confirmed += 1;
      }
    }
    return { ok: true, retried, confirmed, expired, leaseStopped };
  } finally {
    outboxRetryInFlight = false;
  }
}

export async function sendFeishuLocalMedia(absFilePath, kind = "image") {
  if (!canReceive()) return { ok:false, error:'Mac 飞书租约失效' };
  if (!fs.existsSync(absFilePath)) {
    return { ok: false, error: `文件不存在: ${absFilePath}` };
  }
  // lark-cli rejects absolute paths and `..`! Must copy/place inside ZEUS_FILES_DIR and pass relative basename.
  let safeName = path.basename(absFilePath).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
  const targetInBox = path.join(ZEUS_FILES_DIR, safeName);
  if (path.resolve(absFilePath) !== path.resolve(targetInBox)) {
    fs.copyFileSync(absFilePath, targetInBox);
  }

  try {
    const pFlags = await detectPersonalProfileFlag();
    const mediaFlag = kind === "image" ? "--image" : "--file";
    const args = [
      ...pFlags,
      "im",
      "+messages-send",
      "--user-id",
      PERSONAL_USER_OPEN_ID,
      "--as",
      "bot",
      mediaFlag,
      safeName,
    ];

    const res = await runLarkCliRaw(args, ZEUS_FILES_DIR, 25000);
    if (res.ok) bridgeState.sentCount += 1;
    return res;
  } catch (err) {
    bridgeState.lastError = String(err?.message || err).slice(0, 140);
    return { ok: false, error: String(err?.message || err) };
  }
}

async function downloadFeishuInboundResource(messageId, fileKey, type = "file", fileName = "") {
  const pFlags = await detectPersonalProfileFlag();
  const safeOut = `${messageId.slice(-8)}_${fileName || fileKey}${type === "image" && !fileName ? ".png" : ""}`
    .replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
  const args = [
    ...pFlags,
    "im",
    "+messages-resources-download",
    "--message-id",
    messageId,
    "--file-key",
    fileKey,
    "--type",
    type,
    "--output",
    safeOut,
    "--as",
    "bot",
  ];
  const res = await runLarkCliRaw(args, ZEUS_FILES_DIR, 25000);
  return {
    ok: res.ok,
    localPath: path.join(ZEUS_FILES_DIR, safeOut),
    filename: safeOut,
    error: res.error || "",
  };
}

function scheduleFeishuReconnect(onInboundMessage) {
  const gen = generation;
  if (shuttingDown || !canReceive()) return;
  clearTimeout(reconnectTimer);
  const baseMs = Math.min(120_000, 3000 * Math.pow(2, Math.min(reconnectAttempt, 6)));
  const jitterMs = Math.floor(Math.random() * baseMs * 0.25);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startFeishuOutboundConsumer({ onInboundMessage }).catch((err) => {
      bridgeState.lastError = String(err?.message || err).slice(0, 140);
      if (gen === generation) scheduleFeishuReconnect(onInboundMessage);
    });
  }, baseMs + jitterMs);
  if (reconnectTimer.unref) reconnectTimer.unref();
}

export async function startFeishuOutboundConsumer({ onInboundMessage }) {
  if (!FEISHU_CONFIGURED) {
    bridgeState.online = false;
    bridgeState.mode = "local_sovereign";
    bridgeState.configured = false;
    bridgeState.lastError = "";
    return;
  }
  if (!fs.existsSync(LARK_BIN) || shuttingDown || eventChild || !canReceive()) return;
  const gen = ++generation;

  let args;
  try {
    const pFlags = await detectPersonalProfileFlag();
    args = [...pFlags, "event", "consume", "im.message.receive_v1", "--as", "bot", "--quiet"];
    assertPersonalOnlyArgs(args);
  } catch (err) {
    bridgeState.online = false;
    bridgeState.lastError = String(err?.message || err).slice(0, 160);
    if (gen === generation) scheduleFeishuReconnect(onInboundMessage);
    return;
  }

  // CRITICAL: Keep stdin pipe open! lark-cli treats stdin EOF as graceful exit signal.
  if (gen !== generation || shuttingDown || eventChild || !canReceive()) return;
  const child = spawn(LARK_BIN, args, {
    cwd: ZEUS_FILES_DIR,
    env: buildCleanLarkEnv(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  eventChild = child;
  bridgeState.online = true;
  bridgeState.lastError = "";

  const stableTimer = setTimeout(() => {
    if (eventChild === child) reconnectAttempt = 0;
  }, 30_000);
  if (stableTimer.unref) stableTimer.unref();

  child.on("error", (err) => {
    clearTimeout(stableTimer);
    bridgeState.online = false;
    bridgeState.lastError = String(err?.message || err).slice(0, 160);
    if (eventChild === child) eventChild = null;
    if (gen === generation) scheduleFeishuReconnect(onInboundMessage);
  });

  if (child.stdin) {
    child.stdin.on("error", (err) => {
      bridgeState.lastError = String(err?.message || err).slice(0, 160);
    });
  }

  let lineBuf = "";
  child.stdout.on("data", (chunk) => {
    lineBuf += chunk.toString("utf8");
    if (lineBuf.length > 512 * 1024) {
      lineBuf = "";
      bridgeState.lastError = "入站 NDJSON 单行超限已丢弃";
      return;
    }
    let nlIdx;
    while ((nlIdx = lineBuf.indexOf("\n")) !== -1) {
      const rawLine = lineBuf.slice(0, nlIdx).trim();
      lineBuf = lineBuf.slice(nlIdx + 1);
      if (!rawLine) continue;
      // Serialize inbound event handling to prevent concurrent race conditions
      inboundQueue = inboundQueue
        .then(() => gen === generation && canReceive() && handleNdjsonEventLine(rawLine, onInboundMessage))
        .catch((err) => {
          bridgeState.lastError = String(err?.message || err).slice(0, 140);
        });
    }
  });

  child.stderr.on("data", (chunk) => {
    const s = chunk.toString("utf8").trim();
    if (s && !s.includes("connected")) {
      bridgeState.lastError = s.slice(0, 160);
    }
  });

  child.on("close", () => {
    clearTimeout(stableTimer);
    if (eventChild === child) eventChild = null;
    bridgeState.online = false;
    if (gen === generation) scheduleFeishuReconnect(onInboundMessage);
  });
}

function parseCreateTimeMs(raw) {
  if (raw === undefined || raw === null || raw === "") return NaN;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  // Support 10-digit Unix seconds or 13-digit milliseconds
  return n < 1e11 ? n * 1000 : n;
}

const inFlightMsgIds = new Set();

export async function __handleInboundNdjsonForTest(rawLine, onInboundMessage) {
  return handleNdjsonEventLine(rawLine, onInboundMessage);
}

async function handleNdjsonEventLine(rawLine, onInboundMessage) {
  let ev;
  try {
    ev = JSON.parse(rawLine);
  } catch {
    return;
  }
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) return;

  // Support BOTH real lark-cli flat schema (sender_id/chat_type/create_time/message_id/content)
  // AND legacy/raw Feishu v2.0 nested structure (event.sender / event.message).
  const isNested = Boolean(ev.event || ev.data || ev.message);
  const body = isNested ? (ev.event || ev.data || ev) : ev;
  const msg = isNested ? (body?.message || {}) : body;
  const sender = isNested ? (body?.sender || {}) : null;

  const rawMessageId = isNested
    ? (msg?.message_id || ev?.header?.event_id)
    : (body?.message_id || body?.id || body?.event_id);
  const messageId = typeof rawMessageId === "string" ? rawMessageId.trim() : "";
  if (!messageId) return;

  // P0-7 Strict Fail-Closed Inbound Whitelist (verify BEFORE recording dedup/state)
  const openId = isNested
    ? (typeof sender?.sender_id?.open_id === "string" ? sender.sender_id.open_id : "")
    : (typeof body?.sender_id === "string" ? body.sender_id : "");
  if (!openId || openId !== PERSONAL_USER_OPEN_ID) return;

  if (isNested) {
    if (sender?.sender_type !== "user") return;
  } else if (body?.sender_type !== undefined && body.sender_type !== "user") {
    // Flat lark-cli schema omits sender_type; strict openId === PERSONAL_USER_OPEN_ID governs,
    // and if sender_type IS provided it must still equal "user".
    return;
  }

  const chatType = isNested ? msg?.chat_type : body?.chat_type;
  if (chatType !== "p2p") return;

  const rawCreateTime = isNested ? msg?.create_time : body?.create_time;
  const createdMs = parseCreateTimeMs(rawCreateTime);
  const nowMs = Date.now();
  if (!Number.isFinite(createdMs) || nowMs - createdMs > 5 * 60_000 || createdMs - nowMs > 60_000) {
    return;
  }

  // 1. Ring deduplication + in-flight guard + SQLite unique external_id check
  //    Do NOT add to recentMsgIds until handler succeeds (avoid burning message_id on error).
  if (recentMsgIds.has(messageId) || inFlightMsgIds.has(messageId)) return;
  const dup = zeusDb.prepare("SELECT id FROM messages WHERE external_id = ?").get(messageId);
  if (dup) return;

  inFlightMsgIds.add(messageId);
  try {
    const msgType = String((isNested ? msg?.message_type : body?.message_type) || "text");
    const rawContent = isNested ? msg?.content : body?.content;
    let parsedContent = {};
    if (rawContent !== undefined && rawContent !== null) {
      if (typeof rawContent === "object" && !Array.isArray(rawContent)) {
        parsedContent = rawContent;
      } else if (!isNested && msgType === "text") {
        // Real lark-cli flat output delivers pre-rendered human-readable text; do NOT JSON.parse("123")
        parsedContent = { text: String(rawContent) };
      } else if (typeof rawContent === "string") {
        const trimmed = rawContent.trim();
        if (trimmed.startsWith("{")) {
          try {
            const parsed = JSON.parse(trimmed);
            parsedContent = parsed && typeof parsed === "object" && !Array.isArray(parsed)
              ? parsed
              : { text: rawContent };
          } catch {
            parsedContent = { text: rawContent };
          }
        } else {
          parsedContent = { text: rawContent };
        }
      } else {
        // Preserve numeric/boolean/other non-string content instead of swallowing it
        parsedContent = { text: String(rawContent) };
      }
    }

    let userText = "";
    const attachments = [];

    if (msgType === "text") {
      userText = parsedContent.text !== undefined && parsedContent.text !== null
        ? String(parsedContent.text).trim()
        : "";
    } else if (msgType === "post") {
      const blocks = parsedContent?.content || parsedContent?.zh_cn?.content || [];
      const postTitle = String(parsedContent?.title || parsedContent?.zh_cn?.title || "").trim();
      const imageKeys = [];
      const pushImgKey = (k) => {
        const cleanK = String(k || "").trim();
        if (cleanK && !imageKeys.includes(cleanK) && imageKeys.length < 6) {
          imageKeys.push(cleanK);
        }
      };

      let rawCaption = "";
      if (Array.isArray(blocks) && blocks.length > 0) {
        const flatBlocks = blocks.flat();
        for (const b of flatBlocks) {
          if (b?.tag === "img" && b?.image_key) {
            pushImgKey(b.image_key);
          } else if (typeof b?.text === "string") {
            for (const m of b.text.matchAll(/!\[[^\]]*\]\((img_[a-zA-Z0-9_-]+)\)/g)) {
              pushImgKey(m[1]);
            }
          }
        }
        const textSegs = flatBlocks
          .map((b) => (typeof b?.text === "string" ? b.text.replace(/!\[[^\]]*\]\(img_[a-zA-Z0-9_-]+\)/g, " ").trim() : ""))
          .filter(Boolean);
        rawCaption = [postTitle, ...textSegs].filter(Boolean).join(" ").trim();
      } else if (typeof parsedContent.text === "string") {
        for (const m of parsedContent.text.matchAll(/!\[[^\]]*\]\((img_[a-zA-Z0-9_-]+)\)/g)) {
          pushImgKey(m[1]);
        }
        const stripped = parsedContent.text
          .replace(/!\[[^\]]*\]\(img_[a-zA-Z0-9_-]+\)/g, " ")
          .split(/\r?\n/)
          .map((l) => l.replace(/[ \t]+/g, " ").trim())
          .filter(Boolean)
          .join("\n")
          .trim();
        rawCaption = [postTitle, stripped].filter(Boolean).join("\n").trim();
      }

      for (const ik of imageKeys) {
        const dl = await downloadFeishuInboundResource(messageId, ik, "image");
        if (dl.ok) {
          attachments.push({ type: "image", filename: dl.filename, path: dl.localPath });
        }
      }

      if (rawCaption) {
        userText = rawCaption;
      } else if (attachments.length > 0) {
        userText = `[鸿蒙飞书传入图片: ${attachments[0].filename}] 已落盘至 ${attachments[0].path}。`;
      } else {
        userText = "[飞书富文本诏令]";
      }
    } else if (msgType === "image") {
      let imgKey = String(parsedContent.image_key || "").trim();
      if (!imgKey && typeof parsedContent.text === "string") {
        const m = parsedContent.text.match(/!\[[^\]]*\]\((img_[a-zA-Z0-9_-]+)\)/);
        if (m) imgKey = m[1];
      }
      if (imgKey) {
        const dl = await downloadFeishuInboundResource(messageId, imgKey, "image");
        if (dl.ok) {
          attachments.push({ type: "image", filename: dl.filename, path: dl.localPath });
          userText = `[鸿蒙飞书传入图片: ${dl.filename}] 已落盘至 ${dl.localPath}。`;
        } else {
          userText = `[鸿蒙飞书传入图片下载失败: ${dl.error || imgKey}]`;
        }
      } else {
        userText = String(parsedContent.text || "[收到飞书 image 消息]").trim();
      }
    } else if (msgType === "file" || msgType === "media" || msgType === "audio" || msgType === "video") {
      let fKey = String(parsedContent.file_key || "").trim();
      let fName = String(parsedContent.file_name || "").trim();
      if (!fKey && typeof parsedContent.text === "string") {
        const tagMatch = parsedContent.text.match(/<(?:file|media|video|audio)\b([^>]*)\/?>/i);
        if (tagMatch) {
          const attrs = tagMatch[1];
          const km = attrs.match(/\bkey=["']([^"']+)["']/i);
          const nm = attrs.match(/\bname=["']([^"']*)["']/i);
          if (km) fKey = km[1].trim();
          if (nm && !fName) fName = nm[1].trim();
        }
      }
      if (fKey) {
        const dl = await downloadFeishuInboundResource(messageId, fKey, "file", fName);
        if (dl.ok) {
          attachments.push({ type: "file", filename: dl.filename, path: dl.localPath });
          userText = `[鸿蒙飞书传入文件: ${fName || dl.filename}] 已落盘至 ${dl.localPath}。`;
        } else {
          userText = `[鸿蒙飞书传入文件下载失败: ${dl.error || fName || fKey}]`;
        }
      } else {
        userText = String(parsedContent.text || `[收到飞书 ${msgType} 消息]`).trim();
      }
    } else if (parsedContent.text) {
      userText = String(parsedContent.text).trim();
    } else {
      userText = `[收到飞书 ${msgType} 消息]`;
    }

    if (userText && typeof onInboundMessage === "function") {
      await onInboundMessage({
        externalId: messageId,
        source: "feishu",
        text: userText,
        attachments,
      });
    }

    // Record processed ONLY after onInboundMessage succeeds
    recentMsgIds.add(messageId);
    if (recentMsgIds.size > 300) {
      const first = recentMsgIds.values().next().value;
      recentMsgIds.delete(first);
    }
    bridgeState.lastEventAt = new Date().toISOString();
    bridgeState.receivedCount += 1;
  } finally {
    inFlightMsgIds.delete(messageId);
  }
}

export async function stopFeishuOutboundConsumer({ stopRetries = 2 } = {}) {
  ++generation;
  canReceive = () => false;
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  bridgeState.online = false;
  const child = eventChild;
  if (child) {
    await new Promise((resolve) => {
      const term = setTimeout(() => {
        try { child.kill("SIGTERM"); } catch {}
      }, 800);
      const kill = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch {}
      }, 2500);
      child.once("close", () => {
        clearTimeout(term);
        clearTimeout(kill);
        resolve();
      });
      try {
        child.stdin?.end();
      } catch {
        try { child.kill("SIGTERM"); } catch {}
      }
    });
  }
  // consume is a subscriber. Release only our personal bus, never --all or --force.
  // Explicitly verify runLarkCliRaw().ok (which resolves {ok:false} instead of rejecting).
  if (fs.existsSync(LARK_BIN) && fs.existsSync(LARK_CONFIG_PATH)) {
    const prof = (resolvedProfileFlag && resolvedProfileFlag[1]) || PERSONAL_PROFILE_NAME;
    const maxAttempts = Math.max(1, Number(stopRetries || 0) + 1);
    let lastErr = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const r = await runLarkCliRaw(["--profile", prof, "event", "stop", "--json"], ZEUS_FILES_DIR, 7000);
      if (r.ok) {
        bridgeState.stopError = "";
        return { ok: true, stopped: true };
      }
      const combined = `${r.error || ""} ${r.raw || ""}`;
      if (/not\s*running|no\s+active|already\s+stopped|no\s+bus|not\s+found|pid.*not\s+exist/i.test(combined)) {
        bridgeState.stopError = "";
        return { ok: true, alreadyStopped: true };
      }
      lastErr = String(r.error || r.raw || "lark-cli event stop failed").slice(0, 200);
      if (attempt < maxAttempts) {
        await new Promise((res) => setTimeout(res, 350 * attempt));
      }
    }
    bridgeState.stopError = lastErr;
    bridgeState.lastError = `停止飞书消费者失败: ${lastErr}`.slice(0, 160);
    const err = new Error(`FEISHU_STOP_FAILED: ${lastErr}`);
    err.code = "FEISHU_STOP_FAILED";
    throw err;
  }
  bridgeState.stopError = "";
  return { ok: true, skipped: true };
}
