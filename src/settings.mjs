import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getAgySettingsPath(env = process.env) {
  if (env.AGY_SETTINGS_PATH) return env.AGY_SETTINGS_PATH;
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
}

export function readAgySettings(settingsPath = getAgySettingsPath()) {
  if (!fs.existsSync(settingsPath)) {
    return { exists: false, data: {} };
  }
  const raw = fs.readFileSync(settingsPath, 'utf8');
  const trimmed = raw.trim();
  if (!trimmed) {
    return { exists: true, data: {} };
  }
  const parsed = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${settingsPath}`);
  }
  return { exists: true, data: parsed };
}

export function installStatusLine(command, options = {}) {
  const {
    settingsPath = getAgySettingsPath(),
    stackWithDefault = false,
    padding = 0,
  } = options;

  const dir = path.dirname(settingsPath);
  fs.mkdirSync(dir, { recursive: true });

  const { exists, data } = readAgySettings(settingsPath);
  let backupPath = null;

  if (exists) {
    backupPath = `${settingsPath}.agy-bar.bak`;
    fs.copyFileSync(settingsPath, backupPath);
  }

  const next = {
    ...data,
    statusLine: {
      type: 'command',
      command,
      enabled: true,
      padding,
      stack_with_default: stackWithDefault,
    },
  };

  const tmpPath = `${settingsPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, settingsPath);

  return { settingsPath, backupPath, statusLine: next.statusLine };
}

export function uninstallStatusLine(options = {}) {
  const { settingsPath = getAgySettingsPath() } = options;
  const { exists, data } = readAgySettings(settingsPath);
  if (!exists || !('statusLine' in data)) {
    return { settingsPath, removed: false };
  }

  const backupPath = `${settingsPath}.agy-bar.bak`;
  fs.copyFileSync(settingsPath, backupPath);

  const next = { ...data };
  delete next.statusLine;

  const tmpPath = `${settingsPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, settingsPath);

  return { settingsPath, backupPath, removed: true };
}
