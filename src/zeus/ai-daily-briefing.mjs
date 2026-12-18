/**
 * I · ZEUS — Daily AI News Briefing Engine & Magazine Editorial Poster Renderer (0 node_modules)
 * - Gathers yesterday's verifiable global AI developments via high-tier Gemini 4 Argon + Google Search
 *   (Primary: LA Eternal Outpost Google AI Studio API; Fallback: Local AIStudio2API :2048)
 * - Renders a retina @2x (1560px) vertical editorial infographic PNG via headless Chromium CDP
 *   using native Node WebSocket (zero external packages, zero idle memory, atomic file output)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ZEUS_FILES_DIR, getZeusKv, setZeusKv } from "./store.mjs";
import { HOME_TIMEZONE, getHomeClockParts, parseHmToMinutes } from "./time.mjs";

export const DEFAULT_AI_DAILY_CONFIG = Object.freeze({
  enabled: true,
  hour: "08:00",
  model: "gemini-4-carbon",
  bypassDnd: true,
});

export const AI_DAILY_MODEL_CHOICES = Object.freeze([
  { id: "gemini-4-carbon", label: "Gemini 4 Carbon（旗舰深度编辑 · 推荐）" },
  { id: "gemini-4-neon", label: "Gemini 4 Neon（高阶推理均衡）" },
  { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen（极速轻量）" },
]);

const WEEKDAY_FMT = new Intl.DateTimeFormat("zh-CN", {
  timeZone: HOME_TIMEZONE,
  weekday: "long",
});

let customGenerateProvider = null;

export function setAiDailyGenerateProvider(fn) {
  customGenerateProvider = typeof fn === "function" ? fn : null;
}

export function buildAiDailyImageIdempotencyKey(dayKey) {
  return `ai-daily-img:${String(dayKey || "").trim()}`;
}

export function persistSyncedAiDailyBriefing(digest, { filesDir = ZEUS_FILES_DIR } = {}) {
  if (!digest || typeof digest !== "object" || !digest.dayKey || !digest.lead) return null;
  const safeDayKey = String(digest.dayKey).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(safeDayKey)) return null;
  const fileName = /^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(String(digest.fileName || ""))
    ? String(digest.fileName)
    : `ai_daily_${safeDayKey}.png`;
  const absPath = path.join(filesDir, fileName);
  const record = {
    ...digest,
    dayKey: safeDayKey,
    fileName,
    absPath,
  };
  setZeusKv("ai_daily_latest", record);
  const prevHist = getZeusKv("ai_daily_history", []);
  const nextHist = [
    {
      dayKey: record.dayKey,
      prevDayKey: record.prevDayKey || "",
      headline: record.lead?.title || "",
      model: record.model || DEFAULT_AI_DAILY_CONFIG.model,
      fileName: record.fileName,
      sizeKb: Number(record.sizeKb || 0),
      generatedAt: record.generatedAt || new Date().toISOString(),
    },
    ...(Array.isArray(prevHist) ? prevHist.filter((h) => h?.dayKey !== record.dayKey) : []),
  ].slice(0, 7);
  setZeusKv("ai_daily_history", nextHist);
  return record;
}

export function normalizeAiDailyConfig(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const hourStr = typeof src.hour === "string" && parseHmToMinutes(src.hour, null) !== null
    ? src.hour.trim()
    : DEFAULT_AI_DAILY_CONFIG.hour;
  const rawModel = String(src.model || "").trim();
  const migratedModel = rawModel === "gemini-4-argon" ? "gemini-4-carbon" : rawModel;
  const model = /^[a-zA-Z0-9._:-]{2,64}$/.test(migratedModel) ? migratedModel : DEFAULT_AI_DAILY_CONFIG.model;
  return {
    enabled: src.enabled !== false,
    hour: hourStr,
    model,
    bypassDnd: src.bypassDnd !== false,
  };
}

export function getAiDailyConfig() {
  const chronos = getZeusKv("chronos_config", {});
  return normalizeAiDailyConfig(chronos?.aiDailyBriefing);
}

export function getLatestAiDailyBriefing() {
  const latest = getZeusKv("ai_daily_latest", null);
  if (!latest || typeof latest !== "object") return null;
  const fileName = String(latest.fileName || "").trim();
  const absPath = fileName ? path.join(ZEUS_FILES_DIR, path.basename(fileName)) : "";
  const imageExists = Boolean(absPath && fs.existsSync(absPath));
  return {
    ...latest,
    imageExists,
    imageUrl: imageExists ? `/api/zeus/briefing-image/${encodeURIComponent(path.basename(fileName))}?v=${encodeURIComponent(latest.generatedAt || "")}` : "",
  };
}

function getDayOfYearBeijing(parts) {
  const startUtc = Date.UTC(parts.year, 0, 1);
  const curUtc = Date.UTC(parts.year, parts.month - 1, parts.day);
  return Math.max(1, Math.floor((curUtc - startUtc) / 86400000) + 1);
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function cleanText(s, maxLen = 200) {
  return String(s ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function extractDomain(url, hint = "") {
  try {
    if (url && /^https?:\/\//i.test(url)) {
      return new URL(url).hostname.replace(/^www\./i, "");
    }
  } catch {
    // ignore
  }
  const cleanHint = String(hint || "").trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0];
  return cleanHint.slice(0, 40);
}

function isHomepageOnly(u) {
  try {
    const parsed = new URL(u);
    return !parsed.pathname || parsed.pathname === "/";
  } catch {
    return true;
  }
}

function normalizeCategory(raw) {
  const s = String(raw || "").trim();
  if (/agent|智能体|工具|编程|开发|cursor|codex|claude code|mcp/i.test(s)) return "智能体 · Agent";
  if (/开源|论文|研究|open|github|arxiv|权重|模型开源/i.test(s)) return "开源生态";
  if (/算力|芯片|产业|融资|资本|政策|商业|gpu|nvidia|云/i.test(s)) return "算力产业";
  return "前沿模型";
}

function categoryStyleClass(cat) {
  if (cat === "智能体 · Agent") return "cat-agent";
  if (cat === "开源生态") return "cat-open";
  if (cat === "算力产业") return "cat-industry";
  return "cat-model";
}

function resolveHumanModelLabel(modelId) {
  const id = String(modelId || "").toLowerCase();
  if (id.includes("argon")) return "Gemini 4 Argon";
  if (id.includes("neon")) return "Gemini 4 Neon";
  if (id.includes("hydrogen")) return "Gemini 4 Hydrogen";
  if (id.includes("carbon")) return "Gemini 4 Carbon";
  return String(modelId || "Gemini 4 Argon");
}

export function buildDailyAiBriefingPrompt({ now = new Date() } = {}) {
  const todayParts = getHomeClockParts(now);
  const prevDate = new Date(now.getTime() - 24 * 3600_000);
  const prevParts = getHomeClockParts(prevDate);
  const weekdayZh = WEEKDAY_FMT.format(now);
  const issueNo = getDayOfYearBeijing(todayParts);

  const systemInstruction = [
    "你是顶级科技财经杂志《每日 AI 晨报》的主编，服务一位关注前沿 AI 模型、AI Agent、开源工具与三维视觉/算力生态的技术研究者。",
    "你的编辑标准：客观克制、信息密度极高、零营销废话、绝不编造任何未在搜索结果中核实的数据或事件。",
    "必须只输出合法 JSON 对象，严禁输出任何 markdown 围栏外的说明文字。",
  ].join("\n");

  const prompt = [
    `当前北京时间：${todayParts.dayKey}（${weekdayZh}）晨间。`,
    `请使用 Google Search 实时检索**前一天（${prevParts.dayKey}，即过去 24 至 36 小时内）**全球人工智能领域真实发生的重磅动态。`,
    "检索重点覆盖：",
    "1. 前沿大模型发布、版本更新、API 价格/上下文/多模态能力升级（OpenAI、Anthropic、Google DeepMind、xAI、Meta、DeepSeek、Qwen 等）；",
    "2. AI Agent 框架、Coding Agent、MCP、桌面/浏览器智能体与实用开发者工具进展；",
    "3. 重要开源权重、SOTA 论文/基准突破、视频/3D/多模态生成进展；",
    "4. 算力芯片、云厂商动态、重大融资或行业政策信号。",
    "",
    "严苛防幻觉要求：",
    "- 只写本次 Google Search 确实查到的最新真实动态，绝不用数月前旧闻凑数，绝不捏造数字、融资额或网址；",
    "- 中文表述专业凝练、直击要点，包含具体模型名、版本号、核心数据或开放范围，不使用空洞夸奖词或表情符号堆砌；",
    "- 若当日确有 3 个来自真实新闻的硬核数字，填入 metrics（若不足 3 个则只填真实存在的 2 个，严禁编造）；",
    "- 精选 1 条最重磅头版头条（lead）+ 5 到 6 条高含金量核心快讯（dispatches），彼此不重复。",
    "",
    "请严格按如下 JSON 结构输出：",
    "{",
    '  "editionThesis": "24-42字，一句话点明昨日全球AI圈最核心风向标",',
    '  "metrics": [',
    '    { "value": "<=12字符硬核数字如 2M / -50% / $1.2B", "label": "指标含义(<=14字)", "context": "主体简称(<=12字)" }',
    "  ],",
    '  "lead": {',
    '    "category": "前沿模型|智能体 · Agent|开源生态|算力产业",',
    '    "tag": "发布机构或核心主体(<=16字)",',
    '    "title": "头版主标题(<=28字，有力精炼)",',
    '    "summary": "110-165字深度导读：发生了什么、核心能力/数据突破与实际价值",',
    '    "takeaway": "一句话关键影响(<=38字)",',
    '    "sourceName": "简明来源名(<=20字)",',
    '    "sourceHint": "来源主域名如 openai.com",',
    '    "url": "搜索结果中的真实原文链接(尽量填写具体报道页URL)"',
    "  },",
    '  "dispatches": [',
    "    {",
    '      "category": "前沿模型|智能体 · Agent|开源生态|算力产业",',
    '      "title": "快讯标题(<=26字)",',
    '      "summary": "68-112字高密度事实摘要，含具体版本号、指标或影响",',
    '      "sourceName": "简明来源名(<=20字)",',
    '      "sourceHint": "域名",',
    '      "url": "搜索结果中的真实原文链接(尽量填写具体报道页URL)"',
    "    }",
    "  ],",
    '  "insight": "55-95字编者锐评：从技术演进或开发者落地视角提炼昨日最值得留意的信号"',
    "}",
  ].join("\n");

  return {
    todayParts,
    prevParts,
    weekdayZh,
    issueNo,
    systemInstruction,
    prompt,
  };
}

function matchGroundingUrl(rawUrl, sourceHint, sourceName, chunks, fallbackIdx = 0) {
  const cleanUrl = String(rawUrl || "").trim();
  const hint = String(sourceHint || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
  const nameHint = String(sourceName || "").trim().toLowerCase();

  const list = Array.isArray(chunks) ? chunks : [];
  const matched =
    (hint && list.find((c) => c.title.toLowerCase().includes(hint) || c.uri.toLowerCase().includes(hint) || hint.includes(c.title.toLowerCase().split(".")[0]))) ||
    (nameHint && list.find((c) => c.title.toLowerCase().includes(nameHint))) ||
    list[fallbackIdx] ||
    list[0] ||
    null;

  if (/^https?:\/\/\S+$/i.test(cleanUrl) && !isHomepageOnly(cleanUrl)) {
    return cleanUrl;
  }
  if (matched?.uri && /^https?:\/\/\S+$/i.test(matched.uri)) {
    return matched.uri;
  }
  return /^https?:\/\/\S+$/i.test(cleanUrl) ? cleanUrl : "";
}

function extractFirstJsonObject(rawText) {
  const s = String(rawText || "").trim();
  const stripped = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  try {
    const direct = JSON.parse(stripped);
    if (direct && typeof direct === "object" && !Array.isArray(direct)) return direct;
  } catch {
    // scan balanced braces
  }
  const start = stripped.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < stripped.length; i++) {
    const ch = stripped[i];
    if (inStr) {
      if (esc) {
        esc = false;
      } else if (ch === "\\") {
        esc = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(stripped.slice(start, i + 1));
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseBriefingJson(rawText, groundingChunks = [], meta = {}) {
  const parsed = extractFirstJsonObject(rawText);
  if (!parsed) {
    throw new Error("模型未返回合法 JSON 简报结构");
  }

  const chunks = Array.isArray(groundingChunks) ? groundingChunks : [];
  const leadRaw = parsed.lead && typeof parsed.lead === "object" ? parsed.lead : null;
  if (!leadRaw || !cleanText(leadRaw.title, 60) || !cleanText(leadRaw.summary, 240)) {
    throw new Error("简报缺少有效头版头条内容");
  }

  const leadUrl = matchGroundingUrl(leadRaw.url, leadRaw.sourceHint, leadRaw.sourceName, chunks, 0);
  const lead = {
    category: normalizeCategory(leadRaw.category),
    tag: cleanText(leadRaw.tag || "重点关注", 24),
    title: cleanText(leadRaw.title, 48),
    summary: cleanText(leadRaw.summary, 240),
    takeaway: cleanText(leadRaw.takeaway || "", 72),
    sourceName: cleanText(leadRaw.sourceName || extractDomain(leadUrl, leadRaw.sourceHint) || "全网信源", 38),
    sourceDomain: extractDomain(leadUrl, leadRaw.sourceHint),
    url: leadUrl,
  };

  const rawDispatches = Array.isArray(parsed.dispatches) ? parsed.dispatches : [];
  const seenTitles = new Set([lead.title.toLowerCase()]);
  const dispatches = [];
  for (let i = 0; i < rawDispatches.length && dispatches.length < 6; i++) {
    const it = rawDispatches[i];
    if (!it || typeof it !== "object") continue;
    const title = cleanText(it.title, 44);
    const summary = cleanText(it.summary, 180);
    if (!title || !summary) continue;
    if (seenTitles.has(title.toLowerCase())) continue;
    seenTitles.add(title.toLowerCase());
    const itemUrl = matchGroundingUrl(it.url, it.sourceHint, it.sourceName, chunks, i + 1);
    dispatches.push({
      category: normalizeCategory(it.category),
      title,
      summary,
      sourceName: cleanText(it.sourceName || extractDomain(itemUrl, it.sourceHint) || "权威信源", 38),
      sourceDomain: extractDomain(itemUrl, it.sourceHint),
      url: itemUrl,
    });
  }

  if (dispatches.length < 2) {
    throw new Error(`有效核心快讯条目不足 (${dispatches.length} 条)`);
  }

  const rawMetrics = Array.isArray(parsed.metrics) ? parsed.metrics : [];
  const metrics = [];
  for (const m of rawMetrics) {
    if (!m || typeof m !== "object" || metrics.length >= 3) continue;
    const value = cleanText(m.value, 18);
    const label = cleanText(m.label, 22);
    const context = cleanText(m.context || "", 18);
    if (!value || !label) continue;
    metrics.push({ value, label, context });
  }

  const todayParts = meta.todayParts || getHomeClockParts(new Date());
  const prevParts = meta.prevParts || getHomeClockParts(new Date(Date.now() - 24 * 3600_000));
  const weekdayZh = meta.weekdayZh || WEEKDAY_FMT.format(new Date());
  const issueNo = meta.issueNo || getDayOfYearBeijing(todayParts);

  return {
    dayKey: todayParts.dayKey,
    prevDayKey: prevParts.dayKey,
    dateDisplayZh: `${todayParts.month}月${todayParts.day}日`,
    prevDateDisplayZh: `${prevParts.month}月${prevParts.day}日`,
    year: todayParts.year,
    weekdayZh,
    issueNo,
    model: String(meta.model || DEFAULT_AI_DAILY_CONFIG.model),
    modelLabel: resolveHumanModelLabel(meta.model || DEFAULT_AI_DAILY_CONFIG.model),
    provider: String(meta.provider || "outpost-la"),
    latencyMs: Number(meta.latencyMs || 0),
    generatedAt: new Date().toISOString(),
    editionThesis: cleanText(parsed.editionThesis || lead.title, 72),
    metrics,
    lead,
    dispatches,
    insight: cleanText(parsed.insight || "", 160),
    groundingCount: chunks.length,
  };
}

export function renderDailyAiBriefingHtml(digest) {
  const issueCode = `VOL. ${digest.year} · NO. ${String(digest.issueNo).padStart(3, "0")}`;
  const metricsHtml = digest.metrics.length >= 2
    ? `
      <section class="metrics-strip cols-${digest.metrics.length}">
        ${digest.metrics.map((m) => `
          <div class="metric-cell">
            <div class="metric-val">${escHtml(m.value)}</div>
            <div class="metric-lbl">${escHtml(m.label)}</div>
            ${m.context ? `<div class="metric-ctx">${escHtml(m.context)}</div>` : ""}
          </div>
        `).join("")}
      </section>
    `
    : "";

  const dispatchesHtml = digest.dispatches.map((item, idx) => {
    const num = String(idx + 1).padStart(2, "0");
    const catCls = categoryStyleClass(item.category);
    const srcText = item.sourceDomain && item.sourceDomain.toLowerCase() !== item.sourceName.toLowerCase()
      ? `${item.sourceName} · ${item.sourceDomain}`
      : item.sourceName;
    return `
      <article class="dispatch-row">
        <div class="dispatch-num">${num}</div>
        <div class="dispatch-body">
          <div class="dispatch-meta">
            <span class="cat-pill ${catCls}">${escHtml(item.category)}</span>
            <span class="src-tag">${escHtml(srcText)}</span>
          </div>
          <h3 class="dispatch-title">${escHtml(item.title)}</h3>
          <p class="dispatch-summary">${escHtml(item.summary)}</p>
        </div>
      </article>
    `;
  }).join("");

  const leadCatCls = categoryStyleClass(digest.lead.category);
  const leadSrc = digest.lead.sourceDomain && digest.lead.sourceDomain.toLowerCase() !== digest.lead.sourceName.toLowerCase()
    ? `${digest.lead.sourceName} · ${digest.lead.sourceDomain}`
    : digest.lead.sourceName;

  const insightHtml = digest.insight
    ? `
      <section class="insight-card">
        <div class="insight-head">
          <span class="insight-mark">✦</span>
          <span class="insight-kicker">ZEUS SIGNAL NOTE · 编者风向标</span>
        </div>
        <p class="insight-text">${escHtml(digest.insight)}</p>
      </section>
    `
    : "";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=780, initial-scale=1" />
<title>每日 AI 晨报 · ${escHtml(digest.dayKey)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 780px;
    background: #EFF2F7;
    color: #141E30;
    font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Source Han Sans SC", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
  #poster-root {
    width: 780px;
    padding: 26px 26px 28px;
    background:
      radial-gradient(circle at 12% 8%, rgba(30, 70, 189, 0.05), transparent 42%),
      radial-gradient(circle at 88% 92%, rgba(196, 154, 75, 0.06), transparent 46%),
      #EFF2F7;
  }
  .edition-sheet {
    width: 100%;
    background: #FFFFFF;
    border-radius: 18px;
    overflow: hidden;
    border: 1px solid #D9E1EC;
    box-shadow: 0 14px 36px rgba(12, 25, 48, 0.08);
  }

  /* Architectural Prussian Masthead */
  .masthead {
    position: relative;
    padding: 28px 34px 26px;
    background: linear-gradient(135deg, #0B172C 0%, #122446 58%, #18305C 100%);
    color: #F4F7FC;
    overflow: hidden;
  }
  .masthead-meridian {
    position: absolute;
    top: -42px;
    right: -32px;
    width: 310px;
    height: 310px;
    pointer-events: none;
    opacity: 0.92;
  }
  .masthead-top {
    position: relative;
    z-index: 2;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding-bottom: 14px;
    border-bottom: 1px solid rgba(196, 154, 75, 0.34);
    font-family: "SF Mono", "Menlo", monospace;
    font-size: 11.5px;
    letter-spacing: 0.14em;
    color: #D8B46C;
    font-variant-numeric: tabular-nums;
  }
  .masthead-top-right {
    color: rgba(232, 240, 252, 0.78);
    letter-spacing: 0.1em;
    white-space: nowrap;
  }
  .masthead-main {
    position: relative;
    z-index: 2;
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    gap: 20px;
    padding-top: 20px;
  }
  .brand-col {
    min-width: 0;
    flex: 1;
  }
  .brand-title {
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", serif;
    font-size: 42px;
    font-weight: 700;
    letter-spacing: 0.06em;
    line-height: 1.12;
    color: #FFFFFF;
  }
  .brand-sub {
    margin-top: 6px;
    font-family: "New York", "Baskerville", Georgia, serif;
    font-style: italic;
    font-size: 15px;
    letter-spacing: 0.04em;
    color: rgba(219, 230, 248, 0.76);
  }
  .date-col {
    text-align: right;
    flex-shrink: 0;
  }
  .date-big {
    font-family: "New York", "Songti SC", "Noto Serif CJK SC", Georgia, serif;
    font-size: 29px;
    font-weight: 700;
    line-height: 1.1;
    color: #FFFFFF;
    font-variant-numeric: tabular-nums;
  }
  .date-sub {
    margin-top: 6px;
    font-size: 12.5px;
    color: #D8B46C;
    letter-spacing: 0.03em;
    font-variant-numeric: tabular-nums;
  }
  .thesis-bar {
    position: relative;
    z-index: 2;
    margin-top: 20px;
    padding: 12px 16px;
    background: rgba(255, 255, 255, 0.07);
    border-left: 3px solid #D8B46C;
    border-radius: 0 8px 8px 0;
    display: flex;
    align-items: baseline;
    gap: 10px;
  }
  .thesis-label {
    flex-shrink: 0;
    font-family: "SF Mono", "Menlo", monospace;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.1em;
    color: #E4C27A;
    background: rgba(196, 154, 75, 0.18);
    padding: 2px 7px;
    border-radius: 4px;
  }
  .thesis-text {
    min-width: 0;
    flex: 1;
    font-size: 14.5px;
    line-height: 1.55;
    color: #EDF2FA;
    font-weight: 500;
  }

  /* Metrics Ribbon */
  .metrics-strip {
    display: grid;
    background: #F8FAFD;
    border-bottom: 1px solid #E2E8F1;
  }
  .metrics-strip.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .metrics-strip.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .metric-cell {
    min-width: 0;
    padding: 16px 20px;
    border-right: 1px solid #E2E8F1;
    text-align: center;
  }
  .metric-cell:last-child { border-right: none; }
  .metric-val {
    font-family: "SF Mono", "Menlo", "PingFang SC", "Noto Sans Mono CJK SC", "Noto Sans CJK SC", monospace;
    font-size: 24px;
    font-weight: 700;
    color: #163A9E;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    word-break: break-word;
  }
  .metric-lbl {
    margin-top: 4px;
    font-size: 12.5px;
    font-weight: 600;
    color: #243045;
    line-height: 1.35;
  }
  .metric-ctx {
    margin-top: 2px;
    font-size: 11.5px;
    color: #6B778C;
    line-height: 1.3;
  }

  /* Content Body */
  .sheet-body {
    padding: 28px 34px 26px;
  }

  /* Lead Story */
  .lead-card {
    position: relative;
    padding: 22px 24px 20px 26px;
    background: linear-gradient(180deg, #FCFDFE 0%, #F7FAFF 100%);
    border: 1px solid #D5E2FA;
    border-left: 5px solid #1E46BD;
    border-radius: 12px;
  }
  .lead-eyebrow {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 11px;
  }
  .lead-kicker {
    font-family: "SF Mono", "Menlo", monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.12em;
    color: #1E46BD;
    text-transform: uppercase;
  }
  .lead-org {
    font-size: 12px;
    font-weight: 600;
    color: #46536A;
    padding: 2px 8px;
    background: #EDF1F8;
    border-radius: 99px;
  }
  .lead-title {
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", serif;
    font-size: 26px;
    font-weight: 700;
    line-height: 1.36;
    color: #0C1628;
    letter-spacing: 0.01em;
  }
  .lead-summary {
    margin-top: 12px;
    font-size: 15.5px;
    line-height: 1.74;
    color: #273245;
  }
  .lead-takeaway {
    margin-top: 14px;
    padding: 10px 14px;
    background: #ECF2FD;
    border-radius: 8px;
    font-size: 13.5px;
    line-height: 1.55;
    color: #16337D;
    font-weight: 500;
  }
  .lead-takeaway strong {
    font-weight: 700;
    margin-right: 6px;
    color: #122B6B;
  }
  .lead-source {
    margin-top: 12px;
    font-family: "SF Mono", "Menlo", "PingFang SC", "Noto Sans CJK SC", monospace;
    font-size: 11.5px;
    color: #637086;
    word-break: break-word;
  }

  /* Dispatches Ledger */
  .section-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: 26px;
    margin-bottom: 6px;
    padding-bottom: 10px;
    border-bottom: 1.5px solid #122446;
  }
  .section-title {
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", "Source Han Serif SC", serif;
    font-size: 19px;
    font-weight: 700;
    color: #0E1B33;
    letter-spacing: 0.05em;
  }
  .section-sub {
    font-family: "SF Mono", "Menlo", "PingFang SC", "Noto Sans CJK SC", monospace;
    font-size: 11.5px;
    color: #667389;
    font-variant-numeric: tabular-nums;
  }
  .dispatch-list {
    display: flex;
    flex-direction: column;
  }
  .dispatch-row {
    display: flex;
    align-items: flex-start;
    gap: 16px;
    padding: 17px 2px;
    border-bottom: 1px solid #E6EBF3;
  }
  .dispatch-row:last-child {
    border-bottom: none;
    padding-bottom: 8px;
  }
  .dispatch-num {
    flex-shrink: 0;
    width: 30px;
    padding-top: 2px;
    font-family: "New York", "SF Mono", Georgia, serif;
    font-size: 20px;
    font-weight: 700;
    color: #B68C3E;
    line-height: 1.1;
    font-variant-numeric: tabular-nums;
  }
  .dispatch-body {
    min-width: 0;
    flex: 1;
  }
  .dispatch-meta {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 6px;
  }
  .cat-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 9px;
    border-radius: 4px;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    border: 1px solid transparent;
    white-space: nowrap;
  }
  .cat-model    { color: #193EA6; background: #ECF2FF; border-color: #CBD9FF; }
  .cat-agent    { color: #0B6A60; background: #E7F7F4; border-color: #B8E5DC; }
  .cat-open     { color: #4A389D; background: #F1EEFF; border-color: #D5CCFF; }
  .cat-industry { color: #8B5712; background: #FDF3E2; border-color: #EED5AA; }
  .src-tag {
    font-family: "SF Mono", "Menlo", "PingFang SC", "Noto Sans CJK SC", monospace;
    font-size: 11.5px;
    color: #6B788E;
    word-break: break-word;
  }
  .dispatch-title {
    font-size: 18px;
    font-weight: 700;
    line-height: 1.4;
    color: #101A2C;
    letter-spacing: 0.01em;
  }
  .dispatch-summary {
    margin-top: 6px;
    font-size: 14.5px;
    line-height: 1.68;
    color: #323E52;
  }

  /* Insight Note */
  .insight-card {
    margin-top: 18px;
    padding: 16px 20px;
    background: #F7F8FB;
    border: 1px solid #E1E6EF;
    border-left: 3.5px solid #C49A4B;
    border-radius: 10px;
  }
  .insight-head {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 6px;
  }
  .insight-mark {
    color: #B88B36;
    font-size: 13px;
  }
  .insight-kicker {
    font-family: "SF Mono", "Menlo", "PingFang SC", "Noto Sans CJK SC", monospace;
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.1em;
    color: #876322;
  }
  .insight-text {
    font-size: 14.2px;
    line-height: 1.68;
    color: #253044;
  }

  /* Colophon Footer */
  .colophon {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 14px 34px 16px;
    background: #F6F8FB;
    border-top: 1px solid #E2E7F0;
    font-family: "SF Mono", "Menlo", "PingFang SC", "Noto Sans CJK SC", monospace;
    font-size: 11px;
    color: #677489;
  }
  .colophon-right {
    text-align: right;
    color: #4D5B72;
  }
</style>
</head>
<body>
  <main id="poster-root">
    <div class="edition-sheet">
      <header class="masthead">
        <svg class="masthead-meridian" viewBox="0 0 320 320" fill="none" aria-hidden="true">
          <circle cx="215" cy="115" r="128" stroke="rgba(216,180,108,0.22)" stroke-width="1"/>
          <circle cx="215" cy="115" r="94" stroke="rgba(216,180,108,0.16)" stroke-width="1" stroke-dasharray="3 6"/>
          <circle cx="215" cy="115" r="56" stroke="rgba(147,183,255,0.22)" stroke-width="1"/>
          <line x1="65" y1="115" x2="320" y2="115" stroke="rgba(216,180,108,0.15)" stroke-width="1"/>
          <line x1="215" y1="0" x2="215" y2="265" stroke="rgba(216,180,108,0.15)" stroke-width="1"/>
          <circle cx="215" cy="115" r="3.5" fill="#D8B46C"/>
          <circle cx="148" cy="48" r="2.5" fill="rgba(147,183,255,0.75)"/>
        </svg>

        <div class="masthead-top">
          <span>I · ZEUS · DAILY AI DISPATCH</span>
          <span class="masthead-top-right">${escHtml(issueCode)} · BEIJING 08:00</span>
        </div>

        <div class="masthead-main">
          <div class="brand-col">
            <h1 class="brand-title">每日 AI 晨报</h1>
            <div class="brand-sub">Curated Morning Intelligence · Powered by ${escHtml(digest.modelLabel)}</div>
          </div>
          <div class="date-col">
            <div class="date-big">${escHtml(digest.dateDisplayZh)}</div>
            <div class="date-sub">${escHtml(digest.weekdayZh)} · 盘点 ${escHtml(digest.prevDateDisplayZh)} 全网</div>
          </div>
        </div>

        <div class="thesis-bar">
          <span class="thesis-label">今日风向</span>
          <p class="thesis-text">${escHtml(digest.editionThesis)}</p>
        </div>
      </header>

      ${metricsHtml}

      <div class="sheet-body">
        <section class="lead-card">
          <div class="lead-eyebrow">
            <span class="lead-kicker">LEAD STORY · 头版焦点</span>
            <span class="cat-pill ${leadCatCls}">${escHtml(digest.lead.category)}</span>
            <span class="lead-org">${escHtml(digest.lead.tag)}</span>
          </div>
          <h2 class="lead-title">${escHtml(digest.lead.title)}</h2>
          <p class="lead-summary">${escHtml(digest.lead.summary)}</p>
          ${digest.lead.takeaway ? `<div class="lead-takeaway"><strong>关键影响</strong>${escHtml(digest.lead.takeaway)}</div>` : ""}
          <div class="lead-source">来源 · ${escHtml(leadSrc)}</div>
        </section>

        <div class="section-bar">
          <h2 class="section-title">核心快讯 · KEY DISPATCHES</h2>
          <span class="section-sub">精选 ${digest.dispatches.length} 则 · Google Search 实时核验</span>
        </div>

        <div class="dispatch-list">
          ${dispatchesHtml}
        </div>

        ${insightHtml}
      </div>

      <footer class="colophon">
        <span>I · ZEUS 雷霆内殿编撰 · ${escHtml(digest.modelLabel)}</span>
        <span class="colophon-right">飞书回复「原文」获取全部直达链接</span>
      </footer>
    </div>
  </main>
</body>
</html>`;
}

export function formatBriefingLinksMarkdown(digest) {
  if (!digest || !digest.lead) {
    return "尚未生成今日 AI 晨报，回复「AI早报」可立即生成。";
  }
  const lines = [
    `**【每日 AI 晨报原文索引 · ${digest.dayKey}】**`,
    `> 盘点 ${digest.prevDayKey} 全网动态 · ${digest.modelLabel}`,
    "",
  ];
  const leadLink = digest.lead.url ? `[${digest.lead.title}](${digest.lead.url})` : digest.lead.title;
  lines.push(`**头版** · ${leadLink}（${digest.lead.sourceName}）`);
  for (let i = 0; i < (digest.dispatches || []).length; i++) {
    const it = digest.dispatches[i];
    const link = it.url ? `[${it.title}](${it.url})` : it.title;
    lines.push(`${i + 1}. [${it.category}] ${link}（${it.sourceName}）`);
  }
  return lines.join("\n");
}

export function formatBriefingLinksPlainText(digest) {
  if (!digest || !digest.lead) {
    return "尚未生成今日 AI 晨报，回复「AI早报」可立即生成。";
  }
  const lines = [
    `【每日 AI 晨报原文索引 · ${digest.dayKey}】`,
    `盘点 ${digest.prevDayKey} 全网动态 · ${digest.modelLabel || digest.model || ""}`,
    "",
    `头版 · ${digest.lead.title}（${digest.lead.sourceName}）`,
  ];
  if (digest.lead.url) lines.push(digest.lead.url);
  for (let i = 0; i < (digest.dispatches || []).length; i++) {
    const it = digest.dispatches[i];
    lines.push(`${i + 1}. [${it.category}] ${it.title}（${it.sourceName}）`);
    if (it.url) lines.push(it.url);
  }
  return lines.join("\n");
}

export function resolveHeadlessBrowserBin() {
  const envBin = String(process.env.ZEUS_CHROMIUM_BIN || "").trim();
  if (envBin && fs.existsSync(envBin)) return { bin: envBin, isHeadlessShell: /headless_shell|chrome-headless-shell/i.test(envBin) };

  if (process.platform === "linux") {
    for (const linuxBin of [
      "/opt/google/chrome/chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/google-chrome",
    ]) {
      if (fs.existsSync(linuxBin)) return { bin: linuxBin, isHeadlessShell: false };
    }
  }

  const cacheBase = path.join(os.homedir(), "Library", "Caches", "ms-playwright");
  try {
    if (fs.existsSync(cacheBase)) {
      const dirs = fs.readdirSync(cacheBase).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse();
      for (const d of dirs) {
        for (const sub of ["chrome-headless-shell-mac-arm64", "chrome-headless-shell-mac-x64"]) {
          const cand = path.join(cacheBase, d, sub, "chrome-headless-shell");
          if (fs.existsSync(cand)) return { bin: cand, isHeadlessShell: true };
        }
      }
      const fullDirs = fs.readdirSync(cacheBase).filter((d) => d.startsWith("chromium-")).sort().reverse();
      for (const d of fullDirs) {
        for (const sub of [
          "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
          "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
        ]) {
          const cand = path.join(cacheBase, d, sub);
          if (fs.existsSync(cand)) return { bin: cand, isHeadlessShell: false };
        }
      }
    }
  } catch {
    // fall through
  }

  const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  if (fs.existsSync(systemChrome)) return { bin: systemChrome, isHeadlessShell: false };
  return null;
}

function httpGetJson(url, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy(new Error("CDP json timeout"));
    });
    req.on("error", reject);
  });
}

function createCdpClient(wsUrl, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    let settled = false;

    const openTimer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error("CDP WebSocket connect timeout"));
      }
    }, Math.min(8000, timeoutMs));
    if (openTimer.unref) openTimer.unref();

    ws.addEventListener("open", () => {
      clearTimeout(openTimer);
      if (settled) return;
      settled = true;
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const id = nextId++;
            const t = setTimeout(() => {
              pending.delete(id);
              rej(new Error(`CDP ${method} timeout`));
            }, timeoutMs);
            if (t.unref) t.unref();
            pending.set(id, { res, rej, t });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() {
          for (const [, p] of pending) {
            clearTimeout(p.t);
            p.rej(new Error("CDP closed"));
          }
          pending.clear();
          try { ws.close(); } catch {}
        },
      });
    });

    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data || ""));
      } catch {
        return;
      }
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        clearTimeout(p.t);
        if (msg.error) {
          p.rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          p.res(msg.result);
        }
      }
    });

    ws.addEventListener("error", () => {
      clearTimeout(openTimer);
      if (!settled) {
        settled = true;
        reject(new Error("CDP WebSocket error"));
      }
    });
  });
}

export async function renderHtmlToPng(
  html,
  outputPngPath,
  { width = 780, deviceScaleFactor = 2, timeoutMs = 25000 } = {}
) {
  const browser = resolveHeadlessBrowserBin();
  if (!browser) {
    throw new Error("未找到本机 Chromium / Chrome 渲染引擎");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-ai-briefing-"));
  const htmlPath = path.join(tmpDir, "briefing.html");
  const profileDir = path.join(tmpDir, "profile");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(htmlPath, html, "utf8");

  const args = [
    browser.isHeadlessShell ? "--headless" : "--headless=new",
    "--remote-debugging-port=0",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--hide-scrollbars",
    "--mute-audio",
    ...(process.platform === "linux"
      ? ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
      : []),
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},1200`,
    "about:blank",
  ];

  const spawnEnv = { ...process.env };
  if (process.platform === "linux") {
    spawnEnv.HOME = tmpDir;
    spawnEnv.XDG_CONFIG_HOME = tmpDir;
    let cacheDir = tmpDir;
    const dataDir = String(process.env.ZEUS_DATA_DIR || "").trim();
    if (dataDir) {
      try {
        const persistentCache = path.join(dataDir, ".cache");
        fs.mkdirSync(persistentCache, { recursive: true });
        cacheDir = persistentCache;
      } catch {
        cacheDir = tmpDir;
      }
    }
    spawnEnv.XDG_CACHE_HOME = cacheDir;
  }

  const child = spawn(browser.bin, args, {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnv,
  });

  let cdp = null;
  try {
    const port = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error(`Headless Chromium startup timeout: ${stderrBuf.slice(0, 200)}`));
        }
      }, 10000);
      if (timer.unref) timer.unref();

      const check = (chunk) => {
        stderrBuf += chunk.toString("utf8");
        const m = stderrBuf.match(/DevTools listening on ws:\/\/(?:127\.0\.0\.1|localhost):(\d+)\//);
        if (m && !done) {
          done = true;
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      };
      child.stderr.on("data", check);
      child.stdout.on("data", check);
      child.once("error", (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(err);
        }
      });
      child.once("exit", (code) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(new Error(`Headless Chromium exited early (${code}): ${stderrBuf.slice(0, 200)}`));
        }
      });
    });

    // Discover page WebSocket target
    let pageWsUrl = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`, 2000);
        const page = Array.isArray(list) ? list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) : null;
        if (page) {
          pageWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry briefly
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!pageWsUrl) {
      throw new Error("未获取到 Chromium 渲染页面句柄");
    }

    cdp = await createCdpClient(pageWsUrl, timeoutMs);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: 1200,
      deviceScaleFactor,
      mobile: false,
    });
    await cdp.send("Page.navigate", { url: `file://${htmlPath}` });

    // Wait for DOM complete + fonts ready + layout settle
    const measured = await cdp.send("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (document.readyState !== 'complete') {
          await new Promise((r) => window.addEventListener('load', r, { once: true }));
        }
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const root = document.getElementById('poster-root') || document.body;
        const rect = root.getBoundingClientRect();
        const scrollH = Math.max(Math.ceil(rect.height), document.documentElement.scrollHeight);
        return { width: Math.ceil(rect.width), height: scrollH };
      })()`,
    });

    const exactHeight = Math.max(600, Math.min(4800, Number(measured?.result?.value?.height || 1500)));
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width,
      height: exactHeight,
      deviceScaleFactor,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 80));

    const shot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });

    if (!shot?.data) {
      throw new Error("Chromium 截图返回空数据");
    }
    const buf = Buffer.from(shot.data, "base64");
    fs.mkdirSync(path.dirname(outputPngPath), { recursive: true });
    const tmpOut = `${outputPngPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpOut, buf);
    fs.renameSync(tmpOut, outputPngPath);

    return {
      ok: true,
      outputPath: outputPngPath,
      widthPx: width * deviceScaleFactor,
      heightPx: exactHeight * deviceScaleFactor,
      cssWidth: width,
      cssHeight: exactHeight,
      sizeKb: Math.max(1, Math.round(buf.length / 1024)),
    };
  } finally {
    if (cdp) {
      try {
        await Promise.race([
          cdp.send("Browser.close").catch(() => {}),
          new Promise((r) => setTimeout(r, 250)),
        ]);
      } catch {}
      try { cdp.close(); } catch {}
    }
    if (child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }
    try { child.kill("SIGKILL"); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

export async function renderHtmlToPdf(
  html,
  outputPdfPath,
  { timeoutMs = 30000 } = {}
) {
  const browser = resolveHeadlessBrowserBin();
  if (!browser) {
    throw new Error("未找到本机 Chromium / Chrome 渲染引擎");
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-doc-pdf-"));
  const htmlPath = path.join(tmpDir, "document.html");
  const profileDir = path.join(tmpDir, "profile");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(htmlPath, html, "utf8");

  const args = [
    browser.isHeadlessShell ? "--headless" : "--headless=new",
    "--remote-debugging-port=0",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--hide-scrollbars",
    "--mute-audio",
    ...(process.platform === "linux"
      ? ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
      : []),
    `--user-data-dir=${profileDir}`,
    "--window-size=1024,1400",
    "about:blank",
  ];

  const spawnEnv = { ...process.env };
  if (process.platform === "linux") {
    spawnEnv.HOME = tmpDir;
    spawnEnv.XDG_CONFIG_HOME = tmpDir;
    let cacheDir = tmpDir;
    const dataDir = String(process.env.ZEUS_DATA_DIR || "").trim();
    if (dataDir) {
      try {
        const persistentCache = path.join(dataDir, ".cache");
        fs.mkdirSync(persistentCache, { recursive: true });
        cacheDir = persistentCache;
      } catch {
        cacheDir = tmpDir;
      }
    }
    spawnEnv.XDG_CACHE_HOME = cacheDir;
  }

  const child = spawn(browser.bin, args, {
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: spawnEnv,
  });

  let cdp = null;
  try {
    const port = await new Promise((resolve, reject) => {
      let stderrBuf = "";
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error(`Headless Chromium PDF startup timeout: ${stderrBuf.slice(0, 200)}`));
        }
      }, 10000);
      if (timer.unref) timer.unref();

      const check = (chunk) => {
        stderrBuf += chunk.toString("utf8");
        const m = stderrBuf.match(/DevTools listening on ws:\/\/(?:127\.0\.0\.1|localhost):(\d+)\//);
        if (m && !done) {
          done = true;
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      };
      child.stderr.on("data", check);
      child.stdout.on("data", check);
      child.once("error", (err) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(err);
        }
      });
      child.once("exit", (code) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          reject(new Error(`Headless Chromium exited early (${code}): ${stderrBuf.slice(0, 200)}`));
        }
      });
    });

    let pageWsUrl = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        const list = await httpGetJson(`http://127.0.0.1:${port}/json/list`, 2000);
        const page = Array.isArray(list) ? list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) : null;
        if (page) {
          pageWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // retry briefly
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    if (!pageWsUrl) {
      throw new Error("未获取到 Chromium PDF 渲染页面句柄");
    }

    cdp = await createCdpClient(pageWsUrl, timeoutMs);
    await cdp.send("Page.enable");
    await cdp.send("Page.navigate", { url: `file://${htmlPath}` });

    await cdp.send("Runtime.evaluate", {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (document.readyState !== 'complete') {
          await new Promise((r) => window.addEventListener('load', r, { once: true }));
        }
        if (document.fonts && document.fonts.ready) {
          await document.fonts.ready;
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return true;
      })()`,
    });

    const pdfRes = await cdp.send("Page.printToPDF", {
      printBackground: true,
      preferCSSPageSize: true,
    });
    if (!pdfRes?.data) {
      throw new Error("Chromium printToPDF 返回空数据");
    }
    const buf = Buffer.from(pdfRes.data, "base64");
    fs.mkdirSync(path.dirname(outputPdfPath), { recursive: true });
    const tmpOut = `${outputPdfPath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpOut, buf);
    fs.renameSync(tmpOut, outputPdfPath);

    return {
      ok: true,
      outputPath: outputPdfPath,
      sizeBytes: buf.length,
      sizeKb: Math.max(1, Math.round(buf.length / 1024)),
    };
  } finally {
    if (cdp) {
      try {
        await Promise.race([
          cdp.send("Browser.close").catch(() => {}),
          new Promise((r) => setTimeout(r, 250)),
        ]);
      } catch {}
      try { cdp.close(); } catch {}
    }
    if (child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
    }
    try { child.kill("SIGKILL"); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

async function callLocalAiStudioFallback({ model, systemInstruction, prompt, timeoutMs = 90000 }) {
  const searchModel = model.endsWith("-search") ? model : `${model}-search`;
  const t0 = Date.now();
  const localEndpoint = String(process.env.OLYMPUS_LOCAL_IMAGE_API_URL || "http://127.0.0.1:2048/v1/chat/completions").trim();
  const resp = await fetch(localEndpoint, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: searchModel,
      temperature: 0.25,
      max_tokens: 6144,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: prompt },
      ],
    }),
  });
  const raw = await resp.text();
  if (!resp.ok) {
    throw new Error(`本机 AIStudio2API HTTP ${resp.status}: ${raw.slice(0, 160)}`);
  }
  const json = JSON.parse(raw);
  const text = String(json?.choices?.[0]?.message?.content || "").trim();
  return {
    ok: Boolean(text),
    model: searchModel,
    provider: "local-aistudio2api",
    latencyMs: Math.max(1, Date.now() - t0),
    text,
    groundingChunks: [],
  };
}

export function pruneOldBriefingFiles(filesDir, keepDays = 14) {
  try {
    const files = fs.readdirSync(filesDir)
      .filter((f) => /^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(f))
      .sort()
      .reverse();
    for (const f of files.slice(keepDays)) {
      try { fs.unlinkSync(path.join(filesDir, f)); } catch {}
    }
  } catch {
    // non-fatal
  }
}

export async function generateDailyAiBriefing({
  now = new Date(),
  model = "",
  generateFn = null,
  renderFn = null,
  filesDir = ZEUS_FILES_DIR,
  persistKv = true,
} = {}) {
  const cfg = getAiDailyConfig();
  const targetModel = /^[a-zA-Z0-9._:-]{2,64}$/.test(String(model || "").trim())
    ? String(model).trim()
    : cfg.model;

  const promptPack = buildDailyAiBriefingPrompt({ now });
  const providerFn = typeof generateFn === "function" ? generateFn : customGenerateProvider;

  let genRes = null;
  let primaryErr = "";

  if (providerFn) {
    try {
      const r = await providerFn({
        model: targetModel,
        prompt: promptPack.prompt,
        systemInstruction: promptPack.systemInstruction,
        googleSearch: true,
        maxOutputTokens: 8192,
        temperature: 0.25,
        thinkingLevel: "MEDIUM",
        timeoutMs: 105000,
      });
      if (r?.ok && String(r.text || "").trim()) {
        genRes = { ...r, provider: r.provider || "outpost-la" };
      } else {
        primaryErr = String(r?.error || "LA 哨所返回空内容");
      }
    } catch (err) {
      primaryErr = String(err?.message || err);
    }
  } else {
    primaryErr = "未注册 LA 哨所生成通路";
  }

  if (!genRes && typeof generateFn !== "function" && process.env.OLYMPUS_BUS_ISOLATED_TEST !== "1") {
    try {
      genRes = await callLocalAiStudioFallback({
        model: targetModel,
        systemInstruction: promptPack.systemInstruction,
        prompt: promptPack.prompt,
      });
    } catch (fallbackErr) {
      throw new Error(`生成每日 AI 晨报失败（主通道: ${primaryErr}；本机兜底: ${fallbackErr?.message || fallbackErr}）`);
    }
  }

  if (!genRes || !String(genRes.text || "").trim()) {
    throw new Error(`生成每日 AI 晨报失败: ${primaryErr || "返回为空"}`);
  }

  const digest = parseBriefingJson(genRes.text, genRes.groundingChunks || [], {
    todayParts: promptPack.todayParts,
    prevParts: promptPack.prevParts,
    weekdayZh: promptPack.weekdayZh,
    issueNo: promptPack.issueNo,
    model: genRes.model || targetModel,
    provider: genRes.provider || "outpost-la",
    latencyMs: genRes.latencyMs || 0,
  });

  const html = renderDailyAiBriefingHtml(digest);
  const fileName = `ai_daily_${digest.dayKey}.png`;
  const absPath = path.join(filesDir, fileName);
  const renderer = typeof renderFn === "function" ? renderFn : renderHtmlToPng;
  const renderInfo = await renderer(html, absPath, { width: 780, deviceScaleFactor: 2 });

  const record = {
    ...digest,
    fileName,
    absPath,
    widthPx: renderInfo.widthPx,
    heightPx: renderInfo.heightPx,
    sizeKb: renderInfo.sizeKb,
  };

  if (persistKv) {
    setZeusKv("ai_daily_latest", record);
    const prevHist = getZeusKv("ai_daily_history", []);
    const nextHist = [
      {
        dayKey: record.dayKey,
        prevDayKey: record.prevDayKey,
        headline: record.lead.title,
        model: record.model,
        fileName: record.fileName,
        sizeKb: record.sizeKb,
        generatedAt: record.generatedAt,
      },
      ...(Array.isArray(prevHist) ? prevHist.filter((h) => h?.dayKey !== record.dayKey) : []),
    ].slice(0, 7);
    setZeusKv("ai_daily_history", nextHist);
    pruneOldBriefingFiles(filesDir, 14);
  }

  return record;
}
