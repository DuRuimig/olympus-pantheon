// II · HERMES v16.2 — Privileged C-Broker Integrated Engine (Zero Direct Controller HTTP · Control/Data Plane Decoupled)
// - ZERO unauthenticated or direct HTTP access to 127.0.0.1:17891; all controller operations route via setuid-root C guard.
// - Decoupled Daemon Lifecycle: quitting Olympus.app (Cmd+Q) or restarting OlympusBus (SIGTERM -> shutdownHermesEngine)
//   preserves the detached mihomo-core tunnel, active AI streams, and 198.18.0.2 DNS shield without interruption.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { synthesizeCandidateV16_2, refreshSubQuotas } from './config-synth.v16.2.mjs';
import { isSandboxPreviewEnabled } from '../config-paths.mjs';
import { ScopedRiskTokenGuard, projectSafeSlotView } from './tx-broker.mjs';
import {
  createGuardClient,
  PROD_GUARD_BIN,
  PROD_ACTIVE_YAML
} from './guard-client.v16.2.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SUITE_ROOT = fs.existsSync(path.resolve(__dirname, '../../src/hermes/presets.mjs'))
  ? path.resolve(__dirname, '../..')
  : path.resolve(__dirname, '../../../..');

const HERMES_SRC_DIR = path.join(SUITE_ROOT, 'src/hermes');
const presetsMod = await import(pathToFileURL(path.join(HERMES_SRC_DIR, 'presets.mjs')).href);
const teleportMod = await import(pathToFileURL(path.join(HERMES_SRC_DIR, 'env-teleport.mjs')).href);
const claudeCleanerMod = await import(pathToFileURL(path.join(HERMES_SRC_DIR, 'claude-cleaner.mjs')).href);

const {
  MIXED_PORT, REGION_KEYS, AI_CHANNELS, PROBE_PORTS,
  MIHOMO_GROUP_MAP, REGION_SPECS, BUILTIN_SUB_PRESETS,
  CLAUDE_RESTRICTED_CC, EXT_CHECK_URLS,
  DIRECT_CN_DOMAINS, CLAUDE_DOMAINS, CLAUDE_CIDRS,
  GEMINI_DOMAINS, OPENAI_DOMAINS, OTHER_AI_DOMAINS,
  maskIp, parseProxyString
} = presetsMod;

const {
  runQuiet, captureSystemSnapshot, measureUtcClockSkewSec,
  buildTenDimReadiness,
  executeAtomicTeleport, executeRestoreHome, launchCleanChromeCapsule
} = teleportMod;

const { createClaudeCleaner } = claudeCleanerMod;

const ALLOWED_SLOT_KEYS = [
  'id', 'code', 'name', 'configured', 'protocol', 'subUrl',
  'host', 'port', 'username', 'password', 'ispNote',
  'uuid', 'sni', 'pbk', 'sid', 'fp', 'flow', 'userClearedSub'
];

function clearedProtocolFields() {
  return {
    subUrl: '',
    username: '',
    password: '',
    uuid: '',
    sni: '',
    pbk: '',
    sid: '',
    fp: '',
    flow: ''
  };
}

function makeEmptySlot(id) {
  const spec = REGION_SPECS[id];
  return {
    id, code: spec.code, name: spec.name, configured: false, protocol: 'socks5',
    ...clearedProtocolFields(),
    host: '', port: '', ispNote: '',
    ...(BUILTIN_SUB_PRESETS[id] || {})
  };
}

const DEFAULT_STATE = {
  connected: false,
  videoOffload: true,
  killSwitch: true,
  includeGlobalOsLang: true,
  routes: { ai: 'us', claude: 'us', gemini: 'us', openai: 'us', otherAi: 'us', daily: 'us' },
  customRules: [],
  slots: Object.fromEntries(REGION_KEYS.map((k) => [k, makeEmptySlot(k)]))
};

function sanitizeSlot(base, saved = {}) {
  const next = { ...base };
  for (const k of ALLOWED_SLOT_KEYS) {
    if (saved[k] !== undefined) next[k] = saved[k];
  }
  if (next.protocol === 'socks5h' || next.protocol === 'socks') next.protocol = 'socks5';
  const cleared = Boolean(saved.userClearedSub);
  if (cleared) next.userClearedSub = true;
  if (!saved.configured && !cleared && BUILTIN_SUB_PRESETS[base.id]) {
    Object.assign(next, BUILTIN_SUB_PRESETS[base.id], { userClearedSub: false });
  }
  return next;
}

function syncAiSummaryRoute(st) {
  const vals = AI_CHANNELS.map((k) => st.routes[k]);
  st.routes.ai = vals.every((v) => v === vals[0]) ? vals[0] : 'custom';
}

function readJsonDisk(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {}
  return fallback;
}

export function createHermesEngineV16_2({
  dataDir = path.join(SUITE_ROOT, 'data/hermes'),
  guardBin = PROD_GUARD_BIN,
  activeYamlPath = PROD_ACTIVE_YAML,
  guardExtraArgs = [],
  mixedPort = MIXED_PORT,
  probePorts = PROBE_PORTS,
  requireSetuidRoot = true,
  skipHostOsMutations = false,
  enableNicShieldMutations = undefined,
  netsetupBin = '/usr/sbin/networksetup',
  serviceIdResolver = null,
  portMapper = null,
  existingAppCheck = undefined
} = {}) {
  const isIsolatedMode = process.env.OLYMPUS_BUS_ISOLATED_TEST === '1';
  if (isIsolatedMode) {
    skipHostOsMutations = true;
    const resolvedGuard = path.resolve(String(guardBin || ''));
    const prodBin = path.resolve(PROD_GUARD_BIN);
    const prodRoot = path.resolve('/Library/Application Support/Olympus/hermes');
    if (resolvedGuard === prodBin || resolvedGuard.startsWith(`${prodRoot}${path.sep}`)) {
      const err = new Error('ISOLATED_TEST_BLOCKED: refusing to construct Hermes engine bound to PROD_GUARD_BIN in isolated test mode');
      err.code = 'ISOLATED_TEST_BLOCKED';
      err.statusCode = 503;
      throw err;
    }
  }
  const allowNicShield = isIsolatedMode
    ? false
    : (typeof enableNicShieldMutations === 'boolean' ? enableNicShieldMutations : !skipHostOsMutations);
  fs.mkdirSync(dataDir, { recursive: true });
  const STATE_FILE = path.join(dataDir, 'state-v3.json');
  const SUB_CACHE_FILE = path.join(dataDir, 'sub-cache.json');
  const VERGE_POOL_FILE = path.join(dataDir, 'verge-pool-cache.json');
  const PURITY_CACHE_FILE = path.join(dataDir, 'purity-cache.json');
  const ORACLE_CACHE_FILE = path.join(dataDir, 'oracle-cache.json');

  const guardClient = createGuardClient({
    guardBin,
    extraArgs: guardExtraArgs,
    mixedPort,
    requireSetuidRoot
  });

  const riskTokenGuard = new ScopedRiskTokenGuard({ ttlMs: 30000 });
  const claudeCleaner = createClaudeCleaner({
    backupRootDir: path.join(dataDir, 'backups')
  });

  function loadInitialState() {
    const merged = structuredClone(DEFAULT_STATE);
    const saved = readJsonDisk(STATE_FILE, null);
    if (saved) {
      if (typeof saved.connected === 'boolean') merged.connected = saved.connected;
      if (typeof saved.videoOffload === 'boolean') merged.videoOffload = saved.videoOffload;
      if (typeof saved.killSwitch === 'boolean') merged.killSwitch = saved.killSwitch;
      if (typeof saved.includeGlobalOsLang === 'boolean') merged.includeGlobalOsLang = saved.includeGlobalOsLang;
      if (saved.routes) {
        const baseAi = (saved.routes.ai && saved.routes.ai !== 'custom') ? saved.routes.ai : (saved.routes.claude || 'us');
        for (const ch of AI_CHANNELS) merged.routes[ch] = saved.routes[ch] || baseAi;
        merged.routes.daily = (!saved.routes.daily || saved.routes.daily === 'hk')
          ? (merged.routes.claude || 'us')
          : saved.routes.daily;
      }
      if (Array.isArray(saved.customRules)) {
        merged.customRules = saved.customRules.filter((r) => r && r.pattern).slice(0, 120);
      }
      if (saved.slots) {
        for (const k of REGION_KEYS) {
          if (saved.slots[k]) merged.slots[k] = sanitizeSlot(merged.slots[k], saved.slots[k]);
        }
      }
    }
    syncAiSummaryRoute(merged);
    fs.writeFileSync(STATE_FILE, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(STATE_FILE, 0o600); } catch {}
    return merged;
  }

  let currentState = loadInitialState();
  let subCacheMem = readJsonDisk(SUB_CACHE_FILE, {});
  let purityCacheMem = readJsonDisk(PURITY_CACHE_FILE, {});
  let oracleReportsMem = readJsonDisk(ORACLE_CACHE_FILE, {});
  let mihomoPid = 0;
  let mihomoReady = false;
  let brokerStatus = 'HEALTHY';
  let activeDigestMem = '';
  let engineInitialized = false;
  let probeInFlight = false;
  let quotaRefreshInFlight = null;
  let latestTraffic = { up: 0, down: 0 };
  let prevTotals = { up: 0, down: 0, ts: 0 };
  let trafficTimer = null;
  let bgTimers = [];
  let commitMutex = Promise.resolve();

  let synthMetaMem = {
    primaryAiExit: `EXIT-${(currentState.routes.claude || 'us').toUpperCase()}`,
    killSwitch: currentState.killSwitch
  };

  let sysSnapshot = {
    nic: 'en0',
    tunActive: false,
    tunDevice: null,
    activeProxyPort: skipHostOsMutations ? mixedPort : null,
    conflictApp: null,
    conflictPort: null,
    systemTz: 'America/Los_Angeles',
    systemTzLabel: '美西时间',
    autoTzOff: true,
    globalPrimaryLang: 'en-US',
    chromePrimaryLang: 'en-US',
    appleLocale: 'en_US',
    webrtcProtected: true,
    geoBlocked: true,
    ipv6Off: true,
    cliEnv: { synced: true, proxy: `http://127.0.0.1:${mixedPort}`, tz: 'America/Los_Angeles', lang: 'en_US.UTF-8' },
    zshrcConflicts: [],
    clockSkewSec: 0.1
  };

  const sseClients = new Set();
  const liveProbe = Object.fromEntries(
    REGION_KEYS.map((k) => {
      const cachedSub = subCacheMem[k]?.proxy;
      const slot = currentState.slots[k];
      const seedIp = k === 'us2' ? '' : cachedSub?.server || (slot?.configured && slot?.host && /^\d+\.\d+/.test(slot.host) ? slot.host : '');
      return [k, {
        ip: seedIp,
        maskIp: seedIp ? maskIp(seedIp) : '待测',
        org: slot?.ispNote || '准备中...',
        latencyMs: null,
        ok: seedIp ? true : null
      }];
    })
  );

  const RULE_CATALOG = {
    claude: {
      title: 'I · Claude 主力风控舰队',
      apps: ['Claude.app', 'Claude Science.app', 'claude CLI (~/.local/bin/claude)'],
      domains: CLAUDE_DOMAINS,
      cidrs: CLAUDE_CIDRS
    },
    gemini: {
      title: 'II · Gemini 科研探索舰队',
      apps: ['Antigravity.app', 'Antigravity Tools.app', 'AIStudio2API.app (ZCode)', 'Gemini-Web2API.app', 'Camoufox Runtime'],
      domains: GEMINI_DOMAINS,
      cidrs: []
    },
    openai: {
      title: 'III · OpenAI & Codex 工程舰队',
      apps: ['ChatGPT.app', 'codex CLI'],
      domains: OPENAI_DOMAINS,
      cidrs: []
    },
    otherAi: {
      title: 'IV · 学术检索 & 4K 贸易风补给船',
      apps: ['Cursor.app', 'GEOSITE:category-ai-!cn', 'YouTube 4K (googlevideo.com / ytimg.com)'],
      domains: [...OTHER_AI_DOMAINS, 'googlevideo.com', 'ytimg.com'],
      cidrs: []
    },
    directCn: {
      title: 'V · 大陆校园与内海直航白名单',
      apps: ['TencentMeeting.app (置顶直连)', 'en0 物理网卡直出', 'GEOSITE:cn / GEOIP:CN'],
      domains: DIRECT_CN_DOMAINS,
      cidrs: ['127.0.0.0/8', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12']
    }
  };

  async function writeJsonAtomic0600(filePath, obj) {
    const payload = JSON.stringify(obj, null, 2);
    const tmpPath = path.join(
      dataDir,
      `.${path.basename(filePath)}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    try {
      await fsp.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
      await fsp.chmod(tmpPath, 0o600);
      await fsp.rename(tmpPath, filePath);
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }
  }

  async function persistState(stateObj = currentState) {
    syncAiSummaryRoute(stateObj);
    await writeJsonAtomic0600(STATE_FILE, stateObj);
  }

  function applySubCachePatchesToLive(patches) {
    if (!patches || patches.size === 0) return false;
    for (const [sid, val] of patches.entries()) {
      if (val === null) delete subCacheMem[sid];
      else subCacheMem[sid] = val;
    }
    return true;
  }

  function formatGuardRejection(prefix, code, stderr) {
    const raw = String(stderr || '').trim();
    if (/UNTRUSTED_EXIT_ENDPOINT/i.test(raw)) {
      return `${prefix} (code=${code}): 该新出口尚未登记到 root 安全白名单（UNTRUSTED_EXIT_ENDPOINT），需管理员登记 /Library/Application Support/Olympus/hermes/runtime/trusted-exits.json 后再切换`;
    }
    return `${prefix} (code=${code}): ${raw || 'rejected'}`;
  }

  function makeHttpError(message, statusCode, code, extra = {}) {
    const err = new Error(message);
    err.statusCode = statusCode;
    if (code) err.code = code;
    Object.assign(err, extra);
    return err;
  }

  // SSE broadcast with slow-client backpressure protection (evicts wedged sockets > 256 KiB)
  function broadcastSse(event, dataObj) {
    if (sseClients.size === 0) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(dataObj)}\n\n`;
    for (const res of sseClients) {
      try {
        if (res.destroyed || res.writableEnded || res.writableLength > 256 * 1024) {
          sseClients.delete(res);
          try { res.destroy(); } catch {}
          continue;
        }
        res.write(msg);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  let snapPromise = null;
  async function refreshSnapshot() {
    if (skipHostOsMutations) {
      sysSnapshot.activeProxyPort = currentState.connected ? mixedPort : null;
      return sysSnapshot;
    }
    if (snapPromise) return snapPromise;
    snapPromise = captureSystemSnapshot(sysSnapshot.clockSkewSec)
      .then((next) => { sysSnapshot = next; return next; })
      .finally(() => { snapPromise = null; });
    return snapPromise;
  }

  // Traffic byte-rate poller via privileged `ctl read-connections` (ZERO direct HTTP :17891/traffic!)
  function ensureTrafficStreamForUi() {
    if (sseClients.size === 0 || !mihomoReady) {
      if (trafficTimer) { clearInterval(trafficTimer); trafficTimer = null; }
      prevTotals = { up: 0, down: 0, ts: 0 };
      return;
    }
    if (trafficTimer) return;
    trafficTimer = setInterval(async () => {
      if (sseClients.size === 0 || !mihomoReady) {
        clearInterval(trafficTimer);
        trafficTimer = null;
        return;
      }
      const c = await guardClient.readConnections();
      if (!c.ok) return;
      const now = Date.now();
      if (prevTotals.ts > 0 && now > prevTotals.ts) {
        const dtSec = (now - prevTotals.ts) / 1000;
        const upRate = Math.max(0, Math.round((c.uploadTotal - prevTotals.up) / dtSec));
        const downRate = Math.max(0, Math.round((c.downloadTotal - prevTotals.down) / dtSec));
        latestTraffic = { up: upRate, down: downRate };
        broadcastSse('traffic', latestTraffic);
      }
      prevTotals = { up: c.uploadTotal, down: c.downloadTotal, ts: now };
    }, 1500);
    if (trafficTimer.unref) trafficTimer.unref();
  }

  async function resolveMacServiceIdMap() {
    if (typeof serviceIdResolver === 'function') {
      return (await serviceIdResolver()) || {};
    }
    try {
      const raw = await runQuiet('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '/Library/Preferences/SystemConfiguration/preferences.plist']);
      if (!raw) return {};
      const plist = JSON.parse(raw);
      const curSetKey = String(plist.CurrentSet || '').replace('/Sets/', '');
      const activeIds = Object.keys(plist.Sets?.[curSetKey]?.Network?.Service || plist.NetworkServices || {});
      const map = {};
      for (const id of activeIds) {
        const name = plist.NetworkServices?.[id]?.UserDefinedName;
        if (name && !map[name]) map[name] = id;
      }
      return map;
    } catch {
      return {};
    }
  }

  async function listManagedNetworkServices() {
    const out = await runQuiet(netsetupBin, ['-listallnetworkservices']);
    const names = out
      .split('\n')
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('An asterisk') && !s.startsWith('*') && !s.includes('Tailscale'));
    const idMap = await resolveMacServiceIdMap();
    return names.map((name) => ({
      id: idMap[name] || `DYNAMIC_NIC_${name.replace(/[^A-Za-z0-9_.-]/g, '_')}`,
      name
    }));
  }

  let nicMutex = Promise.resolve();
  function serializeNicOp(fn) {
    const next = nicMutex.then(fn, fn);
    nicMutex = next.catch(() => {});
    return next;
  }

  // Sonnet N2 Closure: ZERO direct `networksetup -set*` in JS!
  // All NIC shield enforcement and baseline restoration route exclusively through C `ctl enforce-nic-shield`
  // (enforcing B2 precheck against PAC/WPAD/Manual-IPv6/third-party-proxy) and C `ctl emergency-restore`
  // (restoring per-service baseline DNS & IPv6 with C read-back verification), serialized on `nicMutex`
  // so background drift checks can NEVER race against explicit user disconnect or factory reset!
  async function setMacSystemProxy(enable, { throwOnPrecheckRefusal = false } = {}) {
    return serializeNicOp(async () => {
      if (!allowNicShield) {
        sysSnapshot.activeProxyPort = enable ? mixedPort : null;
        return { ok: true, skipped: true, results: [], failed: [] };
      }
      const services = await listManagedNetworkServices();
      if (services.length === 0) {
        const emptyFail = {
          serviceId: '*',
          serviceName: '(none)',
          action: enable ? 'enforce-nic-shield' : 'emergency-restore',
          ok: false,
          code: -1,
          stderr: 'NO_MANAGED_NETWORK_SERVICES_DETECTED'
        };
        return { ok: false, skipped: false, results: [], failed: [emptyFail] };
      }
      const results = [];
      for (const svc of services) {
        if (enable) {
          const r = await guardClient.enforceNicShield(svc.id, svc.name);
          results.push({
            serviceId: svc.id,
            serviceName: svc.name,
            action: 'enforce-nic-shield',
            ok: Boolean(r.ok),
            code: r.code,
            stderr: r.stderr || ''
          });
          if (!r.ok) {
            if (r.code === 73 && throwOnPrecheckRefusal) {
              const err = new Error(`网卡「${svc.name}」存在外部代理/PAC/手动 IPv6，已被 B2 安全预检拒绝覆盖: ${r.stderr}`);
              err.statusCode = 409;
              throw err;
            }
            console.warn(`[HERMES v16.2] enforce-nic-shield skipped/failed on ${svc.name} (code=${r.code}): ${r.stderr}`);
          }
        } else {
          const r = await guardClient.emergencyRestore(svc.id, svc.name);
          results.push({
            serviceId: svc.id,
            serviceName: svc.name,
            action: 'emergency-restore',
            ok: Boolean(r.ok),
            code: r.code,
            stderr: r.stderr || ''
          });
          if (!r.ok) {
            console.warn(`[HERMES v16.2] emergency-restore failed on ${svc.name} (code=${r.code}): ${r.stderr}`);
          }
        }
      }
      const failed = results.filter((x) => !x.ok);
      if (!skipHostOsMutations) await refreshSnapshot();
      else sysSnapshot.activeProxyPort = enable ? mixedPort : null;
      return { ok: failed.length === 0, skipped: false, results, failed };
    });
  }

  // Immediate startup lock (including post-Olympus-update restart) + UI reopen lock + 15s drift self-heal across ALL active NICs.
  // Sonnet R1 Closure: ALWAYS query `guardClient.readStatus()` first! If `kernelAlive` is false (e.g. detached
  // supervisor hit 5x crash-loop give-up and restored NICs via N1), flip `mihomoReady = false` immediately and
  // DO NOT call `enforceNicShield` or restart the daemon (wait until kernel genuinely recovers or user clicks Connect).
  async function ensureSystemProxyAndDnsIfConnected() {
    return serializeNicOp(async () => {
      if (!allowNicShield || !currentState.connected) return { ok: false, skipped: true };
      const st = await guardClient.readStatus();
      if (!st.ok || !st.kernelAlive) {
        const wasReady = mihomoReady;
        mihomoReady = false;
        mihomoPid = 0;
        sysSnapshot.activeProxyPort = null;
        if (wasReady) broadcastSse('state', getPayload());
        return { ok: false, kernelAlive: false, enforced: false };
      }
      mihomoReady = true;
      mihomoPid = st.kernelPid || mihomoPid;
      if (st.status) brokerStatus = st.status;

      if (!skipHostOsMutations) {
        await refreshSnapshot();
        if (sysSnapshot.conflictApp) return { ok: false, conflictApp: sysSnapshot.conflictApp };
      }
      const services = await listManagedNetworkServices();
      let healedAny = false;
      for (const svc of services) {
        if (!currentState.connected) break;
        const dnsOut = await runQuiet(netsetupBin, ['-getdnsservers', svc.name]);
        const wpOut = await runQuiet(netsetupBin, ['-getwebproxy', svc.name]);
        const dnsOk = dnsOut.includes('198.18.0.2');
        const proxyOk = wpOut.includes('Enabled: Yes') && wpOut.includes('Server: 127.0.0.1') && wpOut.includes(`Port: ${mixedPort}`);
        if (!dnsOk || !proxyOk) {
          const r = await guardClient.enforceNicShield(svc.id, svc.name);
          if (r.ok) healedAny = true;
        }
      }
      if (healedAny && !skipHostOsMutations) await refreshSnapshot();
      return { ok: true, kernelAlive: true, enforced: healedAny };
    });
  }

  let lastSseShieldCheckAt = 0;
  function triggerThrottledNicShieldCheck() {
    const now = Date.now();
    if (now - lastSseShieldCheckAt < 3000) return;
    lastSseShieldCheckAt = now;
    ensureSystemProxyAndDnsIfConnected().catch(() => {});
  }

  function buildCandidateForState(stateObj, enableTun, subCacheObj = subCacheMem) {
    const vergePool = readJsonDisk(VERGE_POOL_FILE, { proxies: [], groups: {} });
    const subResolved = {};
    for (const k of REGION_KEYS) {
      const slot = stateObj.slots?.[k];
      if (!slot?.configured) continue;
      if ((slot.protocol === 'sub' || slot.subUrl) && subCacheObj[k]?.proxy) {
        subResolved[k] = subCacheObj[k].proxy;
      } else if (slot.host && slot.port) {
        if (slot.protocol === 'vless' && slot.uuid) {
          const px = {
            name: `🔒 独享-${REGION_SPECS[k].code}`,
            type: 'vless',
            server: String(slot.host).trim(),
            port: Number(slot.port),
            uuid: String(slot.uuid).trim(),
            udp: false,
            tls: true,
            'skip-cert-verify': false,
            network: 'tcp',
            'client-fingerprint': String(slot.fp || 'chrome')
          };
          if (slot.flow) px.flow = String(slot.flow);
          if (slot.sni) px.servername = String(slot.sni);
          if (slot.pbk) px['reality-opts'] = { 'public-key': String(slot.pbk), 'short-id': String(slot.sid || '') };
          subResolved[k] = px;
        } else {
          const px = {
            name: `🔒 独享-${REGION_SPECS[k].code}`,
            type: (slot.protocol === 'http' || slot.protocol === 'https') ? 'http' : 'socks5',
            server: String(slot.host).trim(),
            port: Number(slot.port),
            udp: false
          };
          if (slot.username) { px.username = String(slot.username); px.password = String(slot.password || ''); }
          subResolved[k] = px;
        }
      }
    }

    const cand = synthesizeCandidateV16_2({
      state: stateObj,
      vergePool,
      subResolved,
      nic: sysSnapshot.nic || 'en0',
      enableTun,
      ...(existingAppCheck ? { existingAppCheck } : {})
    });

    if (typeof portMapper === 'function') {
      return portMapper(cand);
    }
    return cand;
  }

  async function needsUs2Listener(stateObj = currentState) {
    if (!stateObj.slots.us2?.configured || skipHostOsMutations) return false;
    const live = await guardClient.readProxies();
    return live.ok && Boolean(live.proxies['EXIT-US']) && !live.proxies['EXIT-US2'];
  }

  async function serializeBrokerOp(fn) {
    const run = commitMutex.then(fn, fn);
    commitMutex = run.catch(() => {});
    return run;
  }

  function refreshSynthMeta(stateObj = currentState) {
    synthMetaMem = {
      primaryAiExit: `EXIT-${(stateObj.routes?.claude || 'us').toUpperCase()}`,
      killSwitch: Boolean(stateObj.killSwitch)
    };
  }

  // Non-locking privileged kernel commit helper (MUST be called inside serializeBrokerOp).
  // Never mutates shared currentState or disk; caller persists & publishes only after this succeeds.
  async function commitCandidateToKernelUnlocked({
    candidateState,
    subCacheObj = subCacheMem,
    mode = 'rules-only',
    allowAttachWithoutCommit = false,
    throwOnGuardNotReady = true,
    cleanupColdStartOnFail = false
  }) {
    if (!guardClient.isGuardReady()) {
      mihomoReady = false;
      if (throwOnGuardNotReady) {
        throw makeHttpError('特权 Guard 未就绪 (GUARD_NOT_READY)，已中止变更且保留原状态', 503, 'GUARD_NOT_READY');
      }
      return { ok: false, reason: 'GUARD_NOT_READY' };
    }

    let st = await guardClient.readStatus();
    if (!st || !st.ok) {
      if (throwOnGuardNotReady) {
        throw makeHttpError(`读取特权内核状态失败: ${st?.stderr || 'read-status failed'}`, 503, 'GUARD_STATUS_FAILED');
      }
      return { ok: false, reason: 'GUARD_STATUS_FAILED', stderr: st?.stderr || '' };
    }
    brokerStatus = st.status || brokerStatus;
    activeDigestMem = st.activeSanitizedDigest || '';

    if (!candidateState.connected) {
      if (st.kernelAlive) {
        const stopped = await guardClient.stopDaemon();
        if (!stopped?.ok) {
          throw makeHttpError(`停止特权内核失败: ${stopped?.stderr || 'stop-daemon failed'}`, 500, 'GUARD_STOP_FAILED');
        }
      }
      mihomoReady = false;
      mihomoPid = 0;
      return { ok: true, stopped: true };
    }

    // Fast non-disruptive re-attach on OlympusBus startup/restart if detached mihomo-core is already healthy!
    if (allowAttachWithoutCommit && st.kernelAlive && st.status === 'HEALTHY' &&
        !(await needsUs2Listener(candidateState))) {
      mihomoReady = true;
      mihomoPid = st.kernelPid;
      return { ok: true, reattached: true, kernelPid: st.kernelPid, activeDigest: st.activeSanitizedDigest };
    }

    const wantTun = !skipHostOsMutations;
    let cand;
    try {
      cand = buildCandidateForState(candidateState, wantTun, subCacheObj);
    } catch (synthErr) {
      if (synthErr && !synthErr.statusCode) synthErr.statusCode = 400;
      throw synthErr;
    }
    const targetDigest = cand.cSanitizedSha256 || cand.sanitizedSha256;

    // Exact digest match while kernel alive & healthy -> zero reload!
    if (st.kernelAlive && st.status === 'HEALTHY' && st.activeSanitizedDigest === targetDigest) {
      mihomoReady = true;
      mihomoPid = st.kernelPid;
      return { ok: true, unchanged: true, kernelPid: mihomoPid, activeDigest: targetDigest };
    }

    // Always run Guard preflight BEFORE starting/committing so invalid or untrusted exits never touch live state.
    const pre = await guardClient.preflight(cand.canonicalPublicJson, targetDigest);
    if (!pre || !pre.ok) {
      throw makeHttpError(
        formatGuardRejection('特权配置预检未通过', pre?.code ?? -1, pre?.stderr),
        400,
        'GUARD_PREFLIGHT_REJECTED',
        { guardCode: pre?.code ?? -1 }
      );
    }

    let startedHere = false;
    if (!st.kernelAlive) {
      const started = await guardClient.startDaemonDetached();
      if (!started || !started.ok) {
        mihomoReady = false;
        throw makeHttpError(`启动特权内核失败: ${started?.stderr || 'start-daemon failed'}`, 500, 'GUARD_START_FAILED');
      }
      startedHere = true;
      st = started.status || await guardClient.readStatus();
      if (!st || !st.ok || !st.kernelAlive) {
        mihomoReady = false;
        if (cleanupColdStartOnFail) await guardClient.stopDaemon().catch(() => {});
        throw makeHttpError('特权内核启动后状态核验失败', 500, 'GUARD_START_VERIFY_FAILED');
      }
      mihomoReady = true;
      mihomoPid = st.kernelPid || 0;
      activeDigestMem = st.activeSanitizedDigest || '';
      brokerStatus = st.status || brokerStatus;
      // Cold-start short-circuit: if on-disk active.yaml already matches targetDigest and is HEALTHY, skip redundant commit!
      if (st.status === 'HEALTHY' && st.activeSanitizedDigest === targetDigest) {
        return { ok: true, unchanged: true, startedHere, kernelPid: mihomoPid, activeDigest: targetDigest };
      }
    } else {
      mihomoReady = true;
      mihomoPid = st.kernelPid;
    }

    const cleanupColdStartIfNeeded = async () => {
      if (startedHere && cleanupColdStartOnFail) {
        await guardClient.stopDaemon().catch(() => {});
        mihomoReady = false;
        mihomoPid = 0;
      }
    };

    const commitRes = await guardClient.commit({
      canonicalPublicJson: cand.canonicalPublicJson,
      baseDigest: st.activeSanitizedDigest || '',
      expectSha256: targetDigest,
      synthEpoch: cand.synthEpoch || 1602,
      mode
    });

    if (!commitRes || !commitRes.ok) {
      const postSt = await guardClient.readStatus();
      const observedDigest = postSt?.ok ? (postSt.activeSanitizedDigest || '') : '';
      const isIndeterminate = Boolean(
        commitRes?.locked ||
        commitRes?.code === -1 ||
        /timed?\s*out|timeout|indeterminate/i.test(String(commitRes?.stderr || ''))
      );

      // Only treat timed-out/dropped commit as applied if Guard readback confirms BOTH HEALTHY status AND exact targetDigest!
      if (isIndeterminate && postSt?.ok && postSt.status === 'HEALTHY' && observedDigest && observedDigest === targetDigest) {
        brokerStatus = postSt.status;
        activeDigestMem = observedDigest;
        mihomoReady = Boolean(postSt.kernelAlive);
        mihomoPid = postSt.kernelPid || mihomoPid;
        return { ok: true, verifiedAfterTimeout: true, activeDigest: observedDigest };
      }

      if (postSt?.ok && postSt.status) {
        brokerStatus = postSt.status;
        if (observedDigest) activeDigestMem = observedDigest;
      } else if (isIndeterminate) {
        brokerStatus = 'INDETERMINATE_LOCKED';
      }

      await cleanupColdStartIfNeeded();

      if (isIndeterminate) {
        throw makeHttpError(
          `特权配置提交结果不确定 (code=${commitRes?.code ?? -1})，已回读内核现状 (status=${postSt?.status || 'unknown'}, digest=${observedDigest || 'unknown'})，未自动重试且未覆盖本地状态`,
          504,
          'GUARD_COMMIT_INDETERMINATE',
          { observedStatus: postSt }
        );
      }

      throw makeHttpError(
        formatGuardRejection('特权配置热更新未生效', commitRes?.code ?? -1, commitRes?.stderr),
        400,
        'GUARD_COMMIT_REJECTED',
        { guardCode: commitRes?.code ?? -1 }
      );
    }

    // Read back actual active kernel status to verify digest before persisting/publishing.
    const verifySt = await guardClient.readStatus();
    if (verifySt?.ok && verifySt.activeSanitizedDigest && verifySt.activeSanitizedDigest !== targetDigest) {
      brokerStatus = verifySt.status || brokerStatus;
      activeDigestMem = verifySt.activeSanitizedDigest;
      await cleanupColdStartIfNeeded();
      throw makeHttpError(
        '特权内核回读摘要与目标配置不一致，已拒绝更新本地状态',
        500,
        'GUARD_READBACK_MISMATCH',
        { observedStatus: verifySt }
      );
    }

    brokerStatus = (verifySt?.ok && verifySt.status) ? verifySt.status : 'HEALTHY';
    activeDigestMem = (verifySt?.ok && verifySt.activeSanitizedDigest)
      || commitRes.json?.activeSanitizedDigest
      || targetDigest;
    mihomoReady = verifySt?.ok ? Boolean(verifySt.kernelAlive ?? true) : true;
    mihomoPid = (verifySt?.ok && verifySt.kernelPid) ? verifySt.kernelPid : mihomoPid;

    return { ok: true, txId: commitRes.json?.txId, activeDigest: activeDigestMem };
  }

  async function persistAfterKernelCommit({
    candidateState,
    subCachePatches = null,
    contextMsg = '特权内核已应用最新配置，但状态文件持久化失败',
    inspectReg = null,
    closeConnsAfter = false,
    ensureNicAfter = false
  }) {
    try {
      await persistState(candidateState);
    } catch (persistErr) {
      currentState = candidateState;
      const subUpdated = applySubCachePatchesToLive(subCachePatches);
      refreshSynthMeta(currentState);
      if (subUpdated) writeJsonAtomic0600(SUB_CACHE_FILE, subCacheMem).catch(() => {});
      if (closeConnsAfter) await guardClient.closeConnections().catch(() => {});
      if (ensureNicAfter) await ensureSystemProxyAndDnsIfConnected().catch(() => {});
      broadcastSse('state', getPayload(inspectReg));
      throw makeHttpError(
        `${contextMsg}: ${persistErr?.message || persistErr}`,
        500,
        'STATE_PERSIST_FAILED',
        { kernelApplied: true, cause: persistErr }
      );
    }
    currentState = candidateState;
    const subUpdated = applySubCachePatchesToLive(subCachePatches);
    refreshSynthMeta(currentState);
    if (subUpdated) writeJsonAtomic0600(SUB_CACHE_FILE, subCacheMem).catch(() => {});
  }

  // Core v16.2 lifecycle: re-attaches without disruption if already alive, or commits through C guard!
  async function syncOrReloadPrivilegedKernel({ mode = 'rules-only', allowAttachWithoutCommit = false } = {}) {
    return serializeBrokerOp(async () => {
      const res = await commitCandidateToKernelUnlocked({
        candidateState: currentState,
        subCacheObj: subCacheMem,
        mode,
        allowAttachWithoutCommit,
        throwOnGuardNotReady: false
      });
      if (res.ok && currentState.connected) {
        refreshSynthMeta(currentState);
        await ensureSystemProxyAndDnsIfConnected();
      }
      return res;
    });
  }

  async function curlTimedViaPort(port, targetUrl, extraArgs = [], timeoutMs = 6500) {
    const t0 = Date.now();
    const us2 = port === probePorts.us2;
    const args = [...(us2 ? ['-q', '--noproxy', ''] : []), '-s', '-L', '--max-time', '5.2', '-x', `${us2 ? 'socks5h' : 'http'}://127.0.0.1:${port}`, '-A', 'Mozilla/5.0', ...extraArgs, targetUrl];
    const { stdout } = await execFileAsync('/usr/bin/curl', args, { timeout: timeoutMs });
    return { stdout, elapsedMs: Date.now() - t0 };
  }

  async function curlViaPort(port, targetUrl, extraArgs = [], timeoutMs = 6500) {
    const { stdout } = await curlTimedViaPort(port, targetUrl, extraArgs, timeoutMs);
    return stdout;
  }

  async function probeSingleRegion(key) {
    const code = key.toUpperCase();
    const port = probePorts[key];
    const dres = await guardClient.probeDelay(`EXIT-${code}`);
    const latencyMs = dres.ok ? dres.delay : null;

    if (skipHostOsMutations) {
      liveProbe[key] = {
        ip: liveProbe[key]?.ip || '198.51.100.10',
        maskIp: liveProbe[key]?.maskIp || '198.51.*.*',
        org: currentState.slots[key]?.ispNote || '隔离演练在线',
        latencyMs,
        ok: dres.ok
      };
      return;
    }

    try {
      const t0 = Date.now();
      const info = JSON.parse(await curlViaPort(port, 'https://ipinfo.io/json'));
      if (info?.ip) {
        const cleanOrg = String(info.org || '').trim().split(/\s+/).slice(0, 3).join(' ').replace(/,$/, '');
        liveProbe[key] = {
          ip: info.ip,
          maskIp: maskIp(info.ip),
          org: cleanOrg || info.country || '在线',
          latencyMs: latencyMs || (Date.now() - t0),
          ok: true
        };
        return;
      }
    } catch {}

    if (latencyMs !== null) {
      liveProbe[key].latencyMs = latencyMs;
      liveProbe[key].ok = true;
      return;
    }
    liveProbe[key] = { ip: liveProbe[key]?.ip || '', maskIp: liveProbe[key]?.maskIp || '超时', org: '节点待唤醒', latencyMs: null, ok: false };
  }

  async function probeAllRegions(keys = REGION_KEYS) {
    if (!mihomoReady || probeInFlight) return;
    probeInFlight = true;
    broadcastSse('state', getPayload());
    try {
      await Promise.all(
        ['🇺🇲 美国中转', '🇯🇵 日本中转', '🇭🇰 香港中转'].map((g) => guardClient.probeDelay(g))
      );
      await Promise.all(keys.map((k) => probeSingleRegion(k)));
    } finally {
      probeInFlight = false;
      broadcastSse('state', getPayload());
    }
  }

  async function probeSlotPurity(key) {
    const port = probePorts[key];
    if (!port || skipHostOsMutations) return null;
    try {
      const ipp = JSON.parse(await curlViaPort(port, 'https://my.ippure.com/v1/info'));
      const ip = ipp?.ip || liveProbe[key]?.ip;
      if (!ip) return null;
      let coffee = null;
      try {
        coffee = JSON.parse(await curlViaPort(port, `https://ip.net.coffee/api/iprisk/${encodeURIComponent(ip)}`, ['-H', 'Referer: https://ip.net.coffee/claude/']));
      } catch {}
      const cc = String(coffee?.countryCode || ipp?.countryCode || '').toUpperCase();
      const restricted = CLAUDE_RESTRICTED_CC.has(cc);
      const claudeTrust = restricted ? 0 : (typeof coffee?.trust_score === 'number' ? coffee.trust_score : null);
      const fraudScore = typeof ipp?.fraudScore === 'number' ? ipp.fraudScore : null;
      const isResidential = Boolean(ipp?.isResidential ?? coffee?.isResidential);
      const isNative = ipp?.isBroadcast === false;
      const isDatacenter = Boolean(coffee?.is_datacenter || (!isResidential && coffee?.company_type === 'hosting'));
      const record = {
        ip,
        maskIp: maskIp(ip),
        countryCode: cc,
        claudeTrust,
        fraudScore,
        isResidential,
        isNative,
        restricted,
        typeLabel: isResidential ? (isNative ? '原生纯净住宅' : '广播住宅家宽') : (isDatacenter ? '机房托管 IP' : '商业宽带网络'),
        shortTag: [
          isResidential ? (isNative ? '原生家宽' : '家宽') : '机房',
          restricted ? `禁区${cc}` : (claudeTrust != null ? `信${claudeTrust}` : ''),
          fraudScore != null ? `险${fraudScore}%` : ''
        ].filter(Boolean).join('·'),
        ispOrg: String(ipp?.asOrganization || coffee?.isp || currentState.slots[key]?.ispNote || '').trim(),
        level: (!restricted && isResidential && (claudeTrust == null || claudeTrust >= 80) && (fraudScore == null || fraudScore <= 20))
          ? 'pure'
          : (restricted || (claudeTrust != null && claudeTrust < 50) || (fraudScore != null && fraudScore >= 45) ? 'risk' : 'mid'),
        checkedAt: Date.now()
      };
      purityCacheMem[ip] = record;
      fsp.writeFile(PURITY_CACHE_FILE, JSON.stringify(purityCacheMem, null, 2), 'utf8').catch(() => {});
      return record;
    } catch {
      const cachedIp = liveProbe[key]?.ip;
      return (cachedIp && purityCacheMem[cachedIp]) ? purityCacheMem[cachedIp] : null;
    }
  }

  async function refreshVaultQuotas({ slotIds = null, force = false } = {}) {
    if (quotaRefreshInFlight && !force) return quotaRefreshInFlight;
    const job = (async () => {
      try {
        const updated = await refreshSubQuotas({ state: currentState, subCache: subCacheMem, dataDir, slotIds, force });
        if (updated) broadcastSse('state', getPayload());
        return updated;
      } catch {
        return false;
      } finally {
        if (quotaRefreshInFlight === job) quotaRefreshInFlight = null;
      }
    })();
    quotaRefreshInFlight = job;
    return job;
  }

  // Strictly side-effect-free GET state projection with credential allowlist redaction (projectSafeSlotView)
  function getPayload(inspectRegion = null) {
    const sysActive = skipHostOsMutations ? Boolean(currentState.connected && mihomoReady) : (sysSnapshot.activeProxyPort === mixedPort);
    const slotsView = {};
    for (const k of REGION_KEYS) {
      const s = currentState.slots[k];
      const p = liveProbe[k];
      const spec = REGION_SPECS[k];
      const isSub = s.configured && (s.protocol === 'sub' || Boolean(s.subUrl));
      const resolvedIp = p.ip || (k === 'us2' ? '' : subCacheMem[k]?.proxy?.server || s.host || '');
      const purityObj = (p.ip && purityCacheMem[p.ip]) || (resolvedIp && purityCacheMem[resolvedIp]) || null;

      const safePurity = purityObj ? {
        maskIp: purityObj.maskIp || '',
        countryCode: purityObj.countryCode || '',
        claudeTrust: purityObj.claudeTrust ?? null,
        fraudScore: purityObj.fraudScore ?? null,
        isResidential: Boolean(purityObj.isResidential),
        isNative: Boolean(purityObj.isNative),
        restricted: Boolean(purityObj.restricted),
        typeLabel: purityObj.typeLabel || '',
        shortTag: purityObj.shortTag || '',
        ispOrg: purityObj.ispOrg || '',
        level: purityObj.level || 'mid',
        checkedAt: purityObj.checkedAt || 0
      } : null;

      slotsView[k] = projectSafeSlotView(s, {
        airport: spec.airport,
        tz: spec.tz,
        tzLabel: spec.tzLabel,
        probePort: probePorts[k],
        sourceBadge: k === 'us2' ? (safePurity?.shortTag || '待验真') : s.configured ? (isSub ? '原生静态家宽' : '独享静态住宅') : '高速中转池',
        probeOk: p.ok,
        latencyMs: p.latencyMs,
        displayIp: (p.ip ? maskIp(p.ip) : '') || (resolvedIp && /^\d+\./.test(resolvedIp) ? maskIp(resolvedIp) : p.maskIp || '...'),
        displayIsp: (s.configured && s.ispNote) ? s.ispNote : (safePurity?.ispOrg || p.org),
        subQuota: (isSub && subCacheMem[k]?.quota) ? subCacheMem[k].quota : null,
        hasBuiltinPreset: Boolean(BUILTIN_SUB_PRESETS[k]),
        transitHop: k === 'us2' ? 'US2 · 云悠入口' : k === 'us' ? 'US · 美国 IEPL 中转第一跳' : (k === 'jp' ? 'JP · 日本 IEPL 中转第一跳' : 'HK · 香港 IEPL 中转第一跳'),
        purity: safePurity
      });
    }

    const mainReg = currentState.routes?.claude || 'us';
    const tenDimByRegion = Object.fromEntries(
      REGION_KEYS.map((k) => [k, buildTenDimReadiness(currentState, sysSnapshot, synthMetaMem, k, liveProbe)])
    );

    return {
      ok: true,
      deity: 'hermes',
      state: { ...currentState, connected: sysActive, slots: slotsView },
      engine: {
        ready: mihomoReady,
        mihomoPid,
        brokerStatus,
        activeYamlPath,
        activeSanitizedDigest: activeDigestMem,
        mixedPort,
        sysProxyActive: sysActive,
        tunActive: Boolean(sysSnapshot.tunActive),
        tunDevice: sysSnapshot.tunDevice || null,
        conflictPort: sysSnapshot.conflictPort,
        systemTz: sysSnapshot.systemTz,
        systemTzLabel: sysSnapshot.systemTzLabel,
        tenDimMain: tenDimByRegion[mainReg],
        tenDimByRegion,
        oracleReports: oracleReportsMem
      },
      ruleCatalog: RULE_CATALOG,
      traffic: latestTraffic
    };
  }

  function getHermesHeartbeatBrief() {
    const mainReg = currentState.routes?.claude || 'us';
    const ten = buildTenDimReadiness(currentState, sysSnapshot, synthMetaMem, mainReg, liveProbe);
    return {
      running: mihomoReady,
      mihomoPid: mihomoReady ? mihomoPid : 0,
      brokerStatus,
      mixedPort,
      sysProxyActive: skipHostOsMutations ? Boolean(currentState.connected && mihomoReady) : (sysSnapshot.activeProxyPort === mixedPort),
      conflictApp: sysSnapshot.conflictApp || null,
      conflictPort: sysSnapshot.conflictPort || null,
      mainRegion: mainReg,
      isDisguisedTz: ten.isDisguisedTz,
      tenDimPass: ten.passCount,
      tenDimTotal: ten.totalCount
    };
  }

  function handleHermesSse(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    res.write(`event: state\ndata: ${JSON.stringify(getPayload())}\n\n`);
    triggerThrottledNicShieldCheck();
    if (!skipHostOsMutations && mihomoReady) {
      refreshVaultQuotas({ force: false }).catch(() => {});
    }
    res.write(`event: traffic\ndata: ${JSON.stringify(latestTraffic)}\n\n`);
    sseClients.add(res);
    ensureTrafficStreamForUi();
    req.on('close', () => {
      sseClients.delete(res);
      ensureTrafficStreamForUi();
    });
  }

  async function getActiveConnectionsSummary() {
    const r = await guardClient.readConnections();
    if (!r.ok) return { ok: false, count: 0, portCounts: { us: 0, us2: 0, tw: 0, jp: 0, hk: 0, direct: 0 }, connections: [] };
    const list = r.connections;
    const portCounts = { us: 0, us2: 0, tw: 0, jp: 0, hk: 0, direct: 0 };
    for (const c of list) {
      const chainStr = (c.chains || []).join(' ');
      if (chainStr.includes('EXIT-US2')) portCounts.us2++;
      else if (chainStr.includes('EXIT-US')) portCounts.us++;
      else if (chainStr.includes('EXIT-TW')) portCounts.tw++;
      else if (chainStr.includes('EXIT-JP')) portCounts.jp++;
      else if (chainStr.includes('EXIT-HK') || chainStr.includes('视频池')) portCounts.hk++;
      else if (chainStr.includes('DIRECT')) portCounts.direct++;
    }
    const mapped = list.slice(-24).reverse().map((c) => ({
      process: c.metadata?.process || path.basename(c.metadata?.processPath || '') || 'System',
      host: c.metadata?.host || c.metadata?.destinationIP || '',
      chains: Array.isArray(c.chains) ? c.chains : []
    }));
    return { ok: true, count: list.length, portCounts, connections: mapped };
  }

  async function getLiveRiskCheck(query = {}) {
    await refreshSnapshot().catch(() => {});
    const found = new Set();
    try {
      const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'comm'], { timeout: 1500 });
      for (const rawLine of stdout.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.includes('/Claude.app/Contents/MacOS/Claude')) found.add('Claude.app');
        else if (/(^|\/)claude$/.test(line)) found.add('claude CLI');
        else if (line.includes('/ChatGPT.app/Contents/MacOS/ChatGPT')) found.add('ChatGPT.app');
        else if (/(^|\/)codex$/.test(line)) found.add('codex CLI');
        else if (line.includes('/Antigravity.app/Contents/MacOS/')) found.add('Antigravity');
        else if (line.includes('/Cursor.app/Contents/MacOS/Cursor')) found.add('Cursor');
      }
    } catch {}

    let activeConnCount = 0;
    let connQueryOk = false;
    const vpnExtHints = new Set();
    if (mihomoReady) {
      const cres = await guardClient.readConnections();
      if (cres.ok) {
        connQueryOk = true;
        activeConnCount = cres.connections.length;
        for (const c of cres.connections) {
          const h = String(c?.metadata?.host || '').toLowerCase();
          if (h.includes('surfshark')) vpnExtHints.add('Surfshark 浏览器扩展');
          else if (h.includes('nordvpn')) vpnExtHints.add('NordVPN 浏览器扩展');
          else if (h.includes('expressvpn')) vpnExtHints.add('ExpressVPN 浏览器扩展');
        }
      }
    }

    const token = riskTokenGuard.issue({
      action: query.action || 'general',
      target: query.target || (currentState.routes?.claude || 'us')
    });

    return {
      ok: true,
      scanId: token.scanId,
      expiresAtMs: token.expiresAtMs,
      runningApps: Array.from(found),
      vpnExtensions: Array.from(vpnExtHints),
      vpnExtensionObsStatus: connQueryOk ? 'observed_active_domains' : 'unknown',
      activeConnCount,
      systemTz: sysSnapshot.systemTz,
      systemTzLabel: sysSnapshot.systemTzLabel,
      activeProxyPort: sysSnapshot.activeProxyPort,
      conflictPort: sysSnapshot.conflictPort
    };
  }

  async function runOracleSixWayVerify(targetRegionKey = null) {
    const mainReg = currentState.routes?.claude || 'us';
    const reg = (targetRegionKey && REGION_KEYS.includes(targetRegionKey)) ? targetRegionKey : mainReg;
    const isMainProbe = (reg === mainReg);
    const probePort = isMainProbe ? mixedPort : probePorts[reg];
    const expectedCode = reg === 'us2' ? 'US' : REGION_SPECS[reg].code;

    const [claudeRes, turnstileRes, cfEdgeOut, dnsOut, ipv6LeakOut, cnRes, purityRec] = await Promise.all([
      curlTimedViaPort(probePort, 'https://claude.ai/cdn-cgi/trace').catch(() => ({ stdout: '', elapsedMs: null })),
      curlTimedViaPort(probePort, 'https://challenges.cloudflare.com/cdn-cgi/trace').catch(() => ({ stdout: '', elapsedMs: null })),
      curlViaPort(probePort, 'https://1.1.1.1/cdn-cgi/trace').catch(() => ''),
      curlViaPort(probePort, 'http://edns.ip-api.com/json').catch(() => ''),
      runQuiet('/usr/bin/curl', ['--noproxy', '*', '-s', '-6', '--max-time', '1.8', 'https://ipv6.icanhazip.com'], 2400),
      curlTimedViaPort(mixedPort, 'https://myip.ipip.net').catch(() => ({ stdout: '', elapsedMs: null })),
      probeSlotPurity(reg)
    ]);

    const parseKv = (t = '') => Object.fromEntries(t.trim().split('\n').map((l) => l.split('=', 2)).filter((kv) => kv.length === 2));
    const claudeKv = parseKv(claudeRes.stdout);
    const turnKv = parseKv(turnstileRes.stdout);
    const cfEdgeKv = parseKv(cfEdgeOut);
    const claudeIp = claudeKv.ip || '';
    const claudeLoc = (claudeKv.loc || '').toUpperCase();
    const sameOriginOk = Boolean(claudeIp && turnKv.ip === claudeIp && cfEdgeKv.ip === claudeIp);

    let dnsInfo = null;
    try { dnsInfo = JSON.parse(dnsOut)?.dns || null; } catch {}
    const dnsGeo = String(dnsInfo?.geo || '').trim();
    const hasDnsGeo = Boolean(dnsGeo);
    const dnsLeaked = hasDnsGeo
      ? (reg === 'hk' ? (/China/i.test(dnsGeo) && !/Hong Kong/i.test(dnsGeo)) : /China|Hong Kong/i.test(dnsGeo))
      : false;
    const ipv6Trim = (ipv6LeakOut || '').trim();
    const hasNativeIpv6Leak = /^[0-9a-fA-F:]{6,}$/.test(ipv6Trim) && ipv6Trim.includes(':');
    const cnIpMatch = (cnRes.stdout || '').match(/(\d+\.\d+\.\d+\.\d+)/);
    const claudeOk = Boolean(claudeIp) && !CLAUDE_RESTRICTED_CC.has(claudeLoc);
    const splitIsolationOk = Boolean(
      claudeIp &&
      sameOriginOk &&
      hasDnsGeo &&
      !dnsLeaked &&
      !hasNativeIpv6Leak &&
      (!cnIpMatch || cnIpMatch[1] !== claudeIp)
    );

    if (reg === 'us2' && claudeIp) {
      liveProbe.us2 = {
        ip: claudeIp,
        maskIp: maskIp(claudeIp),
        org: purityRec?.ispOrg || liveProbe.us2?.org || claudeLoc || 'US Residential',
        latencyMs: claudeRes.elapsedMs,
        ok: true
      };
    }
    const report = {
      region: reg,
      probePort,
      isMainProbe,
      checkedAt: new Date().toISOString(),
      displayIp: claudeIp ? maskIp(claudeIp) : '--',
      locCode: claudeIp ? (claudeLoc || expectedCode) : '--',
      colo: claudeIp ? (claudeKv.colo || REGION_SPECS[reg].airport) : '--',
      credit: claudeIp ? (purityRec || purityCacheMem[claudeIp] || null) : null,
      handshakes: [
        { id: 'claudeTls', title: '1. Claude 主站 TLS 真实握手', ok: claudeOk, badge: claudeOk ? '通过' : (claudeIp ? '受限地区' : '超时'), detail: claudeIp ? maskIp(claudeIp) : '本轮未取得出口 IP' },
        { id: 'stripeTurnstile', title: '2. Cloudflare / Turnstile 同源唯一 IP 核验', ok: sameOriginOk, badge: sameOriginOk ? '全域同源 · 通过' : '待复核', detail: cfEdgeKv.ip ? maskIp(cfEdgeKv.ip) : '待核验' },
        { id: 'ednsGeo', title: '3. 递归 DNS 出口归属地校验', ok: Boolean(claudeIp) && hasDnsGeo && !dnsLeaked, badge: !hasDnsGeo ? '待核验' : (!dnsLeaked ? '同国 · 通过' : 'DNS 泄漏告警'), detail: dnsGeo || '无有效返回' },
        { id: 'ipv6Quic', title: '4. IPv6 与 QUIC 旁路阻断测试', ok: !hasNativeIpv6Leak, badge: !hasNativeIpv6Leak ? '零旁路 · 已阻断' : '发现旁路', detail: 'UDP 443 / ::/0 REJECT' },
        { id: 'splitIsolation', title: '5. 多路分流物理隔离核验', ok: splitIsolationOk, badge: splitIsolationOk ? '物理隔离 · 通过' : (claudeIp ? '待核验' : '未通过'), detail: reg.toUpperCase() },
        { id: 'cnDirect', title: '6. 大陆物理网卡直连测试', ok: Boolean(cnIpMatch), badge: cnIpMatch ? '直连通过' : '超时', detail: cnIpMatch ? maskIp(cnIpMatch[1]) : '' }
      ]
    };
    oracleReportsMem[reg] = report;
    fsp.writeFile(ORACLE_CACHE_FILE, JSON.stringify(oracleReportsMem, null, 2), 'utf8').catch(() => {});
    broadcastSse('state', getPayload(reg));
    return report;
  }

  async function handleTeleportAction(body = {}) {
    await refreshSnapshot();
    if (body.action === 'restore_cn' || body.action === 'restore_home') {
      const r = await executeRestoreHome({ currentSnap: sysSnapshot });
      sysSnapshot = r.snapshot;
      const p = getPayload();
      broadcastSse('state', p);
      return { ok: true, mode: 'restored_home', payload: p };
    }
    const targetReg = ['us', 'us2', 'tw', 'jp'].includes(body.region) ? body.region : (currentState.routes?.claude || 'us');
    const desiredGlobalOsLang = typeof body.includeGlobalOsLang === 'boolean'
      ? body.includeGlobalOsLang
      : currentState.includeGlobalOsLang;
    let shouldCutAfterCommit = false;

    const r = await executeAtomicTeleport({
      regionKey: targetReg,
      includeGlobalOsLang: desiredGlobalOsLang,
      currentSnap: sysSnapshot,
      onSwitchAndReloadRoutes: async (reg) => {
        await serializeBrokerOp(async () => {
          const candidateState = structuredClone(currentState);
          candidateState.includeGlobalOsLang = desiredGlobalOsLang;
          for (const k of AI_CHANNELS) candidateState.routes[k] = reg;
          candidateState.routes.daily = reg;
          candidateState.killSwitch = true;
          syncAiSummaryRoute(candidateState);

          if (candidateState.connected) {
            await commitCandidateToKernelUnlocked({
              candidateState,
              subCacheObj: subCacheMem,
              mode: 'full-reload',
              allowAttachWithoutCommit: false,
              throwOnGuardNotReady: true
            });
            await persistAfterKernelCommit({
              candidateState,
              contextMsg: `特权内核已切换至 ${reg.toUpperCase()}，但状态文件持久化失败`,
              inspectReg: reg,
              closeConnsAfter: true,
              ensureNicAfter: true
            });
            await ensureSystemProxyAndDnsIfConnected();
            shouldCutAfterCommit = true;
          } else {
            await persistState(candidateState);
            currentState = candidateState;
            refreshSynthMeta(currentState);
          }
        });
      },
      onSilentCutConnections: async () => {
        if (shouldCutAfterCommit) {
          await guardClient.closeConnections().catch(() => {});
        }
      }
    });
    sysSnapshot = r.snapshot;
    const p = getPayload(targetReg);
    broadcastSse('state', p);
    return { ok: true, mode: 'teleported', region: targetReg, payload: p };
  }

  function handleOpenCapsule(body = {}) {
    const reg = body.region || currentState.routes?.claude || 'us';
    const targetUrl = body.url || 'https://claude.ai/';
    return launchCleanChromeCapsule({ regionKey: reg, dataDir, targetUrl });
  }

  function handleOpenExtCheck(body = {}) {
    const targetUrl = EXT_CHECK_URLS[body.target] || body.url;
    if (!targetUrl) throw new Error('未知外部核验站');
    if (body.inCapsule) {
      return launchCleanChromeCapsule({ regionKey: body.region || currentState.routes?.claude || 'us', dataDir, targetUrl });
    }
    execFile('/usr/bin/open', ['-a', 'Google Chrome', targetUrl], (err) => {
      if (err) execFile('/usr/bin/open', [targetUrl], () => {});
    });
    return { ok: true, url: targetUrl, capsule: false };
  }

  const ALLOWED_ROUTE_REGIONS = ['us', 'us2', 'tw', 'jp'];

  async function handleStateUpdate(patch = {}) {
    // Serialize ALL mutations (including factoryResetClean) under commitMutex (strict lock order: commitMutex -> nicMutex)
    return serializeBrokerOp(async () => {
      if (patch.factoryResetClean === true) {
        // Sonnet F1 Closure: Restore ALL managed NICs to baseline direct network FIRST and verify EVERY NIC result.
        // If ANY NIC fails C `emergency-restore` / read-back verification (e.g. exit 75), abort immediately:
        // keep `connected` restored to its previous value, DO NOT stop the detached daemon, DO NOT wipe slots/rules,
        // and return an explicit error pointing to Tier-B rollback so the user is NEVER left with a dead proxy!
        const prevConnected = currentState.connected;
        currentState.connected = false;
        let nicRestore;
        try {
          nicRestore = await setMacSystemProxy(false);
        } catch (e) {
          currentState.connected = prevConnected;
          broadcastSse('state', getPayload());
          throw e;
        }
        if (!nicRestore.ok) {
          currentState.connected = prevConnected;
          broadcastSse('state', getPayload());
          const failedSummary = nicRestore.failed
            .map((f) => `${f.serviceName}(exit=${f.code}${f.stderr ? `: ${f.stderr.trim()}` : ''})`)
            .join('；');
          throw makeHttpError(
            `网卡直连还原失败 [${failedSummary}]。为防止留下死代理导致断网，已中止停止守护与清空配置（后台守护与现有节点均保持原样）。请排查网卡状态或执行紧急直连还原：sudo "${PROD_GUARD_BIN}" ctl emergency-restore`,
            500,
            'NIC_RESTORE_FAILED',
            { nicResults: nicRestore.results, failedNics: nicRestore.failed }
          );
        }

        // 1. Automatic timestamped 0600 backup (accumulates under 0700 backups/; user may prune old backups anytime)
        const backupDir = path.join(dataDir, 'backups');
        fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
        const backupFile = path.join(backupDir, `pre-reset-${Date.now()}.json`);
        fs.writeFileSync(backupFile, JSON.stringify({
          backedUpAt: new Date().toISOString(),
          state: { ...currentState, connected: prevConnected },
          subCache: subCacheMem
        }, null, 2) + '\n', { mode: 0o600 });

        // 2. Stop detached daemon only AFTER every managed NIC is confirmed restored to clean direct network
        const stopRes = await guardClient.stopDaemon();
        if (stopRes && !stopRes.ok) {
          currentState.connected = prevConnected;
          if (prevConnected) await ensureSystemProxyAndDnsIfConnected().catch(() => {});
          broadcastSse('state', getPayload());
          throw makeHttpError(`停止特权内核失败: ${stopRes.stderr || 'stop-daemon failed'}`, 500, 'GUARD_STOP_FAILED');
        }
        mihomoReady = false;
        mihomoPid = 0;
        activeDigestMem = '';
        ensureTrafficStreamForUi();

        // 3. Wipe all region slots (userClearedSub: true prevents old presets auto-reloading), custom rules & caches
        currentState.videoOffload = true;
        currentState.killSwitch = true;
        currentState.routes = { ai: 'us', claude: 'us', gemini: 'us', openai: 'us', otherAi: 'us', daily: 'us' };
        currentState.customRules = [];
        for (const k of REGION_KEYS) {
          const spec = REGION_SPECS[k];
          currentState.slots[k] = {
            id: k, code: spec.code, name: spec.name,
            configured: false, protocol: 'socks5',
            ...clearedProtocolFields(),
            host: '', port: '', ispNote: '',
            userClearedSub: true
          };
          liveProbe[k] = { ip: '', maskIp: '未配置', org: '等待填入新节点', latencyMs: null, ok: false };
        }
        await persistState(currentState);
        refreshSynthMeta(currentState);

        for (const k of Object.keys(subCacheMem)) delete subCacheMem[k];
        for (const k of Object.keys(purityCacheMem)) delete purityCacheMem[k];
        for (const k of Object.keys(oracleReportsMem)) delete oracleReportsMem[k];
        await writeJsonAtomic0600(SUB_CACHE_FILE, {}).catch(() => {});
        fs.writeFileSync(PURITY_CACHE_FILE, '{}\n', 'utf8');
        fs.writeFileSync(ORACLE_CACHE_FILE, '{}\n', 'utf8');

        if (patch.alsoRestoreHomeEnv && !skipHostOsMutations) {
          await executeRestoreHome({ currentSnap: sysSnapshot });
          sysSnapshot = await captureSystemSnapshot(sysSnapshot.clockSkewSec);
        }

        const p = getPayload();
        p.resetBackupSaved = true;
        broadcastSse('state', p);
        return p;
      }

      const candidateState = structuredClone(currentState);
      const candidateSubCache = structuredClone(subCacheMem);
      const subCachePatches = new Map();
      let needReload = false;
      let commitMode = 'rules-only';
      const upgradeCommitMode = (m) => { if (m === 'full-reload') commitMode = 'full-reload'; };
      let probeTargets = [];
      let shouldCloseConnectionsAfter = false;

      if (typeof patch.killSwitch === 'boolean' && patch.killSwitch !== candidateState.killSwitch) {
        candidateState.killSwitch = patch.killSwitch;
        needReload = true;
        upgradeCommitMode('full-reload');
      }
      if (typeof patch.videoOffload === 'boolean' && patch.videoOffload !== candidateState.videoOffload) {
        candidateState.videoOffload = patch.videoOffload;
        needReload = true;
        upgradeCommitMode('rules-only');
      }

      if (typeof patch.connected === 'boolean') {
        await refreshSnapshot();
        if (patch.connected) {
          if (sysSnapshot.conflictApp && !patch.forceTakeover) {
            throw makeHttpError(
              `检测到 ${sysSnapshot.conflictApp} 正占用系统代理 (:${sysSnapshot.conflictPort})，请先关闭外部代理再开启全机接管`,
              409
            );
          }
          candidateState.connected = true;
          await commitCandidateToKernelUnlocked({
            candidateState,
            subCacheObj: candidateSubCache,
            mode: 'full-reload',
            allowAttachWithoutCommit: false,
            throwOnGuardNotReady: true,
            cleanupColdStartOnFail: true
          });
          await persistAfterKernelCommit({
            candidateState,
            contextMsg: '特权内核已启动生效，但本地状态文件持久化失败'
          });
          await setMacSystemProxy(true, { throwOnPrecheckRefusal: true });
          const p = getPayload();
          broadcastSse('state', p);
          return p;
        } else {
          // P0 + F1 Closure: Flip currentState.connected = false BEFORE NIC restore so 15s patrol / SSE reopen
          // cannot re-lock NICs while stopping daemon. Abort cleanly if NIC restore or stopDaemon fails!
          const prevConnected = currentState.connected;
          currentState.connected = false;
          let nicRestore;
          try {
            nicRestore = await setMacSystemProxy(false);
          } catch (e) {
            currentState.connected = prevConnected;
            broadcastSse('state', getPayload());
            throw e;
          }
          if (!nicRestore.ok) {
            currentState.connected = prevConnected;
            broadcastSse('state', getPayload());
            const failedSummary = nicRestore.failed
              .map((f) => `${f.serviceName}(exit=${f.code}${f.stderr ? `: ${f.stderr.trim()}` : ''})`)
              .join('；');
            throw makeHttpError(
              `网卡直连还原失败 [${failedSummary}]。为防止留下死代理导致断网，已中止停止守护（后台守护保持运行）。请排查网卡状态或执行紧急直连还原：sudo "${PROD_GUARD_BIN}" ctl emergency-restore`,
              500,
              'NIC_RESTORE_FAILED',
              { nicResults: nicRestore.results, failedNics: nicRestore.failed }
            );
          }
          const stopRes = await guardClient.stopDaemon();
          if (stopRes && !stopRes.ok) {
            currentState.connected = prevConnected;
            if (prevConnected) await ensureSystemProxyAndDnsIfConnected().catch(() => {});
            broadcastSse('state', getPayload());
            throw makeHttpError(`停止特权内核失败: ${stopRes.stderr || 'stop-daemon failed'}`, 500, 'GUARD_STOP_FAILED');
          }
          candidateState.connected = false;
          mihomoReady = false;
          mihomoPid = 0;
          ensureTrafficStreamForUi();
          await persistAfterKernelCommit({
            candidateState,
            contextMsg: '代理已断开，但状态文件持久化失败'
          });
          const p = getPayload();
          broadcastSse('state', p);
          return p;
        }
      }

      if (patch.addCustomRule && patch.addCustomRule.pattern) {
        const r = patch.addCustomRule;
        const item = {
          id: `cr_${Date.now().toString(36)}`,
          type: r.type || 'DOMAIN-SUFFIX',
          pattern: String(r.pattern).trim().replace(/,/g, ''),
          target: r.target || 'claude',
          note: String(r.note || '').trim().slice(0, 40)
        };
        candidateState.customRules = [item, ...(candidateState.customRules || []).filter((x) => x.pattern !== item.pattern)];
        needReload = true;
        upgradeCommitMode('rules-only');
      }

      if (patch.removeCustomRuleId) {
        candidateState.customRules = (candidateState.customRules || []).filter((x) => x.id !== patch.removeCustomRuleId);
        needReload = true;
        upgradeCommitMode('rules-only');
      }

      if (patch.setRoute?.group && patch.setRoute?.region) {
        const { group: grp, region: reg } = patch.setRoute;
        if (!ALLOWED_ROUTE_REGIONS.includes(reg)) {
          throw makeHttpError(`非法目标节点槽位: ${String(reg)}（仅支持 US / US2 / TW / JP）`, 400, 'INVALID_ROUTE_REGION');
        }
        const prevClaude = candidateState.routes.claude;
        if (grp === 'ai') {
          for (const k of AI_CHANNELS) candidateState.routes[k] = reg;
          candidateState.routes.daily = reg;
        } else if (AI_CHANNELS.includes(grp) || grp === 'daily') {
          candidateState.routes[grp] = reg;
          if (grp === 'claude') candidateState.routes.daily = reg;
        } else {
          throw makeHttpError(`非法路由分组: ${String(grp)}`, 400, 'INVALID_ROUTE_GROUP');
        }
        if (candidateState.routes.claude !== prevClaude) {
          shouldCloseConnectionsAfter = true;
        }
        // Sonnet N4 Closure: always commit updated active.yaml on route changes so proxies[0],
        // activeSanitizedDigest, and live Mihomo /proxies `now` never diverge before subsequent rules-only commits.
        needReload = true;
        upgradeCommitMode('full-reload');
      }

      if (patch.saveSlot && candidateState.slots[patch.saveSlot.id]) {
        const sid = patch.saveSlot.id;
        const target = candidateState.slots[sid];
        const preset = BUILTIN_SUB_PRESETS[sid];
        let needSubPreResolve = false;
        if (patch.saveSlot.clear) {
          const referencedChannels = [...AI_CHANNELS, 'daily'].filter((ch) => candidateState.routes?.[ch] === sid);
          if (referencedChannels.length > 0) {
            throw makeHttpError(
              `槽位 ${sid.toUpperCase()} 正被通道 (${referencedChannels.join(', ')}) 引用，请先切换路由或直接覆盖新节点后再操作`,
              409,
              'SLOT_IN_USE'
            );
          }
          Object.assign(target, clearedProtocolFields(), {
            configured: false, protocol: 'socks5',
            host: '', port: '', ispNote: '', userClearedSub: true
          });
          delete candidateSubCache[sid];
          subCachePatches.set(sid, null);
        } else if (patch.saveSlot.restoreBuiltinPreset) {
          if (!preset) {
            throw makeHttpError(`${REGION_SPECS[sid]?.name || sid}为自备节点槽位，无内置家宽预设可恢复`, 400);
          }
          Object.assign(target, clearedProtocolFields(), preset, { userClearedSub: false });
          delete candidateSubCache[sid];
          subCachePatches.set(sid, null);
          needSubPreResolve = true;
        } else {
          const parsed = patch.saveSlot.rawPaste ? parseProxyString(patch.saveSlot.rawPaste) : null;
          const rawProto = (parsed?.protocol ?? patch.saveSlot.protocol ?? target.protocol ?? 'socks5').trim().toLowerCase();
          const prevProto = String(target.protocol || '').trim().toLowerCase();
          if (rawProto === 'sub' || parsed?.subUrl || patch.saveSlot.subUrl) {
            const subUrl = (parsed?.subUrl ?? patch.saveSlot.subUrl ?? preset?.subUrl ?? '').trim();
            if (!subUrl) throw makeHttpError('请填写有效的订阅链接', 400);
            Object.assign(target, clearedProtocolFields(), {
              protocol: 'sub', subUrl, host: preset?.host || '订阅自动解析', port: preset?.port || '443',
              ispNote: (patch.saveSlot.ispNote || preset?.ispNote || '原生家宽').trim(), configured: true, userClearedSub: false
            });
            delete candidateSubCache[sid];
            subCachePatches.set(sid, null);
            needSubPreResolve = true;
          } else if (rawProto === 'vless') {
            const keepOldVless = prevProto === 'vless' && !parsed;
            const host = (parsed?.host ?? patch.saveSlot.host ?? (keepOldVless ? target.host : '') ?? '').trim();
            const port = String(parsed?.port ?? patch.saveSlot.port ?? (keepOldVless ? target.port : '') ?? '443').trim();
            const uuid = (parsed?.uuid ?? patch.saveSlot.uuid ?? (keepOldVless ? target.uuid : '') ?? '').trim();
            if (!host || !port || !uuid) throw makeHttpError('请填写完整的 VLESS 节点地址、端口与 UUID', 400);
            Object.assign(target, clearedProtocolFields(), {
              protocol: 'vless', host, port, uuid,
              sni: (parsed?.sni ?? patch.saveSlot.sni ?? (keepOldVless ? target.sni : '') ?? '').trim(),
              pbk: (parsed?.pbk ?? patch.saveSlot.pbk ?? (keepOldVless ? target.pbk : '') ?? '').trim(),
              sid: (parsed?.sid ?? patch.saveSlot.sid ?? (keepOldVless ? target.sid : '') ?? '').trim(),
              fp: (parsed?.fp ?? patch.saveSlot.fp ?? (keepOldVless ? target.fp : '') ?? 'chrome').trim() || 'chrome',
              flow: (parsed?.flow ?? patch.saveSlot.flow ?? (keepOldVless ? target.flow : '') ?? '').trim(),
              ispNote: (patch.saveSlot.ispNote ?? parsed?.ispNote ?? target.ispNote ?? '独享 VLESS 家宽').trim(),
              configured: true, userClearedSub: false
            });
            delete candidateSubCache[sid];
            subCachePatches.set(sid, null);
          } else {
            const host = (parsed?.host ?? patch.saveSlot.host ?? '').trim();
            const port = String(parsed?.port ?? patch.saveSlot.port ?? '').trim();
            if (!host || !port) throw makeHttpError('请填写完整的节点 IP 与端口', 400);
            Object.assign(target, clearedProtocolFields(), {
              protocol: (rawProto === 'http' || rawProto === 'https') ? 'http' : 'socks5',
              host, port,
              username: (parsed?.username ?? patch.saveSlot.username ?? '').trim(),
              password: (parsed?.password ?? patch.saveSlot.password ?? '').trim(),
              ispNote: (patch.saveSlot.ispNote ?? target.ispNote ?? '独享静态家宽').trim(),
              configured: true, userClearedSub: false
            });
            delete candidateSubCache[sid];
            subCachePatches.set(sid, null);
          }
        }
        // P1.4 Closure: pre-resolve subscription URL before candidate synthesis when connected so same-server token updates work cleanly
        if (needSubPreResolve && candidateState.connected) {
          await refreshSubQuotas({ state: candidateState, subCache: candidateSubCache, dataDir, slotIds: [sid], force: true }).catch(() => false);
          if (!candidateSubCache[sid]?.proxy) {
            throw makeHttpError('订阅链接拉取解析失败，请检查订阅地址或网络连通性（现有配置未变更）', 400, 'SUB_RESOLVE_FAILED');
          }
          subCachePatches.set(sid, candidateSubCache[sid]);
        }
        needReload = true;
        upgradeCommitMode('full-reload');
        probeTargets = [sid];
      }

      syncAiSummaryRoute(candidateState);

      // Connected mode: preflight -> commit -> readback BEFORE persisting or mutating shared currentState!
      if (needReload && candidateState.connected) {
        await commitCandidateToKernelUnlocked({
          candidateState,
          subCacheObj: candidateSubCache,
          mode: commitMode,
          allowAttachWithoutCommit: false,
          throwOnGuardNotReady: true
        });
        await persistAfterKernelCommit({
          candidateState,
          subCachePatches,
          contextMsg: '特权内核已应用最新配置，但状态文件持久化失败',
          closeConnsAfter: shouldCloseConnectionsAfter,
          ensureNicAfter: true
        });
        if (shouldCloseConnectionsAfter) {
          await guardClient.closeConnections().catch(() => {});
        }
        await ensureSystemProxyAndDnsIfConnected();
        if (probeTargets.length > 0) {
          probeAllRegions(probeTargets).then(() => Promise.all(probeTargets.map((k) => probeSlotPurity(k)))).catch(() => {});
        }
      } else {
        // Disconnected mode (or metadata-only edit): save locally without starting proxy or touching host network.
        await persistState(candidateState);
        currentState = candidateState;
        const subUpdated = applySubCachePatchesToLive(subCachePatches);
        refreshSynthMeta(currentState);
        if (subUpdated) {
          writeJsonAtomic0600(SUB_CACHE_FILE, subCacheMem).catch(() => {});
        }
      }

      const nextPayload = getPayload();
      broadcastSse('state', nextPayload);
      return nextPayload;
    });
  }

  async function initHermesEngine() {
    if (engineInitialized) return;
    engineInitialized = true;
    try {
      await refreshSnapshot();
      if (!skipHostOsMutations) {
        measureUtcClockSkewSec().then((skew) => { sysSnapshot.clockSkewSec = skew; }).catch(() => {});
      }
      // Re-attach without reload if detached mihomo-core is already running & healthy!
      await syncOrReloadPrivilegedKernel({ mode: 'full-reload', allowAttachWithoutCommit: true });
      if (!skipHostOsMutations && mihomoReady) {
        probeAllRegions(REGION_KEYS).catch(() => {});
      }

      const t1 = setInterval(() => {
        if (sseClients.size > 0) refreshSnapshot().catch(() => {});
        // Periodic DNS/proxy drift self-heal while HERMES is connected (even when UI window is closed!)
        ensureSystemProxyAndDnsIfConnected().catch(() => {});
      }, 15000);
      if (t1.unref) t1.unref();

      const t2 = setInterval(() => {
        if (!mihomoReady || sseClients.size === 0) return;
        refreshVaultQuotas({ force: false }).catch(() => {});
        Promise.all(
          REGION_KEYS.map(async (k) => {
            const r = await guardClient.probeDelay(`EXIT-${k.toUpperCase()}`);
            if (r.ok) {
              liveProbe[k].latencyMs = r.delay;
              liveProbe[k].ok = true;
            }
          })
        ).then(() => broadcastSse('state', getPayload())).catch(() => {});
      }, 60000);
      if (t2.unref) t2.unref();

      bgTimers.push(t1, t2);
    } catch (err) {
      console.error('[HERMES v16.2] engine init error:', err.message);
    }
  }

  // CONTROL/DATA PLANE DECOUPLING:
  // Quitting Olympus.app (Cmd+Q) or restarting OlympusBus (SIGTERM) ONLY tears down local Bus timers/SSE!
  // It NEVER wipes macOS 198.18.0.2 DNS / :17897 proxy and NEVER kills the detached mihomo-core daemon!
  async function shutdownHermesEngine() {
    if (trafficTimer) { clearInterval(trafficTimer); trafficTimer = null; }
    for (const t of bgTimers) clearInterval(t);
    bgTimers = [];
    for (const res of sseClients) {
      try { res.end(); } catch {}
    }
    sseClients.clear();
    engineInitialized = false;
  }

  async function getClaudeCleanerStatus() {
    return claudeCleaner.getStatus();
  }

  async function previewClaudeClean(opts = {}) {
    return claudeCleaner.previewClean(opts);
  }

  async function executeClaudeClean(opts = {}) {
    const res = await claudeCleaner.executeClean(opts);
    if (!skipHostOsMutations) refreshSnapshot().catch(() => {});
    return res;
  }

  async function restoreClaudeCleanBackup(opts = {}) {
    const res = await claudeCleaner.restoreBackup(opts);
    if (!skipHostOsMutations) refreshSnapshot().catch(() => {});
    return res;
  }

  return {
    guardClient,
    ensureSystemProxyAndDnsIfConnected,
    initHermesEngine,
    shutdownHermesEngine,
    getHermesHeartbeatBrief,
    handleHermesSse,
    getPayload,
    getActiveConnectionsSummary,
    handleTeleportAction,
    handleOpenCapsule,
    handleOpenExtCheck,
    handleStateUpdate,
    probeAllRegions,
    probeSlotPurity,
    refreshVaultQuotas,
    runOracleSixWayVerify,
    getLiveRiskCheck,
    getClaudeCleanerStatus,
    previewClaudeClean,
    executeClaudeClean,
    restoreClaudeCleanBackup
  };
}

// Default production singleton exports (100% drop-in compatible with src/bus.mjs & src/deities/hermes.mjs)
// Under OLYMPUS_BUS_ISOLATED_TEST=1, do NOT instantiate production Hermes singleton (zero data/hermes writes,
// zero PROD_GUARD_BIN binding, all mutating calls throw ISOLATED_TEST_BLOCKED).
function createIsolatedDisabledHermesStub() {
  const blocked = (op) => {
    const err = new Error(`ISOLATED_TEST_BLOCKED: Hermes singleton disabled in isolated test mode (${op})`);
    err.code = 'ISOLATED_TEST_BLOCKED';
    err.statusCode = 503;
    throw err;
  };
  return {
    initHermesEngine: async () => blocked('initHermesEngine'),
    shutdownHermesEngine: async () => {},
    getHermesHeartbeatBrief: () => ({
      connected: false,
      isolated: true,
      mainRegion: 'us',
      sysProxyActive: false,
      tenDimPass: 0,
      conflictPort: 0
    }),
    handleHermesSse: (_req, res) => {
      if (res && !res.headersSent) {
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, code: 'ISOLATED_ROUTE_DISABLED', error: '隔离测试模式禁用 Hermes SSE' }));
      }
    },
    getPayload: () => blocked('getPayload'),
    getActiveConnectionsSummary: async () => blocked('getActiveConnectionsSummary'),
    handleTeleportAction: async () => blocked('handleTeleportAction'),
    handleOpenCapsule: () => blocked('handleOpenCapsule'),
    handleOpenExtCheck: () => blocked('handleOpenExtCheck'),
    handleStateUpdate: async () => blocked('handleStateUpdate'),
    probeAllRegions: async () => blocked('probeAllRegions'),
    probeSlotPurity: async () => blocked('probeSlotPurity'),
    refreshVaultQuotas: async () => blocked('refreshVaultQuotas'),
    runOracleSixWayVerify: async () => blocked('runOracleSixWayVerify'),
    getLiveRiskCheck: async () => blocked('getLiveRiskCheck'),
    getClaudeCleanerStatus: async () => blocked('getClaudeCleanerStatus'),
    previewClaudeClean: async () => blocked('previewClaudeClean'),
    executeClaudeClean: async () => blocked('executeClaudeClean'),
    restoreClaudeCleanBackup: async () => blocked('restoreClaudeCleanBackup')
  };
}

function hasInstalledSetuidGuard() {
  if (isSandboxPreviewEnabled() || process.env.OLYMPUS_BUS_ISOLATED_TEST === '1') {
    return false;
  }
  const candidates = [
    PROD_GUARD_BIN,
    '/Library/Application Support/Olympus/hermes/hermes-tun-guard'
  ];
  for (const binPath of candidates) {
    try {
      if (!fs.existsSync(binPath)) continue;
      const st = fs.statSync(binPath);
      if (st.uid === 0 && (st.mode & 0o4000) !== 0) return true;
    } catch {}
  }
  return false;
}

// Read-Only Sandbox Preview Mode:
// Automatically activated when `hermes-tun-guard` setuid binary is not installed OR `OLYMPUS_SANDBOX_PREVIEW=1`.
// Never touches host network interfaces, `/Library/Application Support/Olympus`, or ports 17891/17897.
function createSandboxPreviewHermesEngine() {
  const SANDBOX_RULE_CATALOG = {
    claude: {
      title: 'I · Claude 主力风控舰队',
      apps: ['Claude.app', 'Claude Science.app', 'claude CLI (~/.local/bin/claude)'],
      domains: CLAUDE_DOMAINS,
      cidrs: CLAUDE_CIDRS
    },
    gemini: {
      title: 'II · Gemini 科研探索舰队',
      apps: ['Antigravity.app', 'Antigravity Tools.app', 'AIStudio2API.app (ZCode)', 'Gemini-Web2API.app', 'Camoufox Runtime'],
      domains: GEMINI_DOMAINS,
      cidrs: []
    },
    openai: {
      title: 'III · OpenAI & Codex 工程舰队',
      apps: ['ChatGPT.app', 'codex CLI'],
      domains: OPENAI_DOMAINS,
      cidrs: []
    },
    otherAi: {
      title: 'IV · 学术检索 & 4K 贸易风补给船',
      apps: ['Cursor.app', 'GEOSITE:category-ai-!cn', 'YouTube 4K (googlevideo.com / ytimg.com)'],
      domains: [...OTHER_AI_DOMAINS, 'googlevideo.com', 'ytimg.com'],
      cidrs: []
    },
    directCn: {
      title: 'V · 大陆校园与内海直航白名单',
      apps: ['TencentMeeting.app (置顶直连)', 'en0 物理网卡直出', 'GEOSITE:cn / GEOIP:CN'],
      domains: DIRECT_CN_DOMAINS,
      cidrs: ['127.0.0.0/8', '192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12']
    }
  };

  // RFC 5737 / RFC 3849 standard documentation IPs for interactive sandbox preview
  const sandboxNodes = {
    us: {
      ip: '198.51.100.42',
      maskIp: '198.51.··.42',
      isp: 'Example US West Dual-ISP Residential',
      latencyMs: 138,
      countryCode: 'US',
      claudeTrust: 98,
      fraudScore: 0,
      shortTag: '原生双ISP家宽',
      typeLabel: 'Static Residential (Sandbox Preview)',
      quota: { usedGb: 18.4, remainGb: 181.6, totalGb: 200.0, expireAt: '2027-06-30' }
    },
    tw: {
      ip: '203.0.113.88',
      maskIp: '203.0.··.88',
      isp: 'Example APAC Native Residential ISP',
      latencyMs: 52,
      countryCode: 'TW',
      claudeTrust: 95,
      fraudScore: 2,
      shortTag: '原生静态家宽',
      typeLabel: 'Native Residential (Sandbox Preview)',
      quota: { usedGb: 12.1, remainGb: 137.9, totalGb: 150.0, expireAt: '2027-06-30' }
    },
    jp: {
      ip: '192.0.2.74',
      maskIp: '192.0.··.74',
      isp: 'Example Tokyo Low-Latency Transit Pool',
      latencyMs: 46,
      countryCode: 'JP',
      claudeTrust: 88,
      fraudScore: 6,
      shortTag: '高速中转池',
      typeLabel: 'Transit Pool (Sandbox Preview)',
      quota: null
    },
    hk: {
      ip: '198.51.100.190',
      maskIp: '198.51.··.190',
      isp: 'Example High-Bandwidth 4K Media Offload Pool',
      latencyMs: 24,
      countryCode: 'HK',
      claudeTrust: 40,
      fraudScore: 10,
      shortTag: '4K省流专池',
      typeLabel: 'Media Offload Pool (Sandbox Preview)',
      quota: null
    },
    us2: {
      ip: '198.51.100.108',
      maskIp: '198.51.··.108',
      isp: 'Example US Backup Residential',
      latencyMs: 154,
      countryCode: 'US',
      claudeTrust: 94,
      fraudScore: 1,
      shortTag: '备用静态家宽',
      typeLabel: 'Backup Residential (Sandbox Preview)',
      quota: null
    }
  };

  const sandboxState = {
    connected: true,
    videoOffload: true,
    killSwitch: true,
    includeGlobalOsLang: true,
    routes: { ai: 'us', claude: 'us', gemini: 'us', openai: 'tw', otherAi: 'us', daily: 'us' },
    customRules: [
      { id: 'demo-1', type: 'DOMAIN-SUFFIX', pattern: 'openreview.net', target: 'gemini' },
      { id: 'demo-2', type: 'DOMAIN-SUFFIX', pattern: 'arxiv.org', target: 'daily' }
    ],
    slots: Object.fromEntries(
      REGION_KEYS.map((k) => {
        const spec = REGION_SPECS[k];
        const n = sandboxNodes[k];
        return [k, {
          id: k,
          code: spec.code,
          name: spec.name,
          configured: k === 'us' || k === 'tw' || k === 'us2',
          protocol: 'sub',
          ...clearedProtocolFields(),
          host: n.ip,
          port: '443',
          ispNote: n.isp
        }];
      })
    )
  };
  syncAiSummaryRoute(sandboxState);

  const sandboxClients = new Set();

  function buildSandboxProbe() {
    return Object.fromEntries(
      REGION_KEYS.map((k) => [k, {
        ip: sandboxNodes[k].ip,
        maskIp: sandboxNodes[k].maskIp,
        org: sandboxNodes[k].isp,
        latencyMs: sandboxNodes[k].latencyMs,
        ok: true
      }])
    );
  }

  function buildSandboxOracle(regKey) {
    const n = sandboxNodes[regKey] || sandboxNodes.us;
    const cc = n.countryCode;
    return {
      region: regKey,
      checkedAt: Date.now(),
      allGreen: regKey !== 'hk',
      sandboxPreview: true,
      summary: `[Sandbox Preview] ${cc} 六路同源防分裂公证演练通过 (${n.maskIp} · 0 DNS/WebRTC/IPv6 泄漏)`,
      checks: [
        { id: 'claude_trace', label: 'claude.ai 出口身份', ok: regKey !== 'hk', detail: `${n.maskIp} · ${cc} · TLS Chrome` },
        { id: 'turnstile_same_ip', label: 'Cloudflare Turnstile 同源锁', ok: true, detail: `同源一致 (${n.maskIp})` },
        { id: 'doh_encrypted', label: '同路 DoH 加密 DNS', ok: true, detail: `1.1.1.1#EXIT-${cc} · 0 大陆解析泄漏` },
        { id: 'fake_ip_stun', label: 'WebRTC STUN Fake-IP 黑洞', ok: true, detail: '198.18.0.1/16 拦截 (0 物理网卡 IP 暴露)' },
        { id: 'ipv6_shield', label: 'IPv6 旁路物理阻断', ok: true, detail: '::/0 REJECT · 0 IPv6 逃逸' },
        { id: 'direct_cn_split', label: '内海直航分流无回环', ok: true, detail: 'en0 Direct · 12 ms' }
      ]
    };
  }

  function getSandboxPayload() {
    const probe = buildSandboxProbe();
    const mainReg = sandboxState.routes?.claude || 'us';
    const mainSpec = REGION_SPECS[mainReg] || REGION_SPECS.us;
    const snap = {
      nic: 'en0',
      tunActive: true,
      tunDevice: 'utun-sandbox-preview',
      activeProxyPort: MIXED_PORT,
      conflictApp: null,
      conflictPort: null,
      systemTz: mainSpec.tz,
      systemTzLabel: mainSpec.tzLabel,
      autoTzOff: true,
      globalPrimaryLang: mainSpec.browserLang || 'en-US',
      chromePrimaryLang: mainSpec.browserLang || 'en-US',
      appleLocale: mainSpec.appleLocale || 'en_US',
      webrtcProtected: true,
      geoBlocked: true,
      ipv6Off: true,
      cliEnv: { synced: true, proxy: `http://127.0.0.1:${MIXED_PORT}`, tz: mainSpec.tz, lang: mainSpec.posixLang || 'en_US.UTF-8' },
      zshrcConflicts: [],
      clockSkewSec: 0.04
    };
    const synthMeta = {
      primaryAiExit: `EXIT-${mainReg.toUpperCase()}`,
      killSwitch: sandboxState.killSwitch
    };

    const slotsView = {};
    for (const k of REGION_KEYS) {
      const s = sandboxState.slots[k];
      const spec = REGION_SPECS[k];
      const n = sandboxNodes[k];
      const safePurity = {
        maskIp: n.maskIp,
        countryCode: n.countryCode,
        claudeTrust: n.claudeTrust,
        fraudScore: n.fraudScore,
        isResidential: k === 'us' || k === 'tw' || k === 'us2',
        isNative: k === 'us' || k === 'tw',
        restricted: k === 'hk',
        typeLabel: n.typeLabel,
        shortTag: n.shortTag,
        ispOrg: n.isp,
        level: n.claudeTrust >= 90 ? 'high' : 'mid',
        checkedAt: Date.now()
      };
      slotsView[k] = projectSafeSlotView(s, {
        airport: spec.airport,
        tz: spec.tz,
        tzLabel: spec.tzLabel,
        probePort: PROBE_PORTS[k],
        sourceBadge: n.shortTag,
        probeOk: true,
        latencyMs: n.latencyMs,
        displayIp: n.maskIp,
        displayIsp: n.isp,
        subQuota: n.quota,
        hasBuiltinPreset: false,
        transitHop: k === 'us' ? 'US · 美国专线第一跳 (Preview)' : k === 'jp' ? 'JP · 东京第一跳 (Preview)' : 'HK · 亚太第一跳 (Preview)',
        purity: safePurity
      });
    }

    const tenDimByRegion = Object.fromEntries(
      REGION_KEYS.map((k) => [k, buildTenDimReadiness(sandboxState, snap, synthMeta, k, probe)])
    );
    const oracleReports = Object.fromEntries(
      ['us', 'tw', 'jp'].map((k) => [k, buildSandboxOracle(k)])
    );

    return {
      ok: true,
      deity: 'hermes',
      mode: 'sandbox_preview',
      sandboxPreview: true,
      sandboxNotice: 'Read-Only Sandbox Preview Mode — 未安装特权守护或处于演示沙盘，当前展示 RFC 5737 标准虚构拓扑，0 宿主机网络改动。',
      state: { ...sandboxState, slots: slotsView },
      engine: {
        ready: true,
        sandboxPreview: true,
        mihomoPid: 0,
        brokerStatus: 'SANDBOX_PREVIEW_READONLY',
        activeYamlPath: 'sandbox://preview/rules-manifest.v16.2.json',
        activeSanitizedDigest: 'sandbox-preview-rfc5737-v16.2',
        mixedPort: MIXED_PORT,
        sysProxyActive: false,
        tunActive: false,
        tunDevice: 'preview-virtual',
        conflictPort: null,
        systemTz: snap.systemTz,
        systemTzLabel: snap.systemTzLabel,
        tenDimMain: tenDimByRegion[mainReg],
        tenDimByRegion,
        oracleReports
      },
      ruleCatalog: SANDBOX_RULE_CATALOG,
      traffic: { up: 18432, down: 245760 }
    };
  }

  function broadcastSandbox() {
    if (sandboxClients.size === 0) return;
    const msg = `event: state\ndata: ${JSON.stringify(getSandboxPayload())}\n\n`;
    for (const res of sandboxClients) {
      try { res.write(msg); } catch { sandboxClients.delete(res); }
    }
  }

  return {
    initHermesEngine: async () => {},
    shutdownHermesEngine: async () => {
      for (const res of sandboxClients) {
        try { res.end(); } catch {}
      }
      sandboxClients.clear();
    },
    getHermesHeartbeatBrief: () => ({
      running: false,
      sandboxPreview: true,
      mihomoPid: 0,
      brokerStatus: 'SANDBOX_PREVIEW_READONLY',
      mixedPort: MIXED_PORT,
      sysProxyActive: false,
      conflictApp: null,
      conflictPort: null,
      mainRegion: sandboxState.routes.claude || 'us',
      isDisguisedTz: false,
      tenDimPass: 10,
      tenDimTotal: 10
    }),
    handleHermesSse: (req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(`event: state\ndata: ${JSON.stringify(getSandboxPayload())}\n\n`);
      res.write(`event: traffic\ndata: ${JSON.stringify({ up: 18432, down: 245760 })}\n\n`);
      sandboxClients.add(res);
      req.on('close', () => sandboxClients.delete(res));
    },
    getPayload: () => getSandboxPayload(),
    getActiveConnectionsSummary: async () => ({
      ok: true,
      sandboxPreview: true,
      count: 7,
      portCounts: { us: 4, us2: 0, tw: 2, jp: 0, hk: 1, direct: 2 },
      connections: [
        { process: 'Claude', host: 'api.anthropic.com', chains: ['EXIT-US', 'CH-claude'] },
        { process: 'Claude', host: 'challenges.cloudflare.com', chains: ['EXIT-US', 'CH-claude'] },
        { process: 'Antigravity', host: 'generativelanguage.googleapis.com', chains: ['EXIT-US', 'CH-gemini'] },
        { process: 'codex', host: 'chatgpt.com', chains: ['EXIT-TW', 'CH-openai'] },
        { process: 'Chrome', host: 'googlevideo.com', chains: ['EXIT-HK', '📺 高速视频池'] },
        { process: 'OlympusBus', host: 'open-meteo.com', chains: ['DIRECT'] }
      ]
    }),
    handleTeleportAction: async (body = {}) => {
      if (body.region && REGION_KEYS.includes(body.region) && body.region !== 'hk') {
        for (const ch of AI_CHANNELS) sandboxState.routes[ch] = body.region;
        sandboxState.routes.daily = body.region;
        syncAiSummaryRoute(sandboxState);
        broadcastSandbox();
      }
      return {
        ...getSandboxPayload(),
        sandboxPreview: true,
        notice: '当前处于免特权只读沙盘预览模式（未修改宿主机系统时区、语言或网卡 DNS）。'
      };
    },
    handleOpenCapsule: () => ({
      ok: true,
      sandboxPreview: true,
      notice: '沙盘预览模式：未启动真实浏览器专舱进程（零宿主机副作用）。'
    }),
    handleOpenExtCheck: (body = {}) => ({
      ok: true,
      sandboxPreview: true,
      url: EXT_CHECK_URLS[body.site] || EXT_CHECK_URLS.ippure,
      notice: '沙盘预览模式：已拦截外部浏览器唤起。'
    }),
    handleStateUpdate: async (patch = {}) => {
      if (typeof patch.videoOffload === 'boolean') sandboxState.videoOffload = patch.videoOffload;
      if (typeof patch.killSwitch === 'boolean') sandboxState.killSwitch = patch.killSwitch;
      if (patch.routes && typeof patch.routes === 'object') {
        for (const [k, v] of Object.entries(patch.routes)) {
          if (REGION_KEYS.includes(v)) sandboxState.routes[k] = v;
        }
        syncAiSummaryRoute(sandboxState);
      }
      broadcastSandbox();
      return getSandboxPayload();
    },
    probeAllRegions: async () => getSandboxPayload(),
    probeSlotPurity: async (slot = 'us') => ({
      ok: true,
      sandboxPreview: true,
      maskIp: (sandboxNodes[slot] || sandboxNodes.us).maskIp,
      ispOrg: (sandboxNodes[slot] || sandboxNodes.us).isp
    }),
    refreshVaultQuotas: async () => false,
    runOracleSixWayVerify: async (reg = 'us') => buildSandboxOracle(REGION_KEYS.includes(reg) ? reg : 'us'),
    getLiveRiskCheck: async () => ({
      ok: true,
      sandboxPreview: true,
      scanId: `sandbox-${Date.now()}`,
      expiresAtMs: Date.now() + 30000,
      runningApps: [],
      vpnExtensions: [],
      vpnExtensionObsStatus: 'sandbox_preview',
      activeConnCount: 0,
      systemTz: 'America/Los_Angeles',
      systemTzLabel: '美西时间 (Preview)',
      activeProxyPort: null,
      conflictPort: null
    }),
    getClaudeCleanerStatus: async () => ({
      ok: true,
      sandboxPreview: true,
      backups: [],
      items: []
    }),
    previewClaudeClean: async () => ({
      ok: true,
      sandboxPreview: true,
      previewToken: 'sandbox-preview-token',
      candidates: [],
      note: '沙盘预览模式不会扫描或清理本机真实浏览器与 Keychain 凭据。'
    }),
    executeClaudeClean: async () => ({
      ok: false,
      sandboxPreview: true,
      error: '只读沙盘预览模式下已物理禁用本机凭据清理。'
    }),
    restoreClaudeCleanBackup: async () => ({
      ok: false,
      sandboxPreview: true,
      error: '只读沙盘预览模式下无备份可还原。'
    })
  };
}

const defaultEngine = process.env.OLYMPUS_BUS_ISOLATED_TEST === '1'
  ? createIsolatedDisabledHermesStub()
  : hasInstalledSetuidGuard()
    ? createHermesEngineV16_2()
    : createSandboxPreviewHermesEngine();
export const initHermesEngine = defaultEngine.initHermesEngine;
export const shutdownHermesEngine = defaultEngine.shutdownHermesEngine;
export const getHermesHeartbeatBrief = defaultEngine.getHermesHeartbeatBrief;
export const handleHermesSse = defaultEngine.handleHermesSse;
export const getPayload = defaultEngine.getPayload;
export const getActiveConnectionsSummary = defaultEngine.getActiveConnectionsSummary;
export const handleTeleportAction = defaultEngine.handleTeleportAction;
export const handleOpenCapsule = defaultEngine.handleOpenCapsule;
export const handleOpenExtCheck = defaultEngine.handleOpenExtCheck;
export const handleStateUpdate = defaultEngine.handleStateUpdate;
export const probeAllRegions = defaultEngine.probeAllRegions;
export const probeSlotPurity = defaultEngine.probeSlotPurity;
export const refreshVaultQuotas = defaultEngine.refreshVaultQuotas;
export const runOracleSixWayVerify = defaultEngine.runOracleSixWayVerify;
export const getLiveRiskCheck = defaultEngine.getLiveRiskCheck;
export const getClaudeCleanerStatus = defaultEngine.getClaudeCleanerStatus;
export const previewClaudeClean = defaultEngine.previewClaudeClean;
export const executeClaudeClean = defaultEngine.executeClaudeClean;
export const restoreClaudeCleanBackup = defaultEngine.restoreClaudeCleanBackup;
