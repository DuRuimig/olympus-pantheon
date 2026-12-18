/**
 * I · ZEUS · Wave 2 — Verbatim History & Cross-Table Ranked Recall (`src/zeus/recall.mjs`)
 * - Zero FTS5 dependency; bounded SQL candidate pre-filtering (`LIMIT 180` per table, `SUBSTR <= 1200` chars)
 *   to keep peak heap allocation < 2 MB under `bus.mjs` 48 MB V8 cap
 * - Bilingual tokenization: preserves exact phrase (`+50`), title/tag bonus (`+12`), distinct English/tech
 *   & Chinese 2-4 char tokens (`+10` + coverage bonus), and freshness bonus (7d `+6`, 30d `+3`)
 * - Same-turn Q&A neighbor pairing (`id - 1` / `id + 1`, <= 5 min) + Beijing Time (`Asia/Shanghai`) & source labels
 */
import { zeusDb } from "./store.mjs";
import { getHomeClockParts } from "./time.mjs";

const ALLOWED_SCOPES = new Set(["all", "messages", "toolbox", "intel", "chronicles"]);
const MAX_TOKENS = 8;
const MAX_CANDIDATES_PER_TABLE = 180;
const MAX_EXCERPT_CHARS = 1200;
const NEIGHBOR_WINDOW_MS = 5 * 60 * 1000;
const RECALL_CMD_SELF_RE = /^(?:\/搜|搜记录|翻记录|找记录)\s+/i;

const CN_STOP_CHARS = new Set([
  "的", "了", "呢", "吧", "吗", "啊", "呀", "哦", "是", "在", "有", "和", "与", "或",
  "我", "你", "他", "她", "它", "们", "这", "那", "个", "把", "被", "给", "就", "都",
  "也", "还", "要", "会", "能", "可以", "一下", "什么", "怎么", "之前", "我们",
]);

function escapeSqlLike(str) {
  return String(str || "").replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function formatBeijingTimestamp(isoStr) {
  if (!isoStr) return "";
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return String(isoStr).slice(0, 16);
  const p = getHomeClockParts(new Date(ms));
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Extract full normalized phrase + up to 8 high-distinction English & Chinese 2-4 char tokens.
 */
export function buildRecallQueryTokens(rawQuery) {
  const phrase = String(rawQuery || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  if (!phrase) return { phrase: "", phraseLower: "", tokens: [] };

  const phraseLower = phrase.toLowerCase();
  const candidates = [];
  const seen = new Set();

  const pushCandidate = (tok, priority) => {
    const clean = String(tok || "").trim().toLowerCase();
    if (!clean || clean.length < 2) return;
    if (CN_STOP_CHARS.has(clean)) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    candidates.push({ token: clean, priority, len: clean.length });
  };

  // 1. Alphanumeric / technical identifiers (e.g. 3DGS, us-outpost, gemini-4-carbon, T-k7m2p9, #VPS)
  const asciiMatches = phrase.match(/[a-zA-Z0-9][a-zA-Z0-9_.\-+#]{1,31}/g) || [];
  for (const m of asciiMatches) {
    const clean = m.replace(/^#+/, "");
    if (clean.length >= 2) {
      pushCandidate(clean, 100 + Math.min(12, clean.length));
    }
  }

  // 2. Chinese character runs -> 4-char, 3-char, and 2-char sliding windows
  const cnRuns = phrase.match(/[\u4e00-\u9fff]{2,24}/g) || [];
  for (const run of cnRuns) {
    // Strip leading/trailing filler words for sharper tokens
    const trimmedRun = run
      .replace(/^(?:找一下|搜一下|查一下|看看|关于|有关|之前|上次|我们聊过的|聊过的)/, "")
      .trim() || run;

    if (trimmedRun.length >= 2 && trimmedRun.length <= 6 && trimmedRun.toLowerCase() !== phraseLower) {
      pushCandidate(trimmedRun, 92 + trimmedRun.length);
    }
    for (const winSize of [4, 3, 2]) {
      if (trimmedRun.length < winSize) continue;
      for (let i = 0; i <= trimmedRun.length - winSize; i += 1) {
        const sub = trimmedRun.slice(i, i + winSize);
        if ([...sub].every((ch) => CN_STOP_CHARS.has(ch))) continue;
        pushCandidate(sub, 60 + winSize * 6 - i * 0.1);
      }
    }
  }

  // Sort by distinction priority & length, keep top MAX_TOKENS (excluding exact phrase duplicate if multi-token exists)
  candidates.sort((a, b) => b.priority - a.priority || b.len - a.len);
  const tokens = candidates.slice(0, MAX_TOKENS).map((c) => c.token);
  if (tokens.length === 0 && phraseLower.length >= 1) {
    tokens.push(phraseLower);
  }

  return { phrase, phraseLower, tokens };
}

function buildWindowAroundMatch(text, phraseLower, tokens, maxLen = 240) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const lower = clean.toLowerCase();
  let idx = phraseLower ? lower.indexOf(phraseLower) : -1;
  if (idx < 0) {
    for (const t of tokens) {
      idx = lower.indexOf(t);
      if (idx >= 0) break;
    }
  }
  if (idx <= 40) return `${clean.slice(0, maxLen)}…`;
  const start = Math.max(0, idx - 48);
  const slice = clean.slice(start, start + maxLen);
  return `${start > 0 ? "…" : ""}${slice}${start + maxLen < clean.length ? "…" : ""}`;
}

function isRecallSelfAssistantContent(content, toolTraceJson = "") {
  const trimmed = String(content || "").trim();
  if (trimmed.startsWith("【历史原话召回") || trimmed.startsWith("历史记录检索未成：")) {
    return true;
  }
  const trace = String(toolTraceJson || "");
  if (trace.includes('"Recall.search"') || trace.includes('"search_conversation_recall"')) {
    return true;
  }
  return false;
}

function buildCenteredExcerptSql(col, terms, maxChars = MAX_EXCERPT_CHARS, leadPad = 400) {
  const validTerms = (terms || []).filter(Boolean);
  if (validTerms.length === 0) {
    return { sqlExpr: `SUBSTR(${col}, 1, ${maxChars})`, params: [] };
  }
  const branches = [];
  const params = [];
  for (const term of validTerms) {
    branches.push(`WHEN INSTR(LOWER(${col}), ?) > 0 THEN INSTR(LOWER(${col}), ?)`);
    params.push(term, term);
  }
  const posExpr = `CASE ${branches.join(" ")} ELSE 1 END`;
  return {
    sqlExpr: `SUBSTR(${col}, MAX(1, (${posExpr}) - ${leadPad}), ${maxChars})`,
    params,
  };
}

function scoreCandidate({
  bodyText = "",
  titleText = "",
  tagsText = "",
  createdAt = "",
  phraseLower,
  tokens,
  nowMs,
}) {
  const bodyL = String(bodyText || "").toLowerCase();
  const titleL = String(titleText || "").toLowerCase();
  const tagsL = String(tagsText || "").toLowerCase();
  const combinedL = `${titleL}\n${tagsL}\n${bodyL}`;

  let score = 0;
  let exactPhraseHit = false;
  if (phraseLower && combinedL.includes(phraseLower)) {
    score += 50;
    exactPhraseHit = true;
  }

  let titleOrTagHit = false;
  if (phraseLower && (titleL.includes(phraseLower) || tagsL.includes(phraseLower))) {
    titleOrTagHit = true;
  }

  let matchedTokens = 0;
  for (const tok of tokens) {
    let hit = false;
    if (bodyL.includes(tok)) hit = true;
    if (titleL.includes(tok) || tagsL.includes(tok)) {
      hit = true;
      titleOrTagHit = true;
    }
    if (hit) {
      matchedTokens += 1;
      score += 10;
    }
  }

  if (titleOrTagHit) {
    score += 12;
  }

  if (tokens.length > 1 && matchedTokens > 0) {
    const coverageRatio = matchedTokens / tokens.length;
    score += Math.round(coverageRatio * 10 * 10) / 10;
  }

  if (exactPhraseHit || matchedTokens > 0) {
    const createdMs = Date.parse(createdAt || "");
    if (Number.isFinite(createdMs) && createdMs <= nowMs + 60_000) {
      const ageMs = Math.max(0, nowMs - createdMs);
      if (ageMs <= 7 * 86400_000) {
        score += 6;
      } else if (ageMs <= 30 * 86400_000) {
        score += 3;
      }
    }
  }

  return {
    score: Math.round(score * 10) / 10,
    exactPhraseHit,
    matchedTokens,
    titleOrTagHit,
  };
}

function mapMessageSourceLabel(source) {
  const s = String(source || "").toLowerCase();
  if (s === "feishu") return "飞书";
  if (s === "outpost") return "LA哨所";
  return "Mac";
}

function fetchMessageNeighborPair(msgRow, searchTerms = []) {
  const id = Number(msgRow.id);
  const baseMs = Date.parse(msgRow.created_at || "");
  const centered = buildCenteredExcerptSql("content", searchTerms, 600, 200);
  const adjStmt = zeusDb.prepare(`
    SELECT id, source, role,
           SUBSTR(content, 1, 80) AS head_prefix,
           ${centered.sqlExpr} AS content_excerpt,
           tool_trace_json,
           created_at
    FROM messages
    WHERE id = ?
  `);

  if (msgRow.role === "user") {
    for (const delta of [1, 2]) {
      const next = adjStmt.get(...centered.params, id + delta);
      if (!next) continue;
      if (next.role === "user") {
        if (RECALL_CMD_SELF_RE.test(String(next.head_prefix || "").trim())) continue;
        break;
      }
      if (next.role === "assistant" && next.source !== "system") {
        if (isRecallSelfAssistantContent(next.head_prefix, next.tool_trace_json)) continue;
        const nextMs = Date.parse(next.created_at || "");
        if (!Number.isFinite(baseMs) || !Number.isFinite(nextMs) || Math.abs(nextMs - baseMs) <= NEIGHBOR_WINDOW_MS) {
          return {
            neighborId: Number(next.id),
            channelLabel: mapMessageSourceLabel(msgRow.source),
            question: msgRow.content_excerpt,
            answer: next.content_excerpt,
          };
        }
      }
    }
    return {
      neighborId: null,
      channelLabel: mapMessageSourceLabel(msgRow.source),
      question: msgRow.content_excerpt,
      answer: "",
    };
  }

  // msgRow.role === 'assistant'
  for (const delta of [1, 2]) {
    const prev = adjStmt.get(...centered.params, id - delta);
    if (!prev) continue;
    if (prev.role === "assistant" && prev.source !== "system") {
      if (isRecallSelfAssistantContent(prev.head_prefix, prev.tool_trace_json)) continue;
      break;
    }
    if (prev.role === "user") {
      if (RECALL_CMD_SELF_RE.test(String(prev.head_prefix || "").trim())) continue;
      const prevMs = Date.parse(prev.created_at || "");
      if (!Number.isFinite(baseMs) || !Number.isFinite(prevMs) || Math.abs(baseMs - prevMs) <= NEIGHBOR_WINDOW_MS) {
        return {
          neighborId: Number(prev.id),
          channelLabel: mapMessageSourceLabel(prev.source),
          question: prev.content_excerpt,
          answer: msgRow.content_excerpt,
        };
      }
    }
  }
  return {
    neighborId: null,
    channelLabel: mapMessageSourceLabel(msgRow.source),
    question: "",
    answer: msgRow.content_excerpt,
  };
}

function buildSqlOrLikes(columns, terms) {
  const clauses = [];
  const params = [];
  for (const term of terms) {
    const pat = `%${escapeSqlLike(term)}%`;
    for (const col of columns) {
      clauses.push(`LOWER(${col}) LIKE ? ESCAPE '\\'`);
      params.push(pat);
    }
  }
  return { whereSql: clauses.join(" OR "), params };
}

/**
 * Search across `messages`, `toolbox_items`, `aquila_intel`, and `chronicles` with phrase-priority ranking.
 */
export function searchConversationRecall({
  query = "",
  scope = "all",
  limit = 8,
  nowMs = Date.now(),
  excludeMessageId = null,
} = {}) {
  const cleanScope = ALLOWED_SCOPES.has(String(scope || "all").toLowerCase())
    ? String(scope || "all").toLowerCase()
    : "all";
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 8));
  const { phrase, phraseLower, tokens } = buildRecallQueryTokens(query);

  if (!phrase) {
    return { ok: false, error: "检索关键词不能为空", query: "", scope: cleanScope, results: [] };
  }

  const searchTerms = Array.from(new Set([phraseLower, ...tokens])).filter(Boolean).slice(0, 9);
  const rawScored = [];

  // 1. messages
  if (cleanScope === "all" || cleanScope === "messages") {
    const { whereSql, params } = buildSqlOrLikes(["content"], searchTerms);
    const centered = buildCenteredExcerptSql("content", searchTerms);
    const rows = zeusDb.prepare(`
      SELECT id, source, role,
             SUBSTR(content, 1, 80) AS head_prefix,
             ${centered.sqlExpr} AS content_excerpt,
             tool_trace_json,
             created_at
      FROM messages
      WHERE role IN ('user', 'assistant')
        AND source <> 'system'
        AND NOT (
          role = 'assistant' AND (
            content LIKE '【历史原话召回%'
            OR content LIKE '历史记录检索未成：%'
            OR tool_trace_json LIKE '%"Recall.search"%'
            OR tool_trace_json LIKE '%"search_conversation_recall"%'
          )
        )
        AND (${whereSql})
      ORDER BY id DESC
      LIMIT ${MAX_CANDIDATES_PER_TABLE}
    `).all(...centered.params, ...params);

    for (const r of rows) {
      if (excludeMessageId && Number(r.id) === Number(excludeMessageId)) continue;
      if (r.role === "user" && RECALL_CMD_SELF_RE.test(String(r.head_prefix || r.content_excerpt || "").trim())) continue;
      if (r.role === "assistant" && isRecallSelfAssistantContent(r.head_prefix, r.tool_trace_json)) continue;
      const sc = scoreCandidate({
        bodyText: r.content_excerpt,
        createdAt: r.created_at,
        phraseLower,
        tokens,
        nowMs,
      });
      if (sc.score <= 0) continue;
      rawScored.push({
        table: "messages",
        row: r,
        createdAt: r.created_at,
        ...sc,
      });
    }
  }

  // 2. toolbox_items
  if (cleanScope === "all" || cleanScope === "toolbox") {
    const { whereSql, params } = buildSqlOrLikes(["title", "note", "url", "tags_json"], searchTerms);
    const centered = buildCenteredExcerptSql("note", searchTerms);
    const rows = zeusDb.prepare(`
      SELECT id, kind, title, url, file_path, tags_json,
             ${centered.sqlExpr} AS note_excerpt,
             source, created_at, updated_at
      FROM toolbox_items
      WHERE ${whereSql}
      ORDER BY id DESC
      LIMIT ${MAX_CANDIDATES_PER_TABLE}
    `).all(...centered.params, ...params);

    for (const r of rows) {
      const sc = scoreCandidate({
        bodyText: `${r.note_excerpt || ""}\n${r.url || ""}\n${r.file_path || ""}`,
        titleText: r.title,
        tagsText: r.tags_json,
        createdAt: r.updated_at || r.created_at,
        phraseLower,
        tokens,
        nowMs,
      });
      if (sc.score <= 0) continue;
      rawScored.push({
        table: "toolbox",
        row: r,
        createdAt: r.updated_at || r.created_at,
        ...sc,
      });
    }
  }

  // 3. aquila_intel
  if (cleanScope === "all" || cleanScope === "intel") {
    const { whereSql, params } = buildSqlOrLikes(["title", "community_note", "url", "price_tag"], searchTerms);
    const centered = buildCenteredExcerptSql("community_note", searchTerms);
    const rows = zeusDb.prepare(`
      SELECT id, category, title, source_channel, url, price_tag,
             ${centered.sqlExpr} AS note_excerpt,
             created_at
      FROM aquila_intel
      WHERE ${whereSql}
      ORDER BY id DESC
      LIMIT ${MAX_CANDIDATES_PER_TABLE}
    `).all(...centered.params, ...params);

    for (const r of rows) {
      const sc = scoreCandidate({
        bodyText: `${r.note_excerpt || ""}\n${r.url || ""}`,
        titleText: r.title,
        tagsText: `${r.category || ""} ${r.price_tag || ""} ${r.source_channel || ""}`,
        createdAt: r.created_at,
        phraseLower,
        tokens,
        nowMs,
      });
      if (sc.score <= 0) continue;
      rawScored.push({
        table: "intel",
        row: r,
        createdAt: r.created_at,
        ...sc,
      });
    }
  }

  // 4. chronicles
  if (cleanScope === "all" || cleanScope === "chronicles") {
    const { whereSql, params } = buildSqlOrLikes(["title", "prose", "date_key"], searchTerms);
    const centered = buildCenteredExcerptSql("prose", searchTerms);
    const rows = zeusDb.prepare(`
      SELECT rowid AS rid, date_key, title,
             ${centered.sqlExpr} AS prose_excerpt,
             created_at
      FROM chronicles
      WHERE ${whereSql}
      ORDER BY date_key DESC
      LIMIT ${MAX_CANDIDATES_PER_TABLE}
    `).all(...centered.params, ...params);

    for (const r of rows) {
      const sc = scoreCandidate({
        bodyText: r.prose_excerpt,
        titleText: `${r.date_key} ${r.title}`,
        createdAt: r.created_at,
        phraseLower,
        tokens,
        nowMs,
      });
      if (sc.score <= 0) continue;
      rawScored.push({
        table: "chronicles",
        row: r,
        createdAt: r.created_at,
        ...sc,
      });
    }
  }

  rawScored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.exactPhraseHit !== a.exactPhraseHit) return (b.exactPhraseHit ? 1 : 0) - (a.exactPhraseHit ? 1 : 0);
    return String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
  });

  // Deduplicate overlapping user+assistant hits from the exact same Q&A pair so top N stays diverse
  const results = [];
  const coveredMessageIds = new Set();

  for (const cand of rawScored) {
    if (results.length >= safeLimit) break;

    if (cand.table === "messages") {
      const msgId = Number(cand.row.id);
      if (coveredMessageIds.has(msgId)) continue;
      const pair = fetchMessageNeighborPair(cand.row, searchTerms);
      coveredMessageIds.add(msgId);
      if (pair.neighborId) {
        coveredMessageIds.add(Number(pair.neighborId));
      }

      results.push({
        kind: "message",
        id: `msg:${msgId}`,
        sourceLabel: pair.channelLabel,
        beijingTime: formatBeijingTimestamp(cand.createdAt),
        createdAt: cand.createdAt,
        score: cand.score,
        exactPhraseHit: cand.exactPhraseHit,
        excerpt: buildWindowAroundMatch(cand.row.content_excerpt, phraseLower, tokens, 220),
        pair: {
          question: pair.question ? buildWindowAroundMatch(pair.question, phraseLower, tokens, 220) : "",
          answer: pair.answer ? buildWindowAroundMatch(pair.answer, phraseLower, tokens, 260) : "",
        },
      });
      continue;
    }

    if (cand.table === "toolbox") {
      const r = cand.row;
      let tags = [];
      try { tags = JSON.parse(r.tags_json || "[]"); } catch { tags = []; }
      results.push({
        kind: "toolbox",
        id: `toolbox:${r.id}`,
        toolboxId: Number(r.id),
        sourceLabel: "收藏箱",
        beijingTime: formatBeijingTimestamp(cand.createdAt),
        createdAt: cand.createdAt,
        score: cand.score,
        exactPhraseHit: cand.exactPhraseHit,
        title: r.title,
        url: r.url || "",
        filePath: r.file_path || "",
        tags: Array.isArray(tags) ? tags : [],
        excerpt: buildWindowAroundMatch(r.note_excerpt || r.url || r.title, phraseLower, tokens, 220),
      });
      continue;
    }

    if (cand.table === "intel") {
      const r = cand.row;
      results.push({
        kind: "intel",
        id: `intel:${r.id}`,
        sourceLabel: "金鹰",
        beijingTime: formatBeijingTimestamp(cand.createdAt),
        createdAt: cand.createdAt,
        score: cand.score,
        exactPhraseHit: cand.exactPhraseHit,
        title: r.title,
        url: r.url || "",
        priceTag: r.price_tag || "",
        excerpt: buildWindowAroundMatch(r.note_excerpt || r.title, phraseLower, tokens, 220),
      });
      continue;
    }

    if (cand.table === "chronicles") {
      const r = cand.row;
      results.push({
        kind: "chronicle",
        id: `chronicle:${r.date_key}`,
        sourceLabel: "起居注",
        beijingTime: formatBeijingTimestamp(cand.createdAt) || r.date_key,
        createdAt: cand.createdAt,
        score: cand.score,
        exactPhraseHit: cand.exactPhraseHit,
        title: `${r.date_key} · ${r.title}`,
        excerpt: buildWindowAroundMatch(r.prose_excerpt, phraseLower, tokens, 220),
      });
    }
  }

  return {
    ok: true,
    query: phrase,
    tokens,
    scope: cleanScope,
    totalCandidates: rawScored.length,
    count: results.length,
    results,
  };
}

export function formatRecallResultsMarkdown(recallRes) {
  if (!recallRes?.ok) {
    return `历史记录检索未成：${recallRes?.error || "请输入关键词"}`;
  }
  if (!Array.isArray(recallRes.results) || recallRes.results.length === 0) {
    return `【历史原话召回 · 「${recallRes.query}」】未找到匹配记录。`;
  }
  const lines = [
    `【历史原话召回 · 「${recallRes.query}」】（命中 ${recallRes.results.length} 条，按短语优先度排序）`,
  ];
  recallRes.results.forEach((it, idx) => {
    const tagBadge = it.exactPhraseHit ? " · 原短语命中" : "";
    const head = `${idx + 1}. [${it.sourceLabel} · ${it.beijingTime}${tagBadge}] (score ${it.score})`;
    if (it.kind === "message") {
      const qa = [];
      if (it.pair?.question) qa.push(`  问：${it.pair.question}`);
      if (it.pair?.answer) qa.push(`  答：${it.pair.answer}`);
      lines.push(`${head}\n${qa.length > 0 ? qa.join("\n") : `  ${it.excerpt}`}`);
    } else {
      const tags = it.tags?.length ? ` ${it.tags.map((t) => `#${t}`).join(" ")}` : "";
      const link = it.url ? `\n  链接：${it.url}` : "";
      lines.push(`${head} ${it.title || ""}${tags}\n  摘录：${it.excerpt}${link}`);
    }
  });
  return lines.join("\n\n");
}
