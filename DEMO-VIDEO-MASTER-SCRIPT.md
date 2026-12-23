# Kiln Night Shift — Complete 3-Minute Demo Video Master Script

> **Hackathon Rule 07:** Total video length must be **3 minutes (180 seconds) or less** (target **2:50**). Must clearly show **Tirion**, **Omega agents running**, the **Pull-the-Plug Test**, and the **Morning Report**.

---

## 1. Clips Needed for Editing

1. **Clip A (Already Recorded!):** `Kiln-Pull-the-Plug-15min-Test.mp4` (`88.2s`, `1920x1080`)
   - Speed up the idle waiting sections (`0:15–0:45` and `1:00–1:15`) by **`2x`** (or trim to ~`45–50s` total) so it fits cleanly inside Scene 3 while keeping `round.checkpoint superstep=2 next=fixer`, the kill, `resume.detected ... next=fixer`, and the Rust Dashboard `Scout 100% DONE` frame crisp and readable.
2. **Clip B (Record Now — Part 2, ~1:55 total):**
   - Run these commands in PowerShell (`cd C:\Users\HP\Documents\Kiln\crew`) while screen-recording:
     ```powershell
     node scripts/verify-run.mjs
     node scripts/verify-report.mjs
     node scripts/fix-checks.mjs
     ```
   - Show browser tabs:
     - **Tab 1:** `http://127.0.0.1:7879/` (**Live Console**, **Morning Report**, **Log & Flaws**, **History**)
     - **Tab 2:** `https://github.com/Hemant-beginner/Kiln` (MIT `LICENSE`, `crew/`, kept commits `c668216`..`1bca7d7`)
     - **Tab 3:** `https://sonarcloud.io/dashboard?id=Hemant-beginner_Kiln` (Quality Gate **`OK`**)

---

## 2. Scene-by-Scene Master Script (`0:00 – 2:50`)

### Scene 1 (`0:00 – 0:25`) — Hook, Repo & SonarCloud Gate
- **Source Clip:** Clip B (New Recording)
- **Visuals on Screen:**
  - Start on GitHub (`Hemant-beginner/Kiln`) showing the clean `crew/` layout and MIT `LICENSE`.
  - Switch to SonarCloud (`Hemant-beginner_Kiln`) showing the green **`OK` Quality Gate** and open issues.
- **Text Overlay (Top/Bottom Banner):**
  - `Kiln Night Shift — Autonomous SonarQube Fixing Crew`
  - `Built with Tirion + Omega + SonarQube Cloud | WeMakeDevs Night Shift`
- **Voiceover (What You Say):**
  > *"Hi, I'm Hemant. For the WeMakeDevs Night Shift hackathon, I built Kiln — an autonomous 3-agent crew that fixes SonarQube issues while you sleep without ever breaking `main`. The rule is simple: nothing stays on `main` unless SonarCloud's Quality Gate stays green."*

---

### Scene 2 (`0:25 – 0:55`) — Rust Control Dashboard, Omega & Tirion
- **Source Clip:** Clip B (New Recording)
- **Visuals on Screen:**
  - Show `http://127.0.0.1:7879/` (**Live Console**): highlight the **Scout -> Fixer -> Gatekeeper** cards, **Active Work Order**, **Run Duration** slider, and **Log & Flaws** showing `fixer.tirion.start` / `fixer.tirion.end`, `fixer.checks all=true`, and `gate.keep gate=OK`.
  - Briefly flash GitHub commits (`c668216`, `f00e8d3`, `9541308`, `b6ebd59`, `cf53242`, `1bca7d7`).
- **Text Overlay (Hovering Callouts):**
  - `1. Scout (Omega): Policy triage + Refusals (P01 security needs human consent)`
  - `2. Fixer (Tirion + SubQ Savant 1.4): 1-file diff gate + 11 repo checks`
  - `3. Gatekeeper (SonarCloud): Keep only if Quality Gate = OK`
- **Voiceover (What You Say):**
  > *"Here is our zero-dependency Rust Control Dashboard monitoring the Omega workflow. Scout triages open SonarQube issues and refuses risky or security findings with explicit policy codes. Fixer hands one scoped work order to Tirion headlessly, enforces a strict 1-file diff gate and runs all 11 checks, and Gatekeeper waits for SonarCloud analysis before keeping or reverting each commit."*

---

### Scene 3 (`0:55 – 1:45`) — Pull-the-Plug Test *(From Clip A: `Kiln-Pull-the-Plug-15min-Test.mp4`)*
- **Source Clip:** **Clip A** (`Kiln-Pull-the-Plug-15min-Test.mp4`, idle waits sped up `2x` to ~`50s`)
- **Visuals on Screen:**
  - `0:55 – 1:10` *(Clip A `0:00–0:35` @ 2x)*: Terminal running `$env:RUN_HOURS="0.25"; $env:KILN_NO_UI="1"; node src/main.mjs`, showing `scout.triage`, `scout.order`, `round.checkpoint superstep=2 next=fixer`, and `fixer.tirion.start`.
  - `1:10 – 1:20` *(Clip A mid-round kill)*: Process terminated mid-`fixer`, then immediately restarted with `node src/main.mjs`.
  - `1:20 – 1:35` *(Clip A `1:00–1:15`)*: Highlight the yellow log line **`resume.detected round=r01 superstep=2 completed=input,scout,order next=fixer`** and `fixer.tirion.start` continuing directly.
  - `1:35 – 1:45` *(Clip A `1:18–1:28`)*: Dashboard view showing **Scout `DONE 100%`** (`Resumed...`) and **Fixer `WORKING 25%`**.
- **Text Overlay (Hovering Callouts):**
  - `PULL-THE-PLUG TEST (Live Crash Recovery)`
  - `Killed mid-Fixer -> Restarted with 0 edits`
  - `resume.detected: skipped completed Scout, resumed at Fixer`
- **Voiceover (What You Say):**
  > *"Now the pull-the-plug test. I start a round live, wait for Scout to save checkpoint `superstep=2` right as Fixer launches Tirion, and kill the process mid-round. When I restart `node src/main.mjs` with zero changes, Omega reads the checkpoint, logs `resume.detected ... next=fixer`, and picks up directly at Fixer without repeating Scout's work."*

---

### Scene 4 (`1:45 – 2:20`) — 7-Hour Unattended Run Verification
- **Source Clip:** Clip B (New Recording)
- **Visuals on Screen:**
  - PowerShell terminal running:
    - `node scripts/verify-run.mjs` -> highlight **`span 7.00 hours`**, **`rounds 23 (0 failed)`**, **`kept 6, reverted 0`**, **`PASS: the run ended by itself`**, **`PASS: the log spans at least six hours`**.
    - `node scripts/verify-report.mjs` -> highlight **`PASS: every number in the report is backed by a file`** (`18/18` checks).
    - `node scripts/fix-checks.mjs` -> **`PASS: 11 checks passed`**.
- **Text Overlay (Hovering Callouts):**
  - `7.00 Hours Unattended | 23 Rounds | 0 Failed`
  - `6 Fixes Kept | 0 Reverted | verify-run.mjs: PASS`
  - `verify-report.mjs: 18/18 Verified`
- **Voiceover (What You Say):**
  > *"Next, the 7-hour unattended run proof. `verify-run.mjs` confirms a full 7.00-hour span across 23 rounds with zero failures, 6 fixes kept on `main`, and zero reverts. `verify-report.mjs` cross-checks every single number in our report against the raw logs and `git log`, and all 11 repository checks pass."*

---

### Scene 5 (`2:20 – 2:42`) — Morning Report, Folder Pop-up & History
- **Source Clip:** Clip B (New Recording)
- **Visuals on Screen:**
  - Switch to `http://127.0.0.1:7879/` -> **Morning Report** tab showing `Fixed & Closed: 1`, `Still Open: 5`, `Reverted / Failed: 0`, the 6 kept commits table, and **Saved Report History** dropdown (`▸ View Report` / `▾ Hide Report`).
  - Show the **Process Complete** pop-up (or `C:\Users\HP\Documents\Kiln-Reports` folder with `morning-report.md` / `morning-report.json`).
- **Text Overlay (Hovering Callouts):**
  - `Color-Coded Morning Report + Zero-Setup Local / ntfy.sh Delivery`
  - `Every number backed by state.json & git log`
- **Voiceover (What You Say):**
  > *"In the morning, Kiln's Rust dashboard presents a color-coded Morning Report summarizing every fix kept, unverified items needing a human look, and any policy refusals — and automatically pops open the report folder."*

---

### Scene 6 (`2:42 – 2:50`) — Outro
- **Source Clip:** Clip B (New Recording)
- **Visuals on Screen:**
  - Final split/switch to SonarCloud (`Quality Gate: Passed / OK`) and GitHub repo (`Hemant-beginner/Kiln`).
- **Text Overlay (Center/Bottom):**
  - `github.com/Hemant-beginner/Kiln | MIT License | Gate: OK`
  - `Tirion · Omega · SonarQube Cloud · Rust Control UI`
- **Voiceover (What You Say):**
  > *"Zero committed secrets, MIT-licensed, green Quality Gate on `main`, and proven over 7 hours unattended. Thanks for watching!"*
