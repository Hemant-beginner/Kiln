#!/usr/bin/env node
// Proves the gate actually decides: commit a change that must fail it, read the
// gate, revert, read the gate again. Run before the night, never during it.
//
//   node crew/scripts/gate-drill.mjs --mode duplicate
//   node crew/scripts/gate-drill.mjs --mode secret --file lib/read.js
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { cfg } from "../src/config.mjs";
import { git } from "../src/git.mjs";
import { qualityGate, waitForAnalysisAfter } from "../src/sonar.mjs";

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
};

const mode = arg("mode", "duplicate");
const lines = Number(arg("lines", 14));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");

const safe = (v) => String(v ?? "").replace(/[\r\n\t]+/g, " ");

function must(ok, message) {
  if (!ok) {
    console.error(`FAIL: ${safe(message)}`);
    process.exit(1);
  }
}

const dirty = (await git(["status", "--porcelain"])).stdout;
must(dirty === "", "the worktree is not clean. Commit or stash first, or the drill will mix with your work.");

const before = await qualityGate();
console.log(`gate before   ${safe(before.status)}`);
must(before.status === "OK", `the gate is ${before.status}, not OK. Fix the branch before drilling: a drill needs a green start.`);

// Pick a source file to copy a block out of.
const candidates = (await git(["ls-files", "*.js", "*.ts", "*.mjs"])).stdout
  .split("\n")
  .filter((file) => !/^(test|tests|__tests__|spec|fixtures)\//.test(file) && !/\.(test|spec)\./.test(file) && !file.startsWith("crew/"));
const source = arg("file", candidates[0]);
must(Boolean(source) && existsSync(source), `no source file to copy from. Pass --file <path>. Candidates: ${candidates.slice(0, 5).join(", ")}`);
console.log(`source        ${source}`);

const body = readFileSync(source, "utf8").split("\n").slice(0, lines).join("\n");
const target = `drill/gate-${stamp}.js`;
mkdirSync(dirname(target), { recursive: true });
if (mode === "secret") {
  writeFileSync(target, `// gate drill: a hard-coded credential, which the gate must refuse\nconst drillPassword = "hunter2-${stamp}";\nexport const drill = () => drillPassword;\n`);
} else {
  writeFileSync(target, `// gate drill: a verbatim copy of ${source}, which duplication must catch\n${body}\n`);
}

await git(["add", "-A"]);
await git(["commit", "-m", `chore(gate-drill): ${mode} drill, expected to fail the gate`]);
await git(["push", "origin", "HEAD"]);
console.log("committed     the drill change is pushed");

const headTime = Date.parse((await git(["show", "-s", "--format=%cI", "HEAD"])).stdout);
const analyzed = await waitForAnalysisAfter(headTime);
must(analyzed !== null, "SonarQube did not analyze the drill commit in time. Is analysis on for this project?");
const red = await qualityGate();
console.log(`gate after    ${safe(red.status)}`);
for (const condition of red.conditions) {
  console.log(`  ${condition.status.padEnd(5)} ${condition.metric} ${condition.actual ?? ""} (limit ${condition.threshold ?? "-"})`);
}

await git(["revert", "--no-edit", "HEAD"]);
await git(["push", "origin", "HEAD"]);
console.log("reverted      the drill change is gone from the branch");
const revertTime = Date.parse((await git(["show", "-s", "--format=%cI", "HEAD"])).stdout);
const analyzedAgain = await waitForAnalysisAfter(revertTime);
must(analyzedAgain !== null, "SonarQube did not analyze the revert in time");
const green = await qualityGate();
console.log(`gate restored ${safe(green.status)}`);

if (red.status === "OK") {
  console.error("FAIL: the gate stayed OK on a change that should have failed it.");
  console.error(`Try the other mode (--mode ${mode === "duplicate" ? "secret" : "duplicate"}), or read the conditions above: this gate may not check ${mode === "duplicate" ? "duplication" : "security hotspots"}.`);
  process.exit(1);
}
must(green.status === "OK", `the gate did not come back to OK after the revert (it is ${green.status})`);
console.log("PASS: the gate failed the drill change and passed again after the revert");
