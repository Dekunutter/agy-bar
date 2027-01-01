import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearRefreshLock,
  fetchLiveUsage,
  readQuotaCache,
  triggerBackgroundRefresh,
  writeQuotaCache,
} from './cache.mjs';
import { getConfigPath, loadConfig } from './config.mjs';
import { renderStatusLine } from './format.mjs';
import { normalizeQuotaMap, selectFiveHourBucket } from './quota.mjs';
import { getAgySettingsPath, installStatusLine, readAgySettings, uninstallStatusLine } from './settings.mjs';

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
    else if (arg === '--no-pace') flags.showPace = false;
    else if (arg === '--no-mode') flags.showMode = false;
    else if (arg === '--stack') flags.stack = true;
    else if (arg === '--live') flags.live = true;
    else if (arg === '--demo') flags.demo = true;
    else if (arg === '--refresh-cache') flags.refreshCache = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else if (arg === '--version' || arg === '-v') flags.version = true;
    else if (arg === '--width' && argv[i + 1]) {
      flags.width = Number.parseInt(argv[++i], 10);
    } else if (arg === '--command' && argv[i + 1]) {
      flags.command = argv[++i];
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }
  return { command: positional[0] || null, flags };
}

function readStdin() {
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(chunks.join('')));
    process.stdin.on('error', () => resolve(''));
  });
}

function resolveInstalledCommand(customCommand) {
  if (customCommand) return customCommand;
  try {
    const found = execFileSync('which', ['agy-bar'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (found) return 'agy-bar';
  } catch {
    // Fall back to explicit script path
  }
  return BIN_SCRIPT_PATH;
}

function buildInstallCommand(baseCmd, flags) {
  const parts = [baseCmd];
  if (flags.mode === 'remaining') parts.push('--remaining');
  if (flags.noColor) parts.push('--no-color');
  if (flags.showTokens === false) parts.push('--no-tokens');
  if (flags.showPace === false) parts.push('--no-pace');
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
  --no-tokens                    Hide context token count on wide terminals
  --no-pace                      Hide pace marker and burn-rate indicator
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
    // Swallow errors in background worker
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

  let agyPath = null;
  try {
    agyPath = execFileSync('which', ['agy'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    checks.push({ ok: true, name: 'agy binary', detail: agyPath });
  } catch {
    checks.push({ ok: false, name: 'agy binary', detail: 'not found in PATH' });
  }

  try {
    const barPath = execFileSync('which', ['agy-bar'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    checks.push({ ok: true, name: 'agy-bar in PATH', detail: barPath });
  } catch {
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

  let fallbackQuota = null;
  if (config.fallbackUsageCmd) {
    const stdinQuota = normalizeQuotaMap(payload);
    const hasFiveHour = selectFiveHourBucket(stdinQuota, payload?.model) !== null;
    if (!hasFiveHour) {
      const cached = readQuotaCache({
        ttlSeconds: config.cacheTtlSeconds,
        maxStaleSeconds: config.cacheMaxStaleSeconds,
      });
      fallbackQuota = cached.quota;
      if (cached.stale) {
        triggerBackgroundRefresh(BIN_SCRIPT_PATH);
      }
    }
  }

  const line = renderStatusLine(payload, {
    config,
    fallbackQuota,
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
    noColor: flags.noColor,
    showTokens: flags.showTokens,
    showPace: flags.showPace,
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
