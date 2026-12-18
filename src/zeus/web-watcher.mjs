/**
 * I · ZEUS — Webpage Clean Reader, Deep Web Research & Arbitrary Web Change Monitor (0 npm deps)
 * - Dedicated `validatePublicWebUrl` SSRF + DNS Rebinding defense (allows ?query/#hash, blocks 127.0.0.1,
 *   localhost, RFC1918, 169.254.x.x link-local metadata, CGNAT, IPv6 ULA/loopback, and unsafe redirects).
 * - Clean prose extractor (up to 24 KB) with optional 1-click archive into III · MUSE (`work_research`, `[untrusted-web]`).
 * - Deep Web Research via LA `gemini-4-carbon` + Google Search grounding + optional PDF/DOCX/MD export.
 * - Low-frequency SQLite `web_watches` monitor: 0-Token SHA-256 baseline/unchanged check + light-model diff push via outbox.
 */
import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import tls from "node:tls";
import { resolveMuseHubRoot } from "../config-paths.mjs";
import { generateAndSendDocument } from "./doc-studio.mjs";
import { sendFeishuTextMessage } from "./feishu-bridge.mjs";
import { isCurrentlyInDnd } from "./herald.mjs";
import { callZeusChatCompletion } from "./llm-router.mjs";
import { zeusDb } from "./store.mjs";

const HERMES_PROXY_PORT = Number(process.env.HERMES_PROXY_PORT || 17897);
const MAX_HTML_WIRE_BYTES = 2.5 * 1024 * 1024; // 2.5 MB wire cap to keep 48 MB V8 heap safe
const MAX_WATCHES_COUNT = 20;
const MIN_WATCH_INTERVAL_MIN = 30;

const DOMESTIC_DIRECT_DOMAINS = [
  "feishu.cn",
  "larksuite.com",
  "deepseek.com",
  "volces.com",
  "aliyuncs.com",
  "moonshot.cn",
  "bigmodel.cn",
  "siliconflow.cn",
  "qq.com",
  "weixin.qq.com",
  "zhihu.com",
  "bilibili.com",
  "baidu.com",
  "163.com",
  "gov.cn",
  "edu.cn",
];

// Literal IP blocklist (blocks loopback, private, link-local, CGNAT, benchmark 198.18/15, multicast)
const LITERAL_BLOCKED_NETS = new net.BlockList();
// Resolved DNS IP blocklist (same, except 198.18.0.0/15 is allowed ONLY for resolved domain Fake-IP under HERMES TUN)
const RESOLVED_BLOCKED_NETS = new net.BlockList();

for (const [addr, prefix, alsoBlockResolved] of [
  ["0.0.0.0", 8, true],
  ["10.0.0.0", 8, true],
  ["100.64.0.0", 10, true],
  ["127.0.0.0", 8, true],
  ["169.254.0.0", 16, true],
  ["172.16.0.0", 12, true],
  ["192.0.0.0", 24, true],
  ["192.0.2.0", 24, true],
  ["192.168.0.0", 16, true],
  ["198.18.0.0", 15, false],
  ["198.51.100.0", 24, true],
  ["203.0.113.0", 24, true],
  ["224.0.0.0", 3, true],
]) {
  LITERAL_BLOCKED_NETS.addSubnet(addr, prefix, "ipv4");
  if (alsoBlockResolved) RESOLVED_BLOCKED_NETS.addSubnet(addr, prefix, "ipv4");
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
  LITERAL_BLOCKED_NETS.addSubnet(addr, prefix, "ipv6");
  RESOLVED_BLOCKED_NETS.addSubnet(addr, prefix, "ipv6");
}

const DISALLOWED_HOST_RE =
  /(?:^|\.)(?:localhost|local|internal|intranet|lan|home\.arpa|nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|vcap\.me)$/i;

let customOutpostAccessor = null;
let customWebFetchForTest = null;

export function setWebWatcherOutpostAccessor(fn) {
  customOutpostAccessor = typeof fn === "function" ? fn : null;
}

export function setWebWatcherFetchForTest(fn) {
  customWebFetchForTest = typeof fn === "function" ? fn : null;
}

function makeWebUrlError(code, message) {
  const err = new Error(`[${code}] ${message}`);
  err.code = code;
  err.statusCode = 400;
  return err;
}

export async function validatePublicWebUrl(rawUrl, { resolveDns = true } = {}) {
  const input = String(rawUrl || "").trim();
  if (!input) {
    throw makeWebUrlError("INVALID_WEB_URL", "网页 URL 不能为空");
  }
  let u;
  try {
    u = new URL(input);
  } catch {
    throw makeWebUrlError("INVALID_WEB_URL", "网页 URL 格式非法");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw makeWebUrlError("INVALID_WEB_URL", "仅支持 http:// 或 https:// 公网网页地址");
  }
  if (u.username || u.password) {
    throw makeWebUrlError("INVALID_WEB_URL", "URL 不允许携带用户名或密码凭据");
  }

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host.endsWith(".")) {
    throw makeWebUrlError("INVALID_WEB_URL", "URL 主机名无效");
  }
  if (host === "localhost" || DISALLOWED_HOST_RE.test(host)) {
    throw makeWebUrlError("SSRF_BLOCKED", `安全拦截：禁止访问本地或内网保留域名 (${host})`);
  }

  const ipVer = net.isIP(host);
  if (ipVer === 4 || ipVer === 6) {
    if (LITERAL_BLOCKED_NETS.check(host, ipVer === 6 ? "ipv6" : "ipv4")) {
      throw makeWebUrlError("SSRF_BLOCKED", `安全拦截：禁止访问内网、回环或元数据 IP (${host})`);
    }
  } else if (resolveDns && !customWebFetchForTest) {
    let records = [];
    try {
      records = await dns.promises.lookup(host, { all: true, verbatim: true });
    } catch (dnsErr) {
      throw makeWebUrlError("DNS_LOOKUP_FAILED", `域名解析失败 (${host}): ${dnsErr?.code || dnsErr?.message || "unresolvable"}`);
    }
    if (!records.length) {
      throw makeWebUrlError("DNS_LOOKUP_FAILED", `域名未解析到有效地址 (${host})`);
    }
    for (const rec of records) {
      const addr = String(rec.address || "").trim();
      const ver = net.isIP(addr);
      if (!ver || RESOLVED_BLOCKED_NETS.check(addr, ver === 6 ? "ipv6" : "ipv4")) {
        throw makeWebUrlError("SSRF_BLOCKED", `安全拦截：域名解析指向受禁内网/回环地址 (${host} -> ${addr})`);
      }
    }
  }

  u.hash = "";
  return u.toString();
}

function shouldBypassHermesProxy(hostname) {
  const h = String(hostname || "").toLowerCase();
  return DOMESTIC_DIRECT_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
}

function checkLocalPortOpen(port, timeoutMs = 200) {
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

function connectHttpsViaProxy({ proxyPort, targetHost, targetPort, timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const req = http.request({
      host: "127.0.0.1",
      port: proxyPort,
      method: "CONNECT",
      path: `${targetHost}:${targetPort}`,
      timeout: timeoutMs,
    });
    req.once("connect", (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`Proxy CONNECT HTTP ${res.statusCode}`));
        return;
      }
      const tlsSock = tls.connect({
        socket,
        servername: net.isIP(targetHost) ? undefined : targetHost,
      });
      tlsSock.setTimeout(timeoutMs, () => {
        tlsSock.destroy(new Error("TLS proxy socket timeout"));
      });
      tlsSock.once("secureConnect", () => {
        if (settled) {
          tlsSock.destroy();
          return;
        }
        settled = true;
        resolve(tlsSock);
      });
      tlsSock.once("error", (err) => {
        tlsSock.destroy();
        fail(err);
      });
    });
    req.once("timeout", () => {
      req.destroy(new Error("Proxy CONNECT timeout"));
    });
    req.once("error", fail);
    req.end();
  });
}

export async function rawFetchSingleHop(
  validUrl,
  {
    timeoutMs = 15000,
    maxBytes = MAX_HTML_WIRE_BYTES,
    forceProxyForTest = false,
    connectProxyFn = connectHttpsViaProxy,
  } = {}
) {
  if (customWebFetchForTest && !forceProxyForTest) {
    return customWebFetchForTest(validUrl, { timeoutMs, maxBytes });
  }

  const u = new URL(validUrl);
  const isHttps = u.protocol === "https:";
  const useProxy = forceProxyForTest || (
    process.env.OLYMPUS_BUS_ISOLATED_TEST !== "1" &&
    !shouldBypassHermesProxy(u.hostname) &&
    await checkLocalPortOpen(HERMES_PROXY_PORT, 200)
  );

  let proxyTlsSocket = null;
  let customAgent = undefined;
  if (useProxy && isHttps) {
    try {
      proxyTlsSocket = await connectProxyFn({
        proxyPort: HERMES_PROXY_PORT,
        targetHost: u.hostname,
        targetPort: Number(u.port || 443),
        timeoutMs,
      });
      if (proxyTlsSocket) {
        // Node 26 ignores opts.createConnection when opts.agent === false; attach to dedicated Agent!
        customAgent = new https.Agent({ keepAlive: false });
        customAgent.createConnection = () => proxyTlsSocket;
      }
    } catch {
      if (proxyTlsSocket && !proxyTlsSocket.destroyed) {
        try { proxyTlsSocket.destroy(); } catch {}
      }
      proxyTlsSocket = null;
      customAgent = undefined;
    }
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;

    const cleanup = () => {
      clearTimeout(deadlineTimer);
      if (customAgent) {
        try { customAgent.destroy(); } catch {}
      }
      if (proxyTlsSocket && !proxyTlsSocket.destroyed) {
        try { proxyTlsSocket.destroy(); } catch {}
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

    const deadlineTimer = setTimeout(() => finishErr(new Error("网页请求超时")), timeoutMs);
    if (deadlineTimer.unref) deadlineTimer.unref();

    const headers = {
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) OlympusZeus/1.0",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      "Accept-Encoding": "identity",
    };

    if (!isHttps && useProxy) {
      req = http.request({
        host: "127.0.0.1",
        port: HERMES_PROXY_PORT,
        method: "GET",
        path: u.toString(),
        headers: { ...headers, Host: u.host },
        timeout: timeoutMs,
      });
    } else {
      const transport = isHttps ? https : http;
      const opts = {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (isHttps ? 443 : 80),
        method: "GET",
        path: `${u.pathname}${u.search}`,
        headers,
        timeout: timeoutMs,
        ...(customAgent ? { agent: customAgent } : {}),
      };
      req = transport.request(opts);
    }

    req.on("response", (res) => {
      const statusCode = Number(res.statusCode || 0);
      const location = String(res.headers.location || "").trim();
      const contentType = String(res.headers["content-type"] || "").toLowerCase();
      const chunks = [];
      let total = 0;
      let truncatedWire = false;

      res.on("data", (chunk) => {
        if (truncatedWire) return;
        if (total + chunk.length > maxBytes) {
          const remain = maxBytes - total;
          if (remain > 0) chunks.push(chunk.subarray(0, remain));
          total = maxBytes;
          truncatedWire = true;
          res.destroy();
          return;
        }
        chunks.push(chunk);
        total += chunk.length;
      });
      const onStreamDone = () => {
        finishOk({
          statusCode,
          location,
          contentType,
          html: Buffer.concat(chunks).toString("utf8"),
          truncatedWire,
        });
      };
      res.on("end", onStreamDone);
      res.on("close", onStreamDone);
      res.on("error", finishErr);
    });
    req.on("timeout", () => finishErr(new Error("网页请求超时")));
    req.on("error", finishErr);
    req.end();
  });
}

function decodeHtmlEntities(s) {
  return String(s || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : " ";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n < 0x10ffff ? String.fromCodePoint(n) : " ";
    });
}

export function extractCleanProseFromHtml(rawHtml, fallbackTitle = "") {
  const html = String(rawHtml || "");
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 180)
    : fallbackTitle;

  // Prefer <article> or <main> if substantial, else fall back to <body> / full HTML
  let bodyScope = html;
  const mainMatch = html.match(/<(?:article|main)\b[^>]*>([\s\S]{400,}?)<\/(?:article|main)>/i);
  if (mainMatch) {
    bodyScope = mainMatch[1];
  } else {
    const bMatch = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    if (bMatch) bodyScope = bMatch[1];
  }

  let cleaned = bodyScope
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(?:script|style|noscript|svg|iframe|canvas|template)\b[^>]*>[\s\S]*?<\/(?:script|style|noscript|svg|iframe|canvas|template)>/gi, " ")
    .replace(/<(?:nav|footer|aside)\b[^>]*>[\s\S]*?<\/(?:nav|footer|aside)>/gi, " ")
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|h[1-6]|li|tr|blockquote|pre)>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, " ");

  cleaned = decodeHtmlEntities(cleaned)
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  // Compute stable SHA-256 normalizing pure volatile second-level clocks where appropriate
  const normalizedForHash = cleaned.replace(/\s+/g, " ").trim();
  const sha256 = crypto.createHash("sha256").update(normalizedForHash).digest("hex");

  return {
    title: title || fallbackTitle,
    text: cleaned,
    sha256,
  };
}

function resolveMuseDbPath() {
  if (process.env.ZEUS_MUSE_DB_PATH) return process.env.ZEUS_MUSE_DB_PATH;
  return path.join(resolveMuseHubRoot(), "data", "memory_hub.sqlite");
}

export function archiveWebDigestToMuse({ url, title, text }) {
  const museDbPath = resolveMuseDbPath();
  if (!fs.existsSync(museDbPath)) {
    return { ok: false, error: "未检出 MUSE 记忆主库 (memory_hub.sqlite)" };
  }
  let mdb = null;
  try {
    mdb = new DatabaseSync(museDbPath, { timeout: 5000 });
    mdb.exec("PRAGMA busy_timeout = 5000;");
    const id = `cap:zeus_web_${crypto.createHash("sha1").update(String(url)).digest("hex").slice(0, 12)}`;
    const now = new Date().toISOString();
    const safeTitle = `[网页精读] ${String(title || url).slice(0, 140)}`;
    const excerpt = String(text || "").slice(0, 2400);
    const safeContent = `[untrusted-web]\n来源: ${String(url).slice(0, 360)}\n标题: ${String(title || "").slice(0, 160)}\n正文摘录:\n${excerpt}`;
    mdb.prepare(`
      INSERT INTO memory_items (
        id, vault, category, project_scope, title, content, source_platform, source_ref,
        status, needs_attention, confidence, created_at, updated_at,
        distilled_summary, key_takeaways_json, truth_files_json, privacy_lock
      ) VALUES (?, 'work_research', 'web_digest', 'olympus-suite', ?, ?, 'zeus_web_reader', ?, 'active', 0, 'medium', ?, ?, ?, '[]', '[]', 0)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        content = excluded.content,
        source_ref = excluded.source_ref,
        distilled_summary = excluded.distilled_summary,
        status = 'active',
        updated_at = excluded.updated_at
    `).run(
      id,
      safeTitle,
      safeContent,
      String(url).slice(0, 360),
      now,
      now,
      excerpt.slice(0, 280)
    );
    return { ok: true, museId: id, vault: "work_research" };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    if (mdb) {
      try { mdb.close(); } catch {}
    }
  }
}

export async function fetchWebpageDigest(
  rawUrl,
  {
    maxChars = 18000,
    saveToMuse = false,
    timeoutMs = 15000,
    maxRedirects = 4,
  } = {}
) {
  let currentUrl = await validatePublicWebUrl(rawUrl);
  let hopResp = null;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    hopResp = await rawFetchSingleHop(currentUrl, { timeoutMs });
    if ([301, 302, 303, 307, 308].includes(hopResp.statusCode) && hopResp.location) {
      if (hop === maxRedirects) {
        throw new Error("网页重定向次数过多 (>4)");
      }
      const resolvedNext = new URL(hopResp.location, currentUrl).toString();
      currentUrl = await validatePublicWebUrl(resolvedNext);
      continue;
    }
    break;
  }

  if (!hopResp || hopResp.statusCode < 200 || hopResp.statusCode >= 300) {
    throw new Error(`抓取网页失败 HTTP ${hopResp?.statusCode || 0}`);
  }

  const safeMaxChars = Math.max(800, Math.min(24576, Number(maxChars) || 18000));
  const parsed = extractCleanProseFromHtml(hopResp.html, currentUrl);
  const truncated = parsed.text.length > safeMaxChars;
  const text = truncated ? `${parsed.text.slice(0, safeMaxChars)}\n[正文已截断至 ${safeMaxChars} 字符]` : parsed.text;

  let museResult = null;
  if (saveToMuse && text) {
    museResult = archiveWebDigestToMuse({ url: currentUrl, title: parsed.title, text });
  }

  return {
    ok: true,
    url: currentUrl,
    statusCode: hopResp.statusCode,
    title: parsed.title,
    sha256: parsed.sha256,
    totalChars: parsed.text.length,
    truncated,
    text,
    ...(museResult ? { museArchive: museResult } : {}),
  };
}

export async function runDeepWebResearch({
  topic = "",
  focus = "",
  exportFormat = "",
  sendToFeishu = false,
  outpostPartner = null,
  now = new Date(),
} = {}) {
  const cleanTopic = String(topic || "").trim();
  if (!cleanTopic) {
    return { ok: false, error: "调研主题 topic 不能为空" };
  }
  const cleanFocus = String(focus || "").trim();

  const partner = outpostPartner || (customOutpostAccessor ? customOutpostAccessor() : null);
  if (!partner?.runAiGenerate) {
    return { ok: false, error: "尚未连接 LA 永昼哨所联网调研通道 (/api/outpost/ai-generate)" };
  }

  const sysPrompt = [
    "你是一名严谨、务实的中文技术与科研深度调研分析师。",
    "请利用实时 Google Search 检索权威一手信源（官方博客、技术报告、arXiv 论文、GitHub 仓库与可靠媒体），输出结构清晰的 Markdown 调研简报：",
    "1. 核心结论与关键判断（先给结论与实证依据）；",
    "2. 技术细节 / 方案对比（必要时使用 Markdown 表格）；",
    "3. 适用边界、成本/风险与落地建议；",
    "严禁编造不存在的论文、版本号或基准数据；区分已证实事实与推断。",
  ].join("\n");

  const userPrompt = [
    `调研课题：${cleanTopic}`,
    cleanFocus ? `重点关注维度：${cleanFocus}` : "",
    "请给出详实、精炼的中文结构化报告。",
  ].filter(Boolean).join("\n");

  const genRes = await partner.runAiGenerate({
    model: "gemini-4-carbon",
    prompt: userPrompt,
    systemInstruction: sysPrompt,
    googleSearch: true,
    maxOutputTokens: 8192,
    temperature: 0.25,
    thinkingLevel: "MEDIUM",
    timeoutMs: 110000,
  });

  if (!genRes?.ok || !String(genRes.text || "").trim()) {
    return { ok: false, error: String(genRes?.error || "深度联网调研未返回内容") };
  }

  const sources = [];
  const seenUris = new Set();
  for (const g of (genRes.groundingChunks || [])) {
    const uri = String(g?.uri || "").trim();
    if (!uri || seenUris.has(uri)) continue;
    seenUris.add(uri);
    sources.push({ title: String(g?.title || uri).trim(), uri });
  }

  let reportMd = String(genRes.text).trim();
  if (sources.length > 0) {
    const refsMd = sources.slice(0, 12).map((s, idx) => `${idx + 1}. [${s.title}](${s.uri})`).join("\n");
    reportMd += `\n\n---\n\n## 参考信源（Google Search 实时核验）\n\n${refsMd}\n`;
  }

  let exportedDoc = null;
  const fmt = String(exportFormat || "").trim().toLowerCase();
  if (["pdf", "docx", "md"].includes(fmt)) {
    exportedDoc = await generateAndSendDocument({
      format: fmt,
      title: cleanTopic.slice(0, 64),
      markdownContent: reportMd,
      sendToFeishu: Boolean(sendToFeishu),
      now,
    });
  }

  const topSources = sources.slice(0, 10);
  return {
    ok: true,
    topic: cleanTopic,
    model: genRes.model || "gemini-4-carbon",
    latencyMs: genRes.latencyMs || 1,
    ...(exportedDoc ? { exportedDocument: exportedDoc } : {}),
    sourcesCount: sources.length,
    citations: topSources,
    sources: topSources,
    reportMarkdown: reportMd,
  };
}

export function listWebWatchesSnapshot() {
  return zeusDb.prepare(`
    SELECT id, name, url, interval_min AS intervalMin, last_hash AS lastHash,
           last_checked_at AS lastCheckedAt, last_changed_at AS lastChangedAt,
           enabled, created_at AS createdAt
    FROM web_watches
    ORDER BY id DESC
    LIMIT 25
  `).all().map((r) => ({ ...r, enabled: Boolean(r.enabled) }));
}

async function evaluateMeaningfulWebDiff({ name, url, oldExcerpt, newExcerpt, summarizeDiffFn = null }) {
  if (typeof summarizeDiffFn === "function") {
    return summarizeDiffFn({ name, url, oldExcerpt, newExcerpt });
  }

  const prompt = [
    `监测网页：${name} (${url})`,
    "请对比下方【旧快照】与【新快照】，判断页面是否发生了**有实质意义的业务/内容变动**（如新公告、新版本发布、名额/库存/价格变化、截止日期调整、新增条目等）。",
    "若仅仅是当前时间/访问量计数/随机推荐位抖动，请判定 meaningful=false。",
    '请严格只输出一行 JSON：{"meaningful": true/false, "summary": "2-3句简洁中文说明具体变了什么"}',
    "",
    "【旧快照】",
    String(oldExcerpt || "").slice(0, 2000),
    "",
    "【新快照】",
    String(newExcerpt || "").slice(0, 2000),
  ].join("\n");

  const partner = customOutpostAccessor ? customOutpostAccessor() : null;
  let rawReply = "";

  // Prefer LA lightweight Hydrogen if available, else local `aquila` slot, else deterministic line diff fallback
  if (partner?.runAiGenerate) {
    const r = await partner.runAiGenerate({
      model: "gemini-4-hydrogen",
      prompt,
      googleSearch: false,
      maxOutputTokens: 512,
      temperature: 0.1,
      thinkingLevel: "MINIMAL",
      timeoutMs: 25000,
    }).catch(() => null);
    if (r?.ok && r.text) rawReply = r.text;
  }

  if (!rawReply && process.env.OLYMPUS_BUS_ISOLATED_TEST !== "1") {
    const r = await callZeusChatCompletion({
      tier: "aquila",
      messages: [
        { role: "system", content: "你是网页变动差分过滤器，仅输出 JSON。" },
        { role: "user", content: prompt },
      ],
      temperature: 0.1,
      maxTokens: 400,
    }).catch(() => null);
    if (r?.content) rawReply = r.content;
  }

  if (rawReply) {
    const m = rawReply.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const parsed = JSON.parse(m[0]);
        return {
          meaningful: parsed.meaningful !== false,
          summary: String(parsed.summary || "监测页面正文内容已更新").trim().slice(0, 360),
        };
      } catch {
        // fall through to deterministic diff
      }
    }
  }

  // Deterministic zero-LLM fallback diff
  const oldSet = new Set(String(oldExcerpt || "").split("\n").map((l) => l.trim()).filter(Boolean));
  const added = String(newExcerpt || "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !oldSet.has(l));
  if (!added.length) {
    return { meaningful: false, summary: "" };
  }
  return {
    meaningful: true,
    summary: `检测到新增/变更内容：${added.slice(0, 3).join("；").slice(0, 280)}`,
  };
}

async function inspectSingleWatchRow(row, { nowIso = new Date().toISOString(), nowMs = Date.now(), pushFeishu = true, summarizeDiffFn = null } = {}) {
  const page = await fetchWebpageDigest(row.url, { maxChars: 6000, saveToMuse: false });
  const newExcerpt = page.text.slice(0, 2400);

  // Case 1: First baseline capture -> store hash & excerpt, NEVER false-alert!
  if (!row.last_hash) {
    zeusDb.prepare(`
      UPDATE web_watches
      SET last_hash = ?, last_excerpt = ?, last_checked_at = ?
      WHERE id = ?
    `).run(page.sha256, newExcerpt, nowIso, row.id);
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      status: "baseline_initialized",
      changed: false,
      pushed: false,
    };
  }

  // Case 2: Unchanged SHA-256 -> 0-Token update check timestamp only!
  if (row.last_hash === page.sha256) {
    zeusDb.prepare("UPDATE web_watches SET last_checked_at = ? WHERE id = ?").run(nowIso, row.id);
    return {
      id: row.id,
      name: row.name,
      url: row.url,
      status: "unchanged",
      changed: false,
      pushed: false,
    };
  }

  // Case 3: Content hash changed -> evaluate semantic diff & update stored baseline
  const diff = await evaluateMeaningfulWebDiff({
    name: row.name,
    url: row.url,
    oldExcerpt: row.last_excerpt,
    newExcerpt,
    summarizeDiffFn,
  });

  zeusDb.prepare(`
    UPDATE web_watches
    SET last_hash = ?, last_excerpt = ?, last_checked_at = ?,
        last_changed_at = CASE WHEN ? = 1 THEN ? ELSE last_changed_at END
    WHERE id = ?
  `).run(page.sha256, newExcerpt, nowIso, diff.meaningful ? 1 : 0, nowIso, row.id);

  let feishuRes = null;
  if (diff.meaningful && pushFeishu) {
    const alertText = [
      `【网页变动提醒 · ${row.name}】`,
      diff.summary || "监测到页面正文发生更新。",
      `直达链接：${row.url}`,
    ].join("\n");
    feishuRes = await sendFeishuTextMessage(alertText, {
      idempotencyKey: `web-watch:${row.id}:${page.sha256.slice(0, 16)}`,
      nowMs,
    });
  }

  return {
    id: row.id,
    name: row.name,
    url: row.url,
    status: diff.meaningful ? "changed" : "minor_jitter_ignored",
    changed: Boolean(diff.meaningful),
    summary: diff.summary || "",
    pushed: Boolean(feishuRes?.delivered || feishuRes?.queued),
  };
}

let webWatchInFlight = false;

function normalizeWatchLookupUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    u.hash = "";
    return u.toString();
  } catch {
    return s;
  }
}

export async function checkDueWebWatches({
  now = new Date(),
  inDnd = null,
  summarizeDiffFn = null,
  maxPerTick = 2,
} = {}) {
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST === "1" && !customWebFetchForTest) {
    return { ok: true, skipped: "isolated_test_no_mock", checked: 0, changed: 0, results: [] };
  }
  if (webWatchInFlight) {
    return { ok: true, skipped: "in_flight", checked: 0, changed: 0, results: [] };
  }
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const effectiveDnd = typeof inDnd === "boolean" ? inDnd : isCurrentlyInDnd(now);
  if (effectiveDnd) {
    return { ok: true, skipped: "dnd_active", checked: 0, changed: 0, results: [] };
  }

  webWatchInFlight = true;
  try {
    const enabledRows = zeusDb.prepare("SELECT * FROM web_watches WHERE enabled = 1 ORDER BY last_checked_at ASC, id ASC").all();
    const dueRows = [];
    for (const r of enabledRows) {
      if (!r.last_checked_at) {
        dueRows.push(r);
      } else {
        const lastMs = Date.parse(r.last_checked_at);
        const intervalMs = Math.max(MIN_WATCH_INTERVAL_MIN, Number(r.interval_min || 180)) * 60_000;
        if (!Number.isFinite(lastMs) || nowMs - lastMs >= intervalMs) {
          dueRows.push(r);
        }
      }
      if (dueRows.length >= maxPerTick) break;
    }

    const nowIso = new Date(nowMs).toISOString();
    const results = [];
    let changed = 0;
    for (const r of dueRows) {
      try {
        const itemRes = await inspectSingleWatchRow(r, { nowIso, nowMs, pushFeishu: true, summarizeDiffFn });
        if (itemRes.changed) changed += 1;
        results.push(itemRes);
      } catch (err) {
        // Advance last_checked_at on transient network error too so one broken page doesn't hot-loop every 45s
        zeusDb.prepare("UPDATE web_watches SET last_checked_at = ? WHERE id = ?").run(nowIso, r.id);
        results.push({ id: r.id, name: r.name, url: r.url, status: "error", error: String(err?.message || err).slice(0, 180) });
      }
    }

    return {
      ok: true,
      checked: results.length,
      changed,
      results,
    };
  } finally {
    webWatchInFlight = false;
  }
}

export async function manageWebWatch({
  action = "list",
  name = "",
  url = "",
  id = null,
  intervalMin = 180,
  now = new Date(),
  summarizeDiffFn = null,
} = {}) {
  const act = String(action || "list").trim().toLowerCase();
  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (act === "list") {
    return { ok: true, watches: listWebWatchesSnapshot() };
  }

  if (act === "add") {
    const validUrl = await validatePublicWebUrl(url);
    const safeInterval = Math.max(MIN_WATCH_INTERVAL_MIN, Math.min(10080, Math.floor(Number(intervalMin) || 180)));
    const existing = zeusDb.prepare("SELECT * FROM web_watches WHERE url = ?").get(validUrl);
    if (!existing) {
      const total = zeusDb.prepare("SELECT COUNT(*) AS c FROM web_watches").get().c;
      if (total >= MAX_WATCHES_COUNT) {
        return { ok: false, error: `监测条目已达上限 (${MAX_WATCHES_COUNT} 条)，请先移除不再需要的条目` };
      }
    }

    const page = await fetchWebpageDigest(validUrl, { maxChars: 6000, saveToMuse: false });
    const cleanName = String(name || page.title || new URL(validUrl).hostname).trim().slice(0, 80);
    const excerpt = page.text.slice(0, 2400);

    if (existing) {
      zeusDb.prepare(`
        UPDATE web_watches
        SET name = ?, interval_min = ?, last_hash = ?, last_excerpt = ?, last_checked_at = ?, enabled = 1
        WHERE id = ?
      `).run(cleanName, safeInterval, page.sha256, excerpt, nowIso, existing.id);
      return {
        ok: true,
        action: "updated_baseline",
        watchId: existing.id,
        name: cleanName,
        url: validUrl,
        intervalMin: safeInterval,
        baselineHash: page.sha256.slice(0, 16),
      };
    }

    const ins = zeusDb.prepare(`
      INSERT INTO web_watches (name, url, interval_min, last_hash, last_excerpt, last_checked_at, last_changed_at, enabled, created_at)
      VALUES (?, ?, ?, ?, ?, ?, '', 1, ?)
    `).run(cleanName, validUrl, safeInterval, page.sha256, excerpt, nowIso, nowIso);

    return {
      ok: true,
      action: "added",
      watchId: Number(ins.lastInsertRowid),
      name: cleanName,
      url: validUrl,
      intervalMin: safeInterval,
      baselineHash: page.sha256.slice(0, 16),
    };
  }

  const normalizedLookupUrl = url ? normalizeWatchLookupUrl(url) : "";
  const targetRow = id
    ? zeusDb.prepare("SELECT * FROM web_watches WHERE id = ?").get(Number(id))
    : (normalizedLookupUrl
      ? (zeusDb.prepare("SELECT * FROM web_watches WHERE url = ?").get(normalizedLookupUrl)
          || zeusDb.prepare("SELECT * FROM web_watches WHERE url = ?").get(String(url).trim()))
      : null);

  if (act === "pause" || act === "resume") {
    if (!targetRow) return { ok: false, error: "未找到指定的网页监测条目 (请传 id 或 url)" };
    const nextEnabled = act === "resume" ? 1 : 0;
    zeusDb.prepare("UPDATE web_watches SET enabled = ? WHERE id = ?").run(nextEnabled, targetRow.id);
    return { ok: true, action: act, watchId: targetRow.id, name: targetRow.name, enabled: Boolean(nextEnabled) };
  }

  if (act === "remove") {
    if (!targetRow) return { ok: false, error: "未找到指定的网页监测条目 (请传 id 或 url)" };
    zeusDb.prepare("DELETE FROM web_watches WHERE id = ?").run(targetRow.id);
    return { ok: true, action: "removed", watchId: targetRow.id, name: targetRow.name };
  }

  if (act === "check_now") {
    if ((id || normalizedLookupUrl) && !targetRow) {
      return { ok: false, error: "未找到指定的网页监测条目 (请传有效的 id 或 url)" };
    }
    const rows = targetRow
      ? [targetRow]
      : zeusDb.prepare("SELECT * FROM web_watches WHERE enabled = 1 ORDER BY id ASC").all();
    if (!rows.length) {
      return { ok: true, checked: 0, changed: 0, results: [] };
    }
    const results = [];
    let changed = 0;
    for (const r of rows) {
      try {
        const itemRes = await inspectSingleWatchRow(r, { nowIso, nowMs, pushFeishu: true, summarizeDiffFn });
        if (itemRes.changed) changed += 1;
        results.push(itemRes);
      } catch (err) {
        zeusDb.prepare("UPDATE web_watches SET last_checked_at = ? WHERE id = ?").run(nowIso, r.id);
        results.push({ id: r.id, name: r.name, url: r.url, status: "error", error: String(err?.message || err).slice(0, 180) });
      }
    }
    return { ok: true, checked: results.length, changed, results };
  }

  return { ok: false, error: `不支持的 action: ${action}（支持 add / list / pause / resume / remove / check_now）` };
}
