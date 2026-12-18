/**
 * I · ZEUS — macOS Native Top-Right Notification Banner Bridge (0 MB resident)
 * Wraps runtime/zeus/OlympusHerald.app so notifications slide from top-right of macOS
 * just like WeChat even when Olympus window is completely closed, without re-signing Olympus.app.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getZeusKv, PROJECT_ROOT } from "./store.mjs";
import { getHomeClockParts, parseHmToMinutes } from "./time.mjs";

function resolveHeraldBin() {
  if (process.env.OLYMPUS_HERALD_BIN) return process.env.OLYMPUS_HERALD_BIN;
  const candidates = [
    path.join(PROJECT_ROOT, "dist", "OlympusHerald.app", "Contents", "MacOS", "OlympusHerald"),
    path.join(PROJECT_ROOT, "runtime", "zeus", "OlympusHerald.app", "Contents", "MacOS", "OlympusHerald"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}

export function isCurrentlyInDnd(now = new Date()) {
  const cfg = getZeusKv("chronos_config", { dndStart: "01:00", dndEnd: "08:30" });
  const startM = parseHmToMinutes(cfg.dndStart, 60);
  const endM = parseHmToMinutes(cfg.dndEnd, 8 * 60 + 30);
  // Always anchor DND to Beijing time (Asia/Shanghai), immune to macOS US timezone disguise
  const curM = getHomeClockParts(now).minutesOfDay;
  if (startM === endM) return false;
  if (startM < endM) {
    return curM >= startM && curM < endM;
  }
  return curM >= startM || curM < endM;
}

function runHeraldArgs(args, timeoutMs = 6000) {
  return new Promise((resolve) => {
    if (process.env.ZEUS_HERALD_DRY_RUN === "1") {
      resolve({ ok: true, dryRun: true, status: "authorized", authorized: true });
      return;
    }
    const heraldBin = resolveHeraldBin();
    if (!fs.existsSync(heraldBin)) {
      if (Array.isArray(args) && args.includes("--check")) {
        resolve({ ok: true, status: "browser_preview", authorized: false });
        return;
      }
      resolve({ ok: false, error: "OlympusHerald binary not built yet (run bash native/build.sh)" });
      return;
    }
    execFile(heraldBin, args, { timeout: timeoutMs }, (err, stdout) => {
      const text = String(stdout || "").trim();
      if (text) {
        try {
          resolve(JSON.parse(text));
          return;
        } catch {
          // fall through
        }
      }
      if (err) {
        resolve({ ok: false, error: String(err.message || err) });
      } else {
        resolve({ ok: true });
      }
    });
  });
}

export async function getMacNotificationStatus() {
  return runHeraldArgs(["--check"], 4000);
}

export async function requestMacNotificationPermission() {
  const res = await runHeraldArgs(["--request-auth"], 8000);
  if (res && res.granted === false) {
    // Open macOS Notification Settings pane so user can toggle if previously denied
    execFile("/usr/bin/open", ["x-apple.systempreferences:com.apple.Notifications-Settings.extension"], () => {});
  }
  return res;
}

export async function sendMacSystemNotification({
  title = "I · ZEUS — 宙斯雷霆统帅",
  subtitle = "",
  body = "",
  category = "ZEUS_ALERT",
  wing = "throne",
  warrantId = "",
  silent = false,
  bypassDnd = false,
}) {
  if (!bypassDnd && isCurrentlyInDnd()) {
    return { ok: true, skipped: "dnd_active" };
  }
  const payload = JSON.stringify({
    title,
    subtitle,
    body: String(body || "").slice(0, 220),
    category,
    wing,
    warrantId,
    silent,
  });
  return runHeraldArgs(["--send", payload], 7000);
}
