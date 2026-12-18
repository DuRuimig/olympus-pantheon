// HERMES v16.2 Candidate — Constructive Schema Allowlist, Graph & Rule Verifier
// Fail-closed: rejects duplicate JSON keys, unknown keys, file-reading keys, private/loopback SSRF servers,
// untrusted strict exits, total rule shadowing, and first-match regressions.

import crypto from 'node:crypto';
import dns from 'node:dns/promises';

export const SECRET_PLACEHOLDER = '__GUARD_INJECTED_SECRET__';
export const MAX_CANDIDATE_BYTES = 262144;

const ALLOWED_TOP_KEYS = new Set([
  'mixed-port', 'bind-address', 'allow-lan', 'mode', 'log-level', 'ipv6',
  'geodata-loader', 'unified-delay', 'tcp-concurrent', 'keep-alive-interval',
  'find-process-mode', 'interface-name', 'external-controller', 'secret',
  'profile', 'sniffer', 'listeners', 'tun', 'dns', 'proxies', 'proxy-groups', 'rules'
]);

const ALLOWED_GROUPS = new Set([
  '🇺🇲 美国中转', '🇯🇵 日本中转', '🇭🇰 香港中转',
  '🇺🇲 美国落地', '🇯🇵 日本落地', '🇹🇼 台湾落地', '🇭🇰 香港落地',
  'EXIT-US', 'EXIT-US2', 'EXIT-TW', 'EXIT-JP', 'EXIT-HK',
  '📺 高速视频池',
  'CH-claude', 'CH-gemini', 'CH-openai', 'CH-ai-other', 'CH-daily'
]);

const ALLOWED_RULE_TARGETS = new Set([
  'CH-claude', 'CH-gemini', 'CH-openai', 'CH-ai-other', 'CH-daily',
  '📺 高速视频池', 'DIRECT', 'REJECT'
]);

const TRANSIT_GROUPS = new Set(['🇺🇲 美国中转', '🇯🇵 日本中转', '🇭🇰 香港中转']);

const PROXY_COMMON_KEYS = new Set(['name', 'type', 'server', 'port', 'udp', 'dialer-proxy']);
const PROXY_TYPE_KEYS = {
  vless: new Set([
    ...PROXY_COMMON_KEYS, 'interface-name', 'uuid', 'tls', 'skip-cert-verify', 'network',
    'servername', 'flow', 'encryption', 'client-fingerprint',
    'reality-opts', 'ws-opts', 'grpc-opts'
  ]),
  hysteria2: new Set([
    ...PROXY_COMMON_KEYS, 'ports', 'password', 'up', 'down', 'obfs', 'obfs-password',
    'sni', 'skip-cert-verify', 'alpn', 'udp-mtu', 'client-fingerprint',
    'initial-stream-receive-window', 'max-stream-receive-window',
    'initial-connection-receive-window', 'max-connection-receive-window'
  ]),
  ss: new Set([...PROXY_COMMON_KEYS, 'cipher', 'password']),
  trojan: new Set([
    ...PROXY_COMMON_KEYS, 'password', 'sni', 'skip-cert-verify', 'network',
    'client-fingerprint', 'ws-opts', 'grpc-opts', 'alpn'
  ]),
  vmess: new Set([
    ...PROXY_COMMON_KEYS, 'uuid', 'alterId', 'cipher', 'tls', 'skip-cert-verify',
    'servername', 'network', 'client-fingerprint', 'ws-opts', 'grpc-opts'
  ]),
  socks5: new Set([...PROXY_COMMON_KEYS, 'username', 'password', 'tls', 'skip-cert-verify']),
  http: new Set([...PROXY_COMMON_KEYS, 'username', 'password', 'tls', 'skip-cert-verify'])
};

// Strict recursive JSON parser detecting duplicate keys at any depth and bounding depth <= 8
export function parseStrictJson(rawText) {
  if (typeof rawText !== 'string') throw new Error('EX_DATAERR: candidate must be UTF-8 string');
  const byteLen = Buffer.byteLength(rawText, 'utf8');
  if (byteLen < 40 || byteLen > MAX_CANDIDATE_BYTES) {
    throw new Error(`EX_DATAERR: candidate size ${byteLen} out of bounds [40, ${MAX_CANDIDATE_BYTES}]`);
  }
  let idx = 0;
  const len = rawText.length;
  const skipWs = () => { while (idx < len && /\s/.test(rawText[idx])) idx++; };

  function parseValue(depth) {
    if (depth > 8) throw new Error('EX_DATAERR: JSON nesting depth exceeds 8');
    skipWs();
    if (idx >= len) throw new Error('EX_DATAERR: unexpected EOF');
    const ch = rawText[idx];
    if (ch === '{') return parseObject(depth + 1);
    if (ch === '[') return parseArray(depth + 1);
    if (ch === '"') return parseString();
    if (ch === 't' && rawText.slice(idx, idx + 4) === 'true') { idx += 4; return true; }
    if (ch === 'f' && rawText.slice(idx, idx + 5) === 'false') { idx += 5; return false; }
    if (ch === 'n' && rawText.slice(idx, idx + 4) === 'null') { idx += 4; return null; }
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
    throw new Error(`EX_DATAERR: invalid token at pos ${idx}`);
  }

  function parseString() {
    const start = idx;
    idx++; // skip "
    while (idx < len) {
      const c = rawText[idx];
      if (c === '\\') { idx += 2; continue; }
      if (c === '"') { idx++; return JSON.parse(rawText.slice(start, idx)); }
      idx++;
    }
    throw new Error('EX_DATAERR: unterminated string');
  }

  function parseNumber() {
    const m = rawText.slice(idx).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (!m) throw new Error(`EX_DATAERR: invalid number at pos ${idx}`);
    idx += m[0].length;
    return Number(m[0]);
  }

  function parseArray(depth) {
    idx++; // [
    const arr = [];
    skipWs();
    if (rawText[idx] === ']') { idx++; return arr; }
    while (idx < len) {
      arr.push(parseValue(depth));
      skipWs();
      if (rawText[idx] === ',') { idx++; continue; }
      if (rawText[idx] === ']') { idx++; return arr; }
      throw new Error(`EX_DATAERR: expected , or ] at pos ${idx}`);
    }
    throw new Error('EX_DATAERR: unterminated array');
  }

  function parseObject(depth) {
    idx++; // {
    const obj = Object.create(null);
    const seen = new Set();
    skipWs();
    if (rawText[idx] === '}') { idx++; return Object.assign({}, obj); }
    while (idx < len) {
      skipWs();
      if (rawText[idx] !== '"') throw new Error(`EX_DATAERR: expected string key at pos ${idx}`);
      const key = parseString();
      if (seen.has(key)) throw new Error(`EX_DATAERR: duplicate JSON key "${key}"`);
      seen.add(key);
      skipWs();
      if (rawText[idx] !== ':') throw new Error(`EX_DATAERR: expected : after "${key}"`);
      idx++;
      obj[key] = parseValue(depth);
      skipWs();
      if (rawText[idx] === ',') { idx++; continue; }
      if (rawText[idx] === '}') { idx++; return Object.assign({}, obj); }
      throw new Error(`EX_DATAERR: expected , or } after "${key}"`);
    }
    throw new Error('EX_DATAERR: unterminated object');
  }

  const root = parseValue(0);
  skipWs();
  if (idx !== len) throw new Error('EX_DATAERR: trailing bytes after JSON root');
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('EX_DATAERR: root must be JSON object');
  }
  return root;
}

function assertExactAllowedKeys(obj, allowedSet, ctx) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`EX_DATAERR: ${ctx} must be object`);
  }
  for (const k of Object.keys(obj)) {
    if (!allowedSet.has(k)) {
      throw new Error(`EX_DATAERR: forbidden/unknown key "${k}" in ${ctx}`);
    }
  }
}

export function isPrivateOrReservedIpv4(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x < 0 || x > 255)) return true;
  const [a, b] = o;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Fake-IP / benchmark
  if (a >= 224) return true;
  return false;
}

function validateServerAddress(srv, ctx) {
  if (typeof srv !== 'string' || srv.length < 3 || srv.length > 253) {
    throw new Error(`EX_DATAERR: invalid server in ${ctx}`);
  }
  const s = srv.trim().toLowerCase();
  if (s.includes(':') || s.startsWith('[')) {
    throw new Error(`EX_DATAERR: IPv6 literal forbidden in ${ctx}`);
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) {
    if (isPrivateOrReservedIpv4(s)) {
      throw new Error(`EX_DATAERR: private/loopback IPv4 server "${s}" forbidden in ${ctx}`);
    }
    return s;
  }
  if (s === 'localhost' || /\.(local|lan|localhost|internal|home|arpa)$/.test(s)) {
    throw new Error(`EX_DATAERR: local/reserved hostname "${s}" forbidden in ${ctx}`);
  }
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(s)) {
    throw new Error(`EX_DATAERR: malformed hostname "${s}" in ${ctx}`);
  }
  return srv.trim();
}

export async function auditProxyServersDnsPublic(proxies, resolverFn = dns.resolve4) {
  const report = [];
  const hosts = [...new Set(proxies.map((p) => p.server).filter((s) => !/^\d+\.\d+\.\d+\.\d+$/.test(s)))];
  for (const h of hosts) {
    try {
      const addrs = await resolverFn(h);
      for (const ip of addrs) {
        if (isPrivateOrReservedIpv4(ip)) {
          throw new Error(`EX_DATAERR: proxy server "${h}" resolved to non-public IP ${ip}`);
        }
      }
      report.push({ host: h, status: 'public_verified', count: addrs.length });
    } catch (err) {
      if (String(err?.message || '').startsWith('EX_DATAERR:')) throw err;
      report.push({ host: h, status: 'unresolvable_offline_or_remote_only', code: err?.code || 'ERR' });
    }
  }
  return report;
}

function rebuildProxy(p, idx) {
  const ctx = `proxies[${idx}]`;
  if (!p || typeof p !== 'object') throw new Error(`EX_DATAERR: ${ctx} not object`);
  const type = p.type;
  const allowed = PROXY_TYPE_KEYS[type];
  if (!allowed) throw new Error(`EX_DATAERR: unsupported proxy type "${type}" in ${ctx}`);
  assertExactAllowedKeys(p, allowed, `${ctx}(${type})`);

  if (typeof p.name !== 'string' || p.name.length < 1 || p.name.length > 64 || /[\r\n,]/.test(p.name)) {
    throw new Error(`EX_DATAERR: invalid proxy name in ${ctx}`);
  }
  const server = validateServerAddress(p.server, ctx);
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) {
    throw new Error(`EX_DATAERR: invalid port in ${ctx}`);
  }

  const out = { name: p.name, type, server, port: p.port };
  if (p.udp !== undefined) {
    if (typeof p.udp !== 'boolean') throw new Error(`EX_DATAERR: udp must be bool in ${ctx}`);
    out.udp = p.udp;
  }
  if (p['dialer-proxy'] !== undefined) {
    if (typeof p['dialer-proxy'] !== 'string' || !TRANSIT_GROUPS.has(p['dialer-proxy'])) {
      throw new Error(`EX_DATAERR: dialer-proxy must reference transit group in ${ctx}`);
    }
    out['dialer-proxy'] = p['dialer-proxy'];
  }

  // Scalar and nested whitelist copy per protocol
  const copyStr = (k, maxLen = 256) => {
    if (p[k] !== undefined) {
      if (typeof p[k] !== 'string' || p[k].length > maxLen) throw new Error(`EX_DATAERR: invalid ${k} in ${ctx}`);
      out[k] = p[k];
    }
  };
  const copyBool = (k) => {
    if (p[k] !== undefined) {
      if (typeof p[k] !== 'boolean') throw new Error(`EX_DATAERR: ${k} must be bool in ${ctx}`);
      out[k] = p[k];
    }
  };
  const copyInt = (k, min, max) => {
    if (p[k] !== undefined) {
      if (!Number.isInteger(p[k]) || p[k] < min || p[k] > max) throw new Error(`EX_DATAERR: ${k} out of range in ${ctx}`);
      out[k] = p[k];
    }
  };

  if (type === 'vless') {
    if (p['interface-name'] !== undefined) {
      if (typeof p['interface-name'] !== 'string' || !/^en[0-9]{1,2}$/.test(p['interface-name']) || p['dialer-proxy'] !== undefined) {
        throw new Error(`EX_DATAERR: invalid direct vless interface-name in ${ctx}`);
      }
      out['interface-name'] = p['interface-name'];
    }
    copyStr('uuid', 64);
    if (!out.uuid) throw new Error(`EX_DATAERR: vless requires uuid in ${ctx}`);
    copyBool('tls');
    copyBool('skip-cert-verify');
    copyStr('network', 16);
    if (out.network && !['tcp', 'ws', 'grpc'].includes(out.network)) throw new Error(`EX_DATAERR: invalid network in ${ctx}`);
    copyStr('servername', 253);
    copyStr('flow', 32);
    copyStr('encryption', 64);
    copyStr('client-fingerprint', 32);
    if (p['reality-opts'] !== undefined) {
      assertExactAllowedKeys(p['reality-opts'], new Set(['public-key', 'short-id']), `${ctx}.reality-opts`);
      if (typeof p['reality-opts']['public-key'] !== 'string') throw new Error(`EX_DATAERR: invalid reality public-key`);
      out['reality-opts'] = {
        'public-key': p['reality-opts']['public-key'],
        ...(p['reality-opts']['short-id'] !== undefined ? { 'short-id': String(p['reality-opts']['short-id']) } : {})
      };
    }
  } else if (type === 'hysteria2') {
    copyStr('password', 256);
    if (!out.password) throw new Error(`EX_DATAERR: hysteria2 requires password in ${ctx}`);
    copyStr('ports', 64);
    copyStr('up', 32);
    copyStr('down', 32);
    copyStr('obfs', 32);
    copyStr('obfs-password', 256);
    copyStr('sni', 253);
    copyBool('skip-cert-verify');
    copyStr('client-fingerprint', 32);
    copyInt('udp-mtu', 500, 9000);
    copyInt('initial-stream-receive-window', 1024, 536870912);
    copyInt('max-stream-receive-window', 1024, 1073741824);
    copyInt('initial-connection-receive-window', 1024, 536870912);
    copyInt('max-connection-receive-window', 1024, 1073741824);
    if (p.alpn !== undefined) {
      if (!Array.isArray(p.alpn) || p.alpn.some((a) => typeof a !== 'string' || a.length > 16)) {
        throw new Error(`EX_DATAERR: invalid alpn in ${ctx}`);
      }
      out.alpn = [...p.alpn];
    }
  } else if (type === 'ss') {
    copyStr('cipher', 64);
    copyStr('password', 256);
    if (!out.cipher || !out.password) throw new Error(`EX_DATAERR: ss requires cipher & password in ${ctx}`);
  } else if (type === 'trojan') {
    copyStr('password', 256);
    copyStr('sni', 253);
    copyBool('skip-cert-verify');
    copyStr('network', 16);
    copyStr('client-fingerprint', 32);
  } else if (type === 'vmess') {
    copyStr('uuid', 64);
    copyInt('alterId', 0, 64);
    copyStr('cipher', 64);
    copyBool('tls');
    copyBool('skip-cert-verify');
    copyStr('servername', 253);
    copyStr('network', 16);
    copyStr('client-fingerprint', 32);
  } else if (type === 'socks5' || type === 'http') {
    copyStr('username', 128);
    copyStr('password', 256);
    copyBool('tls');
    copyBool('skip-cert-verify');
  }

  if (p['ws-opts'] !== undefined) {
    assertExactAllowedKeys(p['ws-opts'], new Set(['path', 'headers']), `${ctx}.ws-opts`);
    const ws = {};
    if (typeof p['ws-opts'].path === 'string') ws.path = p['ws-opts'].path;
    if (p['ws-opts'].headers) {
      assertExactAllowedKeys(p['ws-opts'].headers, new Set(['Host']), `${ctx}.ws-opts.headers`);
      ws.headers = { Host: String(p['ws-opts'].headers.Host) };
    }
    out['ws-opts'] = ws;
  }
  if (p['grpc-opts'] !== undefined) {
    assertExactAllowedKeys(p['grpc-opts'], new Set(['grpc-service-name']), `${ctx}.grpc-opts`);
    out['grpc-opts'] = { 'grpc-service-name': String(p['grpc-opts']['grpc-service-name']) };
  }
  return out;
}

export function rebuildAndVerifyConfig(rawText, { trustedExits = null, strictKillSwitch = true, expectedChannelRegions = null } = {}) {
  const input = parseStrictJson(rawText);
  assertExactAllowedKeys(input, ALLOWED_TOP_KEYS, 'root');

  const logLevel = input['log-level'] ?? 'silent';
  if (!['silent', 'error', 'warning'].includes(logLevel)) throw new Error('EX_DATAERR: invalid log-level');
  const iface = input['interface-name'] ?? 'en0';
  if (!/^en[0-9]{1,2}$/.test(iface)) throw new Error('EX_DATAERR: invalid interface-name');

  // Sniffer
  assertExactAllowedKeys(input.sniffer, new Set(['enable', 'parse-pure-ip', 'skip-domain', 'sniff']), 'sniffer');
  assertExactAllowedKeys(input.sniffer.sniff, new Set(['TLS', 'HTTP']), 'sniffer.sniff');
  const skipDomain = input.sniffer['skip-domain'] ? [...input.sniffer['skip-domain']] : ['Mijia Cloud', '+.push.apple.com'];
  if (!Array.isArray(skipDomain) || skipDomain.length > 16) throw new Error('EX_DATAERR: invalid skip-domain');

  const expectedProbes = [
    { name: 'probe-us', port: 17901, proxy: 'EXIT-US' },
    { name: 'probe-jp', port: 17902, proxy: 'EXIT-JP' },
    { name: 'probe-tw', port: 17903, proxy: 'EXIT-TW' },
    { name: 'probe-hk', port: 17904, proxy: 'EXIT-HK' }
  ];
  if (Array.isArray(input['proxy-groups']) && input['proxy-groups'].some(g => g?.name === 'EXIT-US2')) {
    expectedProbes.push({ name: 'probe-us2', port: 17905, proxy: 'EXIT-US2' });
  }
  if (!Array.isArray(input.listeners) || input.listeners.length !== expectedProbes.length) {
    throw new Error('EX_DATAERR: listener count does not match exit groups');
  }
  const listeners = expectedProbes.map((ep) => {
    const found = input.listeners.find((l) => l && l.name === ep.name);
    if (!found) throw new Error(`EX_DATAERR: missing listener ${ep.name}`);
    assertExactAllowedKeys(found, new Set(['name', 'type', 'port', 'listen', 'proxy']), `listener.${ep.name}`);
    if (found.type !== 'mixed' || found.port !== ep.port || found.listen !== '127.0.0.1' || found.proxy !== ep.proxy) {
      throw new Error(`EX_DATAERR: listener ${ep.name} tampered`);
    }
    return { name: ep.name, type: 'mixed', port: ep.port, listen: '127.0.0.1', proxy: ep.proxy };
  });

  // TUN
  let tun;
  if (input.tun?.enable === false) {
    assertExactAllowedKeys(input.tun, new Set(['enable']), 'tun');
    tun = { enable: false };
  } else if (input.tun?.enable === true) {
    assertExactAllowedKeys(input.tun, new Set(['enable', 'stack', 'auto-route', 'strict-route', 'auto-detect-interface', 'dns-hijack', 'mtu']), 'tun');
    if (input.tun.stack !== 'gvisor' || input.tun['auto-route'] !== true || input.tun['strict-route'] !== true || input.tun['auto-detect-interface'] !== true || input.tun.mtu !== 1500) {
      throw new Error('EX_DATAERR: tun security parameters altered');
    }
    tun = {
      enable: true, stack: 'gvisor', 'auto-route': true, 'strict-route': true,
      'auto-detect-interface': true, 'dns-hijack': ['any:53', 'tcp://any:53'], mtu: 1500
    };
  } else {
    throw new Error('EX_DATAERR: tun.enable must be boolean');
  }

  // DNS
  assertExactAllowedKeys(input.dns, new Set([
    'enable', 'ipv6', 'enhanced-mode', 'fake-ip-range', 'fake-ip-filter',
    'default-nameserver', 'proxy-server-nameserver', 'nameserver', 'nameserver-policy'
  ]), 'dns');
  if (input.dns.enable !== true || input.dns.ipv6 !== false || input.dns['enhanced-mode'] !== 'fake-ip' || input.dns['fake-ip-range'] !== '198.18.0.1/16') {
    throw new Error('EX_DATAERR: dns core fields altered');
  }
  if (!Array.isArray(input.dns.nameserver) || input.dns.nameserver.length < 1 || input.dns.nameserver.length > 2 ||
      input.dns.nameserver.some((ns) => !/^https:\/\/(1\.1\.1\.1|8\.8\.8\.8)\/dns-query#EXIT-(US|US2|TW|JP)$/.test(ns))) {
    throw new Error('EX_DATAERR: dns.nameserver must be DoH pinned to EXIT-(US|US2|TW|JP)');
  }
  assertExactAllowedKeys(input.dns['nameserver-policy'], new Set(['geosite:cn,private']), 'dns.nameserver-policy');
  const fakeIpFilter = [...(input.dns['fake-ip-filter'] || [])];
  if (fakeIpFilter.length < 1 || fakeIpFilter.length > 64 || fakeIpFilter.some((f) => typeof f !== 'string' || !/^[+*A-Za-z0-9.-]{1,128}$/.test(f))) {
    throw new Error('EX_DATAERR: invalid dns.fake-ip-filter');
  }

  // Proxies (0..64; 0 allowed so empty pool under strictKillSwitch can synthesize a valid fail-closed REJECT config)
  if (!Array.isArray(input.proxies) || input.proxies.length > 64) {
    throw new Error('EX_DATAERR: proxies count out of bounds [0, 64]');
  }
  const seenProxyNames = new Set();
  const proxies = input.proxies.map((p, i) => {
    const rp = rebuildProxy(p, i);
    if (seenProxyNames.has(rp.name)) throw new Error(`EX_DATAERR: duplicate proxy name "${rp.name}"`);
    seenProxyNames.add(rp.name);
    return rp;
  });
  const proxyMap = new Map(proxies.map((p) => [p.name, p]));

  // Proxy-Groups (5..18, matches ALLOWED_GROUPS whitelist count)
  if (!Array.isArray(input['proxy-groups']) || input['proxy-groups'].length < 5 || input['proxy-groups'].length > 18) {
    throw new Error('EX_DATAERR: proxy-groups count out of bounds [5, 18]');
  }
  const seenGroupNames = new Set();
  const proxyGroups = input['proxy-groups'].map((g, i) => {
    const ctx = `proxy-groups[${i}]`;
    assertExactAllowedKeys(g, new Set(['name', 'type', 'proxies', 'url', 'interval', 'tolerance']), ctx);
    if (!ALLOWED_GROUPS.has(g.name) || seenGroupNames.has(g.name)) {
      throw new Error(`EX_DATAERR: invalid or duplicate group "${g.name}"`);
    }
    seenGroupNames.add(g.name);
    if (!['select', 'url-test'].includes(g.type)) throw new Error(`EX_DATAERR: invalid group type in ${g.name}`);
    if (!Array.isArray(g.proxies) || g.proxies.length < 1 || g.proxies.length > 32) {
      throw new Error(`EX_DATAERR: invalid group proxies list in ${g.name}`);
    }
    const out = { name: g.name, type: g.type, proxies: [...g.proxies] };
    if (g.type === 'url-test') {
      if (g.url !== 'https://www.gstatic.com/generate_204') throw new Error(`EX_DATAERR: invalid test url in ${g.name}`);
      if (!Number.isInteger(g.interval) || g.interval < 60 || g.interval > 3600) throw new Error(`EX_DATAERR: invalid interval in ${g.name}`);
      if (!Number.isInteger(g.tolerance) || g.tolerance < 0 || g.tolerance > 500) throw new Error(`EX_DATAERR: invalid tolerance in ${g.name}`);
      out.url = g.url;
      out.interval = g.interval;
      out.tolerance = g.tolerance;
    }
    return out;
  });
  const groupMap = new Map(proxyGroups.map((g) => [g.name, g]));

  // Validate all group member references, DAG acyclicity, and dialer-proxy transit dependencies
  for (const g of proxyGroups) {
    for (const m of g.proxies) {
      if (m !== 'DIRECT' && m !== 'REJECT' && !proxyMap.has(m) && !groupMap.has(m)) {
        throw new Error(`EX_DATAERR: group "${g.name}" references nonexistent member "${m}"`);
      }
    }
  }
  for (const p of proxies) {
    if (p['dialer-proxy']) {
      const tg = groupMap.get(p['dialer-proxy']);
      if (!tg || tg.proxies.length === 0 || tg.proxies.includes('REJECT')) {
        throw new Error(`EX_DATAERR: proxy "${p.name}" dialer-proxy "${p['dialer-proxy']}" invalid or empty`);
      }
    }
  }

  // Separate Terminal Exit verification vs dialer-proxy transit chain verification
  function collectTerminalLeaves(groupName, stack = new Set()) {
    if (stack.has(groupName)) throw new Error(`EX_DATAERR: cycle detected at group "${groupName}"`);
    const g = groupMap.get(groupName);
    if (!g) return [groupName];
    const nextStack = new Set(stack);
    nextStack.add(groupName);
    const leaves = [];
    for (const m of g.proxies) {
      if (groupMap.has(m)) leaves.push(...collectTerminalLeaves(m, nextStack));
      else leaves.push(m);
    }
    return [...new Set(leaves)];
  }

  const exitGraphReport = {};
  for (const ch of ['CH-claude', 'CH-gemini', 'CH-openai', 'CH-ai-other', 'CH-daily']) {
    if (!groupMap.has(ch)) throw new Error(`EX_DATAERR: required channel "${ch}" missing`);
    const leaves = collectTerminalLeaves(ch);
    if (strictKillSwitch) {
      if (leaves.includes('DIRECT')) {
        throw new Error(`EX_DATAERR: strictKillSwitch violated — "${ch}" can reach DIRECT`);
      }
      if (trustedExits) {
        const expReg = expectedChannelRegions?.[ch];
        for (const lf of leaves) {
          if (lf === 'REJECT') continue;
          const px = proxyMap.get(lf);
          const regRec = expReg ? trustedExits[expReg] : Object.values(trustedExits).find((t) => t && t.server === px?.server && t.port === px?.port);
          if (!px || !regRec || px.server !== regRec.server || px.port !== regRec.port || px.type !== regRec.type || px.udp !== false) {
            throw new Error(`EX_DATAERR: "${ch}" terminal leaf "${lf}" failed trusted exit identity binding for region ${expReg || '*'}`);
          }
        }
      }
    }
    exitGraphReport[ch] = {
      terminalLeaves: leaves,
      transitDependencies: leaves
        .map((lf) => proxyMap.get(lf)?.['dialer-proxy'])
        .filter(Boolean)
    };
  }

  // Rules validation (1..1000)
  if (!Array.isArray(input.rules) || input.rules.length < 1 || input.rules.length > 1000) {
    throw new Error('EX_DATAERR: rules count out of bounds [1, 1000]');
  }
  const rules = input.rules.map((r, idx) => {
    if (typeof r !== 'string' || /[\r\n]/.test(r)) throw new Error(`EX_DATAERR: invalid rule at ${idx}`);
    if (r.startsWith('AND,')) {
      if (!/^AND,\(\(NETWORK,UDP\),\(DST-PORT,\d+(?:-\d+)?\)\),REJECT$/.test(r)) {
        throw new Error(`EX_DATAERR: forbidden AND rule "${r}"`);
      }
      return r;
    }
    const parts = r.split(',');
    const type = parts[0];
    if (type === 'MATCH') {
      if (idx !== input.rules.length - 1 || parts[1] !== 'CH-daily' || parts.length !== 2) {
        throw new Error(`EX_DATAERR: MATCH rule must be final rule targeting CH-daily`);
      }
      return r;
    }
    const target = parts[2];
    if (!ALLOWED_RULE_TARGETS.has(target)) {
      throw new Error(`EX_DATAERR: forbidden rule target "${target}" in "${r}"`);
    }
    if (['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD'].includes(type)) {
      if (parts.length !== 3 || !/^[A-Za-z0-9._-]{1,253}$/.test(parts[1])) throw new Error(`EX_DATAERR: invalid domain rule "${r}"`);
    } else if (type === 'IP-CIDR') {
      if (parts.length !== 4 || parts[3] !== 'no-resolve' || !/^\d+\.\d+\.\d+\.\d+\/\d{1,2}$/.test(parts[1])) {
        throw new Error(`EX_DATAERR: IP-CIDR rule must carry no-resolve: "${r}"`);
      }
    } else if (type === 'IP-CIDR6') {
      if (r !== 'IP-CIDR6,::/0,REJECT,no-resolve') throw new Error(`EX_DATAERR: invalid IP-CIDR6 rule "${r}"`);
    } else if (type === 'GEOSITE' || type === 'GEOIP') {
      if (parts.length < 3 || parts.length > 4 || !/^[A-Za-z0-9_!-]{1,64}$/.test(parts[1])) throw new Error(`EX_DATAERR: invalid GEO rule "${r}"`);
    } else if (['PROCESS-PATH', 'PROCESS-PATH-REGEX', 'PROCESS-NAME'].includes(type)) {
      if (parts.length !== 3 || !parts[1]) throw new Error(`EX_DATAERR: invalid process rule "${r}"`);
      if (target === 'DIRECT') {
        const okConf = type === 'PROCESS-PATH-REGEX' && (
          parts[1] === '^/Applications/TencentMeeting\\.app/.*' ||
          parts[1] === '^/Applications/VooV Meeting\\.app/.*'
        );
        if (!okConf) {
          throw new Error(`EX_DATAERR: PROCESS->DIRECT restricted to anchored conferencing bundles: "${r}"`);
        }
      }
    } else {
      throw new Error(`EX_DATAERR: unsupported rule type "${type}"`);
    }
    return r;
  });

  // Build deterministic canonical config object
  const rebuilt = {
    'mixed-port': 17897,
    'bind-address': '127.0.0.1',
    'allow-lan': false,
    mode: 'rule',
    'log-level': logLevel,
    ipv6: false,
    'geodata-loader': 'memconservative',
    'unified-delay': true,
    'tcp-concurrent': true,
    'keep-alive-interval': 15,
    'find-process-mode': 'strict',
    'interface-name': iface,
    'external-controller': '127.0.0.1:17891',
    secret: SECRET_PLACEHOLDER,
    profile: { 'store-selected': false, 'store-fake-ip': false },
    sniffer: {
      enable: Boolean(input.sniffer.enable),
      'parse-pure-ip': Boolean(input.sniffer['parse-pure-ip'] ?? true),
      'skip-domain': skipDomain,
      sniff: { TLS: { ports: [443, 8443] }, HTTP: { ports: [80] } }
    },
    listeners,
    tun,
    dns: {
      enable: true,
      ipv6: false,
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '198.18.0.1/16',
      'fake-ip-filter': fakeIpFilter,
      'default-nameserver': ['223.5.5.5', '119.29.29.29'],
      'proxy-server-nameserver': ['https://223.5.5.5/dns-query', 'https://1.12.12.12/dns-query'],
      nameserver: [...input.dns.nameserver],
      'nameserver-policy': {
        'geosite:cn,private': ['https://223.5.5.5/dns-query', 'https://1.12.12.12/dns-query']
      }
    },
    proxies,
    'proxy-groups': proxyGroups,
    rules
  };

  const canonicalPublicJson = JSON.stringify(rebuilt, null, 2);
  const sanitizedSha256 = crypto.createHash('sha256').update(canonicalPublicJson).digest('hex');

  return {
    rebuilt,
    canonicalPublicJson,
    sanitizedSha256,
    rulesDigest: computeCanonicalRulesDigestFromConfig(rules),
    exitGraphReport
  };
}

// Canonical rule tuple normalization (shared between offline config and live GET :17891/rules)
export function computeCanonicalRulesDigestFromConfig(rules) {
  const tuples = rules.map((r, i) => {
    if (r.startsWith('AND,')) {
      const m = r.match(/DST-PORT,(\d+(?:-\d+)?)/i);
      return [i, 'AND', `((NETWORK,udp),(DST-PORT,${m ? m[1] : ''}))`, 'REJECT'];
    }
    const p = r.split(',');
    const t = p[0].toUpperCase();
    if (t === 'MATCH') return [i, 'MATCH', '', p[1]];
    const rawPayload = p[1] || '';
    const normPayload = ['PROCESS-PATH', 'PROCESS-PATH-REGEX', 'PROCESS-NAME'].includes(t)
      ? rawPayload
      : rawPayload.trim().toLowerCase();
    return [i, t, normPayload, p[2]];
  });
  return crypto.createHash('sha256').update(JSON.stringify(tuples)).digest('hex');
}

export function computeCanonicalRulesDigestFromLiveApi(liveRules) {
  const TYPE_MAP = {
    Domain: 'DOMAIN',
    DomainSuffix: 'DOMAIN-SUFFIX',
    DomainKeyword: 'DOMAIN-KEYWORD',
    IPCIDR: 'IP-CIDR',
    IPCIDR6: 'IP-CIDR6',
    GeoSite: 'GEOSITE',
    GeoIP: 'GEOIP',
    ProcessPath: 'PROCESS-PATH',
    ProcessPathRegex: 'PROCESS-PATH-REGEX',
    Process: 'PROCESS-NAME',
    AND: 'AND',
    Match: 'MATCH'
  };
  const tuples = liveRules.map((item, i) => {
    if (item?.extra?.disabled) throw new Error(`LIVE_VERIFY_ERR: rule index ${i} is disabled`);
    if (typeof item.index === 'number' && item.index !== i) {
      throw new Error(`LIVE_VERIFY_ERR: rule index gap at ${i} != ${item.index}`);
    }
    let t = TYPE_MAP[item.type] || String(item.type).toUpperCase();
    const rawPayload = String(item.payload || '');
    if (t === 'IP-CIDR' && rawPayload.includes(':')) t = 'IP-CIDR6';
    if (t === 'AND') {
      const m = rawPayload.match(/DstPort,(\d+(?:-\d+)?)/i) || rawPayload.match(/DST-PORT,(\d+(?:-\d+)?)/i);
      return [i, 'AND', `((NETWORK,udp),(DST-PORT,${m ? m[1] : ''}))`, item.proxy];
    }
    if (t === 'MATCH') return [i, 'MATCH', '', item.proxy];
    const normPayload = ['PROCESS-PATH', 'PROCESS-PATH-REGEX', 'PROCESS-NAME'].includes(t)
      ? rawPayload
      : rawPayload.trim().toLowerCase();
    return [i, t, normPayload, item.proxy];
  });
  return crypto.createHash('sha256').update(JSON.stringify(tuples)).digest('hex');
}

// Formal Total Shadowing Analyzer (reports supported rule types explicitly)
export function analyzeTotalShadowing(rules) {
  const supportedTypes = [
    'DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD', 'IP-CIDR', 'IP-CIDR6',
    'PROCESS-PATH', 'PROCESS-PATH-REGEX', 'PROCESS-NAME', 'AND', 'GEOSITE(exact-tag)', 'GEOIP(exact-tag)', 'MATCH'
  ];
  const earlier = [];
  const totalShadowed = [];
  const validPrefixRefinements = [];

  const ipv4Range = (cidr) => {
    const [ip, bStr] = cidr.split('/');
    const bits = Number(bStr ?? 32);
    const p = ip.split('.').map(Number);
    const n = (((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0);
    const mask = bits === 0 ? 0 : ((~0 << (32 - bits)) >>> 0);
    const start = (n & mask) >>> 0;
    const end = (start | (~mask >>> 0)) >>> 0;
    return [start, end];
  };

  for (let j = 0; j < rules.length; j++) {
    const r = rules[j];
    const p = r.split(',');
    const tj = r.startsWith('AND,') ? 'AND' : p[0];
    const patJ = tj === 'AND' ? r : (p[1] || '');
    const grpJ = tj === 'AND' ? 'REJECT' : (tj === 'MATCH' ? p[1] : p[2]);

    for (const prev of earlier) {
      let isSubset = false;
      const domPrev = prev.pat.toLowerCase();
      const domCur = patJ.toLowerCase();

      if (prev.type === 'MATCH') {
        isSubset = true;
      } else if (prev.type === tj && prev.pat.toLowerCase() === patJ.toLowerCase()) {
        isSubset = true;
      } else if (prev.type === 'DOMAIN-SUFFIX' && (tj === 'DOMAIN' || tj === 'DOMAIN-SUFFIX')) {
        if (domCur === domPrev || domCur.endsWith(`.${domPrev}`)) isSubset = true;
      } else if (prev.type === 'DOMAIN-KEYWORD' && ['DOMAIN', 'DOMAIN-SUFFIX', 'DOMAIN-KEYWORD'].includes(tj)) {
        if (domCur.includes(domPrev)) isSubset = true;
      } else if (prev.type === 'IP-CIDR' && tj === 'IP-CIDR') {
        const [s1, e1] = ipv4Range(prev.pat);
        const [s2, e2] = ipv4Range(patJ);
        if (s2 >= s1 && e2 <= e1) isSubset = true;
      }

      if (isSubset) {
        totalShadowed.push({
          shadowedIndex1Based: j + 1,
          shadowedRule: r,
          shadowedByIndex1Based: prev.idx + 1,
          shadowedByRule: prev.raw,
          sameTargetGroup: prev.grp === grpJ
        });
        break;
      }

      // Detect valid specific-before-general prefix refinement (e.g. DOMAIN,registry-1.docker.io before DOMAIN-SUFFIX,docker.io)
      if ((prev.type === 'DOMAIN' || prev.type === 'DOMAIN-SUFFIX') && tj === 'DOMAIN-SUFFIX') {
        if (domPrev !== domCur && domPrev.endsWith(`.${domCur}`) && prev.grp !== grpJ) {
          validPrefixRefinements.push({
            specificIndex1Based: prev.idx + 1,
            specificRule: prev.raw,
            generalIndex1Based: j + 1,
            generalRule: r
          });
        }
      }
    }
    earlier.push({ idx: j, type: tj, pat: patJ, grp: grpJ, raw: r });
  }

  return { supportedTypes, totalShadowedCount: totalShadowed.length, totalShadowed, validPrefixRefinements };
}

// Multi-entry (Host/IP × Process) First-Match Simulator
export function simulateFirstMatch(rules, { host = '', ip = '', processPath = '', processName = '', network = 'tcp', dstPort = 443 } = {}) {
  const h = String(host || '').toLowerCase();
  const procBase = processName || (processPath ? processPath.split('/').pop() : '');

  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (r.startsWith('AND,')) {
      const m = r.match(/DST-PORT,(\d+)(?:-(\d+))?/);
      if (network.toLowerCase() === 'udp' && m) {
        const lo = Number(m[1]);
        const hi = Number(m[2] ?? m[1]);
        if (dstPort >= lo && dstPort <= hi) return { index1Based: i + 1, rule: r, target: 'REJECT' };
      }
      continue;
    }
    const p = r.split(',');
    const t = p[0];
    if (t === 'MATCH') return { index1Based: i + 1, rule: r, target: p[1] };
    const pat = p[1] || '';
    const target = p[2] || '';

    if (t === 'PROCESS-PATH' && processPath && processPath === pat) return { index1Based: i + 1, rule: r, target };
    if (t === 'PROCESS-PATH-REGEX' && processPath && new RegExp(pat).test(processPath)) return { index1Based: i + 1, rule: r, target };
    if (t === 'PROCESS-NAME' && procBase && procBase === pat) return { index1Based: i + 1, rule: r, target };
    if (t === 'DOMAIN' && h && h === pat.toLowerCase()) return { index1Based: i + 1, rule: r, target };
    if (t === 'DOMAIN-SUFFIX' && h && (h === pat.toLowerCase() || h.endsWith(`.${pat.toLowerCase()}`))) return { index1Based: i + 1, rule: r, target };
    if (t === 'DOMAIN-KEYWORD' && h && h.includes(pat.toLowerCase())) return { index1Based: i + 1, rule: r, target };
    if (t === 'IP-CIDR' && ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
      const [net, bitsStr] = pat.split('/');
      const bits = Number(bitsStr ?? 32);
      const toInt = (s) => s.split('.').reduce((a, x) => ((a << 8) | Number(x)) >>> 0, 0);
      const mask = bits === 0 ? 0 : ((~0 << (32 - bits)) >>> 0);
      if ((toInt(ip) & mask) === (toInt(net) & mask)) return { index1Based: i + 1, rule: r, target };
    }
  }
  return { index1Based: -1, rule: 'NONE', target: 'UNKNOWN' };
}
