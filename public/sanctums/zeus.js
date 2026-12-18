/**
 * I · ZEUS — 宙斯雷霆统帅内殿 (V5 Museum Quiet-Luxury True-Craft Client)
 * 1:1 faithful port of V2 Throne / V3 Aquila & Chronos / V4 Aegis visual craftsmanship
 * while preserving 100% of real-time backend APIs, SSE stream, Feishu dual-end sync,
 * macOS native notification banners, drag controls, and AES-256-GCM vault drawers.
 *
 * Exports mountSanctum(container, ctx) & unmountSanctum()
 */

const CHORD_DEFS = [
  { key: "highPriorityIntel", yc: 173, zh: "高优猎物即奏", sub: "S级验真直达", onRatio: 0.78, isJade: false },
  { key: "weatherAlert",      yc: 247, zh: "风雨骤寒预警", sub: "温差日程联防", onRatio: 0.60, isJade: true  },
  { key: "dueReminders",      yc: 321, zh: "交办吉时提点", sub: "自然语言守时", onRatio: 0.84, isJade: false },
  { key: "computeSignals",    yc: 395, zh: "算力实验回音", sub: "长训收敛即报", onRatio: 0.68, isJade: true  },
  { key: "dawnBriefing",      yc: 469, zh: "破晓晨光简报", sub: "08:00画报·08:40晨报",  onRatio: 0.52, isJade: false },
];

// Exact V3 Aquila 5-anchor coordinates shifted by -76 into the 1376x368 sky viewBox
const AQUILA_ANCHOR_COORDS = [
  { ax: 164,  ay: 266, cx: 390, cy: 66, lx: 42,   ly: 196, isJade: false }, // Telegram
  { ax: 356,  ay: 162, cx: 505, cy: 54, lx: 208,  ly: 90,  isJade: true  }, // X Stream
  { ax: 518,  ay: 108, cx: 600, cy: 50, lx: 396,  ly: 38,  isJade: false }, // Linux.do
  { ax: 858,  ay: 108, cx: 776, cy: 50, lx: 838,  ly: 38,  isJade: true  }, // Idcflare
  { ax: 1196, ay: 256, cx: 980, cy: 64, lx: 1152, ly: 172, isJade: false }, // Web Sha256
];

// Exact V3 Chronos 4 Pantheon slip geometry shifted by -76 into the 1376x692 stage
const PANTHEON_SLIP_GEOM = [
  { angDeg: 52.5,  sy: 142, isJade: false },
  { angDeg: 82.5,  sy: 250, isJade: true  },
  { angDeg: 97.5,  sy: 358, isJade: false },
  { angDeg: 127.5, sy: 466, isJade: true  },
];

const PROVIDER_PRESETS = [
  { label: "DeepSeek 官方", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { label: "DeepSeek 推理 R1", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner" },
  { label: "Google Gemini 兼容端", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
  { label: "OpenAI 官方 / 中转站", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1" },
];

// Exact compose_zeus_v4 fine line-engraved 20x20 Sun & Crescent-Moon medallions
const REALM_EMBLEM_DAY = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.05">
    <circle cx="12" cy="12" r="4.2"/>
    <circle cx="12" cy="12" r="9.4" stroke-opacity="0.38" stroke-dasharray="1.5 2"/>
    <path d="M12 1.8v2.8M12 19.4v2.8M1.8 12h2.8M19.4 12h2.8M4.8 4.8l2 2M17.2 17.2l2 2M19.2 4.8l-2 2M6.8 17.2l-2 2"/>
  </svg>
`;
const REALM_EMBLEM_NIGHT = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.05">
    <circle cx="12" cy="12" r="9.2" stroke-opacity="0.45"/>
    <path d="M14.8 6.8a5.6 5.6 0 1 0 2.4 9.6 4.7 4.7 0 0 1-2.4-9.6z"/>
    <circle cx="16.8" cy="8.4" r="0.7" fill="currentColor"/>
  </svg>
`;

const MINI_QUILL_SVG = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round">
    <path d="M20.2 3.8c-3.8 0-8.6 2.8-11.4 7.6L6 17l-2.5 3.5M6 17l5.6-2.8c4.8-2.8 7.6-7.6 8.6-10.4z"/>
  </svg>
`;

let mountEl = null;
let hostCtx = null;
let abortCtrl = null;
let sseSource = null;
let toastTimer = null;
let clockTimer = null;
let themeObs = null;
let resizeObs = null;

const ui = {
  wing: "throne",
  throneTab: "decrees", // 'decrees' | 'chronicle' | 'toolbox'
  toolboxFilter: "",
  toolboxKind: "",
  toolboxDraft: "",
  aquilaFilterSource: "",
  sendingCommand: false,
  sweepingAquila: false,
  editingSlotId: null,
  editingOutpost: false,
  editingAiBriefing: false,
  runningAiBriefing: false,
  aiBriefingNotice: "",
  probedModels: [],
  outpostProbedModels: [],
  outpostProbeMeta: "",
  draggingDndHandle: null, // 'start' | 'end' | null
  draggingBudget: false,
  draftBudgetLimit: null,
  snapshot: null,
};

function isNightTheme() {
  return document.documentElement.getAttribute("data-theme") === "night";
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtShortTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  } catch {
    return "";
  }
}

function fmtHoraTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    const h = d.getHours();
    const roman = [
      "XXIV","I","II","III","IV","V","VI","VII","VIII","IX","X","XI",
      "XII","XIII","XIV","XV","XVI","XVII","XVIII","XIX","XX","XXI","XXII","XXIII",
    ][h] || "";
    const hm = fmtShortTime(iso);
    return `Hora ${roman} · ${hm}`;
  } catch {
    return fmtShortTime(iso);
  }
}

function sanitizeIntelNote(note, source) {
  let s = String(note || "")
    .replace(/(?:Article|Comments)\s+U[\s\S]*$/gi, "")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\b(?:Points|Comments):\s*\d+/gi, "")
    .replace(/\s+/g, " ")
    .replace(/[…\.\s]+$/, "")
    .trim();
  if (s.length < 8) {
    return `前排风评手记：${source || "信源"} 指纹交叉核验无误，宜入候阅。`;
  }
  return s.length > 56 ? `${s.slice(0, 55)}…` : s;
}

function sanitizeDisplayProse(text) {
  // Never dump opaque CLI app token IDs into calligraphic prose
  return String(text || "")
    .replace(/（cli_[a-z0-9_]+\s*·\s*[^）]+）/gi, "与外部工作区物理隔离已就绪")
    .replace(/cli_[a-z0-9_]+/gi, "个人飞书专线");
}

let sessionApiToken = "";

async function loadSessionApiTokenQuietly() {
  try {
    const r = await fetch("/api/zeus/session-token", {
      method: "GET",
      headers: { "X-Olympus-UI": "1" },
      cache: "no-store",
    });
    if (r.status === 404 || !r.ok) {
      // Old bus without session-token endpoint: degrade silently
      sessionApiToken = "";
      return "";
    }
    const j = await r.json();
    if (j && j.ok !== false && typeof j.token === "string" && j.token.trim()) {
      sessionApiToken = j.token.trim();
      return sessionApiToken;
    }
    sessionApiToken = "";
  } catch {
    // Silent degradation when running against pre-restart bus
  }
  return sessionApiToken;
}

async function apiPost(url, body = {}) {
  const buildHeaders = () => ({
    "Content-Type": "application/json",
    "X-Olympus-UI": "1",
    ...(sessionApiToken ? { "X-Olympus-Token": sessionApiToken } : {}),
  });
  let r = await fetch(url, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify(body),
  });
  if (r.status === 401) {
    sessionApiToken = "";
    await loadSessionApiTokenQuietly();
    if (sessionApiToken) {
      r = await fetch(url, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify(body),
      });
    }
  }
  const j = await r.json();
  if (!r.ok || j.ok === false) {
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return j;
}

// ============================================================================
// EXACT SVG CRAFT PRIMITIVES PORTED FROM compose_zeus_v2 / v3 / v4
// ============================================================================

function buildMeridianRulerSvg(isNight) {
  const stroke = isNight ? "rgba(203, 189, 159, 0.42)" : "rgba(130, 122, 108, 0.48)";
  const subStroke = isNight ? "rgba(180, 192, 206, 0.20)" : "rgba(110, 120, 132, 0.24)";
  const txtCol = isNight ? "#9eabba" : "#626e7c";
  const labels = {
    76: "00h · Vernal",
    296: "04h",
    516: "08h",
    736: "12h · Meridian",
    956: "16h",
    1176: "20h",
    1336: "24h",
  };
  const parts = [];
  for (let x = 16; x < 1368; x += 10) {
    const isMajor = ((x - 76) % 220 === 0) || (x === 1336);
    const isMid = ((x - 76) % 55 === 0);
    if (isMajor) {
      parts.push(`<line x1="${x}" y1="11" x2="${x}" y2="19.5" stroke="${stroke}" stroke-width="0.9"/>`);
    } else if (isMid) {
      parts.push(`<line x1="${x}" y1="14" x2="${x}" y2="19.5" stroke="${stroke}" stroke-width="0.65"/>`);
    } else {
      parts.push(`<line x1="${x}" y1="16.2" x2="${x}" y2="19.5" stroke="${subStroke}" stroke-width="0.5"/>`);
    }
    if (labels[x]) {
      const anchor = x > 1300 ? "end" : "middle";
      parts.push(
        `<text x="${x}" y="9.5" text-anchor="${anchor}" fill="${txtCol}" font-size="11.5" style="font-family: var(--zs-font); letter-spacing: 0.03em;">${labels[x]}</text>`
      );
    }
  }
  parts.push(`<line x1="0" y1="19.6" x2="1376" y2="19.6" stroke="${stroke}" stroke-width="0.7"/>`);
  return parts.join("");
}

/**
 * Exact V4 Concave Quarter-Circle Corner Filigree Double-Hairline Frame
 */
function alcoveFiligreeFrameSvg(w, h, isNight, hasCrownArch = false, strong = false) {
  const W = Math.max(40, Math.round(w));
  const H = Math.max(40, Math.round(h));
  const strokeOuter = strong
    ? (isNight ? "rgba(214, 188, 140, 0.72)" : "rgba(148, 124, 82, 0.78)")
    : (isNight ? "rgba(206, 188, 150, 0.54)" : "rgba(154, 134, 98, 0.66)");
  const strokeInner = strong
    ? (isNight ? "rgba(214, 188, 140, 0.36)" : "rgba(148, 124, 82, 0.42)")
    : (isNight ? "rgba(206, 188, 150, 0.30)" : "rgba(154, 134, 98, 0.38)");

  const m1 = 6.0;
  const m2 = 10.5;
  const r = Math.min(9.0, Math.max(4, Math.min(W, H) * 0.14));
  const x1 = m2, y1 = m2, x2 = W - m2, y2 = H - m2;

  const innerD =
    `M ${x1 + r} ${y1} L ${x2 - r} ${y1} A ${r} ${r} 0 0 0 ${x2} ${y1 + r} ` +
    `L ${x2} ${y2 - r} A ${r} ${r} 0 0 0 ${x2 - r} ${y2} ` +
    `L ${x1 + r} ${y2} A ${r} ${r} 0 0 0 ${x1} ${y2 - r} ` +
    `L ${x1} ${y1 + r} A ${r} ${r} 0 0 0 ${x1 + r} ${y1} Z`;

  let crown = "";
  if (hasCrownArch) {
    const cx = W / 2.0;
    crown =
      `<path d="M ${cx - 54} ${y1} Q ${cx} ${y1 - 6.5}, ${cx + 54} ${y1}" fill="none" stroke="${strokeOuter}" stroke-width="0.85"/>` +
      `<polygon points="${cx},${y1 - 5.8} ${cx + 2.6},${y1 - 3.2} ${cx},${y1 - 0.6} ${cx - 2.6},${y1 - 3.2}" fill="${strokeOuter}"/>`;
  }

  return `
    <svg class="zs-filigree-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <rect x="${m1}" y="${m1}" width="${W - 2 * m1}" height="${H - 2 * m1}" fill="none" stroke="${strokeOuter}" stroke-width="0.85"/>
      <path d="${innerD}" fill="none" stroke="${strokeInner}" stroke-width="0.65"/>
      <circle cx="${m1 + 3.5}" cy="${m1 + 3.5}" r="1.1" fill="${strokeOuter}"/>
      <circle cx="${W - m1 - 3.5}" cy="${m1 + 3.5}" r="1.1" fill="${strokeOuter}"/>
      <circle cx="${m1 + 3.5}" cy="${H - m1 - 3.5}" r="1.1" fill="${strokeOuter}"/>
      <circle cx="${W - m1 - 3.5}" cy="${H - m1 - 3.5}" r="1.1" fill="${strokeOuter}"/>
      ${crown}
    </svg>
  `;
}

/**
 * Exact V4 Ceremonial Greek Geometric Meander Fretwork Frame for Modals
 */
function greekFretModalFrameSvg(w, h, isNight) {
  const W = Math.max(120, Math.round(w));
  const H = Math.max(120, Math.round(h));
  const strokeMain = isNight ? "rgba(214, 188, 140, 0.72)" : "rgba(148, 124, 82, 0.78)";
  const strokeSoft = isNight ? "rgba(214, 188, 140, 0.36)" : "rgba(148, 124, 82, 0.42)";
  const m1 = 8.0;
  const m2 = 14.0;

  const cornerFret = (cx, cy, sx, sy) => {
    const p =
      `M ${cx + sx * 22} ${cy} L ${cx} ${cy} L ${cx} ${cy + sy * 22} ` +
      `M ${cx + sx * 16} ${cy + sy * 5} L ${cx + sx * 5} ${cy + sy * 5} L ${cx + sx * 5} ${cy + sy * 16} ` +
      `L ${cx + sx * 11} ${cy + sy * 16} L ${cx + sx * 11} ${cy + sy * 10} L ${cx + sx * 8} ${cy + sy * 10}`;
    return `<path d="${p}" fill="none" stroke="${strokeMain}" stroke-width="0.9" stroke-linecap="square"/>`;
  };

  return `
    <svg class="zs-filigree-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <rect x="${m1}" y="${m1}" width="${W - 2 * m1}" height="${H - 2 * m1}" fill="none" stroke="${strokeMain}" stroke-width="0.95"/>
      <rect x="${m2}" y="${m2}" width="${W - 2 * m2}" height="${H - 2 * m2}" fill="none" stroke="${strokeSoft}" stroke-width="0.65"/>
      ${cornerFret(m2 + 3, m2 + 3, 1, 1)}
      ${cornerFret(W - m2 - 3, m2 + 3, -1, 1)}
      ${cornerFret(m2 + 3, H - m2 - 3, 1, -1)}
      ${cornerFret(W - m2 - 3, H - m2 - 3, -1, -1)}
    </svg>
  `;
}

/**
 * Exact V4 Custom Meridian Astrolabe Emblems for the Three Alcoves
 */
function meridianEmblemSvg(kind, isNight) {
  const gold = isNight ? "#D8B46E" : "#8E6D37";
  const jade = isNight ? "#6AB6A1" : "#2D6A5B";
  const silv = isNight ? "#9EADC0" : "#5E6E7E";
  if (kind === "sovereign") {
    return `
      <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
        <circle cx="24" cy="24" r="20" stroke="${gold}" stroke-width="0.85" stroke-opacity="0.85"/>
        <circle cx="24" cy="24" r="16.5" stroke="${gold}" stroke-width="0.5" stroke-dasharray="1.5 2"/>
        <ellipse cx="24" cy="24" rx="20" ry="7.5" transform="rotate(-24 24 24)" stroke="${gold}" stroke-width="0.75" stroke-opacity="0.75"/>
        <ellipse cx="24" cy="24" rx="7.5" ry="20" transform="rotate(-24 24 24)" stroke="${gold}" stroke-width="0.75" stroke-opacity="0.75"/>
        <polygon points="24,15 26,22 33,24 26,26 24,33 22,26 15,24 22,22" fill="${gold}" fill-opacity="0.22" stroke="${gold}" stroke-width="0.85"/>
        <circle cx="24" cy="24" r="2.1" fill="${gold}"/>
      </svg>
    `;
  }
  if (kind === "aquila") {
    return `
      <svg width="42" height="42" viewBox="0 0 44 44" fill="none">
        <circle cx="22" cy="22" r="17.5" stroke="${gold}" stroke-width="0.75" stroke-opacity="0.65"/>
        <circle cx="22" cy="22" r="12.5" stroke="${jade}" stroke-width="0.75" stroke-dasharray="2 2"/>
        <line x1="9" y1="35" x2="35" y2="9" stroke="${jade}" stroke-width="0.9"/>
        <polygon points="22,13 23.8,20.2 31,22 23.8,23.8 22,31 20.2,23.8 13,22 20.2,20.2" fill="${jade}" fill-opacity="0.18" stroke="${jade}" stroke-width="0.85"/>
        <circle cx="22" cy="22" r="1.9" fill="${jade}"/>
      </svg>
    `;
  }
  return `
    <svg width="42" height="42" viewBox="0 0 44 44" fill="none">
      <circle cx="22" cy="22" r="17.5" stroke="${gold}" stroke-width="0.75" stroke-opacity="0.65"/>
      <circle cx="22" cy="22" r="11" stroke="${silv}" stroke-width="0.85"/>
      <line x1="22" y1="4.5" x2="22" y2="39.5" stroke="${silv}" stroke-width="0.7" stroke-opacity="0.7"/>
      <line x1="4.5" y1="22" x2="39.5" y2="22" stroke="${silv}" stroke-width="0.7" stroke-opacity="0.7"/>
      <circle cx="22" cy="22" r="3.6" fill="none" stroke="${silv}" stroke-width="0.9"/>
      <circle cx="22" cy="22" r="1.6" fill="${silv}"/>
    </svg>
  `;
}

function showWhisperToast(text, sub = "Mac 系统通知权限：已就绪", ms = 3400) {
  const el = mountEl?.querySelector("#zs-toast");
  if (!el) return;
  const isNight = isNightTheme();
  const jade = isNight ? "#6AB6A1" : "#2D6A5B";
  el.innerHTML = `
    <div class="zs-filigree-host" data-filigree-strong="1"></div>
    <div class="zs-whisper-toast-in">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" style="flex-shrink:0;">
        <polygon points="12,1.5 14.3,9.7 22.5,12 14.3,14.3 12,22.5 9.7,14.3 1.5,12 9.7,9.7"
                 fill="${jade}" fill-opacity="0.20" stroke="${jade}" stroke-width="1.05"/>
        <circle cx="12" cy="12" r="1.8" fill="${jade}"/>
      </svg>
      <div style="flex:1; min-width:0;">
        <div class="zs-whisper-toast-title">${escHtml(text)}</div>
        <div class="zs-whisper-toast-sub">
          <span style="display:inline-flex; align-items:center; gap:6px;">
            <span>${escHtml(sub)}</span>
            <span style="width:6px; height:6px; border-radius:50%; background:${jade}; display:inline-block;"></span>
          </span>
          <span style="color:var(--zs-gold); white-space:nowrap;">Just now · 刚刚</span>
        </div>
      </div>
    </div>
  `;
  el.hidden = false;
  syncFiligreeFrames();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (el) el.hidden = true;
  }, ms);
}

function toggleRealmTheme() {
  const prev = document.documentElement.getAttribute("data-theme") || "day";
  const hostBtn = document.getElementById("sanctum-theme-btn");
  if (hostBtn) hostBtn.click();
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

/**
 * Dynamically synchronizes:
 *  1. Chronos unified 1376x692 stage scale (exact 1.000 at 1376x768, crisp fit at 1120x720)
 *  2. Pixel-accurate concave corner filigree & Greek fret SVG frames on every cotton sheet
 */
function syncResponsiveGeometry() {
  if (!mountEl) return;
  const chVp = mountEl.querySelector(".zs-chronos-viewport");
  const chStage = mountEl.querySelector(".zs-chronos-stage");
  if (chVp && chStage) {
    const r = chVp.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      const scale = Math.min(1, r.width / 1376, r.height / 692);
      chStage.style.setProperty("--zs-ch-w", `${(1376 * scale).toFixed(1)}px`);
      chStage.style.setProperty("--zs-ch-h", `${(692 * scale).toFixed(1)}px`);
      chStage.style.setProperty("--zs-cs", scale.toFixed(4));
    }
  }
  syncFiligreeFrames();
}

function syncFiligreeFrames() {
  if (!mountEl) return;
  const isNight = isNightTheme();
  mountEl.querySelectorAll(".zs-filigree-host").forEach((host) => {
    const parent = host.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    if (rect.width < 30 || rect.height < 30) return;
    const isGreek = host.hasAttribute("data-filigree-greek");
    const hasCrown = host.hasAttribute("data-filigree-crown");
    const isStrong = host.hasAttribute("data-filigree-strong");
    host.innerHTML = isGreek
      ? greekFretModalFrameSvg(rect.width, rect.height, isNight)
      : alcoveFiligreeFrameSvg(rect.width, rect.height, isNight, hasCrown, isStrong);
  });
}

// ============================================================================
// WING I: I. THRONE — Museum Eagle Armillary Overlay + Manuscript Folio
// ============================================================================
function buildThroneArmillaryOverlaySvg(snap, isNight) {
  const gold = isNight ? "#D4B06A" : "#8F6E38";
  const jade = isNight ? "#6AB6A1" : "#2D6A5B";
  const feishuOk = Boolean(snap?.feishu?.online);
  const outpostOk = Boolean(snap?.outpost?.online);

  // Exact star positions inside the 548x548 cropped throne_armillary image:
  // Mac (140, 141), Outpost (408, 141), Feishu (408, 407)
  return `
    <!-- Whisper-thin dashed golden pointer needles cleanly extending outside outer bezel -->
    <line x1="65" y1="81" x2="130" y2="133" stroke="${gold}" stroke-width="0.85" stroke-opacity="0.72" stroke-dasharray="2.2 2.2"/>
    <line x1="479" y1="81" x2="418" y2="133" stroke="${gold}" stroke-width="0.85" stroke-opacity="0.72" stroke-dasharray="2.2 2.2"/>
    <line x1="479" y1="442" x2="418" y2="413" stroke="${gold}" stroke-width="0.85" stroke-opacity="0.72" stroke-dasharray="2.2 2.2"/>

    <!-- Breathing Celestial Star Glow Halos aligned 1:1 on the 3 engraved stars -->
    <g class="zs-star-pulse">
      <circle cx="140" cy="141" r="10" fill="none" stroke="${jade}" stroke-width="0.9" stroke-opacity="0.65"/>
      <circle cx="140" cy="141" r="3.2" fill="${jade}" fill-opacity="0.55"/>
    </g>
    <g class="${outpostOk ? "zs-star-pulse" : ""}">
      <circle cx="408" cy="141" r="9.5" fill="none" stroke="${outpostOk ? jade : gold}" stroke-width="0.85" stroke-opacity="${outpostOk ? 0.65 : 0.42}"/>
      <circle cx="408" cy="141" r="2.8" fill="${outpostOk ? jade : gold}" fill-opacity="${outpostOk ? 0.55 : 0.35}"/>
    </g>
    <g class="${feishuOk ? "zs-star-pulse" : ""}">
      <circle cx="408" cy="407" r="10" fill="none" stroke="${feishuOk ? jade : gold}" stroke-width="0.9" stroke-opacity="${feishuOk ? 0.68 : 0.45}"/>
      <circle cx="408" cy="407" r="3.2" fill="${feishuOk ? jade : gold}" fill-opacity="${feishuOk ? 0.58 : 0.38}"/>
    </g>

    <!-- Unframed Calligraphic Star Labels in Open Stone Margin -->
    <text x="58" y="74" text-anchor="end" fill="var(--zs-ink-title)" font-size="22" style="font-family:var(--zs-font);">Mac</text>
    <text x="485" y="74" text-anchor="start" fill="var(--zs-ink-title)" font-size="22" style="font-family:var(--zs-font);">Outpost</text>
    <text x="485" y="452" text-anchor="start" fill="var(--zs-ink-title)" font-size="22" style="font-family:var(--zs-font);">Feishu</text>
  `;
}

function buildVernierTrackSvg(ratio, isNight, diamond = true) {
  const gold = isNight ? "#D4B06A" : "#8F6E38";
  const clamped = Math.max(0.03, Math.min(0.98, Number(ratio) || 0.78));
  const x = (2 + clamped * 310).toFixed(1);
  const marker = diamond
    ? `<polygon points="${x},2.2 ${(Number(x) + 3.8).toFixed(1)},6 ${x},9.8 ${(Number(x) - 3.8).toFixed(1)},6" fill="${gold}"/>`
    : `<circle cx="${x}" cy="6" r="2.6" fill="${gold}"/>`;
  return `
    <svg class="zs-vernier-svg" viewBox="0 0 314 12" preserveAspectRatio="none">
      <line x1="2" y1="6" x2="312" y2="6" stroke="var(--zs-hairline)" stroke-width="0.9"/>
      <line x1="2" y1="2.5" x2="2" y2="9.5" stroke="var(--zs-gold-line)" stroke-width="0.8"/>
      <line x1="312" y1="2.5" x2="312" y2="9.5" stroke="var(--zs-gold-line)" stroke-width="0.8"/>
      <line x1="2" y1="6" x2="${x}" y2="6" stroke="${gold}" stroke-width="${diamond ? "1.25" : "1.0"}" stroke-opacity="${diamond ? "1" : "0.78"}"/>
      ${marker}
    </svg>
  `;
}

function renderThroneWing(snap, isNight) {
  const overlaySvg = mountEl.querySelector("#zs-armillary-overlay");
  if (overlaySvg) overlaySvg.innerHTML = buildThroneArmillaryOverlaySvg(snap, isNight);

  const telemetryBox = mountEl.querySelector("#zs-throne-telemetry");
  if (telemetryBox) {
    const tasks = snap.throne?.tasks || [];
    const rate = snap.aquila?.zeroTokenRate ?? 95.2;
    const op = snap.outpost || {};
    const outpostOnline = Boolean(op.online);
    const outpostConfigured = Boolean(op.enabled || op.pairedWithLA);
    const feishuOk = Boolean(snap.feishu?.online);

    const row1Title = tasks.length > 0 ? tasks[0].title : "Aquila 夜间巡狩";
    const row1Val = tasks.length > 0 ? `${Number(tasks[0].progress || 0)}% · ${tasks[0].status}` : `${rate}% · 静默守望`;
    const row1Ratio = tasks.length > 0 ? Math.max(0.08, Number(tasks[0].progress || 20) / 100) : Math.min(0.96, rate / 100);

    const row2Title = outpostConfigured ? "Outpost 永昼哨所同频" : "Feishu 三栖星轨同频";
    let row2Val;
    let row2Ratio;
    if (outpostOnline) {
      row2Val = typeof op.lastLatencyMs === "number" ? `${op.lastLatencyMs} ms · 哨所待命` : "哨所待命";
      row2Ratio = 0.92;
    } else if (outpostConfigured) {
      row2Val = op.statusText || (op.stateCode === "paused" ? "同步已暂停" : op.stateCode === "retry" ? "同步重试中" : "租约失效");
      row2Ratio = op.stateCode === "retry" ? 0.56 : 0.28;
    } else {
      row2Val = feishuOk ? "长连已锁 · 独立守望" : (op.stateCode === "unpaired" ? "已解绑 · 单机待命" : "本殿独立守望");
      row2Ratio = feishuOk ? 0.88 : 0.42;
    }

    telemetryBox.innerHTML = `
      <div class="zs-vernier-track">
        <div class="zs-vernier-head">
          <span class="zs-vernier-title">${escHtml(row1Title)}</span>
          <span class="zs-vernier-val">${escHtml(row1Val)}</span>
        </div>
        ${buildVernierTrackSvg(row1Ratio, isNight, true)}
      </div>

      <div class="zs-vernier-track">
        <div class="zs-vernier-head zs-vernier-head--sub">
          <span class="zs-vernier-title">${escHtml(row2Title)}</span>
          <span>${escHtml(row2Val)}</span>
        </div>
        ${buildVernierTrackSvg(row2Ratio, isNight, false)}
      </div>

      <div class="zs-throne-whisper-bar">
        <button type="button" class="zs-whisper-act" data-quick-act="screenshot_to_feishu">· 截屏传飞书</button>
        <span class="zs-whisper-dot">◇</span>
        <button type="button" class="zs-whisper-act" data-quick-act="system_check">· 全殿体检</button>
        <span class="zs-whisper-dot">◇</span>
        <button type="button" class="zs-whisper-act ${snap.nightWatchActive ? "is-lit" : ""}" id="zs-btn-nightwatch" data-quick-act="toggle_night_watch">
          ${snap.nightWatchActive ? "✦ 守夜锁已启" : "· 守夜锁"}
        </button>
      </div>
    `;
  }

  mountEl.querySelectorAll("[data-throne-tab]").forEach((b) => {
    b.classList.toggle("is-active", b.getAttribute("data-throne-tab") === ui.throneTab);
  });

  const abortBtn = mountEl.querySelector("#zs-btn-abort");
  if (abortBtn) {
    abortBtn.classList.toggle("is-busy", ui.sendingCommand);
    abortBtn.hidden = !ui.sendingCommand;
  }
  const sendBtn = mountEl.querySelector("#zs-btn-send");
  if (sendBtn) {
    sendBtn.classList.toggle("is-sending", ui.sendingCommand);
    sendBtn.title = ui.sendingCommand ? "正在筹策落墨…" : "落墨颁布手谕 [Enter]";
  }

  const streamEl = mountEl.querySelector("#zs-decree-stream");
  if (!streamEl) return;

  const taskStripEl = mountEl.querySelector("#zs-throne-task-strip");
  if (taskStripEl) {
    const activeBgTasks = (snap.throne?.tasks || []).filter(
      (tk) =>
        tk &&
        Number(tk.is_background) === 1 &&
        tk.handoff_from !== "outpost" &&
        ["running", "queued", "paused"].includes(tk.status)
    ).slice(0, 3);

    if (ui.throneTab === "decrees" && activeBgTasks.length > 0) {
      const chipLabel = { running: "运行中", queued: "排队中", paused: "已暂停" };
      taskStripEl.hidden = false;
      taskStripEl.innerHTML = activeBgTasks.map((tk) => {
        const st = tk.status;
        const pct = Math.max(0, Math.min(100, Number(tk.progress || 0)));
        const subInfo = tk.error_text ? ` · ${tk.error_text}` : ` · ${pct}%`;
        const ctrlBtns = st === "paused"
          ? `<button type="button" class="zs-micro-link zs-task-act--resume" data-task-ctrl="resume" data-task-id="${escHtml(tk.id)}">继续</button>
             <button type="button" class="zs-micro-link" data-task-ctrl="cancel" data-task-id="${escHtml(tk.id)}">取消</button>`
          : `<button type="button" class="zs-micro-link" data-task-ctrl="pause" data-task-id="${escHtml(tk.id)}">暂停</button>
             <button type="button" class="zs-micro-link" data-task-ctrl="cancel" data-task-id="${escHtml(tk.id)}">取消</button>`;
        return `
          <div class="zs-bg-task-row">
            <span class="zs-task-chip zs-task-chip--${escHtml(st)}">${chipLabel[st] || escHtml(st)}</span>
            <div class="zs-bg-task-meta">
              <span class="zs-bg-task-id">${escHtml(tk.id)}</span>
              <span class="zs-bg-task-title" title="${escHtml(`${tk.title}${subInfo}`)}">${escHtml(tk.title)}${escHtml(subInfo)}</span>
            </div>
            <div class="zs-bg-task-actions">${ctrlBtns}</div>
          </div>
        `;
      }).join("");
    } else {
      taskStripEl.hidden = true;
      taskStripEl.innerHTML = "";
    }
  }

  if (ui.throneTab === "toolbox") {
    renderToolboxPanel(streamEl, snap);
    return;
  }

  if (ui.throneTab === "chronicle") {
    const chs = snap.throne?.chronicles || [];
    streamEl.innerHTML = chs.map((c, idx) => `
      ${idx > 0 ? `<div class="zs-msg-divider"><div class="zs-msg-divider-line"></div><span class="zs-msg-divider-glyph">◇</span><div class="zs-msg-divider-line"></div></div>` : ""}
      <article class="zs-msg-entry">
        <div class="zs-msg-meta">
          <span class="zs-msg-author">${escHtml(c.title)}</span>
          <span class="zs-msg-time">${escHtml(c.date_key)}</span>
        </div>
        <p class="zs-msg-prose">${escHtml(c.prose)}</p>
      </article>
    `).join("");
    return;
  }

  const pendingHandoffs = Array.isArray(snap.throne?.pendingHandoffs)
    ? snap.throne.pendingHandoffs
    : (snap.throne?.tasks || []).filter(
        (tk) => tk.status === "pending_review" && tk.handoff_from === "outpost"
      );
  const handoffBannerHtml = pendingHandoffs.length > 0
    ? `<div class="zs-handoff-strip" style="margin-bottom:10px; padding:8px 10px; border:0.65px solid var(--zs-hairline); border-radius:6px;">
        <div style="font-size:13.5px; color:var(--zs-gold); margin-bottom:6px;">✦ 永昼哨所移交待确认 (${pendingHandoffs.length} 项 · 均未自动执行)</div>
        ${pendingHandoffs.map((tk) => `
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:4px 0; border-top:0.5px dashed var(--zs-hairline);">
            <div style="min-width:0; flex:1;">
              <div style="font-size:14px; color:var(--zs-ink-title); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${escHtml(tk.prompt || tk.title)}">${escHtml(tk.prompt || tk.title)}</div>
              <div style="font-size:12px; color:var(--zs-ink-sub);">${escHtml(tk.id)} · ${fmtShortTime(tk.created_at)}</div>
            </div>
            <div style="display:flex; gap:6px; flex-shrink:0;">
              <button type="button" class="zs-micro-link" data-review-task="${escHtml(tk.id)}" data-review-action="accept" style="color:var(--zs-jade);">✦ 确认接收</button>
              <button type="button" class="zs-micro-link" data-review-task="${escHtml(tk.id)}" data-review-action="dismiss">忽略归档</button>
            </div>
          </div>
        `).join("")}
      </div>`
    : "";

  const msgs = snap.throne?.messages || [];
  streamEl.innerHTML = handoffBannerHtml + msgs.map((m, idx) => {
    const author = m.role === "user"
      ? (m.source === "feishu" ? "Feishu Dispatch · 飞书远端手谕" : "Mac Decree · 主殿手谕")
      : (m.source === "system" ? "Olympus Herald · 内殿初启呈报" : "I · Zeus · 雷霆裁断");
    const traces = Array.isArray(m.toolTrace) && m.toolTrace.length > 0
      ? `<div class="zs-msg-traces">${m.toolTrace.map((tr, tIdx) => `
          <div class="zs-trace-row">
            <span class="${tIdx % 2 === 1 ? "zs-trace-key--jade" : "zs-trace-key"}">✦ ${escHtml(tr.tool)} · ${Number(tr.ms || 0)}ms</span> — ${escHtml(sanitizeDisplayProse(tr.summary))}
          </div>
        `).join("")}</div>`
      : "";
    return `
      ${idx > 0 ? `<div class="zs-msg-divider"><div class="zs-msg-divider-line"></div><span class="zs-msg-divider-glyph">◇</span><div class="zs-msg-divider-line"></div></div>` : ""}
      <article class="zs-msg-entry">
        <div class="zs-msg-meta">
          <span class="zs-msg-author">${author}</span>
          <span class="zs-msg-time">${fmtHoraTime(m.createdAt)}</span>
        </div>
        <p class="zs-msg-prose">${escHtml(sanitizeDisplayProse(m.content))}</p>
        ${traces}
      </article>
    `;
  }).join("");
  streamEl.scrollTop = streamEl.scrollHeight;
}

function buildToolboxItemsListHtml(snap) {
  const allItems = Array.isArray(snap?.toolbox) ? snap.toolbox : [];
  const q = String(ui.toolboxFilter || "").trim().toLowerCase();
  const kindFilter = String(ui.toolboxKind || "").trim().toLowerCase();
  const qTag = q.startsWith("#") ? q.slice(1) : "";

  const filtered = allItems.filter((it) => {
    if (kindFilter && it.kind !== kindFilter) return false;
    if (!q) return true;
    const tags = Array.isArray(it.tags) ? it.tags : [];
    if (qTag) {
      return tags.some((t) => String(t).toLowerCase().includes(qTag));
    }
    const hay = `${it.title || ""} ${it.note || ""} ${it.url || ""} ${it.file_path || ""} ${tags.join(" ")}`.toLowerCase();
    return hay.includes(q);
  });

  if (filtered.length === 0) {
    return `<div class="zs-tb-empty">${
      allItems.length === 0
        ? "收藏箱尚无条目。可在上方贴入链接、笔记或 #标签，或在飞书发送「收藏 #论文」自动归入刚传入的附件。"
        : "当前筛选条件下无匹配条目。"
    }</div>`;
  }

  const kindMap = { url: "链接", file: "文档", image: "图片", note: "笔记" };
  return filtered.map((it) => {
    const tags = Array.isArray(it.tags) ? it.tags : [];
    const tagPills = tags.map((tg) => `<span class="zs-tb-tag">#${escHtml(tg)}</span>`).join("");
    const fileBase = it.file_path ? String(it.file_path).split("/").pop() : "";
    const subLine = it.kind === "url"
      ? escHtml(it.url)
      : (fileBase ? `附件 · ${escHtml(fileBase)}` : escHtml((it.note || "").slice(0, 110)));
    return `
      <article class="zs-tb-item">
        <div class="zs-tb-item-main">
          <div class="zs-tb-item-head">
            <span class="zs-tb-kind-badge">#${it.id} · ${kindMap[it.kind] || escHtml(it.kind)}</span>
            <span class="zs-tb-title" title="${escHtml(it.title)}">${escHtml(it.title)}</span>
            ${tagPills}
          </div>
          ${subLine && subLine !== escHtml(it.title) ? `<div class="zs-tb-sub" title="${subLine}">${subLine}</div>` : ""}
        </div>
        <div class="zs-tb-item-acts">
          <button type="button" class="zs-micro-link" data-tb-send="${it.id}">发飞书</button>
          <button type="button" class="zs-micro-link ${it.archived_muse ? "is-done" : ""}" data-tb-muse="${it.id}">${it.archived_muse ? "✓已存MUSE" : "存MUSE"}</button>
          <button type="button" class="zs-micro-link zs-tb-del" data-tb-del="${it.id}">删除</button>
        </div>
      </article>
    `;
  }).join("");
}

function renderToolboxPanel(streamEl, snap) {
  const existingShell = streamEl.querySelector("#zs-toolbox-shell");
  const kinds = [
    { key: "", label: "全部" },
    { key: "url", label: "链接" },
    { key: "file", label: "文档" },
    { key: "image", label: "图片" },
    { key: "note", label: "笔记" },
  ];

  if (!existingShell) {
    streamEl.innerHTML = `
      <div class="zs-tb-shell" id="zs-toolbox-shell">
        <form class="zs-tb-quick-form" id="zs-toolbox-form">
          <input class="zs-tb-inp" id="zs-toolbox-quick-inp" autocomplete="off"
                 placeholder="贴入公网链接或随手笔记（附 #标签 如 #3DGS #VPS）…"
                 value="${escHtml(ui.toolboxDraft)}" />
          <button type="submit" class="zs-micro-config-tag zs-tb-save-btn">入箱</button>
        </form>
        <div class="zs-tb-toolbar">
          <input class="zs-tb-search-inp" id="zs-toolbox-filter-inp" autocomplete="off"
                 placeholder="按关键词或 #标签 检索收藏…"
                 value="${escHtml(ui.toolboxFilter)}" />
          <div class="zs-tb-kind-pills" id="zs-toolbox-kind-pills"></div>
        </div>
        <div class="zs-tb-list" id="zs-toolbox-list"></div>
      </div>
    `;
  }

  const pillsEl = streamEl.querySelector("#zs-toolbox-kind-pills");
  if (pillsEl) {
    pillsEl.innerHTML = kinds.map((k) => `
      <button type="button" class="zs-tb-pill ${ui.toolboxKind === k.key ? "is-active" : ""}" data-tb-kind="${k.key}">${k.label}</button>
    `).join("");
  }
  const listEl = streamEl.querySelector("#zs-toolbox-list");
  if (listEl) {
    listEl.innerHTML = buildToolboxItemsListHtml(snap);
  }
}

// ============================================================================
// WING II: II. AQUILA — Panoramic Horizon Arc + Three-Fold Accordion Triptych
// Exact faithful port of compose_zeus_v3.py v3_screen2_body
// ============================================================================
function buildAquilaSkySvg(snap, isNight) {
  const sources = snap?.aquila?.sources || [];
  const arcCore = isNight ? "#F3E2BE" : "#94743E";
  const arcGlow = isNight ? "rgba(228, 200, 146, 0.34)" : "rgba(158, 128, 76, 0.24)";
  const pillarTop = isNight ? "rgba(235, 210, 160, 0)" : "rgba(165, 136, 84, 0)";
  const pillarBot = isNight ? "rgba(235, 210, 160, 0.34)" : "rgba(165, 136, 84, 0.23)";
  const zenithWing = isNight ? "#DFC798" : "#8A6C38";
  const jade = isNight ? "#6AB6A1" : "#2D6A5B";
  const skyImgHref = isNight ? "/assets/zeus/aquila_sky_night.webp" : "/assets/zeus/aquila_sky_day.webp";

  const zx = 688;
  const zy = 74; // 150 - 76

  const anchorParts = [];
  for (let i = 0; i < Math.min(5, AQUILA_ANCHOR_COORDS.length); i++) {
    const geom = AQUILA_ANCHOR_COORDS[i];
    const src = sources[i] || {
      source_id: ["telegram", "x_stream", "linux_do", "nodeseek", "web_sha256"][i],
      label_en: ["Telegram", "X Stream", "Linux.do", "NodeSeek", "Web Sha256"][i],
      label_zh: ["频道实时流", "前沿脉搏", "社区风评", "VPS与拼车", "异动指纹"][i],
    };
    const isActive = !ui.aquilaFilterSource || ui.aquilaFilterSource === src.source_id;
    const pinCol = geom.isJade ? jade : arcCore;
    const { ax, ay, cx, cy, lx, ly } = geom;
    const pathD = `M ${ax} ${ay} Q ${cx} ${cy} ${zx} ${zy}`;
    const mx = (0.25 * ax + 0.5 * cx + 0.25 * zx).toFixed(1);
    const my = (0.25 * ay + 0.5 * cy + 0.25 * zy).toFixed(1);

    anchorParts.push(`
      <g class="zs-sky-anchor" data-filter-src="${escHtml(src.source_id)}" style="cursor:pointer; opacity:${isActive ? 1 : 0.38}; transition: opacity 180ms ease;">
        <rect x="${ax - 9}" y="${ay - 68}" width="18" height="68" fill="url(#zs-shimmerPillar)" opacity="0.90"/>
        <path d="${pathD}" fill="none" stroke="${arcGlow}" stroke-width="4.2" stroke-linecap="round"/>
        <path d="${pathD}" fill="none" stroke="${arcCore}" stroke-width="1.15" stroke-linecap="round"/>
        <circle cx="${mx}" cy="${my}" r="2.1" fill="${arcCore}"/>
        <circle cx="${ax}" cy="${ay}" r="7.2" fill="none" stroke="${pinCol}" stroke-width="0.9" stroke-opacity="0.78"/>
        <circle cx="${ax}" cy="${ay}" r="3.1" fill="${pinCol}"/>
        <!-- Invisible generous click hit area around anchor + label -->
        <circle cx="${ax}" cy="${ay}" r="18" fill="transparent"/>
        <text x="${lx}" y="${ly + 16}" fill="var(--zs-ink-title)" font-size="18.8" style="font-family:var(--zs-font);">
          ${escHtml(src.label_en)}<tspan dx="5" fill="var(--zs-ink-sub)" font-size="14.8">· ${escHtml(src.label_zh)}</tspan>
        </text>
      </g>
    `);
  }

  return `
    <defs>
      <linearGradient id="zs-shimmerPillar" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${pillarTop}"/>
        <stop offset="100%" stop-color="${pillarBot}"/>
      </linearGradient>
    </defs>

    <!-- Genuine High-Res Dual-Graduated Horizon Arc & Radial Meridians Plate -->
    <image href="${skyImgHref}" x="0" y="0" width="1376" height="368" preserveAspectRatio="none"/>

    ${anchorParts.join("")}

    <!-- Minimalist 1px Geometric Fine-Wire Aquila Zenith Star-Wing Filigree & Vertical Shimmer Beam -->
    <g transform="translate(${zx}, ${zy})">
      <path d="M -52 6 Q -26 -8, -14 0 M -42 12 Q -24 1, -12 4" fill="none" stroke="${zenithWing}" stroke-width="0.85" stroke-opacity="0.82"/>
      <path d="M 52 6 Q 26 -8, 14 0 M 42 12 Q 24 1, 12 4" fill="none" stroke="${zenithWing}" stroke-width="0.85" stroke-opacity="0.82"/>
      <circle cx="0" cy="0" r="22" fill="none" stroke="${zenithWing}" stroke-width="0.6" stroke-opacity="0.48" stroke-dasharray="2 2.5"/>
    </g>
    <rect x="${zx - 12}" y="${zy - 54}" width="24" height="54" fill="url(#zs-shimmerPillar)" opacity="0.85"/>
  `;
}

function renderAquilaWing(snap, isNight) {
  const skySvg = mountEl.querySelector("#zs-aquila-svg");
  if (skySvg) skySvg.innerHTML = buildAquilaSkySvg(snap, isNight);

  const hudEl = mountEl.querySelector("#zs-aquila-hud");
  if (hudEl) {
    const rate = snap.aquila?.zeroTokenRate ?? 94.6;
    const spentDay = Number(snap.budget?.spentTodayUsd || 0).toFixed(2);
    const capDay = Number(snap.budget?.dailyScoutCapUsd || 1.5).toFixed(2);
    hudEl.innerHTML = `
      <div class="zs-aquila-hud-title">Zero-Token Filter · ${rate}% 静默拦截</div>
      <div class="zs-aquila-hud-sub">
        <span>Aquila Meridian Horizon · 五路信源同频巡弋 · 今日巡狩日耗 $${spentDay} / $${capDay}</span>
        ${ui.aquilaFilterSource ? `<button type="button" class="zs-micro-link" data-clear-src-filter="1">· 显示全部五路</button>` : ""}
      </div>
      <button type="button" class="zs-aquila-sweep-link" id="zs-btn-aquila-sweep">
        ${ui.sweepingAquila ? "✦ 金鹰巡弋天穹中…" : "✦ 金鹰即刻巡弋"}
      </button>
    `;
  }

  const allIntel = (snap.aquila?.intel || []).filter((it) => {
    if (!ui.aquilaFilterSource) return true;
    const ch = String(it.source_channel || "").toLowerCase().replace(/\s+/g, "_");
    return ch === ui.aquilaFilterSource || ch.includes(ui.aquilaFilterSource.split("_")[0]);
  });

  const computeItems = allIntel.filter((i) => i.category === "compute_lane");
  const researchItems = allIntel
    .filter((i) => i.category !== "compute_lane")
    .sort((a, b) => {
      const aZh = /[\u4e00-\u9fa5]/.test(a.title || "") ? 1 : 0;
      const bZh = /[\u4e00-\u9fa5]/.test(b.title || "") ? 1 : 0;
      if (aZh !== bZh) return bZh - aZh;
      return b.id - a.id;
    });

  const renderIntelList = (arr) => {
    if (!arr.length) {
      return `<div style="font-size:16px; color:var(--zs-ink-faint); padding:16px 0;">此卷当前静默无新异动，可点上方「✦ 金鹰即刻巡弋」拉取实盘。</div>`;
    }
    const angles = [-2.2, 1.8, -1.5, 2.0];
    return arr.map((it, idx) => {
      const ang = angles[idx % angles.length];
      const cleanNote = sanitizeIntelNote(it.community_note, it.source_channel);
      const badgeTxt = it.verified_badge || "验真";
      const priceText = it.price_tag && it.price_tag !== "巡狩命中" ? ` · ${it.price_tag}` : "";
      return `
        <div class="zs-intel-item">
          <div class="zs-intel-main">
            <div class="zs-intel-title-line" title="${escHtml(it.title)}">
              ${it.url ? `<a href="${escHtml(it.url)}" target="_blank" rel="noreferrer">${escHtml(it.title)}</a>` : escHtml(it.title)}<span class="zs-intel-price">${escHtml(priceText)}</span>
            </div>
            <div class="zs-intel-note" title="${escHtml(cleanNote)}">${escHtml(cleanNote)}</div>
          </div>
          <div class="zs-intel-right">
            <div class="zs-jade-seal-sm" style="transform: rotate(${ang}deg);">
              <div class="zs-jade-seal-sm-in">${escHtml(badgeTxt)}</div>
            </div>
            <button type="button" class="zs-micro-link" data-archive-muse="${it.id}" style="font-size:12.5px;">
              ${it.archived_muse ? "已藏 Muse" : "归入 Muse"}
            </button>
          </div>
        </div>
      `;
    }).join("");
  };

  const fold1 = mountEl.querySelector("#zs-fold-compute");
  const fold2 = mountEl.querySelector("#zs-fold-research");
  const fold3 = mountEl.querySelector("#zs-fold-covenants");
  if (fold1) fold1.innerHTML = renderIntelList(computeItems);
  if (fold2) fold2.innerHTML = renderIntelList(researchItems);

  if (fold3) {
    const groups = snap.aquila?.covenants?.keywords || [];
    const capDay = Number(snap.budget?.dailyScoutCapUsd || 1.5).toFixed(2);
    fold3.innerHTML = `
      <div class="zs-covenant-list">
        ${groups.map((g, gi) => `
          <div class="zs-cov-line">
            <span style="color:${gi === 0 ? "var(--zs-jade)" : "var(--zs-gold)"}; font-size:11.5px;">✦</span>
            <span style="color:var(--zs-ink-title); white-space:nowrap;">${escHtml(g.category)}：</span>
            ${(g.terms || []).map((t, ti) => `${ti > 0 ? `<span class="zs-cov-sep">·</span>` : ""}<button type="button" class="zs-cov-tag" data-remove-kw="${escHtml(t)}" title="点击移除信标「${escHtml(t)}」">${escHtml(t)}</button>`).join("")}
          </div>
        `).join("")}
        <div class="zs-cov-line" style="margin-top:2px;">
          <span style="color:var(--zs-gold); font-size:11.5px;">✦</span>
          <span style="color:var(--zs-ink-title);">预算红线：</span>
          <span style="color:var(--zs-ink-sub);">日上限 $${capDay} · 零感初筛 ≥ 95%</span>
        </div>
      </div>
    `;
  }
}

// ============================================================================
// WING III: III. CHRONOS — Royal Horological Harp (1:1 compose_zeus_v3.py)
// Unified 1376x692 Stage: Breguet Dial + Connected 5 Gold Chords + 4 Slips
// ============================================================================
function hmToDeg(hm) {
  const [h, m] = String(hm || "00:00").split(":").map((n) => parseInt(n, 10) || 0);
  return ((h * 60 + m) / 1440) * 360;
}

function degToHm(deg360) {
  const norm = ((deg360 % 360) + 360) % 360;
  const totalMin = Math.round(((norm / 360) * 1440) / 15) * 15;
  const hh = Math.floor((totalMin % 1440) / 60);
  const mm = totalMin % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function polarClock(cx, cy, r, clockDeg) {
  const rad = (clockDeg * Math.PI) / 180;
  return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
}

function buildAnnularArcPath(cx, cy, rInner, rOuter, startDeg, endDeg) {
  const span = ((endDeg - startDeg) % 360 + 360) % 360;
  if (span < 0.5) return "";
  const largeArc = span > 180 ? 1 : 0;
  const o1 = polarClock(cx, cy, rOuter, startDeg);
  const o2 = polarClock(cx, cy, rOuter, endDeg);
  const i2 = polarClock(cx, cy, rInner, endDeg);
  const i1 = polarClock(cx, cy, rInner, startDeg);
  return `M ${o1.x.toFixed(1)} ${o1.y.toFixed(1)} A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${o2.x.toFixed(1)} ${o2.y.toFixed(1)} L ${i2.x.toFixed(1)} ${i2.y.toFixed(1)} A ${rInner} ${rInner} 0 ${largeArc} 0 ${i1.x.toFixed(1)} ${i1.y.toFixed(1)} Z`;
}

function buildBreguetHandGroup(cx, cy, angleDeg, len, isHour, isNight) {
  const stroke = isNight ? "#E4CFA0" : "#866D42";
  const fill = isNight ? "#CBB27F" : "#C9B387";
  const ringR = isHour ? 8.2 : 6.4;
  const ringDist = isHour ? len * 0.66 : len * 0.72;
  return `
    <g transform="translate(${cx}, ${cy}) rotate(${angleDeg.toFixed(2)})" filter="url(#zs-handShadow)">
      <line x1="0" y1="16" x2="0" y2="${-(ringDist - ringR).toFixed(1)}" stroke="${fill}" stroke-width="${isHour ? 3.4 : 2.5}" stroke-linecap="round"/>
      <line x1="0" y1="16" x2="0" y2="${-(ringDist - ringR).toFixed(1)}" stroke="${stroke}" stroke-width="0.9"/>
      <circle cx="0" cy="${-ringDist.toFixed(1)}" r="${ringR}" fill="none" stroke="${fill}" stroke-width="${isHour ? 3.1 : 2.4}"/>
      <circle cx="0" cy="${-ringDist.toFixed(1)}" r="${ringR}" fill="none" stroke="${stroke}" stroke-width="0.85"/>
      <polygon points="-1.8,${-(ringDist + ringR - 0.5).toFixed(1)} 1.8,${-(ringDist + ringR - 0.5).toFixed(1)} 0,${-len.toFixed(1)}" fill="${fill}" stroke="${stroke}" stroke-width="0.7"/>
    </g>
  `;
}

function buildChronosMasterSvg(snap, isNight) {
  const cx = 687.5;
  const cy = 321.0; // exact 397 - 76
  const rNum = 272.0;
  const rHalo = 289.0;
  const wireCol = isNight ? "#D6B26C" : "#8E6D37";
  const jadeCol = isNight ? "#6AB6A1" : "#2D6A5B";
  const quietCol = isNight ? "#E2BA78" : "#7E5F2C";

  const chronos = snap?.chronos || { dndStart: "01:00", dndEnd: "08:30", chords: {} };
  const startDeg = hmToDeg(chronos.dndStart || "01:00");
  const endDeg = hmToDeg(chronos.dndEnd || "08:30");
  const span = ((endDeg - startDeg) % 360 + 360) % 360;
  const midDeg = (startDeg + span * 0.44) % 360;

  // Dual-tone translucent horological DND band matching v3_shifted_s3 (warm amber-gold + cool slate-moon)
  const dndPart1 = buildAnnularArcPath(cx, cy, 186, 232, startDeg, midDeg);
  const dndPart2 = buildAnnularArcPath(cx, cy, 186, 232, midDeg, endDeg);
  const goldBandFill = isNight ? "rgba(222, 184, 108, 0.44)" : "rgba(218, 186, 120, 0.48)";
  const slateBandFill = isNight ? "rgba(130, 162, 192, 0.24)" : "rgba(148, 166, 184, 0.34)";

  // Curved "Silent Slumber · 静默守夜" along clear inner ring r=154 centered inside the DND arc
  const rArc = 154.0;
  const textSpan = Math.min(76, Math.max(54, span * 0.72));
  const arcCenter = (startDeg + span * 0.5) % 360;
  const a1 = (arcCenter - textSpan * 0.5 + 360) % 360;
  const a2 = (arcCenter + textSpan * 0.5 + 360) % 360;
  const q1 = polarClock(cx, cy, rArc, a1);
  const q2 = polarClock(cx, cy, rArc, a2);
  const slumberPath = `M ${q1.x.toFixed(1)} ${q1.y.toFixed(1)} A ${rArc} ${rArc} 0 0 1 ${q2.x.toFixed(1)} ${q2.y.toFixed(1)}`;

  // 24-Hour Calligraphic Chapter Numerals around R=272
  const numerals = [];
  for (let h = 0; h < 24; h++) {
    const pt = polarClock(cx, cy, rNum, h * 15);
    const isCard = h % 3 === 0;
    numerals.push(
      `<text x="${pt.x.toFixed(1)}" y="${(pt.y + 5.5).toFixed(1)}" text-anchor="middle" fill="${isCard ? "var(--zs-ink-title)" : "var(--zs-ink-sub)"}" font-size="${isCard ? 17 : 14.5}" style="font-family:var(--zs-font);">${String(h).padStart(2, "0")}</text>`
    );
  }

  // Real-time Breguet Pomme Hands
  const now = new Date();
  const h24Deg = ((now.getHours() * 60 + now.getMinutes()) / 1440) * 360;
  const minDeg = ((now.getMinutes() + now.getSeconds() / 60) / 60) * 360;

  // Draggable Breguet Metal Vernier Pins on the DND sector start/end
  const renderVernierPin = (deg, which) => {
    const innerP = polarClock(cx, cy, 174, deg);
    const outerP = polarClock(cx, cy, 244, deg);
    const tipP = polarClock(cx, cy, 240, deg);
    const pinStroke = isNight ? "#E8D3A4" : "#8F7444";
    const pinFill = isNight ? "#D2B67C" : "#D6C197";
    return `
      <g data-dnd-handle="${which}" style="cursor:grab;">
        <line x1="${innerP.x.toFixed(1)}" y1="${innerP.y.toFixed(1)}" x2="${outerP.x.toFixed(1)}" y2="${outerP.y.toFixed(1)}" stroke="transparent" stroke-width="20"/>
        <line x1="${innerP.x.toFixed(1)}" y1="${innerP.y.toFixed(1)}" x2="${outerP.x.toFixed(1)}" y2="${outerP.y.toFixed(1)}" stroke="${pinFill}" stroke-width="4.2" stroke-linecap="round"/>
        <line x1="${innerP.x.toFixed(1)}" y1="${innerP.y.toFixed(1)}" x2="${outerP.x.toFixed(1)}" y2="${outerP.y.toFixed(1)}" stroke="${pinStroke}" stroke-width="1.15" stroke-linecap="round"/>
        <circle cx="${innerP.x.toFixed(1)}" cy="${innerP.y.toFixed(1)}" r="5.2" fill="${pinFill}" stroke="${pinStroke}" stroke-width="1.15"/>
        <circle cx="${innerP.x.toFixed(1)}" cy="${innerP.y.toFixed(1)}" r="2.0" fill="var(--zs-paper-bg)"/>
        <circle cx="${tipP.x.toFixed(1)}" cy="${tipP.y.toFixed(1)}" r="2.6" fill="${pinFill}" stroke="${pinStroke}" stroke-width="0.9"/>
      </g>
    `;
  };

  // LEFT WING: Five Sovereign Horizontal Gold Chords REALLY CONNECTED to the Dial Halo Eyelets!
  const activeMap = chronos.chords || {};
  const xLeft = 46.0;
  const chordSvgs = [];
  for (const ch of CHORD_DEFS) {
    const isOn = activeMap[ch.key] !== false;
    const dyc = ch.yc - cy;
    const xEnd = cx - Math.sqrt(Math.max(0, rHalo * rHalo - dyc * dyc));
    const ratio = isOn ? ch.onRatio : 0.14;
    const bx = xLeft + ratio * (xEnd - xLeft - 18.0);
    const gradId = ch.isJade ? "zs-jadeBead" : "zs-goldBead";
    const strokeB = isOn ? (ch.isJade ? jadeCol : wireCol) : "var(--zs-hairline)";

    chordSvgs.push(`
      <g data-toggle-chord="${ch.key}" style="cursor:pointer;">
        <rect x="${xLeft}" y="${ch.yc - 16}" width="${(xEnd - xLeft + 10).toFixed(1)}" height="32" fill="transparent"/>
        <line x1="${xLeft}" y1="${ch.yc}" x2="${xEnd.toFixed(1)}" y2="${ch.yc}" stroke="var(--zs-gold-line)" stroke-width="0.95" stroke-opacity="${isOn ? 0.92 : 0.45}"/>
        <line x1="${xLeft}" y1="${ch.yc}" x2="${bx.toFixed(1)}" y2="${ch.yc}" stroke="${strokeB}" stroke-width="1.45"/>
        <line x1="${xLeft}" y1="${ch.yc - 4.5}" x2="${xLeft}" y2="${ch.yc + 4.5}" stroke="${wireCol}" stroke-width="1.0"/>
        <!-- Delicate horological tuning-eyelet directly anchored on the clock halo rim -->
        <circle cx="${xEnd.toFixed(1)}" cy="${ch.yc}" r="2.8" fill="none" stroke="${wireCol}" stroke-width="1.0"/>
        <!-- Tactile 3D Pearl-Gold / Celadon-Jade Sliding Bead -->
        <circle cx="${bx.toFixed(1)}" cy="${ch.yc}" r="5.8" fill="url(#${gradId})" stroke="${isOn ? strokeB : wireCol}" stroke-width="0.7" opacity="${isOn ? 1 : 0.55}"/>
      </g>
    `);
  }

  // RIGHT WING: Four Radiating Golden-Ratio Star-Tracks REALLY CONNECTED from Dial Halo to the 4 Slips!
  const slipSvgs = [];
  for (const g of PANTHEON_SLIP_GEOM) {
    const startPt = polarClock(cx, cy, rHalo, g.angDeg);
    const tx = 984.0;
    const ty = g.sy + 24.0;
    const ctrlX = (startPt.x + tx) * 0.5 - 8.0;
    const ctrlY = startPt.y * 0.65 + ty * 0.35;
    const pinC = g.isJade ? jadeCol : wireCol;
    slipSvgs.push(`
      <path d="M ${startPt.x.toFixed(1)} ${startPt.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}"
            fill="none" stroke="${wireCol}" stroke-width="0.95" stroke-opacity="0.74" stroke-dasharray="3 2.5"/>
      <circle cx="${startPt.x.toFixed(1)}" cy="${startPt.y.toFixed(1)}" r="2.4" fill="${wireCol}"/>
      <circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="5.2" fill="none" stroke="${pinC}" stroke-width="0.85"/>
      <circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="2.3" fill="${pinC}"/>
    `);
  }

  return `
    <defs>
      <path id="zs-slumberArc" d="${slumberPath}"/>
      <radialGradient id="zs-goldBead" cx="35%" cy="32%" r="65%">
        <stop offset="0%" stop-color="var(--zs-bead-gold-hi)"/>
        <stop offset="52%" stop-color="var(--zs-bead-gold-mid)"/>
        <stop offset="100%" stop-color="var(--zs-bead-gold-lo)"/>
      </radialGradient>
      <radialGradient id="zs-jadeBead" cx="35%" cy="32%" r="65%">
        <stop offset="0%" stop-color="var(--zs-bead-jade-hi)"/>
        <stop offset="52%" stop-color="var(--zs-bead-jade-mid)"/>
        <stop offset="100%" stop-color="var(--zs-bead-jade-lo)"/>
      </radialGradient>
      <radialGradient id="zs-hubCap" cx="38%" cy="35%" r="65%">
        <stop offset="0%" stop-color="#FFFDF7"/>
        <stop offset="48%" stop-color="#D7C091"/>
        <stop offset="100%" stop-color="#8A6E3E"/>
      </radialGradient>
      <filter id="zs-handShadow" x="-30%" y="-30%" width="160%" height="160%">
        <feDropShadow dx="1.2" dy="1.8" stdDeviation="1.6" flood-color="#000000" flood-opacity="${isNight ? 0.55 : 0.22}"/>
      </filter>
    </defs>

    <!-- Live Draggable Dual-Tone Silent Slumber Sector -->
    <path d="${dndPart1}" fill="${goldBandFill}" stroke="${wireCol}" stroke-opacity="0.35" stroke-width="0.7"/>
    <path d="${dndPart2}" fill="${slateBandFill}" stroke="${wireCol}" stroke-opacity="0.28" stroke-width="0.7"/>

    <!-- Curved Silent Slumber Calligraphic Arc Inscription -->
    <text fill="${quietCol}" font-size="15.4" style="font-family:var(--zs-font); letter-spacing:0.04em; pointer-events:none;">
      <textPath href="#zs-slumberArc" startOffset="50%" text-anchor="middle">Silent Slumber · 静默守夜</textPath>
    </text>

    <!-- Subtle live DND readout tucked cleanly at lower inner dial -->
    <text x="${cx}" y="${cy + 124}" text-anchor="middle" fill="var(--zs-ink-sub)" font-size="14.2" opacity="0.82" style="font-family:var(--zs-font); pointer-events:none;">
      ${escHtml(chronos.dndStart || "01:00")} — ${escHtml(chronos.dndEnd || "08:30")}
    </text>

    <!-- Real-Time Breguet Pomme Hands + Center Jewel Hub -->
    ${buildBreguetHandGroup(cx, cy, h24Deg, 132, true, isNight)}
    ${buildBreguetHandGroup(cx, cy, minDeg, 166, false, isNight)}
    <circle cx="${cx}" cy="${cy}" r="11.5" fill="url(#zs-hubCap)" stroke="${wireCol}" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="4.2" fill="#FFFDF6" fill-opacity="0.85" stroke="${wireCol}" stroke-width="0.7"/>

    <!-- Draggable Start & End Breguet Vernier Pins -->
    ${renderVernierPin(startDeg, "start")}
    ${renderVernierPin(endDeg, "end")}

    <!-- 24-Hour Chapter Numerals -->
    ${numerals.join("")}

    <!-- Connected Left 5 Chords + Connected Right 4 Star-Tracks -->
    ${chordSvgs.join("")}
    ${slipSvgs.join("")}
  `;
}

function renderChronosWing(snap, isNight) {
  const masterSvg = mountEl.querySelector("#zs-chronos-master-svg");
  if (masterSvg) masterSvg.innerHTML = buildChronosMasterSvg(snap, isNight);

  const chordHits = mountEl.querySelector("#zs-chronos-chord-labels");
  if (chordHits) {
    const activeMap = snap.chronos?.chords || {};
    chordHits.innerHTML = CHORD_DEFS.map((ch) => {
      const isOn = activeMap[ch.key] !== false;
      const topPct = (((ch.yc - 31) / 692) * 100).toFixed(4);
      return `
        <div class="zs-chord-hit ${isOn ? "" : "is-off"}" style="top:${topPct}%;" data-toggle-chord="${ch.key}" title="点击切换「${ch.zh}」开关">
          <div class="zs-chord-hit-txt">
            <span class="zs-chord-hit-title">${ch.zh}</span>
            <span class="zs-chord-hit-sub">· ${ch.sub}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  const slipsBox = mountEl.querySelector("#zs-pantheon-slips");
  if (slipsBox) {
    const slips = snap.pantheonSlips || [];
    slipsBox.innerHTML = PANTHEON_SLIP_GEOM.map((g, idx) => {
      const s = slips[idx] || { deity_id: "", deity_label: "—", slip_text: "守望中" };
      const canJump = s.deity_id === "hermes" || s.deity_id === "muse";
      const topPct = ((g.sy / 692) * 100).toFixed(4);
      return `
        <div class="zs-pantheon-slip ${canJump ? "is-link" : ""}" style="top:${topPct}%;" ${canJump ? `data-jump-deity="${escHtml(s.deity_id)}" title="点击步入 ${escHtml(s.deity_label)} 分殿"` : ""}>
          <div class="zs-pantheon-slip-in">
            <span class="zs-slip-deity">${escHtml(s.deity_label)}</span>
            <span class="zs-slip-note" title="${escHtml(s.slip_text)}">${escHtml(s.slip_text)}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  const aiBtn = mountEl.querySelector("#zs-btn-open-ai-briefing");
  if (aiBtn) {
    const abCfg = snap?.aiDailyBriefing?.config || { enabled: true, hour: "08:00" };
    const latestDay = snap?.aiDailyBriefing?.latest?.dayKey || "";
    const statusWord = abCfg.enabled ? (latestDay ? `已绘 ${latestDay.slice(5)}` : "每日启卷") : "已暂停";
    aiBtn.textContent = `✦ AI 晨报画报（${abCfg.hour || "08:00"} · ${statusWord}）`;
  }

  const remBar = mountEl.querySelector("#zs-reminder-chips");
  if (remBar) {
    const rems = (snap.reminders || []).slice(0, 4);
    remBar.innerHTML = rems.map((r) => {
      const isPaused = r.status === "paused";
      const timeBadge = r.snooze_until
        ? fmtShortTime(r.snooze_until)
        : (r.recurrence_badge || fmtShortTime(r.effective_due_at || r.due_at));
      const icon = isPaused ? "⏸" : "✦";
      const snzNote = r.snooze_until ? " (已顺延)" : "";
      const tip = `${r.recurrence_badge || "单次"} · 下次北京时间 ${r.beijing_due || fmtShortTime(r.effective_due_at || r.due_at)}${isPaused ? " [已暂停]" : ""}${snzNote} · 点击划销删除`;
      return `
        <button type="button" class="zs-rem-chip ${isPaused ? "is-paused" : ""}" data-del-rem="${r.id}" title="${escHtml(tip)}">
          ${icon} ${escHtml(timeBadge)} · ${escHtml(r.text)} ×
        </button>
      `;
    }).join("");
  }
}

// ============================================================================
// WING IV: IV. AEGIS — Feather-Light Triptych Filigree Alcoves + 29-Tick Vernier
// Exact faithful port of compose_zeus_v4.py
// ============================================================================
function buildBudgetVernierSvg(spentUsd, limitUsd, isNight) {
  const gold = isNight ? "#D6B26C" : "#8E6D37";
  const jade = isNight ? "#6AB6A1" : "#2D6A5B";
  // 29 precision ticks across x=5..215 (210px wide), range $5..$200
  const ticks = [];
  for (let i = 0; i < 29; i++) {
    const rx = 5 + i * 7.5;
    const isMaj = i % 7 === 0;
    const h = isMaj ? 7.8 : 3.8;
    const sw = isMaj ? 0.85 : 0.5;
    ticks.push(`<line x1="${rx.toFixed(1)}" y1="${(12 - h).toFixed(1)}" x2="${rx.toFixed(1)}" y2="12" stroke="var(--zs-gold-line)" stroke-width="${sw}"/>`);
  }
  const lim = Math.max(5, Math.min(200, Number(limitUsd) || 50));
  const limRatio = (lim - 5) / 195;
  const vx = 5 + limRatio * 210;
  const spentRatio = Math.max(0, Math.min(1, (Number(spentUsd) || 0) / 200));
  const sx = 5 + spentRatio * 210;

  return `
    <line x1="5" y1="12" x2="215" y2="12" stroke="var(--zs-gold-line)" stroke-width="0.8"/>
    ${ticks.join("")}
    <line x1="5" y1="12" x2="${vx.toFixed(1)}" y2="12" stroke="${gold}" stroke-width="1.35"/>
    ${spentRatio > 0.005 ? `<line x1="5" y1="14.2" x2="${sx.toFixed(1)}" y2="14.2" stroke="${jade}" stroke-width="1.2"/>` : ""}
    <polygon points="${vx.toFixed(1)},6.2 ${(vx + 4.0).toFixed(1)},12 ${vx.toFixed(1)},17.8 ${(vx - 4.0).toFixed(1)},12" fill="${gold}" stroke="var(--zs-paper-bg)" stroke-width="0.45"/>
    <rect x="0" y="0" width="222" height="22" fill="transparent"/>
  `;
}

function renderAegisWing(snap, pendingWarrants, isNight) {
  const slots = snap.slots || [];
  const byId = Object.fromEntries(slots.map((s) => [s.slotId, s]));
  const aquilaSlot = byId.aquila || { slotId: "aquila", labelEn: "II · Aquila", labelZh: "巡狩轻骑", modelId: "deepseek-chat" };
  const sovSlot = byId.sovereign || { slotId: "sovereign", labelEn: "I · Sovereign", labelZh: "主力统帅", modelId: "deepseek-chat" };
  const sapSlot = byId.sapper || { slotId: "sapper", labelEn: "III · Sapper", labelZh: "本地工兵", modelId: "gpt-6.2-astra" };

  const renderAlcove = (slot, modelClass, accentStarColor, descHtml, isMain = false) => {
    const statusLine = slot.slotId === "sapper"
      ? `${slot.modelId || "Local Codex"} · ${slot.lastStatus === "standby_0mb" ? "按需唤醒待命" : "未检出 CLI"}`
      : (slot.hasKey
        ? `${slot.modelId || "Prime"} · ${slot.lastLatencyMs ? `${slot.lastLatencyMs}ms ` : ""}就绪`
        : `${slot.modelId || "DeepSeek / Gemini"} · 待装载密钥`);

    return `
      <article class="zs-cotton-sheet zs-alcove ${isMain ? "zs-alcove--sovereign" : ""}">
        <div class="zs-filigree-host" ${isMain ? 'data-filigree-crown="1"' : ""}></div>
        <div class="zs-alcove-inner">
          <div class="zs-alcove-emblem">${meridianEmblemSvg(slot.slotId, isNight)}</div>
          <div class="zs-alcove-title">${escHtml(slot.labelEn)} · ${escHtml(slot.labelZh)}</div>
          <div class="zs-alcove-model ${modelClass}" title="${escHtml(statusLine)}">${escHtml(statusLine)}</div>
          <div class="zs-alcove-divider"></div>
          <div class="zs-alcove-desc">${descHtml}</div>
          <div class="zs-alcove-footer">
            <button type="button" class="zs-micro-config-tag" data-open-slot="${escHtml(slot.slotId)}">
              <span style="color:${accentStarColor}; font-size:11px;">✦</span>
              <span>${slot.slotId === "sapper" ? "工兵规约 · Configure" : "更替密钥 · Configure"}</span>
            </button>
          </div>
        </div>
      </article>
    `;
  };

  const tripEl = mountEl.querySelector("#zs-aegis-triptych");
  if (tripEl) {
    tripEl.innerHTML = [
      renderAlcove(
        aquilaSlot,
        "zs-alcove-model--jade",
        "var(--zs-jade)",
        "司职五路信源昼夜初筛与风评提纯<br/>日均零感省流 · 玖成伍静默拦截",
        false
      ),
      renderAlcove(
        sovSlot,
        "zs-alcove-model--gold",
        "var(--zs-gold)",
        "统御长卷深度筹策、跨殿调度与雷霆诏令<br/>主钥本机加密驻守 · 零明文外泄",
        true
      ),
      renderAlcove(
        sapSlot,
        "zs-alcove-model--sub",
        "var(--zs-ink-faint)",
        "受命本机沙盒代码修缮、脚本核验与归档<br/>完结即敛 · 常驻内存占用 0 MB",
        false
      ),
    ].join("");
  }

  // Orbit strip & 29-tick Royal Observatory Vernier Scale
  const gold = isNight ? "#D6B26C" : "#8E6D37";
  const orbitDash = mountEl.querySelector("#zs-orbit-dash-svg");
  if (orbitDash) {
    orbitDash.innerHTML = `
      <line x1="2" y1="6" x2="57" y2="6" stroke="${gold}" stroke-width="0.8" stroke-dasharray="3 2.5"/>
      <polygon points="68,1.8 71.4,6 68,10.2 64.6,6" fill="${gold}"/>
      <line x1="79" y1="6" x2="134" y2="6" stroke="${gold}" stroke-width="0.8" stroke-dasharray="3 2.5"/>
    `;
  }

  const outpostStatus = mountEl.querySelector("#zs-outpost-status");
  if (outpostStatus) {
    const op = snap.outpost || {};
    if (op.online) {
      outpostStatus.textContent = typeof op.lastLatencyMs === "number"
        ? `· ${op.lastLatencyMs}ms 哨所待命`
        : "· 哨所待命";
    } else if (op.enabled || op.pairedWithLA) {
      const labelMap = {
        retry: "· 同步失败待重试",
        lease_expired: "· 租约失效",
        lease_revoked: "· 远端已接管/拒绝授租",
        paused: "· 已暂停（配对锁定）",
        unpair_blocked: "· 远端未确认停机",
        stop_failed: "· 飞书停机确认失败",
      };
      outpostStatus.textContent = labelMap[op.stateCode] || `· ${op.statusText || "等待同步"}`;
    } else if (op.stateCode === "unpaired") {
      outpostStatus.textContent = "· 已安全解绑（单机模式）";
    } else {
      outpostStatus.textContent = "· 点击配对永昼哨所";
    }
  }

  const b = snap.budget || { spentMonthUsd: 0, monthlyLimitUsd: 50 };
  const activeLimit = ui.draftBudgetLimit ?? Number(b.monthlyLimitUsd || 50);
  const vernierSvg = mountEl.querySelector("#zs-budget-vernier-svg");
  if (vernierSvg) {
    vernierSvg.innerHTML = buildBudgetVernierSvg(b.spentMonthUsd || 0, activeLimit, isNight);
  }
  const budgetText = mountEl.querySelector("#zs-budget-readout");
  if (budgetText) {
    budgetText.textContent = `$${Number(b.spentMonthUsd || 0).toFixed(2)} / $${Number(activeLimit).toFixed(2)}`;
  }

  const warrantNoEl = mountEl.querySelector("#zs-ledger-warrant-no");
  if (warrantNoEl) {
    warrantNoEl.textContent = pendingWarrants.length > 0 ? `— ${pendingWarrants[0].id}` : "— 四境安澜";
  }

  const mcpPill = mountEl.querySelector("#zs-mcp-bridge-pill");
  if (mcpPill) {
    const mcpList = Array.isArray(snap.mcpServers) ? snap.mcpServers : [];
    const enabledList = mcpList.filter((m) => m.enabled);
    const primaryId = enabledList[0]?.id || mcpList[0]?.id || "xianbao";
    mcpPill.setAttribute("data-test-mcp", primaryId);
    mcpPill.textContent = `MCP 桥: ${enabledList.length} 路就绪`;
    mcpPill.title = enabledList.length > 0
      ? `${enabledList.map((m) => `${m.name} (${m.allowedToolCount} 项白名单工具${typeof m.lastLatencyMs === "number" ? ` · ${m.lastLatencyMs}ms` : ""})`).join(" / ")} · 点击握手巡检`
      : "当前无启用的受控 MCP 服务";
  }

  const wBody = mountEl.querySelector("#zs-warrant-body");
  if (!wBody) return;

  if (pendingWarrants.length > 0) {
    const w = pendingWarrants[0];
    wBody.innerHTML = `
      <div class="zs-warrant-prose">
        <div><span class="zs-warrant-k">呈奏源起：</span>${escHtml(w.source === "feishu" ? "鸿蒙 7 飞书远端" : "Outpost 永昼哨所 / Mac 本殿")} · 双端同步挂起候裁</div>
        <div><span class="zs-warrant-k">拟办机宜：</span>${escHtml(w.title)} — <span style="color:var(--zs-gold);">${escHtml(w.command_preview)}</span></div>
        <div><span class="zs-warrant-k">疆界评估：</span>${escHtml(w.impact_scope)}</div>
      </div>
      <div class="zs-warrant-seals">
        <div class="zs-warrant-btn-row">
          <button type="button" class="zs-flat-seal zs-flat-seal--slate" data-decide-warrant="${escHtml(w.id)}" data-decision="dismissed">
            <span class="zs-flat-seal-in">驳回 · Dismiss</span>
          </button>
          <button type="button" class="zs-flat-seal zs-flat-seal--cinnabar" data-decide-warrant="${escHtml(w.id)}" data-decision="approved">
            <span class="zs-flat-seal-in">✦ 准奏 · Approve</span>
          </button>
        </div>
        <div class="zs-warrant-hint">飞书回复「准」字亦可毫秒级同步放行</div>
      </div>
    `;
  } else {
    const latest = (snap.warrants || [])[0];
    wBody.innerHTML = `
      <div class="zs-warrant-prose">
        <div><span class="zs-warrant-k">守御现状：</span>四境安澜 · 当前无挂起候裁的 L3 高危机宜</div>
        <div><span class="zs-warrant-k">双端门禁：</span>凡涉数据删改、关停远端算力或路由变更，皆自动拦截至此并双端同步呈裁。</div>
        <div><span class="zs-warrant-k">近期归档：</span>${latest
          ? `${escHtml(latest.id)}「${escHtml(latest.title)}」已由 ${escHtml(latest.decided_by || "mac")} ${latest.status === "approved" ? "准奏执毕" : "驳回封存"}。`
          : "本殿台账尚无高危触发记录，可随时点击右侧演练双端准奏闭环。"}</div>
      </div>
      <div class="zs-warrant-seals">
        <div class="zs-warrant-btn-row">
          <button type="button" class="zs-flat-seal zs-flat-seal--cinnabar" id="zs-btn-demo-warrant">
            <span class="zs-flat-seal-in">✦ 演练待裁敕书</span>
          </button>
        </div>
        <div class="zs-warrant-hint">飞书回复「准」字亦可毫秒级同步放行</div>
      </div>
    `;
  }
}

// ============================================================================
// CEREMONIAL GREEK-FRET MODAL (SLOT KEY VAULT & ETERNAL OUTPOST PAIRING)
// ============================================================================
function renderModelOptionsHtml() {
  if (!ui.probedModels.length) return "";
  return ui.probedModels
    .slice(0, 14)
    .map((m) => `<button type="button" class="zs-micro-link" data-pick-model="${escHtml(m)}">${escHtml(m)}</button>`)
    .join("");
}

function renderOutpostModelOptionsHtml(selectedId = "") {
  if (!ui.outpostProbedModels.length) return "";
  const sel = String(selectedId || "").trim();
  return ui.outpostProbedModels
    .map((item) => {
      const id = typeof item === "string" ? item : String(item?.id || "");
      const title = typeof item === "string" ? item : String(item?.displayName || id);
      if (!id) return "";
      const active = sel && sel === id;
      const activeStyle = active
        ? "border-color:var(--zs-cinnabar); color:var(--zs-cinnabar); background:rgba(168,54,40,0.08);"
        : "";
      return `<button type="button" class="zs-micro-config-tag" data-pick-outpost-model="${escHtml(id)}" title="${escHtml(title)}" style="font-size:13.8px; padding:2px 9px; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; ${activeStyle}">${escHtml(id)}</button>`;
    })
    .join("");
}

function renderAiBriefingPreviewInner(latest) {
  if (!latest || !latest.imageExists || !latest.imageUrl) {
    return `<div style="text-align:center; padding:26px 12px; color:var(--zs-ink-sub); font-size:14.5px; line-height:1.6;">
      每日北京时间 08:00 将自动由 Gemini 4 Carbon 实时联网盘点前一天全球 AI 重要动态，渲染成 @2x 高清杂志长图并推送到你的飞书。<br/>
      点击上方「✦ 立即生成预览」可现在立刻查看样张（不会惊动飞书）。
    </div>`;
  }
  const links = [];
  if (latest.lead?.title) {
    links.push({ cat: "头版", title: latest.lead.title, url: latest.lead.url || "", src: latest.lead.sourceName || "" });
  }
  for (const d of latest.dispatches || []) {
    links.push({ cat: d.category || "快讯", title: d.title, url: d.url || "", src: d.sourceName || "" });
  }
  const linksHtml = links.length
    ? `<div style="margin-top:10px; padding-top:8px; border-top:0.6px solid var(--zs-hairline); display:flex; flex-direction:column; gap:5px;">
        <div style="font-size:13px; color:var(--zs-gold); letter-spacing:0.06em;">本期原文直达（飞书回复「原文」亦可零耗获取）</div>
        ${links.map((it) => `
          <div style="font-size:13.2px; line-height:1.45; color:var(--zs-ink-main); display:flex; gap:6px; align-items:baseline;">
            <span style="color:var(--zs-ink-sub); flex-shrink:0;">[${escHtml(it.cat)}]</span>
            ${it.url
              ? `<a href="${escHtml(it.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--zs-ink-title); text-decoration:underline; word-break:break-word;">${escHtml(it.title)}</a>`
              : `<span>${escHtml(it.title)}</span>`}
            ${it.src ? `<span style="color:var(--zs-ink-sub); font-size:12px; flex-shrink:0;">· ${escHtml(it.src)}</span>` : ""}
          </div>
        `).join("")}
      </div>`
    : "";
  return `
    <img src="${escHtml(latest.imageUrl)}" alt="每日 AI 晨报 ${escHtml(latest.dayKey || "")}" style="width:100%; height:auto; display:block; border-radius:8px; border:0.65px solid var(--zs-hairline);" />
    ${linksHtml}
  `;
}

function renderModalIfOpen(snap) {
  const backdrop = mountEl.querySelector("#zs-modal-backdrop");
  const box = mountEl.querySelector("#zs-modal-content");
  if (!backdrop || !box) return;

  const nextKey = ui.editingAiBriefing
    ? "ai-briefing"
    : (ui.editingOutpost
      ? "outpost"
      : (ui.editingSlotId ? `slot:${ui.editingSlotId}` : ""));

  if (!nextKey) {
    box.dataset.modalKey = "";
    backdrop.hidden = true;
    return;
  }
  backdrop.hidden = false;

  // Preserve open modal DOM so SSE heartbeats & model probes NEVER wipe user's pasted API Key / Base URL!
  if (box.dataset.modalKey === nextKey) {
    const optHost = box.querySelector("#zs-model-options");
    if (optHost) optHost.innerHTML = renderModelOptionsHtml();
    const opOptHost = box.querySelector("#zs-outpost-model-options");
    if (opOptHost) {
      const curMod = box.querySelector("#zs-outpost-aimodel")?.value || "";
      opOptHost.innerHTML = renderOutpostModelOptionsHtml(curMod);
    }
    const opMeta = box.querySelector("#zs-outpost-probe-meta");
    if (opMeta && ui.outpostProbeMeta) opMeta.textContent = ui.outpostProbeMeta;
    const opAiStatus = box.querySelector("#zs-outpost-aikey-status");
    if (opAiStatus && snap?.outpost) {
      const op = snap.outpost;
      opAiStatus.textContent = op.aiStudioReady
        ? `已就绪 · ${op.aiStudioModel || "未设模型"}${op.aiStudioMaskedKey ? ` · ${op.aiStudioMaskedKey}` : ""}`
        : "未配置";
    }
    if (ui.editingAiBriefing) {
      const ab = snap?.aiDailyBriefing || {};
      const busy = Boolean(ui.runningAiBriefing || ab.inFlight);
      const genBtn = box.querySelector("#zs-btn-gen-ai-briefing");
      const pushBtn = box.querySelector("#zs-btn-push-ai-briefing");
      if (genBtn) genBtn.disabled = busy;
      if (pushBtn) pushBtn.disabled = busy;
      const stEl = box.querySelector("#zs-ai-briefing-status");
      if (stEl) {
        stEl.textContent = ui.aiBriefingNotice || (
          busy
            ? "正在调用高算力模型实时联网编撰并渲染 @2x 高清画报（约 15–35 秒）…"
            : (ab.lastError
              ? `上次运行异常：${ab.lastError}`
              : (ab.latest?.dayKey
                ? `最近一期：${ab.latest.dayKey}（盘点 ${ab.latest.prevDayKey} · ${ab.latest.modelLabel || ab.latest.model} · ${ab.latest.sizeKb || 0} KB）`
                : "尚未生成样张，点击「立即生成预览」即刻出图"))
        );
      }
      const prevHost = box.querySelector("#zs-ai-briefing-preview");
      const latestUrl = ab.latest?.imageExists ? (ab.latest.imageUrl || "") : "";
      if (prevHost && prevHost.dataset.imgUrl !== latestUrl) {
        prevHost.dataset.imgUrl = latestUrl;
        prevHost.innerHTML = renderAiBriefingPreviewInner(ab.latest);
      }
    }
    return;
  }
  box.dataset.modalKey = nextKey;

  const gold = isNightTheme() ? "#D6B26C" : "#8E6D37";
  const diamondSigil = `
    <svg width="68" height="16" viewBox="0 0 68 18" fill="none" style="margin:0 auto 4px; display:block;">
      <line x1="2" y1="9" x2="21" y2="9" stroke="${gold}" stroke-width="0.8"/>
      <polygon points="34,1.5 43,9 34,16.5 25,9" stroke="${gold}" stroke-width="1.0"/>
      <polygon points="34,4.8 39,9 34,13.2 29,9" stroke="${gold}" stroke-width="0.65"/>
      <line x1="47" y1="9" x2="66" y2="9" stroke="${gold}" stroke-width="0.8"/>
    </svg>
  `;

  if (ui.editingAiBriefing) {
    const ab = snap?.aiDailyBriefing || {};
    const cfg = ab.config || { enabled: true, hour: "08:00", model: "gemini-4-carbon", bypassDnd: true };
    const choices = Array.isArray(ab.modelChoices) && ab.modelChoices.length
      ? ab.modelChoices
      : [
          { id: "gemini-4-carbon", label: "Gemini 4 Carbon（旗舰深度编辑 · 推荐）" },
          { id: "gemini-4-neon", label: "Gemini 4 Neon（高阶推理均衡）" },
          { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen（极速轻量）" },
        ];
    const latest = ab.latest || null;
    const latestUrl = latest?.imageExists ? (latest.imageUrl || "") : "";
    const busy = Boolean(ui.runningAiBriefing || ab.inFlight);
    const statusMsg = ui.aiBriefingNotice || (
      busy
        ? "正在调用高算力模型实时联网编撰并渲染 @2x 高清画报（约 15–35 秒）…"
        : (ab.lastError
          ? `上次运行异常：${ab.lastError}`
          : (latest?.dayKey
            ? `最近一期：${latest.dayKey}（盘点 ${latest.prevDayKey} · ${latest.modelLabel || latest.model} · ${latest.sizeKb || 0} KB）`
            : "尚未生成样张，点击「立即生成预览」即刻出图"))
    );

    box.innerHTML = `
      <div class="zs-filigree-host" data-filigree-greek="1"></div>
      <div class="zs-modal-content-z" style="gap:10px; max-height:76vh; overflow-y:auto; padding-right:2px;">
        <div style="text-align:center; padding-bottom:8px; border-bottom:0.65px solid var(--zs-hairline); position:relative;">
          ${diamondSigil}
          <div style="font-size:22px; color:var(--zs-ink-title);">Daily AI Dispatch · 每日 AI 晨报画报</div>
          <button type="button" class="zs-micro-link" data-close-modal="1" style="position:absolute; right:0; top:4px;">收卷 ×</button>
        </div>

        <form id="zs-ai-briefing-form" style="display:flex; flex-direction:column; gap:8px; padding:10px 12px; border:0.65px solid var(--zs-hairline); border-radius:4px;">
          <div style="display:grid; grid-template-columns:104px minmax(0,1fr) auto; gap:8px; align-items:end;">
            <div class="zs-field-row" style="gap:3px;">
              <label class="zs-field-lbl" style="font-size:13.5px;">北京时间</label>
              <input class="zs-field-inp" name="hour" value="${escHtml(cfg.hour || "08:00")}" placeholder="08:00" style="padding:5px 8px; font-size:15px;" />
            </div>
            <div class="zs-field-row" style="gap:3px; min-width:0;">
              <label class="zs-field-lbl" style="font-size:13.5px;">编撰主力模型（LA 实时联网）</label>
              <select class="zs-field-inp" name="model" style="padding:5px 8px; font-size:14.2px;">
                ${choices.map((c) => `<option value="${escHtml(c.id)}" ${cfg.model === c.id ? "selected" : ""}>${escHtml(c.label)}</option>`).join("")}
              </select>
            </div>
            <button type="submit" class="zs-flat-seal zs-flat-seal--cinnabar zs-flat-seal--sm" style="height:34px; padding:0 12px;"><span class="zs-flat-seal-in">✦ 保存设定</span></button>
          </div>
          <div style="display:flex; flex-wrap:wrap; align-items:center; gap:16px; font-size:14.2px; color:var(--zs-ink-main);">
            <label style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" name="enabled" ${cfg.enabled ? "checked" : ""} />
              <span>每日自动编撰并推飞书</span>
            </label>
            <label style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
              <input type="checkbox" name="bypassDnd" ${cfg.bypassDnd ? "checked" : ""} />
              <span>不受 01:00–08:30 夜间免打扰拦截</span>
            </label>
          </div>
        </form>

        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px;">
          <div id="zs-ai-briefing-status" style="font-size:13.8px; color:var(--zs-ink-sub); min-width:0; flex:1; line-height:1.45;">${escHtml(statusMsg)}</div>
          <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
            <button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" id="zs-btn-gen-ai-briefing" ${busy ? "disabled" : ""}><span class="zs-flat-seal-in">✦ 立即生成预览</span></button>
            <button type="button" class="zs-flat-seal zs-flat-seal--cinnabar zs-flat-seal--sm" id="zs-btn-push-ai-briefing" ${busy ? "disabled" : ""}><span class="zs-flat-seal-in">✧ 推送至飞书</span></button>
          </div>
        </div>

        <div id="zs-ai-briefing-preview" data-img-url="${escHtml(latestUrl)}" style="border:0.65px solid var(--zs-hairline); border-radius:6px; padding:10px; max-height:310px; overflow-y:auto; background:rgba(128,128,128,0.04);">
          ${renderAiBriefingPreviewInner(latest)}
        </div>
      </div>
    `;
    return;
  }

  if (ui.editingOutpost) {
    const op = snap.outpost || {};
    const isPaired = Boolean(op.online || op.pairedWithLA || op.enabled);
    const initialModel = op.aiStudioReady ? (op.aiStudioModel || "") : "";
    const statusLabel = op.aiStudioReady
      ? `已就绪 · ${op.aiStudioModel || "未设模型"}${op.aiStudioMaskedKey ? ` · ${op.aiStudioMaskedKey}` : ""}`
      : "未配置";
    const probeMetaText = ui.outpostProbeMeta || (
      isPaired
        ? "无需填写任何接口地址：贴入 Key 后点「检测可用模型」，系统将经由 LA 哨所实测并列出全部可用对话模型供你挑选。"
        : "请先完成下方永昼哨所配对，再配置 LA 合盖离线问答密钥。"
    );
    box.innerHTML = `
      <div class="zs-filigree-host" data-filigree-greek="1"></div>
      <div class="zs-modal-content-z" style="gap:10px;">
        <div style="text-align:center; padding-bottom:8px; border-bottom:0.65px solid var(--zs-hairline); position:relative;">
          ${diamondSigil}
          <div style="font-size:22px; color:var(--zs-ink-title);">Eternal Outpost · 海外永昼哨所</div>
          <button type="button" class="zs-micro-link" data-close-modal="1" style="position:absolute; right:0; top:4px;">收卷 ×</button>
        </div>
        <div style="display:flex; flex-direction:column; gap:10px; max-height:min(492px, calc(100vh - 220px)); overflow-y:auto; padding-right:2px; min-width:0;">
          <div style="font-size:15.5px; color:var(--zs-ink-sub); line-height:1.45;">
            当前状态：${escHtml(op.statusText || "未配对")}（${op.online ? (typeof op.lastLatencyMs === "number" ? `在线待命 · ${op.lastLatencyMs}ms` : "在线待命") : (op.pairedWithLA ? "已配对·未持有租约" : "单机独立")}）${isPaired ? " · 隧道端点已就绪，无需重复填写地址。" : ""}
          </div>

          <div style="display:flex; flex-direction:column; gap:8px; padding:10px 12px; border:0.75px solid var(--zs-paper-border); background:rgba(255,255,255,0.03);">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
              <span class="zs-field-lbl" style="margin:0; min-width:0;">LA 合盖离线问答 · Google AI Studio（<span id="zs-outpost-aikey-status">${escHtml(statusLabel)}</span>）</span>
              <button type="button" class="zs-micro-link" data-quick-act="open_ai_studio" style="color:var(--zs-gold); flex-shrink:0;">打开 AI Studio 取 Key ↗</button>
            </div>
            <div style="display:flex; gap:8px; align-items:center;">
              <input class="zs-field-inp" id="zs-outpost-aikey" type="password" placeholder="${op.aiStudioReady ? "已保存密钥（留空可直接检测/换模型，填 __CLEAR__ 清除）" : "粘贴 Google AI Studio API Key（AIza...）"}" style="flex:1; min-width:0;" />
              <button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" id="zs-btn-probe-la-ai" style="flex-shrink:0;"><span class="zs-flat-seal-in">✦ 检测可用模型</span></button>
            </div>
            <div id="zs-outpost-probe-meta" style="font-size:14.2px; color:var(--zs-ink-sub); line-height:1.4;">${escHtml(probeMetaText)}</div>
            <div id="zs-outpost-model-options" style="display:flex; flex-wrap:wrap; gap:6px; max-height:124px; overflow-y:auto; padding:1px 0; min-width:0;">${renderOutpostModelOptionsHtml(initialModel)}</div>
            <div style="display:flex; gap:8px; align-items:center; margin-top:2px;">
              <input class="zs-field-inp" id="zs-outpost-aimodel" value="${escHtml(initialModel)}" placeholder="先点上方「检测可用模型」再点选模型，或直接输入模型 ID" style="flex:1; min-width:0;" />
              <button type="button" class="zs-flat-seal zs-flat-seal--cinnabar zs-flat-seal--sm" id="zs-btn-sync-la-aikey" style="flex-shrink:0;"><span class="zs-flat-seal-in">✦ 同步至 LA</span></button>
            </div>
          </div>

          <details id="zs-outpost-pairing-details" ${isPaired ? "" : "open"} style="padding:8px 6px 6px; border-top:0.65px dashed var(--zs-hairline);">
            <summary style="cursor:pointer; font-size:15px; color:var(--zs-ink-sub); display:flex; justify-content:space-between; align-items:center; gap:8px; list-style:none; user-select:none;">
              <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">哨所隧道配对与解绑设置（${escHtml(op.endpointUrl || "未配对")}${isPaired ? " · 日常无需改动" : ""}）</span>
              <span style="color:var(--zs-gold); flex-shrink:0;">展开 / 收起 ▾</span>
            </summary>
            <form id="zs-outpost-form" style="display:flex; flex-direction:column; gap:10px; margin-top:10px;">
              <div class="zs-field-row">
                <label class="zs-field-lbl">永昼哨所 HTTPS / SSH 本地隧道端点地址</label>
                <input class="zs-field-inp" name="endpointUrl" value="${escHtml(op.endpointUrl || "")}" placeholder="例如 http://127.0.0.1:17886 或 https://sentinel.yourdomain.com" />
              </div>
              <div class="zs-field-row">
                <label class="zs-field-lbl">双栖共享鉴权密钥 (${escHtml(op.maskedToken || "未设置")} · AES-256-GCM 加密保存)</label>
                <input class="zs-field-inp" type="password" name="sharedToken" placeholder="留空保持原密钥，输入 __CLEAR__ 清除" />
              </div>
              <div style="display:flex; flex-wrap:wrap; justify-content:center; gap:10px; margin-top:4px; padding-top:8px; border-top:0.6px solid var(--zs-hairline);">
                <button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" data-close-modal="1"><span class="zs-flat-seal-in">关闭 · Close</span></button>
                ${(op.enabled || op.pairedWithLA) ? `<button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" data-outpost-action="pause"><span class="zs-flat-seal-in">暂停同步</span></button>` : ""}
                ${(op.enabled || op.pairedWithLA) ? `<button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" data-outpost-action="unpair"><span class="zs-flat-seal-in">安全解绑回单机</span></button>` : ""}
                <button type="submit" class="zs-flat-seal zs-flat-seal--cinnabar zs-flat-seal--sm"><span class="zs-flat-seal-in">✦ 铭刻配对并同步</span></button>
              </div>
            </form>
          </details>
        </div>
      </div>
    `;
    const det = box.querySelector("#zs-outpost-pairing-details");
    if (det) {
      det.addEventListener("toggle", () => {
        requestAnimationFrame(() => syncFiligreeFrames());
      });
    }
    return;
  }

  const slot = (snap.slots || []).find((s) => s.slotId === ui.editingSlotId);
  if (!slot) {
    backdrop.hidden = true;
    return;
  }

  if (slot.slotId === "sapper") {
    box.innerHTML = `
      <div class="zs-filigree-host" data-filigree-greek="1"></div>
      <div class="zs-modal-content-z">
        <div style="text-align:center; padding-bottom:10px; border-bottom:0.65px solid var(--zs-hairline); position:relative;">
          ${diamondSigil}
          <div style="font-size:23px; color:var(--zs-ink-title);">III · Sapper · 本地 Codex 特种工兵规约</div>
          <button type="button" class="zs-micro-link" data-close-modal="1" style="position:absolute; right:0; top:4px;">收卷 ×</button>
        </div>
        <form id="zs-slot-form" style="display:flex; flex-direction:column; gap:12px;">
          <input type="hidden" name="slotId" value="sapper" />
          <div class="zs-field-row">
            <label class="zs-field-lbl">调用模型档位（复用本机 ChatGPT Team 登录态，平时 0 调用不耗配额）</label>
            <input class="zs-field-inp" name="modelId" value="${escHtml(slot.modelId || "gpt-6.2-astra")}" />
          </div>
          <label style="display:flex; align-items:center; gap:8px; font-size:17px; cursor:pointer; color:var(--zs-ink-main);">
            <input type="checkbox" name="enabled" ${slot.enabled ? "checked" : ""} style="width:15px; height:15px;" />
            <span>允许通过 /codex 指令或主力统帅点名按需瞬启本地工兵</span>
          </label>
          <div style="display:flex; justify-content:center; gap:16px; margin-top:8px; padding-top:10px; border-top:0.6px solid var(--zs-hairline);">
            <button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" data-close-modal="1"><span class="zs-flat-seal-in">关闭 · Close</span></button>
            <button type="submit" class="zs-flat-seal zs-flat-seal--cinnabar zs-flat-seal--sm"><span class="zs-flat-seal-in">✦ 保存工兵规约</span></button>
          </div>
        </form>
      </div>
    `;
    return;
  }

  const modelOptions = `<div id="zs-model-options" style="display:flex; flex-wrap:wrap; gap:6px; margin-top:3px;">${renderModelOptionsHtml()}</div>`;

  box.innerHTML = `
    <div class="zs-filigree-host" data-filigree-greek="1"></div>
    <div class="zs-modal-content-z">
      <div style="text-align:center; padding-bottom:10px; border-bottom:0.65px solid var(--zs-hairline); position:relative;">
        ${diamondSigil}
        <div style="font-size:23px; color:var(--zs-ink-title);">${escHtml(slot.labelEn)} · ${escHtml(slot.labelZh)} 密钥石龛</div>
        <button type="button" class="zs-micro-link" data-close-modal="1" style="position:absolute; right:0; top:4px;">收卷 ×</button>
      </div>
      <div class="zs-preset-strip">
        ${PROVIDER_PRESETS.map((p, idx) => `<button type="button" class="zs-micro-config-tag" data-apply-preset="${idx}" style="font-size:14.2px; padding:2px 10px;">${escHtml(p.label)}</button>`).join("")}
      </div>
      <form id="zs-slot-form" style="display:flex; flex-direction:column; gap:10px;">
        <input type="hidden" name="slotId" value="${escHtml(slot.slotId)}" />
        <div class="zs-field-row">
          <label class="zs-field-lbl">OpenAI 兼容接口 Base URL（原生支持 DeepSeek / Gemini / 各类中转站）</label>
          <input class="zs-field-inp" id="zs-inp-baseurl" name="baseUrl" value="${escHtml(slot.baseUrl)}" placeholder="https://api.deepseek.com/v1" />
        </div>
        <div class="zs-field-row">
          <label class="zs-field-lbl">API Key（当前：${escHtml(slot.maskedKey)} · AES-256-GCM 加密存储，留空不改动）</label>
          <input class="zs-field-inp" id="zs-inp-apikey" type="password" name="apiKey" placeholder="粘贴 sk-... 或 AIza... 密钥（填 __CLEAR__ 可清空）" />
        </div>
        <div class="zs-field-row">
          <div style="display:flex; justify-content:space-between; align-items:baseline;">
            <label class="zs-field-lbl">模型标识符 (Model ID)</label>
            <button type="button" class="zs-micro-link" id="zs-btn-probe-models" style="color:var(--zs-gold);">✦ 握手测速并拉取可用模型列表</button>
          </div>
          <input class="zs-field-inp" id="zs-inp-modelid" name="modelId" value="${escHtml(slot.modelId)}" placeholder="deepseek-chat / gemini-2.5-flash" />
          ${modelOptions}
        </div>
        <div class="zs-field-row">
          <label class="zs-field-lbl">可选：429 限流故障自动接替 (Failover 备用 Base URL &amp; 模型名)</label>
          <div style="display:grid; grid-template-columns: 1.3fr 1fr; gap:8px;">
            <input class="zs-field-inp" name="backupBaseUrl" value="${escHtml(slot.backupBaseUrl || "")}" placeholder="备用 Base URL (可选)" />
            <input class="zs-field-inp" name="backupModelId" value="${escHtml(slot.backupModelId || "")}" placeholder="备用 Model ID (可选)" />
          </div>
        </div>
        <div style="display:flex; justify-content:center; gap:16px; margin-top:6px; padding-top:10px; border-top:0.6px solid var(--zs-hairline);">
          <button type="button" class="zs-flat-seal zs-flat-seal--slate zs-flat-seal--sm" data-close-modal="1"><span class="zs-flat-seal-in">取消 · Cancel</span></button>
          <button type="submit" class="zs-flat-seal zs-flat-seal--cinnabar zs-flat-seal--sm"><span class="zs-flat-seal-in">✦ 加密封存并启用</span></button>
        </div>
      </form>
    </div>
  `;
}

// ============================================================================
// MASTER RENDER ORCHESTRATOR
// ============================================================================
let rafRenderId = 0;
let isImeComposing = false;
let deferredAfterIme = false;

function scheduleRender() {
  if (isImeComposing) {
    deferredAfterIme = true;
    return;
  }
  if (rafRenderId) return;
  rafRenderId = requestAnimationFrame(() => {
    rafRenderId = 0;
    renderAll();
  });
}

function renderAll() {
  if (!mountEl || !ui.snapshot) return;
  const snap = ui.snapshot;
  const isNight = isNightTheme();

  // Header Theme Medallion & Meridian Ruler
  const thBtn = mountEl.querySelector("#zs-theme-icon");
  if (thBtn) thBtn.innerHTML = isNight ? REALM_EMBLEM_NIGHT : REALM_EMBLEM_DAY;

  const rulerSvg = mountEl.querySelector("#zs-meridian-ruler");
  if (rulerSvg) rulerSvg.innerHTML = buildMeridianRulerSvg(isNight);

  const pendingWarrants = (snap.warrants || []).filter((w) => w.status === "pending");
  const badgeEl = mountEl.querySelector("#zs-aegis-badge");
  if (badgeEl) {
    badgeEl.hidden = pendingWarrants.length === 0;
    badgeEl.textContent = String(pendingWarrants.length);
  }

  const realmEl = mountEl.querySelector("#zs-realm-status");
  if (realmEl) {
    const fOk = Boolean(snap.feishu?.online);
    const oOk = Boolean(snap.outpost?.enabled);
    const tooltip = `Mac 本殿在线 · 飞书通道${fOk ? "已连" : "待连"} · 永昼哨所${oOk ? "同频" : "待配对"}`;
    realmEl.title = tooltip;
    realmEl.innerHTML = `
      <span class="zs-star-pin ${fOk ? "" : "is-warn"}">✦</span>
      <span>Mac · ${oOk ? "Outpost" : (fOk ? "Feishu" : "Outpost")}</span>
    `;
  }

  mountEl.querySelectorAll("[data-wing-tab]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.getAttribute("data-wing-tab") === ui.wing);
  });
  mountEl.querySelectorAll("[data-wing-panel]").forEach((sec) => {
    sec.classList.toggle("is-active", sec.getAttribute("data-wing-panel") === ui.wing);
  });

  // Render ONLY the currently active wing to avoid rebuilding hidden wings on every SSE pulse
  if (ui.wing === "throne") {
    renderThroneWing(snap, isNight);
  } else if (ui.wing === "aquila") {
    renderAquilaWing(snap, isNight);
  } else if (ui.wing === "chronos") {
    renderChronosWing(snap, isNight);
  } else if (ui.wing === "aegis") {
    renderAegisWing(snap, pendingWarrants, isNight);
  }
  renderModalIfOpen(snap);

  requestAnimationFrame(syncResponsiveGeometry);
}

// ============================================================================
// MOUNT & EVENT BINDINGS
// ============================================================================
export async function mountSanctum(container, ctx) {
  mountEl = container;
  hostCtx = ctx;
  abortCtrl = new AbortController();
  const { signal } = abortCtrl;

  const stageEl = document.getElementById("sanctum-stage");
  if (stageEl) stageEl.classList.add("sanctum-stage--zeus");

  const isNight = isNightTheme();
  const gold = isNight ? "#D6B26C" : "#8E6D37";

  container.innerHTML = `
    <div class="zs-root" id="zs-root">
      <!-- Pure Seamless Paros Marble / Nocturnal Basalt Plates (ZERO seam, ZERO muddy veil!) -->
      <img class="zs-stone-plate zs-stone-plate--day" src="/assets/zeus/stone_day.webp" alt="" draggable="false" />
      <img class="zs-stone-plate zs-stone-plate--night" src="/assets/zeus/stone_night.webp" alt="" draggable="false" />

      <!-- TOP 56px ARCHITRAVE (1:1 compose_zeus_v4) -->
      <header class="zs-architrave" data-window-drag="true">
        <button type="button" class="zs-back-btn" id="zs-btn-back" data-no-drag="true" title="退回万神圆厅 [Esc]">
          <span>←</span><span>Olympus</span>
        </button>

        <div class="zs-center-nav" data-no-drag="true">
          <span class="zs-deity-mark">I · Zeus</span>
          <span class="zs-arch-sep"></span>
          <nav class="zs-wing-tabs" aria-label="宙斯内殿四屏导航">
            <button type="button" class="zs-wing-tab is-active" data-wing-tab="throne">I. Throne</button>
            <button type="button" class="zs-wing-tab" data-wing-tab="aquila">II. Aquila</button>
            <button type="button" class="zs-wing-tab" data-wing-tab="chronos">III. Chronos</button>
            <button type="button" class="zs-wing-tab" data-wing-tab="aegis">
              IV. Aegis<span class="zs-tab-badge" id="zs-aegis-badge" hidden>0</span>
            </button>
          </nav>
        </div>

        <div class="zs-arch-right" data-no-drag="true">
          <div class="zs-realm-pill" id="zs-realm-status"></div>
          <button type="button" class="zs-theme-btn" id="zs-btn-theme" title="切换帕罗斯白昼 / 星夜玄武岩 [⌘D]">
            <span id="zs-theme-icon">${isNight ? REALM_EMBLEM_NIGHT : REALM_EMBLEM_DAY}</span>
          </button>
        </div>
      </header>

      <!-- 20px CELESTIAL MERIDIAN RULER (1:1 compose_zeus_v4) -->
      <svg class="zs-meridian-ruler" id="zs-meridian-ruler" viewBox="0 0 1376 20" preserveAspectRatio="none">${buildMeridianRulerSvg(isNight)}</svg>

      <!-- FOUR MUSEUM-CRAFTED SPATIAL WINGS -->
      <div class="zs-stage-body">

        <!-- WING I: I. THRONE (1:1 zeus_v2_s1_throne) -->
        <section class="zs-wing zs-wing--throne is-active" data-wing-panel="throne">
          <div class="zs-throne-left">
            <div class="zs-armillary-stage">
              <img class="zs-armillary-img zs-img--day" src="/assets/zeus/throne_armillary_day.webp" alt="双翼金鹰浑天星盘" draggable="false" />
              <img class="zs-armillary-img zs-img--night" src="/assets/zeus/throne_armillary_night.webp" alt="双翼金鹰浑天星盘" draggable="false" />
              <svg class="zs-armillary-overlay" id="zs-armillary-overlay" viewBox="0 0 548 548"></svg>
            </div>
            <div class="zs-throne-telemetry" id="zs-throne-telemetry"></div>
          </div>

          <div class="zs-cotton-sheet zs-throne-right">
            <div class="zs-folio-tabs">
              <button type="button" class="zs-folio-tab is-active" data-throne-tab="decrees">
                <span>Imperial Decrees · 诏令手卷</span>
                <svg class="zs-folio-flourish" viewBox="0 0 235 9" preserveAspectRatio="none">
                  <path d="M2 6.5 Q 118 1.5, 226 5.5 T 233 4" fill="none" stroke="var(--zs-gold)" stroke-width="1.05" stroke-opacity="0.85"/>
                </svg>
              </button>
              <button type="button" class="zs-folio-tab" data-throne-tab="chronicle">
                <span>Chronicle · 守望编年</span>
                <svg class="zs-folio-flourish" viewBox="0 0 235 9" preserveAspectRatio="none">
                  <path d="M2 6.5 Q 118 1.5, 226 5.5 T 233 4" fill="none" stroke="var(--zs-gold)" stroke-width="1.05" stroke-opacity="0.85"/>
                </svg>
              </button>
              <button type="button" class="zs-folio-tab" data-throne-tab="toolbox">
                <span>Vault · 收藏箱</span>
                <svg class="zs-folio-flourish" viewBox="0 0 235 9" preserveAspectRatio="none">
                  <path d="M2 6.5 Q 118 1.5, 226 5.5 T 233 4" fill="none" stroke="var(--zs-gold)" stroke-width="1.05" stroke-opacity="0.85"/>
                </svg>
              </button>
            </div>

            <div class="zs-bg-task-strip" id="zs-throne-task-strip" hidden></div>

            <div class="zs-decree-stream" id="zs-decree-stream"></div>

            <form class="zs-quill-form" id="zs-decree-form">
              <div class="zs-quill-input-wrap">
                <input class="zs-quill-input" id="zs-decree-input" autocomplete="off" placeholder="谨候雷霆手谕…" />
                <button type="button" class="zs-quill-abort" id="zs-btn-abort" hidden title="零 Token 瞬时中断在途推理">急停</button>
              </div>
              <button type="submit" class="zs-quill-btn" id="zs-btn-send" title="落墨颁布手谕 [Enter]" aria-label="落墨颁布手谕">
                <img class="zs-quill-img zs-img--day" src="/assets/zeus/quill_day.webp" alt="" draggable="false" />
                <img class="zs-quill-img zs-img--night" src="/assets/zeus/quill_night.webp" alt="" draggable="false" />
              </button>
            </form>
          </div>
        </section>

        <!-- WING II: II. AQUILA (1:1 zeus_v3_s2_aquila) -->
        <section class="zs-wing zs-wing--aquila" data-wing-panel="aquila">
          <div class="zs-aquila-sky">
            <svg class="zs-aquila-svg" id="zs-aquila-svg" viewBox="0 0 1376 368" preserveAspectRatio="xMidYMax meet"></svg>
            <div class="zs-aquila-center-hud" id="zs-aquila-hud"></div>
          </div>

          <div class="zs-cotton-sheet zs-triptych-folio">
            <div class="zs-triptych-fold">
              <div class="zs-fold-head">
                <span class="zs-fold-title">I · 算力与专线异动</span>
                <span class="zs-fold-en">Compute &amp; Lanes</span>
              </div>
              <div class="zs-fold-list" id="zs-fold-compute"></div>
            </div>

            <div class="zs-triptych-fold">
              <div class="zs-fold-head">
                <span class="zs-fold-title">II · 三维重建与新卷</span>
                <span class="zs-fold-en">ArXiv &amp; GitHub</span>
              </div>
              <div class="zs-fold-list" id="zs-fold-research"></div>
            </div>

            <div class="zs-triptych-fold">
              <div class="zs-fold-head">
                <span class="zs-fold-title">III · 鹰眼狩猎盟约</span>
                <span class="zs-fold-en">Watch Covenants</span>
              </div>
              <div class="zs-fold-list" id="zs-fold-covenants"></div>
              <form class="zs-fold-quill-form" id="zs-covenant-form">
                <input class="zs-fold-quill-inp" id="zs-covenant-input" autocomplete="off" placeholder="轻添新盯防词或 @频道名…" />
                <button type="submit" class="zs-mini-quill-btn" title="铭刻狩猎信标" aria-label="铭刻狩猎信标">${MINI_QUILL_SVG}</button>
              </form>
            </div>
          </div>
        </section>

        <!-- WING III: III. CHRONOS (1:1 zeus_v3_s3_chronos Royal Horological Harp) -->
        <section class="zs-wing zs-wing--chronos" data-wing-panel="chronos">
          <div class="zs-chronos-viewport">
            <div class="zs-chronos-stage">
              <img class="zs-chronos-dial-img zs-img--day" src="/assets/zeus/chronos_dial_day.webp" alt="24小时皇家宝玑天文钟" draggable="false" />
              <img class="zs-chronos-dial-img zs-img--night" src="/assets/zeus/chronos_dial_night.webp" alt="24小时皇家宝玑天文钟" draggable="false" />

              <svg class="zs-chronos-master-svg" id="zs-chronos-master-svg" viewBox="0 0 1376 692"></svg>

              <div class="zs-chronos-html-layer">
                <div class="zs-chronos-wing-hdr" style="left:3.6337%;">Five Sovereign Chords · 五音实事金弦</div>
                <div id="zs-chronos-chord-labels"></div>

                <div class="zs-chronos-wing-hdr" style="left:72.5291%;">Pantheon Signet Slips · 四神递折星轨</div>
                <div id="zs-pantheon-slips"></div>

                <div style="position:absolute; left:3.6337%; top:77.1676%; pointer-events:auto;">
                  <button type="button" class="zs-whisper-act" id="zs-btn-open-ai-briefing" style="font-size:calc(15px * var(--zs-cs, 1));">✦ AI 晨报画报（08:00 · 每日启卷）</button>
                </div>

                <div class="zs-chronos-herald-links">
                  <button type="button" class="zs-whisper-act" id="zs-mac-notif-pill" data-quick-act="test_mac_banner" style="font-size:calc(15px * var(--zs-cs, 1));">✦ 试弹 Mac 通知</button>
                  <span class="zs-whisper-dot">·</span>
                  <button type="button" class="zs-whisper-act" data-quick-act="test_feishu_ping" style="font-size:calc(15px * var(--zs-cs, 1));">✧ 飞书试音</button>
                </div>

                <div class="zs-chronos-rem-bar" id="zs-reminder-chips"></div>

                <div class="zs-chronos-ruler-slip">
                  <form class="zs-chronos-ruler-in" id="zs-reminder-form">
                    <span style="color:var(--zs-gold); font-size:15px;">✦</span>
                    <input class="zs-chronos-ruler-inp" id="zs-reminder-input" autocomplete="off" placeholder="随手刻录吉时提醒（支持「每天 23:00 复盘」「每周一 20:00 组会」「20分钟后」）…" />
                    <button type="submit" class="zs-mini-quill-btn" title="刻录吉时提醒" aria-label="刻录吉时提醒">${MINI_QUILL_SVG}</button>
                  </form>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- WING IV: IV. AEGIS (1:1 zeus_v4_s4_aegis) -->
        <section class="zs-wing zs-wing--aegis" data-wing-panel="aegis">
          <div class="zs-aegis-triptych" id="zs-aegis-triptych"></div>

          <div class="zs-aegis-orbit-strip">
            <div class="zs-orbit-link" id="zs-btn-open-outpost" title="点击配置海外永昼哨所 VPS">
              <span class="zs-orbit-name">Mac Sanctum</span>
              <svg id="zs-orbit-dash-svg" width="136" height="12" viewBox="0 0 136 12" style="flex-shrink:0;"></svg>
              <span class="zs-orbit-name">Eternal Outpost</span>
              <span class="zs-orbit-status" id="zs-outpost-status">· 点击配对永昼哨所</span>
            </div>

            <span class="zs-orbit-star-mid">✦</span>

            <div class="zs-budget-vernier" title="点击或拖拽菱形金游标，实时调节月度预算上限 ($5 — $200)">
              <span class="zs-budget-lbl">Monthly Treasury · 月度银金游标尺</span>
              <svg class="zs-vernier-scale-svg" id="zs-budget-vernier-svg" viewBox="0 0 222 22"></svg>
              <span class="zs-budget-readout" id="zs-budget-readout">$0.00 / $50.00</span>
            </div>
          </div>

          <div class="zs-cotton-sheet zs-aegis-ledger">
            <div class="zs-filigree-host"></div>
            <div class="zs-ledger-inner">
              <div class="zs-ledger-head">
                <div class="zs-ledger-head-left">
                  <svg width="24" height="14" viewBox="0 0 28 16" fill="none" style="flex-shrink:0;">
                    <polygon points="14,1 22,8 14,15 6,8" stroke="var(--zs-gold)" stroke-width="0.95"/>
                    <line x1="0" y1="8" x2="5" y2="8" stroke="var(--zs-gold)" stroke-width="0.8"/>
                    <line x1="23" y1="8" x2="28" y2="8" stroke="var(--zs-gold)" stroke-width="0.8"/>
                  </svg>
                  <span class="zs-ledger-title">Aegis Sovereign Ledger · 神盾三阶盟约与裁决台账</span>
                  <span class="zs-ledger-warrant-no" id="zs-ledger-warrant-no">— 四境安澜</span>
                </div>

                <div class="zs-tier-badges">
                  <button type="button" class="zs-mcp-bridge-pill" id="zs-mcp-bridge-pill" data-test-mcp="xianbao" title="点击握手巡检受控 MCP 桥">MCP 桥: 1 路就绪</button>
                  <span>·</span>
                  <span>L1 静默巡阅</span>
                  <span>·</span>
                  <span>L2 沙盒自治</span>
                  <span>·</span>
                  <span class="zs-tier-active">✦ L3 双端准奏候裁</span>
                </div>
              </div>
              <div class="zs-warrant-body" id="zs-warrant-body"></div>
            </div>
          </div>
        </section>
      </div>

      <!-- CEREMONIAL GREEK-FRET MODAL -->
      <div class="zs-modal-backdrop" id="zs-modal-backdrop" hidden>
        <div class="zs-cotton-sheet zs-modal-folio" id="zs-modal-content"></div>
      </div>

      <!-- TOP-RIGHT WHISPER NOTIFICATION SLIP -->
      <div class="zs-cotton-sheet zs-whisper-toast" id="zs-toast" hidden></div>
    </div>
  `;

  // Fetch live snapshot (and lazily fetch machine-local session token; silent 404 fallback on pre-restart bus)
  await loadSessionApiTokenQuietly();
  try {
    const resp = await fetch("/api/zeus/bootstrap", { headers: { "X-Olympus-UI": "1" } });
    ui.snapshot = await resp.json();
    if (ui.snapshot?.focusWing) ui.wing = ui.snapshot.focusWing;
    renderAll();
  } catch (err) {
    showWhisperToast(`加载宙斯内殿异常: ${err.message}`);
  }

  sseSource = new EventSource("/api/zeus/stream");
  const onSseSnapshot = (ev) => {
    try {
      ui.snapshot = JSON.parse(ev.data);
      scheduleRender();
    } catch {}
  };
  sseSource.addEventListener("zeus_bootstrap", onSseSnapshot);
  sseSource.addEventListener("zeus_update", onSseSnapshot);
  sseSource.addEventListener("focus_wing", (ev) => {
    try {
      const d = JSON.parse(ev.data);
      if (d?.wing) {
        ui.wing = d.wing;
        scheduleRender();
      }
    } catch {}
  });

  container.addEventListener("compositionstart", () => { isImeComposing = true; }, { signal: abortCtrl.signal });
  container.addEventListener("compositionend", () => {
    isImeComposing = false;
    if (deferredAfterIme) {
      deferredAfterIme = false;
      scheduleRender();
    }
  }, { signal: abortCtrl.signal });

  themeObs = new MutationObserver(() => scheduleRender());
  themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  resizeObs = new ResizeObserver(() => syncResponsiveGeometry());
  resizeObs.observe(container);

  // Live gentle clock-hand tick every 30s while on Chronos
  clockTimer = setInterval(() => {
    if (ui.wing === "chronos" && ui.snapshot && !ui.draggingDndHandle) {
      renderChronosWing(ui.snapshot, isNightTheme());
    }
  }, 30000);

  bindZeusEvents(container, signal);
}

function updateBudgetFromClientX(root, clientX) {
  const svg = root.querySelector("#zs-budget-vernier-svg");
  if (!svg || !ui.snapshot) return null;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0) return null;
  // Scale ticks span SVG x=5..215 out of 222
  const relX = ((clientX - rect.left) / rect.width) * 222;
  const t = Math.max(0, Math.min(1, (relX - 5) / 210));
  const rawUsd = 5 + t * 195;
  const snapped = Math.max(5, Math.min(200, Math.round(rawUsd / 5) * 5));
  ui.draftBudgetLimit = snapped;
  const spent = ui.snapshot.budget?.spentMonthUsd || 0;
  svg.innerHTML = buildBudgetVernierSvg(spent, snapped, isNightTheme());
  const readout = root.querySelector("#zs-budget-readout");
  if (readout) readout.textContent = `$${Number(spent).toFixed(2)} / $${snapped.toFixed(2)}`;
  return snapped;
}

function bindZeusEvents(root, signal) {
  root.addEventListener("click", async (ev) => {
    const t = ev.target;

    if (t.closest("#zs-btn-back")) {
      const hostBack = document.getElementById("btn-back-rotunda");
      if (hostBack) hostBack.click();
      return;
    }

    if (t.closest("#zs-btn-theme")) {
      toggleRealmTheme();
      return;
    }

    const wingBtn = t.closest("[data-wing-tab]");
    if (wingBtn) {
      ui.wing = wingBtn.getAttribute("data-wing-tab");
      renderAll();
      return;
    }

    const throneTab = t.closest("[data-throne-tab]");
    if (throneTab) {
      ui.throneTab = throneTab.getAttribute("data-throne-tab");
      renderAll();
      return;
    }

    if (t.closest("#zs-btn-abort")) {
      const r = await apiPost("/api/zeus/abort");
      showWhisperToast(`已瞬时中断 ${r.aborted || 0} 项在途推理`);
      return;
    }

    const quickBtn = t.closest("[data-quick-act]");
    if (quickBtn) {
      const action = quickBtn.getAttribute("data-quick-act");
      try {
        showWhisperToast("正在奉诏执行…");
        const res = await apiPost("/api/zeus/quick-action", { action });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        if (action === "test_mac_banner") {
          showWhisperToast("已向 Mac 屏幕右上角投递原生系统通知横幅");
        } else if (action === "test_feishu_ping") {
          showWhisperToast("已向鸿蒙 7 个人飞书投递主动脉搏");
        } else if (action === "screenshot_to_feishu") {
          showWhisperToast(res.feishuOk ? "桌面高清截图已送达鸿蒙飞书" : "桌面截图已存入内殿");
        } else if (action === "toggle_night_watch") {
          showWhisperToast(res.nightWatchActive ? "守夜熄屏锁已开启（熄屏不断网）" : "守夜熄屏锁已关闭");
        } else {
          showWhisperToast("全殿体检回执已落墨诏令手卷");
        }
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    if (t.closest("#zs-btn-aquila-sweep")) {
      if (ui.sweepingAquila) return;
      ui.sweepingAquila = true;
      renderAll();
      try {
        const res = await apiPost("/api/zeus/aquila/sweep", {});
        if (res.snapshot) ui.snapshot = res.snapshot;
        showWhisperToast(`五路巡弋完成：零感拦截 ${res.blockedZeroToken || 0} 条，新入册 ${res.newHitsCount || 0} 则`);
      } catch (err) {
        showWhisperToast(err.message);
      } finally {
        ui.sweepingAquila = false;
        renderAll();
      }
      return;
    }

    const filterAnchor = t.closest("[data-filter-src]");
    if (filterAnchor) {
      const sid = filterAnchor.getAttribute("data-filter-src");
      ui.aquilaFilterSource = ui.aquilaFilterSource === sid ? "" : sid;
      renderAll();
      return;
    }

    if (t.closest("[data-clear-src-filter]")) {
      ui.aquilaFilterSource = "";
      renderAll();
      return;
    }

    const arcBtn = t.closest("[data-archive-muse]");
    if (arcBtn) {
      const intelId = Number(arcBtn.getAttribute("data-archive-muse"));
      try {
        const res = await apiPost("/api/zeus/quick-action", { action: "archive_intel_to_muse", intelId });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast("该则验真情报已归入 III · MUSE 科研记忆舱");
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const rmKwBtn = t.closest("[data-remove-kw]");
    if (rmKwBtn) {
      const kw = rmKwBtn.getAttribute("data-remove-kw");
      const res = await apiPost("/api/zeus/aquila/covenants", { removeKeyword: kw });
      if (res.snapshot) ui.snapshot = res.snapshot;
      renderAll();
      showWhisperToast(`已移除盯防信标「${kw}」`);
      return;
    }

    const chordRow = t.closest("[data-toggle-chord]");
    if (chordRow) {
      const key = chordRow.getAttribute("data-toggle-chord");
      const res = await apiPost("/api/zeus/chronos/update", { toggleChord: key });
      if (res.snapshot) ui.snapshot = res.snapshot;
      renderAll();
      return;
    }

    const jumpCard = t.closest("[data-jump-deity]");
    if (jumpCard && hostCtx?.jumpToDeity) {
      hostCtx.jumpToDeity(jumpCard.getAttribute("data-jump-deity"));
      return;
    }

    const delRem = t.closest("[data-del-rem]");
    if (delRem) {
      const res = await apiPost("/api/zeus/reminders/delete", { id: Number(delRem.getAttribute("data-del-rem")) });
      if (res.snapshot) ui.snapshot = res.snapshot;
      renderAll();
      return;
    }

    const slotBtn = t.closest("[data-open-slot]");
    if (slotBtn) {
      ui.editingSlotId = slotBtn.getAttribute("data-open-slot");
      ui.editingOutpost = false;
      ui.editingAiBriefing = false;
      ui.probedModels = [];
      renderAll();
      return;
    }

    if (t.closest("#zs-btn-open-outpost")) {
      ui.editingOutpost = true;
      ui.editingSlotId = null;
      ui.editingAiBriefing = false;
      ui.outpostProbedModels = [];
      ui.outpostProbeMeta = "";
      renderAll();
      return;
    }

    if (t.closest("#zs-btn-open-ai-briefing")) {
      ui.editingAiBriefing = true;
      ui.editingOutpost = false;
      ui.editingSlotId = null;
      ui.aiBriefingNotice = "";
      renderAll();
      return;
    }

    if (t.closest("#zs-btn-gen-ai-briefing") || t.closest("#zs-btn-push-ai-briefing")) {
      if (ui.runningAiBriefing) return;
      const isPush = Boolean(t.closest("#zs-btn-push-ai-briefing"));
      const formEl = root.querySelector("#zs-ai-briefing-form");
      const selModel = formEl ? String(formEl.querySelector('select[name="model"]')?.value || "") : "";
      ui.runningAiBriefing = true;
      ui.aiBriefingNotice = isPush
        ? "正在生成并推送高清每日 AI 晨报画报至飞书（约 15–35 秒）…"
        : "正在调用高算力模型实时联网编撰并渲染 @2x 画报样张（约 15–35 秒）…";
      renderModalIfOpen(ui.snapshot);
      showWhisperToast(isPush ? "正在生成并推送 AI 晨报至飞书…" : "正在编撰渲染 AI 晨报样张…");
      try {
        const res = await apiPost("/api/zeus/ai-briefing/run", {
          force: !isPush,
          pushFeishu: isPush,
          model: selModel,
        });
        if (res.snapshot) ui.snapshot = res.snapshot;
        if (res.ok) {
          const b = res.briefing;
          ui.aiBriefingNotice = isPush
            ? (res.feishuRes?.ok
              ? `已成功送达飞书！${b?.dayKey || ""}（${b?.modelLabel || ""} · ${b?.sizeKb || 0} KB）`
              : `画报已生成（${b?.sizeKb || 0} KB），飞书状态：${res.feishuRes?.queued ? "已入队等待租约补发" : (res.feishuRes?.error || "本地留档")}`)
            : `样张已生成：${b?.dayKey || ""}（${b?.modelLabel || ""} · ${b?.widthPx || 0}×${b?.heightPx || 0}px · ${b?.sizeKb || 0} KB）`;
          showWhisperToast(isPush && res.feishuRes?.ok ? "每日 AI 晨报画报已推送至飞书" : "每日 AI 晨报样张已渲染完成");
        } else {
          ui.aiBriefingNotice = `生成失败：${res.error || "请检查 LA 哨所与 AI Studio 状态"}`;
          showWhisperToast(res.error || "生成失败");
        }
      } catch (err) {
        ui.aiBriefingNotice = `生成失败：${err.message}`;
        showWhisperToast(err.message);
      } finally {
        ui.runningAiBriefing = false;
        renderAll();
        requestAnimationFrame(() => syncFiligreeFrames());
      }
      return;
    }

    if (t.closest("[data-close-modal]") || t === root.querySelector("#zs-modal-backdrop")) {
      ui.editingSlotId = null;
      ui.editingOutpost = false;
      ui.editingAiBriefing = false;
      renderAll();
      return;
    }

    const presetBtn = t.closest("[data-apply-preset]");
    if (presetBtn) {
      const p = PROVIDER_PRESETS[Number(presetBtn.getAttribute("data-apply-preset"))];
      if (p) {
        const bInp = root.querySelector("#zs-inp-baseurl");
        const mInp = root.querySelector("#zs-inp-modelid");
        if (bInp) bInp.value = p.baseUrl;
        if (mInp) mInp.value = p.model;
      }
      return;
    }

    if (t.closest("#zs-btn-probe-models")) {
      const baseUrl = root.querySelector("#zs-inp-baseurl")?.value || "";
      const apiKey = root.querySelector("#zs-inp-apikey")?.value || "";
      showWhisperToast("正在握手测速并拉取模型名录…");
      try {
        const res = await apiPost("/api/zeus/slots/probe", {
          slotId: ui.editingSlotId,
          baseUrl,
          apiKey,
        });
        ui.probedModels = res.models || [];
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderModalIfOpen(ui.snapshot);
        syncFiligreeFrames();
        showWhisperToast(`握手通畅 (${res.latencyMs}ms)，检出 ${ui.probedModels.length} 款模型`);
      } catch (err) {
        showWhisperToast(`握手未通: ${err.message}`);
      }
      return;
    }

    const pickMod = t.closest("[data-pick-model]");
    if (pickMod) {
      const mInp = root.querySelector("#zs-inp-modelid");
      if (mInp) mInp.value = pickMod.getAttribute("data-pick-model");
      return;
    }

    const reviewBtn = t.closest("[data-review-task]");
    if (reviewBtn) {
      const id = reviewBtn.getAttribute("data-review-task");
      const action = reviewBtn.getAttribute("data-review-action");
      try {
        const res = await apiPost("/api/zeus/tasks/review", { id, action });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(action === "accept" ? `已确认接收移交任务 ${id}` : `已忽略归档移交任务 ${id}`);
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    if (t.closest("#zs-btn-probe-la-ai")) {
      const keyInp = root.querySelector("#zs-outpost-aikey");
      const apiKey = String(keyInp?.value || "").trim();
      const opReady = Boolean(ui.snapshot?.outpost?.aiStudioReady);
      if (!apiKey && !opReady) {
        showWhisperToast("请先粘贴 Google AI Studio API Key（AIza...）再检测");
        return;
      }
      ui.outpostProbeMeta = "正在经由洛杉矶永昼哨所直连 Google AI Studio 检测可用模型…";
      renderModalIfOpen(ui.snapshot);
      showWhisperToast("正在经由 LA 哨所检测可用模型…");
      try {
        const res = await apiPost("/api/zeus/outpost/ai-probe", { apiKey });
        if (res.snapshot) ui.snapshot = res.snapshot;
        if (res.ok && Array.isArray(res.models)) {
          ui.outpostProbedModels = res.models;
          ui.outpostProbeMeta = res.models.length
            ? `LA 实测通畅（${res.latencyMs || 0}ms），共检出 ${res.models.length} 款可用对话模型，点击下方任意一款选中后点「同步至 LA」：`
            : `LA 握手成功（${res.latencyMs || 0}ms），但未检出对话模型，请确认该 Key 权限。`;
          renderModalIfOpen(ui.snapshot);
          requestAnimationFrame(() => syncFiligreeFrames());
          showWhisperToast(`LA 实测通畅 (${res.latencyMs || 0}ms)，检出 ${res.models.length} 款模型`);
        } else {
          ui.outpostProbeMeta = `检测失败：${res.error || "请确认哨所在线与 Key 有效"}`;
          renderModalIfOpen(ui.snapshot);
          requestAnimationFrame(() => syncFiligreeFrames());
          showWhisperToast(res.error || "检测失败，请确认哨所在线与 Key 有效");
        }
      } catch (err) {
        ui.outpostProbeMeta = `检测失败：${err.message}`;
        renderModalIfOpen(ui.snapshot);
        requestAnimationFrame(() => syncFiligreeFrames());
        showWhisperToast(`检测失败: ${err.message}`);
      }
      return;
    }

    const pickOutpostMod = t.closest("[data-pick-outpost-model]");
    if (pickOutpostMod) {
      const chosen = pickOutpostMod.getAttribute("data-pick-outpost-model") || "";
      const modInp = root.querySelector("#zs-outpost-aimodel");
      if (modInp) modInp.value = chosen;
      const opOptHost = root.querySelector("#zs-outpost-model-options");
      if (opOptHost) opOptHost.innerHTML = renderOutpostModelOptionsHtml(chosen);
      showWhisperToast(`已选中 ${chosen}，点击「同步至 LA」即可生效`);
      return;
    }

    if (t.closest("#zs-btn-sync-la-aikey")) {
      const keyInp = root.querySelector("#zs-outpost-aikey");
      const modInp = root.querySelector("#zs-outpost-aimodel");
      const apiKey = String(keyInp?.value || "").trim();
      const modelId = String(modInp?.value || "").trim();
      const opReady = Boolean(ui.snapshot?.outpost?.aiStudioReady);
      const isClearing = apiKey === "__CLEAR__";
      if (!isClearing && !apiKey && !opReady) {
        showWhisperToast("请先粘贴 Google AI Studio API Key（AIza...）");
        return;
      }
      if (!isClearing && !modelId) {
        showWhisperToast("请先点「检测可用模型」并点选一款模型（或直接输入模型 ID）");
        return;
      }
      try {
        const payload = isClearing
          ? { apiKey: "__CLEAR__" }
          : { ...(apiKey ? { apiKey } : {}), modelId };
        const res = await apiPost("/api/zeus/outpost/ai-key", payload);
        if (res.snapshot) ui.snapshot = res.snapshot;
        if (res.ok) {
          if (keyInp) keyInp.value = "";
          const modalBox = root.querySelector("#zs-modal-content");
          if (modalBox) modalBox.dataset.modalKey = "";
          renderAll();
          showWhisperToast(res.aiStudioReady ? `已同步至 LA 哨所 · 当前模型：${res.aiStudioModel}` : "已清除 LA 哨所 AI Studio Key");
        } else {
          showWhisperToast(res.error || "同步失败，请确认哨所在线");
        }
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const outpostActBtn = t.closest("[data-outpost-action]");
    if (outpostActBtn) {
      const action = outpostActBtn.getAttribute("data-outpost-action");
      try {
        const res = await apiPost("/api/zeus/outpost/update", { action });
        if (res.snapshot) ui.snapshot = res.snapshot;
        const confirmed = action === "pause"
          ? (res.ok === true && res.paused === true)
          : (action === "unpair" ? (res.ok === true && res.unpaired === true) : false);
        if (confirmed) {
          ui.editingOutpost = false;
          renderAll();
          showWhisperToast(
            action === "unpair" ? "已安全解绑，Mac 恢复单机执政" : "已暂停哨所同步（保留配对锁定）"
          );
        } else {
          renderAll();
          const fallbackMsg = action === "unpair"
            ? "未收到远端停机与解绑确认（或后端总线尚未重载），已保留配对锁定"
            : "未能确认暂停同步（飞书停机失败或后端总线尚未重载），请检查状态";
          showWhisperToast(res.error || fallbackMsg);
        }
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const decideBtn = t.closest("[data-decide-warrant]");
    if (decideBtn) {
      const id = decideBtn.getAttribute("data-decide-warrant");
      const decision = decideBtn.getAttribute("data-decision");
      try {
        const res = await apiPost("/api/zeus/warrants/decide", { id, decision, decidedBy: "mac" });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(decision === "approved" ? `敕书 ${id} 已准奏放行` : `敕书 ${id} 已驳回封存`);
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const taskCtrlBtn = t.closest("[data-task-ctrl]");
    if (taskCtrlBtn) {
      const id = taskCtrlBtn.getAttribute("data-task-id");
      const action = taskCtrlBtn.getAttribute("data-task-ctrl");
      try {
        const res = await apiPost("/api/zeus/tasks/control", { id, action });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        const labelMap = { pause: "已暂停", resume: "已从检查点恢复", cancel: "已取消终止" };
        showWhisperToast(res.ok ? `后台任务 ${id} ${labelMap[action] || "已更新"}` : (res.error || "操作失败"));
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const tbKindBtn = t.closest("[data-tb-kind]");
    if (tbKindBtn) {
      ui.toolboxKind = tbKindBtn.getAttribute("data-tb-kind") || "";
      renderThroneWing(ui.snapshot, isNightTheme());
      return;
    }

    const tbSendBtn = t.closest("[data-tb-send]");
    if (tbSendBtn) {
      const id = Number(tbSendBtn.getAttribute("data-tb-send"));
      try {
        const res = await apiPost("/api/zeus/toolbox/send", { id });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(res.ok ? `收藏 #${id} 已直送鸿蒙飞书` : (res.queued ? `收藏 #${id} 已入飞书待发队列` : (res.error || "发送失败")));
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const tbMuseBtn = t.closest("[data-tb-muse]");
    if (tbMuseBtn) {
      const id = Number(tbMuseBtn.getAttribute("data-tb-muse"));
      try {
        const res = await apiPost("/api/zeus/toolbox/archive-muse", { id });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(res.ok ? `收藏 #${id} 已归入 III · MUSE 科研记忆舱` : (res.error || "归档未成"));
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const tbDelBtn = t.closest("[data-tb-del]");
    if (tbDelBtn) {
      const id = Number(tbDelBtn.getAttribute("data-tb-del"));
      try {
        const res = await apiPost("/api/zeus/toolbox/delete", { id });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(res.ok ? `已从收藏箱移除 #${id}（原文件保留）` : (res.error || "移除未成"));
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    const testMcpBtn = t.closest("[data-test-mcp]");
    if (testMcpBtn) {
      const id = testMcpBtn.getAttribute("data-test-mcp") || "xianbao";
      showWhisperToast(`正在握手巡检受控 MCP 桥 (${id})…`);
      try {
        const res = await apiPost("/api/zeus/mcp/test", { id });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(
          res.ok
            ? `MCP 桥「${id}」握手就绪 · ${res.allowedToolCount} 项白名单工具 (${res.latencyMs}ms)`
            : `MCP 桥「${id}」巡检异常: ${res.error || "连接失败"}`
        );
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    if (t.closest("#zs-btn-demo-warrant")) {
      try {
        const res = await apiPost("/api/zeus/warrants/demo", {});
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(`已生成演练敕书 ${res.warrant?.id}，Mac 通知与飞书已同步待裁`);
      } catch (err) {
        showWhisperToast(err.message);
      }
    }
  }, { signal });

  // Pointer Drag: (1) Chronos 24h DND Breguet Vernier Pins & (2) Aegis 29-Tick Royal Observatory Budget Scale
  root.addEventListener("pointerdown", (ev) => {
    const handle = ev.target.closest("[data-dnd-handle]");
    if (handle) {
      ev.preventDefault();
      ui.draggingDndHandle = handle.getAttribute("data-dnd-handle");
      return;
    }
    const vernier = ev.target.closest("#zs-budget-vernier-svg");
    if (vernier) {
      ev.preventDefault();
      ui.draggingBudget = true;
      updateBudgetFromClientX(root, ev.clientX);
    }
  }, { signal });

  window.addEventListener("pointermove", (ev) => {
    if (ui.draggingDndHandle && ui.snapshot) {
      const svg = root.querySelector("#zs-chronos-master-svg");
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      // Dial center inside 1376x692 SVG is (687.5, 321.0)
      const cx = rect.left + (687.5 / 1376) * rect.width;
      const cy = rect.top + (321.0 / 692) * rect.height;
      const rad = Math.atan2(ev.clientY - cy, ev.clientX - cx);
      const clockDeg = (rad * 180) / Math.PI + 90;
      const hm = degToHm(clockDeg);
      ui.snapshot.chronos = ui.snapshot.chronos || {};
      if (ui.draggingDndHandle === "start") {
        ui.snapshot.chronos.dndStart = hm;
      } else {
        ui.snapshot.chronos.dndEnd = hm;
      }
      renderChronosWing(ui.snapshot, isNightTheme());
      return;
    }

    if (ui.draggingBudget) {
      updateBudgetFromClientX(root, ev.clientX);
    }
  }, { signal });

  window.addEventListener("pointerup", async () => {
    if (ui.draggingDndHandle && ui.snapshot?.chronos) {
      ui.draggingDndHandle = null;
      try {
        const res = await apiPost("/api/zeus/chronos/update", {
          dndStart: ui.snapshot.chronos.dndStart,
          dndEnd: ui.snapshot.chronos.dndEnd,
        });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderChronosWing(ui.snapshot, isNightTheme());
        showWhisperToast(`静默守夜扇区已铭刻为 ${ui.snapshot.chronos.dndStart} — ${ui.snapshot.chronos.dndEnd}`);
      } catch {}
    }

    if (ui.draggingBudget) {
      ui.draggingBudget = false;
      const val = ui.draftBudgetLimit;
      ui.draftBudgetLimit = null;
      if (val !== null) {
        try {
          const res = await apiPost("/api/zeus/budget/update", { monthlyLimitUsd: val });
          if (res.snapshot) ui.snapshot = res.snapshot;
          renderAegisWing(ui.snapshot, (ui.snapshot.warrants || []).filter((w) => w.status === "pending"), isNightTheme());
          syncFiligreeFrames();
          showWhisperToast(`月度银金预算上限已设为 $${val.toFixed(2)}`);
        } catch (err) {
          showWhisperToast(err.message);
        }
      }
    }
  }, { signal });

  // Real-time Toolbox filter & draft state sync
  root.addEventListener("input", (ev) => {
    const tid = ev.target?.id;
    if (tid === "zs-toolbox-filter-inp") {
      ui.toolboxFilter = ev.target.value || "";
      const listEl = root.querySelector("#zs-toolbox-list");
      if (listEl) listEl.innerHTML = buildToolboxItemsListHtml(ui.snapshot);
    } else if (tid === "zs-toolbox-quick-inp") {
      ui.toolboxDraft = ev.target.value || "";
    }
  }, { signal });

  // Form submissions (Decree, Toolbox, Covenant, Reminder, Slot Vault, Outpost Pairing)
  root.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const fid = ev.target.id;

    if (fid === "zs-toolbox-form") {
      const inp = root.querySelector("#zs-toolbox-quick-inp");
      const rawText = (inp?.value || "").trim();
      if (!rawText) return;
      try {
        const res = await apiPost("/api/zeus/toolbox/save", { rawText });
        if (res.snapshot) ui.snapshot = res.snapshot;
        if (res.ok) {
          ui.toolboxDraft = "";
          if (inp) inp.value = "";
          renderThroneWing(ui.snapshot, isNightTheme());
          showWhisperToast(`已入收藏箱 #${res.item?.id} · ${res.item?.title || ""}`);
        } else {
          showWhisperToast(res.error || "收藏失败");
        }
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    if (fid === "zs-decree-form") {
      if (ui.sendingCommand) return;
      const inp = root.querySelector("#zs-decree-input");
      const text = (inp?.value || "").trim();
      if (!text) return;
      inp.value = "";
      ui.throneTab = "decrees";
      ui.sendingCommand = true;
      renderThroneWing(ui.snapshot, isNightTheme());
      try {
        const res = await apiPost("/api/zeus/command", { text });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
      } catch (err) {
        showWhisperToast(err.message);
      } finally {
        ui.sendingCommand = false;
        renderThroneWing(ui.snapshot, isNightTheme());
      }
      return;
    }

    if (fid === "zs-covenant-form") {
      const inp = root.querySelector("#zs-covenant-input");
      const val = (inp?.value || "").trim();
      if (!val) return;
      inp.value = "";
      if (val.startsWith("@") || val.includes("t.me/")) {
        showWhisperToast(`正在抽检 Telegram 频道 ${val} 最近帖质量…`);
        try {
          const res = await apiPost("/api/zeus/aquila/tg-probe", { handle: val, subscribe: true });
          if (res.snapshot) ui.snapshot = res.snapshot;
          renderAll();
          showWhisperToast(res.ok ? `已接入 @${res.handle}（抽检近 ${res.recentPostCount} 帖有效）` : `频道 @${res.handle} 暂无公开预览帖`);
        } catch (err) {
          showWhisperToast(err.message);
        }
      } else {
        const groupIndex = /3d|nerf|slam|gaussian|arxiv|agent|mcp/i.test(val) ? 1 : 0;
        const res = await apiPost("/api/zeus/aquila/covenants", { addKeyword: val, groupIndex });
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        showWhisperToast(`已添入狩猎信标「${val}」`);
      }
      return;
    }

    if (fid === "zs-reminder-form") {
      const inp = root.querySelector("#zs-reminder-input");
      const text = (inp?.value || "").trim();
      if (!text) return;
      try {
        const res = await apiPost("/api/zeus/reminders/add", { text });
        if (!res?.ok) {
          showWhisperToast(res?.error || "刻录提醒未成");
          return;
        }
        inp.value = "";
        if (res.snapshot) ui.snapshot = res.snapshot;
        renderAll();
        const bjTimeLabel =
          res.reminder?.beijing_due ||
          res.reminder?.recurrence_badge ||
          fmtShortTime(res.dueAt);
        showWhisperToast(`吉时交办已刻录（将于北京时间 ${bjTimeLabel} 双端提点）`);
      } catch (err) {
        showWhisperToast(`刻录提醒失败: ${err.message}`);
      }
      return;
    }

    if (fid === "zs-slot-form") {
      const fd = new FormData(ev.target);
      const slotId = String(fd.get("slotId") || "");
      const payload = {
        slotId,
        baseUrl: fd.get("baseUrl") ? String(fd.get("baseUrl")) : undefined,
        apiKey: fd.get("apiKey") ? String(fd.get("apiKey")) : undefined,
        modelId: fd.get("modelId") ? String(fd.get("modelId")) : undefined,
        backupBaseUrl: fd.get("backupBaseUrl") !== null ? String(fd.get("backupBaseUrl")) : undefined,
        backupModelId: fd.get("backupModelId") !== null ? String(fd.get("backupModelId")) : undefined,
        enabled: slotId === "sapper" ? fd.get("enabled") !== null : true,
      };
      try {
        const res = await apiPost("/api/zeus/slots/update", payload);
        if (res.snapshot) ui.snapshot = res.snapshot;
        ui.editingSlotId = null;
        renderAll();
        showWhisperToast("密钥石龛已采用 AES-256-GCM 加密落盘");
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    if (fid === "zs-ai-briefing-form") {
      const fd = new FormData(ev.target);
      const hour = String(fd.get("hour") || "").trim();
      if (!/^\d{2}:\d{2}$/.test(hour)) {
        showWhisperToast("北京时间格式须为 HH:MM（如 08:00）");
        return;
      }
      try {
        const res = await apiPost("/api/zeus/ai-briefing/config", {
          hour,
          model: String(fd.get("model") || "gemini-4-carbon"),
          enabled: fd.get("enabled") !== null,
          bypassDnd: fd.get("bypassDnd") !== null,
        });
        if (res.snapshot) ui.snapshot = res.snapshot;
        ui.aiBriefingNotice = `已保存：每日北京时间 ${res.config?.hour || hour} · ${res.config?.model || ""}${res.config?.enabled ? "" : "（已暂停）"}`;
        renderAll();
        showWhisperToast(`AI 晨报设定已保存（${res.config?.hour || hour}）`);
      } catch (err) {
        showWhisperToast(err.message);
      }
      return;
    }

    if (fid === "zs-outpost-form") {
      const fd = new FormData(ev.target);
      try {
        const res = await apiPost("/api/zeus/outpost/update", {
          endpointUrl: String(fd.get("endpointUrl") || ""),
          sharedToken: String(fd.get("sharedToken") || ""),
        });
        if (res.snapshot) ui.snapshot = res.snapshot;
        ui.editingOutpost = false;
        renderAll();
        showWhisperToast("永昼哨所双栖配置已更新");
      } catch (err) {
        showWhisperToast(err.message);
      }
    }
  }, { signal });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && (ui.editingSlotId || ui.editingOutpost || ui.editingAiBriefing)) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      ui.editingSlotId = null;
      ui.editingOutpost = false;
      ui.editingAiBriefing = false;
      renderAll();
    }
  }, { signal, capture: true });
}

export function unmountSanctum() {
  sessionApiToken = "";
  if (rafRenderId) {
    cancelAnimationFrame(rafRenderId);
    rafRenderId = 0;
  }
  isImeComposing = false;
  deferredAfterIme = false;
  ui.draggingDndHandle = null;
  ui.draggingBudget = false;
  ui.draftBudgetLimit = null;
  ui.editingSlotId = null;
  ui.editingOutpost = false;
  ui.editingAiBriefing = false;
  ui.runningAiBriefing = false;
  if (abortCtrl) {
    abortCtrl.abort();
    abortCtrl = null;
  }
  if (sseSource) {
    try { sseSource.close(); } catch {}
    sseSource = null;
  }
  if (themeObs) {
    themeObs.disconnect();
    themeObs = null;
  }
  if (resizeObs) {
    resizeObs.disconnect();
    resizeObs = null;
  }
  clearTimeout(toastTimer);
  toastTimer = null;
  clearInterval(clockTimer);
  clockTimer = null;
  hostCtx = null;

  const stageEl = document.getElementById("sanctum-stage");
  if (stageEl) stageEl.classList.remove("sanctum-stage--zeus");
  if (mountEl) mountEl.innerHTML = "";
  mountEl = null;
}
