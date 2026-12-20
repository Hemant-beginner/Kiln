# Kiln Night Shift — Rust Control Dashboard (`kiln-dashboard`)

A zero-dependency Rust HTTP dashboard, first-signup onboarding wizard, color-coded log/flaw explorer, Morning Report delivery engine, and WeMakeDevs Night Shift Hackathon readiness auditor.

## Features

- **First-Signup Onboarding**: Prompts the user on first launch for:
  - Connected Email / Account and delivery method (`SMTP`, `Resend API`, `Webhook`, or `Local PC Only`)
  - Local PC directory for **Morning Logs / Reports** (`morningLogDir`)
  - Local PC directory for **Night-Shift Run Logs** (`runLogsDir`)
- **Morning Report & Automated Delivery**:
  - Color-coded KPI cards, commits table (`Closed` vs `Still Open`), and flaw summary
  - One-click **Email / Send Report** (`POST /api/report/send`) and automatic morning delivery when a night shift ends (`crew/src/notify.mjs`)
- **Color-Coded Log & Flaw Finder**:
  - Highlights `FAIL`, `RFUS` (change-gate refusals `D01`–`D06`), `OPEN` (unverified fixes), `WARN`, `DUP!` (duplicate checkpoints), `OK`, and `STEP` events
- **Hackathon Readiness Audit**:
  - Live checks against `https://www.wemakedevs.org/hackathons/nightshift` (`LICENSE`, `.gitignore` secret protection, Omega, Tirion, SonarQube, `README.md`, 6-hour log, Morning Report, and user profile)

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
| `GET /api/overview` | Parsed color-coded log, flaws, Morning Report, state, and profile |
| `GET /api/profile` | Onboarding status, saved profile, and default local PC paths |
| `POST /api/profile` | Save onboarding/account settings and sync local PC log directories |
| `GET /api/hackathon` | Live WeMakeDevs Night Shift hackathon readiness checks |
| `POST /api/report/generate` | Regenerate `morning-report.md` and sync to `morningLogDir` |
| `POST /api/report/send` | Deliver Morning Report via SMTP, Resend, Webhook, or local sync |
