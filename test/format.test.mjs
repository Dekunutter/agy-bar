import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractMode,
  extractModelAndEffort,
  formatEffort,
  formatMode,
  formatModelName,
  renderBar,
  renderStatusLine,
  stripAnsi,
  visibleWidth,
} from '../src/format.mjs';

test('extractModelAndEffort and formatModelName separate model and effort cleanly', () => {
  assert.deepEqual(extractModelAndEffort({ display_name: 'Gemini Neon (High)' }), {
    model: 'Neon',
    effort: 'high',
  });
  assert.deepEqual(extractModelAndEffort({ display_name: 'Gemini 4 Hydrogen (Medium)' }), {
    model: 'Hydrogen',
    effort: 'medium',
  });
  assert.deepEqual(extractModelAndEffort({ display_name: 'Gemini Helium', effort: 'xhigh' }), {
    model: 'Helium',
    effort: 'xhigh',
  });
  assert.deepEqual(
    extractModelAndEffort({ model: { display_name: 'Gemini Neon (High)', effort: 'low' } }),
    { model: 'Neon', effort: 'low' },
  );
  assert.deepEqual(
    extractModelAndEffort({ model: { display_name: 'Gemini Neon' }, effort: { level: 'max' } }),
    { model: 'Neon', effort: 'max' },
  );
  assert.deepEqual(extractModelAndEffort({ display_name: 'Orchestrator (Neon)' }), {
    model: 'Orch (Neon)',
    effort: null,
  });
  assert.deepEqual(extractModelAndEffort({ display_name: 'Claude Opus 5.5' }), {
    model: 'Claude Opus 5.5',
    effort: null,
  });
  assert.deepEqual(extractModelAndEffort({ id: 'gemini-4-neon-xhigh', display_name: 'Gemini Neon' }), {
    model: 'Neon',
    effort: 'xhigh',
  });
  assert.equal(formatModelName({ display_name: 'Gemini Neon (High)' }), 'Neon');
  assert.equal(formatModelName(null), 'agy');
  assert.equal(formatEffort('xhigh', false), 'xhigh');
  assert.equal(formatEffort('xhigh', true), 'XH');
});

test('extractMode and formatMode handle agy cycle_mode and fallback keys', () => {
  assert.equal(extractMode({ cycle_mode: 'auto' }), 'auto');
  assert.equal(extractMode({ cycle_mode: 'accept-edits' }), 'accept-edits');
  assert.equal(extractMode({ cycle_mode: 'plan' }), 'plan');
  assert.equal(extractMode({ cycle_mode: '' }), 'default');
  assert.equal(extractMode({ mode: 'accept_edits' }), 'accept-edits');
  assert.equal(extractMode({ permission_mode: 'plan' }), 'plan');
  assert.equal(extractMode({ model: { display_name: 'Gemini Neon' } }), 'default');
  assert.equal(extractMode({}), null);

  assert.equal(formatMode('accept-edits', false), 'accept-edits');
  assert.equal(formatMode('accept-edits', true), 'edits');
  assert.equal(formatMode('default', true), 'def');
});

test('renderBar embeds pace marker accurately when uncrossed and crossed', () => {
  const plain = (_code, t) => t;
  // 20% filled (2 cells), 60% elapsed (index 6 -> uncrossed '┆')
  const under = renderBar(0.2, 10, '', plain, 0.6);
  assert.equal(under, '██░░░░┆░░░');

  // 70% filled (7 cells), 30% elapsed (index 3 -> crossed '┃')
  const over = renderBar(0.7, 10, '', plain, 0.3);
  assert.equal(over, '███┃███░░░');
});

test('renderStatusLine aligns model/effort/mode left and context/quota right across widths', () => {
  const payload = {
    model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high' },
    cycle_mode: 'accept-edits',
    context_window: {
      used_percentage: 24,
      current_usage: { input_tokens: 80000, cache_read_input_tokens: 4000 },
    },
    quota: {
      'gemini-5h': { remaining_fraction: 0.4, reset_in_seconds: 3 * 3600 },
    },
  };

  const wide = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 110 });
  assert.equal(visibleWidth(wide), 110);
  assert.match(wide, /^Neon │ high │ accept-edits\s{2,}ctx ██░░░░░░ 24% \(84k\) │ 5h ████┃█░░░░ 60% ↺3h ▲out ~1h20m$/);

  const medium = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 80 });
  assert.equal(visibleWidth(medium), 80);
  assert.equal(medium.includes('(84k)'), false);
  assert.match(medium, /^Neon │ high │ accept-edits\s{2,}ctx ██░░░░░░ 24% │ 5h ████┃█░░░░ 60% ↺3h ▲~1h20m$/);

  const narrow = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 60 });
  assert.equal(visibleWidth(narrow), 60);
  assert.equal(narrow.includes('█'), false);
  assert.match(narrow, /^Neon │ H │ edits\s{2,}ctx 24% │ 5h 60% ↺3h ▲~1h20m$/);
});

test('renderStatusLine supports remaining mode, showMode:false, and ANSI color stripping', () => {
  const payload = {
    model: { display_name: 'Claude Opus 5.5' },
    cycle_mode: 'plan',
    context_window: { used_percentage: 10 },
    quota: {
      '3p-5h': { remaining_fraction: 0.72, reset_in_seconds: 7200 },
    },
  };

  const colored = renderStatusLine(payload, {
    config: { mode: 'remaining', noColor: false },
    widthOverride: 100,
  });
  assert.ok(colored.includes('\x1b['));
  const plain = stripAnsi(colored);
  assert.equal(visibleWidth(colored), 100);
  assert.match(plain, /^Claude Opus 5\.5 │ plan\s{2,}ctx █░░░░░░░ 10% │ 3p 5h ███████░░░ 72% left ↺2h/);

  const noMode = renderStatusLine(payload, {
    config: { mode: 'remaining', noColor: true, showMode: false },
    widthOverride: 100,
  });
  assert.equal(noMode.includes('plan'), false);
  assert.match(noMode, /^Claude Opus 5\.5\s{2,}ctx █░░░░░░░ 10% │ 3p 5h/);
});

test('renderStatusLine handles empty payload without throwing', () => {
  const line = renderStatusLine({}, { config: { noColor: true }, widthOverride: 100 });
  assert.equal(visibleWidth(line), 100);
  assert.match(line, /^agy\s{2,}ctx ░░░░░░░░ 0% │ 5h --$/);
});
