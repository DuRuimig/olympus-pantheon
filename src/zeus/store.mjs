/**
 * I · ZEUS — Native SQLite Store & AES-256-GCM Encrypted Vault (0 node_modules)
 * Absorbs core mechanisms from qimingjiu/anteros:
 *  1. Transactional Outbox (queued -> in_flight -> confirmed / unknown)
 *  2. Idempotent Task Tool Receipts (SHA-256 canonical args hash)
 *  3. Verbatim Evidence Memory Policy Gate (for III · MUSE handoff)
 *  4. AES-256-GCM encrypted multi-provider API vault (0 plaintext keys on disk or UI)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OLYMPUS_DATA_DIR, OLYMPUS_ROOT, isSandboxPreviewEnabled } from "../config-paths.mjs";

export const PROJECT_ROOT = OLYMPUS_ROOT;
export const ZEUS_DATA_DIR = process.env.ZEUS_DATA_DIR || path.join(OLYMPUS_DATA_DIR, "zeus");
export const ZEUS_FILES_DIR = path.join(ZEUS_DATA_DIR, "files");

export const DEFAULT_WEATHER_COORDS = {
  lat: Number(process.env.ZEUS_WEATHER_LAT || 31.2304),
  lon: Number(process.env.ZEUS_WEATHER_LON || 121.4737),
  city: String(process.env.ZEUS_WEATHER_CITY || "上海").trim() || "上海",
};

fs.mkdirSync(ZEUS_FILES_DIR, { recursive: true });

const VAULT_KEY_PATH = path.join(ZEUS_DATA_DIR, ".vault.key");

function loadOrCreateMasterKey() {
  try {
    if (fs.existsSync(VAULT_KEY_PATH)) {
      const buf = fs.readFileSync(VAULT_KEY_PATH);
      if (buf.length === 32) return buf;
    }
  } catch {
    // regenerate below
  }
  const fresh = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_PATH, fresh, { mode: 0o600 });
  return fresh;
}

const MASTER_KEY = loadOrCreateMasterKey();

export function encryptSecret(plaintext) {
  const clean = String(plaintext || "").trim();
  if (!clean) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MASTER_KEY, iv);
  const enc = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}.${tag.toString("base64")}.${enc.toString("base64")}`;
}

export function decryptSecret(blob) {
  if (!blob || typeof blob !== "string") return "";
  const parts = blob.split(".");
  if (parts.length !== 3) return "";
  try {
    const iv = Buffer.from(parts[0], "base64");
    const tag = Buffer.from(parts[1], "base64");
    const enc = Buffer.from(parts[2], "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", MASTER_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

export function maskSecret(secret) {
  const s = String(secret || "").trim();
  if (!s) return "未装载密钥";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}

const DB_PATH = path.join(ZEUS_DATA_DIR, "zeus.sqlite");
export const zeusDb = new DatabaseSync(DB_PATH);

zeusDb.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 300;
  PRAGMA wal_autocheckpoint = 256;
  PRAGMA journal_size_limit = 1048576;

  CREATE TABLE IF NOT EXISTS zeus_kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS llm_slots (
    slot_id TEXT PRIMARY KEY,
    label_en TEXT NOT NULL,
    label_zh TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key_enc TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL,
    backup_base_url TEXT NOT NULL DEFAULT '',
    backup_api_key_enc TEXT NOT NULL DEFAULT '',
    backup_model_id TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_latency_ms INTEGER,
    last_status TEXT NOT NULL DEFAULT 'awaiting_key',
    last_error TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_id TEXT UNIQUE,
    source TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT '',
    tool_trace_json TEXT NOT NULL DEFAULT '[]',
    attachments_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    error TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'mac',
    target_realm TEXT NOT NULL DEFAULT 'mac',
    status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0,
    step_count INTEGER NOT NULL DEFAULT 0,
    result_summary TEXT NOT NULL DEFAULT '',
    handoff_from TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_tool_receipts (
    receipt_hash TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    args_json TEXT NOT NULL,
    status TEXT NOT NULL,
    output_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS warrants (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'mac',
    title TEXT NOT NULL,
    command_preview TEXT NOT NULL,
    impact_scope TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'shell',
    action_payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT NOT NULL DEFAULT '',
    execution_result TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    decided_at TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS aquila_intel (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dedup_hash TEXT UNIQUE NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    source_channel TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    price_tag TEXT NOT NULL DEFAULT '',
    verified_badge TEXT NOT NULL DEFAULT '验真',
    community_note TEXT NOT NULL DEFAULT '',
    pushed_feishu INTEGER NOT NULL DEFAULT 0,
    archived_muse INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS aquila_sources (
    source_id TEXT PRIMARY KEY,
    label_en TEXT NOT NULL,
    label_zh TEXT NOT NULL,
    feed_url TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_sha256 TEXT NOT NULL DEFAULT '',
    raw_scanned INTEGER NOT NULL DEFAULT 0,
    zero_token_blocked INTEGER NOT NULL DEFAULT 0,
    matched_hits INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    due_at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'mac',
    fired INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chronicles (
    date_key TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    prose TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS pantheon_slips (
    deity_id TEXT PRIMARY KEY,
    deity_label TEXT NOT NULL,
    slip_text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'nominal',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS web_watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    url TEXT NOT NULL UNIQUE,
    interval_min INTEGER NOT NULL DEFAULT 180,
    last_hash TEXT NOT NULL DEFAULT '',
    last_excerpt TEXT NOT NULL DEFAULT '',
    last_checked_at TEXT NOT NULL DEFAULT '',
    last_changed_at TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS toolbox_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    file_path TEXT NOT NULL DEFAULT '',
    tags_json TEXT NOT NULL DEFAULT '[]',
    note TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'mac',
    archived_muse INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_toolbox_created_at ON toolbox_items(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_toolbox_kind ON toolbox_items(kind);
`);

// Additive schema migrations for existing SQLite databases (zero data loss)
{
  const outboxCols = new Set(zeusDb.prepare("PRAGMA table_info(outbox)").all().map((c) => c.name));
  if (!outboxCols.has("idempotency_key")) {
    zeusDb.exec("ALTER TABLE outbox ADD COLUMN idempotency_key TEXT NOT NULL DEFAULT ''");
  }
  if (!outboxCols.has("expires_at")) {
    zeusDb.exec("ALTER TABLE outbox ADD COLUMN expires_at TEXT NOT NULL DEFAULT ''");
  }
  if (!outboxCols.has("meta_json")) {
    zeusDb.exec("ALTER TABLE outbox ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'");
  }
  zeusDb.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_idempotency_key
    ON outbox(idempotency_key)
    WHERE idempotency_key IS NOT NULL AND idempotency_key <> ''
  `);

  const taskCols = new Set(zeusDb.prepare("PRAGMA table_info(tasks)").all().map((c) => c.name));
  if (!taskCols.has("checkpoint_json")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN checkpoint_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!taskCols.has("artifacts_json")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN artifacts_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!taskCols.has("cancel_requested")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN cancel_requested INTEGER NOT NULL DEFAULT 0");
  }
  if (!taskCols.has("pause_requested")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN pause_requested INTEGER NOT NULL DEFAULT 0");
  }
  if (!taskCols.has("notify_feishu")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN notify_feishu INTEGER NOT NULL DEFAULT 1");
  }
  if (!taskCols.has("error_text")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN error_text TEXT NOT NULL DEFAULT ''");
  }
  if (!taskCols.has("is_background")) {
    zeusDb.exec("ALTER TABLE tasks ADD COLUMN is_background INTEGER NOT NULL DEFAULT 0");
  }

  const remCols = new Set(zeusDb.prepare("PRAGMA table_info(reminders)").all().map((c) => c.name));
  if (!remCols.has("recurrence")) {
    zeusDb.exec("ALTER TABLE reminders ADD COLUMN recurrence TEXT NOT NULL DEFAULT 'once'");
  }
  if (!remCols.has("status")) {
    zeusDb.exec("ALTER TABLE reminders ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
  }
  if (!remCols.has("snooze_until")) {
    zeusDb.exec("ALTER TABLE reminders ADD COLUMN snooze_until TEXT NOT NULL DEFAULT ''");
  }
  if (!remCols.has("last_fired_at")) {
    zeusDb.exec("ALTER TABLE reminders ADD COLUMN last_fired_at TEXT NOT NULL DEFAULT ''");
  }
  if (!remCols.has("fire_count")) {
    zeusDb.exec("ALTER TABLE reminders ADD COLUMN fire_count INTEGER NOT NULL DEFAULT 0");
  }
  // Migrate legacy fired=1 one-off reminders to status='done'
  zeusDb.exec(`
    UPDATE reminders
    SET status = 'done'
    WHERE fired = 1 AND status = 'active' AND (recurrence IS NULL OR recurrence = '' OR recurrence = 'once')
  `);
}

/**
 * Startup crash-recovery gate for Wave 2 background tasks (`is_background = 1`):
 * Safely transitions interrupted `running` background tasks to `paused` (never blindly replays or silently drops).
 * Strictly ignores foreground chat tasks (`is_background = 0`) and `pending_review` LA outpost handoffs.
 */
export function recoverInterruptedRunningTasksOnBoot() {
  const now = new Date().toISOString();
  const info = zeusDb.prepare(`
    UPDATE tasks
    SET status = 'paused',
        pause_requested = 0,
        error_text = '进程重启已自动挂起，回复「继续 ' || id || '」可从检查点恢复',
        updated_at = ?
    WHERE status = 'running'
      AND is_background = 1
      AND (handoff_from IS NULL OR handoff_from <> 'outpost')
  `).run(now);
  return Number(info?.changes || 0);
}

// Crash-safety: mark interrupted in_flight outbox rows & executing warrants as 'unknown' so side-effects are NEVER blindly replayed
// Note: 'queued' outbox rows remain 'queued' across restarts so unsent alerts recover cleanly once lease resumes.
zeusDb.exec(`UPDATE outbox SET status = 'unknown', updated_at = datetime('now') WHERE status = 'in_flight'`);
zeusDb.exec(`UPDATE warrants SET status = 'unknown', execution_result = '进程异常中断，已标为 unknown 防重放' WHERE status = 'executing'`);
recoverInterruptedRunningTasksOnBoot();

export function runInZeusTx(fn) {
  zeusDb.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    zeusDb.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      zeusDb.exec("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }
}

const kvGetStmt = zeusDb.prepare("SELECT value FROM zeus_kv WHERE key = ?");
const kvSetStmt = zeusDb.prepare(
  "INSERT INTO zeus_kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
);

export function getZeusKv(key, fallback) {
  try {
    const row = kvGetStmt.get(key);
    return row ? JSON.parse(row.value) : fallback;
  } catch {
    return fallback;
  }
}

export function setZeusKv(key, val) {
  kvSetStmt.run(key, JSON.stringify(val), new Date().toISOString());
  return val;
}

export function canonicalizeJsonString(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJsonString(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJsonString(value[k])}`).join(",")}}`;
}

export function canonicalReceiptHash(taskId, toolName, argsObj) {
  const stable = canonicalizeJsonString(argsObj && typeof argsObj === "object" ? argsObj : {});
  return crypto.createHash("sha256").update(`${taskId}:${toolName}:${stable}`).digest("hex");
}

/**
 * Code-level verbatim evidence gate (adapted from anteros src/memory/policy.ts)
 * Ensures LLM memory candidates contain an exact substring from user prose before saving to III · MUSE.
 */
export function validateMemoryCandidate(rawUserProse, candidateFact, evidenceQuote) {
  const raw = String(rawUserProse || "").trim();
  const fact = String(candidateFact || "").trim();
  const ev = String(evidenceQuote || "").trim();
  if (!raw || !fact || !ev || ev.length < 4) return { ok: false, reason: "evidence_too_short" };
  if (!raw.includes(ev)) return { ok: false, reason: "verbatim_mismatch" };
  return { ok: true };
}

function seedDefaultsIfEmpty() {
  const now = new Date().toISOString();

  // 1. Default Settings
  if (getZeusKv("chronos_config", null) === null) {
    setZeusKv("chronos_config", {
      dndStart: "01:00",
      dndEnd: "08:30",
      chords: {
        highPriorityIntel: true, // 高优猎物即奏
        weatherAlert: true,      // 风雨骤寒预警
        dueReminders: true,      // 交办吉时提点
        computeSignals: true,    // 算力实验回音
        dawnBriefing: true,      // 破晓晨光简报
      },
      dawnHour: "08:40",
      aiDailyBriefing: {
        enabled: true,
        hour: "08:00",
        model: "gemini-4-carbon",
        bypassDnd: true,
      },
      weatherCoords: DEFAULT_WEATHER_COORDS,
      nightWatchLock: false,
    });
  }

  if (getZeusKv("budget_config", null) === null) {
    setZeusKv("budget_config", {
      monthlyLimitUsd: 50.0,
      spentMonthUsd: 0.0,
      spentTodayUsd: 0.0,
      dailyScoutCapUsd: 1.5,
      monthKey: now.slice(0, 7),
      dayKey: now.slice(0, 10),
    });
  }

  if (getZeusKv("outpost_config", null) === null) {
    setZeusKv("outpost_config", {
      enabled: false,
      endpointUrl: "",
      sharedTokenEnc: "",
      mode: "mac_primary_outpost_sentinel",
      lastSyncAt: null,
      lastLatencyMs: null,
      statusText: "Mac 本殿独立执政中（填 VPS 即刻激活合盖永昼接管）",
    });
  }

  if (getZeusKv("aquila_covenants", null) === null) {
    setZeusKv("aquila_covenants", {
      keywords: [
        { category: "算力与专线", terms: ["拼车", "发车", "VPS", "2C4G", "双ISP", "家宽", "原生IP", "CN2 GIA", "9929", "OVH", "特价", "补货", "测评", "低价", "充值", "羊毛", "优惠", "Ultra", "Claude", "Gemini", "ChatGPT"] },
        { category: "三维重建与智能体", terms: ["3DGS", "Gaussian Splatting", "NeRF", "SLAM", "Reconstruction", "MCP", "Agent"] },
      ],
      dailyBudgetUsd: 1.5,
      autoPushFeishu: true,
      autoPushMacBanner: true,
    });
  }

  // 2. Three Model Slots (Sovereign / Aquila / Sapper)
  const slotCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM llm_slots").get().c;
  if (slotCount === 0) {
    const insSlot = zeusDb.prepare(`
      INSERT INTO llm_slots (
        slot_id, label_en, label_zh, provider_name, base_url, api_key_enc, model_id,
        backup_base_url, backup_api_key_enc, backup_model_id, enabled, last_latency_ms, last_status, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insSlot.run(
      "sovereign",
      "I · Sovereign",
      "主力统帅",
      "DeepSeek / Gemini / OpenAI 兼容",
      "https://api.deepseek.com/v1",
      "",
      "deepseek-chat",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "",
      "gemini-2.5-pro",
      1,
      null,
      "awaiting_key",
      now
    );
    insSlot.run(
      "aquila",
      "II · Aquila",
      "巡狩轻骑",
      "超轻省流初筛 (max_tokens:192)",
      "https://api.deepseek.com/v1",
      "",
      "deepseek-chat",
      "https://generativelanguage.googleapis.com/v1beta/openai",
      "",
      "gemini-2.5-flash",
      1,
      null,
      "awaiting_key",
      now
    );
    const codexExists = fs.existsSync("/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex");
    insSlot.run(
      "sapper",
      "III · Sapper",
      "本地工兵",
      "Local Codex CLI · 按需瞬启 0MB",
      "local://codex-cli",
      "",
      "gpt-6.2-astra",
      "",
      "",
      "",
      codexExists ? 1 : 0,
      0,
      codexExists ? "standby_0mb" : "not_found",
      now
    );
  }

const OLD_DEFAULT_ARXIV_FEED_URL =
  "http://export.arxiv.org/api/query?search_query=cat:cs.CV+AND+(Gaussian+OR+Reconstruction)&sortBy=submittedDate&max_results=8";
const NEW_DEFAULT_ARXIV_FEED_URL =
  "https://export.arxiv.org/api/query?search_query=cat:cs.CV+AND+(Gaussian+OR+Reconstruction)&sortBy=submittedDate&max_results=8";
const DEFAULT_HN_FRONTPAGE_URL = "https://hnrss.org/frontpage?count=20";
const DEFAULT_GEMINI_RADAR_URL = "gemini-search://outpost/deals?model=gemini-4-hydrogen";

  // 3. Five Aquila Radar Channels (NodeSeek + Linux.do + LA Gemini-4-Hydrogen Web Radar + Hacker News Frontpage)
  const srcCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM aquila_sources").get().c;
  if (srcCount === 0) {
    const insSrc = zeusDb.prepare(`
      INSERT INTO aquila_sources (source_id, label_en, label_zh, feed_url, enabled, raw_scanned, zero_token_blocked, matched_hits)
      VALUES (?, ?, ?, ?, ?, 0, 0, 0)
    `);
    insSrc.run("telegram", "Telegram", "频道实时流", "https://t.me/s/vps_signals", 1);
    insSrc.run("x_stream", "Web Radar", "全网促销搜", DEFAULT_GEMINI_RADAR_URL, 1);
    insSrc.run("linux_do", "Linux.do", "社区风评", "https://linux.do/latest.rss", 1);
    insSrc.run("nodeseek", "NodeSeek", "VPS与拼车", "https://rss.nodeseek.com/", 1);
    insSrc.run("web_sha256", "Hacker News", "极客精选", DEFAULT_HN_FRONTPAGE_URL, 1);
    setZeusKv("aquila_sources_nodeseek_v1", true);
    setZeusKv("aquila_sources_strict_v2", true);
    setZeusKv("aquila_sources_hn_x_v3", true);
    setZeusKv("aquila_sources_gemini_radar_v4", true);
  } else {
    // Migrate legacy default HTTP ArXiv feed to HTTPS without touching user-customized URLs
    zeusDb.prepare("UPDATE aquila_sources SET feed_url = ? WHERE source_id = 'web_sha256' AND feed_url = ?")
      .run(NEW_DEFAULT_ARXIV_FEED_URL, OLD_DEFAULT_ARXIV_FEED_URL);

    // One-time user-requested source migration: Idcflare -> NodeSeek
    if (!getZeusKv("aquila_sources_nodeseek_v1", false)) {
      const hasNodeseek = zeusDb.prepare("SELECT source_id FROM aquila_sources WHERE source_id = 'nodeseek'").get();
      if (!hasNodeseek) {
        const legacyIdc = zeusDb.prepare(
          "SELECT source_id FROM aquila_sources WHERE source_id = 'idcflare' AND feed_url = 'https://idcflare.com/latest.rss'"
        ).get();
        if (legacyIdc) {
          zeusDb.prepare(`
            UPDATE aquila_sources
            SET source_id = 'nodeseek', label_en = 'NodeSeek', label_zh = 'VPS与拼车',
                feed_url = 'https://rss.nodeseek.com/', enabled = 1, last_sha256 = '', last_checked_at = ''
            WHERE source_id = 'idcflare'
          `).run();
        }
      }
      setZeusKv("aquila_sources_nodeseek_v1", true);
    }

    // One-time strict judge profile + Hacker News Frontpage + LA Gemini-4-Hydrogen Web Radar migration
    if (!getZeusKv("aquila_sources_gemini_radar_v4", false)) {
      zeusDb.prepare("UPDATE aquila_sources SET enabled = 1 WHERE source_id IN ('nodeseek', 'linux_do')").run();
      zeusDb.prepare(`
        UPDATE aquila_sources
        SET label_en = 'Hacker News', label_zh = '极客精选', feed_url = ?, enabled = 1, last_sha256 = ''
        WHERE source_id = 'web_sha256' AND (feed_url = ? OR feed_url = ?)
      `).run(DEFAULT_HN_FRONTPAGE_URL, NEW_DEFAULT_ARXIV_FEED_URL, OLD_DEFAULT_ARXIV_FEED_URL);
      zeusDb.prepare(`
        UPDATE aquila_sources
        SET label_en = 'Web Radar', label_zh = '全网促销搜', feed_url = ?, enabled = 1, last_sha256 = ''
        WHERE source_id = 'x_stream' AND (feed_url LIKE 'https://hnrss.org/%' OR feed_url LIKE 'agent-reach://%')
      `).run(DEFAULT_GEMINI_RADAR_URL);
      const cov = getZeusKv("aquila_covenants", null);
      if (cov && Array.isArray(cov.keywords) && cov.keywords[0] && Array.isArray(cov.keywords[0].terms)) {
        for (const t of ["拼车", "发车", "VPS", "原生IP", "特价", "测评", "低价", "充值", "羊毛", "优惠", "Gemini", "ChatGPT"]) {
          if (!cov.keywords[0].terms.includes(t)) cov.keywords[0].terms.push(t);
        }
        setZeusKv("aquila_covenants", cov);
      }
      setZeusKv("aquila_sources_strict_v2", true);
      setZeusKv("aquila_sources_hn_x_v3", true);
      setZeusKv("aquila_sources_gemini_radar_v4", true);
    }
  }

  // 4. Pantheon Slips
  const slipCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM pantheon_slips").get().c;
  if (slipCount === 0) {
    const insSlip = zeusDb.prepare(`
      INSERT INTO pantheon_slips (deity_id, deity_label, slip_text, status, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    insSlip.run("hermes", "II · Hermes", "太平洋主航道与跨界路由护航稳固", "nominal", now);
    insSlip.run("muse", "III · Muse", "四舱记忆典藏在线，私密心绪已锁闭", "nominal", now);
    insSlip.run("hestia", "IV · Hestia", "双进程炉火恒温，内存稳守红线之内", "nominal", now);
    insSlip.run("colab", "V · Colab", "云端算力探针已启，静候长训回音", "nominal", now);
  }

  // 5. Initial Welcome Message & Chronicle
  const msgCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM messages").get().c;
  if (msgCount === 0) {
    zeusDb.prepare(`
      INSERT INTO messages (external_id, source, role, content, tool_trace_json, created_at)
      VALUES (?, 'system', 'assistant', ?, ?, ?)
    `).run(
      "boot-welcome-1",
      "宙斯雷霆内殿已启。本人私聊飞书隔离锁、金鹰五路零感巡狩与 Mac 系统右上角原生通知信使皆已就位。待于「IV · Aegis」星龛填入 API 密钥，即可开启全功率双栖统御；未填密钥前亦可直接下达快捷控机、截屏传飞书与全网巡狩手谕。",
      JSON.stringify([
        { tool: "Herald.init", summary: "Mac 右上角原生通知信使就绪（0 MB 常驻）", ms: 14 },
        { tool: "Feishu.guard", summary: "个人飞书长连通道已锁 · 仅限本人单聊私信", ms: 4 },
      ]),
      now
    );
  }

  const chCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM chronicles").get().c;
  if (chCount === 0) {
    const today = now.slice(0, 10);
    zeusDb.prepare(`
      INSERT INTO chronicles (date_key, title, prose, created_at)
      VALUES (?, ?, ?, ?)
    `).run(
      today,
      "守望编年 · 初启雷霆内殿",
      "万神圆厅首门既开，金鹰初展双翼于子午星弧之上。昼夜双境同频，赫尔墨斯守航道于西海，缪斯敛旧卷于石龛，唯此间留白素笺静候统帅落墨。无事不扰清梦，有警必彻九霄。",
      now
    );
  }

  // 6. Demo Sandbox Fixtures (seeded ONLY when OLYMPUS_SANDBOX_PREVIEW=1 and NOT in unit-test mode)
  if (isSandboxPreviewEnabled() && process.env.OLYMPUS_BUS_ISOLATED_TEST !== "1") {
    const taskCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM tasks").get().c;
    if (taskCount === 0) {
      const insTask = zeusDb.prepare(`
        INSERT INTO tasks (
          id, title, prompt, source, target_realm, status, progress, step_count, result_summary, handoff_from, is_background, created_at, updated_at
        ) VALUES (?, ?, ?, 'mac', 'mac', ?, ?, ?, ?, '', 1, ?, ?)
      `);
      insTask.run(
        "T-DEMO01",
        "HESTIA 双进程物理内存与 0-WebKit 审计巡检",
        "检查 OlympusDaemon 与 OlympusBus 内存预算（< 55 MB）及 SQLite WAL Checkpoint 状态",
        "completed",
        100,
        3,
        "审计通过：OlympusDaemon 纯 Cocoa 0 WebKit 链接，V8 老生代堆硬上限 48 MB，3 套 WAL 数据库健康在线。",
        now,
        now
      );
      insTask.run(
        "T-DEMO02",
        "Aegis L3 高危敕书双端原子裁决演练",
        "演示拦截高危系统指令并挂起等待统帅在神盾面板准奏或驳回（0 真实宿主机副作用）",
        "awaiting_warrant",
        60,
        2,
        "已触发 Aegis L3 神盾拦截，生成演练敕书 W-DEMO01 等待裁决。",
        now,
        now
      );
    }

    const warrantCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM warrants").get().c;
    if (warrantCount === 0) {
      zeusDb.prepare(`
        INSERT INTO warrants (
          id, task_id, source, title, command_preview, impact_scope, action_type, action_payload_json, status, created_at
        ) VALUES (?, ?, 'mac', ?, ?, ?, 'synthetic_demo', ?, 'pending', ?)
      `).run(
        "W-DEMO01",
        "T-DEMO02",
        "Aegis L3 演练敕书 · 清理历史构建缓存目录",
        "[Sandbox Rehearsal] rm -rf ./build/stale-cache-preview (0 真实执行 · 纯状态机原子准奏演练)",
        "演示单条 SQL UPDATE ... WHERE status = 'pending' 双端防重放裁决状态机",
        JSON.stringify({
          demoResult: "演练准奏执毕：Aegis L3 原子状态机已将 W-DEMO01 由 pending -> executing -> approved 单次结案（0 宿主机文件改动）。",
        }),
        now
      );
    }

    const remCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM reminders").get().c;
    if (remCount === 0) {
      const dueTomorrow = new Date(Date.now() + 18 * 3600_000).toISOString();
      zeusDb.prepare(`
        INSERT INTO reminders (text, due_at, source, fired, created_at)
        VALUES (?, ?, 'mac', 0, ?)
      `).run("复核 WebGL2 保角帕尼尼投影在 16:9 与超宽屏视口下的天眼边界不变量", dueTomorrow, now);
    }
  }
}

seedDefaultsIfEmpty();

export function closeZeusStore() {
  try {
    zeusDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    zeusDb.close();
  } catch {
    // ignore
  }
}
