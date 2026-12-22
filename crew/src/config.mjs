import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Auto-load crew/.env when not already set in process.env (essential on Windows PowerShell).
const envFile = resolve(dirname(fileURLToPath(import.meta.url)), "../.env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(?=\S|$)([^\n\r\u2028\u2029]*)(?:[\n\r\u2028\u2029]\s*)?$/);
    if (!match) continue;
    const [, key, raw] = match;
    if (process.env[key] === undefined) {
      process.env[key] = raw.replace(/^["']|["']$/g, "");
    }
  }
}

const num = (value, fallback) => {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const list = (value, fallback) =>
  (value ?? fallback)
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);

export const cfg = {
  repoDir: resolve(process.env.REPO_DIR ?? process.cwd()),
  // The commands that prove a change is safe. Run in targetDir, in this order.
  checkCmds: list(process.env.CHECK_CMDS, "npm test"),
  targetDir: process.env.TARGET_DIR ?? ".",
  sonarHost: (process.env.SONAR_HOST ?? "https://sonarcloud.io").replace(/\/+$/, ""),
  sonarToken: process.env.SONAR_TOKEN ?? "",
  // SonarCloud accepts Bearer; a self-hosted SonarQube server usually wants Basic
  // with the token as the username and an empty password.
  sonarAuthScheme: (process.env.SONAR_AUTH_SCHEME ?? "bearer").toLowerCase(),
  sonarProject: process.env.SONAR_PROJECT ?? "",
  llmBaseUrl: process.env.LLM_BASE_URL ?? "",
  llmModel: process.env.LLM_MODEL ?? "echo",
  llmApiKey: process.env.LLM_API_KEY ?? "",
  runHours: num(process.env.RUN_HOURS, 6),
  roundSleepMs: num(process.env.ROUND_SLEEP_MS, 15 * 60 * 1000),
  maxRounds: num(process.env.MAX_ROUNDS, 40),
  tirionTimeoutSec: num(process.env.TIRION_TIMEOUT_SEC, 900),
  analysisTimeoutMs: num(process.env.ANALYSIS_TIMEOUT_MS, 10 * 60 * 1000),
  demoHoldMs: num(process.env.DEMO_HOLD_MS, 0),
  // Refusal policy limits, all in one place so the rules are numbers, not intentions.
  maxEffortMin: num(process.env.MAX_EFFORT_MIN, 30),
  maxDiffFiles: num(process.env.MAX_DIFF_FILES, 2),
  maxDiffLines: num(process.env.MAX_DIFF_LINES, 120),
  // What the night cost. Rates are yours to set from your provider's price list.
  costInPerMTok: num(process.env.COST_IN_PER_MTOK, 0),
  costOutPerMTok: num(process.env.COST_OUT_PER_MTOK, 0)
};

// The id the agents name as their model. A custom OpenAI-compatible endpoint gets one provider id.
export const MODEL_ID = cfg.llmBaseUrl ? "night" : cfg.llmModel;

export const paths = {
  runs: resolve(cfg.repoDir, "runs"),
  log: resolve(cfg.repoDir, "runs/night-shift.log"),
  jsonl: resolve(cfg.repoDir, "runs/night-shift.jsonl"),
  state: resolve(cfg.repoDir, "runs/state.json"),
  orders: resolve(cfg.repoDir, "runs/work-orders"),
  checkpoints: resolve(cfg.repoDir, "runs/checkpoints"),
  runStore: resolve(cfg.repoDir, "runs/omega-runs.json"),
  refusals: resolve(cfg.repoDir, "runs/refusals.jsonl"),
  triage: resolve(cfg.repoDir, "runs/triage.json"),
  report: resolve(cfg.repoDir, "runs/morning-report.md"),
  reportJson: resolve(cfg.repoDir, "runs/morning-report.json")
};

export function requireEnv(names) {
  const missing = names.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`missing environment: ${missing.join(", ")}. Copy .env.example to .env and fill it in.`);
  }
}
