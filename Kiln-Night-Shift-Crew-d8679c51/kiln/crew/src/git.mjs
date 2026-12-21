import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cfg } from "./config.mjs";

const run = promisify(execFile);

export async function git(args, { cwd = cfg.repoDir } = {}) {
  const { stdout, stderr } = await run("git", args, { cwd, maxBuffer: 10 * 1024 * 1024 });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

export async function headSha() {
  return (await git(["rev-parse", "HEAD"])).stdout;
}

export async function headTimeMs() {
  return Date.parse((await git(["show", "-s", "--format=%cI", "HEAD"])).stdout);
}

export async function logMentions(text) {
  const { stdout } = await git(["log", "--format=%H %s", "-n", "300"]);
  let net = 0;
  for (const line of stdout.split("\n").reverse()) {
    if (!line.includes(text)) continue;
    const subject = line.slice(line.indexOf(" ") + 1);
    if (/^Revert\b/i.test(subject)) {
      net = Math.max(0, net - 1);
    } else {
      net += 1;
    }
  }
  return net > 0;
}

// The crew's own evidence and its env file are never part of a fix.
export const isCrewOutput = (file) => /(^|\/)runs\//.test(file) || /(^|\/)\.env$/.test(file);

// Stage only the files a fix touched. A blind `git add -A` would commit whatever
// else is lying around, including the crew's own run logs.
export async function stageFiles(files) {
  const blocked = files.filter((file) => /(^|\/)runs\//.test(file));
  if (blocked.length > 0) {
    throw new Error(`refusing to stage files under runs/: ${blocked.join(", ")}`);
  }
  if (files.length === 0) return;
  // git diff --numstat returns paths relative to the repository top-level,
  // which may be above cfg.repoDir when crew/ is nested in a subfolder.
  const topLevel = (await git(["rev-parse", "--show-toplevel"])).stdout || cfg.repoDir;
  await git(["add", "--", ...files], { cwd: topLevel });
}

export async function commitStaged(message) {
  return git(["commit", "-m", message]);
}

export async function push() {
  return git(["push", "origin", "HEAD"]);
}

export async function revertHead() {
  return git(["revert", "--no-edit", "HEAD"]);
}

export async function changedFiles() {
  const { stdout } = await git(["diff", "--name-only", "HEAD~1", "HEAD"]);
  return stdout.split("\n").filter(Boolean);
}

export async function isDirty() {
  const { stdout } = await git(["status", "--porcelain"]);
  return stdout.length > 0;
}

// What Tirion changed, before it is committed. Removed exports are counted here
// because a rename breaks every caller, and the crew cannot see callers it did not read.
export async function workingDiff() {
  const { stdout: numstat } = await git(["diff", "--numstat"]);
  const files = [];
  let added = 0;
  let removed = 0;
  for (const line of numstat.split("\n").filter(Boolean)) {
    const [add, del, file] = line.split("\t");
    // The crew's own logs are never part of the fix: do not let them add files,
    // lines or removals to the change-gate verdict (D01 / D04).
    if (isCrewOutput(file)) continue;
    files.push(file);
    added += Number(add) || 0;
    removed += Number(del) || 0;
  }
  const { stdout: untracked } = await git(["ls-files", "--others", "--exclude-standard"]);
  for (const file of untracked.split("\n").filter(Boolean)) {
    files.push(file);
  }
  const { stdout: diff } = await git(["diff", "-U0"]);
  const removedExports = diff
    .split("\n")
    .filter((line) => line.startsWith("-") && !line.startsWith("---") && /\bexport\b/.test(line)).length;
  // A real fork does not ignore runs/ - the log has to be committed - so without this
  // the change gate would judge the crew's own log as part of the edit.
  const changed = files.filter((file) => !isCrewOutput(file));
  return { files: changed, added, removed, removedExports, diff };
}

// Put the worktree back the way it was, and leave runs/ alone: the checkpoints
// are untracked, and a resume depends on them.
export async function restoreWorktree() {
  await git(["checkout", "--", "."]);
  await git(["clean", "-fdq", "--", ".", ":(exclude)runs"]);
}
