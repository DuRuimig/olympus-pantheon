/**
 * I · ZEUS · Wave 3 — Feishu Native Personal Workspace Bridge (`src/zeus/feishu-workspace.mjs`)
 * - Strictly invokes local `lark-cli` via `execFile` (zero shell interpolation, `maxBuffer = 1 MB`, `25s` timeout)
 * - `assertPersonalWorkspaceArgs` enforces `["--profile", AUTHORIZED_PROFILE]`, blocks `im`, `--chat-id`,
 *   identity flag overrides (`--profile/--config/--app-id/--app-secret/--domain`), destructive Base/Docs subcommands,
 *   and unauthorized identifiers
 * - `buildCleanLarkEnv` strips all inherited `LARK*`/`FEISHU*` env vars and sets `LARK_CLI_NO_PROXY = "1"`
 * - Under `OLYMPUS_BUS_ISOLATED_TEST === "1"`, fails closed unless `setWorkspaceCliRunnerForTest(fn)` is injected
 * - Covers `feishu_docs`, `feishu_base`, `feishu_task`, and `feishu_calendar` (with graceful `99991672` scope hint)
 */
import { execFile } from "node:child_process";
import { resolveBinaryInPath } from "../config-paths.mjs";
import { ZEUS_FILES_DIR } from "./store.mjs";

const DEFAULT_LARK_BIN = resolveBinaryInPath("lark-cli", process.env.ZEUS_LARK_BIN);
const AUTHORIZED_PROFILE = String(process.env.ZEUS_FEISHU_PROFILE || "olympus-personal").trim() || "olympus-personal";
const ALLOWED_WORKSPACE_DOMAINS = new Set(["docs", "base", "task", "calendar"]);
const ALLOWED_WORKSPACE_SUBCOMMANDS = new Set([
  "docs:+search",
  "docs:+fetch",
  "docs:+create",
  "base:+table-list",
  "base:+record-list",
  "base:+record-upsert",
  "task:+get-my-tasks",
  "task:+create",
  "task:+complete",
  "calendar:+agenda",
  "calendar:+search-event",
  "calendar:+create",
]);
const BODY_VALUE_FLAGS = new Set([
  "--content",
  "--title",
  "--summary",
  "--description",
  "--query",
  "--json",
  "--filter",
  "--filter-json",
]);
const FORBIDDEN_IDENTITY_FLAGS = new Set([
  "--profile",
  "--config",
  "--app-id",
  "--app-secret",
  "--domain",
]);
const FORBIDDEN_WORKSPACE_TOKENS = String(process.env.ZEUS_FORBIDDEN_WORKSPACE_TOKENS || "cli_forbidden_org_bot")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
// Word-boundary Feishu group chat ID pattern (blocks `oc_xxxxxx` while allowing `doc_id`, `doc_token`, `roc_auc`, `proc_stat`)
const FORBIDDEN_GROUP_CHAT_ID_RE = /(?:^|[^a-z0-9_])oc_[a-z0-9]{6,}/i;

function assertNoForbiddenWorkspaceIdentifier(rawValue, label = "参数") {
  const str = String(rawValue ?? "");
  const lower = str.toLowerCase();
  for (const bad of FORBIDDEN_WORKSPACE_TOKENS) {
    if (lower.includes(bad.toLowerCase())) {
      throw new Error(`SECURITY_HALT: ${label}命中受禁标识 ${bad}`);
    }
  }
  const chatMatch = str.match(FORBIDDEN_GROUP_CHAT_ID_RE);
  if (chatMatch) {
    const matchedId = chatMatch[0].replace(/^[^oO]+/, "");
    throw new Error(`SECURITY_HALT: ${label}命中群聊标识 ${matchedId}`);
  }
}

const MAX_DOC_FETCH_CHARS = 16000;
const MAX_BASE_RECORDS = 50;
const CLI_MAX_BUFFER_BYTES = 1024 * 1024; // 1 MB hard cap for 48 MB V8 heap
const CLI_TIMEOUT_MS = 25000;

let customCliRunnerForTest = null;

export function setWorkspaceCliRunnerForTest(fn) {
  customCliRunnerForTest = typeof fn === "function" ? fn : null;
}

export function buildCleanLarkEnv(baseEnv = process.env) {
  const clean = {};
  for (const [k, v] of Object.entries(baseEnv || {})) {
    if (/^(LARK|FEISHU)/i.test(k)) continue;
    clean[k] = v;
  }
  clean.LARK_CLI_NO_PROXY = "1";
  return clean;
}

/**
 * Strict whitelist assertion for all Feishu Workspace CLI invocations.
 */
export function assertPersonalWorkspaceArgs(args) {
  if (!Array.isArray(args) || args.length < 4) {
    throw new Error("SECURITY_HALT: lark-cli 办公参数列表不完整");
  }
  if (args[0] !== "--profile" || args[1] !== AUTHORIZED_PROFILE) {
    throw new Error(`SECURITY_HALT: 必须严格以 ["--profile", "${AUTHORIZED_PROFILE}"] 开头`);
  }

  const domain = String(args[2] || "").trim().toLowerCase();
  if (domain === "im") {
    throw new Error("SECURITY_HALT: 办公生态桥物理禁止调用 im 消息发送子命令");
  }
  if (!ALLOWED_WORKSPACE_DOMAINS.has(domain)) {
    throw new Error(`SECURITY_HALT: 未授权的 lark-cli 办公子域 ${domain}`);
  }

  const sub = String(args[3] || "").trim().toLowerCase();
  if (!ALLOWED_WORKSPACE_SUBCOMMANDS.has(`${domain}:${sub}`)) {
    throw new Error(`SECURITY_HALT: 未授权的办公子命令 ${domain} ${sub}`);
  }

  for (let i = 4; i < args.length; i += 1) {
    const token = String(args[i] ?? "");
    const lower = token.toLowerCase();

    assertNoForbiddenWorkspaceIdentifier(token, "参数");

    if (BODY_VALUE_FLAGS.has(lower)) {
      assertNoForbiddenWorkspaceIdentifier(args[i + 1], "参数值");
      i += 1;
      continue;
    }
    if (/^--(content|title|summary|description|query|json|filter|filter-json)=/i.test(token)) {
      continue;
    }

    const eqIdx = lower.indexOf("=");
    const flagName = eqIdx === -1 ? lower : lower.slice(0, eqIdx);

    if (FORBIDDEN_IDENTITY_FLAGS.has(flagName)) {
      throw new Error(`SECURITY_HALT: 禁止额外或覆盖型身份参数 ${flagName}`);
    }
    if (flagName === "--chat-id") {
      throw new Error("SECURITY_HALT: 物理禁止传入群聊 --chat-id");
    }
    if (flagName === "--attendee-ids") {
      throw new Error("SECURITY_HALT: 个人日程与办公桥物理禁止添加外部参会人或群聊 (--attendee-ids)");
    }
    if (domain === "base" && flagName === "--record-id") {
      throw new Error("SECURITY_HALT: 多维表格仅允许追加新记录，禁止覆写既有 --record-id");
    }
    if (flagName === "--yes") {
      throw new Error("SECURITY_HALT: 办公桥物理禁止高危写确认标记 --yes");
    }
  }
}

function detectScopeAuthFailure(rawErrorOrJson, scopeName = "calendar") {
  let obj = rawErrorOrJson && typeof rawErrorOrJson === "object" ? rawErrorOrJson : null;
  if (!obj && typeof rawErrorOrJson === "string") {
    const firstBrace = rawErrorOrJson.indexOf("{");
    const lastBrace = rawErrorOrJson.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        obj = JSON.parse(rawErrorOrJson.slice(firstBrace, lastBrace + 1));
      } catch {
        obj = null;
      }
    }
  }

  const hay = typeof rawErrorOrJson === "string"
    ? rawErrorOrJson
    : JSON.stringify(rawErrorOrJson || {});
  const isScopeMissing =
    /99991672|99991679|99991668|insufficient[_\s-]*scope|missing[_\s-]*scope|permission[_\s-]*denied|no[_\s-]*permission|access[_\s-]*denied|auth\s+login\s+--(scope|domain)|scope.*not.*authorized|未授权|权限不足/i.test(
      hay
    );
  if (!isScopeMissing) return null;

  const scopeZhMap = {
    calendar: "飞书日历",
    docs: "飞书云文档",
    base: "飞书多维表格",
    task: "飞书任务",
  };
  const zhName = scopeZhMap[scopeName] || "对应飞书模块";

  // 1. Prefer structured `error.missing_scopes` array from lark-cli
  let exactScopes = "";
  const arr = Array.isArray(obj?.error?.missing_scopes)
    ? obj.error.missing_scopes
    : (Array.isArray(obj?.missing_scopes) ? obj.missing_scopes : null);
  if (arr && arr.length > 0) {
    exactScopes = arr
      .map((s) => String(s || "").trim())
      .filter(Boolean)
      .join(",");
  }

  // 2. Fallback to regex preserving `.` in scope identifiers like `calendar:calendar.event:read`
  if (!exactScopes) {
    const exactScopeMatch =
      hay.match(/missing required scope\(s\):\s*([a-z0-9:._, -]+)/i) ||
      hay.match(/scopes? is required:\s*\[([a-z0-9:._, -]+)\]/i);
    if (exactScopeMatch?.[1]) {
      const cleaned = exactScopeMatch[1].trim().replace(/[.,\s]+$/, "");
      if (cleaned.includes(":")) {
        exactScopes = cleaned;
      }
    }
  }

  const loginFlag = exactScopes
    ? `--scope "${exactScopes}"`
    : `--domain ${scopeName}`;

  return {
    ok: false,
    needsAuth: true,
    scope: exactScopes || scopeName,
    hint: `当前 ${AUTHORIZED_PROFILE} 尚未授予${zhName}权限，请在终端执行 lark-cli --profile ${AUTHORIZED_PROFILE} auth login ${loginFlag} 后重试`,
    error: String(hay).slice(0, 260),
  };
}

async function runWorkspaceLarkCli(args, { domainScope = "docs" } = {}) {
  assertPersonalWorkspaceArgs(args);
  const cleanEnv = buildCleanLarkEnv(process.env);

  if (customCliRunnerForTest) {
    try {
      const mockOut = await customCliRunnerForTest({ args, env: cleanEnv });
      if (mockOut && mockOut.ok === false) {
        const authErr = detectScopeAuthFailure(mockOut.error || mockOut.raw || mockOut, domainScope);
        if (authErr) return authErr;
        return { ok: false, error: String(mockOut.error || "lark-cli 调用失败").slice(0, 320) };
      }
      const parsed = typeof mockOut?.stdout === "string"
        ? JSON.parse(mockOut.stdout)
        : (mockOut?.json ?? mockOut ?? {});
      if (parsed && ((typeof parsed.code === "number" && parsed.code !== 0) || parsed.ok === false)) {
        const authErr = detectScopeAuthFailure(parsed, domainScope);
        if (authErr) return authErr;
        const eMsg = parsed.msg || parsed.message || parsed.error?.message || JSON.stringify(parsed.error || parsed);
        return { ok: false, code: parsed.code ?? "CLI_ERR", error: String(eMsg).slice(0, 320) };
      }
      return { ok: true, data: parsed };
    } catch (err) {
      const msg = String(err?.message || err);
      const authErr = detectScopeAuthFailure(msg, domainScope);
      if (authErr) return authErr;
      return { ok: false, error: msg.slice(0, 320) };
    }
  }

  if (process.env.OLYMPUS_BUS_ISOLATED_TEST === "1") {
    return {
      ok: false,
      code: "ISOLATED_TEST_CLI_BLOCKED",
      error: "隔离测试模式下未注入 setWorkspaceCliRunnerForTest，已按 fail-closed 阻断真实 lark-cli 执行",
    };
  }

  const larkBin = process.env.ZEUS_LARK_BIN || DEFAULT_LARK_BIN;
  return new Promise((resolve) => {
    execFile(
      larkBin,
      args,
      {
        cwd: ZEUS_FILES_DIR,
        env: cleanEnv,
        timeout: CLI_TIMEOUT_MS,
        maxBuffer: CLI_MAX_BUFFER_BYTES,
      },
      (err, stdout, stderr) => {
        const rawOut = String(stdout || "").trim();
        const rawErr = String(stderr || "").trim();
        let parsed = null;
        if (rawOut) {
          try {
            parsed = JSON.parse(rawOut);
          } catch {
            parsed = null;
          }
        }

        if (parsed && ((typeof parsed.code === "number" && parsed.code !== 0) || parsed.ok === false)) {
          const authErr = detectScopeAuthFailure(parsed, domainScope);
          if (authErr) {
            resolve(authErr);
            return;
          }
          const eMsg = parsed.msg || parsed.message || parsed.error?.message || rawErr || `Feishu error`;
          resolve({
            ok: false,
            code: parsed.code ?? "CLI_ERR",
            error: String(eMsg).slice(0, 320),
          });
          return;
        }

        if (err) {
          const combined = `${rawErr}\n${rawOut}\n${err.message || ""}`.trim();
          const authErr = detectScopeAuthFailure(combined, domainScope);
          if (authErr) {
            resolve(authErr);
            return;
          }
          resolve({
            ok: false,
            error: combined.slice(0, 320) || "lark-cli 调用失败",
          });
          return;
        }

        resolve({
          ok: true,
          data: parsed ?? { text: rawOut.slice(0, MAX_DOC_FETCH_CHARS) },
        });
      }
    );
  });
}

function parseBaseIdentifiers(baseTokenOrUrl, tableId = "") {
  let baseToken = String(baseTokenOrUrl || "").trim();
  let tbl = String(tableId || "").trim();
  if (/^https?:\/\//i.test(baseToken)) {
    try {
      const u = new URL(baseToken);
      const m = u.pathname.match(/\/(?:base|wiki)\/([A-Za-z0-9_-]{8,64})/);
      if (m) baseToken = m[1];
      if (!tbl && u.searchParams.get("table")) {
        tbl = u.searchParams.get("table").trim();
      }
    } catch {
      // keep raw
    }
  }
  return { baseToken, tableId: tbl };
}

function truncateDeepContent(data, maxChars = MAX_DOC_FETCH_CHARS) {
  if (typeof data === "string") {
    const truncated = data.length > maxChars;
    return {
      content: truncated ? `${data.slice(0, maxChars)}\n...[已截断，原文共 ${data.length} 字]` : data,
      totalChars: data.length,
      truncated,
    };
  }
  if (!data || typeof data !== "object") {
    return { content: "", totalChars: 0, truncated: false, raw: data };
  }
  const inner = data.data && typeof data.data === "object" ? data.data : data;
  const candidateStr =
    (typeof inner.markdown === "string" && inner.markdown) ||
    (typeof inner.content === "string" && inner.content) ||
    (typeof inner.document?.content === "string" && inner.document.content) ||
    (typeof inner.document?.markdown === "string" && inner.document.markdown) ||
    (typeof inner.raw_content === "string" && inner.raw_content) ||
    (typeof inner.document?.raw_content === "string" && inner.document.raw_content) ||
    (typeof inner.xml === "string" && inner.xml) ||
    (typeof inner.text === "string" && inner.text) ||
    "";

  if (candidateStr) {
    const truncated = candidateStr.length > maxChars;
    return {
      title: inner.title || inner.document?.title || "",
      docToken: inner.document_id || inner.document?.document_id || inner.doc_token || inner.document?.doc_token || inner.token || "",
      url: inner.url || inner.document?.url || "",
      content: truncated
        ? `${candidateStr.slice(0, maxChars)}\n...[已截断，原文共 ${candidateStr.length} 字]`
        : candidateStr,
      totalChars: candidateStr.length,
      truncated,
    };
  }

  const serialized = JSON.stringify(inner);
  const truncated = serialized.length > maxChars;
  return {
    content: truncated ? `${serialized.slice(0, maxChars)}\n...[已截断]` : serialized,
    totalChars: serialized.length,
    truncated,
  };
}

/**
 * Tool 1: `feishu_docs` (`search` | `fetch` | `create`)
 */
export async function executeFeishuDocs({
  action = "search",
  query = "",
  doc = "",
  title = "",
  markdownContent = "",
  parentToken = "",
  pageSize = 10,
} = {}) {
  const act = String(action || "search").trim().toLowerCase();

  if (act === "search") {
    const q = String(query || "").trim();
    if (!q) return { ok: false, error: "文档搜索关键词 query 不能为空" };
    const size = Math.max(1, Math.min(20, Number(pageSize) || 10));
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "docs", "+search",
      "--as", "user",
      "--query", q,
      "--page-size", String(size),
      "--format", "json",
    ];
    const res = await runWorkspaceLarkCli(args, { domainScope: "docs" });
    if (!res.ok) return res;
    const inner = res.data?.data ?? res.data;
    return { ok: true, action: "search", query: q, result: inner };
  }

  if (act === "fetch") {
    const target = String(doc || "").trim();
    if (!target) return { ok: false, error: "请提供飞书文档链接或 token (doc)" };
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "docs", "+fetch",
      "--as", "user",
      "--doc", target,
      "--doc-format", "markdown",
      "--format", "json",
    ];
    const res = await runWorkspaceLarkCli(args, { domainScope: "docs" });
    if (!res.ok) return res;
    const extracted = truncateDeepContent(res.data, MAX_DOC_FETCH_CHARS);
    return { ok: true, action: "fetch", doc: target, ...extracted };
  }

  if (act === "create") {
    const cleanTitle = String(title || "").trim();
    if (!cleanTitle) return { ok: false, error: "新建飞书云文档 title 不能为空" };
    let bodyMd = String(markdownContent || "").trim() || `# ${cleanTitle}`;
    // Prevent lark-cli from interpreting leading `@` as local file read or `-` as stdin read
    if (bodyMd.startsWith("@") || bodyMd === "-") {
      bodyMd = `# ${cleanTitle}\n\n${bodyMd}`;
    }
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "docs", "+create",
      "--as", "user",
      "--title", cleanTitle.slice(0, 160),
      "--doc-format", "markdown",
      "--content", bodyMd,
    ];
    const cleanParent = String(parentToken || "").trim();
    if (cleanParent && /^[A-Za-z0-9_-]{6,64}$/.test(cleanParent)) {
      args.push("--parent-token", cleanParent);
    }
    args.push("--format", "json");

    const res = await runWorkspaceLarkCli(args, { domainScope: "docs" });
    if (!res.ok) return res;
    const inner = res.data?.data ?? res.data ?? {};
    const docId = inner.document_id || inner.document?.document_id || inner.obj_token || "";
    const url = inner.url || inner.document?.url || (docId ? `https://feishu.cn/docx/${docId}` : "");
    return {
      ok: true,
      action: "create",
      title: cleanTitle,
      documentId: docId,
      url,
      result: inner,
    };
  }

  return { ok: false, error: `未知 feishu_docs 操作: ${act}（仅支持 search / fetch / create）` };
}

/**
 * Tool 2: `feishu_base` (`list_tables` | `list_records` | `add_record`)
 */
export async function executeFeishuBase({
  action = "list_tables",
  baseToken = "",
  tableId = "",
  limit = 30,
  viewId = "",
  filterJson = "",
  fields = null,
} = {}) {
  const act = String(action || "list_tables").trim().toLowerCase();
  const parsedIds = parseBaseIdentifiers(baseToken, tableId);
  if (!parsedIds.baseToken || !/^[A-Za-z0-9_-]{6,80}$/.test(parsedIds.baseToken)) {
    return { ok: false, error: "请提供合法的多维表格 baseToken 或链接" };
  }

  if (act === "list_tables") {
    const safeLim = Math.max(1, Math.min(MAX_BASE_RECORDS, Number(limit) || 30));
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "base", "+table-list",
      "--as", "user",
      "--base-token", parsedIds.baseToken,
      "--limit", String(safeLim),
      "--format", "json",
    ];
    const res = await runWorkspaceLarkCli(args, { domainScope: "base" });
    if (!res.ok) return res;
    return { ok: true, action: "list_tables", baseToken: parsedIds.baseToken, result: res.data?.data ?? res.data };
  }

  if (!parsedIds.tableId) {
    return { ok: false, error: "请提供多维表格 tableId（表 ID 或表名）" };
  }

  if (act === "list_records") {
    const safeLim = Math.max(1, Math.min(MAX_BASE_RECORDS, Number(limit) || 30));
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "base", "+record-list",
      "--as", "user",
      "--base-token", parsedIds.baseToken,
      "--table-id", parsedIds.tableId,
      "--limit", String(safeLim),
      "--format", "json",
    ];
    if (viewId && String(viewId).trim()) {
      args.push("--view-id", String(viewId).trim());
    }
    if (filterJson) {
      const fStr = typeof filterJson === "string" ? filterJson.trim() : JSON.stringify(filterJson);
      if (fStr && !fStr.startsWith("@")) {
        args.push("--filter-json", fStr);
      }
    }
    const res = await runWorkspaceLarkCli(args, { domainScope: "base" });
    if (!res.ok) return res;
    const rawJson = JSON.stringify(res.data?.data ?? res.data);
    return {
      ok: true,
      action: "list_records",
      baseToken: parsedIds.baseToken,
      tableId: parsedIds.tableId,
      truncated: rawJson.length > 14000,
      result: rawJson.length > 14000 ? JSON.parse(JSON.stringify(rawJson.slice(0, 14000))) : (res.data?.data ?? res.data),
    };
  }

  if (act === "add_record") {
    let fieldObj = fields;
    if (typeof fieldObj === "string") {
      try {
        fieldObj = JSON.parse(fieldObj);
      } catch {
        return { ok: false, error: "fields 参数必须是合法 JSON 字段对象" };
      }
    }
    if (!fieldObj || typeof fieldObj !== "object" || Array.isArray(fieldObj) || Object.keys(fieldObj).length === 0) {
      return { ok: false, error: "add_record 需要非空的字段键值对对象 fields" };
    }
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "base", "+record-upsert",
      "--as", "user",
      "--base-token", parsedIds.baseToken,
      "--table-id", parsedIds.tableId,
      "--json", JSON.stringify(fieldObj),
      "--format", "json",
    ];
    const res = await runWorkspaceLarkCli(args, { domainScope: "base" });
    if (!res.ok) return res;
    return {
      ok: true,
      action: "add_record",
      baseToken: parsedIds.baseToken,
      tableId: parsedIds.tableId,
      result: res.data?.data ?? res.data,
    };
  }

  return { ok: false, error: `未知 feishu_base 操作: ${act}（仅支持 list_tables / list_records / add_record）` };
}

/**
 * Tool 3: `feishu_task` (`list` | `create` | `complete`)
 */
export async function executeFeishuTask({
  action = "list",
  summary = "",
  description = "",
  due = "",
  taskId = "",
  completed = undefined,
  query = "",
  limit = 20,
} = {}) {
  const act = String(action || "list").trim().toLowerCase();

  if (act === "list") {
    const safeLim = Math.max(1, Math.min(40, Number(limit) || 20));
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "task", "+get-my-tasks",
      "--as", "user",
      "--page-limit", String(safeLim),
      "--format", "json",
    ];
    if (typeof completed === "boolean") {
      args.push(`--complete=${completed ? "true" : "false"}`);
    }
    if (query && String(query).trim()) {
      args.push("--query", String(query).trim());
    }
    const res = await runWorkspaceLarkCli(args, { domainScope: "task" });
    if (!res.ok) return res;
    return { ok: true, action: "list", result: res.data?.data ?? res.data };
  }

  if (act === "create") {
    const cleanSummary = String(summary || "").trim();
    if (!cleanSummary) return { ok: false, error: "新建飞书任务 summary 标题不能为空" };
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "task", "+create",
      "--as", "user",
      "--summary", cleanSummary.slice(0, 200),
      "--format", "json",
    ];
    if (description && String(description).trim()) {
      args.push("--description", String(description).trim().slice(0, 2000));
    }
    if (due && String(due).trim()) {
      args.push("--due", String(due).trim());
    }
    const res = await runWorkspaceLarkCli(args, { domainScope: "task" });
    if (!res.ok) return res;
    return { ok: true, action: "create", summary: cleanSummary, result: res.data?.data ?? res.data };
  }

  if (act === "complete") {
    const cleanId = String(taskId || "").trim();
    if (!cleanId || !/^[A-Za-z0-9_-]{4,120}$/.test(cleanId)) {
      return { ok: false, error: "请提供合法的飞书任务 ID (taskId)" };
    }
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "task", "+complete",
      "--as", "user",
      "--task-id", cleanId,
      "--format", "json",
    ];
    const res = await runWorkspaceLarkCli(args, { domainScope: "task" });
    if (!res.ok) return res;
    return { ok: true, action: "complete", taskId: cleanId, result: res.data?.data ?? res.data };
  }

  return { ok: false, error: `未知 feishu_task 操作: ${act}（仅支持 list / create / complete）` };
}

/**
 * Tool 4: `feishu_calendar` (`agenda` | `search` | `create`)
 * - Self-only primary calendar (physically forbids adding external `--attendee-ids`)
 * - Gracefully converts missing `calendar` OAuth scope (`99991672`) into actionable `needsAuth: true` hint
 */
export async function executeFeishuCalendar({
  action = "agenda",
  start = "",
  end = "",
  query = "",
  summary = "",
  description = "",
} = {}) {
  const act = String(action || "agenda").trim().toLowerCase();

  if (act === "agenda") {
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "calendar", "+agenda",
      "--as", "user",
      "--format", "json",
    ];
    if (start && String(start).trim()) args.push("--start", String(start).trim());
    if (end && String(end).trim()) args.push("--end", String(end).trim());
    const res = await runWorkspaceLarkCli(args, { domainScope: "calendar" });
    if (!res.ok) return res;
    return { ok: true, action: "agenda", result: res.data?.data ?? res.data };
  }

  if (act === "search") {
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "calendar", "+search-event",
      "--as", "user",
      "--page-size", "20",
      "--format", "json",
    ];
    if (query && String(query).trim()) args.push("--query", String(query).trim());
    if (start && String(start).trim()) args.push("--start", String(start).trim());
    if (end && String(end).trim()) args.push("--end", String(end).trim());
    const res = await runWorkspaceLarkCli(args, { domainScope: "calendar" });
    if (!res.ok) return res;
    return { ok: true, action: "search", result: res.data?.data ?? res.data };
  }

  if (act === "create") {
    const cleanSummary = String(summary || "").trim();
    const cleanStart = String(start || "").trim();
    const cleanEnd = String(end || "").trim();
    if (!cleanSummary || !cleanStart || !cleanEnd) {
      return { ok: false, error: "创建个人日程须同时提供 summary、start 与 end（ISO 8601 时间）" };
    }
    const args = [
      "--profile", AUTHORIZED_PROFILE,
      "calendar", "+create",
      "--as", "user",
      "--summary", cleanSummary.slice(0, 200),
      "--start", cleanStart,
      "--end", cleanEnd,
      "--format", "json",
    ];
    if (description && String(description).trim()) {
      args.push("--description", String(description).trim().slice(0, 1500));
    }
    const res = await runWorkspaceLarkCli(args, { domainScope: "calendar" });
    if (!res.ok) return res;
    return { ok: true, action: "create", summary: cleanSummary, result: res.data?.data ?? res.data };
  }

  return { ok: false, error: `未知 feishu_calendar 操作: ${act}（仅支持 agenda / search / create）` };
}
