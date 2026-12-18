/**
 * Isolated verification suite for I · ZEUS Daily AI News Briefing (Image, Beijing 08:00, Gemini 4 Argon)
 * Runs strictly with OLYMPUS_BUS_ISOLATED_TEST=1, temp ZEUS_DATA_DIR, and mocked lark-cli / AI providers.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-ai-daily-test-"));
const dataDir = path.join(tmpRoot, "zeus-data");
fs.mkdirSync(dataDir, { recursive: true });
process.env.OLYMPUS_BUS_ISOLATED_TEST = "1";
process.env.ZEUS_HERALD_DRY_RUN = "1";
process.env.ZEUS_DATA_DIR = dataDir;
process.env.TZ = "America/Los_Angeles"; // Verify Beijing timezone resilience under disguised macOS TZ

// Create mock lark-cli capturing all invocations
const mockBinDir = path.join(tmpRoot, "bin");
fs.mkdirSync(mockBinDir, { recursive: true });
const mockLogPath = path.join(tmpRoot, "lark-calls.ndjson");
const mockFailFlagPath = path.join(tmpRoot, "lark-fail.flag");
const mockLarkPath = path.join(mockBinDir, "lark-cli");
fs.writeFileSync(
  mockLarkPath,
  `#!/usr/bin/env node
const fs = require("fs");
const args = process.argv.slice(2);
if (args.includes("config") && args.includes("get")) {
  console.log(JSON.stringify({ app_id: "cli_mock_demo_app" }));
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(mockLogPath)}, JSON.stringify({ cwd: process.cwd(), args }) + "\\n");
if (args.includes("--dry-run")) {
  console.log(JSON.stringify({ ok: true, dry_run: true }));
  process.exit(0);
}
if (fs.existsSync(${JSON.stringify(mockFailFlagPath)})) {
  console.error("simulated lark-cli send failure");
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, data: { message_id: "om_mock_" + Date.now() } }));
`,
  { mode: 0o755 }
);
process.env.ZEUS_LARK_BIN = mockLarkPath;
const mockLarkCfgPath = path.join(tmpRoot, "lark-config.json");
fs.writeFileSync(
  mockLarkCfgPath,
  JSON.stringify({ apps: [{ name: "olympus-personal", appId: "cli_mock_demo_app", users: [{ userOpenId: "ou_mock_demo_owner" }] }] })
);
process.env.ZEUS_LARK_CONFIG_PATH = mockLarkCfgPath;

const { createLaAiDailyCoordinator, createOutpost, runAiStudioGenerate } = await import("../../outpost-la/outpost.mjs");
const { resetFeishuTokenCacheForTest, sendFeishuPersonalImageDirect } = await import("../../outpost-la/feishu-api.mjs");
const { handleOfflineInboundMessage, resetRecentCmdMsgIdsForTest } = await import("../../outpost-la/feishu-worker.mjs");
const {
  buildAiDailyImageIdempotencyKey,
  buildDailyAiBriefingPrompt,
  formatBriefingLinksMarkdown,
  normalizeAiDailyConfig,
  parseBriefingJson,
  renderDailyAiBriefingHtml,
  renderHtmlToPng,
} = await import("../../src/zeus/ai-daily-briefing.mjs");
const {
  PERSONAL_USER_OPEN_ID,
  enqueueFeishuImageOutboxMessage,
  enqueueFeishuOutboxMessage,
  retryFailedFeishuOutbox,
  setFeishuLeaseGateForTest,
} = await import("../../src/zeus/feishu-bridge.mjs");
const { macOutpost } = await import("../../src/zeus/outpost-client.mjs");
const {
  buildOutpostHeartbeatPayload,
  buildZeusFullSnapshotSync,
  handleOutpostHeartbeatReply,
  processCommanderInput,
  runChronosHeartbeatTick,
  setZeusOutpostPartnerForTest,
  triggerDailyAiBriefing,
  updateAiDailyBriefingConfig,
} = await import("../../src/zeus/engine.mjs");
const { ZEUS_FILES_DIR, getZeusKv, setZeusKv, zeusDb } = await import("../../src/zeus/store.mjs");

const SAMPLE_ARGON_JSON = JSON.stringify({
  editionThesis: "多模态推理与原生 Agent 工具链同步降本提速，开源权重逼近旗舰梯队。",
  metrics: [
    { value: "2M", label: "超长上下文窗口", context: "前沿推理模型" },
    { value: "-42%", label: "API 推理单价降幅", context: "云端批量通道" },
    { value: "18.4k", label: "首日 GitHub 星标", context: "开源 Agent 运行时" },
  ],
  lead: {
    category: "前沿模型",
    tag: "Google DeepMind",
    title: "Gemini 4 Argon 开放长程推理与原生检索能力",
    summary: "昨日 Google DeepMind 面向开发者全面开放新一代高阶推理模型接口，支持动态思考深度调节与原生实时 Google Search 锚定。实测在复杂代码重构与跨文档综合分析任务中幻觉率显著下降，同时保持可预测的响应延迟。",
    takeaway: "高算力推理与实时检索合流，个人开发者可直接构建零维护的研究简报流水线。",
    sourceName: "Google AI Blog",
    sourceHint: "blog.google",
    url: "",
  },
  dispatches: [
    {
      category: "智能体 · Agent",
      title: "主流 Coding Agent 推出本地沙盒与异步任务队列",
      summary: "新版本引入隔离工作区与长时任务断点接力机制，支持后台并行代码审计与回归测试，大幅降低长上下文漂移问题。",
      sourceName: "Anthropic",
      sourceHint: "anthropic.com",
      url: "https://www.anthropic.com/news/agent-sandbox-update",
    },
    {
      category: "开源生态",
      title: "新一代 32B 开源代码与视觉多模态模型发布 Apache-2.0 权重",
      summary: "新模型在单卡 24GB 显存量化部署下实现接近闭源中阶模型的 UI 理解与结构化 JSON 抽取表现，社区已同步推出 MLX 权重。",
      sourceName: "Cloudflare / Hugging Face",
      sourceHint: "huggingface.co",
      url: "https://huggingface.co/blog/open-vlm-32b",
    },
    {
      category: "算力产业",
      title: "云端推理芯片集群公布新一代低延迟 KV Cache 调度方案",
      summary: "通过跨节点前缀缓存共享，高频 Agent 多轮调用的首字延迟降低近三成，同步改善高峰期吞吐稳定性。<script>alert(1)</script>",
      sourceName: "TechCrunch",
      sourceHint: "techcrunch.com",
      url: "https://techcrunch.com/2026/12/13/kv-cache-routing",
    },
  ],
  insight: "过去 24 小时最清晰的信号是模型能力竞争正从单次问答转向「可验证检索 + 沙盒执行 + 低成本长期运行」的系统工程比拼。",
});

const SAMPLE_GROUNDING = [
  { title: "blog.google", uri: "https://blog.google/technology/ai/gemini-4-argon-release/" },
  { title: "anthropic.com", uri: "https://www.anthropic.com/news/agent-sandbox-update" },
];

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS | ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL | ${name}: ${err?.stack || err}`);
  }
}

await test("1. LA runAiStudioGenerate & POST /api/outpost/ai-generate auth + grounding + redaction", async () => {
  const res = await runAiStudioGenerate({
    apiKey: "AIzaSecretTestKey1234567890",
    model: "gemini-4-argon",
    prompt: "summarize yesterday AI news",
    systemInstruction: "editorial tone",
    googleSearch: true,
    thinkingLevel: "MEDIUM",
    fetchFn: async (url, init) => {
      assert.match(url, /\/models\/gemini-4-argon:generateContent$/);
      const body = JSON.parse(init.body);
      assert.equal(body.tools[0].google_search !== undefined, true);
      assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, "MEDIUM");
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            candidates: [{
              content: { parts: [{ thought: true, text: "thinking..." }, { text: SAMPLE_ARGON_JSON }] },
              groundingMetadata: {
                groundingChunks: SAMPLE_GROUNDING.map((g) => ({ web: { title: g.title, uri: g.uri } })),
              },
            }],
          });
        },
      };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.model, "gemini-4-argon");
  assert.equal(res.groundingChunks.length, 2);
  assert.doesNotMatch(res.text, /thinking\.\.\./);

  // Key redaction check on HTTP error
  await assert.rejects(
    () => runAiStudioGenerate({
      apiKey: "AIzaSecretTestKey1234567890",
      prompt: "hello",
      fetchFn: async () => ({
        ok: false,
        status: 403,
        async text() { return "Denied for AIzaSecretTestKey1234567890"; },
      }),
    }),
    (err) => {
      assert.doesNotMatch(err.message, /AIzaSecretTestKey1234567890/);
      return true;
    }
  );

  // Outpost HTTP endpoint integration check
  const ctrl = createOutpost({
    token: "tok-test-123",
    ready: false,
    bridge: { online: false, running: false, start() {}, async stop() {} },
    queue: { size: () => 0, drain: () => [], ack: () => 0 },
    onAiGenerate: async (b) => ({ ok: true, model: b.model, text: "ok", groundingChunks: [] }),
  });
  const srv = http.createServer(ctrl.handle);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  try {
    const unauth = await fetch(`http://127.0.0.1:${port}/api/outpost/ai-generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi" }),
    });
    assert.equal(unauth.status, 401);

    const okResp = await fetch(`http://127.0.0.1:${port}/api/outpost/ai-generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok-test-123" },
      body: JSON.stringify({ model: "gemini-4-argon", prompt: "hi" }),
    });
    assert.equal(okResp.status, 200);
    const okJson = await okResp.json();
    assert.equal(okJson.ok, true);
    assert.equal(okJson.model, "gemini-4-argon");
  } finally {
    srv.close();
  }
});

await test("2. Beijing clock prompt & parseBriefingJson grounding + HTML XSS safety", async () => {
  // 2026-12-14 00:00:00 UTC+8 = 2026-12-13T16:00:00Z (still Dec 13 in America/Los_Angeles!)
  const now = new Date("2026-12-14T08:00:00+08:00");
  const pack = buildDailyAiBriefingPrompt({ now });
  assert.equal(pack.todayParts.dayKey, "2026-12-14");
  assert.equal(pack.prevParts.dayKey, "2026-12-13");
  assert.match(pack.prompt, /2026-12-13/);

  const digest = parseBriefingJson(SAMPLE_ARGON_JSON, SAMPLE_GROUNDING, {
    todayParts: pack.todayParts,
    prevParts: pack.prevParts,
    weekdayZh: pack.weekdayZh,
    issueNo: pack.issueNo,
    model: "gemini-4-argon",
  });
  assert.equal(digest.lead.url, "https://blog.google/technology/ai/gemini-4-argon-release/");
  assert.equal(digest.dispatches.length, 3);
  assert.equal(digest.dispatches[1].sourceName, "Cloudflare / Hugging Face");
  assert.equal(normalizeAiDailyConfig({ model: "gemini-4-argon" }).model, "gemini-4-carbon");
  assert.equal(digest.metrics.length, 3);

  const html = renderDailyAiBriefingHtml(digest);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /每日 AI 晨报/);
  assert.match(html, /Gemini 4 Argon/);

  const md = formatBriefingLinksMarkdown(digest);
  assert.match(md, /https:\/\/blog\.google\/technology\/ai\/gemini-4-argon-release\//);
  assert.match(md, /https:\/\/www\.anthropic\.com\/news\/agent-sandbox-update/);
});

await test("3. Real headless Chromium @2x PNG rendering produces valid 1560px Retina PNG", async () => {
  const now = new Date("2026-12-14T08:00:00+08:00");
  const pack = buildDailyAiBriefingPrompt({ now });
  const digest = parseBriefingJson(SAMPLE_ARGON_JSON, SAMPLE_GROUNDING, {
    todayParts: pack.todayParts,
    prevParts: pack.prevParts,
    weekdayZh: pack.weekdayZh,
    issueNo: pack.issueNo,
    model: "gemini-4-argon",
  });
  const html = renderDailyAiBriefingHtml(digest);
  const outPng = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
  const info = await renderHtmlToPng(html, outPng, { width: 780, deviceScaleFactor: 2 });
  assert.equal(info.ok, true);
  assert.equal(fs.existsSync(outPng), true);
  const buf = fs.readFileSync(outPng);
  // PNG magic header + IHDR width/height bytes
  assert.equal(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const pixelW = buf.readUInt32BE(16);
  const pixelH = buf.readUInt32BE(20);
  assert.equal(pixelW, 1560, `Expected 1560px retina width, got ${pixelW}`);
  assert.equal(pixelH > 1200, true, `Expected tall editorial height, got ${pixelH}`);
  assert.equal(buf.length > 40_000, true, `Expected rich rendered PNG > 40KB, got ${buf.length}`);
  console.log(`   rendered PNG verified: ${pixelW}x${pixelH}px, ${Math.round(buf.length / 1024)} KB`);
});

await test("4. Outbox image delivery respects bypassDnd during DND and preserves normal rows", async () => {
  const sampleImg = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
  setFeishuLeaseGateForTest(() => false);

  const normalRow = enqueueFeishuOutboxMessage("normal alert during sleep", { idempotencyKey: "norm-dnd-1" });
  const imgRow = enqueueFeishuImageOutboxMessage(sampleImg, {
    idempotencyKey: "ai-daily-dnd-test-1",
    bypassDnd: true,
  });
  assert.equal(normalRow.ok, true);
  assert.equal(imgRow.ok, true);

  // Lease active, STILL inside DND (08:00 < 08:30): only bypassDnd image row should send!
  setFeishuLeaseGateForTest(() => true);
  const drainInDnd = await retryFailedFeishuOutbox({ nowMs: Date.now(), maxBatch: 10, inDnd: true });
  assert.equal(drainInDnd.confirmed, 1);

  const normStatus = zeusDb.prepare("SELECT status FROM outbox WHERE id = ?").get(normalRow.outboxId).status;
  const imgStatus = zeusDb.prepare("SELECT status FROM outbox WHERE id = ?").get(imgRow.outboxId).status;
  assert.equal(normStatus, "queued", "Normal message must remain queued during DND");
  assert.equal(imgStatus, "confirmed", "bypassDnd AI briefing image must deliver during DND");

  const calls = fs.readFileSync(mockLogPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const imgCall = calls.find((c) => c.args.includes("--image"));
  assert.ok(imgCall, "lark-cli must be invoked with --image");
  assert.equal(imgCall.args[imgCall.args.indexOf("--image") + 1], "ai_daily_2026-12-14.png");
  assert.equal(imgCall.args.includes("--idempotency-key"), true);

  // Clean up normal queued row so it doesn't interfere with next test
  zeusDb.prepare("DELETE FROM outbox WHERE id = ?").run(normalRow.outboxId);
});

await test("5. Beijing 08:00 Chronos scheduler fires during 01:00-08:30 DND, skips 07:59, and never duplicates", async () => {
  setZeusKv("last_ai_daily_day", "");
  updateAiDailyBriefingConfig({ enabled: true, hour: "08:00", model: "gemini-4-argon", bypassDnd: true });
  setFeishuLeaseGateForTest(() => true);

  let genCalls = 0;
  const mockGen = async () => {
    genCalls += 1;
    return { ok: true, model: "gemini-4-argon", provider: "mock", latencyMs: 120, text: SAMPLE_ARGON_JSON, groundingChunks: SAMPLE_GROUNDING };
  };
  const mockRender = async (_html, outPath) => {
    const src = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
    if (path.resolve(src) !== path.resolve(outPath)) fs.copyFileSync(src, outPath);
    return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
  };

  // 07:59 Beijing -> must NOT fire
  await runChronosHeartbeatTick(new Date("2026-12-15T07:59:00+08:00"), {
    awaitAiDaily: true,
    aiDailyGenerateFn: mockGen,
    aiDailyRenderFn: mockRender,
  });
  assert.equal(genCalls, 0, "Should not fire at 07:59 Beijing");

  // 08:00 Beijing (inside 01:00-08:30 DND!) -> MUST fire once
  await runChronosHeartbeatTick(new Date("2026-12-15T08:00:00+08:00"), {
    awaitAiDaily: true,
    aiDailyGenerateFn: mockGen,
    aiDailyRenderFn: mockRender,
  });
  assert.equal(genCalls, 1, "Must fire at 08:00 Beijing despite 08:30 DND end");
  assert.equal(getZeusKv("last_ai_daily_day", ""), "2026-12-15");

  // 08:05 Beijing -> must NOT duplicate
  await runChronosHeartbeatTick(new Date("2026-12-15T08:05:00+08:00"), {
    awaitAiDaily: true,
    aiDailyGenerateFn: mockGen,
    aiDailyRenderFn: mockRender,
  });
  assert.equal(genCalls, 1, "Must not duplicate on subsequent tick same day");

  // Snapshot exposes latest briefing & imageUrl
  const snap = buildZeusFullSnapshotSync();
  assert.equal(snap.aiDailyBriefing.config.hour, "08:00");
  assert.equal(snap.aiDailyBriefing.latest.dayKey, "2026-12-15");
  assert.match(snap.aiDailyBriefing.latest.imageUrl, /^\/api\/zeus\/briefing-image\/ai_daily_2026-12-15\.png/);

  // 0-Token "原文" command returns clickable Markdown links
  const linkReply = await processCommanderInput({ source: "mac", text: "原文" });
  assert.equal(linkReply.ok, true);
  assert.match(linkReply.reply, /https:\/\/blog\.google\/technology\/ai\/gemini-4-argon-release\//);
});

function countMacLarkImageSendsForDay(dayKey) {
  if (!fs.existsSync(mockLogPath)) return 0;
  const key = buildAiDailyImageIdempotencyKey(dayKey);
  return fs.readFileSync(mockLogPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((c) => c.args.includes("--image") && c.args.includes(key))
    .length;
}

async function createPairedTestHarness({
  initialNowMs,
  initialUnpaired = false,
  laSendFeishuFn = null,
  laGenerateFn = null,
  laRenderFn = null,
}) {
  const laDir = fs.mkdtempSync(path.join(tmpRoot, "la-harness-"));
  const laFilesDir = path.join(laDir, "files");
  fs.mkdirSync(laFilesDir, { recursive: true });
  const laKv = new Map();
  let nowMs = initialNowMs;
  const getLaKv = (k, fb = null) => (laKv.has(k) ? structuredClone(laKv.get(k)) : fb);
  const setLaKv = (k, v) => { laKv.set(k, structuredClone(v)); };

  let laDirectSends = 0;
  const laSentPayloads = [];
  const defaultLaSend = async (opts) => {
    laDirectSends += 1;
    laSentPayloads.push(opts);
    return {
      ok: true,
      delivered: true,
      recipientOpenId: PERSONAL_USER_OPEN_ID,
      imageKey: `img_v3_mock_${laDirectSends}`,
      messageId: `om_la_img_${laDirectSends}`,
      uuid: opts.uuid,
    };
  };

  const samplePngPath = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
  const defaultLaGen = async () => ({
    ok: true,
    model: "gemini-4-carbon",
    provider: "outpost-la",
    latencyMs: 95,
    text: SAMPLE_ARGON_JSON,
    groundingChunks: SAMPLE_GROUNDING,
  });
  const defaultLaRender = async (_html, outPath) => {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.copyFileSync(samplePngPath, outPath);
    return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
  };

  const aiDaily = createLaAiDailyCoordinator({
    filesDir: laFilesDir,
    getKv: getLaKv,
    setKv: setLaKv,
    readAiKey: () => "AIzaMockLaKey1234567890",
    generateFn: laGenerateFn || defaultLaGen,
    renderFn: laRenderFn || defaultLaRender,
    sendFeishuImageFn: laSendFeishuFn || defaultLaSend,
    clock: () => nowMs,
  });

  let bridgeRunning = false;
  const fakeBridge = {
    get online() { return bridgeRunning; },
    get running() { return bridgeRunning; },
    start() { bridgeRunning = true; },
    async stop() { bridgeRunning = false; },
  };

  const ctrl = createOutpost({
    token: "tok-ha-daily-789",
    ready: true,
    bridge: fakeBridge,
    queue: { size: () => 0, drain: () => [], ack: () => 0 },
    clock: () => nowMs,
    lastSeen: initialUnpaired ? 0 : nowMs,
    initialUnpaired,
    saveSeen: (ms) => setLaKv("macLastSeenAt", ms),
    saveUnpaired: (flag) => setLaKv("outpost_unpaired", flag),
    aiDaily,
  });

  const srv = http.createServer(ctrl.handle);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const port = srv.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let macCfg = {
    enabled: !initialUnpaired,
    pairedWithLA: !initialUnpaired,
    endpointUrl: "http://127.0.0.1:17886",
    token: "tok-ha-daily-789",
  };
  setZeusKv("outpost_config", {
    enabled: macCfg.enabled,
    pairedWithLA: macCfg.pairedWithLA,
    endpointUrl: macCfg.endpointUrl,
  });

  const partner = macOutpost({
    db: zeusDb,
    config: () => macCfg,
    save: (fields) => {
      macCfg = { ...macCfg, ...fields };
      setZeusKv("outpost_config", { ...getZeusKv("outpost_config", {}), ...fields });
    },
    start: async (allowed) => {
      setFeishuLeaseGateForTest(allowed);
      if (allowed()) {
        await retryFailedFeishuOutbox({ nowMs, maxBatch: 10, inDnd: true });
      }
    },
    stop: async () => {
      setFeishuLeaseGateForTest(() => false);
    },
    getHeartbeatPayload: buildOutpostHeartbeatPayload,
    onHeartbeatGranted: handleOutpostHeartbeatReply,
    clock: () => nowMs,
    tunnelPollIntervalMs: 5,
    openTunnel: () => ({ once() {}, kill() {} }),
    request: (url, init) => fetch(String(url).replace("http://127.0.0.1:17886", baseUrl), init),
  });
  setZeusOutpostPartnerForTest(partner);

  return {
    laFilesDir,
    getLaKv,
    setLaKv,
    aiDaily,
    ctrl,
    partner,
    baseUrl,
    setNow(msOrIso) {
      nowMs = typeof msOrIso === "number" ? msOrIso : Date.parse(msOrIso);
    },
    getNowDate() {
      return new Date(nowMs);
    },
    getLaDirectSends: () => laDirectSends,
    laSentPayloads,
    async cleanup() {
      setZeusOutpostPartnerForTest(null);
      setZeusKv("outpost_config", { enabled: false, pairedWithLA: false, endpointUrl: "" });
      setFeishuLeaseGateForTest(() => true);
      await partner.close();
      await new Promise((r) => srv.close(r));
    },
  };
}

await test("6. Case A: Mac online 08:00 primary send -> acks LA (with digest) -> LA skips 08:01 & 08:08 (total sends = 1)", async () => {
  const dayKey = "2026-12-16";
  setZeusKv("last_ai_daily_day", "");
  updateAiDailyBriefingConfig({ enabled: true, hour: "08:00", model: "gemini-4-carbon", bypassDnd: true });

  const h = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:59:40+08:00`),
  });
  try {
    // Establish Mac heartbeat lease before 08:00
    await h.partner.pulse();
    assert.equal(h.partner.getLiveState().leaseValid, true);

    const samplePngPath = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
    let macGenCalls = 0;
    h.setNow(`${dayKey}T08:00:05+08:00`);
    await runChronosHeartbeatTick(h.getNowDate(), {
      awaitAiDaily: true,
      aiDailyGenerateFn: async () => {
        macGenCalls += 1;
        return { ok: true, model: "gemini-4-carbon", provider: "outpost-la", latencyMs: 80, text: SAMPLE_ARGON_JSON, groundingChunks: SAMPLE_GROUNDING };
      },
      aiDailyRenderFn: async (_html, outPath) => {
        fs.copyFileSync(samplePngPath, outPath);
        return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
      },
    });
    // Wait briefly for fire-and-forget ackAiDaily HTTP round-trip on loopback
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(macGenCalls, 1, "Mac must generate once at 08:00");
    assert.equal(countMacLarkImageSendsForDay(dayKey), 1, "Mac lark-cli must send image once");
    assert.equal(h.getLaKv("last_ai_daily_day", ""), dayKey, "LA must record last_ai_daily_day via ackAiDaily");
    assert.equal(h.getLaKv("ai_daily_latest", null)?.dayKey, dayKey, "LA must store synced digest for offline '原文'");

    // Simulate Mac sleeping right after sending -> LA checks at 08:01:45 and 08:08:30 -> MUST skip both!
    h.setNow(`${dayKey}T08:02:00+08:00`);
    h.ctrl.tick();
    const s1 = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(s1.triggered, false);
    assert.equal(s1.skipped, "already_sent");

    h.setNow(`${dayKey}T08:08:30+08:00`);
    const s2 = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(s2.triggered, false);
    assert.equal(s2.skipped, "already_sent");
    assert.equal(h.getLaDirectSends(), 0, "LA must send 0 times when Mac already sent");
    assert.equal(countMacLarkImageSendsForDay(dayKey) + h.getLaDirectSends(), 1, "Total sends across Mac + LA must be 1");
  } finally {
    await h.cleanup();
  }
});

await test("7. Case B + Feishu REST direct API + Zombie Outbox: Mac offline -> LA sends at 08:01 -> Mac wakes 09:30, expires stale outbox, pulls PNG, sends 0", async () => {
  const dayKey = "2026-12-17";
  setZeusKv("last_ai_daily_day", "");
  const macTargetPng = path.join(ZEUS_FILES_DIR, `ai_daily_${dayKey}.png`);
  try { fs.unlinkSync(macTargetPng); } catch {}

  // Simulate a stale queued zombie row left on Mac before lid closed!
  const samplePngPath = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
  setFeishuLeaseGateForTest(() => false);
  const zombie = enqueueFeishuImageOutboxMessage(samplePngPath, {
    idempotencyKey: buildAiDailyImageIdempotencyKey(dayKey),
    bypassDnd: true,
    meta: { aiDailyDayKey: dayKey },
  });
  assert.equal(zombie.ok, true);

  // Exercise real sendFeishuPersonalImageDirect with mocked Feishu Open API endpoints
  resetFeishuTokenCacheForTest();
  const feishuApiCalls = [];
  const mockFeishuFetch = async (url, init) => {
    feishuApiCalls.push({ url: String(url), init });
    if (String(url).includes("/tenant_access_token/internal")) {
      return { ok: true, status: 200, async json() { return { code: 0, tenant_access_token: "t-mock-la-token", expire: 7200 }; } };
    }
    if (String(url).includes("/im/v1/images")) {
      assert.equal(init.headers.Authorization, "Bearer t-mock-la-token");
      assert.equal(init.body instanceof FormData, true);
      assert.equal(init.body.get("image_type"), "message");
      return { ok: true, status: 200, async json() { return { code: 0, data: { image_key: "img_v3_real_1217" } }; } };
    }
    if (String(url).includes("/im/v1/messages?receive_id_type=open_id")) {
      const payload = JSON.parse(init.body);
      assert.equal(payload.receive_id, PERSONAL_USER_OPEN_ID, "Must hard-lock personal owner open_id");
      assert.equal(payload.msg_type, "image");
      assert.equal(JSON.parse(payload.content).image_key, "img_v3_real_1217");
      assert.equal(payload.uuid, buildAiDailyImageIdempotencyKey(dayKey), "Must pass deterministic Feishu idempotency uuid");
      return { ok: true, status: 200, async json() { return { code: 0, data: { message_id: "om_la_1217" } }; } };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  // Unauthorized app_id must be rejected physically
  await assert.rejects(
    () => sendFeishuPersonalImageDirect({
      pngPath: samplePngPath,
      dayKey,
      appId: "cli_rogue_other_app",
      appSecret: "sec",
      fetchFn: mockFeishuFetch,
    }),
    /不在本人单聊白名单内/
  );

  const h = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:55:00+08:00`),
    laSendFeishuFn: (opts) => sendFeishuPersonalImageDirect({
      ...opts,
      appId: "cli_mock_demo_app",
      appSecret: "mock-secret",
      fetchFn: mockFeishuFetch,
    }),
  });

  try {
    // Advance > 90s without Mac heartbeat -> Mac is offline (takeover)
    h.setNow(`${dayKey}T08:00:30+08:00`);
    h.ctrl.tick();
    // At 08:00 (< 08:01 edge buffer), LA waits
    const early = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(early.triggered, false);
    assert.equal(early.skipped, "outside_window");

    // At 08:01 -> LA takes over, generates, renders PNG, and sends via Feishu Open API!
    h.setNow(`${dayKey}T08:01:05+08:00`);
    const runAt801 = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(runAt801.triggered, true);
    assert.equal(runAt801.mode, "offline_takeover");
    assert.equal(runAt801.result?.ok, true);
    assert.equal(feishuApiCalls.length, 3, "Must call token + image upload + message send");
    assert.equal(h.getLaKv("last_ai_daily_day", ""), dayKey);

    // At 09:30 (well past Feishu 1h server uuid TTL!), Mac wakes up!
    // Gate 1 check BEFORE heartbeat handshake completes -> Mac must NOT fire locally while leaseValid is false!
    h.setNow(`${dayKey}T09:30:00+08:00`);
    let macWakeGenCalls = 0;
    await runChronosHeartbeatTick(h.getNowDate(), {
      awaitAiDaily: true,
      aiDailyGenerateFn: async () => { macWakeGenCalls += 1; return { ok: true, text: SAMPLE_ARGON_JSON }; },
    });
    assert.equal(macWakeGenCalls, 0, "Gate 1 must block local wake-up catch-up before LA heartbeat handshake");

    // Now Mac completes heartbeat handshake -> sees aiDailyLastDay === 2026-12-17 -> expires zombie outbox & pulls PNG!
    await h.partner.pulse();
    const zombieStatus = zeusDb.prepare("SELECT status, error FROM outbox WHERE id = ?").get(zombie.outboxId);
    assert.equal(zombieStatus.status, "expired", "Zombie queued outbox row MUST be expired BEFORE retryFailedFeishuOutbox");
    assert.equal(zombieStatus.error, "delivered_by_outpost_la");
    assert.equal(countMacLarkImageSendsForDay(dayKey), 0, "Mac local send count must be 0");
    assert.equal(fs.existsSync(macTargetPng), true, "Mac must pull rendered PNG from LA into data/zeus/files/");
    assert.equal(getZeusKv("last_ai_daily_day", ""), dayKey);

    // Subsequent Chronos tick at 09:31 also skips cleanly
    await runChronosHeartbeatTick(h.getNowDate(), {
      awaitAiDaily: true,
      aiDailyGenerateFn: async () => { macWakeGenCalls += 1; return { ok: true, text: SAMPLE_ARGON_JSON }; },
    });
    assert.equal(macWakeGenCalls, 0);
  } finally {
    await h.cleanup();
  }
});

await test("8. Case C: Mac online 08:00 local render/send fails -> automatically delegates to LA /api/outpost/ai-daily-run", async () => {
  const dayKey = "2026-12-18";
  setZeusKv("last_ai_daily_day", "");
  const macTargetPng = path.join(ZEUS_FILES_DIR, `ai_daily_${dayKey}.png`);
  try { fs.unlinkSync(macTargetPng); } catch {}

  const h = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:59:50+08:00`),
  });
  try {
    await h.partner.pulse();
    assert.equal(h.partner.getLiveState().leaseValid, true);

    h.setNow(`${dayKey}T08:00:10+08:00`);
    await runChronosHeartbeatTick(h.getNowDate(), {
      awaitAiDaily: true,
      aiDailyGenerateFn: async () => ({
        ok: true,
        model: "gemini-4-carbon",
        provider: "outpost-la",
        latencyMs: 60,
        text: SAMPLE_ARGON_JSON,
        groundingChunks: SAMPLE_GROUNDING,
      }),
      aiDailyRenderFn: async () => {
        throw new Error("Simulated local macOS headless Chromium crash");
      },
    });

    assert.equal(countMacLarkImageSendsForDay(dayKey), 0, "Mac local lark-cli did not send");
    assert.equal(h.getLaDirectSends(), 1, "LA must execute fallback render + Feishu direct image send once");
    assert.equal(h.laSentPayloads[0].uuid, buildAiDailyImageIdempotencyKey(dayKey));
    assert.equal(getZeusKv("last_ai_daily_day", ""), dayKey);
    assert.equal(h.getLaKv("last_ai_daily_day", ""), dayKey);
    assert.equal(fs.existsSync(macTargetPng), true, "Mac must pull fallback PNG from LA for Chronos UI preview");
  } finally {
    await h.cleanup();
  }
});

await test("9. Case D + Dynamic Hour: Unpaired LA never sends at 08:01/08:08; custom hour 09:00 never pre-fires at 08:08", async () => {
  const dayKey = "2026-12-19";
  // Part 1: Unpaired LA
  const hUnpaired = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T08:01:10+08:00`),
    initialUnpaired: true,
  });
  try {
    const r801 = await hUnpaired.ctrl.checkAiDailySchedule({ now: hUnpaired.getNowDate(), awaitJob: true });
    assert.equal(r801.triggered, false);
    assert.equal(r801.skipped, "unpaired");

    hUnpaired.setNow(`${dayKey}T08:08:30+08:00`);
    const r808 = await hUnpaired.ctrl.checkAiDailySchedule({ now: hUnpaired.getNowDate(), awaitJob: true });
    assert.equal(r808.triggered, false);
    assert.equal(r808.skipped, "unpaired");
    assert.equal(hUnpaired.getLaDirectSends(), 0, "Unpaired LA must NEVER send messages");
  } finally {
    await hUnpaired.cleanup();
  }

  // Part 2: Paired LA with user-configured hour = "09:00" synced from Mac
  const hCustom = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:50:00+08:00`),
  });
  try {
    updateAiDailyBriefingConfig({ enabled: true, hour: "09:00", model: "gemini-4-carbon", bypassDnd: true });
    await hCustom.partner.pulse(); // syncs hour="09:00" via heartbeat payload
    assert.equal(hCustom.aiDaily.getConfig().hour, "09:00");

    // Mac closes lid; at 08:08 LA is in offline takeover, MUST NOT pre-fire before 09:01!
    hCustom.setNow(`${dayKey}T08:08:30+08:00`);
    const preFire = await hCustom.ctrl.checkAiDailySchedule({ now: hCustom.getNowDate(), awaitJob: true });
    assert.equal(preFire.triggered, false);
    assert.equal(preFire.skipped, "outside_window");
    assert.equal(hCustom.getLaDirectSends(), 0);

    // At 09:01 -> fires cleanly!
    hCustom.setNow(`${dayKey}T09:01:05+08:00`);
    const onTime = await hCustom.ctrl.checkAiDailySchedule({ now: hCustom.getNowDate(), awaitJob: true });
    assert.equal(onTime.triggered, true);
    assert.equal(hCustom.getLaDirectSends(), 1);
  } finally {
    updateAiDailyBriefingConfig({ enabled: true, hour: "08:00", model: "gemini-4-carbon", bypassDnd: true });
    await hCustom.cleanup();
  }
});

await test("10. Case E: LA offline feishu-worker returns 0-Token '原文' links without queuing & supports offline 'AI早报'", async () => {
  const now = new Date("2026-12-20T08:02:00+08:00");
  const pack = buildDailyAiBriefingPrompt({ now });
  const digest = parseBriefingJson(SAMPLE_ARGON_JSON, SAMPLE_GROUNDING, {
    todayParts: pack.todayParts,
    prevParts: pack.prevParts,
    weekdayZh: pack.weekdayZh,
    issueNo: pack.issueNo,
    model: "gemini-4-carbon",
  });

  let queuedCount = 0;
  let llmCalled = false;
  const replies = [];
  const fakeQueue = {
    size: () => queuedCount,
    record: () => { queuedCount += 1; return true; },
  };

  const linksRes = await handleOfflineInboundMessage(
    { messageId: "om_off_links_1", content: "原文" },
    {
      queue: fakeQueue,
      sendReply: async (r) => replies.push(r),
      readLatestBriefing: () => digest,
      fetchFn: async () => { llmCalled = true; throw new Error("Must not call LLM for 0-Token 原文"); },
    }
  );
  assert.equal(linksRes.kind, "ai_daily_links");
  assert.equal(queuedCount, 0, "0-Token 原文 query must NOT enter offline backlog queue");
  assert.equal(llmCalled, false, "0-Token 原文 query must spend 0 LLM tokens");
  assert.match(replies[0], /https:\/\/blog\.google\/technology\/ai\/gemini-4-argon-release\//);
  assert.match(replies[0], /\[永昼哨所\]$/);

  let delegatedRunCount = 0;
  const triggerRes = await handleOfflineInboundMessage(
    { messageId: "om_off_trigger_1", content: "AI早报" },
    {
      queue: fakeQueue,
      sendReply: async (r) => replies.push(r),
      runAiDailyFn: async ({ force }) => {
        delegatedRunCount += 1;
        assert.equal(force, false);
        return { ok: true, duplicate: false, briefing: { dayKey: "2026-12-20" } };
      },
    }
  );
  assert.equal(triggerRes.kind, "ai_daily_trigger");
  assert.equal(triggerRes.ok, true);
  assert.equal(delegatedRunCount, 1);
  assert.equal(queuedCount, 0);

  // Duplicate shortcut messageId must be dropped by recentCmdMsgIds dedup
  const dupLinks = await handleOfflineInboundMessage(
    { messageId: "om_off_links_1", content: "原文" },
    { queue: fakeQueue, sendReply: async (r) => replies.push(r), readLatestBriefing: () => digest }
  );
  assert.equal(dupLinks.kind, "duplicate");
  const dupTrigger = await handleOfflineInboundMessage(
    { messageId: "om_off_trigger_1", content: "AI早报" },
    { queue: fakeQueue, sendReply: async (r) => replies.push(r), runAiDailyFn: async () => { delegatedRunCount += 1; return { ok: true }; } }
  );
  assert.equal(dupTrigger.kind, "duplicate");
  assert.equal(delegatedRunCount, 1, "Duplicate messageId must not re-run AI早报");
  resetRecentCmdMsgIdsForTest();
});

await test("11. P0-1: Repeated 20s heartbeats & 45s Chronos ticks perform 0 idle KV writes and never overwrite newer local manual preview", async () => {
  const dayKey = "2026-12-21";
  setZeusKv("last_ai_daily_day", "");
  setZeusKv("chronos_config", {
    ...getZeusKv("chronos_config", {}),
    dndStart: "01:00",
    dndEnd: "08:30",
    aiDailyBriefing: { enabled: true, hour: "08:00", model: "gemini-4-carbon", bypassDnd: true },
  });

  const h = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:55:00+08:00`),
  });
  let laChronosWriteCount = 0;
  const origSetLaKv = h.setLaKv;
  // Let LA generate at 08:01 offline first
  try {
    await h.partner.pulse(); // initial sync writes chronos_config once on LA
    h.setNow(`${dayKey}T08:01:10+08:00`);
    const laRun = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(laRun.triggered, true);

    // Mac wakes at 09:00 and pulls once
    h.setNow(`${dayKey}T09:00:00+08:00`);
    await h.partner.pulse();

    const macLatestRowBefore = zeusDb.prepare("SELECT updated_at FROM zeus_kv WHERE key = 'ai_daily_latest'").get();
    assert.ok(macLatestRowBefore?.updated_at);

    // Count LA chronos_config writes by inspecting updateConfig result across 4 heartbeats + 3 Chronos 45s ticks
    let remoteFetchCalls = 0;
    const origFetchLatest = h.partner.fetchRemoteAiDailyLatest;
    for (let i = 1; i <= 4; i++) {
      h.setNow(Date.parse(`${dayKey}T09:00:00+08:00`) + i * 20_000);
      const upd = h.aiDaily.updateConfig(buildOutpostHeartbeatPayload().aiDailyConfig, buildOutpostHeartbeatPayload().dnd);
      if (upd.updated) laChronosWriteCount += 1;
      await h.partner.pulse();
      await runChronosHeartbeatTick(h.getNowDate(), {
        awaitAiDaily: true,
        aiDailyGenerateFn: async () => ({ ok: true, text: SAMPLE_ARGON_JSON }),
      });
    }
    assert.equal(laChronosWriteCount, 0, "Unchanged config across heartbeats must perform 0 LA chronos_config KV writes");
    const macLatestRowAfter = zeusDb.prepare("SELECT updated_at FROM zeus_kv WHERE key = 'ai_daily_latest'").get();
    assert.equal(macLatestRowAfter.updated_at, macLatestRowBefore.updated_at, "Mac ai_daily_latest updated_at must NOT jump on 45s/20s ticks");
    void origSetLaKv;
    void origFetchLatest;
    void remoteFetchCalls;

    // Simulate user generating a newer manual preview on Mac (pushFeishu: false, force: true)
    h.setNow(`${dayKey}T09:15:00+08:00`);
    const samplePngPath = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");
    const manualJson = JSON.stringify({ ...JSON.parse(SAMPLE_ARGON_JSON), editionThesis: "Mac 手动刷新最新样张不应被旧 LA 覆盖" });
    const manRes = await triggerDailyAiBriefing({
      force: true,
      pushFeishu: false,
      now: h.getNowDate(),
      generateFn: async () => ({ ok: true, model: "gemini-4-carbon", text: manualJson, groundingChunks: SAMPLE_GROUNDING }),
      renderFn: async (_html, outPath) => {
        fs.copyFileSync(samplePngPath, outPath);
        return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
      },
    });
    assert.equal(manRes.ok, true);
    assert.equal(getZeusKv("ai_daily_latest", null)?.editionThesis, "Mac 手动刷新最新样张不应被旧 LA 覆盖");

    // Subsequent heartbeat + Chronos tick must NOT overwrite newer Mac manual preview with older LA digest!
    h.setNow(`${dayKey}T09:16:00+08:00`);
    await h.partner.pulse();
    await runChronosHeartbeatTick(h.getNowDate(), {
      awaitAiDaily: true,
      aiDailyGenerateFn: async () => ({ ok: true, text: SAMPLE_ARGON_JSON }),
    });
    assert.equal(getZeusKv("ai_daily_latest", null)?.editionThesis, "Mac 手动刷新最新样张不应被旧 LA 覆盖");
  } finally {
    await h.cleanup();
  }
});

await test("12. P0-2: LA DND honors chronos_config dndStart/dndEnd when bypassDnd=false and fires once DND ends", async () => {
  const dayKey = "2026-12-22";
  setZeusKv("last_ai_daily_day", "");
  setZeusKv("chronos_config", {
    ...getZeusKv("chronos_config", {}),
    dndStart: "01:00",
    dndEnd: "08:30",
  });
  updateAiDailyBriefingConfig({ enabled: true, hour: "08:00", model: "gemini-4-carbon", bypassDnd: false });

  const h = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:55:00+08:00`),
  });
  try {
    await h.partner.pulse(); // syncs bypassDnd=false + dndStart="01:00", dndEnd="08:30" to LA
    assert.equal(h.getLaKv("chronos_config", {})?.dndStart, "01:00");
    assert.equal(h.getLaKv("chronos_config", {})?.dndEnd, "08:30");
    assert.equal(h.aiDaily.getConfig().bypassDnd, false);

    // Mac offline at 08:02 (inside 01:00-08:30 DND!) -> LA MUST pause with skipped="dnd"
    h.setNow(`${dayKey}T08:02:00+08:00`);
    const duringDnd = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(duringDnd.triggered, false);
    assert.equal(duringDnd.skipped, "dnd");
    assert.equal(h.getLaDirectSends(), 0);

    // At 08:31 (past 08:30 DND end!) -> LA fires and delivers once
    h.setNow(`${dayKey}T08:31:05+08:00`);
    const afterDnd = await h.ctrl.checkAiDailySchedule({ now: h.getNowDate(), awaitJob: true });
    assert.equal(afterDnd.triggered, true);
    assert.equal(h.getLaDirectSends(), 1);
  } finally {
    updateAiDailyBriefingConfig({ enabled: true, hour: "08:00", model: "gemini-4-carbon", bypassDnd: true });
    await h.cleanup();
  }
});

await test("13. P0-3 + P1: Dual-failure keeps local outbox retryable; force:true expires exact manual idemKey; mutex & 14-day prune", async () => {
  const dayKey = "2026-12-23";
  setZeusKv("last_ai_daily_day", "");
  const samplePngPath = path.join(ZEUS_FILES_DIR, "ai_daily_2026-12-14.png");

  let shouldLaFail = true;
  const h = await createPairedTestHarness({
    initialNowMs: Date.parse(`${dayKey}T07:59:40+08:00`),
    laSendFeishuFn: async (opts) => {
      if (shouldLaFail) throw new Error("Simulated LA Feishu API 502");
      return { ok: true, delivered: true, recipientOpenId: PERSONAL_USER_OPEN_ID, imageKey: "img_ok", messageId: "om_ok", uuid: opts.uuid };
    },
  });

  try {
    await h.partner.pulse();
    // 1. Both Mac lark-cli AND LA delegation fail -> Mac outbox row MUST remain 'failed' (NOT 'expired') so retry works!
    fs.writeFileSync(mockFailFlagPath, "1");
    h.setNow(`${dayKey}T08:00:10+08:00`);
    await triggerDailyAiBriefing({
      force: false,
      pushFeishu: true,
      scheduled: true,
      now: h.getNowDate(),
      generateFn: async () => ({ ok: true, model: "gemini-4-carbon", text: SAMPLE_ARGON_JSON, groundingChunks: SAMPLE_GROUNDING }),
      renderFn: async (_html, outPath) => {
        fs.copyFileSync(samplePngPath, outPath);
        return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
      },
    });

    const stdKey = buildAiDailyImageIdempotencyKey(dayKey);
    const rowAfterDualFail = zeusDb.prepare("SELECT id, status, updated_at FROM outbox WHERE idempotency_key = ?").get(stdKey);
    assert.ok(rowAfterDualFail, "Local outbox row must exist");
    assert.equal(rowAfterDualFail.status, "failed", "Dual failure MUST NOT prematurely expire local outbox row");

    // Local lark-cli recovers -> retryFailedFeishuOutbox delivers the preserved row!
    fs.rmSync(mockFailFlagPath, { force: true });
    const retryMs = Date.parse(rowAfterDualFail.updated_at || h.getNowDate().toISOString()) + 120_000;
    const drainRes = await retryFailedFeishuOutbox({ nowMs: retryMs, maxBatch: 10, inDnd: true });
    assert.equal(drainRes.confirmed >= 1, true);
    const rowAfterRecover = zeusDb.prepare("SELECT status FROM outbox WHERE id = ?").get(rowAfterDualFail.id);
    assert.equal(rowAfterRecover.status, "confirmed", "Preserved failed row must recover to confirmed");

    // 2. force:true when local lark-cli fails -> LA delegation succeeds -> exact manual idemKey row is expired so it won't double-send!
    fs.writeFileSync(mockFailFlagPath, "1");
    shouldLaFail = false;
    const manualNow = new Date(`${dayKey}T10:15:00+08:00`);
    const expectedManualKey = `ai-daily-manual:${dayKey}:${manualNow.getTime()}`;
    const forceDelegated = await triggerDailyAiBriefing({
      force: true,
      pushFeishu: true,
      scheduled: false,
      now: manualNow,
      generateFn: async () => ({ ok: true, model: "gemini-4-carbon", text: SAMPLE_ARGON_JSON, groundingChunks: SAMPLE_GROUNDING }),
      renderFn: async (_html, outPath) => {
        fs.copyFileSync(samplePngPath, outPath);
        return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
      },
    });
    fs.rmSync(mockFailFlagPath, { force: true });
    assert.equal(forceDelegated.ok, true);
    assert.equal(forceDelegated.delegatedToLa, true);
    const manualRow = zeusDb.prepare("SELECT status, error FROM outbox WHERE idempotency_key = ?").get(expectedManualKey);
    assert.equal(manualRow?.status, "expired", "force:true manual outbox row must be expired after LA delegation succeeds");
    assert.equal(manualRow?.error, "delegated_to_outpost_la");

    // 3. P1 guards: never_seen_mac, unconditional last_ai_daily_day short-circuit, force:true runningJob mutex, 14-day PNG prune
    const neverSeen = await h.aiDaily.checkSchedule({ unpaired: false, ready: true, macLastSeenMs: 0, now: new Date("2026-12-26T08:10:00+08:00") });
    assert.equal(neverSeen.skipped, "never_seen_mac");

    h.setLaKv("last_ai_daily_day", "2026-12-24");
    h.setLaKv("ai_daily_latest", null);
    const shortCircuit = await h.aiDaily.runNow({ force: false, pushFeishu: true, now: new Date("2026-12-24T08:10:00+08:00") });
    assert.equal(shortCircuit.ok, true);
    assert.equal(shortCircuit.duplicate, true);
    assert.equal(shortCircuit.skipped, "already_sent");

    // Seed 16 old PNGs in laFilesDir and verify 14-day prune + concurrent force:true mutex
    for (let d = 1; d <= 16; d++) {
      const dd = String(d).padStart(2, "0");
      fs.writeFileSync(path.join(h.laFilesDir, `ai_daily_2026-11-${dd}.png`), "old");
    }
    let releaseSlowJob;
    const slowGate = new Promise((r) => { releaseSlowJob = r; });
    const slowCoord = createLaAiDailyCoordinator({
      filesDir: h.laFilesDir,
      getKv: h.getLaKv,
      setKv: h.setLaKv,
      generateFn: async () => {
        await slowGate;
        return { ok: true, model: "gemini-4-carbon", text: SAMPLE_ARGON_JSON, groundingChunks: SAMPLE_GROUNDING };
      },
      renderFn: async (_html, outPath) => {
        fs.copyFileSync(samplePngPath, outPath);
        return { ok: true, outputPath: outPath, widthPx: 1560, heightPx: 2600, cssWidth: 780, cssHeight: 1300, sizeKb: 180 };
      },
      sendFeishuImageFn: async (opts) => ({ ok: true, delivered: true, uuid: opts.uuid }),
    });
    const p1 = slowCoord.runNow({ force: true, pushFeishu: true, now: new Date("2026-12-25T08:10:00+08:00") });
    const p2 = await slowCoord.runNow({ force: true, pushFeishu: true, now: new Date("2026-12-25T08:10:01+08:00") });
    assert.equal(p2.ok, false);
    assert.equal(p2.inFlight, true, "Concurrent force:true must return inFlight:true");
    releaseSlowJob();
    const r1 = await p1;
    assert.equal(r1.ok, true);
    const remainingPngs = fs.readdirSync(h.laFilesDir).filter((f) => /^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(f));
    assert.equal(remainingPngs.length <= 14, true, `LA filesDir must prune >14 PNGs, got ${remainingPngs.length}`);
  } finally {
    fs.rmSync(mockFailFlagPath, { force: true });
    await h.cleanup();
  }
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`SUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
