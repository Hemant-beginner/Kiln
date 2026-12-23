# Night Shift: a crew that fixes SonarQube issues overnight

Built for the WeMakeDevs Night Shift hackathon as `Hemant-beginner/Kiln`, forked at `d9dabd4e48579e6f8122c7eb53eddd29085ec98d` (the upstream commit in `.fork-point`). Everything in `crew/`, and every fix commit, was written during Night Shift, 17 to 23 December 2026.

## What it does

Three Omega agents work the SonarQube issue list while I sleep:

1. **Scout** applies the crew's refusal policy to every open issue, writes a refusal record for each one it declines, then picks one issue it will attempt.
2. **Fixer** hands that issue to Tirion, headless, so Tirion writes the fix. Then it judges the change itself (one file, no test edits, no dependency changes, no removed exports) and runs the repository's own checks.
3. **Gatekeeper** waits for SonarQube to analyze the commit, re-reads the quality gate, checks whether the issue closed, and keeps the commit or reverts it.

The quality gate is the decision point, not a report at the end: nothing stays on `main` unless the gate still passes after it.

## What it refuses, and why

The policy is code, in `crew/src/policy.mjs`. Refusals are counted, not hidden: `0` of them in the last 7-hour run, in `runs/refusals.jsonl`.

| Code | Refuses | Why |
|---|---|---|
| P01 | security findings | security guidelines require human consent; a machine must not modify security findings without human interference |
| P02 | fixes that change behaviour or the public surface | a refactor at 3 AM is a risk, not a fix |
| P03 | issues that need a person's judgement | a licence header, a deprecated API, a TODO someone chose |
| P04 | test files, generated code, lockfiles | changing a test to satisfy a checker hides the problem |
| P05 | issues over 30 minutes of estimated effort | bigger than one safe round |
| P06 | blocker bugs | the first look at a blocker should be a person's |
| P07 | anything the Scout judges too risky | its reason is in the refusal file |
| D01-D06 | changes that touch too much | more than one file, a test, a manifest, a removed export, or nothing at all |

## How to run it

```bash
npm i -g @future-agi/omega-core
npm install --prefix crew
cp crew/.env.example crew/.env      # fill in the token, the project key and the model route
set -a; . ./crew/.env; set +a
node crew/src/main.mjs
```

The crew console is optional: `cd crew && npm run ui` serves `http://127.0.0.1:7787`, or launch the **Rust Control Dashboard** (`crew/ui-rs/target/release/kiln-dashboard.exe --port 7878` — also auto-launched by `node src/main.mjs`) for:
- **Live Visual Console**: 3-agent progress bars (`Scout`, `Fixer`, `Gatekeeper`), Active Work Order, Live Git Diff, Run Duration slider (`1m`–`12h`) with live countdown, and color-coded terminal stream.
- **Morning Report & Zero-Setup Delivery**: Color-coded digest, **Clear** button that archives runs into **History**, 10-second **Process Complete** pop-up that opens your Morning Log folder directly, and passwordless `ntfy.sh` / Discord / Slack / local folder delivery.
- **Log & Flaws**: Filterable color-coded event stream (`FAIL`, `RFUS`, `OPEN`, `WARN`, `DUP!`, `OK`, `STEP`).
- **Pre-run Details & Privacy**: Prompts for delivery/log paths with a **Remember me** option; API responses redact saved secrets (`smtpPass`, `resendApiKey`) and enforce localhost `Origin` checks on `POST`.

See `crew/UI.md` and `crew/ui-rs/README.md`.

Before starting the 6-hour run, verify everything with:

```bash
cd crew && node scripts/preflight.mjs
```

## Prove it before the night

The crew can be exercised end to end with no SonarQube project, no Tirion session and no model account. `harness/` holds stand-ins for the three outside services, and the self-test builds a throwaway repository, runs the real crew code against them, and checks what happened:

```bash
./crew/scripts/self-test.sh          # a few minutes, 71 checks
```

It covers one full round, six kinds of refused issue, six kinds of refused edit, a red gate and the revert, the pull-the-plug test, the gate drill, and the report checker. Run it before the night, not during it.

## The six-hour test

The night is six hours by default (`RUN_HOURS`, `crew/src/config.mjs`; `ROUND_SLEEP_MS` keeps it to one round every 15 minutes), and `verify-run.mjs` refuses a log shorter than six hours, so the length is checked, not promised.

With `crew/.env` filled in, from the repository root:

```bash
set -a; . ./crew/.env; set +a
node crew/src/main.mjs        # leave it unattended; it stops at the six-hour mark
node crew/scripts/verify-run.mjs
node crew/scripts/verify-report.mjs
```

Evidence to keep afterwards: `runs/night-shift.log` (its `run.ended` line must say `status=completed`), `runs/checkpoints/` (one per round, with `.done` markers), `runs/refusals.jsonl`, `runs/state.json` and `runs/morning-report.md`. A restart is part of the test: kill the process mid-round, start it again, and the log shows `resume.detected ... next=<step>` before it carries on.

For a quick loop first, `RUN_ONCE=1 node crew/src/main.mjs` runs a single round; the self-test above covers the same logic without any outside service.

## Proof it ran unattended

- `runs/night-shift.log`: `7.0` hours, `23` rounds (`6` fixes kept, `0` reverted, `0` failed), checked by `node crew/scripts/verify-run.mjs`
- `resume.detected ... next=fixer` in the pull-the-plug test: the process was killed mid-fix and carried on without repeating Scout
- `runs/refusals.jsonl`: `0` refusals, one row each when triggered (`P01`–`P07`, `D01`–`D06`)
- `runs/morning-report.md`: the handover, and `node crew/scripts/verify-report.mjs` proves its numbers
- The SonarQube project link below: the gate result and the issue count on each of the six fix commits

SonarQube project: `https://sonarcloud.io/dashboard?id=Hemant-beginner_Kiln` - public, and the quality gate on `main` **passes**: 0 bugs, 0 vulnerabilities, 0 security hotspots and 5 code smells over 8,129 lines, at the 23 December 08:35 IST analysis of `041673f`
Demo video: https://youtu.be/UmVFou-sJAk

## Pull-the-Plug Test (Crash Recovery)

Stop the crew mid-round and restart it with no changes — Omega resumes from the last saved checkpoint (`runs/checkpoints/rXX.json`) without repeating finished steps:

- **Automated harness drill:** `./crew/scripts/pluck-test.sh` (from repo root)
- **Live test on Windows PowerShell / Terminal:**
  1. Start `node src/main.mjs` (or launch via the Rust dashboard).
  2. Wait until `runs/night-shift.log` shows `round.checkpoint superstep=2 next=fixer` (or `fixer.tirion.start`).
  3. Force-kill the Node process mid-round (`Ctrl+C`, or `Stop-Process -Id <PID> -Force` / `kill -9 <PID>`).
  4. Start `node src/main.mjs` again with no changes.
  5. Verify `runs/night-shift.log` logs `run.resumed` and `resume.detected round=r01 superstep=2 completed=input,scout,order next=fixer`, continuing directly at `fixer` without re-running `scout`.

## Design notes

- **The new code baseline.** The gate judges new code. The baseline is set at the first analysis, so the gate is about what this crew changes, not the repository's whole history.
- **Idempotent tools & revert awareness.** A resumed round re-runs the step it was in. `run_fixer` checks `git log` via `logMentions()` (ignoring reverted commits so previously reverted issues can be re-attempted) and `commit_fix` reuses an existing commit, so finished work is never repeated.
- **Average round-time guard.** After the first completed round, `main.mjs` tracks average round duration (`avgRoundMs`) and skips starting a new round (`run.skipped_insufficient_time`) when remaining window time is insufficient, finishing active rounds cleanly instead of cutting off mid-edit.
- **The gate drill.** `node crew/scripts/gate-drill.mjs` commits a change that must fail the gate, watches it fail, reverts, and watches the gate come back. The revert is tested, not promised.
- **No Vortex.** Vortex is a paid add-on and not available on the SonarQube Free plan, so this project does not use it and does not claim it. Tirion writes the fix, the analysis runs on push, and the crew reads the gate over the API. The `TIRION_VORTEX_*` variables stay in `.env.example` for anyone on a paid plan.
- **Automatic Analysis** is on, so there is no coverage data and the coverage condition is inert. No coverage is claimed.

## Tools used

- Tirion `0.5.0.983+a793bae22837` - the main build tool: it wrote the crew, the scripts and every fix commit
- Omega `1.4.2` (`@future-agi/omega-core`) - the agent runtime the three-agent crew runs on
- SonarQube Cloud - the judge: the issue list, the quality gate, and the before/after evidence
- Antigravity / Gemini - helper & orchestrator: the Rust UI dashboard, onboarding, and the color-coded log/report diagnostics

## What I would build next

A gate read with coverage data on a paid plan, so the coverage condition stops being inert, and a reviewed path for security findings: a person approves the fix, the crew still does the work and the gate still decides.
