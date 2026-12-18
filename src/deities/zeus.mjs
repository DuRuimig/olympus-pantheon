/**
 * I · ZEUS — Modular Deity Route Pack (/api/zeus/*)
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveMuseHubRoot } from "../config-paths.mjs";
import { probeTelegramChannelPreview, runAquilaSweep } from "../zeus/aquila-radar.mjs";
import {
  broadcastZeusEvent,
  buildZeusFullSnapshotSync,
  decideHandoffTask,
  ingestExternalSignal,
  pauseOutpostSync,
  probeOutpostAiKey,
  processCommanderInput,
  setPendingZeusWing,
  syncOutpostAiKey,
  toggleNightWatchCaffeinate,
  triggerDailyAiBriefing,
  triggerOutpostPulse,
  unpairOutpostSafely,
  updateAiDailyBriefingConfig,
} from "../zeus/engine.mjs";
import { sendFeishuLocalMedia, sendFeishuTextMessage } from "../zeus/feishu-bridge.mjs";
import { ensureApiToken } from "../zeus/guard.mjs";
import {
  getMacNotificationStatus,
  requestMacNotificationPermission,
  sendMacSystemNotification,
} from "../zeus/herald.mjs";
import {
  abortAllInFlightLlm,
  probeSlotAndListModels,
  rawHttpJsonRequest,
  updateLlmSlotConfig,
  validateProviderBaseUrl,
} from "../zeus/llm-router.mjs";
import { encryptSecret, getZeusKv, setZeusKv, zeusDb } from "../zeus/store.mjs";
import { testMcpServer, toggleMcpServer } from "../zeus/mcp-bridge.mjs";
import { searchConversationRecall } from "../zeus/recall.mjs";
import { addReminder, deleteReminder, manageReminders } from "../zeus/reminders.mjs";
import { controlBackgroundTask } from "../zeus/task-runner.mjs";
import {
  archiveToolboxItemToMuse,
  deleteToolboxItem,
  saveToolboxFromCommandText,
  saveToolboxItem,
  sendToolboxItemToFeishu,
} from "../zeus/toolbox.mjs";
import {
  captureMacScreenToZeusFiles,
  createAegisWarrant,
  decideAndExecuteWarrant,
  inspectMacAndPantheonHealth,
} from "../zeus/tools.mjs";

function readReqJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 256 * 1024) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function resolveMuseDbPath() {
  if (process.env.ZEUS_MUSE_DB_PATH) return process.env.ZEUS_MUSE_DB_PATH;
  const hubRoot = resolveMuseHubRoot();
  return path.join(hubRoot, "data", "memory_hub.sqlite");
}

function archiveIntelToMuseDb(intelRow) {
  const museDbPath = resolveMuseDbPath();
  if (!fs.existsSync(museDbPath)) {
    return { ok: false, error: "未检出 MUSE 记忆主库（配置路径不存在）" };
  }
  let mdb = null;
  try {
    mdb = new DatabaseSync(museDbPath, { timeout: 5000 });
    mdb.exec("PRAGMA busy_timeout = 5000;");
    const id = `cap:zeus_${crypto.createHash("sha1").update(String(intelRow.dedup_hash || intelRow.id)).digest("hex").slice(0, 12)}`;
    const now = new Date().toISOString();
    const safeTitle = `[金鹰验真] ${String(intelRow.title || "").slice(0, 120)}`;
    const safeContent = `[untrusted-web]\n信源: ${String(intelRow.source_channel || "").slice(0, 80)} (${String(intelRow.price_tag || "").slice(0, 60)})\n提要: ${String(intelRow.community_note || "").slice(0, 600)}\n链接: ${String(intelRow.url || "").slice(0, 300)}`;
    mdb.prepare(`
      INSERT INTO memory_items (
        id, vault, category, project_scope, title, content, source_platform, source_ref, status, needs_attention, confidence, created_at, updated_at, privacy_lock
      ) VALUES (?, 'work_research', 'aquila_intel', 'olympus-suite', ?, ?, 'zeus_aquila', ?, 'active', 0, 'high', ?, ?, 0)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        content = excluded.content,
        source_ref = excluded.source_ref,
        status = 'active',
        confidence = 'high',
        updated_at = excluded.updated_at
    `).run(
      id,
      safeTitle,
      safeContent,
      String(intelRow.url || "").slice(0, 300),
      now,
      now
    );
    return { ok: true, museId: id };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  } finally {
    if (mdb) {
      try { mdb.close(); } catch {}
    }
  }
}

export async function handleDeityRequest(req, urlObj) {
  const p = urlObj?.pathname || "/api/zeus/status";

  if (req.method === "GET" && p === "/api/zeus/session-token") {
    return { ok: true, token: ensureApiToken() };
  }

  if (req.method === "GET" && (p === "/api/zeus/status" || p === "/api/zeus/bootstrap")) {
    const notif = await getMacNotificationStatus();
    setZeusKv("mac_notif_cache", notif);
    return {
      deity: "zeus",
      title: "I · ZEUS — 宙斯雷霆统帅内殿",
      status: "active_sovereign",
      feishuWsAllocatedMb: "< 2.0 MB",
      proxyGuardPort: 17897,
      ...buildZeusFullSnapshotSync(notif),
    };
  }

  if (req.method === "POST" && p === "/api/zeus/focus-wing") {
    const body = await readReqJson(req);
    setPendingZeusWing(body.wing || "throne");
    return { ok: true };
  }

  if (req.method === "POST" && p === "/api/zeus/command") {
    const body = await readReqJson(req);
    const res = await processCommanderInput({
      source: "mac",
      text: body.text || "",
    });
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/abort") {
    const aborted = abortAllInFlightLlm();
    return { ok: true, aborted };
  }

  if (req.method === "POST" && p === "/api/zeus/quick-action") {
    const body = await readReqJson(req);
    const act = body.action;

    if (act === "test_mac_banner") {
      await requestMacNotificationPermission();
      const bannerRes = await sendMacSystemNotification({
        title: "I · ZEUS — 雷霆信使实测就绪",
        subtitle: "macOS 原生右上角通知横幅",
        body: "关窗状态下任务告捷、金鹰命中高优线报或高危敕书待批时，均将由此弹出。",
        wing: "chronos",
        bypassDnd: true,
      });
      const notif = await getMacNotificationStatus();
      setZeusKv("mac_notif_cache", notif);
      broadcastZeusEvent();
      return { ok: true, bannerRes, macNotification: notif, snapshot: buildZeusFullSnapshotSync(notif) };
    }

    if (act === "test_feishu_ping") {
      const profileTag = process.env.ZEUS_FEISHU_PROFILE || "olympus-personal";
      const sent = await sendFeishuTextMessage(
        `【I · ZEUS 雷霆内殿 · 主动脉搏试音】\nMac 本殿与飞书专线（${profileTag} · 仅限本人私聊隔离锁）双向通路校验正常。你可以随时在飞书回复「体检」「截屏」「巡狩」或自然语言指令。`
      );
      broadcastZeusEvent();
      return { ...sent, snapshot: buildZeusFullSnapshotSync() };
    }

    if (act === "screenshot_to_feishu") {
      const snap = await captureMacScreenToZeusFiles();
      if (!snap.ok) return snap;
      const sent = await sendFeishuLocalMedia(snap.absPath, "image");
      zeusDb.prepare(`
        INSERT INTO messages (source, role, content, tool_trace_json, created_at)
        VALUES ('zeus', 'assistant', ?, ?, ?)
      `).run(
        `已截取当前 Mac 桌面（${snap.filename} · ${snap.sizeKb} KB）${sent.ok ? "并直送至你的鸿蒙 7 飞书。" : `（飞书投递状态: ${sent.error || "本地已存"}）。`}`,
        JSON.stringify([{ tool: "Mac.screencapture", summary: `${snap.sizeKb} KB -> Feishu`, ms: 320 }]),
        new Date().toISOString()
      );
      broadcastZeusEvent();
      return { ok: true, snap, feishuOk: sent.ok, snapshot: buildZeusFullSnapshotSync() };
    }

    if (act === "toggle_night_watch") {
      const cur = getZeusKv("chronos_config", {}).nightWatchLock;
      const next = body.enable !== undefined ? Boolean(body.enable) : !cur;
      toggleNightWatchCaffeinate(next);
      return { ok: true, nightWatchActive: next, snapshot: buildZeusFullSnapshotSync() };
    }

    if (act === "system_check") {
      const res = await processCommanderInput({ source: "mac", text: "体检" });
      return { ...res, snapshot: buildZeusFullSnapshotSync() };
    }

    if (act === "open_ai_studio") {
      const targetUrl = "https://aistudio.google.com/apikey";
      if (process.env.ZEUS_HERALD_DRY_RUN !== "1") {
        execFile("/usr/bin/open", [targetUrl], () => {});
      }
      return { ok: true, url: targetUrl };
    }

    if (act === "archive_intel_to_muse") {
      const row = zeusDb.prepare("SELECT * FROM aquila_intel WHERE id = ?").get(Number(body.intelId));
      if (!row) return { ok: false, error: "未找到该情报条目" };
      const arc = archiveIntelToMuseDb(row);
      if (arc.ok) {
        zeusDb.prepare("UPDATE aquila_intel SET archived_muse = 1 WHERE id = ?").run(row.id);
        broadcastZeusEvent();
      }
      return { ...arc, snapshot: buildZeusFullSnapshotSync() };
    }

    return { ok: false, error: `未知快捷动作 ${act}` };
  }

  if (req.method === "POST" && p === "/api/zeus/aquila/sweep") {
    const res = await runAquilaSweep({ force: true });
    broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/aquila/covenants") {
    const body = await readReqJson(req);
    const cov = getZeusKv("aquila_covenants", { keywords: [] });

    if (body.addKeyword && String(body.addKeyword).trim()) {
      const term = String(body.addKeyword).trim();
      const targetGroupIdx = Number(body.groupIndex) === 1 ? 1 : 0;
      if (!cov.keywords[targetGroupIdx]) {
        cov.keywords[targetGroupIdx] = { category: targetGroupIdx === 1 ? "三维重建与智能体" : "算力与专线", terms: [] };
      }
      if (!cov.keywords[targetGroupIdx].terms.includes(term)) {
        cov.keywords[targetGroupIdx].terms.push(term);
      }
    }

    if (body.removeKeyword) {
      const rm = String(body.removeKeyword).trim();
      for (const g of cov.keywords || []) {
        g.terms = (g.terms || []).filter((t) => t !== rm);
      }
    }

    if (typeof body.autoPushFeishu === "boolean") cov.autoPushFeishu = body.autoPushFeishu;
    if (typeof body.dailyBudgetUsd === "number") cov.dailyBudgetUsd = Math.max(0.1, body.dailyBudgetUsd);

    setZeusKv("aquila_covenants", cov);
    broadcastZeusEvent();
    return { ok: true, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/aquila/tg-probe") {
    const body = await readReqJson(req);
    const res = await probeTelegramChannelPreview(body.handle || "");
    if (res.ok && body.subscribe) {
      zeusDb.prepare("UPDATE aquila_sources SET feed_url = ? WHERE source_id = 'telegram'")
        .run(res.previewUrl);
      broadcastZeusEvent();
    }
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/chronos/update") {
    const body = await readReqJson(req);
    const cfg = getZeusKv("chronos_config", {});
    if (typeof body.dndStart === "string" && /^\d{2}:\d{2}$/.test(body.dndStart)) {
      cfg.dndStart = body.dndStart;
    }
    if (typeof body.dndEnd === "string" && /^\d{2}:\d{2}$/.test(body.dndEnd)) {
      cfg.dndEnd = body.dndEnd;
    }
    if (body.toggleChord && typeof body.toggleChord === "string") {
      cfg.chords = cfg.chords || {};
      cfg.chords[body.toggleChord] = !cfg.chords[body.toggleChord];
    }
    setZeusKv("chronos_config", cfg);
    broadcastZeusEvent();
    return { ok: true, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/ai-briefing/config") {
    const body = await readReqJson(req);
    const res = updateAiDailyBriefingConfig(body || {});
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/ai-briefing/run") {
    const body = await readReqJson(req);
    const res = await triggerDailyAiBriefing({
      force: Boolean(body?.force),
      pushFeishu: Boolean(body?.pushFeishu),
      model: typeof body?.model === "string" ? body.model : "",
      source: "mac",
    });
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/reminders/add") {
    const body = await readReqJson(req);
    const raw = String(body.text || "").trim();
    if (!raw) return { ok: false, error: "待办内容不能为空" };
    const created = addReminder({
      rawInput: raw,
      recurrence: typeof body.recurrence === "string" ? body.recurrence : "",
      source: "mac",
    });
    if (!created.ok) return created;
    broadcastZeusEvent();
    return {
      ok: true,
      dueAt: created.dueAt,
      recurrence: created.recurrence,
      reminder: created.reminder,
      snapshot: buildZeusFullSnapshotSync(),
    };
  }

  if (req.method === "POST" && p === "/api/zeus/reminders/delete") {
    const body = await readReqJson(req);
    const res = deleteReminder(Number(body.id));
    broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/reminders/control") {
    const body = await readReqJson(req);
    const res = manageReminders({
      action: body.action || "",
      id: body.id ?? null,
      minutes: body.minutes ?? 30,
    });
    if (res.ok) broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/mcp/toggle") {
    const body = await readReqJson(req);
    const res = await toggleMcpServer(body.id || "", body.enabled);
    if (res.ok) broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/mcp/test") {
    const body = await readReqJson(req);
    const res = await testMcpServer(body.id || "xianbao");
    broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/slots/update") {
    const body = await readReqJson(req);
    updateLlmSlotConfig(body);
    broadcastZeusEvent();
    return { ok: true, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/slots/probe") {
    const body = await readReqJson(req);
    const probe = await probeSlotAndListModels(body);
    broadcastZeusEvent();
    return { ...probe, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/budget/update") {
    const body = await readReqJson(req);
    const b = getZeusKv("budget_config", { monthlyLimitUsd: 50, spentMonthUsd: 0, spentTodayUsd: 0 });
    if (typeof body.monthlyLimitUsd === "number") {
      b.monthlyLimitUsd = Math.max(1, Math.min(500, Math.round(body.monthlyLimitUsd * 100) / 100));
    }
    if (typeof body.dailyScoutCapUsd === "number") {
      b.dailyScoutCapUsd = Math.max(0.1, Math.min(50, Math.round(body.dailyScoutCapUsd * 100) / 100));
    }
    setZeusKv("budget_config", b);
    broadcastZeusEvent();
    return { ok: true, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/outpost/update") {
    const body = await readReqJson(req);
    const action = String(body.action || "").trim().toLowerCase();

    if (action === "pause") {
      const res = await pauseOutpostSync();
      return { ...res, ok: Boolean(res?.ok), paused: Boolean(res?.paused), snapshot: buildZeusFullSnapshotSync() };
    }

    if (action === "unpair") {
      const res = await unpairOutpostSafely();
      return { ...res, ok: Boolean(res?.ok), unpaired: Boolean(res?.unpaired), snapshot: buildZeusFullSnapshotSync() };
    }

    const prev = getZeusKv("outpost_config", {});
    const rawNextUrl = body.endpointUrl !== undefined ? String(body.endpointUrl || "").trim() : String(prev.endpointUrl || "").trim();
    const nextUrl = rawNextUrl ? validateProviderBaseUrl(rawNextUrl) : "";
    const nextEnc = typeof body.sharedToken === "string" && body.sharedToken.trim()
      ? (body.sharedToken.trim() === "__CLEAR__" ? "" : encryptSecret(body.sharedToken.trim()))
      : (prev.sharedTokenEnc || "");

    // Never allow silently clearing endpointUrl while pairedWithLA is active to bypass safe unpair!
    if (!nextUrl && prev.pairedWithLA) {
      const paused = await pauseOutpostSync();
      return {
        ...paused,
        warning: "已暂停哨所同步但保留配对锁定；如需切回 Mac 单机，请点击「安全解绑回单机」确认远端停机。",
        snapshot: buildZeusFullSnapshotSync(),
      };
    }

    setZeusKv("outpost_config", {
      ...prev,
      enabled: Boolean(nextUrl),
      pairedWithLA: nextUrl === "http://127.0.0.1:17886" ? true : Boolean(prev.pairedWithLA && nextUrl),
      endpointUrl: nextUrl,
      sharedTokenEnc: nextEnc,
      lastSyncAt: nextUrl ? (prev.lastSyncAt || null) : null,
      lastLatencyMs: null,
      statusText: nextUrl ? "哨所等待同步" : "Mac 本殿独立执政中（填 VPS 即刻激活合盖永昼接管）",
    });
    if (nextUrl) {
      triggerOutpostPulse();
    }
    broadcastZeusEvent();
    return { ok: true, latencyMs: null, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/outpost/ai-key") {
    const body = await readReqJson(req);
    const res = await syncOutpostAiKey({
      apiKey: body.apiKey,
      modelId: body.modelId,
    });
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/outpost/ai-probe") {
    const body = await readReqJson(req);
    const res = await probeOutpostAiKey({
      apiKey: body.apiKey,
    });
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/tasks/review") {
    const body = await readReqJson(req);
    const res = decideHandoffTask({
      id: body.id,
      action: body.action,
    });
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/tasks/control") {
    const body = await readReqJson(req);
    const res = await controlBackgroundTask({
      action: body.action,
      taskId: body.id || body.taskId || "",
    });
    broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/toolbox/save") {
    const body = await readReqJson(req);
    const res = typeof body.rawText === "string" && body.rawText.trim()
      ? await saveToolboxFromCommandText(body.rawText, { source: body.source || "mac" })
      : await saveToolboxItem({
          kind: body.kind || "",
          title: body.title || "",
          url: body.url || "",
          filePath: body.filePath || "",
          tags: body.tags || [],
          note: body.note || "",
          source: body.source || "mac",
        });
    if (res.ok) broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/toolbox/send") {
    const body = await readReqJson(req);
    const res = await sendToolboxItemToFeishu(body.id);
    broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/toolbox/archive-muse") {
    const body = await readReqJson(req);
    const res = archiveToolboxItemToMuse(body.id);
    if (res.ok) broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/toolbox/delete") {
    const body = await readReqJson(req);
    const res = deleteToolboxItem(body.id);
    if (res.ok) broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/recall/search") {
    const body = await readReqJson(req);
    return searchConversationRecall({
      query: body.query || "",
      scope: body.scope || "all",
      limit: body.limit || 8,
    });
  }

  if (req.method === "POST" && p === "/api/zeus/warrants/decide") {
    const body = await readReqJson(req);
    const res = await decideAndExecuteWarrant({
      id: body.id,
      decision: body.decision,
      decidedBy: body.decidedBy || "mac",
    });
    broadcastZeusEvent();
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/warrants/demo") {
    const w = await createAegisWarrant({
      source: "outpost",
      title: "清理过期临时快照与重置沙盒巡检缓存",
      commandPreview: "Sentinel.purge --older-than 14d ~/olympus/cache && verify-integrity",
      impactScope: "预计释放临时缓存空间，核心 MUSE 记忆主库与密钥金库零写入影响",
      actionType: "synthetic_demo",
      actionPayload: { demoResult: "演练敕书已安全放行：过期巡检缓存核验清理完成，主库完整性 100%。" },
      onCreatedNotify: async (created) => {
        await sendFeishuTextMessage(
          `【神盾 L3 双端裁决演练 · ${created.id}】\n• 事项：${created.title}\n• 指令：${created.commandPreview}\n• 你可在 Mac 内殿点击「准奏 · Approve」、在 Mac 右上角系统通知直接点放行，或在此飞书直接回复「准」或「驳」同步裁决。`
        );
      },
    });
    broadcastZeusEvent();
    return { ok: true, warrant: w, snapshot: buildZeusFullSnapshotSync() };
  }

  if (req.method === "POST" && p === "/api/zeus/signals") {
    const body = await readReqJson(req);
    const res = await ingestExternalSignal(body);
    return { ...res, snapshot: buildZeusFullSnapshotSync() };
  }

  return { ok: false, error: `Unknown Zeus endpoint: ${p}` };
}
