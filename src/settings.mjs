import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getAgySettingsPath(env = process.env) {
  if (env.AGY_SETTINGS_PATH) return env.AGY_SETTINGS_PATH;
  return path.join(os.homedir(), '.gemini', 'antigravity-cli', 'settings.json');
}

export function readAgySettings(settingsPath = getAgySettingsPath()) {
  let raw;
  try {
    raw = fs.readFileSync(settingsPath, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { exists: false, data: {} };
    }
    throw err;
  }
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

function atomicWritePrivate(targetPath, contents) {
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, contents, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

function writePrivateBackup(srcPath, backupPath) {
  const contents = fs.readFileSync(srcPath);
  atomicWritePrivate(backupPath, contents);
}

function atomicWriteSettings(settingsPath, data) {
  atomicWritePrivate(settingsPath, `${JSON.stringify(data, null, 2)}\n`);
}

export function installStatusLine(command, options = {}) {
  const {
    settingsPath = getAgySettingsPath(),
    stackWithDefault = false,
    padding,
  } = options;

  const dir = path.dirname(settingsPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  const { exists, data } = readAgySettings(settingsPath);
  let backupPath = null;

  if (exists) {
    backupPath = `${settingsPath}.agy-bar.bak`;
    writePrivateBackup(settingsPath, backupPath);
  }

  const resolvedPadding =
    Number.isInteger(padding) && padding >= 0
      ? padding
      : Number.isInteger(data.statusLine?.padding) && data.statusLine.padding >= 0
        ? data.statusLine.padding
        : 0;

  const next = {
    ...data,
    statusLine: {
      type: 'command',
      command,
      enabled: true,
      padding: resolvedPadding,
      stack_with_default: stackWithDefault,
    },
  };

  atomicWriteSettings(settingsPath, next);

  return { settingsPath, backupPath, statusLine: next.statusLine };
}

export function uninstallStatusLine(options = {}) {
  const { settingsPath = getAgySettingsPath() } = options;
  const { exists, data } = readAgySettings(settingsPath);
  if (!exists || !('statusLine' in data)) {
    return { settingsPath, removed: false };
  }

  const backupPath = `${settingsPath}.agy-bar.bak`;
  writePrivateBackup(settingsPath, backupPath);

  const next = { ...data };
  delete next.statusLine;

  atomicWriteSettings(settingsPath, next);

  return { settingsPath, backupPath, removed: true };
}
