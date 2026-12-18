/**
 * I · ZEUS — Wing II: AQUILA 5-Channel Zero-Ban Intelligence Radar
 * Consolidates former IV · ARTEMIS hunting duties directly under Zeus:
 *  - 5 Sources: Telegram Public Stream, X/Frontier AI Stream, Linux.do RSS, Idcflare RSS, Web SHA-256 / ArXiv 3DGS
 *  - Stage 1 (0-Token Gate): Full-body SHA-256 change check + deterministic covenant keyword filter
 *  - Stage 2 (Aquila Scout Lite): Optional max_tokens:180 summary & community sentiment distillation (graceful regex fallback if no API key yet)
 */
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { sendFeishuTextMessage } from "./feishu-bridge.mjs";
import { isCurrentlyInDnd, sendMacSystemNotification } from "./herald.mjs";
import { callZeusChatCompletion, rawHttpJsonRequest } from "./llm-router.mjs";
import { getZeusKv, setZeusKv, zeusDb } from "./store.mjs";

let scanInProgress = false;

function decodeXmlEntities(str) {
  return String(str || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/(?:Article|Comments)\s+URL:\s*https?:\/\/\S+/gi, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(?:Points|Comments):\s*\d+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractXmlUrl(raw, fallbackUrl = "") {
  const cleaned = String(raw || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#38;/g, "&")
    .trim();
  if (/^https?:\/\/\S+$/i.test(cleaned)) return cleaned;
  return fallbackUrl;
}

export function parseFeedItems(rawXmlOrHtml, sourceId, baseUrl) {
  const text = String(rawXmlOrHtml || "");
  const items = [];

  if (/^\s*[{]/.test(text)) {
    try {
      const topics=JSON.parse(text)?.topic_list?.topics;
      if (Array.isArray(topics)) return topics.filter(t=>t.title && Number.isInteger(t.id)).slice(0,14)
        .map(t=>({title:t.title,url:new URL('/t/'+(t.slug||'topic')+'/'+t.id,baseUrl).href,snippet:String(t.excerpt||'').slice(0,320)}));
    } catch {}
  }
  // 1. RSS <item>
  const rssMatches = text.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const block of rssMatches.slice(0, 14)) {
    const title = decodeXmlEntities((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    const rawLink = (block.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1]
      || (block.match(/<guid[^>]*isPermaLink=["']?true["']?[^>]*>([\s\S]*?)<\/guid>/i) || [])[1]
      || "";
    const link = extractXmlUrl(rawLink, baseUrl);
    const desc = decodeXmlEntities((block.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] || "");
    const catRaw = decodeXmlEntities((block.match(/<category[^>]*>([\s\S]*?)<\/category>/i) || [])[1] || "");
    const catHint = /^carpool$/i.test(catRaw) ? "[拼车] " : (/^trade$/i.test(catRaw) ? "[交易] " : (/^review$/i.test(catRaw) ? "[测评] " : ""));
    if (title) items.push({ title, url: link, snippet: `${catHint}${desc}`.slice(0, 320), categoryTag: catRaw });
  }
  if (items.length > 0) return items;

  // 2. Atom <entry> (e.g. ArXiv API)
  const atomMatches = text.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const block of atomMatches.slice(0, 12)) {
    const title = decodeXmlEntities((block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    const linkMatch = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)
      || block.match(/<link[^>]*href=["']([^"']+)["']/i)
      || block.match(/<id[^>]*>([\s\S]*?)<\/id>/i);
    const summary = decodeXmlEntities((block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || [])[1] || "");
    const link = extractXmlUrl(linkMatch ? linkMatch[1] : "", baseUrl);
    if (title) items.push({ title, url: link, snippet: summary.slice(0, 320) });
  }
  if (items.length > 0) return items;

  // 3. Telegram public web preview (https://t.me/s/...)
  if (sourceId === "telegram" || baseUrl.includes("t.me/s/")) {
    const tgBlocks = text.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/gi) || [];
    for (const b of tgBlocks.slice(-10)) {
      const clean = decodeXmlEntities(b);
      if (clean.length > 10) {
        items.push({
          title: clean.slice(0, 68),
          url: baseUrl,
          snippet: clean.slice(0, 300),
        });
      }
    }
  }

  return items;
}

function extractPriceOrMetricBadge(text, sourceId) {
  const s = String(text || "");
  const priceMatch = s.match(/(\$\s*\d+(?:\.\d+)?\s*(?:\/\s*(?:mo|yr|hr|quarter|year|month))?|¥\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*刀)/i);
  if (priceMatch) return priceMatch[1].replace(/\s+/g, "");
  const arxivMatch = s.match(/arxiv\.org\/abs\/(\d{4}\.\d{4,5})/i);
  if (arxivMatch) return `ArXiv ${arxivMatch[1]}`;
  if (/2c4g|4c8g|a100|h100/i.test(s)) {
    const spec = (s.match(/\b(2c4g|4c8g|1c2g|a100|h100|cn2\s*gia|9929)\b/i) || [])[1];
    if (spec) return spec.toUpperCase();
  }
  return sourceId === "web_sha256" ? "新卷异动" : "巡狩命中";
}

const HARD_DROP_MEDIA_CLOUD_RE = /(pikpak|netflix|奈飞|spotify|声破天|youtube\s*(?:家庭|premium|会员|拼车)|apple\s*one|disney\+?|hbo|icloud\+?|百度网盘|夸克网盘|115网盘|迅雷|爱奇艺|腾讯视频|优酷|b站大会员|哔哩哔哩大会员|duolingo|多邻国|office\s*365|steam\s*家庭|任天堂|nso)/i;
const HARD_DROP_SEEKING_RE = /(\[?\s*人找车\s*\]?|求车|求拼|求拉|求上车|求购|求推荐|求个|收个|收一台|收鸡|问一下|请问|求助|怎么买|怎么选|有没有.{0,12}车主|哪家好)/i;
const HARD_OFFER_OVERRIDE_RE = /(发车|车找人|补人|缺\s*\d+\s*人|老车补|明盘出|特价|补货|闪购|优惠码|测评|评测|实测|教程|攻略)/i;
const HARD_DROP_FLUFF_RE = /(中奖了|抽中了|晒一下|装的\s*arch)/i;
const CANDIDATE_SIGNAL_RE = /(家宽|双\s*isp|原生\s*ip|住宅\s*ip|静态\s*ip|cn2\s*gia|9929|cmin2|ovh|racknerd|vps|神鸡|传家宝|特价|补货|闪购|年付|优惠码|测评|评测|融合怪|解锁|发车|车找人|补人|拼车|carpool|claude|gemini|chatgpt|openai|anthropic|cursor|codex|ultra|低价|充值|羊毛|白嫖|赠金|额度|教育优惠|土区|尼区|印区|巴区|订阅|2c4g|a100)/i;

const HN_CANDIDATE_SIGNAL_RE = /\b(ai|llm|agent|agents|claude|anthropic|gemini|google\s*ai|openai|gpt|chatgpt|codex|cursor|mcp|3dgs|gaussian\s*splat|nerf|gpu|cuda|vram|vps|self[- ]hosted|open[- ]source|free\s*tier|api\s*credit|inference|local\s*model|llama|qwen|deepseek)\b/i;
const HN_DROP_NOISE_RE = /^(ask\s*hn:\s*who\s*is\s*hiring|who\s*wants\s*to\s*be\s*hired|launch\s*hn:|tell\s*hn:)/i;

export function preFilterAquilaItem(item, covenants, { sourceId = "", feedUrl = "" } = {}) {
  const title = String(item?.title || "").trim();
  const snippet = String(item?.snippet || "").trim();
  const cat = String(item?.categoryTag || "").trim();
  const hay = `${title} ${snippet} ${cat}`;

  if (!title) return { passed: false, reason: "empty_title" };

  const isHn = /hnrss\.org/i.test(String(feedUrl || "")) || (sourceId === "web_sha256" && /news\.ycombinator\.com|hnrss/i.test(`${feedUrl} ${item?.url || ""}`));
  if (isHn) {
    if (HN_DROP_NOISE_RE.test(title)) {
      return { passed: false, reason: "drop_hn_meta_or_hiring" };
    }
    const m = hay.match(HN_CANDIDATE_SIGNAL_RE);
    if (m) {
      return { passed: true, term: m[0], bucket: "research_ai", judgeMode: "hn_frontier" };
    }
    return { passed: false, reason: "drop_hn_offtopic" };
  }

  if (HARD_DROP_MEDIA_CLOUD_RE.test(hay)) {
    return { passed: false, reason: "drop_media_or_cloud_carpool" };
  }
  if (HARD_DROP_SEEKING_RE.test(title) && !HARD_OFFER_OVERRIDE_RE.test(title)) {
    return { passed: false, reason: "drop_seeking_or_question" };
  }
  if (HARD_DROP_FLUFF_RE.test(hay) && !/(教程|攻略|优惠码|领取方法|活动链接)/i.test(hay)) {
    return { passed: false, reason: "drop_fluff_post" };
  }

  const matchedCovenant = matchAgainstCovenants(item, covenants);
  if (matchedCovenant.matched) {
    return { passed: true, term: matchedCovenant.term, bucket: matchedCovenant.bucket, judgeMode: "deal_hunter" };
  }
  const sig = hay.match(CANDIDATE_SIGNAL_RE);
  if (sig) {
    return { passed: true, term: sig[0], bucket: "compute_lane", judgeMode: "deal_hunter" };
  }
  return { passed: false, reason: "no_signal_match" };
}

const AQUILA_JUDGE_SYSTEM_PROMPT = [
  "你是 OLYMPUS ZEUS 金鹰情报的严苛把关裁判。主人极度反感无脑刷屏，宁缺毋滥。",
  "只有严格符合以下两类【高时效、有明确可行动价值】的内容才允许给 score>=8 且 push=true：",
  "1. 优质 VPS 与家宽（vps_deal / vps_review / carpool）：美西/日新等双ISP家宽或原生IP正规发车/直售、大厂或口碑商家特价VPS/神鸡补货/闪购好价、新推出VPS的真实硬核测评（须含线路/延迟/IP解锁/性能实测，非空泛广告）。",
  "2. AI 订阅与额度低价羊毛（ai_deal / carpool）：Claude / Gemini / ChatGPT / Cursor / Codex 的官方促销、限时低价/区域差价充值实操、免费赠金/额度白嫖方法、正规可上车拼车发车。",
  "以下内容一律判 category='drop'、score<=4、push=false：",
  "- [人找车]/求购/问价/求助/求推荐；",
  "- 网盘或影音/游戏拼车（PikPak/Netflix/Spotify/百度网盘等）；",
  "- 纯闲聊、吐槽、后悔贴、模型主观对比排行、问邮箱/风控感想、中奖炫耀、装系统日记；",
  "- 缺乏具体价格/配置/优惠路径/实测数据的水贴，或明显盗刷黑卡/诈骗高风险贴。",
  "仅输出单行合法 JSON，严禁多余文字：",
  "{\"score\":0-10整数,\"push\":true或false,\"category\":\"vps_deal|vps_review|ai_deal|carpool|drop\",\"tag\":\"<=14字核心价位或卖点\",\"note\":\"<=48字中文核心价值或拒推原因\"}",
].join("\n");

const HN_FRONTIER_JUDGE_SYSTEM_PROMPT = [
  "你是 OLYMPUS ZEUS 金鹰情报的 Hacker News 极客精选裁判。主人是 math/3D重建科研背景兼 AI 应用/Agent 爱好者，极度反感刷屏，每天只看最顶尖的 0-2 条真正重磅干货。",
  "只有严格满足以下之一才允许给 score>=8 且 push=true：",
  "1. 主流大模型/AI 平台突发重磅发布、大降价或大厂免费开发者额度（Claude / Gemini / OpenAI / DeepSeek / Qwen 等）；",
  "2. 现象级免费开源 AI 工具、Agent 框架、本地推理或 3DGS/三维视觉/自托管神器（有明确实用价值，能直接拿来用）；",
  "3. 极具含金量的 AI 工程/算力硬核实测或颠覆性技术突破。",
  "以下内容一律判 category='drop'、score<=5、push=false：",
  "- 行业八卦、融资/裁员/官司新闻、政治监管争议、常规观点随笔或个人博客吐槽；",
  "- 小众语言/冷门库常规小版本更新、普通 Show HN 玩具 Demo、招聘或社区闲聊。",
  "请务必将英文标题要点提炼成简明中文，仅输出单行合法 JSON，严禁多余文字：",
  "{\"score\":0-10整数,\"push\":true或false,\"category\":\"hn_frontier|ai_deal|drop\",\"tag\":\"<=14字中文亮点\",\"note\":\"<=48字中文说明为何值得看或拒推原因\"}",
].join("\n");

const CATEGORY_LABELS = {
  vps_deal: "VPS特价",
  vps_review: "新机测评",
  ai_deal: "AI羊毛",
  carpool: "家宽/AI发车",
  hn_frontier: "HN极客精选",
};

export async function evaluateAquilaItemWithLlm(
  item,
  { sourceLabel = "", judgeMode = "deal_hunter", callLlmFn = callZeusChatCompletion } = {}
) {
  const sysPrompt = judgeMode === "hn_frontier" ? HN_FRONTIER_JUDGE_SYSTEM_PROMPT : AQUILA_JUDGE_SYSTEM_PROMPT;
  const allowedCats = judgeMode === "hn_frontier"
    ? ["hn_frontier", "ai_deal", "drop"]
    : ["vps_deal", "vps_review", "ai_deal", "carpool", "drop"];
  try {
    const llmRes = await callLlmFn({
      tier: "aquila",
      maxTokens: 1500,
      temperature: 0.1,
      messages: [
        { role: "system", content: sysPrompt },
        {
          role: "user",
          content: `来源: ${sourceLabel || "社区"}\n标题: ${String(item?.title || "").slice(0, 140)}\n摘要: ${String(item?.snippet || "").slice(0, 320)}`,
        },
      ],
    });
    const raw = String(llmRes?.content || "");
    const jMatch = raw.match(/\{[\s\S]*\}/);
    if (!jMatch) {
      return { ok: false, keepInPanel: false, shouldPush: false, score: 0, reason: "judge_unparseable" };
    }
    const obj = JSON.parse(jMatch[0]);
    const score = Math.max(0, Math.min(10, Math.round(Number(obj?.score ?? 0))));
    const rawCat = String(obj?.category || "drop").trim().toLowerCase();
    const category = allowedCats.includes(rawCat) ? rawCat : "drop";
    const pushFlag = obj?.push === true;
    const tag = String(obj?.tag || "").trim().slice(0, 18);
    const note = String(obj?.note || "").trim().slice(0, 76);

    const shouldPush = score >= 8 && pushFlag && category !== "drop";
    const keepInPanel = shouldPush || (score >= 6 && category !== "drop");
    return {
      ok: true,
      score,
      category,
      categoryLabel: CATEGORY_LABELS[category] || "精选",
      shouldPush,
      keepInPanel,
      tag,
      note,
    };
  } catch (err) {
    // Hard anti-spam rule: NEVER fall back to blind Feishu push when LLM judge fails!
    return {
      ok: false,
      keepInPanel: false,
      shouldPush: false,
      score: 0,
      reason: String(err?.message || "judge_error").slice(0, 120),
    };
  }
}

let searchRadarProvider = null;
export function setAquilaSearchRadarProvider(fn) {
  searchRadarProvider = typeof fn === "function" ? fn : null;
}

const GEMINI_RADAR_INTERVAL_MS = 4 * 60 * 60 * 1000;
const GEMINI_RADAR_FORCE_MIN_MS = 10 * 60 * 1000;

export async function fetchGeminiSearchRadarItems(
  feedUrl,
  {
    force = false,
    nowMs = Date.now(),
    searchRadarFn = searchRadarProvider,
  } = {}
) {
  if (process.env.ZEUS_OUTPOST_SERVICE === "1") {
    return { skipped: true, reason: "outpost_host_skips_loopback", items: [] };
  }
  if (typeof searchRadarFn !== "function") {
    return { skipped: true, reason: "radar_provider_unregistered", items: [] };
  }

  const lastRunMs = Number(getZeusKv("aquila_gemini_radar_last_ms", 0)) || 0;
  const minWait = force ? GEMINI_RADAR_FORCE_MIN_MS : GEMINI_RADAR_INTERVAL_MS;
  if (lastRunMs > 0 && nowMs - lastRunMs < minWait) {
    return { skipped: true, reason: "interval_cooldown", items: [] };
  }

  let model = "gemini-4-hydrogen";
  try {
    const parsed = new URL(feedUrl);
    const m = String(parsed.searchParams.get("model") || "").trim();
    if (/^[a-zA-Z0-9._:-]{2,64}$/.test(m)) model = m;
  } catch {
    // keep default gemini-4-hydrogen
  }

  const res = await searchRadarFn({ model });
  const recordStatus = (valid, statusCode, note = "") => {
    setZeusKv("aquila_http", {
      ...getZeusKv("aquila_http", {}),
      x_stream: {
        direct: statusCode,
        route: `la-gemini-search:${model}`,
        valid,
        final: statusCode,
        note,
        checkedAt: new Date(nowMs).toISOString(),
      },
    });
  };

  if (!res || res.ok !== true) {
    recordStatus(false, 0, String(res?.error || "radar_failed").slice(0, 120));
    return { skipped: true, reason: "radar_failed", items: [] };
  }

  setZeusKv("aquila_gemini_radar_last_ms", nowMs);
  const items = (Array.isArray(res.items) ? res.items : [])
    .filter((it) => it?.title && /^https?:\/\/\S+$/i.test(String(it?.url || "")))
    .slice(0, 8);
  recordStatus(true, 200, `items=${items.length} latency=${res.latencyMs || 0}ms`);
  return { skipped: false, items, rawForHash: JSON.stringify(items) };
}

export function formatMergedAquilaPushMessage(batch) {
  if (!Array.isArray(batch) || batch.length === 0) return "";
  if (batch.length === 1) {
    const it = batch[0];
    return [
      `【金鹰精选 · ${it.categoryLabel || "高优线报"} (${it.score}/10)】`,
      `• 标的：${it.title}`,
      `• 亮点：${it.priceTag} (${it.sourceLabel})`,
      `• 简评：${it.communityNote}`,
      `• 直达：${it.url}`,
    ].join("\n");
  }
  const lines = [`【金鹰精选 · 本轮严选 ${batch.length} 条高价值线报】`];
  batch.forEach((it, idx) => {
    lines.push(
      `${idx + 1}. [${it.categoryLabel || "精选"} · ${it.score}/10] ${it.title}`,
      `   ${it.priceTag} (${it.sourceLabel}) — ${it.communityNote}`,
      `   直达：${it.url}`
    );
  });
  return lines.join("\n");
}

function matchAgainstCovenants(item, covenants) {
  const hay = `${item.title} ${item.snippet} ${item.categoryTag || ""}`.toLowerCase();
  const groups = covenants?.keywords || [];
  for (const g of groups) {
    for (const term of g.terms || []) {
      const t = String(term || "").trim().toLowerCase();
      if (t && hay.includes(t)) {
        const isCompute = g.category.includes("算力") || /vps|ip|a100|gia|9929|ultra|claude|gemini|拼车|carpool|补货|ovh/i.test(t);
        return {
          matched: true,
          term,
          bucket: isCompute ? "compute_lane" : "research_ai",
        };
      }
    }
  }
  return { matched: false };
}

const feedHeaders={
  Accept:'application/rss+xml, application/atom+xml, application/xml;q=0.95, application/json;q=0.9, text/xml;q=0.85, text/html;q=0.6, */*;q=0.1',
  'Accept-Language':'zh-CN,zh;q=0.9,en;q=0.7',
  'User-Agent':'Olympus-Aquila/1.0 (personal RSS reader)'
};
// Explicit direct first request. Proxy credentials only enter curl through stdin.
export function fetchFeed(url, proxy, { maxBytes = 2100000, spawnFn = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error("invalid feed"));
    }
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password) {
      return reject(new Error("invalid feed"));
    }
    const args = [
      "-q", "--silent", "--max-time", "10", "--compressed", "--max-filesize", "2097152",
      "--noproxy", proxy ? "" : "*", "-w", "\n%{http_code}",
      ...Object.entries(feedHeaders).flatMap(([k, v]) => ["-H", `${k}: ${v}`]),
    ];
    if (proxy) {
      if (!/^(https?|socks5h?):\/\//i.test(proxy) || /[\s"\\]/.test(proxy)) {
        return reject(new Error("invalid proxy"));
      }
      args.push("--config", "-");
    }
    const proc = spawnFn("/usr/bin/curl", [...args, "--url", u.href], {
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let n = 0;
    let oversized = false;
    let aborted = false;
    const parts = [];
    proc.stdin?.on("error", () => {});
    try {
      proc.stdin?.end(proxy ? `proxy = "${proxy}"\n` : "");
    } catch {
      // ignore
    }
    proc.stdout?.on("data", (b) => {
      if (oversized || aborted) return;
      n += b.length;
      if (n > maxBytes) {
        oversized = true;
        aborted = true;
        try {
          proc.kill("SIGTERM");
        } catch {
          // ignore
        }
        return;
      }
      parts.push(b);
    });
    proc.on("error", (err) => {
      aborted = true;
      reject(err);
    });
    proc.on("close", (code, signal) => {
      if (oversized) {
        const err = new Error("feed_oversized");
        err.code = "FEED_OVERSIZED";
        return reject(err);
      }
      if (aborted || code !== 0 || signal) {
        const err = new Error(`feed unavailable (code=${code}, signal=${signal || "none"})`);
        err.code = "FEED_TRANSPORT_ERROR";
        return reject(err);
      }
      const data = Buffer.concat(parts).toString("utf8");
      const i = data.lastIndexOf("\n");
      if (i === -1) {
        const err = new Error("feed malformed status");
        err.code = "FEED_MALFORMED";
        return reject(err);
      }
      const statusCode = Number(data.slice(i + 1).trim());
      if (!Number.isFinite(statusCode)) {
        const err = new Error("feed malformed status");
        err.code = "FEED_MALFORMED";
        return reject(err);
      }
      resolve({ statusCode, raw: data.slice(0, i) });
    });
  });
}

const PROXY_FALLBACK_HOSTS = new Set(["linux.do", "idcflare.com", "rss.nodeseek.com"]);

export async function fetchAquilaSource(src, request = fetchFeed, proxy = process.env.AQUILA_PROXY_URL?.trim()) {
  let resp = null;
  let route = "direct";
  let direct = 0;
  let valid = false;
  const host = (() => {
    try {
      return new URL(src.feed_url).hostname.toLowerCase();
    } catch {
      return "";
    }
  })();
  const allowProxyFallback = Boolean(proxy && PROXY_FALLBACK_HOSTS.has(host));

  try {
    let directTransportFailed = false;
    try {
      resp = await request(src.feed_url, "");
      direct = Number(resp?.statusCode || 0);
    } catch (err) {
      if (err?.code === "FEED_OVERSIZED") {
        resp = null;
        return null;
      }
      directTransportFailed = true;
      direct = 0;
    }

    if (allowProxyFallback && (direct === 403 || directTransportFailed)) {
      route = "proxy";
      resp = await request(src.feed_url, proxy);
    }

    if (!resp || resp.statusCode < 200 || resp.statusCode >= 300 || !resp.raw) return null;
    if (PROXY_FALLBACK_HOSTS.has(host) && !/<(rss|feed|rdf:RDF)[\s>]|"topic_list"\s*:/i.test(resp.raw)) {
      return null;
    }
    valid = true;
    return resp;
  } catch {
    resp = null;
    return null;
  } finally {
    setZeusKv("aquila_http", {
      ...getZeusKv("aquila_http", {}),
      [src.source_id]: {
        direct,
        route,
        valid,
        final: resp?.statusCode || 0,
        checkedAt: new Date().toISOString(),
      },
    });
  }
}

export async function runAquilaSweep({
  force = false,
  onNewIntel = null,
  judgeFn = evaluateAquilaItemWithLlm,
  searchRadarFn = searchRadarProvider,
  sendFeishuFn = sendFeishuTextMessage,
  notifyMacFn = sendMacSystemNotification,
  isDndFn = isCurrentlyInDnd,
} = {}) {
  if (scanInProgress) return { ok: true, busy: true };
  scanInProgress = true;

  const sources = zeusDb.prepare("SELECT * FROM aquila_sources WHERE enabled = 1").all();
  const covenants = getZeusKv("aquila_covenants", { keywords: [] });
  const chronos = getZeusKv("chronos_config", { chords: { highPriorityIntel: true } });

  const rejectedList = Array.isArray(getZeusKv("aquila_rejected_hashes", []))
    ? getZeusKv("aquila_rejected_hashes", [])
    : [];
  const rejectedSet = new Set(rejectedList);
  let rejectedDirty = false;
  const rememberRejected = (hash) => {
    if (rejectedSet.has(hash)) return;
    rejectedSet.add(hash);
    rejectedList.push(hash);
    rejectedDirty = true;
  };

  let newHitsCount = 0;
  let scannedTotal = 0;
  let blockedZeroToken = 0;
  let judgeRejectedCount = 0;
  const pushBatch = [];

  try {
    for (const src of sources) {
      const nowIso = new Date().toISOString();
      let parsedItems = null;
      let bodyHash = "";

      if (String(src.feed_url || "").startsWith("gemini-search://")) {
        const radarRes = await fetchGeminiSearchRadarItems(src.feed_url, { force, searchRadarFn });
        if (radarRes.skipped) continue;
        parsedItems = radarRes.items;
        bodyHash = crypto.createHash("sha256").update(radarRes.rawForHash || "").digest("hex");
      } else {
        // Preserve the original desktop transport for unrelated feeds.
        let resp;
        if (process.env.ZEUS_OUTPOST_SERVICE === "1" || ["linux_do", "idcflare", "nodeseek"].includes(src.source_id)) {
          resp = await fetchAquilaSource(src);
        } else {
          try { resp = await rawHttpJsonRequest({url:src.feed_url,method:'GET',headers:feedHeaders,timeoutMs:10000}); }
          catch { continue; }
          if (!resp?.raw || resp.statusCode < 200 || resp.statusCode >= 300) continue;
        }
        if (!resp) continue;

        bodyHash = crypto.createHash("sha256").update(resp.raw).digest("hex");

        // Stage 1A: Pure SHA-256 unchanged short-circuit (0 Tokens!)
        if (!force && src.last_sha256 && src.last_sha256 === bodyHash) {
          zeusDb.prepare(`
            UPDATE aquila_sources
            SET raw_scanned = raw_scanned + 1,
                zero_token_blocked = zero_token_blocked + 1,
                last_checked_at = ?
            WHERE source_id = ?
          `).run(nowIso, src.source_id);
          scannedTotal += 1;
          blockedZeroToken += 1;
          continue;
        }

        parsedItems = parseFeedItems(resp.raw, src.source_id, src.feed_url);
      }
      let srcScanned = Math.max(1, parsedItems.length);
      let srcBlocked = 0;
      let srcMatched = 0;
      let judgedInSource = 0;

      for (const item of parsedItems) {
        const dedupHash = crypto.createHash("sha256").update(`${src.source_id}::${item.url}::${item.title}`).digest("hex").slice(0, 32);
        if (rejectedSet.has(dedupHash)) {
          srcBlocked += 1;
          continue;
        }
        const exists = zeusDb.prepare("SELECT id FROM aquila_intel WHERE dedup_hash = ?").get(dedupHash);
        if (exists) {
          srcBlocked += 1;
          continue;
        }

        // Stage 1B: 0-Token hard noise drop + broad candidate gate
        const pre = preFilterAquilaItem(item, covenants, { sourceId: src.source_id, feedUrl: src.feed_url });
        if (!pre.passed) {
          srcBlocked += 1;
          rememberRejected(dedupHash);
          continue;
        }

        // Cap per-source LLM judge calls per sweep so heartbeat stays snappy (unjudged items wait for next sweep)
        if (judgedInSource >= 10) {
          continue;
        }
        judgedInSource += 1;

        // Stage 2: Mandatory strict LLM judge (NEVER falls back to blind Feishu push on error!)
        const verdict = await judgeFn(item, { sourceLabel: src.label_en, judgeMode: pre.judgeMode || "deal_hunter" });
        if (!verdict?.ok) {
          // Transient LLM error: do NOT push and do NOT mark rejected so next sweep can retry cleanly
          srcBlocked += 1;
          continue;
        }
        if (!verdict.keepInPanel) {
          srcBlocked += 1;
          judgeRejectedCount += 1;
          rememberRejected(dedupHash);
          continue;
        }

        const priceTag = verdict.tag || extractPriceOrMetricBadge(`${item.title} ${item.snippet} ${item.url}`, src.source_id);
        const communityNote = verdict.note || (
          item.snippet
            ? `${item.snippet.slice(0, 74)}${item.snippet.length > 74 ? "…" : ""}`
            : `命中盟约信标「${pre.term}」。`
        );
        const badge = verdict.shouldPush ? `严选 ${verdict.score}/10` : `候阅 ${verdict.score}/10`;
        const dbCategory = verdict.category === "vps_review" ? "compute_lane" : (verdict.shouldPush ? "compute_lane" : (pre.bucket || "compute_lane"));

        zeusDb.prepare(`
          INSERT OR IGNORE INTO aquila_intel (
            dedup_hash, category, title, source_channel, url,
            price_tag, verified_badge, community_note, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          dedupHash,
          dbCategory,
          item.title.slice(0, 96),
          src.label_en,
          item.url,
          priceTag,
          badge,
          communityNote,
          nowIso
        );

        srcMatched += 1;
        newHitsCount += 1;

        if (verdict.shouldPush) {
          pushBatch.push({
            dedupHash,
            title: item.title.slice(0, 96),
            sourceLabel: src.label_en,
            url: item.url,
            priceTag,
            communityNote,
            score: verdict.score,
            categoryLabel: verdict.categoryLabel || "精选",
          });
        }
      }

      zeusDb.prepare(`
        UPDATE aquila_sources
        SET last_sha256 = ?,
            raw_scanned = raw_scanned + ?,
            zero_token_blocked = zero_token_blocked + ?,
            matched_hits = matched_hits + ?,
            last_checked_at = ?
        WHERE source_id = ?
      `).run(bodyHash, srcScanned, srcBlocked, srcMatched, nowIso, src.source_id);

      scannedTotal += srcScanned;
      blockedZeroToken += srcBlocked;
    }

    if (rejectedDirty) {
      setZeusKv("aquila_rejected_hashes", rejectedList.slice(-400));
    }

    // Stage 3: Merged instant Feishu & Mac push (at most 1 notification per sweep, zero burst spam!)
    let pushedCount = 0;
    if (pushBatch.length > 0 && chronos?.chords?.highPriorityIntel && !isDndFn()) {
      const top = pushBatch[0];
      notifyMacFn({
        title: pushBatch.length === 1
          ? `金鹰精选 · ${top.priceTag}`
          : `金鹰精选 · 捕获 ${pushBatch.length} 条高价值线报`,
        subtitle: top.sourceLabel,
        body: `${top.title.slice(0, 68)} — ${top.communityNote.slice(0, 48)}`,
        wing: "aquila",
      }).catch(() => {});

      if (covenants?.autoPushFeishu) {
        const mergedText = formatMergedAquilaPushMessage(pushBatch);
        const batchKey = crypto
          .createHash("sha256")
          .update(pushBatch.map((x) => x.dedupHash).sort().join("|"))
          .digest("hex")
          .slice(0, 24);
        const pushRes = await sendFeishuFn(mergedText, {
          idempotencyKey: `aquila-batch:${batchKey}`,
          meta: {
            aquilaDedupHash: pushBatch.length === 1 ? pushBatch[0].dedupHash : "",
            aquilaDedupHashes: pushBatch.map((x) => x.dedupHash),
          },
        }).catch(() => ({ ok: false }));
        if (pushRes?.ok) {
          const markStmt = zeusDb.prepare("UPDATE aquila_intel SET pushed_feishu = 1 WHERE dedup_hash = ?");
          for (const it of pushBatch) markStmt.run(it.dedupHash);
          pushedCount = pushBatch.length;
        }
      }
    }

    if (newHitsCount > 0 && typeof onNewIntel === "function") {
      onNewIntel(newHitsCount);
    }

    return { ok: true, newHitsCount, scannedTotal, blockedZeroToken, judgeRejectedCount, pushedCount };
  } finally {
    scanInProgress = false;
  }
}

/**
 * Inspect / preview a public Telegram channel quality by handle (e.g. "vps_signals" or URL)
 */
export async function probeTelegramChannelPreview(handleOrUrl) {
  const cleanHandle = String(handleOrUrl || "")
    .trim()
    .replace(/^https?:\/\/t\.me\/(?:s\/)?/i, "")
    .replace(/^@/, "")
    .replace(/[^a-zA-Z0-9_]/g, "");
  if (!cleanHandle) throw new Error("请输入有效的 Telegram 频道用户名或链接");

  const previewUrl = `https://t.me/s/${cleanHandle}`;
  const resp = await rawHttpJsonRequest({
    url: previewUrl,
    method: "GET",
    headers: { Accept: "text/html" },
    timeoutMs: 12000,
  });
  const items = parseFeedItems(resp.raw || "", "telegram", previewUrl);
  return {
    ok: items.length > 0,
    handle: cleanHandle,
    previewUrl,
    recentPostCount: items.length,
    samples: items.slice(-5).reverse(),
  };
}

export function seedInitialCuratedIntelIfEmpty() {
  const c = zeusDb.prepare("SELECT COUNT(*) AS c FROM aquila_intel").get().c;
  if (c > 0) return;
  const now = new Date().toISOString();
  const ins = zeusDb.prepare(`
    INSERT INTO aquila_intel (
      dedup_hash, category, title, source_channel, url, price_tag, verified_badge, community_note, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, '验真', ?, ?)
  `);
  ins.run(
    "seed-compute-1",
    "compute_lane",
    "OVHcloud 美西 2C4G · 40GB NVMe 纯净基线款常驻现货",
    "Idcflare",
    "https://us.ovhcloud.com/vps/",
    "$5.35/mo",
    "月付免年付锁死，适合作为永昼哨所第一跳底座或单独接静态家宽落地。",
    now
  );
  ins.run(
    "seed-compute-2",
    "compute_lane",
    "Colab Ultra A100 80G 专舱低峰稳定性与配额消耗基线",
    "Linux.do",
    "https://colab.research.google.com/",
    "2000 CCU",
    "长时三维高斯训练建议挂载 /api/zeus/signals 完结即推，防空闲烧点。",
    now
  );
  ins.run(
    "seed-research-1",
    "research_ai",
    "3D Gaussian Splatting 动态拓扑重建与稀疏视角几何正则新卷追踪",
    "Web Sha256",
    "https://arxiv.org/list/cs.CV/recent",
    "ArXiv cs.CV",
    "已锁定 cs.CV Gaussian / Reconstruction 每日新卷指纹，点击巡弋拉取当日实盘。",
    now
  );
  ins.run(
    "seed-research-2",
    "research_ai",
    "Node 22 原生 SQLite 事务发件箱与零依赖智能体自治架构范式",
    "X Stream",
    "https://github.com/qimingjiu/anteros",
    "GitHub 精选",
    "零 ORM 幂等工具回执与 0-Token 哈希短路机制已原生融入宙斯雷霆内核。",
    now
  );
}

seedInitialCuratedIntelIfEmpty();
