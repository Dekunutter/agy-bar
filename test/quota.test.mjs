import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeFiveHourMetrics,
  extractContextMetrics,
  formatDuration,
  formatTokens,
  isThirdPartyModel,
  normalizeQuotaMap,
  selectFiveHourBucket,
} from '../src/quota.mjs';

test('isThirdPartyModel identifies Gemini vs Claude/GPT models', () => {
  assert.equal(isThirdPartyModel({ id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)' }), false);
  assert.equal(isThirdPartyModel({ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }), true);
  assert.equal(isThirdPartyModel({ id: 'gpt-5', display_name: 'GPT-5' }), true);
  assert.equal(isThirdPartyModel({ id: 'custom', quota_bucket: '3p-5h' }), true);
  assert.equal(isThirdPartyModel({ id: 'custom', quota_bucket: 'gemini-5h' }), false);
});

test('normalizeQuotaMap parses agy usage --json format', () => {
  const usageJson = {
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.96 },
              {
                id: 'gemini-5h',
                window: '5h',
                remaining_fraction: 0.8408988,
                reset_time: '2027-01-01T07:45:10Z',
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 1 }],
          },
        ],
      },
    },
  };

  const map = normalizeQuotaMap(usageJson);
  assert.equal(map['gemini-5h'].remaining_fraction, 0.8408988);
  assert.equal(map['3p-5h'].remaining_fraction, 1);
  assert.equal(map['gemini-weekly'].remaining_fraction, 0.96);
});

test('selectFiveHourBucket picks group-appropriate 5h bucket and skips disabled', () => {
  const quota = {
    'gemini-weekly': { remaining_fraction: 0.95 },
    'gemini-5h': { remaining_fraction: 0.84, reset_in_seconds: 5400 },
    '3p-5h': { remaining_fraction: 0.7, reset_in_seconds: 10800 },
  };

  const gem = selectFiveHourBucket(quota, { display_name: 'Gemini Neon (High)' });
  assert.equal(gem.id, 'gemini-5h');
  assert.equal(gem.isThirdParty, false);

  const claude = selectFiveHourBucket(quota, { display_name: 'Claude Opus 5.5' });
  assert.equal(claude.id, '3p-5h');
  assert.equal(claude.isThirdParty, true);

  const disabledQuota = {
    'gemini-5h': { remaining_fraction: 0.84, disabled: true },
    '3p-5h': { remaining_fraction: 0.7 },
  };
  const fallback = selectFiveHourBucket(disabledQuota, { display_name: 'Gemini Neon' });
  assert.equal(fallback.id, '3p-5h');
});

test('computeFiveHourMetrics calculates under-pace, fast burn ETA, and exhausted states', () => {
  const now = Date.parse('2027-01-01T06:09:30Z');

  // Under pace: 16% used, 1h35m remaining (68% elapsed)
  const under = computeFiveHourMetrics(
    {
      id: 'gemini-5h',
      isThirdParty: false,
      bucket: { remaining_fraction: 0.84, reset_time: '2027-01-01T07:45:10Z' },
    },
    now,
  );
  assert.equal(under.usedPercent, 16);
  assert.equal(under.remainingPercent, 84);
  assert.equal(under.paceStatus, 'under');
  assert.equal(under.etaToLimitSeconds, null);
  assert.ok(under.paceDelta < -0.4);

  // Burning fast: 60% used after 2h elapsed (3h remaining -> 10800s)
  // Burn rate = 30%/h => 40% left => ~80m (4800s) to exhaustion
  const fast = computeFiveHourMetrics(
    {
      id: 'gemini-5h',
      isThirdParty: false,
      bucket: { remaining_fraction: 0.4, reset_in_seconds: 3 * 3600 },
    },
    now,
  );
  assert.equal(fast.usedPercent, 60);
  assert.equal(fast.paceStatus, 'fast');
  assert.ok(fast.etaToLimitSeconds !== null);
  assert.ok(Math.abs(fast.etaToLimitSeconds - 4800) <= 60);

  // Early window (<5m elapsed) should not produce noisy ETA
  const early = computeFiveHourMetrics(
    {
      id: 'gemini-5h',
      isThirdParty: false,
      bucket: { remaining_fraction: 0.9, reset_in_seconds: 5 * 3600 - 120 },
    },
    now,
  );
  assert.equal(early.etaToLimitSeconds, null);

  // Idle (100% remaining, no reset timer)
  const idle = computeFiveHourMetrics(
    {
      id: '3p-5h',
      isThirdParty: true,
      bucket: { remaining_fraction: 1 },
    },
    now,
  );
  assert.equal(idle.usedPercent, 0);
  assert.equal(idle.paceStatus, 'idle');

  // Exhausted
  const exhausted = computeFiveHourMetrics(
    {
      id: 'gemini-5h',
      isThirdParty: false,
      bucket: { remaining_fraction: 0, reset_in_seconds: 3600 },
    },
    now,
  );
  assert.equal(exhausted.usedPercent, 100);
  assert.equal(exhausted.paceStatus, 'exhausted');
});

test('extractContextMetrics handles populated and null context windows', () => {
  const active = extractContextMetrics({
    context_window: {
      used_percentage: 14.4,
      total_input_tokens: 88244,
      context_window_size: 1048576,
      current_usage: {
        input_tokens: 63382,
        cache_read_input_tokens: 20857,
        cache_creation_input_tokens: 0,
      },
    },
  });
  assert.equal(active.usedPercent, 14);
  assert.equal(active.usedTokens, 84239);
  assert.equal(active.hasData, true);

  const empty = extractContextMetrics({ context_window: { current_usage: null } });
  assert.equal(empty.usedPercent, 0);
  assert.equal(empty.usedTokens, null);
  assert.equal(empty.hasData, false);
});

test('formatDuration and formatTokens produce compact human labels', () => {
  assert.equal(formatDuration(25), '<1m');
  assert.equal(formatDuration(42 * 60), '42m');
  assert.equal(formatDuration(2 * 3600), '2h');
  assert.equal(formatDuration(5740), '1h36m');

  assert.equal(formatTokens(850), '850');
  assert.equal(formatTokens(84239), '84k');
  assert.equal(formatTokens(1_250_000), '1.3M');
});
