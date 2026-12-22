#!/usr/bin/env node
// Before the night: does this real repository have enough issues the policy accepts?
// Exit 0 means yes. Reads only, writes nothing.
import { cfg } from "../src/config.mjs";
import { judge, policySummary, CODES } from "../src/policy.mjs";
import { openIssues, projectUrl, qualityGate, newCodePeriod } from "../src/sonar.mjs";

const MIN_ACCEPTED = 5;

if (!cfg.sonarToken || !cfg.sonarProject) {
  console.error("set SONAR_TOKEN and SONAR_PROJECT first (see crew/.env.example)");
  process.exit(2);
}

const issues = await openIssues();
const rows = issues.map((issue) => ({ ...issue, ...judge(issue) }));
const accepted = rows.filter((row) => row.verdict === "accept");
const refused = rows.filter((row) => row.verdict === "refuse");
const byCode = {};
for (const row of refused) byCode[row.code] = (byCode[row.code] ?? 0) + 1;

const safe = (v) => String(v ?? "").replace(/[\r\n\t]+/g, " ");

const gate = await qualityGate().catch((error) => ({ status: `unreadable: ${safe(error.message)}` }));
const period = await newCodePeriod();

console.log(`project      ${safe(cfg.sonarProject)}`);
console.log(`dashboard    ${safe(projectUrl())}`);
console.log(`gate now     ${safe(gate.status)}`);
console.log(`new code     ${period ? `${safe(period.type)}${period.value ? ` (${safe(period.value)})` : ""}` : "could not read"}`);
console.log("");
console.log(`open issues  ${rows.length}`);
console.log(`accepted     ${accepted.length}`);
console.log(`refused      ${refused.length}`);
for (const [code, count] of Object.entries(byCode).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${safe(code)}       ${count}  ${safe(CODES[code] ?? "")}`);
}
console.log("");
console.log("the five the crew would take first:");
for (const row of accepted.slice(0, 5)) {
  console.log(`  ${safe(row.key)}  ${safe(row.rule)}  ${safe(row.type)} ${safe(row.severity)}  ${safe(row.effort ?? "?")}  ${safe(row.file)}`);
}
console.log("");
console.log(`policy limits  effort<=${policySummary().limits.maxEffortMin}min, ${policySummary().limits.maxDiffFiles} file, ${policySummary().limits.maxDiffLines} lines`);

if (accepted.length >= MIN_ACCEPTED) {
  console.log(`PASS: ${accepted.length} issues the policy accepts, ${MIN_ACCEPTED} needed`);
  process.exit(0);
}
console.log(`FAIL: only ${accepted.length} accepted issues, ${MIN_ACCEPTED} needed. Try the next candidate repository, or lower MAX_EFFORT_MIN and read the refusals again.`);
process.exit(1);
