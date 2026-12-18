---
name: night-shift-fix
description: Fix one SonarQube issue in this repository the way the Night Shift crew does. Use when asked to fix a SonarQube issue or a work order in this repo.
---

1. Read the work order in `runs/work-orders/`. If there is none, stop and say so.
2. Open the file and line the issue names. Read the whole function before editing.
3. Make the smallest change that clears the issue. No refactors, no new dependencies, no test edits, no renamed exports.
4. Run the repository's own checks: `npm test`.
5. Report: the issue key, the file, the one-line change, and the result of each check.
