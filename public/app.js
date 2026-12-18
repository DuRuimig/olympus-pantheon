/**
 * OLYMPUS · 万神总殿 — Unified 360° Spatial Client (v2.2)
 * - Zero DOM hitbox rectangles: analytical 3D ray-picking + shader light-slit hover breath
 * - Zero-GC Retina 2x <canvas> Watchmaker Astrolabe Vernier with intaglio engraved metal bevel
 * - Clean architectural chiaroscuro Awakening Ceremony (zero dashed CSS circle overlays)
 */

import { PantheonRotundaGL } from "./rotunda-gl.js";

const PANINI_F = 988.2;
const PANINI_K = 2.15;
const AST_Y_OFFSET = 600; // Local top of the 1376x168 astrolabe canvas

function angleToAstrolabeX(relDeg) {
  const clamped = Math.max(-78, Math.min(78, relDeg));
  const rad = (clamped * Math.PI) / 180;
  return 688 + PANINI_F * Math.tan(rad / PANINI_K);
}

function compactHomePath(p) {
  if (!p || typeof p !== "string") return p;
  return p.replace(/^\/Users\/[^/]+\//, "~/");
}

const FILIGREE_CRESTS = {
  zeus: `
    <svg viewBox="0 0 96 96" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="48" cy="48" r="42" />
      <circle cx="48" cy="48" r="37" stroke-dasharray="2 4.2" />
      <circle cx="48" cy="48" r="13" />
      <path d="M48 11v7M48 78v7M11 48h7M78 48h7" />
      <path d="M22 22l26 26 26-26M24 74l24-26 24 26" />
      <path d="M45 36L16 20c3 11 9 19 20 24l-14 4c7 4 14 5 22 3" />
      <path d="M51 36l29-16c-3 11-9 19-20 24l14 4c-7 4-14 5-22 3" />
      <path d="M48 26l-3 14h6l-3 30" />
    </svg>`,
  hermes: `
    <svg viewBox="0 0 96 96" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="48" cy="48" r="42" />
      <ellipse cx="48" cy="48" rx="26" ry="42" opacity="0.65" />
      <ellipse cx="48" cy="48" rx="42" ry="16" opacity="0.65" />
      <line x1="48" y1="14" x2="48" y2="82" />
      <circle cx="48" cy="17" r="3.2" />
      <path d="M45 26C31 18 22 19 15 26c8 2 15 5 24 6M51 26c14-8 23-7 30 0-8 2-15 5-24 6" />
      <path d="M39 36c0-5 18-5 18 3s-18 8-18 16 18 8 18 16" />
      <path d="M57 36c0-5-18-5-18 3s18 8 18 16-18 8-18 16" />
    </svg>`,
  muse: `
    <svg viewBox="0 0 96 96" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="48" cy="48" r="42" />
      <circle cx="48" cy="48" r="36" opacity="0.55" />
      <path d="M32 28c-6 10-4 26 5 34h22c9-8 11-24 5-34" />
      <line x1="30" y1="28" x2="66" y2="28" />
      <path d="M34 62l-3 10h34l-3-10" />
      <line x1="41" y1="28" x2="41" y2="62" />
      <line x1="48" y1="28" x2="48" y2="62" />
      <line x1="55" y1="28" x2="55" y2="62" />
      <path d="M22 52c4 14 14 23 26 23s22-9 26-23" stroke-dasharray="2.5 3.5" />
      <circle cx="48" cy="16" r="1.4" fill="currentColor" />
      <circle cx="33" cy="19" r="1.2" fill="currentColor" />
      <circle cx="63" cy="19" r="1.2" fill="currentColor" />
    </svg>`,
  artemis: `
    <svg viewBox="0 0 96 96" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="48" cy="48" r="42" />
      <circle cx="48" cy="48" r="36" stroke-dasharray="1.8 4" />
      <path d="M44 19a29 29 0 1 0 0 58 23 23 0 1 1 0-58z" />
      <path d="M50 22c13 8 19 17 19 26s-6 18-19 26" />
      <line x1="50" y1="22" x2="50" y2="74" opacity="0.7" />
      <line x1="25" y1="48" x2="73" y2="48" />
      <path d="M68 44l5 4-5 4M25 45l4 3-4 3" />
      <path d="M48 39v18M43 48h10" />
    </svg>`,
};

const THEME_GLYPHS = {
  day: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.25">
    <circle cx="10" cy="10" r="3.8" />
    <path d="M10 2.2v2.2M10 15.6v2.2M2.2 10h2.2M15.6 10h2.2M4.5 4.5l1.6 1.6M13.9 13.9l1.6 1.6M15.5 4.5l-1.6 1.6M6.1 13.9l-1.6 1.6" />
  </svg>`,
  night: `<svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.25">
    <path d="M13.8 3.2a6.8 6.8 0 1 0 3 12.2A5.8 5.8 0 0 1 13.8 3.2z" />
    <circle cx="14.5" cy="6.2" r="0.8" fill="currentColor" />
  </svg>`,
};

function astrolabeOuterY(x) {
  const dx = (x - 688) / 338;
  return 619.5 + 37.5 * dx * dx;
}

function astrolabeInnerY(x) {
  const dx = (x - 688) / 338;
  return 673.5 + 43.0 * dx * dx;
}

function astrolabePoint(x, t) {
  return astrolabeOuterY(x) * (1 - t) + astrolabeInnerY(x) * t;
}

function astrolabeSlope(x, t) {
  const k = 37.5 * (1 - t) + 43.0 * t;
  return (2 * k * (x - 688)) / (338 * 338);
}

function wrapAngle360(deg) {
  return ((deg % 360) + 360) % 360;
}

function shortestAngleDiff(target, current) {
  let d = ((target - current + 540) % 360) - 180;
  if (d === -180) d = 180;
  return d;
}

function easeOutQuart(t) {
  return 1 - Math.pow(1 - t, 4);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

const app = {
  bootstrap: null,
  deities: [],
  theme: "day",
  nightMix: 0,
  targetNightMix: 0,
  stage: "rotunda",
  activeSanctumId: null,

  theta: 0,
  targetTheta: 0,
  velocity: 0,
  wheelTracking: false,
  snapTimer: null,

  isDragging: false,
  dragMovedPx: 0,
  dragLastX: 0,
  dragVelocityDeg: 0,
  dragLastTs: 0,
  downDoorBay: -1,
  downZone: null,

  // 3D door & zenith Oculus hover states (zero HTML outline!)
  hoveredBay: -1,
  doorHover: 0,
  targetDoorHover: 0,
  oculusHover: 0,
  targetOculusHover: 0,

  awakeningActive: false,
  awakeningStartTs: 0,
  awakeningBaseTheta: 0,

  portalStartTs: 0,
  rafId: null,
  whisperTimer: null,
  rotundaGL: null,

  astCtx: null,
  astClipPath: null,
  astBaselinePath: null,
  astEdgeGrad: null,
};

const dom = {
  rotundaStage: document.getElementById("rotunda-stage"),
  glCanvas: document.getElementById("rotunda-gl-canvas"),
  rotundaHudFrame: document.getElementById("rotunda-hud-frame"),
  astrolabeAssembly: document.getElementById("astrolabe-assembly"),
  astrolabeCanvas: document.getElementById("astrolabe-canvas"),
  rotundaThemeSeal: document.getElementById("rotunda-theme-seal"),
  sealedWhisper: document.getElementById("sealed-whisper"),

  sanctumStage: document.getElementById("sanctum-stage"),
  btnBackRotunda: document.getElementById("btn-back-rotunda"),
  sanctumHeaderCrest: document.getElementById("sanctum-header-crest"),
  sanctumHeaderTitle: document.getElementById("sanctum-header-title"),
  hestiaLampText: document.getElementById("hestia-lamp-text"),
  sanctumThemeBtn: document.getElementById("sanctum-theme-btn"),
  sanctumThemeGlyph: document.getElementById("sanctum-theme-glyph"),
  sanctumThemeLabel: document.getElementById("sanctum-theme-label"),

  steleLatin: document.getElementById("stele-latin"),
  stelePhase: document.getElementById("stele-phase"),
  steleCrestLabel: document.getElementById("stele-crest-label"),
  steleHeadingZh: document.getElementById("stele-heading-zh"),
  steleSummary: document.getElementById("stele-summary"),
  steleLargeCrest: document.getElementById("stele-large-crest"),
  steleProtocolUri: document.getElementById("stele-protocol-uri"),
  pillarsGrid: document.getElementById("sanctum-pillars-grid"),
  packLoadBadge: document.getElementById("pack-load-badge"),
  deityProbeList: document.getElementById("deity-probe-list"),
  deityProbeNote: document.getElementById("deity-probe-note"),
  hestiaTelemetryList: document.getElementById("hestia-telemetry-list"),
  pantheonStrip: document.getElementById("sanctum-pantheon-strip"),
  btnTriggerGc: document.getElementById("btn-trigger-gc"),
  sanctumCustomMount: document.getElementById("sanctum-custom-mount"),
  sanctumDefaultShell: document.getElementById("sanctum-default-shell"),
};

const CUSTOM_SANCTUM_LOADERS = {
  zeus: () => import("/sanctums/zeus.js"),
  hermes: () => import("/sanctums/hermes.js"),
  muse: () => import("/sanctums/muse.js"),
};
let activeCustomSanctumModule = null;
let customMountToken = 0;

// Precompute Retina 2x Astrolabe Canvas clip & baseline Path2D once (0 allocations per frame)
function initAstrolabeCanvas() {
  const ctx = dom.astrolabeCanvas.getContext("2d");
  app.astCtx = ctx;

  const xs = [];
  for (let x = 20; x <= 1356; x += 12) xs.push(x);

  const clip = new Path2D();
  xs.forEach((x, i) => {
    const y = astrolabePoint(x, 0.08) - AST_Y_OFFSET;
    if (i === 0) clip.moveTo(x, y);
    else clip.lineTo(x, y);
  });
  for (let i = xs.length - 1; i >= 0; i--) {
    const x = xs[i];
    clip.lineTo(x, astrolabePoint(x, 0.92) - AST_Y_OFFSET);
  }
  clip.closePath();
  app.astClipPath = clip;

  const base = new Path2D();
  xs.forEach((x, i) => {
    const y = astrolabePoint(x, 0.58) - AST_Y_OFFSET;
    if (i === 0) base.moveTo(x, y);
    else base.lineTo(x, y);
  });
  app.astBaselinePath = base;

  const grad = ctx.createLinearGradient(0, 0, 1376, 0);
  grad.addColorStop(0.0, "rgba(0,0,0,0)");
  grad.addColorStop(0.09, "rgba(0,0,0,0.82)");
  grad.addColorStop(0.5, "rgba(0,0,0,1)");
  grad.addColorStop(0.91, "rgba(0,0,0,0.82)");
  grad.addColorStop(1.0, "rgba(0,0,0,0)");
  app.astEdgeGrad = grad;
}

// Zero-GC Retina 2x Watchmaker Astrolabe Vernier Renderer with Intaglio Metal Engraving Bevel
function renderAstrolabeVernier(thetaDeg) {
  const ctx = app.astCtx;
  if (!ctx) return;

  ctx.save();
  ctx.setTransform(2, 0, 0, 2, 0, 0); // 2x Retina coordinate scale (1376 x 168 logical)
  ctx.clearRect(0, 0, 1376, 168);

  ctx.clip(app.astClipPath);

  const isNight = app.nightMix > 0.5;
  const inkBase = isNight ? "16, 20, 25" : "24, 31, 39";
  const bevelLight = isNight ? "rgba(255, 255, 255, 0.24)" : "rgba(255, 255, 255, 0.42)";

  // 1. Engraved curved baseline groove
  ctx.strokeStyle = `rgba(${inkBase}, 0.46)`;
  ctx.lineWidth = 0.85;
  ctx.shadowColor = bevelLight;
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0.65;
  ctx.stroke(app.astBaselinePath);

  // 2. Center 0° reference hairline below baseline (no top triangle pip colliding with letters!)
  const yZeroBase = astrolabePoint(688, 0.58) - AST_Y_OFFSET;
  ctx.beginPath();
  ctx.moveTo(688, yZeroBase);
  ctx.lineTo(688, yZeroBase + 6.5);
  ctx.strokeStyle = `rgba(${inkBase}, 0.85)`;
  ctx.lineWidth = 1.2;
  ctx.stroke();

  const startDeg = Math.floor(thetaDeg - 72);
  const endDeg = Math.ceil(thetaDeg + 72);

  ctx.lineCap = "round";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";

  for (let d = startDeg; d <= endDeg; d++) {
    const rel = d - thetaDeg;
    const x = angleToAstrolabeX(rel);
    if (x < 44 || x > 1332) continue;
    const yBase = astrolabePoint(x, 0.58) - AST_Y_OFFSET;
    if (yBase > 165) continue;

    const normDeg = wrapAngle360(d);
    const distToNearestBayDeg = Math.abs(((normDeg + 22.5) % 45) - 22.5);
    const cartoucheFade =
      distToNearestBayDeg < 8.6 ? 0 : distToNearestBayDeg < 10.8 ? (distToNearestBayDeg - 8.6) / 2.2 : 1;

    const isBay = normDeg % 45 === 0;
    const isMajor = normDeg % 15 === 0;
    const isMed = normDeg % 5 === 0;

    const slope = astrolabeSlope(x, 0.58);
    const invLen = 1 / Math.hypot(slope, 1);
    const ux = slope * invLen;
    const uy = -1 * invLen;
    const bandH = astrolabeInnerY(x) - astrolabeOuterY(x);

    if (cartoucheFade > 0.02) {
      let tickLen = bandH * 0.135;
      let lw = 0.72;
      let alpha = 0.56 * cartoucheFade;
      if (isMajor) {
        tickLen = bandH * 0.295;
        lw = 1.15;
        alpha = 0.92 * cartoucheFade;
      } else if (isMed) {
        tickLen = bandH * 0.21;
        lw = 0.92;
        alpha = 0.78 * cartoucheFade;
      }
      ctx.beginPath();
      ctx.moveTo(x, yBase);
      ctx.lineTo(x + ux * tickLen, yBase + uy * tickLen);
      ctx.lineWidth = lw;
      ctx.strokeStyle = `rgba(${inkBase}, ${alpha.toFixed(3)})`;
      ctx.stroke();
    }

    // Miniature watchmaker degree numbers below baseline
    if (isMajor) {
      const lx = x - ux * (bandH * 0.21);
      const ly = yBase - uy * (bandH * 0.21) + 2.4;
      if (ly < 164) {
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(Math.atan(slope));
        ctx.font = '500 8.1px "SF Mono", "Menlo", ui-monospace, monospace';
        ctx.fillStyle = `rgba(${inkBase}, 0.72)`;
        ctx.fillText(String(normDeg), 0, 0);
        ctx.restore();
      }
    }

    // Engraved Roman Deity Inscription centered comfortably in upper brushed-metal band (t ~ 0.37)
    if (isBay && app.deities.length) {
      const bIdx = Math.round(normDeg / 45) % 8;
      const deity = app.deities[bIdx];
      if (deity) {
        const tx = x + ux * (bandH * 0.205);
        const ty = yBase + uy * (bandH * 0.205) + 1.2;
        const focusOp = Math.max(0.45, 1 - Math.abs(rel) / 68) * 0.92;

        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate(Math.atan(slope));
        ctx.font = '500 17.5px "Palatino", "Baskerville", "Times New Roman", serif';
        if ("letterSpacing" in ctx) {
          ctx.letterSpacing = "2.2px";
        }
        ctx.fillStyle = `rgba(${inkBase}, ${focusOp.toFixed(3)})`;
        ctx.fillText(deity.latin, 0, 0);
        ctx.restore();

        ctx.beginPath();
        ctx.arc(x, yBase, 1.35, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${inkBase}, 0.76)`;
        ctx.fill();
      }
    }
  }

  // Smooth edge vignette fade on left & right astrolabe ends
  ctx.shadowColor = "transparent";
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = app.astEdgeGrad;
  ctx.fillRect(0, 0, 1376, 168);

  ctx.restore();
}

function ensureAnimationLoop() {
  if (app.rafId) return;
  let lastTs = performance.now();

  const frame = (now) => {
    const dt = Math.min(0.032, Math.max(0.001, (now - lastTs) / 1000));
    lastTs = now;
    let keepRunning = false;

    const glState = app.rotundaGL?.state;

    // 1. Theme shader crossfade (240ms)
    if (Math.abs(app.targetNightMix - app.nightMix) > 0.002) {
      const stepMix = dt / 0.22;
      app.nightMix =
        app.targetNightMix > app.nightMix
          ? Math.min(app.targetNightMix, app.nightMix + stepMix)
          : Math.max(app.targetNightMix, app.nightMix - stepMix);
      keepRunning = true;
    } else {
      app.nightMix = app.targetNightMix;
    }

    // 2. Smooth 3D Door & Zenith Oculus Hover Light Response (180ms, zero HTML rectangle!)
    if (Math.abs(app.targetDoorHover - app.doorHover) > 0.004) {
      const stepH = dt / 0.18;
      app.doorHover =
        app.targetDoorHover > app.doorHover
          ? Math.min(app.targetDoorHover, app.doorHover + stepH)
          : Math.max(app.targetDoorHover, app.doorHover - stepH);
      keepRunning = true;
    } else {
      app.doorHover = app.targetDoorHover;
    }

    if (Math.abs(app.targetOculusHover - app.oculusHover) > 0.004) {
      const stepO = dt / 0.18;
      app.oculusHover =
        app.targetOculusHover > app.oculusHover
          ? Math.min(app.targetOculusHover, app.oculusHover + stepO)
          : Math.max(app.targetOculusHover, app.oculusHover - stepO);
      keepRunning = true;
    } else {
      app.oculusHover = app.targetOculusHover;
    }

    // 3. Architectural Chiaroscuro Awakening Ceremony (1.15s, clean & poised)
    if (app.awakeningActive && glState) {
      const elapsed = (now - app.awakeningStartTs) / 1000;
      const dur = 1.15;
      if (elapsed < dur) {
        const t = Math.min(1, elapsed / dur);
        const eLight = easeOutQuart(Math.min(1, elapsed / 0.95));
        const eCam = easeOutQuart(t);
        const eDoor = easeOutQuart(Math.max(0, Math.min(1, (elapsed - 0.12) / 0.95)));
        const eArc = easeOutQuart(Math.max(0, Math.min(1, (elapsed - 0.08) / 0.88)));

        glState.exposure = 0.18 + 0.82 * eLight;
        glState.zoom = 1.035 - 0.035 * eCam;
        glState.awakenOpen = eDoor;
        app.theta = app.awakeningBaseTheta - 15 * (1 - eCam);
        app.targetTheta = app.awakeningBaseTheta;

        dom.astrolabeAssembly.style.opacity = eArc.toFixed(3);
        dom.astrolabeAssembly.style.transform = `translate3d(0, ${((1 - eArc) * 16).toFixed(1)}px, 0)`;
        keepRunning = true;
      } else {
        finishAwakeningImmediate();
      }
    }

    // 4. Portal Walk-In / Walk-Out Spatial Transition (450ms)
    if ((app.stage === "portal-in" || app.stage === "portal-out") && glState) {
      const dur = app.stage === "portal-in" ? 0.45 : 0.40;
      const t = Math.min(1, (now - app.portalStartTs) / (dur * 1000));
      const e = easeInOutCubic(t);
      const p = app.stage === "portal-in" ? e : 1 - e;

      glState.portalPush = p;
      dom.astrolabeAssembly.style.opacity = (1 - p).toFixed(3);
      dom.astrolabeAssembly.style.transform = `translate3d(0, ${(p * 26).toFixed(1)}px, 0)`;

      // Overlap Sanctum reveal at p >= 0.48 so workspace materializes directly out of doorway light with zero blank pause
      if (app.stage === "portal-in" && p >= 0.48 && dom.sanctumStage.hidden) {
        dom.sanctumStage.hidden = false;
        requestAnimationFrame(() => {
          dom.sanctumStage.classList.add("stage--active");
        });
      }

      if (t < 1) {
        keepRunning = true;
      } else if (app.stage === "portal-in") {
        app.stage = "sanctum";
        if (dom.sanctumStage.hidden) {
          dom.sanctumStage.hidden = false;
          dom.sanctumStage.classList.add("stage--active");
        }
      } else {
        app.stage = "rotunda";
        glState.portalPush = 0;
        dom.astrolabeAssembly.style.opacity = "1";
        dom.astrolabeAssembly.style.transform = "translate3d(0, 0, 0)";
      }
    }

    // 5. Continuous 360° Azimuth Rotation Physics
    if (!app.awakeningActive && !app.isDragging && app.stage === "rotunda") {
      if (app.wheelTracking) {
        const alpha = 1 - Math.exp(-dt * 28);
        app.theta += (app.targetTheta - app.theta) * alpha;
        if (Math.abs(app.targetTheta - app.theta) > 0.015) {
          keepRunning = true;
        }
      } else {
        const diff = app.targetTheta - app.theta;
        const stiffness = 44;
        const damping = 13.26;
        const accel = diff * stiffness - app.velocity * damping;
        app.velocity += accel * dt;
        app.theta += app.velocity * dt;

        if (Math.abs(diff) > 0.018 || Math.abs(app.velocity) > 0.04) {
          keepRunning = true;
        } else {
          app.theta = app.targetTheta;
          app.velocity = 0;
          persistFocusedBay();
        }
      }
    } else if (app.isDragging) {
      keepRunning = true;
    }

    if (glState) {
      glState.camTheta = app.theta;
      glState.nightMix = app.nightMix;
      glState.doorHover = app.doorHover;
      glState.oculusHover = app.oculusHover;
      glState.hoverBay = app.hoveredBay;
      if (app.stage !== "sanctum") {
        app.rotundaGL.render();
        renderAstrolabeVernier(app.theta);
      }
    }

    if (keepRunning) {
      app.rafId = requestAnimationFrame(frame);
    } else {
      app.rafId = null;
    }
  };

  app.rafId = requestAnimationFrame(frame);
}

function startAwakeningCeremony(baseTheta) {
  const glState = app.rotundaGL?.state;
  if (!glState) return;
  app.awakeningActive = true;
  app.awakeningStartTs = performance.now();
  app.awakeningBaseTheta = baseTheta;
  app.theta = baseTheta - 15;
  app.targetTheta = baseTheta;

  glState.exposure = 0.18;
  glState.zoom = 1.035;
  glState.awakenOpen = 0.0;
  dom.astrolabeAssembly.style.opacity = "0";
  dom.astrolabeAssembly.style.transform = "translate3d(0, 16px, 0)";

  ensureAnimationLoop();
}

function finishAwakeningImmediate() {
  if (!app.awakeningActive) return;
  app.awakeningActive = false;
  const glState = app.rotundaGL?.state;
  if (glState) {
    glState.exposure = 1.0;
    glState.zoom = 1.0;
    glState.awakenOpen = 1.0;
  }
  dom.astrolabeAssembly.style.opacity = "1";
  dom.astrolabeAssembly.style.transform = "translate3d(0, 0, 0)";
}

function scheduleNearestBaySnap(delayMs = 200) {
  clearTimeout(app.snapTimer);
  app.snapTimer = setTimeout(() => {
    app.wheelTracking = false;
    app.targetTheta = Math.round(app.targetTheta / 45) * 45;
    ensureAnimationLoop();
  }, delayMs);
}

function rotateByBays(deltaBays) {
  finishAwakeningImmediate();
  app.wheelTracking = false;
  const baseBay = Math.round(app.targetTheta / 45);
  app.targetTheta = (baseBay + deltaBays) * 45;
  ensureAnimationLoop();
}

function rotateToDeityId(deityId, immediate = false) {
  const target = app.deities.find((d) => d.id === deityId);
  if (!target) return;
  const currentNorm = wrapAngle360(app.theta);
  const delta = shortestAngleDiff(target.angle, currentNorm);
  app.targetTheta = app.theta + delta;
  app.wheelTracking = false;

  if (immediate) {
    app.theta = app.targetTheta;
    app.velocity = 0;
    if (app.rotundaGL) {
      app.rotundaGL.state.camTheta = app.theta;
      app.rotundaGL.render();
    }
    renderAstrolabeVernier(app.theta);
  } else {
    finishAwakeningImmediate();
    ensureAnimationLoop();
  }
}

async function persistFocusedBay() {
  if (!app.deities.length) return;
  const bayIdx = Math.round(wrapAngle360(app.theta) / 45) % 8;
  const deity = app.deities[bayIdx];
  if (!deity || (app.bootstrap && app.bootstrap.focusedDeity === deity.id)) return;
  if (app.bootstrap) app.bootstrap.focusedDeity = deity.id;
  try {
    await fetch("/api/olympus/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ focusedDeity: deity.id }),
    });
  } catch {
    // ignore
  }
}

function showSealedWhisper(deity) {
  dom.sealedWhisper.textContent = `${deity.latin} · ${deity.nameZh} — 演进池封印神殿（${deity.domainZh}）`;
  dom.sealedWhisper.classList.add("is-visible");
  clearTimeout(app.whisperTimer);
  app.whisperTimer = setTimeout(() => {
    dom.sealedWhisper.classList.remove("is-visible");
  }, 2200);
}

function applyTheme(theme, syncBackend = false, immediate = false) {
  app.theme = theme === "night" ? "night" : "day";
  app.targetNightMix = app.theme === "night" ? 1 : 0;
  if (immediate) {
    app.nightMix = app.targetNightMix;
    if (app.rotundaGL) app.rotundaGL.state.nightMix = app.nightMix;
  }

  document.documentElement.setAttribute("data-theme", app.theme);
  dom.sanctumThemeGlyph.innerHTML = app.theme === "day" ? THEME_GLYPHS.day : THEME_GLYPHS.night;
  dom.sanctumThemeLabel.textContent = app.theme === "day" ? "白昼 D-01" : "星夜 N-03";

  if (window.webkit?.messageHandlers?.setAppearance) {
    window.webkit.messageHandlers.setAppearance.postMessage(app.theme);
  }

  ensureAnimationLoop();

  if (syncBackend) {
    const curBayIdx = app.deities.length ? Math.round(wrapAngle360(app.theta) / 45) % 8 : -1;
    const curDeityId = curBayIdx >= 0 ? app.deities[curBayIdx]?.id : undefined;
    fetch("/api/olympus/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: app.theme, ...(curDeityId ? { focusedDeity: curDeityId } : {}) }),
    }).catch(() => {});
  }
}

async function enterSanctum(deityId, instant = false) {
  const deity = app.deities.find((d) => d.id === deityId);
  if (!deity) return;

  if (deity.lifecycle !== "active") {
    showSealedWhisper(deity);
    return;
  }

  finishAwakeningImmediate();
  app.targetDoorHover = 0;
  app.doorHover = 0;
  rotateToDeityId(deity.id, true);
  app.activeSanctumId = deity.id;
  window.location.hash = `#sanctum/${deity.id}`;
  populateSanctumStatic(deity);

  if (instant) {
    app.stage = "sanctum";
    if (app.rotundaGL) app.rotundaGL.state.portalPush = 1;
    dom.sanctumStage.hidden = false;
    dom.sanctumStage.classList.add("stage--active");
  } else {
    app.stage = "portal-in";
    app.portalStartTs = performance.now();
    ensureAnimationLoop();
  }

  await loadDeityLazyPack(deity);
}

function returnToRotunda() {
  if (app.stage === "rotunda" || app.stage === "portal-out") return;
  customMountToken += 1;
  if (activeCustomSanctumModule?.unmountSanctum) {
    try { activeCustomSanctumModule.unmountSanctum(); } catch {}
  }
  activeCustomSanctumModule = null;
  const lastId = app.activeSanctumId;
  app.activeSanctumId = null;
  history.replaceState(null, "", "#rotunda");

  if (lastId) rotateToDeityId(lastId, true);

  dom.sanctumStage.classList.remove("stage--active");
  setTimeout(() => {
    dom.sanctumStage.hidden = true;
    app.stage = "portal-out";
    app.portalStartTs = performance.now();
    ensureAnimationLoop();
  }, 160);
}

function populateSanctumStatic(deity) {
  const crestSvg = FILIGREE_CRESTS[deity.crestId] || FILIGREE_CRESTS.zeus;
  dom.sanctumHeaderCrest.innerHTML = crestSvg;
  dom.sanctumHeaderTitle.textContent = deity.sanctumTitle;

  dom.steleLatin.textContent = deity.latin;
  dom.stelePhase.textContent = deity.phaseTag;
  dom.steleCrestLabel.textContent = deity.crestTitle;
  dom.steleHeadingZh.textContent = `${deity.nameZh} · ${deity.domainZh}`;
  dom.steleSummary.textContent = deity.summary;
  dom.steleLargeCrest.innerHTML = crestSvg;
  dom.steleProtocolUri.textContent = `olympus://${deity.id}`;

  const romanNumerals = ["I", "II", "III", "IV"];
  dom.pillarsGrid.innerHTML = (deity.pillars || [])
    .map(
      (p, i) => `
      <article class="pillar-tablet">
        <div class="pillar-top">
          <span class="pillar-index">PILLAR ${romanNumerals[i] || i + 1}</span>
          <span class="pillar-metric">${p.metric}</span>
        </div>
        <div>
          <h4 class="pillar-title">${p.label}</h4>
          <p class="pillar-detail">${p.detail}</p>
        </div>
      </article>`
    )
    .join("");

  renderHestiaPanel();
}

async function loadDeityLazyPack(deity) {
  const myMountToken = ++customMountToken;
  const isCurrentMount = () =>
    myMountToken === customMountToken && app.activeSanctumId === deity.id;

  if (activeCustomSanctumModule?.unmountSanctum) {
    try { activeCustomSanctumModule.unmountSanctum(); } catch {}
  }
  activeCustomSanctumModule = null;

  const customLoader = CUSTOM_SANCTUM_LOADERS[deity.id];
  if (customLoader && dom.sanctumCustomMount && dom.sanctumDefaultShell) {
    dom.sanctumDefaultShell.hidden = true;
    dom.sanctumCustomMount.hidden = false;
    try {
      const mod = await customLoader();
      if (!isCurrentMount()) return;
      activeCustomSanctumModule = mod;
      await mod.mountSanctum(dom.sanctumCustomMount, {
        deity,
        getBootstrap: () => app.bootstrap,
        refreshBootstrap,
        jumpToDeity: (id) => enterSanctum(id, true),
      });
      if (!isCurrentMount()) {
        if (activeCustomSanctumModule === mod) {
          try { mod.unmountSanctum?.(); } catch {}
          activeCustomSanctumModule = null;
        }
        return;
      }
      refreshBootstrap();
      return;
    } catch (err) {
      if (!isCurrentMount()) return;
      console.error("[Olympus] Custom sanctum mount failed, falling back:", err);
      if (activeCustomSanctumModule?.unmountSanctum) {
        try { activeCustomSanctumModule.unmountSanctum(); } catch {}
      }
      activeCustomSanctumModule = null;
      dom.sanctumCustomMount.hidden = true;
      dom.sanctumDefaultShell.hidden = false;
    }
  } else if (dom.sanctumCustomMount && dom.sanctumDefaultShell) {
    dom.sanctumCustomMount.hidden = true;
    dom.sanctumDefaultShell.hidden = false;
  }

  if (!isCurrentMount()) return;
  dom.packLoadBadge.textContent = "总线加载中…";
  dom.packLoadBadge.className = "status-pill status-pill--info";
  try {
    const resp = await fetch(`/api/${deity.id}/status`);
    if (!isCurrentMount()) return;
    const data = await resp.json();
    if (!isCurrentMount()) return;
    dom.packLoadBadge.textContent = `已按需挂载 /api/${deity.id}`;
    dom.packLoadBadge.className = "status-pill status-pill--ok";

    const cells = [
      { k: "模块化路由前缀", v: `/api/${deity.id}/*`, full: `/api/${deity.id}/*` },
      { k: "本机工程资产路径", v: compactHomePath(deity.assetPath) || "总殿原生内置", full: deity.assetPath || "总殿原生内置" },
      { k: "本地目录就绪探针", v: deity.assetPresent ? "已检出 · 完备" : "待初始化" },
      { k: "分殿当前阶段状态", v: data.status || "shell_ready" },
    ];

    if (data.proxyMixedPort || data.proxyGuardPort) {
      cells.push({ k: "混合代理守护端口", v: `127.0.0.1:${data.proxyMixedPort || data.proxyGuardPort}` });
    }
    if (data.feishuWsAllocatedMb) {
      cells.push({ k: "飞书长连接内存配额", v: data.feishuWsAllocatedMb });
    }
    if (data.vaults) {
      cells.push({ k: "物理隔离分舱数", v: `${data.vaults.length} 舱独立管控` });
    }
    if (data.sentinelMode) {
      cells.push({ k: "监控算力驻留点", v: "海外 VPS (本机 0 爬虫)" });
    }

    dom.deityProbeList.innerHTML = cells
      .slice(0, 6)
      .map((c) => `<div class="kv-cell"><span class="kv-label">${c.k}</span><span class="kv-val" title="${c.full || c.v}">${c.v}</span></div>`)
      .join("");
    dom.deityProbeNote.textContent = data.notes || "";

    refreshBootstrap();
  } catch (err) {
    if (!isCurrentMount()) return;
    dom.packLoadBadge.textContent = "探针异常";
    dom.deityProbeNote.textContent = String(err);
  }
}

function renderHestiaPanel() {
  if (!app.bootstrap) return;
  const { hestia, clock } = app.bootstrap;
  dom.hestiaLampText.textContent = `HESTIA · ${hestia.totalSilentMb} / ${hestia.silentBudgetMb} MB`;

  const tzCompact = clock.isDisguised
    ? `${clock.systemLabel} · ${clock.systemTz}`
    : `${clock.systemLabel} (${clock.systemTz})`;

  const cells = [
    { k: "Hestia 守护进程物理内存", v: `${hestia.daemonRssMb} MB (纯 Cocoa · 0 WebKit)` },
    { k: "OlympusBus 控制总线内存", v: `${hestia.busRssMb} MB (0 node_modules)` },
    { k: "后台静默合计占用", v: `${hestia.totalSilentMb} MB / 上限 ${hestia.silentBudgetMb} MB` },
    { k: "已懒加载神明业务包", v: hestia.loadedDeityPacks.length ? hestia.loadedDeityPacks.join(", ") : "0 (按需挂载)" },
    { k: "正常北京时间基准", v: clock.beijingText },
    { k: clock.isDisguised ? "本机时区 (移居伪装态)" : "本机当前系统时区", v: tzCompact },
  ];

  dom.hestiaTelemetryList.innerHTML = cells
    .map((c) => `<div class="kv-cell"><span class="kv-label">${c.k}</span><span class="kv-val" title="${c.v}">${c.v}</span></div>`)
    .join("");

  dom.pantheonStrip.innerHTML = app.deities
    .map((d) => {
      const isCur = d.id === app.activeSanctumId;
      const isSealed = d.lifecycle !== "active";
      return `
        <button
          type="button"
          class="mini-door-chip${isCur ? " is-current" : ""}${isSealed ? " is-sealed" : ""}"
          data-jump-deity="${d.id}"
          title="${isSealed ? `${d.latin} · 封印待点亮` : `切换至 ${d.sanctumTitle}`}"
        >
          <span class="chip-roman">${d.latin}</span>
          <span class="chip-zh">${d.nameZh}${isSealed ? " · 封印" : ""}</span>
        </button>`;
    })
    .join("");
}

async function refreshBootstrap() {
  try {
    const resp = await fetch("/api/olympus/bootstrap");
    const data = await resp.json();
    applyBootstrapData(data, false);
  } catch {
    // ignore
  }
}

function applyBootstrapData(data, isInitial = false) {
  app.bootstrap = data;
  app.deities = data.deities || [];
  if (app.rotundaGL) {
    app.rotundaGL.syncDeities(app.deities);
  }
  applyTheme(data.theme, false, isInitial);

  if (isInitial) {
    const hash = window.location.hash || "";
    const skipIntro = hash.includes("nointro");
    const deepMatch = hash.match(/^#(?:sanctum\/|deity=)?([a-z]+)/);
    const deepDeityId = deepMatch && app.deities.some((d) => d.id === deepMatch[1]) ? deepMatch[1] : null;
    const focusId = deepDeityId || data.focusedDeity || "zeus";
    const targetDeity = app.deities.find((d) => d.id === focusId) || app.deities[0];
    const baseAngle = targetDeity ? targetDeity.angle : 0;

    if (hash.startsWith("#sanctum/") && deepDeityId) {
      rotateToDeityId(deepDeityId, true);
      enterSanctum(deepDeityId, true);
    } else if (skipIntro) {
      rotateToDeityId(focusId, true);
    } else {
      startAwakeningCeremony(baseAngle);
    }

    if (deepDeityId && deepDeityId !== data.focusedDeity) {
      persistFocusedBay();
    }
  } else {
    if (data.focusedDeity && !app.isDragging && !app.wheelTracking && app.deities.length) {
      const curBay = Math.round(wrapAngle360(app.targetTheta) / 45) % 8;
      if (app.deities[curBay]?.id !== data.focusedDeity) {
        rotateToDeityId(data.focusedDeity, document.hidden);
      }
    }
    if (app.stage === "sanctum") {
      renderHestiaPanel();
    } else {
      ensureAnimationLoop();
    }
  }
}

window.olympusNavigate = function (target) {
  if (target === "awakening") {
    if (app.stage === "sanctum") {
      if (activeCustomSanctumModule?.unmountSanctum) {
        try { activeCustomSanctumModule.unmountSanctum(); } catch {}
      }
      activeCustomSanctumModule = null;
      dom.sanctumStage.classList.remove("stage--active");
      dom.sanctumStage.hidden = true;
      app.stage = "rotunda";
      app.activeSanctumId = null;
      if (app.rotundaGL) app.rotundaGL.state.portalPush = 0;
    }
    const bayIdx = app.deities.length ? Math.round(wrapAngle360(app.theta) / 45) % 8 : 0;
    const baseAngle = app.deities[bayIdx]?.angle ?? 0;
    startAwakeningCeremony(baseAngle);
    return;
  }
  if (!target || target === "rotunda" || target === "olympus") {
    returnToRotunda();
    return;
  }
  const found = app.deities.find((d) => d.id === target.toLowerCase());
  if (!found) return;
  if (found.lifecycle === "active") {
    if (app.stage === "sanctum") {
      enterSanctum(found.id, true);
    } else {
      rotateToDeityId(found.id, false);
      setTimeout(() => enterSanctum(found.id, false), 340);
    }
  } else {
    if (app.stage === "sanctum") returnToRotunda();
    rotateToDeityId(found.id, false);
    showSealedWhisper(found);
  }
};

window.olympusSetAngleImmediate = function (deg) {
  finishAwakeningImmediate();
  app.theta = deg;
  app.targetTheta = deg;
  app.velocity = 0;
  if (app.rotundaGL) {
    app.rotundaGL.state.camTheta = deg;
    app.rotundaGL.render();
  }
  renderAstrolabeVernier(deg);
};

function updateHoverFromPointer(clientX, clientY) {
  if (app.stage !== "rotunda" || app.isDragging || !app.rotundaGL || !app.deities.length) {
    app.targetDoorHover = 0;
    app.targetOculusHover = 0;
    dom.rotundaStage.classList.remove("is-door-pointer");
    return;
  }
  const hit = app.rotundaGL.pickDoorAtClientPoint(clientX, clientY);
  if (hit && hit.zone === "oculus") {
    dom.rotundaStage.classList.add("is-door-pointer");
    if (app.targetDoorHover > 0 || app.targetOculusHover < 0.99) {
      app.targetDoorHover = 0;
      app.targetOculusHover = 1;
      ensureAnimationLoop();
    }
    return;
  }
  if (hit && hit.zone === "door") {
    if (app.targetOculusHover > 0) {
      app.targetOculusHover = 0;
      ensureAnimationLoop();
    }
    const deity = app.deities[hit.bayIdx];
    const distFromCenter = Math.abs(shortestAngleDiff(hit.bayIdx * 45, wrapAngle360(app.theta)));
    const isNeighbor = distFromCenter >= 14;
    const isClickable = isNeighbor || (deity && deity.lifecycle === "active");

    dom.rotundaStage.classList.toggle("is-door-pointer", Boolean(isClickable));
    if (deity && deity.lifecycle === "active") {
      if (app.hoveredBay !== hit.bayIdx || app.targetDoorHover < 0.99) {
        app.hoveredBay = hit.bayIdx;
        app.targetDoorHover = 1;
        ensureAnimationLoop();
      }
      return;
    }
  }

  dom.rotundaStage.classList.remove("is-door-pointer");
  if (app.targetDoorHover > 0 || app.targetOculusHover > 0) {
    app.targetDoorHover = 0;
    app.targetOculusHover = 0;
    ensureAnimationLoop();
  }
}

function bindInteractions() {
  window.addEventListener("resize", () => {
    if (app.rotundaGL) {
      app.rotundaGL.resize();
      app.rotundaGL.render();
    }
  });

  document.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const dragRegion = e.target.closest("[data-window-drag='true']");
    if (!dragRegion) return;
    if (
      e.target.closest(
        "button, a, input, textarea, select, label, summary, code, [role='button'], [data-no-drag='true'], .muse-arch-brand, .muse-wings-nav, .muse-arch-tools, .muse-search-wrap, .muse-guard-popover, .muse-search-dropdown"
      )
    ) {
      return;
    }
    if (window.webkit?.messageHandlers?.windowDrag) {
      window.webkit.messageHandlers.windowDrag.postMessage(true);
    }
  });

  // Trackpad two-finger 360° continuous pan
  dom.rotundaStage.addEventListener(
    "wheel",
    (e) => {
      if (app.stage !== "rotunda") return;
      e.preventDefault();
      finishAwakeningImmediate();
      const primaryDelta = Math.abs(e.deltaX) >= Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      app.wheelTracking = true;
      app.velocity = 0;
      app.targetTheta += primaryDelta * 0.115;
      ensureAnimationLoop();
      scheduleNearestBaySnap(210);
    },
    { passive: false }
  );

  // Unified 3D ray-picked pointer drag & door click (zero DOM hitbox rectangles!)
  dom.rotundaStage.addEventListener("pointerdown", (e) => {
    if (app.stage !== "rotunda" || e.button !== 0) return;
    if (e.target.closest("[data-window-drag='true'], #rotunda-theme-seal")) return;
    finishAwakeningImmediate();

    const hit = app.rotundaGL?.pickDoorAtClientPoint(e.clientX, e.clientY);
    app.downZone = hit ? hit.zone : null;
    app.downDoorBay = hit && hit.zone === "door" ? hit.bayIdx : -1;

    app.isDragging = true;
    app.dragMovedPx = 0;
    app.dragLastX = e.clientX;
    app.dragLastTs = performance.now();
    app.dragVelocityDeg = 0;
    app.velocity = 0;
    app.wheelTracking = false;
    clearTimeout(app.snapTimer);
  });

  window.addEventListener("pointermove", (e) => {
    if (!app.isDragging) {
      updateHoverFromPointer(e.clientX, e.clientY);
      return;
    }
    const now = performance.now();
    const dx = e.clientX - app.dragLastX;
    const dt = Math.max(0.004, (now - app.dragLastTs) / 1000);
    app.dragMovedPx += Math.abs(dx);
    if (app.dragMovedPx > 4) {
      dom.rotundaStage.classList.add("is-panning");
    }
    app.dragLastX = e.clientX;
    app.dragLastTs = now;

    const frameScale = Math.max(0.5, window.innerHeight / 768);
    const dDeg = -dx / (9.68 * frameScale);
    app.theta += dDeg;
    app.targetTheta = app.theta;
    app.dragVelocityDeg = 0.7 * app.dragVelocityDeg + 0.3 * (dDeg / dt);
    ensureAnimationLoop();
  });

  const endDrag = (e) => {
    if (!app.isDragging) return;
    app.isDragging = false;
    dom.rotundaStage.classList.remove("is-panning");

    if (app.dragMovedPx <= 5 && app.downZone === "oculus") {
      app.downZone = null;
      app.downDoorBay = -1;
      applyTheme(app.theme === "day" ? "night" : "day", true, false);
      return;
    }
    app.downZone = null;

    if (app.dragMovedPx <= 5 && app.downDoorBay >= 0 && app.deities[app.downDoorBay]) {
      // Clean click on a 3D stone door!
      const clickedDeity = app.deities[app.downDoorBay];
      const deltaDeg = shortestAngleDiff(clickedDeity.angle, wrapAngle360(app.theta));
      if (Math.abs(deltaDeg) < 14) {
        // Clicked the center focused door -> enter sanctum (or whisper if sealed)
        enterSanctum(clickedDeity.id);
      } else {
        // Clicked a left or right visible neighbor door -> smoothly revolve it to 0° center!
        app.targetTheta = Math.round((app.theta + deltaDeg) / 45) * 45;
        ensureAnimationLoop();
      }
      app.downDoorBay = -1;
      return;
    }

    app.downDoorBay = -1;
    if (app.dragMovedPx > 5) {
      const projected = app.theta + app.dragVelocityDeg * 0.18;
      app.velocity = app.dragVelocityDeg * 0.65;
      app.targetTheta = Math.round(projected / 45) * 45;
      ensureAnimationLoop();
    } else if (e && typeof e.clientX === "number") {
      updateHoverFromPointer(e.clientX, e.clientY);
    }
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);

  dom.rotundaStage.addEventListener("pointerleave", () => {
    dom.rotundaStage.classList.remove("is-door-pointer");
    if (app.targetDoorHover > 0 || app.targetOculusHover > 0) {
      app.targetDoorHover = 0;
      app.targetOculusHover = 0;
      ensureAnimationLoop();
    }
  });

  const toggleTheme = () => applyTheme(app.theme === "day" ? "night" : "day", true, false);
  dom.rotundaThemeSeal.addEventListener("click", (e) => {
    const seg = e.target.closest("[data-realm-choice]");
    const chosen = seg?.getAttribute("data-realm-choice");
    if (chosen && chosen !== app.theme) {
      applyTheme(chosen, true, false);
    } else {
      toggleTheme();
    }
  });
  dom.sanctumThemeBtn.addEventListener("click", toggleTheme);

  dom.btnBackRotunda.addEventListener("click", returnToRotunda);

  dom.pantheonStrip.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-jump-deity]");
    if (!chip) return;
    const targetId = chip.getAttribute("data-jump-deity");
    const target = app.deities.find((d) => d.id === targetId);
    if (!target || target.lifecycle !== "active") return;
    enterSanctum(target.id, true);
  });

  dom.btnTriggerGc.addEventListener("click", async () => {
    dom.btnTriggerGc.textContent = "校准中…";
    try {
      await fetch("/api/hestia/gc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      await refreshBootstrap();
    } finally {
      dom.btnTriggerGc.textContent = "触发回收校准";
    }
  });

  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
      e.preventDefault();
      toggleTheme();
      return;
    }
    if (app.stage === "sanctum") {
      if (e.key === "Escape" || (e.metaKey && e.key === "[")) {
        e.preventDefault();
        returnToRotunda();
      }
      return;
    }
    if (app.stage !== "rotunda") return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      rotateByBays(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      rotateByBays(1);
    } else if (e.key === "Enter" || e.key === " ") {
      if (document.activeElement && document.activeElement !== document.body) {
        return;
      }
      e.preventDefault();
      if (!app.deities.length) return;
      const bayIdx = Math.round(wrapAngle360(app.theta) / 45) % 8;
      enterSanctum(app.deities[bayIdx].id);
    } else if (/^[1-8]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const idx = Number(e.key) - 1;
      if (app.deities[idx]) rotateToDeityId(app.deities[idx].id, false);
    }
  });
}

async function main() {
  initAstrolabeCanvas();
  bindInteractions();

  app.rotundaGL = new PantheonRotundaGL(dom.glCanvas, () => {
    if (window.webkit?.messageHandlers?.firstFrameReady) {
      window.webkit.messageHandlers.firstFrameReady.postMessage(true);
    }
  });

  const resp = await fetch("/api/olympus/bootstrap");
  const initialData = await resp.json();
  applyBootstrapData(initialData, true);

  const es = new EventSource("/api/olympus/events");
  es.addEventListener("state", (ev) => {
    try {
      applyBootstrapData(JSON.parse(ev.data), false);
    } catch {
      // ignore
    }
  });
  es.addEventListener("navigate", (ev) => {
    try {
      const { target } = JSON.parse(ev.data);
      window.olympusNavigate(target);
    } catch {
      // ignore
    }
  });
}

main();
