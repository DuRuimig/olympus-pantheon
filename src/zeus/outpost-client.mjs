import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { mergeQueue } from "./outpost-sync.mjs";

const LOCAL_TUNNEL_ENDPOINT = "http://127.0.0.1:17886";

function makeError(message, { code = "OUTPOST_ERROR", transport = false, status = 0, revokeLease = false } = {}) {
  const err = new Error(message);
  err.code = code;
  err.transport = transport;
  err.status = status;
  err.revokeLease = revokeLease;
  return err;
}

export function macOutpost({
  db,
  config,
  save,
  start,
  stop,
  updated = () => {},
  getHeartbeatPayload = null,
  onHeartbeatGranted = null,
  clock = Date.now,
  request = fetch,
  openTunnel = spawn,
  leaseMs = 60000,
  heartbeatIntervalMs = 20000,
  requestTimeoutMs = 5000,
  retryDelaysMs = [3000, 6000],
  tunnelRebuildAfterFailures = 2,
  leaseSafetyMarginMs = 4000,
  persistIntervalMs = 5 * 60_000,
  tunnelPollAttempts = 25,
  tunnelPollIntervalMs = 240,
}) {
  let deadline = 0;
  let guardTimer = null;
  let heartbeatTimer = null;
  let retryTimer = null;
  let tunnel = null;
  let heartbeatFlight = null;
  let drainFlight = null;
  let closed = false;
  let stopped = null;
  let paired = Boolean(config?.()?.pairedWithLA || config?.()?.enabled);
  let needsStop = true;
  let consecutiveTransportFailures = 0;
  let retryAttempt = 0;
  let stopFailureCount = 0;
  let lastPersistedAt = 0;
  let lastPersistedStateCode = "";
  let lastPersistedStatusText = "";

  const liveState = {
    stateCode: paired ? "lease_expired" : "standalone",
    statusText: paired ? "哨所等待同步" : "Mac 本殿独立执政中（填 VPS 即刻激活合盖永昼接管）",
    lastSyncAt: null,
    lastLatencyMs: null,
    leaseExpiresAt: null,
    lastError: "",
    aiStudioReady: false,
    aiStudioModel: "gemini-2.5-flash",
    aiStudioMaskedKey: "",
    aiDailyLastDay: "",
    aiDailyInFlightDay: "",
    aiDailyGeneratedAt: "",
    aiDailyConfigHash: "",
  };

  function effectiveSafetyMargin() {
    return Math.min(leaseSafetyMarginMs, Math.floor(leaseMs * 0.1));
  }

  function allowed() {
    if (closed) return false;
    if (!paired) return true;
    if (needsStop) return false;
    return deadline > 0 && clock() < deadline - effectiveSafetyMargin();
  }

  function recordState({
    stateCode,
    statusText,
    lastSyncAt = liveState.lastSyncAt,
    lastLatencyMs = liveState.lastLatencyMs,
    lastError = "",
    extraSave = null,
    forcePersist = false,
  }) {
    const now = clock();
    liveState.stateCode = stateCode;
    liveState.statusText = statusText;
    liveState.lastSyncAt = lastSyncAt;
    liveState.lastLatencyMs = lastLatencyMs;
    liveState.leaseExpiresAt = deadline > 0 ? new Date(deadline).toISOString() : null;
    liveState.lastError = lastError;

    const stateChanged = stateCode !== lastPersistedStateCode || statusText !== lastPersistedStatusText;
    const duePeriodic = stateCode === "standby" && now - lastPersistedAt >= persistIntervalMs;

    if (forcePersist || stateChanged || duePeriodic) {
      lastPersistedAt = now;
      lastPersistedStateCode = stateCode;
      lastPersistedStatusText = statusText;
      save({
        ...(extraSave || {}),
        statusText,
        lastSyncAt,
        lastLatencyMs,
      });
    }
  }

  function teardownOwnTunnel() {
    const p = tunnel;
    tunnel = null;
    if (p) {
      try {
        p.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }

  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  async function suspend() {
    deadline = 0;
    liveState.leaseExpiresAt = null;
    clearTimeout(guardTimer);
    guardTimer = null;
    needsStop = true;
    if (!stopped) {
      stopped = Promise.resolve()
        .then(() => stop())
        .then(() => {
          needsStop = false;
          stopFailureCount = 0;
        })
        .catch((err) => {
          needsStop = true;
          stopFailureCount += 1;
          recordState({
            stateCode: "stop_failed",
            statusText: "飞书停机确认失败，保守锁定中",
            lastLatencyMs: null,
            lastError: String(err?.message || err).slice(0, 160),
          });
          throw err;
        })
        .finally(() => {
          stopped = null;
        });
    }
    return stopped;
  }

  function arm() {
    clearTimeout(guardTimer);
    if (closed || !paired) return;
    const margin = effectiveSafetyMargin();
    const remain = deadline > 0 ? deadline - margin - clock() : 0;
    const delay = deadline > 0 ? Math.min(1500, Math.max(1, remain)) : 1500;
    guardTimer = setTimeout(() => {
      if (allowed()) {
        arm();
        return;
      }
      if (liveState.stateCode === "standby") {
        recordState({
          stateCode: "lease_expired",
          statusText: "哨所租约已过期，暂停本机飞书待续租",
          lastLatencyMs: null,
        });
        updated();
      }
      suspend().catch(() => {
        updated();
        if (!closed && needsStop && stopFailureCount <= 3) arm();
      });
    }, delay);
    guardTimer.unref?.();
  }

  async function tunnelUp() {
    if (tunnel) return;
    const p = openTunnel(
      "/usr/bin/ssh",
      [
        "-NT",
        "-o", "BatchMode=yes",
        "-o", "StrictHostKeyChecking=yes",
        "-o", "UpdateHostKeys=no",
        "-o", "ExitOnForwardFailure=yes",
        "-o", "ConnectTimeout=5",
        "-o", "ServerAliveInterval=10",
        "-o", "ServerAliveCountMax=2",
        "-o", "ControlPath=none",
        "-L", "127.0.0.1:17886:127.0.0.1:17886",
        String(config?.()?.sshHost || process.env.ZEUS_OUTPOST_SSH_HOST || "olympus-outpost").trim() || "olympus-outpost",
      ],
      { stdio: "ignore" }
    );
    tunnel = p;
    const reset = () => {
      if (tunnel === p) tunnel = null;
    };
    p.on?.("error", reset);
    p.once?.("close", reset);

    // A failed bind never authorizes an existing process on that port.
    for (let n = 0; n < tunnelPollAttempts; n += 1) {
      await new Promise((r) => setTimeout(r, tunnelPollIntervalMs));
      if (tunnel !== p || closed) {
        throw makeError("SSH 隧道未就绪", { code: "TUNNEL_CLOSED", transport: true });
      }
      try {
        const r = await request(`${LOCAL_TUNNEL_ENDPOINT}/api/outpost/health`, {
          signal: AbortSignal.timeout(900),
          redirect: "error",
        });
        if (r.status === 401 && tunnel === p) return;
      } catch {
        // retry probe until ready
      }
    }
    teardownOwnTunnel();
    throw makeError("SSH 隧道握手超时", { code: "TUNNEL_UNREACHABLE", transport: true });
  }

  async function callOutpostApi(endpoint, token, route, body, sameFn, timeoutOverrideMs = null) {
    if (sameFn && !sameFn()) {
      throw makeError("哨所配置已变更", { code: "STALE_PAIRING", transport: false });
    }
    if (endpoint === LOCAL_TUNNEL_ENDPOINT && !tunnel) {
      throw makeError("本地 SSH 隧道未建立", { code: "TUNNEL_MISSING", transport: true });
    }
    let r;
    try {
      r = await request(`${endpoint}/api/outpost/${route}`, {
        method: body !== undefined ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutOverrideMs || requestTimeoutMs),
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw makeError(String(err?.message || err || "outpost transport error"), {
        code: err?.name === "TimeoutError" || err?.name === "AbortError" ? "REQUEST_TIMEOUT" : "TRANSPORT_ERROR",
        transport: true,
      });
    }
    let json = null;
    try {
      json = await r.json();
    } catch {
      json = null;
    }
    if (!r.ok) {
      const code = r.status === 401 || r.status === 403
        ? "OUTPOST_AUTH_ERROR"
        : r.status === 404
          ? "OUTPOST_ENDPOINT_NOT_FOUND"
          : "OUTPOST_HTTP_ERROR";
      const revokeLease = r.status === 401 || r.status === 403 || r.status === 404 || r.status === 409;
      throw makeError(json?.error || `outpost HTTP ${r.status}`, {
        code,
        transport: false,
        status: r.status,
        revokeLease,
      });
    }
    return json || {};
  }

  function scheduleQuickRetry() {
    clearRetryTimer();
    if (closed || !config().enabled) return;
    if (retryAttempt >= retryDelaysMs.length) return;
    const waitMs = retryDelaysMs[retryAttempt];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      runPulse().catch(() => {});
    }, waitMs);
    retryTimer.unref?.();
  }

  function triggerDrain(c, endpoint, sameFn) {
    if (drainFlight || closed) return drainFlight;
    drainFlight = (async () => {
      let changed = false;
      try {
        for (let batch = 0; batch < 8 && deadline - clock() > 16000; batch += 1) {
          if (!sameFn() || !allowed()) break;
          const res = await callOutpostApi(endpoint, c.token, "drain", undefined, sameFn);
          const items = Array.isArray(res?.items) ? res.items : [];
          if (!sameFn() || !allowed()) break;
          const ids = mergeQueue(db, items);
          if (!ids.length) break;
          changed = true;
          await callOutpostApi(endpoint, c.token, "ack", { ids }, sameFn);
          if (ids.length < 40) break;
        }
      } catch {
        // Drain error must never block or tear down an active heartbeat lease; retried on next heartbeat.
      } finally {
        drainFlight = null;
        if (changed && !closed) updated();
      }
    })();
    return drainFlight;
  }

  async function doPulse() {
    const c = config();
    if (!c.enabled) {
      clearRetryTimer();
      if (paired || c.pairedWithLA) {
        paired = true;
        try {
          await suspend();
        } catch {
          // Preserve stop_failed state; never overwrite stop failure with normal "paused".
          updated();
          return;
        }
        recordState({
          stateCode: "paused",
          statusText: "哨所同步已暂停（仍保留配对锁定）",
          lastLatencyMs: null,
        });
        return;
      }
      if (needsStop) {
        needsStop = false;
        recordState({
          stateCode: "standalone",
          statusText: "Mac 本殿独立执政中（填 VPS 即刻激活合盖永昼接管）",
          lastLatencyMs: null,
        });
        await start(allowed);
      }
      return;
    }

    if (!paired) {
      paired = true;
      needsStop = true;
    }

    // Re-evaluate lease after sleep/wake or initial startup; if expired, stop consumer before proceeding.
    if (needsStop || stopped || (deadline > 0 && clock() >= deadline - effectiveSafetyMargin())) {
      try {
        await suspend();
      } catch {
        // Stop failed: refuse to proceed with lease acquisition/handover while consumer state is uncertain.
        return;
      }
    }

    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    const same = () => {
      const n = config();
      return !closed && Boolean(n.enabled) && n.endpointUrl === c.endpointUrl && n.token === c.token;
    };

    const validEndpoint = endpoint === LOCAL_TUNNEL_ENDPOINT || (!c.pairedWithLA && endpoint.startsWith("https://"));
    if (!c.token || !validEndpoint) {
      try {
        await suspend();
      } catch {
        updated();
        return;
      }
      recordState({
        stateCode: "config_invalid",
        statusText: "哨所配置或令牌无效，已锁定停发",
        lastLatencyMs: null,
        lastError: "invalid_outpost_config",
      });
      return;
    }

    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }

      const sent = clock();
      const hbPayload = typeof getHeartbeatPayload === "function" ? (getHeartbeatPayload() || {}) : {};
      const reply = await callOutpostApi(endpoint, c.token, "heartbeat", hbPayload, same);
      const rttMs = Math.max(0, clock() - sent);

      // Any valid HTTP response proves tunnel transport is healthy
      consecutiveTransportFailures = 0;

      if (
        !same() ||
        reply.mode !== "standby" ||
        reply.feishuOnline !== false ||
        reply.leaseMs !== leaseMs ||
        rttMs >= 10000
      ) {
        throw makeError("远端已在线或明确拒绝授予独占租约", {
          code: "NO_GRANT",
          transport: false,
          revokeLease: true,
        });
      }
      if (stopped) await stopped;
      if (!same() || needsStop) {
        throw makeError("本机消费者停机状态未就绪", {
          code: "STALE_SESSION",
          transport: false,
          revokeLease: true,
        });
      }

      deadline = sent + leaseMs;
      retryAttempt = 0;
      clearRetryTimer();
      arm();
      if (!allowed()) {
        throw makeError("租约即时过期", {
          code: "LEASE_EXPIRED",
          transport: false,
          revokeLease: true,
        });
      }

      if (typeof reply.aiStudioReady === "boolean") liveState.aiStudioReady = reply.aiStudioReady;
      if (typeof reply.aiStudioModel === "string" && reply.aiStudioModel) liveState.aiStudioModel = reply.aiStudioModel;
      if (typeof reply.aiStudioMaskedKey === "string") liveState.aiStudioMaskedKey = reply.aiStudioMaskedKey;
      if (typeof reply.aiDailyLastDay === "string") liveState.aiDailyLastDay = reply.aiDailyLastDay;
      if (typeof reply.aiDailyInFlightDay === "string") liveState.aiDailyInFlightDay = reply.aiDailyInFlightDay;
      if (typeof reply.aiDailyGeneratedAt === "string") liveState.aiDailyGeneratedAt = reply.aiDailyGeneratedAt;
      if (typeof reply.aiDailyConfigHash === "string") liveState.aiDailyConfigHash = reply.aiDailyConfigHash;

      const prevCode = liveState.stateCode;
      recordState({
        stateCode: "standby",
        statusText: "哨所待命",
        lastSyncAt: new Date(clock()).toISOString(),
        lastLatencyMs: rttMs,
        lastError: "",
      });

      if (typeof onHeartbeatGranted === "function" && same() && allowed()) {
        try {
          await onHeartbeatGranted(reply);
        } catch {
          // Never interrupt heartbeat lease activation on secondary sync callback error
        }
      }

      if (same() && allowed()) {
        await start(allowed);
      }
      if (prevCode !== "standby") {
        updated();
      }

      // Run drain/ack asynchronously outside heartbeat lock so backlog sync NEVER blocks the next renewal!
      if (Number(reply.pending || 0) > 0 && same() && allowed()) {
        triggerDrain(c, endpoint, same);
      }
    } catch (err) {
      if (closed) return;
      if (err?.transport) {
        consecutiveTransportFailures += 1;
        if (endpoint === LOCAL_TUNNEL_ENDPOINT && consecutiveTransportFailures >= tunnelRebuildAfterFailures) {
          teardownOwnTunnel();
          consecutiveTransportFailures = 0;
        }
      } else {
        // Auth / URL / 4xx / business errors must NEVER trigger pointless SSH rebuild loops
        consecutiveTransportFailures = 0;
      }

      // Distinguish transient network failures (may keep valid old lease for bounded retry)
      // from explicit lease denial / remote online / auth revocation (MUST revoke immediately & stop).
      const mustRevoke = Boolean(err?.revokeLease) || !same();
      if (mustRevoke) {
        deadline = 0;
        liveState.leaseExpiresAt = null;
      }

      const stillAllowed = !mustRevoke && same() && allowed();
      if (!stillAllowed) {
        try {
          await suspend();
        } catch {
          // Stop failed: MUST retain stop_failed state and never overwrite with retry/lease_expired.
          updated();
          return;
        }
      }

      if (same()) {
        const nextCode = stillAllowed
          ? "retry"
          : (err?.code === "NO_GRANT" ? "lease_revoked" : "lease_expired");
        const nextText = stillAllowed
          ? "哨所同步重试中"
          : (err?.code === "NO_GRANT" ? "远端已在线或拒绝授租，本机飞书已停机" : "哨所同步失败（租约失效）");
        recordState({
          stateCode: nextCode,
          statusText: nextText,
          lastLatencyMs: null,
          lastError: String(err?.message || err).slice(0, 160),
        });
        updated();
        // Only transient transport / 5xx failures trigger quick retries (3s -> 6s)
        if (err?.transport || err?.code === "OUTPOST_HTTP_ERROR") {
          scheduleQuickRetry();
        }
      }
    }
  }

  function runPulse() {
    if (closed) return Promise.resolve();
    if (!heartbeatFlight) {
      heartbeatFlight = doPulse().finally(() => {
        heartbeatFlight = null;
      });
    }
    return heartbeatFlight;
  }

  function startLoop() {
    if (closed) return;
    if (!heartbeatTimer) {
      heartbeatTimer = setInterval(() => {
        runPulse().catch(() => {});
      }, heartbeatIntervalMs);
      heartbeatTimer.unref?.();
    }
    runPulse().catch(() => {});
  }

  async function pauseSync() {
    clearRetryTimer();
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    paired = true;
    try {
      await suspend();
    } catch (err) {
      // NEVER swallow real stop errors; preserve paired lock & stop_failed state!
      save({
        enabled: false,
        pairedWithLA: true,
        statusText: liveState.statusText,
        lastLatencyMs: null,
      });
      updated();
      return {
        ok: false,
        paused: false,
        pairedWithLA: true,
        code: err?.code || "FEISHU_STOP_FAILED",
        error: String(err?.message || err),
      };
    }
    teardownOwnTunnel();
    recordState({
      stateCode: "paused",
      statusText: "哨所同步已暂停（仍保留配对锁定）",
      lastLatencyMs: null,
      extraSave: { enabled: false, pairedWithLA: true },
      forcePersist: true,
    });
    updated();
    return { ok: true, paused: true, pairedWithLA: true };
  }

  async function unpair() {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");

    // Already completely unpaired standalone mode
    if (!paired && !c.pairedWithLA && !endpoint) {
      recordState({
        stateCode: "unpaired",
        statusText: "Mac 本殿独立执政中",
        lastSyncAt: null,
        lastLatencyMs: null,
        extraSave: { enabled: false, pairedWithLA: false, endpointUrl: "", sharedTokenEnc: "" },
        forcePersist: true,
      });
      if (needsStop) needsStop = false;
      await start(allowed);
      updated();
      return { ok: true, unpaired: true, mode: "mac_standalone" };
    }

    if (!endpoint || !c.token) {
      recordState({
        stateCode: "unpair_blocked",
        statusText: "缺少远端端点或令牌，无法确认 LA 停机，保留锁定",
        lastLatencyMs: null,
        lastError: "missing_remote_credentials",
      });
      updated();
      return {
        ok: false,
        unpaired: false,
        code: "UNPAIR_REMOTE_UNCONFIRMED",
        error: "无法连接远端哨所确认其已停用自动接管，为防止飞书双活已保留配对锁定。",
      };
    }

    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(endpoint, c.token, "unpair", { reason: "user_unpair" }, null);
      const confirmedOff = Boolean(
        reply?.ok === true &&
        reply?.unpaired === true &&
        reply?.feishuOnline === false &&
        (reply?.autoTakeover === false || reply?.autoTakeoverDisabled === true)
      );
      if (!confirmedOff) {
        throw makeError("远端响应未明确确认停用自动接管与飞书消费", {
          code: "UNPAIR_REMOTE_UNCONFIRMED",
          transport: false,
        });
      }
    } catch (err) {
      // NEVER assume remote stopped; keep paired lock and suspend Mac consumer!
      paired = true;
      let stopFailed = false;
      try {
        await suspend();
      } catch {
        stopFailed = true;
      }
      const isNotFound = err?.status === 404 || err?.code === "OUTPOST_ENDPOINT_NOT_FOUND";
      const msg = isNotFound
        ? "远端 LA 哨所尚未支持 /api/outpost/unpair 安全解绑接口，无法确认其停止自动接管；已保留配对锁定，请先停止远端服务后再解绑。"
        : `远端哨所解绑确认失败（${err?.message || err}），为防止飞书双活已保留配对锁定。`;
      if (!stopFailed) {
        recordState({
          stateCode: "unpair_blocked",
          statusText: "远端未确认停机，已保留配对锁定",
          lastLatencyMs: null,
          lastError: msg.slice(0, 180),
        });
      }
      updated();
      return {
        ok: false,
        unpaired: false,
        code: "UNPAIR_REMOTE_UNCONFIRMED",
        stopFailed,
        error: stopFailed ? `${msg}（且本机飞书停机确认失败，已保留 stop_failed 保守锁定）` : msg,
      };
    }

    // Remote explicitly confirmed auto-takeover disabled & Feishu stopped -> complete atomic unpair!
    clearRetryTimer();
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    clearTimeout(guardTimer);
    guardTimer = null;
    teardownOwnTunnel();

    paired = false;
    deadline = 0;
    needsStop = false;
    consecutiveTransportFailures = 0;
    retryAttempt = 0;
    stopFailureCount = 0;

    recordState({
      stateCode: "unpaired",
      statusText: "已安全解绑，Mac 本殿独立执政中",
      lastSyncAt: null,
      lastLatencyMs: null,
      lastError: "",
      extraSave: {
        enabled: false,
        pairedWithLA: false,
        endpointUrl: "",
        sharedTokenEnc: "",
      },
      forcePersist: true,
    });

    await start(allowed);
    updated();
    return { ok: true, unpaired: true, mode: "mac_standalone" };
  }

  async function syncAiKey({ apiKey, modelId } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌，无法同步 AI Studio Key" };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(endpoint, c.token, "ai-key", { apiKey, modelId }, null);
      if (typeof reply.aiStudioReady === "boolean") liveState.aiStudioReady = reply.aiStudioReady;
      if (typeof reply.aiStudioModel === "string" && reply.aiStudioModel) liveState.aiStudioModel = reply.aiStudioModel;
      if (typeof reply.aiStudioMaskedKey === "string") liveState.aiStudioMaskedKey = reply.aiStudioMaskedKey;
      updated();
      return {
        ok: true,
        aiStudioReady: liveState.aiStudioReady,
        aiStudioModel: liveState.aiStudioModel,
        aiStudioMaskedKey: liveState.aiStudioMaskedKey,
      };
    } catch (err) {
      const isNotFound = err?.status === 404 || err?.code === "OUTPOST_ENDPOINT_NOT_FOUND";
      return {
        ok: false,
        error: isNotFound
          ? "远端 LA 哨所尚未更新 /api/outpost/ai-key 接口"
          : `同步 AI Studio Key 至 LA 哨所失败: ${err?.message || err}`,
      };
    }
  }

  async function probeAiKey({ apiKey } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌，无法从 LA 探测可用模型" };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(endpoint, c.token, "ai-probe", { apiKey }, null, 13000);
      return {
        ok: true,
        latencyMs: Number(reply.latencyMs || 0),
        models: Array.isArray(reply.models) ? reply.models : [],
      };
    } catch (err) {
      const isNotFound = err?.status === 404 || err?.code === "OUTPOST_ENDPOINT_NOT_FOUND";
      return {
        ok: false,
        error: isNotFound
          ? "远端 LA 哨所尚未更新 /api/outpost/ai-probe 接口"
          : `LA 哨所探测 Google AI Studio 模型失败: ${err?.message || err}`,
      };
    }
  }

  async function runAiSearchRadar({ model } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌", items: [] };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(endpoint, c.token, "ai-search-radar", { model }, null, 22000);
      return {
        ok: Boolean(reply?.ok),
        model: String(reply?.model || model || "gemini-4-hydrogen"),
        latencyMs: Number(reply?.latencyMs || 0),
        items: Array.isArray(reply?.items) ? reply.items : [],
      };
    } catch (err) {
      return {
        ok: false,
        error: String(err?.message || err),
        items: [],
      };
    }
  }

  async function runAiGenerate({
    model = "gemini-4-carbon",
    prompt = "",
    systemInstruction = "",
    inlineImages = [],
    googleSearch = true,
    maxOutputTokens = 8192,
    temperature = 0.25,
    thinkingLevel = "MEDIUM",
    timeoutMs = 100000,
  } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌", text: "", groundingChunks: [] };
    }
    const safeTimeout = Math.max(8000, Math.min(125000, Number(timeoutMs) || 100000));
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(
        endpoint,
        c.token,
        "ai-generate",
        {
          model,
          prompt,
          systemInstruction,
          ...(Array.isArray(inlineImages) && inlineImages.length ? { inlineImages } : {}),
          googleSearch,
          maxOutputTokens,
          temperature,
          thinkingLevel,
          timeoutMs: Math.max(5000, safeTimeout - 5000),
        },
        null,
        safeTimeout
      );
      return {
        ok: Boolean(reply?.ok),
        model: String(reply?.model || model),
        latencyMs: Number(reply?.latencyMs || 0),
        text: String(reply?.text || ""),
        groundingChunks: Array.isArray(reply?.groundingChunks) ? reply.groundingChunks : [],
        usageMetadata: reply?.usageMetadata || null,
      };
    } catch (err) {
      return {
        ok: false,
        error: String(err?.message || err),
        text: "",
        groundingChunks: [],
      };
    }
  }

  async function streamRemoteBinaryToFile(url, token, destPath, timeoutMs = 35000) {
    const imgResp = await request(url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!imgResp.ok) {
      throw new Error(`拉取远端图像失败 HTTP ${imgResp.status}`);
    }
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmp = `${destPath}.tmp-${process.pid}-${Date.now()}`;
    try {
      if (imgResp.body && typeof Readable.fromWeb === "function") {
        await pipeline(Readable.fromWeb(imgResp.body), fs.createWriteStream(tmp));
      } else {
        const arr = await imgResp.arrayBuffer();
        fs.writeFileSync(tmp, Buffer.from(arr));
      }
      const st = fs.statSync(tmp);
      if (st.size < 16) {
        throw new Error("拉取的图像文件异常过小");
      }
      fs.renameSync(tmp, destPath);
      return st.size;
    } catch (err) {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  async function runAiImage({
    prompt = "",
    aspectRatio = "1:1",
    model = "gemini-nano-banana-3",
    filesDir = "",
    timeoutMs = 100000,
  } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌" };
    }
    const safeTimeout = Math.max(10000, Math.min(125000, Number(timeoutMs) || 100000));
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(
        endpoint,
        c.token,
        "ai-image",
        {
          prompt,
          aspectRatio,
          model,
          timeoutMs: Math.max(8000, safeTimeout - 5000),
        },
        null,
        safeTimeout
      );
      if (!reply?.ok || !reply?.fileName) {
        return { ok: false, error: String(reply?.error || "LA 哨所生图返回为空") };
      }
      if (!/^zeus_gen_[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp)$/.test(String(reply.fileName))) {
        return { ok: false, error: "LA 哨所返回非法图像文件名" };
      }

      let absPath = "";
      if (filesDir) {
        absPath = path.join(filesDir, reply.fileName);
        await streamRemoteBinaryToFile(
          `${endpoint}/api/outpost/ai-image/${encodeURIComponent(reply.fileName)}`,
          c.token,
          absPath,
          35000
        );
      }

      return {
        ok: true,
        model: String(reply.model || model),
        aspectRatio: String(reply.aspectRatio || aspectRatio),
        latencyMs: Number(reply.latencyMs || 0),
        fileName: String(reply.fileName),
        mimeType: String(reply.mimeType || "image/png"),
        sizeBytes: Number(reply.sizeBytes || 0),
        sizeKb: Number(reply.sizeKb || 1),
        captionText: String(reply.captionText || ""),
        absPath,
      };
    } catch (err) {
      return {
        ok: false,
        error: String(err?.message || err),
      };
    }
  }

  async function pullRemoteAiDailyImage(endpoint, token, fileName, filesDir, timeoutMs = 25000) {
    if (!filesDir || !/^ai_daily_\d{4}-\d{2}-\d{2}\.png$/.test(String(fileName || ""))) {
      return false;
    }
    if (endpoint === LOCAL_TUNNEL_ENDPOINT && !tunnel) {
      await tunnelUp();
    }
    const imgResp = await request(`${endpoint}/api/outpost/ai-daily/image/${encodeURIComponent(fileName)}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!imgResp.ok) return false;
    const arr = await imgResp.arrayBuffer();
    const buf = Buffer.from(arr);
    if (buf.length < 8) return false;
    fs.mkdirSync(filesDir, { recursive: true });
    const dest = path.join(filesDir, fileName);
    const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
    return true;
  }

  async function syncAiDailyConfig(aiDailyConfig = {}, dnd = null) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌" };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(
        endpoint,
        c.token,
        "ai-daily-config",
        { ...(aiDailyConfig || {}), ...(dnd ? { dnd } : {}) },
        null,
        10000
      );
      if (typeof reply?.aiDailyConfigHash === "string") {
        liveState.aiDailyConfigHash = reply.aiDailyConfigHash;
      }
      return { ok: Boolean(reply?.ok), ...reply };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  async function ackAiDaily({ dayKey, status, digest } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌" };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(
        endpoint,
        c.token,
        "ai-daily-ack",
        { dayKey, status, ...(digest ? { digest } : {}) },
        null,
        15000
      );
      if (typeof reply?.aiDailyLastDay === "string") liveState.aiDailyLastDay = reply.aiDailyLastDay;
      if (typeof reply?.aiDailyInFlightDay === "string") liveState.aiDailyInFlightDay = reply.aiDailyInFlightDay;
      if (typeof reply?.aiDailyGeneratedAt === "string") liveState.aiDailyGeneratedAt = reply.aiDailyGeneratedAt;
      return { ok: Boolean(reply?.ok), ...reply };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  async function fetchRemoteAiDailyLatest({ filesDir = "", forceImagePull = false } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌", latest: null };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(endpoint, c.token, "ai-daily/latest", undefined, null, 15000);
      if (typeof reply?.aiDailyLastDay === "string") liveState.aiDailyLastDay = reply.aiDailyLastDay;
      if (typeof reply?.aiDailyInFlightDay === "string") liveState.aiDailyInFlightDay = reply.aiDailyInFlightDay;
      if (typeof reply?.aiDailyGeneratedAt === "string") liveState.aiDailyGeneratedAt = reply.aiDailyGeneratedAt;

      let imagePulled = false;
      const latest = reply?.latest || null;
      if (latest?.fileName && filesDir) {
        const localDest = path.join(filesDir, latest.fileName);
        if (forceImagePull || !fs.existsSync(localDest)) {
          imagePulled = await pullRemoteAiDailyImage(endpoint, c.token, latest.fileName, filesDir).catch(() => false);
        }
      }
      return {
        ok: true,
        aiDailyLastDay: reply?.aiDailyLastDay || "",
        latest,
        imagePulled,
      };
    } catch (err) {
      return { ok: false, error: String(err?.message || err), latest: null };
    }
  }

  async function runRemoteAiDaily({
    force = false,
    pushFeishu = true,
    model = "",
    now = null,
    filesDir = "",
  } = {}) {
    const c = config();
    const endpoint = String(c.endpointUrl || "").replace(/\/+$/, "");
    if (!endpoint || !c.token) {
      return { ok: false, error: "尚未配对永昼哨所端点与共享令牌" };
    }
    try {
      if (endpoint === LOCAL_TUNNEL_ENDPOINT) {
        await tunnelUp();
      }
      const reply = await callOutpostApi(
        endpoint,
        c.token,
        "ai-daily-run",
        {
          force: Boolean(force),
          pushFeishu: pushFeishu !== false,
          model,
          ...(now ? { now: now instanceof Date ? now.toISOString() : now } : {}),
        },
        null,
        125000
      );
      if (typeof reply?.aiDailyLastDay === "string") liveState.aiDailyLastDay = reply.aiDailyLastDay;
      if (typeof reply?.aiDailyInFlightDay === "string") liveState.aiDailyInFlightDay = reply.aiDailyInFlightDay;
      if (typeof reply?.aiDailyGeneratedAt === "string") liveState.aiDailyGeneratedAt = reply.aiDailyGeneratedAt;

      let imagePulled = false;
      if (reply?.ok && reply?.briefing?.fileName && filesDir) {
        const dest = path.join(filesDir, reply.briefing.fileName);
        if (force || !fs.existsSync(dest)) {
          imagePulled = await pullRemoteAiDailyImage(endpoint, c.token, reply.briefing.fileName, filesDir).catch(() => false);
        }
      }
      return {
        ok: Boolean(reply?.ok),
        duplicate: Boolean(reply?.duplicate),
        briefing: reply?.briefing || null,
        feishuRes: reply?.feishuRes || null,
        imagePulled,
        error: reply?.error || "",
      };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  }

  function getLiveState() {
    return {
      ...liveState,
      paired,
      leaseValid: allowed(),
      hasTunnel: Boolean(tunnel),
      stopFailureCount,
    };
  }

  return {
    startLoop,
    pulse: runPulse,
    pauseSync,
    unpair,
    syncAiKey,
    probeAiKey,
    runAiSearchRadar,
    runAiGenerate,
    runAiImage,
    syncAiDailyConfig,
    ackAiDaily,
    fetchRemoteAiDailyLatest,
    runRemoteAiDaily,
    getLiveState,
    allowed,
    async close() {
      closed = true;
      clearRetryTimer();
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      clearTimeout(guardTimer);
      guardTimer = null;
      teardownOwnTunnel();
      await suspend().catch(() => {});
    },
  };
}
