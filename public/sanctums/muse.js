/**
 * III · MUSE — V6 缪斯记忆内殿 (Dual-View Museum Sanctuary: Apothecary Capsule Jar × 6-Tier Bookcase)
 * Modular Sanctum ES Module per OLYMPUS_SANCTUM_QUICKREF.md:
 * - Persistent Retina 2x Canvas stage (zero DOM teardown flicker)
 * - 520+ cross-platform memories (Gemini, Codex, ZCode, Claude + Long-term Rules)
 * - Strictly isolated SANCTUARY lock, live Marginalia persistence, and 100% Verbatim Lossless Relay
 */

import { MusePhysicalStage, renderUnscrewedCornerCapsule } from "./muse-renderer.js";
import { MuseGrandHallStage } from "./muse-hall.js";

const WINGS = [
  { id: "core", label: "CORE", zh: "核心圣龛" },
  { id: "academy", label: "ACADEMY", zh: "学术科研" },
  { id: "atelier", label: "ATELIER", zh: "工程造物" },
  { id: "sanctuary", label: "SANCTUARY", zh: "私密心绪" },
];

const ICONS = {
  lockClosed: `<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="6.2" width="9" height="6.3" rx="1.2"/><path d="M4.3 6.2V4.4a2.7 2.7 0 0 1 5.4 0v1.8"/></svg>`,
  lockOpen: `<svg viewBox="0 0 14 14" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.5" y="6.2" width="9" height="6.3" rx="1.2"/><path d="M4.3 6.2V4.2a2.7 2.7 0 0 1 5.2-.9"/></svg>`,
  jarView: `<svg viewBox="0 0 18 18" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.25"><path d="M6 3.2h6M5.2 5h7.6M4.2 7.2c0-1.2 1-2.2 2.2-2.2h5.2c1.2 0 2.2 1 2.2 2.2v6.6c0 1-0.8 1.8-1.8 1.8H6c-1 0-1.8-0.8-1.8-1.8V7.2z"/><line x1="6.8" y1="10.5" x2="11.2" y2="8.2"/></svg>`,
  bookView: `<svg viewBox="0 0 18 18" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.25"><rect x="2.5" y="2.5" width="13" height="13" rx="1"/><line x1="2.5" y1="7" x2="15.5" y2="7"/><line x1="2.5" y1="11.5" x2="15.5" y2="11.5"/><line x1="6" y1="3.4" x2="6" y2="6.9"/><line x1="9.5" y1="7.8" x2="9.5" y2="11.4"/><line x1="12" y1="12.2" x2="12" y2="15.4"/></svg>`,
  waxLyre: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M8 7c-1.8 3-1.2 7.5 1.5 9.8h5c2.7-2.3 3.3-6.8 1.5-9.8"/><line x1="7.2" y1="7" x2="16.8" y2="7"/><line x1="10.5" y1="7" x2="10.5" y2="16.8"/><line x1="13.5" y1="7" x2="13.5" y2="16.8"/><path d="M8.5 19h7"/></svg>`,
  sunMoon: `<svg viewBox="0 0 18 18" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.25"><path d="M12.5 3.2a5.8 5.8 0 1 0 2.6 10.4A4.9 4.9 0 0 1 12.5 3.2z"/></svg>`,
};

const state = {
  container: null,
  ctx: null,
  hallStage: null,
  stage: null,
  themeObserver: null,
  resizeObserver: null,
  onWindowResize: null,

  mountEpoch: 0,
  authEpoch: 0,
  catalogReqSeq: 0,
  catalogAbortCtrl: null,
  detailReqSeq: 0,
  windowId: "",
  windowToken: "",
  windowSessionPromise: null,

  levelMode: "hall", // "hall" (Level 1 Merged 4-Pillar + 4-Bookcase Rotunda) | "detail" (Level 2 Close-up Jar/Bookcase + Reading Desk)
  viewMode: "jar", // "jar" | "bookcase"
  activeWing: "academy", // "all" | "core" | "academy" | "atelier" | "sanctuary"
  searchQuery: "",
  searchFocused: false,
  searchTimer: null,

  fullCatalog: null, // Holds current window-scoped catalog (public-only unless single-window SANCTUARY unlocked)
  filteredItems: [], // Active wing / search filtered list
  selectedKey: "",
  selectedDetail: null,
  detailCache: new Map(),
  detailAbortCtrl: null,

  composingNew: false,
  guardOpen: false,
  marginaliaDrafts: new Map(), // key -> { text, rev, inflight }
  toastTimer: null,
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortFileName(p = "") {
  const clean = String(p || "").replace(/\/+$/, "");
  if (!clean) return "";
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function compactPath(p = "") {
  return String(p || "").replace(/^\/Users\/[^/]+/, "~");
}

function isNightTheme() {
  return document.documentElement.getAttribute("data-theme") === "night";
}

function showToast(msg) {
  const banner = state.container?.querySelector("#muse-toast-banner");
  if (!banner) return;
  banner.textContent = msg;
  banner.classList.add("is-visible");
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    banner.classList.remove("is-visible");
  }, 3200);
}

function generateWindowId() {
  return `muse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isPrivateMemoryItem(item, keyHint = "") {
  const k = String(item?.key || keyHint || "");
  return (
    item?.wing === "sanctuary" ||
    item?.vault === "personal_inner" ||
    item?.isPrivate === true ||
    String(item?.wingEn || "").toUpperCase() === "SANCTUARY" ||
    k.startsWith("personal_inner:") ||
    k.startsWith("sanctuary:")
  );
}

function scrubPrivateClientState() {
  state.authEpoch += 1;

  if (state.catalogAbortCtrl) {
    try { state.catalogAbortCtrl.abort(); } catch {}
    state.catalogAbortCtrl = null;
  }
  if (state.detailAbortCtrl) {
    try { state.detailAbortCtrl.abort(); } catch {}
    state.detailAbortCtrl = null;
  }

  const privateKeys = new Set();
  for (const [k, v] of state.detailCache.entries()) {
    if (isPrivateMemoryItem(v, k)) privateKeys.add(k);
  }
  state.detailCache.clear();

  if (Array.isArray(state.fullCatalog?.items)) {
    for (const it of state.fullCatalog.items) {
      if (isPrivateMemoryItem(it)) privateKeys.add(it.key);
    }
    state.fullCatalog.items = state.fullCatalog.items.filter((it) => !isPrivateMemoryItem(it));
    state.fullCatalog.sanctuaryLocked = true;
    state.fullCatalog.lockedCount = null;
    if (state.fullCatalog.wingCounts && typeof state.fullCatalog.wingCounts === "object") {
      state.fullCatalog.wingCounts.sanctuary = null;
    }
    state.fullCatalog.unlockedCount = state.fullCatalog.items.length;
  }

  if (Array.isArray(state.filteredItems)) {
    for (const it of state.filteredItems) {
      if (isPrivateMemoryItem(it)) privateKeys.add(it.key);
    }
    state.filteredItems = state.filteredItems.filter((it) => !isPrivateMemoryItem(it));
  }

  for (const k of [...state.marginaliaDrafts.keys()]) {
    if (privateKeys.has(k) || isPrivateMemoryItem(null, k)) {
      state.marginaliaDrafts.delete(k);
    }
  }

  const rightHost = state.container?.querySelector("#muse-v6-right");
  const domItemKey = rightHost?.querySelector("[data-item-key]")?.getAttribute("data-item-key") || "";
  const domWasPrivate =
    Boolean(domItemKey) &&
    (privateKeys.has(domItemKey) ||
      isPrivateMemoryItem(null, domItemKey) ||
      (Array.isArray(state.fullCatalog?.items) &&
        !state.fullCatalog.items.some((it) => it.key === domItemKey)));

  const wasShowingPrivate =
    state.activeWing === "sanctuary" ||
    isPrivateMemoryItem(state.selectedDetail, state.selectedKey) ||
    privateKeys.has(state.selectedKey) ||
    domWasPrivate;

  if (state.activeWing === "sanctuary") {
    state.activeWing = "core";
  }

  if (state.fullCatalog && !state.searchQuery.trim()) {
    const publicItems = state.fullCatalog.items || [];
    state.filteredItems =
      state.activeWing === "all"
        ? publicItems
        : state.activeWing === "core"
          ? publicItems.filter((it) => it.wing === "core" || it.isStarred)
          : publicItems.filter((it) => it.wing === state.activeWing);
  }

  if (wasShowingPrivate) {
    state.selectedDetail = null;
    const publicPool =
      state.filteredItems.length > 0
        ? state.filteredItems
        : (state.fullCatalog?.items || []).filter((it) => !isPrivateMemoryItem(it));
    const fallback =
      publicPool.find((it) => it.wing === state.activeWing) ||
      publicPool[0] ||
      null;
    state.selectedKey = fallback ? fallback.key : "";
    if (rightHost) {
      rightHost.innerHTML = "";
      if (state.levelMode === "detail" && !state.composingNew) {
        renderRightDesk();
      }
    }
  }

  if (state.stage && state.fullCatalog) {
    const publicItems = state.fullCatalog.items || [];
    const q = state.searchQuery.trim();
    state.stage.setData({
      items: state.filteredItems,
      allItems: publicItems,
      activeWing: q ? "all" : state.activeWing,
      searchQuery: q,
      selectedKey: state.selectedKey,
    });
  }

  updateHoverTooltip(null, 0, 0, true);
  updateSearchDropdown();
  updateArchitraveUI();
}

async function refreshWindowSession(expectedMount = state.mountEpoch) {
  if (!state.windowId) {
    state.windowId = generateWindowId();
  }
  try {
    const resp = await fetch("/api/muse/window-session", {
      method: "POST",
      headers: {
        "X-Olympus-UI": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ windowId: state.windowId }),
    });
    const data = await resp.json().catch(() => ({}));
    if (expectedMount !== state.mountEpoch) return "";
    const nextToken = data?.windowToken || data?.token || "";
    if (resp.ok && data?.ok && nextToken) {
      state.windowToken = nextToken;
    }
    return state.windowToken;
  } catch {
    return "";
  }
}

async function museFetch(url, options = {}, _retried = false) {
  const method = String(options.method || "GET").toUpperCase();
  const headers = {
    "X-Olympus-UI": "1",
    ...(options.headers || {}),
  };
  if (state.windowToken && !("X-Muse-Window-Token" in headers)) {
    headers["X-Muse-Window-Token"] = state.windowToken;
  }
  if (method === "POST" && !("Content-Type" in headers)) {
    headers["Content-Type"] = "application/json";
  }
  if (String(url).startsWith("/api/muse/retire-companion")) {
    headers["X-Muse-Maintenance"] = "confirm";
  }

  const myMount = state.mountEpoch;
  const resp = await fetch(url, {
    ...options,
    method,
    headers,
  });

  if (resp.status === 403 && !String(url).startsWith("/api/muse/window-session")) {
    const errBody = await resp.clone().json().catch(() => ({}));
    const errCode = String(errBody?.code || "");
    const errMsg = String(errBody?.error || "");
    if (
      errCode === "INVALID_WINDOW_TOKEN" ||
      errMsg === "INVALID_WINDOW_TOKEN" ||
      /WINDOW_TOKEN/i.test(errCode) ||
      /WINDOW_TOKEN/i.test(errMsg)
    ) {
      scrubPrivateClientState();
      if (myMount === state.mountEpoch) {
        state.windowId = generateWindowId();
        state.windowToken = "";
        const p = refreshWindowSession(myMount);
        state.windowSessionPromise = p;
        await p;
        if (state.windowSessionPromise === p) {
          state.windowSessionPromise = null;
        }
        if (myMount === state.mountEpoch && state.container && !_retried) {
          void loadCatalogAndSyncStage(false);
        }
      }
    }
  }

  return resp;
}

function flushUnsavedMarginaliaFromDom(allowPrivate = true) {
  if (state.composingNew) return;
  const prevItem = state.selectedDetail;
  const prevKey = prevItem?.key;
  if (!prevKey) return;
  if (!allowPrivate && isPrivateMemoryItem(prevItem, prevKey)) return;

  const ta = state.container?.querySelector("#muse-marginalia-input");
  if (!ta) return;
  const domKey =
    ta.getAttribute("data-marginalia-key") ||
    ta.closest("[data-item-key]")?.getAttribute("data-item-key") ||
    prevKey;
  if (domKey !== prevKey) return;

  const draft = state.marginaliaDrafts.get(prevKey);
  const baseline = draft ? draft.text : String(prevItem.marginalia || "").trim();
  const currentVal = String(ta.value ?? "").trim();
  if (currentVal !== baseline) {
    void handleSaveMarginalia(ta.value, prevKey);
  }
}

async function loadCatalogAndSyncStage(preserveSelection = true) {
  if (state.catalogAbortCtrl) {
    try { state.catalogAbortCtrl.abort(); } catch {}
  }
  const ctrl = new AbortController();
  state.catalogAbortCtrl = ctrl;

  const myMount = state.mountEpoch;
  const myAuth = state.authEpoch;
  const myReq = ++state.catalogReqSeq;
  const isStale = () =>
    ctrl.signal.aborted ||
    myMount !== state.mountEpoch ||
    myAuth !== state.authEpoch ||
    myReq !== state.catalogReqSeq;

  try {
    if (!state.windowToken && state.windowSessionPromise) {
      await state.windowSessionPromise;
      if (isStale()) return;
    }

    // 1. Fetch window-scoped catalog (`wing=all`)
    const baseResp = await museFetch("/api/muse/catalog?wing=all", {
      signal: ctrl.signal,
    });
    if (isStale()) return;
    const baseData = await baseResp.json();
    if (isStale()) return;
    if (!baseResp.ok || !baseData.ok) {
      throw new Error(baseData.error || "加载记忆目录失败");
    }

    // 2. Compute filtered items locally (or query backend if q is non-empty for full body search)
    const q = state.searchQuery.trim();
    let nextActiveWing = state.activeWing;
    if (nextActiveWing === "sanctuary" && baseData.sanctuaryLocked) {
      nextActiveWing = "academy";
    }

    let nextFiltered = [];
    if (q) {
      const qResp = await museFetch(`/api/muse/catalog?wing=all&q=${encodeURIComponent(q)}`, {
        signal: ctrl.signal,
      });
      if (isStale()) return;
      const qData = await qResp.json();
      if (isStale()) return;
      nextFiltered = qResp.ok && qData.ok ? qData.items : [];
    } else if (nextActiveWing === "all") {
      nextFiltered = baseData.items;
    } else if (nextActiveWing === "core") {
      nextFiltered = baseData.items.filter((it) => it.wing === "core" || it.isStarred);
    } else {
      nextFiltered = baseData.items.filter((it) => it.wing === nextActiveWing);
    }

    if (isStale()) return;

    state.fullCatalog = baseData;
    state.activeWing = nextActiveWing;
    state.filteredItems = nextFiltered;

    // Pick initial selection if needed
    const pool = state.filteredItems.length ? state.filteredItems : baseData.items;
    if (!preserveSelection || !state.selectedKey || !baseData.items.some((x) => x.key === state.selectedKey)) {
      const preferred =
        pool.find((x) => x.platform === "gemini" && (x.summaryPreview || "").length >= 24) ||
        pool.find((x) => (x.summaryPreview || "").length >= 20) ||
        pool[0] ||
        null;
      state.selectedKey = preferred ? preferred.key : "";
    }

    updateArchitraveUI();
    updateSearchDropdown();

    if (state.stage) {
      state.stage.setData({
        items: state.filteredItems,
        allItems: baseData.items,
        activeWing: q ? "all" : state.activeWing,
        searchQuery: q,
        selectedKey: state.selectedKey,
      });
    }

    if (isStale()) return;

    if (state.selectedKey) {
      await selectMemoryItem(state.selectedKey, false);
    } else {
      state.selectedDetail = null;
      renderRightDesk();
    }
  } catch (err) {
    if (err?.name === "AbortError" || isStale()) return;
    showToast(`目录同步异常：${err.message}`);
  } finally {
    if (state.catalogAbortCtrl === ctrl) {
      state.catalogAbortCtrl = null;
    }
  }
}

async function selectMemoryItem(key, pulseStage = false) {
  if (!key) return;

  if (state.selectedDetail?.key && state.selectedDetail.key !== key) {
    flushUnsavedMarginaliaFromDom(true);
  }

  state.composingNew = false;
  state.selectedKey = key;
  state.stage?.setSelectedKey(key, pulseStage);
  updateSearchDropdown();

  const myMount = state.mountEpoch;
  const myAuth = state.authEpoch;

  if (state.detailCache.has(key)) {
    const cached = state.detailCache.get(key);
    if (state.fullCatalog?.sanctuaryLocked && isPrivateMemoryItem(cached, key)) {
      state.detailCache.delete(key);
      return;
    }
    state.selectedDetail = cached;
    renderRightDesk();
    return;
  }

  if (state.detailAbortCtrl) {
    try { state.detailAbortCtrl.abort(); } catch {}
  }
  const ctrl = new AbortController();
  state.detailAbortCtrl = ctrl;
  const myDetailReq = ++state.detailReqSeq;
  const isStale = () =>
    ctrl.signal.aborted ||
    myMount !== state.mountEpoch ||
    myAuth !== state.authEpoch ||
    myDetailReq !== state.detailReqSeq;

  try {
    const resp = await museFetch(`/api/muse/item?key=${encodeURIComponent(key)}`, {
      signal: ctrl.signal,
    });
    if (isStale()) return;
    const data = await resp.json();
    if (isStale()) return;
    if (!resp.ok || !data.ok) {
      showToast(data.error || "读取记忆详情失败");
      return;
    }
    if (state.fullCatalog?.sanctuaryLocked && isPrivateMemoryItem(data.item, key)) {
      return;
    }
    if (state.detailCache.size >= 80) {
      const firstKey = state.detailCache.keys().next().value;
      state.detailCache.delete(firstKey);
    }
    state.detailCache.set(key, data.item);
    if (state.selectedKey === key) {
      state.selectedDetail = data.item;
      renderRightDesk();
    }
  } catch (err) {
    if (err?.name === "AbortError" || isStale()) return;
    showToast(`读取异常：${err.message}`);
  } finally {
    if (state.detailAbortCtrl === ctrl) {
      state.detailAbortCtrl = null;
    }
  }
}

function syncLevelVisibility() {
  if (!state.container) return;
  const hallEl = state.container.querySelector("#muse-hall-stage");
  const detailEl = state.container.querySelector("#muse-detail-stage");
  const isHall = state.levelMode === "hall";

  if (isHall) {
    state.stage?.pausePhysics?.();
    state.stage?.setActiveVisible?.(false);
  }

  if (hallEl) {
    hallEl.hidden = !isHall;
    if (isHall) {
      hallEl.classList.remove("is-entering");
      void hallEl.offsetWidth;
      hallEl.classList.add("is-entering");
    }
  }
  if (detailEl) {
    detailEl.hidden = isHall;
    if (!isHall) {
      detailEl.classList.remove("is-entering");
      void detailEl.offsetWidth;
      detailEl.classList.add("is-entering");
    }
  }

  if (!isHall) {
    state.stage?.setViewMode(state.viewMode);
    state.stage?.setActiveVisible?.(true);
  }

  updateHoverTooltip(null, 0, 0, true);
  updateArchitraveUI();

  requestAnimationFrame(() => {
    if (!state.container) return;
    if (state.levelMode === "hall") {
      state.hallStage?.render();
    } else {
      state.stage?.setViewMode(state.viewMode);
      state.stage?.render();
      renderRightDesk();
    }
  });
}

async function enterDetailSanctum(wingId, targetViewMode = null) {
  const myMount = state.mountEpoch;
  if (targetViewMode === "jar" || targetViewMode === "bookcase") {
    state.viewMode = targetViewMode;
  }

  const isLocked = state.fullCatalog == null || Boolean(state.fullCatalog.sanctuaryLocked);
  if (wingId === "sanctuary" && isLocked) {
    if (!state.windowToken && state.windowSessionPromise) {
      await state.windowSessionPromise;
      if (myMount !== state.mountEpoch) return;
    }
    if (!state.windowToken) {
      await refreshWindowSession(myMount);
      if (myMount !== state.mountEpoch) return;
    }

    const resp = await museFetch("/api/muse/window-unlock", {
      method: "POST",
      body: JSON.stringify({ unlock: true }),
    });
    const res = await resp.json().catch(() => ({}));
    if (myMount !== state.mountEpoch) return;
    if (!resp.ok || !res.ok) {
      showToast(res.error || "单窗唤醒私密心绪圣龛失败");
      return;
    }

    state.authEpoch += 1;
    if (state.catalogAbortCtrl) {
      try { state.catalogAbortCtrl.abort(); } catch {}
      state.catalogAbortCtrl = null;
    }
    if (state.detailAbortCtrl) {
      try { state.detailAbortCtrl.abort(); } catch {}
      state.detailAbortCtrl = null;
    }
    state.detailCache.clear();
    state.searchQuery = "";
    const inp = state.container?.querySelector("#muse-search-input");
    if (inp) inp.value = "";
    state.activeWing = "sanctuary";
    state.levelMode = "detail";
    syncLevelVisibility();
    await loadCatalogAndSyncStage(false);
    if (myMount !== state.mountEpoch) return;
    showToast("已单窗唤醒 SANCTUARY 私密心绪圣龛（点击顶栏锁标或返回主殿可随时重锁）");
    return;
  }

  state.activeWing = wingId || "core";
  state.searchQuery = "";
  const inp = state.container?.querySelector("#muse-search-input");
  if (inp) inp.value = "";
  state.levelMode = "detail";
  syncLevelVisibility();
  await loadCatalogAndSyncStage(false);
}

function returnToGrandHall() {
  if (state.levelMode === "hall") return;
  const myMount = state.mountEpoch;
  const needsRelock = !state.fullCatalog?.sanctuaryLocked || state.activeWing === "sanctuary";

  flushUnsavedMarginaliaFromDom(!needsRelock);

  state.stage?.pausePhysics?.();
  state.stage?.setActiveVisible?.(false);
  state.composingNew = false;
  state.hallStage?.setHighlightedWing(null);
  state.levelMode = "hall";

  if (needsRelock) {
    scrubPrivateClientState();
    museFetch("/api/muse/window-unlock", {
      method: "POST",
      body: JSON.stringify({ unlock: false }),
    })
      .catch(() => {})
      .finally(() => {
        if (myMount === state.mountEpoch && state.container) {
          void loadCatalogAndSyncStage(false);
        }
      });
  }

  syncLevelVisibility();
}

async function handleHallTargetSelect(target) {
  if (!target) return;
  if (target.kind === "statue") {
    state.viewMode = "jar";
    state.activeWing = "all";
    state.levelMode = "detail";
    syncLevelVisibility();
    await loadCatalogAndSyncStage(true);
    handleBlindDraw();
    return;
  }
  const mode = target.kind === "bookcase" ? "bookcase" : "jar";
  await enterDetailSanctum(target.wing, mode);
}

function updateHallHoverTooltip(target, clientX, clientY, contentChanged = true) {
  const slip = state.container?.querySelector("#muse-hover-slip");
  if (!slip) return;
  if (!target || state.levelMode !== "hall") {
    slip.hidden = true;
    return;
  }
  slip.hidden = false;
  if (contentChanged) {
    const counts = state.fullCatalog?.wingCounts || {};
    const sanctuaryLocked = state.fullCatalog ? Boolean(state.fullCatalog.sanctuaryLocked) : true;
    const isLockedSanctuary = target.wing === "sanctuary" && sanctuaryLocked;
    let kicker;
    if (target.wing === "oracle") {
      const cnt = state.fullCatalog?.unlockedCount ?? 0;
      kicker = `${target.wingEn} · ${target.wingZh} · ${cnt} 条可抽选`;
    } else if (isLockedSanctuary) {
      kicker = `${target.wingEn} · ${target.wingZh} · 已物理锁闭`;
    } else {
      const cnt = counts[target.wing] ?? 0;
      kicker = `${target.wingEn} · ${target.wingZh} · ${cnt} 条典藏`;
    }
    const desc = isLockedSanctuary && target.lockedActionZh ? target.lockedActionZh : target.actionZh;
    slip.innerHTML = `
      <div class="muse-hover-kicker">${esc(kicker)}</div>
      <div class="muse-hover-summary">${esc(desc)}</div>
    `;
  }
  const maxLeft = Math.max(18, window.innerWidth - 328);
  const left = Math.min(maxLeft, clientX + 16);
  const top = Math.max(66, Math.min(window.innerHeight - 88, clientY - 22));
  slip.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

async function handleWingClick(wingId) {
  // If currently in Level 1 Grand Hall, clicking a top wing tab zooms straight into Level 2 for that wing!
  if (state.levelMode === "hall") {
    await enterDetailSanctum(wingId, state.viewMode);
    return;
  }

  if (wingId === "sanctuary") {
    const locked = Boolean(state.fullCatalog?.sanctuaryLocked);
    if (locked) {
      await enterDetailSanctum("sanctuary", state.viewMode);
      return;
    }
    // If already viewing unlocked sanctuary, clicking it again re-locks immediately!
    if (state.activeWing === "sanctuary") {
      await lockSanctuaryImmediate();
      return;
    }
  }

  // Clicking active non-sanctuary wing toggles between that wing and ALL
  state.activeWing = state.activeWing === wingId ? "all" : wingId;
  state.searchQuery = "";
  const input = state.container?.querySelector("#muse-search-input");
  if (input) input.value = "";
  await loadCatalogAndSyncStage(false);
}

async function lockSanctuaryImmediate() {
  const myMount = state.mountEpoch;
  scrubPrivateClientState();
  try {
    await museFetch("/api/muse/window-unlock", {
      method: "POST",
      body: JSON.stringify({ unlock: false }),
    });
  } catch {}
  if (myMount !== state.mountEpoch) return;
  await loadCatalogAndSyncStage(false);
  if (myMount !== state.mountEpoch) return;
  showToast("已重新物理锁闭 SANCTUARY 私密心绪龛");
}

function handleBlindDraw() {
  const pool = state.filteredItems.length ? state.filteredItems : state.fullCatalog?.items || [];
  if (!pool.length) return;
  let candidates = pool.filter((x) => x.key !== state.selectedKey);
  if (!candidates.length) candidates = pool;
  const pick = candidates[Math.floor(Math.random() * candidates.length)];
  if (pick) {
    state.stage?.shakeJar?.(0.92);
    selectMemoryItem(pick.key, true);
    const preview = String(pick.summaryPreview || pick.snippet || "").slice(0, 32);
    showToast(`✧ 盲抽晃瓮 · ${pick.wingZh}：${preview}…`);
  }
}

async function handleSaveMarginalia(textValue, targetKey = state.selectedDetail?.key) {
  if (!targetKey) return;
  const trimmed = String(textValue ?? "").trim();
  const cachedItem =
    (state.selectedDetail?.key === targetKey ? state.selectedDetail : null) ||
    state.detailCache.get(targetKey) ||
    null;

  const existing = state.marginaliaDrafts.get(targetKey);
  if (!existing && cachedItem && trimmed === String(cachedItem.marginalia || "").trim()) {
    return;
  }
  if (existing && existing.text === trimmed && existing.inflight) {
    return;
  }

  const entry = existing || { text: trimmed, rev: 0, inflight: false };
  entry.text = trimmed;
  entry.rev += 1;
  state.marginaliaDrafts.set(targetKey, entry);

  if (entry.inflight) {
    return;
  }

  entry.inflight = true;
  const myMount = state.mountEpoch;
  try {
    while (state.marginaliaDrafts.get(targetKey) === entry) {
      const sendRev = entry.rev;
      const sendText = entry.text;

      const resp = await museFetch("/api/muse/save-note", {
        method: "POST",
        body: JSON.stringify({
          key: targetKey,
          marginalia: sendText,
        }),
      });
      const data = await resp.json();
      if (myMount !== state.mountEpoch) return;
      if (!resp.ok || !data.ok) throw new Error(data.error || "批注保存失败");

      const savedText = typeof data.marginalia === "string" ? data.marginalia : sendText;
      const curCached = state.detailCache.get(targetKey);
      if (curCached) {
        curCached.marginalia = savedText;
      }
      if (state.selectedDetail?.key === targetKey) {
        state.selectedDetail.marginalia = savedText;
      }

      if (entry.rev === sendRev) {
        state.marginaliaDrafts.delete(targetKey);
        showToast(savedText ? "已落盘保存手札批注" : "已清空该条手札批注");
        break;
      }
    }
  } catch (err) {
    if (myMount === state.mountEpoch) {
      showToast(`保存失败：${err.message}`);
    }
  } finally {
    entry.inflight = false;
  }
}

async function handleToggleStar() {
  const item = state.selectedDetail;
  if (!item) return;
  const targetKey = item.key;
  const nextStar = !item.isStarred;
  const myMount = state.mountEpoch;
  const myAuth = state.authEpoch;

  try {
    const resp = await museFetch("/api/muse/save-note", {
      method: "POST",
      body: JSON.stringify({
        key: targetKey,
        isStarred: nextStar,
      }),
    });
    const data = await resp.json();
    if (myMount !== state.mountEpoch || myAuth !== state.authEpoch) return;
    if (!resp.ok || !data.ok) throw new Error(data.error || "星标更新失败");

    const appliedStar = typeof data.isStarred === "boolean" ? data.isStarred : nextStar;
    item.isStarred = appliedStar;
    if (state.detailCache.has(targetKey)) {
      state.detailCache.get(targetKey).isStarred = appliedStar;
    }

    if (state.fullCatalog?.items) {
      const catItem = state.fullCatalog.items.find((x) => x.key === targetKey);
      if (catItem && Boolean(catItem.isStarred) !== appliedStar) {
        catItem.isStarred = appliedStar;
        if (
          catItem.wing !== "core" &&
          state.fullCatalog.wingCounts &&
          typeof state.fullCatalog.wingCounts.core === "number"
        ) {
          state.fullCatalog.wingCounts.core = Math.max(
            0,
            state.fullCatalog.wingCounts.core + (appliedStar ? 1 : -1)
          );
        }
      }
      const q = state.searchQuery.trim();
      if (!q) {
        if (state.activeWing === "all") {
          state.filteredItems = state.fullCatalog.items;
        } else if (state.activeWing === "core") {
          state.filteredItems = state.fullCatalog.items.filter(
            (it) => it.wing === "core" || it.isStarred
          );
        } else {
          state.filteredItems = state.fullCatalog.items.filter(
            (it) => it.wing === state.activeWing
          );
        }
      } else {
        const hitItem = state.filteredItems.find((x) => x.key === targetKey);
        if (hitItem) hitItem.isStarred = appliedStar;
      }
      state.stage?.setData({
        items: state.filteredItems,
        allItems: state.fullCatalog.items,
        activeWing: q ? "all" : state.activeWing,
        searchQuery: q,
        selectedKey: state.selectedKey,
      });
      updateArchitraveUI();
    }

    if (state.selectedDetail?.key === targetKey) {
      const hasTextarea = Boolean(state.container?.querySelector("#muse-marginalia-input"));
      const starBtn = state.container?.querySelector("#muse-star-btn");
      if (hasTextarea && starBtn) {
        starBtn.classList.toggle("is-starred", appliedStar);
        starBtn.textContent =
          state.viewMode === "bookcase"
            ? appliedStar
              ? "★ 核心"
              : "☆ 核心"
            : appliedStar
              ? "★ 已驻核心"
              : "☆ 封入核心";
        const cornerCanvas = state.container?.querySelector("#muse-corner-capsule");
        if (cornerCanvas) {
          renderUnscrewedCornerCapsule(cornerCanvas, item, isNightTheme());
        }
      } else if (!hasTextarea) {
        renderRightDesk();
      }
    }

    showToast(appliedStar ? "★ 已封入 CORE 核心圣龛" : "已移出核心星标");
  } catch (err) {
    if (myMount === state.mountEpoch) {
      showToast(`操作异常：${err.message}`);
    }
  }
}

function formatRelayMetricsLabel(relay = {}) {
  const matchPct =
    relay?.verbatimTurnMatchPct != null ? Number(relay.verbatimTurnMatchPct) : 100;
  const matchLabel = `非凭据原话 ${matchPct}% 校验落盘`;
  if (
    relay?.estimatedContextReductionPct != null &&
    Number.isFinite(Number(relay.estimatedContextReductionPct))
  ) {
    const pct = Math.round(Number(relay.estimatedContextReductionPct) * 10) / 10;
    return `估算缩减 ${pct}% 上下文，${matchLabel}`;
  }
  const archiveBytes = Number(relay?.archiveBytes || 0);
  if (archiveBytes > 0) {
    const kb = Math.max(0.1, Math.round((archiveBytes / 1024) * 10) / 10);
    return `原话卷轴已校验落盘 (${kb} KB)`;
  }
  return `原话卷轴已校验落盘（${matchLabel}）`;
}

async function tryBrowserClipboardWrite(text) {
  if (!text || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(String(text));
    return true;
  } catch {
    return false;
  }
}

async function handleResumeRelay() {
  const item = state.selectedDetail;
  if (!item) return;
  const myMount = state.mountEpoch;

  try {
    if (item.conversationId) {
      showToast("正在自动新建并初始化 100% 原话无损继承会话…");
      const resp = await museFetch("/api/muse/spawn-relay", {
        method: "POST",
        body: JSON.stringify({ conversationId: item.conversationId }),
      });
      const data = await resp.json().catch(() => ({}));
      if (myMount !== state.mountEpoch) return;
      if (resp.ok && data.ok && data.childConversationId) {
        if (item.relayMeta) item.relayMeta.hasCompiledRelay = true;
        if (!state.container?.querySelector("#muse-marginalia-input")) {
          renderRightDesk();
        }
        const metricInfo = data.relay ? formatRelayMetricsLabel(data.relay) : "旧会话可随时安全删除";
        showToast(`✦ 已自动新建继承会话《${data.childTitle}》（${metricInfo}）`);
        return;
      }

      // Fallback if Antigravity LS is currently closed: compile & copy relay prompt to clipboard
      const fbResp = await museFetch("/api/muse/compile-relay", {
        method: "POST",
        body: JSON.stringify({ conversationId: item.conversationId, copyPrompt: true }),
      });
      const fbData = await fbResp.json().catch(() => ({}));
      if (myMount !== state.mountEpoch) return;
      if (!fbResp.ok || !fbData.ok) {
        throw new Error(fbData.error || data.error || "卷轴提纯失败");
      }
      if (item.relayMeta) item.relayMeta.hasCompiledRelay = true;
      if (!state.container?.querySelector("#muse-marginalia-input")) {
        renderRightDesk();
      }

      const relayPrompt = fbData.relay?.continuationPrompt || item.continuationPrompt || "";
      const serverCopied = Boolean(fbResp.ok && fbData?.ok && fbData?.copied);
      const browserCopied = relayPrompt ? await tryBrowserClipboardWrite(relayPrompt) : false;
      const metricSummary = formatRelayMetricsLabel(fbData.relay || {});

      if (serverCopied || browserCopied) {
        showToast(`✦ 已复制净空续聊指令（${metricSummary}）`);
      } else {
        showToast(`未能自动写入剪贴板，请手动复制（${metricSummary}）`);
      }
      return;
    }

    const promptText =
      item.continuationPrompt || item.distilledSummary || (item.summaryParagraphs || []).join("\n");
    if (!promptText) {
      showToast("未能自动写入剪贴板，请手动复制");
      return;
    }

    let serverCopied = false;
    try {
      const copyHttpResp = await museFetch("/api/muse/copy", {
        method: "POST",
        body: JSON.stringify({ text: promptText }),
      });
      const copyResp = await copyHttpResp.json().catch(() => ({}));
      serverCopied = Boolean(copyHttpResp.ok && copyResp?.ok && copyResp?.copied);
    } catch {
      serverCopied = false;
    }
    const browserCopied = await tryBrowserClipboardWrite(promptText);
    if (myMount !== state.mountEpoch) return;

    if (serverCopied || browserCopied) {
      showToast("✦ 已复制该记忆续聊引文至剪贴板");
    } else {
      showToast("未能自动写入剪贴板，请手动复制");
    }
  } catch (err) {
    if (myMount === state.mountEpoch) {
      showToast(`复制失败：${err.message}`);
    }
  }
}

async function handleCreateNewNote(formEl) {
  const wing = formEl.querySelector("#muse-new-wing")?.value || "core";
  const content = formEl.querySelector("#muse-new-content")?.value?.trim() || "";
  if (!content) {
    showToast("请填写手札内容总结");
    return;
  }

  const myMount = state.mountEpoch;
  try {
    const resp = await museFetch("/api/muse/save-note", {
      method: "POST",
      body: JSON.stringify({
        createNew: true,
        wing,
        content,
        isStarred: wing === "core",
      }),
    });
    const data = await resp.json();
    if (myMount !== state.mountEpoch) return;
    if (!resp.ok || !data.ok) throw new Error(data.error || "新建手札失败");
    state.composingNew = false;
    state.activeWing = wing;
    state.selectedKey = data.key;
    await loadCatalogAndSyncStage(true);
    if (myMount !== state.mountEpoch) return;
    await selectMemoryItem(data.key, true);
    if (myMount !== state.mountEpoch) return;
    showToast("已镌刻新手札并收入圣龛");
  } catch (err) {
    if (myMount === state.mountEpoch) {
      showToast(`新建失败：${err.message}`);
    }
  }
}

function updateArchitraveUI() {
  if (!state.container || !state.fullCatalog) return;
  const { wingCounts, unlockedCount, sanctuaryLocked, lockedCount, guards } = state.fullCatalog;
  const isHall = state.levelMode === "hall";

  const backBtn = state.container.querySelector("#muse-back-btn");
  if (backBtn) {
    backBtn.title = "退回万神圆厅 [⌘[]";
  }

  const brandBtn = state.container.querySelector("#muse-brand-reset");
  if (brandBtn) {
    brandBtn.classList.toggle("is-drilldown", !isHall);
    brandBtn.title = isHall ? "缪斯主殿总览" : "返回缪斯主殿 [Esc]";
  }

  const nav = state.container.querySelector("#muse-wings-nav");
  if (nav) {
    nav.innerHTML = WINGS.map((w) => {
      const isAct = !isHall && state.activeWing === w.id;
      const isLockedSanctuary = w.id === "sanctuary" && Boolean(sanctuaryLocked);
      const cnt = wingCounts?.[w.id] ?? 0;
      const lockTitle = isLockedSanctuary
        ? "私密心绪圣龛 · 已物理锁闭（点击单窗唤醒）"
        : "当前已唤醒 · 再次点击即刻封存";
      const lockIcon =
        w.id === "sanctuary"
          ? `<span class="muse-wing-lock" title="${lockTitle}">${
              sanctuaryLocked ? ICONS.lockClosed : ICONS.lockOpen
            }</span>`
          : "";
      const tabTitle = isLockedSanctuary
        ? "私密心绪圣龛 · 已物理锁闭（点击单窗唤醒）"
        : `${w.zh} · ${cnt} 条记忆${
            isHall ? "（点击进入分龛展台）" : isAct && w.id !== "sanctuary" ? "（再次点击显示全部）" : ""
          }`;
      return `
        <button
          type="button"
          class="muse-wing-tab${isAct ? " is-active" : ""}"
          data-wing-id="${w.id}"
          title="${tabTitle}"
        >
          <span>${w.label}</span>${lockIcon}
        </button>`;
    }).join("");
  }

  const searchInput = state.container.querySelector("#muse-search-input");
  if (searchInput) {
    searchInput.placeholder = `Search ${unlockedCount} memories...`;
  }
  const clearBtn = state.container.querySelector("#muse-search-clear");
  if (clearBtn) {
    clearBtn.hidden = !state.searchQuery;
  }

  const viewBtn = state.container.querySelector("#muse-view-toggle-btn");
  if (viewBtn) {
    viewBtn.hidden = isHall;
    const isBook = state.viewMode === "bookcase";
    viewBtn.innerHTML = `${isBook ? ICONS.jarView : ICONS.bookView}<span>${isBook ? "圣瓮" : "书阁"}</span>`;
    viewBtn.title = isBook ? "切换至记忆胶囊圣瓮视图" : "切换至六层藏书阁与双开手稿视图";
  }

  const pop = state.container.querySelector("#muse-guard-popover");
  if (pop) {
    pop.hidden = !state.guardOpen;
    if (state.guardOpen) {
      const boot = state.ctx?.getBootstrap?.();
      const hestiaMb = boot?.hestia ? `${boot.hestia.totalSilentMb} / ${boot.hestia.silentBudgetMb} MB` : "< 55 MB";
      pop.innerHTML = `
        <div class="muse-pop-title">
          <span>缪斯内殿守卫与内存预算</span>
          <span class="muse-pop-badge">${esc(hestiaMb)}</span>
        </div>
        <div class="muse-pop-row">
          <span>Gemini 自动钩子 + MCP</span>
          <span class="muse-pop-badge">${guards?.geminiAutoReady ? "已就绪" : "待检"}</span>
        </div>
        <div class="muse-pop-row">
          <span>Codex 自动钩子 + MCP</span>
          <span class="muse-pop-badge">${guards?.codexAutoReady ? "已就绪" : "待检"}</span>
        </div>
        <div class="muse-pop-row">
          <span>90% 自动新建继承钩子 (Stop)</span>
          <span class="muse-pop-badge">${guards?.autoRelayStopHook ? "已武装" : "待检"}</span>
        </div>
        <div class="muse-pop-row">
          <span>PreToolUse 废日志拦截与水位哨兵</span>
          <span class="muse-pop-badge">${guards?.preToolUseGuard && guards?.preInvocationSentinel ? "已武装" : "待检"}</span>
        </div>
        <div class="muse-pop-row">
          <span>${sanctuaryLocked ? "当前公开记忆库 (通用 + 科研 + 归档)" : "精筛记忆库 (通用 + 科研 + 归档 + 心绪)"}</span>
          <span class="muse-pop-badge">${state.fullCatalog.totalDatabaseMemories ?? unlockedCount ?? 0} 条</span>
        </div>
        <div class="muse-pop-row">
          <span>SANCTUARY 私密物理锁</span>
          ${
            sanctuaryLocked
              ? `<span class="muse-pop-badge">已物理锁闭</span>`
              : `<button type="button" class="muse-micro-seal" id="muse-pop-relock">立即上锁</button>`
          }
        </div>
        ${
          guards?.companionRunning
            ? `<button type="button" class="muse-micro-seal" id="muse-retire-companion-btn">退役旧悬浮桌宠释放内存</button>`
            : ""
        }
      `;
    }
  }
}

function updateSearchDropdown() {
  const drop = state.container?.querySelector("#muse-search-dropdown");
  if (!drop) return;
  const q = state.searchQuery.trim();
  if (!q || !state.searchFocused) {
    drop.hidden = true;
    return;
  }

  const hits = state.filteredItems.slice(0, 18);
  drop.hidden = false;
  if (!hits.length) {
    drop.innerHTML = `<div style="padding:10px 12px;font-size:12.5px;color:var(--muse-ink-sub);">未检索到与 “${esc(q)}” 匹配的记忆条目</div>`;
    return;
  }

  drop.innerHTML = `
    <div style="padding:4px 10px 6px;font-size:11px;color:var(--muse-ink-sub);border-bottom:1px solid var(--muse-rule-line);">
      检索命中 ${state.filteredItems.length} 条记忆（圣瓮/书架已同步点亮）
    </div>
    ${hits
      .map(
        (it) => `
      <button type="button" class="muse-search-hit${it.key === state.selectedKey ? " is-selected" : ""}" data-search-pick="${esc(it.key)}">
        <span class="muse-search-hit-summary">${esc(it.summaryPreview || it.snippet || "")}</span>
        <span class="muse-search-hit-meta">${esc(it.wingEn)} · ${esc(it.platformLabel)} · ${esc(it.date)}</span>
      </button>`
      )
      .join("")}
  `;
}

function renderComposeSheet() {
  const defaultWing = state.activeWing === "all" ? "core" : state.activeWing;
  return `
    <article class="muse-cotton-sheet" data-compose-mode="true">
      <div class="muse-eyebrow-script">New Manuscript · ${new Date().toISOString().slice(0, 10).replace(/-/g, ".")}</div>
      <form id="muse-compose-form" class="muse-compose-form">
        <div style="display:flex;align-items:center;gap:10px;font-size:12.5px;color:var(--muse-ink-sub);">
          <span>归入分龛：</span>
          <select id="muse-new-wing" class="muse-compose-select">
            <option value="core" ${defaultWing === "core" ? "selected" : ""}>CORE · 核心圣龛</option>
            <option value="academy" ${defaultWing === "academy" ? "selected" : ""}>ACADEMY · 学术科研</option>
            <option value="atelier" ${defaultWing === "atelier" ? "selected" : ""}>ATELIER · 工程造物</option>
          </select>
        </div>
        <textarea id="muse-new-content" class="muse-compose-body-input" placeholder="直接记录核心结论总结、关键推导心得或跨项目协作准则（无需填写标题）…" required></textarea>
        <div class="muse-sheet-footer">
          <button type="button" class="muse-micro-seal" id="muse-cancel-compose">返回展笺</button>
          <button type="submit" class="muse-micro-seal is-starred">✦ 封存手札入龛</button>
        </div>
      </form>
    </article>
  `;
}

function renderRightDesk() {
  const rightHost = state.container?.querySelector("#muse-v6-right");
  if (!rightHost) return;

  if (state.composingNew) {
    rightHost.innerHTML = renderComposeSheet();
    return;
  }

  const item = state.selectedDetail;
  if (!item) {
    rightHost.innerHTML = `
      <article class="muse-cotton-sheet">
        <div class="muse-eyebrow-script">Muse Memory Sanctum</div>
        <div class="muse-sheet-body">
          <p class="muse-summary-para">轻触左侧记忆胶囊、书脊或点击顶栏 ✧ 盲抽唤醒典藏内容总结。</p>
        </div>
      </article>`;
    return;
  }

  const eyebrow = `${item.wingEn} · ${item.date} · ${item.platformLabel}`;
  const paragraphs =
    item.summaryParagraphs?.length
      ? item.summaryParagraphs
      : item.distilledSummary
        ? [item.distilledSummary]
        : item.highlights || [];
  const takeaways = item.keyTakeaways?.length ? item.keyTakeaways : [];
  const truthFiles = item.truthFiles || [];
  const effectiveMarginalia = state.marginaliaDrafts.has(item.key)
    ? state.marginaliaDrafts.get(item.key).text
    : item.marginalia || "";

  const fileChipsHtml = truthFiles.length
    ? `<div class="muse-truth-chips-row">
        ${truthFiles
          .slice(0, 4)
          .map(
            (f) =>
              `<span class="muse-truth-pill" title="${esc(compactPath(f.path))}">⚲ ${esc(
                shortFileName(f.name || f.path)
              )}</span>`
          )
          .join("")}
      </div>`
    : "";

  if (state.viewMode === "bookcase") {
    // View 2 Right: 大开本超薄双开手稿集 — 无原始标题，左页展陈完整内容总结，右页展陈核心要点归纳与手札批注
    rightHost.innerHTML = `
      <article class="muse-open-folio" data-item-key="${esc(item.key)}">
        <div class="muse-folio-pages">
          <div class="muse-folio-gutter"></div>
          <div class="muse-silk-bookmark"></div>

          <!-- Left Page: Pure Distilled Content Summary (Zero Raw Title!) -->
          <section class="muse-folio-page muse-folio-page--left">
            <div class="muse-folio-eyebrow">${esc(eyebrow)}</div>

            <div class="muse-folio-summary-scroll">
              ${
                item.formula
                  ? `<div class="muse-formula-ribbon">${esc(item.formula)}</div>`
                  : ""
              }
              ${paragraphs.map((p) => `<p class="muse-folio-para">${esc(p)}</p>`).join("")}
              ${fileChipsHtml}
            </div>
          </section>

          <!-- Right Page: Distilled Key Takeaways + Marginalia + Resume Relay -->
          <section class="muse-folio-page muse-folio-page--right">
            <div class="muse-folio-eyebrow">Key Takeaways · 要点归纳</div>

            <div class="muse-folio-takeaways-scroll">
              ${(takeaways.length ? takeaways : paragraphs)
                .map(
                  (t, idx) => `
                <p class="muse-folio-point">
                  <span class="muse-folio-point-num">${idx + 1}.</span>${esc(t)}
                </p>`
                )
                .join("")}
            </div>

            <div class="muse-folio-marginalia">
              <div class="muse-marginalia-head">
                <span>Marginalia · 手札批注</span>
                <button type="button" class="muse-micro-seal" id="muse-save-marginalia-btn">保存</button>
              </div>
              <textarea
                id="muse-marginalia-input"
                data-marginalia-key="${esc(item.key)}"
                placeholder="在此添写批注、验证结论或待续锚点（失焦自动落盘）…"
              >${esc(effectiveMarginalia)}</textarea>
            </div>

            <footer class="muse-folio-footer">
              <div class="muse-micro-actions">
                <button type="button" class="muse-micro-seal${item.isStarred ? " is-starred" : ""}" id="muse-star-btn">
                  ${item.isStarred ? "★ 核心" : "☆ 核心"}
                </button>
                <button type="button" class="muse-micro-seal" id="muse-new-note-btn">+ 手札</button>
              </div>
              <button type="button" class="muse-folio-resume-pill" id="muse-resume-btn" title="复制无损续聊与引用指令">
                ✦ Resume
              </button>
            </footer>
          </section>
        </div>
      </article>
    `;
    return;
  }

  // View 1 Right: 平整无折痕纯棉素笺 — 无原始标题、无左右挤压缩列，全宽单栏内容总结 + 底部通栏手札批注
  rightHost.innerHTML = `
    <article class="muse-cotton-sheet" data-item-key="${esc(item.key)}">
      <canvas id="muse-corner-capsule" class="muse-corner-capsule" width="312" height="224"></canvas>

      <div class="muse-sheet-inner">
        <div class="muse-eyebrow-script">${esc(eyebrow)}</div>

        <div class="muse-sheet-body">
          ${
            item.formula
              ? `<div class="muse-formula-ribbon">${esc(item.formula)}</div>`
              : ""
          }
          ${paragraphs.map((p) => `<p class="muse-summary-para">${esc(p)}</p>`).join("")}

          ${
            takeaways.length
              ? `<div class="muse-sheet-takeaways">
                  ${takeaways
                    .map(
                      (t, idx) =>
                        `<div class="muse-takeaway-line"><span class="muse-takeaway-num">${idx + 1}.</span><span>${esc(t)}</span></div>`
                    )
                    .join("")}
                </div>`
              : ""
          }

          ${fileChipsHtml}
        </div>

        <section class="muse-sheet-marginalia">
          <div class="muse-marginalia-head">
            <span>Marginalia · 批注</span>
            <button type="button" class="muse-micro-seal" id="muse-save-marginalia-btn">保存</button>
          </div>
          <textarea
            id="muse-marginalia-input"
            class="muse-marginalia-input"
            data-marginalia-key="${esc(item.key)}"
            placeholder="在此记录手札批注、待核对算例或复现备注（失焦自动保存）…"
          >${esc(effectiveMarginalia)}</textarea>
        </section>

        <footer class="muse-sheet-footer">
          <div class="muse-micro-actions">
            <button type="button" class="muse-micro-seal${item.isStarred ? " is-starred" : ""}" id="muse-star-btn">
              ${item.isStarred ? "★ 已驻核心" : "☆ 封入核心"}
            </button>
            <button type="button" class="muse-micro-seal" id="muse-new-note-btn">+ 新建手札</button>
          </div>

          <button type="button" class="muse-wax-resume-btn" id="muse-resume-btn" title="提纯并复制续聊引文指令">
            <span class="muse-wax-medallion">${ICONS.waxLyre}</span>
            <span class="muse-resume-script">Resume</span>
          </button>
        </footer>
      </div>
    </article>
  `;

  const cornerCanvas = rightHost.querySelector("#muse-corner-capsule");
  if (cornerCanvas) {
    renderUnscrewedCornerCapsule(cornerCanvas, item, isNightTheme());
  }
}

function updateHoverTooltip(item, clientX, clientY, contentChanged = true) {
  const slip = state.container?.querySelector("#muse-hover-slip");
  if (!slip) return;
  if (!item) {
    slip.hidden = true;
    return;
  }
  slip.hidden = false;
  if (contentChanged) {
    slip.innerHTML = `
      <div class="muse-hover-kicker">${esc(item.wingEn)} · ${esc(item.date)} · ${esc(item.platformLabel)}</div>
      <div class="muse-hover-summary">${esc(item.summaryPreview || item.snippet || "")}</div>
    `;
  }
  const maxLeft = Math.max(18, window.innerWidth * 0.5 - 308);
  const left = Math.min(maxLeft, clientX + 14);
  const top = Math.max(66, Math.min(window.innerHeight - 84, clientY - 20));
  slip.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

function onRootClick(ev) {
  // Back button: always returns directly to Olympus Rotunda
  if (ev.target.closest("#muse-back-btn")) {
    document.getElementById("btn-back-rotunda")?.click();
    return;
  }

  // `III · MUSE` title: returns to Muse Grand Hall from Level 2 (or clears search in Level 1)
  if (ev.target.closest("#muse-brand-reset")) {
    if (state.levelMode === "detail") {
      returnToGrandHall();
    } else if (state.searchQuery) {
      state.searchQuery = "";
      const inp = state.container?.querySelector("#muse-search-input");
      if (inp) inp.value = "";
      loadCatalogAndSyncStage(true);
    }
    return;
  }

  // Wing tab click
  const wingBtn = ev.target.closest("[data-wing-id]");
  if (wingBtn) {
    handleWingClick(wingBtn.getAttribute("data-wing-id"));
    return;
  }

  // Blind draw `✧`
  if (ev.target.closest("#muse-blind-draw-btn")) {
    if (state.levelMode === "hall") {
      state.viewMode = "jar";
      state.activeWing = "all";
      state.levelMode = "detail";
      syncLevelVisibility();
    }
    handleBlindDraw();
    return;
  }

  // Clear search
  if (ev.target.closest("#muse-search-clear")) {
    state.searchQuery = "";
    const inp = state.container?.querySelector("#muse-search-input");
    if (inp) inp.value = "";
    loadCatalogAndSyncStage(true);
    return;
  }

  // Search hit pick -> automatically zooms into Level 2 if currently in Level 1 Grand Hall!
  const hitBtn = ev.target.closest("[data-search-pick]");
  if (hitBtn) {
    const key = hitBtn.getAttribute("data-search-pick");
    state.searchFocused = false;
    updateSearchDropdown();
    if (state.levelMode === "hall") {
      const matched = state.fullCatalog?.items?.find((x) => x.key === key);
      if (matched?.wing && matched.wing !== "all") {
        state.activeWing = matched.wing;
      }
      state.levelMode = "detail";
      syncLevelVisibility();
    }
    selectMemoryItem(key, true);
    return;
  }

  // View toggle (`jar` <-> `bookcase`)
  if (ev.target.closest("#muse-view-toggle-btn")) {
    state.viewMode = state.viewMode === "jar" ? "bookcase" : "jar";
    state.stage?.setViewMode(state.viewMode);
    updateArchitraveUI();
    renderRightDesk();
    return;
  }

  // Guard status dot popover
  if (ev.target.closest("#muse-guard-btn")) {
    state.guardOpen = !state.guardOpen;
    updateArchitraveUI();
    return;
  }

  if (ev.target.closest("#muse-pop-relock")) {
    state.guardOpen = false;
    lockSanctuaryImmediate();
    return;
  }

  if (ev.target.closest("#muse-retire-companion-btn")) {
    const myMount = state.mountEpoch;
    museFetch("/api/muse/retire-companion", {
      method: "POST",
      body: JSON.stringify({ confirm: true }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (myMount !== state.mountEpoch) return;
        showToast(d.message || "已退役旧悬浮桌宠");
        void loadCatalogAndSyncStage(true);
      })
      .catch((err) => {
        if (myMount === state.mountEpoch) {
          showToast(`操作失败：${err.message}`);
        }
      });
    return;
  }

  // Theme toggle
  if (ev.target.closest("#muse-theme-toggle-btn")) {
    document.getElementById("sanctum-theme-btn")?.click();
    return;
  }

  // Right sheet actions
  if (ev.target.closest("#muse-save-marginalia-btn")) {
    const ta = state.container?.querySelector("#muse-marginalia-input");
    if (ta) {
      const targetKey =
        ta.getAttribute("data-marginalia-key") ||
        ta.closest("[data-item-key]")?.getAttribute("data-item-key") ||
        state.selectedDetail?.key;
      void handleSaveMarginalia(ta.value, targetKey);
    }
    return;
  }

  if (ev.target.closest("#muse-star-btn")) {
    handleToggleStar();
    return;
  }

  if (ev.target.closest("#muse-resume-btn")) {
    handleResumeRelay();
    return;
  }

  if (ev.target.closest("#muse-new-note-btn")) {
    state.composingNew = true;
    renderRightDesk();
    return;
  }

  if (ev.target.closest("#muse-cancel-compose")) {
    state.composingNew = false;
    renderRightDesk();
    return;
  }

  // Close popovers when clicking outside
  if (state.guardOpen && !ev.target.closest("#muse-guard-popover")) {
    state.guardOpen = false;
    updateArchitraveUI();
  }
  if (state.searchFocused && !ev.target.closest(".muse-search-wrap")) {
    state.searchFocused = false;
    updateSearchDropdown();
  }
}

function onRootFocusOut(ev) {
  if (ev.target?.id === "muse-marginalia-input") {
    const targetKey =
      ev.target.getAttribute("data-marginalia-key") ||
      ev.target.closest("[data-item-key]")?.getAttribute("data-item-key") ||
      state.selectedDetail?.key;
    if (targetKey) {
      void handleSaveMarginalia(ev.target.value, targetKey);
    }
  }
}

function onRootSubmit(ev) {
  if (ev.target?.id === "muse-compose-form") {
    ev.preventDefault();
    handleCreateNewNote(ev.target);
  }
}

function onRootKeyDown(ev) {
  // Prevent Escape inside search/textarea/popover from exiting the entire Sanctum to Rotunda
  if (ev.key === "Escape") {
    if (state.guardOpen) {
      ev.stopPropagation();
      state.guardOpen = false;
      updateArchitraveUI();
      return;
    }
    if (state.composingNew) {
      ev.stopPropagation();
      state.composingNew = false;
      renderRightDesk();
      return;
    }
    if (state.searchQuery || document.activeElement?.tagName === "INPUT" || document.activeElement?.tagName === "TEXTAREA") {
      ev.stopPropagation();
      if (state.searchQuery) {
        state.searchQuery = "";
        const inp = state.container?.querySelector("#muse-search-input");
        if (inp) inp.value = "";
        state.searchFocused = false;
        loadCatalogAndSyncStage(true);
      } else {
        document.activeElement?.blur?.();
      }
      return;
    }
    // In Level 2 Detail Sanctum, Escape glides back to Level 1 Grand Hall instead of exiting to Rotunda!
    if (state.levelMode === "detail") {
      ev.stopPropagation();
      returnToGrandHall();
    }
  }
}

export async function mountSanctum(container, ctx) {
  const myMount = ++state.mountEpoch;
  state.authEpoch += 1;
  state.windowId = generateWindowId();
  state.windowToken = "";

  state.container = container;
  state.ctx = ctx;
  state.levelMode = "hall"; // Always enter Level 1 Merged Grand Hall first!

  const sanctumStage = document.getElementById("sanctum-stage");
  sanctumStage?.classList.add("sanctum-stage--muse");

  container.innerHTML = `
    <div class="muse-v6-root">
      <header class="muse-v6-architrave" data-window-drag="true">
        <div class="muse-arch-brand" data-no-drag="true">
          <button type="button" class="muse-back-link" id="muse-back-btn" title="退回万神圆厅 [Esc]">
            <span>←</span><span>OLYMPUS</span>
          </button>
          <span class="muse-brand-divider"></span>
          <button type="button" class="muse-brand-title" id="muse-brand-reset" title="缪斯主殿总览">III · MUSE</button>
        </div>

        <nav class="muse-wings-nav" id="muse-wings-nav" data-no-drag="true" aria-label="缪斯四大记忆分龛"></nav>

        <div class="muse-arch-tools" data-no-drag="true">
          <div class="muse-search-wrap" data-no-drag="true">
            <input
              id="muse-search-input"
              class="muse-search-input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              placeholder="Search memories..."
            />
            <button type="button" class="muse-search-clear" id="muse-search-clear" title="清空检索" hidden>×</button>
            <button type="button" class="muse-blind-draw-btn" id="muse-blind-draw-btn" title="✧ 随机盲抽唤醒一枚记忆">✧</button>
            <div id="muse-search-dropdown" class="muse-search-dropdown" data-no-drag="true" hidden></div>
          </div>

          <button type="button" class="muse-icon-btn" id="muse-view-toggle-btn" title="切换圣瓮 / 六层藏书阁视图" hidden>
            ${ICONS.bookView}<span>书阁</span>
          </button>

          <button type="button" class="muse-icon-btn" id="muse-guard-btn" title="查看双端钩子与 Hestia 静默内存状态">
            <span class="muse-guard-indicator"></span>
          </button>

          <button type="button" class="muse-icon-btn" id="muse-theme-toggle-btn" title="瞬切白昼 D-01 / 星夜 N-03 [⌘D]">
            ${ICONS.sunMoon}
          </button>

          <div id="muse-guard-popover" class="muse-guard-popover" data-no-drag="true" hidden></div>
        </div>
      </header>

      <!-- LEVEL 1: 四柱四书柜融合主殿总览 (Merged 4-Pillar + 4-Bookcase Rotunda) -->
      <section class="muse-hall-stage is-entering" id="muse-hall-stage" aria-label="缪斯四柱四书柜主殿总览">
        <canvas id="muse-hall-canvas" class="muse-hall-canvas"></canvas>
        <div class="muse-hall-plinth-whisper">
          点选水晶胶囊圣柱进入圣瓮抽取 · 点选拱廊书柜进入书阁翻阅 · 轻触中央缪斯神像随机盲抽
        </div>
      </section>

      <!-- LEVEL 2: 单龛 3D 物理圣瓮 / 六层藏书架 + 花体素笺 / 双开手稿展台 -->
      <div class="muse-v6-stage" id="muse-detail-stage" hidden>
        <section class="muse-v6-left" aria-label="记忆物理典藏容器">
          <canvas id="muse-physical-canvas" class="muse-physical-canvas"></canvas>
        </section>

        <section class="muse-v6-right" id="muse-v6-right" aria-label="记忆素笺与双开手稿展台"></section>
      </div>

      <div id="muse-hover-slip" class="muse-hover-slip" hidden></div>
      <div id="muse-toast-banner" class="muse-toast-banner" role="status" aria-live="polite"></div>
    </div>
  `;

  const hallCanvas = container.querySelector("#muse-hall-canvas");
  state.hallStage = new MuseGrandHallStage(hallCanvas, {
    onHoverTarget: (target, cx, cy, changed) => updateHallHoverTooltip(target, cx, cy, changed),
    onSelectTarget: (target) => handleHallTargetSelect(target),
  });

  const wingsNav = container.querySelector("#muse-wings-nav");
  wingsNav?.addEventListener("pointerover", (ev) => {
    if (state.levelMode !== "hall") return;
    const btn = ev.target.closest("[data-wing-id]");
    state.hallStage?.setHighlightedWing(btn ? btn.getAttribute("data-wing-id") : null);
  });
  wingsNav?.addEventListener("pointerleave", () => {
    state.hallStage?.setHighlightedWing(null);
  });

  const canvas = container.querySelector("#muse-physical-canvas");
  state.stage = new MusePhysicalStage(canvas, {
    onHover: (item, cx, cy, changed) => updateHoverTooltip(item, cx, cy, changed),
    onSelect: (item) => selectMemoryItem(item.key, true),
  });
  state.stage.setViewMode(state.viewMode);
  state.stage.setActiveVisible(false);

  const searchInput = container.querySelector("#muse-search-input");
  searchInput.addEventListener("focus", () => {
    state.searchFocused = true;
    updateSearchDropdown();
  });
  searchInput.addEventListener("input", () => {
    state.searchQuery = searchInput.value;
    state.searchFocused = true;
    const clearBtn = container.querySelector("#muse-search-clear");
    if (clearBtn) clearBtn.hidden = !state.searchQuery;
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      loadCatalogAndSyncStage(true);
    }, 110);
  });

  container.addEventListener("click", onRootClick);
  container.addEventListener("focusout", onRootFocusOut);
  container.addEventListener("submit", onRootSubmit);
  window.addEventListener("keydown", onRootKeyDown, true);

  state.themeObserver = new MutationObserver(() => {
    const night = isNightTheme();
    state.hallStage?.setTheme(night);
    state.stage?.setTheme(night);
    const cornerCanvas = container.querySelector("#muse-corner-capsule");
    if (cornerCanvas && state.selectedDetail) {
      renderUnscrewedCornerCapsule(cornerCanvas, state.selectedDetail, night);
    }
  });
  state.themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });

  const redrawActiveStage = () => {
    if (state.levelMode === "hall") {
      state.hallStage?.render();
    } else {
      state.stage?.render();
    }
    const cornerCanvas = container.querySelector("#muse-corner-capsule");
    if (cornerCanvas && state.selectedDetail) {
      renderUnscrewedCornerCapsule(cornerCanvas, state.selectedDetail, isNightTheme());
    }
  };

  state.resizeObserver = new ResizeObserver(redrawActiveStage);
  state.resizeObserver.observe(hallCanvas);
  state.resizeObserver.observe(canvas);
  state.onWindowResize = redrawActiveStage;
  window.addEventListener("resize", redrawActiveStage);

  const sessionPromise = refreshWindowSession(myMount);
  state.windowSessionPromise = sessionPromise;
  await sessionPromise;
  if (state.windowSessionPromise === sessionPromise) {
    state.windowSessionPromise = null;
  }
  if (myMount !== state.mountEpoch) return;

  await loadCatalogAndSyncStage(false);
  if (myMount !== state.mountEpoch) return;
  state.hallStage?.render();
}

export function unmountSanctum() {
  scrubPrivateClientState();

  if (state.windowToken) {
    museFetch("/api/muse/window-unlock", {
      method: "POST",
      body: JSON.stringify({ unlock: false, revoke: true }),
      keepalive: true,
    }).catch(() => {});
  }
  state.mountEpoch += 1;
  state.windowToken = "";
  state.windowId = "";
  state.windowSessionPromise = null;

  const sanctumStage = document.getElementById("sanctum-stage");
  sanctumStage?.classList.remove("sanctum-stage--muse");

  window.removeEventListener("keydown", onRootKeyDown, true);

  if (state.themeObserver) {
    state.themeObserver.disconnect();
    state.themeObserver = null;
  }
  if (state.resizeObserver) {
    state.resizeObserver.disconnect();
    state.resizeObserver = null;
  }
  if (state.onWindowResize) {
    window.removeEventListener("resize", state.onWindowResize);
    state.onWindowResize = null;
  }
  if (state.hallStage) {
    state.hallStage.destroy();
    state.hallStage = null;
  }
  if (state.stage) {
    state.stage.pausePhysics?.();
    state.stage.destroy();
    state.stage = null;
  }
  if (state.container) {
    state.container.removeEventListener("click", onRootClick);
    state.container.removeEventListener("focusout", onRootFocusOut);
    state.container.removeEventListener("submit", onRootSubmit);
    state.container.innerHTML = "";
  }
  if (state.searchTimer) {
    clearTimeout(state.searchTimer);
    state.searchTimer = null;
  }
  if (state.toastTimer) {
    clearTimeout(state.toastTimer);
    state.toastTimer = null;
  }
  if (state.catalogAbortCtrl) {
    try { state.catalogAbortCtrl.abort(); } catch {}
    state.catalogAbortCtrl = null;
  }
  if (state.detailAbortCtrl) {
    try { state.detailAbortCtrl.abort(); } catch {}
    state.detailAbortCtrl = null;
  }
  state.marginaliaDrafts.clear();
  state.detailCache.clear();
  state.filteredItems = [];
  state.fullCatalog = null;
  state.selectedDetail = null;
  state.selectedKey = "";
  state.container = null;
  state.ctx = null;
}
