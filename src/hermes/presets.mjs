// HERMES · 赫尔墨斯 — 区域当地化元数据、防封域名表与节点解析器

import fs from 'node:fs';
import path from 'node:path';
import { OLYMPUS_DATA_DIR, isSandboxPreviewEnabled } from '../config-paths.mjs';

export const MIXED_PORT = 17897;
export const CTRL_PORT = 17891;
export const REGION_KEYS = ['us', 'tw', 'jp', 'hk', 'us2'];
export const AI_CHANNELS = ['claude', 'gemini', 'openai', 'otherAi'];
export const PROBE_PORTS = { us: 17901, jp: 17902, tw: 17903, hk: 17904, us2: 17905 };

export const MIHOMO_GROUP_MAP = {
  claude: 'CH-claude',
  gemini: 'CH-gemini',
  openai: 'CH-openai',
  otherAi: 'CH-ai-other',
  daily: 'CH-daily'
};

// 当地数字身份完整三元组（时区 + 语言优先级 + 国家区域码 Locale + 终端 POSIX Locale）
export const REGION_SPECS = {
  us: {
    id: 'us',
    code: 'US',
    name: '美国',
    place: '美国南加州',
    airport: 'LAX',
    tz: 'America/Los_Angeles',
    tzLabel: '美西时间',
    appleLangs: ['en-US'],
    appleLocale: 'en_US',
    browserLang: 'en-US',
    acceptLang: 'en-US,en',
    posixLang: 'en_US.UTF-8',
    transitGroup: '🇺🇲 美国中转',
    fallbackGroup: '🇺🇲 美国落地',
    aiAllowed: true
  },
  tw: {
    id: 'tw',
    code: 'TW',
    name: '台湾',
    place: '台湾新北',
    airport: 'TPE',
    tz: 'Asia/Taipei',
    tzLabel: '台北时间',
    appleLangs: ['zh-Hant-TW', 'en-US'],
    appleLocale: 'zh_TW',
    browserLang: 'zh-TW',
    acceptLang: 'zh-TW,zh,en-US',
    posixLang: 'zh_TW.UTF-8',
    transitGroup: '🇭🇰 香港中转',
    fallbackGroup: '🇹🇼 台湾落地',
    aiAllowed: true
  },
  jp: {
    id: 'jp',
    code: 'JP',
    name: '日本',
    place: '日本东京',
    airport: 'TYO',
    tz: 'Asia/Tokyo',
    tzLabel: '东京时间',
    appleLangs: ['en-US', 'ja-JP'],
    appleLocale: 'en_JP',
    browserLang: 'en-US',
    acceptLang: 'en-US,en,ja',
    posixLang: 'en_US.UTF-8',
    transitGroup: '🇯🇵 日本中转',
    fallbackGroup: '🇯🇵 日本落地',
    aiAllowed: true
  },
  hk: {
    id: 'hk',
    code: 'HK',
    name: '香港',
    place: '香港节点',
    airport: 'HKG',
    tz: 'Asia/Hong_Kong',
    tzLabel: '香港时间',
    appleLangs: ['zh-Hant-HK', 'en-US'],
    appleLocale: 'zh_HK',
    browserLang: 'zh-HK',
    acceptLang: 'zh-HK,zh,en-US',
    posixLang: 'en_US.UTF-8',
    transitGroup: '🇭🇰 香港中转',
    fallbackGroup: '🇭🇰 香港落地',
    aiAllowed: false
  }
};

REGION_SPECS.us2 = { ...REGION_SPECS.us, id: 'us2', code: 'US2', name: '美西备用' };

export const HOME_CN_SPEC = {
  tz: 'Asia/Shanghai',
  appleLangs: ['zh-Hans-CN', 'en-US'],
  appleLocale: 'zh_CN'
};

function loadLocalPresets() {
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST === '1' || isSandboxPreviewEnabled()) {
    return {};
  }
  const localPath = path.join(OLYMPUS_DATA_DIR, 'hermes', 'presets.local.json');
  try {
    if (!fs.existsSync(localPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean = {};
    for (const k of REGION_KEYS) {
      if (parsed[k] && typeof parsed[k] === 'object' && !Array.isArray(parsed[k])) {
        clean[k] = { ...parsed[k] };
      }
    }
    return clean;
  } catch {
    return {};
  }
}

// Public release: zero hardcoded subscription URLs, tokens, or private endpoints.
// Optionally loads user-local gitignored `data/hermes/presets.local.json` (see `config/presets.example.json`).
export const BUILTIN_SUB_PRESETS = loadLocalPresets();

export const CLAUDE_RESTRICTED_CC = new Set(['CN', 'HK', 'MO', 'RU', 'KP', 'IR', 'SY', 'CU', 'BY', 'VE']);

export const EXT_CHECK_URLS = {
  coffee: 'https://ip.net.coffee/claude/',
  netcoffee: 'https://ip.net.coffee/claude/',
  ippure: 'https://ippure.com/',
  ping0: 'https://ping0.cc/'
};

export const DIRECT_CN_DOMAINS = [
  'bilibili.com', 'bilivideo.com', 'hdslb.com', 'biliapi.net',
  'deepseek.com', 'moonshot.cn', 'doubao.com', 'volces.com', 'zhipuai.cn',
  'qq.com', 'weixin.qq.com', 'feishu.cn', 'larksuite.com', 'cnki.net',
  'ipip.net', 'ip138.com', 'ip.cn'
];

// Claude 主站 + 官方静态资源 + Cloudflare 全域同源锁 + Auth0/Apple 鉴权 + Sift/Persona(KYC)/Statsig 风控 + Stripe 支付雷达 + 验真站 全链路锁死
export const CLAUDE_DOMAINS = [
  'anthropic.com', 'claude.ai', 'claude.com', 'claude.app', 'clau.de',
  'assets-proxy.anthropic.com', 'a-api.anthropic.com',
  'claudeusercontent.com', 'claudemcpcontent.com', 'claudemcpclient.com',
  'claude.new', 'claude.site', 'claude.dev', 'claudepages.dev',
  'claudestudio.com', 'claudeacademy.com', 'chatbotclaude.com',
  'anthropic.team', 'ant.dev', 'antspace.dev',
  'anthropic.auth0.com', 'appleid.apple.com', 'servd-anthropic-website.b-cdn.net',
  'anthropic.com.cdn.cloudflare.net', 'anthropic-com.ghost.io', 'cdn.usefathom.com',
  'sift.com', 'siftscience.com', 'withpersona.com', 'persona.org', 'yoti.com',
  'statsigapi.net', 'statsigcdn.com', 'featuregates.org', 'featureassets.org', 'prodregistryv2.org',
  'intercom.io', 'intercomcdn.com', 'intercomassets.com',
  'sentry.io', 'hexagon-analytics.com', 'datadoghq.com',
  'http-intake.logs.us5.datadoghq.com', 'browser-intake-us5-datadoghq.com', 'browser-intake-datadoghq.com',
  'challenges.cloudflare.com', 'cloudflare.com', 'cloudflare-dns.com',
  'cloudflareinsights.com', 'cdnjs.cloudflare.com', 'cloudflareclient.com', 'one.one.one.one',
  'hcaptcha.com', 'arkoselabs.com', 'funcaptcha.com',
  'stripe.com', 'stripe.network', 'stripecdn.com', 'link.com',
  'ip.net.coffee', 'd.ip.net.coffee', 'd.aiip.si', 'ippure.com', 'ping0.cc', 'ipapi.is', 'scamalytics.com',
  'ip-api.com', 'browserleaks.com', 'browserleaks.org', 'dnsleaktest.com', 'bash.ws', 'ipleak.net'
];

export const CLAUDE_STRICT_CIDRS = [
  '160.79.104.0/21', '153.61.208.0/20', '153.61.224.0/22',
  '1.1.1.1/32', '1.0.0.1/32'
];

export const CLOUDFLARE_EDGE_CIDRS = [
  '104.16.0.0/12', '172.64.0.0/13', '162.158.0.0/15', '108.162.192.0/18', '198.41.128.0/17'
];

export const CLAUDE_CIDRS = [...CLAUDE_STRICT_CIDRS, ...CLOUDFLARE_EDGE_CIDRS];

// 无登录 Cookie 的纯静态大文件 / AI 模型权重 / 二进制包仓库 / 音视频流媒体 CDN 白名单
// （保留 github.com / google.com / huggingface.co / pypi.org 等主站走主驻地家宽保 100% 同 IP，仅卸荷数 GB 级静态载荷）
export const STATIC_BULK_OFFLOAD_DOMAINS = [
  // 1. HuggingFace LFS / Xet 大模型权重与公开数据集对象桶（置于 huggingface.co 主站规则之前）
  'cdn-lfs.huggingface.co', 'cdn-lfs-us-1.huggingface.co', 'cdn-lfs-eu-1.huggingface.co',
  'cdn-lfs.hf.co', 'cdn-lfs.hf.space', 'cas-bridge.xethub.hf.co', 'xethub.hf.co',
  'storage.googleapis.com',
  // 2. GitHub Releases / Archive / Raw / LFS / 容器镜像（github.com 主域保留走主家宽）
  'codeload.github.com', 'githubusercontent.com', 'githubassets.com', 'ghcr.io',
  // 3. Python / PyTorch / Conda / npm / Rust / Docker 二进制包分发 CDN
  'files.pythonhosted.org', 'pythonhosted.org', 'download.pytorch.org',
  'conda.anaconda.org', 'repo.anaconda.com',
  'registry.npmjs.org', 'static.crates.io', 'static.rust-lang.org',
  'registry-1.docker.io', 'production.cloudflare.docker.com', 'docker.io',
  // 4. Apple 系统/Xcode 更新与 Google 纯二进制客户端更新域（不含 .google.com 会话 Cookie）
  'swcdn.apple.com', 'updates.cdn-apple.com', 'updates-http.cdn-apple.com',
  'appldnld.apple.com', 'devimages-cdn.apple.com', 'mzstatic.com',
  'dl.google.com', 'gvt1.com', 'gvt2.com',
  // 5. 海外音视频流媒体纯数据流 CDN
  'googlevideo.com', 'ytimg.com', 'ggpht.com',
  'nflxvideo.net', 'ttvnw.net', 'jtvnw.net', 'scdn.co', 'spotifycdn.com',
  'bstarstatic.com', 'akamaized.net', 'byteoversea.com', 'tiktokcdn.com'
];

// Google OAuth 鉴权 + Gemini + AI Studio + Antigravity + NotebookLM + DeepMind 全栈同路（彻底杜绝 Google OAuth 走香港导致区域受限）
export const GEMINI_DOMAINS = [
  'accounts.google.com', 'oauth2.googleapis.com', 'www.googleapis.com',
  'gemini.google.com', 'gemini.google', 'bard.google.com', 'gemini.gstatic.com',
  'aistudio.google.com', 'makersuite.google.com', 'ai.studio', 'generativeai.google',
  'alkalimakersuite-pa.clients6.google.com', 'alkalicore-pa.clients6.google.com',
  'webchannel-alkalimakersuite-pa.clients6.google.com',
  'geminiweb-pa.clients.google.com', 'geminiweb-pa.clients6.google.com',
  'geller-pa.googleapis.com', 'proactivebackend-pa.googleapis.com', 'robinfrontend-pa.googleapis.com',
  'antigravity.googleapis.com', 'antigravity-pa.googleapis.com',
  'antigravity.google.com', 'antigravity.google', 'antigravity.dev', 'antigravity-unleash.goog',
  'appsgenaiserver-pa.googleapis.com', 'appsgenaiserver-pa.clients.google.com', 'appsgenaiserver-pa.clients6.google.com',
  'aicode.googleapis.com', 'aida.googleapis.com',
  'generativelanguage.googleapis.com',
  'notebooklm.google.com', 'notebooklm.google', 'notebook.google.com', 'notebook.google',
  'notebooklm.googleapis.com', 'notebooklm-pa.googleapis.com',
  'jules.google.com', 'jules.google', 'opal.google.com', 'opal.google',
  'deepmind.com', 'deepmind.google', 'stitch.withgoogle.com',
  'ai.google.dev', 'cloudcode-pa.googleapis.com', 'daily-cloudcode-pa.googleapis.com',
  'daily-cloudcode-pa.sandbox.googleapis.com', 'autopush-cloudcode-pa.sandbox.googleapis.com',
  'cloudaicompanion.googleapis.com', 'flow.google.com', 'labs.google'
];

export const OPENAI_DOMAINS = [
  'chatgpt.com', 'openai.com', 'chat.com', 'chatgpt.site', 'openai.org', 'searchgpt.com',
  'oaistatic.com', 'oaiusercontent.com', 'oaistatsig.com',
  'crixet.com', 'openaimerge.com', 'sora.com', 'openai.qualtrics.com',
  'auth0.com', 'cdn.auth0.com', 'workos.com', 'workoscdn.com', 'workos.imgix.net', 'livekit.cloud',
  'openai.com.cdn.cloudflare.net', 'openaiapi-site.azureedge.net',
  'openaiassets.blob.core.windows.net', 'openaicom-api-bdcpf8c6d2e9atf6.z01.azurefd.net',
  'openaicom.imgix.net', 'openaicomproductionae4b.blob.core.windows.net',
  'production-openaicom-storage.azureedge.net'
];

export const OTHER_AI_DOMAINS = [
  'cursor.com', 'cursor.sh', 'cursor-cdn.com', 'cursorapi.com', 'cursorvm.com',
  'openrouter.ai', 'perplexity.ai', 'perplexity.com', 'pplx.ai', 'huggingface.co', 'poe.com', 'poecdn.net', 'groq.com',
  'x.ai', 'grok.com', 'grok.x.com', 'grokipedia.com', 'grokbot.com', 'grokusercontent.com', 'spacex.ai', 'spacexsi.com',
  'meta.ai', 'metaaivm.com', 'metaaiusercontent.com', 'ai.meta.com', 'aidemos.meta.com',
  'mistral.ai', 'together.ai', 'together.xyz', 'fireworks.ai', 'cerebras.ai', 'replicate.com',
  'cohere.ai', 'cohere.com', 'dify.ai', 'langchain.com', 'context7.com',
  'githubcopilot.com', 'copilot.com', 'copilot.microsoft.com', 'copilot.cloud.microsoft',
  'codeium.com', 'codeiumdata.com', 'windsurf.com', 'windsurf.build', 'cline.bot', 'trae.ai', 'kiro.dev',
  'coderabbit.ai', 'devin.ai', 'elevenlabs.io', 'elevenlabs.com', 'elevenlabsusercontent.com',
  'arena.ai', 'artificialanalysis.ai', 'deepwiki.com', 'deepwiki.org', 'manus.im', 'manuscdn.com'
];

// 科研与海外日常核心域（置于 GEOSITE,cn 之前强制走香港大带宽池，防止 geosite:cn 误判导致学术/开发站超时）
export const OVERSEAS_DEV_DAILY_DOMAINS = [
  'google.com', 'gstatic.com', 'googleapis.com', 'googleusercontent.com', 'scholar.google.com',
  'github.com', 'githubusercontent.com', 'githubassets.com', 'github.io', 'ghcr.io',
  'arxiv.org', 'openreview.net', 'semanticscholar.org', 'kaggle.com', 'wandb.ai',
  'npmjs.org', 'npmjs.com', 'pypi.org', 'pythonhosted.org', 'crates.io', 'rust-lang.org',
  'docker.com', 'docker.io', 'wikipedia.org', 'wikimedia.org', 'stackoverflow.com', 'medium.com',
  'youtube.com', 'youtu.be', 'x.com', 'twitter.com', 't.co', 'twimg.com', 'reddit.com', 'redd.it',
  'discord.com', 'discord.gg', 'telegram.org', 't.me', 'notion.so', 'figma.com', 'vercel.app'
];

export function maskIp(host) {
  if (!host) return '';
  const segs = String(host).trim().split('.');
  if (segs.length === 4) return `${segs[0]}.${segs[1]}.··.${segs[3]}`;
  return host.length > 12 ? `${host.slice(0, 6)}··${host.slice(-4)}` : host;
}

export function describeTimeZone(tz) {
  if (!tz) return '未知时区';
  if (tz === 'Asia/Shanghai' || tz === 'Asia/Chongqing' || tz === 'Asia/Harbin' || tz === 'Asia/Urumqi') return '大陆东八区';
  if (tz === 'Asia/Taipei') return '台北时间';
  if (tz === 'Asia/Tokyo') return '东京时间';
  if (tz === 'Asia/Hong_Kong') return '香港时间';
  if (tz === 'America/Los_Angeles' || tz === 'America/Vancouver') return '美西时间';
  if (tz === 'America/New_York' || tz === 'America/Detroit') return '美东时间';
  if (tz === 'America/Chicago') return '美中时间';
  if (tz === 'America/Denver' || tz === 'America/Phoenix') return '美山时间';
  if (tz.startsWith('America/')) return '美国时间';
  return tz.split('/').pop() || tz;
}

export function isMainlandChinaTz(tz = '') {
  return ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi', 'Asia/Kashgar', 'PRC'].includes(tz);
}

export function isTzMatchingRegion(sysTz, regionKey) {
  if (!sysTz || isMainlandChinaTz(sysTz)) return false;
  if (regionKey === 'us' || regionKey === 'us2') return sysTz.startsWith('America/') || sysTz.startsWith('US/');
  if (regionKey === 'tw') return sysTz === 'Asia/Taipei';
  if (regionKey === 'jp') return sysTz === 'Asia/Tokyo';
  if (regionKey === 'hk') return sysTz === 'Asia/Hong_Kong';
  return false;
}

export function parseProxyString(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;

  if (/^https?:\/\/\S+/i.test(raw) && (raw.includes('/sub/') || raw.includes('subscribe') || raw.includes('token='))) {
    return { protocol: 'sub', subUrl: raw, host: '订阅自动解析', port: '443', username: '', password: '' };
  }

  if (raw.toLowerCase().startsWith('vless://')) {
    try {
      const u = new URL(raw);
      let uuid = decodeURIComponent(u.username || '');
      let host = u.hostname;
      let port = u.port;
      if (!port && host) {
        try {
          const pad = host + '='.repeat((4 - (host.length % 4)) % 4);
          const dec = Buffer.from(pad, 'base64').toString('utf8');
          const atIdx = dec.lastIndexOf('@');
          if (atIdx !== -1) {
            const userPart = dec.slice(0, atIdx);
            const hostPart = dec.slice(atIdx + 1);
            uuid = userPart.includes(':') ? userPart.split(':').slice(1).join(':') : userPart;
            [host, port = '443'] = hostPart.split(':');
          }
        } catch {}
      }
      const sp = u.searchParams;
      return {
        protocol: 'vless',
        host,
        port: port || '443',
        uuid,
        sni: sp.get('sni') || sp.get('peer') || '',
        pbk: sp.get('pbk') || '',
        sid: sp.get('sid') || '',
        fp: sp.get('fp') || 'chrome',
        flow: sp.get('xtls') === '2' ? 'xtls-rprx-vision' : (sp.get('flow') || ''),
        ispNote: sp.get('remark') ? decodeURIComponent(sp.get('remark')) : ''
      };
    } catch {}
  }

  try {
    if (raw.includes('://')) {
      const u = new URL(raw);
      const p = u.protocol.replace(':', '').toLowerCase();
      return {
        protocol: (p === 'http' || p === 'https') ? 'http' : 'socks5',
        host: u.hostname,
        port: u.port,
        username: decodeURIComponent(u.username || ''),
        password: decodeURIComponent(u.password || '')
      };
    }
  } catch {}

  if (raw.includes('@')) {
    const [authPart, hostPart] = raw.split('@');
    const [username, ...passRest] = authPart.split(':');
    const [host, port] = hostPart.split(':');
    if (host && port) {
      return { protocol: 'socks5', host: host.trim(), port: port.trim(), username: (username || '').trim(), password: passRest.join(':').trim() };
    }
  }

  const parts = raw.split(':');
  if (parts.length >= 4) {
    const [host, port, username, ...passRest] = parts;
    return { protocol: 'socks5', host: host.trim(), port: port.trim(), username: username.trim(), password: passRest.join(':').trim() };
  }
  if (parts.length === 2) {
    return { protocol: 'socks5', host: parts[0].trim(), port: parts[1].trim(), username: '', password: '' };
  }
  return null;
}
