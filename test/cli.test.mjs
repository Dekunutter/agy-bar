import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BIN = path.resolve(__dirname, '..', 'bin', 'agy-bar.mjs');

test('CLI renders statusLine JSON piped on stdin and exits 0', () => {
  const input = JSON.stringify({
    model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high' },
    cycle_mode: 'auto',
    context_window: { used_percentage: 14.2, current_usage: { input_tokens: 149000 } },
    quota: {
      'gemini-5h': { remaining_fraction: 0.84, reset_in_seconds: 5700 },
    },
    terminal_width: 105,
  });

  const res = spawnSync(process.execPath, [BIN, '--no-color'], {
    input,
    encoding: 'utf8',
    env: { ...process.env, AGY_BAR_NO_FALLBACK: '1' },
  });

  assert.equal(res.status, 0);
  const out = res.stdout.replace(/\r?\n$/, '');
  assert.equal(out.length, 103); // 105 - default rightMargin (2)
  assert.match(out, /^ctx █⠅░░░░░░ 14% \(149k\) │ 5h █⡷░░░░┆░░░ 16% ↺1h35m ▼-52%\s{2,}auto │ Neon │ high$/);

  const modelLeftRes = spawnSync(process.execPath, [BIN, '--no-color', '--layout', 'model-left'], {
    input,
    encoding: 'utf8',
    env: { ...process.env, AGY_BAR_NO_FALLBACK: '1' },
  });
  assert.equal(modelLeftRes.status, 0);
  assert.match(
    modelLeftRes.stdout.replace(/\r?\n$/, ''),
    /^Neon │ high │ auto\s{2,}ctx █⠅░░░░░░ 14% \(149k\) │ 5h █⡷░░░░┆░░░ 16% ↺1h35m ▼-52%$/,
  );

  const smoothRes = spawnSync(process.execPath, [BIN, '--no-color', '--bar-style', 'smooth'], {
    input,
    encoding: 'utf8',
    env: { ...process.env, AGY_BAR_NO_FALLBACK: '1' },
  });
  assert.equal(smoothRes.status, 0);
  assert.match(smoothRes.stdout, /5h █▋░░░░┆░░░ 16%/);

  const solidNoMarkerRes = spawnSync(
    process.execPath,
    [BIN, '--no-color', '--no-dither', '--no-pace-marker'],
    {
      input,
      encoding: 'utf8',
      env: { ...process.env, AGY_BAR_NO_FALLBACK: '1' },
    },
  );
  assert.equal(solidNoMarkerRes.status, 0);
  assert.match(
    solidNoMarkerRes.stdout.replace(/\r?\n$/, ''),
    /^ctx █░░░░░░░ 14% \(149k\) │ 5h ██░░░░░░░░ 16% ↺1h35m ▼-52%\s{2,}auto │ Neon │ high$/,
  );
});

test('CLI never exits non-zero on malformed or empty stdin', () => {
  for (const input of ['', '   ', '{not json']) {
    const res = spawnSync(process.execPath, [BIN, '--no-color'], {
      input,
      encoding: 'utf8',
      env: { ...process.env, AGY_BAR_NO_FALLBACK: '1' },
    });
    assert.equal(res.status, 0);
    assert.ok(res.stdout.trim().length > 0);
  }
});

test('CLI uses cached quota fallback when stdin omits 5h bucket', () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-cache-'));
  try {
    const cacheDir = path.join(tmpCache, 'agy-bar');
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(
      path.join(cacheDir, 'quota-cache.json'),
      JSON.stringify({
        fetchedAt: Date.now(),
        quota: {
          'gemini-5h': { remaining_fraction: 0.75, reset_in_seconds: 9000 },
        },
      }),
      'utf8',
    );

    const input = JSON.stringify({
      model: { display_name: 'Gemini Neon (High)' },
      context_window: { used_percentage: 20 },
      quota: { 'gemini-weekly': { remaining_fraction: 0.96 } },
      terminal_width: 100,
    });

    const res = spawnSync(process.execPath, [BIN, '--no-color'], {
      input,
      encoding: 'utf8',
      env: { ...process.env, XDG_CACHE_HOME: tmpCache },
    });

    assert.equal(res.status, 0);
    assert.match(res.stdout.trim(), /5h ██⡗░░┆░░░░ 25% ↺2h30m/);
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});

test('CLI install and uninstall preserve existing settings and create backup', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-settings-'));
  const settingsPath = path.join(tmpDir, 'settings.json');
  try {
    fs.writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', usageIndicators: ['context'] }, null, 2));

    const env = { ...process.env, AGY_SETTINGS_PATH: settingsPath };
    execFileSync(process.execPath, [BIN, 'install', '--command', 'agy-bar', '--stack'], { env });

    const installed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(installed.theme, 'dark');
    assert.deepEqual(installed.usageIndicators, ['context']);
    assert.deepEqual(installed.statusLine, {
      type: 'command',
      command: 'agy-bar',
      enabled: true,
      padding: 0,
      stack_with_default: true,
    });
    assert.equal(fs.existsSync(`${settingsPath}.agy-bar.bak`), true);

    execFileSync(process.execPath, [BIN, 'uninstall'], { env });
    const uninstalled = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert.equal(uninstalled.theme, 'dark');
    assert.equal('statusLine' in uninstalled, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CLI preview --demo renders all states cleanly', () => {
  const out = execFileSync(process.execPath, [BIN, 'preview', '--demo', '--no-color'], { encoding: 'utf8' });
  assert.match(out, /Under pace/);
  assert.match(out, /Burning fast/);
  assert.match(out, /3rd-party model/);
  assert.match(out, /Narrow terminal/);
});

test('CLI --window-tokens accumulates and displays 5h usage window token count across sessions', () => {
  const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bar-win-cli-'));
  try {
    const env = { ...process.env, XDG_CACHE_HOME: tmpCache, AGY_BAR_NO_FALLBACK: '1' };
    const resetTime = new Date(Date.now() + 3 * 3600 * 1000).toISOString();

    const first = spawnSync(process.execPath, [BIN, '--no-color', '--window-tokens'], {
      input: JSON.stringify({
        conversation_id: 'sess-1',
        model: { display_name: 'Gemini Neon (High)' },
        context_window: { used_percentage: 20, total_input_tokens: 350_000, total_output_tokens: 50_000 },
        quota: { 'gemini-5h': { remaining_fraction: 0.8, reset_time: resetTime } },
        terminal_width: 115,
      }),
      encoding: 'utf8',
      env,
    });
    assert.equal(first.status, 0);
    assert.match(first.stdout, /5h ██░░┆░░░░░ 20% \(400k\)/);

    const second = spawnSync(process.execPath, [BIN, '--no-color', '--window-tokens'], {
      input: JSON.stringify({
        conversation_id: 'sess-2',
        model: { display_name: 'Gemini Neon (High)' },
        context_window: { used_percentage: 30, total_input_tokens: 800_000, total_output_tokens: 100_000 },
        quota: { 'gemini-5h': { remaining_fraction: 0.65, reset_time: resetTime } },
        terminal_width: 115,
      }),
      encoding: 'utf8',
      env,
    });
    assert.equal(second.status, 0);
    assert.match(second.stdout, /5h ███⡗┆░░░░░ 35% \(1\.3M\)/);
  } finally {
    fs.rmSync(tmpCache, { recursive: true, force: true });
  }
});
