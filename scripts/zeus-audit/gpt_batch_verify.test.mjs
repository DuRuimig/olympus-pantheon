/**
 * OLYMPUS · I · ZEUS Isolated Audit & Codex Regression Verification Suite (19 Pure-ZEUS Scenarios)
 * - 100% isolated: OLYMPUS_BUS_ISOLATED_TEST=1, ZEUS_HERALD_DRY_RUN=1, temp ZEUS_DATA_DIR,
 *   temp MUSE DB, mock lark-cli, mock SSH, mock Outpost HTTP.
 * - Strictly ZEUS-only (HERMES transaction proposal tests are archived separately under
 *   data/zeus/_review_backup/20261213_hermes_tx_proposal/hermes_tx_proposal.test.mjs).
 * - NEVER touches production DBs, NEVER binds production Guard, NEVER sends real Feishu messages,
 *   NEVER modifies real system proxy or mihomo-core.
 */
process.env.OLYMPUS_BUS_ISOLATED_TEST = "1";
process.env.ZEUS_HERALD_DRY_RUN = "1";

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "../..");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "olympus-gpt-batch-"));
const tmpZeusData = path.join(tmpRoot, "zeus-data");
const tmpMuseDb = path.join(tmpRoot, "memory_hub.sqlite");
const tmpLarkDir = path.join(tmpRoot, "mock-lark");
fs.mkdirSync(tmpLarkDir, { recursive: true });

const larkLogPath = path.join(tmpLarkDir, "lark.log");
const larkFailFlag = path.join(tmpLarkDir, "fail-stop.flag");
const mockLarkBin = path.join(tmpLarkDir, "mock-lark-cli");
fs.writeFileSync(
  mockLarkBin,
  `#!/bin/sh
echo "ARGS:$*" >> "${larkLogPath}"
if echo "$*" | grep -q "event stop" && [ -f "${larkFailFlag}" ]; then
  echo "simulated event stop busy error" >&2
  exit 1
fi
echo '{"ok":true,"mock":true}'
`,
  { mode: 0o755 }
);

const validLarkCfg = path.join(tmpLarkDir, "lark-config.json");
fs.writeFileSync(
  validLarkCfg,
  JSON.stringify({
    apps: [
      {
        name: "olympus-personal",
        appId: "cli_mock_demo_app",
        users: [{ userOpenId: "ou_mock_demo_owner" }],
      },
    ],
  })
);

process.env.ZEUS_DATA_DIR = tmpZeusData;
process.env.ZEUS_MUSE_DB_PATH = tmpMuseDb;
process.env.ZEUS_LARK_BIN = mockLarkBin;
process.env.ZEUS_LARK_CONFIG_PATH = validLarkCfg;
process.env.HERMES_PROXY_PORT = "1";

function readLarkLogLines() {
  if (!fs.existsSync(larkLogPath)) return [];
  return fs.readFileSync(larkLogPath, "utf8").trim().split("\n").filter(Boolean);
}

function clearLarkLog() {
  if (fs.existsSync(larkLogPath)) fs.unlinkSync(larkLogPath);
}

function countSendCalls() {
  return readLarkLogLines().filter((l) => l.includes("+messages-send") && !l.includes("--dry-run")).length;
}

const results = [];
async function runCase(id, name, fn) {
  try {
    await fn();
    results.push({ id, name, pass: true });
    console.log(`  [PASS] ${id}. ${name}`);
  } catch (err) {
    results.push({ id, name, pass: false, err: String(err?.stack || err?.message || err) });
    console.log(`  [FAIL] ${id}. ${name} -> ${err?.message || err}`);
  }
}

try {
  // Pre-seed legacy HTTP ArXiv URL in a separate temp DB BEFORE importing store.mjs?
  // We test Scenario 22 directly on a dedicated temp DB AND verify store.mjs default too!
  const { getZeusKv, setZeusKv, zeusDb, closeZeusStore } = await import("../../src/zeus/store.mjs");
  const {
    retryFailedFeishuOutbox,
    sendFeishuTextMessage,
    setFeishuLeaseGateForTest,
    stopFeishuOutboundConsumer,
  } = await import("../../src/zeus/feishu-bridge.mjs");
  const { buildZeusFullSnapshotSync, decideHandoffTask, resolveDawnMinutes, runChronosHeartbeatTick } = await import("../../src/zeus/engine.mjs");
  const { macOutpost } = await import("../../src/zeus/outpost-client.mjs");
  const { mergeQueue } = await import("../../src/zeus/outpost-sync.mjs");
  const { fetchFeed } = await import("../../src/zeus/aquila-radar.mjs");

  console.log("\n=== OLYMPUS · I · ZEUS Isolated Verification (19 Pure-ZEUS Scenarios) ===");

  // -------------------------------------------------------------------------
  // Scenarios 01, 02, 03: Dawn Briefing (Beijing 08:39 / 08:40 / duplicate)
  // -------------------------------------------------------------------------
  await runCase("01", "北京时间 08:39 不触发晨报 (production dawnHour='08:40')", async () => {
    setFeishuLeaseGateForTest(() => true);
    clearLarkLog();
    assert.equal(resolveDawnMinutes("08:40"), 520);
    assert.equal(resolveDawnMinutes(8), 480);
    assert.equal(resolveDawnMinutes("invalid"), 520);

    setZeusKv("chronos_config", {
      dndStart: "01:00",
      dndEnd: "08:30",
      dawnHour: "08:40",
      chords: { dawnBriefing: true, weatherAlert: false, dueReminders: false },
    });
    setZeusKv("last_dawn_briefing_day", "");

    // 2026-12-13 08:39 Asia/Shanghai == 2026-12-13T00:39:00.000Z
    await runChronosHeartbeatTick(new Date("2026-12-13T00:39:00.000Z"));
    const count = zeusDb.prepare("SELECT COUNT(*) AS c FROM messages WHERE content LIKE '%破晓晨光简报%'").get().c;
    assert.equal(count, 0, "08:39 Beijing must NOT trigger dawn briefing");
    assert.equal(getZeusKv("last_dawn_briefing_day", ""), "");
  });

  await runCase("02", "北京时间 08:40 触发一次晨报且与 outbox 原子落库", async () => {
    // 2026-12-13 08:40 Asia/Shanghai == 2026-12-13T00:40:00.000Z
    await runChronosHeartbeatTick(new Date("2026-12-13T00:40:00.000Z"));
    const count = zeusDb.prepare("SELECT COUNT(*) AS c FROM messages WHERE content LIKE '%破晓晨光简报%'").get().c;
    assert.equal(count, 1, "08:40 Beijing must trigger exactly 1 dawn briefing");
    assert.equal(getZeusKv("last_dawn_briefing_day", ""), "2026-12-13");
    const ob = zeusDb.prepare("SELECT * FROM outbox WHERE idempotency_key = 'dawn:2026-12-13'").get();
    assert.ok(ob, "dawn outbox row must exist with deterministic key dawn:2026-12-13");
    assert.equal(ob.status, "confirmed");
  });

  await runCase("03", "当日重复心跳 (08:45 / 09:00) 不重复发送晨报", async () => {
    const beforeSends = countSendCalls();
    await runChronosHeartbeatTick(new Date("2026-12-13T00:45:00.000Z"));
    await runChronosHeartbeatTick(new Date("2026-12-13T01:00:00.000Z"));
    const count = zeusDb.prepare("SELECT COUNT(*) AS c FROM messages WHERE content LIKE '%破晓晨光简报%'").get().c;
    assert.equal(count, 1, "repeated ticks same Beijing day must NOT duplicate dawn briefing");
    assert.equal(countSendCalls(), beforeSends, "must not send additional Feishu messages");
  });

  // -------------------------------------------------------------------------
  // Scenarios 04, 05, 06: Queued outbox under lost lease, restart durability, unknown no-replay
  // -------------------------------------------------------------------------
  await runCase("04", "断租提醒进入 queued (attempts=0)，恢复租约后补发一次变 confirmed", async () => {
    clearLarkLog();
    setFeishuLeaseGateForTest(() => false);
    setZeusKv("chronos_config", {
      dndStart: "01:00",
      dndEnd: "08:30",
      dawnHour: "08:40",
      chords: { dawnBriefing: false, weatherAlert: false, dueReminders: true },
    });

    const dueIso = "2026-12-13T02:00:00.000Z"; // Beijing 10:00 (outside DND)
    const ins = zeusDb.prepare("INSERT INTO reminders (text, due_at, source, fired, created_at) VALUES (?, ?, 'mac', 0, ?)")
      .run("断租防丢测试提醒", dueIso, dueIso);
    const remId = Number(ins.lastInsertRowid);

    await runChronosHeartbeatTick(new Date("2026-12-13T02:01:00.000Z"));

    const rem = zeusDb.prepare("SELECT fired FROM reminders WHERE id = ?").get(remId);
    assert.equal(rem.fired, 1, "reminder marked fired atomically with outbox");
    const ob1 = zeusDb.prepare("SELECT * FROM outbox WHERE idempotency_key = ?").get(`reminder:${remId}`);
    assert.ok(ob1, "outbox row MUST be persisted even when lease is unavailable");
    assert.equal(ob1.status, "queued");
    assert.equal(ob1.attempts, 0, "queued row must not consume retry attempts");
    assert.equal(countSendCalls(), 0, "must not invoke lark-cli while lease is invalid");

    // Lease recovers -> drain delivers exactly once
    setFeishuLeaseGateForTest(() => true);
    const drainRes = await retryFailedFeishuOutbox({ nowMs: Date.parse("2026-12-13T02:02:00.000Z") });
    assert.equal(drainRes.confirmed, 1);
    assert.equal(countSendCalls(), 1);
    const ob2 = zeusDb.prepare("SELECT status, attempts FROM outbox WHERE id = ?").get(ob1.id);
    assert.equal(ob2.status, "confirmed");
    assert.equal(ob2.attempts, 1);

    // Calling drain again must NOT resend
    const drainAgain = await retryFailedFeishuOutbox({ nowMs: Date.parse("2026-12-13T02:03:00.000Z") });
    assert.equal(drainAgain.confirmed, 0);
    assert.equal(countSendCalls(), 1);
  });

  await runCase("05", "重启模拟后 queued 消息仍保留且不会变 unknown，租约恢复后可正常补发", async () => {
    clearLarkLog();
    setFeishuLeaseGateForTest(() => false);
    const qRes = await sendFeishuTextMessage("重启持久 queued 测试", { idempotencyKey: "restart-queued-1" });
    assert.equal(qRes.ok, false);
    assert.equal(qRes.queued, true);
    assert.equal(qRes.status, "queued");

    // Also insert an in_flight row to verify crash recovery distinguishes in_flight vs queued
    const nowIso = new Date().toISOString();
    zeusDb.prepare(
      "INSERT INTO outbox (channel, payload_json, status, attempts, idempotency_key, created_at, updated_at) VALUES ('feishu', ?, 'in_flight', 1, 'crash-inflight-1', ?, ?)"
    ).run(JSON.stringify({ kind: "text", text: "崩溃在途消息", idempotencyKey: "crash-inflight-1" }), nowIso, nowIso);

    // Simulate startup crash-recovery SQL from store.mjs
    zeusDb.exec("UPDATE outbox SET status = 'unknown', updated_at = datetime('now') WHERE status = 'in_flight'");

    const qAfter = zeusDb.prepare("SELECT status, attempts FROM outbox WHERE idempotency_key = 'restart-queued-1'").get();
    const uAfter = zeusDb.prepare("SELECT status FROM outbox WHERE idempotency_key = 'crash-inflight-1'").get();
    assert.equal(qAfter.status, "queued", "queued row must survive restart untouched");
    assert.equal(qAfter.attempts, 0);
    assert.equal(uAfter.status, "unknown", "in_flight row must become unknown after crash");

    setFeishuLeaseGateForTest(() => true);
    const drained = await retryFailedFeishuOutbox();
    assert.equal(drained.confirmed, 1);
    const qFinal = zeusDb.prepare("SELECT status FROM outbox WHERE idempotency_key = 'restart-queued-1'").get();
    assert.equal(qFinal.status, "confirmed");
  });

  await runCase("06", "unknown 消息绝不盲目重放", async () => {
    clearLarkLog();
    setFeishuLeaseGateForTest(() => true);
    const res = await retryFailedFeishuOutbox();
    assert.equal(res.retried, 0);
    assert.equal(countSendCalls(), 0);
    const uRow = zeusDb.prepare("SELECT status, attempts FROM outbox WHERE idempotency_key = 'crash-inflight-1'").get();
    assert.equal(uRow.status, "unknown");
    assert.equal(uRow.attempts, 1);
  });

  // -------------------------------------------------------------------------
  // Scenarios 07, 08, 09, 10, 11, 12, 13, 23: Outpost lease, SSH, drain, merge, stop, unpair, WAL throttle
  // -------------------------------------------------------------------------
  await runCase("07", "心跳单次失败自动按重试退避重试并成功", async () => {
    let hbAttempts = 0;
    let savedStates = [];
    let started = 0;
    const outpost = macOutpost({
      db: zeusDb,
      config: () => ({ enabled: true, pairedWithLA: false, endpointUrl: "https://mock.outpost.local", token: "tok1" }),
      save: (f) => savedStates.push(f),
      start: async () => { started += 1; },
      stop: async () => {},
      updated: () => {},
      retryDelaysMs: [35, 70],
      request: async (url) => {
        if (url.endsWith("/heartbeat")) {
          hbAttempts += 1;
          if (hbAttempts === 1) throw new Error("ECONNRESET");
          return {
            ok: true,
            status: 200,
            json: async () => ({ mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    await outpost.pulse();
    assert.equal(hbAttempts, 1);
    assert.equal(outpost.allowed(), false);
    // Wait for automatic quick retry (35ms)
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(hbAttempts >= 2, `expected automatic retry >=2, got ${hbAttempts}`);
    assert.equal(outpost.allowed(), true);
    assert.ok(started >= 1);
    await outpost.close();
  });

  await runCase("08", "SSH 半开连续两次传输失败自动销毁自有隧道并有限重建，401 不触发重建", async () => {
    let tunnelSpawnCount = 0;
    let tunnelKillCount = 0;
    const fakeTunnels = [];
    const spawnFakeSsh = () => {
      tunnelSpawnCount += 1;
      const ee = new EventEmitter();
      ee.kill = () => {
        tunnelKillCount += 1;
        ee.emit("close", 0);
      };
      fakeTunnels.push(ee);
      return ee;
    };

    let mode = "transport_fail";
    const outpost = macOutpost({
      db: zeusDb,
      config: () => ({ enabled: true, pairedWithLA: true, endpointUrl: "http://127.0.0.1:17886", token: "tok1" }),
      save: () => {},
      start: async () => {},
      stop: async () => {},
      updated: () => {},
      retryDelaysMs: [],
      tunnelRebuildAfterFailures: 2,
      tunnelPollAttempts: 3,
      tunnelPollIntervalMs: 5,
      request: async (url) => {
        if (url.endsWith("/health")) return { ok: false, status: 401, json: async () => ({}) };
        if (mode === "transport_fail") throw new Error("socket hang up");
        if (mode === "auth_fail") return { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) };
        return {
          ok: true,
          status: 200,
          json: async () => ({ mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 }),
        };
      },
      openTunnel: spawnFakeSsh,
    });

    // Failure 1: tunnel #1 opened, kept alive (below threshold 2)
    await outpost.pulse();
    assert.equal(tunnelSpawnCount, 1);
    assert.equal(tunnelKillCount, 0);

    // Failure 2: reaches threshold 2 -> tears down OWN tunnel #1
    await outpost.pulse();
    assert.equal(tunnelKillCount, 1, "own SSH tunnel must be torn down after 2 transport failures");

    // Next pulse rebuilds tunnel #2 and succeeds
    mode = "ok";
    await outpost.pulse();
    assert.equal(tunnelSpawnCount, 2, "must spawn fresh SSH tunnel #2");
    assert.equal(outpost.allowed(), true);

    // Auth 401 failures MUST NOT rebuild SSH tunnel
    mode = "auth_fail";
    await outpost.pulse();
    await outpost.pulse();
    await outpost.pulse();
    assert.equal(tunnelKillCount, 1, "401 auth errors must NOT trigger SSH tunnel teardown/rebuild");
    assert.equal(tunnelSpawnCount, 2);
    await outpost.close();
  });

  await runCase("09", "drain 积压异步执行且不阻塞下一轮心跳续租", async () => {
    let hbCalls = 0;
    let drainFinished = false;
    let hbCompletedDuringDrain = false;
    let drainStartedResolve;
    const drainStarted = new Promise((r) => { drainStartedResolve = r; });

    const outpost = macOutpost({
      db: zeusDb,
      config: () => ({ enabled: true, pairedWithLA: false, endpointUrl: "https://mock.outpost.local", token: "tok1" }),
      save: () => {},
      start: async () => {},
      stop: async () => {},
      updated: () => {},
      request: async (url) => {
        if (url.endsWith("/heartbeat")) {
          hbCalls += 1;
          if (hbCalls === 2 && !drainFinished) hbCompletedDuringDrain = true;
          return {
            ok: true,
            status: 200,
            json: async () => ({ mode: "standby", feishuOnline: false, leaseMs: 60000, pending: hbCalls === 1 ? 1 : 0 }),
          };
        }
        if (url.endsWith("/drain")) {
          drainStartedResolve();
          await new Promise((r) => setTimeout(r, 200));
          drainFinished = true;
          return {
            ok: true,
            status: 200,
            json: async () => ({
              items: [{ id: 101, kind: "message", item: { externalId: "la-msg-nonblock", role: "user", text: "积压测试", task: false, at: new Date().toISOString() } }],
            }),
          };
        }
        if (url.endsWith("/ack")) {
          return { ok: true, status: 200, json: async () => ({ acked: 1 }) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    await outpost.pulse();
    await drainStarted;
    // Immediately call second heartbeat while drain is sleeping 200ms!
    await outpost.pulse();
    assert.equal(hbCalls, 2);
    assert.equal(hbCompletedDuringDrain, true, "heartbeat renewal MUST NOT be blocked by in-flight drain");
    await new Promise((r) => setTimeout(r, 240));
    await outpost.close();
  });

  await runCase("10", "ACK 丢失后重复合并同一批队列不重复插入 messages 与 tasks", async () => {
    const batch = [
      {
        id: 201,
        kind: "message",
        item: {
          externalId: "la-dup-test-1",
          role: "user",
          text: "请帮我检查服务器磁盘空间",
          task: true,
          at: new Date().toISOString(),
        },
      },
    ];
    const ids1 = mergeQueue(zeusDb, batch);
    const ids2 = mergeQueue(zeusDb, batch);
    assert.deepEqual(ids1, [201]);
    assert.deepEqual(ids2, [201]);
    const msgCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM messages WHERE external_id = 'la-dup-test-1'").get().c;
    const taskCount = zeusDb.prepare("SELECT COUNT(*) AS c FROM tasks WHERE id = 'la:la-dup-test-1'").get().c;
    assert.equal(msgCount, 1);
    assert.equal(taskCount, 1);

    // Bonus: verify handoff review accept/dismiss works cleanly without auto-executing
    const rev = decideHandoffTask({ id: "la:la-dup-test-1", action: "accept" });
    assert.equal(rev.ok, true);
    assert.equal(rev.task.status, "acknowledged");
  });

  await runCase("11", "飞书 event stop 失败不得报告成功交权且阻止恢复接收", async () => {
    fs.writeFileSync(larkFailFlag, "1");
    try {
      await assert.rejects(
        () => stopFeishuOutboundConsumer({ stopRetries: 1 }),
        (err) => err?.code === "FEISHU_STOP_FAILED"
      );

      let startedCount = 0;
      const outpost = macOutpost({
        db: zeusDb,
        config: () => ({ enabled: true, pairedWithLA: true, endpointUrl: "https://mock.outpost.local", token: "tok1" }),
        save: () => {},
        start: async () => { startedCount += 1; },
        stop: () => stopFeishuOutboundConsumer({ stopRetries: 0 }),
        updated: () => {},
        request: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 }),
        }),
      });
      await outpost.pulse();
      assert.equal(outpost.allowed(), false, "failed stop must keep Mac conservative locked");
      assert.equal(startedCount, 0, "must NOT start Mac Feishu when stop verification failed");
      assert.equal(outpost.getLiveState().stateCode, "stop_failed");
      await outpost.close();
    } finally {
      fs.rmSync(larkFailFlag, { force: true });
    }
  });

  await runCase("12", "远端明确确认停机后安全解绑成功，Mac 清理配对状态并恢复单机", async () => {
    let cfg = { enabled: true, pairedWithLA: true, endpointUrl: "https://mock.outpost.local", token: "tok1", sharedTokenEnc: "enc" };
    let startedStandalone = false;
    const outpost = macOutpost({
      db: zeusDb,
      config: () => cfg,
      save: (patch) => { cfg = { ...cfg, ...patch }; },
      start: async (allowedFn) => { if (allowedFn()) startedStandalone = true; },
      stop: async () => {},
      updated: () => {},
      request: async (url) => {
        if (url.endsWith("/unpair")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, unpaired: true, feishuOnline: false, autoTakeoverDisabled: true }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const res = await outpost.unpair();
    assert.equal(res.ok, true);
    assert.equal(res.unpaired, true);
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.pairedWithLA, false);
    assert.equal(cfg.endpointUrl, "");
    assert.equal(cfg.sharedTokenEnc, "");
    assert.equal(outpost.allowed(), true, "allowed() must return true in recovered standalone mode");
    assert.equal(startedStandalone, true);
    await outpost.close();
  });

  await runCase("13", "远端返回 404 或未确认停机时禁止强行恢复单机，保留配对锁定", async () => {
    let cfg = { enabled: true, pairedWithLA: true, endpointUrl: "https://mock.outpost.local", token: "tok1", sharedTokenEnc: "enc" };
    let startedCount = 0;
    const outpost = macOutpost({
      db: zeusDb,
      config: () => cfg,
      save: (patch) => { cfg = { ...cfg, ...patch }; },
      start: async () => { startedCount += 1; },
      stop: async () => {},
      updated: () => {},
      request: async () => ({ ok: false, status: 404, json: async () => ({ error: "not found" }) }),
    });
    const res = await outpost.unpair();
    assert.equal(res.ok, false);
    assert.equal(res.code, "UNPAIR_REMOTE_UNCONFIRMED");
    assert.equal(cfg.pairedWithLA, true, "pairedWithLA must remain locked");
    assert.equal(outpost.allowed(), false, "Mac Feishu must stay locked to prevent split-brain");
    assert.equal(startedCount, 0);
    await outpost.close();
  });

  // -------------------------------------------------------------------------
  // Codex P0 / P1 / P2 Regression Scenarios (C1, C2, C3)
  // -------------------------------------------------------------------------
  await runCase("C1", "[Codex P0] 持有有效旧租约时收到 mode=active / feishuOnline=true 立即清除 deadline 并调用 stop，停机失败保留 stop_failed", async () => {
    let stopCalls = 0;
    let startCalls = 0;
    let remoteReply = { mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 };
    let failStop = false;

    const outpost = macOutpost({
      db: zeusDb,
      config: () => ({ enabled: true, pairedWithLA: false, endpointUrl: "https://mock.outpost.local", token: "tok1" }),
      save: () => {},
      start: async (allowedFn) => { if (allowedFn()) startCalls += 1; },
      stop: async () => {
        stopCalls += 1;
        if (failStop) throw new Error("FEISHU_STOP_FAILED: busy");
      },
      updated: () => {},
      retryDelaysMs: [],
      request: async () => ({
        ok: true,
        status: 200,
        json: async () => remoteReply,
      }),
    });

    // Step 1: acquire valid 60s lease
    await outpost.pulse();
    assert.equal(outpost.allowed(), true, "must hold valid lease after standby grant");
    assert.equal(startCalls, 1);
    const stopsAfterGrant = stopCalls;

    // Step 2: while old lease still valid, next heartbeat returns mode=active, feishuOnline=true!
    remoteReply = { mode: "active", feishuOnline: true, leaseMs: 60000, pending: 0 };
    await outpost.pulse();
    assert.equal(outpost.allowed(), false, "allowed() MUST immediately become false on explicit remote active/feishuOnline=true");
    assert.equal(stopCalls, stopsAfterGrant + 1, "MUST immediately call stop() when remote is active");
    assert.equal(outpost.getLiveState().stateCode, "lease_revoked");

    // Step 3: stays locked until fresh standby grant
    remoteReply = { mode: "takeover", feishuOnline: true, leaseMs: 60000, pending: 0 };
    await outpost.pulse();
    assert.equal(outpost.allowed(), false);
    assert.equal(startCalls, 1, "must NOT resume Feishu while denied");

    // Step 4: fresh standby grant restores lease
    remoteReply = { mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 };
    await outpost.pulse();
    assert.equal(outpost.allowed(), true);
    assert.equal(startCalls, 2);

    // Step 5: denial while stop() fails MUST preserve stop_failed (never overwritten by lease_revoked/lease_expired)
    failStop = true;
    remoteReply = { mode: "active", feishuOnline: true, leaseMs: 60000, pending: 0 };
    await outpost.pulse();
    assert.equal(outpost.allowed(), false);
    assert.equal(outpost.getLiveState().stateCode, "stop_failed", "stop failure during lease revocation MUST retain stop_failed");
    assert.ok(outpost.getLiveState().stopFailureCount >= 1);

    failStop = false;
    await outpost.close();
  });

  await runCase("C2", "[Codex P1] pauseSync() 遇 stop 失败返回 ok:false / paused:false，保留配对锁与 stop_failed，且不被后续 pulse 覆盖", async () => {
    let cfg = { enabled: true, pairedWithLA: true, endpointUrl: "https://mock.outpost.local", token: "tok1" };
    let failStop = true;
    const outpost = macOutpost({
      db: zeusDb,
      config: () => cfg,
      save: (patch) => { cfg = { ...cfg, ...patch }; },
      start: async () => {},
      stop: async () => {
        if (failStop) throw new Error("FEISHU_STOP_FAILED: bus stuck");
      },
      updated: () => {},
      retryDelaysMs: [],
      request: async () => ({ ok: true, status: 200, json: async () => ({ mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 }) }),
    });

    const pRes = await outpost.pauseSync();
    assert.equal(pRes.ok, false, "pauseSync MUST return ok:false when stop() fails");
    assert.equal(pRes.paused, false, "pauseSync MUST return paused:false when stop() fails");
    assert.equal(pRes.pairedWithLA, true, "paired lock MUST remain true");
    assert.equal(outpost.allowed(), false);
    assert.equal(outpost.getLiveState().stateCode, "stop_failed", "stateCode MUST stay stop_failed");
    assert.equal(outpost.getLiveState().stopFailureCount, 1);

    // Subsequent pulse with enabled:false && pairedWithLA:true MUST NOT overwrite stop_failed with 'paused'
    await outpost.pulse();
    assert.equal(outpost.getLiveState().stateCode, "stop_failed", "subsequent disabled pulse must NOT overwrite stop_failed");

    // Once stop recovers, pauseSync succeeds cleanly with ok:true & paused:true
    failStop = false;
    const pResOk = await outpost.pauseSync();
    assert.equal(pResOk.ok, true);
    assert.equal(pResOk.paused, true);
    assert.equal(outpost.getLiveState().stateCode, "paused");
    await outpost.close();
  });

  await runCase("C3", "[Codex P2] 9 条 pending_review 移交任务 + 10 条更新普通任务，pendingHandoffs 完整返回全部 9 条不被 8 条上限挤出", async () => {
    const baseMs = Date.parse("2026-12-13T03:00:00.000Z");
    for (let i = 1; i <= 9; i += 1) {
      const ts = new Date(baseMs + i * 1000).toISOString();
      zeusDb.prepare(`
        INSERT OR REPLACE INTO tasks (id, title, prompt, source, target_realm, status, progress, step_count, result_summary, handoff_from, created_at, updated_at)
        VALUES (?, ?, ?, 'feishu', 'mac', 'pending_review', 0, 0, '', 'outpost', ?, ?)
      `).run(`la:handoff-c3-${i}`, `哨所移交任务 #${i}`, `离线期间交办事项 #${i}`, ts, ts);
    }
    for (let j = 1; j <= 10; j += 1) {
      const ts = new Date(baseMs + 60_000 + j * 1000).toISOString();
      zeusDb.prepare(`
        INSERT OR REPLACE INTO tasks (id, title, prompt, source, target_realm, status, progress, step_count, result_summary, handoff_from, created_at, updated_at)
        VALUES (?, ?, ?, 'mac', 'mac', 'completed', 100, 1, 'done', '', ?, ?)
      `).run(`T-C3-NORM-${j}`, `普通任务 #${j}`, `普通指令 #${j}`, ts, ts);
    }

    const snap = buildZeusFullSnapshotSync();
    assert.equal(snap.throne.tasks.length, 8, "recent tasks window remains 8");
    assert.ok(Array.isArray(snap.throne.pendingHandoffs), "throne.pendingHandoffs must be an array");
    const c3Ids = snap.throne.pendingHandoffs.map((t) => t.id).filter((id) => id.startsWith("la:handoff-c3-"));
    assert.equal(c3Ids.length, 9, `ALL 9 pending_review outpost handoffs must be reachable, got ${c3Ids.length}`);
  });

  // -------------------------------------------------------------------------
  // Scenarios 21, 22, 23: Aquila oversized kill, ArXiv HTTPS migration, Heartbeat WAL throttle
  // -------------------------------------------------------------------------
  await runCase("21", "Aquila 超限内容触发 SIGTERM kill 时明确拒收，绝不入库", async () => {
    const fakeSpawn = () => {
      const p = new EventEmitter();
      p.stdin = new EventEmitter();
      p.stdin.end = () => {};
      p.stdout = new EventEmitter();
      p.kill = (sig) => {
        setImmediate(() => p.emit("close", null, sig || "SIGTERM"));
      };
      setImmediate(() => {
        p.stdout.emit("data", Buffer.alloc(6000, 65));
        p.stdout.emit("data", Buffer.alloc(6000, 66));
      });
      return p;
    };
    await assert.rejects(
      () => fetchFeed("https://linux.do/latest.rss", "", { maxBytes: 8192, spawnFn: fakeSpawn }),
      (err) => err?.code === "FEED_OVERSIZED"
    );
  });

  await runCase("22", "web_sha256 旧默认 HTTP 地址自动迁移为新版 HTTPS 默认源（HN 精选），且不覆盖用户自定义地址", async () => {
    // Verify current fresh store seeded HTTPS Hacker News Frontpage directly
    const curFeed = zeusDb.prepare("SELECT feed_url FROM aquila_sources WHERE source_id = 'web_sha256'").get().feed_url;
    assert.ok(curFeed.startsWith("https://hnrss.org/frontpage"), `expected https HN default, got ${curFeed}`);

    // Verify migration on a pre-existing DB with legacy HTTP URL vs custom URL via isolated subprocesses
    const { spawnSync } = await import("node:child_process");
    const legacyDir = path.join(tmpRoot, "zeus-arxiv-legacy");
    fs.mkdirSync(legacyDir, { recursive: true });
    const ldb = new DatabaseSync(path.join(legacyDir, "zeus.sqlite"));
    ldb.exec(`
      CREATE TABLE aquila_sources (
        source_id TEXT PRIMARY KEY, label_en TEXT NOT NULL, label_zh TEXT NOT NULL,
        feed_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        last_sha256 TEXT NOT NULL DEFAULT '', raw_scanned INTEGER NOT NULL DEFAULT 0,
        zero_token_blocked INTEGER NOT NULL DEFAULT 0, matched_hits INTEGER NOT NULL DEFAULT 0,
        last_checked_at TEXT NOT NULL DEFAULT ''
      );
    `);
    ldb.prepare(
      "INSERT INTO aquila_sources (source_id, label_en, label_zh, feed_url) VALUES ('web_sha256', 'Web Sha256', '异动指纹', ?)"
    ).run("http://export.arxiv.org/api/query?search_query=cat:cs.CV+AND+(Gaussian+OR+Reconstruction)&sortBy=submittedDate&max_results=8");
    ldb.close();

    const r1 = spawnSync(process.execPath, [
      "--no-warnings",
      "--input-type=module",
      "-e",
      `import { zeusDb, closeZeusStore } from "${path.join(PROJECT_ROOT, "src/zeus/store.mjs")}";
       console.log(zeusDb.prepare("SELECT feed_url FROM aquila_sources WHERE source_id='web_sha256'").get().feed_url);
       closeZeusStore();`,
    ], { env: { ...process.env, ZEUS_DATA_DIR: legacyDir }, encoding: "utf8" });
    assert.equal(r1.status, 0, r1.stderr);
    assert.ok(r1.stdout.trim().startsWith("https://hnrss.org/frontpage"), `legacy HTTP must migrate: ${r1.stdout}`);

    // Custom user URL MUST NOT be overwritten
    const customDir = path.join(tmpRoot, "zeus-arxiv-custom");
    fs.mkdirSync(customDir, { recursive: true });
    const cdb = new DatabaseSync(path.join(customDir, "zeus.sqlite"));
    cdb.exec(`
      CREATE TABLE aquila_sources (
        source_id TEXT PRIMARY KEY, label_en TEXT NOT NULL, label_zh TEXT NOT NULL,
        feed_url TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        last_sha256 TEXT NOT NULL DEFAULT '', raw_scanned INTEGER NOT NULL DEFAULT 0,
        zero_token_blocked INTEGER NOT NULL DEFAULT 0, matched_hits INTEGER NOT NULL DEFAULT 0,
        last_checked_at TEXT NOT NULL DEFAULT ''
      );
    `);
    const customUrl = "https://export.arxiv.org/api/query?search_query=cat:cs.GR&max_results=5";
    cdb.prepare("INSERT INTO aquila_sources (source_id, label_en, label_zh, feed_url) VALUES ('web_sha256', 'Web Sha256', '异动指纹', ?)")
      .run(customUrl);
    cdb.close();

    const r2 = spawnSync(process.execPath, [
      "--no-warnings",
      "--input-type=module",
      "-e",
      `import { zeusDb, closeZeusStore } from "${path.join(PROJECT_ROOT, "src/zeus/store.mjs")}";
       console.log(zeusDb.prepare("SELECT feed_url FROM aquila_sources WHERE source_id='web_sha256'").get().feed_url);
       closeZeusStore();`,
    ], { env: { ...process.env, ZEUS_DATA_DIR: customDir }, encoding: "utf8" });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.stdout.trim(), customUrl, "custom URL must be preserved");
  });

  await runCase("23", "高频心跳 (10 次成功 + 5 次连续同失败) 不产生同频率 WAL 写事务且内存保持最新延迟", async () => {
    let nowMs = 1_700_000_000_000;
    let saveCalls = 0;
    let latency = 10;
    let failMode = false;

    const outpost = macOutpost({
      db: zeusDb,
      clock: () => nowMs,
      config: () => ({ enabled: true, pairedWithLA: false, endpointUrl: "https://mock.outpost.local", token: "tok1" }),
      save: () => { saveCalls += 1; },
      start: async () => {},
      stop: async () => {},
      updated: () => {},
      retryDelaysMs: [],
      persistIntervalMs: 5 * 60_000,
      request: async () => {
        if (failMode) throw new Error("net_down");
        nowMs += latency;
        return { ok: true, status: 200, json: async () => ({ mode: "standby", feishuOnline: false, leaseMs: 60000, pending: 0 }) };
      },
    });

    // 10 healthy heartbeats spaced 20s apart (total 200s < 5m) -> only 1 initial state-transition persist!
    for (let i = 0; i < 10; i += 1) {
      latency = 20 + i;
      await outpost.pulse();
      nowMs += 20_000;
    }
    assert.equal(saveCalls, 1, `expected only 1 SQLite persist across 10 healthy ticks (<5m), got ${saveCalls}`);
    assert.equal(outpost.getLiveState().lastLatencyMs, 29, "live memory state must expose latest real latency");

    // Advance past 5m -> next healthy heartbeat persists once (saveCalls -> 2)
    nowMs += 150_000;
    await outpost.pulse();
    assert.equal(saveCalls, 2);

    // 5 consecutive identical failures -> at most 1 persist for the failure state transition!
    failMode = true;
    const beforeFailSaves = saveCalls;
    for (let i = 0; i < 5; i += 1) {
      nowMs += 20_000;
      await outpost.pulse();
    }
    assert.ok(saveCalls - beforeFailSaves <= 2, `repeated identical failures must not spam SQLite writes (got +${saveCalls - beforeFailSaves})`);
    await outpost.close();
  });

  closeZeusStore();
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

const passed = results.filter((r) => r.pass).length;
const failed = results.filter((r) => !r.pass).length;
console.log(`\n=== GPT BATCH VERIFICATION SUMMARY: ${passed} passed, ${failed} failed ===`);
if (failed > 0) {
  for (const f of results.filter((r) => !r.pass)) {
    console.error(`FAILED ${f.id}: ${f.err}`);
  }
  process.exit(1);
}
