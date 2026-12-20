# Morning report: 2026-12-18

> 🟡 **No fix landed tonight.** 23 issues were refused with reasons, and none of them are hidden.

## Needs you (1)

1. 🔴 **Security findings** — 22 security findings were refused and are still open. They need a person, not an agent.

## What changed (0)

_Nothing._

## What it refused (23)

- 🔴 **22 × `P01`** refused: security finding, a machine must not clear one alone — e.g. `AaKHwGqs9r-lCWx49O-r` in `Kiln-Night-Shift-Crew-d8679c51/kiln/crew/scripts/verify-run.mjs`
- 🟠 **1 × `D01`** refused: the change touched more files than one issue allows — e.g. `AaKHwGqm9r-lCWx49O-o` in `Kiln-Night-Shift-Crew-d8679c51/kiln/crew/scripts/self-test.sh`

> **Top policy reason:** security finding (VULNERABILITY, tags cwe); a machine must not clear one unattended

## What broke (3)

- 🔴 **r01 failed**: no commit and no refusal this round: the Fixer did not finish
- 🔴 **r02 failed**: no commit and no refusal this round: the Fixer did not finish
- 🔴 **r03 failed**: no commit and no refusal this round: the Fixer did not finish

## What it cost

- 🔵 **5 Tirion turns**, token counts not reported by Tirion, **not reported**
- 🔵 **3 rounds** over **34.6 hours**, 0 of them quiet

## Where the evidence is

- log: `runs/night-shift.log`, 34.6 hours, checked by `node crew/scripts/verify-run.mjs`
- refusals: `runs/refusals.jsonl`, 23 rows, one per issue and one per refused change
- gate: https://sonarcloud.io/dashboard?id=Hemant-beginner_Kiln
- this report's numbers: `node crew/scripts/verify-report.mjs`

_Written by the crew from `runs/state.json`, `runs/night-shift.jsonl` and `runs/refusals.jsonl`. The only hand-written part is the opening line Tirion writes in step 8._
