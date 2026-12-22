// Kiln crew UI server.
//
// Serves the console in crew/public/ and reads the crew's own run files. It adds no
// dependency, changes no crew logic, and writes nothing the crew does not already
// own: the only files it touches are crew/.env (the settings screen) and runs/.
//
//   node crew/src/ui/server.mjs            # http://127.0.0.1:7787
//   node crew/src/ui/server.mjs --port 8080 --host 0.0.0.0
//
// The crew itself is started from the UI (Pause / Start) as `node src/main.mjs`,
// or you can keep running it by hand and the UI will follow it.

import { createServer } from "node:http";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const crewRoot = resolve(here, "../.."); // crew/
const publicDir = join(crewRoot, "public");
const envFile = join(crewRoot, ".env");
const run = promisify(execFile);

const argOf = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const PORT = Number(argOf("port", process.env.KILN_UI_PORT ?? 7787));
const HOST = argOf("host", process.env.KILN_UI_HOST ?? "127.0.0.1");
const DEMO = process.argv.includes("--demo");

/* ------------------------------------------------------------------ .env */

// The crew reads its settings from the environment. The UI edits crew/.env and
// keeps the process env in step, so a save takes effect on the next run.
function loadEnv() {
  if (!existsSync(envFile)) return;
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*([^\r\n\u2028\u2029]*)[\r\n\u2028\u2029]*$/);
    if (!match) continue;
    const [, key, raw] = match;
    if (process.env[key] === undefined) process.env[key] = raw.replace(/^["']|["']$/g, "");
  }
}

// Rewrite only the keys given, keeping comments, order and unknown keys.
function saveEnv(updates) {
  const seed = join(crewRoot, ".env.example");
  const lines = existsSync(envFile)
    ? readFileSync(envFile, "utf8").split("\n")
    : existsSync(seed) ? readFileSync(seed, "utf8").split("\n") : [];
  const seen = new Set();
  const next = lines.map((line) => {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (!match || !(match[1] in updates)) return line;
    seen.add(match[1]);
    return `${match[1]}=${updates[match[1]]}`;
  });
  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) next.push(`${key}=${value}`);
  }
  writeFileSync(envFile, next.join("\n"));
  for (const [key, value] of Object.entries(updates)) process.env[key] = value;
  applyToCfg(updates);
}

loadEnv();
const { cfg, paths } = await import("../config.mjs");
const { buildReport, writeMorningReport } = await import("../report.mjs");
const { CODES } = await import("../policy.mjs");

// cfg is read once at import, so a saved setting is copied in here as well.
function applyToCfg(updates) {
  if ("LLM_BASE_URL" in updates) cfg.llmBaseUrl = updates.LLM_BASE_URL;
  if ("LLM_MODEL" in updates) cfg.llmModel = updates.LLM_MODEL;
  if ("LLM_API_KEY" in updates) cfg.llmApiKey = updates.LLM_API_KEY;
  if ("SONAR_PROJECT" in updates) cfg.sonarProject = updates.SONAR_PROJECT;
  if ("SONAR_TOKEN" in updates) cfg.sonarToken = updates.SONAR_TOKEN;
  if ("RUN_HOURS" in updates) cfg.runHours = Number(updates.RUN_HOURS);
  if ("ROUND_SLEEP_MS" in updates) cfg.roundSleepMs = Number(updates.ROUND_SLEEP_MS);
}

/* ------------------------------------------------------------- run files */

const readJson = (file, fallback = null) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
const readText = (file, fallback = "") => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
};

function logLines(limit = 400) {
  const raw = readText(paths.log);
  if (!raw) return [];
  const lines = raw.trimEnd().split("\n");
  return lines.slice(-limit);
}

// "2026-12-17T02:45:59.448Z scout.triage open=12 accepted=6" -> {at, event, args}
function parseLogLine(line) {
  const match = line.match(/^(\S+)\s+([a-z0-9_.]+)\s*(.*)$/i);
  if (!match) return { at: "", event: line, args: "" };
  return { at: match[1], event: match[2], args: match[3] ?? "" };
}

function refusals() {
  const raw = readText(paths.refusals);
  if (!raw.trim()) return [];
  return raw.trimEnd().split("\n").map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  }).filter(Boolean);
}

function checkpoints() {
  if (!existsSync(paths.checkpoints)) return { done: [], total: 0 };
  const names = readdirSync(paths.checkpoints);
  return {
    done: names.filter((name) => name.endsWith(".done")).sort(),
    total: names.filter((name) => /^r\d+\.json$/.test(name)).length
  };
}

const roundIdOf = (index) => `r${String(index).padStart(2, "0")}`;

// The version the console shows is the crew's own package.json, not a literal.
function crewVersion() {
  const pkg = readJson(join(crewRoot, "package.json"), null);
  return pkg?.version ? `v${pkg.version}` : "";
}

function currentRound(state, done) {
  for (let index = 1; index <= cfg.maxRounds; index += 1) {
    if (!done.includes(`${roundIdOf(index)}.done`)) return index;
  }
  return cfg.maxRounds;
}

/* -------------------------------------------------------------- the order */

const orderFile = () => join(paths.orders, "current.json");

function readOrder() {
  const order = readJson(orderFile());
  if (!order) return null;
  return {
    ...order,
    file: order.file ?? null,
    title: order.why ?? order.instruction ?? order.issueKey
  };
}

/* ---------------------------------------------------------------- the diff */

const targetDir = () => resolve(cfg.repoDir, cfg.targetDir);

async function gitDiff() {
  try {
    const { stdout } = await run("git", ["-C", targetDir(), "diff", "--unified=8", "--no-color"], { maxBuffer: 8 << 20 });
    return stdout;
  } catch {
    return "";
  }
}

async function gitInfo() {
  const out = { branch: null, sha: null, pushed: null, repo: null };
  try {
    const { stdout: branch } = await run("git", ["-C", targetDir(), "rev-parse", "--abbrev-ref", "HEAD"]);
    out.branch = branch.trim();
    const { stdout: sha } = await run("git", ["-C", targetDir(), "rev-parse", "--short", "HEAD"]);
    out.sha = sha.trim();
    const { stdout: at } = await run("git", ["-C", targetDir(), "log", "-1", "--format=%cI"]);
    out.pushed = at.trim();
    const { stdout: top } = await run("git", ["-C", targetDir(), "rev-parse", "--show-toplevel"]);
    out.repo = top.trim().split(/[\\/]/).pop();
  } catch {
    /* not a git repo, or git missing: the header just stays empty */
  }
  return out;
}

// Unified diff -> rows the code pane can render.
function parseDiff(raw) {
  const files = [];
  let file = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of raw.split("\n")) {
    if (line.startsWith("diff --git")) {
      const match = line.match(/ b\/(.+)$/);
      file = { path: match ? match[1] : "", rows: [], added: 0, removed: 0 };
      files.push(file);
      continue;
    }
    if (!file) continue;
    if (line.startsWith("@@")) {
      const match = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      oldLine = match ? Number(match[1]) : 0;
      newLine = match ? Number(match[2]) : 0;
      file.rows.push({ type: "hunk", text: line.replace(/@@ .* @@/, "").trim() || line });
      continue;
    }
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("index ")) continue;
    if (line.startsWith("+")) {
      file.rows.push({ type: "add", n: newLine++, text: line.slice(1) });
      file.added += 1;
    } else if (line.startsWith("-")) {
      file.rows.push({ type: "del", n: oldLine++, text: line.slice(1) });
      file.removed += 1;
    } else if (line.startsWith(" ")) {
      file.rows.push({ type: "ctx", n: newLine++, text: line.slice(1) });
      oldLine += 1;
    }
  }
  return files;
}

/* ------------------------------------------------------------- the summary */

function tokensFromLog(lines) {
  let tokensIn = 0;
  let tokensOut = 0;
  let turns = 0;
  const marker = "fixer.tirion.end ";
  const digitsFrom = (line, start) => {
    let end = start;
    while (end < line.length && line.charCodeAt(end) >= 48 && line.charCodeAt(end) <= 57) end += 1;
    return end;
  };
  for (const line of lines) {
    // Same match as /fixer\.tirion\.end .*tokensIn=(\d+) tokensOut=(\d+)/: . does not
    // cross a newline, the greedy .* picks the last tokensIn= pair, and each (\d+)
    // takes its whole digit run.
    let match = null;
    for (const text of line.split("\n")) {
    const from = text.indexOf(marker);
    if (from < 0) continue;
    for (let at = text.lastIndexOf("tokensIn="); at >= from + marker.length && !match; at = text.lastIndexOf("tokensIn=", at - 1)) {
      const inStart = at + "tokensIn=".length;
      const inEnd = digitsFrom(text, inStart);
      const outStart = inEnd + " tokensOut=".length;
      if (inEnd === inStart || !text.startsWith(" tokensOut=", inEnd)) continue;
      const outEnd = digitsFrom(text, outStart);
      if (outEnd === outStart) continue;
      match = [text.slice(at, outEnd), text.slice(inStart, inEnd), text.slice(outStart, outEnd)];
    }
    if (match) break;
    }
    if (!match) continue;
    tokensIn += Number(match[1]);
    tokensOut += Number(match[2]);
    turns += 1;
  }
  return { turns, tokensIn, tokensOut };
}

// Which agent is on the stage right now. The log is the crew's own record, so the
// UI never has to guess: the last event names the step, and the checkpoint names
// the next node.
function crewStates(last, running) {
  const event = last?.event ?? "";
  const stage = event.startsWith("scout") || event === "round.start" ? "scout"
    : event.startsWith("fixer") || event === "order" || event === "fixstate" ? "fixer"
    : event.startsWith("gate") || event === "enforce" ? "gatekeeper"
    : null;
  const idle = !running || ["round.sleep", "run.paused", "run.ended", "round.close"].includes(event);
  const stateOf = (who) => {
    if (idle) return "idle";
    if (stage === who) return "working";
    const order = ["scout", "fixer", "gatekeeper"];
    return order.indexOf(who) > order.indexOf(stage) ? "waiting" : "idle";
  };
  return [
    { name: "Scout", role: "SonarQube issues", state: stateOf("scout"), last: lastEventFor(linesCache, "scout") },
    { name: "Fixer", role: "Tirion edit, then commit", state: stateOf("fixer"), last: lastEventFor(linesCache, "fixer") },
    { name: "Gatekeeper", role: "Quality gate, keep or revert", state: stateOf("gatekeeper"), last: lastEventFor(linesCache, "gatekeeper") }
  ];
}

let linesCache = [];
function lastEventFor(lines, prefix) {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const parsed = parseLogLine(lines[index]);
    if (parsed.event.startsWith(prefix) || (prefix === "scout" && parsed.event === "order")) return parsed;
  }
  return null;
}

/* ------------------------------------------------------------ demo payload */

// Shown only when runs/ is empty, so a fresh clone still opens on the real screen.
function demoPayload() {
  const start = Date.now() - 31 * 60 * 1000;
  const at = (offsetSeconds) => new Date(start + offsetSeconds * 1000).toISOString();
  const demo = {
  run: { startedAt: new Date(start).toISOString(), until: new Date(start + 6 * 3600 * 1000).toISOString(), active: true },
  order: {
    round: "r03", issueKey: "AZ-7", rule: "javascript:S7773", file: "src/triage.js",
    why: "Prefer Number.parseInt over parseInt",
    instruction: "Use Number.parseInt with radix 10.", safety: "the crew's policy accepted it",
    createdAt: new Date().toISOString()
  },
  git: { branch: "night-shift", sha: "cd4833f", pushed: at(1872), repo: "kiln" },
  log: [
    `${at(1859.448)} scout.triage open=12 accepted=6 refused=6 handled=0`,
    `${at(1859.484)} scout.order issue=AZ-7 file=src/triage.js why=Prefer Number.parseInt over parseInt`,
    `${at(1859.739)} fixer.tirion.start mode=build timeoutSec=900 vortex=on`,
    `${at(1872.780)} fixer.tirion.end exitCode=0 status=completed tokensIn=1800 tokensOut=120`,
    `${at(1872.813)} fixer.review files=1 added=1 removed=1 pass=true`,
    `${at(1873.016)} fixer.checks checks=npm test:true all=true`
  ],
  diff: [{
    path: "src/triage.js",
    added: 1,
    removed: 1,
    rows: [
      { type: "ctx", n: 10, text: "const DAY = 24 * 60 * 60 * 1000;" },
      { type: "ctx", n: 11, text: "const SEVERITY = { BLOCKER: 4, CRITICAL: 3, MAJOR: 2, MINOR: 1, INFO: 0 };" },
      { type: "ctx", n: 12, text: "" },
      { type: "ctx", n: 13, text: "export function score(issue, weight = 1) {" },
      { type: "ctx", n: 14, text: "  const severity = SEVERITY[issue.severity] ?? 1;" },
      { type: "hunk", text: "export function score(issue, weight = 1)" },
      { type: "del", n: 15, text: "  const effort = parseInt(issue.effort);" },
      { type: "add", n: 15, text: "  const effort = Number.parseInt(issue.effort, 10);" },
      { type: "ctx", n: 16, text: "  const age = Date.now() - Date.parse(issue.createdAt);" },
      { type: "ctx", n: 17, text: "  const freshness = Math.min(1, age / DAY);" },
      { type: "ctx", n: 18, text: "  return (severity * weight - effort) * freshness;" },
      { type: "ctx", n: 19, text: "}" },
      { type: "ctx", n: 20, text: "" },
      { type: "ctx", n: 21, text: "export function rankIssues(issues, options = {}) {" },
      { type: "ctx", n: 22, text: "  const weight = options.weight || 1;" },
      { type: "ctx", n: 23, text: "  return issues" },
      { type: "ctx", n: 24, text: "    .map((issue) => ({ ...issue, score: score(issue, weight) }))" },
      { type: "ctx", n: 25, text: "    .sort((a, b) => b.score - a.score);" },
      { type: "ctx", n: 26, text: "}" },
      { type: "ctx", n: 27, text: "" },
      { type: "ctx", n: 28, text: "export function digest(issues, options = {}) {" },
      { type: "ctx", n: 29, text: "  const ranked = rankIssues(issues, options);" },
      { type: "ctx", n: 30, text: "  const top = ranked.slice(0, options.limit || 10);" },
      { type: "ctx", n: 31, text: "  return top.map((issue) => `- ${issue.key} ${issue.message}`);" },
      { type: "ctx", n: 32, text: "}" }
    ]
  }]
  };
  return demo;
}

/* --------------------------------------------------------------- the routes */

const json = (res, body, status = 200) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
};

let child = null;
let lastError = null;
let stderrTail = "";

async function summary() {
  const lines = logLines();
  linesCache = lines;
  const state = readJson(paths.state);
  const last = lines.length ? parseLogLine(lines[lines.length - 1]) : null;
  // Checkpoint lines are written between every step, so the stage comes from the
  // last line that names one, not simply from the last line in the file.
  const stageEvents = [
    "round.start", "scout.triage", "scout.order", "scout.order.rejected", "fixer.tirion.start",
    "fixer.tirion.end", "fixer.review", "fixer.checks", "fixer.commit", "fixer.refused",
    "gate.read", "gate.keep", "gate.revert", "round.sleep", "round.close", "round.quiet",
    "round.failed", "run.paused", "run.ended"
  ];
  const stage = [...lines].reverse().map(parseLogLine).find((line) => stageEvents.includes(line.event)) ?? null;
  const { done, total } = checkpoints();
  const refused = refusals();
  const order = readOrder();
  const diff = parseDiff(await gitDiff());
  const git = await gitInfo();
  const tokens = tokensFromLog(lines);
  const isDemo = DEMO;
  const running = Boolean(child) || Boolean(state?.startedAt && state?.until && Date.parse(state.until) > Date.now());

  if (isDemo) {
    const payload = demoPayload();
    return {
      demo: true,
      version: crewVersion(),
      running: true,
      run: { ...payload.run, error: lastError },
      round: { current: 3, total: 24 },
      crew: [
        { name: "Scout", role: "SonarQube issues", state: "idle", last: parseLogLine(payload.log[1]) },
        { name: "Fixer", role: "Tirion edit, then commit", state: "working", last: parseLogLine(payload.log[5]) },
        { name: "Gatekeeper", role: "Quality gate, keep or revert", state: "waiting", last: null }
      ],
      order: payload.order,
      counters: { kept: 2, reverted: 0, refused: 6, open: 12 },
      gate: { last: "OK", red: null, first: "OK" },
      tokens: { turns: 3, tokensIn: 5400, tokensOut: 360, usd: 0.62 },
      git: payload.git,
      log: payload.log,
      diff: payload.diff
    };
  }

  const issues = Object.values(state?.issues ?? {});
  const kept = issues.filter((issue) => issue.status === "fixed" || issue.status === "fixed_unverified").length;
  const unverified = issues.filter((issue) => issue.status === "fixed_unverified").length;
  const reverted = issues.filter((issue) => issue.status === "reverted").length;

  return {
    demo: false,
    version: crewVersion(),
    running,
    run: { startedAt: state?.startedAt ?? null, until: state?.until ?? null, active: running, error: lastError },
    round: { current: currentRound(state, done), total: Math.max(cfg.maxRounds, done.length) },
    crew: crewStates(stage, running),
    order: order ?? null,
    counters: {
      kept,
      unverified,
      reverted,
      refused: new Set([
        ...refused.map((row) => row.issueKey).filter(Boolean),
        ...Object.entries(state?.issues ?? {}).filter(([, issue]) => String(issue.status ?? "").startsWith("refused")).map(([key]) => key)
      ]).size,
      open: issues.length
    },
    gate: { last: state?.gate?.last ?? null, red: state?.gate?.red ?? null, first: state?.gate?.first ?? null },
    tokens: {
      ...tokens,
      usd: (tokens.tokensIn / 1e6) * cfg.costInPerMTok + (tokens.tokensOut / 1e6) * cfg.costOutPerMTok
    },
    git,
    log: lines.slice(-40),
    diff
  };
}

const settingsView = () => ({
  provider: {
    baseUrl: cfg.llmBaseUrl,
    model: cfg.llmModel,
    keySet: Boolean(cfg.llmApiKey),
    keyHint: cfg.llmApiKey ? `••••${cfg.llmApiKey.slice(-4)}` : ""
  },
  sonar: { host: cfg.sonarHost, project: cfg.sonarProject, tokenSet: Boolean(cfg.sonarToken) },
  night: { runHours: cfg.runHours, roundSleepMs: cfg.roundSleepMs, maxRounds: cfg.maxRounds, tirionTimeoutSec: cfg.tirionTimeoutSec, autoRestart: process.env.AUTO_RESTART === "1" },
  checks: { cmds: cfg.checkCmds, targetDir: cfg.targetDir }
});

const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

function serveStatic(res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = join(publicDir, rel);
  if (!file.startsWith(publicDir) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(file));
}

let stopRequested = false;
let restartTimer = null;

function startCrew() {
  if (child) return { started: false, reason: "already running" };
  stopRequested = false;
  mkdirSync(paths.runs, { recursive: true });
  child = spawn(process.execPath, [join(crewRoot, "src/main.mjs")], {
    cwd: cfg.repoDir,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  lastError = null;
  stderrTail = "";
  child.stdout.on("data", () => {});
  child.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    process.stderr.write(chunk);
  });
  child.on("exit", (code) => {
    child = null;
    if (code !== 0) {
      const lines = stderrTail.split("\n").map((line) => line.trim()).filter(Boolean);
      lastError = (lines.find((line) => /error|cannot|missing|not found/i.test(line)) ?? lines[0] ?? `the crew exited with code ${code}`).slice(0, 300);
    }
    if (process.env.AUTO_RESTART === "1" && !stopRequested) {
      restartTimer = setTimeout(() => {
        restartTimer = null;
        startCrew();
      }, 5000);
      if (typeof restartTimer.unref === "function") restartTimer.unref();
    }
  });
  return { started: true, pid: child.pid };
}

function stopCrew() {
  stopRequested = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (!child) return { stopped: false, reason: "not started from the UI" };
  child.kill("SIGTERM");
  child = null;
  return { stopped: true };
}

function resetRun() {
  const stopped = stopCrew();
  let archived = null;
  const stateFile = join(paths.runs, "state.json");
  if (existsSync(stateFile)) {
    archived = `state.json.prev-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    renameSync(stateFile, join(paths.runs, archived));
  }
  return { reset: true, stopped: stopped.stopped, archived };
}

/* ------------------------------------------------------ log & report API */

function analyzeLog(lines) {
  const entries = [];
  const flaws = [];
  let prevCkpt = "";
  let dupCkpts = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    const parsed = parseLogLine(raw);
    const { at, event, args } = parsed;
    let level = "info";
    let tag = "INFO";

    if (event === "round.checkpoint") {
      level = "trace";
      tag = "CKPT";
      if (args === prevCkpt) {
        dupCkpts += 1;
        level = "warn";
        tag = "DUP!";
      }
      prevCkpt = args;
    } else {
      prevCkpt = "";
      if (event === "round.failed" || event === "gate.revert" || event.endsWith("spawn_failed") || event.endsWith("push.failed") || (event === "round.end" && args.includes("status=failed"))) {
        level = "error";
        tag = "FAIL";
        flaws.push({ severity: "error", line: idx + 1, at, event, title: `${event}`, detail: args });
      } else if (event === "fixer.refuse" || event === "scout.order.rejected") {
        level = "orange";
        tag = "RFUS";
        flaws.push({ severity: "orange", line: idx + 1, at, event, title: `Change gate refused (${event})`, detail: args });
      } else if (event === "gate.keep" && args.includes("still open")) {
        level = "warn";
        tag = "OPEN";
        flaws.push({ severity: "warn", line: idx + 1, at, event, title: "Kept fix still open in SonarQube", detail: args });
      } else if (event === "round.quiet" || event === "round.sleep" || event === "run.paused" || event === "resume.detected") {
        level = "warn";
        tag = event === "resume.detected" ? "RSM " : "WARN";
      } else if (event === "gate.keep" || event === "fixer.commit" || event === "run.ended" || (event === "fixer.checks" && args.includes("all=true")) || (event === "round.end" && args.includes("succeeded"))) {
        level = "ok";
        tag = "OK";
      } else if (event.startsWith("scout.") || event.startsWith("fixer.") || event.startsWith("gate.")) {
        level = "agent";
        tag = "STEP";
      }
    }
    entries.push({ line: idx + 1, at, event, args, level, tag, raw });
  }

  if (dupCkpts > 0) {
    flaws.unshift({
      severity: "warn",
      line: null,
      at: null,
      event: "round.checkpoint",
      title: `${dupCkpts} duplicate consecutive checkpoint line(s)`,
      detail: "Same superstep and nextNodeIds logged twice in a row."
    });
  }

  return { entries, flaws };
}

function reportPayload() {
  if (DEMO) {
    const demoData = {
      at: new Date().toISOString(),
      span_hours: 0.5,
      rounds: 3,
      quiet_rounds: 0,
      gate: { before: "OK", after: "OK", red: null },
      fixed: 2,
      fixed_unverified: 0,
      reverted: 0,
      failed_rounds: 0,
      refused_changes: 0,
      refusals_total: 6,
      tirion_turns: 3,
      cost_usd: 0.62,
      flaws: [],
      commits: [
        { key: "AZ-7", sha: "cd4833f", file: "src/triage.js", rule: "javascript:S7773", status: "fixed" }
      ]
    };
    return {
      demo: true,
      markdown: "# Morning report (demo)\n\n> 🟢 **2 fixes kept**, 0 reverted, 6 issues refused with reasons. Quality gate: 🟢 OK.\n",
      data: demoData,
      refusals: [],
      codes: CODES,
      stateIssues: {}
    };
  }
  const built = buildReport();
  const diskMd = readText(paths.report);
  const diskJson = readJson(paths.reportJson);
  return {
    demo: false,
    markdown: diskMd || built.markdown,
    data: diskJson?.flaws ? diskJson : built.data,
    refusals: refusals(),
    codes: CODES,
    stateIssues: readJson(paths.state)?.issues ?? {}
  };
}

function logPayload() {
  const lines = DEMO ? demoPayload().log : logLines(1000);
  const { entries, flaws } = analyzeLog(lines);
  return {
    path: DEMO ? "demo" : paths.log,
    totalLines: lines.length,
    entries,
    flaws
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
  const origin = req.headers.origin;
  if (req.method === "POST" && origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin)) {
    return json(res, { error: "forbidden origin" }, 403);
  }

  try {
    if (url.pathname === "/api/summary") return json(res, await summary());
    if (url.pathname === "/api/log") return json(res, logPayload());
    if (url.pathname === "/api/report" && req.method === "GET") return json(res, reportPayload());
    if (url.pathname === "/api/report/generate" && req.method === "POST") {
      if (!DEMO) writeMorningReport();
      return json(res, reportPayload());
    }
    if (url.pathname === "/api/settings" && req.method === "GET") return json(res, settingsView());
    if (url.pathname === "/api/settings" && req.method === "POST") {
      const body = await bodyOf(req);
      const updates = {};
      if (body.baseUrl !== undefined) updates.LLM_BASE_URL = String(body.baseUrl).trim();
      if (body.model !== undefined) updates.LLM_MODEL = String(body.model).trim();
      if (body.apiKey) updates.LLM_API_KEY = String(body.apiKey).trim();
      if (body.sonarProject !== undefined) updates.SONAR_PROJECT = String(body.sonarProject).trim();
      if (body.sonarToken) updates.SONAR_TOKEN = String(body.sonarToken).trim();
      if (body.runHours !== undefined) updates.RUN_HOURS = String(body.runHours);
      if (body.roundSleepMs !== undefined) updates.ROUND_SLEEP_MS = String(body.roundSleepMs);
      if (body.autoRestart !== undefined) {
        updates.AUTO_RESTART = body.autoRestart ? "1" : "0";
        process.env.AUTO_RESTART = updates.AUTO_RESTART;
      }
      saveEnv(updates);
      return json(res, { saved: true, settings: settingsView() });
    }
    if (url.pathname === "/api/run" && req.method === "POST") {
      const body = await bodyOf(req);
      if (body.action === "stop") return json(res, stopCrew());
      if (body.action === "reset") return json(res, resetRun());
      return json(res, startCrew());
    }
    if (url.pathname === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      let sent = 0;
      const tick = async () => {
        const lines = logLines();
        if (lines.length !== sent) {
          sent = lines.length;
          res.write(`data: ${JSON.stringify({ lines: lines.slice(-40) })}\n\n`);
        }
      };
      const timer = setInterval(tick, 1500);
      req.on("close", () => clearInterval(timer));
      return;
    }
    if (url.pathname.startsWith("/api/")) return json(res, { error: "unknown endpoint" }, 404);
    return serveStatic(res, url.pathname);
  } catch (error) {
    return json(res, { error: String(error?.message ?? error) }, 500);
  }
});

function bodyOf(req) {
  return new Promise((resolveBody) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      try {
        resolveBody(JSON.parse(raw || "{}"));
      } catch {
        resolveBody({});
      }
    });
  });
}

server.listen(PORT, HOST, () => {
  console.log(`Kiln crew UI on http://${HOST}:${PORT}  (repo: ${cfg.repoDir})`);
});
