export const FIVE_HOUR_SECONDS = 5 * 3600;
const MIN_ELAPSED_FOR_ETA_SECONDS = 5 * 60; // Avoid noisy ETAs in the first 5 minutes of a window

/**
 * Determine whether the active model belongs to the 3rd-party (Claude/GPT) quota group.
 */
export function isThirdPartyModel(model) {
  if (!model) return false;
  const bucket = typeof model.quota_bucket === 'string' ? model.quota_bucket.toLowerCase() : '';
  if (bucket.startsWith('3p')) return true;
  if (bucket.startsWith('gemini')) return false;

  const text = `${model.id || ''} ${model.display_name || ''}`.toLowerCase();
  return /\b(claude|opus|sonnet|haiku|gpt|o1|o3|o4|anthropic|openai)\b/.test(text);
}

/**
 * Normalize quota map from either agy statusLine stdin (`payload.quota`)
 * or `agy usage --json` output (`command.data.groups[].buckets[]`).
 */
export function normalizeQuotaMap(source) {
  if (!source || typeof source !== 'object') return {};

  // Format 1: `agy usage --json` output
  const groups = source?.command?.data?.groups;
  if (Array.isArray(groups)) {
    const map = {};
    for (const group of groups) {
      if (!Array.isArray(group?.buckets)) continue;
      for (const bucket of group.buckets) {
        if (bucket && typeof bucket.id === 'string') {
          map[bucket.id] = {
            remaining_fraction: bucket.remaining_fraction,
            reset_time: bucket.reset_time,
            reset_in_seconds: bucket.reset_in_seconds,
            window: bucket.window,
            disabled: bucket.disabled,
          };
        }
      }
    }
    return map;
  }

  // Format 2: `statusLine` stdin `quota` object
  if (source.quota && typeof source.quota === 'object' && !Array.isArray(source.quota)) {
    return source.quota;
  }

  // If this is a statusLine session payload without a `quota` map, don't treat top-level keys as buckets
  if (
    'model' in source ||
    'context_window' in source ||
    'terminal_width' in source ||
    'cycle_mode' in source ||
    'session_id' in source ||
    'conversation_id' in source
  ) {
    return {};
  }

  // Format 3: Already a bucket map
  return source;
}

function isUsableBucket(bucket) {
  if (!bucket || typeof bucket !== 'object') return false;
  if (bucket.disabled === true) return false;
  return typeof bucket.remaining_fraction === 'number' && Number.isFinite(bucket.remaining_fraction);
}

function isFiveHourBucketId(id, bucket) {
  if (bucket?.window === '5h') return true;
  return /(^|[-_])(5h|five[_-]?hour)($|[-_])/i.test(id);
}

/**
 * Select the most relevant 5-hour quota bucket for the active model.
 */
export function selectFiveHourBucket(quotaMap, model) {
  if (!quotaMap || typeof quotaMap !== 'object') return null;

  const thirdParty = isThirdPartyModel(model);
  const preferredOrder = [];

  // 1. Explicit quota_bucket on model if it is a 5h bucket
  const explicit = typeof model?.quota_bucket === 'string' ? model.quota_bucket : null;
  if (explicit && Object.hasOwn(quotaMap, explicit) && isFiveHourBucketId(explicit, quotaMap[explicit])) {
    preferredOrder.push(explicit);
  }

  // 2. Group-matched 5h bucket
  if (thirdParty) {
    preferredOrder.push('3p-5h', 'claude-5h', 'five_hour', 'gemini-5h');
  } else {
    preferredOrder.push('gemini-5h', 'five_hour', '3p-5h');
  }

  for (const id of preferredOrder) {
    if (Object.hasOwn(quotaMap, id) && isUsableBucket(quotaMap[id])) {
      return { id, bucket: quotaMap[id], isThirdParty: id.toLowerCase().startsWith('3p') };
    }
  }

  // 3. Any remaining enabled 5h bucket
  for (const [id, bucket] of Object.entries(quotaMap)) {
    if (isFiveHourBucketId(id, bucket) && isUsableBucket(bucket)) {
      return { id, bucket, isThirdParty: id.toLowerCase().startsWith('3p') };
    }
  }

  return null;
}

/**
 * Compute remaining seconds until reset from `reset_in_seconds` or ISO `reset_time`.
 */
export function resolveResetSeconds(bucket, nowMs = Date.now()) {
  if (!bucket || typeof bucket !== 'object') return null;

  if (typeof bucket.reset_in_seconds === 'number' && Number.isFinite(bucket.reset_in_seconds)) {
    return Math.max(0, Math.round(bucket.reset_in_seconds));
  }

  if (typeof bucket.reset_time === 'string' && bucket.reset_time.trim().length > 0) {
    const parsed = Date.parse(bucket.reset_time);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.round((parsed - nowMs) / 1000));
    }
  }

  return null;
}

/**
 * Compute 5-hour quota metrics: used/remaining fractions, reset countdown,
 * linear-time pace delta, and projected time-to-exhaustion when burning fast.
 */
export function computeFiveHourMetrics(selection, nowMs = Date.now()) {
  if (!selection || !selection.bucket) return null;

  const { id, bucket, isThirdParty } = selection;
  const remainingFraction = clamp(bucket.remaining_fraction, 0, 1);
  const usedFraction = clamp(1 - remainingFraction, 0, 1);
  const usedPercent = Math.round(usedFraction * 100);
  const remainingPercent = Math.round(remainingFraction * 100);

  const resetInSeconds = resolveResetSeconds(bucket, nowMs);
  const hasActiveWindow = resetInSeconds !== null && resetInSeconds > 0 && resetInSeconds <= FIVE_HOUR_SECONDS + 300;

  let elapsedSeconds = null;
  let elapsedFraction = null;
  let paceDelta = null; // positive => burning faster than linear pace
  let etaToLimitSeconds = null;
  let paceStatus = 'idle'; // 'idle' | 'under' | 'on' | 'fast' | 'critical' | 'exhausted'

  if (usedFraction >= 0.999) {
    paceStatus = 'exhausted';
    if (hasActiveWindow) {
      elapsedSeconds = clamp(FIVE_HOUR_SECONDS - resetInSeconds, 0, FIVE_HOUR_SECONDS);
      elapsedFraction = elapsedSeconds / FIVE_HOUR_SECONDS;
      paceDelta = usedFraction - elapsedFraction;
    }
  } else if (hasActiveWindow) {
    elapsedSeconds = clamp(FIVE_HOUR_SECONDS - resetInSeconds, 0, FIVE_HOUR_SECONDS);
    elapsedFraction = elapsedSeconds / FIVE_HOUR_SECONDS;
    paceDelta = usedFraction - elapsedFraction;

    if (elapsedSeconds >= MIN_ELAPSED_FOR_ETA_SECONDS && usedFraction > 0.01) {
      const burnRatePerSec = usedFraction / elapsedSeconds;
      const projectedExhaustSeconds = remainingFraction / burnRatePerSec;
      if (projectedExhaustSeconds < resetInSeconds) {
        etaToLimitSeconds = Math.max(60, Math.round(projectedExhaustSeconds));
      }
    }

    if (usedFraction >= 0.85 || (etaToLimitSeconds !== null && etaToLimitSeconds <= 30 * 60)) {
      paceStatus = 'critical';
    } else if (paceDelta > 0.05 || etaToLimitSeconds !== null) {
      paceStatus = 'fast';
    } else if (paceDelta < -0.05) {
      paceStatus = 'under';
    } else {
      paceStatus = 'on';
    }
  } else if (usedFraction > 0) {
    paceStatus = usedFraction >= 0.8 ? 'critical' : usedFraction >= 0.6 ? 'fast' : 'on';
  }

  return {
    id,
    isThirdParty,
    usedFraction,
    remainingFraction,
    usedPercent,
    remainingPercent,
    resetInSeconds,
    elapsedSeconds,
    elapsedFraction,
    paceDelta,
    etaToLimitSeconds,
    paceStatus,
  };
}

/**
 * Extract active context window metrics from statusLine stdin payload.
 */
export function extractContextMetrics(payload) {
  const cw = payload?.context_window;
  if (!cw || typeof cw !== 'object') {
    return {
      usedPercent: 0,
      remainingPercent: 100,
      usedTokens: null,
      windowSize: null,
      hasData: false,
    };
  }

  const usedPercent =
    typeof cw.used_percentage === 'number' && Number.isFinite(cw.used_percentage)
      ? clamp(Math.round(cw.used_percentage), 0, 100)
      : typeof cw.remaining_percentage === 'number' && Number.isFinite(cw.remaining_percentage)
        ? clamp(Math.round(100 - cw.remaining_percentage), 0, 100)
        : 0;

  let usedTokens = null;
  if (cw.current_usage && typeof cw.current_usage === 'object') {
    const inp = numberOrZero(cw.current_usage.input_tokens);
    const cacheRead = numberOrZero(cw.current_usage.cache_read_input_tokens);
    const cacheCreate = numberOrZero(cw.current_usage.cache_creation_input_tokens);
    const sum = inp + cacheRead + cacheCreate;
    if (sum > 0) usedTokens = sum;
  }
  if (usedTokens === null && typeof cw.total_input_tokens === 'number' && cw.total_input_tokens > 0) {
    usedTokens = cw.total_input_tokens;
  }

  const windowSize =
    typeof cw.context_window_size === 'number' && cw.context_window_size > 0
      ? cw.context_window_size
      : null;

  return {
    usedPercent,
    remainingPercent: 100 - usedPercent,
    usedTokens,
    windowSize,
    hasData: cw.current_usage !== null && (cw.used_percentage !== undefined || usedTokens !== null),
  };
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return '<1m';
  const totalMinutes = Math.round(s / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours === 0) return `${mins}m`;
  if (mins === 0) return `${hours}h`;
  return `${hours}h${String(mins).padStart(2, '0')}m`;
}

export function formatTokens(tokens) {
  if (tokens === null || tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return String(Math.round(tokens));
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function numberOrZero(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
