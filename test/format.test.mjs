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

test('renderBar supports dither, smooth, shade, and solid bar styles', () => {
  const plain = (_code, t) => t;

  // dither (default): Braille pixel-dithered edge
  assert.equal(renderBar(0.1, 10, '', plain, null, 'dither'), '█░░░░░░░░░');
  assert.equal(renderBar(0.11, 10, '', plain, null, 'dither'), '█░░░░░░░░░');
  assert.equal(renderBar(0.12, 10, '', plain, null, 'dither'), '█⠅░░░░░░░░');
  assert.equal(renderBar(0.14, 10, '', plain, null, 'dither'), '█⡇░░░░░░░░');
  assert.equal(renderBar(0.16, 10, '', plain, null, 'dither'), '█⡷░░░░░░░░');
  assert.equal(renderBar(0.18, 10, '', plain, null, 'dither'), '█⣷░░░░░░░░');
  assert.equal(renderBar(0.19, 10, '', plain, null, 'dither'), '██░░░░░░░░');

  // smooth: crisp 1/8th-cell fractional horizontal blocks
  assert.equal(renderBar(0.12, 10, '', plain, null, 'smooth'), '█▏░░░░░░░░');
  assert.equal(renderBar(0.16, 10, '', plain, null, 'smooth'), '█▋░░░░░░░░');
  assert.equal(renderBar(0.19, 10, '', plain, null, 'smooth'), '█▉░░░░░░░░');

  // shade: Unicode shade blocks (▒/▓)
  assert.equal(renderBar(0.13, 10, '', plain, null, 'shade'), '█▒░░░░░░░░');
  assert.equal(renderBar(0.16, 10, '', plain, null, 'shade'), '█▓░░░░░░░░');

  // solid (or boolean false): rounded whole blocks only
  assert.equal(renderBar(0.13, 10, '', plain, null, 'solid'), '█░░░░░░░░░');
  assert.equal(renderBar(0.16, 10, '', plain, null, false), '██░░░░░░░░');
});

test('renderStatusLine defaults to usage-left (agy order) and supports configurable model-left layout', () => {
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

  // Default layout: usage-left (ctx/5h on left, mode │ model │ effort on right)
  const wide = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 110 });
  assert.equal(visibleWidth(wide), 110);
  assert.match(wide, /^ctx ██░░░░░░ 24% \(84k\) │ 5h ████┃█░░░░ 60% ↺3h ▲out ~1h20m\s{2,}accept-edits │ Neon │ high$/);

  const medium = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 80 });
  assert.equal(visibleWidth(medium), 80);
  assert.equal(medium.includes('(84k)'), false);
  assert.match(medium, /^ctx ██░░░░░░ 24% │ 5h ████┃█░░░░ 60% ↺3h ▲~1h20m\s{2,}accept-edits │ Neon │ high$/);

  const narrow = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 60 });
  assert.equal(visibleWidth(narrow), 60);
  assert.equal(narrow.includes('█'), false);
  assert.match(narrow, /^ctx 24% │ 5h 60% ↺3h ▲~1h20m\s{2,}edits │ Neon │ H$/);

  // Configurable model-left layout (model │ effort │ mode on left, ctx/5h on right)
  const modelLeft = renderStatusLine(payload, {
    config: { noColor: true, layout: 'model-left' },
    widthOverride: 110,
  });
  assert.equal(visibleWidth(modelLeft), 110);
  assert.match(modelLeft, /^Neon │ high │ accept-edits\s{2,}ctx ██░░░░░░ 24% \(84k\) │ 5h ████┃█░░░░ 60% ↺3h ▲out ~1h20m$/);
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
  assert.match(plain, /^ctx ⣷░░░░░░░ 10% │ 3p 5h ███████⠅░░ 72% left ↺2h.*\s{2,}plan │ Claude Opus 5\.5$/);

  const noMode = renderStatusLine(payload, {
    config: { mode: 'remaining', noColor: true, showMode: false },
    widthOverride: 100,
  });
  assert.equal(noMode.includes('plan'), false);
  assert.match(noMode, /^ctx ⣷░░░░░░░ 10% │ 3p 5h .*\s{2,}Claude Opus 5\.5$/);
});

test('renderStatusLine supports showPaceMarker:false and all barStyle options', () => {
  const payload = {
    model: { display_name: 'Gemini Neon (High)' },
    cycle_mode: 'auto',
    context_window: { used_percentage: 33 },
    quota: { 'gemini-5h': { remaining_fraction: 0.74, reset_in_seconds: 4 * 3600 } },
  };

  // Default: dither + pace marker inside bar
  const def = renderStatusLine(payload, { config: { noColor: true }, widthOverride: 105 });
  assert.match(def, /ctx ██⡷░░░░░ 33%/);
  assert.match(def, /5h ██┃░░░░░░░ 26%/);

  // showPaceMarker: false keeps text pace indicator while removing ┃ from bar
  const noMarker = renderStatusLine(payload, {
    config: { noColor: true, showPaceMarker: false },
    widthOverride: 105,
  });
  assert.equal(noMarker.includes('┃'), false);
  assert.equal(noMarker.includes('┆'), false);
  assert.match(noMarker, /5h ██⡷░░░░░░░ 26% ↺4h ▲out ~/);

  // showPace: false hides text pace indicator while keeping ┃ marker inside bar
  const noPaceText = renderStatusLine(payload, {
    config: { noColor: true, showPace: false },
    widthOverride: 105,
  });
  assert.equal(noPaceText.includes('▲'), false);
  assert.equal(noPaceText.includes('out'), false);
  assert.match(noPaceText, /5h ██┃░░░░░░░ 26% ↺4h\s/);

  // smooth style
  const smooth = renderStatusLine(payload, {
    config: { noColor: true, barStyle: 'smooth', showPaceMarker: false },
    widthOverride: 105,
  });
  assert.match(smooth, /ctx ██▋░░░░░ 33%/);
  assert.match(smooth, /5h ██▋░░░░░░░ 26%/);

  // shade style
  const shade = renderStatusLine(payload, {
    config: { noColor: true, barStyle: 'shade', showPaceMarker: false },
    widthOverride: 105,
  });
  assert.match(shade, /ctx ██▓░░░░░ 33%/);
  assert.match(shade, /5h ██▓░░░░░░░ 26%/);

  // solid style / ditherBars: false
  const solid = renderStatusLine(payload, {
    config: { noColor: true, ditherBars: false, showPaceMarker: false },
    widthOverride: 105,
  });
  assert.match(solid, /ctx ███░░░░░ 33%/);
  assert.match(solid, /5h ███░░░░░░░ 26%/);
});

test('renderStatusLine handles empty payload without throwing', () => {
  const line = renderStatusLine({}, { config: { noColor: true }, widthOverride: 100 });
  assert.equal(visibleWidth(line), 100);
  assert.match(line, /^ctx ░░░░░░░░ 0% │ 5h --\s{2,}agy$/);
});
