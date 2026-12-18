#!/usr/bin/env node
// 全隔离自动化测试套件：Claude 痕迹清理模块 + 无 CLI 兼容修复
// 严格在独立临时目录 + 隔离 HOME + Mock 进程/钥匙串运行，绝不扫描或修改真实 ~/Library、~/.claude 或系统钥匙串。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createClaudeCleaner,
  parseKeychainDumpMetadata,
  isAllowedClaudeKeychainService,
  WEB_CLEAN_NOTICE
} from '../src/hermes/claude-cleaner.mjs';
import {
  detectClaudeCliInstalled,
  inspectClaudeCliEnv,
  buildTenDimReadiness,
  syncClaudeCodeSettings
} from '../src/hermes/env-teleport.mjs';
import { REGION_SPECS, HOME_CN_SPEC, MIXED_PORT } from '../src/hermes/presets.mjs';

const results = [];

async function runCase(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err?.stack || String(err) });
    console.error(`  [FAIL] ${name}\n${err?.stack || err}`);
    process.exitCode = 1;
  }
}

async function writeFileEnsured(filePath, content) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  await fsp.writeFile(filePath, content, 'utf8');
}

async function createSandbox() {
  const rawRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'hermes-claude-clean-test-'));
  const root = await fsp.realpath(rawRoot);
  const homeDir = path.join(root, 'home');
  const tmpDir = path.join(root, 'tmp');
  const backupRootDir = path.join(root, 'backups');
  const outsideDir = path.join(root, 'outside-secret');

  await Promise.all([
    fsp.mkdir(homeDir, { recursive: true }),
    fsp.mkdir(tmpDir, { recursive: true }),
    fsp.mkdir(backupRootDir, { recursive: true }),
    fsp.mkdir(outsideDir, { recursive: true })
  ]);

  const appSup = path.join(homeDir, 'Library', 'Application Support', 'Claude');

  // 1. 标准清理应命中的 Claude 缓存/存储与系统项
  await writeFileEnsured(path.join(appSup, 'Cache', 'data_0'), 'cache-bytes-01');
  await writeFileEnsured(path.join(appSup, 'Code Cache', 'js', 'bundle.bin'), 'code-cache');
  await writeFileEnsured(path.join(appSup, 'GPUCache', 'index'), 'gpu-cache');
  await writeFileEnsured(path.join(appSup, 'Cookies'), 'cookie-sqlite-data');
  await writeFileEnsured(path.join(appSup, 'Cookies-journal'), 'cookie-journal');
  await writeFileEnsured(path.join(appSup, 'Local Storage', 'leveldb', '000001.ldb'), 'ls-data');
  await writeFileEnsured(path.join(appSup, 'Session Storage', '000002.ldb'), 'ss-data');
  await writeFileEnsured(path.join(appSup, 'IndexedDB', 'https_claude.ai_0.indexeddb.leveldb', 'LOG'), 'idb');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Caches', 'com.anthropic.claudefordesktop', 'c1.bin'), 'sys-cache');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Caches', 'com.anthropic.claudefordesktop.ShipIt', 'ship.bin'), 'shipit');
  await writeFileEnsured(path.join(homeDir, 'Library', 'HTTPStorages', 'com.anthropic.claudefordesktop', 'http.db'), 'http-db');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Preferences', 'com.anthropic.claudefordesktop.plist'), 'plist-data');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Saved Application State', 'com.anthropic.claudefordesktop.savedState', 'windows.plist'), 'saved-state');
  await writeFileEnsured(path.join(homeDir, 'Library', 'WebKit', 'com.anthropic.claudefordesktop', 'wk.dat'), 'webkit-dat');
  await writeFileEnsured(path.join(tmpDir, 'claude-501', 'ipc.sock'), 'tmp-claude');

  // 2. 仅深度重置应命中的 Claude 本地状态/设备标识文件（标准清理必须保留）
  await writeFileEnsured(path.join(appSup, 'claude_desktop_config.json'), '{"mcpServers":{}}');
  await writeFileEnsured(path.join(appSup, 'ant-did'), 'device-id-fingerprint-xyz');
  await writeFileEnsured(path.join(appSup, 'ant-device-registry.json'), '{"device":"abc"}');
  await writeFileEnsured(path.join(appSup, 'Local State'), '{"os_crypt":{}}');

  // 3. 严禁误伤的其他工具与诱饵文件（标准与深度均不得触碰）
  await writeFileEnsured(path.join(homeDir, '.agents', 'skills', 'keep.md'), 'DO_NOT_TOUCH_AGENTS');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'Cookies'), 'DO_NOT_TOUCH_CHROME');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Logs', 'ClaudeYes', 'app.log'), 'DO_NOT_TOUCH_CLAUDEYES');
  await writeFileEnsured(path.join(homeDir, 'Library', 'Caches', 'com.other.app', 'keep.bin'), 'DO_NOT_TOUCH_OTHER');
  await writeFileEnsured(path.join(tmpDir, 'other-tool-501', 'keep.tmp'), 'DO_NOT_TOUCH_TMP');
  await writeFileEnsured(path.join(outsideDir, 'vault-top.txt'), 'OUTSIDE_SECRET_TOP');
  await writeFileEnsured(path.join(outsideDir, 'vault-nested.txt'), 'OUTSIDE_SECRET_NESTED');

  return { root, homeDir, tmpDir, backupRootDir, outsideDir, appSup };
}

function makeMockProcessRunner({ initialPids = [], quitSucceeds = true } = {}) {
  let pids = [...initialPids];
  const calls = [];
  return {
    calls,
    setPids(next) { pids = [...next]; },
    async findClaudeDesktopPids() { return [...pids]; },
    async gracefulQuitClaude(timeoutMs) {
      calls.push({ op: 'gracefulQuitClaude', pids: [...pids], timeoutMs });
      if (!quitSucceeds) {
        return { ok: false, alreadyStopped: false, exitedPids: [], remainingPids: [...pids] };
      }
      const exited = [...pids];
      pids = [];
      return { ok: true, alreadyStopped: exited.length === 0, exitedPids: exited };
    }
  };
}

function makeMockKeychainRunner(initialItems = null) {
  const sampleDump = `
keychain: "/Users/mock/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="Claude Key"
    "svce"<blob>="Claude Safe Storage"
keychain: "/Users/mock/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="user@example.com"
    "svce"<blob>="com.anthropic.claudefordesktop.auth"
keychain: "/Users/mock/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="Chrome"
    "svce"<blob>="Chrome Safe Storage"
keychain: "/Users/mock/Library/Keychains/login.keychain-db"
class: "genp"
attributes:
    "acct"<blob>="other"
    "svce"<blob>="ClaudeYes Token"
keychain: "/Users/mock/Library/Keychains/login.keychain-db"
class: "inet"
attributes:
    "acct"<blob>="browser"
    "svce"<blob>="Claude Safe Storage"
`;
  const items = initialItems || parseKeychainDumpMetadata(sampleDump);
  const deleted = [];
  return {
    deleted,
    async listClaudeItems() { return items.map((x) => ({ ...x })); },
    async deleteItem(item) {
      assert.equal(item.itemClass, 'genp');
      assert.equal(isAllowedClaudeKeychainService(item.service), true);
      deleted.push({ ...item });
      return { ok: true };
    }
  };
}

console.log('=== HERMES Claude Cleaner & No-CLI Compatibility Isolated Tests ===');

await runCase('1. 标准预览清单精确命中且绝不误伤基础配置、~/.agents、Chrome 与 ClaudeYes', async () => {
  const sb = await createSandbox();
  try {
    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: makeMockProcessRunner(),
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });

    const p = await cleaner.previewClean({ mode: 'standard', includeKeychain: true });
    assert.equal(p.ok, true);
    assert.equal(p.mode, 'standard');
    assert.equal(p.includeKeychain, false, '标准档位强制不扫钥匙串');
    assert.equal(p.keychainItems.length, 0);
    assert.ok(p.previewId && p.previewId.length >= 16);

    const paths = p.items.map((x) => x.path);
    assert.ok(paths.includes(path.join(sb.appSup, 'Cache')));
    assert.ok(paths.includes(path.join(sb.appSup, 'Cookies')));
    assert.ok(paths.includes(path.join(sb.appSup, 'Local Storage')));
    assert.ok(paths.includes(path.join(sb.appSup, 'IndexedDB')));
    assert.ok(paths.includes(path.join(sb.homeDir, 'Library', 'Caches', 'com.anthropic.claudefordesktop')));
    assert.ok(paths.includes(path.join(sb.homeDir, 'Library', 'HTTPStorages', 'com.anthropic.claudefordesktop')));
    assert.ok(paths.includes(path.join(sb.homeDir, 'Library', 'Preferences', 'com.anthropic.claudefordesktop.plist')));
    assert.ok(paths.includes(path.join(sb.homeDir, 'Library', 'Saved Application State', 'com.anthropic.claudefordesktop.savedState')));
    assert.ok(paths.includes(path.join(sb.homeDir, 'Library', 'WebKit', 'com.anthropic.claudefordesktop')));
    assert.ok(paths.includes(path.join(sb.tmpDir, 'claude-501')));

    // 标准清理不碰桌面基础配置与设备标识，也不碰其他软件
    assert.ok(!paths.some((x) => x.endsWith('claude_desktop_config.json')));
    assert.ok(!paths.some((x) => x.endsWith('ant-did')));
    assert.ok(!paths.some((x) => x.includes('.agents')));
    assert.ok(!paths.some((x) => x.includes('Google/Chrome')));
    assert.ok(!paths.some((x) => x.includes('ClaudeYes')));
    assert.ok(!paths.some((x) => x.includes('com.other.app')));
    assert.ok(!paths.some((x) => x.includes('other-tool-501')));
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('2. 深度重置预览命中完整 Application Support/Claude + 钥匙串严格白名单与二次确认', async () => {
  const sb = await createSandbox();
  try {
    const mockKc = makeMockKeychainRunner();
    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: makeMockProcessRunner(),
      keychainRunner: mockKc,
      allowIsolatedTest: true
    });

    // 默认不勾选钥匙串
    const pDefault = await cleaner.previewClean({ mode: 'deep' });
    assert.equal(pDefault.includeKeychain, false);
    assert.equal(pDefault.keychainItems.length, 0);
    assert.ok(pDefault.items.some((x) => x.path === sb.appSup));

    // 显式勾选钥匙串
    const pKc = await cleaner.previewClean({ mode: 'deep', includeKeychain: true });
    assert.equal(pKc.includeKeychain, true);
    assert.equal(pKc.keychainItems.length, 2, '只应命中 Claude Safe Storage 与 com.anthropic.claudefordesktop.auth');
    assert.ok(pKc.keychainItems.every((k) => k.itemClass === 'genp'));
    assert.ok(!pKc.keychainItems.some((k) => k.service.includes('Chrome') || k.service.includes('ClaudeYes')));

    // 缺少二次确认 confirmKeychain 时拒绝执行
    await assert.rejects(
      () => cleaner.executeClean({ previewId: pKc.previewId, confirmKeychain: false }),
      (err) => err.code === 'KEYCHAIN_CONFIRM_REQUIRED' && err.statusCode === 400
    );

    // 二次确认后执行
    const res = await cleaner.executeClean({ previewId: pKc.previewId, confirmKeychain: true });
    assert.equal(res.ok, true);
    assert.equal(res.keychainRemoved.length, 2);
    assert.equal(mockKc.deleted.length, 2);
    assert.equal(res.webNotice, WEB_CLEAN_NOTICE);
    assert.equal(fs.existsSync(sb.appSup), false, '深度重置应完整清空 Application Support/Claude');
    // 其他应用毫发无损
    assert.equal(fs.readFileSync(path.join(sb.homeDir, '.agents', 'skills', 'keep.md'), 'utf8'), 'DO_NOT_TOUCH_AGENTS');
    assert.equal(fs.readFileSync(path.join(sb.homeDir, 'Library', 'Application Support', 'Google', 'Chrome', 'Default', 'Cookies'), 'utf8'), 'DO_NOT_TOUCH_CHROME');
    assert.equal(fs.readFileSync(path.join(sb.homeDir, 'Library', 'Logs', 'ClaudeYes', 'app.log'), 'utf8'), 'DO_NOT_TOUCH_CLAUDEYES');
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('3. 强制先备份(0700/0600)后删除 + 原路一键快照恢复完整还原文件', async () => {
  const sb = await createSandbox();
  try {
    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: makeMockProcessRunner(),
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });

    const p = await cleaner.previewClean({ mode: 'standard' });
    const execRes = await cleaner.executeClean({ previewId: p.previewId });
    assert.equal(execRes.ok, true);
    assert.ok(execRes.snapshotId.startsWith('claude-clean-'));
    assert.equal(execRes.deletedCount, p.items.length);

    // 校验备份目录 0700 与 manifest.json 0600
    const dirStat = await fsp.stat(execRes.backupDir);
    const manStat = await fsp.stat(path.join(execRes.backupDir, 'manifest.json'));
    assert.equal(dirStat.mode & 0o777, 0o700);
    assert.equal(manStat.mode & 0o777, 0o600);

    // 确认标准清理已删除缓存但保留了 ant-did 与 claude_desktop_config.json
    assert.equal(fs.existsSync(path.join(sb.appSup, 'Cookies')), false);
    assert.equal(fs.existsSync(path.join(sb.appSup, 'Local Storage')), false);
    assert.equal(fs.existsSync(path.join(sb.tmpDir, 'claude-501')), false);
    assert.equal(fs.readFileSync(path.join(sb.appSup, 'ant-did'), 'utf8'), 'device-id-fingerprint-xyz');
    assert.equal(fs.readFileSync(path.join(sb.appSup, 'claude_desktop_config.json'), 'utf8'), '{"mcpServers":{}}');

    // 执行一键原路恢复
    const restoreRes = await cleaner.restoreBackup();
    assert.equal(restoreRes.ok, true);
    assert.equal(restoreRes.snapshotId, execRes.snapshotId);
    assert.equal(restoreRes.restoredCount, execRes.backedUpCount);

    // 校验全部文件内容原样恢复
    assert.equal(fs.readFileSync(path.join(sb.appSup, 'Cookies'), 'utf8'), 'cookie-sqlite-data');
    assert.equal(fs.readFileSync(path.join(sb.appSup, 'Local Storage', 'leveldb', '000001.ldb'), 'utf8'), 'ls-data');
    assert.equal(fs.readFileSync(path.join(sb.homeDir, 'Library', 'Preferences', 'com.anthropic.claudefordesktop.plist'), 'utf8'), 'plist-data');
    assert.equal(fs.readFileSync(path.join(sb.tmpDir, 'claude-501', 'ipc.sock'), 'utf8'), 'tmp-claude');
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('4. 备份阶段失败时立即中止，绝不删除任何原文件', async () => {
  const sb = await createSandbox();
  try {
    // 将 backupRootDir 故意设为已存在的普通文件，迫使 mkdir 备份失败
    const blockingFile = path.join(sb.root, 'not-a-dir-backup-blocker');
    await fsp.writeFile(blockingFile, 'blocker', 'utf8');

    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: blockingFile,
      processRunner: makeMockProcessRunner(),
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });

    const p = await cleaner.previewClean({ mode: 'standard' });
    await assert.rejects(
      () => cleaner.executeClean({ previewId: p.previewId }),
      (err) => err.code === 'BACKUP_FAILED' && err.statusCode === 500
    );

    // 确认所有原文件 100% 完好未删
    assert.equal(fs.readFileSync(path.join(sb.appSup, 'Cookies'), 'utf8'), 'cookie-sqlite-data');
    assert.equal(fs.readFileSync(path.join(sb.appSup, 'Cache', 'data_0'), 'utf8'), 'cache-bytes-01');
    assert.equal(fs.readFileSync(path.join(sb.tmpDir, 'claude-501', 'ipc.sock'), 'utf8'), 'tmp-claude');
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('5. 外部符号链接（顶层 + 目录内嵌套）均拒绝跟随和删除，外部目标 100% 完好', async () => {
  const sb = await createSandbox();
  try {
    const topLink = path.join(sb.homeDir, 'Library', 'Caches', 'com.anthropic.claudefordesktop.escape');
    const nestedLink = path.join(sb.appSup, 'Cache', 'escape-nested');
    await fsp.symlink(path.join(sb.outsideDir, 'vault-top.txt'), topLink);
    await fsp.symlink(path.join(sb.outsideDir, 'vault-nested.txt'), nestedLink);

    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: makeMockProcessRunner(),
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });

    const p = await cleaner.previewClean({ mode: 'standard' });
    const blockedPaths = p.blockedItems.map((b) => b.path);
    assert.ok(blockedPaths.includes(topLink), '顶层外部软链必须被拦截进 blockedItems');
    assert.ok(blockedPaths.includes(nestedLink), '嵌套外部软链必须被拦截进 blockedItems');
    assert.ok(!p.items.some((x) => x.path === topLink), '顶层外部软链不得进入可执行清单');

    const execRes = await cleaner.executeClean({ previewId: p.previewId });
    assert.equal(execRes.ok, true);

    // 外部目标文件与两个外部软链本身都必须完好存在
    assert.equal(fs.readFileSync(path.join(sb.outsideDir, 'vault-top.txt'), 'utf8'), 'OUTSIDE_SECRET_TOP');
    assert.equal(fs.readFileSync(path.join(sb.outsideDir, 'vault-nested.txt'), 'utf8'), 'OUTSIDE_SECRET_NESTED');
    assert.equal(fs.lstatSync(topLink).isSymbolicLink(), true, '顶层外部软链拒绝删除');
    assert.equal(fs.lstatSync(nestedLink).isSymbolicLink(), true, '嵌套外部软链拒绝删除');
    // 同目录正常缓存文件已被安全清理
    assert.equal(fs.existsSync(path.join(sb.appSup, 'Cache', 'data_0')), false);
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('6. 未确认 / 伪造 / 过期 / 二次重放 previewId 全部拒绝执行', async () => {
  const sb = await createSandbox();
  try {
    let fakeNow = 1_700_000_000_000;
    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: makeMockProcessRunner(),
      keychainRunner: makeMockKeychainRunner(),
      now: () => fakeNow,
      allowIsolatedTest: true
    });

    // 空 previewId / 伪造 previewId
    await assert.rejects(() => cleaner.executeClean({}), (e) => e.code === 'INVALID_PREVIEW_ID');
    await assert.rejects(() => cleaner.executeClean({ previewId: 'deadbeef12345678' }), (e) => e.code === 'INVALID_PREVIEW_ID');

    // 过期 previewId
    const pExpired = await cleaner.previewClean({ mode: 'standard' });
    fakeNow += 11 * 60 * 1000;
    await assert.rejects(() => cleaner.executeClean({ previewId: pExpired.previewId }), (e) => e.code === 'INVALID_PREVIEW_ID');

    // 一次性消费：二次重放被拒
    const pOnce = await cleaner.previewClean({ mode: 'standard' });
    const first = await cleaner.executeClean({ previewId: pOnce.previewId });
    assert.equal(first.ok, true);
    await assert.rejects(() => cleaner.executeClean({ previewId: pOnce.previewId }), (e) => e.code === 'INVALID_PREVIEW_ID');
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('7. Claude.app 运行中：拒绝强删 / 温和退出成功 / 超时中止均正确处理', async () => {
  const sb = await createSandbox();
  try {
    // 场景 A: autoQuitClaude=false 应拦截 409
    const mockProcA = makeMockProcessRunner({ initialPids: [42424], quitSucceeds: true });
    const cleanerA = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: mockProcA,
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });
    const pA = await cleanerA.previewClean({ mode: 'standard' });
    assert.equal(pA.claudeRunning.running, true);
    await assert.rejects(
      () => cleanerA.executeClean({ previewId: pA.previewId, autoQuitClaude: false }),
      (e) => e.code === 'CLAUDE_APP_RUNNING' && e.statusCode === 409
    );

    // 允许温和退出后成功清理
    const execA = await cleanerA.executeClean({ previewId: pA.previewId, autoQuitClaude: true });
    assert.equal(execA.ok, true);
    assert.equal(execA.quitInfo.needed, true);
    assert.equal(mockProcA.calls.length, 1);

    // 场景 B: 温和退出超时 -> 409 CLAUDE_QUIT_TIMEOUT，且不删文件
    await cleanerA.restoreBackup();
    const mockProcB = makeMockProcessRunner({ initialPids: [52525], quitSucceeds: false });
    const cleanerB = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: mockProcB,
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });
    const pB = await cleanerB.previewClean({ mode: 'standard' });
    await assert.rejects(
      () => cleanerB.executeClean({ previewId: pB.previewId, autoQuitClaude: true }),
      (e) => e.code === 'CLAUDE_QUIT_TIMEOUT' && e.statusCode === 409
    );
    assert.equal(fs.existsSync(path.join(sb.appSup, 'Cookies')), true, '退出超时不得删除任何文件');
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('8. 篡改备份 manifest.json 指向 ~/.agents 时，restoreBackup 拒绝写往白名单之外', async () => {
  const sb = await createSandbox();
  try {
    const cleaner = createClaudeCleaner({
      homeDir: sb.homeDir,
      tmpDir: sb.tmpDir,
      backupRootDir: sb.backupRootDir,
      processRunner: makeMockProcessRunner(),
      keychainRunner: makeMockKeychainRunner(),
      allowIsolatedTest: true
    });
    const p = await cleaner.previewClean({ mode: 'standard' });
    const execRes = await cleaner.executeClean({ previewId: p.previewId });

    const manifestPath = path.join(execRes.backupDir, 'manifest.json');
    const man = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    man.entries[0].originalPath = path.join(sb.homeDir, '.agents', 'skills', 'keep.md');
    fs.writeFileSync(manifestPath, JSON.stringify(man, null, 2), 'utf8');

    const restoreRes = await cleaner.restoreBackup({ snapshotId: execRes.snapshotId });
    assert.equal(restoreRes.ok, false);
    assert.ok(restoreRes.blockedRestores.length >= 1);
    assert.equal(fs.readFileSync(path.join(sb.homeDir, '.agents', 'skills', 'keep.md'), 'utf8'), 'DO_NOT_TOUCH_AGENTS');
  } finally {
    await fsp.rm(sb.root, { recursive: true, force: true });
  }
});

await runCase('9. 无 Claude Code CLI 环境：十维星盘第 VI 维豁免、第 VII 维正常、移居/回国均不重建 ~/.claude', async () => {
  const tmpHome = await fsp.mkdtemp(path.join(os.tmpdir(), 'hermes-nocli-home-'));
  try {
    // 1) 无 CLI 且无 ~/.claude/settings.json
    assert.equal(detectClaudeCliInstalled({ homeDir: tmpHome, pathEnv: '' }), false);
    const cliEnv = inspectClaudeCliEnv({ homeDir: tmpHome, pathEnv: '' });
    assert.equal(cliEnv.installed, false);
    assert.equal(cliEnv.settingsExists, false);
    assert.equal(cliEnv.exempt, true);

    const mockState = {
      killSwitch: true,
      routes: { ai: 'us', claude: 'us', gemini: 'us', openai: 'us', otherAi: 'us', daily: 'us' },
      slots: { us: { configured: true, host: '198.51.100.42', ispNote: 'Example ISP' } }
    };
    const mockSnap = {
      tunActive: true,
      tunDevice: 'utun4',
      activeProxyPort: MIXED_PORT,
      systemTz: 'America/Los_Angeles',
      systemTzLabel: '美西时间',
      globalPrimaryLang: 'en-US',
      chromePrimaryLang: 'en-US',
      appleLocale: 'en_US',
      webrtcProtected: true,
      geoBlocked: true,
      ipv6Off: true,
      cliEnv,
      zshrcConflicts: [],
      clockSkewSec: 0.2
    };
    const tenDim = buildTenDimReadiness(mockState, mockSnap, { primaryAiExit: 'EXIT-US' }, 'us', { us: { ok: true, maskIp: '198.51.··.42' } });
    const dim6 = tenDim.items.find((i) => i.id === 'claudeCli');
    const dim7 = tenDim.items.find((i) => i.id === 'codexAg');
    assert.equal(dim6.ok, true, '第 VI 维应标记通过而非警告');
    assert.equal(dim6.exempt, true);
    assert.equal(dim6.value, '未安装 CLI · 已豁免');
    assert.equal(dim7.ok, true, '第 VII 维在 TUN 活跃时不应受无 Claude CLI 影响');
    assert.equal(tenDim.passCount, 10);

    // 2) syncClaudeCodeSettings apply & restore 均跳过且绝不创建 ~/.claude 目录
    const applyRes = await syncClaudeCodeSettings(REGION_SPECS.us, 'apply', {
      homeDir: tmpHome,
      pathEnv: '',
      allowIsolatedTest: true
    });
    assert.equal(applyRes.skipped, true);
    assert.equal(fs.existsSync(path.join(tmpHome, '.claude')), false, 'apply 不得反向创建 ~/.claude');

    const restoreRes = await syncClaudeCodeSettings(HOME_CN_SPEC, 'restore', {
      homeDir: tmpHome,
      pathEnv: '',
      allowIsolatedTest: true
    });
    assert.equal(restoreRes.skipped, true);
    assert.equal(fs.existsSync(path.join(tmpHome, '.claude')), false, 'restore 不得反向创建 ~/.claude');

    // 3) 对照组：若隔离 HOME 装有可执行 claude CLI，则正常写入与还原 settings.json
    const binDir = path.join(tmpHome, '.local', 'bin');
    await fsp.mkdir(binDir, { recursive: true });
    const fakeCli = path.join(binDir, 'claude');
    await fsp.writeFile(fakeCli, '#!/bin/sh\necho ok\n', { mode: 0o755 });
    assert.equal(detectClaudeCliInstalled({ homeDir: tmpHome, pathEnv: '' }), true);
    const applyWithCli = await syncClaudeCodeSettings(REGION_SPECS.us, 'apply', {
      homeDir: tmpHome,
      pathEnv: '',
      allowIsolatedTest: true
    });
    assert.equal(applyWithCli.skipped, false);
    const written = JSON.parse(fs.readFileSync(path.join(tmpHome, '.claude', 'settings.json'), 'utf8'));
    assert.equal(written.env.HTTPS_PROXY, `http://127.0.0.1:${MIXED_PORT}`);
    assert.equal(written.env.TZ, REGION_SPECS.us.tz);
  } finally {
    await fsp.rm(tmpHome, { recursive: true, force: true });
  }
});

await runCase('10. OLYMPUS_BUS_ISOLATED_TEST=1 时默认 cleaner 严格拦截 503', async () => {
  const prev = process.env.OLYMPUS_BUS_ISOLATED_TEST;
  process.env.OLYMPUS_BUS_ISOLATED_TEST = '1';
  try {
    const defaultCleaner = createClaudeCleaner();
    await assert.rejects(
      () => defaultCleaner.previewClean({ mode: 'standard' }),
      (e) => e.code === 'ISOLATED_TEST_BLOCKED' && e.statusCode === 503
    );
  } finally {
    if (prev === undefined) delete process.env.OLYMPUS_BUS_ISOLATED_TEST;
    else process.env.OLYMPUS_BUS_ISOLATED_TEST = prev;
  }
});

const passed = results.filter((r) => r.ok).length;
console.log(`\nSummary: ${passed}/${results.length} passed`);
if (passed !== results.length) process.exit(1);
