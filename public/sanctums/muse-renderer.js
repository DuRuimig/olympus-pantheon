/**
 * III · MUSE — V6 Retina 2D Physical Renderer (`jar` & `bookcase` + 1:1 Unscrewed Corner Capsule)
 * - Exact 2.8:1 hemispherical-cap jade/basalt capsules with center brushed electrum/platinum ferrule
 * - 6-tier Paros marble / astral basalt bookcase with 220+ ribbed spines, marble bookends & center folio
 * - Zero external libraries, zero continuous RAF loop when idle (0% idle GPU/CPU!)
 */

const LOGICAL_W = 688;
const LOGICAL_H = 702;

const BACKDROP_URLS = {
  jar_day: "/assets/muse/jar_niche_day.webp",
  jar_night: "/assets/muse/jar_niche_night.webp",
  book_day: "/assets/muse/bookcase_frame_day.webp",
  book_night: "/assets/muse/bookcase_frame_night.webp",
};

// 6 Day Solid Opaque Stone & Jade Materials (D-01 Paros White Marble, Celadon Nephrite, Aegean Chalcedony & Champagne Travertine)
const DAY_CAPSULE_PALETTES = [
  { name: "paros_marble", hi: "#FFFFFF", mid: "#ECEFF3", lo: "#B8C3CE", vein: "rgba(116,128,142,0.26)", core: "rgba(255,255,255,0.55)" },
  { name: "celadon_nephrite", hi: "#DCF0EA", mid: "#9EC3B9", lo: "#688E84", vein: "rgba(255,255,255,0.34)", core: "rgba(230,250,244,0.42)" },
  { name: "aegean_chalcedony", hi: "#D5E5F5", mid: "#95B2CE", lo: "#62809D", vein: "rgba(255,255,255,0.30)", core: "rgba(225,240,255,0.40)" },
  { name: "champagne_travertine", hi: "#F4EDE0", mid: "#CFC3A8", lo: "#9A8D71", vein: "rgba(110,98,78,0.22)", core: "rgba(255,250,238,0.42)" },
  { name: "deep_sage_jade", hi: "#C1DAD4", mid: "#83A49D", lo: "#52726B", vein: "rgba(242,255,250,0.28)", core: "rgba(210,236,230,0.36)" },
  { name: "warm_alabaster", hi: "#FAF7F0", mid: "#DFD9CC", lo: "#ACA596", vein: "rgba(128,122,110,0.22)", core: "rgba(255,255,255,0.46)" },
];

// 6 Night Solid Opaque Basalt, Onyx & Moonlight Quartz Materials (High tonal separation, zero muddy transparency!)
const NIGHT_CAPSULE_PALETTES = [
  { name: "moonlight_quartz", hi: "#DAE7F2", mid: "#9EB4C7", lo: "#5E7488", vein: "rgba(255,255,255,0.30)", core: "rgba(230,244,255,0.36)" },
  { name: "obsidian_onyx", hi: "#526170", mid: "#212B35", lo: "#0A1016", vein: "rgba(175,196,216,0.20)", core: "rgba(120,145,170,0.20)" },
  { name: "glacial_celadon", hi: "#BED4DC", mid: "#7E99A5", lo: "#465D69", vein: "rgba(235,248,252,0.26)", core: "rgba(195,224,235,0.30)" },
  { name: "astral_cobalt_slate", hi: "#8CA7C0", mid: "#516C86", lo: "#253749", vein: "rgba(205,226,246,0.22)", core: "rgba(150,184,214,0.28)" },
  { name: "pearl_silver_stone", hi: "#E4EBF2", mid: "#AEB9C5", lo: "#6F7C8A", vein: "rgba(90,104,118,0.24)", core: "rgba(255,255,255,0.38)" },
  { name: "charcoal_nephrite", hi: "#6E838C", mid: "#3B4E57", lo: "#18232A", vein: "rgba(200,220,228,0.19)", core: "rgba(140,168,178,0.22)" },
];

// Muted Architectural Book Cloth & Fine Leather Palettes
const DAY_BOOK_PALETTES = [
  { hi: "#E9EEF2", mid: "#CFD8E0", lo: "#A5B2BE", foil: "#9A8F79" },
  { hi: "#D2DFE6", mid: "#B2C4D0", lo: "#899EAD", foil: "#A59A82" },
  { hi: "#DCE3E6", mid: "#BFC9CE", lo: "#96A3AA", foil: "#968B74" },
  { hi: "#C3D3DE", mid: "#9EB3C2", lo: "#788E9E", foil: "#B5AA92" },
  { hi: "#EAE8E1", mid: "#CFCBC0", lo: "#A7A295", foil: "#8F846D" },
  { hi: "#C8D7D5", mid: "#A5B9B7", lo: "#7F9492", foil: "#ACA189" },
  { hi: "#B5C6D3", mid: "#8FA4B5", lo: "#6B8091", foil: "#C2B79E" },
];

const NIGHT_BOOK_PALETTES = [
  { hi: "#627384", mid: "#445464", lo: "#273340", foil: "#AEB5BC" },
  { hi: "#4F6070", mid: "#354452", lo: "#1C2630", foil: "#9FA8B2" },
  { hi: "#738392", mid: "#536372", lo: "#33404D", foil: "#C0C7CE" },
  { hi: "#3F4D5B", mid: "#283440", lo: "#141C24", foil: "#959FA9" },
  { hi: "#5B6E7A", mid: "#3E505C", lo: "#23303A", foil: "#B4BDC5" },
  { hi: "#6A7784", mid: "#4C5864", lo: "#2C353F", foil: "#B8C0C8" },
  { hi: "#485B6C", mid: "#2F4050", lo: "#192530", foil: "#A8B2BC" },
];

function hashStr(str = "") {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paletteIndexForItem(item, idx = 0) {
  // Harmonious multi-stone museum distribution across Snow Jade, Celadon, Mist Blue & Champagne Nephrite
  const h = hashStr(`${item?.key || ""}:${idx}`);
  return (h + idx * 7) % 6;
}

function capsuleStadiumPath(ctx, halfL, r) {
  const cx = halfL - r;
  ctx.beginPath();
  ctx.arc(-cx, 0, r, Math.PI * 0.5, Math.PI * 1.5);
  ctx.arc(cx, 0, r, -Math.PI * 0.5, Math.PI * 0.5);
  ctx.closePath();
}

/**
 * Pre-bakes 2.8:1 rounded hemispherical-cap jade/basalt capsule sprites at 3x resolution
 * so drawing 220 capsules takes < 1.5 ms with museum-grade 3D specular & metallic ferrule detail.
 */
function bakeCapsuleSprites(isNight) {
  const palettes = isNight ? NIGHT_CAPSULE_PALETTES : DAY_CAPSULE_PALETTES;
  const scale = 3;
  const L = 56; // 56 : 20 === 2.8 : 1 exact!
  const D = 20;
  const R = D / 2;
  const halfL = L / 2;
  const pad = 7;
  const cw = (L + pad * 2) * scale;
  const ch = (D + pad * 2) * scale;

  return palettes.map((pal, pIdx) => {
    const off = document.createElement("canvas");
    off.width = cw;
    off.height = ch;
    const ctx = off.getContext("2d");
    ctx.scale(scale, scale);
    ctx.translate(L / 2 + pad, D / 2 + pad);

    // Pre-bake deep ambient-occlusion separation shadow once at startup so overlapping solid capsules separate crisply!
    ctx.save();
    ctx.shadowColor = isNight ? "rgba(0, 0, 0, 0.82)" : "rgba(24, 34, 46, 0.34)";
    ctx.shadowBlur = 5.2;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 2.5;
    capsuleStadiumPath(ctx, halfL, R);
    ctx.fillStyle = pal.lo;
    ctx.fill();
    ctx.restore();

    ctx.save();
    capsuleStadiumPath(ctx, halfL, R);
    ctx.clip();

    // 1. Cylindrical body gradient (top specular slope -> mid jade -> lower ambient shadow -> faint bottom bounce)
    const bodyGrad = ctx.createLinearGradient(0, -R, 0, R);
    bodyGrad.addColorStop(0.0, pal.hi);
    bodyGrad.addColorStop(0.24, pal.hi);
    bodyGrad.addColorStop(0.56, pal.mid);
    bodyGrad.addColorStop(0.86, pal.lo);
    bodyGrad.addColorStop(1.0, pal.mid);
    ctx.fillStyle = bodyGrad;
    ctx.fillRect(-halfL - 2, -R - 2, L + 4, D + 4);

    // 2. Subsurface jade core luminosity
    const coreGrad = ctx.createRadialGradient(-4, -3, 1, 0, 0, halfL * 0.95);
    coreGrad.addColorStop(0.0, pal.core);
    coreGrad.addColorStop(1.0, "rgba(0,0,0,0)");
    ctx.fillStyle = coreGrad;
    ctx.fillRect(-halfL, -R, L, D);

    // 3. Subtle organic marble / jade veining inside stone
    const rng = mulberry32(9011 + pIdx * 313 + (isNight ? 77 : 0));
    ctx.strokeStyle = pal.vein;
    ctx.lineWidth = 0.85;
    for (let v = 0; v < 3; v++) {
      const sx = -halfL + 6 + rng() * (L - 12);
      const sy = -R + rng() * D;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(
        sx + (rng() - 0.5) * 16,
        sy + (rng() - 0.5) * 10,
        sx + (rng() - 0.5) * 22,
        sy + (rng() - 0.5) * 12,
        sx + (rng() - 0.5) * 26,
        sy + (rng() - 0.5) * 10
      );
      ctx.stroke();
    }

    // 4. Hemispherical 3D end-cap spherical shading (gives true rounded dome ends, never flat!)
    const endShadeLeft = ctx.createRadialGradient(-halfL + R * 0.72, -R * 0.28, 1.2, -halfL + R, 0, R * 1.15);
    endShadeLeft.addColorStop(0.0, isNight ? "rgba(255,255,255,0.22)" : "rgba(255,255,255,0.42)");
    endShadeLeft.addColorStop(0.65, "rgba(0,0,0,0)");
    endShadeLeft.addColorStop(1.0, isNight ? "rgba(0,0,0,0.28)" : "rgba(40,52,64,0.14)");
    ctx.fillStyle = endShadeLeft;
    ctx.fillRect(-halfL, -R, R * 1.5, D);

    const endShadeRight = ctx.createRadialGradient(halfL - R * 0.85, -R * 0.28, 1.2, halfL - R, 0, R * 1.15);
    endShadeRight.addColorStop(0.0, isNight ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.32)");
    endShadeRight.addColorStop(0.6, "rgba(0,0,0,0)");
    endShadeRight.addColorStop(1.0, isNight ? "rgba(0,0,0,0.34)" : "rgba(35,46,58,0.18)");
    ctx.fillStyle = endShadeRight;
    ctx.fillRect(halfL - R * 1.5, -R, R * 1.5, D);

    // 5. Center Brushed Champagne-Electrum / Platinum-Silver Band (封箍环)
    const ringW = 4.8;
    const metalGrad = ctx.createLinearGradient(0, -R, 0, R);
    if (!isNight) {
      metalGrad.addColorStop(0.0, "#B8AB8E");
      metalGrad.addColorStop(0.22, "#F4ECD8");
      metalGrad.addColorStop(0.48, "#A69879");
      metalGrad.addColorStop(0.76, "#D3C8AE");
      metalGrad.addColorStop(1.0, "#766A52");
    } else {
      metalGrad.addColorStop(0.0, "#8E97A2");
      metalGrad.addColorStop(0.22, "#E3ECF5");
      metalGrad.addColorStop(0.50, "#6E7782");
      metalGrad.addColorStop(0.78, "#AEB8C2");
      metalGrad.addColorStop(1.0, "#414952");
    }
    ctx.fillStyle = metalGrad;
    ctx.fillRect(-ringW / 2, -R, ringW, D);

    // Dual micro-bevel grooves & subtle engraved knurl ticks on ferrule
    ctx.strokeStyle = isNight ? "rgba(10,15,22,0.62)" : "rgba(72,62,45,0.44)";
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.moveTo(-ringW / 2, -R);
    ctx.lineTo(-ringW / 2, R);
    ctx.moveTo(ringW / 2, -R);
    ctx.lineTo(ringW / 2, R);
    ctx.stroke();

    ctx.strokeStyle = isNight ? "rgba(255,255,255,0.28)" : "rgba(255,252,240,0.45)";
    ctx.lineWidth = 0.45;
    for (let ky = -R + 2.5; ky <= R - 2.5; ky += 2.6) {
      ctx.beginPath();
      ctx.moveTo(-ringW * 0.28, ky);
      ctx.lineTo(ringW * 0.28, ky);
      ctx.stroke();
    }

    // 6. Glossy curved upper specular highlight along jade dome & cylinder ridge
    ctx.strokeStyle = isNight ? "rgba(232, 244, 255, 0.40)" : "rgba(255, 255, 255, 0.72)";
    ctx.lineWidth = 1.65;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(-halfL + R, 0, R - 2.6, Math.PI * 1.08, Math.PI * 1.48);
    ctx.lineTo(halfL - R - 2, -(R - 2.6));
    ctx.stroke();

    ctx.restore();

    // Crisp outer stone silhouette contour for unmistakable edge clarity against neighboring capsules
    capsuleStadiumPath(ctx, halfL, R);
    ctx.strokeStyle = isNight ? "rgba(6, 10, 15, 0.88)" : "rgba(74, 86, 100, 0.46)";
    ctx.lineWidth = 0.9;
    ctx.stroke();

    return { canvas: off, w: L + pad * 2, h: D + pad * 2, halfL, R };
  });
}

// Jar inner silhouette half-width as a function of logical y (178..580) around xCenter = 343
function jarHalfWidthAtY(y) {
  if (y < 180) return 122;
  if (y < 228) {
    // Smooth rounded blown-glass shoulder (180 -> 228 expands from 126 to 179)
    const t = (y - 180) / 48;
    const ease = 1 - Math.pow(1 - t, 2.2);
    return 126 + 53 * ease;
  }
  if (y <= 544) {
    // Gentle barrel taper
    const midT = (y - 228) / 316;
    return 179 - 4 * Math.pow(midT - 0.35, 2);
  }
  // Rounded lower glass heel (544 -> 580 tapers from 176 to 136)
  const bt = Math.min(1, (y - 544) / 36);
  return 176 - 40 * bt * bt;
}

function buildJarClipPath(ctx) {
  const cx = 343;
  ctx.beginPath();
  ctx.moveTo(cx - 126, 179);
  ctx.lineTo(cx + 126, 179);
  for (let y = 182; y <= 579; y += 6) {
    ctx.lineTo(cx + jarHalfWidthAtY(y), y);
  }
  ctx.lineTo(cx - jarHalfWidthAtY(579), 579);
  for (let y = 576; y >= 182; y -= 6) {
    ctx.lineTo(cx - jarHalfWidthAtY(y), y);
  }
  ctx.closePath();
}

/**
 * Exact closest points between 2D segments P1-Q1 and P2-Q2 (zero heap allocation via scratch out object).
 */
const _segOut = { c1x: 0, c1y: 0, c2x: 0, c2y: 0 };
function closestPointsOnSegments(p1x, p1y, q1x, q1y, p2x, p2y, q2x, q2y) {
  const d1x = q1x - p1x;
  const d1y = q1y - p1y;
  const d2x = q2x - p2x;
  const d2y = q2y - p2y;
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const a = d1x * d1x + d1y * d1y;
  const e = d2x * d2x + d2y * d2y;
  const f = d2x * rx + d2y * ry;

  let s = 0;
  let t = 0;

  if (a <= 1e-6 && e <= 1e-6) {
    _segOut.c1x = p1x;
    _segOut.c1y = p1y;
    _segOut.c2x = p2x;
    _segOut.c2y = p2y;
    return _segOut;
  }
  if (a <= 1e-6) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry;
    if (e <= 1e-6) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y;
      const denom = a * e - b * b;
      if (denom > 1e-4 * a * e) {
        s = Math.max(0, Math.min(1, (b * f - c * e) / denom));
      } else {
        // Nearly parallel capsules: center contact on overlapping projection interval for rock-solid stacking!
        const s0 = -c / a;
        const s1 = (b - c) / a;
        const lo = Math.max(0, Math.min(s0, s1));
        const hi = Math.min(1, Math.max(s0, s1));
        s = lo <= hi ? (lo + hi) * 0.5 : Math.max(0, Math.min(1, (s0 + s1) * 0.5));
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  _segOut.c1x = p1x + d1x * s;
  _segOut.c1y = p1y + d1y * s;
  _segOut.c2x = p2x + d2x * t;
  _segOut.c2y = p2y + d2y * t;
  return _segOut;
}

const Z_DEPTH_PX = 30; // Logical front-to-back interior cavity depth (z in [0, 1] -> 0..30 px > capsule diameter!)

function updateCapsulePerspectiveScale(p) {
  // True 3D camera perspective: physical 3D radius stays invariant (`p.physScale`),
  // while projected visual scale grows from ~0.90x at back glass (z=0) to ~1.16x at front glass (z=1)!
  const clampedZ = Math.max(0, Math.min(1, p.z));
  p.scale = p.baseScale * (0.90 + 0.26 * clampedZ);
}

/**
 * Constrain a single 3D rigid stadium capsule inside the cylindrical blown-glass jar cavity
 * (y: 182.5..577.5, x within curved jar profile, z within cylindrical front/back curved glass chord).
 */
function constrainCapsuleToGlassJar(p, isGrabbed = false) {
  const cxJar = 343;
  const ps = p.physScale;
  const r = 10 * ps;
  const a = 18 * ps;
  const invI = 1 / (0.5 * r * r + 0.38 * a * a);
  const bounce = isGrabbed ? 0.0 : 0.18;

  for (let end = -1; end <= 1; end += 2) {
    const cos = Math.cos(p.angle);
    const sin = Math.sin(p.angle);
    const rx = cos * a * end;
    const ry = sin * a * end;
    const ex = p.x + rx;
    const ey = p.y + ry;

    // 1. Jar floor (yMax = 577.5)
    const yMax = 577.5 - r;
    if (ey > yMax) {
      const pen = ey - yMax;
      p.y -= pen;
      const vEndY = p.vy + p.omega * rx;
      if (vEndY > 0) {
        const j = -(1 + bounce) * vEndY / (1 + rx * rx * invI);
        p.vy += j;
        p.omega += rx * j * invI;
        p.vx *= 0.90;
        p.vz *= 0.92;
      }
    }

    // 2. Jar upper neck / lid underside (yMin = 182.5)
    const yMin = 182.5 + r;
    if (ey < yMin) {
      const pen = yMin - ey;
      p.y += pen;
      const vEndY = p.vy + p.omega * rx;
      if (vEndY < 0) {
        const j = -(1 + bounce) * vEndY / (1 + rx * rx * invI);
        p.vy += j;
        p.omega += rx * j * invI;
      }
    }

    // 3. Curved blown-glass side walls
    const clampedY = Math.max(182, Math.min(578, p.y + ry));
    const maxHw = jarHalfWidthAtY(clampedY) - r - 1.2;
    const dx = ex - cxJar;
    if (Math.abs(dx) > maxHw) {
      const sign = dx > 0 ? 1 : -1;
      const pen = Math.abs(dx) - maxHw;
      const slope = clampedY < 228 ? -0.32 : clampedY > 544 ? 0.28 : 0.0;
      const nLen = Math.hypot(1, slope);
      const nx = -sign / nLen;
      const ny = slope / nLen;

      p.x += nx * pen;
      p.y += ny * pen;

      const vEndX = p.vx - p.omega * ry;
      const vEndY = p.vy + p.omega * rx;
      const vn = vEndX * nx + vEndY * ny;
      if (vn < 0) {
        const rn = rx * ny - ry * nx;
        const j = -(1 + bounce) * vn / (1 + rn * rn * invI);
        p.vx += nx * j;
        p.vy += ny * j;
        p.omega += rn * j * invI;
      }
    }
  }

  // 4. Cylindrical front & back curved glass walls in (x, z) cross-section:
  // Full depth [0.02, 0.98] (28.8 px > 21 px diameter -> zero wall-pinch jam!),
  // plus gentle true-normal inward bevel at outer glass corners (|u| > 0.86 & |w| > 0.74).
  const midHw = Math.max(44, jarHalfWidthAtY(Math.max(184, Math.min(576, p.y))) - r - 1.2);
  const zBounce = isGrabbed ? 0.05 : 0.24;
  if (p.z < 0.02) {
    p.z = 0.02;
    if (p.vz < 0) p.vz = -p.vz * zBounce;
  } else if (p.z > 0.98) {
    p.z = 0.98;
    if (p.vz > 0) p.vz = -p.vz * zBounce;
  }

  const u = (p.x - cxJar) / midHw;
  const w = (p.z - 0.5) / 0.48;
  const cornerR = u * u * u * u + 0.28 * w * w;
  if (cornerR > 1.0) {
    // Push inward along true (x, z) corner gradient so capsules glide smoothly off curved glass corners!
    const scaleIn = 1.0 / Math.pow(cornerR, 0.26);
    p.x = cxJar + (p.x - cxJar) * scaleIn;
    p.z = 0.5 + (p.z - 0.5) * (0.5 + 0.5 * scaleIn);
  }
  updateCapsulePerspectiveScale(p);
}

/**
 * Resolve true 3D spherocylinder (2.8:1 stadium + Z depth) collision + rotational torque
 * so capsules push and roll past each other UP/DOWN, LEFT/RIGHT, AND FRONT/BACK (`前后纵深挤开`)!
 */
function resolveCapsulePairCollision(a, b, wA, wB, extraMargin = 0) {
  const sumW = wA + wB;
  if (sumW <= 0) return;

  const sA = a.physScale;
  const sB = b.physScale;
  const dzPx = (b.z - a.z) * Z_DEPTH_PX;
  const minDist = 10 * sA + 10 * sB + extraMargin;
  if (Math.abs(dzPx) >= minDist) return;

  // Fast 3D bounding-sphere reject
  const boundR = 28 * sA + 28 * sB + extraMargin + 2;
  const cdx = b.x - a.x;
  const cdy = b.y - a.y;
  if (cdx * cdx + cdy * cdy + dzPx * dzPx > boundR * boundR) return;

  const aHalf = 18 * sA;
  const bHalf = 18 * sB;
  const acos = Math.cos(a.angle) * aHalf;
  const asin = Math.sin(a.angle) * aHalf;
  const bcos = Math.cos(b.angle) * bHalf;
  const bsin = Math.sin(b.angle) * bHalf;

  const cp = closestPointsOnSegments(
    a.x - acos, a.y - asin, a.x + acos, a.y + asin,
    b.x - bcos, b.y - bsin, b.x + bcos, b.y + bsin
  );

  const dx = cp.c2x - cp.c1x;
  const dy = cp.c2y - cp.c1y;
  const d2 = dx * dx + dy * dy + dzPx * dzPx;
  if (d2 >= minDist * minDist) return;

  let d = Math.sqrt(d2);
  let nx = 0;
  let ny = -1;
  let nz = 0;
  if (d > 1e-4) {
    nx = dx / d;
    ny = dy / d;
    nz = dzPx / d;
  } else {
    const cDist = Math.hypot(cdx, cdy, dzPx);
    if (cDist > 1e-4) {
      nx = cdx / cDist;
      ny = cdy / cDist;
      nz = dzPx / cDist;
    } else {
      nz = a.z >= b.z ? -0.6 : 0.6;
      ny = -0.8;
    }
    d = 0;
  }

  const pen = minDist - d;
  const slop = 0.06;
  const corr = (Math.max(0, pen - slop) * 0.78) / sumW;
  a.x -= nx * corr * wA;
  a.y -= ny * corr * wA;
  a.z -= (nz * corr * wA) / Z_DEPTH_PX;

  b.x += nx * corr * wB;
  b.y += ny * corr * wB;
  b.z += (nz * corr * wB) / Z_DEPTH_PX;

  const rax = cp.c1x - a.x;
  const ray = cp.c1y - a.y;
  const rbx = cp.c2x - b.x;
  const rby = cp.c2y - b.y;

  const rvx = (b.vx - b.omega * rby) - (a.vx - a.omega * ray);
  const rvy = (b.vy + b.omega * rbx) - (a.vy + a.omega * rax);
  const rvz = (b.vz - a.vz) * Z_DEPTH_PX;
  const vn = rvx * nx + rvy * ny + rvz * nz;
  if (vn > 0) return;

  const invIA = wA > 0 ? wA / (50 * sA * sA + 122 * sA * sA) : 0;
  const invIB = wB > 0 ? wB / (50 * sB * sB + 122 * sB * sB) : 0;
  const ran = rax * ny - ray * nx;
  const rbn = rbx * ny - rby * nx;
  const effMass = sumW + ran * ran * invIA + rbn * rbn * invIB;
  if (effMass <= 1e-6) return;

  const restitution = Math.abs(vn) > 36 ? 0.18 : 0.0;
  const jn = (-(1 + restitution) * vn) / effMass;

  a.vx -= nx * jn * wA;
  a.vy -= ny * jn * wA;
  a.vz -= (nz * jn * wA) / Z_DEPTH_PX;
  a.omega -= ran * jn * invIA;

  b.vx += nx * jn * wB;
  b.vy += ny * jn * wB;
  b.vz += (nz * jn * wB) / Z_DEPTH_PX;
  b.omega += rbn * jn * invIB;

  // Tangential stone-on-stone friction in (x, y) so 3D stirring imparts natural rolling spin!
  const nxy = Math.hypot(nx, ny);
  if (nxy > 0.12) {
    const tx = -ny / nxy;
    const ty = nx / nxy;
    const vt = rvx * tx + rvy * ty;
    const rat = rax * ty - ray * tx;
    const rbt = rbx * ty - rby * tx;
    const effTan = sumW + rat * rat * invIA + rbt * rbt * invIB;
    if (effTan > 1e-6) {
      const maxJt = Math.abs(jn) * 0.24;
      const jt = Math.max(-maxJt, Math.min(maxJt, -vt / effTan));
      a.vx -= tx * jt * wA;
      a.vy -= ty * jt * wA;
      a.omega -= rat * jt * invIA;
      b.vx += tx * jt * wB;
      b.vy += ty * jt * wB;
      b.omega += rbt * jt * invIB;
    }
  }
}

/**
 * Generates 180 rigid 3D physical capsule bodies distributed continuously across cylindrical depth z in [0, 1],
 * pre-settled under 3D spherocylinder collision & gravity so frame 0 starts in crisp equilibrium!
 */
function buildSettledCapsulePoses(count = 196) {
  const rng = mulberry32(20261208);
  const cx = 343;
  const pts = [];

  for (let i = 0; i < count; i++) {
    const rowFrac = i / Math.max(1, count - 1);
    const y = 562 - rowFrac * 362 + (rng() - 0.5) * 12;
    // Stratified continuous z across [0.04, 0.96] so back, mid, and front of jar are evenly populated
    const zStrat = ((i * 0.61803398875) % 1.0) * 0.92 + 0.04;
    const baseScale = 0.995 + (rng() - 0.5) * 0.05;
    const physScale = baseScale * 1.055;
    const hw = Math.max(36, jarHalfWidthAtY(y) - 24 * physScale);
    const x = cx + (rng() * 2 - 1) * hw;
    const angle = (rng() - 0.5) * Math.PI * 0.92;
    const p = {
      x,
      y,
      z: zStrat,
      vx: 0,
      vy: 0,
      vz: 0,
      angle,
      omega: 0,
      baseScale,
      physScale,
      scale: baseScale * (0.90 + 0.26 * zStrat),
    };
    constrainCapsuleToGlassJar(p, false);
    pts.push(p);
  }

  // Pre-settle under 3D rigid-body gravity & cylindrical glass walls
  const dt = 1 / 120;
  for (let step = 0; step < 90; step++) {
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      p.vy += 1150 * dt;
      p.vx *= 0.93;
      p.vy *= 0.93;
      p.vz *= 0.90;
      p.omega *= 0.90;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.angle += p.omega * dt;
    }
    for (let iter = 0; iter < 2; iter++) {
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          resolveCapsulePairCollision(pts[i], pts[j], 1, 1, 0.35);
        }
        constrainCapsuleToGlassJar(pts[i], false);
      }
    }
  }

  for (const p of pts) {
    p.vx = 0;
    p.vy = 0;
    p.vz = 0;
    p.omega = 0;
    updateCapsulePerspectiveScale(p);
  }

  // Sort initial array back-to-front (z ascending) so slot assignment puts active wing items in foreground first!
  pts.sort((a, b) => a.z - b.z || b.y - a.y);
  return pts;
}

/**
 * Generates 6-tier bookcase layout (~222 interactive books + sculpted marble bookends + Shelf 3 crest folio).
 */
function buildBookcasePoses() {
  const rng = mulberry32(20260606);
  const shelves = [
    { shelfIdx: 0, yTop: 32, yFloor: 120 },
    { shelfIdx: 1, yTop: 133, yFloor: 224 },
    { shelfIdx: 2, yTop: 237, yFloor: 328 },
    { shelfIdx: 3, yTop: 342, yFloor: 432 },
    { shelfIdx: 4, yTop: 446, yFloor: 536 },
    { shelfIdx: 5, yTop: 550, yFloor: 640 },
  ];

  const books = [];
  const bookends = [];

  for (const sh of shelves) {
    const bayLeft = 34;
    const bayRight = 653;
    const maxH = sh.yFloor - sh.yTop - 6;

    if (sh.shelfIdx === 2) {
      // Shelf 3 (index 2): Iconic V6 composition with two sculpted marble bookends framing a front-facing gilded folio + surrounding spines!
      let x = bayLeft;
      while (x < 94) {
        const w = 14 + Math.floor(rng() * 5);
        const h = maxH - 3 - Math.floor(rng() * 10);
        books.push(makeSpineBook(x, sh.yFloor, w, h, 0, sh.shelfIdx, rng));
        x += w + 0.8;
      }
      bookends.push({ side: "left", xRight: 136, yFloor: sh.yFloor, w: 38, h: 58 });
      x = 137;
      while (x < 284) {
        const w = 13.5 + rng() * 5.5;
        if (x + w > 286) break;
        const h = maxH - 2 - Math.floor(rng() * 11);
        books.push(makeSpineBook(x, sh.yFloor, w, h, 0, sh.shelfIdx, rng));
        x += w + 0.8;
      }
      // Centerpiece embossed front-facing Sanctuary Folio (100% clickable real memory!)
      books.push({
        kind: "folio",
        shelfIdx: sh.shelfIdx,
        x: 300,
        yFloor: sh.yFloor,
        w: 56,
        h: 79,
        lean: 0,
        ribMode: 0,
        hasClasp: true,
      });
      x = 370;
      while (x < 514) {
        const w = 13.5 + rng() * 5.5;
        if (x + w > 516) break;
        const h = maxH - 2 - Math.floor(rng() * 11);
        books.push(makeSpineBook(x, sh.yFloor, w, h, 0, sh.shelfIdx, rng));
        x += w + 0.8;
      }
      bookends.push({ side: "right", xLeft: 517, yFloor: sh.yFloor, w: 38, h: 58 });
      // Leaning volumes on far right of Shelf 3
      books.push(makeSpineBook(604, sh.yFloor, 16, maxH - 5, 0.19, sh.shelfIdx, rng));
      books.push(makeSpineBook(623, sh.yFloor, 15, maxH - 4, 0.14, sh.shelfIdx, rng));
      books.push(makeSpineBook(638, sh.yFloor, 14, maxH - 2, 0, sh.shelfIdx, rng));
      continue;
    }

    let leftCursor = bayLeft;
    let rightLimit = bayRight;

    // Sculpted bookends & horizontal stacks on select shelves matching V6 rhythm
    if (sh.shelfIdx === 0) {
      rightLimit = 562;
      // 2 horizontal stacked volumes on top-right
      books.push({ kind: "hstack", shelfIdx: 0, x: 568, yFloor: sh.yFloor, w: 80, h: 15, lean: 0 });
      books.push({ kind: "hstack", shelfIdx: 0, x: 573, yFloor: sh.yFloor - 15.5, w: 72, h: 14, lean: -0.02 });
    } else if (sh.shelfIdx === 1) {
      // 2 horizontal stacked volumes on far left + 3 horizontal stack near right
      books.push({ kind: "hstack", shelfIdx: 1, x: 38, yFloor: sh.yFloor, w: 78, h: 14.5, lean: 0 });
      books.push({ kind: "hstack", shelfIdx: 1, x: 42, yFloor: sh.yFloor - 15, w: 70, h: 13.5, lean: 0.02 });
      leftCursor = 122;
      rightLimit = 502;
      books.push({ kind: "hstack", shelfIdx: 1, x: 507, yFloor: sh.yFloor, w: 82, h: 15, lean: 0 });
      books.push({ kind: "hstack", shelfIdx: 1, x: 510, yFloor: sh.yFloor - 15.5, w: 76, h: 14.5, lean: 0 });
      books.push({ kind: "hstack", shelfIdx: 1, x: 514, yFloor: sh.yFloor - 30.5, w: 70, h: 13.5, lean: 0 });
      books.push(makeSpineBook(596, sh.yFloor, 18, maxH - 2, 0, 1, rng));
      books.push(makeSpineBook(615, sh.yFloor, 18, maxH - 3, 0, 1, rng));
      books.push(makeSpineBook(634, sh.yFloor, 17, maxH - 2, 0, 1, rng));
    } else if (sh.shelfIdx === 3) {
      books.push(makeSpineBook(35, sh.yFloor, 15, maxH - 3, -0.14, 3, rng));
      books.push(makeSpineBook(53, sh.yFloor, 15, maxH - 4, -0.14, 3, rng));
      bookends.push({ side: "left", xRight: 112, yFloor: sh.yFloor, w: 36, h: 55 });
      leftCursor = 113;
    } else if (sh.shelfIdx === 4) {
      books.push(makeSpineBook(35, sh.yFloor, 15, maxH - 3, 0, 4, rng));
      books.push(makeSpineBook(51, sh.yFloor, 15, maxH - 5, 0, 4, rng));
      books.push({ kind: "hstack", shelfIdx: 4, x: 70, yFloor: sh.yFloor, w: 78, h: 15, lean: 0 });
      books.push({ kind: "hstack", shelfIdx: 4, x: 73, yFloor: sh.yFloor - 15.5, w: 74, h: 14, lean: 0 });
      books.push({ kind: "hstack", shelfIdx: 4, x: 76, yFloor: sh.yFloor - 30, w: 70, h: 13.5, lean: 0 });
      leftCursor = 153;
      rightLimit = 532;
      bookends.push({ side: "right", xLeft: 534, yFloor: sh.yFloor, w: 36, h: 56 });
      books.push(makeSpineBook(594, sh.yFloor, 16, maxH - 5, 0.17, 4, rng));
      books.push(makeSpineBook(612, sh.yFloor, 16, maxH - 4, 0.15, 4, rng));
      books.push(makeSpineBook(635, sh.yFloor, 16, maxH - 2, 0, 4, rng));
    } else if (sh.shelfIdx === 5) {
      books.push(makeSpineBook(35, sh.yFloor, 16, maxH - 2, 0, 5, rng));
      books.push(makeSpineBook(52, sh.yFloor, 15, maxH - 4, 0, 5, rng));
      books.push(makeSpineBook(72, sh.yFloor, 17, maxH - 4, -0.16, 5, rng));
      bookends.push({ side: "left", xRight: 132, yFloor: sh.yFloor, w: 34, h: 52 });
      leftCursor = 133;
    }

    let x = leftCursor;
    while (x + 13 <= rightLimit) {
      const w = 12.6 + rng() * 6.8;
      if (x + w > rightLimit) break;
      const h = maxH - 1 - Math.floor(rng() * 13);
      const lean = rng() < 0.04 && x + w + 8 < rightLimit ? (rng() - 0.5) * 0.14 : 0;
      books.push(makeSpineBook(x, sh.yFloor, w, h, lean, sh.shelfIdx, rng));
      x += w + 0.8 + Math.abs(lean) * 14;
    }
  }

  return { books, bookends };
}

function makeSpineBook(x, yFloor, w, h, lean, shelfIdx, rng) {
  return {
    kind: "spine",
    shelfIdx,
    x,
    yFloor,
    w,
    h,
    lean,
    ribMode: Math.floor(rng() * 3), // 0: 4 bamboo ribs, 1: double gold rules, 2: 5 classic cords
    hasClasp: rng() < 0.28,
  };
}

function drawSculptedBookend(ctx, be, isNight) {
  ctx.save();
  const x0 = be.side === "left" ? be.xRight - be.w : be.xLeft;
  const y0 = be.yFloor - be.h;
  if (be.side === "right") {
    ctx.translate(x0 + be.w / 2, 0);
    ctx.scale(-1, 1);
    ctx.translate(-(x0 + be.w / 2), 0);
  }
  // Left-facing stepped scroll bookend (vertical face on right at x0 + be.w)
  const g = ctx.createLinearGradient(x0, y0, x0 + be.w, be.yFloor);
  if (!isNight) {
    g.addColorStop(0.0, "#F7F9FB");
    g.addColorStop(0.55, "#DCE3EA");
    g.addColorStop(1.0, "#B7C2CC");
  } else {
    g.addColorStop(0.0, "#596877");
    g.addColorStop(0.55, "#384552");
    g.addColorStop(1.0, "#1E2832");
  }
  ctx.fillStyle = g;

  // Base plinth
  ctx.beginPath();
  ctx.roundRect(x0, be.yFloor - 11, be.w, 11, 1.5);
  ctx.fill();

  // Curved S-scroll acanthus profile rising to buttress wall
  ctx.beginPath();
  ctx.moveTo(x0 + 4, be.yFloor - 11);
  ctx.bezierCurveTo(
    x0 + 6,
    be.yFloor - 28,
    x0 + be.w * 0.45,
    y0 + 18,
    x0 + be.w - 8,
    y0
  );
  ctx.lineTo(x0 + be.w, y0);
  ctx.lineTo(x0 + be.w, be.yFloor - 11);
  ctx.closePath();
  ctx.fill();

  // Inner carved volute spiral detail
  ctx.strokeStyle = isNight ? "rgba(180,198,215,0.25)" : "rgba(120,132,145,0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(x0 + be.w * 0.46, be.yFloor - 22, 7.5, 0.2, Math.PI * 1.65);
  ctx.stroke();

  ctx.restore();
}

export class MusePhysicalStage {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.callbacks = callbacks;

    this.viewMode = "jar"; // "jar" | "bookcase"
    this.isNight = document.documentElement.getAttribute("data-theme") === "night";
    this.items = []; // Full unlocked catalog
    this.activeWing = "all";
    this.searchQuery = "";
    this.selectedKey = "";
    this.selectedSlotJar = -1;
    this.selectedSlotBook = -1;
    this.hoveredSlot = -1;
    this.flashPhase = 0;
    this.flashRaf = null;
    this.moveRaf = null;
    this._pendingMove = null;
    this.activeVisible = true;

    // Interactive 3D Cylindrical Rigid-Body Physics State (x, y, z in [0,1]; auto-sleeps to 0% CPU when settled!)
    this.physRaf = null;
    this.lastPhysTime = 0;
    this.calmFrames = 0;
    this.grabbedSlot = -1;
    this.isDraggingCapsule = false;
    this.dragCapsule = null;
    this.isShakingJar = false;
    this.pointerDownInfo = null;
    this.grabTarget = { x: 343, y: 380, z: 0.72 };
    this.swirlDistance = 0;
    this.lastShakePt = { x: 343, y: 380, t: 0 };
    this.shakeAccel = { ax: 0, ay: 0, az: 0 };

    this.capsulePoses = buildSettledCapsulePoses(196);
    this.renderOrder = Array.from({ length: this.capsulePoses.length }, (_, i) => i);
    const bc = buildBookcasePoses();
    this.bookPoses = bc.books;
    this.bookends = bc.bookends;

    this.slotItemsJar = [];
    this.slotItemsBook = [];

    this.spritesDay = bakeCapsuleSprites(false);
    this.spritesNight = bakeCapsuleSprites(true);

    this.images = {};
    this.physicsStepCount = 0;
    if (canvas) {
      canvas.__musePhysicalStage = this;
    }
    this._preloadImages();
    this._bindEvents();
  }

  _preloadImages() {
    for (const [k, url] of Object.entries(BACKDROP_URLS)) {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => {
        if (this.activeVisible) this.render();
      };
      img.src = url;
      this.images[k] = img;
    }
  }

  _isJarHandleRegion(lx, ly) {
    if (this.viewMode !== "jar") return false;
    // Blown-glass lid & brass collar (y: 100..180) or marble plinth base (y: 580..648) or inside glass jar
    if (ly >= 100 && ly < 180 && Math.abs(lx - 343) <= 142) return true;
    if (ly > 580 && ly <= 648 && Math.abs(lx - 343) <= 156) return true;
    if (ly >= 180 && ly <= 580 && Math.abs(lx - 343) <= jarHalfWidthAtY(ly) + 6) return true;
    return false;
  }

  _bindEvents() {
    this._onDown = (e) => {
      if (e.button !== 0) return;
      const pt = this._clientToLogical(e.clientX, e.clientY);
      if (!pt) return;

      if (this.viewMode === "bookcase") {
        this.pointerDownInfo = { clientX: e.clientX, clientY: e.clientY, mode: "bookcase" };
        return;
      }

      const hit = this.pickAtLogical(pt.x, pt.y);
      if (hit >= 0) {
        const p = this.capsulePoses[hit];
        this.pointerDownInfo = {
          clientX: e.clientX,
          clientY: e.clientY,
          slot: hit,
          offsetX: (p.x - pt.x) * 0.35,
          offsetY: (p.y - pt.y) * 0.35,
          mode: "capsule",
        };
        this.grabbedSlot = hit;
        this.isDraggingCapsule = false;
        this.swirlDistance = 0;
        this.grabTarget.x = p.x;
        this.grabTarget.y = p.y;
        this.grabTarget.z = Math.max(0.55, Math.min(0.88, p.z + 0.12));
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        return;
      }

      // Pressing on jar lid, jar base, or empty glass space enables direct hand-shaking of the jar!
      if (this._isJarHandleRegion(pt.x, pt.y)) {
        this.pointerDownInfo = {
          clientX: e.clientX,
          clientY: e.clientY,
          mode: "jar_shake",
        };
        this.isShakingJar = true;
        this.lastShakePt = { x: pt.x, y: pt.y, t: performance.now() };
        this.canvas.style.cursor = "grabbing";
        this.callbacks.onHover?.(null, 0, 0, true);
        try { this.canvas.setPointerCapture(e.pointerId); } catch {}
        this._ensurePhysicsLoop();
      }
    };

    this._onMove = (e) => {
      // Active capsule drag / swirl ("按住一个胶囊在里面转，把旁边胶囊挤开")
      if (this.pointerDownInfo?.mode === "capsule" && this.grabbedSlot >= 0) {
        const dist = Math.hypot(
          e.clientX - this.pointerDownInfo.clientX,
          e.clientY - this.pointerDownInfo.clientY
        );
        if (!this.isDraggingCapsule && dist >= 5) {
          this.isDraggingCapsule = true;
          this.selectedSlotJar = this.grabbedSlot;
          const grabbedItem = this._getItemAtSlot(this.grabbedSlot);
          if (grabbedItem) this.selectedKey = grabbedItem.key;
          this.hoveredSlot = this.grabbedSlot;
          this.canvas.style.cursor = "grabbing";
          this.callbacks.onHover?.(null, 0, 0, true);
          this._ensurePhysicsLoop();
        }
        if (this.isDraggingCapsule) {
          const pt = this._clientToLogical(e.clientX, e.clientY);
          if (pt) {
            const rawY = Math.max(194, Math.min(566, pt.y + this.pointerDownInfo.offsetY));
            const maxHw = Math.max(24, jarHalfWidthAtY(rawY) - 16);
            const rawX = Math.max(343 - maxHw, Math.min(343 + maxHw, pt.x + this.pointerDownInfo.offsetX));
            const stepDx = rawX - this.grabTarget.x;
            const stepDy = rawY - this.grabTarget.y;
            this.swirlDistance += Math.hypot(stepDx, stepDy);
            this.grabTarget.x = rawX;
            this.grabTarget.y = rawY;
            // Helical 3D stirring path: sweeping through the jar plunges into mid/back layers and scoops forward!
            this.grabTarget.z = Math.max(
              0.24,
              Math.min(0.92, 0.60 + 0.28 * Math.cos(this.swirlDistance * 0.022) + (stepDy > 0 ? 0.06 : -0.06))
            );
            this._ensurePhysicsLoop();
          }
        }
        return;
      }

      // Active jar hand-shake ("晃动一动")
      if (this.isShakingJar) {
        const pt = this._clientToLogical(e.clientX, e.clientY);
        if (pt) {
          const now = performance.now();
          const dt = Math.max(8, now - this.lastShakePt.t) / 1000;
          const vx = (pt.x - this.lastShakePt.x) / dt;
          const vy = (pt.y - this.lastShakePt.y) / dt;
          this.shakeAccel.ax = Math.max(-2600, Math.min(2600, vx * 3.4));
          this.shakeAccel.ay = Math.max(-2800, Math.min(2400, vy * 3.4 - Math.abs(vx) * 0.55));
          // Wrist tilt couples horizontal/vertical hand-shake into front-to-back Z sloshing!
          this.shakeAccel.az = Math.max(-28, Math.min(28, (vy * 0.018) - (vx * 0.014)));
          this.lastShakePt = { x: pt.x, y: pt.y, t: now };
          this._ensurePhysicsLoop();
        }
        return;
      }

      this._pendingMove = { clientX: e.clientX, clientY: e.clientY };
      if (this.moveRaf) return;
      this.moveRaf = requestAnimationFrame(() => {
        this.moveRaf = null;
        const ev = this._pendingMove;
        if (!ev) return;
        const pt = this._clientToLogical(ev.clientX, ev.clientY);
        if (!pt) return;
        const hit = this.pickAtLogical(pt.x, pt.y);
        if (hit !== this.hoveredSlot) {
          this.hoveredSlot = hit;
          if (this.viewMode === "jar") {
            this.canvas.style.cursor = hit >= 0 || this._isJarHandleRegion(pt.x, pt.y) ? "grab" : "default";
          } else {
            this.canvas.style.cursor = hit >= 0 ? "pointer" : "default";
          }
          this.render();
          const item = this._getItemAtSlot(hit);
          this.callbacks.onHover?.(item, ev.clientX, ev.clientY, true);
        } else if (hit >= 0) {
          const item = this._getItemAtSlot(hit);
          this.callbacks.onHover?.(item, ev.clientX, ev.clientY, false);
        } else if (this.viewMode === "jar") {
          this.canvas.style.cursor = this._isJarHandleRegion(pt.x, pt.y) ? "grab" : "default";
        }
      });
    };

    this._onUp = (e) => {
      try {
        if (this.canvas.hasPointerCapture(e.pointerId)) {
          this.canvas.releasePointerCapture(e.pointerId);
        }
      } catch {}

      const down = this.pointerDownInfo;
      this.pointerDownInfo = null;

      if (this.isShakingJar) {
        this.isShakingJar = false;
        this.shakeAccel.ax = 0;
        this.shakeAccel.ay = 0;
        this.shakeAccel.az = 0;
        const dist = down ? Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) : 99;
        // A quick tap on the glass lid/base gives a crisp jostle shake automatically!
        if (dist < 6) {
          this.shakeJar(0.82);
        }
        this.canvas.style.cursor = "grab";
        this._ensurePhysicsLoop();
        return;
      }

      if (down?.mode === "capsule" && down.slot >= 0) {
        const slot = down.slot;
        const wasDrag = this.isDraggingCapsule;
        this.grabbedSlot = -1;
        this.isDraggingCapsule = false;
        this.canvas.style.cursor = "grab";

        // Clamp release velocity so dropped capsule settles gracefully under gravity
        const p = this.capsulePoses[slot];
        if (p) {
          p.vx = Math.max(-520, Math.min(520, p.vx));
          p.vy = Math.max(-520, Math.min(520, p.vy));
          p.vz = Math.max(-6.5, Math.min(6.5, p.vz));
        }

        this.selectedSlotJar = slot;
        const item = this._getItemAtSlot(slot);
        if (item) {
          this.callbacks.onSelect?.(item);
        }
        if (!wasDrag && p) {
          // Gentle micro-clink ripple & subtle forward pop when tapping a capsule
          p.vy -= 48;
          p.vz += 1.4;
          p.omega += (Math.random() - 0.5) * 1.4;
        }
        this._ensurePhysicsLoop();
        return;
      }

      if (down?.mode === "bookcase") {
        const dist = Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY);
        if (dist < 8) {
          const pt = this._clientToLogical(e.clientX, e.clientY);
          if (pt) {
            const hit = this.pickAtLogical(pt.x, pt.y);
            if (hit >= 0) {
              this.selectedSlotBook = hit;
              const item = this._getItemAtSlot(hit);
              if (item) this.callbacks.onSelect?.(item);
            }
          }
        }
      }
    };

    this._onLeave = () => {
      if (this.grabbedSlot >= 0 || this.isShakingJar) return;
      this._pendingMove = null;
      if (this.moveRaf) {
        cancelAnimationFrame(this.moveRaf);
        this.moveRaf = null;
      }
      if (this.hoveredSlot !== -1) {
        this.hoveredSlot = -1;
        this.canvas.style.cursor = "default";
        this.render();
      }
      this.callbacks.onHover?.(null, 0, 0, true);
    };

    this._onWheel = (e) => {
      if (this.viewMode !== "jar") return;
      const pt = this._clientToLogical(e.clientX, e.clientY);
      if (!pt || !this._isJarHandleRegion(pt.x, pt.y)) return;
      e.preventDefault();
      // Trackpad two-finger scroll drives a 3D front-to-back overturning convection roll + horizontal swirl!
      const jx = Math.max(-340, Math.min(340, -e.deltaX * 6.5));
      const rollDir = e.deltaY >= 0 ? 1 : -1;
      const rollMag = Math.min(1.0, (Math.abs(e.deltaY) + Math.abs(e.deltaX) * 0.5) / 42);
      const jy = Math.max(-360, Math.min(240, -Math.abs(e.deltaY) * 3.2 - Math.abs(e.deltaX) * 1.4));
      for (let i = 0; i < this.capsulePoses.length; i++) {
        const p = this.capsulePoses[i];
        const yNorm = (p.y - 380) / 180; // -1 at top, +1 at bottom
        const zNorm = (p.z - 0.5) * 2;   // -1 at back, +1 at front
        const swirl = yNorm * jx * 0.45;
        p.vx += (jx * 0.55 + swirl) * (0.75 + (i % 5) * 0.1);
        // Front vs back move in opposite vertical directions while top vs bottom turn across Z depth (3D convection loop!)
        p.vy += jy * 0.55 + rollDir * zNorm * 145 * rollMag;
        p.vz += -rollDir * yNorm * 3.8 * rollMag + ((p.x - 343) / 170) * (e.deltaX * 0.045);
        p.omega += ((i % 2 === 0 ? 1 : -1) * (Math.abs(jx) + Math.abs(jy) + 80 * rollMag)) * 0.006;
      }
      this._ensurePhysicsLoop();
    };

    this.canvas.addEventListener("pointerdown", this._onDown);
    this.canvas.addEventListener("pointermove", this._onMove, { passive: true });
    this.canvas.addEventListener("pointerup", this._onUp);
    this.canvas.addEventListener("pointercancel", this._onUp);
    this.canvas.addEventListener("pointerleave", this._onLeave);
    this.canvas.addEventListener("wheel", this._onWheel, { passive: false });
  }

  pausePhysics() {
    if (this.physRaf) {
      cancelAnimationFrame(this.physRaf);
      this.physRaf = null;
    }
    if (this.flashRaf) {
      cancelAnimationFrame(this.flashRaf);
      this.flashRaf = null;
    }
    this.flashPhase = 0;
    if (this.moveRaf) {
      cancelAnimationFrame(this.moveRaf);
      this.moveRaf = null;
    }
    this._pendingMove = null;
    this.pointerDownInfo = null;
    this.grabbedSlot = -1;
    this.isDraggingCapsule = false;
    this.dragCapsule = null;
    this.isShakingJar = false;
    this.hoveredSlot = -1;
    this.shakeAccel.ax = 0;
    this.shakeAccel.ay = 0;
    this.shakeAccel.az = 0;
    for (let i = 0; i < this.capsulePoses.length; i++) {
      const p = this.capsulePoses[i];
      p.vx = 0;
      p.vy = 0;
      p.vz = 0;
      p.omega = 0;
    }
    if (this.canvas) {
      this.canvas.style.cursor = "default";
    }
  }

  setActiveVisible(visible) {
    const next = Boolean(visible);
    this.activeVisible = next;
    if (!next) {
      this.pausePhysics();
      return;
    }
    this.render();
  }

  destroy() {
    this.activeVisible = false;
    this.pausePhysics();
    this.canvas.removeEventListener("pointerdown", this._onDown);
    this.canvas.removeEventListener("pointermove", this._onMove);
    this.canvas.removeEventListener("pointerup", this._onUp);
    this.canvas.removeEventListener("pointercancel", this._onUp);
    this.canvas.removeEventListener("pointerleave", this._onLeave);
    this.canvas.removeEventListener("wheel", this._onWheel);
  }

  /**
   * Public 3D jar-shake impulse ("晃动一动"): sloshes capsules left/right, up/down AND front/back in depth, then auto-settles!
   */
  shakeJar(intensity = 1.0) {
    if (!this.activeVisible || this.viewMode !== "jar") return;
    const dir = Math.random() < 0.5 ? -1 : 1;
    const zFlip = Math.random() < 0.5 ? -1 : 1;
    for (let i = 0; i < this.capsulePoses.length; i++) {
      const p = this.capsulePoses[i];
      if (i === this.grabbedSlot) continue;
      const hFrac = (575 - p.y) / 380;
      const yCentered = (380 - p.y) / 180; // +1 upper, -1 lower
      const randA = ((i * 73) % 29) / 29 - 0.5;
      const randZ = ((i * 53) % 31) / 31 - 0.5;
      p.vx += (dir * (190 + hFrac * 170) + randA * 220) * intensity;
      // Back capsules surge upward extra strongly while front/back overturn in 3D depth!
      const backLift = (1.0 - p.z) * 135;
      p.vy -= (160 + backLift + ((i * 37) % 19) * 10) * intensity;
      p.vz += (zFlip * yCentered * 7.5 + (0.5 - p.z) * 6.4 + randZ * 5.6) * intensity;
      p.omega += (randA * 7.5 + dir * 1.8) * intensity;
    }
    this._ensurePhysicsLoop();
  }

  _ensurePhysicsLoop() {
    if (!this.activeVisible || this.viewMode !== "jar") return;
    this.calmFrames = 0;
    if (this.physRaf) return;
    this.lastPhysTime = performance.now();
    const tick = (now) => {
      if (!this.activeVisible || this.viewMode !== "jar") {
        this.physRaf = null;
        return;
      }
      const rawDt = (now - this.lastPhysTime) / 1000;
      this.lastPhysTime = now;
      const dt = Math.min(0.024, Math.max(0.004, rawDt || 0.016));

      const activeMotion = this._stepJarPhysics(dt);
      this.render();

      if (!activeMotion && this.grabbedSlot < 0 && !this.isShakingJar) {
        this.calmFrames += 1;
      } else {
        this.calmFrames = 0;
      }

      if (this.calmFrames < 16 && this.activeVisible && this.viewMode === "jar") {
        this.physRaf = requestAnimationFrame(tick);
      } else {
        this.physRaf = null;
      }
    };
    this.physRaf = requestAnimationFrame(tick);
  }

  _stepJarPhysics(dt) {
    this.physicsStepCount += 1;
    const poses = this.capsulePoses;
    const n = poses.length;
    const SUBSTEPS = 4;
    const subDt = dt / SUBSTEPS;
    const grabIdx = this.isDraggingCapsule ? this.grabbedSlot : -1;

    for (let s = 0; s < SUBSTEPS; s++) {
      const gCap = grabIdx >= 0 ? poses[grabIdx] : null;
      for (let i = 0; i < n; i++) {
        const p = poses[i];
        p._px0 = p.x;
        p._py0 = p.y;
        p._pz0 = p.z;
        if (i === grabIdx) {
          // 3D spring-damper kinematic pull toward cursor + helical stirring depth target!
          const dx = this.grabTarget.x - p.x;
          const dy = this.grabTarget.y - p.y;
          const dz = this.grabTarget.z - p.z;
          const gain = 36;
          let tvx = dx * gain;
          let tvy = dy * gain;
          const spd = Math.hypot(tvx, tvy);
          if (spd > 1450) {
            tvx = (tvx / spd) * 1450;
            tvy = (tvy / spd) * 1450;
          }
          const tvz = Math.max(-14, Math.min(14, dz * 18));
          p.vx = p.vx * 0.25 + tvx * 0.75;
          p.vy = p.vy * 0.25 + tvy * 0.75;
          p.vz = p.vz * 0.30 + tvz * 0.70;
          p.omega *= 0.84;
          p.x += p.vx * subDt;
          p.y += p.vy * subDt;
          p.z += p.vz * subDt;
          p.angle += p.omega * subDt;
          constrainCapsuleToGlassJar(p, true);
          continue;
        }

        // Gravity + active 3D hand-shake acceleration (including overturning Z slosh)
        const yCentered = (380 - p.y) / 180;
        p.vy += (1180 + this.shakeAccel.ay) * subDt;
        p.vx += this.shakeAccel.ax * subDt;
        p.vz += (this.shakeAccel.az * (0.65 + 0.55 * yCentered)) * subDt;

        // 3D wake convection around the actively stirred capsule: pushes capsules ahead into/out of Z depth
        // and draws deeper back capsules forward into the low-pressure wake behind it!
        if (gCap) {
          const gSpd = Math.hypot(gCap.vx, gCap.vy);
          if (gSpd > 45) {
            const wx = p.x - gCap.x;
            const wy = p.y - gCap.y;
            const wzPx = (p.z - gCap.z) * Z_DEPTH_PX;
            const dist2 = wx * wx + wy * wy + wzPx * wzPx;
            if (dist2 < 68 * 68 && dist2 > 4) {
              const dist = Math.sqrt(dist2);
              const along = (wx * gCap.vx + wy * gCap.vy) / (dist * gSpd); // +1 ahead of spoon, -1 in wake behind
              const falloff = 1 - dist / 68;
              const zPush = along >= 0
                ? (p.z >= gCap.z ? 1 : -1) * falloff * (gSpd * 0.016)
                : (0.55 - p.z) * falloff * (gSpd * 0.022);
              p.vz += zPush * subDt * 18;
            }
          }
        }

        p.vx *= 0.988;
        p.vy *= 0.988;
        p.vz *= 0.965;
        p.omega *= 0.962;

        p.x += p.vx * subDt;
        p.y += p.vy * subDt;
        p.z += p.vz * subDt;
        p.angle += p.omega * subDt;
      }

      // Decay instantaneous 3D hand-shake acceleration smoothly
      this.shakeAccel.ax *= 0.86;
      this.shakeAccel.ay *= 0.86;
      this.shakeAccel.az *= 0.86;

      // Symmetric Gauss-Seidel pair resolution + guaranteed post-pass glass boundary constraint!
      for (let iter = 0; iter < 2; iter++) {
        const rev = iter === 1;
        for (let idx = 0; idx < n; idx++) {
          const i = rev ? n - 1 - idx : idx;
          const a = poses[i];
          const aIsGrab = i === grabIdx;
          for (let j = i + 1; j < n; j++) {
            const b = poses[j];
            const bIsGrab = j === grabIdx;
            if (aIsGrab || bIsGrab) {
              const wA = aIsGrab ? 0.03 : 1.0;
              const wB = bIsGrab ? 0.03 : 1.0;
              resolveCapsulePairCollision(a, b, wA, wB, 3.0);
            } else {
              resolveCapsulePairCollision(a, b, 1.0, 1.0, 0.25);
            }
          }
        }
        for (let i = 0; i < n; i++) {
          constrainCapsuleToGlassJar(poses[i], i === grabIdx);
        }
      }

      // Eliminate Baumgarte stack phantom velocity: when resting support blocks downward/lateral motion,
      // reconcile velocity with actual realized displacement while preserving upward/inward elastic bounces!
      for (let i = 0; i < n; i++) {
        if (i === grabIdx) continue;
        const p = poses[i];
        const realVx = (p.x - p._px0) / subDt;
        const realVy = (p.y - p._py0) / subDt;
        const realVz = (p.z - p._pz0) / subDt;
        if (p.vy > 0 && realVy < p.vy) {
          p.vy = Math.max(0, realVy) * 0.82 + p.vy * 0.18;
        }
        if (Math.abs(realVx) < Math.abs(p.vx) && realVx * p.vx >= 0) {
          p.vx = realVx * 0.75 + p.vx * 0.25;
        }
        if (Math.abs(realVz) < Math.abs(p.vz) && realVz * p.vz >= 0) {
          p.vz = realVz * 0.75 + p.vz * 0.25;
        }
      }
    }

    // Settle micro-creep damping & 3D kinetic energy check for auto-sleep
    let maxEnergy = 0;
    for (let i = 0; i < n; i++) {
      if (i === grabIdx) continue;
      const p = poses[i];
      p.vz *= 0.92;
      const vzPx = p.vz * Z_DEPTH_PX;
      const e = p.vx * p.vx + p.vy * p.vy + vzPx * vzPx + 260 * p.omega * p.omega;
      if (e < 520 && !this.isShakingJar) {
        p.vx *= 0.66;
        p.vy *= 0.66;
        p.vz *= 0.62;
        p.omega *= 0.65;
      }
      if (e > maxEnergy) maxEnergy = e;
    }
    return maxEnergy > 140;
  }

  setTheme(isNight) {
    if (this.isNight !== isNight) {
      this.isNight = isNight;
      this.render();
    }
  }

  setViewMode(mode) {
    const next = mode === "bookcase" ? "bookcase" : "jar";
    if (this.viewMode !== next) {
      if (next !== "jar") {
        this.pausePhysics();
      }
      this.viewMode = next;
      this.hoveredSlot = -1;
      this._assignSlots();
      this.render();
    }
  }

  setData({ items = [], allItems = [], activeWing = "all", searchQuery = "", selectedKey = "" }) {
    // Use full unlocked pool to keep jar & 6-tier bookcase monumentally full per V6 master card,
    // placing activeWing / matching items in foreground / prime eye-level shelves!
    this.filteredKeys = new Set(items.map((x) => x.key));
    this.allPool = allItems.length >= items.length ? allItems : items;
    this.items = items;
    this.activeWing = activeWing;
    this.searchQuery = String(searchQuery || "").trim();
    this.selectedKey = selectedKey;
    this._assignSlots();
    this.render();
  }

  setSelectedKey(key, triggerPulse = false) {
    this.selectedKey = key;
    this._ensureSelectedInSlots();
    if (triggerPulse) {
      this._triggerSpotlightPulse();
    } else {
      this.render();
    }
  }

  _triggerSpotlightPulse() {
    if (!this.activeVisible) return;
    if (this.flashRaf) cancelAnimationFrame(this.flashRaf);
    const start = performance.now();
    const step = (now) => {
      if (!this.activeVisible) {
        this.flashPhase = 0;
        this.flashRaf = null;
        return;
      }
      const t = Math.min(1, (now - start) / 520);
      this.flashPhase = Math.sin(t * Math.PI);
      this.render();
      if (t < 1) {
        this.flashRaf = requestAnimationFrame(step);
      } else {
        this.flashPhase = 0;
        this.flashRaf = null;
      }
    };
    this.flashRaf = requestAnimationFrame(step);
  }

  _assignSlots() {
    const pool = this.allPool || [];
    if (!pool.length) {
      this.slotItemsJar = [];
      this.slotItemsBook = [];
      return;
    }

    // Prioritize filtered/active-wing items in foreground jar layer (high indices) & eye-level shelves!
    const primary = [];
    const secondary = [];
    for (const it of pool) {
      if (this.filteredKeys.has(it.key)) primary.push(it);
      else secondary.push(it);
    }
    // When viewing a specific wing (and not searching), populate slots from active wing items so 100% of capsules stay vivid & undimmed!
    const useActiveOnly = !this.searchQuery && primary.length > 0;
    const orderedForFront = useActiveOnly ? primary : [...primary, ...secondary];

    // Jar poses are sorted back -> mid -> front; put all unique primary items in front poses first,
    // and deterministically permute deeper background wrap-around so adjacent capsules stay varied!
    const jarCount = this.capsulePoses.length;
    const nPool = orderedForFront.length;
    this.slotItemsJar = new Array(jarCount);
    for (let i = 0; i < jarCount; i++) {
      const poseIdx = jarCount - 1 - i;
      const itemIdx = i < nPool ? i : (i * 17 + 7) % nPool;
      this.slotItemsJar[poseIdx] = orderedForFront[itemIdx];
    }

    // Bookcase poses: put unique primary items starting from Shelf 3 (centerpiece folio) & Shelves 2-4, then permute wrap-around
    const bookCount = this.bookPoses.length;
    this.slotItemsBook = new Array(bookCount);
    const folioIdx = this.bookPoses.findIndex((b) => b.kind === "folio");
    const priorityBookIndices = [];
    if (folioIdx >= 0) priorityBookIndices.push(folioIdx);
    for (let i = 0; i < bookCount; i++) {
      if (i !== folioIdx && (this.bookPoses[i].shelfIdx === 2 || this.bookPoses[i].shelfIdx === 1 || this.bookPoses[i].shelfIdx === 3)) {
        priorityBookIndices.push(i);
      }
    }
    for (let i = 0; i < bookCount; i++) {
      if (!priorityBookIndices.includes(i)) priorityBookIndices.push(i);
    }
    for (let k = 0; k < bookCount; k++) {
      const itemIdx = k < nPool ? k : (k * 19 + 11) % nPool;
      this.slotItemsBook[priorityBookIndices[k]] = orderedForFront[itemIdx];
    }

    this._ensureSelectedInSlots();
  }

  _ensureSelectedInSlots() {
    if (!this.selectedKey || !this.allPool?.length) return;
    const target = this.allPool.find((x) => x.key === this.selectedKey);
    if (!target) return;

    if (this.slotItemsJar.length && !this.slotItemsJar.some((x) => x?.key === this.selectedKey)) {
      const heroSlot = this.slotItemsJar.length - 18;
      this.slotItemsJar[Math.max(0, heroSlot)] = target;
    }
    if (this.slotItemsBook.length && !this.slotItemsBook.some((x) => x?.key === this.selectedKey)) {
      const folioIdx = this.bookPoses.findIndex((b) => b.kind === "folio");
      this.slotItemsBook[folioIdx >= 0 ? folioIdx : 0] = target;
    }
  }

  _getItemAtSlot(slotIdx) {
    if (slotIdx < 0) return null;
    const arr = this.viewMode === "bookcase" ? this.slotItemsBook : this.slotItemsJar;
    return arr[slotIdx] || null;
  }

  _computeTransform(rectW, rectH) {
    // Cover-fit logical 688x702 seamlessly into container
    const scale = Math.max(rectW / LOGICAL_W, rectH / LOGICAL_H);
    const offsetX = (rectW - LOGICAL_W * scale) * 0.5;
    const offsetY = (rectH - LOGICAL_H * scale) * 0.5;
    return { scale, offsetX, offsetY };
  }

  _clientToLogical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const { scale, offsetX, offsetY } = this._computeTransform(rect.width, rect.height);
    return {
      x: (clientX - rect.left - offsetX) / scale,
      y: (clientY - rect.top - offsetY) / scale,
    };
  }

  pickAtLogical(lx, ly) {
    if (this.viewMode === "jar") {
      // Check jar bounds first
      if (ly < 180 || ly > 580) return -1;
      if (Math.abs(lx - 343) > jarHalfWidthAtY(ly) + 6) return -1;

      const testSlot = (idx) => {
        const p = this.capsulePoses[idx];
        const dx = lx - p.x;
        const dy = ly - p.y;
        const cos = Math.cos(-p.angle);
        const sin = Math.sin(-p.angle);
        const rx = (dx * cos - dy * sin) / p.scale;
        const ry = (dx * sin + dy * cos) / p.scale;
        const halfL = 28;
        const R = 10;
        const coreX = Math.max(-(halfL - R), Math.min(halfL - R, rx));
        return (rx - coreX) * (rx - coreX) + ry * ry;
      };

      // Topmost selected capsule gets priority hit-test since it renders on top
      if (this.selectedSlotJar >= 0 && this.selectedSlotJar < this.capsulePoses.length) {
        if (testSlot(this.selectedSlotJar) <= 11.8 * 11.8) {
          return this.selectedSlotJar;
        }
      }

      // Pick front-to-back using dynamic 3D renderOrder (highest z frontmost capsule wins!)
      let nearestIdx = -1;
      let nearestD2 = 20 * 20;
      const order = this.renderOrder;
      for (let k = order.length - 1; k >= 0; k--) {
        const i = order[k];
        const d2 = testSlot(i);
        if (d2 <= 11.8 * 11.8) {
          return i;
        }
        if (d2 < nearestD2) {
          nearestD2 = d2;
          nearestIdx = i;
        }
      }
      return nearestIdx;
    }

    // Bookcase picking (convert logical y 0..702 to 0..695 frame space)
    const by = ly * (695 / LOGICAL_H);
    for (let i = this.bookPoses.length - 1; i >= 0; i--) {
      const b = this.bookPoses[i];
      if (b.kind === "hstack") {
        if (lx >= b.x && lx <= b.x + b.w && by >= b.yFloor - b.h && by <= b.yFloor) {
          return i;
        }
        continue;
      }
      const cx = b.x + b.w * 0.5;
      const cy = b.yFloor - b.h * 0.5;
      const dx = lx - cx;
      const dy = by - cy;
      const cos = Math.cos(-b.lean);
      const sin = Math.sin(-b.lean);
      const rx = dx * cos - dy * sin;
      const ry = dx * sin + dy * cos;
      if (Math.abs(rx) <= b.w * 0.5 + 0.8 && Math.abs(ry) <= b.h * 0.5 + 1) {
        return i;
      }
    }
    return -1;
  }

  render() {
    if (!this.activeVisible) return;
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(2.5, window.devicePixelRatio || 2);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const { scale, offsetX, offsetY } = this._computeTransform(rect.width, rect.height);
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    if (this.viewMode === "bookcase") {
      this._renderBookcase(ctx);
    } else {
      this._renderJar(ctx);
    }

    ctx.restore();
  }

  _renderJar(ctx) {
    const bgKey = this.isNight ? "jar_night" : "jar_day";
    const bg = this.images[bgKey];
    if (bg && bg.complete && bg.naturalWidth) {
      ctx.drawImage(bg, 0, 0, LOGICAL_W, LOGICAL_H);
    } else {
      ctx.fillStyle = this.isNight ? "#121922" : "#DCE3EA";
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    }

    const sprites = this.isNight ? this.spritesNight : this.spritesDay;
    const hasFilter = this.activeWing !== "all" || Boolean(this.searchQuery);

    // Clip all 222 physical capsules inside the blown-glass jar cavity
    ctx.save();
    buildJarClipPath(ctx);
    ctx.clip();

    // Dynamically depth-sort capsules back-to-front (z ascending) every frame so capsules moving forward/back cross naturally!
    const poses = this.capsulePoses;
    const order = this.renderOrder;
    order.sort((aIdx, bIdx) => poses[aIdx].z - poses[bIdx].z);

    let selectedSlot = -1;
    if (
      this.selectedSlotJar >= 0 &&
      this.slotItemsJar[this.selectedSlotJar]?.key === this.selectedKey
    ) {
      selectedSlot = this.selectedSlotJar;
    } else {
      for (let k = order.length - 1; k >= 0; k--) {
        const i = order[k];
        if (this.slotItemsJar[i]?.key === this.selectedKey) {
          selectedSlot = i;
          this.selectedSlotJar = i;
          break;
        }
      }
    }

    const grabSlot = this.isDraggingCapsule ? this.grabbedSlot : -1;
    for (let k = 0; k < order.length; k++) {
      const i = order[k];
      if (i === selectedSlot && i !== grabSlot) continue;
      this._drawSingleCapsule(ctx, i, sprites, hasFilter, i === selectedSlot);
    }

    if (selectedSlot >= 0 && selectedSlot !== grabSlot) {
      this._drawSingleCapsule(ctx, selectedSlot, sprites, hasFilter, true);
    }

    // Blown-Glass Refraction, Curved Shoulder Caustic & Vertical Fresnel Rim Highlights
    this._drawGlassJarOverlay(ctx);
    ctx.restore();
  }

  _drawSingleCapsule(ctx, idx, sprites, hasFilter, isSelected) {
    const p = this.capsulePoses[idx];
    const item = this.slotItemsJar[idx];
    const isHovered = idx === this.hoveredSlot;
    const isMatch = item ? this.filteredKeys.has(item.key) : true;
    const spr = sprites[paletteIndexForItem(item, idx) % sprites.length];

    const isGrabbed = this.isDraggingCapsule && idx === this.grabbedSlot;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    const hoverBoost = isGrabbed
      ? 1.085
      : isSelected
        ? 1.05 + this.flashPhase * 0.05
        : isHovered
          ? 1.035
          : 1.0;
    ctx.scale(p.scale * hoverBoost, p.scale * hoverBoost);

    // STRICTLY 100% SOLID OPAQUE (globalAlpha = 1.0 ALWAYS — zero X-ray ghost bleed-through!)
    ctx.globalAlpha = 1.0;

    // Sprite already carries pre-baked ambient drop shadow (ZERO live shadowBlur!)
    ctx.drawImage(spr.canvas, -spr.w / 2, -spr.h / 2, spr.w, spr.h);

    // Continuous 3D atmospheric interior depth shading (drawn OVER 100% solid opaque sprite — zero X-ray transparency!)
    if (p.z < 0.84 && !isSelected && !isHovered && !isGrabbed) {
      const depthAlpha = Math.max(0, (0.84 - p.z) * (this.isNight ? 0.36 : 0.22));
      if (depthAlpha > 0.01) {
        capsuleStadiumPath(ctx, spr.halfL, spr.R);
        ctx.fillStyle = this.isNight
          ? `rgba(7, 12, 18, ${depthAlpha.toFixed(3)})`
          : `rgba(162, 176, 190, ${depthAlpha.toFixed(3)})`;
        ctx.fill();
      }
    }

    // Active keyword search: dim non-matching capsules via SOLID opaque surface shade (never globalAlpha transparency!)
    if (this.searchQuery && !isMatch && !isSelected && !isHovered) {
      capsuleStadiumPath(ctx, spr.halfL, spr.R);
      ctx.fillStyle = this.isNight ? "rgba(10, 15, 22, 0.50)" : "rgba(210, 218, 226, 0.48)";
      ctx.fill();
    }

    // Search match golden/silver glint
    if (this.searchQuery && isMatch && !isSelected) {
      capsuleStadiumPath(ctx, spr.halfL + 0.5, spr.R + 0.5);
      ctx.strokeStyle = this.isNight ? "rgba(210, 234, 255, 0.78)" : "rgba(255, 245, 212, 0.88)";
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }

    // Hovered or Selected Signature V6 Luminous Contour Ring (Layered zero-shadowBlur GPU strokes -> <0.05ms!)
    if (isSelected || isHovered) {
      ctx.globalAlpha = 1;
      const haloOuter = this.isNight ? "rgba(185, 224, 255, 0.24)" : "rgba(255, 236, 184, 0.32)";
      const haloMid = this.isNight ? "rgba(208, 236, 255, 0.50)" : "rgba(255, 245, 210, 0.58)";
      const haloCore = this.isNight
        ? isSelected ? "#F2F9FF" : "rgba(226, 242, 255, 0.88)"
        : isSelected ? "#FFFDF6" : "rgba(255, 250, 236, 0.94)";

      capsuleStadiumPath(ctx, spr.halfL + 1.4, spr.R + 1.4);
      ctx.strokeStyle = haloOuter;
      ctx.lineWidth = isSelected ? 5.6 + this.flashPhase * 2.4 : 3.8;
      ctx.stroke();

      capsuleStadiumPath(ctx, spr.halfL + 0.9, spr.R + 0.9);
      ctx.strokeStyle = haloMid;
      ctx.lineWidth = isSelected ? 3.2 : 2.2;
      ctx.stroke();

      capsuleStadiumPath(ctx, spr.halfL + 0.6, spr.R + 0.6);
      ctx.strokeStyle = haloCore;
      ctx.lineWidth = isSelected ? 1.85 : 1.35;
      ctx.stroke();
    }

    ctx.restore();
  }

  _drawGlassJarOverlay(ctx) {
    const cx = 343;
    // 1. Crystal-clear glass: ONLY crisp Fresnel edge reflections at outer 7% rims (0% haze over center capsules!)
    const wallGrad = ctx.createLinearGradient(cx - 180, 0, cx + 180, 0);
    if (!this.isNight) {
      wallGrad.addColorStop(0.0, "rgba(255,255,255,0.30)");
      wallGrad.addColorStop(0.038, "rgba(255,255,255,0.44)");
      wallGrad.addColorStop(0.08, "rgba(255,255,255,0.0)");
      wallGrad.addColorStop(0.92, "rgba(255,255,255,0.0)");
      wallGrad.addColorStop(0.962, "rgba(255,255,255,0.34)");
      wallGrad.addColorStop(1.0, "rgba(120,136,150,0.22)");
    } else {
      wallGrad.addColorStop(0.0, "rgba(190,215,238,0.16)");
      wallGrad.addColorStop(0.038, "rgba(225,242,255,0.28)");
      wallGrad.addColorStop(0.08, "rgba(0,0,0,0.0)");
      wallGrad.addColorStop(0.92, "rgba(0,0,0,0.0)");
      wallGrad.addColorStop(0.962, "rgba(205,228,248,0.22)");
      wallGrad.addColorStop(1.0, "rgba(8,13,20,0.34)");
    }
    ctx.fillStyle = wallGrad;
    ctx.fillRect(158, 178, 370, 404);

    // 2. Upper curved glass shoulder caustic reflection band
    const shoulderGrad = ctx.createLinearGradient(200, 182, 480, 232);
    shoulderGrad.addColorStop(0.0, "rgba(255,255,255,0)");
    shoulderGrad.addColorStop(0.28, this.isNight ? "rgba(225,242,255,0.24)" : "rgba(255,255,255,0.48)");
    shoulderGrad.addColorStop(0.62, this.isNight ? "rgba(225,242,255,0.12)" : "rgba(255,255,255,0.26)");
    shoulderGrad.addColorStop(1.0, "rgba(255,255,255,0)");
    ctx.strokeStyle = shoulderGrad;
    ctx.lineWidth = 7;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(192, 216);
    ctx.quadraticCurveTo(343, 190, 492, 216);
    ctx.stroke();

    // 3. Crisp left vertical blown-glass specular streak
    const specL = ctx.createLinearGradient(0, 215, 0, 545);
    specL.addColorStop(0.0, "rgba(255,255,255,0)");
    specL.addColorStop(0.15, this.isNight ? "rgba(228,244,255,0.26)" : "rgba(255,255,255,0.46)");
    specL.addColorStop(0.85, this.isNight ? "rgba(228,244,255,0.18)" : "rgba(255,255,255,0.34)");
    specL.addColorStop(1.0, "rgba(255,255,255,0)");
    ctx.strokeStyle = specL;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(175, 224);
    ctx.lineTo(175, 538);
    ctx.stroke();

    // 4. Glass jar outer rim contour
    buildJarClipPath(ctx);
    ctx.strokeStyle = this.isNight ? "rgba(185, 210, 232, 0.28)" : "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  _renderBookcase(ctx) {
    const bgKey = this.isNight ? "book_night" : "book_day";
    const bg = this.images[bgKey];
    // bookcase_frame is 688 x 695 -> draw stretched gently to 688 x 702 (1% ratio, shelf floors scale by 702/695)
    const sy = LOGICAL_H / 695;
    if (bg && bg.complete && bg.naturalWidth) {
      ctx.drawImage(bg, 0, 0, LOGICAL_W, LOGICAL_H);
    } else {
      ctx.fillStyle = this.isNight ? "#121922" : "#DCE3EA";
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    }

    ctx.save();
    ctx.scale(1, sy);

    // Draw sculpted marble / basalt scroll bookends
    for (const be of this.bookends) {
      drawSculptedBookend(ctx, be, this.isNight);
    }

    const palettes = this.isNight ? NIGHT_BOOK_PALETTES : DAY_BOOK_PALETTES;
    const hasFilter = this.activeWing !== "all" || Boolean(this.searchQuery);

    let selectedSlot = -1;
    if (
      this.selectedSlotBook >= 0 &&
      this.slotItemsBook[this.selectedSlotBook]?.key === this.selectedKey
    ) {
      selectedSlot = this.selectedSlotBook;
    } else {
      for (let i = 0; i < this.bookPoses.length; i++) {
        if (this.slotItemsBook[i]?.key === this.selectedKey) {
          selectedSlot = i;
          this.selectedSlotBook = i;
          break;
        }
      }
    }

    for (let i = 0; i < this.bookPoses.length; i++) {
      if (i === selectedSlot) continue;
      this._drawSingleBook(ctx, i, palettes, hasFilter, false);
    }
    if (selectedSlot >= 0) {
      this._drawSingleBook(ctx, selectedSlot, palettes, hasFilter, true);
    }

    ctx.restore();
  }

  _drawSingleBook(ctx, idx, palettes, hasFilter, isSelected) {
    const b = this.bookPoses[idx];
    const item = this.slotItemsBook[idx];
    const isHovered = idx === this.hoveredSlot;
    const isMatch = item ? this.filteredKeys.has(item.key) : true;
    const hVal = hashStr(item?.key || String(idx));
    const pal = palettes[hVal % palettes.length];

    ctx.save();
    // STRICTLY 100% SOLID OPAQUE BOOKS (zero transparent ghosting!)
    ctx.globalAlpha = 1.0;

    if (b.kind === "hstack") {
      const yTop = b.yFloor - b.h - (isHovered || isSelected ? 1.5 : 0);
      const g = ctx.createLinearGradient(0, yTop, 0, yTop + b.h);
      g.addColorStop(0, pal.hi);
      g.addColorStop(0.5, pal.mid);
      g.addColorStop(1, pal.lo);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.roundRect(b.x, yTop, b.w, b.h, 1.5);
      ctx.fill();
      // Fine page block inset on horizontal stack
      ctx.fillStyle = this.isNight ? "#9BA6B2" : "#F3F1EB";
      ctx.fillRect(b.x + 4, yTop + 2.5, b.w - 8, b.h - 5);
      if (isSelected || isHovered) {
        ctx.strokeStyle = this.isNight ? "#E6F4FF" : "#FFFBF0";
        ctx.lineWidth = isSelected ? 1.8 : 1.2;
        ctx.strokeRect(b.x, yTop, b.w, b.h);
      }
      ctx.restore();
      return;
    }

    const pullUp = isSelected ? 2.5 + this.flashPhase * 1.5 : isHovered ? 2.2 : 0;
    const cx = b.x + b.w * 0.5;
    const cy = b.yFloor - b.h * 0.5 - pullUp;

    ctx.translate(cx, cy);
    ctx.rotate(b.lean);

    const hw = b.w * 0.5;
    const hh = b.h * 0.5;

    // Fast zero-blur ambient shelf contact shadow (<0.01ms vs expensive CoreGraphics shadowBlur!)
    ctx.fillStyle = this.isNight ? "rgba(0, 0, 0, 0.36)" : "rgba(35, 45, 56, 0.16)";
    ctx.fillRect(-hw + 1.4, -hh + 1.0, b.w, b.h);

    if (b.kind === "folio") {
      // Iconic Shelf 3 front-facing embossed classical crest volume
      const fg = ctx.createLinearGradient(-hw, -hh, hw, hh);
      if (!this.isNight) {
        fg.addColorStop(0, "#BDD0DE");
        fg.addColorStop(0.5, "#9EB4C5");
        fg.addColorStop(1, "#7F96A8");
      } else {
        fg.addColorStop(0, "#506477");
        fg.addColorStop(0.5, "#384A5C");
        fg.addColorStop(1, "#22303E");
      }
      ctx.fillStyle = fg;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, b.w, b.h, 2);
      ctx.fill();
      ctx.shadowColor = "transparent";

      // Embossed champagne-gold / silver filigree border & central Muse lyre medallion
      const foil = this.isNight ? "rgba(210, 204, 188, 0.78)" : "rgba(218, 203, 166, 0.92)";
      ctx.strokeStyle = foil;
      ctx.lineWidth = 0.95;
      ctx.strokeRect(-hw + 4.5, -hh + 4.5, b.w - 9, b.h - 9);
      ctx.strokeRect(-hw + 7, -hh + 7, b.w - 14, b.h - 14);
      // Classical oval wreath + miniature engraved Muse lyre
      ctx.beginPath();
      ctx.ellipse(0, 0, 10.5, 13.5, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-4.5, -5.5);
      ctx.bezierCurveTo(-7, -0.5, -5.5, 5.5, -2.2, 7.2);
      ctx.lineTo(2.2, 7.2);
      ctx.bezierCurveTo(5.5, 5.5, 7, -0.5, 4.5, -5.5);
      ctx.moveTo(-5.2, -5.5);
      ctx.lineTo(5.2, -5.5);
      ctx.moveTo(-1.6, -5.5);
      ctx.lineTo(-1.6, 7);
      ctx.moveTo(1.6, -5.5);
      ctx.lineTo(1.6, 7);
      ctx.stroke();
      // Tiny brass fore-edge clasp
      ctx.fillStyle = foil;
      ctx.fillRect(hw - 3, -2.2, 3.6, 4.4);
    } else {
      // Cylindrical fine cloth/leather spine gradient
      const sg = ctx.createLinearGradient(-hw, 0, hw, 0);
      sg.addColorStop(0.0, pal.lo);
      sg.addColorStop(0.18, pal.hi);
      sg.addColorStop(0.55, pal.mid);
      sg.addColorStop(0.88, pal.lo);
      sg.addColorStop(1.0, this.isNight ? "#0E141B" : "#6D7A86");

      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.roundRect(-hw, -hh, b.w, b.h, [1.6, 1.6, 0.6, 0.6]);
      ctx.fill();
      ctx.shadowColor = "transparent";

      // Raised bamboo-joint spine cords (立体竹节凸脊) & gold/silver foil rules
      const ribYs =
        b.ribMode === 0
          ? [-hh + 11, -hh + 24, hh - 24, hh - 11]
          : b.ribMode === 2
            ? [-hh + 9, -hh + 21, 0, hh - 21, hh - 9]
            : [-hh + 12, hh - 12];

      for (const ry of ribYs) {
        ctx.strokeStyle = this.isNight ? "rgba(225,235,245,0.28)" : "rgba(255,255,255,0.52)";
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(-hw + 0.8, ry - 0.6);
        ctx.lineTo(hw - 0.8, ry - 0.6);
        ctx.stroke();

        ctx.strokeStyle = this.isNight ? "rgba(0,0,0,0.48)" : "rgba(65,76,88,0.26)";
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(-hw + 0.8, ry + 0.7);
        ctx.lineTo(hw - 0.8, ry + 0.7);
        ctx.stroke();
      }

      // Fine electrum foil hairlines
      ctx.strokeStyle = pal.foil;
      ctx.lineWidth = 0.65;
      ctx.beginPath();
      ctx.moveTo(-hw + 1.5, -hh + 6);
      ctx.lineTo(hw - 1.5, -hh + 6);
      ctx.moveTo(-hw + 1.5, hh - 6);
      ctx.lineTo(hw - 1.5, hh - 6);
      ctx.stroke();

      // Miniature brushed metal spine cartouche / clasp
      if (b.hasClasp || item?.isStarred) {
        const cw = Math.min(b.w - 4, 8.5);
        ctx.fillStyle = pal.foil;
        ctx.fillRect(-cw / 2, -5, cw, 10);
        ctx.strokeStyle = this.isNight ? "rgba(15,20,26,0.6)" : "rgba(80,70,55,0.45)";
        ctx.lineWidth = 0.5;
        ctx.strokeRect(-cw / 2, -5, cw, 10);
      }
    }

    // Search match subtle highlight
    if (this.searchQuery && isMatch && !isSelected) {
      ctx.strokeStyle = this.isNight ? "rgba(205,232,255,0.78)" : "rgba(255,244,208,0.92)";
      ctx.lineWidth = 1.35;
      ctx.strokeRect(-hw, -hh, b.w, b.h);
    }

    // Selected or Hovered Illumination + Hanging Champagne Silk Ribbon Tail (Zero live shadowBlur!)
    if (isSelected || isHovered) {
      ctx.globalAlpha = 1;
      const haloOuter = this.isNight ? "rgba(190, 226, 255, 0.25)" : "rgba(255, 238, 192, 0.34)";
      const haloCore = this.isNight
        ? isSelected ? "#EFF8FF" : "rgba(220,240,255,0.88)"
        : isSelected ? "#FFFDF5" : "rgba(255,248,228,0.92)";
      ctx.strokeStyle = haloOuter;
      ctx.lineWidth = isSelected ? 4.8 + this.flashPhase * 2.0 : 3.2;
      ctx.strokeRect(-hw - 0.8, -hh - 0.8, b.w + 1.6, b.h + 1.6);

      ctx.strokeStyle = haloCore;
      ctx.lineWidth = isSelected ? 1.75 : 1.25;
      ctx.strokeRect(-hw - 0.3, -hh - 0.3, b.w + 0.6, b.h + 0.6);

      if (isSelected) {
        // Delicate twin silk bookmark ribbons draping slightly over the shelf ledge
        ctx.fillStyle = this.isNight ? "#CBD5E0" : "#EFE9DC";
        ctx.beginPath();
        ctx.moveTo(-2.6, hh);
        ctx.lineTo(-0.4, hh);
        ctx.lineTo(-1.2, hh + 13);
        ctx.lineTo(-3.4, hh + 12);
        ctx.closePath();
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(0.6, hh);
        ctx.lineTo(2.8, hh);
        ctx.lineTo(3.5, hh + 11.5);
        ctx.lineTo(1.2, hh + 12.5);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.restore();
  }
}

/**
 * Draws the 1:1 unscrewed two-half jade/basalt capsule shells + detached gold/platinum ferrule ring
 * resting diagonally on the top-right corner of the cotton paper sheet (matching V6 master card!).
 */
export function renderUnscrewedCornerCapsule(canvas, item, isNight = false) {
  if (!canvas) return;
  const dpr = Math.min(2.5, window.devicePixelRatio || 2);
  const w = 156;
  const h = 112;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const palettes = isNight ? NIGHT_CAPSULE_PALETTES : DAY_CAPSULE_PALETTES;
  const pal = palettes[paletteIndexForItem(item, 1) % palettes.length];

  // Helper to draw one hemispherical jade half-shell (length 36, diameter 24)
  const drawHalfShell = (cx, cy, angle, hollowFacingRight) => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    const R = 12.5;
    const bodyLen = 22;

    // Soft cast shadow onto paper & marble corner
    ctx.shadowColor = isNight ? "rgba(0,0,0,0.58)" : "rgba(38,48,58,0.24)";
    ctx.shadowBlur = 10;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 6;

    ctx.beginPath();
    if (hollowFacingRight) {
      ctx.arc(-bodyLen * 0.35, 0, R, Math.PI * 0.5, Math.PI * 1.5);
      ctx.lineTo(bodyLen * 0.65, -R);
      ctx.ellipse(bodyLen * 0.65, 0, 4.2, R, 0, -Math.PI * 0.5, Math.PI * 0.5);
    } else {
      ctx.ellipse(-bodyLen * 0.65, 0, 4.2, R, 0, Math.PI * 0.5, Math.PI * 1.5);
      ctx.lineTo(bodyLen * 0.35, -R);
      ctx.arc(bodyLen * 0.35, 0, R, -Math.PI * 0.5, Math.PI * 0.5);
    }
    ctx.closePath();

    const g = ctx.createLinearGradient(0, -R, 0, R);
    g.addColorStop(0.0, pal.hi);
    g.addColorStop(0.32, pal.hi);
    g.addColorStop(0.68, pal.mid);
    g.addColorStop(1.0, pal.lo);
    ctx.fillStyle = g;
    ctx.fill();
    ctx.shadowColor = "transparent";

    // Glossy dome highlight streak
    ctx.strokeStyle = isNight ? "rgba(230,244,255,0.42)" : "rgba(255,255,255,0.75)";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    if (hollowFacingRight) {
      ctx.arc(-bodyLen * 0.35, 0, R - 3, Math.PI * 1.1, Math.PI * 1.48);
      ctx.lineTo(bodyLen * 0.45, -(R - 3));
    } else {
      ctx.moveTo(-bodyLen * 0.45, -(R - 3));
      ctx.lineTo(bodyLen * 0.35, -(R - 3));
      ctx.arc(bodyLen * 0.35, 0, R - 3, -Math.PI * 0.5, -Math.PI * 0.15);
    }
    ctx.stroke();

    // Hollow translucent jade opening ellipse
    const openX = hollowFacingRight ? bodyLen * 0.65 : -bodyLen * 0.65;
    ctx.fillStyle = isNight ? "#16202A" : "#8FA29E";
    ctx.beginPath();
    ctx.ellipse(openX, 0, 4.1, R - 1.2, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = pal.hi;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(openX, 0, 4.1, R - 0.8, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  };

  // Left upper jade half-shell (angled ~48 deg)
  drawHalfShell(64, 34, 0.78, true);
  // Right lower jade half-shell (angled ~-26 deg)
  drawHalfShell(118, 56, -0.46, false);

  // Detached brushed champagne-gold / platinum-silver ferrule ring resting below
  ctx.save();
  ctx.translate(80, 77);
  ctx.shadowColor = isNight ? "rgba(0,0,0,0.55)" : "rgba(45,40,30,0.24)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetX = 1;
  ctx.shadowOffsetY = 3.5;

  const rg = ctx.createLinearGradient(-11, -11, 11, 11);
  if (!isNight) {
    rg.addColorStop(0.0, "#F5EDD8");
    rg.addColorStop(0.35, "#B7A888");
    rg.addColorStop(0.7, "#7A6D53");
    rg.addColorStop(1.0, "#DFD4BA");
  } else {
    rg.addColorStop(0.0, "#EDF4FC");
    rg.addColorStop(0.4, "#9BA5B0");
    rg.addColorStop(0.75, "#525B65");
    rg.addColorStop(1.0, "#C5CFD9");
  }
  ctx.strokeStyle = rg;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(0, 0, 9.6, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}
