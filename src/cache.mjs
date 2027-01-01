import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeQuotaMap } from './quota.mjs';

export const LOCK_STALE_MS = 15_000;
export const DEFAULT_FAILURE_BACKOFF_SECONDS = 30;

export function getCacheDir(env = process.env) {
  const base = env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'agy-bar');
}

export function getCacheFilePath(env = process.env) {
  return path.join(getCacheDir(env), 'quota-cache.json');
}

function getLockFilePath(env = process.env) {
  return path.join(getCacheDir(env), 'refresh.lock');
}

export function atomicWriteJson(filePath, payload) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const rand = crypto.randomBytes(6).toString('hex');
  const tmp = `${filePath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

/**
 * Read cached quota data if present and within maxStaleSeconds.
 * Respects failure backoff timestamps so repeated errors never trigger a fork storm.
 */
export function readQuotaCache(options = {}) {
  const {
    ttlSeconds = 60,
    maxStaleSeconds = 300,
    failureBackoffSeconds = DEFAULT_FAILURE_BACKOFF_SECONDS,
    nowMs = Date.now(),
    env = process.env,
  } = options;

  const filePath = getCacheFilePath(env);
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { quota: null, stale: true };
    }

    const inFailureBackoff =
      typeof parsed.failedAt === 'number' &&
      Number.isFinite(parsed.failedAt) &&
      nowMs - parsed.failedAt >= 0 &&
      nowMs - parsed.failedAt < failureBackoffSeconds * 1000;

    if (typeof parsed.fetchedAt !== 'number' || !parsed.quota) {
      return { quota: null, stale: !inFailureBackoff, failedAt: parsed.failedAt ?? null };
    }

    const ageMs = nowMs - parsed.fetchedAt;
    if (ageMs > maxStaleSeconds * 1000) {
      return { quota: null, stale: !inFailureBackoff, failedAt: parsed.failedAt ?? null };
    }

    return {
      quota: parsed.quota,
      stale: !inFailureBackoff && ageMs > ttlSeconds * 1000,
      fetchedAt: parsed.fetchedAt,
      failedAt: parsed.failedAt ?? null,
    };
  } catch {
    return { quota: null, stale: true };
  }
}

export function writeQuotaCache(quotaMap, env = process.env, nowMs = Date.now()) {
  const target = getCacheFilePath(env);
  atomicWriteJson(target, { fetchedAt: nowMs, quota: quotaMap });
}

/**
 * Record a refresh failure timestamp while preserving any existing cached quota
 * so callers back off instead of respawning background refreshes on every tick.
 */
export function recordRefreshFailure(env = process.env, nowMs = Date.now()) {
  const target = getCacheFilePath(env);
  let existing = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed;
    }
  } catch {
    // No readable existing cache
  }
  try {
    atomicWriteJson(target, {
      fetchedAt: typeof existing.fetchedAt === 'number' ? existing.fetchedAt : null,
      quota: existing.quota ?? null,
      failedAt: nowMs,
    });
  } catch {
    // Ignore cache write errors in background worker
  }
}

/**
 * Synchronously fetch live quota via `agy usage --json` (used for preview/live/refresh worker).
 */
export function fetchLiveUsage(timeoutMs = 8000) {
  const stdout = execFileSync('agy', ['usage', '--json'], {
    encoding: 'utf8',
    timeout: timeoutMs,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const parsed = JSON.parse(stdout);
  return {
    raw: parsed,
    quota: normalizeQuotaMap(parsed),
  };
}

/**
 * Acquire an exclusive lockfile atomically (with stale-lock recovery).
 */
export function acquireRefreshLock(env = process.env, nowMs = Date.now(), staleMs = LOCK_STALE_MS) {
  const dir = getCacheDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockPath = getLockFilePath(env);

  let fd = null;
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600);
  } catch (err) {
    if (err?.code !== 'EEXIST') return false;
    try {
      const stat = fs.statSync(lockPath);
      if (nowMs - stat.mtimeMs < staleMs) {
        return false; // Already refreshing
      }
      const stalePath = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      fs.renameSync(lockPath, stalePath);
      try {
        fs.unlinkSync(stalePath);
      } catch {
        // Ignore cleanup failure
      }
      fd = fs.openSync(lockPath, 'wx', 0o600);
    } catch {
      return false; // Lost race to another process or cannot recover lock
    }
  }

  try {
    fs.writeSync(fd, String(process.pid));
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/**
 * Spawn a detached background refresh of `agy-bar --refresh-cache` so the
 * statusLine command never blocks agy's 5-second timeout.
 */
export function triggerBackgroundRefresh(binScriptPath, env = process.env, nowMs = Date.now()) {
  try {
    if (!acquireRefreshLock(env, nowMs)) {
      return false;
    }

    try {
      const child = spawn(process.execPath, [binScriptPath, '--refresh-cache'], {
        detached: true,
        stdio: 'ignore',
        env,
      });
      child.unref();
      return true;
    } catch {
      clearRefreshLock(env);
      return false;
    }
  } catch {
    return false;
  }
}

export function clearRefreshLock(env = process.env) {
  try {
    fs.unlinkSync(getLockFilePath(env));
  } catch {
    // Ignore
  }
}
