# Kiln

An overnight crew of three agents that hardens a repository while you sleep: it reads the SonarQube issue list, fixes one issue at a time with Tirion, and keeps a change only if the quality gate still passes afterwards.

Built for [Night Shift](https://www.wemakedevs.org/hackathons/nightshift) (WeMakeDevs, 17-23 December 2026). Team Creator's Den.
Demo video: https://youtu.be/UmVFou-sJAk

**The crew lives in [`crew/`](crew). Start with [its README](crew/README.md)** - that page has the policy table, the run instructions and the evidence list.

## What it does

1. **Scout** applies the crew's refusal policy to every open SonarQube issue, writes a refusal record for each one it declines, then picks the one issue it will attempt.
2. **Fixer** hands that issue to Tirion, headless, so Tirion writes the fix. It then judges the change itself (one file, no test edits, no dependency changes, no removed exports) and runs the repository's own checks.
3. **Gatekeeper** waits for SonarQube to analyse the commit, re-reads the quality gate, checks whether the issue closed, and keeps the commit or reverts it.

The quality gate is the decision point, not a report at the end: nothing stays on `main` unless the gate still passes after it. A refusal is a recorded outcome, not a silent skip - every declined issue gets a row with a reason code.

## Evidence from the run

- `crew/runs/night-shift.log` - one timestamped line per event for the whole seven hours, ending in a `run.ended status=completed` line
- `crew/runs/night-shift.jsonl` - the same run as JSON, one object per line; its `round.checkpoint` events show the Omega checkpoint before every step of every round
- `crew/runs/refusals.jsonl` - one row per refused issue, with its code and reason
- `crew/runs/morning-report.md` - what changed, what needs a person, what was refused and why
- SonarQube Cloud project: https://sonarcloud.io/dashboard?id=Hemant-beginner_Kiln - public, and the quality gate on `main` passes: 0 bugs, 0 vulnerabilities, 0 security hotspots and 5 code smells over 8,129 lines, at the 23 December 08:35 IST analysis of `041673f`

A restart is part of the test: kill the process mid-round, start it again, and the log shows `resume.detected ... next=<step>` before it carries on. `crew/scripts/verify-run.mjs` refuses a log shorter than six hours, so the length is checked rather than promised.

## Run it

```bash
npm i -g @future-agi/omega-core
npm install --prefix crew
cp crew/.env.example crew/.env   # token, project key, model route
set -a; . ./crew/.env; set +a
node crew/src/main.mjs
```

Before the night, `cd crew && node scripts/preflight.mjs` checks the tokens, the check commands, the licence and the dashboard. The crew can also be exercised end to end with no SonarQube project, no Tirion session and no model account: `./crew/scripts/self-test.sh` builds a throwaway repository, runs the real crew code against stand-ins and checks what happened.

## AI tools used

- **Tirion** - the main build tool: it wrote the crew, its scripts, and every fix commit the crew made.
- **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`) - the agent runtime the three-agent crew runs on, with checkpointed, resumable workflow steps.
- **SonarQube Cloud** - the judge: the issue list, the quality gate, and the before/after evidence.
- **SubQ Savant 1.4** (`subq-savant-1.4-free`, OpenCode Zen) - the model used with Tirion and the Omega crew for its fix turns.
- **Antigravity / Gemini** - the Rust control dashboard, onboarding, the colour-coded log and report diagnostics, and the verification scripts.

## What else is in this repository

`src/` and `test/` are the **Omega workspace triage team**, the application the crew works on: two cooperating Omega agents that scan a workspace for `TODO` / `FIXME` / `HACK` / `XXX` markers and oversized files, score the findings and write a timestamped Markdown digest, with every workflow step checkpointed so a crash resumes where it stopped.

`sonar-project.properties` analyses `src/` and `test/`, which is where the crew's issues come from. To run the target application on its own:

```bash
npm install
npm start          # fresh triage
npm run resume     # continue from state/checkpoint.json
npm test           # unit tests + crash-and-resume end-to-end test
```

## Licence

MIT. See [LICENSE](LICENSE).
