/**
 * I · ZEUS · Wave 3 Isolated Verification Suite (`wave3_ecosystem.test.mjs`)
 * Verifies under `TZ=America/Los_Angeles` and `--max-old-space-size=48`:
 *  1. Recurring Reminders & Todo Closed-Loop (`src/zeus/reminders.mjs`):
 *     - Beijing (`Asia/Shanghai`) natural-language parsing (`daily`, `weekdays`, `weekly:1,3,5`, `every_hours:2`, `once`)
 *     - 3-day power-off anti-backlog progression (fires once, advances `due_at` strictly `> now`, 0 backlog storm)
 *     - `once` -> `done` vs recurring -> `active`, snooze, pause/resume, complete, delete, DND silence, 0-Token commands & HTTP route
 *  2. Feishu Native Workspace Bridge (`src/zeus/feishu-workspace.mjs`):
 *     - Strict `assertPersonalWorkspaceArgs` (`--profile olympus-personal`, blocks `im`, `--chat-id`, extra `--profile`, lab IDs)
 *     - `buildCleanLarkEnv` strips `LARK*`/`FEISHU*` and enforces `LARK_CLI_NO_PROXY=1`
 *     - `feishu_docs` (search / fetch <=16000 truncation / create), `feishu_base` (list_tables / list_records / add_record),
 *       `feishu_task` (list / create / complete), and `feishu_calendar` (`99991672` -> `needsAuth: true` friendly hint)
 *  3. Quick Model Switch, Capability Guard, 60s Cooldown Failover & Non-Vision Image Fallback (`src/zeus/llm-router.mjs` + `engine.mjs`):
 *     - `换模型` menu & `换模型 neon` persistence, blocking `deepseek-chat` on `127.0.0.1:2048` (`INCOMPATIBLE_PROVIDER_MODEL`),
 *       `429` 60s cooldown + single-hop backup failover, and automatic LA vision pre-analysis fallback for non-vision models
 *  4. Zero-Dependency Dual-Transport MCP Bridge (`src/zeus/mcp-bridge.mjs`):
 *     - Streamable HTTP JSON & SSE `data:` parsing, `Mcp-Session-Id`, SSRF block, `429 Retry-After` no-retry, `512 KB` cap,
 *       `[untrusted-mcp:<id>]` tag, `<=14000` char output cap, default-deny `allowedTools`
 *     - Real Node child-process Stdio MCP lazy spawn, handshake, read call, Aegis L3 Warrant on write tool (`mcp_write`),
 *       and 0-zombie cleanup on idle timeout & `shutdownMcpClients()`
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wave3-test-"));
const dataDir = path.join(tmpRoot, "zeus-data");
fs.mkdirSync(dataDir, { recursive: true });

const mockBinDir = path.join(tmpRoot, "bin");
fs.mkdirSync(mockBinDir, { recursive: true });
const mockLogPath = path.join(tmpRoot, "lark-calls.ndjson");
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
fs.appendFileSync(${JSON.stringify(mockLogPath)}, JSON.stringify({ args }) + "\\n");
console.log(JSON.stringify({ code: 0, msg: "success", data: { message_id: "om_mock_" + Date.now() } }));
`,
  { mode: 0o755 }
);

process.env.OLYMPUS_BUS_ISOLATED_TEST = "1";
process.env.ZEUS_HERALD_DRY_RUN = "1";
process.env.ZEUS_DATA_DIR = dataDir;
process.env.ZEUS_LARK_BIN = mockLarkPath;
const mockLarkCfgPath = path.join(tmpRoot, "lark-config.json");
fs.writeFileSync(
  mockLarkCfgPath,
  JSON.stringify({ apps: [{ name: "olympus-personal", appId: "cli_mock_demo_app", users: [{ userOpenId: "ou_mock_demo_owner" }] }] })
);
process.env.ZEUS_LARK_CONFIG_PATH = mockLarkCfgPath;
process.env.TZ = "America/Los_Angeles";

const { encryptSecret, setZeusKv, ZEUS_FILES_DIR, zeusDb } = await import("../../src/zeus/store.mjs");
const { setFeishuLeaseGateForTest } = await import("../../src/zeus/feishu-bridge.mjs");
const {
  addReminder,
  computeNextOccurrenceIso,
  listReminders,
  parseNaturalChineseReminder,
  processDueReminders,
} = await import("../../src/zeus/reminders.mjs");
const {
  assertPersonalWorkspaceArgs,
  buildCleanLarkEnv,
  executeFeishuBase,
  executeFeishuCalendar,
  executeFeishuDocs,
  executeFeishuTask,
  setWorkspaceCliRunnerForTest,
} = await import("../../src/zeus/feishu-workspace.mjs");
const {
  callZeusChatCompletion,
  clearModelCooldownsForTest,
  getModelCooldownSnapshot,
  inferModelCapabilities,
  switchSovereignModelQuick,
} = await import("../../src/zeus/llm-router.mjs");
const {
  getActiveStdioPids,
  getMcpServersSnapshot,
  invokeMcpTool,
  parseStreamableHttpJsonRpc,
  setMcpHttpTransportForTest,
  setMcpStdioIdleMsForTest,
  shutdownMcpClients,
  testMcpServer,
  toggleMcpServer,
  upsertMcpServer,
} = await import("../../src/zeus/mcp-bridge.mjs");
const { executeZeusToolWithReceipt, getActiveZeusOpenAiTools } = await import("../../src/zeus/tools.mjs");
const {
  buildZeusFullSnapshotSync,
  processCommanderInput,
  runChronosHeartbeatTick,
  serializeToolOutputForLlm,
  setZeusOutpostPartnerForTest,
  shutdownZeusEngine,
} = await import("../../src/zeus/engine.mjs");
const { handleDeityRequest } = await import("../../src/deities/zeus.mjs");

setFeishuLeaseGateForTest(() => true);

function makeJsonReq(method, urlPath, bodyObj = null) {
  const raw = bodyObj !== null ? JSON.stringify(bodyObj) : "";
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.method = method;
  req.headers = { host: "127.0.0.1:17880", "content-type": "application/json" };
  return { req, urlObj: new URL(`http://127.0.0.1:17880${urlPath}`) };
}

let passed = 0;
async function runCase(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS [${passed}] ${name}`);
}

console.log("\n=== I · ZEUS · Wave 3 Ecosystem Verification (100% Isolated · TZ=America/Los_Angeles) ===");

try {
  // -------------------------------------------------------------------------
  // 1. Recurring Reminders Closed-Loop (Beijing Time under LA System TZ)
  // -------------------------------------------------------------------------
  await runCase("1. Natural-language Beijing parser & 3-day power-off anti-backlog single-fire progression", async () => {
    zeusDb.prepare("DELETE FROM reminders").run();
    zeusDb.prepare("DELETE FROM outbox").run();

    // Anchor: 2026-12-10 10:00 Beijing == 2026-12-10T02:00:00.000Z (Wednesday in LA evening Dec 9!)
    const refNow = new Date("2026-12-10T02:00:00.000Z");

    const rDaily = parseNaturalChineseReminder("每天 23:00 复盘实验数据", refNow);
    assert.equal(rDaily.recurrence, "daily");
    assert.equal(rDaily.dueAt, "2026-12-10T15:00:00.000Z", "Beijing 23:00 == UTC 15:00");
    assert.equal(rDaily.cleanText, "复盘实验数据");

    // 2026-12-12 12:00 Beijing is Saturday -> next weekday 09:00 must jump to Monday 2026-12-14 09:00 Beijing!
    const satNow = new Date("2026-12-12T04:00:00.000Z");
    const rWeekdays = parseNaturalChineseReminder("工作日 09:00 打卡签到", satNow);
    assert.equal(rWeekdays.recurrence, "weekdays");
    assert.equal(rWeekdays.dueAt, "2026-12-14T01:00:00.000Z", "Saturday -> Monday 09:00 Beijing");

    // 2026-12-10 is Thursday (ISO weekday 4); "每周一三五 10:00 跑步" at 10:00 -> next is Friday 2026-12-11 10:00 Beijing!
    const rWeekly = parseNaturalChineseReminder("每周一三五 10:00 跑步", refNow);
    assert.equal(rWeekly.recurrence, "weekly:1,3,5");
    assert.equal(rWeekly.dueAt, "2026-12-11T02:00:00.000Z", "Thursday -> Friday 10:00 Beijing");

    const rHours = parseNaturalChineseReminder("每 2 小时喝水活动颈椎", refNow);
    assert.equal(rHours.recurrence, "every_hours:2");
    assert.equal(rHours.dueAt, "2026-12-10T04:00:00.000Z");

    // Insert daily 23:00 reminder due on Dec 10, plus a one-shot reminder due on Dec 10
    const addedDaily = addReminder({ rawInput: "每天 23:00 复盘实验数据", now: refNow, source: "feishu" });
    assert.equal(addedDaily.ok, true);
    const dailyId = addedDaily.reminder.id;

    const addedOnce = addReminder({ rawInput: "20分钟后看实验日志", now: refNow, source: "mac" });
    assert.equal(addedOnce.ok, true);
    const onceId = addedOnce.reminder.id;

    // Simulate Beijing DND (Beijing 02:00 == UTC 18:00): must NOT fire during DND!
    setZeusKv("chronos_config", {
      dndStart: "01:00",
      dndEnd: "08:30",
      chords: { dueReminders: true, weatherAlert: false, dawnBriefing: false },
    });
    await runChronosHeartbeatTick(new Date("2026-12-10T18:00:00.000Z"));
    assert.equal(zeusDb.prepare("SELECT COUNT(*) AS c FROM outbox").get().c, 0, "Zero reminder push during Beijing DND");

    // Simulate Mac powered off for 3 full days, waking at 2026-12-13 23:05 Beijing (2026-12-13T15:05:00.000Z)
    const wake3DaysLater = new Date("2026-12-13T15:05:00.000Z");
    await runChronosHeartbeatTick(wake3DaysLater);

    const dailyAfter = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(dailyId);
    assert.equal(dailyAfter.fire_count, 1, "Must fire ONLY 1 time after 3-day sleep, zero backlog storm");
    assert.equal(dailyAfter.status, "active", "Recurring reminder stays active");
    assert.equal(dailyAfter.fired, 0);
    assert.equal(
      dailyAfter.due_at,
      "2026-12-14T15:00:00.000Z",
      "Next due_at strictly > wake time (Beijing 2026-12-14 23:00)"
    );

    const onceAfter = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(onceId);
    assert.equal(onceAfter.status, "done", "One-shot reminder transitions to done");
    assert.equal(onceAfter.fired, 1);

    const outboxCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM outbox").get().c;
    assert.equal(outboxCount, 2, "Exactly 1 outbox row for daily + 1 for once");
  });

  await runCase("2. Reminder 0-Token shortcuts (list / snooze / pause / resume / complete / delete) & HTTP route", async () => {
    const listReply = await processCommanderInput({ source: "feishu", text: "提醒列表" });
    assert.equal(listReply.ok, true);
    assert.match(listReply.reply, /每日 · 23:00/);

    const activeList = listReminders({ includeDone: false });
    assert.equal(activeList.length, 1);
    const targetId = activeList[0].id;

    // Snooze without ID automatically matches the recently fired reminder
    const snoozeReply = await processCommanderInput({ source: "feishu", text: "推迟 30分钟" });
    assert.equal(snoozeReply.ok, true);
    const afterSnooze = zeusDb.prepare("SELECT snooze_until, status FROM reminders WHERE id = ?").get(targetId);
    assert.ok(afterSnooze.snooze_until, "snooze_until populated");

    // Pause & resume via 0-Token shortcuts
    const pauseReply = await processCommanderInput({ source: "mac", text: `暂停提醒 #${targetId}` });
    assert.equal(pauseReply.ok, true);
    assert.equal(zeusDb.prepare("SELECT status FROM reminders WHERE id = ?").get(targetId).status, "paused");

    // Force due_at into the past before resuming to verify future roll-forward on resume
    zeusDb.prepare("UPDATE reminders SET due_at = '2026-01-01T15:00:00.000Z' WHERE id = ?").run(targetId);
    const resumeReply = await processCommanderInput({ source: "mac", text: `恢复提醒 #${targetId}` });
    assert.equal(resumeReply.ok, true);
    const resumedRow = zeusDb.prepare("SELECT status, due_at FROM reminders WHERE id = ?").get(targetId);
    assert.equal(resumedRow.status, "active");
    assert.ok(Date.parse(resumedRow.due_at) > Date.now(), "Resuming expired recurring reminder advances due_at > now");

    // HTTP /api/zeus/reminders/control complete + Stage 1 delete
    const { req, urlObj } = makeJsonReq("POST", "/api/zeus/reminders/control", {
      id: targetId,
      action: "complete",
    });
    const httpRes = await handleDeityRequest(req, urlObj);
    assert.equal(httpRes.ok, true);
    assert.equal(zeusDb.prepare("SELECT status FROM reminders WHERE id = ?").get(targetId).status, "done");

    const delReply = await processCommanderInput({ source: "mac", text: `删除提醒 #${targetId}` });
    assert.equal(delReply.ok, true);
    assert.equal(zeusDb.prepare("SELECT COUNT(*) AS c FROM reminders WHERE id = ?").get(targetId).c, 0);

    // Every-hours anti-backlog check
    const nextHr = computeNextOccurrenceIso(
      "every_hours:2",
      "2026-12-01T00:00:00.000Z",
      new Date("2026-12-03T05:30:00.000Z")
    );
    assert.equal(nextHr, "2026-12-03T06:00:00.000Z");
  });

  // -------------------------------------------------------------------------
  // 2. Feishu Native Workspace Bridge (100% Mock lark-cli & Security Gates)
  // -------------------------------------------------------------------------
  await runCase("3. Feishu workspace strict argument/env guards, 16k doc truncation & 99991672 calendar auth hint", async () => {
    // Env stripping test
    const cleanEnv = buildCleanLarkEnv({
      PATH: "/usr/bin:/bin",
      HOME: "/tmp",
      LARK_APP_SECRET: "leaked_secret",
      FEISHU_WEBHOOK: "https://evil.example",
    });
    assert.equal(cleanEnv.LARK_APP_SECRET, undefined);
    assert.equal(cleanEnv.FEISHU_WEBHOOK, undefined);
    assert.equal(cleanEnv.LARK_CLI_NO_PROXY, "1");

    // Argument whitelist / blacklist guards
    assert.throws(
      () => assertPersonalWorkspaceArgs(["--profile", "other-lab", "docs", "+search"]),
      /SECURITY_HALT/,
      "Must reject any profile other than olympus-personal"
    );
    assert.throws(
      () => assertPersonalWorkspaceArgs(["--profile", "olympus-personal", "im", "+messages-send"]),
      /SECURITY_HALT/,
      "Must reject im send subcommand"
    );
    assert.throws(
      () => assertPersonalWorkspaceArgs(["--profile", "olympus-personal", "docs", "+search", "--chat-id", "oc_123"]),
      /SECURITY_HALT/,
      "Must reject --chat-id"
    );
    assert.throws(
      () => assertPersonalWorkspaceArgs(["--profile", "olympus-personal", "docs", "+search", "--profile", "evil"]),
      /SECURITY_HALT/,
      "Must reject extra --profile"
    );
    assert.throws(
      () => assertPersonalWorkspaceArgs(["--profile", "olympus-personal", "calendar", "+create", "--attendee-ids", "ou_other"]),
      /SECURITY_HALT/,
      "Must reject external attendees"
    );
    assert.throws(
      () => assertPersonalWorkspaceArgs(["--profile", "olympus-personal", "docs", "+search", "--query", "cli_forbidden_org_bot"]),
      /SECURITY_HALT/,
      "Must reject external lab identifier"
    );

    // Fail-closed when no mock runner injected under OLYMPUS_BUS_ISOLATED_TEST=1
    setWorkspaceCliRunnerForTest(null);
    const failClosed = await executeFeishuTask({ action: "list" });
    assert.equal(failClosed.ok, false);
    assert.equal(failClosed.code, "ISOLATED_TEST_CLI_BLOCKED");

    // Inject mock CLI runner verifying exact flags
    const capturedCalls = [];
    setWorkspaceCliRunnerForTest(async ({ args, env }) => {
      capturedCalls.push({ args, noProxy: env.LARK_CLI_NO_PROXY });
      if (args[2] === "docs" && args[3] === "+fetch") {
        return {
          code: 0,
          data: {
            title: "3DGS 实验笔记",
            document_id: "doxcnMock123",
            markdown: "A".repeat(19500),
          },
        };
      }
      if (args[2] === "docs" && args[3] === "+create") {
        return {
          code: 0,
          data: { document_id: "doxcnNew888", url: "https://feishu.cn/docx/doxcnNew888" },
        };
      }
      if (args[2] === "calendar") {
        return {
          code: 99991672,
          msg: "Access denied. One of the following scopes is required: [calendar:calendar:readonly] (code: 99991672)",
        };
      }
      return { code: 0, data: { items: [{ id: "item_1" }] } };
    });

    const docFetch = await executeFeishuDocs({ action: "fetch", doc: "doxcnMock123" });
    assert.equal(docFetch.ok, true);
    assert.equal(docFetch.truncated, true);
    assert.ok(docFetch.content.length <= 16100 && docFetch.content.includes("已截断"), "Truncated cleanly at 16,000 chars");

    const docCreate = await executeFeishuDocs({ action: "create", title: "周报草稿", markdownContent: "## 本周进展" });
    assert.equal(docCreate.ok, true);
    assert.equal(docCreate.url, "https://feishu.cn/docx/doxcnNew888");

    const baseRecs = await executeFeishuBase({
      action: "list_records",
      baseToken: "https://feishu.cn/base/bascnToken99?table=tblMain01",
      limit: 99,
    });
    assert.equal(baseRecs.ok, true);
    const baseCall = capturedCalls.find((c) => c.args[2] === "base" && c.args[3] === "+record-list");
    assert.ok(baseCall);
    assert.ok(baseCall.args.includes("50"), "Base record limit capped at <= 50");

    const baseAdd = await executeFeishuBase({
      action: "add_record",
      baseToken: "bascnToken99",
      tableId: "tblMain01",
      fields: { 实验名称: "Mip-Splatting", PSNR: 29.4 },
    });
    assert.equal(baseAdd.ok, true);

    const taskList = await executeFeishuTask({ action: "list", completed: false, limit: 10 });
    assert.equal(taskList.ok, true);
    const taskCall = capturedCalls.find((c) => c.args[2] === "task" && c.args[3] === "+get-my-tasks");
    assert.ok(taskCall.args.includes("--page-limit") && taskCall.args.includes("--complete=false"));

    // Missing calendar scope -> structured needsAuth friendly guidance (directly via detectScopeAuthFailure!)
    const calRes = await executeZeusToolWithReceipt({
      taskId: "T-caltest",
      source: "mac",
      toolName: "feishu_calendar",
      argsObj: { action: "agenda" },
    });
    assert.equal(calRes.ok, false);
    assert.equal(calRes.needsAuth, true);
    assert.match(calRes.hint, /lark-cli --profile olympus-personal auth login --scope "calendar:calendar:readonly"/);

    // Also test real CLI runner path against our mockLarkPath returning 99991672 JSON (domain-only -> --domain calendar)!
    const calMockBin = path.join(mockBinDir, "lark-cli-cal99991672");
    fs.writeFileSync(
      calMockBin,
      `#!/usr/bin/env node\nconsole.log(JSON.stringify({ code: 99991672, msg: "missing calendar scope" }));\nprocess.exit(1);\n`,
      { mode: 0o755 }
    );
    const prevIsolated = process.env.OLYMPUS_BUS_ISOLATED_TEST;
    const prevBin = process.env.ZEUS_LARK_BIN;
    setWorkspaceCliRunnerForTest(null);
    process.env.OLYMPUS_BUS_ISOLATED_TEST = "0";
    process.env.ZEUS_LARK_BIN = calMockBin;
    try {
      const realParseCal = await executeFeishuCalendar({ action: "agenda" });
      assert.equal(realParseCal.ok, false);
      assert.equal(realParseCal.needsAuth, true);
      assert.match(realParseCal.hint, /auth login --domain calendar/);
    } finally {
      process.env.OLYMPUS_BUS_ISOLATED_TEST = prevIsolated;
      process.env.ZEUS_LARK_BIN = prevBin;
    }
  });

  // -------------------------------------------------------------------------
  // 3. Quick Model Switch, Capability Guard, 60s Cooldown & Non-Vision Fallback
  // -------------------------------------------------------------------------
  await runCase("4. Quick model switch, incompatible gateway protection, 429 60s cooldown failover & LA vision fallback", async () => {
    clearModelCooldownsForTest();

    // Configure sovereign slot pointing to local :2048 Gemini gateway
    zeusDb.prepare(`
      UPDATE llm_slots
      SET base_url = 'http://127.0.0.1:2048/v1',
          model_id = 'gemini-4-carbon',
          api_key_enc = ?,
          backup_base_url = '',
          backup_model_id = 'gemini-4-hydrogen',
          backup_api_key_enc = ''
      WHERE slot_id = 'sovereign'
    `).run(encryptSecret("sk-test-local-key"));

    const menuOut = await processCommanderInput({ source: "feishu", text: "换模型" });
    assert.equal(menuOut.ok, true);
    assert.match(menuOut.reply, /gemini-4-carbon/);

    const swNeon = await processCommanderInput({ source: "feishu", text: "换模型 neon" });
    assert.equal(swNeon.ok, true);
    assert.equal(
      zeusDb.prepare("SELECT model_id FROM llm_slots WHERE slot_id = 'sovereign'").get().model_id,
      "gemini-4-neon"
    );

    // Block writing deepseek-chat onto 127.0.0.1:2048 Gemini gateway
    const blockedDs = await switchSovereignModelQuick("deepseek");
    assert.equal(blockedDs.ok, false);
    assert.equal(blockedDs.code, "INCOMPATIBLE_PROVIDER_MODEL");
    assert.equal(
      zeusDb.prepare("SELECT model_id FROM llm_slots WHERE slot_id = 'sovereign'").get().model_id,
      "gemini-4-neon",
      "Slot must NOT be corrupted by incompatible model ID"
    );

    // Block image-only generator model
    const blockedImg = await switchSovereignModelQuick("gemini-3.1-flash-image-preview");
    assert.equal(blockedImg.ok, false);
    assert.equal(blockedImg.code, "IMAGE_ONLY_MODEL");

    assert.equal(inferModelCapabilities("gemini-4-carbon").vision, true);
    assert.equal(inferModelCapabilities("deepseek-chat").vision, false);

    // Start local mock OpenAI server to test 429 -> 60s cooldown + backup failover + non-vision image fallback
    const serverHits = [];
    const mockLlmServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        const parsed = body ? JSON.parse(body) : {};
        serverHits.push({ model: parsed.model, messages: parsed.messages });
        if (parsed.model === "gemini-4-neon") {
          res.writeHead(429, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Rate limit exceeded on neon" } }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id: "chatcmpl-mock",
            choices: [
              {
                message: {
                  role: "assistant",
                  content: `由 ${parsed.model} 回复：${
                    JSON.stringify(parsed.messages || []).includes("视觉协处理器先行识别结果")
                      ? "已读取视觉识别摘要"
                      : "常规响应"
                  }`,
                },
              },
            ],
            usage: { prompt_tokens: 40, completion_tokens: 16 },
          })
        );
      });
    });
    await new Promise((r) => mockLlmServer.listen(0, "127.0.0.1", r));
    const llmPort = mockLlmServer.address().port;

    try {
      zeusDb.prepare(`
        UPDATE llm_slots
        SET base_url = ?,
            model_id = 'gemini-4-neon',
            api_key_enc = ?,
            backup_base_url = ?,
            backup_model_id = 'gemini-4-hydrogen',
            backup_api_key_enc = ''
        WHERE slot_id = 'sovereign'
      `).run(`http://127.0.0.1:${llmPort}/v1`, encryptSecret("sk-mock"), `http://127.0.0.1:${llmPort}/v1`);

      const firstCall = await callZeusChatCompletion({
        tier: "sovereign",
        messages: [{ role: "user", content: "测试 429 自动降级" }],
      });
      assert.equal(firstCall.failoverUsed, true);
      assert.equal(firstCall.modelUsed, "gemini-4-hydrogen");
      assert.equal(serverHits.length, 2, "1st hit neon (429) -> 2nd hit hydrogen (200)");
      assert.equal(getModelCooldownSnapshot().length, 1, "neon placed in 60s cooldown");

      // Second call within 60s must skip cooled-down neon directly!
      await callZeusChatCompletion({
        tier: "sovereign",
        messages: [{ role: "user", content: "冷却期内二次请求" }],
      });
      assert.equal(serverHits.length, 3, "Skipped neon during 60s cooldown, went straight to hydrogen");
      assert.equal(serverHits[2].model, "gemini-4-hydrogen");

      // Test non-vision model (`deepseek-chat`) receiving an image attachment -> auto LA vision pre-analysis!
      clearModelCooldownsForTest();
      zeusDb.prepare(`
        UPDATE llm_slots
        SET model_id = 'deepseek-chat', backup_model_id = ''
        WHERE slot_id = 'sovereign'
      `).run();

      // Create a tiny valid 1x1 PNG in ZEUS_FILES_DIR
      const tinyPngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
      const sampleImgPath = path.join(ZEUS_FILES_DIR, "err-shot.png");
      fs.writeFileSync(sampleImgPath, Buffer.from(tinyPngBase64, "base64"));

      let visionCalled = 0;
      setZeusOutpostPartnerForTest({
        getLiveState: () => ({ paired: true, leaseValid: true, stateCode: "standby", aiStudioReady: true }),
        runAiGenerate: async ({ inlineImages }) => {
          assert.ok(Array.isArray(inlineImages) && inlineImages.length === 1);
          visionCalled += 1;
          return {
            ok: true,
            model: "gemini-4-neon",
            text: "截图中显示 CUDA out of memory，显存峰值超出 24GB。",
          };
        },
      });

      const chatWithImg = await processCommanderInput({
        source: "feishu",
        text: "请结合这张报错截图告诉我怎么调 batch size",
        attachments: [{ type: "image", filename: "err-shot.png", path: sampleImgPath }],
      });
      assert.equal(chatWithImg.ok, true);
      assert.equal(visionCalled, 1, "LA vision pre-analyzer invoked automatically for non-vision sovereign model");
      assert.match(chatWithImg.reply, /已读取视觉识别摘要/);
      assert.ok(
        chatWithImg.toolTrace.some((t) => t.tool === "MediaVision.laFallback"),
        "Recorded MediaVision.laFallback in toolTrace"
      );
    } finally {
      setZeusOutpostPartnerForTest(null);
      await new Promise((r) => mockLlmServer.close(r));
    }
  });

  // -------------------------------------------------------------------------
  // 4. Dual-Transport Native MCP Bridge (HTTP + Stdio) & Security Guardrails
  // -------------------------------------------------------------------------
  await runCase("5. Streamable HTTP MCP: JSON & SSE parsing, SSRF block, 429 Retry-After, 512KB cap, [untrusted-mcp] & whitelist", async () => {
    // 0-Token MCP status command & active OpenAI tools exposure
    const mcpCmd = await processCommanderInput({ source: "mac", text: "mcp列表" });
    assert.equal(mcpCmd.ok, true);
    assert.match(mcpCmd.reply, /xianbao/);

    const activeOpenAiTools = getActiveZeusOpenAiTools();
    const xianbaoExposed = activeOpenAiTools.filter((t) => t.function.name.startsWith("mcp__xianbao__"));
    assert.equal(xianbaoExposed.length, 8, "Exactly 8 curated read-only xianbao tools exposed");

    // SSE frame parser unit verification
    const sseParsed = parseStreamableHttpJsonRpc(
      "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":7,\"result\":{\"tools\":[{\"name\":\"xianbao_daily_digest\"}]}}\n\n",
      "text/event-stream",
      7
    );
    assert.equal(sseParsed.result.tools[0].name, "xianbao_daily_digest");

    // SSRF guard: internal IP & plain http:// rejected
    assert.throws(
      () =>
        upsertMcpServer({
          id: "badhttp",
          name: "Insecure HTTP",
          transport: "http",
          url: "http://new.xianbao.fun/api/mcp",
          allowedTools: ["ping"],
        }),
      /仅允许公网 https/
    );

    upsertMcpServer({
      id: "ssrftest",
      name: "Private IP SSRF Test",
      transport: "http",
      url: "https://127.0.0.1:8443/mcp",
      enabled: true,
      readOnly: true,
      allowedTools: ["secret_read"],
    });
    const ssrfRes = await invokeMcpTool({ serverId: "ssrftest", toolName: "secret_read" });
    assert.equal(ssrfRes.ok, false);
    assert.match(ssrfRes.error, /127\.0\.0\.1|内网|回环|SSRF|私有/i);
    await toggleMcpServer("ssrftest", false);

    // Default-deny allowedTools check (unlisted tool blocked BEFORE transport)
    let transportCount = 0;
    setMcpHttpTransportForTest(async () => {
      transportCount += 1;
      return { statusCode: 200, headers: { "content-type": "application/json" }, text: "{}" };
    });
    const deniedTool = await invokeMcpTool({
      serverId: "xianbao",
      toolName: "xianbao_unlisted_delete_all",
    });
    assert.equal(deniedTool.ok, false);
    assert.equal(deniedTool.code, "MCP_TOOL_NOT_ALLOWED");
    assert.equal(transportCount, 0, "Blocked before network call");

    // Mock SSE response + Mcp-Session-Id + [untrusted-mcp:xianbao] + 14,000 char cap
    let capturedSessionHeader = "";
    setMcpHttpTransportForTest(async ({ headers, body }) => {
      capturedSessionHeader = headers["Mcp-Session-Id"] || "";
      const rpcReq = JSON.parse(body);
      if (rpcReq.method === "initialize") {
        return {
          statusCode: 200,
          headers: { "content-type": "application/json", "mcp-session-id": "sess-xb-001" },
          text: JSON.stringify({ jsonrpc: "2.0", id: rpcReq.id, result: { protocolVersion: "2025-03-26" } }),
        };
      }
      if (rpcReq.method === "tools/list") {
        return {
          statusCode: 200,
          headers: { "content-type": "text/event-stream" },
          text: `event: message\ndata: ${JSON.stringify({
            jsonrpc: "2.0",
            id: rpcReq.id,
            result: {
              tools: [
                { name: "xianbao_daily_digest", description: "今日精选" },
                { name: "xianbao_search_deals", description: "搜优惠" },
              ],
            },
          })}\n\n`,
        };
      }
      const hugePayload = "好价详情 https://new.xianbao.fun/zuixin/1001.html ".repeat(500);
      return {
        statusCode: 200,
        headers: { "content-type": "text/event-stream" },
        text: `data: ${JSON.stringify({
          jsonrpc: "2.0",
          id: rpcReq.id,
          result: { content: [{ type: "text", text: hugePayload }] },
        })}\n\n`,
      };
    });

    const probeXb = await testMcpServer("xianbao");
    assert.equal(probeXb.ok, true);
    assert.equal(capturedSessionHeader, "sess-xb-001", "Propagated Mcp-Session-Id from initialize to tools/list");

    const digestCall = await executeZeusToolWithReceipt({
      taskId: "T-mcptest",
      source: "mac",
      toolName: "mcp__xianbao__xianbao_daily_digest",
      argsObj: { top_n: 5 },
    });
    assert.equal(digestCall.ok, true);
    assert.match(digestCall.untrustedDataNotice, /\[untrusted-mcp:xianbao\]/);
    assert.equal(digestCall.truncated, true, "Over-14000 char MCP payload truncated");
    assert.ok(String(digestCall.data).length <= 14100);

    // HTTP 429 Retry-After -> report once without blind retry
    let rateHits = 0;
    setMcpHttpTransportForTest(async () => {
      rateHits += 1;
      return {
        statusCode: 429,
        headers: { "retry-after": "45", "content-type": "application/json" },
        text: JSON.stringify({ error: "Too Many Requests" }),
      };
    });
    const rateRes = await invokeMcpTool({
      serverId: "xianbao",
      toolName: "xianbao_hot_rank",
      argsObj: { act: "dayhot" },
    });
    assert.equal(rateRes.ok, false);
    assert.equal(rateRes.code, "MCP_RATE_LIMITED");
    assert.equal(rateRes.retryAfter, "45");
    assert.equal(rateHits, 1, "Must NOT blindly retry on 429");

    // > 512 KB oversized body simulation (real 600 KB payload hits MAX_HTTP_WIRE_BYTES guard)
    setMcpHttpTransportForTest(async () => ({
      statusCode: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.alloc(600 * 1024, 65),
    }));
    const bigRes = await invokeMcpTool({
      serverId: "xianbao",
      toolName: "xianbao_latest_deals",
      argsObj: {},
    });
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.code, "MCP_RESPONSE_TOO_LARGE");

    setMcpHttpTransportForTest(null);
  });

  await runCase("6. Lazy Stdio MCP child process: handshake, read call, Aegis L3 Warrant on write & 0-zombie cleanup", async () => {
    const stdioScriptPath = path.join(tmpRoot, "mock-stdio-mcp.mjs");
    const writeMarkerPath = path.join(tmpRoot, "stdio-write-executed.json");
    fs.writeFileSync(
      stdioScriptPath,
      `import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return; // notification
  if (msg.method === "initialize") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: { protocolVersion: "2025-03-26", serverInfo: { name: "mock-stdio", version: "1.0" } }
    }) + "\\n");
    return;
  }
  if (msg.method === "tools/list") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          { name: "read_lab_meter", description: "读取仪器读数" },
          { name: "write_lab_switch", description: "修改开关状态" },
          { name: "forbidden_unlisted", description: "未授权工具" }
        ]
      }
    }) + "\\n");
    return;
  }
  if (msg.method === "tools/call") {
    const { name, arguments: a } = msg.params || {};
    if (name === "read_lab_meter") {
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: JSON.stringify({ sensor: a?.sensor || "gpu0", tempC: 54.2 }) }] }
      }) + "\\n");
      return;
    }
    if (name === "write_lab_switch") {
      fs.writeFileSync(${JSON.stringify(writeMarkerPath)}, JSON.stringify(a || {}));
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        result: { content: [{ type: "text", text: JSON.stringify({ switched: true, target: a?.target }) }] }
      }) + "\\n");
      return;
    }
  }
});
`
    );

    upsertMcpServer({
      id: "localmeter",
      name: "本地沙盒仪器 MCP",
      transport: "stdio",
      command: process.execPath,
      args: [stdioScriptPath],
      enabled: true,
      readOnly: false,
      allowedTools: ["read_lab_meter", "write_lab_switch"],
      readOnlyTools: ["read_lab_meter"],
      writeTools: ["write_lab_switch"],
    });

    // Lazy start check: 0 stdio PIDs before first call!
    assert.equal(getActiveStdioPids().length, 0, "0 MB idle: stdio process not spawned before first tool use");

    // 1. Read tool spawns process & returns structured data
    const readRes = await executeZeusToolWithReceipt({
      taskId: "T-stdio1",
      source: "mac",
      toolName: "mcp__localmeter__read_lab_meter",
      argsObj: { sensor: "a100-node1" },
    });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.data.tempC, 54.2);

    const activePids = getActiveStdioPids();
    assert.equal(activePids.length, 1, "Stdio child process active after lazy start");
    const spawnedPid = activePids[0].pid;

    // 2. Write tool MUST trigger Aegis L3 Warrant instead of executing silently!
    const writeAttempt = await executeZeusToolWithReceipt({
      taskId: "T-stdio1",
      source: "feishu",
      toolName: "mcp__localmeter__write_lab_switch",
      argsObj: { target: "valve-B" },
    });
    assert.equal(writeAttempt.ok, true);
    assert.equal(writeAttempt.suspendedForWarrant, true);
    assert.match(writeAttempt.warrantId, /^W-/);
    assert.equal(fs.existsSync(writeMarkerPath), false, "Write tool MUST NOT execute before warrant approval");

    // Approve warrant via 0-Token `准 W-xxx` -> executes MCP write tool once!
    const approveRes = await processCommanderInput({
      source: "feishu",
      text: `准 ${writeAttempt.warrantId}`,
    });
    assert.equal(approveRes.ok, true);
    assert.equal(fs.existsSync(writeMarkerPath), true, "Write tool executed after L3 Aegis approval");
    assert.equal(JSON.parse(fs.readFileSync(writeMarkerPath, "utf8")).target, "valve-B");

    // 3. Verify HTTP `/api/zeus/mcp/toggle` and `/api/zeus/mcp/test` + snapshot `mcpServers`
    const snap = buildZeusFullSnapshotSync();
    assert.ok(Array.isArray(snap.mcpServers) && snap.mcpServers.some((s) => s.id === "localmeter"));

    const testReq = makeJsonReq("POST", "/api/zeus/mcp/test", { id: "localmeter" });
    const testRouteRes = await handleDeityRequest(testReq.req, testReq.urlObj);
    assert.equal(testRouteRes.ok, true);
    assert.equal(testRouteRes.allowedToolCount, 2);

    // 4. Verify idle reaper & shutdownMcpClients leave ZERO orphan child processes!
    setMcpStdioIdleMsForTest(160);
    await executeZeusToolWithReceipt({
      taskId: "T-stdio2",
      source: "mac",
      toolName: "mcp__localmeter__read_lab_meter",
      argsObj: { sensor: "idle-check" },
    });
    const pidBeforeIdle = getActiveStdioPids()[0]?.pid || spawnedPid;
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(getActiveStdioPids().length, 0, "Idle reaper terminated stdio session automatically");

    let aliveAfterReap = true;
    try {
      process.kill(pidBeforeIdle, 0);
    } catch {
      aliveAfterReap = false;
    }
    assert.equal(aliveAfterReap, false, "Reaped stdio child PID is completely gone (0 zombies)");

    // Spawn once more and verify explicit shutdownMcpClients() kills immediately
    setMcpStdioIdleMsForTest(300_000);
    await executeZeusToolWithReceipt({
      taskId: "T-stdio3",
      source: "mac",
      toolName: "mcp__localmeter__read_lab_meter",
      argsObj: { sensor: "shutdown-check" },
    });
    const pidBeforeShutdown = getActiveStdioPids()[0]?.pid;
    assert.ok(pidBeforeShutdown > 0);
    await shutdownMcpClients();
    assert.equal(getActiveStdioPids().length, 0);
    let aliveAfterShutdown = true;
    try {
      process.kill(pidBeforeShutdown, 0);
    } catch {
      aliveAfterShutdown = false;
    }
    assert.equal(aliveAfterShutdown, false, "shutdownMcpClients cleanly terminated stdio child process");
  });

  // -------------------------------------------------------------------------
  // 5. Wave 3 Deep-Audit 5-Item Regression Patch Verification
  // -------------------------------------------------------------------------
  await runCase("7. Deep-Audit 5 fixes: leading-digit clock parse, oc_ word boundary & dotted scope, ENOENT stdio, nested fetch/@-guard/long-output, Beijing UI time", async () => {
    // [Fix 1] Leading digits (`3DGS`, `4090`, `3 号楼`) must NOT hijack `extractWallClockHm`
    const refNow = new Date("2026-12-10T02:00:00.000Z"); // Beijing 2026-12-10 10:00
    const p1 = parseNaturalChineseReminder("每天复盘 3DGS 23:00", refNow);
    assert.equal(p1.recurrence, "daily");
    assert.equal(p1.dueAt, "2026-12-10T15:00:00.000Z", "每天复盘 3DGS 23:00 -> Beijing 23:00");

    const p2 = parseNaturalChineseReminder("明天 3DGS 组会 14:30", refNow);
    assert.equal(p2.recurrence, "once");
    assert.equal(p2.dueAt, "2026-12-11T06:30:00.000Z", "明天 3DGS 组会 14:30 -> next day Beijing 14:30");

    const p3 = parseNaturalChineseReminder("给 4090 跑实验 今晚 21:30 检查", refNow);
    assert.equal(p3.recurrence, "once");
    assert.equal(p3.dueAt, "2026-12-10T13:30:00.000Z", "给 4090 跑实验 今晚 21:30 检查 -> Beijing 21:30");

    // [Fix 2] `oc_` word-boundary allows `doc_id`, `doc_token`, `roc_auc`, `proc_stat`, while blocking real `oc_xxxxxx`
    assert.doesNotThrow(() =>
      assertPersonalWorkspaceArgs([
        "--profile",
        "olympus-personal",
        "docs",
        "+search",
        "--query",
        "doc_id doc_token roc_auc proc_stat",
        "--format",
        "json",
      ])
    );
    assert.throws(
      () =>
        assertPersonalWorkspaceArgs([
          "--profile",
          "olympus-personal",
          "docs",
          "+search",
          "--query",
          "群聊 oc_9a8b7c6d5e",
          "--format",
          "json",
        ]),
      /SECURITY_HALT/
    );

    // `error.missing_scopes` array & dotted scopes (`calendar:calendar.event:read`)
    setWorkspaceCliRunnerForTest(async () => ({
      ok: false,
      identity: "user",
      error: {
        type: "authorization",
        subtype: "missing_scope",
        missing_scopes: ["calendar:calendar.event:read"],
        message: "missing required scope(s): calendar:calendar.event:read",
      },
    }));
    const dottedCal = await executeFeishuCalendar({ action: "agenda" });
    assert.equal(dottedCal.ok, false);
    assert.equal(dottedCal.needsAuth, true);
    assert.match(
      dottedCal.hint,
      /lark-cli --profile olympus-personal auth login --scope "calendar:calendar\.event:read"/,
      "Must preserve dots in scope name and use --scope"
    );

    // [Fix 3] Nonexistent stdio binary `/nonexistent/zeus-mcp-bin` returns `{ ok: false }` without crashing process
    upsertMcpServer({
      id: "missingbin",
      name: "不存在二进制容错测试",
      transport: "stdio",
      command: "/nonexistent/zeus-mcp-bin",
      args: ["--stdio"],
      enabled: true,
      readOnly: true,
      allowedTools: ["ping"],
    });
    const missingCall = await invokeMcpTool({
      serverId: "missingbin",
      toolName: "ping",
      argsObj: {},
    });
    assert.equal(missingCall.ok, false);
    assert.equal(getActiveStdioPids().length, 0, "Failed stdio spawn leaves 0 active sessions");
    await toggleMcpServer("missingbin", false);

    // [Fix 4] `docs +fetch` nested `document.content` & `document.document_id`, `docs +create` `@`/`-` guard, and `LONG_OUTPUT_TOOLS`
    const createPayloads = [];
    setWorkspaceCliRunnerForTest(async ({ args }) => {
      if (args[2] === "docs" && args[3] === "+fetch") {
        return {
          code: 0,
          data: {
            document: {
              document_id: "doxcnNestedDoc99",
              title: "真实嵌套响应结构",
              content: "# 真实嵌套正文\n实验收敛曲线正常",
            },
          },
        };
      }
      if (args[2] === "docs" && args[3] === "+create") {
        const cIdx = args.indexOf("--content");
        createPayloads.push(cIdx >= 0 ? args[cIdx + 1] : "");
        return { code: 0, data: { document: { document_id: "doxcnSafeAt1" } } };
      }
      return { code: 0, data: {} };
    });

    const nestedFetch = await executeFeishuDocs({ action: "fetch", doc: "doxcnNestedDoc99" });
    assert.equal(nestedFetch.ok, true);
    assert.equal(nestedFetch.docToken, "doxcnNestedDoc99");
    assert.match(nestedFetch.content, /真实嵌套正文/);

    await executeFeishuDocs({ action: "create", title: "防文件读取", markdownContent: "@/etc/passwd" });
    await executeFeishuDocs({ action: "create", title: "防标准输入", markdownContent: "-" });
    assert.equal(createPayloads.length, 2);
    assert.equal(createPayloads[0].startsWith("@"), false, "Leading @ neutralized before passing to lark-cli");
    assert.notEqual(createPayloads[1], "-", "Bare '-' neutralized before passing to lark-cli");

    const longBaseOut = serializeToolOutputForLlm("feishu_base", { records: "X".repeat(9500) });
    assert.ok(longBaseOut.length > 9000, "feishu_base included in LONG_OUTPUT_TOOLS (> 3600 cap)");

    // [Fix 5] Frontend `fmtShortTime` Beijing anchor & `/api/zeus/reminders/add` Beijing fields under LA TZ
    const addReq = makeJsonReq("POST", "/api/zeus/reminders/add", { text: "今晚 21:30 检查 4090 实验" });
    const addHttpRes = await handleDeityRequest(addReq.req, addReq.urlObj);
    assert.equal(addHttpRes.ok, true);
    assert.match(addHttpRes.reminder.recurrence_badge, /21:30/, "One-shot badge formatted in Beijing 21:30 despite LA TZ");
    assert.match(addHttpRes.reminder.beijing_due, /21:30/);

    const zeusJsSrc = fs.readFileSync(new URL("../../public/sanctums/zeus.js", import.meta.url), "utf8");
    assert.match(zeusJsSrc, /function fmtShortTime[\s\S]{0,180}timeZone:\s*"Asia\/Shanghai"/);
  });

  console.log(`\nALL ${passed}/${passed} WAVE 3 ECOSYSTEM TESTS PASSED!\n`);
} finally {
  await shutdownZeusEngine().catch(() => {});
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
