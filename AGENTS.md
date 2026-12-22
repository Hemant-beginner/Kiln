# AGENTS.md

This repository is the Night Shift entry: a fork of <owner>/<repo> at <fork point>, plus an Omega crew in `crew/` that fixes SonarQube issues overnight.

Rules for any agent working here:

- One issue, one commit. Never fix two issues in one commit.
- Change only the file the work order names.
- Never edit or delete a test to make it pass. If a fix needs a test change, stop and say so in the answer.
- Never add or bump a dependency. That is a person's call.
- Never rename or remove an export.
- Before every commit, run the repository's own checks: `npm test`.
- Never commit `.env` or `crew/.env`. The SonarQube token lives in the environment.
- Do not reformat files you did not change. Small diffs only.
- `runs/` is evidence. Append to it. Never rewrite or delete a log line.
- SonarQube is the judge: a fix is only kept when the quality gate on main still passes.
