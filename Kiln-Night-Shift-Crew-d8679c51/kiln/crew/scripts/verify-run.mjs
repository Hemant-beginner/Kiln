#!/usr/bin/env node
// Proves the six hour requirement from the log itself. Exit 0 means it passes.
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

const rawArg = process.argv[2];
const safeName = rawArg ? basename(rawArg) : "night-shift.log";
const runsDir = resolve(process.cwd(), "runs");
const file = resolve(runsDir, safeName);
if (!/^[a-zA-Z0-9._-]+$/.test(safeName) || !existsSync(file)) {
  console.error("no valid log file found in runs/");
  process.exit(1);
}

const rows = readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [at, event] = line.split(" ");
    return { at: Date.parse(at), event, line };
  })
  .filter((row) => Number.isFinite(row.at));

if (rows.length < 2) {
  console.error("the log has fewer than two timestamped lines");
  process.exit(1);
}

const first = rows[0];
const last = rows[rows.length - 1];
const ended = last.event === "run.ended" && /\bstatus=completed\b/.test(last.line);
const spanHours = (last.at - first.at) / 3600000;
let biggestGapMs = 0;
for (let index = 1; index < rows.length; index += 1) {
  biggestGapMs = Math.max(biggestGapMs, rows[index].at - rows[index - 1].at);
}
const count = (name) => rows.filter((row) => row.event === name).length;

console.log(`first line  ${new Date(first.at).toISOString()}  ${first.event}`);
console.log(`last line   ${new Date(last.at).toISOString()}  ${last.event}`);
console.log(`span        ${spanHours.toFixed(2)} hours`);
console.log(`rounds      ${count("round.start")} (${count("round.heartbeat") + count("round.quiet")} quiet, ${count("round.failed")} failed)`);
console.log(`kept        ${count("gate.keep")}, reverted ${count("gate.revert")}`);
console.log(`refused     ${count("scout.triage")} triage passes, ${count("fixer.refuse")} changes declined after the edit`);
console.log(`restarts    run.started ${count("run.started")}, resume.detected ${count("resume.detected")}`);
console.log(`longest gap ${(biggestGapMs / 60000).toFixed(1)} minutes`);
console.log(ended ? "PASS: the run ended by itself (run.ended status=completed)" : "FAIL: the last line is not run.ended status=completed");
console.log(spanHours >= 6 ? "PASS: the log spans at least six hours" : `FAIL: the log spans ${spanHours.toFixed(2)} hours, six are needed`);
process.exit(spanHours >= 6 && ended ? 0 : 1);
