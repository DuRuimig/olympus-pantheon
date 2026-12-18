/**
 * I · ZEUS — Canonical Beijing Timezone (Asia/Shanghai) Clock Helpers
 * Anchors DND sleep sectors, dawn briefings, budget rollovers, reminders, and chronicles
 * to Beijing time even when macOS system clock is disguised (e.g. America/Los_Angeles via II · HERMES).
 */

export const HOME_TIMEZONE = "Asia/Shanghai";

const PARTS_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: HOME_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export function getHomeClockParts(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const parts = PARTS_FMT.formatToParts(d);
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);
  const second = Number(map.second);
  const pad2 = (n) => String(n).padStart(2, "0");
  const dayKey = `${year}-${pad2(month)}-${pad2(day)}`;
  const monthKey = `${year}-${pad2(month)}`;
  const hourIsoPrefix = `${dayKey}T${pad2(hour)}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    minutesOfDay: hour * 60 + minute,
    dayKey,
    monthKey,
    hourIsoPrefix,
  };
}

export function getHomeDayKey(now = new Date()) {
  return getHomeClockParts(now).dayKey;
}

export function getHomeMonthKey(now = new Date()) {
  return getHomeClockParts(now).monthKey;
}

export function parseHmToMinutes(hhmm, fallbackMinutes = null) {
  const m = String(hhmm || "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMinutes;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return fallbackMinutes;
  }
  return hh * 60 + mm;
}

/**
 * Constructs an exact Date for a Beijing (UTC+8, no DST) wall-clock time.
 */
export function buildHomeDateFromHm({ dayOffset = 0, hour, minute = 0, now = new Date() }) {
  const base = getHomeClockParts(now);
  const clampedH = Math.max(0, Math.min(23, Math.floor(Number(hour) || 0)));
  const clampedM = Math.max(0, Math.min(59, Math.floor(Number(minute) || 0)));
  // Asia/Shanghai is permanently UTC+08:00 (no DST since 1991)
  const utcMs = Date.UTC(base.year, base.month - 1, base.day + dayOffset, clampedH - 8, clampedM, 0, 0);
  return new Date(utcMs);
}
