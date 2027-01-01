import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeQuotaMap } from './quota.mjs';

const LOCK_STALE_MS = 15_000;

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

/**
 * Read cached quota data if present and within maxStaleSeconds.
 */
export function readQuotaCache(options = {}) {
  const {
    ttlSeconds = 60,
    maxStaleSeconds = 300,
    nowMs = Date.now(),
    env = process.env,
  } = options;

  const filePath = getCacheFilePath(env);
  try {
    if (!fs.existsSync(filePath)) return { quota: null, stale: true };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !parsed.quota) {
      return { quota: null, stale: true };
    }
    const ageMs = nowMs - parsed.fetchedAt;
    if (ageMs > maxStaleSeconds * 1000) {
      return { quota: null, stale: true };
    }
    return {
      quota: parsed.quota,
      stale: ageMs > ttlSeconds * 1000,
      fetchedAt: parsed.fetchedAt,
    };
  } catch {
    return { quota: null, stale: true };
  }
}

export function writeQuotaCache(quotaMap, env = process.env, nowMs = Date.now()) {
  const dir = getCacheDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const target = getCacheFilePath(env);
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ fetchedAt: nowMs, quota: quotaMap }), 'utf8');
  fs.renameSync(tmp, target);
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
 * Spawn a detached background refresh of `agy-bar --refresh-cache` so the
 * statusLine command never blocks agy's 5-second timeout.
 */
export function triggerBackgroundRefresh(binScriptPath, env = process.env, nowMs = Date.now()) {
  try {
    const dir = getCacheDir(env);
    fs.mkdirSync(dir, { recursive: true });
    const lockPath = getLockFilePath(env);

    if (fs.existsSync(lockPath)) {
      const stat = fs.statSync(lockPath);
      if (nowMs - stat.mtimeMs < LOCK_STALE_MS) {
        return false; // Already refreshing
      }
    }

    fs.writeFileSync(lockPath, String(process.pid), 'utf8');

    const child = spawn(process.execPath, [binScriptPath, '--refresh-cache'], {
      detached: true,
      stdio: 'ignore',
      env,
    });
    child.unref();
    return true;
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
