/**
 * I · ZEUS · Wave 2 — Cross-Client Resource Toolbox (`src/zeus/toolbox.mjs`)
 * - Unified bookmarking & collection vault across Mac Throne & HarmonyOS 7 Feishu
 * - Supports `url` (validated via `validatePublicWebUrl`), `file` / `image` (validated via `resolveSafeReadablePath`
 *   with automatic 15-min recent attachment association), and `note`
 * - Idempotent deduplication by normalized `url` or canonical `file_path` (merges tags & updates note)
 * - Direct Feishu outbox dispatch & 17-column MUSE `work_research` archival (`privacy_lock = 0`)
 * - Strictly bounded queries (max 30 items) for `bus.mjs` 48 MB V8 heap safety
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveMuseHubRoot } from "../config-paths.mjs";
import { findRecentAttachment, resolveSafeReadablePath } from "./doc-studio.mjs";
import {
  sendFeishuFileMessage,
  sendFeishuImageMessage,
  sendFeishuTextMessage,
} from "./feishu-bridge.mjs";
import { PROJECT_ROOT, ZEUS_FILES_DIR, zeusDb } from "./store.mjs";
import { validatePublicWebUrl } from "./web-watcher.mjs";

const ALLOWED_KINDS = new Set(["url", "file", "image", "note"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".heic", ".svg"]);
const FILE_EXT_HINT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|csv|tsv|json|ya?ml|md|txt|py|m?js|ts|swift|sh|zip|png|jpe?g|webp|gif|bmp|heic)$/i;
const MAX_TOOLBOX_LIST_LIMIT = 30;
const MAX_NOTE_CHARS = 4000;
const MAX_TITLE_CHARS = 180;
const MAX_TAGS_PER_ITEM = 16;

function resolveMuseDbPath() {
  if (process.env.ZEUS_MUSE_DB_PATH) return process.env.ZEUS_MUSE_DB_PATH;
  return path.join(resolveMuseHubRoot(), "data", "memory_hub.sqlite");
}

export function normalizeTags(tagsInput) {
  const rawList = Array.isArray(tagsInput)
    ? tagsInput
    : (typeof tagsInput === "string" ? tagsInput.split(/[\s,，;；]+/) : []);
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const clean = String(item || "")
      .trim()
      .replace(/^#+/, "")
      .replace(/[#\s]+/g, "")
      .slice(0, 32);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_TAGS_PER_ITEM) break;
  }
  return out;
}

export function extractHashtagsFromText(rawText) {
  const str = String(rawText || "");
  const tags = [];
  const stripped = str.replace(/(?:^|\s)#([^\s#,，;；]{1,32})/g, (full, tagBody) => {
    tags.push(tagBody);
    return full.startsWith(" ") ? " " : "";
  });
  return {
    tags: normalizeTags(tags),
    cleanText: stripped.replace(/\s+/g, " ").trim(),
  };
}

function parseRow(row) {
  if (!row) return null;
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags_json || "[]");
    if (Array.isArray(parsed)) tags = parsed;
  } catch {
    tags = [];
  }
  return {
    id: Number(row.id),
    kind: row.kind,
    title: row.title,
    url: row.url || "",
    file_path: row.file_path || "",
    filePath: row.file_path || "",
    tags_json: row.tags_json || "[]",
    tags,
    note: row.note || "",
    source: row.source || "mac",
    archived_muse: Number(row.archived_muse || 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function inferDefaultUrlTitle(urlStr) {
  try {
    const u = new URL(urlStr);
    const tail = decodeURIComponent(u.pathname || "").replace(/\/+$/, "");
    const seg = tail.split("/").filter(Boolean).pop();
    return seg ? `${u.hostname} · ${seg}` : u.hostname;
  } catch {
    return String(urlStr || "").slice(0, 80);
  }
}

function isImagePath(p) {
  return IMAGE_EXTS.has(path.extname(String(p || "")).toLowerCase());
}

function escapeSqlLike(str) {
  return String(str || "").replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function expandHomeTilde(p) {
  const s = String(p || "").trim();
  if (s.startsWith("~/")) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

/**
 * Save or idempotently update an item in `toolbox_items`.
 */
export async function saveToolboxItem({
  kind = "",
  title = "",
  url = "",
  filePath = "",
  tags = [],
  note = "",
  source = "mac",
  nowMs = Date.now(),
} = {}) {
  let resolvedKind = String(kind || "").trim().toLowerCase();
  let rawUrl = String(url || "").trim();
  let rawFilePath = expandHomeTilde(filePath);
  let rawTitle = String(title || "").trim();
  let rawNote = String(note || "").trim();

  // Extract inline #tags from note/title if caller passed raw text
  const noteTagExtract = extractHashtagsFromText(rawNote);
  const mergedTags = normalizeTags([...(Array.isArray(tags) ? tags : normalizeTags(tags)), ...noteTagExtract.tags]);
  if (noteTagExtract.tags.length > 0 && !rawUrl && !rawFilePath && rawNote === note) {
    rawNote = noteTagExtract.cleanText;
  }

  // Auto-detect inline URL if kind/url not explicitly separated
  if (!rawUrl) {
    const urlInNote = rawNote.match(/https?:\/\/[^\s<>)"']+/i);
    const urlInTitle = !urlInNote ? rawTitle.match(/https?:\/\/[^\s<>)"']+/i) : null;
    const matchedUrl = urlInNote?.[0] || urlInTitle?.[0] || "";
    if (matchedUrl && (!resolvedKind || resolvedKind === "url")) {
      rawUrl = matchedUrl;
      rawNote = rawNote.replace(matchedUrl, "").trim();
      if (rawTitle === matchedUrl) rawTitle = "";
    }
  }

  // Auto-infer kind when omitted
  if (!resolvedKind) {
    if (rawUrl) {
      resolvedKind = "url";
    } else if (rawFilePath) {
      resolvedKind = isImagePath(rawFilePath) ? "image" : "file";
    } else if (!rawTitle && !rawNote) {
      // Bare "收藏" or "收藏 #论文 #3DGS": auto-associate recent 15-min attachment
      const recent = findRecentAttachment({ withinMinutes: 15, nowMs });
      if (!recent || !recent.path) {
        return {
          ok: false,
          error: "最近 15 分钟内未找到可收藏的传入文件或图片，请附带链接、文件名或笔记内容",
        };
      }
      rawFilePath = recent.path;
      resolvedKind = recent.type === "image" || isImagePath(recent.path) ? "image" : "file";
      if (!rawTitle) {
        rawTitle = recent.filename || path.basename(recent.path);
      }
    } else {
      resolvedKind = "note";
    }
  }

  if (!ALLOWED_KINDS.has(resolvedKind)) {
    return { ok: false, error: `不支持的收藏类型 ${resolvedKind}（仅限 url / file / image / note）` };
  }

  const nowIso = new Date(nowMs).toISOString();
  const cleanSource = String(source || "mac").trim().slice(0, 32) || "mac";
  let canonicalUrl = "";
  let canonicalFilePath = "";

  if (resolvedKind === "url") {
    if (!rawUrl) {
      return { ok: false, error: "收藏链接不能为空" };
    }
    let urlCheck;
    try {
      urlCheck = await validatePublicWebUrl(rawUrl);
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
    canonicalUrl = typeof urlCheck === "string" ? urlCheck : String(urlCheck?.normalizedUrl || rawUrl);

    const finalTitle = (rawTitle || rawNote || inferDefaultUrlTitle(canonicalUrl)).slice(0, MAX_TITLE_CHARS);
    const finalNote = (rawTitle && rawNote ? rawNote : (rawTitle ? "" : rawNote)).slice(0, MAX_NOTE_CHARS);

    const existing = zeusDb.prepare("SELECT * FROM toolbox_items WHERE url = ? AND url <> '' LIMIT 1").get(canonicalUrl);
    if (existing) {
      const prevParsed = parseRow(existing);
      const unionTags = normalizeTags([...(prevParsed?.tags || []), ...mergedTags]);
      const nextTitle = rawTitle ? rawTitle.slice(0, MAX_TITLE_CHARS) : existing.title;
      const nextNote = finalNote ? finalNote : existing.note;
      zeusDb.prepare(`
        UPDATE toolbox_items
        SET title = ?, tags_json = ?, note = ?, source = ?, updated_at = ?
        WHERE id = ?
      `).run(nextTitle, JSON.stringify(unionTags), nextNote, cleanSource, nowIso, existing.id);
      const updated = parseRow(zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(existing.id));
      return { ok: true, deduplicated: true, item: updated };
    }

    const ins = zeusDb.prepare(`
      INSERT INTO toolbox_items (kind, title, url, file_path, tags_json, note, source, archived_muse, created_at, updated_at)
      VALUES ('url', ?, ?, '', ?, ?, ?, 0, ?, ?)
    `).run(finalTitle, canonicalUrl, JSON.stringify(mergedTags), finalNote, cleanSource, nowIso, nowIso);
    const created = parseRow(zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(ins.lastInsertRowid));
    return { ok: true, deduplicated: false, item: created };
  }

  if (resolvedKind === "file" || resolvedKind === "image") {
    rawFilePath = expandHomeTilde(rawFilePath);
    if (!rawFilePath) {
      const recent = findRecentAttachment({
        type: resolvedKind === "image" ? "image" : "",
        withinMinutes: 15,
        nowMs,
      });
      if (!recent || !recent.path) {
        return { ok: false, error: "未提供文件路径，且最近 15 分钟内无最近附件可关联" };
      }
      rawFilePath = recent.path;
      if (!rawTitle && recent.filename) rawTitle = recent.filename;
    } else if (!path.isAbsolute(rawFilePath) && !rawFilePath.includes("..")) {
      const directInFiles = path.join(ZEUS_FILES_DIR, path.basename(rawFilePath));
      const directInProj = path.resolve(PROJECT_ROOT, rawFilePath);
      if (!fs.existsSync(directInFiles) && !fs.existsSync(directInProj)) {
        const recent = findRecentAttachment({ filename: rawFilePath, withinMinutes: 15, nowMs });
        if (recent?.path) rawFilePath = recent.path;
      }
    }

    let safeInfo;
    try {
      safeInfo = resolveSafeReadablePath(rawFilePath);
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
    canonicalFilePath = safeInfo.absPath;
    if (isImagePath(canonicalFilePath) && resolvedKind === "file" && !kind) {
      resolvedKind = "image";
    }

    const finalTitle = (rawTitle || safeInfo.fileName).slice(0, MAX_TITLE_CHARS);
    const finalNote = rawNote.slice(0, MAX_NOTE_CHARS);

    const existing = zeusDb
      .prepare("SELECT * FROM toolbox_items WHERE file_path = ? AND file_path <> '' LIMIT 1")
      .get(canonicalFilePath);
    if (existing) {
      const prevParsed = parseRow(existing);
      const unionTags = normalizeTags([...(prevParsed?.tags || []), ...mergedTags]);
      const nextTitle = rawTitle ? rawTitle.slice(0, MAX_TITLE_CHARS) : existing.title;
      const nextNote = finalNote ? finalNote : existing.note;
      zeusDb.prepare(`
        UPDATE toolbox_items
        SET kind = ?, title = ?, tags_json = ?, note = ?, source = ?, updated_at = ?
        WHERE id = ?
      `).run(resolvedKind, nextTitle, JSON.stringify(unionTags), nextNote, cleanSource, nowIso, existing.id);
      const updated = parseRow(zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(existing.id));
      return { ok: true, deduplicated: true, item: updated };
    }

    const ins = zeusDb.prepare(`
      INSERT INTO toolbox_items (kind, title, url, file_path, tags_json, note, source, archived_muse, created_at, updated_at)
      VALUES (?, ?, '', ?, ?, ?, ?, 0, ?, ?)
    `).run(
      resolvedKind,
      finalTitle,
      canonicalFilePath,
      JSON.stringify(mergedTags),
      finalNote,
      cleanSource,
      nowIso,
      nowIso
    );
    const created = parseRow(zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(ins.lastInsertRowid));
    return { ok: true, deduplicated: false, item: created };
  }

  // kind === 'note'
  const bodyNote = (rawNote || rawTitle).slice(0, MAX_NOTE_CHARS);
  if (!bodyNote) {
    return { ok: false, error: "收藏笔记内容不能为空" };
  }
  const firstLine = bodyNote.split(/\r?\n/)[0].trim();
  const finalTitle = (rawTitle || firstLine || "随手笔记").slice(0, MAX_TITLE_CHARS);
  const ins = zeusDb.prepare(`
    INSERT INTO toolbox_items (kind, title, url, file_path, tags_json, note, source, archived_muse, created_at, updated_at)
    VALUES ('note', ?, '', '', ?, ?, ?, 0, ?, ?)
  `).run(finalTitle, JSON.stringify(mergedTags), bodyNote, cleanSource, nowIso, nowIso);
  const created = parseRow(zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(ins.lastInsertRowid));
  return { ok: true, deduplicated: false, item: created };
}

/**
 * Parse a Stage 1 `收藏 ...` command payload into `saveToolboxItem` arguments.
 */
export async function saveToolboxFromCommandText(rawArgText, { source = "mac", nowMs = Date.now() } = {}) {
  const trimmed = String(rawArgText || "").trim();
  const { tags, cleanText } = extractHashtagsFromText(trimmed);

  if (!cleanText) {
    return saveToolboxItem({ tags, source, nowMs });
  }

  const urlMatch = cleanText.match(/https?:\/\/[^\s<>)"']+/i);
  if (urlMatch) {
    const url = urlMatch[0];
    const rest = cleanText.replace(url, "").trim();
    return saveToolboxItem({
      kind: "url",
      url,
      title: rest.slice(0, 120),
      note: rest,
      tags,
      source,
      nowMs,
    });
  }

  // Check if single token looks like a file path (including suspicious traversal/sensitive paths so security gate rejects explicitly)
  const looksLikeSinglePath =
    !/\s/.test(cleanText) &&
    (cleanText.startsWith("/") ||
      cleanText.startsWith("~/") ||
      cleanText.includes("../") ||
      cleanText.startsWith(".") ||
      FILE_EXT_HINT_RE.test(cleanText));
  if (looksLikeSinglePath) {
    const expanded = cleanText.startsWith("~/")
      ? path.join(process.env.HOME || "", cleanText.slice(2))
      : cleanText;
    return saveToolboxItem({
      kind: isImagePath(expanded) ? "image" : "file",
      filePath: expanded,
      tags,
      source,
      nowMs,
    });
  }

  return saveToolboxItem({
    kind: "note",
    title: cleanText.split(/\r?\n/)[0].slice(0, 72),
    note: cleanText,
    tags,
    source,
    nowMs,
  });
}

export function listToolboxItems({ limit = MAX_TOOLBOX_LIST_LIMIT } = {}) {
  const safeLimit = Math.max(1, Math.min(MAX_TOOLBOX_LIST_LIMIT, Number(limit) || 20));
  const rows = zeusDb
    .prepare("SELECT * FROM toolbox_items ORDER BY updated_at DESC, id DESC LIMIT ?")
    .all(safeLimit);
  return rows.map(parseRow);
}

/**
 * Search `toolbox_items` by `#tag`, `kind`, and keyword query (bounded <= 30 items).
 */
export function searchToolboxItems({ query = "", tag = "", kind = "", limit = 20 } = {}) {
  const safeLimit = Math.max(1, Math.min(MAX_TOOLBOX_LIST_LIMIT, Number(limit) || 20));
  const cleanKind = String(kind || "").trim().toLowerCase();
  const extracted = extractHashtagsFromText(String(query || ""));
  const targetTags = normalizeTags([
    ...(tag ? [tag] : []),
    ...extracted.tags,
  ]).map((t) => t.toLowerCase());
  const kwRaw = extracted.cleanText.trim();
  const kwLower = kwRaw.toLowerCase();
  const kwTerms = kwLower ? kwLower.split(/\s+/).filter(Boolean).slice(0, 6) : [];

  const whereParts = [];
  const params = [];
  if (cleanKind && ALLOWED_KINDS.has(cleanKind)) {
    whereParts.push("kind = ?");
    params.push(cleanKind);
  }
  for (const t of targetTags) {
    whereParts.push("LOWER(tags_json) LIKE ? ESCAPE '\\'");
    params.push(`%${escapeSqlLike(t)}%`);
  }
  if (kwTerms.length > 0) {
    for (const term of kwTerms) {
      whereParts.push(
        "(LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(note) LIKE ? ESCAPE '\\' OR LOWER(url) LIKE ? ESCAPE '\\' OR LOWER(tags_json) LIKE ? ESCAPE '\\')"
      );
      const pat = `%${escapeSqlLike(term)}%`;
      params.push(pat, pat, pat, pat);
    }
  }

  const sql = `
    SELECT * FROM toolbox_items
    ${whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : ""}
    ORDER BY updated_at DESC, id DESC
    LIMIT 120
  `;
  const candidates = zeusDb.prepare(sql).all(...params).map(parseRow);

  // Exact tag verification + relevance ranking
  const filtered = candidates.filter((item) => {
    if (targetTags.length === 0) return true;
    const itemTagSet = new Set(item.tags.map((x) => x.toLowerCase()));
    return targetTags.every((t) => itemTagSet.has(t));
  });

  if (!kwLower && targetTags.length === 0) {
    return filtered.slice(0, safeLimit);
  }

  const scored = filtered.map((item) => {
    let score = 0;
    const titleL = item.title.toLowerCase();
    const noteL = item.note.toLowerCase();
    const urlL = item.url.toLowerCase();
    const tagsL = item.tags.map((t) => t.toLowerCase());
    let kwMatched = false;

    if (kwLower) {
      if (titleL.includes(kwLower)) { score += 40; kwMatched = true; }
      if (tagsL.some((t) => t === kwLower || t.includes(kwLower))) { score += 30; kwMatched = true; }
      if (noteL.includes(kwLower)) { score += 20; kwMatched = true; }
      if (urlL.includes(kwLower)) { score += 15; kwMatched = true; }
      for (const term of kwTerms) {
        if (titleL.includes(term)) { score += 10; kwMatched = true; }
        if (tagsL.some((t) => t.includes(term))) { score += 8; kwMatched = true; }
        if (noteL.includes(term)) { score += 6; kwMatched = true; }
        if (urlL.includes(term)) { score += 5; kwMatched = true; }
      }
      if (!kwMatched) {
        return { item, score: 0 };
      }
    }
    for (const t of targetTags) {
      if (tagsL.includes(t)) score += 25;
    }
    return { item, score };
  }).filter((entry) => (kwLower ? entry.score > 0 : true));

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.item.updated_at !== a.item.updated_at) return b.item.updated_at.localeCompare(a.item.updated_at);
    return b.item.id - a.item.id;
  });

  return scored.slice(0, safeLimit).map((x) => x.item);
}

/**
 * Send a saved toolbox item (`#id`) to the owner's Feishu DM via persistent outbox.
 */
export async function sendToolboxItemToFeishu(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    return { ok: false, error: "无效的收藏编号" };
  }
  const row = zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(numId);
  if (!row) {
    return { ok: false, error: `未找到收藏条目 #${numId}` };
  }
  const item = parseRow(row);
  const tagLine = item.tags.length > 0 ? `\n标签：${item.tags.map((t) => `#${t}`).join(" ")}` : "";

  if (item.kind === "file") {
    let safeInfo;
    try {
      safeInfo = resolveSafeReadablePath(item.file_path);
    } catch (err) {
      return { ok: false, error: `收藏文件不可读: ${err?.message || err}` };
    }
    const res = await sendFeishuFileMessage(safeInfo.absPath);
    return { ...res, item };
  }

  if (item.kind === "image") {
    let safeInfo;
    try {
      safeInfo = resolveSafeReadablePath(item.file_path);
    } catch (err) {
      return { ok: false, error: `收藏图片不可读: ${err?.message || err}` };
    }
    const res = await sendFeishuImageMessage(safeInfo.absPath);
    return { ...res, item };
  }

  if (item.kind === "url") {
    const lines = [
      `【收藏箱 #${item.id} · 链接】${item.title}`,
      item.url,
      ...(item.note ? [`备注：${item.note}`] : []),
    ];
    const text = `${lines.join("\n")}${tagLine}`;
    const res = await sendFeishuTextMessage(text);
    return { ...res, item };
  }

  // kind === 'note'
  const text = `【收藏箱 #${item.id} · 笔记】${item.title}\n${item.note}${tagLine}`;
  const res = await sendFeishuTextMessage(text);
  return { ...res, item };
}

/**
 * Archive a toolbox item (`#id`) into III · MUSE 17-column `memory_items` (`work_research`, `privacy_lock = 0`).
 */
export function archiveToolboxItemToMuse(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    return { ok: false, error: "无效的收藏编号" };
  }
  const row = zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(numId);
  if (!row) {
    return { ok: false, error: `未找到收藏条目 #${numId}` };
  }
  const item = parseRow(row);

  const museDbPath = resolveMuseDbPath();
  if (!fs.existsSync(museDbPath)) {
    return { ok: false, error: "未检出 MUSE 记忆主库 (memory_hub.sqlite)" };
  }

  let mdb = null;
  try {
    mdb = new DatabaseSync(museDbPath, { timeout: 5000 });
    mdb.exec("PRAGMA busy_timeout = 5000;");
    const seed = item.url || item.file_path || `toolbox:${item.id}:${item.title}`;
    const museId = `cap:zeus_tb_${crypto.createHash("sha1").update(String(seed)).digest("hex").slice(0, 12)}`;
    const now = new Date().toISOString();
    const tagSuffix = item.tags.length > 0 ? ` [${item.tags.map((t) => `#${t}`).join(" ")}]` : "";
    const safeTitle = `[收藏箱] ${String(item.title || "").slice(0, 130)}${tagSuffix}`.slice(0, 180);

    const bodyParts = [];
    if (item.kind === "url") {
      bodyParts.push("[untrusted-web]");
      bodyParts.push(`链接: ${item.url}`);
    } else if (item.file_path) {
      bodyParts.push(`文件类型: ${item.kind}`);
      bodyParts.push(`本地路径: ${item.file_path}`);
    }
    if (item.tags.length > 0) {
      bodyParts.push(`标签: ${item.tags.map((t) => `#${t}`).join(" ")}`);
    }
    if (item.note) {
      bodyParts.push(`内容:\n${item.note.slice(0, 2400)}`);
    } else if (!item.url && !item.file_path) {
      bodyParts.push(item.title);
    }

    const safeContent = bodyParts.join("\n");
    const sourceRef = String(item.url || item.file_path || `zeus://toolbox/${item.id}`).slice(0, 360);
    const distilledSummary = String(item.note || item.title || item.url).slice(0, 280);
    const truthFilesJson = item.file_path ? JSON.stringify([item.file_path]) : "[]";
    const keyTakeawaysJson = item.tags.length > 0 ? JSON.stringify(item.tags) : "[]";

    mdb.prepare(`
      INSERT INTO memory_items (
        id, vault, category, project_scope, title, content, source_platform, source_ref,
        status, needs_attention, confidence, created_at, updated_at,
        distilled_summary, key_takeaways_json, truth_files_json, privacy_lock
      ) VALUES (
        ?, 'work_research', 'zeus_toolbox', 'olympus-suite', ?, ?, 'zeus_toolbox', ?,
        'active', 0, 'high', ?, ?,
        ?, ?, ?, 0
      )
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        content = excluded.content,
        source_ref = excluded.source_ref,
        distilled_summary = excluded.distilled_summary,
        key_takeaways_json = excluded.key_takeaways_json,
        truth_files_json = excluded.truth_files_json,
        status = 'active',
        updated_at = excluded.updated_at
    `).run(
      museId,
      safeTitle,
      safeContent,
      sourceRef,
      now,
      now,
      distilledSummary,
      keyTakeawaysJson,
      truthFilesJson
    );

    zeusDb.prepare("UPDATE toolbox_items SET archived_muse = 1, updated_at = ? WHERE id = ?").run(now, item.id);
    const updated = parseRow(zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(item.id));
    return { ok: true, museId, vault: "work_research", item: updated };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    if (mdb) {
      try { mdb.close(); } catch {}
    }
  }
}

/**
 * Remove a toolbox ledger entry WITHOUT deleting user's underlying workspace file.
 */
export function deleteToolboxItem(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) {
    return { ok: false, error: "无效的收藏编号" };
  }
  const existing = zeusDb.prepare("SELECT * FROM toolbox_items WHERE id = ?").get(numId);
  if (!existing) {
    return { ok: false, error: `未找到收藏条目 #${numId}` };
  }
  zeusDb.prepare("DELETE FROM toolbox_items WHERE id = ?").run(numId);
  return { ok: true, deletedId: numId, preservedFilePath: existing.file_path || "" };
}

export function formatToolboxItemsMarkdown(items, { heading = "跨端资料收藏箱" } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return `【${heading}】暂无匹配收藏（可发「收藏 https://... #标签」「收藏 #论文」或「收藏 笔记内容 #灵感」入箱）。`;
  }
  const kindLabel = { url: "链接", file: "文档", image: "图片", note: "笔记" };
  const lines = [`【${heading} · 共 ${items.length} 项】`];
  for (const it of items) {
    const tags = it.tags?.length ? ` ${it.tags.map((t) => `#${t}`).join(" ")}` : "";
    const detail = it.kind === "url"
      ? `\n  ${it.url}`
      : (it.file_path ? `\n  文件: ${path.basename(it.file_path)}` : (it.note && it.note !== it.title ? `\n  ${it.note.slice(0, 120)}` : ""));
    const museFlag = it.archived_muse ? " · 已存MUSE" : "";
    lines.push(`• #${it.id} [${kindLabel[it.kind] || it.kind}${museFlag}] ${it.title}${tags}${detail}`);
  }
  lines.push("提示：回复「发收藏 #编号」可直传飞书。");
  return lines.join("\n");
}

/**
 * Unified handler for `manage_toolbox` LLM tool.
 */
export async function manageToolbox({
  action = "list",
  id = null,
  kind = "",
  title = "",
  url = "",
  filePath = "",
  tags = [],
  note = "",
  query = "",
  tag = "",
  limit = 20,
  source = "mac",
} = {}) {
  const act = String(action || "list").trim().toLowerCase();
  if (act === "save") {
    return saveToolboxItem({ kind, title, url, filePath, tags, note, source });
  }
  if (act === "list") {
    const items = kind || tag
      ? searchToolboxItems({ kind, tag, limit })
      : listToolboxItems({ limit });
    return { ok: true, count: items.length, items };
  }
  if (act === "search") {
    const items = searchToolboxItems({ query, tag, kind, limit });
    return { ok: true, count: items.length, items };
  }
  if (act === "send_to_feishu") {
    return sendToolboxItemToFeishu(id);
  }
  if (act === "archive_to_muse") {
    return archiveToolboxItemToMuse(id);
  }
  if (act === "delete") {
    return deleteToolboxItem(id);
  }
  return { ok: false, error: `未知收藏箱操作: ${act}` };
}
