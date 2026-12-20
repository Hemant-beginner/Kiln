#!/usr/bin/env node
// Regression checks for the five fixes: Sonar auth schemes, quoted check commands,
// staging that never touches runs/, and deep state merging. No network, no model.
// Run from the crew folder: node scripts/fix-checks.mjs   (npm test)

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const crew = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = path.join(crew, ".fix-checks");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// config.mjs reads the environment when it is first imported, so point it at the
// scratch folders before importing any crew module.
process.env.REPO_DIR = path.join(work, "git-repo");
process.env.TARGET_DIR = process.env.REPO_DIR;
delete process.env.SONAR_AUTH_SCHEME;

let passes = 0;
let failures = 0;
function check(name, ok, detail = "") {
  if (ok) {
    passes += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

const load = (file) => import(pathToFileURL(path.join(crew, "src", file)).href);

try {
  // 1. the Sonar auth header, for both schemes
  const { authHeader } = await load("sonar.mjs");
  check("bearer auth header", authHeader("bearer", "abc") === "Bearer abc", authHeader("bearer", "abc"));
  const basic = `Basic ${Buffer.from("abc:").toString("base64")}`;
  check("basic auth header", authHeader("basic", "abc") === basic, authHeader("basic", "abc"));
  const { cfg } = await load("config.mjs");
  check("the auth scheme defaults to bearer", cfg.sonarAuthScheme === "bearer", cfg.sonarAuthScheme);

  // 2. a check command with a quoted argument
  mkdirSync(path.join(work, "echo"), { recursive: true });
  writeFileSync(path.join(work, "echo", "arg.mjs"), "console.log(process.argv.slice(2).join('|'));\n");
  writeFileSync(path.join(work, "run-checks.mjs"), [
    'import { runChecks } from "../src/tools.mjs";',
    "const result = await runChecks.execute({});",
    'process.stdout.write("RESULT:" + JSON.stringify(result));',
    "",
  ].join("\n"));
  const quoted = 'node .fix-checks/echo/arg.mjs "hello world"';
  const child = spawnSync(process.execPath, [path.join(work, "run-checks.mjs")], {
    cwd: crew,
    encoding: "utf8",
    env: { ...process.env, REPO_DIR: crew, CHECK_CMDS: quoted, TARGET_DIR: "." },
  });
  const marker = "RESULT:";
  let checks = {};
  try { checks = JSON.parse(child.stdout.slice(child.stdout.lastIndexOf(marker) + marker.length)); } catch { /* reported below */ }
  const row = checks[quoted];
  check("a quoted argument reaches the command whole",
    Boolean(row && row.ok && row.tail.includes("hello world")),
    child.error?.message || child.stderr || child.stdout || "(no output)");

  // 3. a fix commit stages only the fix, never runs/
  const { stageFiles, commitStaged } = await load("git.mjs");
  let refused = false;
  try {
    await stageFiles(["runs/night-shift.log"]);
  } catch {
    refused = true;
  }
  check("stageFiles refuses anything under runs/", refused);

  const repo = process.env.TARGET_DIR;
  mkdirSync(path.join(repo, "lib"), { recursive: true });
  mkdirSync(path.join(repo, "runs"), { recursive: true });
  writeFileSync(path.join(repo, "lib", "fix.mjs"), "export const fixed = true;\n");
  writeFileSync(path.join(repo, "runs", "night-shift.log"), "a run log, left untracked\n");
  const gitExe = ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe", "/usr/bin/git", "/usr/local/bin/git"].find((p) => existsSync(p));
  if (!gitExe) throw new Error("git binary not found in standard system directories");
  const git = (...args) => execFileSync(gitExe, args, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "self-test@example.invalid");
  git("config", "user.name", "self test");
  git("add", "lib/fix.mjs");
  git("commit", "-q", "-m", "initial: the target repository");
  writeFileSync(path.join(repo, "lib", "fix.mjs"), "export const fixed = true;\nexport const reviewed = true;\n");
  await stageFiles(["lib/fix.mjs"]);
  await commitStaged("fix(lib): the change");
  const committed = git("show", "--name-only", "--pretty=format:", "HEAD");
  check("the fix file is in the commit", committed.includes("lib/fix.mjs"), committed);
  check("the untracked runs/ file is not in the commit", !committed.includes("runs/"), committed);
  check("the runs/ file is still on disk, untracked", git("status", "--porcelain").includes("runs/"));

  // 4. an older state.json missing a nested field keeps the default
  mkdirSync(path.join(process.env.REPO_DIR, "runs"), { recursive: true });
  writeFileSync(path.join(process.env.REPO_DIR, "runs", "state.json"),
    JSON.stringify({ startedAt: "2026-01-01T00:00:00Z", gate: { red: 7 }, rounds: [{ n: 1 }] }));
  const { loadState } = await load("state.mjs");
  const state = loadState();
  check("a missing nested gate field keeps its default",
    state.gate.first === null && state.gate.last === null && state.gate.red === 7,
    JSON.stringify(state.gate));
  check("the saved scalar survives", state.startedAt === "2026-01-01T00:00:00Z", state.startedAt);
  check("arrays are replaced, not concatenated",
    Array.isArray(state.rounds) && state.rounds.length === 1 && state.rounds[0].n === 1,
    JSON.stringify(state.rounds));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log();
if (failures > 0) {
  console.log(`FAIL: ${failures} checks failed, ${passes} passed`);
  process.exit(1);
}
console.log(`PASS: ${passes} checks passed, nothing failed`);
