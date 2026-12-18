/**
 * III · MUSE — Level 1 Merged Grand Hall Stage (`muse-hall.js`)
 * - 1:1 Pixel-aligned Day (D-01 Paros Marble) & Night (N-03 Astral Basalt) 1920x1080 rotunda
 * - 4 Crystal Solid-Capsule Pillars + 4 Recessed Arched 6-Tier Bookcases + Central Muse Lyre Statue
 * - Zero padlocks/crossbars, zero idle RAF loop (0% idle CPU/GPU), architectural arch & column light-wash hover
 */

const HALL_W = 1920;
const HALL_H = 1080;

const HALL_URLS = {
  day: "/assets/muse/grand_hall_day.webp",
  night: "/assets/muse/grand_hall_night.webp",
};

/**
 * 9 non-overlapping normalized architectural hit-zones [x0, y0, x1, y1] in 1920x1080 master space:
 * Left-to-right rhythm: Pillar1 — Book1 — Pillar2 — Book2 — [Muse Statue] — Book3 — Pillar3 — Book4 — Pillar4
 */
export const HALL_TARGETS = [
  {
    id: "pillar_core",
    kind: "pillar",
    wing: "core",
    wingEn: "Core",
    wingZh: "核心圣龛",
    actionZh: "水晶胶囊圣柱 · 点击进入圣瓮抽取与三维搅动",
    box: [0.016, 0.042, 0.098, 0.930],
    shaft: [0.024, 0.115, 0.090, 0.875],
  },
  {
    id: "book_core",
    kind: "bookcase",
    wing: "core",
    wingEn: "Core",
    wingZh: "核心圣龛",
    actionZh: "拱廊藏书阁 · 点击进入六层书阁翻阅双开手稿",
    box: [0.124, 0.285, 0.228, 0.838],
    archSpringY: 0.415,
  },
  {
    id: "pillar_academy",
    kind: "pillar",
    wing: "academy",
    wingEn: "Academy",
    wingZh: "学术科研",
    actionZh: "青瓷胶囊圣柱 · 点击进入圣瓮抽取与三维搅动",
    box: [0.244, 0.322, 0.295, 0.848],
    shaft: [0.251, 0.372, 0.289, 0.808],
  },
  {
    id: "book_academy",
    kind: "bookcase",
    wing: "academy",
    wingEn: "Academy",
    wingZh: "学术科研",
    actionZh: "学术藏书拱廊 · 点击进入六层书阁翻阅双开手稿",
    box: [0.298, 0.392, 0.394, 0.798],
    archSpringY: 0.485,
  },
  {
    id: "statue_muse",
    kind: "statue",
    wing: "oracle",
    wingEn: "Muse Oracle",
    wingZh: "缪斯神谕",
    actionZh: "轻触缪斯七弦琴 · 随机盲抽唤醒一枚典藏记忆",
    box: [0.450, 0.548, 0.550, 0.900],
  },
  {
    id: "book_atelier",
    kind: "bookcase",
    wing: "atelier",
    wingEn: "Atelier",
    wingZh: "工程造物",
    actionZh: "造物藏书拱廊 · 点击进入六层书阁翻阅双开手稿",
    box: [0.606, 0.392, 0.702, 0.798],
    archSpringY: 0.485,
  },
  {
    id: "pillar_atelier",
    kind: "pillar",
    wing: "atelier",
    wingEn: "Atelier",
    wingZh: "工程造物",
    actionZh: "雾蓝胶囊圣柱 · 点击进入圣瓮抽取与三维搅动",
    box: [0.705, 0.320, 0.756, 0.848],
    shaft: [0.711, 0.372, 0.749, 0.808],
  },
  {
    id: "book_sanctuary",
    kind: "bookcase",
    wing: "sanctuary",
    wingEn: "Sanctuary",
    wingZh: "私密心绪",
    actionZh: "心绪藏书拱廊 · 点击进入六层书阁翻阅私密手稿",
    lockedActionZh: "心绪藏书拱廊 · 点击单窗唤醒私密心绪圣龛",
    box: [0.772, 0.285, 0.876, 0.838],
    archSpringY: 0.415,
  },
  {
    id: "pillar_sanctuary",
    kind: "pillar",
    wing: "sanctuary",
    wingEn: "Sanctuary",
    wingZh: "私密心绪",
    actionZh: "心绪胶囊圣柱 · 点击进入圣瓮抽取私密心绪胶囊",
    lockedActionZh: "心绪胶囊圣柱 · 点击单窗唤醒私密心绪圣龛",
    box: [0.902, 0.042, 0.984, 0.930],
    shaft: [0.910, 0.115, 0.976, 0.875],
  },
];

function traceArchBayPath(ctx, x0, y0, x1, y1, springY) {
  const cx = (x0 + x1) * 0.5;
  const rx = (x1 - x0) * 0.5;
  const ry = Math.max(12, springY - y0);
  ctx.beginPath();
  ctx.moveTo(x0, y1);
  ctx.lineTo(x0, springY);
  ctx.ellipse(cx, springY, rx, ry, 0, Math.PI, 0, false);
  ctx.lineTo(x1, y1);
  ctx.closePath();
}

export class MuseGrandHallStage {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.callbacks = callbacks;

    this.isNight = document.documentElement.getAttribute("data-theme") === "night";
    this.hoveredId = null;
    this.highlightedWing = null; // Optional wing highlight when hovering top nav tab
    this.moveRaf = null;
    this._pendingMove = null;
    this.renderCount = 0;
    if (canvas) {
      canvas.__museHallStage = this;
    }

    this.images = {};
    for (const [k, url] of Object.entries(HALL_URLS)) {
      const img = new Image();
      img.decoding = "async";
      img.onload = () => this.render();
      img.src = url;
      this.images[k] = img;
    }

    this._bindEvents();
  }

  _computeTransform(rectW, rectH) {
    // Cover-fit 1920x1080 while keeping 100% of all 4 outer pillars & central statue visible
    const scale = Math.max(rectW / HALL_W, rectH / HALL_H);
    const offsetX = (rectW - HALL_W * scale) * 0.5;
    const offsetY = (rectH - HALL_H * scale) * 0.5;
    return { scale, offsetX, offsetY };
  }

  _clientToNorm(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const { scale, offsetX, offsetY } = this._computeTransform(rect.width, rect.height);
    const lx = (clientX - rect.left - offsetX) / scale;
    const ly = (clientY - rect.top - offsetY) / scale;
    return { nx: lx / HALL_W, ny: ly / HALL_H };
  }

  pickTargetAtNorm(nx, ny) {
    for (const t of HALL_TARGETS) {
      const [x0, y0, x1, y1] = t.box;
      if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) {
        return t;
      }
    }
    return null;
  }

  _bindEvents() {
    this._onMove = (e) => {
      this._pendingMove = { clientX: e.clientX, clientY: e.clientY };
      if (this.moveRaf) return;
      this.moveRaf = requestAnimationFrame(() => {
        this.moveRaf = null;
        const ev = this._pendingMove;
        if (!ev) return;
        const norm = this._clientToNorm(ev.clientX, ev.clientY);
        const hit = norm ? this.pickTargetAtNorm(norm.nx, norm.ny) : null;
        const nextId = hit ? hit.id : null;
        if (nextId !== this.hoveredId) {
          this.hoveredId = nextId;
          this.canvas.style.cursor = hit ? "pointer" : "default";
          this.render();
          this.callbacks.onHoverTarget?.(hit, ev.clientX, ev.clientY, true);
        } else if (hit) {
          this.callbacks.onHoverTarget?.(hit, ev.clientX, ev.clientY, false);
        }
      });
    };

    this._onLeave = () => {
      this._pendingMove = null;
      if (this.moveRaf) {
        cancelAnimationFrame(this.moveRaf);
        this.moveRaf = null;
      }
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        this.canvas.style.cursor = "default";
        this.render();
      }
      this.callbacks.onHoverTarget?.(null, 0, 0, true);
    };

    this._onClick = (e) => {
      if (e.button !== 0) return;
      const norm = this._clientToNorm(e.clientX, e.clientY);
      if (!norm) return;
      const hit = this.pickTargetAtNorm(norm.nx, norm.ny);
      if (hit) {
        this.callbacks.onSelectTarget?.(hit);
      }
    };

    this.canvas.addEventListener("pointermove", this._onMove, { passive: true });
    this.canvas.addEventListener("pointerleave", this._onLeave);
    this.canvas.addEventListener("click", this._onClick);
  }

  setTheme(isNight) {
    if (this.isNight !== isNight) {
      this.isNight = isNight;
      this.render();
    }
  }

  setHighlightedWing(wingId = null) {
    const next = wingId || null;
    if (this.highlightedWing !== next) {
      this.highlightedWing = next;
      this.render();
    }
  }

  destroy() {
    this.canvas.removeEventListener("pointermove", this._onMove);
    this.canvas.removeEventListener("pointerleave", this._onLeave);
    this.canvas.removeEventListener("click", this._onClick);
    if (this.moveRaf) cancelAnimationFrame(this.moveRaf);
  }

  render() {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    this.renderCount += 1;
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

    const img = this.isNight ? this.images.night : this.images.day;
    if (img && img.complete && img.naturalWidth) {
      ctx.drawImage(img, 0, 0, HALL_W, HALL_H);
    } else {
      ctx.fillStyle = this.isNight ? "#11171E" : "#E8EDF2";
      ctx.fillRect(0, 0, HALL_W, HALL_H);
    }

    // Draw subtle architectural museum light-wash on hovered target (or top-nav highlighted wing pair)
    for (const t of HALL_TARGETS) {
      const isDirectHover = t.id === this.hoveredId;
      const isWingPeer = Boolean(this.highlightedWing && t.wing === this.highlightedWing);
      if (!isDirectHover && !isWingPeer) continue;
      this._drawTargetLuminance(ctx, t, isDirectHover ? 1.0 : 0.68);
    }

    ctx.restore();
  }

  _drawTargetLuminance(ctx, t, strength = 1.0) {
    // Pure zero-wireframe museum spotlight wash (fades smoothly to 0 alpha at outer edge — ZERO hard border lines!)
    ctx.save();
    ctx.globalCompositeOperation = this.isNight ? "screen" : "source-over";

    const box = t.kind === "pillar" && t.shaft ? t.shaft : t.box;
    const cx = ((box[0] + box[2]) * 0.5) * HALL_W;
    const cy =
      t.kind === "bookcase"
        ? ((box[1] * 0.38 + box[3] * 0.62)) * HALL_H
        : ((box[1] + box[3]) * 0.5) * HALL_H;
    const rx = Math.max(48, ((box[2] - box[0]) * 0.68) * HALL_W);
    const ry = Math.max(72, ((box[3] - box[1]) * 0.56) * HALL_H);

    ctx.translate(cx, cy);
    ctx.scale(rx, ry);

    const glow = ctx.createRadialGradient(0, 0, 0.04, 0, 0, 1.0);
    if (this.isNight) {
      glow.addColorStop(0.0, `rgba(214, 234, 255, ${(0.28 * strength).toFixed(3)})`);
      glow.addColorStop(0.48, `rgba(190, 218, 248, ${(0.14 * strength).toFixed(3)})`);
      glow.addColorStop(1.0, "rgba(190, 218, 248, 0)");
    } else {
      glow.addColorStop(0.0, `rgba(255, 250, 234, ${(0.42 * strength).toFixed(3)})`);
      glow.addColorStop(0.50, `rgba(255, 246, 218, ${(0.19 * strength).toFixed(3)})`);
      glow.addColorStop(1.0, "rgba(255, 246, 218, 0)");
    }

    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 1.0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}
