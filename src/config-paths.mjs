import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

if (process.argv.includes("--sandbox-preview")) {
  if (!process.env.OLYMPUS_SANDBOX_PREVIEW) process.env.OLYMPUS_SANDBOX_PREVIEW = "1";
  if (!process.env.OLYMPUS_DEMO_CAPSULES) process.env.OLYMPUS_DEMO_CAPSULES = "1";
}

export const OLYMPUS_ROOT = path.resolve(process.env.OLYMPUS_ROOT || path.resolve(__dirname, ".."));
export const OLYMPUS_DATA_DIR = path.resolve(process.env.OLYMPUS_DATA_DIR || path.join(OLYMPUS_ROOT, "data"));
export const OLYMPUS_HOST = String(process.env.OLYMPUS_HOST || "127.0.0.1").trim() || "127.0.0.1";
export const OLYMPUS_PORT = Number(process.env.OLYMPUS_PORT || process.env.OLYMPUS_BUS_PORT || 17880);
export const NODE_BIN = process.execPath;
export const OLYMPUS_BUNDLE_ID = String(process.env.OLYMPUS_BUNDLE_ID || "dev.olympus.pantheon").trim();

export function resolveMuseHubRoot() {
  const envRoot = String(process.env.MUSE_HUB_ROOT || "").trim();
  if (envRoot) return path.resolve(envRoot);

  const candidates = [
    path.resolve(OLYMPUS_ROOT, "../04-MUSE-GitHub公开版"),
    path.resolve(OLYMPUS_ROOT, "../muse-memory-hub"),
    path.resolve(OLYMPUS_ROOT, "../packages/muse-memory-hub"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "src", "db.mjs"))) {
      return candidate;
    }
  }
  return path.resolve(OLYMPUS_ROOT, "../muse-memory-hub");
}

export const MUSE_HUB_ROOT = resolveMuseHubRoot();

export function resolveBinaryInPath(binName, envOverride = "") {
  const explicit = String(envOverride || "").trim();
  if (explicit) return explicit;

  const home = os.homedir();
  const pathDirs = String(process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean);
  const searchDirs = [
    ...pathDirs,
    path.join(home, ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ];
  for (const dir of searchDirs) {
    const full = path.join(dir, binName);
    try {
      if (fs.existsSync(full)) return full;
    } catch {
      // ignore unreadable PATH entries
    }
  }
  return path.join(home, ".local", "bin", binName);
}

export function isSandboxPreviewEnabled() {
  return process.env.OLYMPUS_SANDBOX_PREVIEW === "1" || process.argv.includes("--sandbox-preview");
}

export function isDemoCapsulesForced() {
  return process.env.OLYMPUS_DEMO_CAPSULES === "1" || process.argv.includes("--sandbox-preview");
}
