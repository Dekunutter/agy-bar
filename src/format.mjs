import {
  computeFiveHourMetrics,
  extractContextMetrics,
  formatDuration,
  formatTokens,
  normalizeQuotaMap,
  selectFiveHourBucket,
} from './quota.mjs';

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  brightRed: '\x1b[91m',
  brightGreen: '\x1b[92m',
  brightYellow: '\x1b[93m',
  brightCyan: '\x1b[96m',
};

function createStyler(noColor) {
  if (noColor) {
    return (_codes, text) => text;
  }
  return (codes, text) => `${codes}${text}${ANSI.reset}`;
}

export function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * Shorten model display name for compact status bar presentation.
 * Examples:
 *  - "Gemini Neon (High)" -> "Neon (H)"
 *  - "Gemini 4 Hydrogen (Medium)" -> "Hydrogen (M)"
 *  - "Claude Opus 5.5" -> "Claude Opus 5.5"
 *  - "Orchestrator (Neon)" -> "Orch (Neon)"
 */
export function formatModelName(model, compact = false) {
  if (!model || typeof model !== 'object') return 'agy';
  let name = String(model.display_name || model.id || 'agy').trim();
  if (!name) return 'agy';

  // Drop redundant "Gemini " prefix (and optional version digit like "Gemini 4 ")
  name = name.replace(/^Gemini\s+(?:\d+(?:\.\d+)?\s+)?/i, '');
  name = name.replace(/^Orchestrator\b/i, 'Orch');

  // Compact effort suffix inside parentheses: (High) -> (H), (Medium) -> (M), (XHigh) -> (XH)
  name = name.replace(/\((Extra|XHigh|High|Medium|Low|Max|None)\)/i, (_, lvl) => {
    const map = {
      none: '0',
      low: 'L',
      medium: 'M',
      high: 'H',
      xhigh: 'XH',
      extra: 'XH',
      max: 'Max',
    };
    return `(${map[lvl.toLowerCase()] || lvl})`;
  });

  // If effort is separate and not already in name, append it
  if (model.effort && !/\([^)]+\)$/.test(name)) {
    const map = {
      none: '0',
      low: 'L',
      medium: 'M',
      high: 'H',
      xhigh: 'XH',
      extra: 'XH',
      max: 'Max',
    };
    const tag = map[String(model.effort).toLowerCase()];
    if (tag) name = `${name} (${tag})`;
  }

  if (compact && name.length > 14) {
    return `${name.slice(0, 13)}…`;
  }
  return name;
}

/**
 * Render a compact progress bar with an optional embedded linear-pace marker.
 * Filled cells use `█`, empty cells use `░`.
 * If `paceFraction` (0..1) is provided, marks where elapsed time sits in the window:
 *  - `┆` when uncrossed (empty cell) -> visually shows headroom
 *  - `┃` when crossed (filled cell) -> visually shows burning past linear pace
 */
export function renderBar(fraction, width, colorCode, style, paceFraction = null) {
  const clamped = Math.max(0, Math.min(1, fraction));
  const filled = Math.round(clamped * width);
  const paceIdx =
    paceFraction !== null && Number.isFinite(paceFraction) && paceFraction > 0.02 && paceFraction < 0.98
      ? Math.min(width - 1, Math.max(0, Math.floor(paceFraction * width)))
      : -1;

  let out = '';
  for (let i = 0; i < width; i++) {
    const isFilled = i < filled;
    if (i === paceIdx) {
      if (isFilled) {
        out += style(ANSI.bold + ANSI.white, '┃');
      } else {
        out += style(ANSI.white, '┆');
      }
    } else if (isFilled) {
      out += style(colorCode, '█');
    } else {
      out += style(ANSI.gray, '░');
    }
  }
  return out;
}

function getContextColor(usedPercent) {
  if (usedPercent >= 80) return ANSI.brightRed;
  if (usedPercent >= 60) return ANSI.brightYellow;
  return ANSI.brightCyan;
}

function getQuotaColor(metrics) {
  if (!metrics) return ANSI.gray;
  if (metrics.usedPercent >= 80 || metrics.paceStatus === 'critical' || metrics.paceStatus === 'exhausted') {
    return ANSI.brightRed;
  }
  if (metrics.usedPercent >= 60 || metrics.paceStatus === 'fast') {
    return ANSI.brightYellow;
  }
  return ANSI.brightGreen;
}

function formatPaceTag(metrics, style, compact) {
  if (!metrics) return '';

  if (metrics.paceStatus === 'exhausted') {
    return style(ANSI.bold + ANSI.brightRed, 'LIMIT');
  }
  if (metrics.paceStatus === 'idle') {
    return style(ANSI.dim, 'ready');
  }
  if (metrics.etaToLimitSeconds !== null) {
    const eta = formatDuration(metrics.etaToLimitSeconds);
    const color = metrics.paceStatus === 'critical' ? ANSI.bold + ANSI.brightRed : ANSI.brightYellow;
    return style(color, compact ? `▲~${eta}` : `▲out ~${eta}`);
  }
  if (metrics.paceDelta !== null) {
    const deltaPct = Math.round(metrics.paceDelta * 100);
    if (metrics.paceStatus === 'fast' || metrics.paceStatus === 'critical') {
      return style(ANSI.brightYellow, `▲+${Math.abs(deltaPct)}%`);
    }
    if (metrics.paceStatus === 'under') {
      return style(ANSI.green, compact ? '✓' : `▼${deltaPct}%`);
    }
    return style(ANSI.dim, compact ? '•' : 'on pace');
  }
  return '';
}

/**
 * Render the 1-line status bar string from a statusLine payload and optional fallback quota map.
 */
export function renderStatusLine(payload, options = {}) {
  const {
    config = {},
    fallbackQuota = null,
    nowMs = Date.now(),
    widthOverride = null,
  } = options;

  const noColor = Boolean(config.noColor);
  const mode = config.mode === 'remaining' ? 'remaining' : 'used';
  const showTokens = config.showTokens !== false;
  const showPace = config.showPace !== false;
  const ctxBarWidth = Number.isInteger(config.contextBarWidth) ? config.contextBarWidth : 8;
  const quotaBarWidth = Number.isInteger(config.quotaBarWidth) ? config.quotaBarWidth : 10;

  const width =
    widthOverride ??
    (typeof payload?.terminal_width === 'number' && payload.terminal_width > 0
      ? payload.terminal_width
      : process.stdout.columns || 100);

  const narrow = width < 72;
  const medium = width >= 72 && width < 96;
  const style = createStyler(noColor);
  const sep = style(ANSI.gray, ' │ ');

  // 1. Model segment
  const modelText = formatModelName(payload?.model, narrow);
  const modelSegment = style(ANSI.bold + ANSI.white, modelText);

  // 2. Context segment
  const ctx = extractContextMetrics(payload);
  const ctxColor = getContextColor(ctx.usedPercent);
  const ctxPct = style(ctxColor, `${ctx.usedPercent}%`);
  const tokenStr =
    !narrow && !medium && showTokens && ctx.usedTokens
      ? ` ${style(ANSI.dim, `(${formatTokens(ctx.usedTokens)})`)}`
      : '';
  const ctxLabel = style(ANSI.dim, 'ctx');
  const ctxSegment = narrow
    ? `${ctxLabel} ${ctxPct}`
    : `${ctxLabel} ${renderBar(ctx.usedPercent / 100, ctxBarWidth, ctxColor, style)} ${ctxPct}${tokenStr}`;

  // 3. 5h Quota segment
  const stdinQuota = normalizeQuotaMap(payload);
  let selection = selectFiveHourBucket(stdinQuota, payload?.model);
  if (!selection && fallbackQuota) {
    selection = selectFiveHourBucket(normalizeQuotaMap(fallbackQuota), payload?.model);
  }

  let quotaSegment;
  if (!selection) {
    quotaSegment = `${style(ANSI.dim, '5h')} ${style(ANSI.gray, '--')}`;
  } else {
    const metrics = computeFiveHourMetrics(selection, nowMs);
    const qColor = getQuotaColor(metrics);
    const labelPrefix = metrics.isThirdParty ? '3p 5h' : '5h';
    const displayPct = mode === 'remaining' ? metrics.remainingPercent : metrics.usedPercent;
    const pctSuffix = mode === 'remaining' ? '% left' : '%';
    const barFraction = mode === 'remaining' ? metrics.remainingFraction : metrics.usedFraction;
    // Pace pip aligns naturally in 'used' mode (elapsed time vs used quota)
    const pacePip = mode === 'used' && showPace ? metrics.elapsedFraction : null;

    const parts = [style(ANSI.dim, labelPrefix)];
    if (!narrow) {
      parts.push(renderBar(barFraction, quotaBarWidth, qColor, style, pacePip));
    }
    parts.push(style(qColor + (metrics.usedPercent >= 80 ? ANSI.bold : ''), `${displayPct}${pctSuffix}`));

    const resetStr = formatDuration(metrics.resetInSeconds);
    if (resetStr) {
      parts.push(style(ANSI.dim, `↺${resetStr}`));
    }

    if (showPace) {
      const paceTag = formatPaceTag(metrics, style, narrow || medium);
      if (paceTag) {
        parts.push(paceTag);
      }
    }

    quotaSegment = parts.join(' ');
  }

  return `${modelSegment}${sep}${ctxSegment}${sep}${quotaSegment}`;
}
