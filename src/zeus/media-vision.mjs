/**
 * I · ZEUS — Multimodal Image Vision & Nano Banana 3 Image Generation (48 MB Heap Safe, 0 npm deps)
 * - Inbound Vision: Uses `/usr/bin/python3` Pillow to validate & compress images to <= 1536px JPEG (<= 1.0 MB),
 *   sending single-hop to LA `gemini-4-neon` (never storing Base64 inside multi-turn `llmMessages` or tool receipts).
 * - Outbound Generation: Invokes LA `/api/outpost/ai-image` (`gemini-nano-banana-3` -> `2.1` fallback)
 *   and streams binary image directly to `data/zeus/files/` + optional Feishu transactional outbox push.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findRecentAttachment, pruneOldGeneratedDocs, resolveSafeReadablePath } from "./doc-studio.mjs";
import { sendFeishuImageMessage } from "./feishu-bridge.mjs";
import { ZEUS_FILES_DIR } from "./store.mjs";

const PYTHON3_BIN = "/usr/bin/python3";
const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_COMPRESSED_JPEG_BYTES = 1024 * 1024; // 1.0 MB hard ceiling for 48 MB V8 heap safety

let customOutpostAccessor = null;

export function setMediaVisionOutpostAccessor(fn) {
  customOutpostAccessor = typeof fn === "function" ? fn : null;
}

function runExecFile(bin, args, { timeoutMs = 25000, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || err).trim().slice(0, 300);
        reject(new Error(msg || "python3 image helper failed"));
        return;
      }
      resolve(String(stdout || "").trim());
    });
  });
}

const PY_COMPRESS_IMAGE_SCRIPT = `
import json, os, sys
from PIL import Image, ImageOps

src_path = sys.argv[1]
dst_path = sys.argv[2]
max_edge = int(sys.argv[3])
max_bytes = int(sys.argv[4])

with Image.open(src_path) as im:
    orig_w, orig_h = im.size
    orig_fmt = im.format or "UNKNOWN"
    im = ImageOps.exif_transpose(im)
    if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
        bg = Image.new("RGB", im.size, (255, 255, 255))
        rgba = im.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[3])
        im = bg
    elif im.mode != "RGB":
        im = im.convert("RGB")

    w, h = im.size
    if max(w, h) > max_edge:
        scale = max_edge / float(max(w, h))
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        resample = getattr(Image, "Resampling", Image).LANCZOS
        im = im.resize((new_w, new_h), resample)

    for q in (82, 72, 60, 48):
        im.save(dst_path, format="JPEG", quality=q, optimize=True)
        if os.path.getsize(dst_path) <= max_bytes:
            break

    if os.path.getsize(dst_path) > max_bytes:
        # Final geometric step-down if still > 1 MB
        cw, ch = im.size
        im = im.resize((max(1, cw // 2), max(1, ch // 2)), getattr(Image, "Resampling", Image).LANCZOS)
        im.save(dst_path, format="JPEG", quality=60, optimize=True)

    final_w, final_h = im.size
    print(json.dumps({
        "origWidth": orig_w,
        "origHeight": orig_h,
        "origFormat": orig_fmt,
        "width": final_w,
        "height": final_h,
        "sizeBytes": os.path.getsize(dst_path),
    }))
`;

export async function prepareCompressedVisionJpeg(
  inputPathOrName,
  { maxEdge = 1536, maxBytes = MAX_COMPRESSED_JPEG_BYTES, extraAllowedDirs = [] } = {}
) {
  const safeInfo = resolveSafeReadablePath(inputPathOrName, {
    maxBytes: MAX_SOURCE_IMAGE_BYTES,
    extraAllowedDirs,
  });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-vision-"));
  const outJpeg = path.join(tmpDir, "compressed.jpg");
  try {
    const stdout = await runExecFile(PYTHON3_BIN, [
      "-c",
      PY_COMPRESS_IMAGE_SCRIPT,
      safeInfo.absPath,
      outJpeg,
      String(maxEdge),
      String(maxBytes),
    ]);
    const meta = JSON.parse(stdout);
    const buf = fs.readFileSync(outJpeg);
    if (buf.length > maxBytes * 1.25) {
      throw new Error(`压缩后图像仍超过安全阈值 (${Math.round(buf.length / 1024)} KB)`);
    }
    return {
      ok: true,
      fileName: safeInfo.fileName,
      absPath: safeInfo.absPath,
      mimeType: "image/jpeg",
      base64: buf.toString("base64"),
      origWidth: meta.origWidth,
      origHeight: meta.origHeight,
      width: meta.width,
      height: meta.height,
      compressedBytes: buf.length,
    };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

const PY_LOCAL_VISION_FALLBACK = `
import base64, json, sys, urllib.request

jpeg_b64_path = sys.argv[1]
model = sys.argv[2]
question = sys.argv[3]

with open(jpeg_b64_path, "r", encoding="utf-8") as f:
    b64 = f.read().strip()

payload = json.dumps({
    "model": model,
    "temperature": 0.2,
    "max_tokens": 2048,
    "messages": [{
        "role": "user",
        "content": [
            {"type": "text", "text": question},
            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
        ],
    }],
}).encode("utf-8")

req = urllib.request.Request(
    os.environ.get("OLYMPUS_LOCAL_IMAGE_API_URL", "http://127.0.0.1:2048/v1/chat/completions"),
    data=payload,
    headers={"Content-Type": "application/json"},
    method="POST",
)
with urllib.request.urlopen(req, timeout=60) as resp:
    data = json.loads(resp.read().decode("utf-8"))
    txt = (data.get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
    print(json.dumps({"ok": bool(txt), "text": txt}, ensure_ascii=False))
`;

export async function analyzeLocalImage({
  filename = "",
  question = "",
  model = "gemini-4-neon",
  outpostPartner = null,
  extraAllowedDirs = [],
  nowMs = Date.now(),
} = {}) {
  let targetPath = String(filename || "").trim();
  if (!targetPath || (!path.isAbsolute(targetPath) && !fs.existsSync(path.join(ZEUS_FILES_DIR, path.basename(targetPath))))) {
    const recent = findRecentAttachment({ type: "image", filename: targetPath, withinMinutes: 15, nowMs });
    if (!recent) {
      return { ok: false, error: "最近 15 分钟内未找到可分析的传入图片，请先发送图片或指定文件名" };
    }
    targetPath = recent.path;
  }

  const prepared = await prepareCompressedVisionJpeg(targetPath, { extraAllowedDirs });
  const cleanQuestion = String(question || "").trim()
    || "请准确识别并描述这张图片的核心内容：包含画面主体、关键文字/公式/报错信息（若有请完整提取）以及核心要点。";

  const partner = outpostPartner || (customOutpostAccessor ? customOutpostAccessor() : null);
  let primaryErr = "";

  if (partner?.runAiGenerate) {
    const laRes = await partner.runAiGenerate({
      model,
      prompt: cleanQuestion,
      systemInstruction: "你是严谨的中文视觉与技术图像分析助手。遇到截图、公式、图表或终端报错时请精准提取原文与关键数值，不臆造看不清的细节。",
      inlineImages: [{ mimeType: prepared.mimeType, base64: prepared.base64 }],
      googleSearch: false,
      maxOutputTokens: 2048,
      temperature: 0.2,
      thinkingLevel: "LOW",
      timeoutMs: 65000,
    });
    if (laRes?.ok && String(laRes.text || "").trim()) {
      return {
        ok: true,
        fileName: prepared.fileName,
        origDimensions: `${prepared.origWidth}x${prepared.origHeight}`,
        analyzedDimensions: `${prepared.width}x${prepared.height}`,
        compressedKb: Math.max(1, Math.round(prepared.compressedBytes / 1024)),
        model: laRes.model || model,
        provider: "outpost-la",
        latencyMs: laRes.latencyMs || 1,
        analysis: String(laRes.text).trim(),
      };
    }
    primaryErr = String(laRes?.error || "LA 视觉接口返回为空");
  } else {
    primaryErr = "未连接 LA 永昼哨所";
  }

  if (process.env.OLYMPUS_BUS_ISOLATED_TEST !== "1") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zeus-vis-fb-"));
    const b64Path = path.join(tmpDir, "img.b64");
    try {
      fs.writeFileSync(b64Path, prepared.base64, "utf8");
      const out = await runExecFile(PYTHON3_BIN, ["-c", PY_LOCAL_VISION_FALLBACK, b64Path, model, cleanQuestion], { timeoutMs: 65000 });
      const parsed = JSON.parse(out);
      if (parsed?.ok && parsed.text) {
        return {
          ok: true,
          fileName: prepared.fileName,
          origDimensions: `${prepared.origWidth}x${prepared.origHeight}`,
          analyzedDimensions: `${prepared.width}x${prepared.height}`,
          compressedKb: Math.max(1, Math.round(prepared.compressedBytes / 1024)),
          model,
          provider: "local-aistudio2api",
          latencyMs: 1,
          analysis: String(parsed.text).trim(),
        };
      }
    } catch (fbErr) {
      throw new Error(`图像识别失败（LA 主通道: ${primaryErr}；本机兜底: ${fbErr?.message || fbErr}）`);
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  throw new Error(`图像识别失败: ${primaryErr}`);
}

export async function generateAndSendImage({
  prompt = "",
  aspectRatio = "1:1",
  model = "gemini-nano-banana-3",
  sendToFeishu = false,
  filesDir = ZEUS_FILES_DIR,
  outpostPartner = null,
  nowMs = Date.now(),
} = {}) {
  const cleanPrompt = String(prompt || "").trim();
  if (!cleanPrompt) {
    return { ok: false, error: "生图 prompt 不能为空" };
  }
  const cleanAspect = ["1:1", "16:9", "9:16", "4:3", "3:4"].includes(String(aspectRatio || "").trim())
    ? String(aspectRatio).trim()
    : "1:1";

  const partner = outpostPartner || (customOutpostAccessor ? customOutpostAccessor() : null);
  if (!partner?.runAiImage) {
    return { ok: false, error: "尚未连接 LA 永昼哨所生图通道 (/api/outpost/ai-image)" };
  }

  const genRes = await partner.runAiImage({
    prompt: cleanPrompt,
    aspectRatio: cleanAspect,
    model,
    filesDir,
    timeoutMs: 100000,
  });
  if (!genRes?.ok || !genRes?.absPath || !fs.existsSync(genRes.absPath)) {
    return { ok: false, error: String(genRes?.error || "生图落盘失败") };
  }

  pruneOldGeneratedDocs(filesDir, 14, nowMs);

  let feishuRes = null;
  if (sendToFeishu) {
    feishuRes = await sendFeishuImageMessage(genRes.absPath, {
      idempotencyKey: `zeus-gen-img:${genRes.fileName}`,
      nowMs,
    });
  }

  return {
    ok: true,
    model: genRes.model,
    aspectRatio: genRes.aspectRatio,
    fileName: genRes.fileName,
    absPath: genRes.absPath,
    sizeKb: genRes.sizeKb,
    latencyMs: genRes.latencyMs,
    captionText: genRes.captionText,
    sentToFeishu: Boolean(sendToFeishu && feishuRes?.delivered),
    queuedForFeishu: Boolean(sendToFeishu && feishuRes?.queued),
    feishuError: sendToFeishu && !feishuRes?.ok && !feishuRes?.queued ? String(feishuRes?.error || "") : "",
  };
}
