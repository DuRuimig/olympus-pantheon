// HERMES · 赫尔墨斯 — Claude Desktop 残留状态与封号痕迹安全清理引擎
// 严格单机白名单 + 符号链接防逃逸 + 两步预览确认 + 强制先备份后清理 + 原路快照回滚

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const CLAUDE_BUNDLE_ID = 'com.anthropic.claudefordesktop';
export const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEW_STORE = 16;

export const WEB_CLEAN_NOTICE =
  '已完成桌面端与系统痕迹清理。如使用主力浏览器访问网页版，请手动清理浏览器中 claude.ai 与 anthropic.com 的站点 Cookie 与本地存储（为避免误伤日常登录态，HERMES 不会清空主力浏览器）。';

// 标准清理白名单：仅清理 ~/Library/Application Support/Claude 下的缓存、Cookie 与站点存储，保留本地扩展与基础设置
export const STANDARD_APP_SUPPORT_CHILDREN = Object.freeze([
  'Cache',
  'Cache_Data',
  'Code Cache',
  'GPUCache',
  'GPUPersistentCache',
  'GraphiteDawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'ShaderCache',
  'Extensions Update Cache',
  'Cookies',
  'Cookies-journal',
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'WebStorage',
  'SharedStorage',
  'blob_storage',
  'File System',
  'Service Worker',
  'DIPS',
  'DIPS-wal',
  'DIPS-shm',
  'Network Persistent State',
  'TransportSecurity',
  'Trust Tokens',
  'Trust Tokens-journal',
  'Shared Dictionary',
  'InterestGroups',
  'shared_proto_db',
  'VideoDecodeStats'
]);

const STANDARD_APP_SUPPORT_SET = new Set(STANDARD_APP_SUPPORT_CHILDREN);
const CACHES_PREFIX_RE = /^com\.anthropic\.claudefordesktop(?:\..+)?$/;
const HTTP_STORAGE_RE = /^com\.anthropic\.claudefordesktop(?:\..+)?$/;
const PREFS_PLIST_RE = /^com\.anthropic\.claudefordesktop(?:\..+)?\.plist$/;
const SAVED_STATE_NAME = 'com.anthropic.claudefordesktop.savedState';
const WEBKIT_RE = /^com\.anthropic\.claudefordesktop(?:\..+)?$/;
const TMP_CLAUDE_RE = /^claude-[A-Za-z0-9._-]+$/;

// 钥匙串严格服务名白名单（仅登录钥匙串 genp，严禁宽泛子串匹配，绝不碰其他应用钥匙串项）
export function isAllowedClaudeKeychainService(service) {
  if (typeof service !== 'string') return false;
  const s = service.trim();
  if (!s) return false;
  if (s === 'Claude Safe Storage') return true;
  if (s === 'com.anthropic.claudefordesktop') return true;
  if (s.startsWith('com.anthropic.claudefordesktop.')) return true;
  if (s === 'Claude Desktop' || s === 'Anthropic Claude' || s === 'com.anthropic.claude') return true;
  return false;
}

function makeHttpError(message, statusCode = 400, code = 'CLEANER_ERROR', extra = {}) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSubPath(targetPath, baseDir) {
  const rel = path.relative(baseDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function formatStamp(ms) {
  const d = new Date(ms);
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

// 检查路径从 allowedBase 到 targetPath 的祖先目录段是否包含跳出允许根的软链接
function checkAncestorChainSafe(targetPath, allowedBaseReal) {
  const absTarget = path.resolve(targetPath);
  const absBase = path.resolve(allowedBaseReal);
  if (!isSubPath(absTarget, absBase)) {
    return { safe: false, reason: 'PATH_OUTSIDE_ALLOWLIST' };
  }
  const rel = path.relative(absBase, absTarget);
  if (!rel) return { safe: true };
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = absBase;
  // 仅检查祖先目录（不含最终叶子，最终叶子单独 lstat 判定）
  for (let i = 0; i < parts.length - 1; i++) {
    cur = path.join(cur, parts[i]);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink()) {
        const realCur = safeRealpath(cur);
        if (!isSubPath(realCur, absBase)) {
          return { safe: false, reason: 'ANCESTOR_SYMLINK_OUTSIDE_ALLOWLIST', offendingPath: cur };
        }
      }
    } catch (e) {
      if (e?.code === 'ENOENT') continue;
      return { safe: false, reason: 'ANCESTOR_STAT_FAILED', offendingPath: cur };
    }
  }
  return { safe: true };
}

// 判定单个软链接是否指向 allowedRootReal 之外
function isSymlinkEscaping(linkPath, allowedRootReal) {
  let rawLink = '';
  try {
    rawLink = fs.readlinkSync(linkPath);
  } catch {
    return { escaping: true, target: '' };
  }
  const lexicalTarget = path.resolve(path.dirname(linkPath), rawLink);
  let resolvedTarget = lexicalTarget;
  try {
    resolvedTarget = fs.realpathSync(linkPath);
  } catch {
    // 悬空软链接：沿父目录尽量 realpath 解析
    try {
      const parentReal = fs.realpathSync(path.dirname(lexicalTarget));
      resolvedTarget = path.join(parentReal, path.basename(lexicalTarget));
    } catch {
      resolvedTarget = lexicalTarget;
    }
  }
  const escaping = !isSubPath(resolvedTarget, allowedRootReal);
  return { escaping, target: resolvedTarget };
}

// 默认宿主机进程控制实现（只针对精确的 /Applications/Claude.app，绝不误杀其他应用）
function createDefaultProcessRunner() {
  async function findClaudeDesktopPids() {
    try {
      const { stdout } = await execFileAsync(
        '/usr/bin/pgrep',
        ['-f', '^/Applications/Claude\\.app/Contents/MacOS/'],
        { timeout: 2000 }
      );
      return stdout
        .split('\n')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 1 && n !== process.pid);
    } catch {
      return [];
    }
  }

  async function gracefulQuitClaude(timeoutMs = 5000) {
    const initialPids = await findClaudeDesktopPids();
    if (initialPids.length === 0) {
      return { ok: true, alreadyStopped: true, exitedPids: [] };
    }

    // 第一步：通过 AppleScript 请求 Claude Desktop 优雅退出（不强杀，释放 SQLite/LevelDB 锁）
    try {
      await execFileAsync(
        '/usr/bin/osascript',
        ['-e', `tell application id "${CLAUDE_BUNDLE_ID}" to quit`],
        { timeout: 2500 }
      );
    } catch {}

    const deadline = Date.now() + timeoutMs;
    const sigtermAt = Date.now() + Math.min(900, Math.floor(timeoutMs / 3));
    let sentSigterm = false;

    while (Date.now() < deadline) {
      const alive = await findClaudeDesktopPids();
      if (alive.length === 0) {
        return { ok: true, alreadyStopped: false, exitedPids: initialPids };
      }
      if (!sentSigterm && Date.now() >= sigtermAt) {
        sentSigterm = true;
        for (const pid of alive) {
          try {
            process.kill(pid, 'SIGTERM');
          } catch {}
        }
      }
      await sleep(200);
    }

    const remainingPids = await findClaudeDesktopPids();
    return {
      ok: remainingPids.length === 0,
      alreadyStopped: false,
      exitedPids: initialPids.filter((p) => !remainingPids.includes(p)),
      remainingPids
    };
  }

  return { findClaudeDesktopPids, gracefulQuitClaude };
}

// 解析 macOS `security dump-keychain` 纯元数据输出（绝不带 -d，绝不读取明文凭据）
export function parseKeychainDumpMetadata(raw = '') {
  const blocks = String(raw || '').split(/(?:^|\n)keychain:\s+/);
  const seen = new Set();
  const matched = [];
  for (let i = 1; i < blocks.length; i++) {
    const blk = blocks[i];
    const clsMatch = blk.match(/class:\s*"([^"]+)"/);
    const itemClass = clsMatch ? clsMatch[1] : '';
    if (itemClass !== 'genp') continue;

    const svceMatch = blk.match(/"svce"<blob>="([^"]*)"/);
    const service = svceMatch ? svceMatch[1] : '';
    if (!isAllowedClaudeKeychainService(service)) continue;

    const acctMatch = blk.match(/"acct"<blob>="([^"]*)"/);
    const account = acctMatch ? acctMatch[1] : '';
    const key = `${itemClass}\0${service}\0${account}`;
    if (seen.has(key)) continue;
    seen.add(key);

    matched.push({
      itemClass,
      service,
      account,
      label: account ? `${service} (${account})` : service
    });
  }
  return matched;
}

function createDefaultKeychainRunner() {
  async function listClaudeItems() {
    try {
      const { stdout } = await execFileAsync('/usr/bin/security', ['dump-keychain'], {
        timeout: 4000,
        maxBuffer: 4 * 1024 * 1024
      });
      return parseKeychainDumpMetadata(stdout);
    } catch {
      return [];
    }
  }

  async function deleteItem(item) {
    if (!item || item.itemClass !== 'genp' || !isAllowedClaudeKeychainService(item.service)) {
      throw makeHttpError('拒绝删除不在 Claude 白名单内的钥匙串项', 403, 'KEYCHAIN_ITEM_FORBIDDEN');
    }
    const args = ['delete-generic-password', '-s', item.service];
    if (item.account) args.push('-a', item.account);
    await execFileAsync('/usr/bin/security', args, { timeout: 4000 });
    return { ok: true, service: item.service, account: item.account || '' };
  }

  return { listClaudeItems, deleteItem };
}

export function createClaudeCleaner({
  homeDir = os.homedir(),
  tmpDir = '/private/tmp',
  backupRootDir,
  processRunner = null,
  keychainRunner = null,
  now = () => Date.now(),
  allowIsolatedTest = false,
  quitTimeoutMs = 5000
} = {}) {
  const proc = processRunner || createDefaultProcessRunner();
  const kc = keychainRunner || createDefaultKeychainRunner();
  const previews = new Map();
  let cleanerMutex = Promise.resolve();

  function assertAllowedRuntime(opName) {
    if (!allowIsolatedTest && process.env.OLYMPUS_BUS_ISOLATED_TEST === '1') {
      throw makeHttpError(
        `ISOLATED_TEST_BLOCKED: refused host Claude cleaner (${opName}) in isolated test mode`,
        503,
        'ISOLATED_TEST_BLOCKED'
      );
    }
  }

  function serializeCleanerOp(fn) {
    const run = cleanerMutex.then(fn, fn);
    cleanerMutex = run.catch(() => {});
    return run;
  }

  function resolveRoots() {
    const homeReal = safeRealpath(homeDir);
    const tmpReal = safeRealpath(tmpDir);
    const backupsDir = backupRootDir
      ? path.resolve(backupRootDir)
      : path.join(homeReal, '.hermes-claude-backups');
    return {
      homeReal,
      tmpReal,
      backupsDir,
      appSupportClaude: path.join(homeReal, 'Library', 'Application Support', 'Claude'),
      cachesDir: path.join(homeReal, 'Library', 'Caches'),
      httpStoragesDir: path.join(homeReal, 'Library', 'HTTPStorages'),
      preferencesDir: path.join(homeReal, 'Library', 'Preferences'),
      savedStateDir: path.join(homeReal, 'Library', 'Saved Application State'),
      webKitDir: path.join(homeReal, 'Library', 'WebKit')
    };
  }

  // 严格白名单判定（用于扫描、执行前复核、恢复前复核三道防线）
  function validateWhitelistedPath(candidatePath, mode, roots) {
    if (typeof candidatePath !== 'string' || !candidatePath || candidatePath.includes('\0')) {
      return { allowed: false, reason: 'INVALID_PATH' };
    }
    const abs = path.resolve(candidatePath);

    // 1. ~/Library/Application Support/Claude
    if (abs === roots.appSupportClaude) {
      if (mode === 'deep' || mode === 'any') {
        return {
          allowed: true,
          category: 'app_support_full',
          categoryLabel: 'Claude 桌面端完整数据目录',
          allowedBaseReal: path.join(roots.homeReal, 'Library', 'Application Support'),
          allowedRootForSymlinks: roots.appSupportClaude
        };
      }
      return { allowed: false, reason: 'APP_SUPPORT_FULL_REQUIRES_DEEP_MODE' };
    }

    // 2. ~/Library/Application Support/Claude/<标准白名单子项>
    if (path.dirname(abs) === roots.appSupportClaude) {
      const base = path.basename(abs);
      if (STANDARD_APP_SUPPORT_SET.has(base)) {
        return {
          allowed: true,
          category: 'app_support_cache',
          categoryLabel: '桌面端缓存 / 存储',
          allowedBaseReal: roots.homeReal,
          allowedRootForSymlinks: roots.appSupportClaude
        };
      }
      return { allowed: false, reason: 'APP_SUPPORT_CHILD_NOT_WHITELISTED' };
    }

    // 3. ~/Library/Caches/com.anthropic.claudefordesktop*
    if (path.dirname(abs) === roots.cachesDir && CACHES_PREFIX_RE.test(path.basename(abs))) {
      return {
        allowed: true,
        category: 'caches',
        categoryLabel: '系统应用缓存',
        allowedBaseReal: roots.homeReal,
        allowedRootForSymlinks: roots.cachesDir
      };
    }

    // 4. ~/Library/HTTPStorages/com.anthropic.claudefordesktop*
    if (path.dirname(abs) === roots.httpStoragesDir && HTTP_STORAGE_RE.test(path.basename(abs))) {
      return {
        allowed: true,
        category: 'http_storages',
        categoryLabel: 'HTTP 存储与会话池',
        allowedBaseReal: roots.homeReal,
        allowedRootForSymlinks: roots.httpStoragesDir
      };
    }

    // 5. ~/Library/Preferences/com.anthropic.claudefordesktop*.plist
    if (path.dirname(abs) === roots.preferencesDir && PREFS_PLIST_RE.test(path.basename(abs))) {
      return {
        allowed: true,
        category: 'preferences',
        categoryLabel: '应用偏好设置',
        allowedBaseReal: roots.homeReal,
        allowedRootForSymlinks: roots.preferencesDir
      };
    }

    // 6. ~/Library/Saved Application State/com.anthropic.claudefordesktop.savedState
    if (path.dirname(abs) === roots.savedStateDir && path.basename(abs) === SAVED_STATE_NAME) {
      return {
        allowed: true,
        category: 'saved_state',
        categoryLabel: '窗口恢复状态',
        allowedBaseReal: roots.homeReal,
        allowedRootForSymlinks: roots.savedStateDir
      };
    }

    // 7. ~/Library/WebKit/com.anthropic.claudefordesktop*
    if (path.dirname(abs) === roots.webKitDir && WEBKIT_RE.test(path.basename(abs))) {
      return {
        allowed: true,
        category: 'webkit',
        categoryLabel: 'WebKit 缓存',
        allowedBaseReal: roots.homeReal,
        allowedRootForSymlinks: roots.webKitDir
      };
    }

    // 8. /private/tmp/claude-*
    if (path.dirname(abs) === roots.tmpReal && TMP_CLAUDE_RE.test(path.basename(abs))) {
      return {
        allowed: true,
        category: 'tmp',
        categoryLabel: '系统临时目录',
        allowedBaseReal: roots.tmpReal,
        allowedRootForSymlinks: roots.tmpReal
      };
    }

    return { allowed: false, reason: 'PATH_NOT_IN_ALLOWLIST' };
  }

  // 安全只读统计目录树（全程 lstat，绝不跟随软链接；捕获内部逃逸软链）
  function inspectEntrySafe(entryPath, allowedRootReal) {
    const st = fs.lstatSync(entryPath);
    if (st.isSymbolicLink()) {
      const { escaping, target } = isSymlinkEscaping(entryPath, allowedRootReal);
      if (escaping) {
        return {
          blocked: true,
          reason: 'EXTERNAL_SYMLINK_REJECTED',
          symlinkTarget: target
        };
      }
      return {
        blocked: false,
        kind: 'symlink',
        sizeBytes: st.size || 0,
        fileCount: 1,
        nestedBlockedSymlinks: []
      };
    }
    if (!st.isDirectory()) {
      return {
        blocked: false,
        kind: 'file',
        sizeBytes: st.size || 0,
        fileCount: 1,
        nestedBlockedSymlinks: []
      };
    }

    let totalBytes = 0;
    let fileCount = 0;
    const nestedBlockedSymlinks = [];
    const stack = [entryPath];
    while (stack.length > 0) {
      const cur = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(cur);
      } catch {
        continue;
      }
      for (const name of entries) {
        const child = path.join(cur, name);
        let cst;
        try {
          cst = fs.lstatSync(child);
        } catch {
          continue;
        }
        if (cst.isSymbolicLink()) {
          const { escaping, target } = isSymlinkEscaping(child, entryPath);
          if (escaping) {
            nestedBlockedSymlinks.push({
              path: child,
              reason: 'EXTERNAL_SYMLINK_REJECTED',
              symlinkTarget: target
            });
          } else {
            fileCount += 1;
            totalBytes += cst.size || 0;
          }
        } else if (cst.isDirectory()) {
          stack.push(child);
        } else {
          fileCount += 1;
          totalBytes += cst.size || 0;
        }
      }
    }
    return {
      blocked: false,
      kind: 'directory',
      sizeBytes: totalBytes,
      fileCount,
      nestedBlockedSymlinks
    };
  }

  function listMatchingDirEntries(dirPath, regex) {
    try {
      if (!fs.existsSync(dirPath)) return [];
      return fs
        .readdirSync(dirPath)
        .filter((name) => regex.test(name))
        .sort()
        .map((name) => path.join(dirPath, name));
    } catch {
      return [];
    }
  }

  function collectCandidatePaths(mode, roots) {
    const candidates = [];

    if (mode === 'deep') {
      if (fs.existsSync(roots.appSupportClaude) || (() => { try { fs.lstatSync(roots.appSupportClaude); return true; } catch { return false; } })()) {
        candidates.push(roots.appSupportClaude);
      }
    } else {
      for (const child of STANDARD_APP_SUPPORT_CHILDREN) {
        const p = path.join(roots.appSupportClaude, child);
        try {
          fs.lstatSync(p);
          candidates.push(p);
        } catch {}
      }
    }

    candidates.push(...listMatchingDirEntries(roots.cachesDir, CACHES_PREFIX_RE));
    candidates.push(...listMatchingDirEntries(roots.httpStoragesDir, HTTP_STORAGE_RE));
    candidates.push(...listMatchingDirEntries(roots.preferencesDir, PREFS_PLIST_RE));

    const savedStatePath = path.join(roots.savedStateDir, SAVED_STATE_NAME);
    try {
      fs.lstatSync(savedStatePath);
      candidates.push(savedStatePath);
    } catch {}

    candidates.push(...listMatchingDirEntries(roots.webKitDir, WEBKIT_RE));
    candidates.push(...listMatchingDirEntries(roots.tmpReal, TMP_CLAUDE_RE));

    return candidates;
  }

  function formatDisplayPath(absPath, roots) {
    if (isSubPath(absPath, roots.homeReal)) {
      const rel = path.relative(roots.homeReal, absPath);
      return rel ? `~/${rel}` : '~';
    }
    return absPath;
  }

  function scanTargets(mode, roots) {
    const rawPaths = collectCandidatePaths(mode, roots);
    const items = [];
    const blockedItems = [];

    for (const p of rawPaths) {
      const wl = validateWhitelistedPath(p, mode, roots);
      if (!wl.allowed) {
        blockedItems.push({ path: p, displayPath: formatDisplayPath(p, roots), reason: wl.reason });
        continue;
      }
      const anc = checkAncestorChainSafe(p, wl.allowedBaseReal);
      if (!anc.safe) {
        blockedItems.push({
          path: p,
          displayPath: formatDisplayPath(p, roots),
          reason: anc.reason
        });
        continue;
      }

      let inspected;
      try {
        inspected = inspectEntrySafe(p, wl.allowedRootForSymlinks);
      } catch (e) {
        if (e?.code === 'ENOENT') continue;
        blockedItems.push({
          path: p,
          displayPath: formatDisplayPath(p, roots),
          reason: `STAT_ERROR:${e?.code || 'UNKNOWN'}`
        });
        continue;
      }

      if (inspected.blocked) {
        blockedItems.push({
          path: p,
          displayPath: formatDisplayPath(p, roots),
          category: wl.category,
          categoryLabel: wl.categoryLabel,
          reason: inspected.reason,
          symlinkTarget: inspected.symlinkTarget
        });
        continue;
      }

      if (inspected.nestedBlockedSymlinks.length > 0) {
        for (const nb of inspected.nestedBlockedSymlinks) {
          blockedItems.push({
            path: nb.path,
            displayPath: formatDisplayPath(nb.path, roots),
            category: wl.category,
            categoryLabel: wl.categoryLabel,
            reason: nb.reason,
            symlinkTarget: nb.symlinkTarget
          });
        }
      }

      items.push({
        path: p,
        displayPath: formatDisplayPath(p, roots),
        category: wl.category,
        categoryLabel: wl.categoryLabel,
        kind: inspected.kind,
        sizeBytes: inspected.sizeBytes,
        fileCount: inspected.fileCount,
        hasNestedBlockedSymlinks: inspected.nestedBlockedSymlinks.length > 0
      });
    }

    const totalBytes = items.reduce((acc, it) => acc + (it.sizeBytes || 0), 0);
    const totalFiles = items.reduce((acc, it) => acc + (it.fileCount || 0), 0);
    return { items, blockedItems, totalBytes, totalFiles };
  }

  // 安全递归拷贝（全程 lstat，绝不跟随指向外部的软链接；对白名单内实文件强制保留内容）
  async function safeCopyEntry(srcPath, dstPath, allowedRootReal) {
    const st = await fsp.lstat(srcPath);
    if (st.isSymbolicLink()) {
      const { escaping } = isSymlinkEscaping(srcPath, allowedRootReal);
      if (escaping) {
        return { skippedExternalSymlink: true };
      }
      const linkTarget = await fsp.readlink(srcPath);
      await fsp.symlink(linkTarget, dstPath);
      return { copied: true };
    }
    if (!st.isDirectory()) {
      await fsp.mkdir(path.dirname(dstPath), { recursive: true, mode: 0o700 });
      await fsp.copyFile(srcPath, dstPath);
      try {
        await fsp.chmod(dstPath, 0o600);
      } catch {}
      return { copied: true };
    }

    await fsp.mkdir(dstPath, { recursive: true, mode: 0o700 });
    const entries = await fsp.readdir(srcPath);
    for (const name of entries) {
      const childSrc = path.join(srcPath, name);
      const childDst = path.join(dstPath, name);
      await safeCopyEntry(childSrc, childDst, allowedRootReal);
    }
    return { copied: true };
  }

  // 安全递归删除（全程 lstat，绝不跟随且绝不删除指向外部的软链接及其父目录，保障外部目标 100% 完好）
  async function safeRemoveEntry(targetPath, allowedRootReal, skippedExternal = []) {
    let st;
    try {
      st = await fsp.lstat(targetPath);
    } catch (e) {
      if (e?.code === 'ENOENT') return { removed: true, preservedExternal: false };
      throw e;
    }

    if (st.isSymbolicLink()) {
      const { escaping, target } = isSymlinkEscaping(targetPath, allowedRootReal);
      if (escaping) {
        skippedExternal.push({ path: targetPath, reason: 'EXTERNAL_SYMLINK_REJECTED', symlinkTarget: target });
        return { removed: false, preservedExternal: true };
      }
      await fsp.unlink(targetPath);
      return { removed: true, preservedExternal: false };
    }

    if (!st.isDirectory()) {
      await fsp.unlink(targetPath);
      return { removed: true, preservedExternal: false };
    }

    let keptChild = false;
    const entries = await fsp.readdir(targetPath);
    for (const name of entries) {
      const child = path.join(targetPath, name);
      const res = await safeRemoveEntry(child, allowedRootReal, skippedExternal);
      if (res.preservedExternal) keptChild = true;
    }

    if (keptChild) {
      // 目录下保留了被拒绝的外部软链，不删父目录，防止间接删掉或破坏软链
      return { removed: false, preservedExternal: true };
    }
    await fsp.rmdir(targetPath);
    return { removed: true, preservedExternal: false };
  }

  // 安全递归还原（从隔离备份恢复回原路径）
  async function safeCopyRestore(srcPath, dstPath) {
    const st = await fsp.lstat(srcPath);
    if (st.isSymbolicLink()) {
      const linkTarget = await fsp.readlink(srcPath);
      await fsp.mkdir(path.dirname(dstPath), { recursive: true });
      await fsp.symlink(linkTarget, dstPath);
      return;
    }
    if (!st.isDirectory()) {
      await fsp.mkdir(path.dirname(dstPath), { recursive: true });
      await fsp.copyFile(srcPath, dstPath);
      return;
    }
    await fsp.mkdir(dstPath, { recursive: true });
    const entries = await fsp.readdir(srcPath);
    for (const name of entries) {
      await safeCopyRestore(path.join(srcPath, name), path.join(dstPath, name));
    }
  }

  async function writeJsonAtomic0600(filePath, obj) {
    const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    const body = JSON.stringify(obj, null, 2) + '\n';
    await fsp.writeFile(tmp, body, { encoding: 'utf8', mode: 0o600 });
    await fsp.chmod(tmp, 0o600);
    await fsp.rename(tmp, filePath);
    await fsp.chmod(filePath, 0o600);
  }

  function pruneExpiredPreviews(curNow) {
    for (const [id, rec] of previews.entries()) {
      if (rec.expiresAt <= curNow || rec.consumed) previews.delete(id);
    }
    while (previews.size >= MAX_PREVIEW_STORE) {
      const oldestKey = previews.keys().next().value;
      if (!oldestKey) break;
      previews.delete(oldestKey);
    }
  }

  async function listBackupsInternal(roots) {
    if (!fs.existsSync(roots.backupsDir)) return [];
    let dirs = [];
    try {
      dirs = await fsp.readdir(roots.backupsDir);
    } catch {
      return [];
    }
    const list = [];
    for (const name of dirs) {
      if (!name.startsWith('claude-clean-')) continue;
      const manifestPath = path.join(roots.backupsDir, name, 'manifest.json');
      try {
        const raw = await fsp.readFile(manifestPath, 'utf8');
        const m = JSON.parse(raw);
        if (!m || !m.snapshotId || !Array.isArray(m.entries)) continue;
        if (m.status !== 'completed' && m.status !== 'partial') continue;
        list.push({
          snapshotId: m.snapshotId,
          dirName: name,
          createdAt: m.createdAt,
          createdAtMs: m.createdAtMs || Date.parse(m.createdAt) || 0,
          mode: m.mode || 'standard',
          itemCount: m.entries.length,
          totalBytes: m.totalBytes || 0,
          keychainClearedCount: Array.isArray(m.keychainRemoved) ? m.keychainRemoved.length : 0,
          restoredAt: m.restoredAt || null,
          status: m.status
        });
      } catch {}
    }
    list.sort((a, b) => b.createdAtMs - a.createdAtMs);
    return list;
  }

  async function getStatus() {
    assertAllowedRuntime('getStatus');
    const roots = resolveRoots();
    const [pids, backups] = await Promise.all([
      proc.findClaudeDesktopPids(),
      listBackupsInternal(roots)
    ]);
    return {
      ok: true,
      claudeRunning: { running: pids.length > 0, pids },
      latestBackup: backups[0] || null,
      backups: backups.slice(0, 8),
      webNotice: WEB_CLEAN_NOTICE
    };
  }

  async function previewClean({ mode = 'standard', includeKeychain = false } = {}) {
    assertAllowedRuntime('previewClean');
    const normMode = mode === 'deep' ? 'deep' : mode === 'standard' ? 'standard' : null;
    if (!normMode) {
      throw makeHttpError('无效的清理档位，仅支持 standard 或 deep', 400, 'INVALID_CLEAN_MODE');
    }
    // 钥匙串清理仅允许深度重置档且由用户显式勾选
    const wantKeychain = normMode === 'deep' && Boolean(includeKeychain);
    const roots = resolveRoots();
    const curNow = now();
    pruneExpiredPreviews(curNow);

    const { items, blockedItems, totalBytes, totalFiles } = scanTargets(normMode, roots);
    const pids = await proc.findClaudeDesktopPids();
    const keychainItems = wantKeychain ? await kc.listClaudeItems() : [];

    const previewId = crypto.randomBytes(16).toString('hex');
    const expiresAt = curNow + PREVIEW_TTL_MS;
    previews.set(previewId, {
      previewId,
      mode: normMode,
      includeKeychain: wantKeychain,
      createdAtMs: curNow,
      expiresAt,
      consumed: false,
      items: items.map((x) => ({ ...x })),
      keychainItems: keychainItems.map((x) => ({ ...x }))
    });

    return {
      ok: true,
      previewId,
      mode: normMode,
      includeKeychain: wantKeychain,
      createdAt: new Date(curNow).toISOString(),
      expiresAt,
      ttlSec: Math.round(PREVIEW_TTL_MS / 1000),
      claudeRunning: { running: pids.length > 0, pids },
      items,
      blockedItems,
      keychainItems,
      totalItems: items.length,
      totalFiles,
      totalBytes,
      webNotice: WEB_CLEAN_NOTICE
    };
  }

  async function executeClean({
    previewId,
    autoQuitClaude = true,
    confirmKeychain = false
  } = {}) {
    assertAllowedRuntime('executeClean');
    return serializeCleanerOp(async () => {
      if (typeof previewId !== 'string' || !previewId.trim()) {
        throw makeHttpError('缺少有效的预览确认凭证（previewId），请先执行预览扫描', 400, 'INVALID_PREVIEW_ID');
      }
      const curNow = now();
      const preview = previews.get(previewId);
      if (!preview || preview.consumed || preview.expiresAt <= curNow) {
        if (preview) previews.delete(previewId);
        throw makeHttpError('预览凭证已失效、过期或已被使用，请重新扫描预览', 400, 'INVALID_PREVIEW_ID');
      }

      if (preview.includeKeychain && confirmKeychain !== true) {
        throw makeHttpError(
          '勾选钥匙串清理时必须完成二次确认（confirmKeychain=true）',
          400,
          'KEYCHAIN_CONFIRM_REQUIRED'
        );
      }

      // 1. 清理前安全退出 Claude.app，避免文件锁损坏数据
      const runningPids = await proc.findClaudeDesktopPids();
      let quitInfo = { needed: false, exitedPids: [] };
      if (runningPids.length > 0) {
        if (!autoQuitClaude) {
          throw makeHttpError(
            '检测到 Claude.app 正在运行，请先退出或允许温和退出后再执行清理',
            409,
            'CLAUDE_APP_RUNNING',
            { pids: runningPids }
          );
        }
        const quitRes = await proc.gracefulQuitClaude(quitTimeoutMs);
        if (!quitRes.ok) {
          throw makeHttpError(
            'Claude.app 在限定时间内未完全退出，已中止清理（未删除任何文件）',
            409,
            'CLAUDE_QUIT_TIMEOUT',
            { remainingPids: quitRes.remainingPids || [] }
          );
        }
        quitInfo = { needed: true, exitedPids: quitRes.exitedPids || runningPids };
      }

      // 消费一次性 previewId（进入备份执行后绝不可重放）
      preview.consumed = true;
      previews.delete(previewId);

      const roots = resolveRoots();
      const shortId = crypto.randomBytes(3).toString('hex');
      const snapshotId = `claude-clean-${formatStamp(curNow)}-${shortId}`;
      const snapshotDir = path.join(roots.backupsDir, snapshotId);
      const payloadDir = path.join(snapshotDir, 'payload');
      const manifestPath = path.join(snapshotDir, 'manifest.json');

      // 2. 执行前逐项实时白名单 + 符号链接复检，构建待备份列表
      const verifiedItems = [];
      const blockedAtExec = [];

      for (const item of preview.items) {
        const wl = validateWhitelistedPath(item.path, preview.mode, roots);
        if (!wl.allowed) {
          blockedAtExec.push({ path: item.path, reason: wl.reason });
          continue;
        }
        const anc = checkAncestorChainSafe(item.path, wl.allowedBaseReal);
        if (!anc.safe) {
          blockedAtExec.push({ path: item.path, reason: anc.reason });
          continue;
        }
        let st;
        try {
          st = fs.lstatSync(item.path);
        } catch (e) {
          if (e?.code === 'ENOENT') continue;
          blockedAtExec.push({ path: item.path, reason: `STAT_ERROR:${e?.code || 'UNKNOWN'}` });
          continue;
        }
        if (st.isSymbolicLink()) {
          const { escaping, target } = isSymlinkEscaping(item.path, wl.allowedRootForSymlinks);
          if (escaping) {
            blockedAtExec.push({
              path: item.path,
              reason: 'EXTERNAL_SYMLINK_REJECTED',
              symlinkTarget: target
            });
            continue;
          }
        }
        verifiedItems.push({ ...item, wl });
      }

      // 3. 强制先备份后清理：任一备份步骤失败则立刻中止，绝不删除任何原文件
      const manifestEntries = [];
      let totalBackupBytes = 0;

      if (verifiedItems.length > 0 || preview.keychainItems.length > 0) {
        try {
          await fsp.mkdir(roots.backupsDir, { recursive: true, mode: 0o700 });
          await fsp.chmod(roots.backupsDir, 0o700);
          await fsp.mkdir(snapshotDir, { recursive: true, mode: 0o700 });
          await fsp.chmod(snapshotDir, 0o700);
          await fsp.mkdir(payloadDir, { recursive: true, mode: 0o700 });
          await fsp.chmod(payloadDir, 0o700);

          for (let idx = 0; idx < verifiedItems.length; idx++) {
            const it = verifiedItems[idx];
            const entryId = String(idx).padStart(4, '0');
            const backupRelPath = path.join('payload', entryId);
            const backupAbsPath = path.join(snapshotDir, backupRelPath);

            const copyRes = await safeCopyEntry(it.path, backupAbsPath, it.wl.allowedRootForSymlinks);
            if (copyRes.skippedExternalSymlink) {
              blockedAtExec.push({ path: it.path, reason: 'EXTERNAL_SYMLINK_REJECTED' });
              continue;
            }
            manifestEntries.push({
              id: entryId,
              originalPath: it.path,
              displayPath: it.displayPath,
              backupRelPath,
              category: it.category,
              kind: it.kind,
              sizeBytes: it.sizeBytes || 0
            });
            totalBackupBytes += it.sizeBytes || 0;
          }

          await writeJsonAtomic0600(manifestPath, {
            version: 1,
            snapshotId,
            createdAt: new Date(curNow).toISOString(),
            createdAtMs: curNow,
            mode: preview.mode,
            includeKeychain: preview.includeKeychain,
            totalBytes: totalBackupBytes,
            status: 'backed_up',
            entries: manifestEntries,
            keychainRemoved: [],
            blockedAtExec,
            restoredAt: null
          });
        } catch (err) {
          throw makeHttpError(
            `备份阶段失败，已中止清理且未删除任何原文件：${err?.message || err}`,
            500,
            'BACKUP_FAILED',
            { snapshotId }
          );
        }
      }

      // 4. 备份确认成功后，逐项安全删除原路径
      const deletedPaths = [];
      const failedDeletes = [];
      const skippedExternalDuringDelete = [];

      for (const entry of manifestEntries) {
        const wl = validateWhitelistedPath(entry.originalPath, preview.mode, roots);
        if (!wl.allowed) {
          blockedAtExec.push({ path: entry.originalPath, reason: wl.reason });
          continue;
        }
        try {
          const rmRes = await safeRemoveEntry(
            entry.originalPath,
            wl.allowedRootForSymlinks,
            skippedExternalDuringDelete
          );
          if (rmRes.removed) {
            deletedPaths.push(entry.originalPath);
          }
        } catch (err) {
          failedDeletes.push({ path: entry.originalPath, error: err?.message || String(err) });
        }
      }

      // 5. 钥匙串清理（仅在深度重置 + 显式勾选 + 二次确认时执行，仅删白名单元数据项）
      const keychainRemoved = [];
      const keychainFailed = [];
      if (preview.includeKeychain && confirmKeychain === true) {
        for (const kItem of preview.keychainItems) {
          if (kItem.itemClass !== 'genp' || !isAllowedClaudeKeychainService(kItem.service)) {
            continue;
          }
          try {
            await kc.deleteItem(kItem);
            keychainRemoved.push({
              itemClass: kItem.itemClass,
              service: kItem.service,
              account: kItem.account || ''
            });
          } catch (err) {
            keychainFailed.push({
              service: kItem.service,
              account: kItem.account || '',
              error: err?.message || String(err)
            });
          }
        }
      }

      const finalStatus = failedDeletes.length > 0 || keychainFailed.length > 0 ? 'partial' : 'completed';
      if (manifestEntries.length > 0 || keychainRemoved.length > 0) {
        try {
          await writeJsonAtomic0600(manifestPath, {
            version: 1,
            snapshotId,
            createdAt: new Date(curNow).toISOString(),
            createdAtMs: curNow,
            mode: preview.mode,
            includeKeychain: preview.includeKeychain,
            totalBytes: totalBackupBytes,
            status: finalStatus,
            entries: manifestEntries,
            deletedCount: deletedPaths.length,
            failedDeletes,
            keychainRemoved,
            keychainFailed,
            blockedAtExec: [...blockedAtExec, ...skippedExternalDuringDelete],
            restoredAt: null
          });
        } catch {}
      }

      const backups = await listBackupsInternal(roots);
      return {
        ok: true,
        status: finalStatus,
        snapshotId: manifestEntries.length > 0 || keychainRemoved.length > 0 ? snapshotId : null,
        backupDir: manifestEntries.length > 0 || keychainRemoved.length > 0 ? snapshotDir : null,
        mode: preview.mode,
        quitInfo,
        backedUpCount: manifestEntries.length,
        deletedCount: deletedPaths.length,
        deletedBytes: totalBackupBytes,
        failedDeletes,
        blockedItems: [...blockedAtExec, ...skippedExternalDuringDelete],
        keychainRemoved,
        keychainFailed,
        latestBackup: backups[0] || null,
        webNotice: WEB_CLEAN_NOTICE
      };
    });
  }

  async function restoreBackup({ snapshotId = null, autoQuitClaude = true } = {}) {
    assertAllowedRuntime('restoreBackup');
    return serializeCleanerOp(async () => {
      const roots = resolveRoots();
      const backups = await listBackupsInternal(roots);
      if (backups.length === 0) {
        throw makeHttpError('未找到可恢复的清理备份快照', 404, 'NO_BACKUP_FOUND');
      }

      let chosen = backups[0];
      if (snapshotId) {
        if (typeof snapshotId !== 'string' || !/^claude-clean-[A-Za-z0-9._-]+$/.test(snapshotId)) {
          throw makeHttpError('非法的备份快照编号', 400, 'INVALID_SNAPSHOT_ID');
        }
        chosen = backups.find((b) => b.snapshotId === snapshotId);
        if (!chosen) {
          throw makeHttpError(`未找到指定的备份快照：${snapshotId}`, 404, 'BACKUP_NOT_FOUND');
        }
      }

      const snapshotDir = path.join(roots.backupsDir, chosen.dirName);
      const manifestPath = path.join(snapshotDir, 'manifest.json');
      const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
      if (!manifest || !Array.isArray(manifest.entries)) {
        throw makeHttpError('备份快照元数据损坏，无法恢复', 500, 'INVALID_BACKUP_MANIFEST');
      }

      // 恢复前同样确认 Claude.app 处于退出状态
      const runningPids = await proc.findClaudeDesktopPids();
      if (runningPids.length > 0) {
        if (!autoQuitClaude) {
          throw makeHttpError(
            '检测到 Claude.app 正在运行，请先退出后再恢复快照',
            409,
            'CLAUDE_APP_RUNNING',
            { pids: runningPids }
          );
        }
        const quitRes = await proc.gracefulQuitClaude(quitTimeoutMs);
        if (!quitRes.ok) {
          throw makeHttpError(
            'Claude.app 未能及时退出，已中止恢复操作',
            409,
            'CLAUDE_QUIT_TIMEOUT',
            { remainingPids: quitRes.remainingPids || [] }
          );
        }
      }

      const restoredPaths = [];
      const failedRestores = [];
      const blockedRestores = [];

      for (const entry of manifest.entries) {
        const wl = validateWhitelistedPath(entry.originalPath, 'any', roots);
        if (!wl.allowed) {
          blockedRestores.push({ path: entry.originalPath, reason: wl.reason });
          continue;
        }
        const anc = checkAncestorChainSafe(entry.originalPath, wl.allowedBaseReal);
        if (!anc.safe) {
          blockedRestores.push({ path: entry.originalPath, reason: anc.reason });
          continue;
        }

        const backupSrc = path.resolve(snapshotDir, entry.backupRelPath);
        if (!isSubPath(backupSrc, path.join(snapshotDir, 'payload')) || !fs.existsSync(backupSrc)) {
          failedRestores.push({ path: entry.originalPath, error: 'BACKUP_PAYLOAD_MISSING' });
          continue;
        }

        try {
          // 若原位已有残留，仅对非外部软链安全清除后再原路写回
          let existingSt = null;
          try {
            existingSt = await fsp.lstat(entry.originalPath);
          } catch {}
          if (existingSt) {
            if (existingSt.isSymbolicLink()) {
              const { escaping } = isSymlinkEscaping(entry.originalPath, wl.allowedRootForSymlinks);
              if (escaping) {
                blockedRestores.push({ path: entry.originalPath, reason: 'EXTERNAL_SYMLINK_REJECTED' });
                continue;
              }
            }
            const skipped = [];
            await safeRemoveEntry(entry.originalPath, wl.allowedRootForSymlinks, skipped);
            if (skipped.length > 0) {
              blockedRestores.push(...skipped);
              continue;
            }
          }

          await safeCopyRestore(backupSrc, entry.originalPath);
          restoredPaths.push(entry.originalPath);
        } catch (err) {
          failedRestores.push({ path: entry.originalPath, error: err?.message || String(err) });
        }
      }

      const restoredAt = new Date(now()).toISOString();
      manifest.restoredAt = restoredAt;
      try {
        await writeJsonAtomic0600(manifestPath, manifest);
      } catch {}

      return {
        ok: failedRestores.length === 0 && blockedRestores.length === 0,
        snapshotId: manifest.snapshotId,
        mode: manifest.mode,
        restoredCount: restoredPaths.length,
        restoredPaths,
        failedRestores,
        blockedRestores,
        restoredAt,
        keychainNote:
          Array.isArray(manifest.keychainRemoved) && manifest.keychainRemoved.length > 0
            ? '注：上次清理曾移除 Claude 钥匙串凭据，钥匙串项不会明文备份，下次打开 Claude.app 重新登录时会自动重新生成。'
            : ''
      };
    });
  }

  return {
    getStatus,
    previewClean,
    executeClean,
    restoreBackup,
    listBackups: async () => {
      assertAllowedRuntime('listBackups');
      return listBackupsInternal(resolveRoots());
    }
  };
}
