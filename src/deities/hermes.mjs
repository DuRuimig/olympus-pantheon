import {
  initHermesEngine,
  getPayload,
  getActiveConnectionsSummary,
  handleTeleportAction,
  handleOpenCapsule,
  handleOpenExtCheck,
  handleStateUpdate,
  probeAllRegions,
  probeSlotPurity,
  refreshVaultQuotas,
  runOracleSixWayVerify,
  getLiveRiskCheck,
  getClaudeCleanerStatus,
  previewClaudeClean,
  executeClaudeClean,
  restoreClaudeCleanBackup,
} from "../hermes/engine.mjs";
import { REGION_KEYS } from "../hermes/presets.mjs";

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (c) => {
      raw += c;
      if (raw.length > 128 * 1024) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

export async function handleDeityRequest(req, urlObj) {
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST === "1") {
    const err = new Error("隔离测试模式禁用 Hermes 路由");
    err.statusCode = 503;
    err.code = "ISOLATED_ROUTE_DISABLED";
    throw err;
  }
  await initHermesEngine();
  const pathname = urlObj?.pathname || "/api/hermes";
  const subPath = pathname.replace(/^\/api\/hermes\/?/, "");
  const method = req?.method || "GET";

  if ((subPath === "" || subPath === "state" || subPath === "status") && method === "GET") {
    const inspect = urlObj?.searchParams?.get("inspect") || null;
    return getPayload(inspect);
  }

  if (subPath === "connections" && method === "GET") {
    return getActiveConnectionsSummary();
  }

  if (subPath === "risk-check" && method === "GET") {
    return getLiveRiskCheck();
  }

  if (subPath === "teleport" && method === "POST") {
    const body = await readBody(req);
    return handleTeleportAction(body);
  }

  if (subPath === "open-capsule" && method === "POST") {
    const body = await readBody(req);
    return handleOpenCapsule(body);
  }

  if (subPath === "open-ext-check" && method === "POST") {
    const body = await readBody(req);
    return handleOpenExtCheck(body);
  }

  if (subPath === "deep-verify" && method === "POST") {
    const body = await readBody(req);
    if (body.slot && REGION_KEYS.includes(body.slot) && body.purityOnly) {
      const [purity] = await Promise.all([
        probeSlotPurity(body.slot),
        refreshVaultQuotas({ slotIds: [body.slot], force: true }),
      ]);
      return { ok: true, purity, payload: getPayload(body.slot) };
    }
    const targetReg = body.region || body.slot || null;
    const [report] = await Promise.all([
      runOracleSixWayVerify(targetReg),
      refreshVaultQuotas({ force: true }),
    ]);
    return { ok: true, report, payload: getPayload(report.region) };
  }

  if (subPath === "reprobe" && method === "POST") {
    probeAllRegions(REGION_KEYS).catch(() => {});
    refreshVaultQuotas({ force: true }).catch(() => {});
    return getPayload();
  }

  if (subPath === "claude-clean/status" && method === "GET") {
    return getClaudeCleanerStatus();
  }

  if (subPath === "claude-clean/preview" && method === "POST") {
    const body = await readBody(req);
    return previewClaudeClean(body);
  }

  if (subPath === "claude-clean/execute" && method === "POST") {
    const body = await readBody(req);
    return executeClaudeClean(body);
  }

  if (subPath === "claude-clean/restore" && method === "POST") {
    const body = await readBody(req);
    return restoreClaudeCleanBackup(body);
  }

  if (subPath === "update" && method === "POST") {
    const patch = await readBody(req);
    return handleStateUpdate(patch);
  }

  return getPayload();
}
