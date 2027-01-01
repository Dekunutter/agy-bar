import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  acquireRefreshLock,
  clearRefreshLock,
  getCacheFilePath,
  readQuotaCache,
  recordRefreshFailure,
  writeQuotaCache,
} from '../src/cache.mjs';
import { resolveInstalledCommand, shellQuote } from '../src/cli.mjs';
import { loadConfig } from '../src/config.mjs';
import { renderStatusLine, sanitizeText } from '../src/format.mjs';
import { normalizeQuotaMap, selectFiveHourBucket } from '../src/quota.mjs';
import { installStatusLine } from '../src/settings.mjs';

test('sanitizeText and renderStatusLine strip ANSI/OSC escapes and control chars from untrusted fields', () => {
  const oscClipboard = '\x1b]52;c;cHduZWQ=\x07';
  const oscTitle = '\x1b]0;evil-title\x1b\\';
  const csiRed = '\x1b[31m';
  const payload = {
    model: {
      id: 'evil-id',
      display_name: `Gemini ${oscClipboard}Neon${csiRed}\n\r(High)`,
      effort: `high${oscTitle}\x07`,
    },
    cycle_mode: `custom${oscClipboard}\nmode`,
    context_window: { used_percentage: 20 },
    quota: { 'gemini-5h': { remaining_fraction: 0.8, reset_in_seconds: 3600 } },
  };

  assert.equal(sanitizeText(`hello${oscClipboard}\r\nworld`), 'hello world');

  const rendered = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 100 });
  assert.equal(rendered.includes('\x1b'), false);
  assert.equal(rendered.includes('\x07'), false);
  assert.equal(rendered.includes('\n'), false);
  assert.equal(rendered.includes('\r'), false);
  assert.match(rendered, /^Neon │ high │ custom mode\s{2,}ctx/);
});

test('shellQuote and resolveInstalledCommand safely quote fallback paths with spaces and metacharacters', () => {
  assert.equal(shellQuote('/usr/local/bin/agy-bar', 'darwin'), '/usr/local/bin/agy-bar');
  assert.equal(
    shellQuote("/Users/Jane Doe/o'hare/$bad;cmd/agy-bar.mjs", 'darwin'),
    "'/Users/Jane Doe/o'\\''hare/$bad;cmd/agy-bar.mjs'",
  );
  assert.equal(
    resolveInstalledCommand(null, {
      env: { PATH: '' },
      platform: 'darwin',
      scriptPath: '/Users/Jane Doe/agy-bar/bin/agy-bar.mjs',
    }),
    "'/Users/Jane Doe/agy-bar/bin/agy-bar.mjs'",
  );
  assert.equal(
    resolveInstalledCommand(null, {
      env: { PATH: '' },
      platform: 'win32',
      scriptPath: 'C:\\Users\\Jane Doe\\agy-bar\\bin\\agy-bar.mjs',
    }),
    'node "C:\\\\Users\\\\Jane Doe\\\\agy-bar\\\\bin\\\\agy-bar.mjs"',
  );
});

test('acquireRefreshLock is atomic and recovers stale locks cleanly', () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-lock-'));
  const env = { XDG_CACHE_HOME: tmpCache };
  try {
    const now = Date.now();
    assert.equal(acquireRefreshLock(env, now, 15_000), true);
    // Second concurrent attempt must fail while fresh
    assert.equal(acquireRefreshLock(env, now + 1000, 15_000), false);
    // Once past stale threshold, lock is recovered
    assert.equal(acquireRefreshLock(env, now + 20_000, 15_000), true);
    clearRefreshLock(env);
    assert.equal(acquireRefreshLock(env, now + 20_000, 15_000), true);
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

test('recordRefreshFailure preserves cached quota and suppresses refresh storms during backoff', () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-backoff-'));
  const env = { XDG_CACHE_HOME: tmpCache };
  try {
    const t0 = 1_000_000;
    writeQuotaCache({ 'gemini-5h': { remaining_fraction: 0.7 } }, env, t0);

    // Cache file should be owner-only (0600) on POSIX
    if (process.platform !== 'win32') {
      const mode = fs.statSync(getCacheFilePath(env)).mode & 0o777;
      assert.equal(mode, 0o600);
    }

    // Cache becomes stale at t0 + 120s, refresh fails at t0 + 120s
    const tFail = t0 + 120_000;
    recordRefreshFailure(env, tFail);

    // 5 seconds later: still returns cached quota, but stale is false (in backoff)
    const duringBackoff = readQuotaCache({
      env,
      nowMs: tFail + 5_000,
      ttlSeconds: 60,
      maxStaleSeconds: 300,
      failureBackoffSeconds: 30,
    });
    assert.equal(duringBackoff.quota['gemini-5h'].remaining_fraction, 0.7);
    assert.equal(duringBackoff.stale, false);

    // After 35 seconds: backoff expired, stale becomes true again
    const afterBackoff = readQuotaCache({
      env,
      nowMs: tFail + 35_000,
      ttlSeconds: 60,
      maxStaleSeconds: 300,
      failureBackoffSeconds: 30,
    });
    assert.equal(afterBackoff.stale, true);

    // Also test failure with no prior quota at all
    const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-backoff-empty-'));
    try {
      const emptyEnv = { XDG_CACHE_HOME: tmpEmpty };
      recordRefreshFailure(emptyEnv, tFail);
      const res = readQuotaCache({ env: emptyEnv, nowMs: tFail + 5_000, failureBackoffSeconds: 30 });
      assert.equal(res.quota, null);
      assert.equal(res.stale, false);
    } finally {
      fs.rmSync(tmpEmpty, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

test('installStatusLine preserves existing padding and sets 0600 permissions on settings and backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-perms-'));
  const settingsPath = path.join(tmpDir, 'settings.json');
  try {
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ statusLine: { type: 'command', command: 'old', padding: 2 } }, null, 2),
      { mode: 0o644 },
    );

    const result = installStatusLine('agy-bar', { settingsPath });
    assert.equal(result.statusLine.padding, 2);

    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);
      assert.equal(fs.statSync(result.backupPath).mode & 0o777, 0o600);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('loadConfig and renderStatusLine clamp extreme config bar widths safely', () => {
  const tmpCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-cfg-'));
  try {
    const cfgDir = path.join(tmpCfg, 'agy-bar');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(
      path.join(cfgDir, 'config.json'),
      JSON.stringify({
        contextBarWidth: 1_000_000,
        quotaBarWidth: -50,
        rightMargin: 999,
        cacheTtlSeconds: -10,
        failureBackoffSeconds: 0,
      }),
    );

    const cfg = loadConfig({}, { XDG_CONFIG_HOME: tmpCfg });
    assert.equal(cfg.contextBarWidth, 40);
    assert.equal(cfg.quotaBarWidth, 1);
    assert.equal(cfg.rightMargin, 40);
    assert.equal(cfg.cacheTtlSeconds, 5);
    assert.equal(cfg.failureBackoffSeconds, 5);

    // Direct renderStatusLine call with unvalidated config also clamps safely
    const line = renderStatusLine(
      { model: { display_name: 'Gemini Neon' }, context_window: { used_percentage: 50 } },
      { config: { noColor: true, contextBarWidth: 999999, quotaBarWidth: -5 }, widthOverride: 100 },
    );
    assert.ok(line.length <= 100);
  } finally {
    fs.rmSync(tmpCfg, { recursive: true, force: true });
  }
});

test('normalizeQuotaMap and selectFiveHourBucket ignore non-quota payloads and prototype keys', () => {
  assert.deepEqual(
    normalizeQuotaMap({ model: { display_name: 'Gemini Neon' }, context_window: { used_percentage: 10 } }),
    {},
  );
  assert.equal(
    selectFiveHourBucket({}, { display_name: 'Gemini Neon', quota_bucket: 'constructor' }),
    null,
  );
  assert.equal(
    selectFiveHourBucket({}, { display_name: 'Gemini Neon', quota_bucket: '__proto__' }),
    null,
  );
});
