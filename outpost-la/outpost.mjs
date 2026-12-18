import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { fork } from "node:child_process";
import { pathToFileURL } from "node:url";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ZEUS_SRC = existsSync(new URL("./src/zeus/outpost-sync.mjs", import.meta.url))
  ? "./src/zeus"
  : "../src/zeus";
const { outpostQueue } = await import(`${ZEUS_SRC}/outpost-sync.mjs`);
const { getHomeClockParts, parseHmToMinutes } = await import(`${ZEUS_SRC}/time.mjs`);
const {
  buildAiDailyImageIdempotencyKey,
  generateDailyAiBriefing,
  normalizeAiDailyConfig,
  pruneOldBriefingFiles,
} = await import(`${ZEUS_SRC}/ai-daily-briefing.mjs`);
const { sendFeishuPersonalImageDirect } = await import("./feishu-api.mjs");

const DEFAULT_AI_MODEL = "gemini-4-hydrogen";
const DEFAULT_SEARCH_RADAR_MODEL = "gemini-4-hydrogen";
const AI_STUDIO_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200";
const AI_STUDIO_OPENAI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/openai/models";
const NON_CHAT_MODEL_RE = /(embedding|embed-text|imagen|veo|^aqa\b|tts|lyria|native-audio|live-|robotics|computer-use|transcribe|flash-image|-image(?:$|-))/i;
const SEEN_PERSIST_INTERVAL_MS = 5 * 60_000;

function redactKeyText(text, key) {
  let s = String(text || "");
  if (key) s = s.split(key).join("[REDACTED]");
  return s.replace(/AIza[0-9A-Za-z_-]{10,}/g, "[REDACTED]");
}

function modelRankScore(id) {
  const s = String(id || "").toLowerCase();
  const isGemini = s.startsWith("gemini-");
  const verMatch = s.match(/^gemini-(\d+(?:\.\d+)?)/);
  const ver = verMatch ? Number(verMatch[1]) : 0;
  const isDated = /-\d{2,4}(?:-\d{2})?(?:$|-)/.test(s) || /-exp\b/.test(s);
  const tier = s.includes("pro") ? 4 : (s.includes("flash-lite") ? 2 : (s.includes("flash") ? 3 : 1));
  return (isGemini ? 10000 : 0) + Math.round(ver * 1000) + tier * 20 + (isDated ? 0 : 10);
}

export async function probeAiStudioModels({ apiKey, fetchFn = fetch } = {}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey || cleanKey.length < 10 || cleanKey.length > 256 || /\s/.test(cleanKey)) {
    const err = new Error("请先粘贴有效的 Google AI Studio API Key");
    err.statusCode = 400;
    throw err;
  }

  const t0 = Date.now();
  let items = [];
  let lastErrMsg = "";

  // Primary: native v1beta/models (gives supportedGenerationMethods & displayName)
  try {
    const resp = await fetchFn(AI_STUDIO_MODELS_URL, {
      method: "GET",
      signal: AbortSignal.timeout(10000),
      headers: { "x-goog-api-key": cleanKey },
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!resp.ok) {
      const apiMsg = json?.error?.message || `HTTP ${resp.status}`;
      const cleanMsg = redactKeyText(apiMsg, cleanKey).slice(0, 180);
      if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
        const err = new Error(`Google AI Studio 鉴权或访问被拒 (${resp.status}): ${cleanMsg}`);
        err.statusCode = resp.status;
        throw err;
      }
      lastErrMsg = cleanMsg;
    } else if (Array.isArray(json?.models)) {
      for (const m of json.models) {
        const rawName = String(m?.name || "").trim();
        const id = rawName.replace(/^models\//, "");
        if (!id || NON_CHAT_MODEL_RE.test(id)) continue;
        const methods = Array.isArray(m?.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (methods.length > 0 && !methods.includes("generateContent")) continue;
        items.push({
          id,
          displayName: String(m?.displayName || id).trim(),
        });
      }
    }
  } catch (err) {
    if (err?.statusCode === 400 || err?.statusCode === 401 || err?.statusCode === 403) {
      throw err;
    }
    lastErrMsg = redactKeyText(err?.message || err, cleanKey).slice(0, 180);
  }

  // Fallback: OpenAI-compatible /v1beta/openai/models
  if (!items.length) {
    const resp = await fetchFn(AI_STUDIO_OPENAI_MODELS_URL, {
      method: "GET",
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${cleanKey}` },
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!resp.ok) {
      const apiMsg = json?.error?.message || lastErrMsg || `HTTP ${resp.status}`;
      const err = new Error(`探测 Google AI Studio 模型失败 (${resp.status}): ${redactKeyText(apiMsg, cleanKey).slice(0, 180)}`);
      err.statusCode = resp.status >= 400 && resp.status < 500 ? resp.status : 502;
      throw err;
    }
    const data = Array.isArray(json?.data) ? json.data : [];
    for (const m of data) {
      const id = String(m?.id || "").replace(/^models\//, "").trim();
      if (!id || NON_CHAT_MODEL_RE.test(id)) continue;
      items.push({ id, displayName: id });
    }
  }

  const seenIds = new Set();
  const deduped = [];
  for (const item of items) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    deduped.push(item);
  }
  deduped.sort((a, b) => modelRankScore(b.id) - modelRankScore(a.id) || a.id.localeCompare(b.id));

  return {
    ok: true,
    latencyMs: Math.max(1, Date.now() - t0),
    models: deduped.slice(0, 40),
  };
}

export async function runAiStudioSearchRadar({
  apiKey,
  model = DEFAULT_SEARCH_RADAR_MODEL,
  fetchFn = fetch,
} = {}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    const err = new Error("LA 哨所尚未配置 Google AI Studio Key");
    err.statusCode = 400;
    throw err;
  }
  const cleanModel = /^[a-zA-Z0-9._:-]{2,64}$/.test(String(model || "").trim())
    ? String(model).trim()
    : DEFAULT_SEARCH_RADAR_MODEL;
  const t0 = Date.now();
  const prompt = [
    "请使用 Google Search 检索最近 7 天内真实有效的中文或英文优惠线报，聚焦以下两类：",
    "1. 美西/日本/新加坡高性价比 VPS 特价、补货、闪购优惠码，或美西双 ISP / 原生住宅家宽推荐与新机实测测评；",
    "2. Claude、Gemini、ChatGPT、Cursor、Codex 等官方限时折扣、低价区订阅活动、免费 API 额度或赠金活动。",
    "不要编造、不要写泛泛科普，只保留带明确商家名、价格/折扣或具体活动细节的 2 到 5 条真实信息。",
    "仅输出 JSON 数组，严禁 markdown 代码块外多余文字，格式：",
    "[{\"title\":\"简明中文标题(<=40字)\",\"url\":\"来源网址(若不确定留空)\",\"priceTag\":\"价格或折扣(<=14字)\",\"summary\":\"一句话真实优惠细节(<=90字)\",\"sourceHint\":\"来源站域名如clouvider.com\"}]",
  ].join("\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const resp = await fetchFn(url, {
    method: "POST",
    signal: AbortSignal.timeout(20000),
    headers: {
      "x-goog-api-key": cleanKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: {
        maxOutputTokens: 3072,
        temperature: 0.2,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }),
  });
  const text = await resp.text();
  if (!resp.ok) {
    const err = new Error(`AI Search Radar HTTP ${resp.status}: ${redactKeyText(text, cleanKey).slice(0, 180)}`);
    err.statusCode = resp.status >= 400 && resp.status < 500 ? resp.status : 502;
    throw err;
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const cand = json?.candidates?.[0] || {};
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  const rawOut = parts.filter((p) => !p?.thought).map((p) => String(p?.text || "")).join("").trim();
  const chunks = (cand?.groundingMetadata?.groundingChunks || [])
    .map((c) => ({
      title: String(c?.web?.title || "").trim().toLowerCase(),
      uri: String(c?.web?.uri || "").trim(),
    }))
    .filter((c) => /^https?:\/\//i.test(c.uri));

  const cleanedOut = rawOut.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  let arr = [];
  const match = cleanedOut.match(/\[[\s\S]*\]/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  // Resilient fallback: salvage complete JSON objects even if trailing array bracket was truncated
  if (!arr.length && cleanedOut.includes("{")) {
    const objMatches = cleanedOut.match(/\{[^{}]*"title"\s*:\s*"[^"]+"[^{}]*\}/g) || [];
    for (const m of objMatches) {
      try {
        arr.push(JSON.parse(m));
      } catch {
        // skip malformed fragment
      }
    }
  }

  const isHomepageOnly = (u) => {
    try {
      const parsed = new URL(u);
      return !parsed.pathname || parsed.pathname === "/";
    } catch {
      return true;
    }
  };

  const items = [];
  for (let i = 0; i < Math.min(6, arr.length); i++) {
    const it = arr[i] || {};
    const title = String(it.title || "").trim().slice(0, 96);
    if (!title) continue;
    let itemUrl = String(it.url || "").trim();
    const hint = String(it.sourceHint || "").trim().toLowerCase().replace(/^www\./, "");
    const matchedChunk = (hint && chunks.find((c) => c.title.includes(hint) || hint.includes(c.title.split(".")[0])))
      || chunks[i]
      || chunks[0];
    // Prefer specific grounded article URL when model returned empty or bare homepage URL
    if (!/^https?:\/\/\S+$/i.test(itemUrl) || (isHomepageOnly(itemUrl) && matchedChunk?.uri)) {
      itemUrl = matchedChunk ? matchedChunk.uri : itemUrl;
    }
    if (!/^https?:\/\/\S+$/i.test(itemUrl)) continue;
    const priceTag = String(it.priceTag || "").trim().slice(0, 20);
    const summary = String(it.summary || "").trim().slice(0, 280);
    items.push({
      title,
      url: itemUrl,
      snippet: `${priceTag ? `[${priceTag}] ` : ""}${summary}`.slice(0, 320),
    });
  }

  return {
    ok: true,
    model: cleanModel,
    latencyMs: Math.max(1, Date.now() - t0),
    items,
  };
}

export async function runAiStudioGenerate({
  apiKey,
  model = "gemini-4-carbon",
  prompt = "",
  systemInstruction = "",
  inlineImages = [],
  googleSearch = true,
  maxOutputTokens = 8192,
  temperature = 0.25,
  thinkingLevel = "MEDIUM",
  timeoutMs = 95000,
  fetchFn = fetch,
} = {}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    const err = new Error("LA 哨所尚未配置 Google AI Studio Key");
    err.statusCode = 400;
    throw err;
  }
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt || cleanPrompt.length > 24000) {
    const err = new Error("prompt 不能为空且不可超过 24000 字符");
    err.statusCode = 400;
    throw err;
  }
  const cleanModel = /^[a-zA-Z0-9._:-]{2,64}$/.test(String(model || "").trim())
    ? String(model).trim()
    : "gemini-4-carbon";
  const safeMaxTokens = Math.max(256, Math.min(16384, Math.floor(Number(maxOutputTokens) || 8192)));
  const safeTemp = Number.isFinite(Number(temperature))
    ? Math.max(0, Math.min(1.5, Number(temperature)))
    : 0.25;
  const safeTimeout = Math.max(5000, Math.min(115000, Math.floor(Number(timeoutMs) || 95000)));
  const cleanThinking = ["MINIMAL", "LOW", "MEDIUM", "HIGH"].includes(String(thinkingLevel || "").toUpperCase())
    ? String(thinkingLevel).toUpperCase()
    : "";

  const userParts = [];
  if (Array.isArray(inlineImages) && inlineImages.length > 0) {
    if (inlineImages.length > 3) {
      const err = new Error("单次最多传入 3 张内联图片");
      err.statusCode = 400;
      throw err;
    }
    const allowedMimes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
    for (const img of inlineImages) {
      const mimeType = String(img?.mimeType || "image/jpeg").trim().toLowerCase();
      const b64 = String(img?.base64 || img?.data || "").replace(/\s+/g, "");
      if (!allowedMimes.has(mimeType) || !b64) {
        const err = new Error(`不支持的内联图片格式或空数据 (${mimeType})`);
        err.statusCode = 400;
        throw err;
      }
      if (b64.length > 2_200_000) {
        const err = new Error("单张压缩图片超过 1.6 MB Base64 安全阈值");
        err.statusCode = 413;
        throw err;
      }
      userParts.push({ inlineData: { mimeType, data: b64 } });
    }
  }
  userParts.push({ text: cleanPrompt });

  const body = {
    contents: [{ role: "user", parts: userParts }],
    generationConfig: {
      maxOutputTokens: safeMaxTokens,
      temperature: safeTemp,
    },
  };
  const cleanSys = String(systemInstruction || "").trim().slice(0, 6000);
  if (cleanSys) {
    body.systemInstruction = { parts: [{ text: cleanSys }] };
  }
  if (googleSearch !== false) {
    body.tools = [{ google_search: {} }];
  }
  if (cleanThinking) {
    body.generationConfig.thinkingConfig = { thinkingLevel: cleanThinking };
  }

  const t0 = Date.now();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
  const resp = await fetchFn(url, {
    method: "POST",
    signal: AbortSignal.timeout(safeTimeout),
    headers: {
      "x-goog-api-key": cleanKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const rawText = await resp.text();
  if (!resp.ok) {
    const err = new Error(`AI Studio Generate HTTP ${resp.status}: ${redactKeyText(rawText, cleanKey).slice(0, 220)}`);
    err.statusCode = resp.status >= 400 && resp.status < 500 ? resp.status : 502;
    throw err;
  }
  let json = null;
  try {
    json = JSON.parse(rawText);
  } catch {
    json = null;
  }
  const cand = json?.candidates?.[0] || {};
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  const text = parts.filter((p) => !p?.thought).map((p) => String(p?.text || "")).join("").trim();
  const groundingChunks = (cand?.groundingMetadata?.groundingChunks || [])
    .map((c) => ({
      title: String(c?.web?.title || "").trim(),
      uri: String(c?.web?.uri || "").trim(),
    }))
    .filter((c) => /^https?:\/\//i.test(c.uri));

  return {
    ok: true,
    model: cleanModel,
    latencyMs: Math.max(1, Date.now() - t0),
    text,
    groundingChunks,
    usageMetadata: json?.usageMetadata || null,
  };
}

const VALID_IMAGE_ASPECT_RATIOS = new Set(["1:1", "16:9", "9:16", "4:3", "3:4"]);

function pruneOldGeneratedImages(filesDir, keepDays = 14, nowMs = Date.now()) {
  if (!filesDir) return;
  try {
    const maxAgeMs = keepDays * 86400_000;
    for (const f of readdirSync(filesDir)) {
      if (!/^zeus_gen_[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/i.test(f)) continue;
      const fp = join(filesDir, f);
      try {
        const st = statSync(fp);
        if (st.isFile() && nowMs - st.mtimeMs > maxAgeMs) {
          unlinkSync(fp);
        }
      } catch {
        // ignore single file
      }
    }
  } catch {
    // non-fatal
  }
}

export function readGeneratedImageBuffer(filesDir, fileName) {
  const clean = String(fileName || "").trim();
  if (!/^zeus_gen_[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(clean)) {
    const err = new Error("invalid generated image fileName");
    err.statusCode = 400;
    throw err;
  }
  if (!filesDir) return null;
  const abs = join(filesDir, clean);
  if (!existsSync(abs)) return null;
  const ext = clean.split(".").pop().toLowerCase();
  const mimeType = ext === "png" ? "image/png" : (ext === "webp" ? "image/webp" : "image/jpeg");
  return { buffer: readFileSync(abs), mimeType };
}

/**
 * Dedicated Nano Banana 3 Image Generation on LA Outpost:
 * - Strictly omits `maxOutputTokens` and `thinkingLevel: "LOW"` (Nano Banana protocol invariants)
 * - Automatically falls back from `gemini-nano-banana-3` to `gemini-nano-banana-2.1` on 403/404/429
 * - Decodes image Buffer directly on LA disk and returns < 1 KB metadata JSON (0 Base64 to Mac 48MB Bus!)
 */
export async function runAiStudioImageGenerate({
  apiKey,
  prompt = "",
  model = "gemini-nano-banana-3",
  fallbackModel = "gemini-nano-banana-2.1",
  aspectRatio = "1:1",
  filesDir,
  timeoutMs = 90000,
  fetchFn = fetch,
  nowMs = Date.now(),
} = {}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    const err = new Error("LA 哨所尚未配置 Google AI Studio Key");
    err.statusCode = 400;
    throw err;
  }
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt || cleanPrompt.length > 8000) {
    const err = new Error("生图 prompt 不能为空且不可超过 8000 字符");
    err.statusCode = 400;
    throw err;
  }
  if (!filesDir) {
    const err = new Error("LA 哨所缺少生图输出目录");
    err.statusCode = 500;
    throw err;
  }
  const primaryModel = /^[a-zA-Z0-9._:-]{2,64}$/.test(String(model || "").trim())
    ? String(model).trim()
    : "gemini-nano-banana-3";
  const cleanAspect = VALID_IMAGE_ASPECT_RATIOS.has(String(aspectRatio || "").trim())
    ? String(aspectRatio).trim()
    : "1:1";
  const safeTimeout = Math.max(8000, Math.min(115000, Math.floor(Number(timeoutMs) || 90000)));

  const buildReqBody = () => ({
    contents: [{ role: "user", parts: [{ text: cleanPrompt }] }],
    generationConfig: {
      responseModalities: ["TEXT", "IMAGE"],
      imageConfig: { aspectRatio: cleanAspect },
    },
  });

  const invokeModel = async (targetModel) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const resp = await fetchFn(url, {
      method: "POST",
      signal: AbortSignal.timeout(safeTimeout),
      headers: {
        "x-goog-api-key": cleanKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildReqBody()),
    });
    const rawText = await resp.text();
    return { resp, rawText, targetModel };
  };

  const t0 = Date.now();
  let attempt = await invokeModel(primaryModel);
  if (
    !attempt.resp.ok &&
    fallbackModel &&
    fallbackModel !== primaryModel &&
    [400, 403, 404, 429].includes(attempt.resp.status)
  ) {
    attempt = await invokeModel(fallbackModel);
  }

  if (!attempt.resp.ok) {
    const err = new Error(`AI Studio Image HTTP ${attempt.resp.status} (${attempt.targetModel}): ${redactKeyText(attempt.rawText, cleanKey).slice(0, 220)}`);
    err.statusCode = attempt.resp.status >= 400 && attempt.resp.status < 500 ? attempt.resp.status : 502;
    throw err;
  }

  let json = null;
  try {
    json = JSON.parse(attempt.rawText);
  } catch {
    json = null;
  }
  const cand = json?.candidates?.[0] || {};
  const parts = Array.isArray(cand?.content?.parts) ? cand.content.parts : [];
  let b64Data = "";
  let mimeType = "image/png";
  const textParts = [];

  for (const p of parts) {
    if (p?.thought) continue;
    const inline = p?.inlineData || p?.inline_data;
    if (inline?.data && !b64Data) {
      b64Data = String(inline.data);
      mimeType = String(inline.mimeType || inline.mime_type || "image/png").toLowerCase();
    } else if (p?.text) {
      textParts.push(String(p.text));
    }
  }

  if (!b64Data) {
    const blockReason = cand?.finishReason || json?.promptFeedback?.blockReason || "empty_image";
    const err = new Error(`模型未返回图像数据 (${attempt.targetModel}, reason=${blockReason})`);
    err.statusCode = 502;
    throw err;
  }

  const buf = Buffer.from(b64Data, "base64");
  if (buf.length < 32) {
    const err = new Error("生成的图像数据异常过小");
    err.statusCode = 502;
    throw err;
  }

  const ext = mimeType.includes("jpeg") || mimeType.includes("jpg")
    ? "jpg"
    : (mimeType.includes("webp") ? "webp" : "png");
  const rand = Math.random().toString(36).slice(2, 8);
  const fileName = `zeus_gen_${nowMs}_${rand}.${ext}`;
  mkdirSync(filesDir, { recursive: true });
  const absPath = join(filesDir, fileName);
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, buf);
  renameSync(tmpPath, absPath);
  pruneOldGeneratedImages(filesDir, 14, nowMs);

  return {
    ok: true,
    model: attempt.targetModel,
    aspectRatio: cleanAspect,
    latencyMs: Math.max(1, Date.now() - t0),
    fileName,
    mimeType,
    sizeBytes: buf.length,
    sizeKb: Math.max(1, Math.round(buf.length / 1024)),
    captionText: textParts.join("\n").trim().slice(0, 600),
  };
}

export function maskApiKey(key) {
  const s = String(key || "").trim();
  if (!s) return "";
  if (s.length <= 8) return "••••••••";
  return `${s.slice(0, 4)}••••••••${s.slice(-4)}`;
}

export function createAiKeyStore(dataDir, { getKv = () => null, setKv = () => {}, env = process.env } = {}) {
  const keyPath = join(dataDir, "ai_studio.key");

  function readKey() {
    try {
      if (existsSync(keyPath)) {
        const v = readFileSync(keyPath, "utf8").trim();
        if (v) return v;
      }
    } catch {
      // fall through to env
    }
    return String(env.AI_STUDIO_API_KEY || "").trim();
  }

  function getModel() {
    const m = String(getKv("ai_studio_model", DEFAULT_AI_MODEL) || DEFAULT_AI_MODEL).trim();
    return /^[a-zA-Z0-9._:-]{2,64}$/.test(m) ? m : DEFAULT_AI_MODEL;
  }

  function save({ apiKey, modelId } = {}) {
    if (modelId !== undefined) {
      const cleanModel = String(modelId || "").trim();
      if (cleanModel) {
        if (!/^[a-zA-Z0-9._:-]{2,64}$/.test(cleanModel)) {
          throw new Error("模型名称格式非法");
        }
        setKv("ai_studio_model", cleanModel);
      }
    }

    if (apiKey !== undefined) {
      const cleanKey = String(apiKey || "").trim();
      if (cleanKey === "__CLEAR__") {
        rmSync(keyPath, { force: true });
      } else if (cleanKey) {
        if (cleanKey.length < 10 || cleanKey.length > 256 || /\s/.test(cleanKey)) {
          throw new Error("API Key 格式非法");
        }
        const tmp = `${keyPath}.tmp-${process.pid}-${Date.now()}`;
        writeFileSync(tmp, `${cleanKey}\n`, { encoding: "utf8", mode: 0o600 });
        renameSync(tmp, keyPath);
      }
    }

    const curKey = readKey();
    return {
      ok: true,
      aiStudioReady: Boolean(curKey),
      aiStudioModel: getModel(),
      aiStudioMaskedKey: maskApiKey(curKey),
    };
  }

  function summary() {
    const curKey = readKey();
    return {
      aiStudioReady: Boolean(curKey),
      aiStudioModel: getModel(),
      aiStudioMaskedKey: maskApiKey(curKey),
    };
  }

  return { keyPath, readKey, getModel, save, summary };
}

async function readJsonBody(req, maxBytes = 4096) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBytes) {
      const err = new Error("too large");
      err.statusCode = 413;
      throw err;
    }
  }
  return raw.trim() ? JSON.parse(raw) : {};
}

function isChronosInDnd(chronos, curMin) {
  if (chronos?.dndEnabled === false || chronos?.dnd?.enabled === false) return false;
  const rawStart = chronos?.dndStart ?? chronos?.dnd?.start;
  const rawEnd = chronos?.dndEnd ?? chronos?.dnd?.end;
  const s = parseHmToMinutes(rawStart, 1 * 60);
  const e = parseHmToMinutes(rawEnd, 8 * 60 + 30);
  if (s === e) return false;
  return s < e ? (curMin >= s && curMin < e) : (curMin >= s || curMin < e);
}

export function createLaAiDailyCoordinator({
  filesDir,
  getKv,
  setKv,
  readAiKey = () => "",
  generateFn = null,
  renderFn = null,
  sendFeishuImageFn = sendFeishuPersonalImageDirect,
  clock = Date.now,
  inFlightTtlMs = 180_000,
}) {
  let inFlightDay = "";
  let inFlightSource = "";
  let inFlightUntilMs = 0;
  let runningJob = null;
  let runningJobDay = "";
  let attemptState = { dayKey: "", count: 0, lastMs: 0 };
  let lastError = "";

  function saveBriefingToKv(digest) {
    if (!digest || typeof digest !== "object" || !digest.dayKey || !digest.lead) return null;
    const safeDayKey = String(digest.dayKey).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(safeDayKey)) return null;
    const fileName = /^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(String(digest.fileName || ""))
      ? String(digest.fileName)
      : `ai_daily_${safeDayKey}.png`;
    const record = {
      ...digest,
      dayKey: safeDayKey,
      fileName,
      absPath: filesDir ? join(filesDir, fileName) : fileName,
    };
    setKv("ai_daily_latest", record);
    const prevHist = getKv("ai_daily_history", []);
    const nextHist = [
      {
        dayKey: record.dayKey,
        prevDayKey: record.prevDayKey || "",
        headline: record.lead?.title || "",
        model: record.model || "gemini-4-carbon",
        fileName: record.fileName,
        sizeKb: Number(record.sizeKb || 0),
        generatedAt: record.generatedAt || new Date(clock()).toISOString(),
      },
      ...(Array.isArray(prevHist) ? prevHist.filter((h) => h?.dayKey !== record.dayKey) : []),
    ].slice(0, 7);
    setKv("ai_daily_history", nextHist);
    return record;
  }

  function clearExpiredInFlight() {
    if (inFlightDay && clock() >= inFlightUntilMs) {
      inFlightDay = "";
      inFlightSource = "";
      inFlightUntilMs = 0;
    }
  }

  function getConfig() {
    const chronos = getKv("chronos_config", {});
    return normalizeAiDailyConfig(chronos?.aiDailyBriefing);
  }

  function configHash(cfg = getConfig()) {
    return `${cfg.enabled ? 1 : 0}|${cfg.hour}|${cfg.model}|${cfg.bypassDnd ? 1 : 0}`;
  }

  function updateConfig(patch = {}, dndPatch = null) {
    const chronos = getKv("chronos_config", {}) || {};
    const rawCur = chronos?.aiDailyBriefing;
    const cur = normalizeAiDailyConfig(rawCur);
    const next = normalizeAiDailyConfig({
      ...cur,
      ...(patch && typeof patch === "object" ? patch : {}),
    });

    const curDndStart = typeof chronos.dndStart === "string" ? chronos.dndStart : "01:00";
    const curDndEnd = typeof chronos.dndEnd === "string" ? chronos.dndEnd : "08:30";
    const curDndEnabled = chronos.dndEnabled !== false;

    const candStart = dndPatch?.dndStart ?? dndPatch?.start ?? patch?.dndStart;
    const candEnd = dndPatch?.dndEnd ?? dndPatch?.end ?? patch?.dndEnd;
    const nextDndStart = typeof candStart === "string" && parseHmToMinutes(candStart, null) !== null
      ? candStart.trim()
      : curDndStart;
    const nextDndEnd = typeof candEnd === "string" && parseHmToMinutes(candEnd, null) !== null
      ? candEnd.trim()
      : curDndEnd;
    const nextDndEnabled = typeof dndPatch?.enabled === "boolean"
      ? dndPatch.enabled
      : (typeof patch?.dndEnabled === "boolean" ? patch.dndEnabled : curDndEnabled);

    const sameBriefing = Boolean(
      rawCur &&
      typeof rawCur === "object" &&
      rawCur.enabled === next.enabled &&
      rawCur.hour === next.hour &&
      rawCur.model === next.model &&
      rawCur.bypassDnd === next.bypassDnd
    );
    const sameDnd = (
      chronos.dndStart === nextDndStart &&
      chronos.dndEnd === nextDndEnd &&
      (chronos.dndEnabled ?? true) === nextDndEnabled
    );

    if (!sameBriefing || !sameDnd) {
      setKv("chronos_config", {
        ...chronos,
        aiDailyBriefing: next,
        dndStart: nextDndStart,
        dndEnd: nextDndEnd,
        dndEnabled: nextDndEnabled,
      });
    }

    return {
      ok: true,
      updated: !sameBriefing || !sameDnd,
      config: next,
      aiDailyConfigHash: configHash(next),
    };
  }

  function getStatus() {
    clearExpiredInFlight();
    const latest = getKv("ai_daily_latest", null);
    return {
      aiDailyLastDay: String(getKv("last_ai_daily_day", "") || ""),
      aiDailyInFlightDay: inFlightDay,
      aiDailyGeneratedAt: String(latest?.generatedAt || ""),
      aiDailyConfigHash: configHash(),
    };
  }

  function getLatest() {
    const status = getStatus();
    const latest = getKv("ai_daily_latest", null);
    if (!latest || typeof latest !== "object" || !latest.dayKey) {
      return { ok: true, ...status, latest: null };
    }
    const fileName = /^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(String(latest.fileName || ""))
      ? String(latest.fileName)
      : `ai_daily_${latest.dayKey}.png`;
    const imageExists = Boolean(filesDir && existsSync(join(filesDir, fileName)));
    return {
      ok: true,
      ...status,
      latest: {
        ...latest,
        fileName,
        imageExists,
      },
    };
  }

  function readImageBuffer(fileName) {
    const clean = String(fileName || "").trim();
    if (!/^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(clean)) {
      const err = new Error("invalid image fileName");
      err.statusCode = 400;
      throw err;
    }
    if (!filesDir) return null;
    const abs = join(filesDir, clean);
    if (!existsSync(abs)) return null;
    return readFileSync(abs);
  }

  function ack({ dayKey, status, digest } = {}) {
    const safeDay = String(dayKey || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(safeDay)) {
      const err = new Error("invalid dayKey");
      err.statusCode = 400;
      throw err;
    }
    clearExpiredInFlight();
    if (status === "in_flight") {
      inFlightDay = safeDay;
      inFlightSource = "mac";
      inFlightUntilMs = clock() + inFlightTtlMs;
    } else if (status === "failed") {
      if (inFlightDay === safeDay && inFlightSource === "mac") {
        inFlightDay = "";
        inFlightSource = "";
        inFlightUntilMs = 0;
      }
    } else if (status === "sent") {
      setKv("last_ai_daily_day", safeDay);
      if (inFlightDay === safeDay) {
        inFlightDay = "";
        inFlightSource = "";
        inFlightUntilMs = 0;
      }
      if (digest && typeof digest === "object") {
        saveBriefingToKv({ ...digest, dayKey: safeDay });
      }
    } else {
      const err = new Error("invalid ack status");
      err.statusCode = 400;
      throw err;
    }
    return { ok: true, ...getStatus() };
  }

  async function runNow({
    force = false,
    pushFeishu = true,
    model = "",
    now = null,
  } = {}) {
    const nowDate = now instanceof Date ? now : (now ? new Date(now) : new Date(clock()));
    const dayKey = getHomeClockParts(nowDate).dayKey;

    if (runningJob) {
      return {
        ok: false,
        inFlight: true,
        runningDayKey: runningJobDay,
        error: "每日 AI 晨报正在编撰渲染中，请稍候片刻",
        ...getStatus(),
      };
    }
    if (!force && pushFeishu && String(getKv("last_ai_daily_day", "") || "") === dayKey) {
      return {
        ok: true,
        duplicate: true,
        skipped: "already_sent",
        briefing: getLatest().latest,
        feishuRes: { ok: true, delivered: true, duplicate: true },
        ...getStatus(),
      };
    }

    inFlightDay = dayKey;
    inFlightSource = "la";
    inFlightUntilMs = clock() + inFlightTtlMs;

    const job = (async () => {
      try {
        const cfg = getConfig();
        const targetModel = String(model || "").trim() || cfg.model;
        let record = null;
        const existing = getLatest().latest;
        if (!force && existing && existing.dayKey === dayKey && existing.imageExists) {
          record = { ...existing, absPath: join(filesDir, existing.fileName) };
        } else {
          const effectiveGen = typeof generateFn === "function"
            ? generateFn
            : (opts) => runAiStudioGenerate({
                apiKey: readAiKey(),
                model: opts.model || targetModel,
                prompt: opts.prompt,
                systemInstruction: opts.systemInstruction,
                googleSearch: opts.googleSearch !== false,
                maxOutputTokens: opts.maxOutputTokens,
                temperature: opts.temperature,
                thinkingLevel: opts.thinkingLevel,
                timeoutMs: opts.timeoutMs,
              });
          record = await generateDailyAiBriefing({
            now: nowDate,
            model: targetModel,
            generateFn: effectiveGen,
            renderFn,
            filesDir,
            persistKv: false,
          });
          saveBriefingToKv(record);
          if (filesDir) {
            pruneOldBriefingFiles(filesDir, 14);
          }
        }

        let feishuRes = null;
        if (pushFeishu) {
          const uuid = force
            ? `ai-daily-manual:${record.dayKey}:${clock()}`
            : buildAiDailyImageIdempotencyKey(record.dayKey);
          feishuRes = await sendFeishuImageFn({
            pngPath: join(filesDir, record.fileName),
            fileName: record.fileName,
            dayKey: record.dayKey,
            uuid,
          });
          if (feishuRes?.ok && feishuRes?.delivered) {
            setKv("last_ai_daily_day", record.dayKey);
          }
        }

        lastError = "";
        return {
          ok: Boolean(!pushFeishu || (feishuRes?.ok && feishuRes?.delivered)),
          briefing: getLatest().latest || record,
          feishuRes,
          ...getStatus(),
        };
      } catch (err) {
        lastError = String(err?.message || err).slice(0, 220);
        return {
          ok: false,
          error: lastError,
          ...getStatus(),
        };
      } finally {
        if (runningJob === job) {
          runningJob = null;
          runningJobDay = "";
        }
        if (inFlightDay === dayKey && inFlightSource === "la") {
          inFlightDay = "";
          inFlightSource = "";
          inFlightUntilMs = 0;
        }
      }
    })();

    runningJob = job;
    runningJobDay = dayKey;
    return job;
  }

  async function checkSchedule({
    unpaired = false,
    ready = false,
    macLastSeenMs = 0,
    now = null,
    awaitJob = false,
  } = {}) {
    if (unpaired) return { triggered: false, skipped: "unpaired" };
    if (!ready) return { triggered: false, skipped: "feishu_not_ready" };
    const cfg = getConfig();
    if (!cfg.enabled) return { triggered: false, skipped: "disabled" };

    const nowMs = now instanceof Date ? now.getTime() : (typeof now === "number" ? now : clock());
    const nowDate = new Date(nowMs);
    const homeClock = getHomeClockParts(nowDate);
    const dayKey = homeClock.dayKey;

    const chronos = getKv("chronos_config", {});
    if (isChronosInDnd(chronos, homeClock.minutesOfDay) && !cfg.bypassDnd) {
      return { triggered: false, skipped: "dnd" };
    }
    if (String(getKv("last_ai_daily_day", "") || "") === dayKey) {
      return { triggered: false, skipped: "already_sent" };
    }
    const status = getStatus();
    if (status.aiDailyInFlightDay === dayKey) {
      return { triggered: false, skipped: "in_flight" };
    }
    if (!Number.isFinite(macLastSeenMs) || macLastSeenMs <= 0) {
      return { triggered: false, skipped: "never_seen_mac" };
    }

    const targetMin = parseHmToMinutes(cfg.hour, 8 * 60);
    const macOffline = nowMs - macLastSeenMs > 90_000;
    const minStart = macOffline ? targetMin + 1 : targetMin + 8;
    const maxEnd = targetMin + 240;
    if (homeClock.minutesOfDay < minStart || homeClock.minutesOfDay > maxEnd) {
      return { triggered: false, skipped: "outside_window" };
    }

    if (attemptState.dayKey !== dayKey) {
      attemptState = { dayKey, count: 0, lastMs: 0 };
    }
    const cooldownOk = attemptState.count === 0 || (nowMs - attemptState.lastMs >= 10 * 60_000);
    if (attemptState.count >= 3 || !cooldownOk) {
      return { triggered: false, skipped: "backoff" };
    }

    attemptState.count += 1;
    attemptState.lastMs = nowMs;
    const mode = macOffline ? "offline_takeover" : "timeout_safety_net";
    const jobPromise = runNow({ force: false, pushFeishu: true, model: cfg.model, now: nowDate });
    if (awaitJob) {
      return { triggered: true, mode, result: await jobPromise };
    }
    jobPromise.catch(() => {});
    return { triggered: true, mode };
  }

  return {
    getConfig,
    updateConfig,
    getStatus,
    getLatest,
    readImageBuffer,
    ack,
    runNow,
    checkSchedule,
    getLastError: () => lastError,
  };
}

export function createOutpost({
  token,
  ready,
  bridge,
  queue,
  clock = Date.now,
  lastSeen = 0,
  initialUnpaired = false,
  saveSeen = () => {},
  saveUnpaired = () => {},
  onSetAiKey = null,
  onProbeAiKey = null,
  onSearchRadar = null,
  onAiGenerate = null,
  onAiImage = null,
  readGeneratedImage = null,
  aiDaily = null,
  extra = () => ({}),
  seenPersistIntervalMs = SEEN_PERSIST_INTERVAL_MS,
}) {
  let seen = Number(lastSeen || 0);
  let lastPersistedSeen = seen;
  let unpaired = Boolean(initialUnpaired);
  let closing = false;
  let stopping = null;

  const health = () => ({
    mode: unpaired ? "unpaired" : (bridge.running ? "takeover" : "standby"),
    unpaired,
    autoTakeover: !unpaired,
    autoTakeoverDisabled: unpaired,
    macLastSeenAt: seen ? new Date(seen).toISOString() : null,
    feishuOnline: bridge.online,
    pending: queue.size(),
    ...(aiDaily ? aiDaily.getStatus() : {}),
    ...extra(),
  });

  function persistSeenIfDue(nowMs, force = false) {
    if (force || !lastPersistedSeen || nowMs - lastPersistedSeen >= seenPersistIntervalMs) {
      lastPersistedSeen = nowMs;
      saveSeen(nowMs);
    }
  }

  function tick() {
    if (
      !closing &&
      !stopping &&
      !unpaired &&
      token &&
      ready &&
      seen &&
      clock() - seen > 90000 &&
      !bridge.running
    ) {
      bridge.start();
    }
  }

  async function release() {
    if (!stopping && bridge.running) {
      stopping = bridge.stop().finally(() => {
        stopping = null;
      });
    }
    if (stopping) await stopping;
    if (bridge.running || bridge.online) {
      throw new Error("still connected");
    }
  }

  const expected = Buffer.from(`Bearer ${token}`);

  async function handle(req, res) {
    function send(code, data) {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(data));
    }

    const auth = Buffer.from(req.headers.authorization || "");
    if (!token || auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      return send(401, { error: "unauthorized" });
    }
    if (closing) {
      return send(503, { error: "stopping" });
    }

    try {
      const urlObj = new URL(req.url || "/", "http://127.0.0.1");
      const pathname = urlObj.pathname;
      const routeKey = `${req.method} ${pathname}`;

      if (req.method === "GET" && pathname.startsWith("/api/outpost/ai-image/")) {
        if (typeof readGeneratedImage !== "function") {
          return send(501, { ok: false, error: "ai-image reader not enabled" });
        }
        const fileName = decodeURIComponent(pathname.slice("/api/outpost/ai-image/".length));
        const item = readGeneratedImage(fileName);
        if (!item || !item.buffer) {
          return send(404, { ok: false, error: "generated image not found" });
        }
        res.writeHead(200, {
          "Content-Type": item.mimeType || "image/png",
          "Content-Length": item.buffer.length,
          "Cache-Control": "no-store",
        });
        res.end(item.buffer);
        return;
      }

      if (req.method === "GET" && pathname.startsWith("/api/outpost/ai-daily/image/")) {
        if (!aiDaily) {
          return send(501, { ok: false, error: "ai-daily coordinator not enabled" });
        }
        const fileName = decodeURIComponent(pathname.slice("/api/outpost/ai-daily/image/".length));
        const buf = aiDaily.readImageBuffer(fileName);
        if (!buf) {
          return send(404, { ok: false, error: "image not found" });
        }
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": buf.length,
          "Cache-Control": "no-store",
        });
        res.end(buf);
        return;
      }

      switch (routeKey) {
        case "POST /api/outpost/heartbeat": {
          const hbBody = await readJsonBody(req, 8192).catch(() => ({}));
          if (aiDaily && hbBody?.aiDailyConfig && typeof hbBody.aiDailyConfig === "object") {
            aiDaily.updateConfig(hbBody.aiDailyConfig, hbBody.dnd || null);
          }
          const wasUnpaired = unpaired;
          if (unpaired) {
            unpaired = false;
            saveUnpaired(false);
          }
          seen = clock();
          persistSeenIfDue(seen, wasUnpaired);
          await release(); // no grant until the old worker process has closed its sockets
          if (closing || clock() - seen >= 15000) {
            return send(503, { error: "retry" });
          }
          return send(200, { ...health(), leaseMs: 60000 });
        }

        case "POST /api/outpost/unpair": {
          unpaired = true;
          seen = 0;
          lastPersistedSeen = 0;
          saveUnpaired(true);
          saveSeen(0);
          await release();
          return send(200, {
            ok: true,
            unpaired: true,
            mode: "unpaired",
            feishuOnline: false,
            autoTakeover: false,
            autoTakeoverDisabled: true,
            pending: queue.size(),
          });
        }

        case "POST /api/outpost/ai-key": {
          if (typeof onSetAiKey !== "function") {
            return send(501, { ok: false, error: "ai-key handler not enabled" });
          }
          const body = await readJsonBody(req, 4096);
          const result = onSetAiKey(body || {});
          return send(200, result);
        }

        case "POST /api/outpost/ai-probe": {
          if (typeof onProbeAiKey !== "function") {
            return send(501, { ok: false, error: "ai-probe handler not enabled" });
          }
          const body = await readJsonBody(req, 4096);
          const result = await onProbeAiKey(body || {});
          return send(200, result);
        }

        case "POST /api/outpost/ai-search-radar": {
          if (typeof onSearchRadar !== "function") {
            return send(501, { ok: false, error: "ai-search-radar handler not enabled" });
          }
          const body = await readJsonBody(req, 4096);
          const result = await onSearchRadar(body || {});
          return send(200, result);
        }

        case "POST /api/outpost/ai-generate": {
          if (typeof onAiGenerate !== "function") {
            return send(501, { ok: false, error: "ai-generate handler not enabled" });
          }
          const body = await readJsonBody(req, 8 * 1024 * 1024);
          const result = await onAiGenerate(body || {});
          return send(200, result);
        }

        case "POST /api/outpost/ai-image": {
          if (typeof onAiImage !== "function") {
            return send(501, { ok: false, error: "ai-image handler not enabled" });
          }
          const body = await readJsonBody(req, 32768);
          const result = await onAiImage(body || {});
          return send(200, result);
        }

        case "POST /api/outpost/ai-daily-config": {
          if (!aiDaily) {
            return send(501, { ok: false, error: "ai-daily coordinator not enabled" });
          }
          const body = await readJsonBody(req, 4096);
          return send(200, aiDaily.updateConfig(body || {}, body?.dnd || null));
        }

        case "POST /api/outpost/ai-daily-ack": {
          if (!aiDaily) {
            return send(501, { ok: false, error: "ai-daily coordinator not enabled" });
          }
          const body = await readJsonBody(req, 196608);
          return send(200, aiDaily.ack(body || {}));
        }

        case "POST /api/outpost/ai-daily-run": {
          if (!aiDaily) {
            return send(501, { ok: false, error: "ai-daily coordinator not enabled" });
          }
          const body = await readJsonBody(req, 8192);
          const result = await aiDaily.runNow({
            force: Boolean(body?.force),
            pushFeishu: body?.pushFeishu !== false,
            model: body?.model || "",
            now: body?.now || null,
          });
          return send(200, result);
        }

        case "GET /api/outpost/ai-daily/latest": {
          if (!aiDaily) {
            return send(501, { ok: false, error: "ai-daily coordinator not enabled" });
          }
          return send(200, aiDaily.getLatest());
        }

        case "GET /api/outpost/health":
          return send(200, health());

        case "GET /api/outpost/drain":
          return send(200, { items: queue.drain() });

        case "POST /api/outpost/ack": {
          const body = await readJsonBody(req, 4096);
          return send(200, { acked: queue.ack(body.ids) });
        }

        default:
          return send(404, { error: "not found" });
      }
    } catch (err) {
      const code = typeof err?.statusCode === "number" ? err.statusCode : 400;
      return send(code, { ok: false, error: err?.message || "request failed" });
    }
  }

  return {
    tick,
    health,
    handle,
    checkAiDailySchedule: (opts = {}) => (
      aiDaily
        ? aiDaily.checkSchedule({
            unpaired,
            ready,
            macLastSeenMs: seen,
            ...opts,
          })
        : Promise.resolve({ triggered: false, skipped: "not_configured" })
    ),
    async stop() {
      closing = true;
      if (seen > 0 && seen !== lastPersistedSeen) {
        try {
          saveSeen(seen);
        } catch {
          // ignore shutdown persist failure
        }
      }
      await release();
    },
  };
}

export function childBridge(spawn = () => fork(new URL("./feishu-worker.mjs", import.meta.url), [], { silent: true })) {
  let child = null;
  let online = false;
  let retryAfter = 0;
  return {
    get online() {
      return online;
    },
    get running() {
      return Boolean(child);
    },
    start() {
      if (child || Date.now() < retryAfter) return;
      const p = (child = spawn());
      p.stdout?.resume();
      p.stderr?.resume();
      p.on("error", () => {
        online = false;
      });
      p.on("message", (m) => {
        if (p === child) online = m === "online";
      });
      p.once("close", (code) => {
        if (p === child) {
          online = false;
          child = null;
          if (code !== 0) retryAfter = Date.now() + 30000;
        }
      });
    },
    async stop() {
      const p = child;
      if (!p) return;
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try {
            p.kill("SIGKILL");
          } catch {}
        }, 3500);
        p.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          p.kill("SIGTERM");
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    },
  };
}

async function main() {
  const dir = process.env.ZEUS_DATA_DIR;
  if (!dir?.startsWith("/") || !dir.endsWith("/zeus-la")) {
    throw new Error("Separate ZEUS_DATA_DIR required");
  }
  const { ZEUS_FILES_DIR, getZeusKv: get, setZeusKv: set, zeusDb: db } = await import(`${ZEUS_SRC}/store.mjs`);
  const { runChronosHeartbeatTick, shutdownZeusEngine } = await import(`${ZEUS_SRC}/engine.mjs`);
  const { personalAppMatches } = await import(`${ZEUS_SRC}/feishu-bridge.mjs`);
  const env = process.env;
  const token = env.ZEUS_OUTPOST_TOKEN?.trim() || "";
  const ready = Boolean(env.FEISHU_APP_SECRET?.trim() && personalAppMatches(env.FEISHU_APP_ID));

  if (!get("linux_initialized", false)) {
    const cfg = get("chronos_config", {});
    set("chronos_config", {
      ...cfg,
      nightWatchLock: false,
      chords: { ...cfg.chords, highPriorityIntel: false, dawnBriefing: false, weatherAlert: false },
    });
    set("aquila_covenants", { ...get("aquila_covenants", {}), autoPushFeishu: false, autoPushMacBanner: false });
    set("linux_initialized", true);
  }

  const aiKeyStore = createAiKeyStore(dir, { getKv: get, setKv: set, env });
  const aiDaily = createLaAiDailyCoordinator({
    filesDir: ZEUS_FILES_DIR,
    getKv: get,
    setKv: set,
    readAiKey: () => aiKeyStore.readKey(),
  });
  const queue = outpostQueue(db);
  const ctrl = createOutpost({
    token,
    ready,
    bridge: childBridge(),
    queue,
    aiDaily,
    lastSeen: Number(get("macLastSeenAt", 0)),
    initialUnpaired: Boolean(get("outpost_unpaired", false)),
    saveSeen: (ms) => set("macLastSeenAt", ms),
    saveUnpaired: (flag) => set("outpost_unpaired", Boolean(flag)),
    onSetAiKey: (body) => aiKeyStore.save(body),
    onProbeAiKey: async (body) => {
      const explicit = String(body?.apiKey || "").trim();
      const effectiveKey = explicit || aiKeyStore.readKey();
      return probeAiStudioModels({ apiKey: effectiveKey });
    },
    onSearchRadar: async (body) => {
      const effectiveKey = aiKeyStore.readKey();
      return runAiStudioSearchRadar({ apiKey: effectiveKey, model: body?.model || DEFAULT_SEARCH_RADAR_MODEL });
    },
    onAiGenerate: async (body) => {
      const effectiveKey = aiKeyStore.readKey();
      return runAiStudioGenerate({
        apiKey: effectiveKey,
        model: body?.model || "gemini-4-carbon",
        prompt: body?.prompt || "",
        systemInstruction: body?.systemInstruction || "",
        inlineImages: Array.isArray(body?.inlineImages) ? body.inlineImages : [],
        googleSearch: body?.googleSearch !== false,
        maxOutputTokens: body?.maxOutputTokens,
        temperature: body?.temperature,
        thinkingLevel: body?.thinkingLevel,
        timeoutMs: body?.timeoutMs,
      });
    },
    onAiImage: async (body) => {
      const effectiveKey = aiKeyStore.readKey();
      return runAiStudioImageGenerate({
        apiKey: effectiveKey,
        prompt: body?.prompt || "",
        model: body?.model || "gemini-nano-banana-3",
        aspectRatio: body?.aspectRatio || "1:1",
        filesDir: ZEUS_FILES_DIR,
        timeoutMs: body?.timeoutMs,
      });
    },
    readGeneratedImage: (fileName) => readGeneratedImageBuffer(ZEUS_FILES_DIR, fileName),
    extra: () => ({
      feishuConfigured: ready,
      ...aiKeyStore.summary(),
      radarChecked: db.prepare("SELECT count(*) n FROM aquila_sources WHERE enabled=1 AND last_checked_at<>''").get().n,
      radar: get("aquila_http", {}),
    }),
  });

  const server = http.createServer({ requestTimeout: 130000 }, ctrl.handle);
  server.on("error", () => console.error("Outpost loopback unavailable"));
  if (token) server.listen(17886, "127.0.0.1");

  function pulse() {
    runChronosHeartbeatTick().catch(() => {});
    ctrl.checkAiDailySchedule().catch(() => {});
    const f = join(dir, "health.json");
    try {
      writeFileSync(`${f}.new`, JSON.stringify({ utc: new Date().toISOString(), ...ctrl.health() }), { mode: 0o600 });
      renameSync(`${f}.new`, f);
    } catch {
      // ignore
    }
  }

  pulse();
  const job = setInterval(pulse, 45000);
  const timer = setInterval(() => {
    try {
      ctrl.tick();
    } catch {
      // ignore
    }
  }, 1000);

  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.once(sig, async () => {
      clearInterval(job);
      clearInterval(timer);
      server.close();
      await ctrl.stop();
      await shutdownZeusEngine();
      process.exit(0);
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error("Outpost initialization failed");
    process.exitCode = 1;
  });
}
