# agy-bar

A fast, zero-dependency, 1-line in-terminal status bar for **Google Antigravity CLI (`agy`)** focused on your **5-hour quota**, **burn pace**, and **active context window**.

```text
ctx █░░░░░░░ 14% (149k) │ 5h ██░░░░┆░░░ 16% ↺1h35m ▼-52%                               auto │ Neon │ high
ctx █████░░░ 68% (136k) │ 5h ███┃██░░░░ 62% ↺3h30m ▲out ~55m                         plan │ Carbon │ high
```

## What It Shows

**Left side** (default `usage-left` layout, matching `agy`'s built-in status bar) — context & quota usage:
1. **Context window**: Mini progress bar, percentage used, and token count when space allows.
2. **5-hour quota** (`gemini-5h` for Gemini models, automatically switching to `3p-5h` for Claude/GPT models):
   - **% used** (default; or `% left` with `--remaining`).
   - **Pace marker inside the bar**: `┆` marks where linear elapsed time sits in the 5-hour window; it turns into `┃` once your usage crosses ahead of linear pace.
   - **Reset countdown**: `↺1h35m` until the 5-hour window refreshes.
   - **Pace indicator**: Shows whether you are under pace (`▼-52%`), on pace, burning fast (`▲+14%`), or projected to hit the limit before reset (`▲out ~1h50m`).

**Right side** — active session state (`mode │ model │ effort`):
3. **Mode**: Current `agy` execution mode (`auto`, `accept-edits`, `plan`, `default`), color-coded for quick scanning.
4. **Model**: Shortened for compact display (`Gemini Neon (High)` → `Neon`, `Claude Opus 5.5` → `Claude Opus 5.5`).
5. **Effort**: Reasoning effort level (`low`, `medium`, `high`, `xhigh`, `max`), automatically extracted from `model.effort` or the model display label.
6. **Configurable layout & responsive widths**: Switch sides with `--layout model-left` (or `"layout": "model-left"` in `config.json`) to place `model │ effort │ mode` on the left and usage on the right. Automatically drops token counts, progress bars, and compacts effort/mode tags on narrower panes so the bar stays cleanly aligned on one line.

## Install

```bash
cd /Users/jordangriffin/programming/agy-bar
npm link
agy-bar install
```

Or configure it directly inside a running `agy` session:

```text
/statusline agy-bar
```

To keep `agy`'s built-in status line stacked above `agy-bar`:

```bash
agy-bar install --stack
```

## Commands

| Command | Description |
| --- | --- |
| `agy-bar` | Renders from `agy` stdin JSON (or prints a live preview when run in a terminal) |
| `agy-bar install [flags]` | Writes `statusLine` to `~/.gemini/antigravity-cli/settings.json` (creates a `.agy-bar.bak` backup) |
| `agy-bar uninstall` | Removes `statusLine` from `~/.gemini/antigravity-cli/settings.json` |
| `agy-bar preview --demo` | Shows a gallery of states (calm, on pace, burning fast, critical, 3p, narrow) |
| `agy-bar preview --live` | Queries `agy usage --json` and renders your current live 5-hour quota |
| `agy-bar doctor` | Verifies Node, `agy`, `agy-bar` PATH, `settings.json`, and live 5h quota access |

## Options & Configuration

CLI flags (can also be passed to `agy-bar install`):

- `--used` (default) / `--remaining`
- `--layout <usage-left|model-left>` — put usage on the left & `mode │ model │ effort` on the right (`usage-left`, default), or `model │ effort │ mode` on the left & usage on the right (`model-left`)
- `--bar-style <dither|smooth|shade|solid>` — choose sub-cell leading-edge style:
  - `dither` (default) — crisp pixel-dithered Braille dots (`⠅⡇⡗⡷⣷`)
  - `smooth` — 1/8th-cell fractional horizontal blocks (`▏▎▍▌▋▊▉`)
  - `shade` — Unicode shade blocks (`▒▓`)
  - `solid` — whole-cell blocks only (`█░`)
- `--no-tokens` — hide context token count
- `--window-tokens` — show cumulative tokens used across local `agy` sessions in the current 5h usage window (tracked in `~/.cache/agy-bar/window-tokens.json`; off by default)
- `--no-pace` — hide pace pip and burn-rate indicator
- `--no-pace-marker` — hide the `┆`/`┃` pace marker inside the 5h bar (keeps text pace indicator)
- `--no-dither` — shorthand for `--bar-style solid`
- `--no-mode` — hide current agent execution mode
- `--no-color` — disable ANSI colors (also respects `NO_COLOR`)
- `--width <cols>` — override terminal width for previewing

Optional config file at `~/.config/agy-bar/config.json`:

```json
{
  "mode": "used",
  "layout": "usage-left",
  "barStyle": "dither",
  "showTokens": true,
  "showWindowTokens": false,
  "showPace": true,
  "showPaceMarker": true,
  "showMode": true,
  "noColor": false
}
```

## How Live Quota Fallback Works

`agy` pipes session state (including `model`, `context_window`, and `quota`) directly to `agy-bar` over `stdin` with zero subprocess overhead. If `stdin` does not include a 5-hour bucket, `agy-bar` reads a local cache (`~/.cache/agy-bar/quota-cache.json`) and triggers a detached background `agy usage --json` refresh so it never blocks `agy`'s 5-second status line timeout.
