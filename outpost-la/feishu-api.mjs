/**
 * I · ZEUS Outpost LA — Pure Native Fetch Feishu Personal Image Direct Sender (0 npm deps)
 * - Strictly restricted to verified personal bot (`personalAppMatches(FEISHU_APP_ID)`)
 * - Hard-locked single recipient `PERSONAL_USER_OPEN_ID` (`receive_id_type=open_id`, physically forbids group `chat_id`)
 * - Pure outbound HTTPS REST (never opens Feishu WebSocket; zero conflict with Mac WS consumer)
 * - Shares deterministic idempotency `uuid` (`ai-daily-img:<dayKey>`) with Mac `lark-cli`
 */
import fs from "node:fs";
import path from "node:path";

const ZEUS_SRC = fs.existsSync(new URL("./src/zeus/feishu-bridge.mjs", import.meta.url))
  ? "./src/zeus"
  : "../src/zeus";

const { PERSONAL_USER_OPEN_ID, personalAppMatches } = await import(`${ZEUS_SRC}/feishu-bridge.mjs`);
const { buildAiDailyImageIdempotencyKey } = await import(`${ZEUS_SRC}/ai-daily-briefing.mjs`);

const FEISHU_TOKEN_URL = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
const FEISHU_IMAGES_URL = "https://open.feishu.cn/open-apis/im/v1/images";
const FEISHU_MESSAGES_URL = "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id";

const tokenCache = new Map(); // appId -> { token: string, expiresAtMs: number }

export function resetFeishuTokenCacheForTest() {
  tokenCache.clear();
}

function assertAuthorizedPersonalCredentials(appId, appSecret) {
  const cleanId = String(appId || "").trim();
  const cleanSecret = String(appSecret || "").trim();
  if (!personalAppMatches(cleanId)) {
    throw new Error("Feishu app_id 不在本人单聊白名单内，拒绝发送");
  }
  if (!cleanSecret) {
    throw new Error("缺少 FEISHU_APP_SECRET，无法执行飞书直发");
  }
  return { appId: cleanId, appSecret: cleanSecret };
}

export async function getFeishuTenantAccessToken({
  appId = process.env.FEISHU_APP_ID,
  appSecret = process.env.FEISHU_APP_SECRET,
  fetchFn = fetch,
  clock = Date.now,
  forceRefresh = false,
  timeoutMs = 12000,
} = {}) {
  const creds = assertAuthorizedPersonalCredentials(appId, appSecret);
  const nowMs = clock();
  if (!forceRefresh) {
    const cached = tokenCache.get(creds.appId);
    if (cached && cached.token && nowMs < cached.expiresAtMs) {
      return cached.token;
    }
  }

  const resp = await fetchFn(FEISHU_TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      app_id: creds.appId,
      app_secret: creds.appSecret,
    }),
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || json?.code !== 0 || !json?.tenant_access_token) {
    throw new Error(`获取飞书 tenant_access_token 失败 (${resp.status}/${json?.code ?? "err"}): ${String(json?.msg || "").slice(0, 120)}`);
  }

  const expireSec = Math.max(60, Number(json.expire || 7200));
  const bufferMs = Math.min(5 * 60_000, Math.floor(expireSec * 250));
  tokenCache.set(creds.appId, {
    token: String(json.tenant_access_token),
    expiresAtMs: nowMs + expireSec * 1000 - bufferMs,
  });
  return String(json.tenant_access_token);
}

export async function uploadFeishuMessageImage({
  pngPath = "",
  pngBuffer = null,
  fileName = "ai_daily.png",
  tenantAccessToken,
  fetchFn = fetch,
  timeoutMs = 30000,
} = {}) {
  if (!tenantAccessToken) {
    throw new Error("缺少 tenantAccessToken");
  }
  const buf = Buffer.isBuffer(pngBuffer)
    ? pngBuffer
    : (pngPath ? fs.readFileSync(pngPath) : null);
  if (!buf || !buf.length) {
    throw new Error("待上传 PNG 数据为空");
  }

  const safeName = path.basename(String(fileName || pngPath || "ai_daily.png"));
  const form = new FormData();
  form.append("image_type", "message");
  form.append("image", new Blob([buf], { type: "image/png" }), safeName);

  const resp = await fetchFn(FEISHU_IMAGES_URL, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${tenantAccessToken}`,
    },
    body: form,
  });
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok || json?.code !== 0 || !json?.data?.image_key) {
    const err = new Error(`飞书图片上传失败 (${resp.status}/${json?.code ?? "err"}): ${String(json?.msg || "").slice(0, 140)}`);
    err.feishuCode = json?.code;
    err.httpStatus = resp.status;
    throw err;
  }
  return String(json.data.image_key);
}

export async function sendFeishuPersonalImageDirect({
  pngPath = "",
  pngBuffer = null,
  fileName = "",
  dayKey = "",
  uuid = "",
  appId = process.env.FEISHU_APP_ID,
  appSecret = process.env.FEISHU_APP_SECRET,
  fetchFn = fetch,
  clock = Date.now,
  timeoutMs = 30000,
} = {}) {
  const creds = assertAuthorizedPersonalCredentials(appId, appSecret);
  const rawUuid = String(uuid || (dayKey ? buildAiDailyImageIdempotencyKey(dayKey) : "")).trim();
  if (!rawUuid || rawUuid.length > 50) {
    throw new Error(`飞书幂等 uuid 无效或超长 (len=${rawUuid.length})`);
  }

  const sendOnce = async (forceRefresh = false) => {
    const token = await getFeishuTenantAccessToken({
      appId: creds.appId,
      appSecret: creds.appSecret,
      fetchFn,
      clock,
      forceRefresh,
    });
    const imageKey = await uploadFeishuMessageImage({
      pngPath,
      pngBuffer,
      fileName: fileName || (dayKey ? `ai_daily_${dayKey}.png` : "ai_daily.png"),
      tenantAccessToken: token,
      fetchFn,
      timeoutMs,
    });

    const resp = await fetchFn(FEISHU_MESSAGES_URL, {
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        receive_id: PERSONAL_USER_OPEN_ID,
        msg_type: "image",
        content: JSON.stringify({ image_key: imageKey }),
        uuid: rawUuid,
      }),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || json?.code !== 0) {
      const err = new Error(`飞书单聊发图失败 (${resp.status}/${json?.code ?? "err"}): ${String(json?.msg || "").slice(0, 140)}`);
      err.feishuCode = json?.code;
      err.httpStatus = resp.status;
      throw err;
    }
    return {
      ok: true,
      delivered: true,
      recipientOpenId: PERSONAL_USER_OPEN_ID,
      imageKey,
      messageId: String(json?.data?.message_id || ""),
      uuid: rawUuid,
    };
  };

  try {
    return await sendOnce(false);
  } catch (err) {
    const isTokenExpired = err?.httpStatus === 401 || err?.feishuCode === 99991663 || err?.feishuCode === 99991661;
    if (isTokenExpired) {
      return sendOnce(true);
    }
    throw err;
  }
}
