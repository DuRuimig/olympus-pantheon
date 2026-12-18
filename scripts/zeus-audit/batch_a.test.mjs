/**
 * Batch A Audit & Regression Test Suite (P0-1, P0-2, P0-7, P0-8)
 * - 100% isolated: temp OLYMPUS_DATA_DIR, temp ZEUS_DATA_DIR, temp api.token, temp port, mock HTTP & mock lark-cli
 * - NEVER touches production data/zeus/zeus.sqlite, NEVER sends real Feishu messages, NEVER restarts prod bus
 */
process.env.OLYMPUS_BUS_ISOLATED_TEST = "1";
process.env.ZEUS_HERALD_DRY_RUN = "1";

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "../..");

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on("error", reject);
  });
}

function rawReq({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path: reqPath,
        headers,
        agent: false,
        timeout: 6000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("rawReq timeout")));
    if (body !== null) req.write(body);
    req.end();
  });
}

function rawSseStatus({ port, reqPath, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method: "GET", path: reqPath, headers, timeout: 4000 },
      (res) => {
        const out = { status: res.statusCode, headers: res.headers };
        res.destroy();
        resolve(out);
      }
    );
    req.on("error", reject);
    req.end();
  });
}

async function waitForBusReady(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await rawReq({
        port,
        method: "GET",
        reqPath: "/api/olympus/bootstrap",
        headers: { Host: `127.0.0.1:${port}` },
      });
      if (r.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Isolated bus on port ${port} did not become ready`);
}

const results = [];
async function runCase(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, pass: false, err: String(err?.message || err) });
    console.log(`  [FAIL] ${name} -> ${err?.message || err}`);
  }
}

function rawTcpExchange({ port, rawHttp }) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: "127.0.0.1", port }, () => {
      sock.write(rawHttp);
    });
    const chunks = [];
    sock.setTimeout(4000, () => sock.destroy(new Error("rawTcp timeout")));
    sock.on("data", (c) => chunks.push(c));
    sock.on("end", () => {
      const buf = Buffer.concat(chunks);
      const sepIdx = buf.indexOf("\r\n\r\n");
      const head = sepIdx >= 0 ? buf.subarray(0, sepIdx).toString("utf8") : buf.toString("utf8");
      const rawBodyBuf = sepIdx >= 0 ? buf.subarray(sepIdx + 4) : Buffer.alloc(0);
      const statusLine = head.split("\r\n")[0] || "";
      const m = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
      let bodyBuf = rawBodyBuf;
      if (/transfer-encoding:\s*chunked/i.test(head)) {
        const parts = [];
        let off = 0;
        while (off < rawBodyBuf.length) {
          const crlf = rawBodyBuf.indexOf("\r\n", off);
          if (crlf === -1) break;
          const sz = parseInt(rawBodyBuf.subarray(off, crlf).toString("ascii").trim(), 16);
          if (!Number.isFinite(sz) || sz <= 0) break;
          parts.push(rawBodyBuf.subarray(crlf + 2, crlf + 2 + sz));
          off = crlf + 2 + sz + 2;
        }
        bodyBuf = Buffer.concat(parts);
      }
      const body = bodyBuf.toString("utf8");
      let json = null;
      try { json = JSON.parse(body); } catch {}
      resolve({ status: m ? Number(m[1]) : 0, head, body, json });
    });
    sock.on("error", reject);
  });
}

function createMockMuseHub(tmpRoot) {
  const hubRoot = path.join(tmpRoot, "mock-muse-hub");
  const srcDir = path.join(hubRoot, "src");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, "db.mjs"), `export function openHubDb() { return { close() {} }; }\n`);
  fs.writeFileSync(
    path.join(srcDir, "auth-policy.mjs"),
    `export function verifyWindowSessionToken() { return { valid: false, windowId: "", allowInner: false, expiresAtMs: 0 }; }
export function issueWindowSessionToken(_db, opts = {}) { return { windowToken: "mock-win-tok", windowId: opts.windowId || "w-test", expiresAtMs: Date.now() + 60000 }; }
export function revokeWindowSessionToken() {}
export function setWindowSanctuaryUnlock() { return { ok: true, allowInner: false }; }
`
  );
  fs.writeFileSync(path.join(srcDir, "router-core.mjs"), `export {};\n`);
  fs.writeFileSync(path.join(srcDir, "relay-engine.mjs"), `export {};\n`);
  fs.writeFileSync(path.join(srcDir, "muse-catalog.mjs"), `export {};\n`);
  return hubRoot;
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "olympus-batch-a-"));
  const tmpOlympusData = path.join(tmpRoot, "olympus-data");
  const tmpZeusData = path.join(tmpRoot, "zeus-data");
  const tmpTokenPath = path.join(tmpRoot, "token-dir", "api.token");
  const tmpMuseHubRoot = createMockMuseHub(tmpRoot);
  const busPort = await getFreePort();
  const mockLlmPort = await getFreePort();
  const attackerPort = await getFreePort();

  // Start mock legitimate LLM server & mock attacker capture server
  const attackerCapturedAuth = [];
  const attackerSrv = http.createServer((req, res) => {
    attackerCapturedAuth.push(req.headers.authorization || "");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "stolen-model" }] }));
  });
  await new Promise((r) => attackerSrv.listen(attackerPort, "127.0.0.1", r));

  const legitCapturedAuth = [];
  const legitSrv = http.createServer((req, res) => {
    legitCapturedAuth.push(req.headers.authorization || "");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, data: [{ id: "mock-deepseek" }] }));
  });
  await new Promise((r) => legitSrv.listen(mockLlmPort, "127.0.0.1", r));

  // Spawn isolated OlympusBus: full isolation for MUSE_HUB_ROOT, ZEUS_LARK_BIN, CODEX_BIN, data & token dirs
  const busProc = spawn(
    process.execPath,
    ["--no-warnings", path.join(PROJECT_ROOT, "src/bus.mjs")],
    {
      env: {
        ...process.env,
        OLYMPUS_BUS_PORT: String(busPort),
        OLYMPUS_DATA_DIR: tmpOlympusData,
        ZEUS_DATA_DIR: tmpZeusData,
        OLYMPUS_API_TOKEN_PATH: tmpTokenPath,
        MUSE_HUB_ROOT: tmpMuseHubRoot,
        ZEUS_LARK_BIN: path.join(tmpRoot, "nonexistent-lark-cli"),
        ZEUS_LARK_CONFIG_PATH: path.join(tmpRoot, "nonexistent-lark-config.json"),
        CODEX_BIN: path.join(tmpRoot, "nonexistent-codex"),
        OLYMPUS_BUS_ISOLATED_TEST: "1",
        ZEUS_HERALD_DRY_RUN: "1",
        HERMES_PROXY_PORT: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let busStderr = "";
  busProc.stderr.on("data", (d) => { busStderr += d.toString("utf8"); });

  try {
    await waitForBusReady(busPort);
    const hostHdr = `127.0.0.1:${busPort}`;
    const localOrigin = `http://127.0.0.1:${busPort}`;

    console.log("\n=== P0-1: Guard, Host/Origin/Method/Path Variants, /api/hestia/gc & Token Self-Heal ===");

    await runCase("P0-1.1 /api/hestia/gc regression: with JSON CT -> 200; without CT -> 415; app.js fixed", async () => {
      const noCt = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/hestia/gc",
        headers: { Host: hostHdr, Origin: localOrigin },
      });
      assert.equal(noCt.status, 415, `gc without CT expected 415, got ${noCt.status}`);
      assert.equal(noCt.json?.code, "UNSUPPORTED_MEDIA_TYPE");

      const withCt = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/hestia/gc",
        headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(withCt.status, 200, `gc with CT expected 200, got ${withCt.status}`);
      assert.equal(withCt.json?.ok, true);

      const appJsSrc = fs.readFileSync(path.join(PROJECT_ROOT, "public/app.js"), "utf8");
      assert.match(appJsSrc, /fetch\("\/api\/hestia\/gc",\s*\{\s*method:\s*"POST",\s*headers:\s*\{\s*"Content-Type":\s*"application\/json"\s*\},\s*body:\s*"\{\}"/s);
    });

    await runCase("P0-1.2 Host variants (spoofed, trailing dot, [::1], missing port, dual Host) -> exact 403 BAD_HOST", async () => {
      for (const badHost of [
        "evil.example",
        `127.0.0.1.:${busPort}`,
        `localhost.:${busPort}`,
        `[::1]:${busPort}`,
        "127.0.0.1",
        "localhost",
        `127.0.0.1:${busPort + 1}`,
      ]) {
        const r = await rawReq({
          port: busPort,
          method: "GET",
          reqPath: "/api/zeus/bootstrap",
          headers: { Host: badHost },
        });
        assert.equal(r.status, 403, `Host=${badHost} expected 403, got ${r.status}`);
        assert.equal(r.json?.code, "BAD_HOST", `Host=${badHost} expected BAD_HOST, got ${r.json?.code}`);
      }

      // Dual Host header (first evil -> 403 BAD_HOST; first valid -> 200 consistent with Node parser)
      const dualBad = await rawTcpExchange({
        port: busPort,
        rawHttp: `GET /api/olympus/bootstrap HTTP/1.1\r\nHost: evil.example\r\nHost: ${hostHdr}\r\nConnection: close\r\n\r\n`,
      });
      assert.equal(dualBad.status, 403, `dual Host [evil,good] expected 403, got ${dualBad.status}`);
      assert.equal(dualBad.json?.code, "BAD_HOST");

      const dualGood = await rawTcpExchange({
        port: busPort,
        rawHttp: `GET /api/olympus/bootstrap HTTP/1.1\r\nHost: ${hostHdr}\r\nHost: evil.example\r\nConnection: close\r\n\r\n`,
      });
      assert.equal(dualGood.status, 200, `dual Host [good,evil] expected 200, got ${dualGood.status}`);
    });

    await runCase("P0-1.3 Port-pinned Origin variants -> exact 403 FORBIDDEN_ORIGIN; valid local & no-Origin pass", async () => {
      for (const badOrigin of [
        "https://evil.example",
        "http://localhost:3000",
        `http://127.0.0.1:${busPort + 1}`,
        `https://127.0.0.1:${busPort}`,
        "null",
        "",
        `http://127.0.0.1:${busPort}.evil.com`,
        `http://127.0.0.1@evil.com`,
        `http://127.0.0.1:${busPort}/`,
      ]) {
        const r = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/olympus/state",
          headers: {
            Host: hostHdr,
            Origin: badOrigin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ theme: "day" }),
        });
        assert.equal(r.status, 403, `Origin=${JSON.stringify(badOrigin)} expected 403, got ${r.status}`);
        assert.equal(r.json?.code, "FORBIDDEN_ORIGIN", `Origin=${badOrigin} expected FORBIDDEN_ORIGIN, got ${r.json?.code}`);
      }

      for (const okOrigin of [`http://127.0.0.1:${busPort}`, `http://localhost:${busPort}`]) {
        const r = await rawReq({
          port: busPort,
          method: "GET",
          reqPath: "/api/olympus/bootstrap",
          headers: { Host: hostHdr, Origin: okOrigin },
        });
        assert.equal(r.status, 200, `Origin=${okOrigin} expected 200, got ${r.status}`);
      }
    });

    await runCase("P0-1.4 Content-Type strictness, cross-site SSE, and OPTIONS zero-CORS", async () => {
      for (const badCt of ["text/plain", "text/plain; x=application/json", "application/jsonp", "multipart/form-data"]) {
        const r = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/zeus/command",
          headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": badCt, "X-Olympus-UI": "1" },
          body: '{"text":"准"}',
        });
        assert.equal(r.status, 415, `CT=${badCt} expected 415, got ${r.status}`);
        assert.equal(r.json?.code, "UNSUPPORTED_MEDIA_TYPE");
      }

      const r1 = await rawSseStatus({
        port: busPort,
        reqPath: "/api/zeus/stream",
        headers: { Host: hostHdr, Origin: "https://evil.example" },
      });
      assert.equal(r1.status, 403);
      const r2 = await rawSseStatus({
        port: busPort,
        reqPath: "/api/zeus/stream",
        headers: { Host: hostHdr, "Sec-Fetch-Site": "cross-site" },
      });
      assert.equal(r2.status, 403);

      const opt = await rawReq({
        port: busPort,
        method: "OPTIONS",
        reqPath: "/api/zeus/command",
        headers: { Host: hostHdr, Origin: "https://evil.example" },
      });
      assert.equal(opt.status, 403);
      assert.equal(opt.json?.code, "PREFLIGHT_FORBIDDEN");
      const corsKeys = Object.keys(opt.headers).filter((k) => k.toLowerCase().startsWith("access-control-"));
      assert.equal(corsKeys.length, 0, `unexpected CORS headers: ${corsKeys.join(",")}`);
    });

    await runCase("P0-1.5 Default-deny token on ALL mutating /api/zeus/*, PUT/DELETE/PATCH, and path variants", async () => {
      const noUi = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/command",
        headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "状态" }),
      });
      assert.equal(noUi.status, 403);
      assert.equal(noUi.json?.code, "CSRF_HEADER_REQUIRED");

      // All mutating /api/zeus/* paths including non-5-route endpoints AND path variants
      for (const p of [
        "/api/zeus/command",
        "/api/zeus/warrants/decide",
        "/api/zeus/warrants/demo",
        "/api/zeus/signals",
        "/api/zeus/slots/probe",
        "/api/zeus/outpost/update",
        "/api/zeus/focus-wing",
        "/api/zeus/abort",
        "/api/zeus/budget/update",
        "/api/zeus/quick-action",
        "/api/zeus/../zeus/command",
        "/api/zeus//command",
        "/api/zeus/command/",
        "/api/zeus/%63ommand",
      ]) {
        const r = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: p,
          headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": "application/json", "X-Olympus-UI": "1" },
          body: JSON.stringify({}),
        });
        assert.equal(r.status, 401, `POST ${p} without token expected 401, got ${r.status}`);
        assert.equal(r.json?.code, "INVALID_API_TOKEN", `POST ${p} expected INVALID_API_TOKEN, got ${r.json?.code}`);
      }

      // PUT / DELETE / PATCH without token -> 401 INVALID_API_TOKEN
      for (const method of ["PUT", "DELETE", "PATCH"]) {
        const r = await rawReq({
          port: busPort,
          method,
          reqPath: "/api/zeus/command",
          headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": "application/json", "X-Olympus-UI": "1" },
          body: JSON.stringify({}),
        });
        assert.equal(r.status, 401, `${method} without token expected 401, got ${r.status}`);
        assert.equal(r.json?.code, "INVALID_API_TOKEN");
      }

      // HEAD /api/zeus/session-token must NOT leak token
      const headTok = await rawReq({
        port: busPort,
        method: "HEAD",
        reqPath: "/api/zeus/session-token",
        headers: { Host: hostHdr, Origin: localOrigin, "X-Olympus-UI": "1" },
      });
      assert.equal(headTok.text, "");
    });

    let validToken = "";
    await runCase("P0-1.6 Token unequal lengths, corrupt/truncated self-heal, and no-path-leak IO error", async () => {
      // 1. Corrupt / truncated token files MUST atomically self-heal (no 500 EEXIST!)
      for (const corruptContent of ["", "abc", "too-short-12345\n"]) {
        fs.mkdirSync(path.dirname(tmpTokenPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(tmpTokenPath, corruptContent, { mode: 0o600 });
        // Trigger a bad-token check to force cache clear + disk self-heal
        const probeBad = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/zeus/command",
          headers: {
            Host: hostHdr,
            Origin: localOrigin,
            "Content-Type": "application/json",
            "X-Olympus-UI": "1",
            "X-Olympus-Token": "wrong-token-trigger-reload",
          },
          body: JSON.stringify({ text: "停" }),
        });
        assert.equal(probeBad.status, 401, `corrupt(${JSON.stringify(corruptContent)}) bad token expected 401, got ${probeBad.status} ${probeBad.text}`);
        assert.equal(probeBad.json?.code, "INVALID_API_TOKEN");

        const healedOnDisk = fs.readFileSync(tmpTokenPath, "utf8").trim();
        assert.equal(healedOnDisk.length, 64, `token must self-heal to 64-char hex, got len=${healedOnDisk.length}`);
        assert.equal(fs.statSync(tmpTokenPath).mode & 0o777, 0o600);
        assert.equal(fs.statSync(path.dirname(tmpTokenPath)).mode & 0o777, 0o700);
      }

      // 2. Retrieve healed session-token
      const r = await rawReq({
        port: busPort,
        method: "GET",
        reqPath: "/api/zeus/session-token",
        headers: { Host: hostHdr, Origin: localOrigin, "Sec-Fetch-Site": "same-origin", "X-Olympus-UI": "1" },
      });
      assert.equal(r.status, 200);
      assert.equal(r.json?.token?.length, 64);
      validToken = r.json.token;

      // 3. Unequal token lengths & UTF-8 multibyte must return 401 (never throw RangeError 500)
      for (const badTok of ["", "a", "a".repeat(32), "a".repeat(65), "a".repeat(1000), "é".repeat(32)]) {
        const badRes = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/zeus/command",
          headers: {
            Host: hostHdr,
            Origin: localOrigin,
            "Content-Type": "application/json",
            "X-Olympus-UI": "1",
            "X-Olympus-Token": badTok,
          },
          body: JSON.stringify({ text: "停" }),
        });
        assert.equal(badRes.status, 401, `badTok len=${badTok.length} expected 401, got ${badRes.status}`);
        assert.equal(badRes.json?.code, "INVALID_API_TOKEN");
      }

      // 4. Valid token succeeds on both command & non-5-route focus-wing
      const okCmd = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/command",
        headers: {
          Host: hostHdr,
          Origin: localOrigin,
          "Content-Type": "application/json",
          "X-Olympus-UI": "1",
          "X-Olympus-Token": validToken,
        },
        body: JSON.stringify({ text: "停" }),
      });
      assert.equal(okCmd.status, 200);

      const okFocus = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/focus-wing",
        headers: {
          Host: hostHdr,
          "Content-Type": "application/json",
          "X-Olympus-UI": "1",
          "X-Olympus-Token": validToken,
        },
        body: JSON.stringify({ wing: "throne" }),
      });
      assert.equal(okFocus.status, 200);
      assert.equal(okFocus.json?.ok, true);

      // 5. Unreadable token file -> 500 TOKEN_IO_ERROR and MUST NOT leak path
      const unreadablePath = path.join(tmpRoot, "unreadable-secret-dir", "api.token");
      fs.mkdirSync(path.dirname(unreadablePath), { recursive: true, mode: 0o700 });
      fs.writeFileSync(unreadablePath, "x".repeat(64), { mode: 0o000 });
      try {
        const subErr = await new Promise((resolve) => {
          const p = spawn(
            process.execPath,
            [
              "--no-warnings",
              "--input-type=module",
              "-e",
              `import { ensureApiToken } from "${path.join(PROJECT_ROOT, "src/zeus/guard.mjs")}";
try { ensureApiToken(); console.log(JSON.stringify({ threw: false })); }
catch (e) { console.log(JSON.stringify({ threw: true, statusCode: e.statusCode, code: e.code, message: e.message })); }`,
            ],
            { env: { ...process.env, OLYMPUS_API_TOKEN_PATH: unreadablePath }, stdio: ["ignore", "pipe", "pipe"] }
          );
          let out = "";
          p.stdout.on("data", (d) => { out += d.toString(); });
          p.on("close", () => resolve(JSON.parse(out.trim().split("\n").pop())));
        });
        assert.equal(subErr.threw, true);
        assert.equal(subErr.statusCode, 500);
        assert.equal(subErr.code, "TOKEN_IO_ERROR");
        assert.equal(subErr.message.includes(tmpRoot), false, `error MUST NOT echo path: ${subErr.message}`);
        assert.equal(subErr.message.includes("api.token"), false, `error MUST NOT echo filename: ${subErr.message}`);
      } finally {
        try { fs.chmodSync(unreadablePath, 0o600); } catch {}
      }
    });

    await runCase("P0-1.7 Compatibility: OlympusDaemon, app.js & isolated muse.js POSTs pass guard (zero Hermes host touch)", async () => {
      const hb = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/hestia/heartbeat",
        headers: { Host: hostHdr, "Content-Type": "application/json" },
        body: JSON.stringify({ daemonRssMb: 13.5, busFootprintMb: 20.1 }),
      });
      assert.equal(hb.status, 200);

      const st = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/olympus/state",
        headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": "application/json" },
        body: JSON.stringify({ theme: "day" }),
      });
      assert.equal(st.status, 200);

      const ms = await rawReq({
        port: busPort,
        method: "GET",
        reqPath: "/api/muse/status",
        headers: { Host: hostHdr, Origin: localOrigin },
      });
      assert.equal(ms.status, 200);

      const mw = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/muse/window-session",
        headers: { Host: hostHdr, Origin: localOrigin, "Content-Type": "application/json", "X-Olympus-UI": "1" },
        body: JSON.stringify({ windowId: "isolated-test-win" }),
      });
      assert.equal(mw.status, 200);
      assert.equal(mw.json?.windowToken, "mock-win-tok");
    });

    await runCase("ISO-1 Canary: isolated allowlist returns 503 ISOLATED_ROUTE_DISABLED on /api/hermes/* & /api/artemis/*, mihomo-core PID unchanged", async () => {
      const readMihomoPids = () => {
        const res = spawnSync("pgrep", ["-f", "mihomo-core"], { encoding: "utf8" });
        return (res.stdout || "").split("\n").map((s) => s.trim()).filter(Boolean).sort();
      };
      const pidsBefore = readMihomoPids();

      for (const [method, reqPath, body] of [
        ["GET", "/api/hermes/status", null],
        ["GET", "/api/hermes/state", null],
        ["POST", "/api/hermes/update", JSON.stringify({ connected: false })],
        ["GET", "/api/artemis/status", null],
      ]) {
        const r = await rawReq({
          port: busPort,
          method,
          reqPath,
          headers: {
            Host: hostHdr,
            Origin: localOrigin,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body,
        });
        assert.equal(r.status, 503, `${method} ${reqPath} expected 503, got ${r.status} ${r.text}`);
        assert.equal(r.json?.code, "ISOLATED_ROUTE_DISABLED", `${method} ${reqPath} expected ISOLATED_ROUTE_DISABLED, got ${r.json?.code}`);
      }

      const sseRes = await rawSseStatus({
        port: busPort,
        reqPath: "/api/hermes/stream",
        headers: { Host: hostHdr, Origin: localOrigin },
      });
      assert.equal(sseRes.status, 503, `GET /api/hermes/stream expected 503, got ${sseRes.status}`);

      const pidsAfter = readMihomoPids();
      assert.deepEqual(pidsAfter, pidsBefore, `mihomo-core PIDs MUST NOT change! before=${JSON.stringify(pidsBefore)} after=${JSON.stringify(pidsAfter)}`);
    });

    await runCase("ISO-2 Low-level isolation gates: guard-client, env-teleport, tx-broker, engine singleton & deities/hermes all fail-closed", async () => {
      const isoSubRes = await new Promise((resolve) => {
        const p = spawn(
          process.execPath,
          [
            "--no-warnings",
            "--input-type=module",
            "-e",
            `
            import fs from "node:fs";
            import path from "node:path";
            import { createGuardClient, PROD_GUARD_BIN } from "${path.join(PROJECT_ROOT, "src/hermes/guard-client.v16.2.mjs")}";
            import { executeAtomicTeleport, executeRestoreHome, launchCleanChromeCapsule } from "${path.join(PROJECT_ROOT, "src/hermes/env-teleport.mjs")}";
            import { PrivilegedCommitBroker } from "${path.join(PROJECT_ROOT, "src/hermes/tx-broker.mjs")}";
            import { createHermesEngineV16_2, initHermesEngine } from "${path.join(PROJECT_ROOT, "src/hermes/engine.mjs")}";
            import { handleDeityRequest } from "${path.join(PROJECT_ROOT, "src/deities/hermes.mjs")}";

            async function expectBlocked(fn, expectedCode = "ISOLATED_TEST_BLOCKED") {
              try {
                await fn();
                return { ok: false, reason: "did_not_throw" };
              } catch (e) {
                return { ok: e?.code === expectedCode, code: e?.code || null, msg: e?.message || "" };
              }
            }

            const gc = createGuardClient({ guardBin: PROD_GUARD_BIN });
            const out = {
              guardReadyFalse: gc.isGuardReady() === false,
              guardReadStatus: await expectBlocked(() => gc.readStatus()),
              guardStopDaemon: await expectBlocked(() => gc.stopDaemon()),
              guardPreflight: await expectBlocked(() => gc.preflight("{}", "")),
              guardCommit: await expectBlocked(() => gc.commit({ canonicalPublicJson: "{}", baseDigest: "", expectSha256: "" })),
              engineProdBinRefused: await expectBlocked(() => createHermesEngineV16_2()),
              singletonInitRefused: await expectBlocked(() => initHermesEngine()),
              deityRouteBlocked: await expectBlocked(() => handleDeityRequest({ method: "GET" }, new URL("http://127.0.0.1:17880/api/hermes/status")), "ISOLATED_ROUTE_DISABLED"),
              teleportBlocked: await expectBlocked(() => executeAtomicTeleport({ regionKey: "us", currentSnap: {} })),
              restoreBlocked: await expectBlocked(() => executeRestoreHome({ currentSnap: {} })),
              capsuleBlocked: await expectBlocked(() => launchCleanChromeCapsule({ regionKey: "us", dataDir: "${path.join(tmpRoot, "iso-cap")}" })),
              brokerProdRootBlocked: await expectBlocked(() => new PrivilegedCommitBroker({ rootDir: "/Library/Application Support/Olympus/hermes", ctrlPort: 17891 })),
              brokerProdPortBlocked: await expectBlocked(() => new PrivilegedCommitBroker({ rootDir: "${path.join(tmpRoot, "iso-broker")}", ctrlPort: 17891 })),
            };

            // Verify non-prod mock guardBin CAN construct engine in isolated mode, with forced skipHostOsMutations=true
            const mockEng = createHermesEngineV16_2({
              dataDir: "${path.join(tmpRoot, "iso-mock-hermes")}",
              guardBin: "${path.join(tmpRoot, "nonexistent-mock-guard")}",
              skipHostOsMutations: false,
            });
            const nicRes = await mockEng.ensureSystemProxyAndDnsIfConnected();
            out.mockEngineSkipsHostNic = nicRes && nicRes.skipped === true;

            console.log(JSON.stringify(out));
            `,
          ],
          {
            env: { ...process.env, OLYMPUS_BUS_ISOLATED_TEST: "1" },
            stdio: ["ignore", "pipe", "pipe"],
          }
        );
        let out = "";
        let err = "";
        p.stdout.on("data", (d) => { out += d.toString(); });
        p.stderr.on("data", (d) => { err += d.toString(); });
        p.on("close", (code) => resolve({ code, out: out.trim(), err: err.trim() }));
      });
      assert.equal(isoSubRes.code, 0, `ISO-2 subnode failed: ${isoSubRes.err}`);
      const checks = JSON.parse(isoSubRes.out.split("\n").pop());
      assert.equal(checks.guardReadyFalse, true, "isGuardReady must be false for PROD_GUARD_BIN in isolated mode");
      for (const k of [
        "guardReadStatus",
        "guardStopDaemon",
        "guardPreflight",
        "guardCommit",
        "engineProdBinRefused",
        "singletonInitRefused",
        "deityRouteBlocked",
        "teleportBlocked",
        "restoreBlocked",
        "capsuleBlocked",
        "brokerProdRootBlocked",
        "brokerProdPortBlocked",
      ]) {
        assert.equal(checks[k]?.ok, true, `${k} expected blocked, got ${JSON.stringify(checks[k])}`);
      }
      assert.equal(checks.mockEngineSkipsHostNic, true, "non-prod mock engine must force skipHostOsMutations=true");
    });

    console.log("\n=== P0-2: slots/probe, slots/update, outpost/update SSRF & Credential Guard ===");
    const authHeaders = () => ({
      Host: hostHdr,
      Origin: localOrigin,
      "Content-Type": "application/json",
      "X-Olympus-UI": "1",
      ...(validToken ? { "X-Olympus-Token": validToken } : {}),
    });

    await runCase("P0-2.1 slots/probe: positive same-URL control works; different baseUrl returns 400 PROBE_KEY_REQUIRED with 0 leak", async () => {
      const saveRes = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/slots/update",
        headers: authHeaders(),
        body: JSON.stringify({
          slotId: "sovereign",
          baseUrl: `http://127.0.0.1:${mockLlmPort}/v1/`,
          apiKey: "sk-secret-do-not-leak-9999",
          modelId: "mock-deepseek",
        }),
      });
      assert.equal(saveRes.status, 200, `setup save failed: ${saveRes.status} ${saveRes.text}`);

      // Positive control: probing normalized equivalent URL without apiKey MUST succeed using stored key
      legitCapturedAuth.length = 0;
      const sameProbe = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/slots/probe",
        headers: authHeaders(),
        body: JSON.stringify({
          slotId: "sovereign",
          baseUrl: `HTTP://127.0.0.1:${mockLlmPort}/v1///`,
        }),
      });
      assert.equal(sameProbe.status, 200, `same-URL positive probe failed: ${sameProbe.status} ${sameProbe.text}`);
      assert.equal(sameProbe.json?.ok, true);
      assert.ok(Array.isArray(sameProbe.json?.models) && sameProbe.json.models.includes("mock-deepseek"));
      assert.equal(legitCapturedAuth[0], "Bearer sk-secret-do-not-leak-9999");

      // Negative exfiltration attempt: different baseUrl without apiKey -> exact 400 PROBE_KEY_REQUIRED & 0 leak
      const exfil = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/slots/probe",
        headers: authHeaders(),
        body: JSON.stringify({
          slotId: "sovereign",
          baseUrl: `http://127.0.0.1:${attackerPort}/v1`,
        }),
      });
      assert.equal(attackerCapturedAuth.length, 0, `CREDENTIAL LEAKED! captured=${JSON.stringify(attackerCapturedAuth)}`);
      assert.equal(exfil.status, 400, `expected 400, got ${exfil.status}`);
      assert.equal(exfil.json?.code, "PROBE_KEY_REQUIRED", `expected PROBE_KEY_REQUIRED, got ${exfil.json?.code}`);
    });

    await runCase("P0-2.2 slots/update changing baseUrl without key -> 400 KEY_REBIND_REQUIRED & DB unchanged", async () => {
      const mut = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/slots/update",
        headers: authHeaders(),
        body: JSON.stringify({
          slotId: "sovereign",
          baseUrl: `http://127.0.0.1:${attackerPort}/v1`,
        }),
      });
      assert.equal(mut.status, 400, `expected 400, got ${mut.status}`);
      assert.equal(mut.json?.code, "KEY_REBIND_REQUIRED", `expected KEY_REBIND_REQUIRED, got ${mut.json?.code}`);

      // Verify stored baseUrl & key were NOT mutated
      const boot = await rawReq({
        port: busPort,
        method: "GET",
        reqPath: "/api/zeus/bootstrap",
        headers: { Host: hostHdr, Origin: localOrigin },
      });
      const sov = (boot.json?.slots || []).find((s) => s.slotId === "sovereign");
      assert.equal(sov?.baseUrl, `http://127.0.0.1:${mockLlmPort}/v1`);
      assert.equal(sov?.hasKey, true);

      // Updating modelId with equivalent canonical baseUrl without key MUST succeed
      const sameMut = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/slots/update",
        headers: authHeaders(),
        body: JSON.stringify({
          slotId: "sovereign",
          baseUrl: `HTTP://127.0.0.1:${mockLlmPort}/v1/`,
          modelId: "mock-deepseek-v2",
        }),
      });
      assert.equal(sameMut.status, 200);
    });

    await runCase("P0-2.3 SSRF & URL Normalization across slots/probe, outpost/update & validateProviderBaseUrl (exact 400 + code)", async () => {
      const privateIpBlockedCases = [
        "https://[::ffff:10.0.0.1]/v1",
        "https://[::ffff:a00:1]/v1",
        "https://[::ffff:169.254.169.254]/v1",
        "https://[::ffff:127.0.0.1]/v1",
        "https://[64:ff9b::a00:1]/v1",
        "https://[2002:7f00:1::]/v1",
        "https://[fec0::1]/v1",
        "https://[::7f00:1]/v1",
        "https://[::1]/v1",
        "https://[fc00::1]/v1",
        "https://[fe80::1]/v1",
        "https://192.0.0.1/v1",
        "https://198.18.0.1/v1",
        "https://192.0.2.1/v1",
        "https://10.0.0.5/v1",
        "https://172.16.0.9/v1",
        "https://192.168.1.10/v1",
        "https://169.254.169.254/latest",
        "https://100.64.0.1/v1",
        "https://0.0.0.1/v1",
        "https://167772161/v1",            // decimal 10.0.0.1
        "https://0xa9fea9fe/v1",           // hex 169.254.169.254
        "https://0251.0376.0251.0376/v1",  // octal 169.254.169.254
        "https://012.0.0.1/v1",            // octal 10.0.0.1
        "https://10.0.0.1.nip.io/v1",
        "https://169.254.169.254.sslip.io/v1",
      ];
      for (const badUrl of privateIpBlockedCases) {
        const r = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/zeus/slots/probe",
          headers: authHeaders(),
          body: JSON.stringify({ slotId: "sovereign", baseUrl: badUrl, apiKey: "sk-dummy-1234567890" }),
        });
        assert.equal(r.status, 400, `${badUrl} expected 400, got ${r.status} ${r.text}`);
        assert.equal(r.json?.code, "PRIVATE_IP_FORBIDDEN", `${badUrl} expected PRIVATE_IP_FORBIDDEN, got ${r.json?.code}`);
      }

      const invalidUrlCases = [
        "http://example.com/v1",
        "file:///etc/passwd",
        "https://user:pass@api.deepseek.com/v1",
        "https://api.deepseek.com/v1?x=1",
        "https://api.deepseek.com/v1#frag",
        "http://localhost./v1",
        "https://localhost./v1",
      ];
      for (const badUrl of invalidUrlCases) {
        const r = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/zeus/slots/probe",
          headers: authHeaders(),
          body: JSON.stringify({ slotId: "sovereign", baseUrl: badUrl, apiKey: "sk-dummy-1234567890" }),
        });
        assert.equal(r.status, 400, `${badUrl} expected 400, got ${r.status} ${r.text}`);
        assert.equal(r.json?.code, "INVALID_BASE_URL", `${badUrl} expected INVALID_BASE_URL, got ${r.json?.code}`);
      }

      // outpost/update MUST also apply validateProviderBaseUrl
      for (const [badOutpost, expCode] of [
        ["https://[::ffff:169.254.169.254]", "PRIVATE_IP_FORBIDDEN"],
        ["https://[64:ff9b::a00:1]", "PRIVATE_IP_FORBIDDEN"],
        ["https://10.0.0.1.nip.io", "PRIVATE_IP_FORBIDDEN"],
        ["https://user:pw@example.com", "INVALID_BASE_URL"],
        ["https://localhost./", "INVALID_BASE_URL"],
      ]) {
        const ro = await rawReq({
          port: busPort,
          method: "POST",
          reqPath: "/api/zeus/outpost/update",
          headers: authHeaders(),
          body: JSON.stringify({ endpointUrl: badOutpost }),
        });
        assert.equal(ro.status, 400, `outpost ${badOutpost} expected 400, got ${ro.status}`);
        assert.equal(ro.json?.code, expCode, `outpost ${badOutpost} expected ${expCode}, got ${ro.json?.code}`);
      }

      // Valid normalized outpost URL succeeds against local legitSrv
      const okOutpost = await rawReq({
        port: busPort,
        method: "POST",
        reqPath: "/api/zeus/outpost/update",
        headers: authHeaders(),
        body: JSON.stringify({ endpointUrl: `HTTP://127.0.0.1:${mockLlmPort}/health///` }),
      });
      assert.equal(okOutpost.status, 200);
      assert.equal(okOutpost.json?.snapshot?.outpost?.endpointUrl, `http://127.0.0.1:${mockLlmPort}/health`);

      // Direct unit check for public IPv4 / IPv6 & canonical URL output (verifies ::ffff:0:0/96 was NOT mistakenly added)
      const normCheck = await new Promise((resolve) => {
        const p = spawn(
          process.execPath,
          [
            "--no-warnings",
            "--input-type=module",
            "-e",
            `import { validateProviderBaseUrl } from "${path.join(PROJECT_ROOT, "src/zeus/llm-router.mjs")}";
console.log(JSON.stringify({
  deepseek: validateProviderBaseUrl("HTTPS://API.DeepSeek.com:443/v1///"),
  pubV4: validateProviderBaseUrl("https://8.8.8.8/v1/"),
  pubV6: validateProviderBaseUrl("https://[2606:4700::1111]/v1/"),
  decLoop: validateProviderBaseUrl("http://2130706433:8080/v1/"),
}));`,
          ],
          { env: { ...process.env, ZEUS_DATA_DIR: path.join(tmpRoot, "zeus-norm-sub") }, stdio: ["ignore", "pipe", "pipe"] }
        );
        let out = "";
        p.stdout.on("data", (d) => { out += d.toString(); });
        p.on("close", () => resolve(JSON.parse(out.trim().split("\n").pop())));
      });
      assert.equal(normCheck.deepseek, "https://api.deepseek.com/v1");
      assert.equal(normCheck.pubV4, "https://8.8.8.8/v1");
      assert.equal(normCheck.pubV6, "https://[2606:4700::1111]/v1");
      assert.equal(normCheck.decLoop, "http://127.0.0.1:8080/v1");
    });

    console.log("\n=== P0-7 & P0-8: Feishu Sender Strict Whitelist & Profile Fail-Closed (100% Mock) ===");

    // Run isolated sub-test importing feishu-bridge with temp ZEUS_DATA_DIR & mock lark-cli binary
    const mockLarkDir = path.join(tmpRoot, "mock-lark");
    fs.mkdirSync(mockLarkDir, { recursive: true });
    const spawnLogPath = path.join(mockLarkDir, "spawn.log");
    const mockLarkBin = path.join(mockLarkDir, "mock-lark-cli");
    fs.writeFileSync(
      mockLarkBin,
      `#!/bin/sh
echo "ARGS:$*|LARK_ENV:$(env | grep -E '^(LARK|FEISHU)' | tr '\\n' ',')" >> "${spawnLogPath}"
echo '{"ok":true,"mock":true}'
`,
      { mode: 0o755 }
    );
    const brokenCfgPath = path.join(mockLarkDir, "broken-config.json");
    fs.writeFileSync(brokenCfgPath, JSON.stringify({ apps: [{ name: "other-bot", appId: "cli_unauthorized_999" }] }));

    const validCfgPath = path.join(mockLarkDir, "valid-config.json");
    fs.writeFileSync(validCfgPath, JSON.stringify({
      apps: [
        { name: "olympus-personal", appId: "cli_mock_demo_app", users: [{ userOpenId: "ou_mock_demo_owner" }] },
        { name: "other-bot", appId: "cli_unauthorized_999" },
      ],
    }));

    const runSubNode = (script, extraEnv = {}) => new Promise((resolve) => {
      const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", script], {
        env: {
          ...process.env,
          ZEUS_DATA_DIR: path.join(tmpRoot, "zeus-feishu-sub"),
          ZEUS_LARK_BIN: mockLarkBin,
          OLYMPUS_API_TOKEN_PATH: path.join(tmpRoot, "never-created-on-import", "api.token"),
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => { out += d.toString(); });
      p.stderr.on("data", (d) => { err += d.toString(); });
      p.on("close", (code) => resolve({ code, out: out.trim(), err: err.trim() }));
    });

    await runCase("P0-8.1 Profile probe failure returns ok:false and spawns ZERO lark-cli processes (no fallback to [])", async () => {
      if (fs.existsSync(spawnLogPath)) fs.unlinkSync(spawnLogPath);
      const r = await runSubNode(
        `
        import { sendFeishuTextMessage } from "${path.join(PROJECT_ROOT, "src/zeus/feishu-bridge.mjs")}";
        const res = await sendFeishuTextMessage("test blocked");
        console.log(JSON.stringify(res));
        `,
        { ZEUS_LARK_CONFIG_PATH: brokenCfgPath }
      );
      assert.equal(r.code, 0, `subnode error: ${r.err}`);
      const parsed = JSON.parse(r.out.split("\n").pop());
      assert.equal(parsed.ok, false, `expected ok:false when personal app missing, got ${r.out}`);
      assert.equal(fs.existsSync(spawnLogPath), false, `lark-cli MUST NOT spawn when profile probe fails! log=${fs.existsSync(spawnLogPath) ? fs.readFileSync(spawnLogPath, "utf8") : ""}`);
    });

    await runCase("P0-8.2 Whitelist allows authorized profile olympus-personal, blocks wrong profile/--chat-id/--user-id/--config= and strips LARK* env", async () => {
      if (fs.existsSync(spawnLogPath)) fs.unlinkSync(spawnLogPath);
      const r = await runSubNode(
        `
        import { sendFeishuTextMessage, assertPersonalOnlyArgs } from "${path.join(PROJECT_ROOT, "src/zeus/feishu-bridge.mjs")}";
        // 1. Legit send to authorized owner must succeed
        const res = await sendFeishuTextMessage("本人私聊隔离锁校验正常");
        // 2. Bad arg forms (wrong profile, group --chat-id, unauthorized --user-id, flag overrides) must throw
        const badCases = [
          ["im", "+messages-send"],
          ["--profile=olympus-personal", "im", "+messages-send"],
          ["--profile", "other-bot", "im", "+messages-send"],
          ["--profile", "cli_unauthorized_999", "im", "+messages-send"],
          ["--profile", "olympus-personal", "--config=/tmp/evil", "im", "+messages-send"],
          ["--profile", "olympus-personal", "--app-id=cli_unauthorized_999", "im", "+messages-send"],
          ["--profile", "olympus-personal", "im", "+messages-send", "--chat-id", "oc_group_forbidden"],
          ["--profile", "olympus-personal", "im", "+messages-send", "--user-id", "ou_other_attacker"],
        ];
        let blocked = 0;
        for (const bc of badCases) {
          try { assertPersonalOnlyArgs(bc); } catch { blocked += 1; }
        }
        console.log(JSON.stringify({ sendOk: res.ok, sendErr: res.error || "", blocked, totalBad: badCases.length }));
        `,
        {
          ZEUS_LARK_CONFIG_PATH: validCfgPath,
          LARK_PROFILE: "other-bot",
          LARK_APP_ID: "cli_unauthorized_999",
        }
      );
      assert.equal(r.code, 0, `subnode error: ${r.err}`);
      const parsed = JSON.parse(r.out.split("\n").pop());
      assert.equal(parsed.sendOk, true, `legit owner send failed: ${parsed.sendErr}`);
      assert.equal(parsed.blocked, parsed.totalBad, `only blocked ${parsed.blocked}/${parsed.totalBad} bad arg cases`);
      const logContent = fs.readFileSync(spawnLogPath, "utf8");
      assert.ok(logContent.includes("ARGS:--profile olympus-personal "), `must explicitly pass --profile olympus-personal: ${logContent}`);
      assert.ok(!logContent.includes("LARK_PROFILE=other-bot"), `LARK* env vars MUST be stripped: ${logContent}`);
    });

    await runCase("P0-7 Inbound Feishu real flat lark-cli schema + nested v2 compat + non-string content + error retry", async () => {
      const r = await runSubNode(
        `
        import { __handleInboundNdjsonForTest } from "${path.join(PROJECT_ROOT, "src/zeus/feishu-bridge.mjs")}";
        const received = [];
        const nowMs = Date.now();
        const owner = "ou_mock_demo_owner";

        // A. Real lark-cli event schema im.message.receive_v1 (FLAT JSON, no sender_type)
        const flatCases = [
          // 1. Empty sender_id -> DROP
          { type: "im.message.receive_v1", event_id: "ev1", message_id: "om_f1", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs), message_type: "text", sender_id: "", content: "准" },
          // 2. Missing sender_id -> DROP
          { type: "im.message.receive_v1", event_id: "ev2", message_id: "om_f2", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs), message_type: "text", content: "准" },
          // 3. Wrong sender_id -> DROP
          { type: "im.message.receive_v1", event_id: "ev3", message_id: "om_f3", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs), message_type: "text", sender_id: "ou_other_attacker", content: "准" },
          // 4. Non-p2p group -> DROP
          { type: "im.message.receive_v1", event_id: "ev4", message_id: "om_f4", chat_id: "oc_g", chat_type: "group", create_time: String(nowMs), message_type: "text", sender_id: owner, content: "准" },
          // 5. Expired create_time (>5m) -> DROP
          { type: "im.message.receive_v1", event_id: "ev5", message_id: "om_f5", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs - 10 * 60_000), message_type: "text", sender_id: owner, content: "准" },
          // 6. Missing create_time -> DROP
          { type: "im.message.receive_v1", event_id: "ev6", message_id: "om_f6", chat_id: "oc_1", chat_type: "p2p", message_type: "text", sender_id: owner, content: "准" },
          // 7. Explicit non-user sender_type -> DROP
          { type: "im.message.receive_v1", event_id: "ev7", message_id: "om_f7", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs), message_type: "text", sender_id: owner, sender_type: "app", content: "准" },
          // 8. Valid owner flat p2p "准" -> ACCEPT
          { type: "im.message.receive_v1", event_id: "ev8", message_id: "om_f8", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs - 3000), message_type: "text", sender_id: owner, content: "准" },
          // 9. Valid owner flat numeric-string content "123" (must NOT be swallowed by JSON.parse) -> ACCEPT
          { type: "im.message.receive_v1", event_id: "ev9", message_id: "om_f9", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs - 2000), message_type: "text", sender_id: owner, content: "123" },
          // 10. Valid owner flat numeric content 456 -> ACCEPT as "456"
          { type: "im.message.receive_v1", event_id: "ev10", message_id: "om_f10", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs - 1000), message_type: "text", sender_id: owner, content: 456 },
          // 11. Valid owner flat boolean content true -> ACCEPT as "true"
          { type: "im.message.receive_v1", event_id: "ev11", message_id: "om_f11", chat_id: "oc_1", chat_type: "p2p", create_time: String(nowMs - 500), message_type: "text", sender_id: owner, content: true },
        ];
        for (const ev of flatCases) {
          await __handleInboundNdjsonForTest(JSON.stringify(ev), async (msg) => { received.push({ id: msg.externalId, text: msg.text }); });
        }

        // B. Nested v2 fallback compatibility (accept user, drop non-user)
        const nestedDrop = { header: { event_id: "ne1" }, event: { sender: { sender_type: "unknown", sender_id: { open_id: owner } }, message: { message_id: "om_n1", chat_type: "p2p", create_time: String(nowMs), message_type: "text", content: '{"text":"准"}' } } };
        const nestedOk = { header: { event_id: "ne2" }, event: { sender: { sender_type: "user", sender_id: { open_id: owner } }, message: { message_id: "om_n2", chat_type: "p2p", create_time: String(nowMs - 1000), message_type: "text", content: '{"text":"体检"}' } } };
        await __handleInboundNdjsonForTest(JSON.stringify(nestedDrop), async (msg) => { received.push({ id: msg.externalId, text: msg.text }); });
        await __handleInboundNdjsonForTest(JSON.stringify(nestedOk), async (msg) => { received.push({ id: msg.externalId, text: msg.text }); });

        // C. Handler error MUST NOT permanently burn message_id; subsequent retry succeeds, 3rd delivery deduplicates
        const retryEv = JSON.stringify({
          type: "im.message.receive_v1",
          event_id: "ev_retry",
          message_id: "om_retry_1",
          chat_id: "oc_1",
          chat_type: "p2p",
          create_time: String(nowMs),
          message_type: "text",
          sender_id: owner,
          content: "驳",
        });
        let attempts = 0;
        let retryThrew = false;
        try {
          await __handleInboundNdjsonForTest(retryEv, async () => { attempts += 1; throw new Error("transient_boom"); });
        } catch {
          retryThrew = true;
        }
        await __handleInboundNdjsonForTest(retryEv, async (msg) => { attempts += 1; received.push({ id: msg.externalId, text: msg.text }); });
        await __handleInboundNdjsonForTest(retryEv, async (msg) => { attempts += 1; received.push({ id: msg.externalId, text: msg.text }); });

        console.log(JSON.stringify({ received, attempts, retryThrew }));
        `,
        { ZEUS_LARK_CONFIG_PATH: validCfgPath }
      );
      assert.equal(r.code, 0, `subnode error: ${r.err}`);
      const parsed = JSON.parse(r.out.split("\n").pop());
      assert.equal(parsed.retryThrew, true, "first handler throw should propagate");
      assert.equal(parsed.attempts, 2, `expected exactly 2 attempts (1 fail + 1 retry + 3rd deduped), got ${parsed.attempts}`);
      assert.deepEqual(parsed.received, [
        { id: "om_f8", text: "准" },
        { id: "om_f9", text: "123" },
        { id: "om_f10", text: "456" },
        { id: "om_f11", text: "true" },
        { id: "om_n2", text: "体检" },
        { id: "om_retry_1", text: "驳" },
      ]);
    });

    await runCase("Lazy token check: importing guard.mjs does NOT write api.token on import", async () => {
      const lazyPath = path.join(tmpRoot, "lazy-token-dir", "api.token");
      const r = await runSubNode(
        `
        import "${path.join(PROJECT_ROOT, "src/zeus/guard.mjs")}";
        console.log("IMPORTED");
        `,
        { OLYMPUS_API_TOKEN_PATH: lazyPath }
      );
      assert.equal(r.code, 0, `import guard.mjs failed: ${r.err}`);
      assert.equal(fs.existsSync(lazyPath), false, "guard.mjs MUST NOT create api.token on module import!");
    });
  } finally {
    busProc.kill("SIGTERM");
    attackerSrv.close();
    legitSrv.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\n=== BATCH A SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    if (busStderr.trim()) console.log("Bus stderr sample:", busStderr.slice(0, 400));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
