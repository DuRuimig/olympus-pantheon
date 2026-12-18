import fs from "node:fs";
import path from "node:path";
import { OLYMPUS_ROOT } from "../config-paths.mjs";

const RADAR_ROOT = process.env.ARTEMIS_RADAR_ROOT || path.resolve(OLYMPUS_ROOT, "../artemis-radar");

export async function handleDeityRequest() {
  return {
    deity: "artemis",
    title: "IV · ARTEMIS — 阿尔忒弥斯月夜狩猎台",
    status: "standby_shell",
    radarRootPresent: fs.existsSync(RADAR_ROOT),
    sentinelMode: "remote_vps_2c4g",
    localCrawlerCount: 0,
    notes: "海外 VPS 哨兵与本地狩猎靶盘接口已预留，Mac 本机保持零爬虫驻留。",
    updatedAt: new Date().toISOString(),
  };
}
