/**
 * OLYMPUS · 万神总殿 — WebGL2 120fps Continuous 360° Cylindrical Pantheon Engine (v2.2)
 *
 * Optimizations:
 * - Zero HTML hitbox overlay: uDoorHover + uHoverBay drive organic 3D light-slit & crest gleam on hover
 * - Coaxial door-slit -> floor reflection alignment (zero horizontal threshold seam at v=567)
 * - Refined inlaid 1px electrum / champagne-silver standby panel borders & recessed handles
 * - preserveDrawingBuffer: false for half Metal memory bandwidth at 120fps
 */

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2( 3.0, -1.0),
  vec2(-1.0,  3.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 outColor;

uniform sampler2D uAtlasDay;
uniform sampler2D uAtlasNight;
uniform sampler2D uDomeDay;
uniform sampler2D uDomeNight;
uniform vec2 uViewport;
uniform float uCamTheta;
uniform float uNightMix;
uniform float uZoom;
uniform float uExposure;
uniform float uAwakenOpen;
uniform float uPortalPush;
uniform float uDoorHover;    // Smooth 0..1 hover state on a 3D door
uniform float uOculusHover;  // Smooth 0..1 hover state on the zenith Pantheon Oculus
uniform int uHoverBay;       // 0..7 hovered bay index (-1 if none)
uniform float uBayActive[8];
uniform int uBaySlot[8];

const float PI = 3.141592653589793;
const float PANINI_F = 1080.0;
const float PANINI_K = 2.15;
const float HORIZON_Y = 532.0;
const float VERT_F = 748.0;
const float BASE_ZOOM = 0.915;

float rectBorderMask(vec2 p, vec2 bMin, vec2 bMax, vec2 fw) {
  vec2 center = 0.5 * (bMin + bMax);
  vec2 halfSize = 0.5 * (bMax - bMin);
  vec2 d = abs(p - center) - halfSize;
  float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  float pxScale = max(0.00001, 0.5 * (fw.x + fw.y));
  float distPx = abs(sd) / pxScale;
  return 1.0 - smoothstep(0.30, 1.18, distPx);
}

vec3 sampleTile(int slot, float uLocal, float vNorm, vec2 dX, vec2 dY) {
  float uClamped = clamp(uLocal, 0.6 / 512.0, 1.0 - 0.6 / 512.0);
  float uAtlas = (float(slot) + uClamped) / 5.0;
  float vFold = (vNorm <= 0.997) ? vNorm : max(0.755, 1.994 - vNorm);
  vec2 uv = vec2(uAtlas, clamp(vFold, 0.0015, 0.997));
  vec3 cDay = textureGrad(uAtlasDay, uv, dX, dY).rgb;
  vec3 cNight = textureGrad(uAtlasNight, uv, dX, dY).rgb;
  return mix(cDay, cNight, uNightMix);
}

float angleDiff(float a, float b) {
  return mod(a - b + 540.0, 360.0) - 180.0;
}

void main() {
  float winAspect = uViewport.x / max(1.0, uViewport.y);
  // Adaptive horizontal-FOV viewport: vertical height is locked to 768 virtual units (top Oculus & bottom floor never crop!),
  // while dragging the window wider/narrower expands or trims left & right sides symmetrically with 1:1 square pixels!
  vec2 scr = vec2(688.0 + (vUv.x - 0.5) * (768.0 * winAspect), vUv.y * 768.0);
  vec2 normUv = vec2(scr.x / 1376.0, scr.y / 768.0);

  vec2 pivot = mix(vec2(688.0, 488.0), vec2(688.0, 415.0), uPortalPush);
  float effZoom = uZoom * (1.0 + uPortalPush * 1.35);

  float dx = (scr.x - pivot.x) / effZoom;
  float syZoomed = pivot.y + (scr.y - pivot.y) / effZoom;

  // Pure uniform 0.915 homothety around floor (688, 580) + conformal Stereographic Panini (zero side-door distortion!)
  float dxM = dx / BASE_ZOOM;
  float syM = 580.0 + (syZoomed - 580.0) / BASE_ZOOM;

  float thetaRelRad = PANINI_K * atan(dxM / PANINI_F);
  float thetaRelDeg = thetaRelRad * (180.0 / PI);
  float scaleY = sqrt(1.0 + (dxM / VERT_F) * (dxM / VERT_F));
  float v = HORIZON_Y + (syM - HORIZON_Y) / scaleY;
  float vNorm = v / 768.0;

  float thetaWorld = mod(uCamTheta + thetaRelDeg + 3600.0, 360.0);
  float shifted = mod(thetaWorld + 22.5, 360.0);
  int bayIdx = clamp(int(floor(shifted / 45.0)), 0, 7);
  float uLocal = fract(shifted / 45.0);

  float duScreen = max(0.00001, abs(dFdx(thetaRelDeg)) / 45.0);
  float dvScreen = max(0.00001, abs(dFdy(vNorm)));
  vec2 gradX = vec2(duScreen / 5.0, dFdx(vNorm));
  vec2 gradY = vec2(dFdy(thetaRelDeg) / (45.0 * 5.0), dvScreen);

  vec3 baseStone = sampleTile(0, uLocal, vNorm, gradX, gradY);
  vec3 col = baseStone;

  vec2 uvLocal = vec2(uLocal, vNorm);
  vec2 fw = vec2(duScreen, dvScreen);
  float isHoveredBay = (bayIdx == uHoverBay) ? uDoorHover : 0.0;

  if (uBayActive[bayIdx] > 0.5) {
    // State ② Standby: subtle inlaid 1px pale-electrum / champagne-silver panel hairlines
    float hairline = 0.0;
    if (uLocal > 0.27 && uLocal < 0.73 && vNorm > 0.31 && vNorm < 0.74) {
      vec2 lX = vec2(0.312, 0.463);
      vec2 rX = vec2(0.537, 0.688);
      vec2 tY = vec2(259.0 / 768.0, 309.0 / 768.0);
      vec2 mY = vec2(339.0 / 768.0, 465.0 / 768.0);
      vec2 bY = vec2(501.0 / 768.0, 550.0 / 768.0);

      hairline = max(hairline, rectBorderMask(uvLocal, vec2(lX.x, tY.x), vec2(lX.y, tY.y), fw));
      hairline = max(hairline, rectBorderMask(uvLocal, vec2(lX.x, mY.x), vec2(lX.y, mY.y), fw));
      hairline = max(hairline, rectBorderMask(uvLocal, vec2(lX.x, bY.x), vec2(lX.y, bY.y), fw));

      hairline = max(hairline, rectBorderMask(uvLocal, vec2(rX.x, tY.x), vec2(rX.y, tY.y), fw));
      hairline = max(hairline, rectBorderMask(uvLocal, vec2(rX.x, mY.x), vec2(rX.y, mY.y), fw));
      hairline = max(hairline, rectBorderMask(uvLocal, vec2(rX.x, bY.x), vec2(rX.y, bY.y), fw));

      // Delicate 1px outline door handles (no thick white blocks)
      hairline = max(hairline, 0.65 * rectBorderMask(uvLocal, vec2(0.481, 472.0/768.0), vec2(0.487, 493.0/768.0), fw));
      hairline = max(hairline, 0.65 * rectBorderMask(uvLocal, vec2(0.513, 472.0/768.0), vec2(0.519, 493.0/768.0), fw));
    }

    vec3 electrumDay = vec3(0.735, 0.702, 0.638);
    vec3 electrumNight = vec3(0.665, 0.642, 0.595);
    vec3 electrumCol = mix(electrumDay, electrumNight, uNightMix);
    float wireAlpha = mix(0.48, 0.40, uNightMix) + isHoveredBay * 0.16;
    vec3 standbyCol = mix(baseStone, electrumCol, hairline * wireAlpha);

    // State ③ Focused Ajar
    float bayCenter = float(bayIdx) * 45.0;
    float dist = abs(angleDiff(uCamTheta, bayCenter));
    float focus = smoothstep(27.0, 2.5, dist) * uAwakenOpen;

    int slot = uBaySlot[bayIdx];
    vec3 activeCol = (slot > 0) ? sampleTile(slot, uLocal, vNorm, gradX, gradY) : standbyCol;

    // Organic 3D architectural hover feedback: gentle light-slit breath & filigree sheen (ZERO floating HTML box!)
    if (isHoveredBay > 0.001 && focus > 0.2 && vNorm > 0.30 && vNorm < 0.742) {
      float slitDist = abs(uLocal - 0.4935); // Exact center of the ajar vertical light slit
      float slitBreath = exp(-(slitDist * slitDist) / 0.00032) * isHoveredBay * focus;
      float crestRadial = length(vec2((uLocal - 0.5) * 1.65, (vNorm - 0.535) * 2.1));
      float crestSheen = exp(-crestRadial * crestRadial * 4.5) * isHoveredBay * focus * 0.065;
      vec3 lightTint = mix(vec3(0.985, 0.992, 1.0), vec3(0.84, 0.90, 0.95), uNightMix);
      activeCol = mix(activeCol, lightTint, clamp(slitBreath * 0.42, 0.0, 1.0)) + electrumCol * crestSheen;
    }

    col = mix(standbyCol, activeCol, focus);
  }

  // Soft downward volumetric daylight / full-moonlight wash from the Pantheon Oculus across upper entablature
  if (v >= 48.0 && v < 305.0) {
    float shaftFadeY = (1.0 - smoothstep(58.0, 290.0, v)) * smoothstep(46.0, 62.0, v);
    float shaftSpread = mix(172.0, 295.0, clamp((v - 56.0) / 235.0, 0.0, 1.0));
    float shaftCore = exp(-(dx * dx) / (2.0 * shaftSpread * shaftSpread));
    float shaftStr = mix(0.05, 0.11, uNightMix) * (1.0 + 0.22 * uOculusHover);
    vec3 shaftTint = mix(vec3(0.96, 0.98, 1.0), vec3(0.74, 0.84, 0.94), uNightMix);
    col += shaftTint * (shaftCore * shaftFadeY * shaftStr);
  }

  // 360° Coffered Roman Pantheon Dome & Razor-Sharp Observatory Full-Moon / Sun Oculus
  if (v < 63.0) {
    float ud = dx / 106.0;
    float wd = (syZoomed + 20.0) / 74.0;
    float rd = length(vec2(ud, wd));

    float ux = ud / max(0.0001, rd);
    float uw = max(0.0, wd / max(0.0001, rd));

    // Exact Citardauq root for v(xT, yT) = 58.0 under uniform 0.915 homothety around y=580
    float qB = 80.874317 * uw;
    float qaCoeff = qB * qB - 5389.187 * ux * ux;
    float qHalfB = 607.737705 * qB;
    float qC = 144669.118;
    float qDisc = max(1.0, qHalfB * qHalfB - qaCoeff * qC);
    float rCornice = qC / max(0.001, qHalfB + sqrt(qDisc));
    float sDome = clamp((rd - 1.03) / max(0.05, rCornice - 1.03), 0.0, 1.0);

    float thetaPolarDeg = atan(ux, max(0.02, uw)) * (180.0 / PI);
    float thetaDomeRel = mix(thetaPolarDeg * 0.72, thetaRelDeg, smoothstep(0.0, 1.0, sDome));
    float thetaDomeWorld = mod(uCamTheta + thetaDomeRel + 3600.0, 360.0);
    float psi = fract(thetaDomeWorld / 15.0 + 0.5);

    float uCof = clamp(psi, 1.5 / 1024.0, 1.0 - 1.5 / 1024.0);
    float vCof = 0.5 + clamp(sDome, 1.5 / 256.0, 1.0 - 1.5 / 256.0) * 0.5;
    vec3 cofDay = texture(uDomeDay, vec2(uCof, vCof)).rgb;
    vec3 cofNight = texture(uDomeNight, vec2(uCof, vCof)).rgb;

    float sideNorm = min(1.35, abs(dx) / 620.0);
    float sideShadeDay = 1.0 - 0.13 * sideNorm * sideNorm;
    float sideShadeNight = 1.0 - 0.30 * sideNorm * sideNorm;
    float beamSpread = mix(92.0, 190.0, sDome);
    float beamCone = exp(-(dx * dx) / (2.0 * beamSpread * beamSpread)) * (1.0 - 0.30 * sDome);

    cofDay = cofDay * sideShadeDay + vec3(0.97, 0.985, 1.0) * (beamCone * 0.075);
    cofNight = cofNight * sideShadeNight + vec3(0.68, 0.79, 0.90) * (beamCone * (0.165 + 0.04 * uOculusHover));
    vec3 domeStoneCol = mix(cofDay, cofNight, uNightMix);

    float uOc = clamp((ud + 1.08) / 2.16, 1.5 / 1024.0, 1.0 - 1.5 / 1024.0);
    float vOc = clamp((wd - 0.25) / 0.83, 1.5 / 256.0, 1.0 - 1.5 / 256.0) * 0.5;
    vec3 ocDay = texture(uDomeDay, vec2(uOc, vOc)).rgb;
    vec3 ocNight = texture(uDomeNight, vec2(uOc, vOc)).rgb;
    vec3 oculusCol = mix(ocDay, ocNight, uNightMix);

    float ocMask = 1.0 - smoothstep(0.985, 1.032, rd);
    vec3 fullDomeCol = mix(domeStoneCol, oculusCol, ocMask);

    if (uOculusHover > 0.001) {
      float rimGlow = exp(-pow((rd - 0.95) / 0.042, 2.0)) * uOculusHover * 0.22;
      float celestialBreath = (1.0 - smoothstep(0.55, 1.00, rd)) * uOculusHover * 0.065;
      vec3 hoverTint = mix(vec3(1.0, 0.985, 0.93), vec3(0.86, 0.93, 1.0), uNightMix);
      fullDomeCol += hoverTint * (rimGlow + celestialBreath);
    }

    float cylWeld = smoothstep(52.5, 62.0, v);
    col = mix(fullDomeCol, col, cylWeld);
  }

  // Coaxial Continuous 360° Floor Reflection Light Beam (feathered smoothly across door threshold v=564..572)
  if (v > 563.5) {
    float thresholdFeather = smoothstep(563.5, 571.5, v);
    float floorDepth = clamp((v - 567.0) / 195.0, 0.0, 1.0);
    float totalBeam = 0.0;

    for (int k = 0; k < 8; k++) {
      if (uBayActive[k] < 0.5) continue;
      float doorAz = float(k) * 45.0;
      float distCam = abs(angleDiff(uCamTheta, doorAz));
      float focusK = smoothstep(27.0, 2.5, distCam) * uAwakenOpen;
      if (focusK <= 0.005) continue;

      float hoverBoost = (k == uHoverBay) ? (1.0 + 0.24 * uDoorHover) : 1.0;

      // Exact -0.30 deg slit coaxial offset so reflection aligns dead-on with the slightly-ajar door opening
      float slitAz = doorAz - 0.30;
      float dVert = abs(angleDiff(thetaWorld, slitAz));
      // Tight contact slit at threshold (0.48 deg) fanning naturally across polished stone floor
      float spreadVert = mix(0.52, 3.9, pow(floorDepth, 0.78));
      float coreVert = exp(-(dVert * dVert) / (2.0 * spreadVert * spreadVert)) * mix(0.96, 0.34, floorDepth);

      float diagAz = slitAz - max(0.0, v - 567.5) * 0.235;
      float dDiag = abs(angleDiff(thetaWorld, diagAz));
      float spreadDiag = mix(0.75, 4.6, pow(floorDepth, 0.82));
      float shaftDay = exp(-(dDiag * dDiag) / (2.0 * spreadDiag * spreadDiag)) * mix(0.90, 0.40, floorDepth);

      float kBeam = mix(max(coreVert * 0.78, shaftDay), coreVert * 0.96, uNightMix);
      totalBeam += kBeam * focusK * hoverBoost;
    }

    vec3 beamTintDay = vec3(0.978, 0.988, 0.998);
    vec3 beamTintNight = vec3(0.79, 0.86, 0.92);
    vec3 beamCol = mix(beamTintDay, beamTintNight, uNightMix);
    float beamAlpha = clamp(totalBeam, 0.0, 1.0) * mix(0.68, 0.54, uNightMix) * thresholdFeather;
    col = mix(col, beamCol, beamAlpha);
  }

  // Pure Architectural Chiaroscuro Awakening Lighting (zero flat CSS circle overlays)
  if (uExposure < 0.999) {
    float centerDist = abs(normUv.x - 0.5) * 2.0;
    float vertDist = abs(normUv.y - 0.44) * 1.4;
    float oculusCone = exp(-(centerDist * centerDist * 2.8 + vertDist * vertDist * 0.75));
    float lightLevel = mix(0.22 + 0.50 * oculusCone, 1.0, smoothstep(0.0, 1.0, uExposure));
    col = col * lightLevel;
  }

  // Walk-through-threshold Portal Radiance
  if (uPortalPush > 0.001) {
    float cx = abs(normUv.x - 0.5) * 2.0;
    float cy = abs(normUv.y - 0.48) * 2.0;
    float portalCore = exp(-(cx * cx) / max(0.002, 0.035 + uPortalPush * uPortalPush * 2.4)) * (1.0 - 0.24 * cy);
    float fullWash = smoothstep(0.32, 0.98, uPortalPush);
    vec3 sanctumCanvas = mix(vec3(0.918, 0.933, 0.953), vec3(0.067, 0.090, 0.118), uNightMix);
    vec3 portalBeam = mix(vec3(0.98, 0.99, 1.0), vec3(0.78, 0.85, 0.90), uNightMix);
    col = mix(col, portalBeam, clamp(portalCore * uPortalPush * 0.85, 0.0, 1.0));
    col = mix(col, sanctumCanvas, fullWash);
  }

  outColor = vec4(col, 1.0);
}
`;

export class PantheonRotundaGL {
  constructor(canvas, onFirstReady) {
    this.canvas = canvas;
    this.onFirstReady = onFirstReady;
    this.gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    this.ready = false;
    this.texturesLoaded = 0;

    this.state = {
      camTheta: 0,
      nightMix: 0,
      zoom: 1.0,
      exposure: 1.0,
      awakenOpen: 1.0,
      portalPush: 0.0,
      doorHover: 0.0,
      oculusHover: 0.0,
      hoverBay: -1,
      bayActive: new Float32Array([1, 1, 1, 1, 0, 0, 0, 0]),
      baySlot: new Int32Array([1, 2, 3, 4, 0, 0, 0, 0]),
    };

    if (this.gl) {
      this._initGL();
    }
  }

  _compile(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error("[PantheonGL] Shader error:", gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  _initGL() {
    const gl = this.gl;
    const vs = this._compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this._compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.useProgram(prog);
    this.prog = prog;
    this.vao = gl.createVertexArray();

    this.locs = {
      uAtlasDay: gl.getUniformLocation(prog, "uAtlasDay"),
      uAtlasNight: gl.getUniformLocation(prog, "uAtlasNight"),
      uDomeDay: gl.getUniformLocation(prog, "uDomeDay"),
      uDomeNight: gl.getUniformLocation(prog, "uDomeNight"),
      uViewport: gl.getUniformLocation(prog, "uViewport"),
      uCamTheta: gl.getUniformLocation(prog, "uCamTheta"),
      uNightMix: gl.getUniformLocation(prog, "uNightMix"),
      uZoom: gl.getUniformLocation(prog, "uZoom"),
      uExposure: gl.getUniformLocation(prog, "uExposure"),
      uAwakenOpen: gl.getUniformLocation(prog, "uAwakenOpen"),
      uPortalPush: gl.getUniformLocation(prog, "uPortalPush"),
      uDoorHover: gl.getUniformLocation(prog, "uDoorHover"),
      uOculusHover: gl.getUniformLocation(prog, "uOculusHover"),
      uHoverBay: gl.getUniformLocation(prog, "uHoverBay"),
      uBayActive: gl.getUniformLocation(prog, "uBayActive"),
      uBaySlot: gl.getUniformLocation(prog, "uBaySlot"),
    };

    this.texDay = this._loadTexture(0, "/assets/rotunda/atlas_day.webp", true);
    this.texNight = this._loadTexture(1, "/assets/rotunda/atlas_night.webp", true);
    this.texDomeDay = this._loadTexture(2, "/assets/rotunda/dome_day.webp", false);
    this.texDomeNight = this._loadTexture(3, "/assets/rotunda/dome_night.webp", false);
    this.resize();
  }

  _loadTexture(unit, url, useMipmap = true) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([18, 24, 30, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, useMipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      if (useMipmap) {
        gl.generateMipmap(gl.TEXTURE_2D);
        const ext = gl.getExtension("EXT_texture_filter_anisotropic");
        if (ext) {
          const maxAniso = gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
          gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, maxAniso));
        }
      }
      this.texturesLoaded += 1;
      if (this.texturesLoaded === 4 && !this.ready) {
        this.ready = true;
        this.render();
        if (this.onFirstReady) this.onFirstReady();
      }
    };
    img.src = url;
    return tex;
  }

  syncDeities(deities) {
    const slotMap = { sealed: 0, zeus: 1, hermes: 2, muse: 3, artemis: 4 };
    for (let i = 0; i < 8; i++) {
      const d = deities[i];
      if (!d) continue;
      this.state.bayActive[i] = d.lifecycle === "active" ? 1.0 : 0.0;
      this.state.baySlot[i] = slotMap[d.effectiveSlice] ?? 0;
    }
  }

  // Exact analytical inverse-Panini ray picker matching the adaptive horizontal-FOV fragment shader 1:1
  pickDoorAtClientPoint(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;

    const uvX = (clientX - rect.left) / rect.width;
    const uvY = (clientY - rect.top) / rect.height;
    const winAspect = rect.width / rect.height;

    const sx = 688 + (uvX - 0.5) * (768 * winAspect);
    const sy = uvY * 768;

    // Exclude bottom-centered foreground astrolabe ring region (contained inside min(width, height*1376/768))
    const hudW = Math.min(rect.width, (rect.height * 1376) / 768);
    const hudH = (hudW * 768) / 1376;
    const hudLeft = rect.left + (rect.width - hudW) * 0.5;
    const hudTop = rect.top + (rect.height - hudH);
    const hx = ((clientX - hudLeft) / Math.max(1, hudW)) * 1376;
    const hy = ((clientY - hudTop) / Math.max(1, hudH)) * 768;
    if (hx >= 0 && hx <= 1376 && hy >= 0 && hy <= 768) {
      const dxAst = (hx - 688) / 338;
      const yAstOut = 619.5 + 37.5 * dxAst * dxAst - 4;
      if (hy >= yAstOut) return { zone: "astrolabe", sx, sy };
    }

    const s = this.state;
    const dx = (sx - 688) / s.zoom;
    const syZoomed = 488 + (sy - 488) / s.zoom;

    // Zenith Pantheon Oculus clickable celestial aperture (below macOS 28px titlebar)
    if (clientY >= 28) {
      const udOc = dx / 106.0;
      const wdOc = (syZoomed + 20.0) / 74.0;
      if (Math.hypot(udOc, wdOc) <= 1.28) {
        return { zone: "oculus", sx, sy };
      }
    }

    const dxM = dx / 0.915;
    const syM = 580 + (syZoomed - 580) / 0.915;
    const thetaRelDeg = (2.15 * Math.atan(dxM / 1080.0) * 180) / Math.PI;
    const scaleY = Math.sqrt(1 + (dxM / 748) * (dxM / 748));
    const v = 532 + (syM - 532) / scaleY;
    const vNorm = v / 768;

    const thetaWorld = (((s.camTheta + thetaRelDeg) % 360) + 360) % 360;
    const shifted = (thetaWorld + 22.5) % 360;
    const bayIdx = Math.min(7, Math.max(0, Math.floor(shifted / 45)));
    const uLocal = (shifted / 45) % 1;

    // Inside stone doorway architrave bounds (uLocal in [0.245, 0.755], v in [226..568])
    const inDoor = uLocal >= 0.245 && uLocal <= 0.755 && v >= 226 && v <= 568;
    return {
      zone: inDoor ? "door" : "hall",
      bayIdx,
      thetaWorld,
      uLocal,
      vNorm,
      sx,
      sy,
    };
  }

  resize() {
    if (!this.gl) return;
    const dpr = Math.min(2.0, window.devicePixelRatio || 1.0);
    const w = Math.max(1, Math.round(window.innerWidth * dpr));
    const h = Math.max(1, Math.round(window.innerHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  render() {
    const gl = this.gl;
    if (!gl || !this.prog) return;
    const s = this.state;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texDay);
    gl.uniform1i(this.locs.uAtlasDay, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texNight);
    gl.uniform1i(this.locs.uAtlasNight, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.texDomeDay);
    gl.uniform1i(this.locs.uDomeDay, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.texDomeNight);
    gl.uniform1i(this.locs.uDomeNight, 3);

    gl.uniform2f(this.locs.uViewport, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.locs.uCamTheta, ((s.camTheta % 360) + 360) % 360);
    gl.uniform1f(this.locs.uNightMix, s.nightMix);
    gl.uniform1f(this.locs.uZoom, s.zoom);
    gl.uniform1f(this.locs.uExposure, s.exposure);
    gl.uniform1f(this.locs.uAwakenOpen, s.awakenOpen);
    gl.uniform1f(this.locs.uPortalPush, s.portalPush);
    gl.uniform1f(this.locs.uDoorHover, s.doorHover);
    gl.uniform1f(this.locs.uOculusHover, s.oculusHover);
    gl.uniform1i(this.locs.uHoverBay, s.hoverBay);
    gl.uniform1fv(this.locs.uBayActive, s.bayActive);
    gl.uniform1iv(this.locs.uBaySlot, s.baySlot);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
