/**
 * I · ZEUS — Bidirectional Document Studio (0 npm deps)
 * - Inbound: Safe extraction of PDF (pypdf + pdftotext fallback), DOCX (python-docx),
 *   XLSX (stdlib zipfile + ElementTree), and UTF-8 text/code files with strict 20 MB cap
 *   and realpath sensitive-file blacklist.
 * - Outbound: Print-grade A4 PDF (Headless Chromium CDP Page.printToPDF), structured DOCX
 *   (python-docx), and Markdown generation + transactional Feishu `--file` outbox delivery.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveBinaryInPath } from "../config-paths.mjs";
import { renderHtmlToPdf } from "./ai-daily-briefing.mjs";
import { sendFeishuFileMessage } from "./feishu-bridge.mjs";
import { PROJECT_ROOT, ZEUS_DATA_DIR, ZEUS_FILES_DIR, zeusDb } from "./store.mjs";
import { getHomeClockParts } from "./time.mjs";

const PYTHON3_BIN = "/usr/bin/python3";
const PDFTOTEXT_BIN = resolveBinaryInPath("pdftotext", process.env.OLYMPUS_PDFTOTEXT_BIN);
const TEXTUTIL_BIN = "/usr/bin/textutil";
const MAX_DOC_BYTES = 20 * 1024 * 1024; // 20 MB

const TEXT_EXTENSIONS = new Set([
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".jsonl",
  ".yaml", ".yml", ".xml", ".tex", ".bib", ".py", ".js", ".mjs",
  ".cjs", ".ts", ".tsx", ".jsx", ".swift", ".sh", ".zsh", ".c",
  ".cc", ".cpp", ".h", ".hpp", ".rs", ".go", ".java", ".html",
  ".htm", ".css", ".sql", ".toml", ".ini", ".cfg", ".log",
]);

function runExecFile(bin, args, { timeoutMs = 25000, maxBuffer = 1024 * 1024, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer, env }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || err).trim().slice(0, 320);
        reject(new Error(msg || `${path.basename(bin)} failed`));
        return;
      }
      resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

function runBoundedTextCommand(bin, args, { maxChars = 48000, timeoutMs = 25000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let errBuf = "";
    let capped = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill("SIGKILL"); } catch {}
        reject(new Error(`${path.basename(bin)} timeout`));
      }
    }, timeoutMs);
    if (timer.unref) timer.unref();

    child.stdout.on("data", (chunk) => {
      if (capped) return;
      out += chunk.toString("utf8");
      if (out.length >= maxChars) {
        out = out.slice(0, maxChars);
        capped = true;
        try { child.kill("SIGTERM"); } catch {}
      }
    });
    child.stderr.on("data", (chunk) => {
      if (errBuf.length < 512) errBuf += chunk.toString("utf8");
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (!capped && code !== 0) {
        reject(new Error(errBuf.trim().slice(0, 260) || `${path.basename(bin)} exited ${code}`));
        return;
      }
      resolve({ text: out, capped });
    });
  });
}

function tryRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function isSubPath(targetReal, rootReal) {
  if (!targetReal || !rootReal) return false;
  return targetReal === rootReal || targetReal.startsWith(rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`);
}

/**
 * Enforces strict read-only boundary for inbound documents & images:
 * - Resolves symlinks via `fs.realpathSync`
 * - Blocks sensitive credential/database paths (.vault.key, *.sqlite*, ~/.ssh, ~/.lark-cli, api.token, hermes)
 * - Allows ZEUS_FILES_DIR, normal user workspace directories under HOME, and explicit extraAllowedDirs
 */
export function resolveSafeReadablePath(
  inputPathOrName,
  { maxBytes = MAX_DOC_BYTES, extraAllowedDirs = [] } = {}
) {
  const raw = String(inputPathOrName || "").trim();
  if (!raw) {
    throw new Error("未提供文件路径或文件名");
  }
  if (raw.includes("\0")) {
    throw new Error("文件路径包含非法空字节");
  }

  let candidate = raw;
  if (!path.isAbsolute(raw)) {
    // Reject relative traversal like ../../etc/passwd when given as relative name
    if (raw.split(/[\\/]/).includes("..")) {
      throw new Error("SECURITY_DENIED: 禁止相对路径穿越 (..)");
    }
    const inZeusFiles = path.join(ZEUS_FILES_DIR, path.basename(raw));
    candidate = fs.existsSync(inZeusFiles) ? inZeusFiles : path.resolve(PROJECT_ROOT, raw);
  }

  if (!fs.existsSync(candidate)) {
    throw new Error(`文件不存在: ${path.basename(raw)}`);
  }

  const realTarget = fs.realpathSync(candidate);
  const homeReal = tryRealpath(os.homedir());
  const zeusFilesReal = tryRealpath(ZEUS_FILES_DIR);
  const zeusDataReal = tryRealpath(ZEUS_DATA_DIR);
  const projectDataReal = tryRealpath(path.join(PROJECT_ROOT, "data"));

  // Hard blacklist of sensitive files & directories
  const baseLower = path.basename(realTarget).toLowerCase();
  if (
    baseLower === ".vault.key" ||
    baseLower === "api.token" ||
    baseLower === "ai_studio.key" ||
    baseLower.endsWith(".sqlite") ||
    baseLower.endsWith(".sqlite-wal") ||
    baseLower.endsWith(".sqlite-shm") ||
    baseLower === ".env"
  ) {
    throw new Error("SECURITY_DENIED: 禁止读取系统数据库或密钥文件");
  }

  const forbiddenRoots = [
    path.join(homeReal, ".ssh"),
    path.join(homeReal, ".lark-cli"),
    path.join(homeReal, ".gnupg"),
    path.join(homeReal, ".aws"),
    path.join(homeReal, "Library", "Keychains"),
    path.join(homeReal, "Library", "Application Support", "Olympus"),
    path.join(projectDataReal, "hermes"),
    "/etc",
    "/private/etc",
    "/var/db",
    "/System",
  ].map(tryRealpath);

  for (const badRoot of forbiddenRoots) {
    if (isSubPath(realTarget, badRoot)) {
      throw new Error("SECURITY_DENIED: 目标路径位于受保护敏感目录内");
    }
  }

  // Inside ZEUS_DATA_DIR, ONLY ZEUS_FILES_DIR is readable!
  if (isSubPath(realTarget, zeusDataReal) && !isSubPath(realTarget, zeusFilesReal)) {
    throw new Error("SECURITY_DENIED: 仅允许读取 ZEUS 附件沙盒目录 (data/zeus/files)");
  }

  const allowedRoots = [
    zeusFilesReal,
    homeReal,
    ...extraAllowedDirs.filter(Boolean).map(tryRealpath),
  ];
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST === "1") {
    allowedRoots.push(tryRealpath(os.tmpdir()));
  }

  if (!allowedRoots.some((root) => isSubPath(realTarget, root))) {
    throw new Error("SECURITY_DENIED: 目标路径不在授权工作区或附件目录内");
  }

  const st = fs.statSync(realTarget);
  if (!st.isFile()) {
    throw new Error("目标路径不是普通文件");
  }
  if (st.size <= 0) {
    throw new Error("文件内容为空 (0 字节)");
  }
  if (st.size > maxBytes) {
    throw new Error(`文件体积 (${(st.size / (1024 * 1024)).toFixed(1)} MB) 超过 ${Math.round(maxBytes / (1024 * 1024))} MB 上限`);
  }

  return {
    absPath: realTarget,
    fileName: path.basename(realTarget),
    ext: path.extname(realTarget).toLowerCase(),
    sizeBytes: st.size,
  };
}

/**
 * Look up recent inbound/outbound attachments from `messages.attachments_json` within `withinMinutes`.
 */
export function findRecentAttachment({
  type = "",
  filename = "",
  withinMinutes = 15,
  nowMs = Date.now(),
} = {}) {
  const rows = zeusDb.prepare(`
    SELECT id, role, attachments_json, created_at
    FROM messages
    WHERE attachments_json IS NOT NULL AND attachments_json <> '[]'
    ORDER BY id DESC
    LIMIT 30
  `).all();

  const cutoffMs = withinMinutes > 0 ? nowMs - withinMinutes * 60_000 : 0;
  const wantName = String(filename || "").trim().toLowerCase();
  const wantType = String(type || "").trim().toLowerCase();

  for (const r of rows) {
    const createdMs = Date.parse(r.created_at || "");
    if (cutoffMs > 0 && Number.isFinite(createdMs) && createdMs < cutoffMs) {
      continue;
    }
    let list = [];
    try {
      list = JSON.parse(r.attachments_json || "[]");
    } catch {
      list = [];
    }
    if (!Array.isArray(list)) continue;

    for (let i = list.length - 1; i >= 0; i--) {
      const att = list[i];
      if (!att || typeof att !== "object") continue;
      const attType = String(att.type || att.kind || "").toLowerCase();
      const attName = String(att.filename || att.fileName || (att.path ? path.basename(att.path) : "")).trim();
      const attPath = att.path
        ? String(att.path)
        : (attName ? path.join(ZEUS_FILES_DIR, path.basename(attName)) : "");
      if (!attPath || !fs.existsSync(attPath)) continue;

      if (wantType === "image" && attType !== "image" && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(attName)) {
        continue;
      }
      if (wantType === "file" && attType === "image" && /\.(png|jpe?g|webp|gif|bmp)$/i.test(attName)) {
        continue;
      }
      if (wantName && !attName.toLowerCase().includes(wantName) && path.basename(attPath).toLowerCase() !== wantName) {
        continue;
      }
      return {
        messageId: r.id,
        type: attType || "file",
        filename: attName || path.basename(attPath),
        path: attPath,
        createdAt: r.created_at,
      };
    }
  }
  return null;
}

const PY_EXTRACT_SCRIPT = `
import json, os, sys, zipfile
import xml.etree.ElementTree as ET

mode = sys.argv[1]
target = sys.argv[2]
page_start = int(sys.argv[3]) if sys.argv[3] else 0
page_end = int(sys.argv[4]) if sys.argv[4] else 0
safe_limit = int(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5] else 18000

def emit_bounded(meta, full_text):
    total_c = len(full_text)
    meta["totalChars"] = total_c
    meta["truncated"] = total_c > safe_limit
    meta["text"] = full_text[:safe_limit]
    print(json.dumps(meta, ensure_ascii=False))

if mode == "pdf":
    import pypdf
    reader = pypdf.PdfReader(target)
    total = len(reader.pages)
    s = max(1, page_start) if page_start > 0 else 1
    e = min(total, page_end) if page_end > 0 else total
    chunks = []
    for idx in range(s, e + 1):
        txt = (reader.pages[idx - 1].extract_text() or "").strip()
        chunks.append(f"[第 {idx} 页]\\n{txt}")
    emit_bounded({"totalPages": total, "pageRange": [s, e]}, "\\n\\n".join(chunks))

elif mode == "docx":
    import docx
    doc = docx.Document(target)
    lines = []
    p_idx = 0
    t_idx = 0
    if hasattr(doc, "iter_inner_content"):
        from docx.text.paragraph import Paragraph
        from docx.table import Table
        for item in doc.iter_inner_content():
            if isinstance(item, Paragraph):
                t = (item.text or "").strip()
                if t:
                    p_idx += 1
                    lines.append(f"[P{p_idx}] {t}")
            elif isinstance(item, Table):
                t_idx += 1
                for r_i, row in enumerate(item.rows, 1):
                    cells = [" ".join((c.text or "").split()) for c in row.cells]
                    if any(cells):
                        lines.append(f"[表格{t_idx} 行{r_i}] " + " | ".join(cells))
    else:
        for p in doc.paragraphs:
            t = (p.text or "").strip()
            if t:
                p_idx += 1
                lines.append(f"[P{p_idx}] {t}")
        for tbl in doc.tables:
            t_idx += 1
            for r_i, row in enumerate(tbl.rows, 1):
                cells = [" ".join((c.text or "").split()) for c in row.cells]
                if any(cells):
                    lines.append(f"[表格{t_idx} 行{r_i}] " + " | ".join(cells))
    emit_bounded({"totalPages": None, "paragraphs": p_idx, "tables": t_idx}, "\\n".join(lines))

elif mode == "xlsx":
    NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
          "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
    def col_to_idx(cell_ref):
        letters = "".join(ch for ch in cell_ref if ch.isalpha()).upper()
        n = 0
        for ch in letters:
            n = n * 26 + (ord(ch) - 64)
        return max(0, n - 1)

    with zipfile.ZipFile(target, "r") as zf:
        names = set(zf.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            sroot = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in sroot.findall("m:si", NS):
                parts = [t.text or "" for t in si.findall(".//m:t", NS)]
                shared.append("".join(parts))

        rels = {}
        if "xl/_rels/workbook.xml.rels" in names:
            rroot = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
            for rel in rroot:
                rid = rel.attrib.get("Id", "")
                tgt = rel.attrib.get("Target", "").lstrip("/")
                if not tgt.startswith("xl/"):
                    tgt = "xl/" + tgt
                rels[rid] = tgt

        sheets = []
        if "xl/workbook.xml" in names:
            wroot = ET.fromstring(zf.read("xl/workbook.xml"))
            for sh in wroot.findall(".//m:sheets/m:sheet", NS):
                sname = sh.attrib.get("name", "Sheet")
                rid = sh.attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id", "")
                sp = rels.get(rid, "")
                if sp in names:
                    sheets.append((sname, sp))
        if not sheets:
            for nm in sorted(names):
                if nm.startswith("xl/worksheets/sheet") and nm.endswith(".xml"):
                    sheets.append((os.path.splitext(os.path.basename(nm))[0], nm))

        out_lines = []
        for sname, sp in sheets:
            root = ET.fromstring(zf.read(sp))
            emitted = 0
            total_non_empty = 0
            for r_el in root.findall(".//m:sheetData/m:row", NS):
                r_num = r_el.attrib.get("r", "?")
                vals_map = {}
                max_c = -1
                for c_el in r_el.findall("m:c", NS):
                    cref = c_el.attrib.get("r", "")
                    cidx = col_to_idx(cref) if cref else (max_c + 1)
                    ctype = c_el.attrib.get("t", "")
                    val = ""
                    if ctype == "s":
                        v_el = c_el.find("m:v", NS)
                        if v_el is not None and v_el.text is not None:
                            si_idx = int(v_el.text)
                            val = shared[si_idx] if 0 <= si_idx < len(shared) else v_el.text
                    elif ctype == "inlineStr":
                        val = "".join(t.text or "" for t in c_el.findall(".//m:t", NS))
                    elif ctype == "b":
                        v_el = c_el.find("m:v", NS)
                        val = "TRUE" if (v_el is not None and v_el.text == "1") else "FALSE"
                    else:
                        v_el = c_el.find("m:v", NS)
                        val = (v_el.text or "") if v_el is not None else ""
                    val = " ".join(val.split())
                    if val:
                        vals_map[cidx] = val
                        if cidx > max_c:
                            max_c = cidx
                if max_c >= 0:
                    total_non_empty += 1
                    if emitted < 200:
                        col_cap = min(max_c + 1, 64)
                        row_cells = [vals_map.get(i, "") for i in range(col_cap)]
                        suffix = f" (+{max_c + 1 - 64}列已折叠)" if (max_c + 1) > 64 else ""
                        out_lines.append(f"[{sname} · 第 {r_num} 行] " + " | ".join(row_cells) + suffix)
                        emitted += 1
            if total_non_empty > 200:
                out_lines.append(f"[{sname} 其余 {total_non_empty - 200} 行已省略]")
        emit_bounded({"totalPages": len(sheets), "sheets": len(sheets)}, "\\n".join(out_lines))
`;

export async function extractDocumentText(
  inputPathOrName,
  {
    maxChars = 18000,
    pageStart = null,
    pageEnd = null,
    extraAllowedDirs = [],
  } = {}
) {
  const safeLimit = Math.max(500, Math.min(40000, Number(maxChars) || 18000));
  const info = resolveSafeReadablePath(inputPathOrName, { maxBytes: MAX_DOC_BYTES, extraAllowedDirs });
  const pStart = Number.isInteger(Number(pageStart)) && Number(pageStart) > 0 ? Number(pageStart) : 0;
  const pEnd = Number.isInteger(Number(pageEnd)) && Number(pageEnd) > 0 ? Number(pageEnd) : 0;

  let fullText = "";
  let precomputedTotalChars = null;
  let totalPages = null;
  let format = info.ext.replace(/^\./, "") || "text";

  if (info.ext === ".pdf") {
    format = "pdf";
    try {
      const { stdout } = await runExecFile(PYTHON3_BIN, [
        "-c",
        PY_EXTRACT_SCRIPT,
        "pdf",
        info.absPath,
        String(pStart || ""),
        String(pEnd || ""),
        String(safeLimit),
      ]);
      const parsed = JSON.parse(stdout);
      fullText = String(parsed.text || "");
      precomputedTotalChars = Number.isFinite(parsed.totalChars) ? parsed.totalChars : null;
      totalPages = parsed.totalPages ?? null;
    } catch (pyErr) {
      if (fs.existsSync(PDFTOTEXT_BIN)) {
        const args = [];
        if (pStart > 0) args.push("-f", String(pStart));
        if (pEnd > 0) args.push("-l", String(pEnd));
        args.push("-layout", info.absPath, "-");
        const { text: rawPdfOut, capped } = await runBoundedTextCommand(PDFTOTEXT_BIN, args, { maxChars: safeLimit + 8192 });
        const pages = rawPdfOut.split("\f");
        if (pages.length > 1 && !pages[pages.length - 1].trim()) pages.pop();
        totalPages = totalPages || pages.length;
        const basePage = pStart > 0 ? pStart : 1;
        fullText = pages.map((p, idx) => `[第 ${basePage + idx} 页]\n${p.trim()}`).join("\n\n");
        if (capped && fullText.length <= safeLimit) {
          precomputedTotalChars = safeLimit + 1;
        }
      } else {
        throw pyErr;
      }
    }
  } else if (info.ext === ".docx") {
    format = "docx";
    try {
      const { stdout } = await runExecFile(PYTHON3_BIN, [
        "-c",
        PY_EXTRACT_SCRIPT,
        "docx",
        info.absPath,
        "",
        "",
        String(safeLimit),
      ]);
      const parsed = JSON.parse(stdout);
      fullText = String(parsed.text || "");
      precomputedTotalChars = Number.isFinite(parsed.totalChars) ? parsed.totalChars : null;
    } catch (pyErr) {
      if (fs.existsSync(TEXTUTIL_BIN)) {
        const { text: rawDocTxt, capped } = await runBoundedTextCommand(TEXTUTIL_BIN, ["-convert", "txt", "-stdout", info.absPath], { maxChars: safeLimit + 4096 });
        fullText = rawDocTxt.trim();
        if (capped && fullText.length <= safeLimit) precomputedTotalChars = safeLimit + 1;
      } else {
        throw pyErr;
      }
    }
  } else if (info.ext === ".xlsx") {
    format = "xlsx";
    const { stdout } = await runExecFile(PYTHON3_BIN, [
      "-c",
      PY_EXTRACT_SCRIPT,
      "xlsx",
      info.absPath,
      "",
      "",
      String(safeLimit),
    ]);
    const parsed = JSON.parse(stdout);
    fullText = String(parsed.text || "");
    precomputedTotalChars = Number.isFinite(parsed.totalChars) ? parsed.totalChars : null;
    totalPages = parsed.sheets ?? null;
  } else if (TEXT_EXTENSIONS.has(info.ext) || info.sizeBytes <= 512 * 1024) {
    // Bounded byte read (<= 256 KB) to protect 48 MB V8 heap even on multi-MB text/CSV logs
    const capBytes = Math.min(info.sizeBytes, 256 * 1024);
    const buf = Buffer.alloc(capBytes);
    const fd = fs.openSync(info.absPath, "r");
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, capBytes, 0);
    } finally {
      fs.closeSync(fd);
    }
    const slice = buf.subarray(0, bytesRead);
    if (slice.includes(0)) {
      throw new Error(`不支持直接按文本解析二进制文件 (${info.ext || "binary"})`);
    }
    const rawLines = slice.toString("utf8").split(/\r?\n/);
    const sLine = pStart > 0 ? Math.max(1, pStart) : 1;
    const eLine = pEnd > 0 ? Math.min(rawLines.length, pEnd) : rawLines.length;
    const numbered = [];
    for (let i = sLine; i <= eLine; i++) {
      numbered.push(`[L${i}] ${rawLines[i - 1]}`);
    }
    fullText = numbered.join("\n");
    if (info.sizeBytes > capBytes) {
      fullText += `\n[原文件共 ${(info.sizeBytes / 1024).toFixed(1)} KB，仅读取前 256 KB]`;
    }
  } else {
    throw new Error(`暂不支持该文档格式 (${info.ext || "unknown"})；支持 PDF / DOCX / XLSX / TXT / MD / CSV / JSON / 代码文件`);
  }

  const totalChars = precomputedTotalChars !== null
    ? Math.max(precomputedTotalChars, fullText.length)
    : fullText.length;
  const truncated = totalChars > safeLimit;
  const slicedBody = fullText.slice(0, safeLimit);
  const outText = truncated
    ? `${slicedBody}\n\n[文档内容已截断：当前返回前 ${slicedBody.length} / ${totalChars} 字符；如需后续部分可调用 read_attached_document 指定 pageStart / pageEnd]`
    : fullText;

  return {
    ok: true,
    fileName: info.fileName,
    absPath: info.absPath,
    format,
    sizeBytes: info.sizeBytes,
    totalPages,
    totalChars,
    extractedChars: slicedBody.length,
    truncated,
    text: outText,
  };
}

function escHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatInlineMarkdownHtml(line) {
  let s = escHtml(line);
  s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/\*([^*]+)\*/g, "<em>$1</em>");
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a> <span class="url-ref">($2)</span>');
  return s;
}

export function renderMarkdownToPrintHtml({ title = "ZEUS 研究简报", markdownContent = "", now = new Date() } = {}) {
  const clk = getHomeClockParts(now);
  const tsLabel = `${clk.dayKey} ${String(clk.hour).padStart(2, "0")}:${String(clk.minute).padStart(2, "0")} (Asia/Shanghai)`;
  const lines = String(markdownContent || "").replace(/\r\n/g, "\n").split("\n");

  const blocks = [];
  let inCode = false;
  let codeLines = [];
  let listType = ""; // "ul" | "ol"
  let listItems = [];
  let tableRows = [];

  const flushList = () => {
    if (!listType || !listItems.length) return;
    blocks.push(`<${listType}>${listItems.map((li) => `<li>${li}</li>`).join("")}</${listType}>`);
    listType = "";
    listItems = [];
  };

  const flushTable = () => {
    if (!tableRows.length) return;
    const filtered = tableRows.filter((row) => !row.every((c) => /^:?-{2,}:?$/.test(c)));
    if (filtered.length) {
      const head = filtered[0];
      const body = filtered.slice(1);
      const thead = `<thead><tr>${head.map((c) => `<th>${formatInlineMarkdownHtml(c)}</th>`).join("")}</tr></thead>`;
      const tbody = body.length
        ? `<tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${formatInlineMarkdownHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
      blocks.push(`<table>${thead}${tbody}</table>`);
    }
    tableRows = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith("```")) {
      flushList();
      flushTable();
      if (!inCode) {
        inCode = true;
        codeLines = [];
      } else {
        blocks.push(`<pre><code>${escHtml(codeLines.join("\n"))}</code></pre>`);
        inCode = false;
        codeLines = [];
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    if (/^\|(.+)\|$/.test(trimmed)) {
      flushList();
      const cells = trimmed.slice(1, -1).split("|").map((c) => c.trim());
      tableRows.push(cells);
      continue;
    } else if (tableRows.length) {
      flushTable();
    }

    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      flushList();
      blocks.push("<hr/>");
      continue;
    }

    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushList();
      const lvl = hMatch[1].length;
      blocks.push(`<h${lvl}>${formatInlineMarkdownHtml(hMatch[2])}</h${lvl}>`);
      continue;
    }

    if (trimmed.startsWith(">")) {
      flushList();
      blocks.push(`<blockquote>${formatInlineMarkdownHtml(trimmed.replace(/^>\s?/, ""))}</blockquote>`);
      continue;
    }

    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listType && listType !== "ul") flushList();
      listType = "ul";
      listItems.push(formatInlineMarkdownHtml(ulMatch[1]));
      continue;
    }

    const olMatch = trimmed.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (listType && listType !== "ol") flushList();
      listType = "ol";
      listItems.push(formatInlineMarkdownHtml(olMatch[1]));
      continue;
    }

    flushList();
    blocks.push(`<p>${formatInlineMarkdownHtml(trimmed)}</p>`);
  }

  if (inCode && codeLines.length) {
    blocks.push(`<pre><code>${escHtml(codeLines.join("\n"))}</code></pre>`);
  }
  flushList();
  flushTable();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escHtml(title)}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: #162033;
    font-family: "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", -apple-system, sans-serif;
    font-size: 11pt;
    line-height: 1.72;
    -webkit-font-smoothing: antialiased;
  }
  header.doc-head {
    border-bottom: 2px solid #122446;
    padding-bottom: 10px;
    margin-bottom: 18px;
  }
  .doc-kicker {
    font-family: "SF Mono", "Menlo", monospace;
    font-size: 8.5pt;
    letter-spacing: 0.12em;
    color: #8A6928;
    text-transform: uppercase;
  }
  h1.doc-title {
    margin: 6px 0 4px;
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif;
    font-size: 20pt;
    line-height: 1.28;
    color: #0D1B36;
  }
  .doc-meta {
    font-size: 9pt;
    color: #5C6B82;
  }
  h1, h2, h3, h4 {
    font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif;
    color: #0F2040;
    page-break-after: avoid;
    break-after: avoid;
  }
  h1 { font-size: 16pt; margin: 18px 0 8px; }
  h2 { font-size: 13.5pt; margin: 16px 0 7px; border-bottom: 1px solid #E2E8F2; padding-bottom: 4px; }
  h3 { font-size: 11.8pt; margin: 13px 0 5px; }
  h4 { font-size: 11pt; margin: 10px 0 4px; }
  p { margin: 0 0 9px; text-align: justify; }
  ul, ol { margin: 0 0 11px 20px; padding: 0; }
  li { margin-bottom: 4px; }
  blockquote {
    margin: 10px 0 12px;
    padding: 8px 13px;
    background: #F5F8FD;
    border-left: 3.5px solid #1E46BD;
    color: #22355B;
    break-inside: avoid;
  }
  code {
    font-family: "SF Mono", "Menlo", "Noto Sans Mono CJK SC", monospace;
    font-size: 9.5pt;
    background: #F0F3F9;
    padding: 1px 5px;
    border-radius: 4px;
  }
  pre {
    margin: 10px 0 12px;
    padding: 11px 13px;
    background: #F4F6FA;
    border: 1px solid #DCE3EE;
    border-radius: 6px;
    overflow-x: auto;
    white-space: pre-wrap;
    word-break: break-word;
    break-inside: avoid;
  }
  pre code { background: none; padding: 0; }
  table {
    width: 100%;
    border-collapse: collapse;
    margin: 12px 0 14px;
    font-size: 9.8pt;
  }
  tr { break-inside: avoid; page-break-inside: avoid; }
  th, td {
    border: 1px solid #CFD8E6;
    padding: 6px 9px;
    text-align: left;
    vertical-align: top;
  }
  th { background: #EEF3FB; font-weight: 700; color: #122446; }
  hr { border: none; border-top: 1px solid #D8E0EC; margin: 14px 0; }
  a { color: #1A43B8; text-decoration: none; }
  .url-ref { font-size: 8.5pt; color: #6B788E; word-break: break-all; }
</style>
</head>
<body>
  <header class="doc-head">
    <div class="doc-kicker">I · ZEUS · DOCUMENT STUDIO</div>
    <h1 class="doc-title">${escHtml(title)}</h1>
    <div class="doc-meta">生成时间：${escHtml(tsLabel)}</div>
  </header>
  <main>${blocks.join("\n")}</main>
</body>
</html>`;
}

const PY_BUILD_DOCX_SCRIPT = `
import re, sys
import docx
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor

title = sys.argv[1]
md_path = sys.argv[2]
out_path = sys.argv[3]

with open(md_path, "r", encoding="utf-8") as f:
    content = f.read()

doc = docx.Document()
normal = doc.styles["Normal"]
normal.font.name = "PingFang SC"
normal._element.rPr.rFonts.set(qn("w:eastAsia"), "PingFang SC")
normal.font.size = Pt(11)

title_h = doc.add_heading(title, level=0)

def add_inline_runs(p, text):
    tokens = re.split(r"(\\*\\*[^*]+\\*\\*|\`[^\`]+\`)", text)
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith("**") and tok.endswith("**") and len(tok) > 4:
            r = p.add_run(tok[2:-2])
            r.bold = True
        elif tok.startswith("\`") and tok.endswith("\`") and len(tok) > 2:
            r = p.add_run(tok[1:-1])
            r.font.name = "Menlo"
            r.font.size = Pt(10)
        else:
            p.add_run(tok)

lines = content.replace("\\r\\n", "\\n").split("\\n")
in_code = False
code_buf = []
tbl_rows = []

def flush_table():
    global tbl_rows
    if not tbl_rows:
        return
    rows = [r for r in tbl_rows if not all(re.match(r"^:?-{2,}:?$", c) for c in r)]
    if rows:
        cols = max(len(r) for r in rows)
        t = doc.add_table(rows=len(rows), cols=cols)
        t.style = "Table Grid"
        for r_i, r_vals in enumerate(rows):
            for c_i in range(cols):
                val = r_vals[c_i] if c_i < len(r_vals) else ""
                cell_p = t.cell(r_i, c_i).paragraphs[0]
                cell_p.text = ""
                run = cell_p.add_run(val)
                if r_i == 0:
                    run.bold = True
    tbl_rows = []

for raw in lines:
    s = raw.strip()
    if s.startswith("\`\`\`"):
        flush_table()
        if not in_code:
            in_code = True
            code_buf = []
        else:
            p = doc.add_paragraph()
            r = p.add_run("\\n".join(code_buf))
            r.font.name = "Menlo"
            r.font.size = Pt(9.5)
            in_code = False
            code_buf = []
        continue
    if in_code:
        code_buf.append(raw)
        continue

    if s.startswith("|") and s.endswith("|") and len(s) > 2:
        cells = [c.strip() for c in s[1:-1].split("|")]
        tbl_rows.append(cells)
        continue
    elif tbl_rows:
        flush_table()

    if not s:
        continue
    hm = re.match(r"^(#{1,4})\\s+(.+)$", s)
    if hm:
        lvl = min(4, len(hm.group(1)))
        doc.add_heading(hm.group(2).strip(), level=lvl)
        continue
    if s.startswith(">"):
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Pt(18)
        r = p.add_run(s.lstrip("> ").strip())
        r.italic = True
        r.font.color.rgb = RGBColor(0x22, 0x35, 0x5B)
        continue
    ulm = re.match(r"^[-*•]\\s+(.+)$", s)
    if ulm:
        p = doc.add_paragraph(style="List Bullet")
        add_inline_runs(p, ulm.group(1))
        continue
    olm = re.match(r"^\\d+[.)]\\s+(.+)$", s)
    if olm:
        p = doc.add_paragraph(style="List Number")
        add_inline_runs(p, olm.group(1))
        continue

    p = doc.add_paragraph()
    add_inline_runs(p, s)

if in_code and code_buf:
    p = doc.add_paragraph()
    r = p.add_run("\\n".join(code_buf))
    r.font.name = "Menlo"
    r.font.size = Pt(9.5)
flush_table()

doc.save(out_path)
`;

export function pruneOldGeneratedDocs(filesDir = ZEUS_FILES_DIR, keepDays = 14, nowMs = Date.now()) {
  try {
    const maxAgeMs = keepDays * 86400_000;
    for (const f of fs.readdirSync(filesDir)) {
      if (!/^zeus_(doc|gen)_/i.test(f)) continue;
      const fp = path.join(filesDir, f);
      try {
        const st = fs.statSync(fp);
        if (st.isFile() && nowMs - st.mtimeMs > maxAgeMs) {
          fs.unlinkSync(fp);
        }
      } catch {
        // ignore single file errors
      }
    }
  } catch {
    // non-fatal
  }
}

export async function generateDocumentFile({
  format = "pdf",
  title = "ZEUS 研究简报",
  markdownContent = "",
  outputDir = ZEUS_FILES_DIR,
  now = new Date(),
  renderPdfFn = null,
} = {}) {
  const fmt = String(format || "pdf").trim().toLowerCase();
  if (!["pdf", "docx", "md"].includes(fmt)) {
    throw new Error(`不支持的导出文档格式: ${format}（仅支持 pdf / docx / md）`);
  }
  const cleanTitle = String(title || "ZEUS_简报").trim().slice(0, 80) || "ZEUS_简报";
  const body = String(markdownContent || "").trim();
  if (!body) {
    throw new Error("markdownContent 不能为空");
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const clk = getHomeClockParts(now);
  const safeStem = cleanTitle
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 36) || "report";
  const stamp = `${clk.dayKey.replace(/-/g, "")}_${String(clk.hour).padStart(2, "0")}${String(clk.minute).padStart(2, "0")}${String(clk.second).padStart(2, "0")}`;
  const fileName = `zeus_doc_${safeStem}_${stamp}.${fmt}`;
  const outPath = path.join(outputDir, fileName);
  const tmpOut = `${outPath}.tmp-${process.pid}-${Date.now()}`;

  try {
    if (fmt === "md") {
      const mdFull = body.startsWith("# ") ? body : `# ${cleanTitle}\n\n${body}\n`;
      fs.writeFileSync(tmpOut, mdFull, "utf8");
      fs.renameSync(tmpOut, outPath);
    } else if (fmt === "pdf") {
      const html = renderMarkdownToPrintHtml({ title: cleanTitle, markdownContent: body, now });
      const pdfRenderer = typeof renderPdfFn === "function" ? renderPdfFn : renderHtmlToPdf;
      await pdfRenderer(html, outPath);
    } else if (fmt === "docx") {
      const tmpMdDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-docx-"));
      const tmpMdPath = path.join(tmpMdDir, "input.md");
      try {
        fs.writeFileSync(tmpMdPath, body, "utf8");
        await runExecFile(PYTHON3_BIN, ["-c", PY_BUILD_DOCX_SCRIPT, cleanTitle, tmpMdPath, tmpOut]);
        fs.renameSync(tmpOut, outPath);
      } finally {
        try { fs.rmSync(tmpMdDir, { recursive: true, force: true }); } catch {}
      }
    }
  } finally {
    try {
      if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut);
    } catch {}
  }

  const st = fs.statSync(outPath);
  pruneOldGeneratedDocs(outputDir, 14, now.getTime());
  return {
    ok: true,
    format: fmt,
    title: cleanTitle,
    fileName,
    absPath: outPath,
    sizeBytes: st.size,
    sizeKb: Math.max(1, Math.round(st.size / 1024)),
  };
}

export async function generateAndSendDocument({
  format = "pdf",
  title = "ZEUS 研究简报",
  markdownContent = "",
  sendToFeishu = false,
  outputDir = ZEUS_FILES_DIR,
  now = new Date(),
  renderPdfFn = null,
} = {}) {
  const doc = await generateDocumentFile({
    format,
    title,
    markdownContent,
    outputDir,
    now,
    renderPdfFn,
  });

  let feishuRes = null;
  if (sendToFeishu) {
    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    feishuRes = await sendFeishuFileMessage(doc.absPath, {
      idempotencyKey: `zeus-doc:${doc.fileName}:${nowMs}`,
      nowMs,
    });
  }

  return {
    ok: true,
    format: doc.format,
    title: doc.title,
    fileName: doc.fileName,
    absPath: doc.absPath,
    sizeKb: doc.sizeKb,
    sentToFeishu: Boolean(sendToFeishu && feishuRes?.delivered),
    queuedForFeishu: Boolean(sendToFeishu && feishuRes?.queued),
    feishuError: sendToFeishu && !feishuRes?.ok && !feishuRes?.queued ? String(feishuRes?.error || "") : "",
  };
}
