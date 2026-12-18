#!/usr/bin/env node
// HERMES · 赫尔墨斯 — 零中断受控热补丁与停用更新控制器
// 铁律：未获用户明确执行 apply-hotpatch 指令前，verify / status 仅在 data/hermes/staged/ 隔离运行，100% 不触碰在线进程与生产文件。

import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'src', 'hermes');
const DATA_DIR = path.join(ROOT, 'data', 'hermes');
const RUNTIME_DIR = path.join(ROOT, 'runtime', 'hermes');
const BACKUP_DIR = path.join(DATA_DIR, 'backups', 'v16.0-sealed');
const STAGED_DIR = path.join(DATA_DIR, 'staged', 'v16.1');
const PENDING_MANIFEST = path.join(DATA_DIR, 'staged', 'pending-patch.json');
const MIHOMO_BIN = '/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo';
const FILES = ['presets.mjs', 'config-synth.v16.2.mjs', 'env-teleport.mjs', 'engine.mjs'];

function sha256(filePath) {
  if (!fs.existsSync(filePath)) return 'MISSING';
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 16);
}

function ctrlPutConfigs(yamlPath) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ path: yamlPath });
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 17891,
        path: '/configs?force=false',
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        timeout: 4000
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.statusCode);
          else reject(new Error(`Mihomo reload HTTP ${res.statusCode}`));
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('Mihomo reload timeout')); });
    req.end(body);
  });
}

function ipToInt(ip) {
  const p = ip.split('.').map(Number);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

function matchCidr(ip, cidr) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return false;
  const [net, bitsStr] = cidr.split('/');
  const bits = Number(bitsStr ?? 32);
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipToInt(ip) & mask) === (ipToInt(net) & mask);
}

function simulateRuleMatch(rules, target) {
  const isIp = /^\d+\.\d+\.\d+\.\d+$/.test(target);
  const host = target.toLowerCase();
  for (const r of rules) {
    const parts = r.split(',');
    const type = parts[0];
    const pat = (parts[1] || '').toLowerCase();
    const dest = parts[2] || '';
    if (!isIp && type === 'DOMAIN' && host === pat) return { rule: r, dest };
    if (!isIp && type === 'DOMAIN-SUFFIX' && (host === pat || host.endsWith(`.${pat}`))) return { rule: r, dest };
    if (!isIp && type === 'DOMAIN-KEYWORD' && host.includes(pat)) return { rule: r, dest };
    if (isIp && type === 'IP-CIDR' && matchCidr(target, pat)) return { rule: r, dest };
    if (type === 'MATCH') return { rule: r, dest: parts[1] };
  }
  return { rule: 'NONE', dest: 'UNKNOWN' };
}

function listHwServices() {
  try {
    const out = execFileSync('/usr/sbin/networksetup', ['-listallnetworkservices'], { encoding: 'utf8' });
    const svcs = out.split('\n').map((s) => s.trim())
      .filter((s) => s && !s.startsWith('An asterisk') && !s.startsWith('*') && !s.includes('Tailscale'));
    return svcs.length ? svcs : ['Wi-Fi'];
  } catch {
    return ['Wi-Fi'];
  }
}

async function cmdVerify() {
  console.log('=== [1/4] Node.js 隔离模块语法核验 ===');
  for (const f of FILES) {
    const p = path.join(STAGED_DIR, f);
    execFileSync(process.execPath, ['--check', p], { stdio: 'inherit' });
    console.log(`  PASS syntax: staged/v16.1/${f} (${sha256(p)})`);
  }

  console.log('\n=== [2/4] 隔离合成候选 mihomo.yaml（不写入 runtime 目录） ===');
  const synthMod = await import(pathToFileURL(path.join(STAGED_DIR, 'config-synth.v16.2.mjs')).href);
  const stateSnap = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'state-v3.json'), 'utf8'));
  const subSnap = fs.existsSync(path.join(DATA_DIR, 'sub-cache.json'))
    ? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'sub-cache.json'), 'utf8'))
    : {};
  const stagedDataTmp = path.join(STAGED_DIR, '.tmp-data');
  fs.mkdirSync(stagedDataTmp, { recursive: true });
  for (const cf of ['verge-pool-cache.json', 'sub-cache.json']) {
    const srcCf = path.join(DATA_DIR, cf);
    if (fs.existsSync(srcCf)) fs.copyFileSync(srcCf, path.join(stagedDataTmp, cf));
  }
  await synthMod.synthesizeMihomoYaml({
    state: stateSnap,
    nic: 'en0',
    dataDir: stagedDataTmp,
    runtimeDir: STAGED_DIR,
    subCache: structuredClone(subSnap),
    enableTun: true
  });
  const stagedYaml = path.join(STAGED_DIR, 'mihomo.yaml');

  console.log('\n=== [3/4] Mihomo 官方内核离线测试 (-t 零端口占用 / 零触碰在线进程) ===');
  const testOut = execFileSync(MIHOMO_BIN, ['-t', '-d', RUNTIME_DIR, '-f', stagedYaml], { encoding: 'utf8' });
  console.log(testOut.trim().split('\n').slice(-2).map((l) => `  ${l}`).join('\n'));

  console.log('\n=== [4/4] 24 项防封同源与省流边界路由仿真断言 ===');
  const cfg = JSON.parse(fs.readFileSync(stagedYaml, 'utf8'));
  const assertions = [
    // 防封核心同源锁（必须走主家宽组）
    ['claude.ai', 'CH-claude'],
    ['api.anthropic.com', 'CH-claude'],
    ['1.1.1.1', 'CH-claude'],
    ['challenges.cloudflare.com', 'CH-claude'],
    ['stripe.com', 'CH-claude'],
    ['ip.net.coffee', 'CH-claude'],
    ['accounts.google.com', 'CH-gemini'],
    ['gemini.google.com', 'CH-gemini'],
    ['google.com', 'CH-daily'],
    ['colab.research.google.com', 'CH-daily'],
    ['github.com', 'CH-daily'],
    ['huggingface.co', 'CH-ai-other'],
    ['chatgpt.com', 'CH-openai'],
    // 大文件 / 模型权重 / 流媒体纯静态 CDN（必须精准卸荷至高速省流池）
    ['cdn-lfs.huggingface.co', '📺 高速视频池'],
    ['cas-bridge.xethub.hf.co', '📺 高速视频池'],
    ['objects.githubusercontent.com', '📺 高速视频池'],
    ['codeload.github.com', '📺 高速视频池'],
    ['ghcr.io', '📺 高速视频池'],
    ['files.pythonhosted.org', '📺 高速视频池'],
    ['download.pytorch.org', '📺 高速视频池'],
    ['registry-1.docker.io', '📺 高速视频池'],
    ['swcdn.apple.com', '📺 高速视频池'],
    ['googlevideo.com', '📺 高速视频池'],
    // 物理定位上报阻断
    ['gs-loc.apple.com', 'REJECT']
  ];
  for (const [target, expected] of assertions) {
    const got = simulateRuleMatch(cfg.rules, target);
    if (got.dest !== expected) {
      throw new Error(`ASSERT FAILED: ${target} expected ${expected}, got ${got.dest} (via ${got.rule})`);
    }
    console.log(`  PASS ${target.padEnd(32)} -> ${got.dest}`);
  }

  const manifest = {
    version: 'v16.1-offload-hardening',
    status: 'pending_user_confirmation',
    verifiedAt: new Date().toISOString(),
    stagedYaml,
    liveUntouched: FILES.every((f) => sha256(path.join(SRC_DIR, f)) === sha256(path.join(BACKUP_DIR, f)))
      && sha256(path.join(RUNTIME_DIR, 'mihomo.yaml')) === sha256(path.join(BACKUP_DIR, 'mihomo.yaml'))
  };
  fs.writeFileSync(PENDING_MANIFEST, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`\nVERIFY COMPLETE: liveUntouched=${manifest.liveUntouched}, status=${manifest.status}`);
}

async function cmdApplyHotpatch() {
  const stagedYaml = path.join(STAGED_DIR, 'mihomo.yaml');
  if (!fs.existsSync(stagedYaml)) {
    await cmdVerify();
  }
  // 1. 原子替换 mihomo.yaml 并通过 :17891 热重载（不杀 verge-mihomo、不掉 utun4、不调 DELETE /connections）
  const liveYaml = path.join(RUNTIME_DIR, 'mihomo.yaml');
  const tmpYaml = `${liveYaml}.tmp-hotpatch`;
  fs.copyFileSync(stagedYaml, tmpYaml);
  fs.renameSync(tmpYaml, liveYaml);
  const code = await ctrlPutConfigs(liveYaml);

  // 2. 移除系统网卡 DNS 中的备用 223.5.5.5，仅锁 198.18.0.2 Fake-IP
  for (const svc of listHwServices()) {
    try { execFileSync('/usr/sbin/networksetup', ['-setdnsservers', svc, '198.18.0.2']); } catch {}
  }

  // 3. 写入浏览器防内置 DoH / QUIC 策略与纯化 en-US 语言（若当前处于美区时区）
  const browsers = [
    ['/Applications/Google Chrome.app', 'com.google.Chrome'],
    ['/Applications/Microsoft Edge.app', 'com.microsoft.edgemac'],
    ['/Applications/Brave Browser.app', 'com.brave.Browser'],
    ['/Applications/Arc.app', 'company.thebrowser.Browser']
  ];
  let curTz = '';
  try { curTz = fs.readlinkSync('/etc/localtime'); } catch {}
  const isUsTz = curTz.includes('America/');
  for (const [appPath, domain] of browsers) {
    if (!fs.existsSync(appPath)) continue;
    try {
      execFileSync('/usr/bin/defaults', ['write', domain, 'DnsOverHttpsMode', '-string', 'off']);
      execFileSync('/usr/bin/defaults', ['write', domain, 'QuicAllowed', '-bool', 'false']);
      if (isUsTz) execFileSync('/usr/bin/defaults', ['write', domain, 'AppleLanguages', '-array', 'en-US']);
    } catch {}
  }

  // 4. 同步磁盘源码供下次停用/开机自然加载（绝不重启在线 OlympusBus 进程，保 utun4 零闪断）
  for (const f of FILES) {
    fs.copyFileSync(path.join(STAGED_DIR, f), path.join(SRC_DIR, f));
  }
  fs.writeFileSync(PENDING_MANIFEST, JSON.stringify({
    version: 'v16.1-offload-hardening',
    status: 'hotpatched_live_zero_drop',
    appliedAt: new Date().toISOString(),
    mihomoHttpStatus: code
  }, null, 2) + '\n', 'utf8');
  console.log(`HOTPATCH APPLIED (HTTP ${code}): zero process restart, utun preserved.`);
}

async function cmdRollback() {
  for (const f of FILES) {
    fs.copyFileSync(path.join(BACKUP_DIR, f), path.join(SRC_DIR, f));
  }
  const liveYaml = path.join(RUNTIME_DIR, 'mihomo.yaml');
  fs.copyFileSync(path.join(BACKUP_DIR, 'mihomo.yaml'), liveYaml);
  const code = await ctrlPutConfigs(liveYaml);
  console.log(`ROLLBACK TO v16.0 COMPLETE (HTTP ${code}).`);
}

function cmdStatus() {
  for (const f of FILES) {
    console.log(`${f.padEnd(18)} live=${sha256(path.join(SRC_DIR, f))}  v16.0=${sha256(path.join(BACKUP_DIR, f))}  v16.1=${sha256(path.join(STAGED_DIR, f))}`);
  }
  console.log(`${'mihomo.yaml'.padEnd(18)} live=${sha256(path.join(RUNTIME_DIR, 'mihomo.yaml'))}  v16.0=${sha256(path.join(BACKUP_DIR, 'mihomo.yaml'))}  v16.1=${sha256(path.join(STAGED_DIR, 'mihomo.yaml'))}`);
  if (fs.existsSync(PENDING_MANIFEST)) {
    console.log('manifest:', fs.readFileSync(PENDING_MANIFEST, 'utf8').trim());
  }
}

const action = process.argv[2] || 'status';
if (action === 'verify') await cmdVerify();
else if (action === 'apply-hotpatch') await cmdApplyHotpatch();
else if (action === 'rollback') await cmdRollback();
else cmdStatus();
