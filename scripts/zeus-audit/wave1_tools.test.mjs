/**
 * I · ZEUS · Wave 1 Isolated Verification Suite (`wave1_tools.test.mjs`)
 * Verifies:
 *  1. Bidirectional Doc Studio: PDF (2-page) / DOCX (table) / XLSX (multi-row) extraction,
 *     page range filtering, path traversal & sensitive file (.vault.key / .sqlite) rejection, >20MB cap.
 *  2. Document Generation & Feishu `--file` Outbox: Chromium Page.printToPDF (`%PDF-`), python-docx ZIP,
 *     Markdown output, lease-blocked `queued` retention & lease-restored `--file --idempotency-key` delivery.
 *  3. Multimodal Vision & Nano Banana 3 Binary Stream Image Gen: Pillow <=1536px JPEG compression,
 *     LA `/api/outpost/ai-generate` inlineImages + key redaction, LA `/api/outpost/ai-image` (no maxOutputTokens,
 *     403 fallback to 2.1, 0 Base64 over JSON, binary stream pull to ZEUS_FILES_DIR + Feishu outbox push).
 *  4. Webpage Clean Reader, MUSE 17-column archive, SSRF Defense (127.0.0.1 / 169.254.169.254 / 10.x / 302 redirect)
 *     & Web Change Monitor (initial baseline 0 alert -> unchanged 0-Token skip -> DND pause -> change push once).
 *  5. First-turn Feishu attachment auto-parse & multi-turn `read_attached_document` / `deep_web_research` integration.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Duplex } from "node:stream";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wave1-test-"));
const dataDir = path.join(tmpRoot, "zeus-data");
const laFilesDir = path.join(tmpRoot, "la-files");
const museDbPath = path.join(tmpRoot, "memory_hub.sqlite");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(laFilesDir, { recursive: true });

process.env.OLYMPUS_BUS_ISOLATED_TEST = "1";
process.env.ZEUS_HERALD_DRY_RUN = "1";
process.env.ZEUS_DATA_DIR = dataDir;
process.env.ZEUS_MUSE_DB_PATH = museDbPath;
process.env.TZ = "America/Los_Angeles";

// Initialize isolated 17-column MUSE SQLite DB
{
  const mdb = new DatabaseSync(museDbPath);
  mdb.exec(`
    CREATE TABLE memory_items (
      id TEXT PRIMARY KEY,
      vault TEXT NOT NULL CHECK(vault IN ('global_base', 'work_research', 'personal_inner')),
      category TEXT NOT NULL,
      project_scope TEXT NOT NULL DEFAULT 'global',
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source_platform TEXT NOT NULL,
      source_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
      needs_attention INTEGER NOT NULL DEFAULT 0,
      confidence TEXT NOT NULL DEFAULT 'high',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      distilled_summary TEXT NOT NULL DEFAULT '',
      key_takeaways_json TEXT NOT NULL DEFAULT '[]',
      truth_files_json TEXT NOT NULL DEFAULT '[]',
      privacy_lock INTEGER NOT NULL DEFAULT 0
    );
  `);
  mdb.close();
}

// Create mock lark-cli capturing all invocations
const mockBinDir = path.join(tmpRoot, "bin");
fs.mkdirSync(mockBinDir, { recursive: true });
const mockLogPath = path.join(tmpRoot, "lark-calls.ndjson");
const mockLarkPath = path.join(mockBinDir, "lark-cli");
fs.writeFileSync(
  mockLarkPath,
  `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const args = process.argv.slice(2);
if (args.includes("config") && args.includes("get")) {
  console.log(JSON.stringify({ app_id: "cli_mock_demo_app" }));
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(mockLogPath)}, JSON.stringify({
  cwd: process.cwd(),
  noProxy: process.env.LARK_CLI_NO_PROXY || "",
  args,
}) + "\\n");
if (args.includes("+messages-resources-download")) {
  const outIdx = args.indexOf("--output");
  if (outIdx !== -1 && args[outIdx + 1]) {
    const outFile = path.join(process.cwd(), args[outIdx + 1]);
    if (outFile.endsWith(".pdf") && fs.existsSync(path.join(process.cwd(), "sample_two_page.pdf"))) {
      fs.copyFileSync(path.join(process.cwd(), "sample_two_page.pdf"), outFile);
    } else {
      fs.writeFileSync(outFile, "mock-downloaded-resource");
    }
  }
  console.log(JSON.stringify({ ok: true }));
  process.exit(0);
}
console.log(JSON.stringify({ ok: true, data: { message_id: "om_w1_" + Date.now() } }));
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

const {
  createOutpost,
  readGeneratedImageBuffer,
  runAiStudioGenerate,
  runAiStudioImageGenerate,
} = await import("../../outpost-la/outpost.mjs");
const { macOutpost } = await import("../../src/zeus/outpost-client.mjs");
const { ZEUS_FILES_DIR, zeusDb } = await import("../../src/zeus/store.mjs");
const {
  PERSONAL_USER_OPEN_ID,
  __handleInboundNdjsonForTest,
  enqueueFeishuFileOutboxMessage,
  retryFailedFeishuOutbox,
  setFeishuLeaseGateForTest,
} = await import("../../src/zeus/feishu-bridge.mjs");
const {
  extractDocumentText,
  generateAndSendDocument,
  resolveSafeReadablePath,
} = await import("../../src/zeus/doc-studio.mjs");
const {
  analyzeLocalImage,
  generateAndSendImage,
  prepareCompressedVisionJpeg,
} = await import("../../src/zeus/media-vision.mjs");
const {
  checkDueWebWatches,
  fetchWebpageDigest,
  manageWebWatch,
  rawFetchSingleHop,
  runDeepWebResearch,
  setWebWatcherFetchForTest,
  validatePublicWebUrl,
} = await import("../../src/zeus/web-watcher.mjs");
const { executeZeusToolWithReceipt } = await import("../../src/zeus/tools.mjs");
const {
  buildZeusFullSnapshotSync,
  parseSovereignToolCallArgs,
  processCommanderInput,
  runChronosHeartbeatTick,
  serializeToolOutputForLlm,
  setZeusOutpostPartnerForTest,
} = await import("../../src/zeus/engine.mjs");

function readMockLarkCalls() {
  if (!fs.existsSync(mockLogPath)) return [];
  return fs.readFileSync(mockLogPath, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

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

await test("1. Doc Studio inbound: 2-page PDF / DOCX (table) / XLSX extraction + traversal & sensitive blacklist guard", async () => {
  const samplePdf = path.join(ZEUS_FILES_DIR, "sample_two_page.pdf");
  const sampleDocx = path.join(ZEUS_FILES_DIR, "sample_report.docx");
  const sampleXlsx = path.join(ZEUS_FILES_DIR, "sample_metrics.xlsx");

  // Generate real 2-page PDF, DOCX with table, and OpenXML XLSX via /usr/bin/python3
  execFileSync("/usr/bin/python3", [
    "-c",
    `
import sys, zipfile
from reportlab.pdfgen import canvas
import docx

pdf_path, docx_path, xlsx_path = sys.argv[1], sys.argv[2], sys.argv[3]

c = canvas.Canvas(pdf_path)
c.drawString(72, 750, "Page 1: Gaussian Splatting Camera Calibration")
c.showPage()
c.drawString(72, 750, "Page 2: Bundle Adjustment Convergence 0.42px")
c.showPage()
c.save()

d = docx.Document()
d.add_heading("三维重建实验纪要", level=1)
d.add_paragraph("实验组采用 COLMAP 初始化稀疏点云。")
tbl = d.add_table(rows=2, cols=2)
tbl.cell(0, 0).text = "场景"
tbl.cell(0, 1).text = "PSNR"
tbl.cell(1, 0).text = "MipNeRF-Garden"
tbl.cell(1, 1).text = "27.68 dB"
d.save(docx_path)

with zipfile.ZipFile(xlsx_path, "w") as zf:
    zf.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>')
    zf.writestr("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="算力账单" sheetId="1" r:id="rId1"/></sheets></workbook>')
    zf.writestr("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>')
    zf.writestr("xl/sharedStrings.xml", '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>实例规格</t></si><si><t>耗时(h)</t></si><si><t>A100-80G</t></si></sst>')
    zf.writestr("xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>4.5</v></c></row></sheetData></worksheet>')
`,
    samplePdf,
    sampleDocx,
    sampleXlsx,
  ]);

  const pdfAll = await extractDocumentText(samplePdf);
  assert.equal(pdfAll.ok, true);
  assert.equal(pdfAll.totalPages, 2);
  assert.match(pdfAll.text, /\[第 1 页\][\s\S]*Gaussian Splatting/);
  assert.match(pdfAll.text, /\[第 2 页\][\s\S]*0\.42px/);

  // Page range filter: page 2 only
  const pdfP2 = await extractDocumentText(samplePdf, { pageStart: 2, pageEnd: 2 });
  assert.doesNotMatch(pdfP2.text, /Gaussian Splatting/);
  assert.match(pdfP2.text, /\[第 2 页\][\s\S]*0\.42px/);

  const docxRes = await extractDocumentText(sampleDocx);
  assert.equal(docxRes.ok, true);
  assert.match(docxRes.text, /\[P1\] 三维重建实验纪要/);
  assert.match(docxRes.text, /\[表格1 行2\] MipNeRF-Garden \| 27\.68 dB/);

  const xlsxRes = await extractDocumentText(sampleXlsx);
  assert.equal(xlsxRes.ok, true);
  assert.match(xlsxRes.text, /\[算力账单 · 第 1 行\] 实例规格 \| 耗时\(h\)/);
  assert.match(xlsxRes.text, /\[算力账单 · 第 2 行\] A100-80G \| 4\.5/);

  // Security guards: path traversal, sensitive .vault.key / .sqlite, and >20MB oversize rejection
  assert.throws(() => resolveSafeReadablePath("../../etc/passwd"), /SECURITY_DENIED/);
  assert.throws(() => resolveSafeReadablePath("/etc/passwd"), /SECURITY_DENIED/);
  assert.throws(() => resolveSafeReadablePath(path.join(dataDir, ".vault.key")), /SECURITY_DENIED/);
  assert.throws(() => resolveSafeReadablePath(path.join(dataDir, "zeus.sqlite")), /SECURITY_DENIED/);

  const hugePath = path.join(ZEUS_FILES_DIR, "oversize_21mb.txt");
  const fd = fs.openSync(hugePath, "w");
  fs.ftruncateSync(fd, 21 * 1024 * 1024);
  fs.closeSync(fd);
  try {
    assert.throws(() => resolveSafeReadablePath(hugePath), /超过 20 MB 上限/);
  } finally {
    fs.unlinkSync(hugePath);
  }
});

await test("2. Doc Studio outbound: Chromium PDF + python-docx + MD generation & Feishu --file outbox lease recovery", async () => {
  const sampleMd = [
    "## 一、核心结论",
    "基于 **3D Gaussian Splatting** 的显式光栅化管线在 `1080p` 实时渲染中达到 135 FPS。",
    "",
    "| 方法 | 训练耗时 | 显存峰值 |",
    "| --- | --- | --- |",
    "| Mip-NeRF 360 | 12.4 h | 22.1 GB |",
    "| 3DGS | 0.45 h | 8.3 GB |",
    "",
    "> 结论：显式椭球表示显著降低了体渲染采样开销。",
  ].join("\n");

  // 1. Real Chromium Page.printToPDF generation + round-trip pypdf check
  setFeishuLeaseGateForTest(() => true);
  const pdfOut = await generateAndSendDocument({
    format: "pdf",
    title: "三维重建基线对比简报",
    markdownContent: sampleMd,
    sendToFeishu: true,
  });
  assert.equal(pdfOut.ok, true);
  assert.equal(pdfOut.sentToFeishu, true);
  const pdfBytes = fs.readFileSync(pdfOut.absPath);
  assert.equal(pdfBytes.subarray(0, 5).toString("ascii"), "%PDF-", "Generated PDF must start with %PDF-");
  const pdfRoundTrip = await extractDocumentText(pdfOut.absPath);
  assert.match(pdfRoundTrip.text, /3D Gaussian Splatting/);

  const callsAfterPdf = readMockLarkCalls();
  const fileSendCall = callsAfterPdf.find((c) => c.args.includes("--file") && c.args.includes(pdfOut.fileName));
  assert.ok(fileSendCall, "lark-cli must be invoked with --file <safeName>");
  assert.equal(fileSendCall.noProxy, "1", "LARK_CLI_NO_PROXY=1 must be injected");
  assert.equal(fileSendCall.args.includes("--idempotency-key"), true);

  // 2. DOCX generation + lease-blocked queued retention -> lease-restored delivery
  setFeishuLeaseGateForTest(() => false);
  const docxOut = await generateAndSendDocument({
    format: "docx",
    title: "实验周报导出",
    markdownContent: sampleMd,
    sendToFeishu: true,
  });
  assert.equal(docxOut.ok, true);
  assert.equal(docxOut.sentToFeishu, false);
  assert.equal(docxOut.queuedForFeishu, true);
  const docxHead = fs.readFileSync(docxOut.absPath).subarray(0, 2).toString("ascii");
  assert.equal(docxHead, "PK", "Generated DOCX must be a valid ZIP container (PK)");
  const docxRoundTrip = await extractDocumentText(docxOut.absPath);
  assert.match(docxRoundTrip.text, /Mip-NeRF 360 \| 12\.4 h \| 22\.1 GB/);

  // Restore lease -> retryFailedFeishuOutbox drains queued file attachment!
  setFeishuLeaseGateForTest(() => true);
  const drained = await retryFailedFeishuOutbox({ nowMs: Date.now(), maxBatch: 10, inDnd: false });
  assert.equal(drained.confirmed, 1);
  const callsAfterDrain = readMockLarkCalls();
  assert.ok(callsAfterDrain.some((c) => c.args.includes("--file") && c.args.includes(docxOut.fileName)));

  // 3. Markdown generation + >20MB outbox rejection
  const mdOut = await generateAndSendDocument({
    format: "md",
    title: "速记归档",
    markdownContent: sampleMd,
    sendToFeishu: false,
  });
  assert.equal(mdOut.ok, true);
  assert.equal(fs.existsSync(mdOut.absPath), true);
  const overEnq = enqueueFeishuFileOutboxMessage(mdOut.absPath, { maxBytes: 10 });
  assert.equal(overEnq.ok, false);
});

await test("3. Vision & Nano Banana 3 binary stream image generation (48MB heap safe, 403->2.1 fallback, key redaction)", async () => {
  // Create a 2400x1800 RGBA PNG via Pillow and verify downscaling to <=1536px JPEG <=1MB
  const bigPng = path.join(ZEUS_FILES_DIR, "huge_rgba_chart.png");
  execFileSync("/usr/bin/python3", [
    "-c",
    `
import sys
from PIL import Image, ImageDraw
im = Image.new("RGBA", (2400, 1800), (20, 40, 80, 255))
dr = ImageDraw.Draw(im)
dr.rectangle([120, 120, 2200, 1600], outline=(240, 190, 90, 255), width=8)
im.save(sys.argv[1], format="PNG")
`,
    bigPng,
  ]);

  const compressed = await prepareCompressedVisionJpeg(bigPng);
  assert.equal(compressed.ok, true);
  assert.equal(compressed.width, 1536);
  assert.equal(compressed.height, 1152);
  assert.equal(compressed.compressedBytes <= 1024 * 1024, true);

  // Spin up real LA createOutpost + Mac macOutpost end-to-end
  const mock1x1PngB64 = fs.readFileSync(bigPng).subarray(0, 64).length
    ? execFileSync("/usr/bin/python3", [
        "-c",
        "import base64, io; from PIL import Image; b=io.BytesIO(); Image.new('RGB',(320,320),(30,80,160)).save(b,'PNG'); print(base64.b64encode(b.getvalue()).decode())",
      ]).toString().trim()
    : "";

  const laUpstreamCalls = [];
  let simulateBanana3Forbidden = true;
  const mockLaFetch = async (url, init) => {
    const bodyObj = JSON.parse(init.body);
    laUpstreamCalls.push({ url: String(url), bodyObj });
    if (String(url).includes("gemini-nano-banana-3:generateContent") && simulateBanana3Forbidden) {
      return {
        ok: false,
        status: 403,
        async text() { return "Paid tier required for AIzaTopSecretKey999999999"; },
      };
    }
    if (String(url).includes("gemini-nano-banana-2.1:generateContent") || String(url).includes("gemini-nano-banana-3:generateContent")) {
      // Must NOT send maxOutputTokens to Nano Banana!
      assert.equal(bodyObj.generationConfig.maxOutputTokens, undefined, "Nano Banana must omit maxOutputTokens");
      assert.deepEqual(bodyObj.generationConfig.responseModalities, ["TEXT", "IMAGE"]);
      assert.equal(bodyObj.generationConfig.imageConfig.aspectRatio, "16:9");
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            candidates: [{
              content: {
                parts: [
                  { text: "已为您绘制帕罗斯大理石神殿建筑轴测图。" },
                  { inlineData: { mimeType: "image/png", data: mock1x1PngB64 } },
                ],
              },
            }],
          });
        },
      };
    }
    if (String(url).includes("gemini-4-neon:generateContent")) {
      const parts = bodyObj.contents[0].parts;
      assert.equal(parts[0].inlineData.mimeType, "image/jpeg");
      assert.ok(parts[0].inlineData.data.length > 100);
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            candidates: [{ content: { parts: [{ text: "图中展示了深蓝色背景下带金色边框的实验损失曲线图。" }] } }],
          });
        },
      };
    }
    if (String(url).includes("gemini-4-carbon:generateContent")) {
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            candidates: [{
              content: { parts: [{ text: "## 3DGS 最新压缩综述\n\n采用向量量化可将点云体积压缩 12 倍。" }] },
              groundingMetadata: {
                groundingChunks: [{ web: { title: "arXiv 3DGS Compression", uri: "https://arxiv.org/abs/2612.01234" } }],
              },
            }],
          });
        },
      };
    }
    throw new Error(`Unexpected upstream URL: ${url}`);
  };

  // Verify key redaction when both primary and fallback fail
  await assert.rejects(
    () => runAiStudioImageGenerate({
      apiKey: "AIzaTopSecretKey999999999",
      prompt: "test",
      fallbackModel: "",
      filesDir: laFilesDir,
      fetchFn: mockLaFetch,
    }),
    (err) => {
      assert.doesNotMatch(err.message, /AIzaTopSecretKey999999999/);
      return true;
    }
  );

  const ctrl = createOutpost({
    token: "tok-wave1-la",
    ready: true,
    bridge: { online: false, running: false, start() {}, async stop() {} },
    queue: { size: () => 0, drain: () => [], ack: () => 0 },
    onAiGenerate: (b) => runAiStudioGenerate({
      apiKey: "AIzaTopSecretKey999999999",
      model: b.model,
      prompt: b.prompt,
      systemInstruction: b.systemInstruction,
      inlineImages: b.inlineImages,
      googleSearch: b.googleSearch,
      maxOutputTokens: b.maxOutputTokens,
      temperature: b.temperature,
      thinkingLevel: b.thinkingLevel,
      fetchFn: mockLaFetch,
    }),
    onAiImage: (b) => runAiStudioImageGenerate({
      apiKey: "AIzaTopSecretKey999999999",
      prompt: b.prompt,
      model: b.model,
      aspectRatio: b.aspectRatio,
      filesDir: laFilesDir,
      fetchFn: mockLaFetch,
    }),
    readGeneratedImage: (fileName) => readGeneratedImageBuffer(laFilesDir, fileName),
  });

  const srv = http.createServer(ctrl.handle);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}`;
  let macCfg = { enabled: true, pairedWithLA: true, endpointUrl: "http://127.0.0.1:17886", token: "tok-wave1-la" };
  const partner = macOutpost({
    db: zeusDb,
    config: () => macCfg,
    save: (p) => { macCfg = { ...macCfg, ...p }; },
    start: async (allowed) => setFeishuLeaseGateForTest(allowed),
    stop: async () => setFeishuLeaseGateForTest(() => false),
    tunnelPollIntervalMs: 5,
    openTunnel: () => ({ once() {}, kill() {} }),
    request: (url, init) => fetch(String(url).replace("http://127.0.0.1:17886", baseUrl), init),
  });
  setZeusOutpostPartnerForTest(partner);
  setFeishuLeaseGateForTest(() => true);

  try {
    // A. Vision analysis via LA
    const vis = await analyzeLocalImage({ filename: bigPng, question: "这张图画了什么？" });
    assert.equal(vis.ok, true);
    assert.match(vis.analysis, /实验损失曲线图/);
    assert.equal(JSON.stringify(vis).includes(compressed.base64.slice(0, 40)), false, "Tool output MUST NOT echo Base64");

    // B. Image generation via LA (403 on banana-3 -> auto fallback to banana-2.1 -> binary stream download -> Feishu send)
    const genImg = await generateAndSendImage({
      prompt: "帕罗斯白昼大理石神殿轴测图",
      aspectRatio: "16:9",
      sendToFeishu: true,
    });
    assert.equal(genImg.ok, true);
    assert.equal(genImg.model, "gemini-nano-banana-2.1", "Must transparently fall back to 2.1 on 403");
    assert.equal(genImg.sentToFeishu, true);
    assert.equal(fs.existsSync(genImg.absPath), true);
    assert.equal(fs.readFileSync(genImg.absPath).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.ok(readMockLarkCalls().some((c) => c.args.includes("--image") && c.args.includes(genImg.fileName)));

    // C. Deep web research + one-step DOCX export & Feishu push
    const research = await runDeepWebResearch({
      topic: "3DGS 模型压缩方法调研",
      exportFormat: "docx",
      sendToFeishu: true,
    });
    assert.equal(research.ok, true);
    assert.equal(research.sourcesCount, 1);
    assert.match(research.reportMarkdown, /https:\/\/arxiv\.org\/abs\/2612\.01234/);
    assert.equal(research.exportedDocument?.sentToFeishu, true);

    // D. First-turn Feishu inbound file & image placeholder auto-summary + multi-turn read_attached_document
    const samplePdf = path.join(ZEUS_FILES_DIR, "sample_two_page.pdf");
    const firstTurnFile = await processCommanderInput({
      source: "feishu",
      text: `[鸿蒙飞书传入文件: sample_two_page.pdf] 已落盘至 ${samplePdf}。`,
      attachments: [{ type: "file", filename: "sample_two_page.pdf", path: samplePdf }],
    });
    assert.equal(firstTurnFile.ok, true);
    assert.match(firstTurnFile.reply, /文档已接收并解析/);
    assert.match(firstTurnFile.reply, /Gaussian Splatting/);

    // Follow-up tool invocation WITHOUT passing filename automatically finds recent attachment and reads Page 2!
    const followUpTool = await executeZeusToolWithReceipt({
      taskId: "T-WAVE1-FOLLOWUP",
      source: "feishu",
      toolName: "read_attached_document",
      argsObj: { pageStart: 2, pageEnd: 2 },
    });
    assert.equal(followUpTool.ok, true);
    assert.match(followUpTool.text, /0\.42px/);

    const firstTurnImg = await processCommanderInput({
      source: "feishu",
      text: `[鸿蒙飞书传入图片: huge_rgba_chart.png] 已落盘至 ${bigPng}。`,
      attachments: [{ type: "image", filename: "huge_rgba_chart.png", path: bigPng }],
    });
    assert.equal(firstTurnImg.ok, true);
    assert.match(firstTurnImg.reply, /图像已识别/);
    assert.match(firstTurnImg.reply, /实验损失曲线图/);
  } finally {
    setZeusOutpostPartnerForTest(null);
    await partner.close();
    await new Promise((r) => srv.close(r));
  }
});

await test("4. Webpage Reader + MUSE archive + SSRF Defense + Web Change Monitor (baseline / 0-Token / DND / diff push)", async () => {
  // 1. Strict SSRF blocking of loopback, metadata, RFC1918, IPv6 loopback, and rebinding domains
  for (const badUrl of [
    "http://127.0.0.1:17880/api/zeus/status",
    "http://localhost:2048/v1/models",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.12/internal",
    "http://192.168.1.1/admin",
    "http://172.20.0.5/",
    "http://[::1]:17880/",
    "https://secret.127.0.0.1.nip.io/leak",
    "file:///etc/passwd",
  ]) {
    await assert.rejects(() => validatePublicWebUrl(badUrl), /SSRF_BLOCKED|INVALID_WEB_URL/, `Must block ${badUrl}`);
  }

  // Query parameters MUST be allowed on public URLs (unlike validateProviderBaseUrl!)
  const cleanPublic = await validatePublicWebUrl("https://cvpr.thecvf.com/Conferences/2027/CallForPapers?track=3d#dates", { resolveDns: false });
  assert.equal(cleanPublic, "https://cvpr.thecvf.com/Conferences/2027/CallForPapers?track=3d");

  // 2. Simulated public pages via local mock HTTP server (preserving full SSRF check on initial & redirect URLs!)
  let currentNoticeBody = "<h1>CVPR 2027 Call for Papers</h1><p>Submission deadline: November 14, 2026.</p>";
  const mockWebSrv = http.createServer((req, res) => {
    if (req.url === "/evil-redirect") {
      res.writeHead(302, { Location: "http://127.0.0.1:17880/api/zeus/status" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html><html><head><title>CVPR 2027 通知</title><style>.ad{display:none}</style></head>
      <body><nav>Home | Sponsors</nav><main>${currentNoticeBody}</main><script>window.track=1;</script><footer>Copyright</footer></body></html>`);
  });
  await new Promise((r) => mockWebSrv.listen(0, "127.0.0.1", r));
  const mockWebOrigin = `http://127.0.0.1:${mockWebSrv.address().port}`;

  setWebWatcherFetchForTest(async (validatedUrl) => {
    const parsed = new URL(validatedUrl);
    const r = await fetch(`${mockWebOrigin}${parsed.pathname}${parsed.search}`, { redirect: "manual" });
    return {
      statusCode: r.status,
      location: r.headers.get("location") || "",
      contentType: r.headers.get("content-type") || "",
      html: await r.text(),
      truncatedWire: false,
    };
  });

  try {
    // Redirect to 127.0.0.1 MUST be caught and blocked on hop validation!
    await assert.rejects(() => fetchWebpageDigest("https://example.org/evil-redirect"), /SSRF_BLOCKED/);

    // Clean digest strips <nav>/<script>/<footer> and archives to MUSE work_research with [untrusted-web]
    const digest = await fetchWebpageDigest("https://example.org/cvpr?year=2027", { saveToMuse: true });
    assert.equal(digest.ok, true);
    assert.equal(digest.title, "CVPR 2027 通知");
    assert.match(digest.text, /Submission deadline: November 14, 2026/);
    assert.doesNotMatch(digest.text, /window\.track|Sponsors/);
    assert.equal(digest.museArchive?.ok, true);

    const mdb = new DatabaseSync(museDbPath, { readOnly: true });
    const museRow = mdb.prepare("SELECT vault, privacy_lock, content FROM memory_items WHERE id = ?").get(digest.museArchive.museId);
    mdb.close();
    assert.equal(museRow.vault, "work_research");
    assert.equal(museRow.privacy_lock, 0);
    assert.match(museRow.content, /^\[untrusted-web\]/);

    // 3. Web Change Monitor lifecycle:
    setFeishuLeaseGateForTest(() => true);
    const outboxCountBefore = zeusDb.prepare("SELECT COUNT(*) AS c FROM outbox").get().c;

    // Step A: Add watch -> initializes baseline hash, 0 alerts pushed!
    const tAdd = new Date("2026-12-21T10:00:00+08:00");
    const added = await manageWebWatch({
      action: "add",
      name: "CVPR 2027 截稿通知",
      url: "https://example.org/cvpr-watch",
      intervalMin: 30,
      now: tAdd,
    });
    assert.equal(added.ok, true);
    assert.equal(added.action, "added");
    assert.equal(zeusDb.prepare("SELECT COUNT(*) AS c FROM outbox").get().c, outboxCountBefore, "Initial baseline must NOT alert");

    // Step B: +35 min, unchanged HTML -> 0-Token SHA-256 skip, 0 diff calls, 0 alerts!
    let diffCalls = 0;
    const unchangedCheck = await checkDueWebWatches({
      now: new Date("2026-12-21T10:35:00+08:00"),
      inDnd: false,
      summarizeDiffFn: async () => { diffCalls += 1; return { meaningful: true, summary: "should not run" }; },
    });
    assert.equal(unchangedCheck.checked, 1);
    assert.equal(unchangedCheck.changed, 0);
    assert.equal(diffCalls, 0, "Unchanged SHA-256 must spend 0 LLM tokens");

    // Step C: Content changes, but currently in Beijing DND (02:00) -> check is paused silently!
    currentNoticeBody = "<h1>CVPR 2027 Call for Papers</h1><p>UPDATE: Submission deadline extended to November 21, 2026 (AoE)!</p>";
    const dndCheck = await runChronosHeartbeatTick(new Date("2026-12-22T02:00:00+08:00"), {
      awaitWebWatches: true,
      webWatchSummarizeFn: async () => { diffCalls += 1; return { meaningful: true, summary: "截稿日期延期至 11 月 21 日" }; },
    });
    void dndCheck;
    assert.equal(diffCalls, 0, "Web watch must remain silent during DND");
    assert.equal(
      zeusDb.prepare("SELECT COUNT(*) AS c FROM outbox WHERE idempotency_key LIKE 'web-watch:%'").get().c,
      0
    );

    // Step D: Post-DND (10:00 Beijing) -> detects hash change, summarizes diff once, pushes Feishu alert via outbox!
    await runChronosHeartbeatTick(new Date("2026-12-22T10:00:00+08:00"), {
      awaitWebWatches: true,
      webWatchSummarizeFn: async ({ oldExcerpt, newExcerpt }) => {
        diffCalls += 1;
        assert.match(oldExcerpt, /November 14/);
        assert.match(newExcerpt, /November 21/);
        return { meaningful: true, summary: "CVPR 2027 截稿日期已正式顺延一周至 2026 年 11 月 21 日。" };
      },
    });
    assert.equal(diffCalls, 1);
    const watchOutboxRows = zeusDb.prepare("SELECT payload_json, status FROM outbox WHERE idempotency_key LIKE 'web-watch:%'").all();
    assert.equal(watchOutboxRows.length, 1, "Web watch change must push exactly 1 outbox message");
    assert.equal(watchOutboxRows[0].status, "confirmed");
    assert.match(watchOutboxRows[0].payload_json, /CVPR 2027 截稿通知/);
    assert.match(watchOutboxRows[0].payload_json, /11 月 21 日/);

    // Snapshot exposes webWatches list
    const snap = buildZeusFullSnapshotSync();
    assert.equal(Array.isArray(snap.webWatches), true);
    assert.equal(snap.webWatches.some((w) => w.name === "CVPR 2027 截稿通知"), true);

    // Normalized URL lookup (with #hash appended) pauses & removes cleanly
    const paused = await manageWebWatch({ action: "pause", url: "https://example.org/cvpr-watch#deadline" });
    assert.equal(paused.ok, true);
    assert.equal(paused.enabled, false);
    const resumed = await manageWebWatch({ action: "resume", url: "https://example.org/cvpr-watch#top" });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.enabled, true);
  } finally {
    setWebWatcherFetchForTest(null);
    await new Promise((r) => mockWebSrv.close(r));
  }

  // Outside mock block, OLYMPUS_BUS_ISOLATED_TEST=1 without mock skips real network crawling
  const isoSkip = await checkDueWebWatches({ inDnd: false });
  assert.equal(isoSkip.skipped, "isolated_test_no_mock");
});

await test("5. P0-1 + P1-5.1: lark-cli 1.0.64 flat inbound ![Image], <file/>, and mixed post caption+image + bare filename prefix resolution", async () => {
  const nowSec = String(Math.floor(Date.now() / 1000));
  const received = [];

  // 1. Flat image format: content = "![Image](img_v3_test)"
  await __handleInboundNdjsonForTest(
    JSON.stringify({
      message_id: "om_flat_img_0001",
      sender_id: PERSONAL_USER_OPEN_ID,
      chat_type: "p2p",
      create_time: nowSec,
      message_type: "image",
      content: "![Image](img_v3_test)",
    }),
    async (m) => received.push(m)
  );
  assert.equal(received.length, 1);
  assert.equal(received[0].attachments.length, 1);
  assert.equal(received[0].attachments[0].type, "image");
  assert.equal(fs.existsSync(received[0].attachments[0].path), true);
  assert.ok(readMockLarkCalls().some((c) => c.args.includes("img_v3_test") && c.args.includes("+messages-resources-download")));

  // 2. Flat file format: content = '<file key="file_v3_test" name="paper.pdf"/>'
  await __handleInboundNdjsonForTest(
    JSON.stringify({
      message_id: "om_flat_file_0002",
      sender_id: PERSONAL_USER_OPEN_ID,
      chat_type: "p2p",
      create_time: nowSec,
      message_type: "file",
      content: '<file key="file_v3_test" name="paper.pdf"/>',
    }),
    async (m) => {
      received.push(m);
      // Persist into messages table (via processCommanderInput) so read_attached_document can resolve bare "paper.pdf"
      await processCommanderInput(m);
    }
  );
  assert.equal(received.length, 2);
  assert.equal(received[1].attachments.length, 1);
  assert.equal(received[1].attachments[0].type, "file");
  assert.match(received[1].attachments[0].filename, /_paper\.pdf$/);

  // Calling read_attached_document with bare "paper.pdf" MUST resolve the prefixed file `ile_0002_paper.pdf`!
  const bareRead = await executeZeusToolWithReceipt({
    taskId: "T-BARE-FILENAME",
    source: "feishu",
    toolName: "read_attached_document",
    argsObj: { filename: "paper.pdf", pageStart: 2, pageEnd: 2 },
  });
  assert.equal(bareRead.ok, true, `Bare filename lookup failed: ${bareRead.error || ""}`);
  assert.match(bareRead.text, /0\.42px/);

  // 3. Flat post mixed caption + embedded ![Image](img_v3_post_mix) MUST download image AND preserve user's caption!
  await __handleInboundNdjsonForTest(
    JSON.stringify({
      message_id: "om_flat_post_0003",
      sender_id: PERSONAL_USER_OPEN_ID,
      chat_type: "p2p",
      create_time: nowSec,
      message_type: "post",
      content: "请帮我推导图里的对极约束公式\n![Image](img_v3_post_mix)",
    }),
    async (m) => received.push(m)
  );
  assert.equal(received.length, 3);
  assert.equal(received[2].text, "请帮我推导图里的对极约束公式", "Must preserve exact user caption instead of placeholder");
  assert.equal(received[2].attachments.length, 1);
  assert.equal(received[2].attachments[0].type, "image");
  assert.ok(readMockLarkCalls().some((c) => c.args.includes("img_v3_post_mix")));
});

await test("6. P0-2: Node 26 https.Agent createConnection invokes proxy TLS socket and cleans up without leak", async () => {
  let createConnCalled = 0;
  let mockProxySocket = null;

  const res = await rawFetchSingleHop("https://arxiv.invalid/abs/2612.99999", {
    timeoutMs: 5000,
    forceProxyForTest: true,
    connectProxyFn: async () => {
      createConnCalled += 1;
      let replied = false;
      mockProxySocket = new Duplex({
        read() {},
        write(_chunk, _enc, cb) {
          if (!replied) {
            replied = true;
            const body = "<html><head><title>Node26ProxyVerified</title></head><body>proxied ok</body></html>";
            const rawHttp = `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`;
            setImmediate(() => {
              this.push(Buffer.from(rawHttp, "utf8"));
              this.push(null);
            });
          }
          cb();
        },
      });
      // Stub socket methods expected by Node http._http_client
      mockProxySocket.setTimeout = () => mockProxySocket;
      mockProxySocket.setNoDelay = () => mockProxySocket;
      mockProxySocket.setKeepAlive = () => mockProxySocket;
      return mockProxySocket;
    },
  });

  assert.equal(createConnCalled, 1, "Node 26 https.request MUST route via customAgent.createConnection");
  assert.equal(res.statusCode, 200);
  assert.match(res.html, /Node26ProxyVerified/);
  assert.equal(mockProxySocket.destroyed, true, "Proxy TLS socket must be destroyed after completion");
});

await test("7. P0-3 & P0-4 & P1-5.2: 18k tool output, truncated JSON args self-heal, Python pre-truncation + 64-col XLSX clamp, 8MB LA body", async () => {
  // 1. 18,000-char allowance for long-reading tools vs 3,600-char cap for regular tools
  const longDocOut = { ok: true, text: "知".repeat(16000) };
  const serializedLong = serializeToolOutputForLlm("read_attached_document", longDocOut);
  assert.equal(serializedLong.length > 15000, true, "read_attached_document output must not be chopped at 3200 chars");
  const serializedShort = serializeToolOutputForLlm("inspect_mac_and_pantheon", longDocOut);
  assert.equal(serializedShort.length, 3600, "Regular tools must stay bounded at 3600 chars");

  // 2. Truncated JSON tool arguments must return explicit error (never silently become {})
  const badArgs = parseSovereignToolCallArgs('{"format":"pdf","title":"test","markdownContent":"unterminated...');
  assert.equal(badArgs.ok, false);
  assert.match(badArgs.error, /JSON 不完整\/被截断/);

  // 3. Python in-process pre-truncation (<1MB stdout) + XLSX >64 outlier column clamp
  const wideXlsx = path.join(ZEUS_FILES_DIR, "wide_outlier.xlsx");
  execFileSync("/usr/bin/python3", [
    "-c",
    `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w") as zf:
    zf.writestr("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>')
    zf.writestr("xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>首列</t></is></c><c r="CZ1" t="inlineStr"><is><t>远端离群列</t></is></c></row></sheetData></worksheet>')
`,
    wideXlsx,
  ]);
  const wideParsed = await extractDocumentText(wideXlsx, { maxChars: 1200 });
  assert.equal(wideParsed.ok, true);
  assert.match(wideParsed.text, /首列/);
  assert.match(wideParsed.text, /列已折叠/, "Outlier columns beyond 64 must be clamped cleanly");

  // 4. LA /api/outpost/ai-generate accepts >4MB (up to 8MB) 3-image payload
  let receivedImgs = 0;
  const ctrl = createOutpost({
    token: "tok-8mb",
    ready: true,
    bridge: { online: false, running: false, start() {}, async stop() {} },
    queue: { size: () => 0, drain: () => [], ack: () => 0 },
    onAiGenerate: async (b) => {
      receivedImgs = (b.inlineImages || []).length;
      return { ok: true, model: b.model, text: "3 images analyzed" };
    },
  });
  const srv = http.createServer(ctrl.handle);
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const imgChunk = "A".repeat(1_800_000); // 3 * 1.8 MB = 5.4 MB (> old 4 MB limit, < 8 MB limit)
    const resp = await fetch(`http://127.0.0.1:${srv.address().port}/api/outpost/ai-generate`, {
      method: "POST",
      headers: { Authorization: "Bearer tok-8mb", "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "gemini-4-neon",
        prompt: "compare 3 plots",
        inlineImages: [
          { mimeType: "image/jpeg", base64: imgChunk },
          { mimeType: "image/jpeg", base64: imgChunk },
          { mimeType: "image/jpeg", base64: imgChunk },
        ],
      }),
    });
    assert.equal(resp.status, 200, "5.4 MB 3-image payload must pass 8 MB body limit");
    assert.equal(receivedImgs, 3);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log(`SUMMARY: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
