# Omega workspace triage team

Two cooperating [Omega](https://github.com/future-agi/omega) agents that triage a workspace:

1. **Scanner** walks the target folder for `TODO` / `FIXME` / `HACK` / `XXX` markers and oversized files, then turns the raw scan into a compact JSON brief.
2. **Prioritizer** takes that brief, scores the findings and writes a timestamped Markdown digest.

Every workflow step is checkpointed to disk. If the process crashes or is stopped, `--resume` continues from the last saved step instead of starting over.

## Requirements

- Node.js 22 or newer (developed on Node 26)
- npm

## Setup

```powershell
npm install
Copy-Item .env.example .env   # optional: every value has a default
```

The CLI loads `.env` when it exists, so `.env.example` is a working starting point. Without `OMEGA_LIVE_MODEL` the team runs fully offline with deterministic function models and needs no API key.

## Run

```powershell
npm start          # fresh triage
npm run resume     # continue from state/checkpoint.json
npm test           # unit tests + crash-and-resume end-to-end test
```

To watch the crash/resume path yourself:

```powershell
$env:TRIAGE_CRASH_AFTER_SUPERSTEP = "2"
npm start          # exits with code 7 after the scanner checkpoint
Remove-Item Env:TRIAGE_CRASH_AFTER_SUPERSTEP
npm run resume     # finishes the run from where it stopped
```

## What a run writes

| Path | Contents |
| --- | --- |
| `runs/run-<timestamp>-<runId>.jsonl` | One line per event with an ISO timestamp: workflow steps, tool calls, checkpoints, failures. |
| `state/checkpoint.json` | Latest durable checkpoint (workflow checkpoint + run id + attempt). Written atomically via temp file + rename. |
| `state/journal.jsonl` | Durable tool-call journal, so finished tool calls are not repeated on resume. |
| `state/memory.json` | Agent memory persisted by `@future-agi/omega-memory`. |
| `digests/triage-<timestamp>.md` | The digest the prioritizer produced. |

## How the durability works

The team is an Omega workflow (`src/team.js`):

```
start -> scan (tool) -> scanner (agent) -> prioritizer (agent) -> save (tool) -> done
```

`AgentWorkflowRunner` checkpoints after every superstep. The callback in `src/team.js` writes each checkpoint through `src/checkpoint.js`, which saves to a temporary file and renames it into place, so a crash mid-write cannot truncate the previous checkpoint. On `--resume`, the same envelope is loaded and handed back to `runner.resume()`, and the tool journal keeps already-completed tool calls from running twice.

The two agents hand work to each other through the workflow: the scanner's answer is the prioritizer's input (`inputFrom: nodes.scanner.content`).

## Configuration

All settings are environment variables documented in `.env.example`: `TRIAGE_ROOT`, `TRIAGE_MAX_FILE_BYTES`, `TRIAGE_MAX_FILES`, `TRIAGE_EXCLUDE`, `RUNS_DIR`, `STATE_DIR`, `DIGESTS_DIR`, `LOG_LEVEL`, and the optional `OMEGA_LIVE_MODEL` / vendor keys.

## Packages

- `@future-agi/omega-core` – workflow runner, runtime, checkpoint and journal plumbing
- `@future-agi/omega-sdk` – `agent` and `tool` definitions
- `@future-agi/omega-memory` – file-backed memory store

Only these `@future-agi` packages are used. Nothing is installed from the unrelated `@omega` scope.

## Quality checks

- `npm test` runs the unit tests and an end-to-end test that crashes a child process after superstep 2 and resumes it.
- `sonar-project.properties` configures the SonarQube analysis, and `sonar-scanner` is a dev dependency.
- To run the analysis, set `SONAR_HOST_URL` and `SONAR_TOKEN` for your SonarQube server (or SonarCloud), then run `npx sonar-scanner`. On Windows keep the scanner cache inside the repo with `$env:SONAR_USER_HOME="$PWD\.sonar"` (`.sonar/` is gitignored).
- The analysis could not complete in this environment: no SonarQube server is reachable at `localhost:9000`.

## Layout

```
src/
  index.js       CLI (fresh run / --resume)
  team.js        workflow definition, runner, checkpoint and journal wiring
  agents.js      the scanner and prioritizer agent definitions
  models.js      offline function models (or live models via OMEGA_LIVE_MODEL)
  triage.js      workspace scan, ranking, digest rendering and tools
  checkpoint.js  atomic checkpoint envelope store
  logger.js      timestamped JSONL run log
  config.js      environment configuration
test/
  triage.test.js  checkpoint.test.js  models.test.js  team.test.js
```

## Reference

- [future-agi/omega](https://github.com/future-agi/omega)
- `examples/cookbook/39-crash-safe-workflow` – checkpoint callback, journal, resume
- `examples/cookbook/41-nightly-scheduled-agent` – keyless first run, durable task scheduling


---

# Kiln Night Shift Crew (`Kiln-Night-Shift-Crew-d8679c51/kiln/`)

Autonomous 3-agent crew (**Scout**, **Fixer**, **Gatekeeper**) built on **Omega** (`@future-agi/omega-core`), **Tirion**, and **SonarQube Cloud** that fixes SonarQube issues overnight, enforces a strict single-file change gate + test suite, and delivers a color-coded **Morning Report** via email/account and local PC log folders.

## Rust Control Dashboard & Onboarding

The crew includes a zero-dependency **Rust Control Dashboard** (`kiln-dashboard.exe` in `Kiln-Night-Shift-Crew-d8679c51/kiln/crew/ui-rs/`) that launches automatically with `node src/main.mjs` on `http://127.0.0.1:7878`:
- **First-Signup Onboarding**: Prompts for your connected email/account, delivery method (`SMTP`, `Resend API`, `Webhook`, or `Local PC Only`), and where to save Morning Reports and Night-Shift Run Logs locally.
- **Color-Coded Log & Flaw Finder**: Highlights `FAIL`, `RFUS` (diff-gate refusals), `OPEN` (unverified fixes), `WARN`, `DUP!` (duplicate checkpoints), and `OK` events.
- **Morning Report & Email Delivery**: Sends formatted HTML + Markdown morning reports automatically when the night shift completes (`crew/src/notify.mjs`).
- **Hackathon Readiness Audit**: Live checklist against `wemakedevs.org/hackathons/nightshift`.

## Quick Start (6-Hour Night Shift)

```powershell
cd Kiln-Night-Shift-Crew-d8679c51\kiln\crew
node scripts/preflight.mjs      # Verify tokens, CHECK_CMDS, LICENSE, and Rust UI
node src/main.mjs               # Starts the 6-hour crew + Rust dashboard (http://127.0.0.1:7878)
```

After the 6-hour run completes:

```powershell
node scripts/verify-run.mjs
node scripts/verify-report.mjs
```

## AI Tools Used

- **Tirion** (Sonar) — Primary coding agent used to write fixes in the loop
- **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) — Multi-agent orchestration & crash-safe checkpointing
- **Antigravity / Gemini** — Assisted with Rust UI dashboard, onboarding, color-coded log/report system, and verification scripts
