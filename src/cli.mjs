import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearRefreshLock,
  fetchLiveUsage,
  readQuotaCache,
  recordRefreshFailure,
  triggerBackgroundRefresh,
  writeQuotaCache,
} from './cache.mjs';
import { getConfigPath, loadConfig, normalizeBarStyle, normalizeLayout } from './config.mjs';
import { renderStatusLine } from './format.mjs';
import { normalizeQuotaMap, selectFiveHourBucket } from './quota.mjs';
import { getAgySettingsPath, installStatusLine, readAgySettings, uninstallStatusLine } from './settings.mjs';
import { updateWindowTokens } from './window-tokens.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BIN_SCRIPT_PATH = path.resolve(__dirname, '..', 'bin', 'agy-bar.mjs');

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--no-color') flags.noColor = true;
    else if (arg === '--remaining') flags.mode = 'remaining';
    else if (arg === '--used') flags.mode = 'used';
    else if (arg === '--no-tokens') flags.showTokens = false;
    else if (arg === '--window-tokens') flags.showWindowTokens = true;
    else if (arg === '--no-window-tokens') flags.showWindowTokens = false;
    else if (arg === '--no-pace') flags.showPace = false;
    else if (arg === '--no-pace-marker') flags.showPaceMarker = false;
    else if (arg === '--no-dither') flags.ditherBars = false;
    else if (arg === '--no-mode') flags.showMode = false;
    else if (arg === '--stack') flags.stack = true;
    else if (arg === '--live') flags.live = true;
    else if (arg === '--demo') flags.demo = true;
    else if (arg === '--refresh-cache') flags.refreshCache = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg === '--version' || arg === '-v') flags.version = true;
    else if (arg === '--width' && argv[i + 1]) {
      flags.width = Number.parseInt(argv[++i], 10);
    } else if (arg === '--layout' && argv[i + 1]) {
      const layout = normalizeLayout(argv[++i]);
      if (layout) flags.layout = layout;
    } else if (arg === '--bar-style' && argv[i + 1]) {
      const barStyle = normalizeBarStyle(argv[++i]);
      if (barStyle) flags.barStyle = barStyle;
    } else if (arg === '--command' && argv[i + 1]) {
      flags.command = argv[++i];
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }
  return { command: positional[0] || null, flags };
}

const MAX_STDIN_BYTES = 1024 * 1024; // 1 MiB safety cap

function readStdin(maxBytes = MAX_STDIN_BYTES) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    process.stdin.on('data', (chunk) => {
      if (truncated) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      if (totalBytes + buf.length > maxBytes) {
        const remaining = maxBytes - totalBytes;
        if (remaining > 0) chunks.push(buf.subarray(0, remaining));
        truncated = true;
        process.stdin.destroy();
        resolve(Buffer.concat(chunks).toString('utf8'));
        return;
      }
      chunks.push(buf);
      totalBytes += buf.length;
    });
    process.stdin.on('end', () => {
      if (!truncated) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', () => {
      if (!truncated) resolve('');
    });
  });
}

export function shellQuote(str, platform = process.platform) {
  const s = String(str);
  if (platform === 'win32') {
    if (/^[A-Za-z0-9_.:/\\-]+$/.test(s)) return s;
    const escaped = s
      .replace(/(\\*)"/g, '$1$1\\"')
      .replace(/(\\+)$/, '$1$1')
      .replace(/%/g, '"^%"');
    return `"${escaped}"`;
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function findExecutableInPath(name, env = process.env, platform = process.platform) {
  const pathVal = env.PATH || env.Path || '';
  if (!pathVal) return null;
  const dirs = pathVal.split(path.delimiter).filter(Boolean);
  const exts =
    platform === 'win32'
      ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) continue;
        if (platform !== 'win32') {
          fs.accessSync(candidate, fs.constants.X_OK);
        }
        return candidate;
      } catch {
        // Try next candidate
      }
    }
  }
  return null;
}

export function resolveInstalledCommand(customCommand, options = {}) {
  if (customCommand) return customCommand;
  const { env = process.env, platform = process.platform, scriptPath = BIN_SCRIPT_PATH } = options;
  if (findExecutableInPath('agy-bar', env, platform)) {
    return 'agy-bar';
  }
  const quotedPath = shellQuote(scriptPath, platform);
  return platform === 'win32' ? `node ${quotedPath}` : quotedPath;
}

function buildInstallCommand(baseCmd, flags) {
  const parts = [baseCmd];
  if (flags.mode === 'remaining') parts.push('--remaining');
  if (flags.layout) parts.push('--layout', flags.layout);
  if (flags.barStyle) parts.push('--bar-style', flags.barStyle);
  if (flags.noColor) parts.push('--no-color');
  if (flags.showTokens === false) parts.push('--no-tokens');
  if (flags.showWindowTokens === true) parts.push('--window-tokens');
  if (flags.showWindowTokens === false) parts.push('--no-window-tokens');
  if (flags.showPace === false) parts.push('--no-pace');
  if (flags.showPaceMarker === false) parts.push('--no-pace-marker');
  if (flags.ditherBars === false) parts.push('--no-dither');
  if (flags.showMode === false) parts.push('--no-mode');
  return parts.join(' ');
}

function printHelp() {
  process.stdout.write(`agy-bar — Compact in-terminal Antigravity CLI (agy) 5h quota & context bar

Usage:
  agy-bar                        Render status bar from agy stdin JSON (or live preview in a TTY)
  agy-bar install [options]      Configure agy statusLine in ~/.gemini/antigravity-cli/settings.json
  agy-bar uninstall              Remove statusLine from ~/.gemini/antigravity-cli/settings.json
  agy-bar preview [--demo|--live] Preview rendered status bar states
  agy-bar doctor                 Check agy CLI, PATH, settings.json, and live quota access

Display options:
  --used                         Show 5h quota as % used (default)
  --remaining                    Show 5h quota as % remaining
  --layout <usage-left|model-left>
                                 Choose layout: usage-left (default, agy-style) or model-left
  --bar-style <dither|smooth|shade|solid>
                                 Progress bar leading-edge style (default: dither)
  --no-tokens                    Hide context token count on wide terminals
  --window-tokens                Show total tokens used in the current 5h usage window
  --no-window-tokens             Hide 5h usage window token count (default)
  --no-pace                      Hide pace marker and burn-rate indicator
  --no-pace-marker               Hide the vertical pace marker inside the 5h bar
  --no-dither                    Shorthand for --bar-style solid
  --no-mode                      Hide current agent execution mode
  --no-color                     Disable ANSI colors (also respects NO_COLOR)
  --width <cols>                 Override terminal width (for preview/testing)

Install options:
  --stack                        Keep agy's default status line above agy-bar (stack_with_default: true)
  --command <cmd>                Custom command string to write into settings.json

Config file (optional):
  ${getConfigPath()}
`);
}

function handleRefreshCache() {
  try {
    const { quota } = fetchLiveUsage();
    writeQuotaCache(quota);
  } catch {
    recordRefreshFailure();
  } finally {
    clearRefreshLock();
  }
}

function runDemoPreview(config, widthOverride) {
  const now = Date.now();
  const defaultWidth = widthOverride || Math.min(105, process.stdout.columns || 105);
  const cases = [
    {
      label: 'Under pace (calm)',
      width: defaultWidth,
      payload: {
        model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high' },
        cycle_mode: 'auto',
        context_window: { used_percentage: 14, current_usage: { input_tokens: 149000 } },
        quota: {
          'gemini-5h': { remaining_fraction: 0.84, reset_in_seconds: 5700 },
        },
        window_tokens: 420000,
      },
    },
    {
      label: 'On pace (moderate)',
      width: defaultWidth,
      payload: {
        model: { id: 'gemini-4-neon-medium', display_name: 'Gemini Neon (Medium)', effort: 'medium' },
        cycle_mode: 'default',
        context_window: { used_percentage: 42, current_usage: { input_tokens: 84000 } },
        quota: {
          'gemini-5h': { remaining_fraction: 0.56, reset_in_seconds: 9900 },
        },
        window_tokens: 1150000,
      },
    },
    {
      label: 'Burning fast (ETA)',
      width: defaultWidth,
      payload: {
        model: { id: 'gemini-4-carbon-high', display_name: 'Gemini Carbon (High)', effort: 'high' },
        cycle_mode: 'plan',
        context_window: { used_percentage: 68, current_usage: { input_tokens: 136000 } },
        quota: {
          'gemini-5h': { remaining_fraction: 0.38, reset_in_seconds: 12600 },
        },
        window_tokens: 1840000,
      },
    },
    {
      label: 'Near limit (critical)',
      width: defaultWidth,
      payload: {
        model: { id: 'gemini-4-neon-xhigh', display_name: 'Gemini Neon (XHigh)', effort: 'xhigh' },
        cycle_mode: 'accept-edits',
        context_window: { used_percentage: 86, current_usage: { input_tokens: 215000 } },
        quota: {
          'gemini-5h': { remaining_fraction: 0.11, reset_in_seconds: 7200 },
        },
        window_tokens: 3400000,
      },
    },
    {
      label: '3rd-party model (3p)',
      width: defaultWidth,
      payload: {
        model: { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
        cycle_mode: 'accept-edits',
        context_window: { used_percentage: 27, current_usage: { input_tokens: 54000 } },
        quota: {
          'gemini-5h': { remaining_fraction: 0.84, reset_in_seconds: 5700 },
          '3p-5h': { remaining_fraction: 0.72, reset_in_seconds: 10800 },
        },
        window_tokens: 680000,
      },
    },
    {
      label: 'Narrow terminal (64c)',
      width: 64,
      payload: {
        model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high' },
        cycle_mode: 'auto',
        context_window: { used_percentage: 42, current_usage: { input_tokens: 84000 } },
        quota: {
          'gemini-5h': { remaining_fraction: 0.38, reset_in_seconds: 12600 },
        },
      },
    },
  ];

  for (let i = 0; i < cases.length; i++) {
    const item = cases[i];
    const line = renderStatusLine(item.payload, {
      config,
      nowMs: now,
      widthOverride: item.width,
    });
    const header = config.noColor ? item.label : `\x1b[2m${item.label}\x1b[0m`;
    process.stdout.write(`${header}\n${line}\n${i < cases.length - 1 ? '\n' : ''}`);
  }
}

function runLivePreview(config, widthOverride) {
  const { quota } = fetchLiveUsage();
  let cycleMode = 'auto';
  try {
    const { data } = readAgySettings();
    if (typeof data.agentMode === 'string') {
      cycleMode = data.agentMode || 'default';
    }
  } catch {
    // Ignore settings read errors in preview
  }
  const payload = {
    model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high' },
    cycle_mode: cycleMode,
    context_window: { used_percentage: 0, current_usage: null },
    quota,
    terminal_width: widthOverride || process.stdout.columns || 100,
  };
  process.stdout.write(`${renderStatusLine(payload, { config, widthOverride })}\n`);
}

function runDoctor() {
  const checks = [];

  checks.push({ ok: true, name: 'Node.js', detail: process.version });

  const agyPath = findExecutableInPath('agy');
  if (agyPath) {
    checks.push({ ok: true, name: 'agy binary', detail: agyPath });
  } else {
    checks.push({ ok: false, name: 'agy binary', detail: 'not found in PATH' });
  }

  const barPath = findExecutableInPath('agy-bar');
  if (barPath) {
    checks.push({ ok: true, name: 'agy-bar in PATH', detail: barPath });
  } else {
    checks.push({ ok: false, name: 'agy-bar in PATH', detail: `not linked yet (run npm link; script: ${BIN_SCRIPT_PATH})` });
  }

  const settingsPath = getAgySettingsPath();
  try {
    const { exists, data } = readAgySettings(settingsPath);
    if (!exists) {
      checks.push({ ok: false, name: 'agy settings.json', detail: `not found at ${settingsPath}` });
    } else if (data.statusLine?.command) {
      const enabled = data.statusLine.enabled !== false;
      checks.push({
        ok: enabled,
        name: 'agy statusLine',
        detail: `${enabled ? 'enabled' : 'disabled'} -> ${data.statusLine.command}`,
      });
    } else {
      checks.push({ ok: false, name: 'agy statusLine', detail: 'not configured (run: agy-bar install)' });
    }
  } catch (err) {
    checks.push({ ok: false, name: 'agy settings.json', detail: err.message });
  }

  if (agyPath) {
    try {
      const { quota } = fetchLiveUsage();
      const sel = selectFiveHourBucket(quota, { display_name: 'Gemini Neon' });
      if (sel) {
        const usedPct = Math.round((1 - sel.bucket.remaining_fraction) * 100);
        checks.push({ ok: true, name: 'Live 5h quota', detail: `${sel.id}: ${usedPct}% used` });
      } else {
        checks.push({ ok: false, name: 'Live 5h quota', detail: 'no 5h bucket in agy usage --json' });
      }
    } catch (err) {
      checks.push({ ok: false, name: 'Live 5h quota', detail: `failed to query agy usage --json (${err.message})` });
    }
  }

  for (const c of checks) {
    const icon = c.ok ? '✓' : '✗';
    process.stdout.write(`${icon} ${c.name.padEnd(18)} ${c.detail}\n`);
  }
}

async function handleStdinRender(config, flags) {
  const raw = await readStdin();
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }

  const stdinQuota = normalizeQuotaMap(payload);
  let selection = selectFiveHourBucket(stdinQuota, payload?.model);
  let fallbackQuota = null;
  if (!selection && config.fallbackUsageCmd) {
    const cached = readQuotaCache({
      ttlSeconds: config.cacheTtlSeconds,
      maxStaleSeconds: config.cacheMaxStaleSeconds,
      failureBackoffSeconds: config.failureBackoffSeconds,
    });
    fallbackQuota = cached.quota;
    if (fallbackQuota) {
      selection = selectFiveHourBucket(normalizeQuotaMap(fallbackQuota), payload?.model);
    }
    if (cached.stale) {
      triggerBackgroundRefresh(BIN_SCRIPT_PATH);
    }
  }

  const windowTokens = config.showWindowTokens ? updateWindowTokens(payload, selection) : null;

  const line = renderStatusLine(payload, {
    config,
    fallbackQuota,
    windowTokens,
    widthOverride: Number.isFinite(flags.width) ? flags.width : null,
  });
  process.stdout.write(`${line}\n`);
}

export async function runCli(argv) {
  const { command, flags } = parseArgs(argv);

  if (flags.refreshCache) {
    handleRefreshCache();
    return;
  }

  if (flags.version) {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    process.stdout.write(`${pkg.version}\n`);
    return;
  }

  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  const config = loadConfig({
    mode: flags.mode,
    layout: flags.layout,
    barStyle: flags.barStyle,
    noColor: flags.noColor,
    showTokens: flags.showTokens,
    showWindowTokens: flags.showWindowTokens,
    showPace: flags.showPace,
    showPaceMarker: flags.showPaceMarker,
    ditherBars: flags.ditherBars,
    showMode: flags.showMode,
  });

  if (command === 'install') {
    const baseCmd = resolveInstalledCommand(flags.command);
    const cmdStr = buildInstallCommand(baseCmd, flags);
    const result = installStatusLine(cmdStr, {
      stackWithDefault: Boolean(flags.stack),
    });
    process.stdout.write(`Installed agy-bar statusLine in ${result.settingsPath}\n`);
    process.stdout.write(`  command: ${result.statusLine.command}\n`);
    if (result.backupPath) {
      process.stdout.write(`  backup:  ${result.backupPath}\n`);
    }
    process.stdout.write(`Tip: inside an active agy session, you can also run: /statusline ${result.statusLine.command}\n`);
    return;
  }

  if (command === 'uninstall') {
    const result = uninstallStatusLine();
    if (result.removed) {
      process.stdout.write(`Removed statusLine from ${result.settingsPath} (backup: ${result.backupPath})\n`);
    } else {
      process.stdout.write(`No statusLine configured in ${result.settingsPath}\n`);
    }
    return;
  }

  if (command === 'preview') {
    const widthOverride = Number.isFinite(flags.width) ? flags.width : null;
    if (flags.demo) {
      runDemoPreview(config, widthOverride);
      return;
    }
    if (flags.live) {
      runLivePreview(config, widthOverride);
      return;
    }
    try {
      runLivePreview(config, widthOverride);
    } catch {
      runDemoPreview(config, widthOverride);
    }
    return;
  }

  if (command === 'doctor') {
    runDoctor();
    return;
  }

  // Default mode: if stdin is piped (how agy invokes statusLine), read stdin & render.
  if (!process.stdin.isTTY) {
    await handleStdinRender(config, flags);
    return;
  }

  // Interactive TTY with no subcommand: show live preview if possible, else demo.
  const widthOverride = Number.isFinite(flags.width) ? flags.width : null;
  try {
    runLivePreview(config, widthOverride);
  } catch {
    runDemoPreview(config, widthOverride);
  }
}
