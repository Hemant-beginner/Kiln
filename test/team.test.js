import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = path.join(projectRoot, "src", "index.js");

function runCli(args, cwd, extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.TRIAGE_CRASH_AFTER_SUPERSTEP;
  Object.assign(env, extraEnv);
  return spawnSync(process.execPath, [cliPath, ...args], { cwd, env, encoding: "utf8" });
}

test("a crashed run resumes from its last checkpoint", () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "triage-e2e-"));
  try {
    const target = path.join(workDir, "target");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "a.js"), "// TODO: one\n");
    fs.writeFileSync(path.join(target, "b.js"), "// FIXME: two\n");
    const env = { TRIAGE_ROOT: target, TRIAGE_MAX_FILE_BYTES: "1024" };

    const crashed = runCli([], workDir, { ...env, TRIAGE_CRASH_AFTER_SUPERSTEP: "2" });
    assert.equal(crashed.status, 7, crashed.stderr);

    const resumed = runCli(["--resume"], workDir, env);
    assert.equal(resumed.status, 0, resumed.stderr);

    const checkpoint = JSON.parse(fs.readFileSync(path.join(workDir, "state", "checkpoint.json"), "utf8"));
    assert.equal(checkpoint.phase, "finished");
    assert.equal(checkpoint.attempt, 2);

    const digests = fs.readdirSync(path.join(workDir, "digests"));
    assert.equal(digests.length, 1);

    const logLines = fs
      .readdirSync(path.join(workDir, "runs"))
      .flatMap((file) => fs.readFileSync(path.join(workDir, "runs", file), "utf8").trim().split("\n"))
      .map((line) => JSON.parse(line));
    const starts = logLines.filter((line) => line.event === "run.started");
    assert.deepEqual(starts.map((line) => line.mode), ["fresh", "resume"]);
    assert.ok(logLines.every((line) => typeof line.ts === "string"));
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
