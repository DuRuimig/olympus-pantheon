// Own the entire WebSocket lifecycle in one short-lived process on LA Outpost.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const ZEUS_SRC = existsSync(new URL("./src/zeus/store.mjs", import.meta.url))
  ? "./src/zeus"
  : "../src/zeus";
const { getZeusKv, zeusDb } = await import(`${ZEUS_SRC}/store.mjs`);
const { cloudFeishuChannel } = await import(`${ZEUS_SRC}/feishu-bridge.mjs`);
const { outpostQueue } = await import(`${ZEUS_SRC}/outpost-sync.mjs`);
const { getHomeClockParts } = await import(`${ZEUS_SRC}/time.mjs`);
const { formatBriefingLinksPlainText } = await import(`${ZEUS_SRC}/ai-daily-briefing.mjs`);

const AI_STUDIO_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const DEFAULT_AI_MODEL = "gemini-4-hydrogen";
const recentCmdMsgIds = new Set();

export function resetRecentCmdMsgIdsForTest() {
  recentCmdMsgIds.clear();
}

function claimShortcutMsgId(messageId) {
  const id = String(messageId || "").trim();
  if (!id) return true;
  if (recentCmdMsgIds.has(id)) return false;
  if (recentCmdMsgIds.size >= 256) {
    const oldest = recentCmdMsgIds.values().next().value;
    if (oldest !== undefined) recentCmdMsgIds.delete(oldest);
  }
  recentCmdMsgIds.add(id);
  return true;
}

function readAiStudioKey() {
  const dir = process.env.ZEUS_DATA_DIR || "";
  if (dir) {
    const keyPath = join(dir, "ai_studio.key");
    try {
      if (existsSync(keyPath)) {
        const v = readFileSync(keyPath, "utf8").trim();
        if (v) return v;
      }
    } catch {
      // ignore and fall back to env
    }
  }
  return String(process.env.AI_STUDIO_API_KEY || "").trim();
}

function readAiStudioModel() {
  const m = String(getZeusKv("ai_studio_model", DEFAULT_AI_MODEL) || DEFAULT_AI_MODEL).trim();
  return /^[a-zA-Z0-9._:-]{2,64}$/.test(m) ? m : DEFAULT_AI_MODEL;
}

export function buildOfflineStatusReply({ db = zeusDb, queueSize = 0, aiReady = Boolean(readAiStudioKey()), aiModel = readAiStudioModel() } = {}) {
  const lastSeenMs = Number(getZeusKv("macLastSeenAt", 0)) || 0;
  let lastSeenStr = "未知";
  if (lastSeenMs > 0) {
    const clk = getHomeClockParts(new Date(lastSeenMs));
    const hh = String(clk.hour).padStart(2, "0");
    const mm = String(clk.minute).padStart(2, "0");
    lastSeenStr = `${clk.dayKey} ${hh}:${mm} (北京时间)`;
  }
  const radar = getZeusKv("aquila_http", {});
  const radarKeys = Object.keys(radar || {});
  const radarOk = radarKeys.filter((k) => radar[k]?.valid).length;
  const enabledCount = db.prepare("SELECT COUNT(*) AS c FROM aquila_sources WHERE enabled = 1").get()?.c || radarKeys.length;
  return [
    "【永昼哨所 · 离线值守状态】",
    `• Mac 上次心跳：${lastSeenStr}`,
    `• 待同步给 Mac 的队列：${queueSize} 条`,
    `• 金鹰雷达健康：${radarOk}/${enabledCount} 路正常`,
    `• AI Studio 离线问答：${aiReady ? `已就绪 (${aiModel})` : "未配置密钥（可在 Mac 端 IV. Aegis → 永昼哨所填入）"}`,
    "• 说明：Mac 合盖期间可正常问答文字或记下待办，开盖后自动移交 Mac 确认。",
    "[永昼哨所]",
  ].join("\n");
}

export async function callAiStudioOfflineAnswer(text, { apiKey = readAiStudioKey(), model = readAiStudioModel(), fetchFn = fetch } = {}) {
  if (!apiKey) return "";
  const resp = await fetchFn(AI_STUDIO_ENDPOINT, {
    method: "POST",
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      max_tokens: 2048,
      temperature: 0.4,
      messages: [
        {
          role: "system",
          content: "你是 OLYMPUS ZEUS 的洛杉矶永昼哨所离线值守助手。当前主人的 Mac 休眠离线，你仅负责用简洁、务实的中文回答文字问题或解答疑问，严禁编造已经操作了 Mac 电脑或执行了本地命令。",
        },
        { role: "user", content: text },
      ],
    }),
  });
  if (!resp.ok) return "";
  const json = await resp.json();
  const content = json?.choices?.[0]?.message?.content;
  const raw = Array.isArray(content)
    ? content.map((c) => (typeof c === "string" ? c : String(c?.text || ""))).join("").trim()
    : String(content || "").trim();
  // Strip any <think>...</think> blocks cleanly
  const cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<think>[\s\S]*$/i, "").trim();
  return cleaned.slice(0, 3000);
}

async function triggerLocalOutpostAiDaily({ force = false, fetchFn = fetch } = {}) {
  const token = String(process.env.ZEUS_OUTPOST_TOKEN || "").trim();
  if (!token) {
    return { ok: false, error: "缺少哨所鉴权令牌" };
  }
  const resp = await fetchFn("http://127.0.0.1:17886/api/outpost/ai-daily-run", {
    method: "POST",
    signal: AbortSignal.timeout(125000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ force, pushFeishu: true }),
  });
  return resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
}

export async function handleOfflineInboundMessage(
  msg,
  {
    queue,
    sendReply,
    fetchFn = fetch,
    readKey = readAiStudioKey,
    readModel = readAiStudioModel,
    readLatestBriefing = () => getZeusKv("ai_daily_latest", null),
    runAiDailyFn = null,
  } = {}
) {
  const text = String(msg.content || "[非文本消息，待在飞书查看]").slice(0, 12000).trim();
  // 0-Token instant status/backlog check (no API key needed, does not pollute Mac handoff tasks)
  if (/^(状态|status|待办|队列)$/i.test(text)) {
    if (!claimShortcutMsgId(msg?.messageId)) return { kind: "duplicate" };
    const reply = buildOfflineStatusReply({ queueSize: queue.size(), aiReady: Boolean(readKey()), aiModel: readModel() });
    await sendReply(reply);
    return { kind: "status", reply };
  }

  // 0-Token instant AI Daily Briefing original links query (does not enter backlog queue or spend LLM tokens)
  if (/^(原文|AI早报原文|早报原文|早报链接|AI新闻链接|ai\s*links?)$/i.test(text)) {
    if (!claimShortcutMsgId(msg?.messageId)) return { kind: "duplicate" };
    const latest = readLatestBriefing();
    const reply = `${formatBriefingLinksPlainText(latest)}\n[永昼哨所]`;
    await sendReply(reply);
    return { kind: "ai_daily_links", reply };
  }

  // Offline on-demand AI Daily Briefing generation & direct image push via LA coordinator
  if (/^(AI早报|AI简报|每日AI|今日AI|AI晨报|重新生成AI早报|刷新AI早报)$/i.test(text)) {
    if (!claimShortcutMsgId(msg?.messageId)) return { kind: "duplicate" };
    const force = /重新|刷新/.test(text);
    const runner = typeof runAiDailyFn === "function"
      ? runAiDailyFn
      : (opts) => triggerLocalOutpostAiDaily({ ...opts, fetchFn });
    const res = await runner({ force }).catch((err) => ({ ok: false, error: String(err?.message || err) }));
    const reply = res?.ok
      ? `【每日 AI 晨报画报 · ${res.briefing?.dayKey || ""}】${res.duplicate ? "今日画报已发送，未重复扣费" : "已由海外永昼哨所实时编撰并推送画报原图"}；回复「原文」可获取全部直达链接。\n[永昼哨所]`
      : (res?.inFlight
        ? "海外永昼哨所正在编撰今日 AI 晨报画报中，请稍候片刻。\n[永昼哨所]"
        : `海外永昼哨所生成 AI 晨报未成：${res?.error || "未知异常"}\n[永昼哨所]`);
    await sendReply(reply);
    return { kind: "ai_daily_trigger", ok: Boolean(res?.ok), inFlight: Boolean(res?.inFlight), reply };
  }

  const task = /待办|提醒|记下|任务|帮我|请|执行|检查|跟进|安排|定时|todo|task|run/i.test(text);
  if (!queue.record(msg.messageId, "user", text, task)) {
    return { kind: "duplicate" };
  }

  let reply = task ? "已登记为待办，Mac 恢复后同步并由你确认，尚未执行。" : "消息已记下，Mac 恢复后同步。";
  if (!task) {
    const key = readKey();
    if (key) {
      try {
        const answer = await callAiStudioOfflineAnswer(text, { apiKey: key, model: readModel(), fetchFn });
        if (answer) reply = answer;
      } catch {
        // graceful fallback to recorded notice
      }
    }
  }
  reply += "\n[永昼哨所]";
  await sendReply(reply);
  queue.record(`la-reply:${msg.messageId}`, "assistant", reply);
  return { kind: task ? "task" : "chat", reply };
}

async function runWorker() {
  const queue = outpostQueue(zeusDb);
  let stopping = false;
  let channel = null;

  async function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    try {
      await channel?.disconnect();
    } finally {
      process.exit(typeof code === "number" ? code : 0);
    }
  }

  process.once("SIGTERM", stop);
  process.once("disconnect", stop);

  async function receive(msg) {
    if (stopping) return;
    await handleOfflineInboundMessage(msg, {
      queue,
      sendReply: async (reply) => {
        if (stopping) return;
        await channel.send(msg.chatId, { text: reply }, { replyTo: msg.messageId });
      },
    });
  }

  try {
    channel = await cloudFeishuChannel(receive, (state) => process.send?.(state));
    if (!stopping) {
      await channel.connect();
      if (!stopping) process.send?.("online");
    }
  } catch {
    await stop(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runWorker();
}
