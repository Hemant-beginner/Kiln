import path from "node:path";

const DEFAULT_EXCLUDES = [
  "node_modules",
  ".git",
  "dist",
  "coverage",
  "runs",
  "state",
  "digests",
  ".sonar",
  ".scannerwork"
];

/**
 * Reads the triage configuration from the environment.
 *
 * Every relative path is resolved against `cwd`, so a run started from another
 * directory still writes its logs next to the project.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 */
export function loadConfig(env = process.env, cwd = process.cwd()) {
  const maxFileBytes = readPositiveNumber(env.TRIAGE_MAX_FILE_BYTES, 262_144, "TRIAGE_MAX_FILE_BYTES");
  const maxFiles = readPositiveNumber(env.TRIAGE_MAX_FILES, 5_000, "TRIAGE_MAX_FILES");
  const exclude = env.TRIAGE_EXCLUDE
    ? env.TRIAGE_EXCLUDE.split(",").map((entry) => entry.trim()).filter(Boolean)
    : DEFAULT_EXCLUDES;

  return {
    root: path.resolve(cwd, env.TRIAGE_ROOT ?? "."),
    runsDir: path.resolve(cwd, env.RUNS_DIR ?? "runs"),
    stateDir: path.resolve(cwd, env.STATE_DIR ?? "state"),
    digestsDir: path.resolve(cwd, env.DIGESTS_DIR ?? "digests"),
    maxFileBytes,
    maxFiles,
    exclude,
    logLevel: env.LOG_LEVEL ?? "info"
  };
}

function readPositiveNumber(raw, fallback, name) {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return value;
}
