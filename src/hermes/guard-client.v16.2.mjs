// OLYMPUS · II HERMES v16.2 — Privileged C-Broker Client Bridge (Zero Direct Controller HTTP)
// All controller reads, latency probes, selector switches, commits, rollbacks, and detached daemon lifecycle
// execute exclusively through the root:wheel 04755 C binary `/Library/Application Support/Olympus/hermes/bin/hermes-tun-guard`.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const PROD_GUARD_ROOT = '/Library/Application Support/Olympus/hermes';
export const PROD_GUARD_BIN = path.join(PROD_GUARD_ROOT, 'bin/hermes-tun-guard');
export const PROD_ACTIVE_YAML = path.join(PROD_GUARD_ROOT, 'runtime/active.yaml');

function isProdGuardTarget(targetBin) {
  const raw = String(targetBin || '').trim();
  if (!raw) return false;
  const prodBin = path.resolve(PROD_GUARD_BIN);
  const prodRoot = path.resolve(PROD_GUARD_ROOT);
  const candidates = [path.resolve(raw)];
  try { candidates.push(fs.realpathSync(raw)); } catch {}
  return candidates.some((p) => p === prodBin || p.startsWith(`${prodRoot}${path.sep}`));
}

function assertNotIsolatedProdGuard(targetBin, opLabel) {
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST !== '1') return;
  if (isProdGuardTarget(targetBin)) {
    const err = new Error(`ISOLATED_TEST_BLOCKED: refused to execute ${opLabel} against production hermes-tun-guard`);
    err.code = 'ISOLATED_TEST_BLOCKED';
    err.statusCode = 503;
    throw err;
  }
}

export function createGuardClient({
  guardBin = PROD_GUARD_BIN,
  extraArgs = [],
  mixedPort = 17897,
  requireSetuidRoot = true,
  tempDir = os.tmpdir()
} = {}) {
  function isGuardReady() {
    if (process.env.OLYMPUS_BUS_ISOLATED_TEST === '1' && isProdGuardTarget(guardBin)) {
      return false;
    }
    try {
      if (!fs.existsSync(guardBin)) return false;
      const st = fs.statSync(guardBin);
      if (!requireSetuidRoot) return (st.mode & 0o111) !== 0;
      return st.uid === 0 && (st.mode & 0o4000) !== 0;
    } catch {
      return false;
    }
  }

  async function execGuard(args, timeoutMs = 8000) {
    assertNotIsolatedProdGuard(guardBin, `execGuard(${Array.isArray(args) ? args.slice(0, 2).join(' ') : ''})`);
    try {
      const { stdout, stderr } = await execFileAsync(guardBin, [...args, ...extraArgs], {
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8'
      });
      let json = null;
      const trimmed = (stdout || '').trim();
      if (trimmed) {
        try { json = JSON.parse(trimmed); } catch {}
      }
      return { ok: true, code: 0, stdout: trimmed, stderr: (stderr || '').trim(), json };
    } catch (err) {
      return {
        ok: false,
        code: typeof err.code === 'number' ? err.code : -1,
        stdout: String(err.stdout || '').trim(),
        stderr: String(err.stderr || err.message || '').trim(),
        json: null
      };
    }
  }

  async function readStatus() {
    const r = await execGuard(['ctl', 'read-status'], 4000);
    if (!r.ok || !r.json) return { ok: false, code: r.code, stderr: r.stderr, kernelAlive: false, kernelPid: 0 };
    return { ...r.json, ok: true };
  }

  async function readRules() {
    const r = await execGuard(['ctl', 'read-rules'], 4000);
    return { ok: r.ok && Boolean(r.json), rules: r.json?.rules || [], stderr: r.stderr };
  }

  async function readProxies() {
    const r = await execGuard(['ctl', 'read-proxies'], 4000);
    return { ok: r.ok && Boolean(r.json), proxies: r.json?.proxies || {}, stderr: r.stderr };
  }

  async function readConnections() {
    const r = await execGuard(['ctl', 'read-connections'], 3500);
    if (!r.ok || !r.json) return { ok: false, connections: [], uploadTotal: 0, downloadTotal: 0, stderr: r.stderr };
    return {
      ok: true,
      connections: Array.isArray(r.json.connections) ? r.json.connections : [],
      uploadTotal: Number(r.json.uploadTotal || 0),
      downloadTotal: Number(r.json.downloadTotal || 0)
    };
  }

  async function closeConnections() {
    return execGuard(['ctl', 'close-connections'], 3500);
  }

  async function probeDelay(groupName) {
    const r = await execGuard(['ctl', 'probe-delay', groupName], 5500);
    const delay = typeof r.json?.delay === 'number' ? r.json.delay : null;
    return { ok: r.ok && delay !== null, delay, stderr: r.stderr };
  }

  async function selectGroup(chGroup, exitTarget) {
    return execGuard(['ctl', 'select-group', chGroup, exitTarget], 3500);
  }

  async function startDaemonDetached() {
    const r = await execGuard(['run', '--detached'], 8000);
    if (!r.ok && r.code !== 75) {
      return { ok: false, code: r.code, stderr: r.stderr };
    }
    // Poll read-status up to 5 seconds until Mihomo controller listener is verified alive by libproc
    for (let i = 0; i < 25; i++) {
      const st = await readStatus();
      if (st.ok && st.kernelAlive) {
        return { ok: true, kernelPid: st.kernelPid, status: st };
      }
      await new Promise((res) => setTimeout(res, 200));
    }
    return { ok: false, code: 75, stderr: 'Mihomo kernel did not become ready within 5000ms' };
  }

  async function stopDaemon() {
    return execGuard(['ctl', 'stop-daemon'], 6000);
  }

  async function recover() {
    return execGuard(['recover'], 8000);
  }

  async function rollback(txId) {
    return execGuard(['rollback', '--tx-id', txId], 8000);
  }

  async function enforceNicShield(serviceId, serviceName) {
    return execGuard(['ctl', 'enforce-nic-shield', serviceId, serviceName], 8000);
  }

  async function emergencyRestore(serviceId, serviceName) {
    return execGuard(['ctl', 'emergency-restore', serviceId, serviceName], 8000);
  }

  async function preflight(canonicalPublicJson, expectSha256) {
    assertNotIsolatedProdGuard(guardBin, 'preflight');
    const tmpFile = path.join(tempDir, `hermes-cand-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
    fs.writeFileSync(tmpFile, canonicalPublicJson, { mode: 0o600 });
    const fd = fs.openSync(tmpFile, 'r');
    try {
      return await new Promise((resolve) => {
        const cp = spawn(guardBin, [
          'preflight', '--candidate-fd', '3',
          ...(expectSha256 ? ['--expect-sha256', expectSha256] : []),
          ...extraArgs
        ], { stdio: ['ignore', 'pipe', 'pipe', fd] });
        let out = '', err = '';
        cp.stdout.on('data', (c) => { out += c.toString(); });
        cp.stderr.on('data', (c) => { err += c.toString(); });
        cp.on('exit', (code) => {
          let json = null;
          try { json = out.trim() ? JSON.parse(out.trim()) : null; } catch {}
          resolve({ ok: code === 0, code, stdout: out.trim(), stderr: err.trim(), json });
        });
        cp.on('error', (e) => resolve({ ok: false, code: -1, stdout: '', stderr: e.message, json: null }));
      });
    } finally {
      fs.closeSync(fd);
      fs.rmSync(tmpFile, { force: true });
    }
  }

  // Default sentinel probe for online rules-only commits: verifies mixed-port TCP listener is accepting & controller connections readable
  async function defaultMixedPortSentinelProbe() {
    const portOpen = await new Promise((res) => {
      const s = net.createConnection({ host: '127.0.0.1', port: mixedPort }, () => { s.destroy(); res(true); });
      s.setTimeout(1500, () => { s.destroy(); res(false); });
      s.on('error', () => res(false));
    });
    if (!portOpen) return false;
    const c = await readConnections();
    return c.ok;
  }

  async function commit({
    canonicalPublicJson,
    baseDigest,
    expectSha256,
    synthEpoch = 1602,
    mode = 'rules-only',
    sentinelProbe = null
  }) {
    assertNotIsolatedProdGuard(guardBin, `commit(${mode})`);
    const tmpFile = path.join(tempDir, `hermes-commit-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
    fs.writeFileSync(tmpFile, canonicalPublicJson, { mode: 0o600 });
    const fd = fs.openSync(tmpFile, 'r');
    const isRulesOnly = mode === 'rules-only';
    const probeFn = sentinelProbe || defaultMixedPortSentinelProbe;

    try {
      return await new Promise((resolve) => {
        const args = [
          'commit',
          '--mode', mode,
          '--candidate-fd', '3',
          ...(isRulesOnly ? ['--sentinel-ack-fd', '4'] : []),
          '--base-digest', baseDigest,
          '--expect-sha256', expectSha256,
          '--synth-epoch', String(synthEpoch),
          ...extraArgs
        ];
        const stdio = isRulesOnly ? ['ignore', 'pipe', 'pipe', fd, 'pipe'] : ['ignore', 'pipe', 'pipe', fd];
        const cp = spawn(guardBin, args, { stdio });
        let out = '', err = '', sentinelHandled = false;
        cp.stderr.on('data', (c) => { err += c.toString(); });
        cp.stdout.on('data', async (c) => {
          out += c.toString();
          if (isRulesOnly && !sentinelHandled) {
            const m = out.match(/VERIFY_READBACK_OK\s+(tx_[A-Za-z0-9_]+)/);
            if (m && cp.stdio[4]?.writable) {
              sentinelHandled = true;
              const txId = m[1];
              let pass = false;
              try { pass = Boolean(await probeFn(txId)); } catch { pass = false; }
              cp.stdio[4].end(`${pass ? 'SENTINEL_PASS' : 'SENTINEL_FAIL'} ${txId}\n`);
            }
          }
        });
        cp.on('exit', (code) => {
          const lines = out.trim().split('\n').filter(Boolean);
          const lastLine = lines[lines.length - 1] || '';
          let json = null;
          try { json = lastLine.startsWith('{') ? JSON.parse(lastLine) : null; } catch {}
          resolve({
            ok: code === 0,
            code,
            locked: code === 73,
            stdout: out.trim(),
            stderr: err.trim(),
            json
          });
        });
        cp.on('error', (e) => resolve({ ok: false, code: -1, locked: false, stdout: '', stderr: e.message, json: null }));
      });
    } finally {
      fs.closeSync(fd);
      fs.rmSync(tmpFile, { force: true });
    }
  }

  return {
    guardBin,
    mixedPort,
    isGuardReady,
    readStatus,
    readRules,
    readProxies,
    readConnections,
    closeConnections,
    probeDelay,
    selectGroup,
    startDaemonDetached,
    stopDaemon,
    recover,
    rollback,
    enforceNicShield,
    emergencyRestore,
    preflight,
    commit
  };
}
