#!/usr/bin/env node
// Color-coded terminal viewer & flaw detector for Kiln's night-shift.log and morning-report.md.
// Usage:
//   node scripts/pretty-log.mjs                  # prints color-coded log + flaw summary
//   node scripts/pretty-log.mjs --report         # prints color-coded morning report + flaw summary
//   node scripts/pretty-log.mjs --file <path>    # inspect any night-shift.log file

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { paths } from "../src/config.mjs";

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[90m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  orange: "\x1b[38;5;208m",
  bgRed: "\x1b[41;37m",
  bgYellow: "\x1b[43;30m",
  bgGreen: "\x1b[42;30m",
  bgBlue: "\x1b[44;37m"
};

const args = process.argv.slice(2);
const argVal = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : null;
};
const showReport = args.includes("--report");
const logFile = resolve(argVal("--file") ?? paths.log);

function classifyLine(line) {
  const m = line.match(/^(\S+)\s+([a-z0-9_.]+)\s*(?!\s)(.*)$/i);
  if (!m) return { at: "", event: line, args: "", level: "info", color: C.dim, tag: "RAW " };
  const [, at, event, rest] = m;
  if (event === "round.failed" || event === "gate.revert" || event.endsWith("spawn_failed") || event.endsWith("push.failed")) {
    return { at, event, args: rest, level: "error", color: C.red, tag: "FAIL" };
  }
  if (event === "fixer.refuse" || event === "scout.order.rejected") {
    return { at, event, args: rest, level: "orange", color: C.orange, tag: "RFUS" };
  }
  if (event === "gate.keep" && rest.includes("still open")) {
    return { at, event, args: rest, level: "warn", color: C.yellow, tag: "OPEN" };
  }
  if (event === "round.quiet" || event === "round.sleep" || event === "run.paused" || event === "resume.detected") {
    return { at, event, args: rest, level: "warn", color: C.yellow, tag: "WARN" };
  }
  if (event === "round.checkpoint") {
    return { at, event, args: rest, level: "trace", color: C.dim, tag: "CKPT" };
  }
  if (event === "gate.keep" || event === "fixer.commit" || event === "run.ended" || (event === "fixer.checks" && rest.includes("all=true")) || (event === "round.end" && rest.includes("succeeded"))) {
    return { at, event, args: rest, level: "ok", color: C.green, tag: " OK " };
  }
  if (event.startsWith("scout.") || event.startsWith("fixer.") || event.startsWith("gate.")) {
    return { at, event, args: rest, level: "agent", color: C.cyan, tag: "STEP" };
  }
  return { at, event, args: rest, level: "info", color: C.blue, tag: "INFO" };
}

function detectFlaws(lines) {
  const flaws = [];
  let prevCkpt = "";
  let dupCkpts = 0;
  for (const line of lines) {
    const p = classifyLine(line);
    if (p.event === "round.checkpoint") {
      if (p.args === prevCkpt) dupCkpts += 1;
      prevCkpt = p.args;
    } else {
      prevCkpt = "";
    }
    if (p.event === "round.failed") flaws.push(`${C.red}[FAIL]${C.reset} ${p.at.slice(11, 19)} ${p.args}`);
    if (p.event === "gate.revert") flaws.push(`${C.red}[REVERT]${C.reset} ${p.at.slice(11, 19)} ${p.args}`);
    if (p.event === "fixer.refuse") flaws.push(`${C.orange}[CHANGE REFUSED]${C.reset} ${p.at.slice(11, 19)} ${p.args.slice(0, 140)}`);
    if (p.event === "gate.keep" && p.args.includes("still open")) flaws.push(`${C.yellow}[STILL OPEN]${C.reset} ${p.at.slice(11, 19)} ${p.args}`);
    if (p.event === "round.end" && p.args.includes("status=failed")) flaws.push(`${C.red}[QUIET/FAILED]${C.reset} ${p.at.slice(11, 19)} ${p.args}`);
  }
  if (dupCkpts > 0) flaws.push(`${C.yellow}[DUPLICATE CHECKPOINTS]${C.reset} ${dupCkpts} repeated consecutive checkpoint lines`);
  return flaws;
}

if (showReport) {
  if (!existsSync(paths.report)) {
    console.error(`${C.red}No morning report found at ${paths.report}${C.reset}`);
    process.exit(1);
  }
  const md = readFileSync(paths.report, "utf8");
  console.log(`\n${C.bgBlue}${C.bold} KILN MORNING REPORT ${C.reset}\n`);
  for (const line of md.split("\n")) {
    if (line.startsWith("# ")) console.log(`${C.bold}${C.cyan}${line}${C.reset}`);
    else if (line.startsWith("## ")) console.log(`\n${C.bold}${C.yellow}${line}${C.reset}`);
    else if (line.startsWith("> ")) console.log(`${C.cyan}${line}${C.reset}`);
    else if (line.includes("🔴")) console.log(`${C.red}${line}${C.reset}`);
    else if (line.includes("🟠")) console.log(`${C.orange}${line}${C.reset}`);
    else if (line.includes("🟡")) console.log(`${C.yellow}${line}${C.reset}`);
    else if (line.includes("🟢")) console.log(`${C.green}${line}${C.reset}`);
    else if (line.includes("🔵")) console.log(`${C.cyan}${line}${C.reset}`);
    else console.log(line);
  }
  console.log("");
  process.exit(0);
}

if (!existsSync(logFile)) {
  console.error(`${C.red}Log file not found: ${logFile}${C.reset}`);
  process.exit(1);
}

const lines = readFileSync(logFile, "utf8").trimEnd().split("\n").filter(Boolean);
console.log(`\n${C.bgBlue}${C.bold} KILN NIGHT-SHIFT LOG (${lines.length} lines) ${C.reset} ${C.dim}${logFile}${C.reset}\n`);

for (const line of lines) {
  const p = classifyLine(line);
  const ts = p.at ? `${C.dim}${p.at.slice(11, 23)}${C.reset}` : "";
  console.log(`${ts} ${p.color}[${p.tag}] ${C.bold}${p.event}${C.reset}${p.args ? ` ${p.color}${p.args}${C.reset}` : ""}`);
}

const flaws = detectFlaws(lines);
console.log(`\n${C.bold}${flaws.length ? C.yellow : C.green}=== FLAW DIAGNOSTICS (${flaws.length}) ===${C.reset}`);
if (flaws.length === 0) {
  console.log(`${C.green}No flaws detected in this log.${C.reset}`);
} else {
  for (const f of flaws) console.log(`  ${f}`);
}
console.log("");
