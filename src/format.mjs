import { normalizeBarStyle, normalizeLayout } from './config.mjs';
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
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  brightRed: '\x1b[91m',
  brightGreen: '\x1b[92m',
  brightYellow: '\x1b[93m',
  brightMagenta: '\x1b[95m',
  brightCyan: '\x1b[96m',
};

const EFFORT_NORMALIZE = {
  none: 'none',
  low: 'low',
  medium: 'medium',
  med: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  extra: 'xhigh',
  max: 'max',
};

const EFFORT_COMPACT = {
  none: '0',
  low: 'L',
  medium: 'M',
  high: 'H',
  xhigh: 'XH',
  max: 'Max',
};

const EFFORT_PAREN_RE = /\s*\((Extra|XHigh|High|Medium|Med|Low|Max|None)\)\s*$/i;
const EFFORT_ID_SUFFIX_RE = /(?:^|[-_])(xhigh|extra|high|medium|low|max|none)$/i;
const MAX_TARGET_WIDTH = 500;
// Strips CSI, OSC (BEL or ST terminated), DCS/SOS/PM/APC, and 2-byte ESC sequences
const ANSI_ESCAPE_RE =
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[@-Z\\-_])/g;
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]/g;

function createStyler(noColor) {
  if (noColor) {
    return (_codes, text) => text;
  }
  return (codes, text) => `${codes}${text}${ANSI.reset}`;
}

export function stripAnsi(str) {
  return String(str).replace(ANSI_ESCAPE_RE, '');
}

export function sanitizeText(str) {
  return stripAnsi(str).replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function visibleWidth(str) {
  return [...stripAnsi(str)].length;
}

function clampInt(value, min, max, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function normalizeEffort(raw) {
  if (typeof raw !== 'string') return null;
  const key = sanitizeText(raw).toLowerCase();
  if (!key) return null;
  return EFFORT_NORMALIZE[key] || key;
}

/**
 * Extract shortened model name (without effort suffix) and normalized effort level.
 * Accepts either a full statusLine payload or a model object directly.
 */
export function extractModelAndEffort(payloadOrModel) {
  const isPayload =
    payloadOrModel &&
    typeof payloadOrModel === 'object' &&
    ('model' in payloadOrModel ||
      'context_window' in payloadOrModel ||
      'quota' in payloadOrModel ||
      'cycle_mode' in payloadOrModel ||
      'terminal_width' in payloadOrModel);

  const modelObj = isPayload ? payloadOrModel.model : payloadOrModel;
  const topEffort = isPayload
    ? typeof payloadOrModel.effort === 'string'
      ? payloadOrModel.effort
      : payloadOrModel.effort?.level
    : null;

  if (!modelObj || typeof modelObj !== 'object') {
    return { model: 'agy', effort: normalizeEffort(topEffort) };
  }

  let name = sanitizeText(modelObj.display_name || modelObj.id || 'agy');
  if (!name) name = 'agy';

  let parsedEffort = null;
  const parenMatch = name.match(EFFORT_PAREN_RE);
  if (parenMatch) {
    parsedEffort = normalizeEffort(parenMatch[1]);
    name = name.replace(EFFORT_PAREN_RE, '').trim();
  }

  // Drop redundant "Gemini " prefix (and optional version digit like "Gemini 4 ")
  name = name.replace(/^Gemini\s+(?:\d+(?:\.\d+)?\s+)?/i, '');
  name = name.replace(/^Orchestrator\b/i, 'Orch');
  if (!name) name = 'agy';

  let idEffort = null;
  if (typeof modelObj.id === 'string') {
    const idMatch = sanitizeText(modelObj.id).match(EFFORT_ID_SUFFIX_RE);
    if (idMatch) idEffort = normalizeEffort(idMatch[1]);
  }

  const effort = normalizeEffort(modelObj.effort) || normalizeEffort(topEffort) || parsedEffort || idEffort;

  return { model: name, effort };
}

/**
 * Shorten model display name for compact status bar presentation (without effort suffix).
 * Examples:
 *  - "Gemini Neon (High)" -> "Neon"
 *  - "Gemini 4 Hydrogen (Medium)" -> "Hydrogen"
 *  - "Claude Opus 5.5" -> "Claude Opus 5.5"
 *  - "Orchestrator (Neon)" -> "Orch (Neon)"
 */
export function formatModelName(model, compact = false) {
  const { model: name } = extractModelAndEffort(model);
  if (compact && name.length > 14) {
    return `${name.slice(0, 13)}…`;
  }
  return name;
}

function truncateText(str, maxLen) {
  const chars = [...str];
  if (chars.length <= maxLen) return str;
  return `${chars.slice(0, Math.max(1, maxLen - 1)).join('')}…`;
}

export function formatEffort(effort, compact = false) {
  const normalized = normalizeEffort(effort);
  if (!normalized) return null;
  if (compact) {
    return truncateText(EFFORT_COMPACT[normalized] || normalized, 12);
  }
  return truncateText(normalized, 20);
}

function getEffortColor(effort) {
  switch (effort) {
    case 'xhigh':
    case 'max':
      return ANSI.brightCyan;
    case 'high':
      return ANSI.cyan;
    case 'medium':
      return ANSI.white;
    default:
      return ANSI.dim;
  }
}

function normalizeModeName(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = sanitizeText(raw);
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase().replace(/[\s_]+/g, '-');
  if (lower === 'accept-edits' || lower === 'acceptedits') return 'accept-edits';
  if (lower === 'auto') return 'auto';
  if (lower === 'plan') return 'plan';
  if (lower === 'default' || lower === 'normal' || lower === 'request-review') return 'default';
  return trimmed;
}

/**
 * Extract active execution mode from statusLine payload.
 * Checks `cycle_mode` (agy's Shift+Tab mode field) as well as fallback mode keys.
 */
export function extractMode(payload) {
  if (!payload || typeof payload !== 'object') return null;

  const candidates = [
    payload.cycle_mode,
    payload.mode,
    payload.agent_mode,
    payload.agentMode,
    payload.execution_mode,
    payload.permission_mode,
  ];

  for (const raw of candidates) {
    const val =
      typeof raw === 'string'
        ? raw
        : raw && typeof raw === 'object'
          ? raw.id || raw.name || raw.mode
          : null;
    const normalized = normalizeModeName(val);
    if (normalized) return normalized;
  }

  // agy omits cycle_mode (or sends "") when in default mode during an active session
  if (
    'cycle_mode' in payload ||
    'mode' in payload ||
    'agent_mode' in payload ||
    payload.model ||
    payload.context_window ||
    payload.session_id ||
    payload.conversation_id
  ) {
    return 'default';
  }

  return null;
}

export function formatMode(mode, compact = false) {
  const normalized = normalizeModeName(mode);
  if (!normalized) return null;
  if (!compact) return truncateText(normalized, 24);
  if (normalized === 'accept-edits') return 'edits';
  if (normalized === 'default') return 'def';
  return truncateText(normalized, 12);
}

function getModeColor(mode) {
  switch (mode) {
    case 'auto':
      return ANSI.brightGreen;
    case 'accept-edits':
      return ANSI.brightYellow;
    case 'plan':
      return ANSI.brightMagenta;
    case 'default':
      return ANSI.dim;
    default:
      return ANSI.brightCyan;
  }
}

const BAR_STYLE_RAMPS = {
  // True pixel-dithered edge using Braille dot patterns (never alpha-blended by terminals)
  dither: { chars: ['⠅', '⡇', '⡗', '⡷', '⣷'], minRem: 0.12, maxRem: 0.88 },
  // Crisp 1/8th-cell fractional horizontal blocks
  smooth: { chars: ['▏', '▎', '▍', '▌', '▋', '▊', '▉'], minRem: 0.08, maxRem: 0.92 },
  // Unicode shade blocks (translucent fade in terminals with custom box-drawing renderers)
  shade: { chars: ['▒', '▓'], minRem: 0.15, maxRem: 0.85 },
};

/**
 * Render a compact progress bar with configurable sub-cell style and embedded linear-pace marker.
 * Filled cells use `█`, empty cells use `░`.
 * `barStyle` supports:
 *  - `'dither'` (default): true pixel-dithered Braille edge (`⠅⡇⡗⡷⣷`)
 *  - `'smooth'`: crisp 1/8th-cell fractional blocks (`▏▎▍▌▋▊▉`)
 *  - `'shade'`: Unicode shade blocks (`▒▓`)
 *  - `'solid'` (or `false`): whole-cell blocks only
 * If `paceFraction` (0..1) is provided, marks where elapsed time sits in the window:
 *  - `┆` when uncrossed -> visually shows headroom
 *  - `┃` when crossed -> visually shows burning past linear pace
 */
export function renderBar(fraction, width, colorCode, style, paceFraction = null, barStyle = 'dither') {
  const clamped = Math.max(0, Math.min(1, fraction));
  const resolvedStyle =
    typeof barStyle === 'boolean' ? (barStyle ? 'dither' : 'solid') : normalizeBarStyle(barStyle) || 'dither';
  const ramp = BAR_STYLE_RAMPS[resolvedStyle] || null;

  let fullCells;
  let partialChar = null;

  if (ramp) {
    const exact = clamped * width;
    fullCells = Math.floor(exact);
    const rem = exact - fullCells;
    if (rem >= ramp.maxRem) {
      fullCells = Math.min(width, fullCells + 1);
    } else if (rem >= ramp.minRem) {
      const span = ramp.maxRem - ramp.minRem;
      const idx = Math.min(ramp.chars.length - 1, Math.floor(((rem - ramp.minRem) / span) * ramp.chars.length));
      partialChar = ramp.chars[idx];
    }
  } else {
    fullCells = Math.round(clamped * width);
  }

  const paceIdx =
    paceFraction !== null && Number.isFinite(paceFraction) && paceFraction > 0.02 && paceFraction < 0.98
      ? Math.min(width - 1, Math.max(0, Math.floor(paceFraction * width)))
      : -1;

  let out = '';
  for (let i = 0; i < width; i++) {
    const isFull = i < fullCells;
    const isPartial = !isFull && partialChar !== null && i === fullCells;
    if (i === paceIdx) {
      const isCrossed = isFull || (isPartial && clamped >= paceFraction);
      if (isCrossed) {
        out += style(ANSI.bold + ANSI.white, '┃');
      } else {
        out += style(ANSI.white, '┆');
      }
    } else if (isFull) {
      out += style(colorCode, '█');
    } else if (isPartial) {
      out += style(colorCode, partialChar);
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

function resolveTargetWidth(payload, widthOverride, config) {
  if (typeof widthOverride === 'number' && Number.isFinite(widthOverride) && widthOverride > 0) {
    return clampInt(widthOverride, 1, MAX_TARGET_WIDTH, 100);
  }
  const margin = clampInt(config.rightMargin, 0, 40, 2);
  if (
    typeof payload?.terminal_width === 'number' &&
    Number.isFinite(payload.terminal_width) &&
    payload.terminal_width > 0
  ) {
    return clampInt(Math.floor(payload.terminal_width) - margin, 1, MAX_TARGET_WIDTH, 100);
  }
  const envCols = Number.parseInt(process.env.COLUMNS || '', 10);
  if (Number.isFinite(envCols) && envCols > 0) {
    return clampInt(envCols - margin, 1, MAX_TARGET_WIDTH, 100);
  }
  if (typeof process.stdout.columns === 'number' && process.stdout.columns > 0) {
    return clampInt(process.stdout.columns - margin, 1, MAX_TARGET_WIDTH, 100);
  }
  return 100;
}

function buildSessionSegment({ model, effort, mode, showMode, compact, order, style, sep }) {
  const modelText = compact && model.length > 14 ? `${model.slice(0, 13)}…` : model;
  const modelPart = style(ANSI.bold + ANSI.white, modelText);

  const effortText = effort ? formatEffort(effort, compact) : null;
  const effortPart = effortText ? style(getEffortColor(effort), effortText) : null;

  const modeText = showMode && mode ? formatMode(mode, compact) : null;
  const modePart = modeText ? style(getModeColor(mode), modeText) : null;

  const parts =
    order === 'mode-first'
      ? [modePart, modelPart, effortPart]
      : [modelPart, effortPart, modePart];

  return parts.filter(Boolean).join(sep);
}

function buildUsageSegment({
  ctx,
  metrics,
  windowTokens,
  quotaMode,
  showTokens,
  showWindowTokens,
  showPace,
  showPaceMarker,
  barStyle,
  showBars,
  compactPace,
  ctxBarWidth,
  quotaBarWidth,
  style,
  sep,
}) {
  // Context segment
  const ctxColor = getContextColor(ctx.usedPercent);
  const ctxPct = style(ctxColor, `${ctx.usedPercent}%`);
  const tokenStr =
    showBars && showTokens && ctx.usedTokens
      ? ` ${style(ANSI.dim, `(${formatTokens(ctx.usedTokens)})`)}`
      : '';
  const ctxLabel = style(ANSI.dim, 'ctx');
  const ctxSegment = showBars
    ? `${ctxLabel} ${renderBar(ctx.usedPercent / 100, ctxBarWidth, ctxColor, style, null, barStyle)} ${ctxPct}${tokenStr}`
    : `${ctxLabel} ${ctxPct}`;

  // 5h Quota segment
  let quotaSegment;
  if (!metrics) {
    quotaSegment = `${style(ANSI.dim, '5h')} ${style(ANSI.gray, '--')}`;
  } else {
    const qColor = getQuotaColor(metrics);
    const labelPrefix = metrics.isThirdParty ? '3p 5h' : '5h';
    const displayPct = quotaMode === 'remaining' ? metrics.remainingPercent : metrics.usedPercent;
    const pctSuffix = quotaMode === 'remaining' ? '% left' : '%';
    const barFraction = quotaMode === 'remaining' ? metrics.remainingFraction : metrics.usedFraction;
    const pacePip = quotaMode === 'used' && showPaceMarker ? metrics.elapsedFraction : null;

    const parts = [style(ANSI.dim, labelPrefix)];
    if (showBars) {
      parts.push(renderBar(barFraction, quotaBarWidth, qColor, style, pacePip, barStyle));
    }
    parts.push(style(qColor + (metrics.usedPercent >= 80 ? ANSI.bold : ''), `${displayPct}${pctSuffix}`));

    if (showWindowTokens && showTokens && windowTokens) {
      const formattedWindowTokens = formatTokens(windowTokens);
      if (formattedWindowTokens) {
        parts.push(style(ANSI.dim, `(${formattedWindowTokens})`));
      }
    }

    const resetStr = formatDuration(metrics.resetInSeconds);
    if (resetStr) {
      parts.push(style(ANSI.dim, `↺${resetStr}`));
    }

    if (showPace) {
      const paceTag = formatPaceTag(metrics, style, compactPace);
      if (paceTag) {
        parts.push(paceTag);
      }
    }

    quotaSegment = parts.join(' ');
  }

  return `${ctxSegment}${sep}${quotaSegment}`;
}

/**
 * Render the 1-line status bar string from a statusLine payload and optional fallback quota map.
 * Supports two split layouts:
 *  - 'usage-left' (default, matches agy): context & 5h quota on the left; mode │ model │ effort on the right.
 *  - 'model-left': model │ effort │ mode on the left; context & 5h quota on the right.
 */
export function renderStatusLine(payload, options = {}) {
  const {
    config = {},
    fallbackQuota = null,
    windowTokens = null,
    nowMs = Date.now(),
    widthOverride = null,
  } = options;

  const noColor = Boolean(config.noColor);
  const quotaMode = config.mode === 'remaining' ? 'remaining' : 'used';
  const layout = normalizeLayout(config.layout) || 'usage-left';
  const isUsageLeft = layout === 'usage-left';
  const showTokens = config.showTokens !== false;
  const showWindowTokens = Boolean(config.showWindowTokens);
  const showPace = config.showPace !== false;
  const showPaceMarker = config.showPaceMarker !== false;
  const barStyle =
    normalizeBarStyle(config.barStyle) || (config.ditherBars === false ? 'solid' : 'dither');
  const showMode = config.showMode !== false;
  const ctxBarWidth = clampInt(config.contextBarWidth, 1, 40, 8);
  const quotaBarWidth = clampInt(config.quotaBarWidth, 1, 40, 10);

  const targetWidth = resolveTargetWidth(payload, widthOverride, config);
  const style = createStyler(noColor);
  const sep = style(ANSI.gray, ' │ ');

  const { model, effort } = extractModelAndEffort(payload);
  const activeMode = extractMode(payload);
  const ctx = extractContextMetrics(payload);

  const stdinQuota = normalizeQuotaMap(payload);
  let selection = selectFiveHourBucket(stdinQuota, payload?.model);
  if (!selection && fallbackQuota) {
    selection = selectFiveHourBucket(normalizeQuotaMap(fallbackQuota), payload?.model);
  }
  const metrics = selection ? computeFiveHourMetrics(selection, nowMs) : null;
  const resolvedWindowTokens =
    typeof windowTokens === 'number' && Number.isFinite(windowTokens) && windowTokens > 0
      ? windowTokens
      : typeof payload?.window_tokens === 'number' && Number.isFinite(payload.window_tokens) && payload.window_tokens > 0
        ? payload.window_tokens
        : null;

  // Progressive layout tiers: pick the richest layout that fits within targetWidth
  const tiers = [
    { compactSession: false, showBars: true, showTokens, showPace, compactPace: false },
    { compactSession: false, showBars: true, showTokens: false, showPace, compactPace: true },
    { compactSession: true, showBars: false, showTokens: false, showPace, compactPace: true },
    { compactSession: true, showBars: false, showTokens: false, showPace: false, compactPace: true },
  ];

  const minGap = 2;
  const sessionCache = new Map();
  let chosen = null;

  for (const tier of tiers) {
    let cachedSession = sessionCache.get(tier.compactSession);
    if (!cachedSession) {
      const text = buildSessionSegment({
        model,
        effort,
        mode: activeMode,
        showMode,
        compact: tier.compactSession,
        order: isUsageLeft ? 'mode-first' : 'model-first',
        style,
        sep,
      });
      cachedSession = { text, width: visibleWidth(text) };
      sessionCache.set(tier.compactSession, cachedSession);
    }

    const usageText = buildUsageSegment({
      ctx,
      metrics,
      windowTokens: resolvedWindowTokens,
      quotaMode,
      showTokens: tier.showTokens,
      showWindowTokens,
      showPace: tier.showPace,
      showPaceMarker,
      barStyle,
      showBars: tier.showBars,
      compactPace: tier.compactPace,
      ctxBarWidth,
      quotaBarWidth,
      style,
      sep,
    });
    const usageWidth = visibleWidth(usageText);

    const left = isUsageLeft ? usageText : cachedSession.text;
    const leftW = isUsageLeft ? usageWidth : cachedSession.width;
    const right = isUsageLeft ? cachedSession.text : usageText;
    const rightW = isUsageLeft ? cachedSession.width : usageWidth;

    chosen = { left, right, leftW, rightW };

    if (leftW + minGap + rightW <= targetWidth) {
      const gap = targetWidth - leftW - rightW;
      return `${left}${' '.repeat(gap)}${right}`;
    }
  }

  // Ultra-narrow fallback: keep on one line with a compact separator
  if (chosen.leftW + 1 + chosen.rightW <= targetWidth) {
    return `${chosen.left} ${chosen.right}`;
  }
  return `${chosen.left}${sep}${chosen.right}`;
}
