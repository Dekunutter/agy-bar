import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'used', // 'used' | 'remaining'
  layout: 'usage-left', // 'usage-left' (agy default) | 'model-left'
  barStyle: 'dither', // 'dither' | 'smooth' | 'shade' | 'solid'
  noColor: false,
  showTokens: true,
  showWindowTokens: false,
  showPace: true,
  showPaceMarker: true,
  ditherBars: true,
  showMode: true,
  rightMargin: 2,
  contextBarWidth: 8,
  quotaBarWidth: 10,
  fallbackUsageCmd: true,
  cacheTtlSeconds: 60,
  cacheMaxStaleSeconds: 300,
  failureBackoffSeconds: 30,
});

export function normalizeBarStyle(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (key === 'dither' || key === 'braille' || key === 'pixel') return 'dither';
  if (key === 'smooth' || key === 'fractional' || key === 'blocks') return 'smooth';
  if (key === 'shade' || key === 'fade') return 'shade';
  if (key === 'solid' || key === 'none' || key === 'off') return 'solid';
  return null;
}

export function normalizeLayout(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (key === 'usage-left' || key === 'agy' || key === 'default') return 'usage-left';
  if (key === 'model-left' || key === 'usage-right' || key === 'classic') return 'model-left';
  return null;
}

function clampInt(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function getConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'agy-bar', 'config.json');
}

export function loadConfig(overrides = {}, env = process.env) {
  let fileConfig = {};
  const configPath = getConfigPath(env);
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      fileConfig = parsed;
    }
  } catch {
    // Ignore missing or invalid user config so statusLine never fails.
  }

  const envConfig = {};
  if (env.NO_COLOR !== undefined || env.AGY_BAR_NO_COLOR === '1' || env.AGY_BAR_NO_COLOR === 'true') {
    envConfig.noColor = true;
  }
  if (env.AGY_BAR_MODE === 'used' || env.AGY_BAR_MODE === 'remaining') {
    envConfig.mode = env.AGY_BAR_MODE;
  }
  const envLayout = normalizeLayout(env.AGY_BAR_LAYOUT);
  if (envLayout) {
    envConfig.layout = envLayout;
  }
  const envBarStyle = normalizeBarStyle(env.AGY_BAR_STYLE);
  if (envBarStyle) {
    envConfig.barStyle = envBarStyle;
  }
  if (env.AGY_BAR_NO_FALLBACK === '1' || env.AGY_BAR_NO_FALLBACK === 'true') {
    envConfig.fallbackUsageCmd = false;
  }
  if (env.AGY_BAR_WINDOW_TOKENS === '1' || env.AGY_BAR_WINDOW_TOKENS === 'true') {
    envConfig.showWindowTokens = true;
  }

  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
  };

  const explicitStyle =
    normalizeBarStyle(overrides.barStyle) ||
    envConfig.barStyle ||
    normalizeBarStyle(fileConfig.barStyle);
  const ditherBars = merged.ditherBars !== false;
  const barStyle =
    overrides.ditherBars === false && !overrides.barStyle
      ? 'solid'
      : explicitStyle || (ditherBars ? DEFAULT_CONFIG.barStyle : 'solid');

  return {
    ...merged,
    mode: merged.mode === 'remaining' ? 'remaining' : 'used',
    layout: normalizeLayout(merged.layout) || DEFAULT_CONFIG.layout,
    barStyle,
    noColor: Boolean(merged.noColor),
    showTokens: merged.showTokens !== false,
    showWindowTokens: Boolean(merged.showWindowTokens),
    showPace: merged.showPace !== false,
    showPaceMarker: merged.showPaceMarker !== false,
    ditherBars: barStyle !== 'solid',
    showMode: merged.showMode !== false,
    fallbackUsageCmd: merged.fallbackUsageCmd !== false,
    rightMargin: clampInt(merged.rightMargin, 0, 40, DEFAULT_CONFIG.rightMargin),
    contextBarWidth: clampInt(merged.contextBarWidth, 1, 40, DEFAULT_CONFIG.contextBarWidth),
    quotaBarWidth: clampInt(merged.quotaBarWidth, 1, 40, DEFAULT_CONFIG.quotaBarWidth),
    cacheTtlSeconds: clampInt(merged.cacheTtlSeconds, 5, 3600, DEFAULT_CONFIG.cacheTtlSeconds),
    cacheMaxStaleSeconds: clampInt(merged.cacheMaxStaleSeconds, 10, 86400, DEFAULT_CONFIG.cacheMaxStaleSeconds),
    failureBackoffSeconds: clampInt(merged.failureBackoffSeconds, 5, 3600, DEFAULT_CONFIG.failureBackoffSeconds),
  };
}
