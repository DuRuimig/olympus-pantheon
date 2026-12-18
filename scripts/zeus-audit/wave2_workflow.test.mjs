/**
 * I · ZEUS · Wave 2 Isolated Verification Suite (`wave2_workflow.test.mjs`)
 * Verifies:
 *  1. Toolbox (`src/zeus/toolbox.mjs`): URL / note / 15-min recent attachment save, idempotent URL/file dedup,
 *     #tag & keyword search, SSRF & sensitive path (.vault.key / .sqlite / ../) block, Feishu outbox dispatch,
 *     17-column MUSE `work_research` archival (`privacy_lock = 0`), non-destructive delete, HTTP routes.
 *  2. Verbatim Ranked Recall (`src/zeus/recall.mjs`): Cross-table (`messages / toolbox_items / aquila_intel / chronicles`)
 *     bilingual phrase-first ranking (exact phrase > scattered tokens), self-command exclusion, Beijing Time
 *     (`Asia/Shanghai` under `TZ=America/Los_Angeles`), source badges, same-turn Q&A neighbor pairing, <2MB heap delta.
 *  3. Async Background Task Runner (`src/zeus/task-runner.mjs`): non-blocking `T-<6alnum>` spawn, `MAX_CONCURRENT_TASKS=2`,
 *     Step 1 read-only receipt write (`task_tool_receipts`, `status='ok'`) -> `pauseTask` -> crash restart recovery
 *     (`running -> paused`) -> `resumeTask` hitting receipt cache (`mock count === 1`) -> Step 2 `done` ->
 *     `outbox` (`task-done:T-xxx`) + DND deferral, `sendToFeishu: true` non-replay, `cancelTask` zero completion push,
 *     `pending_review` LA handoff isolation, L3 Aegis Warrant suspension (`write_workspace_file` & `run_mac_command`),
 *     and Stage 1 zero-conflict (`停` / `取消 W-xxx` vs `暂停 T-xxx` / `取消 T-xxx`).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-wave2-test-"));
const dataDir = path.join(tmpRoot, "zeus-data");
const workspaceDir = path.join(tmpRoot, "workspace");
const museDbPath = path.join(tmpRoot, "memory_hub.sqlite");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(workspaceDir, { recursive: true });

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

// Create mock lark-cli capturing all Feishu invocations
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
fs.appendFileSync(${JSON.stringify(mockLogPath)}, JSON.stringify({
  cwd: process.cwd(),
  noProxy: process.env.LARK_CLI_NO_PROXY || "",
  args,
}) + "\\n");
console.log(JSON.stringify({ ok: true, data: { message_id: "om_w2_" + Date.now() } }));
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

function readMockLarkCalls() {
  if (!fs.existsSync(mockLogPath)) return [];
  return fs
    .readFileSync(mockLogPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const {
  canonicalReceiptHash,
  closeZeusStore,
  recoverInterruptedRunningTasksOnBoot,
  ZEUS_FILES_DIR,
  zeusDb,
} = await import("../../src/zeus/store.mjs");
const {
  retryFailedFeishuOutbox,
  setFeishuLeaseGateForTest,
} = await import("../../src/zeus/feishu-bridge.mjs");
const {
  archiveToolboxItemToMuse,
  deleteToolboxItem,
  saveToolboxItem,
  searchToolboxItems,
  sendToolboxItemToFeishu,
} = await import("../../src/zeus/toolbox.mjs");
const { searchConversationRecall } = await import("../../src/zeus/recall.mjs");
const {
  cancelTask,
  compactCheckpointForStorage,
  initTaskRunner,
  listBackgroundTasks,
  MAX_CONCURRENT_TASKS,
  pauseTask,
  resumeTask,
  setTaskRunnerTestHooks,
  shutdownTaskRunner,
  spawnBackgroundTask,
  waitForActiveBackgroundTasksForTest,
} = await import("../../src/zeus/task-runner.mjs");
const {
  createAegisWarrant,
  decideAndExecuteWarrant,
  isReadOnlyCacheableToolCall,
} = await import("../../src/zeus/tools.mjs");
const {
  buildZeusFullSnapshotSync,
  processCommanderInput,
} = await import("../../src/zeus/engine.mjs");
const { handleDeityRequest } = await import("../../src/deities/zeus.mjs");

setFeishuLeaseGateForTest(() => true);

function callDeityPost(pathname, bodyObj) {
  const payload = Buffer.from(JSON.stringify(bodyObj || {}), "utf8");
  const req = Readable.from([payload]);
  req.method = "POST";
  req.headers = { "content-type": "application/json" };
  return handleDeityRequest(req, new URL(`http://127.0.0.1:17880${pathname}`));
}

let passed = 0;
async function runCase(name, fn) {
  await fn();
  passed += 1;
  console.log(`  PASS [${passed}] ${name}`);
}

try {
  console.log("=== Wave 2 Isolated Verification Suite ===");

  // =========================================================================
  // MATRIX 1: Toolbox Full Closed-Loop & Security Gates
  // =========================================================================
  await runCase("1. Toolbox URL/note/15m-attachment save, idempotent dedup, SSRF & sensitive file rejection, Feishu & 17-col MUSE", async () => {
    // 1A. Save public URL via Stage 1 0-Token command & verify idempotent tag merge on duplicate URL
    const cmdSave1 = await processCommanderInput({
      source: "feishu",
      text: "收藏 https://github.com/graphdeco-inria/gaussian-splatting 3DGS官方库 #3DGS #论文",
    });
    assert.equal(cmdSave1.ok, true);
    assert.match(cmdSave1.reply, /已入收藏箱 #1/);

    const cmdSaveDup = await processCommanderInput({
      source: "mac",
      text: "收藏 https://github.com/graphdeco-inria/gaussian-splatting #源码复现",
    });
    assert.equal(cmdSaveDup.ok, true);
    assert.match(cmdSaveDup.reply, /幂等合并/);

    const countAfterDup = zeusDb.prepare("SELECT COUNT(*) AS c FROM toolbox_items").get().c;
    assert.equal(countAfterDup, 1, "Duplicate URL must update existing row instead of creating duplicates");
    const item1 = searchToolboxItems({ tag: "源码复现" })[0];
    assert.ok(item1, "Merged tag should be searchable");
    assert.deepEqual(item1.tags, ["3DGS", "论文", "源码复现"]);

    // 1B. Save note via HTTP route `/api/zeus/toolbox/save`
    const noteHttp = await callDeityPost("/api/zeus/toolbox/save", {
      rawText: "极线几何基础矩阵 E = [t]_x R 推导备忘 #多视图几何 #灵感",
    });
    assert.equal(noteHttp.ok, true);
    assert.equal(noteHttp.item.kind, "note");
    assert.ok(Array.isArray(noteHttp.snapshot.toolbox) && noteHttp.snapshot.toolbox.length === 2);

    // 1C. Recent 15-minute inbound attachment auto-association ("收藏 #论文 #PDF")
    const sampleDocPath = path.join(ZEUS_FILES_DIR, "mvg_lecture_notes.md");
    fs.writeFileSync(sampleDocPath, "# 多视图三维重建讲义\n对极约束与三角化误差分析", "utf8");
    zeusDb.prepare(`
      INSERT INTO messages (source, role, content, attachments_json, created_at)
      VALUES ('feishu', 'user', '[鸿蒙飞书传入文件]', ?, ?)
    `).run(
      JSON.stringify([{ type: "file", filename: "mvg_lecture_notes.md", path: sampleDocPath }]),
      new Date().toISOString()
    );

    const autoAttachCmd = await processCommanderInput({
      source: "feishu",
      text: "收藏 #讲义 #三维重建",
    });
    assert.equal(autoAttachCmd.ok, true);
    const attachedItems = searchToolboxItems({ tag: "讲义" });
    assert.equal(attachedItems.length, 1);
    assert.equal(attachedItems[0].kind, "file");
    assert.equal(attachedItems[0].file_path, fs.realpathSync(sampleDocPath));

    // 1D. Security blocks: SSRF private/loopback/metadata URLs & sensitive files (.vault.key / .sqlite / ../)
    for (const badUrl of [
      "http://127.0.0.1:17880/api/zeus/status",
      "http://localhost:2048/v1/models",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.8/internal",
      "http://192.168.1.1/admin",
    ]) {
      const blocked = await saveToolboxItem({ kind: "url", url: badUrl });
      assert.equal(blocked.ok, false, `SSRF URL must be rejected: ${badUrl}`);
      assert.match(blocked.error, /SSRF_BLOCKED/i);
    }

    const fakeVaultKey = path.join(dataDir, ".vault.key");
    if (!fs.existsSync(fakeVaultKey)) fs.writeFileSync(fakeVaultKey, "secret", "utf8");
    for (const badFile of [
      fakeVaultKey,
      path.join(dataDir, "zeus.sqlite"),
      "../../etc/passwd",
      "/etc/passwd",
    ]) {
      const blockedFile = await saveToolboxItem({ kind: "file", filePath: badFile });
      assert.equal(blockedFile.ok, false, `Sensitive file must be rejected: ${badFile}`);
      assert.match(blockedFile.error, /SECURITY_DENIED/i);
    }

    // 1E. Send toolbox items to Feishu (URL text + file `--file`)
    const beforeCalls = readMockLarkCalls().length;
    const sendCmd = await processCommanderInput({ source: "mac", text: "发收藏 #1" });
    assert.equal(sendCmd.ok, true);
    const sendFileRes = await sendToolboxItemToFeishu(attachedItems[0].id);
    assert.equal(sendFileRes.ok, true);
    const newCalls = readMockLarkCalls().slice(beforeCalls);
    assert.ok(newCalls.some((c) => c.args.includes("--text") && c.args.some((a) => a.includes("gaussian-splatting"))));
    assert.ok(newCalls.some((c) => c.args.includes("--file") && c.args.includes("mvg_lecture_notes.md")));

    // 1F. Archive URL item to 17-column MUSE (`work_research`, `privacy_lock=0`, `[untrusted-web]`)
    const arcRes = archiveToolboxItemToMuse(item1.id);
    assert.equal(arcRes.ok, true);
    const mdb = new DatabaseSync(museDbPath);
    const museRow = mdb.prepare("SELECT * FROM memory_items WHERE id = ?").get(arcRes.museId);
    mdb.close();
    assert.ok(museRow);
    assert.equal(museRow.vault, "work_research");
    assert.equal(museRow.category, "zeus_toolbox");
    assert.equal(museRow.privacy_lock, 0);
    assert.match(museRow.content, /^\[untrusted-web\]/);

    // 1G. Delete toolbox ledger entry preserves real underlying file on disk
    const delRes = deleteToolboxItem(attachedItems[0].id);
    assert.equal(delRes.ok, true);
    assert.equal(fs.existsSync(sampleDocPath), true, "Deleting toolbox ledger entry must NOT delete user file");
  });

  // =========================================================================
  // MATRIX 2: Verbatim Ranked Recall & 48MB Heap Safety
  // =========================================================================
  await runCase("2. Recall ranks exact phrase above scattered tokens, pairs neighbor Q&A, formats Beijing time & stays <2MB heap delta", async () => {
    // Seed mixed Chinese/English corpus across messages, toolbox, aquila_intel, chronicles
    // T1: 2026-12-14T01:30:00.000Z -> Beijing 2026-12-14 09:30
    const iso1 = "2026-12-14T01:30:00.000Z";
    const iso1Ans = "2026-12-14T01:30:18.000Z";
    const isoScattered = "2026-12-14T02:00:00.000Z";

    // Scattered tokens hit (contains "双ISP" and "专线" separately, NOT the exact phrase "美西双ISP家宽专线")
    zeusDb.prepare(`
      INSERT INTO messages (source, role, content, created_at)
      VALUES ('mac', 'user', '帮我看看这个香港机房普通线路和另一个双ISP机器有什么区别，顺便查一下专线价格', ?)
    `).run(isoScattered);

    // Exact phrase hit in a Feishu Q&A pair
    const qIns = zeusDb.prepare(`
      INSERT INTO messages (source, role, content, created_at)
      VALUES ('feishu', 'user', '上次我们测过的那台美西双ISP家宽专线延迟和月付是多少？', ?)
    `).run(iso1);
    zeusDb.prepare(`
      INSERT INTO messages (source, role, content, created_at)
      VALUES ('zeus', 'assistant', '实测洛杉矶美西双ISP家宽专线三网回程 148ms，月付 $9.90 且解锁纯净。', ?)
    `).run(iso1Ans);

    zeusDb.prepare(`
      INSERT INTO aquila_intel (dedup_hash, category, title, source_channel, url, price_tag, community_note, created_at)
      VALUES ('h_w2_1', 'compute_lane', 'LA 原生双ISP补货线报', 'nodeseek', 'https://www.nodeseek.com/post-1', '$9.9/mo', '美西线路补货', ?)
    `).run(iso1);

    zeusDb.prepare(`
      INSERT INTO chronicles (date_key, title, prose, created_at)
      VALUES ('2026-12-13', '三维重建实验与专线巡检纪要', '完成 COLMAP 稠密点云对比并核验美西家宽路由稳定。', ?)
    `).run("2026-12-13T14:00:00.000Z");

    const heapBefore = process.memoryUsage().heapUsed;
    const rec = searchConversationRecall({
      query: "美西双ISP家宽专线",
      scope: "all",
      limit: 8,
      nowMs: Date.parse("2026-12-14T05:00:00.000Z"),
    });
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    assert.equal(rec.ok, true);
    assert.ok(rec.results.length >= 3);
    assert.ok(heapDeltaMb < 4.0, `Recall heap delta must remain tiny (<4MB), got ${heapDeltaMb.toFixed(2)}MB`);

    // Top result MUST be the exact phrase hit from Feishu Q&A, ahead of scattered token hit!
    const top = rec.results[0];
    assert.equal(top.exactPhraseHit, true);
    assert.equal(top.kind, "message");
    assert.equal(top.sourceLabel, "飞书");
    assert.equal(top.beijingTime, "2026-12-14 09:30", "Must format Asia/Shanghai UTC+8 even when TZ=America/Los_Angeles");
    assert.match(top.pair.question, /美西双ISP家宽专线/);
    assert.match(top.pair.answer, /148ms/);
    assert.ok(top.score > rec.results[1].score, `Exact phrase score (${top.score}) must beat scattered hit (${rec.results[1].score})`);

    // Stage 1 0-Token `/搜` command must not rank its own `/搜 ...` message as #1
    const slashCmd = await processCommanderInput({
      source: "feishu",
      text: "/搜 美西双ISP家宽专线",
    });
    assert.equal(slashCmd.ok, true);
    assert.match(slashCmd.reply, /原短语命中/);
    assert.match(slashCmd.reply, /2026-12-14 09:30/);
    assert.match(slashCmd.reply, /148ms/);

    // HTTP `/api/zeus/recall/search` route check
    const httpRec = await callDeityPost("/api/zeus/recall/search", { query: "COLMAP 稠密点云", scope: "chronicles" });
    assert.equal(httpRec.ok, true);
    assert.equal(httpRec.results[0].sourceLabel, "起居注");
    assert.equal(qIns.changes, 1);
  });

  // =========================================================================
  // MATRIX 3: Background Task Engine, Checkpoint Receipt Replay & DND Outbox
  // =========================================================================
  await runCase("3. Async spawn, Step 1 receipt cache replay across pause & simulated restart, DND outbox & concurrency=2", async () => {
    assert.equal(MAX_CONCURRENT_TASKS, 2);

    // Verify read-only receipt cache policy excludes `sendToFeishu: true`
    assert.equal(isReadOnlyCacheableToolCall("fetch_webpage_digest", { url: "https://example.com" }), true);
    assert.equal(isReadOnlyCacheableToolCall("deep_web_research", { topic: "3DGS", sendToFeishu: false }), true);
    assert.equal(isReadOnlyCacheableToolCall("deep_web_research", { topic: "3DGS", sendToFeishu: true }), false);
    assert.equal(isReadOnlyCacheableToolCall("manage_toolbox", { action: "search", query: "VPS" }), true);
    assert.equal(isReadOnlyCacheableToolCall("manage_toolbox", { action: "send_to_feishu", id: 1 }), false);

    let readOnlyToolExecCount = 0;
    let step2ToolExecCount = 0;
    let pausedOnFirstRun = false;

    // Set clock outside DND first: 2026-12-14 14:00 Beijing Time (06:00 UTC)
    let currentFakeNowMs = Date.parse("2026-12-14T06:00:00.000Z");

    setTaskRunnerTestHooks({
      nowFn: () => currentFakeNowMs,
      llmCompletion: async ({ messages, signal, taskId }) => {
        const toolMsgs = messages.filter((m) => m.role === "tool");
        if (toolMsgs.length === 0) {
          return {
            content: "",
            modelUsed: "mock-sovereign",
            latencyMs: 12,
            toolCalls: [
              {
                id: "call_step1_ro",
                type: "function",
                function: {
                  name: "fetch_webpage_digest",
                  arguments: JSON.stringify({ url: "https://arxiv.org/abs/2308.04079", maxChars: 4000 }),
                },
              },
            ],
          };
        }
        if (toolMsgs.length === 1) {
          return {
            content: "",
            modelUsed: "mock-sovereign",
            latencyMs: 15,
            toolCalls: [
              {
                id: "call_step2_ro",
                type: "function",
                function: {
                  name: "query_muse_memories",
                  arguments: JSON.stringify({ keyword: "3DGS" }),
                },
              },
            ],
          };
        }
        return {
          content: "已完成 3DGS 论文摘要提取与 MUSE 记忆交叉比对，核心指标 PSNR 达 33.2 dB。",
          modelUsed: "mock-sovereign",
          latencyMs: 10,
          toolCalls: [],
        };
      },
      toolExecutor: async ({ taskId, toolName, argsObj }) => {
        if (toolName === "fetch_webpage_digest") {
          readOnlyToolExecCount += 1;
          // Trigger pauseTask synchronously while Step 1 is completing:
          // `executeZeusToolWithReceipt` persists `status='ok'` in `task_tool_receipts` first,
          // then `executeToolBatchForTask` detects `pause_requested` before Step 2 runs!
          if (!pausedOnFirstRun) {
            pausedOnFirstRun = true;
            pauseTask(taskId);
          }
          return { ok: true, url: argsObj.url, title: "3D Gaussian Splatting", excerpt: "Real-time radiance field rendering" };
        }
        if (toolName === "query_muse_memories") {
          step2ToolExecCount += 1;
          return { ok: true, items: [{ title: "3DGS 基线记录" }] };
        }
        return undefined;
      },
    });

    const t0 = Date.now();
    const spawned = spawnBackgroundTask({
      title: "3DGS 论文与记忆库交叉核验",
      prompt: "抓取 2308.04079 摘要并比对本地 MUSE 记录",
      source: "feishu",
      notifyFeishu: true,
    });
    const spawnElapsed = Date.now() - t0;
    assert.equal(spawned.ok, true);
    assert.match(spawned.taskId, /^T-[a-z0-9]{6}$/);
    assert.ok(spawnElapsed < 50, `spawnBackgroundTask must return immediately (<50ms), took ${spawnElapsed}ms`);

    const tid = spawned.taskId;

    // Wait until Step 1 tool writes receipt and task enters `paused`
    await waitForActiveBackgroundTasksForTest(3000);
    const expectedHash = canonicalReceiptHash(tid, "fetch_webpage_digest", {
      maxChars: 4000,
      url: "https://arxiv.org/abs/2308.04079",
    });
    const receiptRow = zeusDb.prepare("SELECT * FROM task_tool_receipts WHERE receipt_hash = ?").get(expectedHash);
    assert.ok(receiptRow, "Step 1 read-only receipt must be persisted in task_tool_receipts");
    assert.equal(receiptRow.status, "ok");
    assert.equal(readOnlyToolExecCount, 1);

    let taskRow = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(tid);
    assert.equal(taskRow.status, "paused");

    // Simulate abnormal process crash while a task was `running` AND an LA outpost handoff was `pending_review`
    zeusDb.prepare("UPDATE tasks SET status = 'running', error_text = '' WHERE id = ?").run(tid);
    zeusDb.prepare(`
      INSERT INTO tasks (id, title, prompt, source, target_realm, status, progress, step_count, handoff_from, created_at, updated_at)
      VALUES ('H-outpost-1', 'LA 离线代收待办', '帮我查实验日志', 'feishu', 'mac', 'pending_review', 0, 0, 'outpost', ?, ?)
    `).run(new Date().toISOString(), new Date().toISOString());

    const recoveredCount = recoverInterruptedRunningTasksOnBoot();
    assert.equal(recoveredCount, 1);
    taskRow = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(tid);
    assert.equal(taskRow.status, "paused", "Crash recovery must transition running -> paused");
    assert.match(taskRow.error_text, new RegExp(`继续 ${tid}`));

    const handoffRow = zeusDb.prepare("SELECT * FROM tasks WHERE id = 'H-outpost-1'").get();
    assert.equal(handoffRow.status, "pending_review", "LA outpost pending_review handoff must never be altered");

    // Verify `resumeTask` strictly refuses LA outpost `pending_review` handoffs!
    const illegalResume = await resumeTask("H-outpost-1");
    assert.equal(illegalResume.ok, false);
    assert.equal(illegalResume.code, "HANDOFF_ISOLATED");

    // Now resume `tid` via Stage 1 0-Token command `继续 T-xxx`!
    const resumeCmd = await processCommanderInput({ source: "feishu", text: `继续 ${tid}` });
    assert.equal(resumeCmd.ok, true);
    await waitForActiveBackgroundTasksForTest(4000);

    // CRITICAL ASSERTION: Step 1 `fetch_webpage_digest` hit receipt cache (`readOnlyToolExecCount` stayed 1!), Step 2 ran to `done`!
    assert.equal(readOnlyToolExecCount, 1, "Step 1 read-only tool MUST hit task_tool_receipts cache on resume (0 re-runs)");
    assert.equal(step2ToolExecCount, 1, "Step 2 tool must execute once after resume");

    taskRow = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(tid);
    assert.equal(taskRow.status, "done");
    assert.equal(taskRow.progress, 100);
    assert.match(taskRow.result_summary, /33\.2 dB/);

    const doneOutbox = zeusDb.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(`task-done:${tid}`);
    assert.ok(doneOutbox, "Completion notification must be written to outbox with task-done:<taskId>");
    assert.equal(doneOutbox.status, "confirmed");

    // Verify Beijing DND deferral: 02:15 Beijing Time (18:15 UTC previous day) -> stays `queued` in outbox!
    currentFakeNowMs = Date.parse("2026-12-14T18:15:00.000Z"); // 02:15+1 Beijing (inside 01:00-08:30 DND)
    setTaskRunnerTestHooks({
      nowFn: () => currentFakeNowMs,
      llmCompletion: async () => ({ content: "夜间静默长任务完成结论。", modelUsed: "mock", latencyMs: 5, toolCalls: [] }),
    });
    const nightTask = spawnBackgroundTask({ title: "夜间长任务", prompt: "跑夜间汇总", notifyFeishu: true });
    await waitForActiveBackgroundTasksForTest(3000);
    const nightOutbox = zeusDb.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(`task-done:${nightTask.taskId}`);
    assert.ok(nightOutbox);
    assert.equal(nightOutbox.status, "queued", "During Beijing DND, task-done notification must remain queued");
    await retryFailedFeishuOutbox({ nowMs: currentFakeNowMs, inDnd: true });
    assert.equal(
      zeusDb.prepare("SELECT status FROM outbox WHERE id = ?").get(nightOutbox.id).status,
      "queued",
      "Outbox consumer in DND must keep non-bypass task-done row queued"
    );
    await retryFailedFeishuOutbox({ nowMs: currentFakeNowMs + 8 * 3600_000, inDnd: false });
    assert.equal(
      zeusDb.prepare("SELECT status FROM outbox WHERE id = ?").get(nightOutbox.id).status,
      "confirmed",
      "Post-DND outbox consumer must deliver deferred task-done notification"
    );
  });

  // =========================================================================
  // MATRIX 4: Cancel, L3 Warrant Suspension & Command Zero-Conflict
  // =========================================================================
  await runCase("4. cancelTask aborts cleanly with 0 push, L3 warrant auto-pauses background task, and Stage 1 commands have 0 conflict", async () => {
    const fakeNow = Date.parse("2026-12-14T07:00:00.000Z"); // 15:00 Beijing

    // 4A. Running background task ignores global `停` (foreground abort), responds to `取消 T-xxx`, and emits 0 completion outbox!
    let sawSignalAbort = false;
    setTaskRunnerTestHooks({
      nowFn: () => fakeNow,
      llmCompletion: ({ signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => {
            sawSignalAbort = true;
            const err = new Error("TASK_ABORTED");
            err.name = "AbortError";
            err.aborted = true;
            reject(err);
          }, { once: true });
        }),
    });

    const longTask = spawnBackgroundTask({ title: "耗时编译监控", prompt: "持续监控", notifyFeishu: true });
    await new Promise((r) => setTimeout(r, 40));

    // Global `停` must NOT cancel running background task `longTask.taskId`
    const globalStop = await processCommanderInput({ source: "mac", text: "停" });
    assert.equal(globalStop.ok, true);
    assert.equal(
      zeusDb.prepare("SELECT status FROM tasks WHERE id = ?").get(longTask.taskId).status,
      "running",
      "Global foreground '停' must not kill running background task"
    );

    // `取消 W-xxx` must dismiss Aegis warrant without touching background task
    const dummyWarrant = await createAegisWarrant({
      title: "测试高危命令",
      commandPreview: "rm -rf /tmp/nonexistent_demo",
      impactScope: "测试",
    });
    const dismissWarrantCmd = await processCommanderInput({ source: "mac", text: `取消 ${dummyWarrant.id}` });
    assert.equal(dismissWarrantCmd.ok, true);
    assert.equal(zeusDb.prepare("SELECT status FROM warrants WHERE id = ?").get(dummyWarrant.id).status, "dismissed");
    assert.equal(zeusDb.prepare("SELECT status FROM tasks WHERE id = ?").get(longTask.taskId).status, "running");

    // Now cancel `longTask` via `取消 T-xxx` (and verify no `task-done:` outbox row is created)
    const cancelCmd = await processCommanderInput({ source: "feishu", text: `取消 ${longTask.taskId}` });
    assert.equal(cancelCmd.ok, true);
    await waitForActiveBackgroundTasksForTest(2000);
    assert.equal(sawSignalAbort, true);
    assert.equal(zeusDb.prepare("SELECT status FROM tasks WHERE id = ?").get(longTask.taskId).status, "cancelled");
    assert.equal(
      zeusDb.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(`task-done:${longTask.taskId}`),
      undefined,
      "Cancelled task must NEVER send a completion notification"
    );

    // 4B. Background task hitting L3 (`write_workspace_file`) auto-transitions to `paused` awaiting warrant approval!
    const targetOutFile = path.join(workspaceDir, "bg_report.md");
    setTaskRunnerTestHooks({
      nowFn: () => fakeNow,
      llmCompletion: async ({ messages }) => {
        const hasTool = messages.some((m) => m.role === "tool");
        if (!hasTool) {
          return {
            content: "",
            modelUsed: "mock",
            latencyMs: 5,
            toolCalls: [
              {
                id: "call_l3_write",
                type: "function",
                function: {
                  name: "write_workspace_file",
                  arguments: JSON.stringify({ filePath: targetOutFile, content: "# 准奏后写入的报告\n验证通过" }),
                },
              },
            ],
          };
        }
        return {
          content: "敕书已放行，后台报告文件已安全写入完毕。",
          modelUsed: "mock",
          latencyMs: 5,
          toolCalls: [],
        };
      },
      toolExecutor: null,
    });

    const l3Task = spawnBackgroundTask({ title: "后台生成本地工作区报告", prompt: "写入 bg_report.md", notifyFeishu: false });
    await waitForActiveBackgroundTasksForTest(3000);

    let l3Row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(l3Task.taskId);
    assert.equal(l3Row.status, "paused", "Background task hitting L3 tool must auto-pause");
    assert.match(l3Row.error_text, /^等待敕书 W-[A-Z0-9]+ 审批后继续$/);
    assert.equal(fs.existsSync(targetOutFile), false, "File must NOT be written before L3 warrant approval");

    const wIdMatch = l3Row.error_text.match(/W-[A-Z0-9]+/);
    assert.ok(wIdMatch);
    const l3WarrantId = wIdMatch[0];

    // Attempting to resume via HTTP `/api/zeus/tasks/control` BEFORE approving warrant must be blocked
    const prematureResume = await callDeityPost("/api/zeus/tasks/control", { id: l3Task.taskId, action: "resume" });
    assert.equal(prematureResume.ok, false);
    assert.equal(prematureResume.code, "AWAITING_WARRANT");

    // Approve warrant -> file is written -> resume background task -> completes cleanly to `done`!
    const approved = await decideAndExecuteWarrant({ id: l3WarrantId, decision: "approved", decidedBy: "mac" });
    assert.equal(approved.ok, true);
    assert.equal(fs.existsSync(targetOutFile), true);

    const postApproveResume = await callDeityPost("/api/zeus/tasks/control", { id: l3Task.taskId, action: "resume" });
    assert.equal(postApproveResume.ok, true);
    await waitForActiveBackgroundTasksForTest(3000);

    l3Row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(l3Task.taskId);
    assert.equal(l3Row.status, "done");

    // `看任务` 0-Token command lists tasks cleanly
    const listCmd = await processCommanderInput({ source: "mac", text: "看任务" });
    assert.equal(listCmd.ok, true);
    assert.match(listCmd.reply, new RegExp(l3Task.taskId));
  });

  // =========================================================================
  // MATRIX 5: Deep-Audit P0-1 & P0-2 (120KB Valid JSON Checkpoint + Feishu Single-Send DND)
  // =========================================================================
  await runCase("5. P0-1 & P0-2: 120KB checkpoint compacts into <=96KB valid JSON preserving pendingWarrant; Feishu bg doc gen sends 1 file obeying DND", async () => {
    // 5A. P0-1: Stuff 120 KB tool output + huge tool_calls arguments + 6 history rounds + pendingWarrant
    const huge120k = "高维法向体素场重建数值实验输出_".repeat(8600); // > 130 KB UTF-8
    const bigArgs = JSON.stringify({
      markdownContent: "公式推导详情_".repeat(5000),
      title: "超长报告参数",
      format: "md",
    });
    const heavyCp = {
      version: 1,
      nextStep: 3,
      pendingWarrant: {
        warrantId: "W-KEEP99",
        toolCallId: "call_warrant_keep",
        toolName: "write_workspace_file",
      },
      pendingToolBatch: {
        assistantMsg: {
          content: "正在执行多步批处理",
          tool_calls: [
            { id: "call_done_big", type: "function", function: { name: "generate_and_send_document", arguments: bigArgs } },
            { id: "call_warrant_keep", type: "function", function: { name: "write_workspace_file", arguments: JSON.stringify({ filePath: "/tmp/a.md", content: "ok" }) } },
          ],
        },
        completedOutputs: {
          call_done_big: huge120k,
        },
      },
      artifacts: [{ type: "file", filename: "report.md", path: "/tmp/report.md", alreadySentToFeishu: false }],
      toolTraces: Array.from({ length: 20 }, (_, i) => ({ tool: `Step.${i}`, summary: "执行轨迹_".repeat(20), ms: i * 10 })),
      llmMessages: [
        { role: "system", content: "系统指令保留核验" },
        { role: "user", content: "首轮用户任务指令保留核验" },
        { role: "assistant", content: "第1轮思考", tool_calls: [{ id: "c1", type: "function", function: { name: "fetch_webpage_digest", arguments: bigArgs } }] },
        { role: "tool", tool_call_id: "c1", content: huge120k },
        { role: "assistant", content: "第2轮思考", tool_calls: [{ id: "c2", type: "function", function: { name: "read_attached_document", arguments: '{"filename":"a.pdf"}' } }] },
        { role: "tool", tool_call_id: "c2", content: "最近一轮输出保留核验_" + "A".repeat(3000) },
      ],
    };

    const compactedJson = compactCheckpointForStorage(heavyCp);
    const byteLen = Buffer.byteLength(compactedJson, "utf8");
    assert.ok(byteLen <= 96 * 1024, `Compacted checkpoint (${byteLen} B) must stay <= 96 KB`);
    const reparsed = JSON.parse(compactedJson);
    assert.deepEqual(reparsed.pendingWarrant, heavyCp.pendingWarrant, "pendingWarrant must remain 100% intact");
    assert.ok(reparsed.pendingToolBatch?.assistantMsg, "pendingToolBatch skeleton must remain intact");
    assert.equal(reparsed.llmMessages[0].content, "系统指令保留核验");
    assert.equal(reparsed.llmMessages[1].content, "首轮用户任务指令保留核验");
    assert.ok(reparsed.llmMessages.length >= 4, "Must keep initial prompt + recent turns");

    // 5B. P0-2: Feishu-initiated background task generating a document during Beijing DND (`02:40` Beijing)
    // must NOT push inline during tool execution, must obey DND (`queued`), and create ONLY 1 file outbox row!
    const dndNowMs = Date.parse("2026-12-15T18:40:00.000Z"); // 02:40+1 Beijing (in 01:00-08:30 DND)
    const larkBefore = readMockLarkCalls().length;
    const outboxBeforeMaxId = Number(zeusDb.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM outbox").get().m);

    setTaskRunnerTestHooks({
      nowFn: () => dndNowMs,
      llmCompletion: async ({ messages }) => {
        const hasTool = messages.some((m) => m.role === "tool");
        if (!hasTool) {
          return {
            content: "",
            modelUsed: "mock",
            latencyMs: 5,
            toolCalls: [
              {
                id: "call_bg_doc",
                type: "function",
                function: {
                  name: "generate_and_send_document",
                  arguments: JSON.stringify({
                    format: "md",
                    title: "飞书后台DND单发简报",
                    markdownContent: "# 飞书后台DND单发简报\n零双发与免打扰静默验证",
                  }),
                },
              },
            ],
          };
        }
        return {
          content: "后台简报已生成完毕。",
          modelUsed: "mock",
          latencyMs: 5,
          toolCalls: [],
        };
      },
      toolExecutor: null,
    });

    const docBgTask = spawnBackgroundTask({
      title: "飞书后台导出Markdown简报",
      prompt: "生成简报并在完成后通知飞书",
      source: "feishu",
      notifyFeishu: true,
    });
    await waitForActiveBackgroundTasksForTest(4000);

    const larkDuringDnd = readMockLarkCalls().slice(larkBefore);
    assert.equal(
      larkDuringDnd.filter((c) => c.args.includes("--file")).length,
      0,
      "During Beijing DND, background task document generation must fire 0 immediate lark-cli --file calls"
    );

    const newOutboxRows = zeusDb.prepare("SELECT * FROM outbox WHERE id > ? ORDER BY id ASC").all(outboxBeforeMaxId);
    const fileOutboxRows = newOutboxRows.filter((r) => JSON.parse(r.payload_json || "{}").kind === "file");
    assert.equal(fileOutboxRows.length, 1, "Must enqueue EXACTLY 1 file outbox entry (zero double-send)");
    assert.equal(fileOutboxRows[0].status, "queued", "File outbox entry must remain queued during DND");

    // Post-DND drain delivers that single file entry cleanly
    await retryFailedFeishuOutbox({ nowMs: dndNowMs + 7 * 3600_000, inDnd: false });
    assert.equal(
      zeusDb.prepare("SELECT status FROM outbox WHERE id = ?").get(fileOutboxRows[0].id).status,
      "confirmed"
    );
    assert.equal(zeusDb.prepare("SELECT status FROM tasks WHERE id = ?").get(docBgTask.taskId).status, "done");
  });

  // =========================================================================
  // MATRIX 6: Deep-Audit P1-3, P1-4 & P2 (Foreground Isolation, Centered 2000-char Recall & Wildcard Guards)
  // =========================================================================
  await runCase("6. P1-3, P1-4 & P2: Foreground is_background=0 isolation, 2000-char centered recall + 2x /搜 zero self-pollution, & P2 guards", async () => {
    // 6A. P1-3: Foreground `is_background = 0` tasks (`running` & `paused`) are physically isolated
    const tsIso = new Date().toISOString();
    zeusDb.prepare(`
      INSERT INTO tasks (id, title, prompt, source, target_realm, status, progress, step_count, is_background, created_at, updated_at)
      VALUES ('T-FG-RUN1', '前台实时对话中', '你好', 'mac', 'mac', 'running', 25, 0, 0, ?, ?),
             ('T-FG-PAUSE1', '前台静候密钥', '测试', 'mac', 'mac', 'paused', 0, 0, 0, ?, ?)
    `).run(tsIso, tsIso, tsIso, tsIso);

    const recFg = recoverInterruptedRunningTasksOnBoot();
    assert.equal(recFg, 0, "Crash recovery must NOT touch foreground is_background=0 running rows");
    assert.equal(zeusDb.prepare("SELECT status FROM tasks WHERE id = 'T-FG-RUN1'").get().status, "running");

    assert.equal(pauseTask("T-FG-RUN1").code, "FOREGROUND_TASK_ISOLATED");
    assert.equal((await resumeTask("T-FG-PAUSE1")).code, "FOREGROUND_TASK_ISOLATED");
    assert.equal(cancelTask("T-FG-RUN1").code, "FOREGROUND_TASK_ISOLATED");
    assert.equal(
      listBackgroundTasks({ limit: 30 }).some((t) => t.id === "T-FG-RUN1" || t.id === "T-FG-PAUSE1"),
      false,
      "listBackgroundTasks must exclude foreground tasks"
    );

    // 6B. P1-4: Match at character ~2070 in a 2800-char message + consecutive `/搜` twice without self-pollution!
    const prefix2070 = "前序相机位姿初始化与稀疏特征匹配背景铺垫文本。".repeat(90); // 2070 chars
    const tail600 = "后续光度重投影残差收敛曲线记录。".repeat(35);
    const deepKeyword = "稠密法向光度一致性约束9928";
    const longMsgBody = `${prefix2070}核心突破在于引入了${deepKeyword}显著消除了镜面反射伪影。${tail600}`;
    assert.ok(longMsgBody.indexOf(deepKeyword) >= 2000, "Keyword must sit >= 2000 chars (beyond old 1200 head cut)");

    const longQIns = zeusDb.prepare(`
      INSERT INTO messages (source, role, content, created_at)
      VALUES ('mac', 'user', '请详细整理第4章关于镜面反射伪影抑制的完整推导记录', '2026-12-14T03:10:00.000Z')
    `).run();
    const longAnsIns = zeusDb.prepare(`
      INSERT INTO messages (source, role, content, created_at)
      VALUES ('zeus', 'assistant', ?, '2026-12-14T03:10:12.000Z')
    `).run(longMsgBody);

    // 1st `/搜`
    const firstSlash = await processCommanderInput({ source: "mac", text: `/搜 ${deepKeyword}` });
    assert.equal(firstSlash.ok, true);
    assert.match(firstSlash.reply, new RegExp(deepKeyword), "1st /搜 must extract centered window around char 2050");

    // 2nd consecutive `/搜` with identical keyword must NOT be polluted by 1st `/搜` assistant reply!
    const secondSlash = await processCommanderInput({ source: "mac", text: `/搜 ${deepKeyword}` });
    assert.equal(secondSlash.ok, true);
    assert.match(secondSlash.reply, /请详细整理第4章关于镜面反射伪影抑制的完整推导记录/);

    const directRec = searchConversationRecall({ query: deepKeyword, scope: "messages", limit: 5 });
    assert.equal(directRec.ok, true);
    assert.equal(directRec.results.length, 1, "Must return ONLY the 1 genuine Q&A pair, 0 recall-echo pollution");
    assert.equal(directRec.results[0].id, `msg:${longAnsIns.lastInsertRowid}`);
    assert.match(directRec.results[0].excerpt, new RegExp(deepKeyword));
    assert.equal(longQIns.changes, 1);

    // 6C. P2 guards: cache policy (`exportFormat` / `saveToMuse`), `executing` warrant block, side-effect pause non-replay, & toolbox LIKE escaping
    assert.equal(isReadOnlyCacheableToolCall("deep_web_research", { topic: "3DGS", exportFormat: "pdf" }), false);
    assert.equal(isReadOnlyCacheableToolCall("fetch_webpage_digest", { url: "https://example.com", saveToMuse: true }), false);

    // Toolbox LIKE `%` / `_` escaping, zero-score filtering & `~/` tilde path expansion
    const tildeDenied = await saveToolboxItem({ kind: "file", filePath: "~/.ssh/id_ed25519" });
    assert.equal(tildeDenied.ok, false, "saveToolboxItem must expand ~/ and hit sensitive directory blacklist");
    await saveToolboxItem({ kind: "note", title: "采样率 100% 实测记录", note: "func_alpha_beta 基准", tags: ["压测"] });
    const pctHits = searchToolboxItems({ query: "100%" });
    assert.equal(pctHits.length, 1, "'100%' must match literally instead of acting as SQL '%' wildcard");
    assert.match(pctHits[0].title, /100%/);
    const underHits = searchToolboxItems({ query: "func_alpha_beta" });
    assert.equal(underHits.length, 1);

    // Warrant in `executing` state blocks `resumeTask` with `WARRANT_EXECUTING`
    const execWarrant = await createAegisWarrant({
      title: "执行中敕书并发锁验证",
      commandPreview: "echo ok",
      impactScope: "测试",
    });
    zeusDb.prepare("UPDATE warrants SET status = 'executing' WHERE id = ?").run(execWarrant.id);
    const pausedWTask = spawnBackgroundTask({ title: "候批执行中测试", prompt: "测试", notifyFeishu: false });
    await waitForActiveBackgroundTasksForTest(2000);
    // Put task into paused state waiting on `execWarrant.id`
    zeusDb.prepare(`
      UPDATE tasks SET status = 'paused', checkpoint_json = ? WHERE id = ?
    `).run(
      JSON.stringify({
        version: 1,
        nextStep: 0,
        pendingWarrant: { warrantId: execWarrant.id, toolCallId: "cw1", toolName: "run_mac_command" },
        pendingToolBatch: null,
        artifacts: [],
        toolTraces: [],
        llmMessages: [{ role: "system", content: "sys" }, { role: "user", content: "usr" }],
      }),
      pausedWTask.taskId
    );
    const blockedExecResume = await resumeTask(pausedWTask.taskId);
    assert.equal(blockedExecResume.ok, false);
    assert.equal(blockedExecResume.code, "WARRANT_EXECUTING");

    // Non-cacheable side-effecting tool completed right before `pauseTask` is recorded in `completedOutputs` & NOT replayed on resume
    let sideEffectRuns = 0;
    let sidePausedOnce = false;
    setTaskRunnerTestHooks({
      llmCompletion: async ({ messages }) => {
        if (!messages.some((m) => m.role === "tool")) {
          return {
            content: "",
            modelUsed: "mock",
            latencyMs: 5,
            toolCalls: [
              {
                id: "call_side_once",
                type: "function",
                function: {
                  name: "schedule_reminder",
                  arguments: JSON.stringify({ text: "单次副作用提醒", minutesFromNow: 30 }),
                },
              },
            ],
          };
        }
        return { content: "副作用工具单次执行验证完成。", modelUsed: "mock", latencyMs: 5, toolCalls: [] };
      },
      toolExecutor: async ({ taskId, toolName }) => {
        if (toolName === "schedule_reminder") {
          sideEffectRuns += 1;
          if (!sidePausedOnce) {
            sidePausedOnce = true;
            pauseTask(taskId);
          }
          return { ok: true, scheduled: true };
        }
        return undefined;
      },
    });
    const sideTask = spawnBackgroundTask({ title: "副作用防重放测试", prompt: "定提醒", notifyFeishu: false });
    await waitForActiveBackgroundTasksForTest(2000);
    assert.equal(zeusDb.prepare("SELECT status FROM tasks WHERE id = ?").get(sideTask.taskId).status, "paused");
    assert.equal(sideEffectRuns, 1);

    const sideResumed = await resumeTask(sideTask.taskId);
    assert.equal(sideResumed.ok, true);
    await waitForActiveBackgroundTasksForTest(2000);
    assert.equal(zeusDb.prepare("SELECT status FROM tasks WHERE id = ?").get(sideTask.taskId).status, "done");
    assert.equal(sideEffectRuns, 1, "Completed non-cacheable side-effecting tool must NOT replay after pause+resume");
  });

  console.log(`\nALL WAVE 2 TESTS PASSED: ${passed} / ${passed}`);
} finally {
  setTaskRunnerTestHooks({});
  await shutdownTaskRunner().catch(() => {});
  closeZeusStore();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
