/**
 * I · ZEUS · Wave 2 — Asynchronous Background Long-Task Engine (`src/zeus/task-runner.mjs`)
 * - Bounded concurrency (`MAX_CONCURRENT_TASKS = 2`) with immediate non-blocking `T-<6alnum>` return
 * - Per-task `AbortController` isolation (pausing/cancelling a background task never disrupts foreground chat)
 * - Persistent `checkpoint_json` + deterministic read-only tool receipt replay (`task_tool_receipts`, `status='ok'`)
 * - Strict Aegis L3 warrant compliance (`write_workspace_file` & L3 `run_mac_command` suspend task as `paused`)
 * - Physical isolation of LA outpost handoffs (`status='pending_review' AND handoff_from='outpost'` never auto-run)
 * - Completion delivery: writes `messages`, fires Mac banner, and delivers to Feishu via `outbox` (`task-done:T-xxx`)
 *   respecting Beijing (`Asia/Shanghai`) DND
 */
import crypto from "node:crypto";
import fs from "node:fs";
import {
  enqueueFeishuFileOutboxMessage,
  enqueueFeishuImageOutboxMessage,
  enqueueFeishuOutboxMessage,
  sendFeishuFileMessage,
  sendFeishuImageMessage,
  sendFeishuLocalMedia,
  sendFeishuTextMessage,
} from "./feishu-bridge.mjs";
import { sendMacSystemNotification } from "./herald.mjs";
import { callZeusChatCompletion } from "./llm-router.mjs";
import { parseMcpToolFunctionName } from "./mcp-bridge.mjs";
import { getZeusKv, recoverInterruptedRunningTasksOnBoot, zeusDb } from "./store.mjs";
import { getHomeClockParts, parseHmToMinutes } from "./time.mjs";
import {
  executeZeusToolWithReceipt,
  getActiveZeusOpenAiTools,
  isReadOnlyCacheableToolCall,
  registerBackgroundTaskToolBridge,
} from "./tools.mjs";

export const MAX_CONCURRENT_TASKS = 2;
const DEFAULT_MAX_TASK_STEPS = 6;
const MAX_CHECKPOINT_JSON_CHARS = 96 * 1024;
const LONG_OUTPUT_TOOLS = new Set([
  "read_attached_document",
  "fetch_webpage_digest",
  "deep_web_research",
  "inspect_attached_image",
  "search_conversation_recall",
  "feishu_docs",
  "feishu_base",
  "feishu_task",
  "feishu_calendar",
]);

const activeRuns = new Map(); // taskId -> { ac: AbortController, promise: Promise }
let onStateChangedCallback = null;
let customLlmForTest = null;
let customToolExecutorForTest = null;
let customNowForTest = null;
let runnerStopped = false;

export function setTaskRunnerBroadcastHook(fn) {
  onStateChangedCallback = typeof fn === "function" ? fn : null;
}

export function setTaskRunnerTestHooks({
  llmCompletion = null,
  toolExecutor = null,
  nowFn = null,
} = {}) {
  customLlmForTest = typeof llmCompletion === "function" ? llmCompletion : null;
  customToolExecutorForTest = typeof toolExecutor === "function" ? toolExecutor : null;
  customNowForTest = typeof nowFn === "function" ? nowFn : null;
}

function nowDate() {
  return customNowForTest ? new Date(customNowForTest()) : new Date();
}

function emitUpdate() {
  if (onStateChangedCallback) {
    try { onStateChangedCallback(); } catch {}
  }
}

function isInBeijingDnd(now = nowDate()) {
  const cfg = getZeusKv("chronos_config", { dndStart: "01:00", dndEnd: "08:30" }) || {};
  const startTotal = parseHmToMinutes(cfg.dndStart, 60);
  const endTotal = parseHmToMinutes(cfg.dndEnd, 510);
  const cur = getHomeClockParts(now).minutesOfDay;
  if (startTotal <= endTotal) {
    return cur >= startTotal && cur < endTotal;
  }
  return cur >= startTotal || cur < endTotal;
}

function generateBackgroundTaskId() {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const bytes = crypto.randomBytes(6);
    let suffix = "";
    for (let i = 0; i < 6; i += 1) {
      suffix += alphabet[bytes[i] % alphabet.length];
    }
    const candidate = `T-${suffix}`;
    const exists = zeusDb.prepare("SELECT 1 FROM tasks WHERE id = ?").get(candidate);
    if (!exists) return candidate;
  }
  return `T-${Date.now().toString(36).slice(-6).toLowerCase()}`;
}

export function normalizeBackgroundTaskId(rawId) {
  const trimmed = String(rawId || "").trim();
  if (!trimmed) return "";
  if (zeusDb.prepare("SELECT 1 FROM tasks WHERE id = ?").get(trimmed)) return trimmed;
  const m = trimmed.match(/^T-([a-zA-Z0-9_-]{3,24})$/i);
  if (!m) return "";
  const lower = `T-${m[1].toLowerCase()}`;
  if (zeusDb.prepare("SELECT 1 FROM tasks WHERE id = ?").get(lower)) return lower;
  return lower;
}

function parseTaskToolArgs(rawArgs) {
  if (rawArgs === undefined || rawArgs === null || rawArgs === "") {
    return { ok: true, argsObj: {} };
  }
  if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    return { ok: true, argsObj: rawArgs };
  }
  try {
    const parsed = JSON.parse(String(rawArgs));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "工具参数必须为 JSON 对象，请检查格式后重试" };
    }
    return { ok: true, argsObj: parsed };
  } catch {
    return { ok: false, error: "工具参数 JSON 不完整/被截断，请精简后重试" };
  }
}

function serializeBgToolOutput(toolName, toolOut) {
  const isLong = LONG_OUTPUT_TOOLS.has(toolName) || Boolean(parseMcpToolFunctionName(toolName));
  const cap = isLong ? 16000 : 3600;
  const raw = JSON.stringify(toolOut ?? {});
  if (raw.length <= cap) return raw;
  return `${raw.slice(0, cap)}\n...[truncated ${raw.length - cap} chars]`;
}

function buildInitialCheckpoint({ title, prompt, source }) {
  return {
    version: 1,
    nextStep: 0,
    pendingToolBatch: null,
    pendingWarrant: null,
    artifacts: [],
    toolTraces: [],
    llmMessages: [
      {
        role: "system",
        content: [
          "你是 OLYMPUS 万神总殿「I · ZEUS」后台异步长任务执行引擎。",
          "请按步骤严谨调用所需工具完成目标，使用洗练克制的现代中文输出结构化结论与实证依据。",
          "只读信息优先查证，高危终端或写入文件操作会由神盾 L3 敕书保护；不要嵌套创建新的后台任务。",
        ].join("\n"),
      },
      {
        role: "user",
        content: `【后台任务 · ${title}】（发起端: ${source}）\n${prompt}`,
      },
    ],
  };
}

function summarizeToolArgsString(rawArgStr, maxChars = 600) {
  const s = String(rawArgStr ?? "");
  if (s.length <= maxChars) return s;
  let keys = [];
  let lenSummary = {};
  try {
    const parsed = JSON.parse(s);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      keys = Object.keys(parsed).slice(0, 16);
      for (const k of keys) {
        const v = parsed[k];
        lenSummary[k] = typeof v === "string" ? `${v.length} chars` : typeof v;
      }
    }
  } catch {
    // non-JSON or huge raw text
  }
  return JSON.stringify({
    __compactedArgs: true,
    origChars: s.length,
    keys,
    fields: lenSummary,
    preview: s.slice(0, Math.max(80, Math.min(200, maxChars - 120))),
  });
}

function trimTextValue(val, maxChars) {
  const s = String(val ?? "");
  if (s.length <= maxChars) return s;
  return `${s.slice(0, maxChars)}\n...[checkpoint compacted ${s.length - maxChars} chars]`;
}

function trySerializeCheckpointWithinBudget(obj) {
  const json = JSON.stringify(obj);
  if (json.length <= MAX_CHECKPOINT_JSON_CHARS && Buffer.byteLength(json, "utf8") <= MAX_CHECKPOINT_JSON_CHARS) {
    return json;
  }
  return null;
}

/**
 * Object-level priority checkpoint compaction (NEVER slices raw JSON strings):
 * 1. Compress `pendingToolBatch.completedOutputs` large string values;
 * 2. Truncate oversized `tool_calls[*].function.arguments` (preserving param keys & lengths);
 * 3. Prune older middle `llmMessages` (always keeping initial system+user prompt, last 2 messages/turns,
 *    full `pendingWarrant`, and full `pendingToolBatch` skeleton);
 * 4. Iteratively tighten remaining text caps until guaranteed valid JSON <= 96 KB.
 */
export function compactCheckpointForStorage(cp) {
  const fast = trySerializeCheckpointWithinBudget(cp);
  if (fast) return fast;

  const cloneToolCalls = (tcs, argCap = null, protectedCallIds = null) => {
    if (!Array.isArray(tcs)) return undefined;
    return tcs.map((tc) => {
      const cid = tc?.id || "";
      const rawArgs = typeof tc?.function?.arguments === "string"
        ? tc.function.arguments
        : JSON.stringify(tc?.function?.arguments ?? {});
      const shouldCompact = argCap !== null && (!protectedCallIds || !protectedCallIds.has(cid));
      return {
        ...tc,
        function: tc?.function
          ? {
              ...tc.function,
              arguments: shouldCompact ? summarizeToolArgsString(rawArgs, argCap) : rawArgs,
            }
          : tc?.function,
      };
    });
  };

  const work = {
    version: cp?.version || 1,
    nextStep: Number(cp?.nextStep || 0),
    pendingWarrant: cp?.pendingWarrant ? { ...cp.pendingWarrant } : null,
    pendingToolBatch: cp?.pendingToolBatch
      ? {
          assistantMsg: cp.pendingToolBatch.assistantMsg
            ? {
                ...cp.pendingToolBatch.assistantMsg,
                content: String(cp.pendingToolBatch.assistantMsg.content || ""),
                tool_calls: cloneToolCalls(cp.pendingToolBatch.assistantMsg.tool_calls),
              }
            : null,
          completedOutputs: cp.pendingToolBatch.completedOutputs
            ? { ...cp.pendingToolBatch.completedOutputs }
            : {},
        }
      : null,
    artifacts: Array.isArray(cp?.artifacts) ? cp.artifacts.map((a) => ({ ...a })) : [],
    toolTraces: Array.isArray(cp?.toolTraces) ? cp.toolTraces.map((t) => ({ ...t })) : [],
    llmMessages: Array.isArray(cp?.llmMessages)
      ? cp.llmMessages.map((m) => ({
          ...m,
          ...(Array.isArray(m?.tool_calls) ? { tool_calls: cloneToolCalls(m.tool_calls) } : {}),
        }))
      : [],
  };

  // Step 1: Compress large string values in `pendingToolBatch.completedOutputs`
  if (work.pendingToolBatch?.completedOutputs) {
    for (const k of Object.keys(work.pendingToolBatch.completedOutputs)) {
      work.pendingToolBatch.completedOutputs[k] = trimTextValue(work.pendingToolBatch.completedOutputs[k], 2200);
    }
    const s1 = trySerializeCheckpointWithinBudget(work);
    if (s1) return s1;
  }

  // Step 2: Compact oversized `tool_calls` arguments in history & completed/huge pending calls
  const unexecutedIds = new Set();
  if (work.pendingToolBatch?.assistantMsg?.tool_calls) {
    const doneKeys = new Set(Object.keys(work.pendingToolBatch.completedOutputs || {}));
    const warrantCid = work.pendingWarrant?.toolCallId || "";
    for (const tc of work.pendingToolBatch.assistantMsg.tool_calls) {
      const cid = tc?.id || "";
      const argLen = String(tc?.function?.arguments || "").length;
      if (cid && !doneKeys.has(cid) && cid !== warrantCid && argLen <= 32000) {
        unexecutedIds.add(cid);
      }
    }
    work.pendingToolBatch.assistantMsg.tool_calls = cloneToolCalls(
      work.pendingToolBatch.assistantMsg.tool_calls,
      800,
      unexecutedIds
    );
  }
  work.llmMessages = work.llmMessages.map((m) => ({
    ...m,
    ...(Array.isArray(m.tool_calls) ? { tool_calls: cloneToolCalls(m.tool_calls, 600) } : {}),
  }));
  const s2 = trySerializeCheckpointWithinBudget(work);
  if (s2) return s2;

  // Step 3: Trim older `llmMessages` content & prune middle messages (keep first prompt + tail >= 2 messages)
  work.llmMessages = work.llmMessages.map((m, idx, arr) => {
    if (idx >= 2 && idx < arr.length - 2 && typeof m.content === "string") {
      return { ...m, content: trimTextValue(m.content, 1200) };
    }
    return m;
  });
  const s3a = trySerializeCheckpointWithinBudget(work);
  if (s3a) return s3a;

  if (work.llmMessages.length > 4) {
    const head = work.llmMessages.slice(0, 2);
    let tailStart = Math.max(2, work.llmMessages.length - 2);
    // Keep preceding assistant(tool_calls) paired if tail starts on a `tool` message
    while (tailStart > 2 && work.llmMessages[tailStart]?.role === "tool") {
      tailStart -= 1;
    }
    work.llmMessages = [...head, ...work.llmMessages.slice(tailStart)];
  }
  work.toolTraces = work.toolTraces.slice(-12).map((t) => ({
    ...t,
    summary: String(t?.summary || "").slice(0, 140),
  }));
  work.artifacts = work.artifacts.slice(-16);
  const s3b = trySerializeCheckpointWithinBudget(work);
  if (s3b) return s3b;

  // Step 4: Guaranteed-fit iterative tightening on remaining strings (never touches pendingWarrant or skeleton keys)
  for (const cap of [2400, 1200, 500, 200]) {
    if (work.pendingToolBatch?.completedOutputs) {
      for (const k of Object.keys(work.pendingToolBatch.completedOutputs)) {
        work.pendingToolBatch.completedOutputs[k] = trimTextValue(work.pendingToolBatch.completedOutputs[k], cap);
      }
    }
    if (work.pendingToolBatch?.assistantMsg) {
      work.pendingToolBatch.assistantMsg.content = trimTextValue(work.pendingToolBatch.assistantMsg.content, cap);
      work.pendingToolBatch.assistantMsg.tool_calls = cloneToolCalls(
        work.pendingToolBatch.assistantMsg.tool_calls,
        cap
      );
    }
    work.llmMessages = work.llmMessages.map((m, idx) => ({
      ...m,
      content: typeof m.content === "string"
        ? trimTextValue(m.content, idx === 0 ? Math.max(cap, 1200) : cap)
        : m.content,
      ...(Array.isArray(m.tool_calls) ? { tool_calls: cloneToolCalls(m.tool_calls, cap) } : {}),
    }));
    const candidate = trySerializeCheckpointWithinBudget(work);
    if (candidate) return candidate;
  }

  return JSON.stringify(work);
}

function loadCheckpoint(taskRow) {
  try {
    const parsed = JSON.parse(taskRow.checkpoint_json || "{}");
    if (parsed && Array.isArray(parsed.llmMessages) && parsed.llmMessages.length >= 2) {
      return {
        version: 1,
        nextStep: Number(parsed.nextStep || 0),
        pendingToolBatch: parsed.pendingToolBatch || null,
        pendingWarrant: parsed.pendingWarrant || null,
        artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts : [],
        toolTraces: Array.isArray(parsed.toolTraces) ? parsed.toolTraces : [],
        llmMessages: parsed.llmMessages,
      };
    }
  } catch {
    // fallback to fresh checkpoint
  }
  return buildInitialCheckpoint({
    title: taskRow.title,
    prompt: taskRow.prompt,
    source: taskRow.source || "mac",
  });
}

function saveCheckpointState(taskId, cp, { progress = null, stepCount = null, artifacts = null } = {}) {
  const nowIso = nowDate().toISOString();
  const cpJson = compactCheckpointForStorage(cp);
  const artJson = JSON.stringify(Array.isArray(artifacts) ? artifacts : (cp.artifacts || []));
  const fields = ["checkpoint_json = ?", "artifacts_json = ?", "updated_at = ?"];
  const vals = [cpJson, artJson, nowIso];
  if (typeof progress === "number") {
    fields.push("progress = ?");
    vals.push(Math.max(0, Math.min(100, Math.round(progress))));
  }
  if (typeof stepCount === "number") {
    fields.push("step_count = ?");
    vals.push(Math.max(0, Math.round(stepCount)));
  }
  vals.push(taskId);
  zeusDb.prepare(`UPDATE tasks SET ${fields.join(", ")} WHERE id = ?`).run(...vals);
}

function isAbortRequested(taskId, signal) {
  if (signal?.aborted) return true;
  const row = zeusDb.prepare("SELECT status, pause_requested, cancel_requested FROM tasks WHERE id = ?").get(taskId);
  if (!row) return true;
  return Boolean(
    Number(row.pause_requested) === 1 ||
    Number(row.cancel_requested) === 1 ||
    row.status === "paused" ||
    row.status === "cancelled"
  );
}

function finalizeAbortedTaskState(taskId) {
  const row = zeusDb.prepare("SELECT status, pause_requested, cancel_requested, error_text FROM tasks WHERE id = ?").get(taskId);
  if (!row) return "cancelled";
  const nowIso = nowDate().toISOString();
  if (Number(row.cancel_requested) === 1 || row.status === "cancelled") {
    zeusDb.prepare(`
      UPDATE tasks
      SET status = 'cancelled', pause_requested = 0, error_text = CASE WHEN error_text = '' THEN '已由用户取消终止' ELSE error_text END, updated_at = ?
      WHERE id = ?
    `).run(nowIso, taskId);
    emitUpdate();
    return "cancelled";
  }
  zeusDb.prepare(`
    UPDATE tasks
    SET status = 'paused', pause_requested = 0, error_text = CASE WHEN error_text = '' THEN '已暂停，回复「继续 ' || id || '」可从检查点续跑' ELSE error_text END, updated_at = ?
    WHERE id = ?
  `).run(nowIso, taskId);
  emitUpdate();
  return "paused";
}

async function deliverTaskCompletion({ taskId, finalStatus, summaryText, artifacts = [], toolTraces = [] }) {
  const row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  if (!row || row.status === "cancelled" || Number(row.cancel_requested) === 1) return;

  const now = nowDate();
  const nowIso = now.toISOString();
  const isDone = finalStatus === "done";
  const msgContent = isDone
    ? `【后台任务已完结 · ${taskId}】${row.title}\n\n${summaryText}`
    : `【后台任务未成 · ${taskId}】${row.title}\n异常：${summaryText}`;

  zeusDb.prepare(`
    INSERT INTO messages (source, role, content, tool_trace_json, attachments_json, created_at)
    VALUES ('zeus', 'assistant', ?, ?, ?, ?)
  `).run(
    msgContent,
    JSON.stringify(toolTraces.slice(-10)),
    JSON.stringify(artifacts),
    nowIso
  );
  emitUpdate();

  sendMacSystemNotification({
    title: isDone ? `后台任务已完结 · ${taskId}` : `后台任务异常 · ${taskId}`,
    subtitle: row.title,
    body: String(summaryText || "").slice(0, 120),
    wing: "throne",
  }).catch(() => {});

  if (Number(row.notify_feishu) === 1) {
    const inDnd = isInBeijingDnd(now);
    const feishuText = isDone
      ? `【后台任务已完结 · ${taskId}】${row.title}\n${String(summaryText || "").slice(0, 2600)}`
      : `【后台任务未成 · ${taskId}】${row.title}\n原因：${String(summaryText || "").slice(0, 600)}`;
    const idemKey = `task-done:${taskId}`;

    if (inDnd) {
      enqueueFeishuOutboxMessage(feishuText, { idempotencyKey: idemKey, nowMs: now.getTime() });
    } else {
      await sendFeishuTextMessage(feishuText, { idempotencyKey: idemKey, nowMs: now.getTime() }).catch(() => {});
    }

    // Deliver generated document/image artifacts at most once (respecting Beijing DND)
    const seenArtPaths = new Set();
    for (let i = 0; i < artifacts.length; i += 1) {
      const art = artifacts[i];
      if (!art?.path || art.alreadySentToFeishu || !fs.existsSync(art.path)) continue;
      if (seenArtPaths.has(art.path)) continue;
      seenArtPaths.add(art.path);
      const artKey = `task-done:${taskId}:art:${i}`;
      const isImg = art.type === "image";
      if (inDnd) {
        if (isImg) {
          enqueueFeishuImageOutboxMessage(art.path, { idempotencyKey: artKey, bypassDnd: false, nowMs: now.getTime() });
        } else {
          enqueueFeishuFileOutboxMessage(art.path, { idempotencyKey: artKey, bypassDnd: false, nowMs: now.getTime() });
        }
      } else if (isImg) {
        await sendFeishuImageMessage(art.path, { idempotencyKey: artKey, bypassDnd: false, nowMs: now.getTime() }).catch(() => {});
      } else {
        await sendFeishuFileMessage(art.path, { idempotencyKey: artKey, bypassDnd: false, nowMs: now.getTime() }).catch(() => {});
      }
    }
  }
}

async function executeToolBatchForTask({ taskId, source, cp, batch, ac }) {
  const assistantMsg = batch.assistantMsg;
  const completedMap = batch.completedOutputs && typeof batch.completedOutputs === "object"
    ? batch.completedOutputs
    : {};

  const toolHooks = {
    isBackgroundTask: true,
    signal: ac.signal,
    toolExecutorOverride: customToolExecutorForTest,
    sendFeishuImage: (absPath) => sendFeishuLocalMedia(absPath, "image"),
    onGeneratedAttachment: (att) => {
      if (att && (att.filename || att.fileName)) {
        cp.artifacts.push({
          type: att.type || "file",
          filename: att.filename || att.fileName,
          path: att.path || "",
          alreadySentToFeishu: Boolean(att.alreadySentToFeishu),
        });
      }
    },
    onWarrantCreated: async (w) => {
      emitUpdate();
      await sendFeishuTextMessage(
        `【后台任务 ${taskId} 触发神盾 L3 待准奏 · ${w.id}】\n• 事项：${w.title}\n• 指令：${w.commandPreview}\n• 评估：${w.impactScope}\n\n请先回复「准 ${w.id}」（或「驳 ${w.id}」），随后回复「继续 ${taskId}」恢复任务。`
      ).catch(() => {});
    },
  };

  for (const tc of assistantMsg.tool_calls || []) {
    if (isAbortRequested(taskId, ac.signal)) {
      finalizeAbortedTaskState(taskId);
      return { halted: true };
    }

    const callId = tc.id || `call_${cp.nextStep}`;
    if (completedMap[callId]) {
      continue;
    }

    const fnName = tc?.function?.name || "";
    if (fnName === "spawn_background_task" || fnName === "control_background_task") {
      completedMap[callId] = JSON.stringify({
        ok: false,
        error: "后台任务内部禁止递归创建或控制其他后台任务",
      });
      batch.completedOutputs = completedMap;
      saveCheckpointState(taskId, cp);
      continue;
    }

    const parsedArgs = parseTaskToolArgs(tc?.function?.arguments);
    if (!parsedArgs.ok) {
      completedMap[callId] = JSON.stringify({ ok: false, error: parsedArgs.error });
      batch.completedOutputs = completedMap;
      saveCheckpointState(taskId, cp);
      continue;
    }

    const fnArgs = parsedArgs.argsObj;
    const t0 = Date.now();
    let cacheHit = false;
    const toolOut = await executeZeusToolWithReceipt({
      taskId,
      source,
      toolName: fnName,
      argsObj: fnArgs,
      hooks: {
        ...toolHooks,
        onReceiptCacheHit: () => { cacheHit = true; },
      },
    });
    const elapsed = Date.now() - t0;

    const alreadyDispatched = Boolean(
      toolOut?.feishuDelivered ||
      toolOut?.sentToFeishu ||
      toolOut?.queuedForFeishu ||
      toolOut?.exportedDocument?.sentToFeishu ||
      toolOut?.exportedDocument?.queuedForFeishu
    );
    if (alreadyDispatched && cp.artifacts.length > 0) {
      const outFile = toolOut?.fileName || toolOut?.filename || toolOut?.exportedDocument?.fileName || "";
      for (let i = cp.artifacts.length - 1; i >= 0; i -= 1) {
        if (!outFile || cp.artifacts[i].filename === outFile) {
          cp.artifacts[i].alreadySentToFeishu = true;
          break;
        }
      }
    }

    // Check if high-risk L3 Aegis warrant suspended this background task
    if (toolOut?.suspendedForWarrant && toolOut.warrantId) {
      cp.pendingWarrant = {
        warrantId: toolOut.warrantId,
        toolCallId: callId,
        toolName: fnName,
      };
      cp.toolTraces.push({
        tool: fnName,
        summary: `触发 L3 敕书 ${toolOut.warrantId}，自动转暂停候批`,
        ms: elapsed,
      });
      batch.completedOutputs = completedMap;
      saveCheckpointState(taskId, cp);
      const nowIso = nowDate().toISOString();
      zeusDb.prepare(`
        UPDATE tasks
        SET status = 'paused',
            pause_requested = 0,
            error_text = ?,
            updated_at = ?
        WHERE id = ?
      `).run(`等待敕书 ${toolOut.warrantId} 审批后继续`, nowIso, taskId);
      emitUpdate();
      return { halted: true, suspendedForWarrant: true, warrantId: toolOut.warrantId };
    }

    if (isAbortRequested(taskId, ac.signal)) {
      // For non-cacheable side-effecting tools that already finished (!toolOut?.aborted), record output
      // in `completedOutputs` so resume NEVER replays side effects. For read-only cacheable tools,
      // `task_tool_receipts` (`status='ok'`) is already persisted and will replay from receipt cache on resume.
      if (!isReadOnlyCacheableToolCall(fnName, fnArgs) && !toolOut?.aborted) {
        completedMap[callId] = serializeBgToolOutput(fnName, toolOut);
        batch.completedOutputs = completedMap;
      }
      saveCheckpointState(taskId, cp);
      finalizeAbortedTaskState(taskId);
      return { halted: true };
    }

    cp.toolTraces.push({
      tool: fnName,
      summary: cacheHit
        ? "命中检查点回执缓存 (0 重复调用)"
        : (toolOut?.ok === false ? `异常: ${toolOut.error}` : "执毕回执已落库"),
      ms: elapsed,
      fromCache: cacheHit,
    });
    completedMap[callId] = serializeBgToolOutput(fnName, toolOut);
    batch.completedOutputs = completedMap;
    saveCheckpointState(taskId, cp);
  }

  // Commit full assistant + tool messages into checkpoint conversation history
  cp.llmMessages.push({
    role: "assistant",
    content: assistantMsg.content || "",
    tool_calls: assistantMsg.tool_calls,
  });
  for (const tc of assistantMsg.tool_calls || []) {
    const callId = tc.id || `call_${cp.nextStep}`;
    cp.llmMessages.push({
      role: "tool",
      tool_call_id: callId,
      content: completedMap[callId] || JSON.stringify({ ok: false, error: "missing_tool_output" }),
    });
  }
  cp.pendingToolBatch = null;
  cp.nextStep += 1;
  const nextProgress = Math.min(90, 15 + cp.nextStep * 14);
  saveCheckpointState(taskId, cp, { progress: nextProgress, stepCount: cp.nextStep });
  emitUpdate();
  return { halted: false };
}

async function runSingleTaskLoop(taskId, ac) {
  const row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  if (!row || Number(row.is_background) !== 1 || row.handoff_from === "outpost") return;

  const source = row.source || "mac";
  const cp = loadCheckpoint(row);
  const bgTools = getActiveZeusOpenAiTools({ excludeBackgroundControl: true });

  try {
    // 1. If resuming from an interrupted mid-step tool batch, finish/replay that batch first
    if (cp.pendingToolBatch && cp.pendingToolBatch.assistantMsg) {
      const batchRes = await executeToolBatchForTask({
        taskId,
        source,
        cp,
        batch: cp.pendingToolBatch,
        ac,
      });
      if (batchRes.halted) return;
    }

    let finalReply = "";
    const llmCall = customLlmForTest || callZeusChatCompletion;

    while (cp.nextStep < DEFAULT_MAX_TASK_STEPS) {
      if (isAbortRequested(taskId, ac.signal)) {
        finalizeAbortedTaskState(taskId);
        return;
      }

      const res = await llmCall({
        tier: "sovereign",
        messages: cp.llmMessages,
        tools: bgTools,
        maxTokens: 4096,
        signal: ac.signal,
        registerGlobalAbort: false,
        taskId,
        step: cp.nextStep,
      });

      if (isAbortRequested(taskId, ac.signal)) {
        finalizeAbortedTaskState(taskId);
        return;
      }

      if (!res?.toolCalls || res.toolCalls.length === 0) {
        finalReply = String(res?.content || "").trim() || "后台任务已执行完毕。";
        cp.toolTraces.push({
          tool: `Sovereign.${res?.modelUsed || "bg"}`,
          summary: `${Number(res?.latencyMs || 0)}ms`,
          ms: Number(res?.latencyMs || 0),
        });
        break;
      }

      cp.pendingToolBatch = {
        assistantMsg: {
          content: res.content || "",
          tool_calls: res.toolCalls,
        },
        completedOutputs: {},
      };
      saveCheckpointState(taskId, cp);

      const batchRes = await executeToolBatchForTask({
        taskId,
        source,
        cp,
        batch: cp.pendingToolBatch,
        ac,
      });
      if (batchRes.halted) return;
    }

    if (isAbortRequested(taskId, ac.signal)) {
      finalizeAbortedTaskState(taskId);
      return;
    }

    if (!finalReply) {
      finalReply = `后台多步任务已完成（共执行 ${cp.nextStep} 轮工具步骤）。`;
    }

    const nowIso = nowDate().toISOString();
    saveCheckpointState(taskId, cp, { progress: 100, stepCount: cp.nextStep, artifacts: cp.artifacts });
    zeusDb.prepare(`
      UPDATE tasks
      SET status = 'done',
          progress = 100,
          step_count = ?,
          result_summary = ?,
          artifacts_json = ?,
          error_text = '',
          updated_at = ?
      WHERE id = ? AND status <> 'cancelled'
    `).run(cp.nextStep, finalReply.slice(0, 600), JSON.stringify(cp.artifacts), nowIso, taskId);
    emitUpdate();

    await deliverTaskCompletion({
      taskId,
      finalStatus: "done",
      summaryText: finalReply,
      artifacts: cp.artifacts,
      toolTraces: cp.toolTraces,
    });
  } catch (err) {
    if (err?.aborted || err?.name === "AbortError" || isAbortRequested(taskId, ac.signal)) {
      finalizeAbortedTaskState(taskId);
      return;
    }
    const errMsg = String(err?.message || err).slice(0, 320);
    const nowIso = nowDate().toISOString();
    saveCheckpointState(taskId, cp);
    zeusDb.prepare(`
      UPDATE tasks
      SET status = 'failed',
          error_text = ?,
          result_summary = ?,
          updated_at = ?
      WHERE id = ? AND status <> 'cancelled'
    `).run(errMsg, `执行异常: ${errMsg.slice(0, 180)}`, nowIso, taskId);
    emitUpdate();

    await deliverTaskCompletion({
      taskId,
      finalStatus: "failed",
      summaryText: errMsg,
      artifacts: cp.artifacts,
      toolTraces: cp.toolTraces,
    });
  }
}

export function pumpTaskQueue() {
  if (runnerStopped) return;
  while (activeRuns.size < MAX_CONCURRENT_TASKS) {
    const nextRow = zeusDb.prepare(`
      SELECT id FROM tasks
      WHERE status = 'queued'
        AND is_background = 1
        AND cancel_requested = 0
        AND pause_requested = 0
        AND (handoff_from IS NULL OR handoff_from <> 'outpost')
      ORDER BY created_at ASC, rowid ASC
      LIMIT 1
    `).get();
    if (!nextRow) break;
    if (activeRuns.has(nextRow.id)) break;

    const nowIso = nowDate().toISOString();
    const claim = zeusDb.prepare(`
      UPDATE tasks
      SET status = 'running',
          progress = CASE WHEN progress < 10 THEN 10 ELSE progress END,
          error_text = '',
          updated_at = ?
      WHERE id = ? AND status = 'queued' AND is_background = 1 AND cancel_requested = 0
    `).run(nowIso, nextRow.id);
    if (claim.changes !== 1) continue;

    const ac = new AbortController();
    const taskId = nextRow.id;
    const promise = Promise.resolve()
      .then(() => runSingleTaskLoop(taskId, ac))
      .finally(() => {
        activeRuns.delete(taskId);
        emitUpdate();
        queueMicrotask(() => pumpTaskQueue());
      });
    activeRuns.set(taskId, { ac, promise });
    emitUpdate();
  }
}

/**
 * Spawn a new background task (`T-<6alnum>`) and return immediately without blocking caller.
 */
export function spawnBackgroundTask({
  title = "",
  prompt = "",
  source = "mac",
  notifyFeishu = true,
} = {}) {
  const cleanPrompt = String(prompt || title || "").trim();
  if (!cleanPrompt) {
    return { ok: false, error: "后台任务指令内容不能为空" };
  }
  const cleanTitle = String(title || cleanPrompt.slice(0, 42)).trim().slice(0, 80);
  const cleanSource = String(source || "mac").trim().slice(0, 32) || "mac";
  const taskId = generateBackgroundTaskId();
  const nowIso = nowDate().toISOString();
  const initialCp = buildInitialCheckpoint({
    title: cleanTitle,
    prompt: cleanPrompt,
    source: cleanSource,
  });

  zeusDb.prepare(`
    INSERT INTO tasks (
      id, title, prompt, source, target_realm, status, progress, step_count,
      result_summary, handoff_from, checkpoint_json, artifacts_json,
      cancel_requested, pause_requested, notify_feishu, error_text, is_background, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'mac', 'queued', 0, 0, '', '', ?, '[]', 0, 0, ?, '', 1, ?, ?)
  `).run(
    taskId,
    cleanTitle,
    cleanPrompt,
    cleanSource,
    compactCheckpointForStorage(initialCp),
    notifyFeishu ? 1 : 0,
    nowIso,
    nowIso
  );

  emitUpdate();
  queueMicrotask(() => pumpTaskQueue());

  const activeCount = activeRuns.size;
  return {
    ok: true,
    taskId,
    title: cleanTitle,
    status: activeCount < MAX_CONCURRENT_TASKS ? "queued_starting" : "queued",
    notifyFeishu: Boolean(notifyFeishu),
    note: `后台长任务 ${taskId} 已入列（最多并发 ${MAX_CONCURRENT_TASKS} 项），可随时发送「看任务」「暂停 ${taskId}」「继续 ${taskId}」或「取消 ${taskId}」。`,
  };
}

export function pauseTask(rawTaskId) {
  const taskId = normalizeBackgroundTaskId(rawTaskId);
  if (!taskId) return { ok: false, error: "无效的任务编号（格式如 T-k7m2p9）" };

  const row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  if (!row) return { ok: false, error: `未找到后台任务 ${taskId}` };
  if (row.handoff_from === "outpost" || row.status === "pending_review") {
    return { ok: false, code: "HANDOFF_ISOLATED", error: "永昼哨所移交事项不支持作为后台任务暂停" };
  }
  if (Number(row.is_background) !== 1) {
    return { ok: false, code: "FOREGROUND_TASK_ISOLATED", error: `任务 ${taskId} 为前台即时对话记录，不支持后台暂停` };
  }
  if (row.status === "paused") {
    return { ok: true, taskId, status: "paused", alreadyPaused: true };
  }
  if (row.status !== "running" && row.status !== "queued") {
    return { ok: false, error: `任务 ${taskId} 当前处于 ${row.status} 状态，无法暂停` };
  }

  const nowIso = nowDate().toISOString();
  const running = activeRuns.get(taskId);
  zeusDb.prepare(`
    UPDATE tasks
    SET pause_requested = 1,
        status = 'paused',
        error_text = CASE WHEN error_text = '' THEN '已暂停，回复「继续 ' || id || '」可从检查点恢复' ELSE error_text END,
        updated_at = ?
    WHERE id = ? AND is_background = 1
  `).run(nowIso, taskId);

  if (running?.ac) {
    try { running.ac.abort(new Error("TASK_PAUSED")); } catch {}
  } else {
    zeusDb.prepare("UPDATE tasks SET pause_requested = 0 WHERE id = ? AND is_background = 1").run(taskId);
  }
  emitUpdate();
  return { ok: true, taskId, status: "paused", title: row.title };
}

export async function resumeTask(rawTaskId) {
  const taskId = normalizeBackgroundTaskId(rawTaskId);
  if (!taskId) return { ok: false, error: "无效的任务编号（格式如 T-k7m2p9）" };

  const initialRow = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  if (!initialRow) return { ok: false, error: `未找到后台任务 ${taskId}` };
  if (initialRow.handoff_from === "outpost" || initialRow.status === "pending_review") {
    return {
      ok: false,
      code: "HANDOFF_ISOLATED",
      error: "永昼哨所移交事项（pending_review）必须由人工确认接收，禁止后台执行器直接拉起",
    };
  }
  if (Number(initialRow.is_background) !== 1) {
    return {
      ok: false,
      code: "FOREGROUND_TASK_ISOLATED",
      error: `任务 ${taskId} 为前台即时对话记录，禁止注入后台任务队列`,
    };
  }
  if (initialRow.status !== "paused") {
    return { ok: false, error: `仅允许从 paused 状态恢复（当前状态: ${initialRow.status}）` };
  }

  // Wait a tick if the previous abort cleanup is still tearing down in activeRuns
  const lingering = activeRuns.get(taskId);
  if (lingering?.promise) {
    await lingering.promise.catch(() => {});
  }

  // Re-read row from SQLite after awaiting lingering cleanup to guard against concurrent cancel/state changes
  const row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  if (!row || Number(row.is_background) !== 1 || row.handoff_from === "outpost") {
    return { ok: false, error: `未找到可恢复的后台任务 ${taskId}` };
  }
  if (row.status !== "paused" || Number(row.cancel_requested) === 1) {
    return { ok: false, error: `任务 ${taskId} 状态已变更为 ${row.status}，未能恢复` };
  }

  const cp = loadCheckpoint(row);
  if (cp.pendingWarrant?.warrantId) {
    const w = zeusDb.prepare("SELECT * FROM warrants WHERE id = ?").get(cp.pendingWarrant.warrantId);
    if (w && (w.status === "pending" || w.status === "executing")) {
      return {
        ok: false,
        code: w.status === "executing" ? "WARRANT_EXECUTING" : "AWAITING_WARRANT",
        warrantId: w.id,
        error: w.status === "executing"
          ? `高危敕书 ${w.id} 正在执行中，请待其执毕后再继续任务 ${taskId}`
          : `任务 ${taskId} 正在等待高危敕书 ${w.id} 审批，请先准奏（「准 ${w.id}」）或驳回（「驳 ${w.id}」）后再继续`,
      };
    }
    // Fold completed/dismissed warrant result into the suspended tool batch
    if (cp.pendingToolBatch?.assistantMsg) {
      cp.pendingToolBatch.completedOutputs = cp.pendingToolBatch.completedOutputs || {};
      cp.pendingToolBatch.completedOutputs[cp.pendingWarrant.toolCallId] = JSON.stringify({
        ok: w?.status === "approved",
        warrantId: cp.pendingWarrant.warrantId,
        warrantStatus: w?.status || "unknown",
        executionResult: w?.execution_result || "敕书状态未知",
      });
    }
    cp.pendingWarrant = null;
    saveCheckpointState(taskId, cp);
  }

  const nowIso = nowDate().toISOString();
  const upd = zeusDb.prepare(`
    UPDATE tasks
    SET status = 'queued',
        pause_requested = 0,
        cancel_requested = 0,
        error_text = '',
        updated_at = ?
    WHERE id = ? AND status = 'paused' AND is_background = 1 AND cancel_requested = 0
  `).run(nowIso, taskId);
  if (upd.changes !== 1) {
    return { ok: false, error: `任务 ${taskId} 状态已变更，恢复未生效` };
  }

  emitUpdate();
  queueMicrotask(() => pumpTaskQueue());
  return { ok: true, taskId, status: "queued", title: row.title };
}

export function cancelTask(rawTaskId) {
  const taskId = normalizeBackgroundTaskId(rawTaskId);
  if (!taskId) return { ok: false, error: "无效的任务编号（格式如 T-k7m2p9）" };

  const row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId);
  if (!row) return { ok: false, error: `未找到后台任务 ${taskId}` };
  if (row.handoff_from === "outpost" || row.status === "pending_review") {
    return { ok: false, code: "HANDOFF_ISOLATED", error: "永昼哨所移交事项请通过移交确认条处理，不支持取消后台任务" };
  }
  if (Number(row.is_background) !== 1) {
    return { ok: false, code: "FOREGROUND_TASK_ISOLATED", error: `任务 ${taskId} 为前台即时对话记录，不支持后台取消` };
  }
  if (row.status === "cancelled") {
    return { ok: true, taskId, status: "cancelled", alreadyCancelled: true };
  }
  if (row.status === "done" || row.status === "completed") {
    return { ok: false, error: `任务 ${taskId} 已完结，无需取消` };
  }

  const nowIso = nowDate().toISOString();
  zeusDb.prepare(`
    UPDATE tasks
    SET cancel_requested = 1,
        pause_requested = 0,
        status = 'cancelled',
        error_text = '已由用户取消终止',
        updated_at = ?
    WHERE id = ? AND is_background = 1
  `).run(nowIso, taskId);

  const running = activeRuns.get(taskId);
  if (running?.ac) {
    try { running.ac.abort(new Error("TASK_CANCELLED")); } catch {}
  }
  emitUpdate();
  return { ok: true, taskId, status: "cancelled", title: row.title };
}

export function listBackgroundTasks({ limit = 12 } = {}) {
  const safeLimit = Math.max(1, Math.min(30, Number(limit) || 12));
  const rows = zeusDb.prepare(`
    SELECT id, title, prompt, source, status, progress, step_count,
           result_summary, handoff_from, artifacts_json, notify_feishu,
           error_text, is_background, created_at, updated_at
    FROM tasks
    WHERE is_background = 1
      AND (handoff_from IS NULL OR handoff_from <> 'outpost')
      AND status <> 'pending_review'
    ORDER BY
      CASE status
        WHEN 'running' THEN 0
        WHEN 'queued' THEN 1
        WHEN 'paused' THEN 2
        ELSE 3
      END,
      updated_at DESC
    LIMIT ?
  `).all(safeLimit);

  return rows.map((r) => {
    let artifacts = [];
    try { artifacts = JSON.parse(r.artifacts_json || "[]"); } catch { artifacts = []; }
    return { ...r, artifacts };
  });
}

export function formatBackgroundTasksMarkdown(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return "【后台长任务台账】当前无运行中或历史后台任务。";
  }
  const statusMap = {
    running: "运行中",
    queued: "排队中",
    paused: "已暂停",
    done: "已完成",
    completed: "已完成",
    failed: "失败",
    cancelled: "已取消",
  };
  const lines = [`【后台长任务台账 · 共 ${tasks.length} 项】`];
  for (const tk of tasks) {
    const st = statusMap[tk.status] || tk.status;
    const errSuffix = tk.error_text ? ` — ${tk.error_text}` : (tk.result_summary ? ` — ${String(tk.result_summary).slice(0, 80)}` : "");
    lines.push(`• ${tk.id} [${st} · ${Number(tk.progress || 0)}% · ${Number(tk.step_count || 0)}步] ${tk.title}${errSuffix}`);
  }
  lines.push("指令：「暂停 T-xxx」「继续 T-xxx」「取消 T-xxx」");
  return lines.join("\n");
}

export async function controlBackgroundTask({ action = "list", taskId = "" } = {}) {
  const act = String(action || "list").trim().toLowerCase();
  if (act === "list") {
    const tasks = listBackgroundTasks({ limit: 12 });
    return { ok: true, count: tasks.length, tasks };
  }
  if (act === "status") {
    const normId = normalizeBackgroundTaskId(taskId);
    if (!normId) return { ok: false, error: "请提供任务编号 T-xxxxxx" };
    const row = zeusDb.prepare("SELECT * FROM tasks WHERE id = ? AND is_background = 1").get(normId);
    if (!row) return { ok: false, error: `未找到后台任务 ${normId}` };
    let artifacts = [];
    try { artifacts = JSON.parse(row.artifacts_json || "[]"); } catch { artifacts = []; }
    return { ok: true, task: { ...row, artifacts } };
  }
  if (act === "pause") return pauseTask(taskId);
  if (act === "resume") return resumeTask(taskId);
  if (act === "cancel") return cancelTask(taskId);
  return { ok: false, error: `未知任务控制操作: ${act}` };
}

export function initTaskRunner() {
  runnerStopped = false;
  const recovered = recoverInterruptedRunningTasksOnBoot();
  pumpTaskQueue();
  return { recovered };
}

export async function shutdownTaskRunner() {
  runnerStopped = true;
  const waiters = [];
  for (const [taskId, entry] of activeRuns.entries()) {
    zeusDb.prepare("UPDATE tasks SET pause_requested = 1 WHERE id = ? AND status = 'running'").run(taskId);
    try { entry.ac.abort(new Error("ENGINE_SHUTDOWN")); } catch {}
    if (entry.promise) waiters.push(entry.promise.catch(() => {}));
  }
  await Promise.all(waiters);
}

export async function waitForActiveBackgroundTasksForTest(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
    const pendingQueued = zeusDb.prepare(`
      SELECT COUNT(*) AS c FROM tasks
      WHERE status = 'queued' AND is_background = 1 AND cancel_requested = 0 AND pause_requested = 0
        AND (handoff_from IS NULL OR handoff_from <> 'outpost')
    `).get().c;
    if (activeRuns.size === 0 && pendingQueued === 0) return true;
  }
  return false;
}

registerBackgroundTaskToolBridge({
  spawnBackgroundTask,
  controlBackgroundTask,
});
