# agy-bar

A fast, zero-dependency, 1-line in-terminal status bar for **Google Antigravity CLI (`agy`)** focused on your **5-hour quota**, **burn pace**, and **active context window**.

```text
Neon (H) │ ctx ██░░░░░░ 14% (149k) │ 5h ██░░░░┆░░░ 16% ↺1h35m ▼-52%
Carbon (H) │ ctx █████░░░ 68% (136k) │ 5h ███┃███░░░ 62% ↺3h30m ▲out ~1h50m
```

## What It Shows

1. **Active model**: Shortened for compact display (`Gemini Neon (High)` → `Neon (H)`, `Claude Opus 5.5` → `Claude Opus 5.5`).
2. **Context window**: Mini progress bar, percentage used, and token count on wide terminals (`≥ 96` columns).
3. **5-hour quota** (`gemini-5h` for Gemini models, automatically switching to `3p-5h` for Claude/GPT models):
   - **% used** (default; or `% left` with `--remaining`).
   - **Pace marker inside the bar**: `┆` marks where linear elapsed time sits in the 5-hour window; it turns into `┃` once your usage crosses ahead of linear pace.
   - **Reset countdown**: `↺1h35m` until the 5-hour window refreshes.
   - **Pace indicator**: Shows whether you are under pace (`▼-52%`), on pace, burning fast (`▲+14%`), or projected to hit the limit before reset (`▲out ~1h50m`).
4. **Responsive layout**: Automatically drops token counts on medium panes (`72–95` cols) and drops progress bars on narrow panes (`< 72` cols) so the bar stays on one clean line.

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
- `--no-tokens` — hide context token count
- `--no-pace` — hide pace pip and burn-rate indicator
- `--no-color` — disable ANSI colors (also respects `NO_COLOR`)
- `--width <cols>` — override terminal width for previewing

Optional config file at `~/.config/agy-bar/config.json`:

```json
{
  "mode": "used",
  "showTokens": true,
  "showPace": true,
  "noColor": false
}
```

## How Live Quota Fallback Works

`agy` pipes session state (including `model`, `context_window`, and `quota`) directly to `agy-bar` over `stdin` with zero subprocess overhead. If `stdin` does not include a 5-hour bucket, `agy-bar` reads a local cache (`~/.cache/agy-bar/quota-cache.json`) and triggers a detached background `agy usage --json` refresh so it never blocks `agy`'s 5-second status line timeout.
