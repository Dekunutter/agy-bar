import assert from 'node:assert/strict';
import test from 'node:test';
import { formatModelName, renderBar, renderStatusLine, stripAnsi } from '../src/format.mjs';

test('formatModelName shortens Gemini and Orchestrator names cleanly', () => {
  assert.equal(formatModelName({ display_name: 'Gemini Neon (High)' }), 'Neon (H)');
  assert.equal(formatModelName({ display_name: 'Gemini 4 Hydrogen (Medium)' }), 'Hydrogen (M)');
  assert.equal(formatModelName({ display_name: 'Gemini Helium', effort: 'xhigh' }), 'Helium (XH)');
  assert.equal(formatModelName({ display_name: 'Orchestrator (Neon)' }), 'Orch (Neon)');
  assert.equal(formatModelName({ display_name: 'Claude Opus 5.5' }), 'Claude Opus 5.5');
  assert.equal(formatModelName(null), 'agy');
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

test('renderStatusLine adapts across wide, medium, and narrow widths', () => {
  const payload = {
    model: { id: 'gemini-4-neon-high', display_name: 'Gemini Neon (High)', effort: 'high' },
    context_window: {
      used_percentage: 24,
      current_usage: { input_tokens: 80000, cache_read_input_tokens: 4000 },
    },
    quota: {
      'gemini-5h': { remaining_fraction: 0.4, reset_in_seconds: 3 * 3600 },
    },
  };

  const wide = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 110 });
  assert.match(wide, /^Neon \(H\) │ ctx ██░░░░░░ 24% \(84k\) │ 5h ████┃█░░░░ 60% ↺3h ▲out ~1h20m$/);

  const medium = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 80 });
  assert.equal(medium.includes('(84k)'), false);
  assert.match(medium, /▲~1h20m/);

  const narrow = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 60 });
  assert.equal(narrow.includes('█'), false);
  assert.match(narrow, /^Neon \(H\) │ ctx 24% │ 5h 60% ↺3h ▲~1h20m$/);
});

test('renderStatusLine supports remaining mode and ANSI color stripping', () => {
  const payload = {
    model: { display_name: 'Claude Opus 5.5' },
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
  assert.match(plain, /^Claude Opus 5\.5 │ ctx █░░░░░░░ 10% │ 3p 5h ███████░░░ 72% left ↺2h/);
});

test('renderStatusLine handles empty payload without throwing', () => {
  const line = renderStatusLine({}, { config: { noColor: true }, widthOverride: 100 });
  assert.equal(line, 'agy │ ctx ░░░░░░░░ 0% │ 5h --');
});
