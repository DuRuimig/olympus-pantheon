import fs from "node:fs";
import path from "node:path";
import { MUSE_HUB_ROOT, OLYMPUS_ROOT } from "./config-paths.mjs";

/**
 * OLYMPUS SUITE — Canonical 8-Door 360° Circular Pantheon Registry (45° per bay)
 * Aligned with OLYMPUS_DESIGN_BIBLE.md §六.1 & OLYMPUS_MASTER_HANDOFF.md §一.2
 */
export const PANTHEON_DEITIES = [
  {
    index: 0,
    angle: 0,
    id: "zeus",
    numeral: "I",
    latin: "I · ZEUS",
    nameZh: "宙斯",
    sanctumTitle: "I · ZEUS — 宙斯雷霆统帅内殿",
    domainZh: "主动式全能个人 AI 助手与双端统帅",
    defaultLifecycle: "active",
    sliceKey: "zeus",
    crestId: "zeus",
    crestTitle: "展翼雷霆双翼鹰 · 十二星盘外环",
    phaseTag: "首批核心 · 底座就绪",
    assetPath: "./src/zeus",
    summary:
      "展示本地事件、消息通道和按需调用命令行工具的交互流程。公开预览使用模拟状态。",
    pillars: [
      { label: "自主节律心跳", detail: "事件神经 + 免打扰控频合并阀", metric: "事件合并" },
      { label: "双端统御通道", detail: "Mac 原生接口 × 飞书出站 WebSocket", metric: "出站连接" },
      { label: "独立大脑引擎", detail: "专属 CLI 按需瞬启 · 完事即退", metric: "按需调用" },
      { label: "跨神号令总线", detail: "直调 HERMES / MUSE / ARTEMIS 接口", metric: "高危弹卡放行" },
    ],
  },
  {
    index: 1,
    angle: 45,
    id: "hermes",
    numeral: "II",
    latin: "II · HERMES",
    nameZh: "赫尔墨斯",
    sanctumTitle: "II · HERMES — 赫尔墨斯跨界移居内殿",
    domainZh: "路由配置与状态预览",
    defaultLifecycle: "active",
    sliceKey: "hermes",
    crestId: "hermes",
    crestTitle: "展翼双蛇杖 · 经纬子午线星环",
    phaseTag: "核心已点亮 · 大圆罗经与浑天星盘",
    assetPath: "./src/hermes",
    summary:
      "预览地区、路由配置与连接状态。公开沙盘中的演示数据不代表实际网络检测结果。",
    pillars: [
      { label: "地区配置", detail: "预览地区选项", metric: "示例" },
      { label: "路由视图", detail: "配置状态展示", metric: "示例" },
      { label: "浏览器配置", detail: "配置档案预览", metric: "示例" },
      { label: "检测面板", detail: "检查项说明", metric: "示例" },
    ],
  },
  {
    index: 2,
    angle: 90,
    id: "muse",
    numeral: "III",
    latin: "III · MUSE",
    nameZh: "缪斯",
    sanctumTitle: "III · MUSE — 缪斯四舱记忆与会话接力内殿",
    domainZh: "分区记忆与会话接力",
    defaultLifecycle: "active",
    sliceKey: "muse",
    crestId: "muse",
    crestTitle: "九星古典竖琴 · 对称水镜波纹弧",
    phaseTag: "核心已点亮 · 四舱与会话接力",
    assetPath: "../muse-memory-hub",
    summary:
      "按类别和访问规则筛选记忆，展示会话提取、消息脱敏与接力文件校验。",
    pillars: [
      { label: "分区访问", detail: "同一数据库内按类别和项目范围筛选", metric: "4 Vaults" },
      { label: "会话接力", detail: "校验提取并脱敏后的用户消息", metric: "SHA-256" },
      { label: "原生双钩防爆闸", detail: "拦截全量读旧日志 · 55% 静默落盘 / 70% 换窗预警", metric: "PreToolUse" },
      { label: "桌宠轻量化退役", detail: "按需推门检阅并一键退役旧常驻桌宠悬浮窗", metric: "按需界面" },
    ],
  },
  {
    index: 3,
    angle: 135,
    id: "artemis",
    numeral: "IV",
    latin: "IV · ARTEMIS",
    nameZh: "阿尔忒弥斯",
    sanctumTitle: "IV · ARTEMIS — 阿尔忒弥斯月夜狩猎台",
    domainZh: "24h 海外情报捕猎雷达控制台",
    defaultLifecycle: "active",
    sliceKey: "artemis",
    crestId: "artemis",
    crestTitle: "新月银弓 · 极星十字箭芒",
    phaseTag: "已确认高需 · 待迁入总殿",
    assetPath: "../artemis-radar",
    summary:
      "99% 监听算力留在远程海外 VPS，本机零爬虫驻留；可视化管理狩猎关键词与频道靶盘，归档高价值优惠、漏洞与 AI 动态线报。",
    pillars: [
      { label: "海外哨兵心跳", detail: "2C4G 远程 VPS 守护进程状态巡检", metric: "Mac 0 爬虫" },
      { label: "狩猎靶盘配置", detail: "watchlist.yaml 关键词与 TG 频道增删", metric: "热更新同步" },
      { label: "情报石匣归档", detail: "神车 / Bug / AI 动态本地全文速查", metric: "本地 SQLite" },
      { label: "会话续期辅助", detail: "登录态健康检测与低频一键续期", metric: "零弹窗打扰" },
    ],
  },
  {
    index: 4,
    angle: 180,
    id: "athena",
    numeral: "V",
    latin: "V · ATHENA",
    nameZh: "雅典娜",
    sanctumTitle: "V · ATHENA — 雅典娜智慧藏书与远征台",
    domainZh: "三维重建文献谱系与远程 GPU 主机阵列",
    defaultLifecycle: "sealed",
    sliceKey: "sealed",
    crestId: "athena",
    crestTitle: "几何猫头鹰神盾 · 橄榄枝星环",
    phaseTag: "演进池 · 封印待点亮",
    assetPath: "../athena-research",
    summary:
      "衔接三维重建学习地图、论文精读索引与远程多卡 GPU 算力节点 SSH 隧道及实验工作区同步。",
    pillars: [],
  },
  {
    index: 5,
    angle: 225,
    id: "apollo",
    numeral: "VI",
    latin: "VI · APOLLO",
    nameZh: "阿波罗",
    sanctumTitle: "VI · APOLLO — 阿波罗日晷额度预言台",
    domainZh: "全平台 AI 配额刷新倒计时与官方重置动态",
    defaultLifecycle: "sealed",
    sliceKey: "sealed",
    crestId: "apollo",
    crestTitle: "十二芒日轮星晷",
    phaseTag: "演进池 · 封印待点亮",
    assetPath: "../apollo-quota",
    summary:
      "零中间人代理直读本地状态库，汇总 Ultra / Claude / Codex 5h 与周配额日晷倒计时及各家官方免费重置信息。",
    pillars: [],
  },
  {
    index: 6,
    angle: 270,
    id: "poseidon",
    numeral: "VII",
    latin: "VII · POSEIDON",
    nameZh: "波塞冬",
    sanctumTitle: "VII · POSEIDON — 波塞冬算力潮汐调度台",
    domainZh: "Colab Ultra 2,000 CCU 潮汐监控与自动断流阀",
    defaultLifecycle: "sealed",
    sliceKey: "sealed",
    crestId: "poseidon",
    crestTitle: "几何三叉戟星盘",
    phaseTag: "演进候选 · 封印待点亮",
    assetPath: null,
    summary:
      "监控 Google Colab Ultra 2,000 CCU 消耗速率，支持一键批处理跑完立即释放 A100/L4 实例防空转扣点。",
    pillars: [],
  },
  {
    index: 7,
    angle: 315,
    id: "hades",
    numeral: "VIII",
    latin: "VIII · HADES",
    nameZh: "哈迪斯",
    sanctumTitle: "VIII · HADES — 哈迪斯冥府秘钥与清扫库",
    domainZh: "API 密钥加密封印匣与膨胀缓存深渊清扫炉",
    defaultLifecycle: "sealed",
    sliceKey: "sealed",
    crestId: "hades",
    crestTitle: "双叉冥府秘钥纹章",
    phaseTag: "演进候选 · 封印待点亮",
    assetPath: null,
    summary:
      "集中加密保管多平台 API 凭据与环境变量，并一键清扫本机隐藏膨胀的 AI 临时碎片文件。",
    pillars: [],
  },
];

function checkDeityAssetPresent(deity) {
  if (deity.id === "zeus" || deity.id === "hermes") return true;
  if (deity.id === "muse") {
    return fs.existsSync(path.join(MUSE_HUB_ROOT, "src", "db.mjs")) ||
      fs.existsSync(path.join(OLYMPUS_ROOT, "config", "demo-capsules.json"));
  }
  if (!deity.assetPath) return false;
  return fs.existsSync(path.resolve(OLYMPUS_ROOT, deity.assetPath));
}

export function buildPantheonSnapshot(lifecycleOverrides = {}) {
  const n = PANTHEON_DEITIES.length;
  const enriched = PANTHEON_DEITIES.map((d) => {
    const lifecycle = lifecycleOverrides[d.id] || d.defaultLifecycle;
    const assetPresent = checkDeityAssetPresent(d);
    return {
      ...d,
      lifecycle,
      effectiveSlice: lifecycle === "active" ? d.sliceKey : "sealed",
      assetPresent,
    };
  });

  return enriched.map((d, idx) => {
    const left = enriched[(idx - 1 + n) % n];
    const right = enriched[(idx + 1) % n];
    return {
      ...d,
      neighbors: {
        leftId: left.id,
        leftLatin: left.latin,
        leftState: left.lifecycle === "active" ? "standby" : "sealed",
        rightId: right.id,
        rightLatin: right.latin,
        rightState: right.lifecycle === "active" ? "standby" : "sealed",
      },
    };
  });
}
