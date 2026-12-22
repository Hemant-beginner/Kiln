#!/usr/bin/env node
// Pre-flight check before starting the 6-hour unattended Night Shift run and hackathon submission.
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cfg, paths } from "../src/config.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const crewRoot = resolve(here, "..");
const kilnRoot = resolve(crewRoot, "..");

let fails = 0;
let warns = 0;
const ok = (msg, detail = "") => console.log(`\x1b[32mPASS\x1b[0m ${msg}${detail ? ` — ${detail}` : ""}`);
const warn = (msg, detail = "") => { warns += 1; console.log(`\x1b[33mWARN\x1b[0m ${msg}${detail ? ` — ${detail}` : ""}`); };
const fail = (msg, detail = "") => { fails += 1; console.log(`\x1b[31mFAIL\x1b[0m ${msg}${detail ? ` — ${detail}` : ""}`); };

console.log("\n=== KILN 6-HOUR & HACKATHON PREFLIGHT ===\n");

// 1. Required environment keys
for (const [k, v] of [
  ["SONAR_TOKEN", cfg.sonarToken],
  ["SONAR_PROJECT", cfg.sonarProject],
  ["LLM_API_KEY", cfg.llmApiKey],
  ["LLM_BASE_URL", cfg.llmBaseUrl],
  ["LLM_MODEL", cfg.llmModel]
]) {
  if (v) ok(`env ${k}`, k.match(/TOKEN|KEY/) ? `set (${v.length} chars)` : v);
  else fail(`env ${k}`, "missing in crew/.env");
}

// 2. Night window config
if (cfg.runHours >= 6) ok("RUN_HOURS", `${cfg.runHours}h (>= 6h required)`);
else fail("RUN_HOURS", `${cfg.runHours}h (must be >= 6 for verify-run.mjs)`);
ok("ROUND_SLEEP_MS", `${cfg.roundSleepMs}ms (~${Math.round(cfg.roundSleepMs / 60000)}m)`);

// 3. CHECK_CMDS in targetDir
const targetDir = resolve(cfg.repoDir, cfg.targetDir);
for (const cmd of cfg.checkCmds) {
  try {
    // A real check suite (the crew's own fix-checks takes ~1 min) is not a 30 second job:
    // a timeout here would fail preflight on a healthy repository.
    execSync(cmd, { cwd: targetDir, stdio: "pipe", timeout: 10 * 60 * 1000 });
    ok("CHECK_CMDS", `"${cmd}" passed in ${targetDir}`);
  } catch (err) {
    fail("CHECK_CMDS", `"${cmd}" failed in ${targetDir}: ${String(err.message).slice(0, 120)}`);
  }
}

// 4. Hackathon repo essentials
if (existsSync(resolve(kilnRoot, "LICENSE"))) ok("LICENSE", "present at kiln root");
else fail("LICENSE", "missing MIT/open-source LICENSE at kiln root");

const rustExe = resolve(crewRoot, "ui-rs/target/release/kiln-dashboard" + (process.platform === "win32" ? ".exe" : ""));
if (existsSync(rustExe)) ok("Rust UI binary", rustExe);
else warn("Rust UI binary", "not built yet (run cargo build --release in crew/ui-rs)");

if (existsSync(resolve(paths.runs, "kiln-profile.json"))) ok("User profile", "runs/kiln-profile.json configured");
else warn("User profile", "not configured yet — open Rust UI to complete first-signup setup");

// 5. Clean-run readiness
if (existsSync(paths.state)) {
  warn("runs/state.json exists", "for a fresh 6h run, archive or remove runs/state.json and runs/night-shift.log first");
} else {
  ok("runs/state.json", "clean (ready for fresh 6h run)");
}

console.log(`\nSummary: ${fails} failure(s), ${warns} warning(s)\n`);
process.exit(fails > 0 ? 1 : 0);
