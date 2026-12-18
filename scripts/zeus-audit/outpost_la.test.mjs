/**
 * Direction B Isolated Verification Suite:
 *  - LA Outpost /api/outpost/unpair + 90s no-takeover + re-pair + 5m WAL throttle
 *  - LA /api/outpost/ai-key + Mac macOutpost.syncAiKey end-to-end
 *  - LA feishu-worker 0-Token offline status command + AI Studio offline answering + task handoff
 *  - Aquila RSS real post URL preservation (fixes .rss raw XML link bug!) + NodeSeek migration
 */
process.env.OLYMPUS_BUS_ISOLATED_TEST = "1";
process.env.ZEUS_HERALD_DRY_RUN = "1";

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "olympus-la-verify-"));
const tmpZeusData = path.join(tmpRoot, "zeus-data");
const tmpLaData = path.join(tmpRoot, "zeus-la");
fs.mkdirSync(tmpZeusData, { recursive: true });
fs.mkdirSync(tmpLaData, { recursive: true });

process.env.ZEUS_DATA_DIR = tmpZeusData;
process.env.ZEUS_LARK_BIN = path.join(tmpRoot, "nonexistent-lark");
process.env.ZEUS_LARK_CONFIG_PATH = path.join(tmpRoot, "nonexistent-cfg.json");

const results = [];
async function runCase(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, pass: false, err: String(err?.stack || err?.message || err) });
    console.log(`  [FAIL] ${name} -> ${err?.message || err}`);
  }
}

try {
  const { closeZeusStore, getZeusKv, setZeusKv, zeusDb } = await import("../../src/zeus/store.mjs");
  const {
    evaluateAquilaItemWithLlm,
    fetchGeminiSearchRadarItems,
    formatMergedAquilaPushMessage,
    parseFeedItems,
    preFilterAquilaItem,
  } = await import("../../src/zeus/aquila-radar.mjs");
  const { outpostQueue } = await import("../../src/zeus/outpost-sync.mjs");
  const { macOutpost } = await import("../../src/zeus/outpost-client.mjs");
  const { createAiKeyStore, createOutpost, probeAiStudioModels, runAiStudioSearchRadar } = await import("../../outpost-la/outpost.mjs");
  const { handleOfflineInboundMessage } = await import("../../outpost-la/feishu-worker.mjs");

  console.log("\n=== Direction B Verification (LA Outpost + AI Key + RSS Links + NodeSeek) ===");

  await runCase("1. RSS <link> parser preserves real post URLs (NodeSeek / Linux.do / ArXiv) instead of falling back to .rss", async () => {
    const nodeseekXml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel>
      <item>
        <title><![CDATA[美国双ISP家宽拼车缺2人]]></title>
        <description><![CDATA[AT&amp;T静态IP 35元/月 https://extra.example.com/ignored]]></description>
        <link>https://www.nodeseek.com/post-1127317-1</link>
        <category><![CDATA[carpool]]></category>
      </item>
    </channel></rss>`;
    const nsItems = parseFeedItems(nodeseekXml, "nodeseek", "https://rss.nodeseek.com/");
    assert.equal(nsItems.length, 1);
    assert.equal(nsItems[0].url, "https://www.nodeseek.com/post-1127317-1", "NodeSeek link MUST be real post URL");
    assert.ok(nsItems[0].snippet.startsWith("[拼车] "), "carpool category should prepend [拼车]");

    const linuxdoXml = `<rss><channel><item>
      <title>Claude Pro 实测</title>
      <link>https://linux.do/t/topic/987654</link>
      <description>实测体验</description>
    </item></channel></rss>`;
    const ldItems = parseFeedItems(linuxdoXml, "linux_do", "https://linux.do/latest.rss");
    assert.equal(ldItems[0].url, "https://linux.do/t/topic/987654", "Linux.do link MUST NOT fall back to latest.rss");

    const arxivAtom = `<feed><entry>
      <title>Streaming 3DGS Reconstruction</title>
      <link rel="alternate" type="text/html" href="https://arxiv.org/abs/2612.17158v1"/>
      <summary>Real-time 3DGS</summary>
    </entry></feed>`;
    const axItems = parseFeedItems(arxivAtom, "web_sha256", "https://export.arxiv.org/api/query");
    assert.equal(axItems[0].url, "https://arxiv.org/abs/2612.17158v1");
  });

  await runCase("2. Default Aquila sources enable NodeSeek + Linux.do + LA Gemini Web Radar + Hacker News Frontpage", async () => {
    const ns = zeusDb.prepare("SELECT * FROM aquila_sources WHERE source_id = 'nodeseek'").get();
    const ld = zeusDb.prepare("SELECT * FROM aquila_sources WHERE source_id = 'linux_do'").get();
    const hn = zeusDb.prepare("SELECT * FROM aquila_sources WHERE source_id = 'web_sha256'").get();
    const xs = zeusDb.prepare("SELECT * FROM aquila_sources WHERE source_id = 'x_stream'").get();
    assert.ok(ns && ns.feed_url === "https://rss.nodeseek.com/" && ns.enabled === 1);
    assert.ok(ld && ld.enabled === 1);
    assert.ok(hn && hn.label_en === "Hacker News" && hn.feed_url.includes("hnrss.org/frontpage") && hn.enabled === 1);
    assert.ok(xs && xs.label_en === "Web Radar" && xs.feed_url === "gemini-search://outpost/deals?model=gemini-4-hydrogen" && xs.enabled === 1);
    const cov = getZeusKv("aquila_covenants", {});
    assert.ok(cov.keywords[0].terms.includes("拼车"));
    assert.ok(cov.keywords[0].terms.includes("VPS"));
    assert.ok(cov.keywords[0].terms.includes("羊毛"));
  });

  await runCase("3. LA Outpost /api/outpost/unpair stops takeover permanently (+180s), re-pairs on heartbeat & throttles saveSeen", async () => {
    let nowMs = 1_700_000_000_000;
    let saveSeenCalls = 0;
    let savedUnpaired = false;
    let bridgeRunning = true;
    let bridgeOnline = true;
    let bridgeStarts = 0;
    let bridgeStops = 0;

    const fakeBridge = {
      get running() { return bridgeRunning; },
      get online() { return bridgeOnline; },
      start() { bridgeStarts += 1; bridgeRunning = true; bridgeOnline = true; },
      async stop() { bridgeStops += 1; bridgeRunning = false; bridgeOnline = false; },
    };

    const kvMap = new Map();
    const aiStore = createAiKeyStore(tmpLaData, {
      getKv: (k, fb) => (kvMap.has(k) ? kvMap.get(k) : fb),
      setKv: (k, v) => kvMap.set(k, v),
      env: {},
    });
    const queue = outpostQueue(zeusDb);
    const ctrl = createOutpost({
      token: "secret-tok-123456",
      ready: true,
      bridge: fakeBridge,
      queue,
      clock: () => nowMs,
      saveSeen: () => { saveSeenCalls += 1; },
      saveUnpaired: (v) => { savedUnpaired = v; },
      onSetAiKey: (b) => aiStore.save(b),
      extra: () => aiStore.summary(),
    });

    const srv = http.createServer(ctrl.handle);
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;

    try {
      // A. Call /api/outpost/unpair -> stops running bridge, persists unpaired, returns exact Mac contract
      const uResp = await fetch(`${baseUrl}/api/outpost/unpair`, {
        method: "POST",
        headers: { Authorization: "Bearer secret-tok-123456", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(uResp.status, 200);
      const uJson = await uResp.json();
      assert.equal(uJson.ok, true);
      assert.equal(uJson.unpaired, true);
      assert.equal(uJson.feishuOnline, false);
      assert.equal(uJson.autoTakeoverDisabled, true);
      assert.equal(bridgeStops, 1);
      assert.equal(savedUnpaired, true);

      // B. Even after +180s, tick() MUST NEVER auto-start takeover while unpaired!
      nowMs += 180_000;
      ctrl.tick();
      assert.equal(bridgeStarts, 0, "unpaired LA must NEVER auto-takeover");

      // C. Mac intentional heartbeat re-pairs & throttles saveSeen across 5 rapid ticks (<5m)
      saveSeenCalls = 0;
      for (let i = 0; i < 5; i += 1) {
        const hb = await fetch(`${baseUrl}/api/outpost/heartbeat`, {
          method: "POST",
          headers: { Authorization: "Bearer secret-tok-123456", "Content-Type": "application/json" },
          body: "{}",
        });
        assert.equal(hb.status, 200);
        const hj = await hb.json();
        assert.equal(hj.mode, "standby");
        assert.equal(hj.leaseMs, 60000);
        nowMs += 20_000;
      }
      assert.equal(savedUnpaired, false);
      assert.equal(saveSeenCalls, 1, `LA saveSeen must throttle (<5m), got ${saveSeenCalls}`);

      // D. Mac -> LA /api/outpost/ai-key end-to-end (set, health reflects ready, reject bad key, clear)
      let macCfg = { enabled: true, pairedWithLA: false, endpointUrl: baseUrl, token: "secret-tok-123456" };
      const macClient = macOutpost({
        db: zeusDb,
        config: () => macCfg,
        save: (p) => { macCfg = { ...macCfg, ...p }; },
        start: async () => {},
        stop: async () => {},
        updated: () => {},
      });
      const setRes = await macClient.syncAiKey({ apiKey: "AIzaSyMockTestKey1234567890", modelId: "gemini-2.5-flash" });
      assert.equal(setRes.ok, true);
      assert.equal(setRes.aiStudioReady, true);
      assert.equal(setRes.aiStudioModel, "gemini-2.5-flash");
      assert.ok(fs.existsSync(aiStore.keyPath), "0600 ai_studio.key must exist on LA");
      assert.equal(fs.statSync(aiStore.keyPath).mode & 0o777, 0o600);

      const badRes = await macClient.syncAiKey({ apiKey: "bad key" });
      assert.equal(badRes.ok, false, "whitespace/short key must be rejected");

      const clrRes = await macClient.syncAiKey({ apiKey: "__CLEAR__" });
      assert.equal(clrRes.ok, true);
      assert.equal(clrRes.aiStudioReady, false);
      assert.equal(fs.existsSync(aiStore.keyPath), false);
      await macClient.close();
    } finally {
      srv.close();
    }
  });

  await runCase("4. LA feishu-worker 0-Token offline '状态' command + Gemini AI Studio text answering + task handoff", async () => {
    const queue = outpostQueue(zeusDb);
    setZeusKv("macLastSeenAt", Date.parse("2026-12-13T04:00:00.000Z"));
    setZeusKv("aquila_http", { nodeseek: { valid: true }, web_sha256: { valid: true } });

    const sent = [];
    // A. 0-Token status command
    const st = await handleOfflineInboundMessage(
      { messageId: "om_la_st_1", content: "状态" },
      { queue, sendReply: async (r) => sent.push(r), readKey: () => "", readModel: () => "gemini-2.5-flash" }
    );
    assert.equal(st.kind, "status");
    assert.ok(sent[0].includes("永昼哨所 · 离线值守状态"));
    assert.ok(sent[0].includes("12:00 (北京时间)"));

    // B. Normal question with AI Studio key -> calls Gemini endpoint, strips <think>
    let calledUrl = "";
    const chatRes = await handleOfflineInboundMessage(
      { messageId: "om_la_q_1", content: "高斯溅射和 NeRF 的主要区别是什么？" },
      {
        queue,
        sendReply: async (r) => sent.push(r),
        readKey: () => "AIzaSyMock1234567890",
        readModel: () => "gemini-2.5-flash",
        fetchFn: async (url) => {
          calledUrl = url;
          return {
            ok: true,
            json: async () => ({ choices: [{ message: { content: "<think>brief thought</think>3DGS 用显式椭球光栅化，NeRF 用隐式神经网络体渲染。" } }] }),
          };
        },
      }
    );
    assert.equal(chatRes.kind, "chat");
    assert.ok(calledUrl.includes("generativelanguage.googleapis.com"));
    assert.ok(sent[1].includes("3DGS 用显式椭球光栅化"));
    assert.ok(!sent[1].includes("<think>"));
    assert.ok(sent[1].endsWith("[永昼哨所]"));

    // C. Task message -> recorded for Mac confirmation, never executes locally
    const taskRes = await handleOfflineInboundMessage(
      { messageId: "om_la_t_1", content: "帮我检查一下实验室训练日志" },
      { queue, sendReply: async (r) => sent.push(r), readKey: () => "AIzaSyMock1234567890", readModel: () => "gemini-2.5-flash" }
    );
    assert.equal(taskRes.kind, "task");
    assert.ok(sent[2].includes("尚未执行"));
  });

  await runCase("5. LA Outpost /api/outpost/ai-probe filters chat models, ranks newest first, redacts errors, and supports model-only update", async () => {
    const kvMap = new Map();
    const aiStore = createAiKeyStore(tmpLaData, {
      getKv: (k, fb) => (kvMap.has(k) ? kvMap.get(k) : fb),
      setKv: (k, v) => kvMap.set(k, v),
      env: {},
    });
    const fakeBridge = { running: false, online: false, start() {}, async stop() {} };
    const queue = outpostQueue(zeusDb);

    let lastProbedKey = "";
    const mockFetch = async (url, init) => {
      const k = init?.headers?.["x-goog-api-key"] || "";
      lastProbedKey = k;
      if (k === "AIzaSyBadKey1234567890") {
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ error: { message: `API key not valid: ${k}` } }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          models: [
            { name: "models/text-embedding-004", displayName: "Embedding", supportedGenerationMethods: ["embedContent"] },
            { name: "models/imagen-3.0-generate-002", displayName: "Imagen", supportedGenerationMethods: ["predict"] },
            { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-2.5-flash-tts", displayName: "Gemini TTS", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-4-pro", displayName: "Gemini 4 Pro", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3-flash", displayName: "Gemini 3 Flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemma-3-27b-it", displayName: "Gemma 3 27B", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
      };
    };

    const ctrl = createOutpost({
      token: "secret-tok-probe-99",
      ready: true,
      bridge: fakeBridge,
      queue,
      onSetAiKey: (b) => aiStore.save(b),
      onProbeAiKey: async (b) => {
        const eff = String(b?.apiKey || "").trim() || aiStore.readKey();
        return probeAiStudioModels({ apiKey: eff, fetchFn: mockFetch });
      },
      extra: () => aiStore.summary(),
    });

    const srv = http.createServer(ctrl.handle);
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const port = srv.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      let macCfg = { enabled: true, pairedWithLA: false, endpointUrl: baseUrl, token: "secret-tok-probe-99" };
      const macClient = macOutpost({
        db: zeusDb,
        config: () => macCfg,
        save: (p) => { macCfg = { ...macCfg, ...p }; },
        start: async () => {},
        stop: async () => {},
        updated: () => {},
      });

      // A. No key at all -> clean error
      const noKey = await macClient.probeAiKey({ apiKey: "" });
      assert.equal(noKey.ok, false);

      // B. Invalid key -> error message must redact key
      const badKey = await macClient.probeAiKey({ apiKey: "AIzaSyBadKey1234567890" });
      assert.equal(badKey.ok, false);
      assert.ok(!badKey.error.includes("AIzaSyBadKey1234567890"), "API key must NEVER leak in error message");

      // C. Valid explicit key -> filters out embedding/imagen/tts and ranks newest Gemini first
      const good = await macClient.probeAiKey({ apiKey: "AIzaSyValidTestKey987654" });
      assert.equal(good.ok, true);
      const ids = good.models.map((m) => m.id);
      assert.deepEqual(ids, ["gemini-4-pro", "gemini-3-flash", "gemini-2.5-flash", "gemma-3-27b-it"]);

      // D. Save key + chosen high-tier model, then probe again with empty apiKey (uses saved LA key)
      const saved = await macClient.syncAiKey({ apiKey: "AIzaSyValidTestKey987654", modelId: "gemini-4-pro" });
      assert.equal(saved.ok, true);
      assert.equal(saved.aiStudioModel, "gemini-4-pro");

      lastProbedKey = "";
      const reprobe = await macClient.probeAiKey({});
      assert.equal(reprobe.ok, true);
      assert.equal(lastProbedKey, "AIzaSyValidTestKey987654");

      // E. Switch model without resending apiKey
      const sw = await macClient.syncAiKey({ modelId: "gemini-3-flash" });
      assert.equal(sw.ok, true);
      assert.equal(sw.aiStudioReady, true);
      assert.equal(sw.aiStudioModel, "gemini-3-flash");

      await macClient.close();
    } finally {
      srv.close();
    }
  });

  await runCase("6. Aquila two-stage strict judge drops PikPak/人找车/fluff at Stage 1, refuses blind push on LLM failure, and merges multi-hit digest", async () => {
    const cov = getZeusKv("aquila_covenants", {});
    assert.equal(preFilterAquilaItem({ title: "（预开车）pikpak5人车，人够发车", snippet: "[拼车]" }, cov).passed, false);
    assert.equal(preFilterAquilaItem({ title: "[人找车]有没有JP gen2的车主啊", snippet: "[拼车]" }, cov).passed, false);
    assert.equal(preFilterAquilaItem({ title: "GPT Pro中奖了，什么Claude 不相干", snippet: "成功中奖！！" }, cov).passed, false);
    assert.equal(preFilterAquilaItem({ title: "【老车补人】美国AT&T双ISP家宽缺2人", snippet: "35元/月原生IP" }, cov).passed, true);
    assert.equal(preFilterAquilaItem({ title: "[NQ]RackNerd 1 GB KVM VPS Special $21.99", snippet: "美西洛杉矶年付" }, cov).passed, true);

    // Stage 2: LLM error MUST NEVER fall back to pushing
    const failVerdict = await evaluateAquilaItemWithLlm(
      { title: "测试贴", snippet: "测试" },
      { callLlmFn: async () => { throw new Error("timeout"); } }
    );
    assert.equal(failVerdict.ok, false);
    assert.equal(failVerdict.shouldPush, false);
    assert.equal(failVerdict.keepInPanel, false);

    // Stage 2: score 7 keeps in panel only, score 9 pushes
    const midVerdict = await evaluateAquilaItemWithLlm(
      { title: "普通测评", snippet: "还行" },
      { callLlmFn: async () => ({ content: '{"score":7,"push":false,"category":"vps_review","tag":"常规测评","note":"参考价值一般"}' }) }
    );
    assert.equal(midVerdict.ok, true);
    assert.equal(midVerdict.keepInPanel, true);
    assert.equal(midVerdict.shouldPush, false);

    const hiVerdict = await evaluateAquilaItemWithLlm(
      { title: "美国双ISP家宽车找人", snippet: "35/月" },
      { callLlmFn: async () => ({ content: '{"score":9,"push":true,"category":"carpool","tag":"¥35/月 双ISP","note":"美西正规家宽补人"}' }) }
    );
    assert.equal(hiVerdict.ok, true);
    assert.equal(hiVerdict.shouldPush, true);

    // Stage 3: merged message joins multiple hits into ONE single Feishu message
    const merged = formatMergedAquilaPushMessage([
      { categoryLabel: "家宽/AI发车", score: 9, title: "美国AT&T家宽补2人", priceTag: "¥35/月", sourceLabel: "NodeSeek", communityNote: "双ISP纯净原生", url: "https://www.nodeseek.com/post-1-1" },
      { categoryLabel: "AI羊毛", score: 9, title: "Gemini Ultra 优惠通道", priceTag: "半价", sourceLabel: "Linux.do", communityNote: "官方活动实测可用", url: "https://linux.do/t/topic/1" },
    ]);
    assert.ok(merged.includes("本轮严选 2 条高价值线报"));
    assert.ok(merged.includes("https://www.nodeseek.com/post-1-1"));
    assert.ok(merged.includes("https://linux.do/t/topic/1"));
  });

  await runCase("7. Hacker News frontier pre-filter & LA gemini-4-hydrogen Search Radar with 4h interval cooldown", async () => {
    const cov = getZeusKv("aquila_covenants", {});
    const hnHire = preFilterAquilaItem(
      { title: "Ask HN: Who is hiring? (December 2026)", snippet: "AI startups" },
      cov,
      { sourceId: "web_sha256", feedUrl: "https://hnrss.org/frontpage?count=20" }
    );
    assert.equal(hnHire.passed, false);

    const hnAi = preFilterAquilaItem(
      { title: "Show HN: Open-source local Claude Code & MCP Agent Sandbox", snippet: "Free MIT tool" },
      cov,
      { sourceId: "web_sha256", feedUrl: "https://hnrss.org/frontpage?count=20" }
    );
    assert.equal(hnAi.passed, true);
    assert.equal(hnAi.judgeMode, "hn_frontier");

    // Test LA runAiStudioSearchRadar parses grounded items & uses thinkingLevel LOW + google_search
    let capturedBody = null;
    const mockGoogleFetch = async (_url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          candidates: [{
            content: {
              parts: [
                { thought: true, text: "thinking..." },
                { text: '[{"title":"DediRock 2GB VPS 年付 $12.88","url":"","priceTag":"$12.88/年","summary":"美西 2C2G 年末特惠","sourceHint":"dedirock.com"}]' },
              ],
            },
            groundingMetadata: {
              groundingChunks: [{ web: { title: "dedirock.com", uri: "https://dedirock.com/promo" } }],
            },
          }],
        }),
      };
    };
    const radar = await runAiStudioSearchRadar({ apiKey: "AQ.MockTestKey123456", model: "gemini-4-hydrogen", fetchFn: mockGoogleFetch });
    assert.equal(radar.ok, true);
    assert.equal(radar.items.length, 1);
    assert.equal(radar.items[0].url, "https://dedirock.com/promo");
    assert.equal(capturedBody?.generationConfig?.thinkingConfig?.thinkingLevel, "LOW");
    assert.ok(Array.isArray(capturedBody?.tools) && capturedBody.tools[0]?.google_search);

    // Test Mac fetchGeminiSearchRadarItems respects 4h cooldown
    let calls = 0;
    const t0 = 1_800_000_000_000;
    const provider = async ({ model }) => {
      calls += 1;
      assert.equal(model, "gemini-4-hydrogen");
      return radar;
    };
    const r1 = await fetchGeminiSearchRadarItems("gemini-search://outpost/deals?model=gemini-4-hydrogen", { nowMs: t0, searchRadarFn: provider });
    assert.equal(r1.skipped, false);
    assert.equal(r1.items.length, 1);
    const r2 = await fetchGeminiSearchRadarItems("gemini-search://outpost/deals?model=gemini-4-hydrogen", { nowMs: t0 + 60 * 60 * 1000, searchRadarFn: provider });
    assert.equal(r2.skipped, true);
    assert.equal(r2.reason, "interval_cooldown");
    assert.equal(calls, 1);
  });

  closeZeusStore();
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\n=== DIRECTION B VERIFICATION SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed > 0) {
  for (const f of results.filter((r) => !r.pass)) console.error(`FAILED ${f.name}: ${f.err}`);
  process.exit(1);
}
