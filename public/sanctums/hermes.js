// ============================================================================
// II · HERMES — 赫尔墨斯跨界路由与当地数字身份伪装内殿
// Clean Static Great-Circle Compass + V9 Gaussian Pillars + 5-Layer Horological Astrolabe
// ============================================================================

const MERIDIANS = [
  [250, "120°E"],
  [472, "150°E"],
  [688, "180°"],
  [905, "150°W"],
  [1124, "120°W"],
];

// Exact bas-relief coastline coordinates on 1376×768 Pacific plate
const MAP_COORDS = {
  cn: { x: 364, y: 344 },
  hk: { x: 322, y: 394, nameEn: "Hong Kong" },
  tw: { x: 365, y: 383, nameEn: "Taipei" },
  jp: { x: 468, y: 316, nameEn: "Tokyo" },
  us2: { x: 965, y: 425, nameEn: "LA · US2" },
  us: { x: 984, y: 326, nameEn: "Los Angeles" },
};

const COMPASS_CX = 656;
const COMPASS_CY = 266;
const COMPASS_R = 178;
const COMPASS_ROUT = 196;
const COMPASS_YS = [118, 192, 266, 340, 414];
const HARBOUR_YS = [96, 164, 232, 300, 368, 436];
const HARBOUR_KEYS = ["us", "tw", "jp", "hk", "direct", "us2"];

const FLEET_META = [
  { key: "claude", title: "I · Claude 主力风控舰队", desc: "Claude.app / CLI · Stripe · Auth0 · Persona · Turnstile", countLabel: "75 域 ▸" },
  { key: "gemini", title: "II · Gemini 科研探索舰队", desc: "Antigravity · AIStudio(ZCode) · Flow · NotebookLM", countLabel: "53 域 ▸" },
  { key: "openai", title: "III · OpenAI & Codex 舰队", desc: "ChatGPT.app · codex CLI · WorkOS · Sora · LiveKit", countLabel: "30 域 ▸" },
  { key: "otherAi", title: "IV · 学术检索 & 4K 贸易船", desc: "Cursor / Perplexity 随主港 · YouTube 4K 借香港省流", countLabel: "省流 ▸" },
  { key: "directCn", title: "V · 大陆校园与内海直航船", desc: "知网 cnki · 飞书 · 微信 · B站 · DeepSeek / Kimi", countLabel: "白名单 ▸" },
];

const REGION_LABELS = {
  us2: { zh: "美西备用", cityZh: "美西备用", full: "美西备用 · 洛杉矶", en: "US2 · 美西备用", portTitle: "US2 · 美西备用 · Los Angeles" },
  us: { zh: "美国", cityZh: "洛杉矶", full: "美国 · 南加州驻地", en: "America · 美国", portTitle: "058° · 洛杉矶主权港 · Los Angeles" },
  tw: { zh: "台湾", cityZh: "台北", full: "台湾 · 新北台北驻地", en: "Taiwan · 台湾", portTitle: "076° · 台北独立专港 · Taipei" },
  jp: { zh: "日本", cityZh: "东京", full: "日本 · 东京关东驻地", en: "Japan · 日本", portTitle: "092° · 东京备用锚地 · Tokyo" },
  hk: { zh: "香港", cityZh: "香港", full: "香港 · 贸易自由港", en: "Hong Kong · 香港", portTitle: "118° · 香港贸易自由港 · Hong Kong" },
};

let mountContainer = null;
let hostCtx = null;
let abortCtrl = null;
let eventSource = null;
let clockTimer = null;
let connPollTimer = null;
let themeObserver = null;
let toastTimer = null;
let riskConfirmCallback = null;
let riskCooldownTimer = null;
let riskScanEpoch = 0;

const ui = {
  wing: "atlas", // atlas | routing | oracle | vault
  inspectRegion: "us",
  selectedVault: "us",
  verifyingOracle: false,
  busyTeleport: false,
  payload: null,
  traffic: { up: 0, down: 0 },
  connSummary: { count: 0, portCounts: { us: 0, us2: 0, tw: 0, jp: 0, hk: 0, direct: 0 }, connections: [] },
  cleaner: {
    open: false,
    mode: "standard",
    includeKeychain: false,
    confirmKeychain: false,
    autoQuitClaude: true,
    loading: false,
    executing: false,
    restoring: false,
    confirmingRestore: false,
    status: null,
    preview: null,
    lastResult: null,
    error: "",
  },
};

function formatBytesSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (v) => String(v).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytesRate(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B/s`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
}

async function apiGet(url, signal) {
  const r = await fetch(url, { cache: "no-store", ...(signal ? { signal } : {}) });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j;
}

function compactExitTag(chains) {
  const blob = Array.isArray(chains) ? chains.join(" ") : "";
  if (blob.includes("EXIT-US2")) return "US2";
  if (blob.includes("EXIT-US")) return "US";
  if (blob.includes("EXIT-TW")) return "TW";
  if (blob.includes("EXIT-JP")) return "JP";
  if (blob.includes("EXIT-HK") || blob.includes("视频池")) return "HK";
  if (blob.includes("DIRECT")) return "直连";
  return "代理";
}

function compactProcessName(raw) {
  const s = String(raw || "System").trim();
  return s
    .replace(/^Google Chrome(?:\s+Helper(?:\s*\([^)]*\))?)?$/i, "Chrome")
    .replace(/\s+Helper(?:\s*\([^)]*\))?$/i, "")
    .replace(/\.app$/i, "")
    .slice(0, 18);
}

async function apiPost(url, body = {}) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error || `HTTP ${r.status}`);
  return j;
}

function showToast(msg, duration = 3200) {
  const el = mountContainer?.querySelector("#hm-toast");
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (el) el.hidden = true;
  }, duration);
}

function buildRulerTicksSvg() {
  const out = [];
  for (let x = 18; x < 1360; x += 11) {
    if (MERIDIANS.some(([mx]) => Math.abs(x - mx) <= 6)) continue;
    const isMid = x % 55 < 11;
    out.push(`<line x1="${x}" y1="${isMid ? 17.5 : 20}" x2="${x}" y2="23" class="${isMid ? "hm-tick-mid" : "hm-tick-min"}" />`);
  }
  for (const [mx, lbl] of MERIDIANS) {
    out.push(`<line x1="${mx}" y1="15" x2="${mx}" y2="23" class="hm-tick-maj" />`);
    out.push(`<text x="${mx}" y="11.5" class="hm-ruler-txt">${lbl}</text>`);
  }
  return out.join("");
}

function formatDualClock() {
  const now = new Date();
  const bj = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(now);
  const sysTz = ui.payload?.engine?.systemTz || Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Los_Angeles";
  let localStr = "";
  try {
    localStr = new Intl.DateTimeFormat("en-GB", {
      timeZone: sysTz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(now);
  } catch {
    localStr = bj;
  }
  const city = sysTz.split("/").pop().replace(/_/g, " ");
  return `北京 ${bj} · ${city} ${localStr}`;
}

const ICON_SUN_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4.4"/><path d="M12 2.4v2.3M12 19.3v2.3M5.2 5.2l1.6 1.6M17.2 17.2l1.6 1.6M2.4 12h2.3M19.3 12h2.3M5.2 18.8l1.6-1.6M17.2 6.8l1.6-1.6"/></svg>`;
const ICON_MOON_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.4 14.8A8.5 8.5 0 0 1 9.2 3.6a8.5 8.5 0 1 0 11.2 11.2Z"/></svg>`;

function updateClockAndThemeIcon() {
  const el = mountContainer?.querySelector("#hm-clock-slip");
  if (el) el.textContent = formatDualClock();
  const thIcon = mountContainer?.querySelector("#hm-theme-icon");
  if (thIcon) {
    const isNight = document.documentElement.getAttribute("data-theme") === "night";
    thIcon.innerHTML = isNight ? ICON_SUN_SVG : ICON_MOON_SVG;
  }
}

function toggleRealmThemeSafely() {
  const prev = document.documentElement.getAttribute("data-theme") || "day";
  const hostBtn = document.getElementById("sanctum-theme-btn");
  if (hostBtn) {
    hostBtn.click();
  }
  // Fallback guarantee if host button didn't flip data-theme immediately
  const after = document.documentElement.getAttribute("data-theme") || "day";
  if (after === prev) {
    const next = prev === "night" ? "day" : "night";
    document.documentElement.setAttribute("data-theme", next);
    if (window.webkit?.messageHandlers?.setAppearance) {
      window.webkit.messageHandlers.setAppearance.postMessage(next);
    }
    fetch("/api/olympus/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: next }),
    }).catch(() => {});
  }
  renderAll();
}

function getSplitMap(routes) {
  const mainReg = routes?.claude || "us";
  const byRegion = { us: [], us2: [], tw: [], jp: [], hk: [] };
  const labelMap = { claude: "Claude", gemini: "Gemini", openai: "OpenAI", otherAi: "学术" };
  for (const ch of ["claude", "gemini", "openai", "otherAi"]) {
    const r = routes?.[ch] || mainReg;
    if (byRegion[r]) byRegion[r].push(labelMap[ch]);
  }
  return { mainReg, byRegion };
}

function compactRoleSummary(list, isMain) {
  if (!list || list.length === 0) return isMain ? "主驻地" : "待命";
  if (isMain) {
    if (list.length >= 4) return "主驻地 · 全舰队同路";
    if (list.length === 3) return `主驻地 · ${list[0]} / ${list[1]} 等`;
    return `主驻地 · ${list.join(" / ")}`;
  }
  if (list.length >= 3) return `独立分流 · ${list[0]} 等 ${list.length} 路`;
  return `独立分流 · ${list.join(" / ")}`;
}

// ============================================================================
// WING 1: ATLAS · 航线海图 (1:1 V9 Gaussian Blurred Light Pillars + Auto-Flex HTML Cards!)
// ============================================================================
function renderAtlasWing() {
  const svg = mountContainer?.querySelector("#hm-atlas-svg");
  const labelsEl = mountContainer?.querySelector("#hm-atlas-labels");
  if (!svg || !labelsEl || !ui.payload) return;

  const { state, engine } = ui.payload;
  const { mainReg, byRegion } = getSplitMap(state.routes);
  const slots = state.slots || {};
  const isNight = document.documentElement.getAttribute("data-theme") === "night";

  const cn = MAP_COORDS.cn;
  const mainPt = MAP_COORDS[mainReg] || MAP_COORDS.us;

  // Build engraved 180° meridian compass ticks
  const CX = 688;
  const CY = 442;
  const cTicks = [];
  for (let deg = 0; deg < 360; deg += 10) {
    const rad = (deg * Math.PI) / 180;
    const r1 = deg % 30 === 0 ? 104 : 108;
    const r2 = 113;
    cTicks.push(
      `<line x1="${(CX + r1 * Math.cos(rad)).toFixed(1)}" y1="${(CY + r1 * Math.sin(rad)).toFixed(1)}" ` +
      `x2="${(CX + r2 * Math.cos(rad)).toFixed(1)}" y2="${(CY + r2 * Math.sin(rad)).toFixed(1)}" stroke-width="${deg % 90 === 0 ? 0.9 : 0.6}" />`
    );
  }

  const out = [isNight ? `
    <defs>
      <linearGradient id="hm-livingArc" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#A8997E" stop-opacity="0.72" />
        <stop offset="50%" stop-color="#E6D7B9" stop-opacity="0.98" />
        <stop offset="100%" stop-color="#FFFDF7" stop-opacity="1" />
      </linearGradient>
      <linearGradient id="hm-beaconOuter" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#EAD8B4" stop-opacity="0.60" />
        <stop offset="40%" stop-color="#E4D2AE" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#DFCEAA" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-beaconInner" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#FFFDF6" stop-opacity="0.96" />
        <stop offset="48%" stop-color="#F2E4C6" stop-opacity="0.50" />
        <stop offset="100%" stop-color="#E6D5B2" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-beaconCore" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
        <stop offset="58%" stop-color="#FAF0DA" stop-opacity="0.65" />
        <stop offset="100%" stop-color="#EFE0C0" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-splitOuter" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#D6E6EE" stop-opacity="0.72" />
        <stop offset="50%" stop-color="#C4DAE6" stop-opacity="0.32" />
        <stop offset="100%" stop-color="#B8D0E0" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-splitCore" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.98" />
        <stop offset="55%" stop-color="#F2F9FD" stop-opacity="0.75" />
        <stop offset="100%" stop-color="#C2D8E8" stop-opacity="0" />
      </linearGradient>
      <radialGradient id="hm-mainPool" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#FFFDF6" stop-opacity="0.92" />
        <stop offset="40%" stop-color="#EADAB9" stop-opacity="0.52" />
        <stop offset="100%" stop-color="#D8C6A2" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="hm-splitPool" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#F2F8FC" stop-opacity="0.80" />
        <stop offset="50%" stop-color="#B8D0E0" stop-opacity="0.34" />
        <stop offset="100%" stop-color="#B8D0E0" stop-opacity="0" />
      </radialGradient>
      <filter id="hm-softGlow" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="2.8" result="blur" />
        <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
      <filter id="hm-beamOuterBlur" x="-80%" y="-20%" width="260%" height="140%">
        <feGaussianBlur stdDeviation="9 4" />
      </filter>
      <filter id="hm-beamInnerBlur" x="-80%" y="-20%" width="260%" height="140%">
        <feGaussianBlur stdDeviation="3.2 2" />
      </filter>
    </defs>` : `
    <defs>
      <linearGradient id="hm-livingArc" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#9A7E4E" stop-opacity="0.80" />
        <stop offset="52%" stop-color="#846735" stop-opacity="0.96" />
        <stop offset="100%" stop-color="#694E20" stop-opacity="1" />
      </linearGradient>
      <linearGradient id="hm-beaconOuter" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#C8A25E" stop-opacity="0.68" />
        <stop offset="45%" stop-color="#C8A25E" stop-opacity="0.32" />
        <stop offset="100%" stop-color="#C8A25E" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-beaconInner" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#AD853C" stop-opacity="0.84" />
        <stop offset="50%" stop-color="#B8924C" stop-opacity="0.44" />
        <stop offset="100%" stop-color="#C8A25E" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-beaconCore" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#755722" stop-opacity="0.95" />
        <stop offset="60%" stop-color="#9B7738" stop-opacity="0.58" />
        <stop offset="100%" stop-color="#B8924C" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-splitOuter" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#5B88A6" stop-opacity="0.62" />
        <stop offset="50%" stop-color="#5B88A6" stop-opacity="0.28" />
        <stop offset="100%" stop-color="#5B88A6" stop-opacity="0" />
      </linearGradient>
      <linearGradient id="hm-splitCore" x1="0%" y1="100%" x2="0%" y2="0%">
        <stop offset="0%" stop-color="#356280" stop-opacity="0.94" />
        <stop offset="55%" stop-color="#4D7B9B" stop-opacity="0.60" />
        <stop offset="100%" stop-color="#6E96B2" stop-opacity="0" />
      </linearGradient>
      <radialGradient id="hm-mainPool" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#C29B52" stop-opacity="0.68" />
        <stop offset="45%" stop-color="#C9A663" stop-opacity="0.34" />
        <stop offset="100%" stop-color="#C9A663" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="hm-splitPool" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#5B88A6" stop-opacity="0.58" />
        <stop offset="50%" stop-color="#6E96B2" stop-opacity="0.26" />
        <stop offset="100%" stop-color="#6E96B2" stop-opacity="0" />
      </radialGradient>
      <filter id="hm-softGlow" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur stdDeviation="2.2" result="blur" />
        <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
      </filter>
      <filter id="hm-beamOuterBlur" x="-80%" y="-20%" width="260%" height="140%">
        <feGaussianBlur stdDeviation="9 4" />
      </filter>
      <filter id="hm-beamInnerBlur" x="-80%" y="-20%" width="260%" height="140%">
        <feGaussianBlur stdDeviation="3.2 2" />
      </filter>
    </defs>`, `

    <g class="hm-compass-bg">
      <circle cx="${CX}" cy="${CY}" r="113" stroke-width="0.7" />
      <circle cx="${CX}" cy="${CY}" r="96" stroke-width="0.55" stroke-dasharray="2 4" />
      <line x1="${CX - 124}" y1="${CY}" x2="${CX + 124}" y2="${CY}" stroke-width="0.55" />
      <line x1="${CX}" y1="${CY - 124}" x2="${CX}" y2="${CY + 124}" stroke-width="0.55" />
      ${cTicks.join("")}
    </g>
    <text x="${CX}" y="${CY + 131}" class="hm-compass-lbl">Pacific Meridian · 180°</text>
  `];

  // Subtle daily Hong Kong & dormant routes
  out.push(`<path d="M ${cn.x},${cn.y} Q 340,374 ${MAP_COORDS.hk.x},${MAP_COORDS.hk.y}" fill="none" stroke="${isNight ? "rgba(132,142,154,0.42)" : "rgba(104,116,130,0.52)"}" stroke-width="1.15" stroke-dasharray="2.5 3.5" />`);

  // Dormant / Secondary Split Routes & Gaussian Secondary Light Spires
  for (const reg of ["us", "us2", "tw", "jp"]) {
    const pt = MAP_COORDS[reg];
    if (reg === mainReg) continue;
    const hasSplit = byRegion[reg]?.length > 0;
    const qx = (reg === "us" || reg === "us2") ? 674 : (cn.x + pt.x) / 2 + 12;
    const qy = (reg === "us" || reg === "us2") ? 148 : Math.min(cn.y, pt.y) - 24;
    if (!hasSplit) {
      out.push(`<path d="M ${cn.x},${cn.y} Q ${qx.toFixed(1)},${qy.toFixed(1)} ${pt.x},${pt.y}" fill="none" stroke="${isNight ? "rgba(158,148,130,0.28)" : "rgba(128,112,86,0.40)"}" stroke-width="1.05" stroke-dasharray="2 4" />`);
    } else {
      out.push(`<path d="M ${cn.x},${cn.y} Q ${qx.toFixed(1)},${qy.toFixed(1)} ${pt.x},${pt.y}" fill="none" stroke="rgba(104, 146, 174, 0.36)" stroke-width="5" stroke-linecap="round" />`);
      out.push(`<path d="M ${cn.x},${cn.y} Q ${qx.toFixed(1)},${qy.toFixed(1)} ${pt.x},${pt.y}" fill="none" stroke="#5E89A8" stroke-width="1.95" stroke-dasharray="4 2.5" stroke-linecap="round" />`);
      out.push(`<ellipse cx="${pt.x}" cy="${pt.y}" rx="28" ry="12" fill="url(#hm-splitPool)" />`);
      out.push(`<polygon points="${pt.x - 13},${pt.y} ${pt.x + 13},${pt.y} ${pt.x + 20},${pt.y - 116} ${pt.x - 20},${pt.y - 116}" fill="url(#hm-splitOuter)" filter="url(#hm-beamInnerBlur)" />`);
      out.push(`<line x1="${pt.x}" y1="${pt.y}" x2="${pt.x}" y2="${pt.y - 102}" stroke="url(#hm-splitCore)" stroke-width="1.8" stroke-linecap="round" />`);
    }
  }

  // Primary Sovereign Great-Circle Route + V9 Three-Layer Gaussian Celestial Light Pillar!
  const mqx = (mainReg === "us" || mainReg === "us2") ? 674 : (cn.x + mainPt.x) / 2 + 14;
  const mqy = (mainReg === "us" || mainReg === "us2") ? 148 : Math.min(cn.y, mainPt.y) - 42;
  out.push(`<path d="M ${cn.x},${cn.y} Q ${mqx.toFixed(1)},${mqy.toFixed(1)} ${mainPt.x},${mainPt.y}" fill="none" stroke="${isNight ? "rgba(222, 204, 168, 0.30)" : "rgba(166, 134, 76, 0.28)"}" stroke-width="8" stroke-linecap="round" />`);
  out.push(`<path d="M ${cn.x},${cn.y} Q ${mqx.toFixed(1)},${mqy.toFixed(1)} ${mainPt.x},${mainPt.y}" fill="none" stroke="url(#hm-livingArc)" stroke-width="${isNight ? "2.4" : "2.55"}" stroke-linecap="round" filter="url(#hm-softGlow)" />`);

  for (const t of [0.26, 0.50, 0.74]) {
    const px = (1 - t) * (1 - t) * cn.x + 2 * (1 - t) * t * mqx + t * t * mainPt.x;
    const py = (1 - t) * (1 - t) * cn.y + 2 * (1 - t) * t * mqy + t * t * mainPt.y;
    const dotFill = isNight ? "#FFFDF6" : "#FFFDF8";
    const dotStroke = isNight ? "none" : "#7A5D2B";
    out.push(`<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${t === 0.5 ? 2.8 : 2.3}" fill="${dotFill}" stroke="${dotStroke}" stroke-width="${isNight ? 0 : 1.1}" opacity="${t === 0.5 ? 0.98 : 0.90}" ${t === 0.5 && isNight ? 'filter="url(#hm-softGlow)"' : ""} />`);
  }

  const topYOuter = Math.max(84, mainPt.y - 238);
  const topYInner = Math.max(96, mainPt.y - 224);
  const topYCore = Math.max(110, mainPt.y - 210);
  out.push(`<ellipse cx="${mainPt.x}" cy="${mainPt.y}" rx="46" ry="20" fill="url(#hm-mainPool)" />`);
  out.push(`<polygon points="${mainPt.x - 22},${mainPt.y} ${mainPt.x + 22},${mainPt.y} ${mainPt.x + 38},${topYOuter} ${mainPt.x - 38},${topYOuter}" fill="url(#hm-beaconOuter)" filter="url(#hm-beamOuterBlur)" />`);
  out.push(`<polygon points="${mainPt.x - 9},${mainPt.y} ${mainPt.x + 9},${mainPt.y} ${mainPt.x + 15},${topYInner} ${mainPt.x - 15},${topYInner}" fill="url(#hm-beaconInner)" filter="url(#hm-beamInnerBlur)" />`);
  out.push(`<line x1="${mainPt.x}" y1="${mainPt.y}" x2="${mainPt.x}" y2="${topYCore}" stroke="url(#hm-beaconCore)" stroke-width="2.0" stroke-linecap="round" />`);

  // Coastline Pins (Theme-aware fills so Night basalt never shows harsh white dots)
  const pinFillBase = isNight ? "#1a222c" : "#FBF9F4";
  const pinFillMain = isNight ? "#242e3b" : "#FFFDF8";
  const pinFillSplit = isNight ? "#1c2a36" : "#F7FBFF";
  out.push(`<circle cx="${cn.x}" cy="${cn.y}" r="5.0" fill="${pinFillBase}" stroke="#9B8B70" stroke-width="1.7" />`);
  out.push(`<circle cx="${cn.x}" cy="${cn.y}" r="2.0" fill="#8E8168" />`);
  out.push(`<circle cx="${MAP_COORDS.hk.x}" cy="${MAP_COORDS.hk.y}" r="3.6" fill="${pinFillBase}" stroke="#858F9B" stroke-width="1.3" />`);

  for (const reg of ["us", "us2", "tw", "jp"]) {
    const pt = MAP_COORDS[reg];
    const isMain = reg === mainReg;
    const isSplit = !isMain && byRegion[reg]?.length > 0;
    if (isMain) {
      out.push(`<circle cx="${pt.x}" cy="${pt.y}" r="7.0" fill="${pinFillMain}" stroke="#B6A07A" stroke-width="2.0" />`);
      out.push(`<circle cx="${pt.x}" cy="${pt.y}" r="3.0" fill="${isNight ? "#ebd9b4" : "#9E8966"}" />`);
    } else if (isSplit) {
      out.push(`<circle cx="${pt.x}" cy="${pt.y}" r="5.2" fill="${pinFillSplit}" stroke="#7A9BB0" stroke-width="1.8" />`);
      out.push(`<circle cx="${pt.x}" cy="${pt.y}" r="2.1" fill="${isNight ? "#95bdd8" : "#687F8C"}" />`);
    } else {
      out.push(`<circle cx="${pt.x}" cy="${pt.y}" r="3.6" fill="${pinFillBase}" stroke="#9E9482" stroke-width="1.3" />`);
    }
  }
  svg.innerHTML = out.join("");

  // HTML Auto-Flex Map Labels (Zero SVG Text Collision!)
  const pctX = (x) => `${((x / 1376) * 100).toFixed(3)}%`;
  const pctY = (y) => `${((y / 768) * 100).toFixed(3)}%`;

  const htmlCards = [
    `<div class="hm-map-pin-card hm-origin-card" style="left:${pctX(cn.x)}; top:${pctY(cn.y)};">
      <div class="hm-orig-l1">东八区 · 本机原乡</div>
      <div class="hm-orig-l2">大陆知网 · 微信飞书直连</div>
    </div>`,
    `<button type="button" class="hm-map-pin-card hm-whisper-slip" data-atlas-reg="hk" style="left:${pctX(MAP_COORDS.hk.x - 11)}; top:${pctY(MAP_COORDS.hk.y - 4)}; transform:translate(-100%, 0);">
      <span class="hm-ws-code">Hong Kong</span><span class="hm-ws-main">· 香港</span>
      <span class="hm-ws-faint">· ${esc(slots.hk?.latencyMs ? `${slots.hk.latencyMs} ms · 日常省流` : "日常与 4K 省流")}</span>
    </button>`,
  ];

  for (const reg of ["us", "us2", "tw", "jp"]) {
    const pt = MAP_COORDS[reg];
    const slot = slots[reg] || {};
    const isMain = reg === mainReg;
    const isSplit = !isMain && byRegion[reg]?.length > 0;
    const lat = slot.latencyMs ? `${slot.latencyMs} ms` : "待命";
    const trust = slot.purity?.claudeTrust != null ? `信誉 ${slot.purity.claudeTrust}` : (slot.sourceBadge || "原生家宽");
    const isp = slot.displayIsp || "原生静态家宽";

    // Offset tuning so TW (grows down) & JP (grows up) never collide under any main/split combination
    let offStyle = "";
    if (reg === "us2") {
      offStyle = `left:${pctX(pt.x + 18)}; top:${pctY(pt.y)}; transform:translate(0, -20%);`;
    } else if (reg === "us") {
      offStyle = `left:${pctX(pt.x + 18)}; top:${pctY(pt.y)}; transform:translate(0, -64%);`;
    } else if (reg === "tw") {
      offStyle = `left:${pctX(pt.x + 16)}; top:${pctY(pt.y - 4)};`;
    } else {
      offStyle = `left:${pctX(pt.x + 14)}; top:${pctY(pt.y - 8)}; transform:translate(0, -100%);`;
    }

    if (isMain) {
      const tzOk = engine.tenDimMain?.items?.[2]?.ok;
      const statusLine = tzOk
        ? `${slot.tzLabel || "当地时区"} & Locale 已对齐 · 同国 DoH 零泄漏`
        : `路由已锁死 · 点下方「一键移居当地」同步时区语言`;
      htmlCards.push(`
        <div class="hm-map-pin-card hm-main-city-slip" style="${offStyle}">
          <div class="hm-mcs-top">
            <span class="hm-mcs-name">${esc(pt.nameEn)} · ${esc(REGION_LABELS[reg].cityZh)}</span>
            <span class="hm-mcs-pill">${esc(compactRoleSummary(byRegion[reg], true))}</span>
          </div>
          <div class="hm-mcs-mid">${esc(lat)} · ${esc(isp)} · ${esc(trust)}</div>
          <div class="hm-mcs-bot">${esc(statusLine)}</div>
        </div>
      `);
    } else if (isSplit) {
      htmlCards.push(`
        <button type="button" class="hm-map-pin-card hm-split-city-slip" data-atlas-reg="${reg}" style="${offStyle}">
          <div class="hm-scs-top">
            <span>${esc(pt.nameEn)} · ${esc(REGION_LABELS[reg].cityZh)}</span>
            <span class="hm-scs-pill">${esc(compactRoleSummary(byRegion[reg], false))}</span>
          </div>
          <div class="hm-scs-bot">${esc(lat)} · ${esc(isp)} · ${esc(trust)}</div>
        </button>
      `);
    } else {
      htmlCards.push(`
        <button type="button" class="hm-map-pin-card hm-whisper-slip" data-atlas-reg="${reg}" style="${offStyle}">
          <span class="hm-ws-code">${esc(pt.nameEn)}</span>
          <span class="hm-ws-main">· ${esc(REGION_LABELS[reg].cityZh)}</span>
          <span class="hm-ws-faint">· ${esc(slot.latencyMs ? `${slot.latencyMs} ms · 待命` : "备用待命")}</span>
        </button>
      `);
    }
  }

  labelsEl.innerHTML = htmlCards.join("");
}

// ============================================================================
// WING 2: ROUTING · 航道分流 (Clean Static Great-Circle Compass — No Elastic Wobble)
// ============================================================================
function getCompassPoints() {
  const pIn = [];
  const pOut = [];
  const rightTx = [];
  for (const y of HARBOUR_YS) {
    const dy = y - COMPASS_CY;
    const dxMain = Math.sqrt(Math.max(0, COMPASS_R * COMPASS_R - dy * dy));
    const dxOuter = Math.sqrt(Math.max(0, (COMPASS_ROUT + 4) * (COMPASS_ROUT + 4) - dy * dy));

    pOut.push({ x: COMPASS_CX + dxMain, y });
    rightTx.push(COMPASS_CX + dxOuter + 22);
  }
  for (const y of COMPASS_YS) {
    pIn.push({ x: COMPASS_CX - Math.sqrt(Math.max(0, COMPASS_R ** 2 - (y - COMPASS_CY) ** 2)), y });
  }
  return { pIn, pOut, rightTx };
}

function getTargetHarbourIdxForFleet(fleetIdx, routes) {
  const mainReg = routes?.claude || "us";
  if (fleetIdx === 0) return Math.max(0, HARBOUR_KEYS.indexOf(routes?.claude || mainReg));
  if (fleetIdx === 1) return Math.max(0, HARBOUR_KEYS.indexOf(routes?.gemini || mainReg));
  if (fleetIdx === 2) return Math.max(0, HARBOUR_KEYS.indexOf(routes?.openai || mainReg));
  if (fleetIdx === 3) return Math.max(0, HARBOUR_KEYS.indexOf(routes?.otherAi || mainReg));
  return 4;
}

function getNaturalControlPoint(fleetIdx, harbourIdx, p1, p2) {
  const midY = (p1.y + p2.y) / 2;
  if (fleetIdx === 0 && harbourIdx === 0) return { x: COMPASS_CX, y: 88 };
  if (fleetIdx === 4 && harbourIdx === 4) return { x: COMPASS_CX, y: 366 };
  const span = Math.abs(p2.y - p1.y);
  const archLift = Math.max(30, 54 - span * 0.12);
  return { x: COMPASS_CX + (fleetIdx === 2 ? -18 : 0), y: Math.max(88, midY - archLift) };
}

function renderRoutingStaticDialSvg() {
  const { pIn, pOut } = getCompassPoints();
  const out = [`
    <defs>
      <radialGradient id="hm-amb-disc" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#e6d5b2" stop-opacity="0.08" />
        <stop offset="70%" stop-color="#95bdd8" stop-opacity="0.03" />
        <stop offset="100%" stop-color="#000000" stop-opacity="0" />
      </radialGradient>
      <linearGradient id="hm-fl-gold" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#b5a27e" stop-opacity="0.06" /><stop offset="60%" stop-color="#b5a27e" stop-opacity="0.38" /><stop offset="100%" stop-color="#cbb894" stop-opacity="0.80" />
      </linearGradient>
      <linearGradient id="hm-fl-blue" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#6c9ab8" stop-opacity="0.06" /><stop offset="60%" stop-color="#6c9ab8" stop-opacity="0.38" /><stop offset="100%" stop-color="#7faec9" stop-opacity="0.82" />
      </linearGradient>
      <linearGradient id="hm-fl-jade" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#6e9180" stop-opacity="0.06" /><stop offset="60%" stop-color="#6e9180" stop-opacity="0.36" /><stop offset="100%" stop-color="#7fa392" stop-opacity="0.78" />
      </linearGradient>
      <linearGradient id="hm-fr-gold" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#cbb894" stop-opacity="0.82" /><stop offset="38%" stop-color="#b5a27e" stop-opacity="0.38" /><stop offset="100%" stop-color="#b5a27e" stop-opacity="0.05" />
      </linearGradient>
      <linearGradient id="hm-fr-blue" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#7faec9" stop-opacity="0.82" /><stop offset="38%" stop-color="#6c9ab8" stop-opacity="0.38" /><stop offset="100%" stop-color="#6c9ab8" stop-opacity="0.05" />
      </linearGradient>
      <linearGradient id="hm-fr-jade" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#7fa392" stop-opacity="0.78" /><stop offset="38%" stop-color="#6e9180" stop-opacity="0.36" /><stop offset="100%" stop-color="#6e9180" stop-opacity="0.05" />
      </linearGradient>
      <linearGradient id="hm-fr-faint" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#8b99a8" stop-opacity="0.48" /><stop offset="40%" stop-color="#8b99a8" stop-opacity="0.22" /><stop offset="100%" stop-color="#8b99a8" stop-opacity="0.04" />
      </linearGradient>
    </defs>
  `];

  out.push(`<circle cx="${COMPASS_CX}" cy="${COMPASS_CY}" r="220" fill="url(#hm-amb-disc)" />`);
  for (let deg = 0; deg < 360; deg += 3) {
    const rad = (deg * Math.PI) / 180;
    const is30 = deg % 30 === 0;
    const is15 = deg % 15 === 0;
    const r1 = 187;
    const r2 = is30 ? 196.5 : is15 ? 193 : 190;
    out.push(
      `<line x1="${(COMPASS_CX + r1 * Math.cos(rad)).toFixed(1)}" y1="${(COMPASS_CY + r1 * Math.sin(rad)).toFixed(1)}" ` +
      `x2="${(COMPASS_CX + r2 * Math.cos(rad)).toFixed(1)}" y2="${(COMPASS_CY + r2 * Math.sin(rad)).toFixed(1)}" ` +
      `class="hm-abs-tick" stroke-width="${is30 ? 1.05 : is15 ? 0.72 : 0.48}" opacity="${is30 ? 0.78 : is15 ? 0.46 : 0.26}" />`
    );
  }
  out.push(`<text x="${COMPASS_CX}" y="${COMPASS_CY - 208}" text-anchor="middle" class="hm-abs-deg">000° N</text>`);
  out.push(`<text x="${COMPASS_CX}" y="${COMPASS_CY + 217}" text-anchor="middle" class="hm-abs-deg">180° S</text>`);
  out.push(`<circle cx="${COMPASS_CX}" cy="${COMPASS_CY}" r="187" class="hm-ring-faint" />`);
  out.push(`<circle cx="${COMPASS_CX}" cy="${COMPASS_CY}" r="${COMPASS_R}" class="hm-ring-gold" />`);
  out.push(`<circle cx="${COMPASS_CX}" cy="${COMPASS_CY}" r="126" class="hm-ring-dash" />`);
  out.push(`<circle cx="${COMPASS_CX}" cy="${COMPASS_CY}" r="64" class="hm-ring-inner" />`);
  out.push(`<line x1="${COMPASS_CX}" y1="${COMPASS_CY - 187}" x2="${COMPASS_CX}" y2="${COMPASS_CY + 187}" class="hm-axis" />`);
  out.push(`<line x1="${COMPASS_CX - 187}" y1="${COMPASS_CY}" x2="${COMPASS_CX + 187}" y2="${COMPASS_CY}" class="hm-axis" />`);
  out.push(`<circle cx="${COMPASS_CX}" cy="${COMPASS_CY}" r="22" class="hm-reticle" />`);
  out.push(`<text x="${COMPASS_CX}" y="${COMPASS_CY + 4.5}" text-anchor="middle" class="hm-reticle-txt">:17897</text>`);

  for (let i = 0; i < 5; i++) {
    const lg = i === 1 ? "hm-fl-blue" : i === 4 ? "hm-fl-jade" : "hm-fl-gold";
    const rg = i === 0 ? "hm-fr-gold" : i === 1 ? "hm-fr-blue" : i === 4 ? "hm-fr-jade" : "hm-fr-faint";
    out.push(`<line x1="12" y1="${pIn[i].y}" x2="${pIn[i].x.toFixed(1)}" y2="${pIn[i].y}" stroke="url(#${lg})" stroke-width="1.05" />`);
    out.push(`<line x1="${pOut[i].x.toFixed(1)}" y1="${pOut[i].y}" x2="1308" y2="${pOut[i].y}" stroke="url(#${rg})" stroke-width="1.05" />`);
  }

  const extra = pOut[5];
  out.push(`<line x1="${extra.x.toFixed(1)}" y1="${extra.y}" x2="1308" y2="${extra.y}" stroke="url(#hm-fr-faint)" stroke-width="1.05" />`);
  out.push(`<g id="hm-static-chords"></g>`);
  return out.join("");
}

function updateCompassArcsDom() {
  const g = mountContainer?.querySelector("#hm-static-chords");
  if (!g || !ui.payload) return;

  const { state } = ui.payload;
  const routes = state.routes || {};
  const mainReg = routes.claude || "us";
  const mainHarbourIdx = Math.max(0, HARBOUR_KEYS.indexOf(mainReg));
  const { pIn, pOut } = getCompassPoints();

  const out = [];

  if (state.videoOffload !== false) {
    const p1 = pIn[3];
    const p2 = pOut[3];
    out.push(`<path d="M ${p1.x.toFixed(1)},${p1.y.toFixed(1)} Q ${COMPASS_CX},298 ${p2.x.toFixed(1)},${p2.y.toFixed(1)}" class="hm-chord-slate" />`);
  }

  const portRoles = HARBOUR_KEYS.map(k => k === "direct" ? "jade" : "none");

  for (let i = 0; i < 5; i++) {
    const p1 = pIn[i];
    const targetIdx = getTargetHarbourIdxForFleet(i, routes);
    const p2 = pOut[targetIdx];
    const q = getNaturalControlPoint(i, targetIdx, p1, p2);
    const isSplit = i < 4 && targetIdx !== mainHarbourIdx && (targetIdx < 3 || HARBOUR_KEYS[targetIdx] === "us2");

    if (i < 4) {
      if (targetIdx === mainHarbourIdx) portRoles[targetIdx] = "main";
      else if (portRoles[targetIdx] !== "main") portRoles[targetIdx] = "split";
    }

    const pathD = `M ${p1.x.toFixed(1)},${p1.y.toFixed(1)} Q ${q.x.toFixed(1)},${q.y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
    if (i === 0) {
      out.push(`<path d="${pathD}" class="hm-gc-halo-gold" />`);
      out.push(`<path d="${pathD}" class="hm-gc-core-gold" />`);
      const mx = 0.25 * p1.x + 0.5 * q.x + 0.25 * p2.x;
      const my = 0.25 * p1.y + 0.5 * q.y + 0.25 * p2.y;
      out.push(`<circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="2.3" fill="var(--hm-core-bg)" stroke="var(--hm-accent-strong)" stroke-width="1.05" />`);
    } else if (isSplit) {
      out.push(`<path d="${pathD}" class="hm-gc-halo-blue" />`);
      out.push(`<path d="${pathD}" class="hm-chord-blue" />`);
    } else if (i === 2) {
      out.push(`<path d="${pathD}" class="hm-chord-gold-sub" />`);
    } else if (i === 3) {
      out.push(`<path d="${pathD}" class="hm-chord-gold-thin" />`);
    } else {
      out.push(`<path d="${pathD}" class="hm-chord-jade" />`);
    }
  }

  for (let h = 0; h < pOut.length; h++) {
    const pt = pOut[h];
    const role = portRoles[h];
    if (role === "main") {
      out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="10.2" class="hm-halo-gold" />`);
      out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.4" class="hm-node-gold" />`);
    } else if (role === "split") {
      out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="8.8" class="hm-halo-blue" />`);
      out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="4.0" class="hm-node-blue" />`);
    } else if (h === 4) {
      out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.6" class="hm-node-jade" />`);
    } else {
      out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.3" class="hm-node-faint" />`);
    }
  }

  for (let i = 0; i < 5; i++) {
    const pt = pIn[i];
    const targetIdx = getTargetHarbourIdxForFleet(i, routes);
    const cls = i === 4 ? "hm-node-jade" : (i < 4 && targetIdx !== mainHarbourIdx ? "hm-node-blue" : "hm-node-gold");
    out.push(`<circle cx="${pt.x.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="3.6" class="${cls}" />`);
  }

  g.innerHTML = out.join("");
}

function renderRoutingWing() {
  if (!ui.payload || !mountContainer) return;
  const { state } = ui.payload;
  const routes = state.routes || {};
  const slots = state.slots || {};
  const { mainReg, byRegion } = getSplitMap(routes);
  const { rightTx } = getCompassPoints();

  const fleetsEl = mountContainer.querySelector("#hm-routing-fleets");
  const harboursEl = mountContainer.querySelector("#hm-routing-harbours");
  if (!fleetsEl || !harboursEl) return;

  fleetsEl.innerHTML = FLEET_META.map((fm, idx) => {
    const y = COMPASS_YS[idx];
    const curReg = routes[fm.key] || mainReg;
    let pillsHtml = "";
    if (idx < 3) {
      pillsHtml = ["us", "us2", "tw", "jp"].map((rk) => {
        const active = curReg === rk;
        const cls = active ? (rk === mainReg ? "hm-tag-btn is-gold" : "hm-tag-btn is-blue") : "hm-tag-btn";
        const lbl = rk === "us2" ? (rk === mainReg ? "美备主" : "美备") : rk === "us" ? (rk === mainReg ? "美主" : "美") : rk === "tw" ? (active && rk !== mainReg ? "台北·独" : "台") : "日";
        return `<button type="button" class="${cls}" data-set-route="${fm.key}:${rk}">${lbl}</button>`;
      }).join("");
    } else if (idx === 3) {
      const vOn = state.videoOffload !== false;
      pillsHtml = `<button type="button" class="hm-tag-btn ${vOn ? "is-gold" : ""}" data-toggle-vow="videoOffload">${vOn ? "4K借港" : "4K随主"}</button>`;
    } else {
      pillsHtml = `<span class="hm-tag-btn is-jade">en0直航</span>`;
    }

    return `
      <div class="hm-float-fleet" style="top:${y - 30}px; left:12px; width:432px;">
        <div class="hm-ff-row1">
          <span class="hm-ff-title">${esc(fm.title)}</span>
          <span class="hm-tags">${pillsHtml}</span>
        </div>
        <div class="hm-ff-row2">
          <span class="hm-ff-desc">${esc(fm.desc)}</span>
          <button type="button" class="hm-ff-more" data-open-catalog="${fm.key}">${esc(idx < 3 && ui.payload.ruleCatalog?.[fm.key]?.domains?.length ? `${ui.payload.ruleCatalog[fm.key].domains.length} 域 ▸` : fm.countLabel)}</button>
        </div>
      </div>
    `;
  }).join("");

  const pc = ui.connSummary.portCounts || {};
  const harbourRows = [
    {
      key: "us",
      title: REGION_LABELS.us.portTitle,
      stat: `${slots.us?.latencyMs ? `${slots.us.latencyMs} ms` : "待测"} · ${pc.us || (byRegion.us.length * 2)} 流`,
      desc: `${slots.us?.displayIp || "198.51.··.42"} · ${slots.us?.displayIsp || "Example US Dual-ISP Residential"} · ${byRegion.us.length ? `停靠 ${byRegion.us.join(" / ")}` : "待命"}`,
    },
    {
      key: "tw",
      title: REGION_LABELS.tw.portTitle,
      stat: `${slots.tw?.latencyMs ? `${slots.tw.latencyMs} ms` : "待测"} · ${pc.tw || (byRegion.tw.length * 2)} 流`,
      desc: `${slots.tw?.displayIp || "203.0.··.88"} · ${slots.tw?.displayIsp || "Example APAC Native Residential"} · ${byRegion.tw.length ? `独立承载 ${byRegion.tw.join(" / ")}` : "待命"}`,
    },
    {
      key: "jp",
      title: REGION_LABELS.jp.portTitle,
      stat: `${slots.jp?.latencyMs ? `${slots.jp.latencyMs} ms` : "待命"}`,
      desc: `${slots.jp?.displayIsp || "IEPL 高速中转池"} · ${byRegion.jp.length ? `承载 ${byRegion.jp.join(" / ")}` : "当前 0 支主力舰队停靠"}`,
    },
    {
      key: "hk",
      title: REGION_LABELS.hk.portTitle,
      stat: slots.hk?.latencyMs
        ? `${slots.hk.latencyMs} ms · ${state.videoOffload !== false ? "4K省流" : "待命"}`
        : (state.videoOffload !== false ? "高速池 · 4K省流" : "备用高速池"),
      desc: "大带宽中转池 · 仅专载 YouTube 4K 视频省流 · 网页与 Cloudflare 全随主港",
    },
    {
      key: "direct",
      title: "142° · 本机母港直航 · en0 Direct",
      stat: "14 ms · 直连",
      desc: "绕过代理内核 · 大陆学术/协作白名单与专线入口防回环死锁",
    },
    {
      key: "us2",
      title: REGION_LABELS.us2.portTitle,
      stat: `${slots.us2?.latencyMs ? `${slots.us2.latencyMs} ms` : "待测"} · ${pc.us2 || 0} 流`,
      desc: `${slots.us2?.displayIp || "待测"} · ${slots.us2?.displayIsp || "待配置"} · ${byRegion.us2.join(" / ") || "待命"}`,
    },
  ];

  harboursEl.innerHTML = harbourRows.map((hr, idx) => {
    const y = HARBOUR_YS[idx];
    const lx = rightTx[idx];
    const isMain = hr.key === mainReg;
    const isSplit = !isMain && byRegion[hr.key]?.length > 0;
    const tCls = isMain ? "hm-fh-title is-gold" : isSplit ? "hm-fh-title is-blue" : hr.key === "direct" ? "hm-fh-title is-jade" : "hm-fh-title";
    const sCls = isMain ? "hm-fh-stat is-gold" : isSplit ? "hm-fh-stat is-blue" : "hm-fh-stat";
    return `
      <div class="hm-float-harbour" style="top:${y - 30}px; left:${Math.round(lx)}px; width:${Math.round(1308 - lx)}px;">
        <div class="hm-ff-row1">
          <span class="${tCls}">${esc(hr.title)}</span>
          <span class="${sCls}">${esc(hr.stat)}</span>
        </div>
        <div class="hm-ff-row2">
          <span class="hm-ff-desc">${esc(hr.desc)}</span>
        </div>
      </div>
    `;
  }).join("");

  const vowKill = mountContainer.querySelector('[data-vow-pill="killSwitch"]');
  if (vowKill) vowKill.classList.toggle("is-on", state.killSwitch !== false);
  const vowSys = mountContainer.querySelector('[data-vow-pill="sysProxy"]');
  if (vowSys) {
    const sysOn = Boolean(ui.payload.engine?.sysProxyActive);
    const tunDev = ui.payload.engine?.tunDevice;
    vowSys.classList.toggle("is-on", sysOn);
    vowSys.textContent = sysOn
      ? (tunDev ? `✦ TUN 虚拟网卡 (${tunDev} + :17897)` : "✦ 系统全局领航 (:17897 已接管)")
      : "✧ 全局虚拟网卡 (点此开启接管)";
  }
  const vowVid = mountContainer.querySelector('[data-vow-pill="videoOffload"]');
  if (vowVid) vowVid.classList.toggle("is-on", state.videoOffload !== false);

  const traceEl = mountContainer.querySelector("#hm-live-trace");
  if (traceEl) {
    const conns = ui.connSummary.connections || [];
    if (conns.length > 0) {
      const top1 = conns.slice(0, 1).map((c) => `${compactProcessName(c.process)} → ${c.host} [${compactExitTag(c.chains)}]`);
      const moreCnt = Math.max(0, conns.length - 1);
      const fullTrace = `航迹：${top1[0]}${moreCnt > 0 ? ` (+${moreCnt})` : ""}`;
      traceEl.textContent = fullTrace;
      traceEl.title = conns.slice(0, 5).map((c) => `${compactProcessName(c.process)} → ${c.host} [${compactExitTag(c.chains)}]`).join(" · ");
    } else {
      const customCnt = (state.customRules || []).length;
      const idleTrace = `航迹：主港 ${REGION_LABELS[mainReg].zh} 守护就绪${customCnt ? ` · ${customCnt} 条自定义` : ""}`;
      traceEl.textContent = idleTrace;
      traceEl.title = idleTrace;
    }
  }

  updateCompassArcsDom();
}

// ============================================================================
// WING 3: ORACLE · 星盘验真 (5-Layer Horological Astrolabe + 6-Way Handshake)
// ============================================================================
function buildHorologicalAstrolabeSvg(tenDim, isSplitTheme) {
  const ACX = 302;
  const ACY = 252;
  const R_OUT = 156;
  const R_IN = 142;
  const R_CORE = 52;
  const items = tenDim?.items || [];

  const el = [`
    <defs>
      <radialGradient id="hm-ast-glow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="${isSplitTheme ? "#7aa8c7" : "#e2cfa8"}" stop-opacity="0.16" />
        <stop offset="65%" stop-color="${isSplitTheme ? "#7aa8c7" : "#cbbd9f"}" stop-opacity="0.05" />
        <stop offset="100%" stop-color="#000000" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="hm-warn-sec" cx="50%" cy="50%" r="50%">
        <stop offset="25%" stop-color="#d49b4b" stop-opacity="0.02" />
        <stop offset="100%" stop-color="#d49b4b" stop-opacity="0.22" />
      </radialGradient>
      <clipPath id="hm-tympan-clip">
        <circle cx="${ACX}" cy="${ACY}" r="${R_IN}" />
      </clipPath>
    </defs>
  `];

  el.push(`<circle cx="${ACX}" cy="${ACY}" r="200" fill="url(#hm-ast-glow)" />`);

  const ty = ACY - R_OUT;
  el.push(`<path d="M ${ACX - 20},${ty + 1} Q ${ACX - 12},${ty - 12} ${ACX},${ty - 14} Q ${ACX + 12},${ty - 12} ${ACX + 20},${ty + 1}" class="hm-ast-throne" />`);
  el.push(`<circle cx="${ACX}" cy="${ty - 17}" r="5.5" class="hm-ast-throne-ring" />`);
  el.push(`<circle cx="${ACX}" cy="${ty - 17}" r="2.0" fill="var(--hm-accent-strong)" />`);

  el.push(`<circle cx="${ACX}" cy="${ACY}" r="${R_OUT}" class="hm-ast-limb-out" />`);
  el.push(`<circle cx="${ACX}" cy="${ACY}" r="${R_IN}" class="hm-ast-limb-in" />`);
  for (let deg = 0; deg < 360; deg += 2) {
    const d36 = deg % 36;
    // Leave clean cartouche window around each house center (deg % 36 === 0) for engraved Roman numerals
    if (d36 <= 6 || d36 >= 30) continue;
    const rad = ((deg - 90) * Math.PI) / 180;
    const isBoundary = d36 === 18;
    const isSub = d36 === 10 || d36 === 26;
    const r1 = isBoundary ? R_IN : R_OUT - (isSub ? 6.5 : 3.8);
    el.push(
      `<line x1="${(ACX + r1 * Math.cos(rad)).toFixed(1)}" y1="${(ACY + r1 * Math.sin(rad)).toFixed(1)}" ` +
      `x2="${(ACX + R_OUT * Math.cos(rad)).toFixed(1)}" y2="${(ACY + R_OUT * Math.sin(rad)).toFixed(1)}" ` +
      `class="hm-abs-tick" stroke-width="${isBoundary ? 1.05 : isSub ? 0.65 : 0.42}" opacity="${isBoundary ? 0.78 : isSub ? 0.42 : 0.22}" />`
    );
  }

  el.push(`<g clip-path="url(#hm-tympan-clip)">`);
  for (const rt of [64, 98, 130]) {
    el.push(`<circle cx="${ACX}" cy="${ACY}" r="${rt}" class="hm-ast-tympan" />`);
  }
  for (const [cyOff, rAlm] of [[-22, 44], [-32, 68], [-43, 96], [-56, 128]]) {
    el.push(`<circle cx="${ACX}" cy="${ACY + cyOff}" r="${rAlm}" class="hm-ast-almucantar" />`);
  }
  el.push(`<circle cx="${ACX}" cy="${ACY + 104}" r="156" class="hm-ast-horizon" />`);
  el.push(`<line x1="${ACX}" y1="${ACY - 142}" x2="${ACX}" y2="${ACY + 142}" class="hm-axis" />`);
  el.push(`<line x1="${ACX - 142}" y1="${ACY}" x2="${ACX + 142}" y2="${ACY}" class="hm-axis" />`);

  const ECX = ACX + 16;
  const ECY = ACY - 18;
  const ER = 89;
  el.push(`<circle cx="${ECX}" cy="${ECY}" r="${ER}" class="hm-ast-ecliptic-out" />`);
  el.push(`<circle cx="${ECX}" cy="${ECY}" r="${ER - 7}" class="hm-ast-ecliptic-in" />`);
  for (let ed = 0; ed < 360; ed += 10) {
    const er = (ed * Math.PI) / 180;
    const re1 = ER - (ed % 30 === 0 ? 7 : 4);
    el.push(
      `<line x1="${(ECX + re1 * Math.cos(er)).toFixed(1)}" y1="${(ECY + re1 * Math.sin(er)).toFixed(1)}" ` +
      `x2="${(ECX + ER * Math.cos(er)).toFixed(1)}" y2="${(ECY + ER * Math.sin(er)).toFixed(1)}" class="hm-ast-ecliptic-tick" />`
    );
  }
  el.push(`</g>`);

  const starPts = [];
  const arcR = (R_IN + R_OUT) / 2;
  for (let i = 0; i < 10; i++) {
    const item = items[i] || { roman: String(i + 1), title: "", value: "", ok: true };
    const passed = Boolean(item.ok);
    const degC = -90 + i * 36;
    const radC = (degC * Math.PI) / 180;
    const bRad = ((degC - 18) * Math.PI) / 180;

    el.push(
      `<line x1="${(ACX + R_CORE * Math.cos(bRad)).toFixed(1)}" y1="${(ACY + R_CORE * Math.sin(bRad)).toFixed(1)}" ` +
      `x2="${(ACX + R_IN * Math.cos(bRad)).toFixed(1)}" y2="${(ACY + R_IN * Math.sin(bRad)).toFixed(1)}" class="hm-ast-house-div" />`
    );

    // Tangentially engraved Roman numeral inside Mater Limb cartouche window (upright on both upper & lower halves)
    const rxRom = ACX + arcR * Math.cos(radC);
    const ryRom = ACY + arcR * Math.sin(radC);
    const rotDeg = (degC > 0 && degC < 180) ? (degC - 90) : (degC + 90);
    el.push(
      `<text x="${rxRom.toFixed(1)}" y="${ryRom.toFixed(1)}" text-anchor="middle" dominant-baseline="central" ` +
      `transform="rotate(${rotDeg.toFixed(1)}, ${rxRom.toFixed(1)}, ${ryRom.toFixed(1)})" ` +
      `class="${passed ? "hm-ast-roman" : "hm-ast-roman is-warn"}">${esc(item.roman)}</text>`
    );

    // Two symmetric flanking limb arcs leaving clean window [degC - 6.8°, degC + 6.8°] around the Roman numeral
    const arcCls = passed ? (isSplitTheme ? "hm-ast-arc-blue" : "hm-ast-arc-gold") : "hm-ast-arc-warn";
    for (const [off1, off2] of [[-15.6, -6.8], [6.8, 15.6]]) {
      const a1 = ((degC + off1) * Math.PI) / 180;
      const a2 = ((degC + off2) * Math.PI) / 180;
      const sx1 = ACX + arcR * Math.cos(a1);
      const sy1 = ACY + arcR * Math.sin(a1);
      const sx2 = ACX + arcR * Math.cos(a2);
      const sy2 = ACY + arcR * Math.sin(a2);
      el.push(`<path d="M ${sx1.toFixed(1)},${sy1.toFixed(1)} A ${arcR},${arcR} 0 0,1 ${sx2.toFixed(1)},${sy2.toFixed(1)}" class="${arcCls}" />`);
    }

    if (!passed) {
      const w1 = ((degC - 18) * Math.PI) / 180;
      const w2 = ((degC + 18) * Math.PI) / 180;
      el.push(`<path d="M ${ACX},${ACY} L ${(ACX + R_IN * Math.cos(w1)).toFixed(1)},${(ACY + R_IN * Math.sin(w1)).toFixed(1)} A ${R_IN},${R_IN} 0 0,1 ${(ACX + R_IN * Math.cos(w2)).toFixed(1)},${(ACY + R_IN * Math.sin(w2)).toFixed(1)} Z" fill="url(#hm-warn-sec)" />`);
    }

    const pr = passed ? 120 : 74;
    const px = ACX + pr * Math.cos(radC);
    const py = ACY + pr * Math.sin(radC);
    starPts.push({ px, py, radC, passed });

    const spCls = passed ? (isSplitTheme ? "hm-ast-spoke-blue" : "hm-ast-spoke-gold") : "hm-ast-spoke-warn";
    el.push(`<line x1="${(ACX + R_CORE * Math.cos(radC)).toFixed(1)}" y1="${(ACY + R_CORE * Math.sin(radC)).toFixed(1)}" x2="${px.toFixed(1)}" y2="${py.toFixed(1)}" class="${spCls}" />`);
  }

  if (starPts.length === 10) {
    const webD = [];
    for (let i = 0; i < 10; i++) {
      const s1 = starPts[i];
      const s2 = starPts[(i + 1) % 10];
      const midAng = s1.radC + (18 * Math.PI) / 180;
      const rCtrl = s1.passed && s2.passed ? 89 : 62;
      const qx = ACX + rCtrl * Math.cos(midAng);
      const qy = ACY + rCtrl * Math.sin(midAng);
      if (i === 0) webD.push(`M ${s1.px.toFixed(1)},${s1.py.toFixed(1)}`);
      webD.push(`Q ${qx.toFixed(1)},${qy.toFixed(1)} ${s2.px.toFixed(1)},${s2.py.toFixed(1)}`);
    }
    el.push(`<path d="${webD.join(" ")} Z" class="${isSplitTheme ? "hm-ast-web-blue" : "hm-ast-web-gold"}" />`);
  }

  for (const s of starPts) {
    if (s.passed) {
      el.push(`<circle cx="${s.px.toFixed(1)}" cy="${s.py.toFixed(1)}" r="6.8" class="${isSplitTheme ? "hm-halo-blue" : "hm-halo-gold"}" />`);
      el.push(`<circle cx="${s.px.toFixed(1)}" cy="${s.py.toFixed(1)}" r="3.4" class="${isSplitTheme ? "hm-node-blue" : "hm-node-gold"}" />`);
    } else {
      const d = 5.2;
      el.push(`<polygon points="${s.px.toFixed(1)},${(s.py - d).toFixed(1)} ${(s.px + d).toFixed(1)},${s.py.toFixed(1)} ${s.px.toFixed(1)},${(s.py + d).toFixed(1)} ${(s.px - d).toFixed(1)},${s.py.toFixed(1)}" class="hm-ast-diamond-warn" />`);
    }
  }

  const alRad = (-36 * Math.PI) / 180;
  el.push(`<g class="hm-ast-alidade-group ${ui.verifyingOracle ? "is-spinning" : ""}">`);
  el.push(`<line x1="${(ACX - 150 * Math.cos(alRad)).toFixed(1)}" y1="${(ACY - 150 * Math.sin(alRad)).toFixed(1)}" x2="${(ACX + 150 * Math.cos(alRad)).toFixed(1)}" y2="${(ACY + 150 * Math.sin(alRad)).toFixed(1)}" class="hm-ast-alidade-bar" />`);
  for (const sgn of [-1, 1]) {
    el.push(`<circle cx="${(ACX + sgn * 96 * Math.cos(alRad)).toFixed(1)}" cy="${(ACY + sgn * 96 * Math.sin(alRad)).toFixed(1)}" r="3.2" class="hm-ast-alidade-vane" />`);
  }
  el.push(`</g>`);

  const passCnt = tenDim?.passCount ?? 10;
  const totCnt = tenDim?.totalCount ?? 10;
  const pendCnt = totCnt - passCnt;
  el.push(`<circle cx="${ACX}" cy="${ACY}" r="${R_CORE + 5}" class="hm-ast-core-halo" />`);
  el.push(`<circle cx="${ACX}" cy="${ACY}" r="${R_CORE}" class="hm-ast-core-disc" />`);
  el.push(`<circle cx="${ACX}" cy="${ACY}" r="${R_CORE - 6}" class="hm-ast-core-gear" />`);
  el.push(`<text x="${ACX}" y="${ACY + 2}" text-anchor="middle" class="hm-ast-score">${passCnt} / ${totCnt}</text>`);
  el.push(`<text x="${ACX}" y="${ACY + 19}" text-anchor="middle" class="hm-ast-sub ${isSplitTheme ? "is-blue" : ""}">${pendCnt === 0 ? "十维全满贯" : `${pendCnt} 项待移居`}</text>`);

  for (let i = 0; i < 10; i++) {
    const item = items[i];
    if (!item) continue;
    const passed = Boolean(item.ok);
    const deg = -90 + i * 36;
    const rad = (deg * Math.PI) / 180;
    if (i === 0) {
      el.push(`<text x="${ACX}" y="${ACY - 208}" text-anchor="middle" class="${passed ? "hm-ast-lbl-t" : "hm-ast-lbl-t is-warn"}">${esc(item.title)}</text>`);
      el.push(`<text x="${ACX}" y="${ACY - 193}" text-anchor="middle" class="${passed ? "hm-ast-lbl-s" : "hm-ast-lbl-s is-warn"}">${esc(item.value)}</text>`);
      continue;
    }
    if (i === 5) {
      const subCls = item.exempt
        ? "hm-ast-lbl-s is-exempt"
        : (passed ? "hm-ast-lbl-s" : "hm-ast-lbl-s is-warn");
      el.push(`<text x="${ACX}" y="${ACY + 182}" text-anchor="middle" class="${passed ? "hm-ast-lbl-t" : "hm-ast-lbl-t is-warn"}">${esc(item.title)}</text>`);
      el.push(`<text x="${ACX}" y="${ACY + 196.5}" text-anchor="middle" class="${subCls}">${esc(item.value)}</text>`);
      continue;
    }
    const nearHoriz = i === 2 || i === 3 || i === 7 || i === 8;
    const radLen = nearHoriz ? 7 : 12;
    const shelfLen = nearHoriz ? 7 : 12;
    const rx0 = ACX + (R_OUT + 2) * Math.cos(rad);
    const ry0 = ACY + (R_OUT + 2) * Math.sin(rad);
    const lx = ACX + (R_OUT + radLen) * Math.cos(rad);
    const ly = ACY + (R_OUT + radLen) * Math.sin(rad);
    const isRight = Math.cos(rad) > 0;
    const shelfEnd = lx + (isRight ? shelfLen : -shelfLen);
    const lCls = passed ? "hm-ast-leader" : "hm-ast-leader-warn";
    el.push(`<line x1="${rx0.toFixed(1)}" y1="${ry0.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" class="${lCls}" />`);
    el.push(`<line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${shelfEnd.toFixed(1)}" y2="${ly.toFixed(1)}" class="${lCls}" />`);
    const tx = shelfEnd + (isRight ? 4 : -4);
    el.push(`<text x="${tx.toFixed(1)}" y="${(ly - 2).toFixed(1)}" text-anchor="${isRight ? "start" : "end"}" class="${passed ? "hm-ast-lbl-t" : "hm-ast-lbl-t is-warn"}">${esc(item.title)}</text>`);
    el.push(`<text x="${tx.toFixed(1)}" y="${(ly + 13).toFixed(1)}" text-anchor="${isRight ? "start" : "end"}" class="${passed ? "hm-ast-lbl-s" : "hm-ast-lbl-s is-warn"}">${esc(item.value)}</text>`);
  }

  return el.join("");
}

function renderOracleWing() {
  if (!ui.payload || !mountContainer) return;
  const { state, engine } = ui.payload;
  const mainReg = state.routes?.claude || "us";
  const reg = ui.inspectRegion || mainReg;
  const isMain = reg === mainReg;
  const isSplitTheme = !isMain;
  const tenDim = engine.tenDimByRegion?.[reg] || engine.tenDimMain;
  const slot = state.slots?.[reg] || {};
  const report = engine.oracleReports?.[reg] || null;
  const credit = report?.credit || slot.purity || null;

  const tabsEl = mountContainer.querySelector("#hm-oracle-tabs");
  if (tabsEl) {
    const probes = [
      { k: "us", lbl: "美国主港", port: 17901 },
      { k: "us2", lbl: "美西备用", port: 17905 },
      { k: "tw", lbl: "台湾专线", port: 17903 },
      { k: "jp", lbl: "日本探针", port: 17902 },
      { k: "hk", lbl: "香港日常", port: 17904 },
    ];
    tabsEl.innerHTML = probes.map((p) => {
      const td = engine.tenDimByRegion?.[p.k];
      const scoreStr = td ? `${td.passCount}/10` : "";
      const active = p.k === reg;
      const cls = active ? (p.k === mainReg ? "hm-ots-tab is-active-gold" : "hm-ots-tab is-active-blue") : "hm-ots-tab";
      return `<button type="button" class="${cls}" data-inspect-probe="${p.k}"><span class="hm-ots-dot"></span>${p.lbl} (:${p.port}${scoreStr ? ` · ${scoreStr}` : ""})</button>`;
    }).join("");
  }

  const svgEl = mountContainer.querySelector("#hm-horology-svg");
  if (svgEl) svgEl.innerHTML = buildHorologicalAstrolabeSvg(tenDim, isSplitTheme);
  const capEl = mountContainer.querySelector("#hm-horology-cap");
  if (capEl) {
    if (tenDim?.allReady) {
      capEl.textContent = `浑天星网十宫全满贯 · 窥衡指针已锁定 ${REGION_LABELS[reg]?.zh || ""} 静态住宅坐标`;
    } else {
      capEl.textContent = `跨地探针预检：网络层已就绪，本机时区/语言仍驻留 ${engine.systemTzLabel || "当前驻地"}`;
    }
  }

  const certNo = mountContainer.querySelector("#hm-cert-no");
  if (certNo) {
    certNo.className = `hm-cert-no ${isSplitTheme ? "is-blue" : ""}`;
    certNo.textContent = `${isMain ? "主驻地实测" : "独立探针检视"}：${(reg === "us2" && report?.displayIp) || slot.displayIp || report?.displayIp || "--"} (${reg.toUpperCase()} · ${slot.airport || ""})`;
  }

  const stampsEl = mountContainer.querySelector("#hm-cert-stamps");
  if (stampsEl) {
    const cTrust = credit?.claudeTrust != null ? `${credit.claudeTrust} / 100` : (reg === "hk" ? "高速中转池" : "待核验");
    const cType = credit?.typeLabel || slot.sourceBadge || "住宅专线";
    const fScore = credit?.fraudScore != null ? `欺诈风险 ${credit.fraudScore}%` : (reg === "us2" ? "待核验" : "低风险走廊");
    const natTxt = credit ? (credit.isNative ? "Native 原生广播一致" : "广播家宽") : "点击下方重验拉取";
    stampsEl.innerHTML = `
      <div class="hm-stamp-card ${isSplitTheme ? "is-blue" : ""}">
        <span class="hm-st-src">ip.net.coffee · 家宽纯净度评分 (百分制)</span>
        <span class="hm-st-val">${esc(cTrust)} · ${esc(cType)}</span>
        <span class="hm-st-note">${esc(slot.displayIsp || credit?.ispOrg || "静态住宅宽带")}</span>
      </div>
      <div class="hm-stamp-card ${isSplitTheme ? "is-blue" : ""}">
        <span class="hm-st-src">IPPure · 广播属性与欺诈风控</span>
        <span class="hm-st-val">${esc(natTxt)} · ${esc(fScore)}</span>
        <span class="hm-st-note">经探针口 :${isMain ? 17897 : slot.probePort} 独立链路核验</span>
      </div>
    `;
  }

  const kickerEl = mountContainer.querySelector("#hm-probe-kicker");
  if (kickerEl) {
    kickerEl.textContent = ui.verifyingOracle
      ? `窥衡指针扫描中 · 正在经 :${isMain ? 17897 : slot.probePort} 并发执行六路防分裂真握手…`
      : `Six-Way Anti-Split Handshake · 经 :${isMain ? 17897 : slot.probePort} 实测六路防分裂握手`;
  }

  const listEl = mountContainer.querySelector("#hm-probe-list");
  if (listEl) {
    const hs = report?.handshakes || (reg === "us2" ? [{ title: "美西备用 · 独立探针 :17905", detail: "点击窥衡重验获取实测结果", badge: "待核验" }] : [
      { title: "1. Claude 主站 TLS 真实握手 (claude.ai/cdn-cgi/trace)", detail: "点击下方「窥衡重验」立即发起实时 TLS 握手", badge: slot.latencyMs ? `${slot.latencyMs} ms · 就绪` : "待实测", ok: true },
      { title: "2. Cloudflare 全局 / Stripe / Turnstile 同源唯一 IP 核验", detail: "核验 Cloudflare (1.1.1.1)、人机验证与支付出口与主站 100% 同 IP", badge: "全域同源", ok: true },
      { title: "3. 递归 DNS 出口归属地校验 (edns.ip-api.com)", detail: `远程加密 DoH 强制绑定 #EXIT-${reg.toUpperCase()} 同路出站`, badge: `${reg.toUpperCase()} 同国`, ok: true },
      { title: "4. IPv6 与 QUIC (UDP 443) 旁路泄漏压力测试", detail: "运营商原生 IPv6、STUN 与 HTTP/3 UDP 已被顶层 REJECT 熔断", badge: "零旁路 · 已阻断", ok: true },
      { title: "5. 多路分流物理隔离核验 (主家宽全域统御 / 4K 视频省流)", detail: "全海外网页与 Cloudflare 同归主家宽，仅 4K 视频流独立省流", badge: "物理隔离", ok: true },
      { title: "6. 大陆物理网卡直连测试 (myip.ipip.net)", detail: "国内学术与办公白名单直走本机 en0 物理网卡", badge: "en0 直连", ok: true },
    ]);
    listEl.innerHTML = hs.map((h) => `
      <div class="hm-probe-row" title="${esc(h.detail)}">
        <div>
          <div class="hm-pr-main">${esc(h.title)}</div>
          <div class="hm-pr-desc">${esc(h.detail)}</div>
        </div>
        <span class="hm-pr-badge ${h.ok === false ? "is-warn" : ""}">${esc(h.badge)}</span>
      </div>
    `).join("");
  }

  const actionSlot = mountContainer.querySelector("#hm-oracle-foot-right");
  if (actionSlot) {
    if (reg !== "hk" && !tenDim?.allReady) {
      actionSlot.innerHTML = `
        <button type="button" class="hm-wax-btn" data-teleport-region="${reg}" ${ui.busyTeleport ? "disabled" : ""}>
          <span class="hm-wax-medallion">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8.5"/><path d="M15.8 8.2L13.3 13.3L8.2 15.8L10.7 10.7L15.8 8.2Z"/></svg>
          </span>
          <span class="hm-wax-label">全量移居${REGION_LABELS[reg]?.zh || ""} (补齐 10/10)</span>
        </button>
      `;
    } else {
      actionSlot.innerHTML = `<span class="hm-cert-status-note">${tenDim?.allReady ? "✦ 当前驻地已达 10 / 10 满贯伪装" : "✦ 香港作为日常与 4K 省流借道池"}</span>`;
    }
  }
}

// ============================================================================
// WING 4: VAULT · 金库专舱
// ============================================================================
function renderVaultWing() {
  if (!ui.payload || !mountContainer) return;
  const { state } = ui.payload;
  const slots = state.slots || {};
  const { mainReg, byRegion } = getSplitMap(state.routes);
  const sel = ui.selectedVault || mainReg;
  const selSlot = slots[sel] || {};

  const quartetEl = mountContainer.querySelector("#hm-vault-quartet");
  if (quartetEl) {
    quartetEl.innerHTML = ["us", "us2", "tw", "jp", "hk"].map((k) => {
      const s = slots[k] || {};
      const isMain = k === mainReg;
      const isSplit = !isMain && byRegion[k]?.length > 0;
      const isSel = k === sel;
      const cls = [
        "hm-plaque",
        isSel ? "is-selected" : "",
        isMain ? "is-main-vault" : isSplit ? "is-split-vault" : "",
      ].filter(Boolean).join(" ");
      const badgeCls = isMain ? "hm-tp-badge" : isSplit ? "hm-tp-badge is-blue" : "hm-tp-badge is-muted";
      const badgeTxt = isMain ? "主权主港" : isSplit ? `独立 · ${byRegion[k][0]}` : k === "hk" ? "4K 省流池" : "备用锚地";
      const latTxt = s.latencyMs ? `${s.latencyMs} ms` : "待测";
      const pureTag = s.purity?.shortTag || s.sourceBadge || "高速池";
      const sq = s.subQuota;
      const ispLine = sq?.totalGb > 0
        ? `${s.displayIsp || "原生家宽"} · 已用 ${sq.usedGb}G / 余 ${sq.remainGb}G`
        : (s.displayIsp || "住宅专线");

      return `
        <button type="button" class="${cls}" data-select-vault="${k}">
          <div>
            <div class="hm-tp-head">
              <span class="hm-tp-region">${esc(REGION_LABELS[k].zh)} · ${esc(s.airport || k.toUpperCase())}</span>
              <span class="${badgeCls}">${esc(badgeTxt)}</span>
            </div>
            <div class="hm-tp-ip">${esc(s.displayIp || "...")}</div>
            <div class="hm-tp-isp">${esc(ispLine)}</div>
          </div>
          <div class="hm-tp-foot">
            <span>${esc(pureTag)}</span>
            <span>${esc(latTxt)}</span>
          </div>
        </button>
      `;
    }).join("");
  }

  const chainTitle = mountContainer.querySelector("#hm-chain-head-sub");
  if (chainTitle) {
    chainTitle.textContent = `当前编辑：${REGION_LABELS[sel].zh}金库 (探针口 :${selSlot.probePort || 17901})`;
  }
  const hop1Title = mountContainer.querySelector("#hm-hop1-title");
  if (hop1Title) hop1Title.textContent = selSlot.transitHop || "同国 IEPL 中转第一跳";
  const hop2Title = mountContainer.querySelector("#hm-hop2-title");
  if (hop2Title) hop2Title.textContent = `${selSlot.displayIp || "静态家宽"} (${selSlot.protocol?.toUpperCase() || "SOCKS5"})`;
  const hop2Desc = mountContainer.querySelector("#hm-hop2-desc");
  if (hop2Desc) hop2Desc.textContent = `${selSlot.displayIsp || "原生住宅 ISP"} · Chrome TLS`;

  const quotaEl = mountContainer.querySelector("#hm-quota-strip");
  if (quotaEl) {
    const q = selSlot.subQuota;
    if (q && q.totalGb > 0) {
      const pct = Math.max(2, Math.min(100, (q.remainGb / q.totalGb) * 100));
      const expNote = q.expireAt ? `至 ${esc(q.expireAt)} · ` : "";
      quotaEl.innerHTML = `
        <div class="hm-qs-row">
          <span>${esc(REGION_LABELS[sel].zh)}家宽月度配额（${expNote}4K 影音借港省流）</span>
          <span style="color:var(--hm-ink-title)">已用 ${q.usedGb} GB · 余 ${q.remainGb} / ${q.totalGb} GB (${pct.toFixed(1)}%)</span>
        </div>
        <div class="hm-qs-bar"><div class="hm-qs-fill" style="width:${pct.toFixed(1)}%"></div></div>
      `;
    } else {
      quotaEl.innerHTML = `
        <div class="hm-qs-row">
          <span>${esc(REGION_LABELS[sel].zh)}专线通道状态 · 支持粘贴订阅 URL / vless:// / socks5:// / ip:port:user:pass</span>
          <span style="color:var(--hm-accent)">${selSlot.configured ? "独享节点已装载" : "当前使用高速中转兜底"}</span>
        </div>
        <div class="hm-qs-bar"><div class="hm-qs-fill" style="width:${selSlot.configured ? "100" : "45"}%"></div></div>
      `;
    }
  }

  const restorePresetBtn = mountContainer.querySelector("#hm-btn-restore-preset");
  if (restorePresetBtn) {
    const hasPreset = Boolean(selSlot.hasBuiltinPreset ?? (sel === "us" || sel === "tw"));
    restorePresetBtn.hidden = !hasPreset;
    restorePresetBtn.disabled = !hasPreset;
  }
}

// ============================================================================
// PERSISTENT BOTTOM BAR
// ============================================================================
function renderBottomSheet() {
  if (!ui.payload || !mountContainer) return;
  const { state, engine } = ui.payload;
  const { mainReg, byRegion } = getSplitMap(state.routes);
  const mainSlot = state.slots?.[mainReg] || {};
  const tenMain = engine.tenDimMain || { passCount: 10, totalCount: 10, isDisguisedTz: true };

  const titleEl = mountContainer.querySelector("#hm-sheet-title");
  if (titleEl) titleEl.textContent = REGION_LABELS[mainReg]?.full || "美国 · 南加州驻地";

  const eyeEl = mountContainer.querySelector("#hm-sheet-eyebrow");
  if (eyeEl) {
    const tzMatched = tenMain.items?.[2]?.ok;
    const cityEn = MAP_COORDS[mainReg]?.nameEn || "Los Angeles";
    eyeEl.textContent = tzMatched
      ? `${cityEn} · 已全量伪装当地环境`
      : `${cityEn} · 路由已切 (本机时区 ${engine.systemTzLabel || ""})`;
  }

  const metaEl = mountContainer.querySelector("#hm-sheet-meta");
  if (metaEl) {
    const q = mainSlot.subQuota;
    const quotaTxt = q?.totalGb ? `已用 ${q.usedGb}G · 余 ${q.remainGb}/${q.totalGb} GB` : (mainSlot.sourceBadge || "原生家宽");
    const rateTxt = (ui.traffic.down > 512 || ui.traffic.up > 512)
      ? `↓ ${formatBytesRate(ui.traffic.down)}`
      : (engine.conflictPort ? `外部 :${engine.conflictPort} 共存` : (engine.tunDevice ? `${engine.tunDevice} · :${engine.mixedPort}` : `:${engine.mixedPort} 守护中`));
    metaEl.innerHTML = `
      <span class="hm-meta-strong">${esc(mainSlot.displayIp || "...")}</span>
      <span class="hm-meta-dot">·</span>
      <span>${esc(quotaTxt)}</span>
      <span class="hm-meta-dot">·</span>
      <span>护盾 ${tenMain.passCount}/${tenMain.totalCount}</span>
      <span class="hm-meta-dot">·</span>
      <span class="hm-meta-tail">${esc(rateTxt)}</span>
    `;
  }

  const altarEl = mountContainer.querySelector("#hm-dest-altar");
  if (altarEl) {
    altarEl.innerHTML = ["us", "us2", "tw", "jp"].map((k, idx) => {
      const s = state.slots?.[k] || {};
      const isMain = k === mainReg;
      const isSplit = !isMain && byRegion[k]?.length > 0;
      const td = engine.tenDimByRegion?.[k];
      const cls = isMain ? "hm-dest-slot is-main" : isSplit ? "hm-dest-slot is-split" : "hm-dest-slot";
      const role = isMain
        ? `主驻地 (${td ? `${td.passCount}/10` : "10/10"})`
        : isSplit
          ? compactRoleSummary(byRegion[k], false)
          : `${s.latencyMs ? `${s.latencyMs} ms` : "待命"} · 切主`;
      return `${idx > 0 ? '<span class="hm-dest-sep">·</span>' : ""}<button type="button" class="${cls}" data-switch-main="${k}"><span class="ds-top">${REGION_LABELS[k].en}</span><span class="ds-role">${esc(role)}</span></button>`;
    }).join("");
  }

  const statusDot = mountContainer.querySelector("#hm-status-dot");
  if (statusDot) statusDot.classList.toggle("is-ready", Boolean(engine.ready));
}

function renderAll() {
  if (!mountContainer || !ui.payload) return;
  updateClockAndThemeIcon();
  renderBottomSheet();
  if (ui.wing === "atlas") renderAtlasWing();
  else if (ui.wing === "routing") renderRoutingWing();
  else if (ui.wing === "oracle") renderOracleWing();
  else if (ui.wing === "vault") renderVaultWing();
}

function switchWing(nextWing) {
  if (!["atlas", "routing", "oracle", "vault"].includes(nextWing)) return;
  ui.wing = nextWing;
  const root = mountContainer?.querySelector(".hm-root");
  if (root) root.setAttribute("data-wing", nextWing);
  mountContainer?.querySelectorAll(".hm-wing-tab").forEach((btn) => {
    btn.classList.toggle("is-active", btn.getAttribute("data-wing-btn") === nextWing);
  });
  renderAll();

  if (nextWing === "routing") {
    refreshConnectionsSummary();
  } else if (nextWing === "oracle") {
    const reg = ui.inspectRegion || ui.payload?.state?.routes?.claude || "us";
    if (!ui.payload?.engine?.oracleReports?.[reg] && !ui.verifyingOracle) {
      triggerOracleVerify(reg, true);
    }
  }
}

async function refreshConnectionsSummary() {
  try {
    const res = await apiGet("/api/hermes/connections");
    if (res?.ok) {
      ui.connSummary = res;
      if (ui.wing === "routing") renderRoutingWing();
    }
  } catch {}
}

async function triggerOracleVerify(regionKey, silent = false) {
  if (ui.verifyingOracle) return;
  ui.verifyingOracle = true;
  if (ui.wing === "oracle") renderOracleWing();
  if (!silent) showToast(`正在旋转窥衡尺实测 ${REGION_LABELS[regionKey]?.zh || ""} 六路防分裂真握手…`);
  try {
    const res = await apiPost("/api/hermes/deep-verify", { region: regionKey });
    if (res?.payload) ui.payload = res.payload;
    if (!silent) showToast(`${REGION_LABELS[regionKey]?.zh || ""} 六路真握手与双源家宽核验完成`);
  } catch (err) {
    if (!silent) showToast(`验真失败：${err.message}`);
  } finally {
    ui.verifyingOracle = false;
    renderAll();
  }
}

async function executeTeleportFlow(regionKey) {
  if (ui.busyTeleport) return;
  ui.busyTeleport = true;
  renderAll();
  const zh = REGION_LABELS[regionKey]?.zh || "当地";
  showToast(`正在执行六步原子移居至 ${zh}（若需修改系统时区请在弹窗授权）…`, 6000);
  try {
    const res = await apiPost("/api/hermes/teleport", { region: regionKey });
    if (res?.payload) ui.payload = res.payload;
    ui.inspectRegion = regionKey;
    hostCtx?.refreshBootstrap?.();
    showToast(`已完成 ${zh} 全环境移居（时区 / 语言 / WebRTC / 终端 / 同国 DoH 已同步）`);
  } catch (err) {
    showToast(`移居中断：${err.message}`);
  } finally {
    ui.busyTeleport = false;
    renderAll();
  }
}

async function executeRestoreHomeFlow() {
  if (ui.busyTeleport) return;
  ui.busyTeleport = true;
  renderAll();
  showToast("正在还原东八区时区与中文系统环境…", 5000);
  try {
    const res = await apiPost("/api/hermes/teleport", { action: "restore_home" });
    if (res?.payload) ui.payload = res.payload;
    hostCtx?.refreshBootstrap?.();
    showToast("已还原东八区北京时间与中文语言环境");
  } catch (err) {
    showToast(`还原中断：${err.message}`);
  } finally {
    ui.busyTeleport = false;
    renderAll();
  }
}

function closeHighRiskGuardModal(showCancelNote = false) {
  const modal = mountContainer?.querySelector("#hm-risk-modal");
  if (!modal || modal.hidden) return;
  modal.hidden = true;
  riskScanEpoch += 1;
  clearTimeout(riskCooldownTimer);
  riskCooldownTimer = null;
  riskConfirmCallback = null;
  if (showCancelNote) {
    showToast("已取消高风险变更 · 当前出口与伪装环境保持不变", 2400);
  }
}

function openHighRiskGuardModal({ badge, title, rows, riskNote, confirmLabel, allowDegradedUnlock = false, onConfirm }) {
  const modal = mountContainer?.querySelector("#hm-risk-modal");
  const badgeEl = mountContainer?.querySelector("#hm-risk-badge");
  const titleEl = mountContainer?.querySelector("#hm-risk-title");
  const liveEl = mountContainer?.querySelector("#hm-risk-live");
  const diffEl = mountContainer?.querySelector("#hm-risk-diff");
  const descEl = mountContainer?.querySelector("#hm-risk-desc");
  const cancelBtn = mountContainer?.querySelector("#hm-risk-cancel");
  const confirmBtn = mountContainer?.querySelector("#hm-risk-confirm");
  if (!modal || !badgeEl || !titleEl || !liveEl || !diffEl || !descEl || !cancelBtn || !confirmBtn) return;

  clearTimeout(riskCooldownTimer);
  const myEpoch = ++riskScanEpoch;
  let cooldownDone = false;
  let scanPassed = false;
  let latestScanId = null;

  const tryUnlockConfirm = () => {
    if (myEpoch !== riskScanEpoch || modal.hidden) return;
    if (cooldownDone && scanPassed) {
      confirmBtn.disabled = false;
      confirmBtn.textContent = finalLabel;
    }
  };

  riskConfirmCallback = () => onConfirm(latestScanId);

  badgeEl.textContent = badge || "封号风控拦截";
  titleEl.textContent = title || "确认执行高风险环境变更？";
  diffEl.innerHTML = (rows || []).map((r) => `
    <div class="hm-risk-row">
      <span class="hm-risk-k">${esc(r.k)}</span>
      <span class="hm-risk-v">${esc(r.v)}</span>
    </div>
  `).join("");
  descEl.textContent = riskNote || "";

  liveEl.className = "hm-risk-live";
  liveEl.textContent = "正在扫描本机活跃 AI 客户端进程与代理长连接…";

  const finalLabel = confirmLabel || "已知晓封号风险 · 确认执行";
  confirmBtn.disabled = true;
  confirmBtn.textContent = "正在完成风控扫描 (1s)…";
  modal.hidden = false;
  cancelBtn.focus();

  riskCooldownTimer = setTimeout(() => {
    cooldownDone = true;
    tryUnlockConfirm();
  }, 950);

  apiGet("/api/hermes/risk-check").then((rc) => {
    if (modal.hidden || myEpoch !== riskScanEpoch) return;
    latestScanId = rc?.scanId || null;
    scanPassed = true;
    const apps = rc?.runningApps || [];
    const conns = Number(rc?.activeConnCount || 0);
    if (apps.length > 0) {
      liveEl.className = "hm-risk-live has-apps";
      liveEl.innerHTML =
        `<span class="hm-risk-live-strong">实时进程预警：检测到本机正在运行 ${esc(apps.join(" · "))}${conns > 0 ? `（活跃代理连接 ${conns} 条）` : ""}</span><br/>` +
        `会话在线期间切 IP 或突跳系统时区，极易触发异地瞬移（Impossible Travel）或时区/IP 特征分裂封号！建议先退出对应客户端。`;
    } else {
      liveEl.className = "hm-risk-live";
      liveEl.innerHTML =
        `<span style="color:var(--hm-ink-title)">实时进程扫描：暂未检出 Claude / ChatGPT 桌面端进程</span>` +
        `${conns > 0 ? `（当前端口仍有 ${conns} 条活跃连接）` : ""} — 执行前仍请确认浏览器无正在对话的海外敏感账号。`;
    }
    tryUnlockConfirm();
  }).catch(() => {
    if (modal.hidden || myEpoch !== riskScanEpoch) return;
    if (allowDegradedUnlock) {
      scanPassed = true;
      liveEl.textContent = "风控扫描接口暂不可达，当前为应急重置直连通道，可继续执行还原。";
      tryUnlockConfirm();
    } else {
      confirmBtn.disabled = true;
      confirmBtn.textContent = "风控扫描未就绪 · 请重试";
      liveEl.textContent = "未能获取本次实时风控扫描结果，已锁定确认按钮防止盲切。请关闭弹窗后重试。";
    }
  });
}

function requestFactoryResetWithConfirm() {
  if (ui.busyTeleport) return;
  openHighRiskGuardModal({
    badge: "应急重置与恢复直连",
    title: "确认执行「一键清除现有配置并还原直连」？",
    rows: [
      { k: "网络与 DNS 还原", v: "立即停止后台代理内核，并将全部网卡还原为纯净直连（关闭 :17897 代理、恢复基线 DNS 与 IPv6）" },
      { k: "配置清空与备份", v: "自动备份现有配置至 data/hermes/backups/ 后，清空所有节点链接与自定义规则（不回填旧预设）" },
    ],
    riskNote: "执行后本机将立即恢复正常物理直连上网，所有节点槽位归零以便你重新粘贴新订阅链接。若当前有正在对话的 Claude / ChatGPT 海外客户端，建议先退出客户端再重置。",
    confirmLabel: "确认清空并恢复直连",
    allowDegradedUnlock: true,
    onConfirm: async () => {
      showToast("正在还原全机直连网络并清空现有节点配置…", 4000);
      try {
        const next = await apiPost("/api/hermes/update", { factoryResetClean: true });
        ui.payload = next;
        switchWing("vault");
        renderAll();
        const inp = mountContainer?.querySelector("#hm-scribe-input");
        if (inp) {
          inp.value = "";
          inp.focus();
        }
        showToast("已恢复物理直连并清空现有配置（旧配置已自动备份），请粘贴新链接重新开始", 4600);
      } catch (err) {
        showToast(`重置失败：${err.message}`, 4400);
      }
    },
  });
}

function requestRestoreHomeWithConfirm() {
  if (!ui.payload || ui.busyTeleport) return;
  const { state, engine } = ui.payload;
  const mainReg = state.routes?.claude || "us";
  const mainSlot = state.slots?.[mainReg] || {};
  const sysTz = engine.systemTz || "America/Los_Angeles";
  const sysLbl = engine.systemTzLabel || "当前时区";

  openHighRiskGuardModal({
    badge: "封号风控高危拦截",
    title: "确认执行「一键回国还原」？",
    rows: [
      { k: "系统时区与语言", v: `${sysTz} (${sysLbl}) → Asia/Shanghai (东八区北京时间 · zh-CN)` },
      { k: "代理端口状态", v: `入口 :17897 当前仍挂载${REGION_LABELS[mainReg]?.zh || "海外"}出口 (${mainSlot.displayIp || "--"})` },
    ],
    riskNote: "严重封号风险：本机时区突然跳回东八区北京时间且系统语言切回中文时，若 Claude / ChatGPT 等海外账号仍保持在线，风控探针会立刻捕获「海外住宅 IP 与中国大陆东八区时区」严重特征分裂，极易直接封号！请先退出海外 AI 客户端。",
    confirmLabel: "确认回国还原",
    onConfirm: () => executeRestoreHomeFlow(),
  });
}

function requestTeleportWithConfirm(regionKey) {
  if (!ui.payload || ui.busyTeleport) return;
  const { state, engine } = ui.payload;
  const curMain = state.routes?.claude || "us";
  const isCross = regionKey !== curMain;
  const targetZh = REGION_LABELS[regionKey]?.zh || "当地";
  const curZh = REGION_LABELS[curMain]?.zh || "当前驻地";
  const curIp = state.slots?.[curMain]?.displayIp || "--";
  const nextIp = state.slots?.[regionKey]?.displayIp || "--";
  const sysTz = engine.systemTz || "Asia/Shanghai";
  const sysLbl = engine.systemTzLabel || "";

  openHighRiskGuardModal({
    badge: isCross ? "跨国瞬移高危拦截" : "系统环境改写确认",
    title: isCross ? `确认跨国全量移居至「${targetZh}」？` : `确认同步「${targetZh}」全量伪装环境？`,
    rows: [
      { k: "主力风控出口", v: isCross ? `${curZh} (${curIp}) → ${targetZh} (${nextIp})` : `保持${targetZh}静态家宽 (${nextIp}) 并清空旧连接` },
      { k: "系统时区与语言", v: `${sysTz} (${sysLbl}) → ${targetZh}原生时区与 Locale 对齐 · 清空旧连接` },
    ],
    riskNote: isCross
      ? "跨国瞬移封号风险（Impossible Travel）：此操作将瞬间把主力 AI 出口 IP 与 macOS 系统时区跨国迁移，并强制断开全部活跃连接。若账号刚在原国家活跃，短时间内跨国跳变极易触发 Claude / Stripe / Auth0 异地登录封控！"
      : "连接重置提示：此操作将申请系统权限对齐当地时区与语言环境，并重置当前活跃代理连接以达成 10/10 满贯伪装；执行瞬间活跃长连接会短暂重连，建议在对话空闲时执行。",
    confirmLabel: isCross ? `确认跨国移居${targetZh}` : `确认同步${targetZh}环境`,
    onConfirm: () => executeTeleportFlow(regionKey),
  });
}

function requestRouteSwitchWithConfirm({ group, region, afterSuccessToast }) {
  if (!ui.payload) return;
  const { state, engine } = ui.payload;
  const routes = state.routes || {};
  const mainReg = routes.claude || "us";
  const fleetKeys = ["claude", "gemini", "openai", "otherAi"];

  if (group === "ai") {
    const allSame = fleetKeys.every((k) => (routes[k] || mainReg) === region);
    if (allSame) {
      showToast(`当前全舰队已停靠${REGION_LABELS[region]?.zh || ""}主权港，无需切换`);
      return;
    }
  } else if ((routes[group] || mainReg) === region) {
    return;
  }

  const touchesClaude = (group === "ai" && mainReg !== region) || (group === "claude" && mainReg !== region);
  const prevReg = group === "ai" ? mainReg : (routes[group] || mainReg);
  const isSameUsCluster = (prevReg === "us" && region === "us2") || (prevReg === "us2" && region === "us");
  const targetZh = REGION_LABELS[region]?.zh || region.toUpperCase();
  const nextIp = state.slots?.[region]?.displayIp || "--";
  const fromSummary = group === "ai"
    ? `当前各舰队驻地 (主港 ${REGION_LABELS[mainReg]?.zh || ""} ${state.slots?.[mainReg]?.displayIp || ""})`
    : `${group.toUpperCase()} 当前驻地 (${REGION_LABELS[routes[group] || mainReg]?.zh || ""} ${state.slots?.[routes[group] || mainReg]?.displayIp || ""})`;

  openHighRiskGuardModal({
    badge: isSameUsCluster ? "同区住宅节点切换" : (touchesClaude ? "封号风控高危拦截" : "跨区改道风控确认"),
    title: isSameUsCluster
      ? `确认将${group === "ai" ? "主力 AI 航线" : `${group.toUpperCase()} 舰队`}切至同区「${targetZh}」？`
      : (group === "ai"
        ? `确认将主力 AI 航线切换至「${targetZh}」？`
        : `确认将 ${group.toUpperCase()} 舰队跨区改道至「${targetZh}」？`),
    rows: [
      { k: "出口 IP 变更", v: `${fromSummary} → ${targetZh} (${nextIp})` },
      { k: "本机当前时区", v: isSameUsCluster ? `${engine.systemTz || "--"} (同属南加州美西时区 · 无需重设时区与语言)` : `${engine.systemTz || "--"} (${engine.systemTzLabel || ""} · 仅切路由不改系统时区)` },
    ],
    riskNote: isSameUsCluster
      ? "同城同区切换提示：美国主港与美西备用同属南加州洛杉矶（LAX）Verizon 住宅段与美西时区，不会触发跨国瞬移或时区分裂；但切换瞬间会强制断开现有长连接，建议等当前这一轮对话生成完毕后再切，且避免短时间高频来回横跳。"
      : (touchesClaude
        ? "严重封号风险：① 会话保持中跨国切换 Claude 主力出口会触发异地瞬移（Impossible Travel）风控；② 仅切路由不执行「移居当地」会造成新国家 IP 与本机当前时区不一致（特征分裂）。请确认无活跃敏感会话！"
        : "跨区切换风险：会话中途跨国切换出口 IP 可能导致当前客户端掉线、触发人机验证或区域风控限制，建议在会话空闲时改道。"),
    confirmLabel: `确认切往${targetZh}`,
    onConfirm: async () => {
      const next = await apiPost("/api/hermes/update", { setRoute: { group, region } }).catch((e) => {
        showToast(e.message);
        return null;
      });
      if (next) {
        ui.payload = next;
        if (group === "ai") {
          ui.inspectRegion = region;
          ui.selectedVault = region;
        }
        renderAll();
        if (afterSuccessToast) showToast(afterSuccessToast);
      }
    },
  });
}

function openCatalogModal(fleetKey) {
  const modal = mountContainer?.querySelector("#hm-modal");
  const titleEl = mountContainer?.querySelector("#hm-modal-title");
  const bodyEl = mountContainer?.querySelector("#hm-modal-body");
  if (!modal || !titleEl || !bodyEl || !ui.payload) return;

  const cat = ui.payload.ruleCatalog?.[fleetKey];
  if (!cat) return;
  titleEl.textContent = `${cat.title} · 受控进程与风控域名清单`;
  bodyEl.innerHTML = `
    <div>
      <div style="color:var(--hm-accent);margin-bottom:5px;">受控客户端与本机进程</div>
      <div class="hm-chip-grid">${cat.apps.map((a) => `<span class="hm-domain-chip">${esc(a)}</span>`).join("")}</div>
    </div>
    <div>
      <div style="color:var(--hm-accent);margin-bottom:5px;">受控主站、支付与风控雷达域名 (${cat.domains.length} 域)</div>
      <div class="hm-chip-grid">${cat.domains.map((d) => `<span class="hm-domain-chip">${esc(d)}</span>`).join("")}</div>
    </div>
    ${cat.cidrs?.length ? `
    <div>
      <div style="color:var(--hm-accent);margin-bottom:5px;">官方锁定 IP-CIDR 段</div>
      <div class="hm-chip-grid">${cat.cidrs.map((c) => `<span class="hm-domain-chip">${esc(c)}</span>`).join("")}</div>
    </div>` : ""}
  `;
  modal.hidden = false;
}

function openCustomRulesModal() {
  const modal = mountContainer?.querySelector("#hm-modal");
  const titleEl = mountContainer?.querySelector("#hm-modal-title");
  const bodyEl = mountContainer?.querySelector("#hm-modal-body");
  if (!modal || !titleEl || !bodyEl || !ui.payload) return;

  const list = ui.payload.state?.customRules || [];
  titleEl.textContent = "增补自定义防控域名 / 进程规则（置顶优先匹配）";
  bodyEl.innerHTML = `
    <form id="hm-custom-rule-form" class="hm-form-row">
      <select name="type" class="hm-select">
        <option value="DOMAIN-SUFFIX">域名后缀</option>
        <option value="DOMAIN-KEYWORD">域名关键词</option>
        <option value="PROCESS-NAME">进程名称</option>
        <option value="IP-CIDR">IP-CIDR</option>
      </select>
      <input name="pattern" class="hm-input" placeholder="如 statsig.com 或 Cursor" required />
      <select name="target" class="hm-select">
        <option value="claude">随 Claude 舰队</option>
        <option value="gemini">随 Gemini 舰队</option>
        <option value="openai">随 OpenAI 舰队</option>
        <option value="daily">随香港日常池</option>
        <option value="direct">en0 物理直连</option>
        <option value="reject">REJECT 阻断</option>
      </select>
      <button type="submit" class="hm-paper-seal">添入法典</button>
    </form>
    <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
      ${list.length === 0
        ? `<div style="color:var(--hm-ink-faint)">当前暂无额外自定义规则，内置 110+ 核心风控域与进程规则已常驻保护。</div>`
        : list.map((r) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:5px 10px;border:1px dashed var(--hm-rule-line);">
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.type)} · <span style="color:var(--hm-ink-title)">${esc(r.pattern)}</span> → ${esc(r.target)}</span>
            <button type="button" class="hm-micro-seal" style="flex-shrink:0;" data-del-rule="${esc(r.id)}">移除</button>
          </div>
        `).join("")}
    </div>
  `;
  modal.hidden = false;
}

// ============================================================================
// CLAUDE TRACE CLEANER MODAL (PREVIEW -> BACKUP -> CLEAN -> RESTORE)
// ============================================================================
function renderCleanerModal() {
  const modal = mountContainer?.querySelector("#hm-cleaner-modal");
  if (!modal) return;
  const st = ui.cleaner;
  modal.hidden = !st.open;
  if (!st.open) return;

  const body = modal.querySelector("#hm-cleaner-body");
  const foot = modal.querySelector("#hm-cleaner-foot");
  if (!body || !foot) return;

  const preview = st.preview;
  const items = Array.isArray(preview?.items) ? preview.items : [];
  const blocked = Array.isArray(preview?.blockedItems) ? preview.blockedItems : [];
  const kcItems = Array.isArray(preview?.keychainItems) ? preview.keychainItems : [];
  const running = Boolean(preview?.claudeRunning?.running ?? st.status?.claudeRunning?.running);
  const runningPids = preview?.claudeRunning?.pids || st.status?.claudeRunning?.pids || [];
  const latestBackup = st.status?.latestBackup || st.lastResult?.latestBackup || null;
  const busy = st.loading || st.executing || st.restoring;

  const needKcConfirm = st.mode === "deep" && st.includeKeychain;
  const hasAnythingToClean = items.length > 0 || (needKcConfirm && kcItems.length > 0);
  const canExecute =
    !busy &&
    Boolean(preview?.previewId) &&
    hasAnythingToClean &&
    (!needKcConfirm || st.confirmKeychain);

  const shortPid = preview?.previewId ? preview.previewId.slice(0, 10) : "--";

  body.innerHTML = `
    <div class="hm-cl-modes">
      <button type="button" class="hm-cl-mode-card ${st.mode === "standard" ? "is-active" : ""}" data-cl-mode="standard" ${busy ? "disabled" : ""}>
        <div class="hm-cl-mode-top">
          <span class="hm-cl-mode-name">标准清理 · 日常换号</span>
          <span class="hm-cl-mode-tag">保留基础配置</span>
        </div>
        <div class="hm-cl-mode-desc">清理 Claude Desktop 缓存、Cookies、Local/Session Storage、IndexedDB、偏好、WebKit 与 /private/tmp/claude-*。</div>
      </button>
      <button type="button" class="hm-cl-mode-card is-deep ${st.mode === "deep" ? "is-active" : ""}" data-cl-mode="deep" ${busy ? "disabled" : ""}>
        <div class="hm-cl-mode-top">
          <span class="hm-cl-mode-name">深度重置 · 封号清痕</span>
          <span class="hm-cl-mode-tag">清空设备指纹</span>
        </div>
        <div class="hm-cl-mode-desc">在标准清理基础上完整清空 ~/Library/Application Support/Claude（含本地状态与设备标识），可选清理登录钥匙串项。</div>
      </button>
    </div>

    <div class="hm-cl-options">
      <div class="hm-cl-opt-row ${running ? "is-warn" : ""}">
        <label class="hm-cl-check-label">
          <input type="checkbox" id="hm-cl-opt-autoquit" ${st.autoQuitClaude ? "checked" : ""} ${busy ? "disabled" : ""} />
          <span>${running ? `检测到 Claude.app 正在运行（PID ${esc(runningPids.join(", "))}），清理前自动温和退出（SIGTERM）以释放文件锁` : "清理或恢复前若检测到 Claude.app 运行则温和退出（当前未运行）"}</span>
        </label>
        <span class="hm-cl-opt-badge">${running ? "运行中" : "已退出"}</span>
      </div>

      ${st.mode === "deep" ? `
        <div class="hm-cl-opt-row ${st.includeKeychain ? "is-danger" : ""}">
          <label class="hm-cl-check-label">
            <input type="checkbox" id="hm-cl-opt-keychain" ${st.includeKeychain ? "checked" : ""} ${busy ? "disabled" : ""} />
            <span>同时清理登录钥匙串中严格属于 Claude Desktop 的凭据项（高危 · 默认不勾选 · 绝不碰其他应用）</span>
          </label>
          <span class="hm-cl-opt-badge">${st.includeKeychain ? `命中 ${kcItems.length} 项` : "未启用"}</span>
        </div>
      ` : ""}

      ${needKcConfirm ? `
        <div class="hm-cl-opt-row is-danger">
          <label class="hm-cl-check-label">
            <input type="checkbox" id="hm-cl-opt-kc-confirm" ${st.confirmKeychain ? "checked" : ""} ${busy ? "disabled" : ""} />
            <span>二次确认：我已核对下方钥匙串清单，确认清理且知晓钥匙串项不会明文备份（重登时自动重建）</span>
          </label>
          <span class="hm-cl-opt-badge">${st.confirmKeychain ? "已二次确认" : "待确认"}</span>
        </div>
      ` : ""}
    </div>

    <div class="hm-cl-summary">
      <div class="hm-cl-summary-left">
        <span class="hm-cl-stat">命中路径 <strong>${items.length}</strong> 项</span>
        <span class="hm-cl-stat">文件数 <strong>${preview?.totalFiles ?? 0}</strong></span>
        <span class="hm-cl-stat">预计备份并清理 <strong>${esc(formatBytesSize(preview?.totalBytes ?? 0))}</strong></span>
        ${blocked.length > 0 ? `<span class="hm-cl-stat" style="color:var(--hm-warn);">已安全拦截外部软链 <strong>${blocked.length}</strong> 项</span>` : ""}
      </div>
      <span class="hm-cl-preview-id">预览凭证 ${esc(shortPid)}</span>
    </div>

    ${st.error ? `<div class="hm-cl-callout is-warn"><div class="hm-cl-callout-title">操作提示</div><div>${esc(st.error)}</div></div>` : ""}

    ${st.loading ? `
      <div class="hm-cl-empty">正在按严格白名单扫描本机 Claude Desktop 残留路径…</div>
    ` : `
      <div class="hm-cl-list">
        ${items.length === 0
          ? `<div class="hm-cl-empty">当前档位下未发现待清理的 Claude 桌面端残留文件（已处于干净状态）。</div>`
          : items.map((it) => `
              <div class="hm-cl-item">
                <div class="hm-cl-item-main">
                  <span class="hm-cl-item-path">${esc(it.displayPath || it.path)}</span>
                  <span class="hm-cl-item-cat">${esc(it.categoryLabel || it.category)} · ${it.kind === "directory" ? `目录（${it.fileCount} 文件）` : "文件"}</span>
                </div>
                <span class="hm-cl-item-size">${esc(formatBytesSize(it.sizeBytes))}</span>
              </div>
            `).join("")}
        ${needKcConfirm ? (kcItems.length === 0
          ? `<div class="hm-cl-item"><div class="hm-cl-item-main"><span class="hm-cl-item-path">登录钥匙串（genp 白名单）</span><span class="hm-cl-item-cat">未命中 Claude Safe Storage / claudefordesktop 凭据项</span></div><span class="hm-cl-item-size">0 项</span></div>`
          : kcItems.map((k) => `
              <div class="hm-cl-item" style="border-color:var(--oly-status-danger, #9E3B3B);">
                <div class="hm-cl-item-main">
                  <span class="hm-cl-item-path">[钥匙串 genp] ${esc(k.service)}${k.account ? ` · acct=${esc(k.account)}` : ""}</span>
                  <span class="hm-cl-item-cat">严格匹配 Claude Desktop 登录钥匙串项 · 不可从本地快照恢复</span>
                </div>
                <span class="hm-cl-item-size" style="color:var(--oly-status-danger, #9E3B3B);">待清理</span>
              </div>
            `).join("")) : ""}
      </div>
    `}

    ${blocked.length > 0 ? `
      <div class="hm-cl-callout is-warn">
        <div class="hm-cl-callout-title">符号链接安全护栏已拒绝 ${blocked.length} 项外部路径</div>
        <div>${blocked.slice(0, 4).map((b) => `${esc(b.displayPath || b.path)}（${esc(b.reason)}）`).join("；")}</div>
      </div>
    ` : ""}

    ${st.lastResult ? `
      <div class="hm-cl-callout is-ok">
        <div class="hm-cl-callout-title">${st.lastResult.type === "restore" ? "快照原路恢复完成" : "备份与清理已完成"}</div>
        <div>${esc(st.lastResult.summaryText)}</div>
      </div>
      ${st.lastResult.webNotice ? `
        <div class="hm-cl-callout is-web">
          <div class="hm-cl-callout-title">网页端辅助提示（不触碰主力浏览器）</div>
          <div>${esc(st.lastResult.webNotice)}</div>
        </div>
      ` : ""}
    ` : `
      <div class="hm-cl-callout is-web">
        <div>安全保障：执行前自动备份至 <code>data/hermes/backups/claude-clean-*</code>（<code>0700/0600</code>），备份任一步失败则绝不删除原文件；绝不触碰 <code>~/.agents/</code>、其他 IDE 或主力浏览器。</div>
      </div>
    `}
  `;

  const restoreLabel = st.restoring
    ? "正在原路恢复…"
    : st.confirmingRestore
      ? "再次点击确认原路还原"
      : "恢复最近一次清理快照";
  const backupMetaText = latestBackup
    ? `最近快照 ${formatShortTime(latestBackup.createdAt)} · ${latestBackup.mode === "deep" ? "深度" : "标准"}（${latestBackup.itemCount} 项）`
    : "暂无可恢复快照";

  foot.innerHTML = `
    <div class="hm-cl-foot-left">
      <button type="button" class="hm-micro-seal hm-cl-restore-btn ${st.confirmingRestore ? "is-armed" : ""}" id="hm-cl-btn-restore" ${(!latestBackup || busy) ? "disabled" : ""}>${esc(restoreLabel)}</button>
      <span class="hm-cl-backup-meta" title="${esc(latestBackup?.snapshotId || "")}">${esc(backupMetaText)}</span>
    </div>
    <div class="hm-cl-foot-right">
      <button type="button" class="hm-micro-seal" id="hm-cl-btn-rescan" ${busy ? "disabled" : ""}>重新扫描</button>
      <button type="button" class="hm-risk-confirm" id="hm-cl-btn-execute" ${canExecute ? "" : "disabled"}>${st.executing ? "备份并清理中…" : (st.mode === "deep" ? "确认备份并深度重置" : "确认备份并标准清理")}</button>
    </div>
  `;
}

async function loadCleanerPreview({ keepResult = false } = {}) {
  const st = ui.cleaner;
  st.loading = true;
  st.error = "";
  st.confirmKeychain = false;
  st.confirmingRestore = false;
  if (!keepResult) st.lastResult = null;
  renderCleanerModal();
  try {
    const [status, preview] = await Promise.all([
      apiGet("/api/hermes/claude-clean/status"),
      apiPost("/api/hermes/claude-clean/preview", {
        mode: st.mode,
        includeKeychain: st.mode === "deep" && st.includeKeychain,
      }),
    ]);
    st.status = status;
    st.preview = preview;
  } catch (err) {
    st.error = err.message || "扫描失败";
    st.preview = null;
  } finally {
    st.loading = false;
    renderCleanerModal();
  }
}

function openCleanerModal() {
  ui.cleaner.open = true;
  ui.cleaner.mode = "standard";
  ui.cleaner.includeKeychain = false;
  ui.cleaner.confirmKeychain = false;
  ui.cleaner.confirmingRestore = false;
  ui.cleaner.lastResult = null;
  ui.cleaner.error = "";
  loadCleanerPreview({ keepResult: false });
}

function closeCleanerModal() {
  if (ui.cleaner.executing || ui.cleaner.restoring) return;
  ui.cleaner.open = false;
  ui.cleaner.confirmingRestore = false;
  renderCleanerModal();
}

async function runCleanerExecute() {
  const st = ui.cleaner;
  if (st.executing || !st.preview?.previewId) return;
  st.executing = true;
  st.error = "";
  st.confirmingRestore = false;
  renderCleanerModal();
  try {
    const res = await apiPost("/api/hermes/claude-clean/execute", {
      previewId: st.preview.previewId,
      autoQuitClaude: st.autoQuitClaude,
      confirmKeychain: st.mode === "deep" && st.includeKeychain && st.confirmKeychain,
    });
    const kcPart = res.keychainRemoved?.length
      ? `，同步清理钥匙串 ${res.keychainRemoved.length} 项`
      : "";
    st.lastResult = {
      type: "clean",
      snapshotId: res.snapshotId,
      latestBackup: res.latestBackup,
      summaryText: `已先归档备份 ${res.backedUpCount} 项（快照 ${res.snapshotId || "无"}）并清理 ${res.deletedCount} 项（${formatBytesSize(res.deletedBytes)}）${kcPart}。`,
      webNotice: res.webNotice || "",
    };
    st.preview = null;
    st.confirmKeychain = false;
    showToast(`Claude ${res.mode === "deep" ? "深度重置" : "标准清理"}完成，已备份快照可随时恢复`, 4200);
    await loadCleanerPreview({ keepResult: true });
  } catch (err) {
    st.error = err.message || "清理执行失败";
    showToast(`清理中止：${st.error}`, 4500);
  } finally {
    st.executing = false;
    renderCleanerModal();
  }
}

async function runCleanerRestore() {
  const st = ui.cleaner;
  if (st.restoring) return;
  if (!st.confirmingRestore) {
    st.confirmingRestore = true;
    renderCleanerModal();
    return;
  }
  st.restoring = true;
  st.confirmingRestore = false;
  st.error = "";
  renderCleanerModal();
  try {
    const res = await apiPost("/api/hermes/claude-clean/restore", {
      autoQuitClaude: st.autoQuitClaude,
    });
    st.lastResult = {
      type: "restore",
      summaryText: `已从快照 ${res.snapshotId} 原路还原 ${res.restoredCount} 项文件/目录。${res.keychainNote ? " " + res.keychainNote : ""}`,
      webNotice: "",
    };
    showToast(`已从最近快照原路恢复 ${res.restoredCount} 项`, 3800);
    await loadCleanerPreview({ keepResult: true });
  } catch (err) {
    st.error = err.message || "快照恢复失败";
    showToast(`恢复失败：${st.error}`, 4500);
  } finally {
    st.restoring = false;
    renderCleanerModal();
  }
}

// ============================================================================
// MOUNT & UNMOUNT LIFECYCLE (AbortController guarantees single clean listener!)
// ============================================================================
export async function mountSanctum(container, ctx) {
  unmountSanctum();
  mountContainer = container;
  hostCtx = ctx;
  abortCtrl = new AbortController();
  const { signal } = abortCtrl;

  const stageEl = document.getElementById("sanctum-stage");
  if (stageEl) stageEl.classList.add("sanctum-stage--hermes");

  container.innerHTML = `
    <div class="hm-root" data-wing="${ui.wing}">
      <img class="hm-map-plate hm-map-plate--day" src="/assets/hermes/plate_day.webp" alt="" draggable="false" />
      <img class="hm-map-plate hm-map-plate--night" src="/assets/hermes/plate_night.webp" alt="" draggable="false" />
      <div class="hm-sea-vignette"></div>
      <div class="hm-stage-veil"></div>

      <header class="hm-architrave" data-window-drag="true">
        <div class="hm-arch-brand" data-no-drag="true">
          <button type="button" class="hm-back-btn" id="hm-btn-back">← OLYMPUS</button>
          <span class="hm-brand-div"></span>
          <h1 class="hm-brand-title">II · HERMES</h1>
        </div>

        <nav class="hm-wings-nav" data-no-drag="true">
          <button type="button" class="hm-wing-tab ${ui.wing === "atlas" ? "is-active" : ""}" data-wing-btn="atlas"><span class="wt-en">ATLAS</span><span class="wt-zh">· 航线海图</span></button>
          <button type="button" class="hm-wing-tab ${ui.wing === "routing" ? "is-active" : ""}" data-wing-btn="routing"><span class="wt-en">ROUTING</span><span class="wt-zh">· 航道分流</span></button>
          <button type="button" class="hm-wing-tab ${ui.wing === "oracle" ? "is-active" : ""}" data-wing-btn="oracle"><span class="wt-en">ORACLE</span><span class="wt-zh">· 星盘验真</span></button>
          <button type="button" class="hm-wing-tab ${ui.wing === "vault" ? "is-active" : ""}" data-wing-btn="vault"><span class="wt-en">VAULT</span><span class="wt-zh">· 金库专舱</span></button>
        </nav>

        <div class="hm-arch-tools" data-no-drag="true">
          <div class="hm-clock-slip" id="hm-clock-slip">--</div>
          <button type="button" class="hm-tool-box" id="hm-btn-reprobe" title="重测所有节点延迟"><span class="hm-status-dot is-ready" id="hm-status-dot"></span></button>
          <button type="button" class="hm-tool-box" id="hm-btn-arch-clean" title="Claude 桌面端残留状态与封号痕迹一键安全清理（先预览备份、可原路恢复）" aria-label="Claude 痕迹清理"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3z"/><path d="M5 19h14"/></svg></button>
          <button type="button" class="hm-tool-box" id="hm-btn-arch-reset" title="一键清除本机现有节点配置并还原直连网络（重新开始）" aria-label="一键清除现有配置并还原直连"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg></button>
          <button type="button" class="hm-tool-box" id="hm-btn-theme" title="切换帕罗斯白昼 / 星夜玄武岩 [⌘D]"><span id="hm-theme-icon">${document.documentElement.getAttribute("data-theme") === "night" ? ICON_SUN_SVG : ICON_MOON_SVG}</span></button>
        </div>
      </header>

      <svg class="hm-ruler-top" viewBox="0 0 1376 23" preserveAspectRatio="none">${buildRulerTicksSvg()}</svg>

      <!-- WING 1: ATLAS -->
      <section class="hm-wing-panel" id="hm-view-atlas">
        <svg class="hm-atlas-svg" id="hm-atlas-svg" viewBox="0 0 1376 768" preserveAspectRatio="none"></svg>
        <div class="hm-atlas-labels" id="hm-atlas-labels"></div>
      </section>

      <!-- WING 2: ROUTING -->
      <section class="hm-wing-panel" id="hm-view-routing">
        <div class="hm-routing-stage">
          <div class="hm-watermark" style="top:10px; left:12px;">航队源流 · Incident Fleets</div>
          <div class="hm-watermark" style="top:10px; right:12px;">远洋星锚 · Outbound Star Anchors</div>
          <div class="hm-watermark" style="bottom:8px; left:656px; transform:translateX(-50%);">太平洋子午大圆罗经 · Pacific Great-Circle Compass</div>
          <svg class="hm-routing-svg" id="hm-routing-svg" viewBox="0 0 1320 544">${renderRoutingStaticDialSvg()}</svg>
          <div id="hm-routing-fleets"></div>
          <div id="hm-routing-harbours"></div>
        </div>
        <div class="hm-vows-bar">
          <div class="hm-vh-left">
            <button type="button" class="hm-vow-btn is-on" data-vow-pill="killSwitch" data-toggle-vow="killSwitch">✦ 锁舵单出口熔断</button>
            <span class="hm-vh-sep">·</span>
            <button type="button" class="hm-vow-btn" data-vow-pill="sysProxy" data-toggle-vow="sysProxy">✧ 系统全局领航 (:17897)</button>
            <span class="hm-vh-sep">·</span>
            <button type="button" class="hm-vow-btn is-on" data-vow-pill="videoOffload" data-toggle-vow="videoOffload">✦ 4K 影音借港省流</button>
            <span class="hm-vh-sep">·</span>
            <span class="hm-vow-btn is-on" style="cursor:default">✦ 封锁 QUIC &amp; IPv6 暗礁</span>
          </div>
          <div class="hm-vh-right">
            <span class="hm-vh-trace" id="hm-live-trace">实时航迹：就绪</span>
            <button type="button" class="hm-micro-seal" id="hm-btn-custom-rules">增补自定义规则</button>
            <button type="button" class="hm-micro-seal" id="hm-btn-unify-main">一键收归主港 ↺</button>
          </div>
        </div>
      </section>

      <!-- WING 3: ORACLE -->
      <section class="hm-wing-panel" id="hm-view-oracle">
        <div class="hm-oracle-strip">
          <span class="hm-ots-kicker">五个独立探针 · 免改本机时区跨地预检</span>
          <div class="hm-ots-tabs" id="hm-oracle-tabs"></div>
        </div>
        <div class="hm-oracle-body">
          <div class="hm-horology-stage">
            <svg class="hm-horology-svg" id="hm-horology-svg" viewBox="0 0 604 492"></svg>
            <div class="hm-horology-cap" id="hm-horology-cap"></div>
          </div>
          <div class="hm-passport">
            <div class="hm-passport-top">
              <div class="hm-cert-head">
                <span class="hm-cert-title">当地居民数字身份通关公证书 · Laissez-Passer</span>
                <span class="hm-cert-no" id="hm-cert-no">--</span>
              </div>
              <div class="hm-cert-stamps" id="hm-cert-stamps"></div>
              <div class="hm-probe-kicker" id="hm-probe-kicker">Six-Way Anti-Split Handshake</div>
              <div class="hm-probe-list" id="hm-probe-list"></div>
            </div>
            <div class="hm-cert-foot">
              <div class="hm-cert-ext-group">
                <button type="button" class="hm-micro-seal" data-ext-check="ippure">IPPure</button>
                <button type="button" class="hm-micro-seal" data-ext-check="coffee">net.coffee</button>
                <button type="button" class="hm-micro-seal" data-ext-check="ping0">Ping0</button>
                <button type="button" class="hm-micro-seal" id="hm-btn-run-oracle">窥衡重验 ↺</button>
              </div>
              <div id="hm-oracle-foot-right"></div>
            </div>
          </div>
        </div>
      </section>

      <!-- WING 4: VAULT -->
      <section class="hm-wing-panel" id="hm-view-vault">
        <div class="hm-vault-quartet" id="hm-vault-quartet"></div>
        <div class="hm-vault-workshop">
          <div class="hm-chain-deck">
            <div class="hm-deck-head">
              <span>两级链式住宅跳板与家宽配额金库 · Two-Hop Relay Vault</span>
              <span class="hm-deck-sub" id="hm-chain-head-sub"></span>
            </div>
            <div class="hm-chain-track">
              <div class="hm-ct-stage">
                <span class="hm-ct-kicker">本机受控入口</span>
                <span class="hm-ct-title">127.0.0.1 : 17897</span>
                <span class="hm-ct-desc">进程锁 + QUIC/IPv6 熔断</span>
              </div>
              <div class="hm-ct-arrow">→</div>
              <div class="hm-ct-stage">
                <span class="hm-ct-kicker">dialer-proxy 前置跳板</span>
                <span class="hm-ct-title" id="hm-hop1-title">同国 IEPL 中转第一跳</span>
                <span class="hm-ct-desc">复用 Clash Verge 专线低延迟出境</span>
              </div>
              <div class="hm-ct-arrow">→</div>
              <div class="hm-ct-stage is-target">
                <span class="hm-ct-kicker">终跳落地住宅 IP</span>
                <span class="hm-ct-title" id="hm-hop2-title">原生静态家宽</span>
                <span class="hm-ct-desc" id="hm-hop2-desc">同国加密 DoH 零分裂</span>
              </div>
            </div>
            <div class="hm-quota-strip" id="hm-quota-strip"></div>
            <form class="hm-scribe-bar" id="hm-scribe-form">
              <input class="hm-scribe-input" id="hm-scribe-input" placeholder="粘贴订阅 URL / vless:// / socks5:// / ip:port:user:pass" />
              <button type="submit" class="hm-paper-seal">识别装载</button>
              <button type="button" class="hm-paper-seal" id="hm-btn-restore-preset">恢复内置家宽</button>
              <button type="button" class="hm-paper-seal" id="hm-btn-probe-purity">刷新配额与纯度</button>
              <button type="button" class="hm-paper-seal" id="hm-btn-factory-reset" title="自动备份现有配置、还原全机物理直连网络并清空全部节点槽位以便重新填写">清空重置直连</button>
            </form>
          </div>

          <div class="hm-capsule-dock">
            <div class="hm-deck-head">
              <span>零污染纯净浏览器专舱坞 · Clean Chrome Capsules</span>
              <span class="hm-deck-sub">独立 Profile · 硬件防漏锁死</span>
            </div>
            <div class="hm-capsule-stack">
              <button type="button" class="hm-capsule-pod" data-launch-capsule="us">
                <span class="hm-cp-ring">US</span>
                <div class="hm-cp-body">
                  <span class="hm-cp-title">美西 · 南加州纯净专舱 (en-US)</span>
                  <span class="hm-cp-desc">硬锁 :17897 · 防 DNS 旁路 · 封禁 WebRTC 与 IPv6</span>
                </div>
                <span class="hm-cp-launch">点火启舱 ▸</span>
              </button>
              <button type="button" class="hm-capsule-pod" data-launch-capsule="us2">
                <span class="hm-cp-ring">US2</span>
                <div class="hm-cp-body">
                  <span class="hm-cp-title">美西备用 · 洛杉矶纯净专舱 (en-US)</span>
                  <span class="hm-cp-desc">独立 Profile 沙箱 · 硬锁 :17897 · 同区备用家宽防串号</span>
                </div>
                <span class="hm-cp-launch">点火启舱 ▸</span>
              </button>
              <button type="button" class="hm-capsule-pod" data-launch-capsule="tw">
                <span class="hm-cp-ring is-blue">TW</span>
                <div class="hm-cp-body">
                  <span class="hm-cp-title">台湾 · 新北台北纯净专舱 (zh-TW)</span>
                  <span class="hm-cp-desc">独立 Cookie 沙箱 · 适配 Gemini / 学术工作台免串号</span>
                </div>
                <span class="hm-cp-launch">点火启舱 ▸</span>
              </button>
              <button type="button" class="hm-capsule-pod" data-launch-capsule="jp">
                <span class="hm-cp-ring">JP</span>
                <div class="hm-cp-body">
                  <span class="hm-cp-title">日本 · 东京关东纯净专舱 (en-JP)</span>
                  <span class="hm-cp-desc">低延迟亚太纯净环境 · 独立隔离缓存目录</span>
                </div>
                <span class="hm-cp-launch">点火启舱 ▸</span>
              </button>
            </div>
            <div class="hm-dock-foot">
              <span class="hm-dock-note">专舱隔离于 data/hermes/capsules/ · 不影响主力浏览器</span>
              <button type="button" class="hm-micro-seal hm-dock-clean-btn" id="hm-btn-claude-clean" title="先预览核对并强制备份，安全清理 Claude Desktop 残留状态与封号痕迹">Claude 痕迹清理</button>
            </div>
          </div>
        </div>
      </section>

      <!-- PERSISTENT BOTTOM DISPATCH SHEET -->
      <footer class="hm-dispatch-sheet">
        <div class="hm-sheet-left">
          <div class="hm-sheet-title-row">
            <h2 class="hm-sheet-title" id="hm-sheet-title">美国 · 南加州驻地</h2>
            <span class="hm-sheet-eyebrow" id="hm-sheet-eyebrow">Los Angeles · 加载中…</span>
          </div>
          <div class="hm-sheet-meta" id="hm-sheet-meta"></div>
        </div>

        <div class="hm-sheet-div"></div>
        <div class="hm-dest-altar" id="hm-dest-altar"></div>
        <div class="hm-sheet-div"></div>

        <div class="hm-sheet-actions">
          <button type="button" class="hm-paper-seal" id="hm-btn-main-capsule">新建纯净专舱</button>
          <button type="button" class="hm-paper-seal" id="hm-btn-restore-home">一键回国还原</button>
          <button type="button" class="hm-wax-btn" id="hm-btn-teleport-main">
            <span class="hm-wax-medallion">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
                <circle cx="12" cy="12" r="8.5" />
                <path d="M15.8 8.2L13.3 13.3L8.2 15.8L10.7 10.7L15.8 8.2Z" />
              </svg>
            </span>
            <span class="hm-wax-label">一键移居当地</span>
          </button>
        </div>
      </footer>

      <!-- MODAL & TOAST -->
      <div class="hm-modal-backdrop" id="hm-modal" hidden>
        <div class="hm-modal-card">
          <div class="hm-mc-head">
            <span class="hm-mc-title" id="hm-modal-title">清单</span>
            <button type="button" class="hm-micro-seal" id="hm-modal-close">关闭 ✕</button>
          </div>
          <div class="hm-mc-body" id="hm-modal-body"></div>
        </div>
      </div>

      <!-- CLAUDE TRACE CLEANER MODAL -->
      <div class="hm-cleaner-backdrop" id="hm-cleaner-modal" hidden role="dialog" aria-modal="true" aria-label="Claude 残留状态与封号痕迹清理">
        <div class="hm-cleaner-card">
          <div class="hm-cl-head">
            <div class="hm-cl-head-left">
              <span class="hm-cl-title">Claude 痕迹清理</span>
              <span class="hm-cl-sub">默认只预览 · 强制先备份后清理 · 支持原路快照恢复</span>
            </div>
            <button type="button" class="hm-micro-seal" id="hm-cleaner-close">关闭 ✕</button>
          </div>
          <div class="hm-cl-body" id="hm-cleaner-body"></div>
          <div class="hm-cl-foot" id="hm-cleaner-foot"></div>
        </div>
      </div>

      <!-- HIGH-RISK ANTI-BAN CONFIRMATION GUARD -->
      <div class="hm-risk-backdrop" id="hm-risk-modal" hidden role="alertdialog" aria-modal="true">
        <div class="hm-risk-card">
          <div class="hm-risk-head">
            <div class="hm-risk-title-wrap">
              <span class="hm-risk-badge" id="hm-risk-badge">封号风控拦截</span>
              <span class="hm-risk-title" id="hm-risk-title">确认执行高风险变更？</span>
            </div>
            <button type="button" class="hm-micro-seal" id="hm-risk-x">取消 ✕</button>
          </div>
          <div class="hm-risk-live" id="hm-risk-live"></div>
          <div class="hm-risk-diff" id="hm-risk-diff"></div>
          <div class="hm-risk-desc" id="hm-risk-desc"></div>
          <div class="hm-risk-foot">
            <span class="hm-risk-hint">默认聚焦「取消」· 按 Esc 立即撤回</span>
            <div class="hm-risk-btns">
              <button type="button" class="hm-risk-cancel" id="hm-risk-cancel">取消 · 保持现状</button>
              <button type="button" class="hm-risk-confirm" id="hm-risk-confirm" disabled>请核对风控风险…</button>
            </div>
          </div>
        </div>
      </div>

      <div class="hm-toast" id="hm-toast" hidden></div>
    </div>
  `;

  const rootEl = container.querySelector(".hm-root");
  bindEvents(rootEl, signal);

  updateClockAndThemeIcon();
  clockTimer = setInterval(updateClockAndThemeIcon, 15000);
  connPollTimer = setInterval(() => {
    if (!document.hidden && ui.wing === "routing") refreshConnectionsSummary();
  }, 6000);

  themeObserver = new MutationObserver(() => renderAll());
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  try {
    const initialPayload = await apiGet("/api/hermes/state", signal);
    if (signal.aborted || mountContainer !== container) return;
    ui.payload = initialPayload;
    const mainReg = ui.payload?.state?.routes?.claude || "us";
    ui.inspectRegion = mainReg;
    ui.selectedVault = mainReg;
    renderAll();
  } catch (err) {
    if (signal.aborted || mountContainer !== container) return;
    showToast(`读取赫尔墨斯状态异常：${err.message}`);
  }

  if (signal.aborted || mountContainer !== container) return;
  connectSseStream();
}

function connectSseStream() {
  if (eventSource) {
    try { eventSource.close(); } catch {}
    eventSource = null;
  }
  eventSource = new EventSource("/api/hermes/stream");
  eventSource.addEventListener("state", (ev) => {
    try {
      ui.payload = JSON.parse(ev.data);
      renderAll();
    } catch {}
  });
  eventSource.addEventListener("traffic", (ev) => {
    try {
      ui.traffic = JSON.parse(ev.data);
      renderBottomSheet();
    } catch {}
  });
}

function bindEvents(rootEl, signal) {
  rootEl.addEventListener("click", async (ev) => {
    const t = ev.target;

    if (t.closest("#hm-btn-back")) {
      document.getElementById("btn-back-rotunda")?.click();
      return;
    }

    if (t.closest("#hm-btn-theme")) {
      ev.stopPropagation();
      toggleRealmThemeSafely();
      return;
    }

    if (t.closest("#hm-btn-reprobe")) {
      showToast("正在并发重测全部专线延迟…");
      await apiPost("/api/hermes/reprobe").catch(() => {});
      return;
    }

    const wingBtn = t.closest("[data-wing-btn]");
    if (wingBtn) {
      switchWing(wingBtn.getAttribute("data-wing-btn"));
      return;
    }

    if (t.closest("#hm-risk-cancel") || t.closest("#hm-risk-x") || t === rootEl.querySelector("#hm-risk-modal")) {
      closeHighRiskGuardModal(true);
      return;
    }

    if (t.closest("#hm-risk-confirm")) {
      const btn = rootEl.querySelector("#hm-risk-confirm");
      if (btn?.disabled) return;
      const fn = riskConfirmCallback;
      closeHighRiskGuardModal(false);
      if (typeof fn === "function") await fn();
      return;
    }

    const atlasCard = t.closest("[data-atlas-reg]");
    if (atlasCard) {
      const reg = atlasCard.getAttribute("data-atlas-reg");
      if (["us", "us2", "tw", "jp"].includes(reg)) {
        requestRouteSwitchWithConfirm({
          group: "ai",
          region: reg,
          afterSuccessToast: `已将主驻地航线切换至 ${REGION_LABELS[reg].zh}`,
        });
      } else if (reg === "hk") {
        switchWing("routing");
      }
      return;
    }

    const switchMain = t.closest("[data-switch-main]");
    if (switchMain) {
      const reg = switchMain.getAttribute("data-switch-main");
      requestRouteSwitchWithConfirm({
        group: "ai",
        region: reg,
        afterSuccessToast: `主航线已切换至 ${REGION_LABELS[reg].zh}（如需同步本机时区可点右侧「一键移居当地」）`,
      });
      return;
    }

    const setRouteBtn = t.closest("[data-set-route]");
    if (setRouteBtn) {
      const [grp, reg] = setRouteBtn.getAttribute("data-set-route").split(":");
      requestRouteSwitchWithConfirm({
        group: grp,
        region: reg,
        afterSuccessToast: `${grp.toUpperCase()} 舰队已改道至 ${REGION_LABELS[reg]?.zh || reg}`,
      });
      return;
    }

    const vowBtn = t.closest("[data-toggle-vow]");
    if (vowBtn && ui.payload) {
      const kind = vowBtn.getAttribute("data-toggle-vow");
      if (kind === "killSwitch") {
        const curOn = ui.payload.state.killSwitch !== false;
        if (curOn) {
          openHighRiskGuardModal({
            badge: "风控降级高危拦截",
            title: "确认关闭「锁舵单出口熔断」？",
            rows: [
              { k: "单出口熔断", v: "已开启（严格锁死单一静态住宅 IP） → 关闭（允许异常时回退备选池）" },
            ],
            riskNote: "封号风险提示：关闭单出口熔断后，一旦当前静态住宅家宽发生瞬时抖动，流量可能自动滑落至机房或跨区中转池，导致会话中途「原生家宽突变为机房 IP」而触发封号！强烈建议保持开启。",
            confirmLabel: "确认关闭单出口熔断",
            onConfirm: async () => {
              const next = await apiPost("/api/hermes/update", { killSwitch: false }).catch((e) => { showToast(e.message, 4400); return null; });
              if (next) { ui.payload = next; renderAll(); }
            },
          });
        } else {
          const next = await apiPost("/api/hermes/update", { killSwitch: true }).catch((e) => { showToast(e.message, 4400); return null; });
          if (next) { ui.payload = next; renderAll(); showToast("已重新开启锁舵单出口熔断保护"); }
        }
        return;
      }
      if (kind === "sysProxy") {
        const sysOn = Boolean(ui.payload.engine?.sysProxyActive);
        const conflictPort = ui.payload.engine?.conflictPort;
        openHighRiskGuardModal({
          badge: "全局网路接管确认",
          title: sysOn ? "确认关闭「系统全局领航 (:17897)」？" : "确认开启「系统全局领航 (:17897)」？",
          rows: [
            {
              k: "macOS 系统代理",
              v: sysOn
                ? "HERMES :17897 全局接管中 → 关闭全局代理（恢复系统原网络状态）"
                : `${conflictPort ? `当前外部代理 :${conflictPort} 接管中` : "当前未开启系统代理"} → 改由 HERMES :17897 全局接管`,
            },
          ],
          riskNote: "风控提示：切换 macOS 系统级全局代理会立即改变本机主浏览器与所有跟随系统代理应用的出口 IP；若浏览器正在访问海外风控敏感站点，中途切出口可能触发重新验证或异地风控。",
          confirmLabel: sysOn ? "确认关闭系统全局接管" : "确认开启 :17897 全局接管",
          onConfirm: async () => {
            const next = await apiPost("/api/hermes/update", { connected: !sysOn }).catch((e) => { showToast(e.message, 4400); return null; });
            if (next) { ui.payload = next; renderAll(); }
          },
        });
        return;
      }
      if (kind === "videoOffload") {
        const next = await apiPost("/api/hermes/update", { videoOffload: !ui.payload.state.videoOffload }).catch((e) => { showToast(e.message, 4400); return null; });
        if (next) { ui.payload = next; renderAll(); }
      }
      return;
    }

    if (t.closest("#hm-btn-unify-main") && ui.payload) {
      const mainReg = ui.payload.state.routes?.claude || "us";
      requestRouteSwitchWithConfirm({
        group: "ai",
        region: mainReg,
        afterSuccessToast: `全舰队已收归 ${REGION_LABELS[mainReg].zh}主权港`,
      });
      return;
    }

    const catBtn = t.closest("[data-open-catalog]");
    if (catBtn) {
      openCatalogModal(catBtn.getAttribute("data-open-catalog"));
      return;
    }

    if (t.closest("#hm-btn-custom-rules")) {
      openCustomRulesModal();
      return;
    }

    if (t.closest("#hm-modal-close") || t === rootEl.querySelector("#hm-modal")) {
      const m = rootEl.querySelector("#hm-modal");
      if (m) m.hidden = true;
      return;
    }

    if (t.closest("#hm-btn-arch-clean") || t.closest("#hm-btn-claude-clean")) {
      openCleanerModal();
      return;
    }

    if (t.closest("#hm-cleaner-close") || t === rootEl.querySelector("#hm-cleaner-modal")) {
      closeCleanerModal();
      return;
    }

    const clModeBtn = t.closest("[data-cl-mode]");
    if (clModeBtn) {
      const nextMode = clModeBtn.getAttribute("data-cl-mode") === "deep" ? "deep" : "standard";
      if (ui.cleaner.mode !== nextMode) {
        ui.cleaner.mode = nextMode;
        if (nextMode !== "deep") ui.cleaner.includeKeychain = false;
        loadCleanerPreview({ keepResult: false });
      }
      return;
    }

    if (t.closest("#hm-cl-btn-rescan")) {
      loadCleanerPreview({ keepResult: false });
      return;
    }

    if (t.closest("#hm-cl-btn-execute")) {
      runCleanerExecute();
      return;
    }

    if (t.closest("#hm-cl-btn-restore")) {
      runCleanerRestore();
      return;
    }

    const delRuleBtn = t.closest("[data-del-rule]");
    if (delRuleBtn) {
      const id = delRuleBtn.getAttribute("data-del-rule");
      const next = await apiPost("/api/hermes/update", { removeCustomRuleId: id }).catch(() => null);
      if (next) {
        ui.payload = next;
        openCustomRulesModal();
        renderAll();
      }
      return;
    }

    const probeTab = t.closest("[data-inspect-probe]");
    if (probeTab) {
      const reg = probeTab.getAttribute("data-inspect-probe");
      ui.inspectRegion = reg;
      renderOracleWing();
      if (!ui.payload?.engine?.oracleReports?.[reg]) {
        triggerOracleVerify(reg, false);
      }
      return;
    }

    if (t.closest("#hm-btn-run-oracle")) {
      triggerOracleVerify(ui.inspectRegion || "us", false);
      return;
    }

    const extBtn = t.closest("[data-ext-check]");
    if (extBtn) {
      const target = extBtn.getAttribute("data-ext-check");
      const labelMap = { coffee: "ip.net.coffee", ippure: "IPPure", ping0: "Ping0" };
      try {
        await apiPost("/api/hermes/open-ext-check", {
          target,
          region: ui.inspectRegion,
          inCapsule: true,
        });
        showToast(`已在纯净专舱中打开 ${labelMap[target] || target} 独立核验页`);
      } catch (e) {
        showToast(e.message);
      }
      return;
    }

    const teleRegBtn = t.closest("[data-teleport-region]");
    if (teleRegBtn) {
      requestTeleportWithConfirm(teleRegBtn.getAttribute("data-teleport-region"));
      return;
    }

    if (t.closest("#hm-btn-teleport-main")) {
      const mainReg = ui.payload?.state?.routes?.claude || "us";
      requestTeleportWithConfirm(mainReg);
      return;
    }

    if (t.closest("#hm-btn-restore-home")) {
      requestRestoreHomeWithConfirm();
      return;
    }

    if (t.closest("#hm-btn-factory-reset") || t.closest("#hm-btn-arch-reset")) {
      requestFactoryResetWithConfirm();
      return;
    }

    if (t.closest("#hm-btn-main-capsule")) {
      const mainReg = ui.payload?.state?.routes?.claude || "us";
      try {
        await apiPost("/api/hermes/open-capsule", { region: mainReg });
        showToast(`已启动 ${REGION_LABELS[mainReg]?.zh || ""} 零污染纯净 Chrome 专舱`);
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const capPod = t.closest("[data-launch-capsule]");
    if (capPod) {
      const reg = capPod.getAttribute("data-launch-capsule");
      try {
        await apiPost("/api/hermes/open-capsule", { region: reg });
        showToast(`已点火启动 ${REGION_LABELS[reg]?.zh || ""} 纯净 Chrome 专舱`);
      } catch (err) {
        showToast(err.message);
      }
      return;
    }

    const selVaultBtn = t.closest("[data-select-vault]");
    if (selVaultBtn) {
      ui.selectedVault = selVaultBtn.getAttribute("data-select-vault");
      renderVaultWing();
      return;
    }

    if (t.closest("#hm-btn-restore-preset")) {
      const vid = ui.selectedVault;
      const selSlot = ui.payload?.state?.slots?.[vid];
      if (!Boolean(selSlot?.hasBuiltinPreset ?? (vid === "us" || vid === "tw"))) {
        showToast(`${REGION_LABELS[vid]?.zh || vid}为自备节点槽位，无内置家宽预设可恢复`);
        return;
      }
      const routes = ui.payload?.state?.routes || {};
      const mainReg = routes.claude || "us";
      const activeFleets = ["claude", "gemini", "openai"].filter((k) => (routes[k] || mainReg) === vid);
      const doRestore = async () => {
        try {
          const next = await apiPost("/api/hermes/update", {
            saveSlot: { id: vid, restoreBuiltinPreset: true },
          });
          ui.payload = next;
          renderVaultWing();
          showToast(`已恢复 ${REGION_LABELS[vid].zh} 内置原生家宽配置`);
        } catch (err) {
          showToast(err.message);
        }
      };
      if (activeFleets.length > 0) {
        openHighRiskGuardModal({
          badge: "在用金库热切确认",
          title: `确认重置正在承载流量的「${REGION_LABELS[vid].zh}金库」？`,
          rows: [
            { k: "受影响舰队", v: `${activeFleets.map((s) => s.toUpperCase()).join(" / ")} 当前正停靠此金库` },
          ],
          riskNote: "风控提示：该金库正在承载主力 AI 流量，恢复/更换节点会导致出口 IP 热切换；若当前自定义了专属独享家宽，重置后将切回内置预设节点。",
          confirmLabel: "确认恢复内置家宽",
          onConfirm: doRestore,
        });
      } else {
        await doRestore();
      }
      return;
    }

    if (t.closest("#hm-btn-probe-purity")) {
      showToast(`正在同步 ${REGION_LABELS[ui.selectedVault].zh} 实时流量配额与双源纯净度…`);
      try {
        const res = await apiPost("/api/hermes/deep-verify", { slot: ui.selectedVault, purityOnly: true });
        if (res?.payload) ui.payload = res.payload;
        renderVaultWing();
        renderBottomSheet();
        showToast("实时流量配额与双源家宽纯净度已更新");
      } catch (err) {
        showToast(err.message);
      }
      return;
    }
  }, { signal });

  rootEl.addEventListener("submit", async (ev) => {
    if (ev.target.id === "hm-scribe-form") {
      ev.preventDefault();
      const inp = rootEl.querySelector("#hm-scribe-input");
      const raw = (inp?.value || "").trim();
      if (!raw) {
        showToast("请先粘贴节点链接、订阅 URL 或 ip:port:user:pass");
        return;
      }
      const vid = ui.selectedVault;
      const routes = ui.payload?.state?.routes || {};
      const mainReg = routes.claude || "us";
      const activeFleets = ["claude", "gemini", "openai"].filter((k) => (routes[k] || mainReg) === vid);
      const doSave = async () => {
        showToast(`正在解析并热重载 ${REGION_LABELS[vid].zh} 金库…`);
        try {
          const next = await apiPost("/api/hermes/update", {
            saveSlot: { id: vid, rawPaste: raw },
          });
          ui.payload = next;
          if (inp) inp.value = "";
          renderVaultWing();
          showToast(`${REGION_LABELS[vid].zh} 金库已装载并完成内核热切`);
        } catch (err) {
          showToast(`装载失败：${err.message}`);
        }
      };
      if (activeFleets.length > 0) {
        openHighRiskGuardModal({
          badge: "在用金库换码拦截",
          title: `确认覆写正在承载流量的「${REGION_LABELS[vid].zh}金库」出口？`,
          rows: [
            { k: "受影响舰队", v: `${activeFleets.map((s) => s.toUpperCase()).join(" / ")} 出口 IP 将立即随之热切` },
          ],
          riskNote: "封号风险提示：该金库当前正承载主力 AI 舰队，装载新节点会立即改变在线会话的出口 IP。请确认新节点为高纯净原生家宽，且当前无活跃对话。",
          confirmLabel: "确认装载并热切出口",
          onConfirm: doSave,
        });
      } else {
        await doSave();
      }
    } else if (ev.target.id === "hm-custom-rule-form") {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const pattern = String(fd.get("pattern") || "").trim();
      if (!pattern) return;
      try {
        const next = await apiPost("/api/hermes/update", {
          addCustomRule: {
            type: String(fd.get("type") || "DOMAIN-SUFFIX"),
            pattern,
            target: String(fd.get("target") || "claude"),
          },
        });
        ui.payload = next;
        openCustomRulesModal();
        renderAll();
        showToast(`已添入规则 ${pattern} 并完成内核热重载`);
      } catch (err) {
        showToast(err.message);
      }
    }
  }, { signal });
  rootEl.addEventListener("change", (ev) => {
    const id = ev.target?.id;
    if (id === "hm-cl-opt-autoquit") {
      ui.cleaner.autoQuitClaude = Boolean(ev.target.checked);
      renderCleanerModal();
    } else if (id === "hm-cl-opt-keychain") {
      ui.cleaner.includeKeychain = Boolean(ev.target.checked);
      ui.cleaner.confirmKeychain = false;
      loadCleanerPreview({ keepResult: false });
    } else if (id === "hm-cl-opt-kc-confirm") {
      ui.cleaner.confirmKeychain = Boolean(ev.target.checked);
      renderCleanerModal();
    }
  }, { signal });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      const rm = rootEl.querySelector("#hm-risk-modal");
      if (rm && !rm.hidden) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closeHighRiskGuardModal(true);
        return;
      }
      const cm = rootEl.querySelector("#hm-cleaner-modal");
      if (cm && !cm.hidden) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closeCleanerModal();
        return;
      }
      const m = rootEl.querySelector("#hm-modal");
      if (m && !m.hidden) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        m.hidden = true;
      }
    }
  }, { signal, capture: true });
}

export function unmountSanctum() {
  clearTimeout(riskCooldownTimer);
  riskCooldownTimer = null;
  riskConfirmCallback = null;
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
  if (eventSource) {
    try { eventSource.close(); } catch {}
    eventSource = null;
  }
  if (clockTimer) {
    clearInterval(clockTimer);
    clockTimer = null;
  }
  if (connPollTimer) {
    clearInterval(connPollTimer);
    connPollTimer = null;
  }
  if (themeObserver) {
    themeObserver.disconnect();
    themeObserver = null;
  }
  clearTimeout(toastTimer);
  toastTimer = null;
  hostCtx = null;
  ui.verifyingOracle = false;
  ui.busyTeleport = false;
  ui.cleaner.open = false;
  ui.cleaner.confirmingRestore = false;

  const stageEl = document.getElementById("sanctum-stage");
  if (stageEl) stageEl.classList.remove("sanctum-stage--hermes");
  if (mountContainer) mountContainer.innerHTML = "";
  mountContainer = null;
}
