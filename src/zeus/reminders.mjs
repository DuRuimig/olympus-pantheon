/**
 * I · ZEUS · Wave 3 — Recurring Reminders & Beijing Circadian Scheduler (`src/zeus/reminders.mjs`)
 * - All recurrence & natural-language time math strictly anchored to Beijing Time (`Asia/Shanghai`, UTC+8)
 * - Supports `once`, `daily`, `weekdays`, `weekly:<1-7,...>`, and `every_hours:<1-168>`
 * - Anti-backlog progression: after multi-day power-off, fires ONCE and advances `due_at` strictly > `now`
 * - Atomic SQLite transaction (`runInZeusTx`) coupling reminder progression with Feishu `outbox` enqueue
 * - Full lifecycle: `add`, `list`, `complete`, `pause`, `resume`, `snooze` (auto-matches recent 2h fired), `delete`
 */
import { enqueueFeishuOutboxMessage, sendFeishuTextMessage } from "./feishu-bridge.mjs";
import { sendMacSystemNotification } from "./herald.mjs";
import { runInZeusTx, zeusDb } from "./store.mjs";
import { buildHomeDateFromHm, getHomeClockParts } from "./time.mjs";

const CN_WEEKDAY_MAP = {
  "一": 1, "1": 1,
  "二": 2, "2": 2,
  "三": 3, "3": 3,
  "四": 4, "4": 4,
  "五": 5, "5": 5,
  "六": 6, "6": 6,
  "日": 7, "天": 7, "7": 7,
};

const WEEKDAY_NAMES_ZH = ["", "周一", "周二", "周三", "周四", "周五", "周六", "周日"];

/**
 * Returns ISO-8601 weekday (1 = Monday ... 7 = Sunday) in Beijing (`Asia/Shanghai`) calendar.
 */
export function getBeijingIsoWeekday(dateObj = new Date()) {
  const p = getHomeClockParts(dateObj);
  const utcNoon = new Date(Date.UTC(p.year, p.month - 1, p.day, 12, 0, 0));
  const dow = utcNoon.getUTCDay();
  return dow === 0 ? 7 : dow;
}

export function formatBeijingDateTime(isoStr) {
  if (!isoStr) return "";
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return String(isoStr).slice(0, 16);
  const p = getHomeClockParts(new Date(ms));
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}`;
}

export function formatBeijingHm(isoStr) {
  if (!isoStr) return "";
  const ms = Date.parse(isoStr);
  if (!Number.isFinite(ms)) return "";
  const p = getHomeClockParts(new Date(ms));
  const pad2 = (n) => String(n).padStart(2, "0");
  return `${pad2(p.hour)}:${pad2(p.minute)}`;
}

/**
 * Validate and canonicalize a recurrence descriptor string.
 */
export function normalizeRecurrenceSpec(rawSpec) {
  const s = String(rawSpec || "once").trim().toLowerCase();
  if (!s || s === "once" || s === "single" || s === "none") return "once";
  if (s === "daily" || s === "everyday") return "daily";
  if (s === "weekdays" || s === "workdays") return "weekdays";

  const weeklyMatch = s.match(/^weekly:([1-7,\s]+)$/);
  if (weeklyMatch) {
    const days = Array.from(
      new Set(
        weeklyMatch[1]
          .split(",")
          .map((x) => Number(x.trim()))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7)
      )
    ).sort((a, b) => a - b);
    if (days.length === 0) throw new Error("weekly 周期必须包含 1-7（周一至周日）");
    return `weekly:${days.join(",")}`;
  }

  const hoursMatch = s.match(/^every_hours:(\d{1,3})$/);
  if (hoursMatch) {
    const h = Number(hoursMatch[1]);
    if (!Number.isInteger(h) || h < 1 || h > 168) {
      throw new Error("every_hours 间隔小时数须在 1–168 之间");
    }
    return `every_hours:${h}`;
  }

  throw new Error(`不支持的周期格式: ${rawSpec}（仅支持 once / daily / weekdays / weekly:1,3,5 / every_hours:2）`);
}

export function formatRecurrenceBadge(recurrence, dueIso = "") {
  const hm = formatBeijingHm(dueIso);
  const rec = String(recurrence || "once");
  if (rec === "daily") return hm ? `每日 · ${hm}` : "每日";
  if (rec === "weekdays") return hm ? `工作日 · ${hm}` : "工作日";
  if (rec.startsWith("weekly:")) {
    const days = rec
      .slice(7)
      .split(",")
      .map((n) => WEEKDAY_NAMES_ZH[Number(n)] || `周${n}`);
    const label = days.length === 1 ? `每${days[0]}` : `每周${days.map((d) => d.replace(/^周/, "")).join("")}`;
    return hm ? `${label} · ${hm}` : label;
  }
  if (rec.startsWith("every_hours:")) {
    const h = rec.slice("every_hours:".length);
    return hm ? `每${h}h · ${hm}` : `每${h}小时`;
  }
  return hm || formatBeijingDateTime(dueIso);
}

/**
 * Compute the next trigger ISO timestamp strictly `> now` in Beijing Time (`Asia/Shanghai`).
 * Prevents catch-up notification storms when waking after multi-day shutdown.
 */
export function computeNextOccurrenceIso(recurrence, anchorDueIso, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const rec = normalizeRecurrenceSpec(recurrence);

  if (rec === "once") {
    return anchorDueIso || new Date(nowMs + 30 * 60_000).toISOString();
  }

  if (rec.startsWith("every_hours:")) {
    const hours = Number(rec.slice("every_hours:".length)) || 1;
    const stepMs = hours * 3600_000;
    const anchorMs = Date.parse(anchorDueIso || "");
    if (!Number.isFinite(anchorMs)) {
      return new Date(nowMs + stepMs).toISOString();
    }
    if (anchorMs > nowMs) {
      return new Date(anchorMs).toISOString();
    }
    const steps = Math.floor((nowMs - anchorMs) / stepMs) + 1;
    return new Date(anchorMs + steps * stepMs).toISOString();
  }

  // Extract Beijing wall-clock (hour, minute) from anchorDueIso
  const anchorMs = Date.parse(anchorDueIso || "");
  const anchorParts = Number.isFinite(anchorMs)
    ? getHomeClockParts(new Date(anchorMs))
    : { hour: 9, minute: 0 };
  const targetHour = anchorParts.hour;
  const targetMinute = anchorParts.minute;

  if (rec === "daily") {
    const todayCand = buildHomeDateFromHm({
      dayOffset: 0,
      hour: targetHour,
      minute: targetMinute,
      now: nowDate,
    });
    if (todayCand.getTime() > nowMs) return todayCand.toISOString();
    return buildHomeDateFromHm({
      dayOffset: 1,
      hour: targetHour,
      minute: targetMinute,
      now: nowDate,
    }).toISOString();
  }

  const allowedDays = rec === "weekdays"
    ? new Set([1, 2, 3, 4, 5])
    : new Set(
        rec
          .slice(7)
          .split(",")
          .map((x) => Number(x))
          .filter((n) => n >= 1 && n <= 7)
      );

  for (let offset = 0; offset <= 8; offset += 1) {
    const cand = buildHomeDateFromHm({
      dayOffset: offset,
      hour: targetHour,
      minute: targetMinute,
      now: nowDate,
    });
    if (cand.getTime() <= nowMs) continue;
    if (allowedDays.has(getBeijingIsoWeekday(cand))) {
      return cand.toISOString();
    }
  }

  return buildHomeDateFromHm({
    dayOffset: 1,
    hour: targetHour,
    minute: targetMinute,
    now: nowDate,
  }).toISOString();
}

function extractWallClockHm(str) {
  const re =
    /(凌晨|早上|清晨|上午|中午|下午|傍晚|晚上|晚|今晚|明晚|夜里)?\s*(?<!\d)(\d{1,2})\s*[:：点时](?:\s*(?:(\d{1,2})(?!\d)|(半))\s*分?)?/g;
  for (const m of str.matchAll(re)) {
    // Guard against matching pure quantities like "2小时" or "20分钟"
    const afterIdx = (m.index || 0) + m[0].length;
    const tail = str.slice(afterIdx).trim();
    if (/^(?:个)?(?:小时|钟头|分钟)/i.test(tail) && !m[1]) {
      continue;
    }

    const period = m[1] || "";
    let hh = Number(m[2]);
    const mm = m[4] === "半" ? 30 : Number(m[3] || 0);
    if (hh > 24 || mm > 59) continue;
    if (hh === 24 && mm === 0) hh = 0;
    else if (hh >= 24) continue;

    if (/(下午|傍晚|晚上|晚|今晚|明晚|夜里)/.test(period) && hh < 12) {
      hh += 12;
    } else if (/凌晨/.test(period) && hh === 12) {
      hh = 0;
    }
    return {
      hour: Math.max(0, Math.min(23, hh)),
      minute: Math.max(0, Math.min(59, mm)),
      matchedText: m[0],
    };
  }
  return null;
}

function stripLeadingScheduleBoilerplate(fullText, patterns) {
  let out = fullText;
  for (const pat of patterns) {
    out = out.replace(pat, " ");
  }
  out = out
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,，:：、·\-]+|[\s,，:：、·\-]+$/g, "")
    .trim();
  return out || fullText.trim();
}

/**
 * Parse natural Chinese one-off & recurring reminder expressions in Beijing Time (`Asia/Shanghai`).
 */
export function parseNaturalChineseReminder(rawInput, now = new Date()) {
  const s = String(rawInput || "").trim();
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();

  // 1. Recurring every N hours: "每 2 小时喝水", "每3个小时看实验"
  const everyHrMatch = s.match(/每\s*(?:隔\s*)?(\d{1,3})\s*(?:个)?\s*(?:小时|钟头|h|hr)s?(?:一次)?/i);
  if (everyHrMatch) {
    const hours = Math.max(1, Math.min(168, Number(everyHrMatch[1]) || 1));
    const recurrence = `every_hours:${hours}`;
    const dueAt = new Date(nowMs + hours * 3600_000).toISOString();
    const cleanText = stripLeadingScheduleBoilerplate(s, [everyHrMatch[0]]);
    return { dueAt, cleanText, recurrence };
  }

  // 2. Recurring weekdays: "工作日 09:00 打卡", "每个工作日早上9点半看邮件"
  const weekdayRecMatch = s.match(/(?:每个?|逢)?工作日/);
  if (weekdayRecMatch) {
    const withoutPrefix = s.replace(weekdayRecMatch[0], " ");
    const hm = extractWallClockHm(withoutPrefix) || { hour: 9, minute: 0, matchedText: "" };
    const anchorIso = buildHomeDateFromHm({
      dayOffset: -1,
      hour: hm.hour,
      minute: hm.minute,
      now: nowDate,
    }).toISOString();
    const dueAt = computeNextOccurrenceIso("weekdays", anchorIso, nowDate);
    const cleanText = stripLeadingScheduleBoilerplate(s, [weekdayRecMatch[0], hm.matchedText].filter(Boolean));
    return { dueAt, cleanText, recurrence: "weekdays" };
  }

  // 3. Recurring weekly specific days: "每周一晚 8 点组会", "每周一三五 10:00 跑步"
  const weeklyMatch = s.match(
    /每\s*(?:周|星期|礼拜)\s*((?:[一二三四五六日天]|[1-7](?![\d:：点时]))(?:[\s、,，和与及]*(?:[一二三四五六日天]|[1-7](?![\d:：点时])))*)/
  );
  if (weeklyMatch) {
    const rawDays = weeklyMatch[1].match(/[一二三四五六日天1-7]/g) || [];
    const days = Array.from(new Set(rawDays.map((ch) => CN_WEEKDAY_MAP[ch]).filter(Boolean))).sort((a, b) => a - b);
    if (days.length > 0) {
      const recurrence = `weekly:${days.join(",")}`;
      const restAfterWeek = s.slice((weeklyMatch.index || 0) + weeklyMatch[0].length);
      const hm = extractWallClockHm(restAfterWeek) || extractWallClockHm(s) || { hour: 9, minute: 0, matchedText: "" };
      const anchorIso = buildHomeDateFromHm({
        dayOffset: -1,
        hour: hm.hour,
        minute: hm.minute,
        now: nowDate,
      }).toISOString();
      const dueAt = computeNextOccurrenceIso(recurrence, anchorIso, nowDate);
      const cleanText = stripLeadingScheduleBoilerplate(s, [weeklyMatch[0], hm.matchedText].filter(Boolean));
      return { dueAt, cleanText, recurrence };
    }
  }

  // 4. Recurring daily: "每天 23:00 复盘", "每日早上 8:30 背单词"
  const dailyMatch = s.match(/(?:每天|每日|天天)/);
  if (dailyMatch) {
    const withoutDaily = s.replace(dailyMatch[0], " ");
    const hm = extractWallClockHm(withoutDaily) || { hour: 9, minute: 0, matchedText: "" };
    const anchorIso = buildHomeDateFromHm({
      dayOffset: -1,
      hour: hm.hour,
      minute: hm.minute,
      now: nowDate,
    }).toISOString();
    const dueAt = computeNextOccurrenceIso("daily", anchorIso, nowDate);
    const cleanText = stripLeadingScheduleBoilerplate(s, [dailyMatch[0], hm.matchedText].filter(Boolean));
    return { dueAt, cleanText, recurrence: "daily" };
  }

  // 5. One-off relative minutes: "20分钟后看实验"
  const minMatch = s.match(/(\d+)\s*(?:分钟|分|min)s?\s*(?:后|之后)/i);
  if (minMatch) {
    return {
      dueAt: new Date(nowMs + Math.max(1, Number(minMatch[1])) * 60_000).toISOString(),
      cleanText: s,
      recurrence: "once",
    };
  }

  // 6. One-off relative hours: "2小时后查训练"
  const hrMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:个)?(?:小时|钟头|h|hr)s?\s*(?:后|之后)/i);
  if (hrMatch) {
    return {
      dueAt: new Date(nowMs + Math.max(0.05, Number(hrMatch[1])) * 3600_000).toISOString(),
      cleanText: s,
      recurrence: "once",
    };
  }

  // 7. One-off Beijing clock: "今晚 21:30 检查组会", "明天 09:00 发周报", "后天下午 3 点答辩"
  const dayWordMatch = s.match(/(后天|明天|明日|明晚|今天|今日|今晚)/);
  const hm = extractWallClockHm(s);
  if (hm) {
    let dayOffset = 0;
    if (dayWordMatch) {
      if (dayWordMatch[1] === "后天") dayOffset = 2;
      else if (["明天", "明日", "明晚"].includes(dayWordMatch[1])) dayOffset = 1;
    }
    let target = buildHomeDateFromHm({
      dayOffset,
      hour: hm.hour,
      minute: hm.minute,
      now: nowDate,
    });
    if (target.getTime() <= nowMs && dayOffset === 0) {
      target = buildHomeDateFromHm({
        dayOffset: 1,
        hour: hm.hour,
        minute: hm.minute,
        now: nowDate,
      });
    }
    return { dueAt: target.toISOString(), cleanText: s, recurrence: "once" };
  }

  // Default: 30 minutes from now
  return {
    dueAt: new Date(nowMs + 30 * 60_000).toISOString(),
    cleanText: s,
    recurrence: "once",
  };
}

function decorateReminderRow(row) {
  if (!row) return null;
  const effectiveDue = row.snooze_until || row.due_at;
  return {
    ...row,
    id: Number(row.id),
    fired: Number(row.fired || 0),
    fire_count: Number(row.fire_count || 0),
    recurrence: row.recurrence || "once",
    status: row.status || (Number(row.fired) === 1 ? "done" : "active"),
    snooze_until: row.snooze_until || "",
    last_fired_at: row.last_fired_at || "",
    effective_due_at: effectiveDue,
    beijing_due: formatBeijingDateTime(effectiveDue),
    recurrence_badge: formatRecurrenceBadge(row.recurrence || "once", effectiveDue),
  };
}

export function addReminder({
  text = "",
  rawInput = "",
  dueAt = "",
  isoTime = "",
  minutesFromNow = null,
  recurrence = "",
  source = "mac",
  now = new Date(),
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const baseRaw = String(rawInput || text || "").trim();
  if (!baseRaw) {
    return { ok: false, error: "提醒事项内容不能为空" };
  }

  let finalText = String(text || baseRaw).trim();
  let finalDueIso = "";
  let finalRec = "";

  if (dueAt || isoTime) {
    const parsed = new Date(dueAt || isoTime);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "时间格式无效，请提供合法 ISO 时间或自然语言时刻" };
    }
    finalDueIso = parsed.toISOString();
    finalRec = normalizeRecurrenceSpec(recurrence || "once");
  } else if (minutesFromNow !== null && minutesFromNow !== undefined && minutesFromNow !== "") {
    const mins = Math.max(1, Number(minutesFromNow) || 15);
    finalDueIso = new Date(nowDate.getTime() + mins * 60_000).toISOString();
    finalRec = normalizeRecurrenceSpec(recurrence || "once");
  } else {
    const nl = parseNaturalChineseReminder(baseRaw, nowDate);
    finalDueIso = nl.dueAt;
    finalText = text && recurrence ? String(text).trim() : nl.cleanText;
    finalRec = normalizeRecurrenceSpec(recurrence || nl.recurrence || "once");
  }

  const ins = zeusDb.prepare(`
    INSERT INTO reminders (text, due_at, source, fired, recurrence, status, snooze_until, last_fired_at, fire_count, created_at)
    VALUES (?, ?, ?, 0, ?, 'active', '', '', 0, ?)
  `).run(finalText.slice(0, 240), finalDueIso, String(source || "mac").slice(0, 32), finalRec, nowIso);

  const created = decorateReminderRow(
    zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(ins.lastInsertRowid)
  );
  return { ok: true, dueAt: finalDueIso, recurrence: finalRec, reminder: created };
}

export function listReminders({ includeDone = false, limit = 25 } = {}) {
  const safeLimit = Math.max(1, Math.min(60, Number(limit) || 25));
  const sql = includeDone
    ? `
      SELECT * FROM reminders
      ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
               (CASE WHEN snooze_until <> '' THEN snooze_until ELSE due_at END) ASC,
               id DESC
      LIMIT ?
    `
    : `
      SELECT * FROM reminders
      WHERE status IN ('active', 'paused') AND (recurrence <> 'once' OR fired = 0)
      ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,
               (CASE WHEN snooze_until <> '' THEN snooze_until ELSE due_at END) ASC,
               id ASC
      LIMIT ?
    `;
  return zeusDb.prepare(sql).all(safeLimit).map(decorateReminderRow);
}

export function completeReminder(id, now = new Date()) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return { ok: false, error: "无效的提醒编号" };
  const row = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId);
  if (!row) return { ok: false, error: `未找到提醒 #${numId}` };
  zeusDb.prepare(`
    UPDATE reminders SET status = 'done', fired = 1, snooze_until = ? WHERE id = ?
  `).run("", numId);
  return {
    ok: true,
    reminder: decorateReminderRow(zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId)),
    note: `提醒 #${numId} 已标记完成`,
  };
}

export function pauseReminder(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return { ok: false, error: "无效的提醒编号" };
  const row = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId);
  if (!row) return { ok: false, error: `未找到提醒 #${numId}` };
  if (row.status === "done") return { ok: false, error: `提醒 #${numId} 已完结，无需暂停` };
  zeusDb.prepare("UPDATE reminders SET status = 'paused', snooze_until = '' WHERE id = ?").run(numId);
  return {
    ok: true,
    reminder: decorateReminderRow(zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId)),
  };
}

export function resumeReminder(id, now = new Date()) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return { ok: false, error: "无效的提醒编号" };
  const row = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId);
  if (!row) return { ok: false, error: `未找到提醒 #${numId}` };

  const nowDate = now instanceof Date ? now : new Date(now);
  let nextDue = row.due_at;
  const rec = row.recurrence || "once";
  if (rec !== "once" && Date.parse(row.due_at || "") <= nowDate.getTime()) {
    nextDue = computeNextOccurrenceIso(rec, row.due_at, nowDate);
  }
  zeusDb.prepare(`
    UPDATE reminders SET status = 'active', fired = 0, due_at = ?, snooze_until = '' WHERE id = ?
  `).run(nextDue, numId);
  return {
    ok: true,
    reminder: decorateReminderRow(zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId)),
  };
}

export function snoozeReminder(idOrNull, minutes = 30, now = new Date()) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const safeMins = Math.max(1, Math.min(7 * 1440, Math.round(Number(minutes) || 30)));
  let targetRow = null;

  if (idOrNull !== null && idOrNull !== undefined && String(idOrNull).trim() !== "") {
    const numId = Number(idOrNull);
    if (!Number.isInteger(numId) || numId <= 0) return { ok: false, error: "无效的提醒编号" };
    targetRow = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId);
    if (!targetRow) return { ok: false, error: `未找到提醒 #${numId}` };
  } else {
    const twoHoursAgoIso = new Date(nowMs - 2 * 3600_000).toISOString();
    targetRow = zeusDb.prepare(`
      SELECT * FROM reminders
      WHERE last_fired_at <> '' AND last_fired_at >= ?
      ORDER BY last_fired_at DESC, id DESC
      LIMIT 1
    `).get(twoHoursAgoIso);
    if (!targetRow) {
      targetRow = zeusDb.prepare(`
        SELECT * FROM reminders
        WHERE status = 'active' AND (recurrence <> 'once' OR fired = 0)
        ORDER BY (CASE WHEN snooze_until <> '' THEN snooze_until ELSE due_at END) ASC, id DESC
        LIMIT 1
      `).get();
    }
    if (!targetRow) {
      return { ok: false, error: "近 2 小时内无刚触发提醒，且当前无活跃提醒可顺延（请指定 #编号）" };
    }
  }

  const snoozeIso = new Date(nowMs + safeMins * 60_000).toISOString();
  zeusDb.prepare(`
    UPDATE reminders SET status = 'active', fired = 0, snooze_until = ? WHERE id = ?
  `).run(snoozeIso, targetRow.id);

  return {
    ok: true,
    snoozedMinutes: safeMins,
    snoozeUntil: snoozeIso,
    reminder: decorateReminderRow(zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(targetRow.id)),
  };
}

export function deleteReminder(id) {
  const numId = Number(id);
  if (!Number.isInteger(numId) || numId <= 0) return { ok: false, error: "无效的提醒编号" };
  const row = zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(numId);
  if (!row) return { ok: false, error: `未找到提醒 #${numId}` };
  zeusDb.prepare("DELETE FROM reminders WHERE id = ?").run(numId);
  return { ok: true, deletedId: numId, title: row.text };
}

/**
 * Scan and fire due reminders (respecting Beijing DND; zero backlog storms for recurring reminders).
 */
export async function processDueReminders(
  now = new Date(),
  { inDnd = false, onReminderFired = null } = {}
) {
  if (inDnd) {
    return { ok: true, skipped: "dnd", firedCount: 0, items: [] };
  }
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const nowIso = nowDate.toISOString();

  const dueRows = zeusDb.prepare(`
    SELECT * FROM reminders
    WHERE status = 'active'
      AND (recurrence <> 'once' OR fired = 0)
      AND (CASE WHEN snooze_until <> '' THEN snooze_until ELSE due_at END) <= ?
    ORDER BY id ASC
  `).all(nowIso);

  const firedItems = [];
  for (const rem of dueRows) {
    const rec = rem.recurrence || "once";
    const effectiveTriggerIso = rem.snooze_until || rem.due_at;
    const badge = rec === "once" ? "" : `（${formatRecurrenceBadge(rec, rem.due_at)}）`;
    const text = `【吉时交办提点 · #${rem.id}】${badge}\n• ${rem.text}`;
    const idemKey =
      rec === "once" && !rem.snooze_until && Number(rem.fire_count || 0) === 0
        ? `reminder:${rem.id}`
        : `reminder:${rem.id}:${effectiveTriggerIso}`;

    const txRes = runInZeusTx(() => {
      let upd;
      if (rec === "once") {
        upd = zeusDb.prepare(`
          UPDATE reminders
          SET fired = 1, status = 'done', snooze_until = '', last_fired_at = ?, fire_count = fire_count + 1
          WHERE id = ? AND status = 'active' AND fired = 0
        `).run(nowIso, rem.id);
      } else {
        const nextDueIso = computeNextOccurrenceIso(rec, rem.due_at, nowDate);
        upd = zeusDb.prepare(`
          UPDATE reminders
          SET due_at = ?, snooze_until = '', fired = 0, status = 'active',
              last_fired_at = ?, fire_count = fire_count + 1
          WHERE id = ? AND status = 'active'
            AND (CASE WHEN snooze_until <> '' THEN snooze_until ELSE due_at END) = ?
        `).run(nextDueIso, nowIso, rem.id, effectiveTriggerIso);
      }
      if (!upd || upd.changes !== 1) return null;
      return enqueueFeishuOutboxMessage(text, {
        idempotencyKey: idemKey,
        nowMs,
      });
    });

    if (!txRes?.ok) continue;

    if (typeof onReminderFired === "function") {
      try {
        onReminderFired({
          id: rem.id,
          text: rem.text,
          recurrence: rec,
          displayMessage: `【吉时交办提点 · #${rem.id}】${rem.text}`,
        });
      } catch {}
    }

    sendMacSystemNotification({
      title: "吉时交办提点 · I · ZEUS",
      body: rem.text,
      wing: "chronos",
    }).catch(() => {});

    await sendFeishuTextMessage(text, {
      idempotencyKey: idemKey,
      alreadyEnqueuedId: txRes.outboxId,
      nowMs,
    }).catch(() => {});

    firedItems.push(decorateReminderRow(zeusDb.prepare("SELECT * FROM reminders WHERE id = ?").get(rem.id)));
  }

  return { ok: true, firedCount: firedItems.length, items: firedItems };
}

export function formatRemindersListMarkdown(items) {
  if (!Array.isArray(items) || items.length === 0) {
    return "【吉时提醒台账】当前无活跃或暂停中的提醒事项。";
  }
  const lines = [`【吉时提醒台账 · 共 ${items.length} 项】`];
  for (const r of items) {
    const st = r.status === "paused" ? " [已暂停]" : "";
    const snz = r.snooze_until ? `（已推迟至 ${formatBeijingDateTime(r.snooze_until)}）` : `（下次 ${r.beijing_due}）`;
    lines.push(`• #${r.id}${st} [${r.recurrence_badge}] ${r.text} ${snz}`);
  }
  lines.push("指令：「推迟 30分钟」「完成提醒 #编号」「暂停提醒 #编号」「恢复提醒 #编号」「删除提醒 #编号」");
  return lines.join("\n");
}

export function manageReminders({
  action = "list",
  id = null,
  minutes = 30,
  includeDone = false,
  now = new Date(),
} = {}) {
  const act = String(action || "list").trim().toLowerCase();
  if (act === "list") {
    const items = listReminders({ includeDone: Boolean(includeDone) });
    return { ok: true, count: items.length, items };
  }
  if (act === "complete") return completeReminder(id, now);
  if (act === "pause") return pauseReminder(id);
  if (act === "resume") return resumeReminder(id, now);
  if (act === "snooze") return snoozeReminder(id, minutes, now);
  if (act === "delete") return deleteReminder(id);
  return { ok: false, error: `未知提醒管理操作: ${act}` };
}
