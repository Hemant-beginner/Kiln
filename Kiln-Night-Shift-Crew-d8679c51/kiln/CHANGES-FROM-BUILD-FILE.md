# What is in this project, and what differs from Night-Shift-BUILD-v3.md

Every file the build file inlines under `crew/` is here, written out, installed and
run. Four small fixes were needed to make the code in the build file actually work,
and one new folder was added so the crew can be proved without SonarQube, Tirion or
a model account. This page is the full list, so nothing silently differs.

If the build file and this project disagree, **this project is the one that runs.**

## What is in the folder

| Path | What it is |
|---|---|
| `crew/src/` | the crew: config, policy, the eleven tools, three agents, the round, the report, the six-hour loop |
| `crew/scripts/` | target audit, gate drill, run verifier, report verifier, pull-the-plug test, self-test |
| `crew/package.json`, `crew/.env.example` | the manifest and the settings to copy into `.env` |
| `AGENTS.md` | the repository rules Tirion reads at the start of every session |
| `.agents/skills/night-shift-fix/SKILL.md` | the fix procedure as a Tirion skill |
| `README.md` | the template judges read first, with `<N>` and `<...>` left for your real numbers |
| `.gitignore` | keeps `node_modules/`, `.env` and build output out of the repository |
| `harness/` | **new**: stand-ins for SonarQube, Tirion and the model, used only by the self-test |
| `crew/scripts/self-test.sh` | **new**: proves the crew works, end to end, in about 40 seconds |

`node_modules/` is not in the archive. Run `npm install --prefix crew` after unzipping.

## The four fixes

1. **`crew/src/tools.mjs`, the `gate.keep` log line.** The build file logged the same
   key twice in one object, so the issue key was overwritten and the line read
   `gate.keep issue=closed gate=OK`. The issue key is the thing a judge looks for in
   the log, so the second key is now `issueStatus`:
   `gate.keep issue=<key> gate=OK issueStatus=closed`.

2. **`crew/src/tools.mjs`, the revert path.** After a revert the crew read the gate
   once, before the revert had been analysed, and the morning report then claimed the
   branch was still red when it was green again. The revert now waits for the analysis
   of the revert commit and reads the gate again, and records both readings:
   `gate.revert issue=<key> gate=ERROR restored=OK`. `state.json` keeps `gate.red`
   (the reading that caused the revert) next to `gate.last` (the branch as it is now).

3. **`crew/scripts/verify-report.mjs`, the turn count.** It looked for
   `"<N> Tirion turns"`, so it failed on a one-turn night ("1 Tirion turn"). It now
   looks for `"<N> Tirion turn"`, which matches the singular and the plural.

4. **`crew/scripts/self-test.sh` and `harness/`,** which did not exist in the build
   file. Without them, "it runs" is a claim. With them it is 66 checks that pass in
   front of anyone.

## What the self-test proves, and what it does not

It proves, against the real crew code and the real Omega runtime: one full round from
triage to keep, six kinds of issue refused by the policy with the right code, six kinds
of edit refused by the change gate with the tree restored, a red gate reverted, the
pull-the-plug test resuming from its checkpoint, the gate drill, and the report checker.

It does not prove: that your SonarQube project answers the way the stand-in does, that
your gate goes red on the drill change (the drill itself is the test for that), that
Tirion's edits are as small as the stub's, or that a six-hour log passes
`verify-run.mjs`. Those need the real run, which is yours to do.
