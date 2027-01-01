import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'used', // 'used' | 'remaining'
  noColor: false,
  showTokens: true,
  showPace: true,
  showMode: true,
  rightMargin: 2,
  contextBarWidth: 8,
  quotaBarWidth: 10,
  fallbackUsageCmd: true,
  cacheTtlSeconds: 60,
  cacheMaxStaleSeconds: 300,
});

export function getConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'agy-bar', 'config.json');
}

export function loadConfig(overrides = {}, env = process.env) {
  let fileConfig = {};
  const configPath = getConfigPath(env);
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        fileConfig = parsed;
      }
    }
  } catch {
    // Ignore invalid user config so statusLine never fails.
  }

  const envConfig = {};
  if (env.NO_COLOR !== undefined || env.AGY_BAR_NO_COLOR === '1' || env.AGY_BAR_NO_COLOR === 'true') {
    envConfig.noColor = true;
  }
  if (env.AGY_BAR_MODE === 'used' || env.AGY_BAR_MODE === 'remaining') {
    envConfig.mode = env.AGY_BAR_MODE;
  }
  if (env.AGY_BAR_NO_FALLBACK === '1' || env.AGY_BAR_NO_FALLBACK === 'true') {
    envConfig.fallbackUsageCmd = false;
  }

  return {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
  };
}
