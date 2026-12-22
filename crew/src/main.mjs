import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cfg, paths, requireEnv } from "./config.mjs";
import { log } from "./log.mjs";
import { loadState, saveState } from "./state.mjs";
import { resumeRound, runRound } from "./round.mjs";
import { writeMorningReport } from "./report.mjs";
import { deliverReport } from "./notify.mjs";

const crewRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function launchRustDashboard() {
  if (process.env.KILN_NO_UI === "1" || process.argv.includes("--no-ui") || /fake-tirion/i.test(process.env.TIRION_BIN ?? "")) {
    return;
  }
  const exeName = process.platform === "win32" ? "kiln-dashboard.exe" : "kiln-dashboard";
  const exePath = join(crewRoot, "ui-rs", "target", "release", exeName);
  if (!existsSync(exePath)) return;
  const port = process.env.KILN_UI_PORT ?? "7878";
  try {
    const ui = spawn(exePath, ["--port", port, "--crew-dir", crewRoot], {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    ui.unref();
    log("ui.started", { url: `http://127.0.0.1:${port}`, bin: exeName });
    if (process.env.KILN_NO_OPEN !== "1") {
      const url = `http://127.0.0.1:${port}`;
      const opener = process.platform === "win32"
        ? spawn("C:\\Windows\\System32\\cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true })
        : spawn(process.platform === "darwin" ? "/usr/bin/open" : "/usr/bin/xdg-open", [url], { detached: true, stdio: "ignore" });
      opener.unref();
    }
  } catch (err) {
    log("ui.start_failed", { error: String(err.message ?? err).slice(0, 160) });
  }
}

requireEnv(["SONAR_PROJECT"]);
mkdirSync(paths.orders, { recursive: true });
mkdirSync(paths.checkpoints, { recursive: true });
if (!existsSync(paths.refusals)) writeFileSync(paths.refusals, "");

// Prevent two crew processes from writing to the same runs/ directory simultaneously.
const lockFile = join(paths.runs, "crew.lock");
if (existsSync(lockFile)) {
  const existingPid = Number(readFileSync(lockFile, "utf8").trim());
  let alive = false;
  if (Number.isFinite(existingPid) && existingPid > 0 && existingPid !== process.pid) {
    try {
      process.kill(existingPid, 0);
      alive = true;
    } catch {
      alive = false;
    }
  }
  if (alive) {
    console.error(`Another crew process is already running (pid=${existingPid}). Stop it before starting a new run.`);
    process.exit(1);
  }
}
writeFileSync(lockFile, `${process.pid}\n`);
const releaseLock = () => {
  try {
    if (existsSync(lockFile) && Number(readFileSync(lockFile, "utf8").trim()) === process.pid) {
      rmSync(lockFile, { force: true });
    }
  } catch {}
};
process.on("exit", releaseLock);
process.on("SIGINT", () => { releaseLock(); process.exit(130); });
process.on("SIGTERM", () => { releaseLock(); process.exit(143); });

launchRustDashboard();

async function ensureSonarToken() {
  if (cfg.sonarToken) return;
  const envFile = join(crewRoot, ".env");
  const port = process.env.KILN_UI_PORT ?? "7878";
  console.log(`SONAR_TOKEN is missing. Enter it in the GUI dashboard (http://127.0.0.1:${port}) or crew/.env — waiting...`);
  while (!cfg.sonarToken) {
    if (existsSync(envFile)) {
      const match = readFileSync(envFile, "utf8").match(/^[ \t]*SONAR_TOKEN[ \t]*=\s*(\S.*)/m);
      const val = match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
      if (val) {
        cfg.sonarToken = val;
        process.env.SONAR_TOKEN = val;
        log("env.token_loaded", { key: "SONAR_TOKEN" });
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

await ensureSonarToken();

const state = loadState();

if (state.startedAt === null) {
  rmSync(paths.checkpoints, { recursive: true, force: true });
  mkdirSync(paths.checkpoints, { recursive: true });
  state.startedAt = new Date().toISOString();
  state.until = new Date(Date.now() + cfg.runHours * 3600_000).toISOString();
  saveState(state);
  log("run.started", { until: state.until, hours: cfg.runHours, model: cfg.llmModel, sleepMs: cfg.roundSleepMs, checks: cfg.checkCmds.join(";") });
} else {
  log("run.resumed", { startedAt: state.startedAt, until: state.until });
}

const until = Date.parse(state.until);

const roundIdOf = (index) => `r${String(index).padStart(2, "0")}`;
const doneMarker = (roundId) => join(paths.checkpoints, `${roundId}.done`);

// The first round with no completion marker: either it never started, or it started and
// the process died inside it, which is the round to resume. A finished round is never
// entered again, however many times the process restarts.
function nextRoundIndex() {
  for (let index = 1; index <= cfg.maxRounds; index += 1) {
    if (!existsSync(doneMarker(roundIdOf(index)))) return index;
  }
  return cfg.maxRounds + 1;
}

const firstIndex = nextRoundIndex();
if (firstIndex > 1) log("run.next", { first: roundIdOf(firstIndex), finishedBefore: firstIndex - 1 });

let stopReason = "ceiling";
const roundDurationsMs = [];
for (let index = firstIndex; index <= cfg.maxRounds; index += 1) {
  const remainingBeforeStart = until - Date.now();
  if (remainingBeforeStart <= 0) {
    stopReason = "window";
    break;
  }
  if (roundDurationsMs.length > 0) {
    const avgRoundMs = Math.round(roundDurationsMs.reduce((a, b) => a + b, 0) / roundDurationsMs.length);
    if (remainingBeforeStart < avgRoundMs) {
      log("run.skipped_insufficient_time", {
        nextRound: roundIdOf(index),
        remainingMs: remainingBeforeStart,
        estimatedRoundMs: avgRoundMs,
        reason: "insufficient remaining time to finish another round; waiting until window end"
      });
      await new Promise((resolve) => setTimeout(resolve, remainingBeforeStart));
      stopReason = "window";
      break;
    }
  }
  const roundId = roundIdOf(index);
  const checkpointPath = join(paths.checkpoints, `${roundId}.json`);
  const roundStartedAt = Date.now();
  log("round.start", { round: roundId });
  let failure = null;
  try {
    const result = existsSync(checkpointPath) ? await resumeRound(roundId) : await runRound(roundId);
    // Omega reports a failed workflow as a returned result, not a thrown error, with
    // the reason inside result.output.error. Read it, or a quiet night looks like a crash.
    if (result.status === "succeeded") {
      const outText = typeof result.output === "string" ? result.output : JSON.stringify(result.output ?? "");
      log("round.end", { round: roundId, status: result.status, output: outText.slice(0, 200) });
    } else {
      failure = String(result.output?.error ?? result.error ?? `the round ended ${result.status}`);
    }
  } catch (error) {
    failure = String(error.message ?? error);
  }
  if (failure !== null) {
    // Nothing to do is not a failure: the Scout said no work tonight, or the order
    // was for an earlier round. Either way the night carries on and the log says so.
    if (/no work order on disk|not this one/.test(failure)) {
      log("round.quiet", { round: roundId, reason: failure.slice(0, 160) });
      log("round.summary", { line: `${Number(roundId.slice(1))}. ${new Date().toTimeString().slice(0, 5)} triage nothing left to fix tonight, no commit` });
    } else {
      log("round.failed", { round: roundId, error: failure.slice(0, 300) });
    }
  }
  // The round is finished whether it worked or failed. Mark it, so no restart re-enters it.
  roundDurationsMs.push(Date.now() - roundStartedAt);
  writeFileSync(doneMarker(roundId), `${new Date().toISOString()}\n`);
  if (process.env.RUN_ONCE === "1") {
    stopReason = "once";
    break;
  }
  const remaining = until - Date.now();
  if (remaining <= 0) {
    stopReason = "window";
    break;
  }
  const wait = Math.min(cfg.roundSleepMs, remaining);
  log("round.sleep", { round: roundId, ms: wait });
  await new Promise((resolve) => setTimeout(resolve, wait));
}

const nextIndex = nextRoundIndex();
// The report is written first so the last line of the log is the run's verdict:
// verify-run reads the last row and the self-test reads tail -1, and both expect it.
writeMorningReport();
try {
  const delivery = await deliverReport();
  log("report.delivered", { ok: delivery.ok, method: delivery.method, detail: delivery.error ?? delivery.to ?? "synced" });
} catch (err) {
  log("report.delivery_failed", { error: String(err.message ?? err).slice(0, 200) });
}
if (stopReason === "window") {
  log("run.ended", { until: state.until, rounds: readdirSync(paths.checkpoints).filter((name) => name.endsWith(".json")).length, status: "completed" });
} else {
  log("run.paused", { reason: stopReason === "once" ? "RUN_ONCE" : "round ceiling", next: nextIndex <= cfg.maxRounds ? roundIdOf(nextIndex) : "none" });
}
