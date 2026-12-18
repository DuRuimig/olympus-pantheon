// HERMES · 赫尔墨斯 — 一键全量当地移居引擎（Atomic Local Teleport & 10-Dimension Anti-Ban Shield）

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  MIXED_PORT, REGION_SPECS, HOME_CN_SPEC,
  describeTimeZone, isMainlandChinaTz, isTzMatchingRegion
} from './presets.mjs';

const execFileAsync = promisify(execFile);
const HOME = os.homedir();
const CLAUDE_SETTINGS_PATH = path.join(HOME, '.claude', 'settings.json');
const ZSHRC_PATH = path.join(HOME, '.zshrc');

const BROWSER_TARGETS = [
  { app: '/Applications/Google Chrome.app', domain: 'com.google.Chrome', name: 'Chrome' },
  { app: '/Applications/Microsoft Edge.app', domain: 'com.microsoft.edgemac', name: 'Edge' },
  { app: '/Applications/Brave Browser.app', domain: 'com.brave.Browser', name: 'Brave' },
  { app: '/Applications/Arc.app', domain: 'company.thebrowser.Browser', name: 'Arc' }
];

const AI_DESKTOP_TARGETS = [
  { app: '/Applications/Claude.app', domain: 'com.anthropic.claudefordesktop', name: 'Claude' },
  { app: '/Applications/ChatGPT.app', domain: 'com.openai.chat', name: 'ChatGPT' }
];

const HERMES_CLI_ENV_KEYS = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'LANG', 'LC_ALL', 'TZ'];

export async function runQuiet(cmd, args, timeout = 2000) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout });
    return (stdout || '').trim();
  } catch {
    return '';
  }
}

function parseDefaultsFirstLang(raw = '') {
  // defaults read array starts with "(" so skip empty match and capture first language code
  const lines = raw.split('\n').map((s) => s.trim().replace(/^"|",?$|",?$/g, '')).filter((s) => s && s !== '(' && s !== ')');
  if (lines[0]) return lines[0];
  const m = raw.match(/"?([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)"?/);
  return m ? m[1] : '';
}

function scanZshrcConflicts() {
  try {
    if (!fs.existsSync(ZSHRC_PATH)) return [];
    const lines = fs.readFileSync(ZSHRC_PATH, 'utf8').split('\n');
    const issues = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (/^(export\s+)?ANTHROPIC_BASE_URL=/.test(line)) issues.push('~/.zshrc 存在第三方 ANTHROPIC_BASE_URL');
      if (/^(export\s+)?ANTHROPIC_API_KEY=/.test(line)) issues.push('~/.zshrc 存在 ANTHROPIC_API_KEY（会覆盖官方订阅登录）');
      if (/^(export\s+)?(HTTPS_PROXY|HTTP_PROXY|ALL_PROXY)=/i.test(line) && !line.includes(String(MIXED_PORT))) {
        issues.push('~/.zshrc 写有非 :17897 的固定代理端口');
      }
    }
    return [...new Set(issues)];
  } catch {
    return [];
  }
}

export function detectClaudeCliInstalled({ homeDir = os.homedir(), pathEnv = process.env.PATH || '' } = {}) {
  const dirs = [];
  if (typeof pathEnv === 'string' && pathEnv.length > 0) {
    for (const rawDir of pathEnv.split(path.delimiter)) {
      const trimmed = rawDir.trim();
      if (trimmed) dirs.push(trimmed);
    }
  }
  const commonDirs = [
    path.join(homeDir, '.local', 'bin'),
    path.join(homeDir, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ];
  for (const d of commonDirs) {
    // 当显式传入空 pathEnv（如隔离单测模拟无 CLI 环境）时仅扫隔离 homeDir 下的路径，避免撞宿主机全局 /opt/homebrew
    if (pathEnv === '' && !d.startsWith(homeDir)) continue;
    if (!dirs.includes(d)) dirs.push(d);
  }
  for (const dir of dirs) {
    const candidate = path.join(dir, 'claude');
    try {
      const st = fs.statSync(candidate);
      if (st.isFile() && (st.mode & 0o111) !== 0) return true;
    } catch {}
  }
  return false;
}

export function inspectClaudeCliEnv({ homeDir = os.homedir(), pathEnv = process.env.PATH || '' } = {}) {
  const settingsPath = path.join(homeDir, '.claude', 'settings.json');
  const installed = detectClaudeCliInstalled({ homeDir, pathEnv });
  const settingsExists = fs.existsSync(settingsPath);
  const exempt = !installed && !settingsExists;
  if (!settingsExists) {
    return { installed, settingsExists: false, exempt, synced: false, proxy: '', tz: '', lang: '' };
  }
  try {
    const j = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) || {};
    const env = j.env || {};
    return {
      installed,
      settingsExists: true,
      exempt: false,
      synced: env.HTTPS_PROXY === `http://127.0.0.1:${MIXED_PORT}`,
      proxy: env.HTTPS_PROXY || '',
      tz: env.TZ || '',
      lang: env.LANG || ''
    };
  } catch {
    return { installed, settingsExists: true, exempt: false, synced: false, proxy: '', tz: '', lang: '' };
  }
}

async function listHardwareNetworkServices() {
  const out = await runQuiet('/usr/sbin/networksetup', ['-listallnetworkservices']);
  const services = out
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('An asterisk') && !s.startsWith('*') && !s.includes('Tailscale'));
  return services.length ? services : ['Wi-Fi'];
}

// 异步非阻塞系统环境快照（每 8s 或操作后刷新，/api/state 零阻塞读取）
export async function captureSystemSnapshot(prevClockSkewSec = 0) {
  const hwServices = await listHardwareNetworkServices();
  const [
    nwiOut, proxyOut, pgrepCy, localtimeTarget, autoTzOut,
    globalLangOut, globalLocaleOut,
    chromeLangOut, chromeWebrtcOut, chromeGeoOut, svcInfos
  ] = await Promise.all([
    runQuiet('/usr/sbin/scutil', ['--nwi']),
    runQuiet('/usr/sbin/scutil', ['--proxy']),
    runQuiet('/usr/bin/pgrep', ['-f', '/Library/Application Support/ClaudeYes/core/mihomo']),
    fsp.readlink('/etc/localtime').catch(() => ''),
    runQuiet('/usr/bin/defaults', ['read', '/Library/Preferences/com.apple.timezone.auto', 'Active']),
    runQuiet('/usr/bin/defaults', ['read', '-g', 'AppleLanguages']),
    runQuiet('/usr/bin/defaults', ['read', '-g', 'AppleLocale']),
    runQuiet('/usr/bin/defaults', ['read', 'com.google.Chrome', 'AppleLanguages']),
    runQuiet('/usr/bin/defaults', ['read', 'com.google.Chrome', 'WebRtcIPHandling']),
    runQuiet('/usr/bin/defaults', ['read', 'com.google.Chrome', 'DefaultGeolocationSetting']),
    Promise.all(hwServices.map((svc) => runQuiet('/usr/sbin/networksetup', ['-getinfo', svc])))
  ]);

  const nicLineMatch = nwiOut.match(/Network interfaces:\s*([^\r\n]+)/);
  const nicCandidates = nicLineMatch ? nicLineMatch[1].trim().split(/\s+/) : [];
  const nic = nicCandidates.find((n) => n && !n.startsWith('utun') && !n.startsWith('lo')) || 'en0';

  let tunDevice = null;
  try {
    const ifaces = os.networkInterfaces();
    for (const [ifName, addrs] of Object.entries(ifaces)) {
      if (!ifName.startsWith('utun') || !Array.isArray(addrs)) continue;
      if (addrs.some((a) => a.family === 'IPv4' && a.address.startsWith('198.18.'))) {
        tunDevice = ifName;
        break;
      }
    }
  } catch {}
  const tunActive = Boolean(tunDevice);

  const mEn = proxyOut.match(/HTTPEnable\s*:\s*(\d+)/);
  const mPort = proxyOut.match(/HTTPPort\s*:\s*(\d+)/);
  const activeProxyPort = (mEn && mEn[1] === '1' && mPort) ? Number(mPort[1]) : null;

  let conflictApp = null;
  let conflictPort = null;
  if (activeProxyPort && activeProxyPort !== MIXED_PORT) {
    conflictApp = pgrepCy ? 'ClaudeYes' : `外部代理 (:${activeProxyPort})`;
    conflictPort = activeProxyPort;
  }

  const zIdx = localtimeTarget.indexOf('zoneinfo/');
  const systemTz = zIdx !== -1
    ? localtimeTarget.slice(zIdx + 'zoneinfo/'.length).trim()
    : (Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai');

  const globalPrimaryLang = parseDefaultsFirstLang(globalLangOut) || 'zh-Hans-CN';
  const chromePrimaryLang = parseDefaultsFirstLang(chromeLangOut) || globalPrimaryLang;
  const appleLocale = globalLocaleOut || 'zh_CN';

  const webrtcProtected = chromeWebrtcOut === 'disable_non_proxied_udp' || chromeWebrtcOut === 'default_public_interface_only';
  const geoBlocked = chromeGeoOut === '2';
  const ipv6Off = svcInfos.every(
    (info) => !info || /IPv6:\s*(Off|Link-local|none)/i.test(info) || !/IPv6 IP address:\s*[23]/i.test(info)
  );
  const autoTzOff = autoTzOut === '0' || autoTzOut.toLowerCase() === 'false';

  const cliEnv = inspectClaudeCliEnv();
  const zshrcConflicts = scanZshrcConflicts();

  return {
    nic,
    tunActive,
    tunDevice,
    activeProxyPort,
    conflictApp,
    conflictPort,
    systemTz,
    systemTzLabel: describeTimeZone(systemTz),
    autoTzOff,
    globalPrimaryLang,
    chromePrimaryLang,
    appleLocale,
    webrtcProtected,
    geoBlocked,
    ipv6Off,
    cliEnv,
    zshrcConflicts,
    clockSkewSec: prevClockSkewSec
  };
}

// 测量本机 UTC 时钟与海外边缘服务器标准时间的偏差（防止 Turnstile / OAuth 异常）
export async function measureUtcClockSkewSec() {
  try {
    const t0 = Date.now();
    const hdr = await runQuiet('/usr/bin/curl', ['-sI', '--max-time', '3.5', 'https://1.1.1.1/cdn-cgi/trace'], 4000);
    const m = hdr.match(/^date:\s*(.+)$/im);
    if (!m) return 0;
    const serverMs = Date.parse(m[1].trim());
    if (Number.isNaN(serverMs)) return 0;
    const midLocalMs = (t0 + Date.now()) / 2;
    return Number((Math.abs(midLocalMs - serverMs) / 1000).toFixed(1));
  } catch {
    return 0;
  }
}

function isLangLocaleMatchingRegion(snap, regionKey) {
  // 杜绝 en_CN / zh_CN 残留
  if (snap.appleLocale.endsWith('_CN') || snap.appleLocale === 'zh_CN') return false;
  if (regionKey === 'us' || regionKey === 'us2' || regionKey === 'jp') {
    const chromeOk = snap.chromePrimaryLang.startsWith('en') || (regionKey === 'jp' && snap.chromePrimaryLang.startsWith('ja'));
    const globalOk = snap.globalPrimaryLang.startsWith('en') || (regionKey === 'jp' && snap.globalPrimaryLang.startsWith('ja'));
    return chromeOk && globalOk;
  }
  if (regionKey === 'tw') {
    return snap.chromePrimaryLang.startsWith('zh-Hant') || snap.chromePrimaryLang === 'zh-TW';
  }
  return true;
}

// 构建十维浑天星盘防封护盾矩阵（支持主驻地 10/10 检视与免改本机时区的四口独立探针跨地预检 8/10）
export function buildTenDimReadiness(state, snap, synthMeta, inspectRegionKey = null, liveProbeMap = {}) {
  const mainRegion = state.routes?.claude || (state.routes?.ai !== 'custom' ? state.routes?.ai : 'us') || 'us';
  const targetRegion = (inspectRegionKey && REGION_SPECS[inspectRegionKey]) ? inspectRegionKey : mainRegion;
  const isMainTarget = targetRegion === mainRegion;
  const spec = REGION_SPECS[targetRegion] || REGION_SPECS.us;

  const slot = state.slots?.[targetRegion];
  const probe = liveProbeMap?.[targetRegion] || {};
  const slotConfigured = Boolean(slot?.configured);
  const probeAlive = probe.ok !== false;
  const killSwitchOn = state.killSwitch !== false;

  const resIpOk = (targetRegion === 'hk')
    ? probeAlive
    : (slotConfigured && (isMainTarget ? killSwitchOn : true) && probeAlive);
  const dnsOk = isMainTarget
    ? (synthMeta?.primaryAiExit === `EXIT-${spec.code}`)
    : probeAlive;
  const tzOk = isTzMatchingRegion(snap.systemTz, targetRegion) && !isMainlandChinaTz(snap.systemTz);
  const localeOk = isLangLocaleMatchingRegion(snap, targetRegion);
  const browserOk = snap.webrtcProtected && snap.geoBlocked;
  const cliExempt = Boolean(snap.cliEnv?.exempt);
  const claudeCliOk = cliExempt || (snap.cliEnv.synced && (isMainTarget ? snap.cliEnv.tz === spec.tz : Boolean(snap.cliEnv.proxy)));
  const codexAgOk = (Boolean(snap.tunActive) || snap.activeProxyPort === MIXED_PORT || Boolean(snap.cliEnv?.proxy)) && killSwitchOn;
  const shellCleanOk = (snap.zshrcConflicts?.length || 0) === 0;
  const chromeTlsOk = snap.ipv6Off;
  const clockZeroConflictOk = (snap.clockSkewSec ?? 0) < 4;

  const displayIp = probe.maskIp && probe.maskIp !== '检测中'
    ? probe.maskIp
    : (slot?.host ? slot.host : `${spec.code} 专线`);

  const items = [
    {
      roman: 'I',
      id: 'residentialIp',
      title: 'I · 原生静态家宽',
      ok: resIpOk,
      pendingTeleport: false,
      value: displayIp,
      detail: slotConfigured ? `${slot.ispNote || '独享静态家宽'} · 严格单出口锁死` : `${spec.name}高速中转池`
    },
    {
      roman: 'II',
      id: 'tunnelDoh',
      title: 'II · 同国加密 DoH',
      ok: dnsOk,
      pendingTeleport: false,
      value: `强绑 #EXIT-${spec.code}`,
      detail: '远程加密 DNS 与 HTTP 出口同国同路，零国内/异地 DNS 抢答'
    },
    {
      roman: 'III',
      id: 'timezone',
      title: 'III · 当地系统时区',
      ok: tzOk,
      pendingTeleport: !tzOk,
      value: tzOk ? `${spec.tz.split('/').pop().replace('_', ' ')} · 已对齐` : `当前${snap.systemTzLabel} · 待移居`,
      detail: tzOk ? `系统时区已对齐 ${spec.tz}` : `本机当前驻留 ${snap.systemTz}，一键移居可切换至 ${spec.tz}`
    },
    {
      roman: 'IV',
      id: 'locale',
      title: 'IV · 全栈语言区域',
      ok: localeOk,
      pendingTeleport: !localeOk,
      value: localeOk ? `${spec.browserLang} · 已锁` : `当前${snap.chromePrimaryLang} · 待移居`,
      detail: localeOk ? '系统、浏览器与 AI 客户端语言/Locale 一致' : `一键移居可同步切换为 ${spec.browserLang} (${spec.appleLocale})`
    },
    {
      roman: 'V',
      id: 'webrtcGeo',
      title: 'V · WebRTC/定位锁',
      ok: browserOk,
      pendingTeleport: false,
      value: browserOk ? 'UDP/BSSID 已封禁' : '待加固屏蔽',
      detail: '禁用非代理 WebRTC UDP 并封锁附近路由器 Wi-Fi BSSID 物理定位'
    },
    {
      roman: 'VI',
      id: 'claudeCli',
      title: 'VI · Claude 终端同路',
      ok: claudeCliOk,
      exempt: cliExempt,
      pendingTeleport: !claudeCliOk && !isMainTarget,
      value: cliExempt
        ? '未安装 CLI · 已豁免'
        : (snap.cliEnv.synced ? `:${MIXED_PORT} 环境已注入` : '待注入终端环境'),
      detail: cliExempt
        ? '本机未安装 Claude Code CLI 且无 ~/.claude/settings.json，已自动豁免'
        : '~/.claude/settings.json 绑定本地代理入口、时区与 POSIX 语言'
    },
    {
      roman: 'VII',
      id: 'codexAg',
      title: 'VII · 虚拟网卡/链路',
      ok: codexAgOk,
      pendingTeleport: false,
      value: snap.tunActive ? `${snap.tunDevice} + :${MIXED_PORT}` : (codexAgOk ? 'HTTP 代理同路就绪' : '待同步链路'),
      detail: snap.tunActive
        ? `内核 ${snap.tunDevice} 虚拟网卡 (198.18.0.1/16 Fake-IP) + :${MIXED_PORT} 双栈零盲区接管`
        : 'Codex CLI、Antigravity 与桌面 AI 进程由路由层严格捕获分流'
    },
    {
      roman: 'VIII',
      id: 'shellClean',
      title: 'VIII · Shell 净空',
      ok: shellCleanOk,
      pendingTeleport: false,
      value: shellCleanOk ? '零冲突残留变量' : `发现 ${snap.zshrcConflicts.length} 项冲突`,
      detail: shellCleanOk ? '~/.zshrc 无覆写端口或冲突代理环境变量' : snap.zshrcConflicts.join('；')
    },
    {
      roman: 'IX',
      id: 'chromeTls',
      title: 'IX · Chrome 指纹',
      ok: chromeTlsOk,
      pendingTeleport: false,
      value: chromeTlsOk ? 'JA3 / HTTP2 拟真' : 'IPv6 待关闭',
      detail: '内核强制 Chrome TLS 指纹拟真 + 阻断 QUIC/IPv6 旁路'
    },
    {
      roman: 'X',
      id: 'clockSync',
      title: 'X · 时钟与零抢占',
      ok: clockZeroConflictOk,
      pendingTeleport: false,
      value: `UTC 误差 +${snap.clockSkewSec ?? 0}s`,
      detail: snap.conflictApp ? `外部代理共存 (${snap.conflictApp})` : '边缘节点 UTC 时钟同步无漂移'
    }
  ];

  const passCount = items.filter((i) => i.ok).length;
  return {
    mainRegion,
    targetRegion,
    isMainTarget,
    targetName: spec.name,
    targetPlace: spec.place,
    targetAirport: spec.airport,
    targetTz: spec.tz,
    targetTzLabel: spec.tzLabel,
    targetLang: spec.browserLang,
    targetLocale: spec.appleLocale,
    isDisguisedTz: !isMainlandChinaTz(snap.systemTz),
    allReady: passCount === items.length,
    passCount,
    totalCount: items.length,
    items
  };
}

function assertNotIsolatedHostMutation(opLabel) {
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST !== '1') return;
  const err = new Error(`ISOLATED_TEST_BLOCKED: refused host OS mutation (${opLabel}) in isolated test mode`);
  err.code = 'ISOLATED_TEST_BLOCKED';
  err.statusCode = 503;
  throw err;
}

// 同步 ~/.claude/settings.json 的 env 字段（保留用户原有 permissions 等全部配置不丢失；无 CLI 且无配置时跳过不新建目录）
export async function syncClaudeCodeSettings(spec, mode = 'apply', options = {}) {
  if (!options.allowIsolatedTest) {
    assertNotIsolatedHostMutation(`syncClaudeCodeSettings:${mode}`);
  }
  const targetHome = options.homeDir || os.homedir();
  const pathEnv = options.pathEnv !== undefined ? options.pathEnv : (process.env.PATH || '');
  const settingsPath = path.join(targetHome, '.claude', 'settings.json');
  const installed = detectClaudeCliInstalled({ homeDir: targetHome, pathEnv });
  const settingsExists = fs.existsSync(settingsPath);

  if (!installed && !settingsExists) {
    return { skipped: true, reason: 'CLI_NOT_INSTALLED' };
  }
  if (mode === 'restore' && !settingsExists) {
    return { skipped: true, reason: 'SETTINGS_NOT_FOUND' };
  }

  const dir = path.dirname(settingsPath);
  await fsp.mkdir(dir, { recursive: true });
  let obj = {};
  try {
    if (settingsExists) {
      obj = JSON.parse(await fsp.readFile(settingsPath, 'utf8')) || {};
    }
  } catch {}

  if (mode === 'restore') {
    if (obj.env && typeof obj.env === 'object') {
      for (const k of HERMES_CLI_ENV_KEYS) delete obj.env[k];
      if (Object.keys(obj.env).length === 0) delete obj.env;
    }
  } else {
    obj.env = {
      ...(obj.env || {}),
      HTTPS_PROXY: `http://127.0.0.1:${MIXED_PORT}`,
      HTTP_PROXY: `http://127.0.0.1:${MIXED_PORT}`,
      NO_PROXY: '127.0.0.1,localhost,::1',
      LANG: spec.posixLang,
      LC_ALL: spec.posixLang,
      TZ: spec.tz
    };
  }
  await fsp.writeFile(settingsPath, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  return { skipped: false, path: settingsPath };
}

async function applyBrowserAndAppLocaleShield(spec, includeGlobalOsLang = true) {
  assertNotIsolatedHostMutation('applyBrowserAndAppLocaleShield');
  const tasks = [];

  // 1. 修复浏览器独立 AppleLanguages 覆盖（解决全局改了英文但 Chrome 仍发 zh-Hans 的核心漏洞）+ WebRTC + 物理定位封锁
  for (const b of BROWSER_TARGETS) {
    if (!fs.existsSync(b.app)) continue;
    tasks.push(
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'AppleLanguages', '-array', ...spec.appleLangs]),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'AppleLocale', '-string', spec.appleLocale]),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'ForcedLanguages', '-array', spec.browserLang]),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'WebRtcIPHandling', '-string', 'disable_non_proxied_udp']),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'WebRtcLocalhostIpHandling', '-string', 'default_public_interface_only']),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'DefaultGeolocationSetting', '-int', '2']),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'DnsOverHttpsMode', '-string', 'off']),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'QuicAllowed', '-bool', 'false'])
    );
  }

  // 2. 桌面 AI 客户端语言与 Locale 同步
  for (const a of AI_DESKTOP_TARGETS) {
    if (!fs.existsSync(a.app)) continue;
    tasks.push(
      runQuiet('/usr/bin/defaults', ['write', a.domain, 'AppleLanguages', '-array', ...spec.appleLangs]),
      runQuiet('/usr/bin/defaults', ['write', a.domain, 'AppleLocale', '-string', spec.appleLocale])
    );
  }

  // 3. 全机系统级语言与国家区域码（消除 en_CN 假英文特征）
  if (includeGlobalOsLang) {
    tasks.push(
      runQuiet('/usr/bin/defaults', ['write', '-g', 'AppleLanguages', '-array', ...spec.appleLangs]),
      runQuiet('/usr/bin/defaults', ['write', '-g', 'AppleLocale', '-string', spec.appleLocale])
    );
  }

  await Promise.all(tasks);
}

async function applyRootTzAndIpv6({ targetTz, disableIpv6, snap }) {
  assertNotIsolatedHostMutation('applyRootTzAndIpv6');
  if (!/^[A-Za-z_]+\/[A-Za-z_]+$/.test(targetTz)) throw new Error('非法的时区标识符');
  const zoneFile = `/var/db/timezone/zoneinfo/${targetTz}`;
  if (!fs.existsSync(zoneFile)) throw new Error(`系统缺少时区文件: ${targetTz}`);

  const needTz = snap.systemTz !== targetTz;
  const needAutoTzOff = !snap.autoTzOff && !isMainlandChinaTz(targetTz);
  const needIpv6 = disableIpv6 && !snap.ipv6Off;

  if (!needTz && !needAutoTzOff && !needIpv6) return { promptedRoot: false };

  const cmds = [];
  if (!isMainlandChinaTz(targetTz)) {
    cmds.push('/usr/bin/defaults write /Library/Preferences/com.apple.timezone.auto Active -bool false');
  }
  if (needTz) {
    cmds.push(
      `/bin/ln -sf ${zoneFile} /etc/localtime`,
      `/usr/sbin/systemsetup -settimezone ${targetTz} >/dev/null 2>&1 || true`,
      '/usr/bin/killall -HUP timed >/dev/null 2>&1 || true',
      '/usr/bin/notifyutil -p com.apple.system.timezone >/dev/null 2>&1 || true'
    );
  }
  if (needIpv6) {
    const hwServices = await listHardwareNetworkServices();
    for (const svc of hwServices) {
      const safeSvc = svc.replace(/(["\\$`])/g, '\\$1');
      cmds.push(`/usr/sbin/networksetup -setv6off \\"${safeSvc}\\" >/dev/null 2>&1 || true`);
    }
  }

  if (cmds.length > 0) {
    await execFileAsync(
      '/usr/bin/osascript',
      ['-e', `do shell script "${cmds.join('; ')}" with administrator privileges`],
      { timeout: 60000 }
    );
  }
  return { promptedRoot: true };
}

// 一键全量当地移居（六步原子时序：先断流静默 -> 锁定单出口与同国 DNS -> 语言/Locale/WebRTC/定位 -> 终端环境 -> 系统时区与 IPv6 -> 时钟与十维总检）
export async function executeAtomicTeleport({
  regionKey = 'us',
  includeGlobalOsLang = true,
  currentSnap,
  onSilentCutConnections,
  onSwitchAndReloadRoutes
}) {
  assertNotIsolatedHostMutation('executeAtomicTeleport');
  const target = ['us', 'us2', 'tw', 'jp'].includes(regionKey) ? regionKey : 'us';
  const spec = REGION_SPECS[target];

  // Step 1: 先完成路由配置预检、提交、回读与落盘，确认生效后再静默切断旧活跃连接，绝不在提交失败前断流
  if (onSwitchAndReloadRoutes) await onSwitchAndReloadRoutes(target);
  if (onSilentCutConnections) await onSilentCutConnections();

  // Step 2 & 3: 同步浏览器/桌面客户端/全机语言与区域码 + WebRTC + 物理定位封锁 + Claude Code 终端环境
  await Promise.all([
    applyBrowserAndAppLocaleShield(spec, includeGlobalOsLang),
    syncClaudeCodeSettings(spec, 'apply')
  ]);

  // Step 4: 对齐系统时区 + 关闭自动位置时区 + 关闭网卡 IPv6（若已对齐则 0 弹窗）
  await applyRootTzAndIpv6({ targetTz: spec.tz, disableIpv6: true, snap: currentSnap });

  // Step 5: 校验 UTC 时钟误差并刷新完整系统快照
  const skew = await measureUtcClockSkewSec();
  const nextSnap = await captureSystemSnapshot(skew);
  return { ok: true, region: target, spec, snapshot: nextSnap };
}

// 一键回国还原（恢复东八区北京时间、中文语言与 zh_CN 区域、清理终端覆盖）
export async function executeRestoreHome({ currentSnap }) {
  assertNotIsolatedHostMutation('executeRestoreHome');
  const tasks = [];
  for (const b of BROWSER_TARGETS) {
    if (!fs.existsSync(b.app)) continue;
    tasks.push(
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'AppleLanguages', '-array', ...HOME_CN_SPEC.appleLangs]),
      runQuiet('/usr/bin/defaults', ['write', b.domain, 'AppleLocale', '-string', HOME_CN_SPEC.appleLocale]),
      runQuiet('/usr/bin/defaults', ['delete', b.domain, 'ForcedLanguages']),
      runQuiet('/usr/bin/defaults', ['delete', b.domain, 'DefaultGeolocationSetting']),
      runQuiet('/usr/bin/defaults', ['delete', b.domain, 'DnsOverHttpsMode']),
      runQuiet('/usr/bin/defaults', ['delete', b.domain, 'QuicAllowed'])
    );
  }
  for (const a of AI_DESKTOP_TARGETS) {
    if (!fs.existsSync(a.app)) continue;
    tasks.push(
      runQuiet('/usr/bin/defaults', ['write', a.domain, 'AppleLanguages', '-array', ...HOME_CN_SPEC.appleLangs]),
      runQuiet('/usr/bin/defaults', ['write', a.domain, 'AppleLocale', '-string', HOME_CN_SPEC.appleLocale])
    );
  }
  tasks.push(
    runQuiet('/usr/bin/defaults', ['write', '-g', 'AppleLanguages', '-array', ...HOME_CN_SPEC.appleLangs]),
    runQuiet('/usr/bin/defaults', ['write', '-g', 'AppleLocale', '-string', HOME_CN_SPEC.appleLocale]),
    syncClaudeCodeSettings(HOME_CN_SPEC, 'restore')
  );
  await Promise.all(tasks);

  await applyRootTzAndIpv6({ targetTz: HOME_CN_SPEC.tz, disableIpv6: false, snap: currentSnap });
  const nextSnap = await captureSystemSnapshot(currentSnap.clockSkewSec);
  return { ok: true, snapshot: nextSnap };
}

// 一键启动「当地纯净浏览器专舱」（物理隔离国内日常 Cookie/扩展 + Chromium 底层硬锁端口防 DNS/TCP 漏包）
export function launchCleanChromeCapsule({ regionKey = 'us', dataDir, targetUrl = 'https://claude.ai/' }) {
  assertNotIsolatedHostMutation('launchCleanChromeCapsule');
  const chromeBin = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!fs.existsSync(chromeBin)) {
    throw new Error('未检测到 Google Chrome.app，请先安装 Chrome');
  }
  const spec = REGION_SPECS[regionKey] || REGION_SPECS.us;
  const profileDir = path.join(dataDir, 'capsules', `chrome-${spec.id}`);
  fs.mkdirSync(profileDir, { recursive: true });

  const args = [
    `--user-data-dir=${profileDir}`,
    `--proxy-server=http://127.0.0.1:${MIXED_PORT}`,
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    `--lang=${spec.browserLang}`,
    `--accept-lang=${spec.acceptLang}`,
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-quic',
    '--disable-ipv6',
    '--no-first-run',
    '--no-default-browser-check',
    targetUrl
  ];

  const child = spawn(chromeBin, args, {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      TZ: spec.tz,
      LANG: spec.posixLang,
      LC_ALL: spec.posixLang
    }
  });
  child.unref();
  return { ok: true, region: spec.id, lang: spec.browserLang, profileDir, url: targetUrl };
}
