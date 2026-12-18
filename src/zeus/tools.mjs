/**
 * I · ZEUS — Three-Tier Aegis Sovereign Toolset & Idempotent Receipt Executor
 * - L1 (Green): Read-only Mac inspection, Chrome tab reading, webpage extraction, screen capture,
 *               MUSE memory query (physical lock on personal_inner), reminders, Aquila radar scan.
 * - L2 (Amber): Scoped workspace/note write with automatic snapshot backup before overwrite.
 * - L3 (Crimson Warrant): Irreversible deletions, killing critical processes, stopping remote GPUs,
 *                         outbound external publishing/payment, or mutating online proxy routes ->
 *                         Suspended in `warrants` table + simultaneous Mac Top-Right Banner & Feishu Alert!
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveMuseHubRoot } from "../config-paths.mjs";
import { sendMacSystemNotification } from "./herald.mjs";
import { invokeLocalCodexSapper, rawHttpJsonRequest } from "./llm-router.mjs";
import { extractDocumentText, findRecentAttachment, generateAndSendDocument } from "./doc-studio.mjs";
import { analyzeLocalImage, generateAndSendImage } from "./media-vision.mjs";
import { searchConversationRecall } from "./recall.mjs";
import { addReminder, manageReminders } from "./reminders.mjs";
import { executeFeishuBase, executeFeishuCalendar, executeFeishuDocs, executeFeishuTask } from "./feishu-workspace.mjs";
import {
  buildDynamicMcpOpenAiTools,
  invokeMcpTool,
  isMcpToolReadOnlyCacheable,
  parseMcpToolFunctionName,
} from "./mcp-bridge.mjs";
import { manageToolbox } from "./toolbox.mjs";
import { fetchWebpageDigest, manageWebWatch, runDeepWebResearch } from "./web-watcher.mjs";
import { canonicalReceiptHash, PROJECT_ROOT, ZEUS_DATA_DIR, ZEUS_FILES_DIR, zeusDb } from "./store.mjs";

let bgTaskBridge = null;
export function registerBackgroundTaskToolBridge(bridge) {
  bgTaskBridge = bridge;
}

const BACKUP_DIR = path.join(ZEUS_DATA_DIR, "backups");
fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });

const WARRANT_TTL_MS = 10 * 60_000;

// High-risk patterns that MUST trigger L3 Aegis Dual-Auth Warrant
const HIGH_RISK_SHELL_PATTERNS = [
  /\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+|\S+)/i,
  /\bsudo\b/i,
  /\b(kill|pkill|killall)\b/i,
  /\b(shutdown|reboot|halt|pmset\s+sleepnow)\b/i,
  /\b(mkfs|dd\s+if=|diskutil\s+erase)/i,
  /\b(launchctl\s+(unload|bootout|remove))\b/i,
  /\b(networksetup|systemsetup|hermes-tun-guard)\b/i,
  /\b(git\s+push\s+--force|git\s+reset\s+--hard)\b/i,
  /\b(colab.*stop|stop_session)\b/i,
  /\$\([^)]+\)|`[^`]+`/, // command substitution
  /\bfind\b[^\n]*-delete\b/i,
  /\b(curl|wget)\b[^\n]*\|\s*(ba|z)?sh\b/i,
  /\bpython3?\b[^\n]*\b(remove|unlink|rmtree)\b/i,
  /\bosascript\b[^\n]*administrator\s+privileges/i,
  /\blark-cli\b/i,
];

export function classifyShellCommandRisk(cmd) {
  const s = String(cmd || "").trim();
  if (!s) return { tier: "L1", reason: "empty" };
  for (const re of HIGH_RISK_SHELL_PATTERNS) {
    if (re.test(s)) {
      return { tier: "L3", reason: `命中高危操作红线 (${re.source})` };
    }
  }
  if (/(>|>>|\btee\b|\bmv\b|\bcp\b|\bsed\s+-i)/i.test(s)) {
    // Escalate writes touching sensitive paths or Desktop straight to L3
    if (/(data\/zeus|\.vault\.key|\.ssh|\/Desktop\b|~\/Desktop\b)/i.test(s)) {
      return { tier: "L3", reason: "涉及敏感目录或桌面写入，需双端准奏" };
    }
    return { tier: "L2", reason: "涉及本地文件写入变更" };
  }
  return { tier: "L1", reason: "只读安全巡检命令" };
}

function nextRandomWarrantId() {
  return `W-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

export function normalizeWarrantId(rawId) {
  const s = String(rawId || "").trim().toUpperCase();
  if (!s) return "";
  const num = s.match(/^W-0*(\d+)$/);
  if (num) return `W-${num[1].padStart(3, "0")}`;
  return s;
}

/**
 * Dedicated L2 Workspace File Writer with mandatory pre-overwrite snapshot backup into data/zeus/backups/.
 * Blocks writes into Desktop, .ssh, system directories, and data/zeus itself.
 */
export function writeWorkspaceFileWithBackup({ filePath, content }) {
  const raw = String(filePath || "").trim();
  if (!raw) throw new Error("文件路径不能为空");
  const resolved = path.resolve(raw.startsWith("~/") ? path.join(os.homedir(), raw.slice(2)) : raw);
  const home = os.homedir();
  const forbiddenPrefixes = [
    path.resolve(ZEUS_DATA_DIR),
    path.join(home, "Desktop"),
    path.join(home, ".ssh"),
    "/System",
    "/Library",
    "/etc",
    "/usr",
  ];
  const checkForbidden = (p) => forbiddenPrefixes.some((pre) => p === pre || p.startsWith(`${pre}${path.sep}`));
  if (checkForbidden(resolved)) {
    throw new Error("禁止写入受保护目录（data/zeus、桌面、.ssh 或系统目录）");
  }

  const parentDir = path.dirname(resolved);
  fs.mkdirSync(parentDir, { recursive: true });
  const realParent = fs.realpathSync(parentDir);
  const realTarget = path.join(realParent, path.basename(resolved));
  if (checkForbidden(realTarget)) {
    throw new Error("解析后的真实路径命中受保护目录，已中止写入");
  }

  let backupPath = null;
  if (fs.existsSync(realTarget)) {
    const st = fs.lstatSync(realTarget);
    if (!st.isFile()) {
      throw new Error("仅允许修改普通文件，拒绝覆盖目录或符号链接");
    }
    const dirHash = crypto.createHash("sha256").update(realTarget).digest("hex").slice(0, 12);
    const fileBkDir = path.join(BACKUP_DIR, dirHash);
    fs.mkdirSync(fileBkDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeBase = path.basename(realTarget).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_");
    backupPath = path.join(fileBkDir, `${stamp}_${crypto.randomBytes(2).toString("hex")}_${safeBase}`);
    // Mandatory pre-write snapshot; abort if backup fails
    fs.copyFileSync(realTarget, backupPath, fs.constants.COPYFILE_EXCL);
    try { fs.chmodSync(backupPath, 0o600); } catch {}

    // Retain at most 10 newest backups per file
    try {
      const entries = fs.readdirSync(fileBkDir).sort();
      while (entries.length > 10) {
        const oldest = entries.shift();
        if (oldest) fs.rmSync(path.join(fileBkDir, oldest), { force: true });
      }
    } catch {}
  }

  // Atomic temp write + rename
  const tmpFile = path.join(realParent, `.zeus-tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.writeFileSync(tmpFile, String(content ?? ""), { encoding: "utf8", flag: "wx" });
    fs.renameSync(tmpFile, realTarget);
  } finally {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
  }

  return { ok: true, path: realTarget, backupPath, bytes: Buffer.byteLength(String(content ?? ""), "utf8") };
}

export async function createAegisWarrant({
  taskId = "",
  source = "mac",
  title,
  commandPreview,
  impactScope,
  actionType = "shell",
  actionPayload = {},
  onCreatedNotify = null,
}) {
  const id = nextRandomWarrantId();
  const now = new Date().toISOString();
  zeusDb.prepare(`
    INSERT INTO warrants (
      id, task_id, source, title, command_preview, impact_scope,
      action_type, action_payload_json, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
  `).run(
    id,
    taskId,
    source,
    title,
    commandPreview,
    impactScope,
    actionType,
    JSON.stringify(actionPayload),
    now
  );

  // 1. Trigger Native macOS Top-Right Notification Banner with Approve/Dismiss action buttons!
  sendMacSystemNotification({
    title: `神盾高危待准奏 · ${id}`,
    subtitle: title,
    body: `${commandPreview.slice(0, 90)}（点击或于飞书回「准」放行）`,
    category: "ZEUS_WARRANT",
    wing: "aegis",
    warrantId: id,
  }).catch(() => {});

  // 2. Notify Feishu / SSE via callback if registered
  if (typeof onCreatedNotify === "function") {
    try {
      await onCreatedNotify({ id, title, commandPreview, impactScope });
    } catch {
      // ignore
    }
  }

  return { id, status: "pending", title, commandPreview, impactScope, createdAt: now };
}

export async function decideAndExecuteWarrant({ id, decision, decidedBy = "mac" }) {
  const normId = normalizeWarrantId(id);
  const row = zeusDb.prepare("SELECT * FROM warrants WHERE id = ?").get(normId)
    || zeusDb.prepare("SELECT * FROM warrants WHERE id = ?").get(String(id || "").trim());
  if (!row) throw new Error(`未找到敕书 ${id}`);
  if (row.status !== "pending") {
    return { ok: true, id: row.id, alreadyDecided: true, status: row.status, executionResult: row.execution_result };
  }

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const createdMs = Date.parse(row.created_at) || 0;
  if (createdMs > 0 && nowMs - createdMs > WARRANT_TTL_MS) {
    zeusDb.prepare(
      "UPDATE warrants SET status = 'expired', execution_result = '敕书已超过 10 分钟有效期自动作废', decided_at = ? WHERE id = ? AND status = 'pending'"
    ).run(now, row.id);
    return { ok: false, id: row.id, expired: true, status: "expired", executionResult: "敕书已超过 10 分钟有效期自动作废，请重新发起" };
  }

  if (decision !== "approved") {
    const disClaim = zeusDb.prepare(
      "UPDATE warrants SET status = 'dismissed', decided_by = ?, execution_result = '已由统帅驳回中止', decided_at = ? WHERE id = ? AND status = 'pending'"
    ).run(decidedBy, now, row.id);
    if (disClaim.changes !== 1) {
      const latest = zeusDb.prepare("SELECT status, execution_result FROM warrants WHERE id = ?").get(row.id);
      return { ok: true, id: row.id, alreadyDecided: true, status: latest?.status || "unknown", executionResult: latest?.execution_result || "" };
    }
    return { ok: true, id: row.id, status: "dismissed", executionResult: "已由统帅驳回中止" };
  }

  // Atomic claim: ONLY one caller (Mac or Feishu) can transition pending -> executing!
  const claim = zeusDb.prepare(
    "UPDATE warrants SET status = 'executing', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'pending'"
  ).run(decidedBy, now, row.id);
  if (claim.changes !== 1) {
    const latest = zeusDb.prepare("SELECT status, execution_result FROM warrants WHERE id = ?").get(row.id);
    return { ok: true, id: row.id, alreadyDecided: true, status: latest?.status || "unknown", executionResult: latest?.execution_result || "" };
  }

  // Execute approved action exactly once
  let execSummary = "准奏放行完毕";
  let execOk = true;
  try {
    const payload = JSON.parse(row.action_payload_json || "{}");
    if (row.action_type === "shell" && payload.command) {
      execSummary = await runRawShell(payload.command, payload.cwd || os.homedir(), 25000);
    } else if (row.action_type === "write_file" && payload.filePath !== undefined) {
      const wr = writeWorkspaceFileWithBackup({ filePath: payload.filePath, content: payload.content });
      execSummary = `文件已安全落盘: ${wr.path} (${wr.bytes} B${wr.backupPath ? ` · 已备份` : ""})`;
    } else if (row.action_type === "mcp_write" && payload.serverId && payload.toolName) {
      const mcpRes = await invokeMcpTool({
        serverId: payload.serverId,
        toolName: payload.toolName,
        argsObj: payload.argsObj || {},
        taskId: row.task_id || "warrant",
        source: decidedBy,
        bypassWarrantAfterApproval: true,
      });
      if (!mcpRes?.ok) {
        throw new Error(mcpRes?.error || `MCP 写操作 ${payload.serverId}.${payload.toolName} 执行失败`);
      }
      const rawPreview = typeof mcpRes.data === "string" ? mcpRes.data : JSON.stringify(mcpRes.data ?? {});
      execSummary = `MCP 写工具 ${payload.serverId}.${payload.toolName} 已执毕: ${rawPreview.slice(0, 600)}`;
    } else if (row.action_type === "synthetic_demo") {
      execSummary = payload.demoResult || "模拟高危巡检指令已安全执行完毕";
    }
  } catch (err) {
    execOk = false;
    execSummary = `执行异常: ${String(err?.message || err)}`;
  }

  const finalStatus = execOk ? "approved" : "failed";
  zeusDb.prepare("UPDATE warrants SET status = ?, decided_by = ?, execution_result = ?, decided_at = ? WHERE id = ?")
    .run(finalStatus, decidedBy, execSummary.slice(0, 2000), new Date().toISOString(), row.id);

  sendMacSystemNotification({
    title: execOk ? `敕书已准奏执毕 · ${row.id}` : `敕书执行异常 · ${row.id}`,
    subtitle: `放行端：${decidedBy === "feishu" ? "鸿蒙 7 飞书" : "Mac 本殿"}`,
    body: execSummary.slice(0, 120),
    wing: "aegis",
  }).catch(() => {});

  return { ok: execOk, id: row.id, status: finalStatus, decidedBy, executionResult: execSummary };
}

function runRawShell(command, cwd = os.homedir(), timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile("/bin/zsh", ["-lc", command], { cwd, timeout: timeoutMs, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
      const out = `${stdout || ""}${stderr ? `\n${stderr}` : ""}`.trim();
      if (err && !out) {
        reject(err);
        return;
      }
      resolve(out.slice(0, 4000) || "(命令执行完成，零标准输出)");
    });
  });
}

export async function captureMacScreenToZeusFiles() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `mac-screen-${stamp}.png`;
  const absPath = path.join(ZEUS_FILES_DIR, filename);
  return new Promise((resolve) => {
    execFile("/usr/sbin/screencapture", ["-x", absPath], { timeout: 8000 }, (err) => {
      if (err || !fs.existsSync(absPath)) {
        resolve({ ok: false, error: String(err?.message || "截屏失败，请确认屏幕录制权限开启") });
        return;
      }
      const kb = Math.round((fs.statSync(absPath).size / 1024) * 10) / 10;
      resolve({ ok: true, filename, absPath, sizeKb: kb });
    });
  });
}

export async function readDailyChromeActiveTabs() {
  const script = `
    if application "Google Chrome" is running then
      tell application "Google Chrome"
        set outList to {}
        set winCount to count of windows
        if winCount > 0 then
          set activeTab to active tab of front window
          set actTitle to title of activeTab
          set actUrl to URL of activeTab
          set tabSummaries to "当前激活页: " & actTitle & " (" & actUrl & ")\\n"
          set tList to tabs of front window
          set idx to 1
          repeat with t in tList
            if idx <= 10 then
              set tabSummaries to tabSummaries & "[" & idx & "] " & (title of t) & " -> " & (URL of t) & "\\n"
            end if
            set idx to idx + 1
          end repeat
          return tabSummaries
        else
          return "Google Chrome 已运行，但当前无打开的浏览器窗口。"
        end if
      end tell
    else
      return "Google Chrome 当前未打开运行。"
    end if
  `;
  return new Promise((resolve) => {
    execFile("/usr/bin/osascript", ["-e", script], { timeout: 6000 }, (err, stdout) => {
      if (err) {
        resolve({ ok: false, error: String(err.message || err) });
        return;
      }
      resolve({ ok: true, summary: String(stdout || "").trim() });
    });
  });
}

export async function inspectMacAndPantheonHealth() {
  const load = os.loadavg().map((n) => n.toFixed(2)).join(" / ");
  const freeMemGb = (os.freemem() / (1024 ** 3)).toFixed(1);
  const totalMemGb = (os.totalmem() / (1024 ** 3)).toFixed(0);
  let pyProcs = "";
  try {
    pyProcs = await runRawShell("ps aux | grep -E 'python|train|colab|verge-mihomo' | grep -v grep | head -n 8", os.homedir(), 4000);
  } catch {
    pyProcs = "无活跃重型实验进程";
  }

  let hermesStatus = "待命";
  try {
    const res = await rawHttpJsonRequest({ url: "http://127.0.0.1:17880/api/hermes/status", timeoutMs: 2500 });
    if (res.statusCode === 200 && res.json) {
      const mainRoute = res.json?.state?.routes?.claude || "us";
      hermesStatus = `在线 (:17897 主驻地 ${String(mainRoute).toUpperCase()})`;
    }
  } catch {
    hermesStatus = "未唤醒";
  }

  return {
    ok: true,
    summary: [
      `Mac 负载 (1/5/15m): ${load} · 可用内存: ${freeMemGb} GB / ${totalMemGb} GB`,
      `II · HERMES 跨界路由: ${hermesStatus}`,
      `关键后台进程巡检:\n${pyProcs || "当前无 Python 训练长进程"}`,
    ].join("\n"),
  };
}

function resolveMuseDbPath() {
  if (process.env.ZEUS_MUSE_DB_PATH) return process.env.ZEUS_MUSE_DB_PATH;
  return path.join(resolveMuseHubRoot(), "data", "memory_hub.sqlite");
}

export function queryMuseWorkResearchMemories(keyword = "") {
  const museDbPath = resolveMuseDbPath();
  if (!fs.existsSync(museDbPath)) {
    return { ok: false, items: [], note: "MUSE 记忆库配置错误：未检出 memory_hub.sqlite" };
  }
  let mdb = null;
  try {
    mdb = new DatabaseSync(museDbPath, { open: true, readOnly: true, timeout: 5000 });
    // Strictly physical lock: ONLY query global_base and work_research with privacy_lock=0, NEVER personal_inner!
    const q = `%${String(keyword || "").trim()}%`;
    const rows = mdb.prepare(`
      SELECT title, content, vault, updated_at
      FROM memory_items
      WHERE vault IN ('global_base', 'work_research')
        AND status = 'active'
        AND privacy_lock = 0
        AND (title LIKE ? OR content LIKE ?)
      ORDER BY updated_at DESC
      LIMIT 6
    `).all(q, q);
    return { ok: true, items: rows };
  } catch (err) {
    return { ok: false, items: [], note: String(err?.message || err) };
  } finally {
    if (mdb) {
      try { mdb.close(); } catch {}
    }
  }
}

export async function stripHtmlToCleanProse(url) {
  const res = await rawHttpJsonRequest({
    url,
    method: "GET",
    headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
    timeoutMs: 12000,
  });
  const html = String(res.raw || "");
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : url;
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  const sha256 = crypto.createHash("sha256").update(text).digest("hex");
  return { title, text: text.slice(0, 3600), sha256, statusCode: res.statusCode };
}

export const ZEUS_OPENAI_TOOLS = [
  {
    type: "function",
    function: {
      name: "inspect_mac_and_pantheon",
      description: "巡检 Mac 负载、可用内存、正在运行的 Python/科研实验进程及兄弟主神 (HERMES 路由等) 状态。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "read_chrome_tabs",
      description: "读取本机日常 Google Chrome 当前打开的前排标签页标题与链接（零弹窗不抢焦点）。",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "capture_mac_screen",
      description: "静音截取 Mac 当前桌面高清画面，保存至内殿并可同步发送至鸿蒙 7 飞书。",
      parameters: {
        type: "object",
        properties: {
          sendToFeishu: { type: "boolean", description: "是否将截图直接回传至用户个人飞书" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_webpage_digest",
      description: "安全抓取公网 URL 网页主正文（自动去除脚本/导航噪音、防内网 SSRF、上限 24KB），可选一键归档至 III · MUSE 科研记忆舱。",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "完整 http/https 公网链接" },
          maxChars: { type: "number", description: "可选：最大提取字符数（默认 18000，上限 24576）" },
          saveToMuse: { type: "boolean", description: "可选：是否同步以 [untrusted-web] 前缀归档入 MUSE work_research 舱" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_attached_document",
      description: "读取并解析用户传入的 PDF、DOCX、XLSX、Markdown、CSV 或代码/文本附件（支持按页码或行号区间分页精读；未传 filename 时自动关联最近 15 分钟内的传入文档）。",
      parameters: {
        type: "object",
        properties: {
          filename: { type: "string", description: "可选：附件文件名或工作区安全路径（省略则自动匹配最近传入文档）" },
          pageStart: { type: "number", description: "可选：起始页码（PDF 从 1 开始）或起始行号" },
          pageEnd: { type: "number", description: "可选：结束页码或结束行号" },
          maxChars: { type: "number", description: "可选：单次最大返回字符数（默认 18000）" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_and_send_document",
      description: "将结构化 Markdown 内容排版生成印刷级 A4 PDF、规范 Word (.docx) 或 Markdown (.md) 文件，并可经持久队列直发用户个人飞书（仅在用户明确要求生成/导出文件时调用）。",
      parameters: {
        type: "object",
        properties: {
          format: { type: "string", enum: ["pdf", "docx", "md"], description: "目标文档格式：pdf / docx / md" },
          title: { type: "string", description: "文档标题" },
          markdownContent: { type: "string", description: "完整 Markdown 正文（支持标题、列表、表格、引用与代码块）" },
          sendToFeishu: { type: "boolean", description: "是否将生成的文件直接发送至用户个人飞书" },
        },
        required: ["format", "title", "markdownContent"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "inspect_attached_image",
      description: "使用多模态视觉模型查看并识别用户传入的图片或截图内容（自动关联最近 15 分钟内传入的图片，支持提取报错原文、公式、图表与界面细节）。",
      parameters: {
        type: "object",
        properties: {
          filename: { type: "string", description: "可选：图片文件名（省略则自动匹配最近传入图片）" },
          question: { type: "string", description: "针对该图片的具体观察或提取问题" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_and_send_image",
      description: "调用 Nano Banana 3 云端生图模型按描述生成高清图像，保存至本地并可直发个人飞书。",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "清晰具体的画面生成提示词" },
          aspectRatio: { type: "string", enum: ["1:1", "16:9", "9:16", "4:3", "3:4"], description: "画幅比例，默认 1:1" },
          sendToFeishu: { type: "boolean", description: "是否将生成的图片发送至用户个人飞书" },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "deep_web_research",
      description: "使用 Gemini 4 Carbon + 实时 Google Search 对指定课题做深度联网调研，输出带权威引用链接的结构化中文报告，并可选直接导出为 PDF/DOCX/MD。",
      parameters: {
        type: "object",
        properties: {
          topic: { type: "string", description: "深度调研主题或问题" },
          focus: { type: "string", description: "可选：重点关注的对比维度、技术指标或时间范围" },
          exportFormat: { type: "string", enum: ["pdf", "docx", "md"], description: "可选：若用户要求导出文件，指定 pdf / docx / md" },
          sendToFeishu: { type: "boolean", description: "可选：导出文件后是否同步发送至个人飞书" },
        },
        required: ["topic"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "manage_web_watch",
      description: "管理任意公网网页的定时变动监测（0-Token 哈希巡检，内容实质变更时自动提炼摘要推送飞书）。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "list", "pause", "resume", "remove", "check_now"], description: "操作类型" },
          name: { type: "string", description: "add 时的监测名称（如「CVPR 2027 通知页」）" },
          url: { type: "string", description: "公网 http/https URL" },
          id: { type: "number", description: "pause / resume / remove / check_now 时的条目 ID" },
          intervalMin: { type: "number", description: "巡检间隔分钟数（最小 30，默认 180）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_muse_memories",
      description: "检索 III · MUSE 记忆典藏中的通用与科研工程记忆（自动物理隔离私密心绪舱）。",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "检索关键词" },
        },
        required: ["keyword"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "schedule_reminder",
      description: "为用户创建一次性或周期性（每日/工作日/每周指定星期/每N小时）北京时间待办提醒，到点主动弹 Mac 通知并推送飞书。",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "提醒事项内容（可直接含自然语言时间如「每天 23:00 复盘」）" },
          minutesFromNow: { type: "number", description: "可选：多少分钟后触发（指定了 isoTime 或自然语言时刻时可省略）" },
          isoTime: { type: "string", description: "可选：精确首次触发时间 ISO8601 字符串" },
          recurrence: {
            type: "string",
            description: "可选：周期规则 'once' | 'daily' | 'weekdays' | 'weekly:1,3,5'（1-7代表周一至周日）| 'every_hours:2'（1-168小时）",
          },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "manage_reminders",
      description: "管理北京时间提醒与待办：查询列表、标记完成、暂停、恢复、顺延推迟或删除。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "complete", "pause", "resume", "snooze", "delete"],
            description: "操作类型",
          },
          id: { type: "integer", description: "提醒编号（complete / pause / resume / delete 必填；snooze 留空时自动顺延刚触发提醒）" },
          minutes: { type: "integer", description: "snooze 顺延分钟数（默认 30）" },
          includeDone: { type: "boolean", description: "list 时是否包含已完成条目（默认 false）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "feishu_docs",
      description: "访问统帅个人飞书云文档/知识库（受控个人 Profile）：搜索文档、读取文档 Markdown 正文（自动截断 <= 16000 字）或新建 Markdown 云文档。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["search", "fetch", "create"], description: "操作类型" },
          query: { type: "string", description: "search 时的搜索关键词" },
          doc: { type: "string", description: "fetch 时的飞书文档 URL 或 token" },
          title: { type: "string", description: "create 时的新文档标题" },
          markdownContent: { type: "string", description: "create 时的 Markdown 正文内容" },
          parentToken: { type: "string", description: "create 时可选的目标文件夹 token" },
          pageSize: { type: "integer", description: "search 返回条数（1-20，默认 10）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "feishu_base",
      description: "访问统帅个人飞书多维表格（Bitable）：读取数据表清单、查询记录（上限 <= 50 条）或向指定表安全追加单条记录（禁止删表/改结构）。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list_tables", "list_records", "add_record"], description: "操作类型" },
          baseToken: { type: "string", description: "多维表格 URL 或 app token" },
          tableId: { type: "string", description: "数据表 ID（tbl...，list_records 与 add_record 必填）" },
          limit: { type: "integer", description: "最大返回条数（1-50，默认 30）" },
          viewId: { type: "string", description: "可选：视图 ID" },
          filterJson: { type: "string", description: "可选：筛选条件 JSON 字符串" },
          fields: { type: "object", description: "add_record 时要追加的字段名到字段值映射对象", additionalProperties: true },
        },
        required: ["action", "baseToken"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "feishu_task",
      description: "管理统帅个人飞书任务（我的任务）：查询待办任务清单、新建飞书任务或勾选完成指定任务。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "create", "complete"], description: "操作类型" },
          summary: { type: "string", description: "create 时的任务标题" },
          description: { type: "string", description: "create 时可选的任务详情备注" },
          due: { type: "string", description: "create 时可选的截止时间（ISO 8601，如 2026-12-16T18:00:00+08:00）" },
          taskId: { type: "string", description: "complete 时的飞书任务 GUID/ID" },
          completed: { type: "boolean", description: "list 时按完成状态过滤（true/false）" },
          query: { type: "string", description: "list 时按关键词过滤" },
          limit: { type: "integer", description: "list 返回条数上限（默认 20，最大 40）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "feishu_calendar",
      description: "访问统帅个人飞书主日历：查看议程（agenda）、搜索日程（search）或创建本人个人日程（create，禁止添加外部参会人）。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["agenda", "search", "create"], description: "操作类型" },
          start: { type: "string", description: "起始时间 ISO 8601（如 2026-12-16T09:00:00+08:00；create 必填）" },
          end: { type: "string", description: "结束时间 ISO 8601（如 2026-12-16T10:00:00+08:00；create 必填）" },
          query: { type: "string", description: "search 时的日程搜索词" },
          summary: { type: "string", description: "create 时的日程标题（必填）" },
          description: { type: "string", description: "create 时可选的日程备注" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_mac_command",
      description: "在 Mac 本机执行 zsh 命令。只读巡检自动放行；涉及删除文件、杀进程、改网络或外发等高危操作将自动挂入 L3 神盾双端准奏队列等待用户批准。",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "要执行的 shell 命令" },
          purpose: { type: "string", description: "一句话说明执行目的" },
        },
        required: ["command", "purpose"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_workspace_file",
      description: "安全写入或更新本地工作区普通文件（覆写前强制自动在 data/zeus/backups/ 落盘带时间戳备份，禁止写入桌面、.ssh、data/zeus 与系统目录）。",
      parameters: {
        type: "object",
        properties: {
          filePath: { type: "string", description: "目标文件路径（绝对路径或 ~/ 开头）" },
          content: { type: "string", description: "要写入的完整文本内容" },
        },
        required: ["filePath", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "invoke_codex_sapper",
      description: "按需瞬启一次本地 Codex CLI 特种工兵处理深度代码检查或重构（完结即退 0MB 常驻）。",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", description: "交给本地 Codex 工兵的具体代码任务" },
        },
        required: ["prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "manage_toolbox",
      description: "管理跨端资料收藏箱（保存链接/最近传入附件/笔记、按 #标签 或关键词检索、直送飞书、归档至 III · MUSE 或移除记录）。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["save", "search", "list", "send_to_feishu", "archive_to_muse", "delete"],
            description: "操作类型",
          },
          id: { type: "integer", description: "收藏条目编号（send_to_feishu / archive_to_muse / delete 必填）" },
          kind: { type: "string", enum: ["url", "file", "image", "note"], description: "资料类型（可选，默认自动推断）" },
          title: { type: "string", description: "收藏标题（可选）" },
          url: { type: "string", description: "公网 http/https 链接（收藏网页时传）" },
          filePath: { type: "string", description: "本地文件或附件名（留空时可自动关联最近 15 分钟附件）" },
          tags: { type: "array", items: { type: "string" }, description: "标签数组（如 ['论文', '3DGS']）" },
          note: { type: "string", description: "备注或笔记正文" },
          query: { type: "string", description: "检索关键词或 #标签（search 时使用）" },
          tag: { type: "string", description: "按指定标签过滤" },
          limit: { type: "integer", description: "返回条数上限（最大 30）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_conversation_recall",
      description: "按中英原短语优先度跨表检索历史聊天原话、收藏箱、金鹰情报与起居注（回带同轮相邻问答、北京时间与来源渠道）。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "要找的原话短语、项目名、链接关键词或技术名词" },
          scope: {
            type: "string",
            enum: ["all", "messages", "toolbox", "intel", "chronicles"],
            description: "检索范围（默认 all）",
          },
          limit: { type: "integer", description: "返回条数（默认 8，最大 20）" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "spawn_background_task",
      description: "创建异步后台长任务（T-xxxxxx）在后台多步执行，立即返回编号不阻塞当前对话，支持暂停/断点恢复与完工自动回传飞书。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "简明任务标题（不超过 48 字）" },
          prompt: { type: "string", description: "后台任务完整执行目标与步骤要求" },
          notifyFeishu: { type: "boolean", description: "完工后是否自动将结论与产物推送飞书（默认 true）" },
        },
        required: ["title", "prompt"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "control_background_task",
      description: "查看、暂停、从检查点恢复或取消异步后台长任务（T-xxxxxx）。",
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: ["list", "status", "pause", "resume", "cancel"],
            description: "控制动作",
          },
          taskId: { type: "string", description: "任务编号（如 T-k7m2p9；status/pause/resume/cancel 必填）" },
        },
        required: ["action"],
      },
    },
  },
];

export function getActiveZeusOpenAiTools({ excludeBackgroundControl = false } = {}) {
  const staticList = excludeBackgroundControl
    ? ZEUS_OPENAI_TOOLS.filter(
        (t) => !["spawn_background_task", "control_background_task"].includes(t?.function?.name)
      )
    : ZEUS_OPENAI_TOOLS;
  return [...staticList, ...buildDynamicMcpOpenAiTools()];
}

const READONLY_RECEIPT_TOOL_SET = new Set([
  "read_attached_document",
  "inspect_attached_image",
  "fetch_webpage_digest",
  "deep_web_research",
  "query_muse_memories",
  "search_conversation_recall",
  "inspect_mac_and_pantheon",
  "read_chrome_tabs",
]);

export function isReadOnlyCacheableToolCall(toolName, argsObj = {}) {
  if (!toolName) return false;
  if (Boolean(argsObj?.sendToFeishu) === true) return false;
  if (toolName === "fetch_webpage_digest" && Boolean(argsObj?.saveToMuse) === true) {
    return false;
  }
  if (toolName === "deep_web_research" && String(argsObj?.exportFormat || "").trim() !== "") {
    return false;
  }
  if (toolName === "manage_toolbox") {
    const act = String(argsObj?.action || "list").trim().toLowerCase();
    return act === "search" || act === "list";
  }
  if (toolName === "manage_reminders") {
    return String(argsObj?.action || "list").trim().toLowerCase() === "list";
  }
  if (toolName === "feishu_docs") {
    const act = String(argsObj?.action || "search").trim().toLowerCase();
    return act === "search" || act === "fetch";
  }
  if (toolName === "feishu_base") {
    const act = String(argsObj?.action || "list_tables").trim().toLowerCase();
    return act === "list_tables" || act === "list_records";
  }
  if (toolName === "feishu_task") {
    return String(argsObj?.action || "list").trim().toLowerCase() === "list";
  }
  if (toolName === "feishu_calendar") {
    const act = String(argsObj?.action || "agenda").trim().toLowerCase();
    return act === "agenda" || act === "search";
  }
  if (parseMcpToolFunctionName(toolName)) {
    return isMcpToolReadOnlyCacheable(toolName);
  }
  return READONLY_RECEIPT_TOOL_SET.has(toolName);
}

export async function executeZeusToolWithReceipt({
  taskId = "interactive",
  source = "mac",
  toolName,
  argsObj = {},
  hooks = {},
}) {
  const cacheable = taskId !== "interactive" && isReadOnlyCacheableToolCall(toolName, argsObj);
  const receiptHash = canonicalReceiptHash(taskId, toolName, argsObj);
  if (cacheable) {
    const cached = zeusDb.prepare("SELECT * FROM task_tool_receipts WHERE receipt_hash = ?").get(receiptHash);
    if (cached && (cached.status === "ok" || cached.status === "succeeded")) {
      if (typeof hooks.onReceiptCacheHit === "function") {
        try { hooks.onReceiptCacheHit({ receiptHash, taskId, toolName, argsObj }); } catch {}
      }
      return JSON.parse(cached.output_json || "{}");
    }
  }

  const now = new Date().toISOString();
  if (cacheable) {
    zeusDb.prepare(`
      INSERT OR REPLACE INTO task_tool_receipts (receipt_hash, task_id, tool_name, args_json, status, created_at)
      VALUES (?, ?, ?, ?, 'started', ?)
    `).run(receiptHash, taskId, toolName, JSON.stringify(argsObj), now);
  }

  let result = { ok: false, error: `未知工具 ${toolName}` };

  try {
    if (typeof hooks.toolExecutorOverride === "function") {
      const overridden = await hooks.toolExecutorOverride({ taskId, source, toolName, argsObj, hooks });
      if (overridden !== undefined) {
        result = overridden;
        if (cacheable) {
          const st = result?.ok === false || result?.suspendedForWarrant ? "failed" : "ok";
          zeusDb.prepare(`
            UPDATE task_tool_receipts SET status = ?, output_json = ? WHERE receipt_hash = ?
          `).run(st, JSON.stringify(result), receiptHash);
        }
        return result;
      }
    }
    if (toolName === "inspect_mac_and_pantheon") {
      result = await inspectMacAndPantheonHealth();
    } else if (toolName === "read_chrome_tabs") {
      result = await readDailyChromeActiveTabs();
    } else if (toolName === "capture_mac_screen") {
      const snap = await captureMacScreenToZeusFiles();
      const shouldSendSnap = argsObj.sendToFeishu !== undefined
        ? Boolean(argsObj.sendToFeishu)
        : (!hooks.isBackgroundTask && source === "feishu");
      if (snap.ok && shouldSendSnap && typeof hooks.sendFeishuImage === "function") {
        const sent = await hooks.sendFeishuImage(snap.absPath);
        snap.feishuDelivered = Boolean(sent?.ok || sent?.delivered || sent?.queued);
      }
      if (snap.ok && snap.filename && typeof hooks.onGeneratedAttachment === "function") {
        hooks.onGeneratedAttachment({
          type: "image",
          filename: snap.filename,
          path: snap.absPath,
          alreadySentToFeishu: Boolean(snap.feishuDelivered),
        });
      }
      result = snap;
    } else if (toolName === "fetch_webpage_digest") {
      result = await fetchWebpageDigest(argsObj.url, {
        maxChars: argsObj.maxChars,
        saveToMuse: Boolean(argsObj.saveToMuse),
      });
    } else if (toolName === "read_attached_document") {
      let target = String(argsObj.filename || "").trim();
      const directExists = Boolean(
        target &&
        (path.isAbsolute(target)
          ? fs.existsSync(target)
          : (fs.existsSync(path.join(ZEUS_FILES_DIR, path.basename(target))) || fs.existsSync(path.resolve(PROJECT_ROOT, target))))
      );
      if (!target || (!path.isAbsolute(target) && !directExists)) {
        const recent = findRecentAttachment({ type: "file", filename: target, withinMinutes: 15 });
        if (recent) {
          target = recent.path;
        } else if (!target) {
          result = { ok: false, error: "最近 15 分钟内未找到可读取的传入文档，请先发送文件或指定文件名" };
        }
      }
      if (target) {
        result = await extractDocumentText(target, {
          maxChars: argsObj.maxChars,
          pageStart: argsObj.pageStart,
          pageEnd: argsObj.pageEnd,
        });
      }
    } else if (toolName === "generate_and_send_document") {
      const shouldSend = argsObj.sendToFeishu !== undefined
        ? Boolean(argsObj.sendToFeishu)
        : (!hooks.isBackgroundTask && source === "feishu");
      result = await generateAndSendDocument({
        format: argsObj.format,
        title: argsObj.title,
        markdownContent: argsObj.markdownContent,
        sendToFeishu: shouldSend,
      });
      if (result.ok && result.fileName && typeof hooks.onGeneratedAttachment === "function") {
        hooks.onGeneratedAttachment({
          type: "file",
          filename: result.fileName,
          path: result.absPath,
          alreadySentToFeishu: Boolean(result.sentToFeishu || result.queuedForFeishu || result.feishuDelivered),
        });
      }
    } else if (toolName === "inspect_attached_image") {
      result = await analyzeLocalImage({
        filename: argsObj.filename || "",
        question: argsObj.question || "",
      });
    } else if (toolName === "generate_and_send_image") {
      const shouldSend = argsObj.sendToFeishu !== undefined
        ? Boolean(argsObj.sendToFeishu)
        : (!hooks.isBackgroundTask && source === "feishu");
      result = await generateAndSendImage({
        prompt: argsObj.prompt,
        aspectRatio: argsObj.aspectRatio || "1:1",
        sendToFeishu: shouldSend,
      });
      if (result.ok && result.fileName && typeof hooks.onGeneratedAttachment === "function") {
        hooks.onGeneratedAttachment({
          type: "image",
          filename: result.fileName,
          path: result.absPath,
          alreadySentToFeishu: Boolean(result.sentToFeishu || result.queuedForFeishu || result.feishuDelivered),
        });
      }
    } else if (toolName === "deep_web_research") {
      const hasExport = ["pdf", "docx", "md"].includes(String(argsObj.exportFormat || "").toLowerCase());
      const shouldSend = argsObj.sendToFeishu !== undefined
        ? Boolean(argsObj.sendToFeishu)
        : (!hooks.isBackgroundTask && hasExport && source === "feishu");
      result = await runDeepWebResearch({
        topic: argsObj.topic,
        focus: argsObj.focus || "",
        exportFormat: argsObj.exportFormat || "",
        sendToFeishu: shouldSend,
      });
      if (result.ok && result.exportedDocument?.fileName && typeof hooks.onGeneratedAttachment === "function") {
        hooks.onGeneratedAttachment({
          type: "file",
          filename: result.exportedDocument.fileName,
          path: result.exportedDocument.absPath,
          alreadySentToFeishu: Boolean(
            result.sentToFeishu ||
            result.queuedForFeishu ||
            result.exportedDocument?.sentToFeishu ||
            result.exportedDocument?.queuedForFeishu
          ),
        });
      }
    } else if (toolName === "manage_web_watch") {
      result = await manageWebWatch({
        action: argsObj.action,
        name: argsObj.name || "",
        url: argsObj.url || "",
        id: argsObj.id ?? null,
        intervalMin: argsObj.intervalMin,
      });
    } else if (toolName === "query_muse_memories") {
      result = queryMuseWorkResearchMemories(argsObj.keyword || "");
    } else if (toolName === "schedule_reminder") {
      const remRes = addReminder({
        text: argsObj.text || "待办事项",
        isoTime: argsObj.isoTime || "",
        minutesFromNow: argsObj.minutesFromNow,
        recurrence: argsObj.recurrence || "",
        source,
      });
      result = remRes.ok
        ? {
            ok: true,
            id: remRes.reminder?.id,
            text: remRes.reminder?.text || argsObj.text,
            dueAt: remRes.dueAt,
            recurrence: remRes.recurrence,
            beijingDue: remRes.reminder?.beijing_due,
            recurrenceBadge: remRes.reminder?.recurrence_badge,
          }
        : remRes;
    } else if (toolName === "manage_reminders") {
      result = manageReminders({
        action: argsObj.action || "list",
        id: argsObj.id ?? null,
        minutes: argsObj.minutes ?? 30,
        includeDone: Boolean(argsObj.includeDone),
      });
    } else if (toolName === "feishu_docs") {
      result = await executeFeishuDocs(argsObj);
    } else if (toolName === "feishu_base") {
      result = await executeFeishuBase(argsObj);
    } else if (toolName === "feishu_task") {
      result = await executeFeishuTask(argsObj);
    } else if (toolName === "feishu_calendar") {
      result = await executeFeishuCalendar(argsObj);
    } else if (parseMcpToolFunctionName(toolName)) {
      const mcpTarget = parseMcpToolFunctionName(toolName);
      result = await invokeMcpTool({
        serverId: mcpTarget.serverId,
        toolName: mcpTarget.toolName,
        argsObj,
        taskId,
        source,
        createWarrantFn: createAegisWarrant,
        onWarrantCreated: hooks.onWarrantCreated,
      });
    } else if (toolName === "run_mac_command") {
      const risk = classifyShellCommandRisk(argsObj.command);
      if (risk.tier === "FORBIDDEN") {
        result = { ok: false, blocked: true, error: risk.reason };
      } else if (risk.tier === "L3") {
        const w = await createAegisWarrant({
          taskId,
          source,
          title: argsObj.purpose || "高危终端指令待准奏",
          commandPreview: argsObj.command,
          impactScope: `${risk.reason} · 需统帅于 Mac 内殿点「准奏」或于飞书回复「准」放行`,
          actionType: "shell",
          actionPayload: { command: argsObj.command },
          onCreatedNotify: hooks.onWarrantCreated,
        });
        result = {
          ok: true,
          suspendedForWarrant: true,
          warrantId: w.id,
          note: `已触发 L3 神盾双端保护，生成待裁敕书 ${w.id}，等待统帅准奏后执行。`,
        };
      } else {
        const out = await runRawShell(argsObj.command, PROJECT_ROOT, 18000);
        result = { ok: true, tier: risk.tier, output: out };
      }
    } else if (toolName === "write_workspace_file") {
      if (hooks.isBackgroundTask) {
        const previewPath = String(argsObj.filePath || "").trim();
        const byteLen = Buffer.byteLength(String(argsObj.content ?? ""), "utf8");
        const w = await createAegisWarrant({
          taskId,
          source,
          title: "后台任务写入工作区文件待准奏",
          commandPreview: `write_workspace_file ${previewPath} (${byteLen} bytes)`,
          impactScope: "异步后台任务申请写入或覆盖本地文件 · 需统帅于 Mac 内殿点「准奏」或于飞书回复「准」放行",
          actionType: "write_file",
          actionPayload: { filePath: argsObj.filePath, content: argsObj.content },
          onCreatedNotify: hooks.onWarrantCreated,
        });
        result = {
          ok: true,
          suspendedForWarrant: true,
          warrantId: w.id,
          note: `已触发 L3 神盾双端保护，生成待裁敕书 ${w.id}，等待统帅准奏后执行。`,
        };
      } else {
        result = writeWorkspaceFileWithBackup({ filePath: argsObj.filePath, content: argsObj.content });
      }
    } else if (toolName === "invoke_codex_sapper") {
      result = await invokeLocalCodexSapper(argsObj.prompt, PROJECT_ROOT, { signal: hooks.signal || null });
    } else if (toolName === "manage_toolbox") {
      result = await manageToolbox({ ...argsObj, source });
    } else if (toolName === "search_conversation_recall") {
      result = searchConversationRecall({
        query: argsObj.query,
        scope: argsObj.scope || "all",
        limit: argsObj.limit || 8,
      });
    } else if (toolName === "spawn_background_task") {
      const bridge = bgTaskBridge || (await import("./task-runner.mjs"));
      result = bridge.spawnBackgroundTask({
        title: argsObj.title,
        prompt: argsObj.prompt,
        source,
        notifyFeishu: argsObj.notifyFeishu !== undefined ? Boolean(argsObj.notifyFeishu) : true,
      });
    } else if (toolName === "control_background_task") {
      const bridge = bgTaskBridge || (await import("./task-runner.mjs"));
      result = await bridge.controlBackgroundTask({
        action: argsObj.action,
        taskId: argsObj.taskId || "",
      });
    }
  } catch (err) {
    result = { ok: false, error: String(err?.message || err) };
  }

  if (cacheable) {
    const st = result?.ok === false || result?.suspendedForWarrant ? "failed" : "ok";
    zeusDb.prepare(`
      UPDATE task_tool_receipts SET status = ?, output_json = ? WHERE receipt_hash = ?
    `).run(st, JSON.stringify(result), receiptHash);
  }

  return result;
}
