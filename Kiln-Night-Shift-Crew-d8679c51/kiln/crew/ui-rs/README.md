# Kiln Night Shift — Rust Control Dashboard (`kiln-dashboard`)

A zero-dependency Rust HTTP dashboard, live visual pipeline console, color-coded log/flaw explorer, run history archiver, and Morning Report delivery engine for the WeMakeDevs Night Shift Hackathon.

## Features

- **Live Visual Console**:
  - 3-agent progress pipeline (`Scout`, `Fixer`, `Gatekeeper`) with resumed-round awareness (`resume.detected`)
  - **Run Duration** slider (`1m`–`12h`), Hours/Minutes inputs, quick presets (`15m Test`, `1h`, `3h`, `6h Hackathon`, `8h`), and live countdown timer
  - **Active Work Order**, **Live Git Diff** (with draggable split-pane layout), and **Live Terminal Output**
  - **Clear** button to archive completed runs to **History** and reset the live window for a fresh run
  - **Process Complete** pop-up with a 10-second countdown that opens your Morning Log folder directly
- **Morning Report & Zero-Setup Delivery**:
  - Color-coded KPI cards, commits table, human-intervention alerts, and **Saved Report History** with persistent dropdown viewers
  - Supports **Local PC Folders** (default, zero setup), **Instant Push / Webhook** (`ntfy.sh` topic, Discord, or Slack — no password required), **SMTP**, and **Resend**
  - Pre-run delivery confirmation modal with **Remember me** persistence
- **Color-Coded Log & Flaw Finder**:
  - Highlights `FAIL`, `RFUS` (refusals `D01`–`D06` / `P01`–`P07`), `OPEN`, `WARN`, `DUP!`, `OK`, and `STEP` events with live search & filter chips
- **Security & Privacy**:
  - Binds to `127.0.0.1` only, enforces localhost `Origin` checks on `POST` endpoints, redacts `smtpPass` and `resendApiKey` in `GET` responses, and preserves saved secrets when left blank on `POST /api/profile`

## Build & Run

```bash
cd crew/ui-rs
cargo build --release
./target/release/kiln-dashboard --port 7878
```

Or from `crew/`:

```bash
npm run ui:rust
```

Open `http://127.0.0.1:7878` in your browser.

## API Endpoints

| Method & Path | Purpose |
|---|---|
| `GET /` | Embedded Rust dashboard (`web/index.html`) |
| `GET /assets/kiln-logo.svg` | Kiln Night Shift SVG logo |
| `GET /api/overview` | Parsed color-coded log, flaws, Morning Report, state, redacted profile, and archived run history |
| `GET /api/profile` | Onboarding status, redacted profile (`smtpPassSet` / `resendApiKeySet`), and default local PC paths |
| `POST /api/profile` | Save delivery/account settings (preserving existing blanked secrets) and sync local PC log directories |
| `POST /api/crew/start` | Launch `node src/main.mjs` (`once: true/false`, `hours`) |
| `POST /api/runs/clear` | Archive active run logs/report to `runs/history/` and reset the active running window |
| `POST /api/folder/open` | Open the configured `morningLogDir` (or `runs/`) in the OS file explorer |
| `POST /api/report/generate` | Regenerate `morning-report.md` and sync to `morningLogDir` |
| `POST /api/report/send` | Deliver Morning Report via Local sync, `ntfy.sh`/Webhook, SMTP, or Resend |
