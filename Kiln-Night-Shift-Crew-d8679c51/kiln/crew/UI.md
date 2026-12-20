# Crew console

A window onto the night shift: the three agents and what each is doing, the work order
the Scout picked, the change the Fixer made, and the log the Gatekeeper's decision comes
from. It reads the files the crew already writes; it does not change how the crew works.

## Run it

```bash
npm run ui                 # http://127.0.0.1:7787
npm run ui -- --port 8080
npm run ui -- --host 0.0.0.0        # reachable from another machine on the LAN
npm run ui -- --demo                # sample data, for looking at the screen before a run
```

Leave the console open and start the crew from it with **Start**, or keep running
`npm start` in a terminal and the console follows the same run files either way.
`Pause` stops a crew the console started; a crew started by hand is not touched.

It adds no dependency: `node:http` and the standard library only.

## What it reads

| File | Used for |
|---|---|
| `runs/night-shift.log` | the activity strip, the crew's current stage, the check result |
| `runs/state.json` | the run window, rounds, gate, issue counts |
| `runs/work-orders/current.json` | the work order header: issue, file, rule, instruction |
| `runs/checkpoints/` | which round is running and how many are done |
| `runs/refusals.jsonl` | the refused count in the rail |
| `git diff` in `TARGET_DIR` | the code pane and the review card |

Nothing is cached: every five seconds the console re-reads those files, and the log is
streamed as it grows.

## What it writes

Only two things:

- `crew/.env`, when you press **Save settings** in Settings. It rewrites just the keys you
  changed and keeps every comment and unknown key. The file is already in `.gitignore`.
- `runs/` — the crew's own output directory, when you start a run from the console.

The API key is never shown back: the field stays empty, and the screen only reports
whether a key is stored.

## Settings

**Model provider** — provider preset, base URL, model, API key, plus the SonarQube project
and token. These are the same `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY`, `SONAR_PROJECT`
and `SONAR_TOKEN` values the crew already reads in `crew/src/config.mjs`, so a save takes
effect on the next run.

**Appearance** — dark or light, remembered in the browser.

**Keep awake** — while a run is active the page holds a screen wake lock and re-arms it
when the window regains focus. If the system refuses the lock it falls back to a looping
silent audio stream. Either way the elapsed clock ticks, the run dot breathes and the last
log line carries a blinking cursor, so there is always motion on screen.

## Endpoints

| Route | Purpose |
|---|---|
| `GET /api/summary` | everything the Live Crew screen draws, in one object |
| `GET /api/log` | color-classified `runs/night-shift.log` entries and automatic Kiln flaw diagnostics |
| `GET /api/report` | structured Morning Report data, `runs/morning-report.md`, and refusals |
| `POST /api/report/generate` | regenerates `runs/morning-report.md` and `runs/morning-report.json` |
| `GET /api/settings` / `POST /api/settings` | read or write the settings above |
| `POST /api/run` `{action:"start"\|"stop"\|"reset"}` | start, stop, or reset the crew |
| `GET /api/events` | server-sent events with the newest log lines |

The server binds to `127.0.0.1` by default. It has no authentication, so leave it there
unless the network it is on is trusted.

## Where every number on screen comes from

There are no constants in the UI. Each element is derived from a crew file or from git:

| On screen | Source |
|---|---|
| Crew state (idle / working / waiting) | the newest stage event in `runs/night-shift.log`, plus whether a run is live |
| Each agent's second line | its newest log event (`scout.order`, `fixer.checks`, `fixer.review`, `gate.*`) |
| Work order title, issue key, file, rule | `runs/work-orders/current.json` |
| Round counter, run window, kept / reverted | `runs/state.json`, `runs/checkpoints/` |
| Code pane and its tabs | `git diff --unified=8` inside `TARGET_DIR`; tabs are only the files that really differ |
| Fixer review card | the `fixer.review` log line and the diff stat |
| Activity strip | `runs/night-shift.log`, streamed over SSE |
| Gate, checks, refused count | `runs/state.json`, `runs/refusals.jsonl` (unique issue keys), the `fixer.checks` line |
| Tokens, turns | `fixer.tirion.end` lines (`tokensIn`, `tokensOut`); shows `no turns yet` at zero |
| Branch, commit, repo | `git branch`, `git rev-parse`, the remote |
| Version in the header | `crew/package.json` |
| Settings | `crew/.env` through `crew/src/config.mjs` |
| Keep awake | the browser's screen wake lock, reported as held or not |

Every panel starts empty with an honest line ("no run yet", "nothing staged yet") and fills
as the crew writes. Sample data exists only under `--demo`, and while it is on the header
carries a `preview data` chip.

## Layout at other sizes

The window is responsive, not just scaled. It was checked at 1440×900, 1024×768, 768×1024
and 390×844.

| Width | Left rail | Code pane | Status bar |
|---|---|---|---|
| > 1200px | fixed 304px column, review card floats over the code | full width, wraps long lines off to the right | one line |
| 981–1200px | 264px column, review card sits in the flow under the code | full width | one line |
| 641–980px | becomes a single row above the code: the three cards, the run block and the settings gear all fit without sideways scrolling (the state word shortens to Work/Wait so the agent names stay whole) | full width, line numbers stay pinned, long lines scroll horizontally | one line |
| ≤ 640px | two rows: crew cards scroll, run block and gear underneath; state shows as a coloured dot to keep the agent names whole | full width, gutter pinned, horizontal scroll | wraps to two lines instead of clipping |

Nothing overlaps at any width: the panes are a grid that reflows, the review card moves
from floating to in-flow, and the log strip shows fewer lines rather than a squeezed font.
The status bar is the last row of the flex column, not a fixed overlay, so no pane hides
behind it; the code pane, the settings body and (on a phone) the crew strip scroll inside
their own boxes. Checked at 390x844 and 768x1024: the settings body scrolls 819px of content
in a 584px box, and at its end the last card finishes 12px above the status bar, with the
Save button, the theme row and the keep-awake switch all reachable; the last activity line
sits above the bar at every width.

## Deep links

| Query | Effect |
|---|---|
| `?view=settings` | opens Settings directly |
| `?theme=light` / `?theme=dark` | forces a theme for this load |
| `?nostream=1` | disables the SSE stream (used for screenshots) |
