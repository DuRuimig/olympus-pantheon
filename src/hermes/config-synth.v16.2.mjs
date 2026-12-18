// HERMES v16.2 Candidate — Dynamic Manifest Synthesizer with Proxy Field Migration & Zero-Shadow Guarantee

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { rebuildAndVerifyConfig, analyzeTotalShadowing, simulateFirstMatch } from './schema-sanitizer.mjs';

const execFileAsync = promisify(execFile);
export const SUB_TTL_MS = 5 * 60 * 1000;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MANIFEST_PATH = path.join(__dirname, 'rules-manifest.v16.2.json');

const REGION_KEYS = ['us', 'tw', 'jp', 'hk', 'us2'];
const PROBE_PORTS = { us: 17901, jp: 17902, tw: 17903, hk: 17904, us2: 17905 };
const REGION_TRANSIT_MAP = {
  us: { code: 'US', transit: '🇺🇲 美国中转', land: '🇺🇲 美国落地' },
  us2: { code: 'US2', transit: '🇺🇲 美国中转', land: '🇺🇲 美国落地' },
  tw: { code: 'TW', transit: '🇭🇰 香港中转', land: '🇹🇼 台湾落地' },
  jp: { code: 'JP', transit: '🇯🇵 日本中转', land: '🇯🇵 日本落地' },
  hk: { code: 'HK', transit: '🇭🇰 香港中转', land: '🇭🇰 香港落地' }
};

const MULTI_LEVEL_SUFFIXES = new Set([
  'com.hk', 'net.hk', 'org.hk', 'edu.hk', 'co.jp', 'ne.jp', 'or.jp', 'ac.jp',
  'com.tw', 'org.tw', 'net.tw', 'edu.tw', 'com.sg', 'co.uk', 'org.uk', 'com.au',
  'workers.dev', 'pages.dev', 'github.io', 'vercel.app'
]);

export function extractRootDomain(host) {
  const srv = String(host || '').trim().toLowerCase().replace(/\.$/, '');
  if (srv && !/^\d+\.\d+\.\d+\.\d+$/.test(srv) && !srv.includes(':')) {
    const parts = srv.split('.').filter(Boolean);
    if (parts.length >= 3 && MULTI_LEVEL_SUFFIXES.has(parts.slice(-2).join('.'))) {
      return parts.slice(-3).join('.');
    }
    if (parts.length >= 2) return parts.slice(-2).join('.');
  }
  return null;
}

// Explicit proxy field normalizer/migrator with full audit ledger
export function migrateProxyFields(rawPx, { forceNoUdp = false, forceStrictTls = false, validTransitGroups = new Set() } = {}) {
  const px = structuredClone(rawPx);
  const ledger = { name: px.name, type: px.type, retained: [], migratedStripped: [], coerced: [] };

  // Known benign upstream subscription panel legacy noise on VLESS (e.g. V2Board emitting VMess fields alterId/cipher on VLESS)
  const KNOWN_BENIGN_LEGACY = {
    vless: new Set(['alterId', 'cipher']),
    hysteria2: new Set([]),
    ss: new Set([]),
    trojan: new Set([]),
    vmess: new Set([]),
    socks5: new Set([]),
    http: new Set([])
  };

  const stripSet = KNOWN_BENIGN_LEGACY[px.type];
  if (stripSet) {
    for (const k of Object.keys(px)) {
      if (stripSet.has(k)) {
        ledger.migratedStripped.push({ key: k, reason: 'legacy_panel_vmess_field_on_vless' });
        delete px[k];
      }
    }
  }

  if (px['dialer-proxy'] && !validTransitGroups.has(px['dialer-proxy'])) {
    ledger.migratedStripped.push({ key: 'dialer-proxy', reason: 'dangling_transit_group_removed' });
    delete px['dialer-proxy'];
  }

  if (forceNoUdp && px.udp !== false) {
    px.udp = false;
    ledger.coerced.push('udp=false');
  }
  if (forceStrictTls && px['skip-cert-verify'] === true) {
    px['skip-cert-verify'] = false;
    ledger.coerced.push('skip-cert-verify=false');
  }

  ledger.retained = Object.keys(px).sort();
  return { proxy: px, ledger };
}

function addAppRules(rules, appPaths, group, exact = false, existingAppCheck = (p) => fs.existsSync(p)) {
  for (const p of appPaths) {
    if (existingAppCheck(p)) {
      if (exact) rules.push(`PROCESS-PATH,${p},${group}`);
      else {
        const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const suffix = p.endsWith('.app') ? '/.*' : '.*';
        rules.push(`PROCESS-PATH-REGEX,^${escaped}${suffix},${group}`);
      }
    }
  }
}

export function synthesizeCandidateV16_2({
  state,
  vergePool = { proxies: [], groups: {} },
  subResolved = {},
  manifestPath = DEFAULT_MANIFEST_PATH,
  nic = 'en0',
  enableTun = true,
  existingAppCheck = (p) => fs.existsSync(p)
}) {
  // Always read manifest fresh from disk so hot-patched domain lists never regress on subsequent UI state updates!
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const migrationLedgers = [];
  const rawProxies = [];
  for (const rp of (vergePool.proxies || [])) {
    if (String(rp?.server || '').includes(':')) {
      migrationLedgers.push({
        name: rp.name,
        type: rp.type,
        retained: [],
        migratedStripped: [{ key: 'server', reason: 'ipv6_literal_node_excluded_under_ipv6_off_shield' }],
        coerced: []
      });
      continue;
    }
    rawProxies.push(rp);
  }
  const rawGroups = vergePool.groups || {};
  const proxyNames = new Set(rawProxies.map((p) => p.name).filter(Boolean));

  const pickValid = (gName, fb = []) => {
    const res = (rawGroups[gName] || []).filter((n) => proxyNames.has(n));
    return res.length > 0 ? res : fb;
  };

  const usTransit = pickValid('🇺🇲 美国中转');
  const jpTransit = pickValid('🇯🇵 日本中转');
  const hkTransit = pickValid('🇭🇰 香港中转');
  const validTransitGroups = new Set();
  if (usTransit.length) validTransitGroups.add('🇺🇲 美国中转');
  if (jpTransit.length) validTransitGroups.add('🇯🇵 日本中转');
  if (hkTransit.length) validTransitGroups.add('🇭🇰 香港中转');

  const transitDomains = new Set();
  const proxiesOut = [];

  for (const rp of rawProxies) {
    const { proxy, ledger } = migrateProxyFields(rp, { validTransitGroups });
    proxiesOut.push(proxy);
    migrationLedgers.push(ledger);
    if (!proxy['dialer-proxy']) {
      const rd = extractRootDomain(proxy.server);
      if (rd) transitDomains.add(rd);
    }
  }

  const strictKillSwitch = state.killSwitch !== false;
  const safeNic = /^en[0-9]{1,2}$/.test(String(nic || '')) ? String(nic) : 'en0';
  const trustedExits = {};
  const exitGroups = [];
  let us2Entry;

  for (const key of REGION_KEYS) {
    const spec = REGION_TRANSIT_MAP[key];
    const code = spec.code;
    const slotPxRaw = subResolved[key] || null;

    if (slotPxRaw) {
      const named = { ...slotPxRaw, name: slotPxRaw.name || `🔒 专线-${code}` };
      delete named['dialer-proxy'];
      if (key === 'us2' && named.type === 'vless') {
        named['interface-name'] = safeNic;
        if (isIPv4(named.server)) us2Entry = named.server;
      }
      if (named.tls && !named['client-fingerprint']) named['client-fingerprint'] = 'chrome';
      const { proxy, ledger } = migrateProxyFields(named, {
        forceNoUdp: true,
        forceStrictTls: true,
        validTransitGroups
      });
      if ((proxy.type === 'socks5' || proxy.type === 'http') && validTransitGroups.has(spec.transit)) {
        proxy['dialer-proxy'] = spec.transit;
        if (!ledger.retained.includes('dialer-proxy')) ledger.retained.push('dialer-proxy');
      } else {
        const rd = extractRootDomain(proxy.server);
        if (rd) transitDomains.add(rd);
      }
      proxiesOut.push(proxy);
      migrationLedgers.push(ledger);
      trustedExits[key] = { region: code, name: proxy.name, server: proxy.server, port: proxy.port, type: proxy.type };
      exitGroups.push({ name: `EXIT-${code}`, type: 'select', proxies: [proxy.name] });
    } else if (key === 'hk') {
      const hkFb = pickValid(spec.land, hkTransit);
      // Never fall back to DIRECT even for HK! Fail closed to REJECT if transit pool is completely empty.
      exitGroups.push(hkFb.length > 0
        ? { name: 'EXIT-HK', type: 'url-test', url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 45, proxies: hkFb }
        : { name: 'EXIT-HK', type: 'select', proxies: ['REJECT'] });
    } else if (strictKillSwitch || key === 'us2') {
      // CRITICAL P1 FIX: Under strictKillSwitch, unconfigured US/TW/JP slot MUST fail closed to REJECT (never datacenter fallback or DIRECT!)
      exitGroups.push({ name: `EXIT-${code}`, type: 'select', proxies: ['REJECT'] });
    } else {
      const fb = pickValid(spec.land, key === 'us' ? usTransit : (key === 'jp' ? jpTransit : hkTransit));
      exitGroups.push(fb.length > 0
        ? { name: `EXIT-${code}`, type: 'url-test', url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 45, proxies: fb }
        : { name: `EXIT-${code}`, type: 'select', proxies: ['REJECT'] });
    }
  }

  const videoProxies = [...hkTransit.slice(0, 2), ...jpTransit.slice(0, 2), ...usTransit.slice(0, 2)];
  const proxyGroups = [];
  if (usTransit.length) proxyGroups.push({ name: '🇺🇲 美国中转', type: 'url-test', url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 40, proxies: usTransit });
  if (jpTransit.length) proxyGroups.push({ name: '🇯🇵 日本中转', type: 'url-test', url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 40, proxies: jpTransit });
  if (hkTransit.length) proxyGroups.push({ name: '🇭🇰 香港中转', type: 'url-test', url: 'https://www.gstatic.com/generate_204', interval: 300, tolerance: 40, proxies: hkTransit });
  proxyGroups.push(...exitGroups);
  proxyGroups.push({
    name: '📺 高速视频池',
    type: videoProxies.length ? 'url-test' : 'select',
    ...(videoProxies.length ? { url: 'https://www.gstatic.com/generate_204', interval: 360, tolerance: 50, proxies: videoProxies } : { proxies: ['EXIT-HK'] })
  });

  const routes = state.routes || {};
  const baseAi = (routes.ai && routes.ai !== 'custom') ? routes.ai : (routes.claude || 'us');
  const pickChReg = (r) => (['us', 'us2', 'tw', 'jp'].includes(r) ? r : 'us');
  const chRegions = {
    'CH-claude': pickChReg(routes.claude || baseAi),
    'CH-gemini': pickChReg(routes.gemini || baseAi),
    'CH-openai': pickChReg(routes.openai || baseAi),
    'CH-ai-other': pickChReg(routes.otherAi || baseAi),
    'CH-daily': pickChReg(routes.daily && ['us', 'us2', 'tw', 'jp'].includes(routes.daily) ? routes.daily : (routes.claude || baseAi))
  };

  const buildExits = (sel) => {
    const t = `EXIT-${sel.toUpperCase()}`;
    if (strictKillSwitch) return [t];
    return [t, ...['us', 'tw', 'jp'].map((k) => `EXIT-${k.toUpperCase()}`).filter((x) => x !== t)];
  };

  for (const [chName, reg] of Object.entries(chRegions)) {
    proxyGroups.push({ name: chName, type: 'select', proxies: buildExits(reg) });
  }

  const rules = [
    'PROCESS-PATH-REGEX,^/Applications/TencentMeeting\\.app/.*,DIRECT',
    'AND,((NETWORK,UDP),(DST-PORT,443)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,8443)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,2053)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,2083)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,2087)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,2096)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,3478-3479)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,5349-5350)),REJECT',
    'AND,((NETWORK,UDP),(DST-PORT,19302-19309)),REJECT',
    'DOMAIN-SUFFIX,gs-loc.apple.com,REJECT',
    'IP-CIDR6,::/0,REJECT,no-resolve',
    ...(us2Entry ? [`IP-CIDR,${us2Entry}/32,DIRECT,no-resolve`] : []),
    'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
    'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
    'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
    'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve'
  ];

  // Dedup transitDomains against directCnDomains
  const directSet = new Set(manifest.directCnDomains.map((d) => d.toLowerCase()));
  for (const td of [...transitDomains].sort()) {
    if (!directSet.has(td.toLowerCase())) rules.push(`DOMAIN-SUFFIX,${td},DIRECT`);
  }
  for (const d of manifest.directCnDomains) rules.push(`DOMAIN-SUFFIX,${d},DIRECT`);

  // Step 2.5 Custom Rules
  const CUSTOM_TARGET_MAP = {
    claude: 'CH-claude', gemini: 'CH-gemini', openai: 'CH-openai',
    otherAi: 'CH-ai-other', daily: 'CH-daily', direct: 'DIRECT', reject: 'REJECT'
  };
  const ALLOWED_RULE_TYPES = new Set(['DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'DOMAIN', 'PROCESS-NAME', 'IP-CIDR']);
  for (const cr of (state.customRules || [])) {
    if (!cr?.pattern) continue;
    const rType = ALLOWED_RULE_TYPES.has(cr.type) ? cr.type : 'DOMAIN-SUFFIX';
    const pat = String(cr.pattern).trim().replace(/,/g, '');
    const grp = CUSTOM_TARGET_MAP[cr.target] || 'CH-claude';
    if (!pat) continue;
    if (rType === 'IP-CIDR') rules.push(`IP-CIDR,${pat.includes('/') ? pat : `${pat}/32`},${grp},no-resolve`);
    else rules.push(`${rType},${pat},${grp}`);
  }

  // Step 3 Claude Lock
  const home = os.homedir();
  addAppRules(rules, ['/Applications/Claude.app', '/Applications/Claude Science.app'], 'CH-claude', false, existingAppCheck);
  addAppRules(rules, [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'], 'CH-claude', true, existingAppCheck);
  for (const d of manifest.claudeDomains) rules.push(`DOMAIN-SUFFIX,${d},CH-claude`);
  for (const c of manifest.claudeStrictCidrs) rules.push(`IP-CIDR,${c},CH-claude,no-resolve`);

  // Step 3.5 Narrowed Offload (exact hosts + zero-parent-cookie independent suffixes)
  const activeOffloadSuffixes = new Set();
  if (state.videoOffload !== false) {
    for (const h of manifest.staticBulkOffloadExactHosts) {
      rules.push(`DOMAIN,${h},📺 高速视频池`);
    }
    for (const d of manifest.staticBulkOffloadSuffixes) {
      activeOffloadSuffixes.add(d.toLowerCase());
      rules.push(`DOMAIN-SUFFIX,${d},📺 高速视频池`);
    }
  }
  for (const c of manifest.cloudflareEdgeCidrs) rules.push(`IP-CIDR,${c},CH-claude,no-resolve`);

  // Step 4 Gemini
  addAppRules(rules, [
    '/Applications/Antigravity.app',
    '/Applications/Antigravity Tools.app',
    '/Applications/AIStudio2API.app',
    '/Applications/Gemini-Web2API.app',
    path.join(home, 'Library/Application Support/AIStudio2API/runtime/camoufox')
  ], 'CH-gemini', false, existingAppCheck);
  for (const d of manifest.geminiDomains) rules.push(`DOMAIN-SUFFIX,${d},CH-gemini`);

  // Step 5 OpenAI
  addAppRules(rules, ['/Applications/ChatGPT.app', '/Applications/ChatGPT Classic.app'], 'CH-openai', false, existingAppCheck);
  addAppRules(rules, [path.join(home, '.local/bin/codex'), '/opt/homebrew/bin/codex', '/usr/local/bin/codex'], 'CH-openai', true, existingAppCheck);
  for (const d of manifest.openaiDomains) rules.push(`DOMAIN-SUFFIX,${d},CH-openai`);

  // Step 6 Other AI
  addAppRules(rules, ['/Applications/Cursor.app'], 'CH-ai-other', false, existingAppCheck);
  for (const d of manifest.otherAiDomains) rules.push(`DOMAIN-SUFFIX,${d},CH-ai-other`);
  rules.push('GEOSITE,category-ai-!cn,CH-ai-other');

  // Step 7 Overseas Dev Daily (dynamically excluding currently active offload suffixes so Total Shadowing == 0!)
  // Note: docker.io is NOT in activeOffloadSuffixes (only exact DOMAIN,registry-1.docker.io was added), so DOMAIN-SUFFIX,docker.io stays active for auth.docker.io / index.docker.io!
  const coveredSuffixes = new Set([
    ...directSet,
    ...manifest.claudeDomains.map((x) => x.toLowerCase()),
    ...activeOffloadSuffixes,
    ...manifest.geminiDomains.map((x) => x.toLowerCase()),
    ...manifest.openaiDomains.map((x) => x.toLowerCase()),
    ...manifest.otherAiDomains.map((x) => x.toLowerCase())
  ]);
  const isCoveredBySuffix = (dom) => {
    const low = dom.toLowerCase();
    for (const s of coveredSuffixes) {
      if (low === s || low.endsWith(`.${s}`)) return true;
    }
    return false;
  };
  for (const d of manifest.overseasDevDailyDomains) {
    if (!isCoveredBySuffix(d)) {
      rules.push(`DOMAIN-SUFFIX,${d},CH-daily`);
      coveredSuffixes.add(d.toLowerCase());
    }
  }

  rules.push('GEOSITE,private,DIRECT', 'GEOSITE,cn,DIRECT', 'GEOIP,CN,DIRECT,no-resolve', 'MATCH,CH-daily');

  const primaryAiExit = `EXIT-${chRegions['CH-claude'].toUpperCase()}`;
  const rawCandidate = {
    'mixed-port': 17897,
    'bind-address': '127.0.0.1',
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'silent',
    ipv6: false,
    'geodata-loader': 'memconservative',
    'unified-delay': true,
    'tcp-concurrent': true,
    'keep-alive-interval': 15,
    'find-process-mode': 'strict',
    'interface-name': safeNic,
    'external-controller': '127.0.0.1:17891',
    profile: { 'store-selected': false, 'store-fake-ip': false },
    sniffer: {
      enable: true,
      'parse-pure-ip': true,
      'skip-domain': ['Mijia Cloud', '+.push.apple.com'],
      sniff: { TLS: { ports: [443, 8443] }, HTTP: { ports: [80] } }
    },
    listeners: REGION_KEYS.map((k) => ({
      name: `probe-${k}`, type: 'mixed', port: PROBE_PORTS[k], listen: '127.0.0.1', proxy: `EXIT-${k.toUpperCase()}`
    })),
    tun: enableTun ? {
      enable: true, stack: 'gvisor', 'auto-route': true, 'strict-route': true,
      'auto-detect-interface': true, 'dns-hijack': ['any:53', 'tcp://any:53'], mtu: 1500
    } : { enable: false },
    dns: {
      enable: true, ipv6: false, 'enhanced-mode': 'fake-ip', 'fake-ip-range': '198.18.0.1/16',
      'fake-ip-filter': [
        '*.lan', '*.local', '*.localhost', '+.msftconnecttest.com',
        'captive.apple.com', 'localhost.ptlogin2.qq.com', '+.ts.net',
        'time.apple.com', '+.push.apple.com', '+.ntp.org',
        '+.meeting.tencent.com', '+.prtc.tencent.com', '+.voovmeeting.com',
        ...[...transitDomains].sort().map((d) => `+.${d}`)
      ],
      'default-nameserver': ['223.5.5.5', '119.29.29.29'],
      'proxy-server-nameserver': ['https://223.5.5.5/dns-query', 'https://1.12.12.12/dns-query'],
      nameserver: [`https://1.1.1.1/dns-query#${primaryAiExit}`, `https://8.8.8.8/dns-query#${primaryAiExit}`],
      'nameserver-policy': { 'geosite:cn,private': ['https://223.5.5.5/dns-query', 'https://1.12.12.12/dns-query'] }
    },
    proxies: proxiesOut,
    'proxy-groups': proxyGroups,
    rules
  };

  // Run full constructive allowlist + strict exit identity check + zero shadowing + exact-channel first-match suite
  const verified = rebuildAndVerifyConfig(JSON.stringify(rawCandidate), {
    trustedExits,
    strictKillSwitch,
    expectedChannelRegions: chRegions
  });

  const shadowReport = analyzeTotalShadowing(verified.rebuilt.rules);
  if (shadowReport.totalShadowedCount > 0) {
    throw new Error(`EX_DATAERR: total shadowing count ${shadowReport.totalShadowedCount} > 0`);
  }

  // Exact channel first-match anti-ban assertions (covers customRules override attacks too!)
  const mandatoryVectors = [
    [{ host: 'claude.ai' }, 'CH-claude'],
    [{ host: 'api.anthropic.com' }, 'CH-claude'],
    [{ ip: '1.1.1.1' }, 'CH-claude'],
    [{ host: 'challenges.cloudflare.com' }, 'CH-claude'],
    [{ host: 'stripe.com' }, 'CH-claude'],
    [{ host: 'ip.net.coffee' }, 'CH-claude'],
    [{ host: 'accounts.google.com' }, 'CH-gemini'],
    [{ host: 'gemini.google.com' }, 'CH-gemini'],
    [{ host: 'chatgpt.com' }, 'CH-openai']
  ];
  for (const [probe, expectedChannel] of mandatoryVectors) {
    const hit = simulateFirstMatch(verified.rebuilt.rules, probe);
    if (hit.target !== expectedChannel) {
      throw new Error(`EX_DATAERR: anti-ban vector ${JSON.stringify(probe)} expected exact channel "${expectedChannel}", got "${hit.target}" via "${hit.rule}"`);
    }
  }

  return {
    synthEpoch: manifest.synthEpoch,
    policyVersion: manifest.policyVersion,
    ...verified,
    trustedExits,
    migrationLedgers,
    shadowReport
  };
}

function parseYamlFirstProxyViaStdin(bodyText, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      '/usr/bin/python3',
      ['-c', 'import sys,yaml,json; d=yaml.safe_load(sys.stdin.read()) or {}; p=(d.get("proxies") or [None])[0]; print(json.dumps(p))'],
      { stdio: ['pipe', 'pipe', 'pipe'] }
    );
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error('python3 yaml parse timeout'));
    }, timeoutMs);
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(err || `exit ${code}`));
      try { resolve(JSON.parse(out.trim())); } catch (e) { reject(e); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(bodyText, 'utf8');
  });
}

async function fetchSubHeadersAndBody(url) {
  const attempts = [
    ['--noproxy', '*', '-s', '-L', '-D', '/dev/stderr', '--max-time', '7', '-A', 'clash.meta/1.18.0', url],
    ['-s', '-L', '-D', '/dev/stderr', '--max-time', '8', '-A', 'clash.meta/1.18.0', url]
  ];
  for (const args of attempts) {
    try {
      const { stdout, stderr } = await execFileAsync('/usr/bin/curl', args, {
        timeout: 9000,
        maxBuffer: 2 * 1024 * 1024
      });
      if (stdout && stdout.trim().length > 10) {
        return { hdrText: stderr || '', bodyText: stdout };
      }
    } catch {}
  }
  return null;
}

function parseSubscriptionUserinfo(hdrText, now) {
  const matches = [...String(hdrText || '').matchAll(/^subscription-userinfo:\s*(.+)$/gim)];
  if (!matches.length) return null;
  const userinfo = matches[matches.length - 1][1].trim();
  const kv = Object.fromEntries(
    userinfo.split(';').map((s) => s.trim().split('=')).filter((a) => a.length === 2)
  );
  const up = Number(kv.upload || 0);
  const down = Number(kv.download || 0);
  const total = Number(kv.total || 0);
  const exp = Number(kv.expire || 0);
  if (!(total > 0)) return null;
  const usedBytes = Math.max(0, up + down);
  const remainBytes = Math.max(0, total - usedBytes);
  return {
    usedGb: Number((usedBytes / (1024 ** 3)).toFixed(2)),
    remainGb: Number((remainBytes / (1024 ** 3)).toFixed(2)),
    totalGb: Number((total / (1024 ** 3)).toFixed(2)),
    expireAt: exp > 0 ? new Date(exp * 1000).toISOString().slice(0, 10) : '',
    fetchedAtMs: now
  };
}

async function resolveSubSlot(slotId, subUrl, subCache, dataDir, { force = false } = {}) {
  const url = String(subUrl || '').trim();
  if (!url) return null;
  const now = Date.now();
  const entry = subCache[slotId];
  if (!force && entry && entry.subUrl === url && entry.proxy && (now - Number(entry.fetchedAtMs || (entry.fetchedAt || 0) * 1000) < SUB_TTL_MS)) {
    return entry;
  }
  try {
    const fetched = await fetchSubHeadersAndBody(url);
    if (!fetched) return entry || null;
    const { hdrText, bodyText } = fetched;
    const quota = parseSubscriptionUserinfo(hdrText, now);
    let firstProxy = null;
    try {
      const j = JSON.parse(bodyText);
      if (Array.isArray(j.proxies) && j.proxies[0]) firstProxy = j.proxies[0];
    } catch {
      try {
        firstProxy = await parseYamlFirstProxyViaStdin(bodyText, 4000);
      } catch {
        firstProxy = entry?.subUrl === url ? entry.proxy : null;
      }
    }
    if (firstProxy && typeof firstProxy === 'object') {
      const fresh = {
        subUrl: url,
        fetchedAt: Math.floor(now / 1000),
        fetchedAtMs: now,
        proxy: firstProxy,
        quota: quota || entry?.quota || null
      };
      subCache[slotId] = fresh;
      if (dataDir) {
        fs.writeFileSync(path.join(dataDir, 'sub-cache.json'), JSON.stringify(subCache, null, 2), 'utf8');
      }
      return fresh;
    }
  } catch {}
  return entry || null;
}

export async function refreshSubQuotas({ state, subCache, dataDir, slotIds = null, force = false } = {}) {
  const targets = Array.isArray(slotIds) && slotIds.length > 0 ? slotIds : REGION_KEYS;
  let updated = false;
  await Promise.all(
    targets.map(async (k) => {
      const slot = state?.slots?.[k];
      if (!slot?.configured) return;
      const proto = String(slot.protocol || '').toLowerCase().trim();
      if (proto !== 'sub' && !slot.subUrl) return;
      const prevTs = Number(subCache?.[k]?.fetchedAtMs || 0);
      const res = await resolveSubSlot(k, slot.subUrl, subCache, dataDir, { force });
      if (res && Number(res.fetchedAtMs || 0) !== prevTs) {
        updated = true;
      }
    })
  );
  return updated;
}
