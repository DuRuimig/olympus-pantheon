// HERMES v16.2 Candidate — Transactional Commit/Rollback Broker, Timeout Fencing, Crash Recovery,
// Scoped Single-Use scanId Guard, SSE Backpressure & Strict Credential Redactor

import fs from 'node:fs';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  SECRET_PLACEHOLDER,
  rebuildAndVerifyConfig,
  computeCanonicalRulesDigestFromLiveApi
} from './schema-sanitizer.mjs';

function sha256Text(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function writeJsonAtomic(filePath, obj, mode = 0o600) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, 'w', mode);
  fs.writeFileSync(fd, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(tmp, filePath);
}

function writeTextAtomic(filePath, text, mode = 0o600) {
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, 'w', mode);
  fs.writeFileSync(fd, text, 'utf8');
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(tmp, filePath);
}

function stripRulesOnlyMutableFields(cfgObj) {
  const clone = structuredClone(cfgObj);
  delete clone.rules;
  if (clone.dns) delete clone.dns['fake-ip-filter'];
  if (clone.sniffer) delete clone.sniffer['skip-domain'];
  delete clone.secret;
  return JSON.stringify(clone);
}

export function computeExpectedProxiesDigest(cfgObj) {
  const summary = {
    groups: (cfgObj['proxy-groups'] || []).map((g) => ({
      name: g.name,
      type: g.type === 'select' ? 'Selector' : 'URLTest',
      all: g.proxies,
      expectedSelected: g.type === 'select' ? g.proxies[0] : null
    })),
    nodes: (cfgObj.proxies || []).filter((p) => p.name.startsWith('🔒')).map((p) => ({
      name: p.name,
      type: p.type.toLowerCase(),
      udp: Boolean(p.udp),
      dialerProxy: p['dialer-proxy'] || null
    }))
  };
  return sha256Text(JSON.stringify(summary));
}

export function verifyLiveProxiesAgainstCandidate(liveProxiesMap, cfgObj) {
  for (const g of (cfgObj['proxy-groups'] || [])) {
    const lp = liveProxiesMap?.[g.name];
    if (!lp) return { ok: false, reason: `missing live group ${g.name}` };
    const expType = g.type === 'select' ? 'Selector' : 'URLTest';
    if (lp.type !== expType) return { ok: false, reason: `group ${g.name} type ${lp.type} != ${expType}` };
    if (JSON.stringify(lp.all) !== JSON.stringify(g.proxies)) {
      return { ok: false, reason: `group ${g.name} members mismatch` };
    }
    if (g.type === 'select' && lp.now !== g.proxies[0]) {
      return { ok: false, reason: `group ${g.name} selected ${lp.now} != ${g.proxies[0]}` };
    }
  }
  for (const p of (cfgObj.proxies || []).filter((x) => x.name.startsWith('🔒'))) {
    const lp = liveProxiesMap?.[p.name];
    if (!lp) return { ok: false, reason: `missing live exit proxy ${p.name}` };
    if (Boolean(lp.udp) !== Boolean(p.udp)) return { ok: false, reason: `proxy ${p.name} udp mismatch` };
    const liveDialer = lp['dialer-proxy'] || lp.dialerProxy || null;
    const expDialer = p['dialer-proxy'] || null;
    if (liveDialer !== expDialer) return { ok: false, reason: `proxy ${p.name} dialer-proxy ${liveDialer} != ${expDialer}` };
  }
  return { ok: true };
}

const PROD_HERMES_GUARD_ROOT = '/Library/Application Support/Olympus/hermes';

function assertNotIsolatedProdBroker(rootDir, ctrlPort, opLabel) {
  if (process.env.OLYMPUS_BUS_ISOLATED_TEST !== '1') return;
  const resolvedRoot = path.resolve(String(rootDir || ''));
  const prodRoot = path.resolve(PROD_HERMES_GUARD_ROOT);
  if (
    resolvedRoot === prodRoot ||
    resolvedRoot.startsWith(`${prodRoot}${path.sep}`) ||
    Number(ctrlPort) === 17891
  ) {
    const err = new Error(`ISOLATED_TEST_BLOCKED: refused broker operation (${opLabel}) targeting production Hermes root or ctrlPort 17891`);
    err.code = 'ISOLATED_TEST_BLOCKED';
    err.statusCode = 503;
    throw err;
  }
}

export class PrivilegedCommitBroker {
  constructor({ rootDir, ctrlPort, mihomoBin = null, geoSourceDir = null }) {
    assertNotIsolatedProdBroker(rootDir, ctrlPort, 'constructor');
    this.rootDir = rootDir;
    this.runtimeDir = path.join(rootDir, 'runtime');
    this.sandboxRoot = path.join(rootDir, 'test-sandbox');
    this.txRoot = path.join(this.runtimeDir, 'tx');
    this.ctrlPort = ctrlPort;
    this.mihomoBin = mihomoBin;
    this.geoSourceDir = geoSourceDir;
    this._inProcChain = Promise.resolve();
  }

  initRootLayout(initialPublicCfgJson, initialMeta = { synthEpoch: 1602 }) {
    assertNotIsolatedProdBroker(this.rootDir, this.ctrlPort, 'initRootLayout');
    fs.mkdirSync(this.runtimeDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.sandboxRoot, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.txRoot, { recursive: true, mode: 0o700 });
    const secretPath = path.join(this.runtimeDir, 'ctrl.secret');
    if (!fs.existsSync(secretPath)) {
      writeTextAtomic(secretPath, crypto.randomBytes(32).toString('hex'), 0o600);
    }
    const secret = this._readVerifiedSecret();
    const verified = rebuildAndVerifyConfig(initialPublicCfgJson, { strictKillSwitch: true });
    const secretInjected = verified.canonicalPublicJson.replace(SECRET_PLACEHOLDER, secret);
    writeTextAtomic(path.join(this.runtimeDir, 'active.yaml'), secretInjected, 0o600);
    writeTextAtomic(path.join(this.runtimeDir, 'active.public.json'), verified.canonicalPublicJson, 0o600);
    writeJsonAtomic(path.join(this.runtimeDir, 'meta.json'), {
      status: 'HEALTHY',
      minSynthEpoch: initialMeta.synthEpoch || 1602,
      activeSanitizedDigest: verified.sanitizedSha256,
      activeRulesDigest: verified.rulesDigest,
      lastTxId: 'tx_bootstrap',
      updatedAt: new Date().toISOString()
    }, 0o600);
    return this.readPublicStatus();
  }

  _readVerifiedSecret() {
    const p = path.join(this.runtimeDir, 'ctrl.secret');
    const fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || (st.mode & 0o077) !== 0) {
        throw new Error('EX_DATAERR: ctrl.secret permissions violated (must be regular file 0600)');
      }
      const raw = fs.readFileSync(fd, 'utf8').trim();
      if (!/^[0-9a-f]{64}$/.test(raw)) throw new Error('EX_DATAERR: ctrl.secret format invalid');
      return raw;
    } finally {
      fs.closeSync(fd);
    }
  }

  // Controlled read-only public status projection (exposes zero secrets from 0700 runtime/)
  readPublicStatus() {
    const m = JSON.parse(fs.readFileSync(path.join(this.runtimeDir, 'meta.json'), 'utf8'));
    return {
      status: m.status,
      minSynthEpoch: m.minSynthEpoch,
      activeSanitizedDigest: m.activeSanitizedDigest,
      activeRulesDigest: m.activeRulesDigest,
      lastTxId: m.lastTxId,
      updatedAt: m.updatedAt
    };
  }

  _ctrlReq(method, urlPath, bodyObj = null, timeoutMs = 1200) {
    assertNotIsolatedProdBroker(this.rootDir, this.ctrlPort, `_ctrlReq(${method} ${urlPath})`);
    const secret = this._readVerifiedSecret();
    return new Promise((resolve) => {
      const payload = bodyObj ? JSON.stringify(bodyObj) : null;
      const req = http.request({
        hostname: '127.0.0.1',
        port: this.ctrlPort,
        path: urlPath,
        method,
        headers: {
          Authorization: `Bearer ${secret}`,
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {})
        },
        timeout: timeoutMs
      }, (res) => {
        let out = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { out += c; });
        res.on('end', () => {
          let json = null;
          try { if (out) json = JSON.parse(out); } catch {}
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json, timedOut: false });
        });
      });
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, status: 0, json: null, timedOut: true });
      });
      req.on('error', (e) => {
        resolve({ ok: false, status: 0, json: null, timedOut: false, error: e.message });
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  async _verifyLiveMatches(expectedPublicObj, expectedRulesDigest) {
    const [rRules, rProxies, rCfg] = await Promise.all([
      this._ctrlReq('GET', '/rules', null, 1000),
      this._ctrlReq('GET', '/proxies', null, 1000),
      this._ctrlReq('GET', '/configs', null, 1000)
    ]);
    if (!rRules.ok || !rProxies.ok || !rCfg.ok) {
      return { ok: false, reason: 'readback_endpoint_unreachable' };
    }
    const liveRulesDigest = computeCanonicalRulesDigestFromLiveApi(rRules.json?.rules || []);
    if (liveRulesDigest !== expectedRulesDigest) {
      return { ok: false, reason: 'rules_digest_mismatch', liveRulesDigest, expectedRulesDigest };
    }
    const pxCheck = verifyLiveProxiesAgainstCandidate(rProxies.json?.proxies || {}, expectedPublicObj);
    if (!pxCheck.ok) return { ok: false, reason: pxCheck.reason };
    if (rCfg.json?.['mixed-port'] !== 17897 || rCfg.json?.['allow-lan'] !== false) {
      return { ok: false, reason: 'general_config_invariant_mismatch' };
    }
    return { ok: true, liveRulesDigest };
  }

  _runIsolatedMihomoTest(secretInjectedYaml) {
    if (!this.mihomoBin || !fs.existsSync(this.mihomoBin)) return { skipped: true };
    const sb = path.join(this.sandboxRoot, `sb-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
    fs.mkdirSync(sb, { recursive: true, mode: 0o700 });
    try {
      if (this.geoSourceDir && fs.existsSync(this.geoSourceDir)) {
        for (const gf of fs.readdirSync(this.geoSourceDir)) {
          if (gf.endsWith('.dat') || gf.endsWith('.mmdb') || gf.endsWith('.metadb')) {
            fs.symlinkSync(path.join(this.geoSourceDir, gf), path.join(sb, gf));
          }
        }
      }
      const cfgFile = path.join(sb, 'config.yaml');
      writeTextAtomic(cfgFile, secretInjectedYaml, 0o600);
      execFileSync(this.mihomoBin, ['-t', '-d', sb, '-f', cfgFile], {
        encoding: 'utf8',
        timeout: 6000,
        env: { HOME: '/var/empty', PATH: '/usr/sbin:/sbin:/usr/bin:/bin' }
      });
      return { ok: true };
    } finally {
      fs.rmSync(sb, { recursive: true, force: true });
    }
  }

  // Serialized via both in-process Promise queue AND cross-process atomic lock directory/file
  async _withCrossProcessLock(fn) {
    const run = async () => {
      const lockDir = path.join(this.runtimeDir, 'commit.lockdir');
      const deadline = Date.now() + 8000;
      let acquired = false;
      while (Date.now() < deadline) {
        try {
          fs.mkdirSync(lockDir, { mode: 0o700 });
          acquired = true;
          break;
        } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      if (!acquired) {
        const err = new Error('EX_TEMPFAIL: commit lock contention timeout');
        err.code = 75;
        throw err;
      }
      try {
        return await fn();
      } finally {
        fs.rmSync(lockDir, { recursive: true, force: true });
      }
    };
    const p = this._inProcChain.then(run, run);
    this._inProcChain = p.catch(() => {});
    return p;
  }

  async commit({
    candidateRawJson,
    synthEpoch,
    baseDigest,
    expectSha256,
    mode = 'rules-only',
    trustedExits = null,
    putTimeoutMs = 1000,
    sentinelHook = null,
    simulateCrashAtStage = null
  }) {
    assertNotIsolatedProdBroker(this.rootDir, this.ctrlPort, `commit(${mode})`);
    return this._withCrossProcessLock(async () => {
      const metaPath = path.join(this.runtimeDir, 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

      if (meta.status === 'INDETERMINATE_LOCKED' || meta.status === 'ROLLBACK_FAILED') {
        const err = new Error(`BLOCKED: broker in ${meta.status}, requires maintenance recovery`);
        err.code = 73;
        throw err;
      }
      if (typeof synthEpoch !== 'number' || synthEpoch < meta.minSynthEpoch) {
        const err = new Error(`STALE_SYNTHESIZER: epoch ${synthEpoch} < minSynthEpoch ${meta.minSynthEpoch}`);
        err.code = 72;
        throw err;
      }
      if (baseDigest !== meta.activeSanitizedDigest) {
        const err = new Error(`CAS_MISMATCH: baseDigest ${baseDigest} != active ${meta.activeSanitizedDigest}`);
        err.code = 75;
        throw err;
      }

      const verified = rebuildAndVerifyConfig(candidateRawJson, { trustedExits, strictKillSwitch: true });
      if (verified.sanitizedSha256 !== expectSha256) {
        const err = new Error(`DIGEST_MISMATCH: sanitized ${verified.sanitizedSha256} != expected ${expectSha256}`);
        err.code = 65;
        throw err;
      }

      const prePublicJson = fs.readFileSync(path.join(this.runtimeDir, 'active.public.json'), 'utf8');
      const prePublicObj = JSON.parse(prePublicJson);
      const preRulesDigest = meta.activeRulesDigest;

      if (mode === 'rules-only') {
        if (stripRulesOnlyMutableFields(prePublicObj) !== stripRulesOnlyMutableFields(verified.rebuilt)) {
          const err = new Error('EX_DATAERR: rules-only mode forbids mutating proxies, groups, tun, listeners, or core dns');
          err.code = 65;
          throw err;
        }
      }

      const secret = this._readVerifiedSecret();
      const postSecretYaml = verified.canonicalPublicJson.replace(SECRET_PLACEHOLDER, secret);
      const preSecretYaml = fs.readFileSync(path.join(this.runtimeDir, 'active.yaml'), 'utf8');

      // Isolated -t check BEFORE creating active transaction
      this._runIsolatedMihomoTest(postSecretYaml);

      const txId = `tx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const txDir = path.join(this.txRoot, txId);
      fs.mkdirSync(txDir, { mode: 0o700 });
      const preYamlPath = path.join(txDir, 'pre.yaml');
      const postYamlPath = path.join(txDir, 'post.yaml');
      const journalPath = path.join(txDir, 'journal.json');
      const currentTxPtr = path.join(this.runtimeDir, 'current_tx.json');

      writeTextAtomic(preYamlPath, preSecretYaml, 0o600);
      writeTextAtomic(path.join(txDir, 'pre.public.json'), prePublicJson, 0o600);
      writeTextAtomic(postYamlPath, postSecretYaml, 0o600);
      writeTextAtomic(path.join(txDir, 'post.public.json'), verified.canonicalPublicJson, 0o600);

      const updateJournal = (state, extra = {}) => {
        const rec = {
          txId, state, preDigest: meta.activeSanitizedDigest, preRulesDigest,
          postDigest: verified.sanitizedSha256, postRulesDigest: verified.rulesDigest,
          updatedAt: new Date().toISOString(), ...extra
        };
        writeJsonAtomic(journalPath, rec, 0o600);
        writeJsonAtomic(currentTxPtr, { txId, state }, 0o600);
        return rec;
      };

      updateJournal('PREPARED');

      // Start bracketed sentinels BEFORE issuing PUT, spanning PUT + readback + new-conn checks!
      const sentinelSession = sentinelHook ? await sentinelHook.start(txId) : null;

      const fenceRollbackToPre = async (triggerReason) => {
        updateJournal('ROLLING_BACK', { triggerReason });
        const rbPut = await this._ctrlReq('PUT', '/configs?force=false', { path: preYamlPath }, 2000);
        const rbCheck = await this._verifyLiveMatches(prePublicObj, preRulesDigest);
        if (rbPut.ok && rbPut.status === 204 && rbCheck.ok) {
          updateJournal('ROLLED_BACK', { triggerReason });
          fs.rmSync(currentTxPtr, { force: true });
          return { ok: false, txId, state: 'ROLLED_BACK', triggerReason, preRestoredVerified: true };
        }
        const failState = rbPut.timedOut ? 'INDETERMINATE_LOCKED' : 'ROLLBACK_FAILED';
        updateJournal(failState, { triggerReason, rbError: rbCheck.reason || 'put_failed' });
        writeJsonAtomic(metaPath, { ...meta, status: failState, lastTxId: txId, updatedAt: new Date().toISOString() }, 0o600);
        return { ok: false, txId, state: failState, triggerReason, preRestoredVerified: false };
      };

      try {
        updateJournal('APPLYING');
        const putRes = await this._ctrlReq('PUT', '/configs?force=false', { path: postYamlPath }, putTimeoutMs);

        if (simulateCrashAtStage === 'AFTER_PUT_BEFORE_PROMOTE') {
          const crashErr = new Error('SIMULATED_SIGKILL_AFTER_PUT_BEFORE_PROMOTE');
          crashErr.simulatedCrash = true;
          throw crashErr;
        }

        if (putRes.timedOut) {
          // CRITICAL REV.3 FIX: Reading back pre immediately cannot prove an in-flight timed-out PUT won't finish 100ms later!
          // First check if post ALREADY finished; if not, issue an explicit FENCING PUT pre.yaml (which serializes after any in-flight PUT inside Mihomo's internal mutex) to deterministically fence the kernel state!
          updateJournal('TIMEOUT_TRIAGE');
          const triageCheck = await this._verifyLiveMatches(verified.rebuilt, verified.rulesDigest);
          if (!triageCheck.ok) {
            if (sentinelSession) await sentinelSession.stop();
            return await fenceRollbackToPre('put_timeout_fenced_to_pre');
          }
          // Otherwise post actually completed inside kernel -> fall through to full VERIFYING!
        } else if (!putRes.ok || putRes.status !== 204) {
          if (sentinelSession) await sentinelSession.stop();
          const checkStillPre = await this._verifyLiveMatches(prePublicObj, preRulesDigest);
          if (checkStillPre.ok) {
            updateJournal('REJECTED_UNCHANGED', { httpStatus: putRes.status });
            fs.rmSync(currentTxPtr, { force: true });
            return { ok: false, txId, state: 'REJECTED_UNCHANGED', httpStatus: putRes.status };
          }
          return await fenceRollbackToPre(`http_${putRes.status}_state_mutated`);
        }

        updateJournal('VERIFYING');
        const liveCheck = await this._verifyLiveMatches(verified.rebuilt, verified.rulesDigest);
        const sentinelReport = sentinelSession ? await sentinelSession.finishAndEvaluate() : { ok: true };

        if (!liveCheck.ok || !sentinelReport.ok) {
          return await fenceRollbackToPre(!liveCheck.ok ? `readback_${liveCheck.reason}` : `sentinel_${sentinelReport.reason}`);
        }

        // Write-Ahead Commit Boundary: mark PROMOTING_BOOT_CONFIG -> atomic rename active.yaml -> APPLIED
        updateJournal('PROMOTING_BOOT_CONFIG');
        if (simulateCrashAtStage === 'DURING_PROMOTING_AFTER_ACTIVE_SWAP') {
          writeTextAtomic(path.join(this.runtimeDir, 'active.yaml'), postSecretYaml, 0o600);
          writeTextAtomic(path.join(this.runtimeDir, 'active.public.json'), verified.canonicalPublicJson, 0o600);
          const crashErr = new Error('SIMULATED_SIGKILL_DURING_PROMOTING');
          crashErr.simulatedCrash = true;
          throw crashErr;
        }

        writeTextAtomic(path.join(this.runtimeDir, 'active.yaml'), postSecretYaml, 0o600);
        writeTextAtomic(path.join(this.runtimeDir, 'active.public.json'), verified.canonicalPublicJson, 0o600);
        writeJsonAtomic(metaPath, {
          status: 'HEALTHY',
          minSynthEpoch: Math.max(meta.minSynthEpoch, synthEpoch),
          activeSanitizedDigest: verified.sanitizedSha256,
          activeRulesDigest: verified.rulesDigest,
          lastTxId: txId,
          updatedAt: new Date().toISOString()
        }, 0o600);
        updateJournal('APPLIED');
        fs.rmSync(currentTxPtr, { force: true });

        return {
          ok: true,
          txId,
          state: 'APPLIED',
          activeSanitizedDigest: verified.sanitizedSha256,
          activeRulesDigest: verified.rulesDigest,
          sentinelReport
        };
      } catch (err) {
        if (sentinelSession) await sentinelSession.stop().catch(() => {});
        throw err;
      }
    });
  }

  // Reconcile orphaned mid-flight transaction left by a crashed publisher
  async recoverOrphanedTransaction() {
    assertNotIsolatedProdBroker(this.rootDir, this.ctrlPort, 'recoverOrphanedTransaction');
    return this._withCrossProcessLock(async () => {
      const currentTxPtr = path.join(this.runtimeDir, 'current_tx.json');
      if (!fs.existsSync(currentTxPtr)) return { recovered: false, reason: 'no_orphan_tx' };

      const ptr = JSON.parse(fs.readFileSync(currentTxPtr, 'utf8'));
      const txDir = path.join(this.txRoot, ptr.txId);
      const journalPath = path.join(txDir, 'journal.json');
      const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
      const metaPath = path.join(this.runtimeDir, 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

      const activePublic = fs.readFileSync(path.join(this.runtimeDir, 'active.public.json'), 'utf8');
      const activeDigestOnDisk = sha256Text(activePublic);

      if (journal.state === 'PROMOTING_BOOT_CONFIG' && activeDigestOnDisk === journal.postDigest) {
        // Crash happened AFTER active.yaml swap; verify live kernel also has post (or fence PUT post)
        const postObj = JSON.parse(activePublic);
        let check = await this._verifyLiveMatches(postObj, journal.postRulesDigest);
        if (!check.ok) {
          await this._ctrlReq('PUT', '/configs?force=false', { path: path.join(this.runtimeDir, 'active.yaml') }, 2000);
          check = await this._verifyLiveMatches(postObj, journal.postRulesDigest);
        }
        if (check.ok) {
          writeJsonAtomic(metaPath, {
            ...meta, status: 'HEALTHY', activeSanitizedDigest: journal.postDigest,
            activeRulesDigest: journal.postRulesDigest, lastTxId: ptr.txId, updatedAt: new Date().toISOString()
          }, 0o600);
          writeJsonAtomic(journalPath, { ...journal, state: 'APPLIED_RECOVERED' }, 0o600);
          fs.rmSync(currentTxPtr, { force: true });
          return { recovered: true, txId: ptr.txId, resolution: 'COMPLETED_PROMOTED_POST' };
        }
      }

      // Otherwise crash occurred BEFORE boot config promotion -> deterministically fence kernel back to pre.yaml (active.yaml)
      const preObj = JSON.parse(fs.readFileSync(path.join(txDir, 'pre.public.json'), 'utf8'));
      const putPre = await this._ctrlReq('PUT', '/configs?force=false', { path: path.join(txDir, 'pre.yaml') }, 2000);
      const checkPre = await this._verifyLiveMatches(preObj, journal.preRulesDigest);
      if (putPre.ok && checkPre.ok) {
        writeJsonAtomic(journalPath, { ...journal, state: 'RECOVERED_TO_PRE' }, 0o600);
        fs.rmSync(currentTxPtr, { force: true });
        return { recovered: true, txId: ptr.txId, resolution: 'FENCED_BACK_TO_PRE' };
      }

      writeJsonAtomic(metaPath, { ...meta, status: 'INDETERMINATE_LOCKED', updatedAt: new Date().toISOString() }, 0o600);
      return { recovered: false, txId: ptr.txId, resolution: 'INDETERMINATE_LOCKED' };
    });
  }

  async rollback({ txId }) {
    assertNotIsolatedProdBroker(this.rootDir, this.ctrlPort, 'rollback');
    return this._withCrossProcessLock(async () => {
      const metaPath = path.join(this.runtimeDir, 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const txDir = path.join(this.txRoot, txId);
      if (!fs.existsSync(txDir)) {
        const err = new Error(`EX_DATAERR: unknown txId ${txId}`);
        err.code = 65;
        throw err;
      }
      const journal = JSON.parse(fs.readFileSync(path.join(txDir, 'journal.json'), 'utf8'));
      // Prevent stale transaction rollback from clobbering a newer active configuration!
      if (meta.lastTxId !== txId || meta.activeSanitizedDigest !== journal.postDigest) {
        const err = new Error(`STALE_TRANSACTION: tx ${txId} is not the current active generation (${meta.lastTxId})`);
        err.code = 73;
        throw err;
      }

      const preYamlPath = path.join(txDir, 'pre.yaml');
      const prePublicJson = fs.readFileSync(path.join(txDir, 'pre.public.json'), 'utf8');
      const preObj = JSON.parse(prePublicJson);
      const putRes = await this._ctrlReq('PUT', '/configs?force=false', { path: preYamlPath }, 2000);
      const check = await this._verifyLiveMatches(preObj, journal.preRulesDigest);
      if (!putRes.ok || !check.ok) {
        writeJsonAtomic(metaPath, { ...meta, status: 'ROLLBACK_FAILED', updatedAt: new Date().toISOString() }, 0o600);
        return { ok: false, state: 'ROLLBACK_FAILED' };
      }

      writeTextAtomic(path.join(this.runtimeDir, 'active.yaml'), fs.readFileSync(preYamlPath, 'utf8'), 0o600);
      writeTextAtomic(path.join(this.runtimeDir, 'active.public.json'), prePublicJson, 0o600);
      writeJsonAtomic(metaPath, {
        ...meta,
        status: 'HEALTHY',
        activeSanitizedDigest: journal.preDigest,
        activeRulesDigest: journal.preRulesDigest,
        lastTxId: `${txId}_rb`,
        updatedAt: new Date().toISOString()
      }, 0o600);
      writeJsonAtomic(path.join(txDir, 'journal.json'), { ...journal, state: 'ROLLED_BACK_EXPLICIT' }, 0o600);
      return { ok: true, state: 'ROLLED_BACK', restoredDigest: journal.preDigest };
    });
  }
}

// Scoped Single-Use Risk Scan Token Manager (Checkpoint #8)
export class ScopedRiskTokenGuard {
  constructor({ ttlMs = 15000 } = {}) {
    this.ttlMs = ttlMs;
    this.tokens = new Map();
  }

  issue({ action, target, nowMs = Date.now() }) {
    if (!action || !target) throw new Error('action and target required');
    const scanId = `scan_${crypto.randomBytes(12).toString('hex')}`;
    this.tokens.set(scanId, { action, target, issuedAtMs: nowMs, used: false });
    return { scanId, expiresAtMs: nowMs + this.ttlMs };
  }

  consume({ scanId, action, target, nowMs = Date.now() }) {
    if (!scanId || !this.tokens.has(scanId)) return { ok: false, code: 'INVALID_SCAN_ID' };
    const rec = this.tokens.get(scanId);
    if (rec.used) return { ok: false, code: 'REPLAYED_SCAN_ID' };
    if (nowMs - rec.issuedAtMs > this.ttlMs) {
      this.tokens.delete(scanId);
      return { ok: false, code: 'EXPIRED_SCAN_ID' };
    }
    if (rec.action !== action) return { ok: false, code: 'ACTION_SCOPE_MISMATCH' };
    if (rec.target !== target) return { ok: false, code: 'TARGET_SCOPE_MISMATCH' };
    rec.used = true;
    return { ok: true };
  }
}

// Strict Field-Allowlist State Redactor (Checkpoint #7)
export function projectSafeSlotView(rawSlot, extraRuntime = {}) {
  const hostStr = String(rawSlot?.host || '');
  const maskedHost = /^\d+\.\d+\.\d+\.\d+$/.test(hostStr)
    ? hostStr.split('.').map((s, i) => (i === 2 ? '··' : s)).join('.')
    : (hostStr.includes('.') ? `***${hostStr.slice(hostStr.indexOf('.'))}` : (hostStr ? '已配置主机' : ''));
  return {
    id: rawSlot.id,
    code: rawSlot.code,
    name: rawSlot.name,
    configured: Boolean(rawSlot.configured),
    protocol: rawSlot.protocol || 'socks5',
    maskedHost,
    port: rawSlot.port ? String(rawSlot.port) : '',
    ispNote: rawSlot.ispNote || '',
    hasSubscription: Boolean(rawSlot.subUrl),
    hasAuthCredentials: Boolean(rawSlot.password || rawSlot.uuid || rawSlot.subUrl),
    ...extraRuntime
  };
}
