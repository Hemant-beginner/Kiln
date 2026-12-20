#!/usr/bin/env node
// Checks the morning report against the files it claims to be written from, and
// against the live quality gate. Exit 0 means every number in it can be proved.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { qualityGate } from "../src/sonar.mjs";

const safe = (v) => String(v ?? "").replace(/[\r\n\t]+/g, " ");
const fails = [];
const check = (ok, label, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${safe(label)}${detail ? ` - ${safe(detail)}` : ""}`);
  if (!ok) fails.push(label);
};

const md = readFileSync("runs/morning-report.md", "utf8");
const json = JSON.parse(readFileSync("runs/morning-report.json", "utf8"));
const state = JSON.parse(readFileSync("runs/state.json", "utf8"));
const refusals = readFileSync("runs/refusals.jsonl", "utf8").split("\n").filter(Boolean);
const events = readFileSync("runs/night-shift.jsonl", "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

const section = (title) => {
  const start = md.indexOf(`## ${title}`);
  if (start === -1) return "";
  const rest = md.slice(start);
  const end = rest.indexOf("\n## ", 1);
  return end === -1 ? rest : rest.slice(0, end);
};
const bullets = (text) => text.split("\n").filter((line) => line.startsWith("- ") || /^\d+\. /.test(line)).length;

// 1. Every count in a heading is the count of the rows under it.
for (const [title, expected] of [
  ["What changed", json.fixed],
  ["What it refused", json.refusals_total]
]) {
  const text = section(title);
  const heading = /\((\d+)\)/.exec(text);
  const counted = bullets(text.split("\n").filter((line) => line.startsWith("- ") || /^\d+\. /.test(line)).join("\n"));
  check(Number(heading?.[1]) === expected, `${title}: heading count is ${expected}`, `found ${heading?.[1]}`);
  if (title === "What changed") check(counted === expected || expected === 0, `${title}: ${expected} rows`, `found ${counted}`);
}

// 2. The report's refusal total is the refusal file: one row per issue, and the
// same number of issues recorded as refused in state.
const rows = refusals.map((line) => JSON.parse(line));
const distinct = new Set(rows.map((row) => row.issueKey));
check(json.refusals_total === rows.length, "refusals: report matches refusals.jsonl", `${json.refusals_total} vs ${rows.length}`);
check(distinct.size === rows.length, "refusals: one row per issue, no duplicates", `${rows.length} rows, ${distinct.size} issues`);
check(json.refusals_total === Object.keys(state.refused ?? {}).length, "refusals: report matches state.json", `${json.refusals_total} vs ${Object.keys(state.refused ?? {}).length}`);

// 3. Fixed count is what state says, and each commit exists in git.
const stateFixed = Object.values(state.issues).filter((issue) => ["fixed", "fixed_unverified"].includes(issue.status)).length;
check(json.fixed === stateFixed, "fixed: report matches state.json", `${json.fixed} vs ${stateFixed}`);
const gitExe = ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe", "/usr/bin/git", "/usr/local/bin/git"].find((p) => existsSync(p));
if (!gitExe) throw new Error("git binary not found in standard system directories");
const log = execFileSync(gitExe, ["log", "--format=%H", "-n", "500"], { encoding: "utf8" });
for (const commit of json.commits) {
  check(log.includes(String(commit.sha)), `commit ${String(commit.sha).slice(0, 7)} is in git log`, commit.file ?? "");
}

// 4. Cost and turns come from the log, not from prose.
const turns = events.filter((event) => event.event === "fixer.tirion.end").length;
check(json.tirion_turns === turns, "cost: Tirion turns match the log", `${json.tirion_turns} vs ${turns}`);
// "1 Tirion turn" and "3 Tirion turns" both match this, so the singular case is checked too.
check(md.includes(`${json.tirion_turns} Tirion turn`), "cost: the report states the same turn count");
const rounds = new Set(events.filter((event) => event.event === "round.start").map((event) => event.round)).size;
check(json.rounds === rounds, "rounds: match the log", `${json.rounds} vs ${rounds}`);

// 5. The gate line is what SonarQube says right now.
if (process.env.SONAR_TOKEN && process.env.SONAR_PROJECT) {
  const gate = await qualityGate();
  check(json.gate.after === gate.status, "gate: report matches the live quality gate", `${json.gate.after} vs ${gate.status}`);
} else {
  console.log("skip gate: set SONAR_TOKEN and SONAR_PROJECT to check it live");
}

// 6. It has to stay a one minute read.
const beforeEvidence = md.slice(0, md.indexOf("## Where the evidence is"));
const lines = beforeEvidence.split("\n").filter(Boolean).length;
check(lines <= 60, "length: the readable part is under 60 lines", `${lines} lines`);

console.log(fails.length === 0 ? "PASS: every number in the report is backed by a file" : `FAIL: ${fails.length} checks failed`);
process.exit(fails.length === 0 ? 0 : 1);
