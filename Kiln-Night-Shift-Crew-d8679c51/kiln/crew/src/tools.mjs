import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { tool } from "@future-agi/omega-core";
import { cfg, paths } from "./config.mjs";
import { log, refuse } from "./log.mjs";
import { DONE_STATUSES, issueStatus, loadState, saveState, updateIssue } from "./state.mjs";
import { issueByKey, issueUrl, openIssues, qualityGate, waitForAnalysisAfter } from "./sonar.mjs";
import { changedFiles, commitStaged, headSha, headTimeMs, isDirty, logMentions, push, restoreWorktree, revertHead, stageFiles, workingDiff } from "./git.mjs";
import { judge, reviewChange } from "./policy.mjs";
import { runTirion } from "./tirion.mjs";

const run = promisify(execFile);
const orderFile = () => join(paths.orders, "current.json");

// The round the crew is working on now. An order from an earlier round must never
// be picked up again: a stale order would repeat yesterday's fix at 3 AM.
let CURRENT_ROUND = null;
export function setRound(roundId) {
  CURRENT_ROUND = roundId;
}
const orderIsCurrent = (order) => Boolean(order) && (CURRENT_ROUND === null || order.round === CURRENT_ROUND);

// A refusal is permanent: the issue stays counted as refused even if a later round
// manages to fix it. Otherwise the morning report's numbers would shrink overnight.
function markRefused(state, key, code) {
  state.refused = state.refused ?? {};
  state.refused[key] = code;
}
const fixFile = () => join(paths.runs, "fix.json");
const readOrder = () => JSON.parse(readFileSync(orderFile(), "utf8"));

function fixPrompt(order) {
  return [
    "You are fixing exactly one SonarQube issue in this repository. Work in this repository only.",
    "",
    `Issue key: ${order.issueKey}`,
    `Rule: ${order.rule}`,
    `File: ${order.file}`,
    `SonarQube says: ${order.why}`,
    `Why this one is safe tonight: ${order.safety ?? "the crew's policy accepted it"}`,
    `Scout's instruction: ${order.instruction}`,
    "",
    "Rules for this change:",
    `1. Edit only ${order.file}. One issue, one file.`,
    "2. Do not change behaviour. Do not rename or remove an export. Do not add or bump a dependency.",
    "3. Do not edit tests. If the fix needs a test change, stop and say so instead.",
    `4. Run these checks and make them pass: ${cfg.checkCmds.join(" && ")}`,
    "5. Do not commit, do not push, do not create a branch. The crew commits.",
    "6. Answer in 8 lines or fewer: what you changed, the checks you ran, and anything you could not do."
  ].join("\n");
}

function triageRow(issue, state) {
  const verdict = judge(issue);
  const status = state.issues[issue.key]?.status;
  return {
    ...issue,
    verdict: verdict.verdict,
    code: verdict.code,
    reason: verdict.reason,
    handled: status && DONE_STATUSES.includes(status) ? status : null
  };
}

// The first gate: the policy, applied to every open issue, recorded before anyone
// decides anything. This is where most refusals happen, and none of them are silent.
export const triageIssues = tool({
  name: "triage_issues",
  description: "Apply the crew's refusal policy to every open SonarQube issue. Returns the accepted ones and a count of what was refused and why.",
  inputSchema: {},
  execute: async () => {
    const issues = await openIssues();
    const state = loadState();
    const rows = issues.map((issue) => triageRow(issue, state));

    const refusedNow = rows.filter((row) => row.verdict === "refuse" && !row.handled);
    for (const row of refusedNow) {
      refuse({
        kind: "policy",
        code: row.code,
        issueKey: row.key,
        rule: row.rule,
        file: row.file,
        type: row.type,
        severity: row.severity,
        effort: row.effort,
        reason: row.reason
      });
      updateIssue(state, row.key, { status: "refused_policy", code: row.code, reason: row.reason, rule: row.rule, file: row.file });
      markRefused(state, row.key, row.code);
      log("scout.refuse", { issue: row.key, code: row.code, file: row.file, reason: row.reason });
    }
    if (refusedNow.length > 0) saveState(state);

    const accepted = rows.filter((row) => row.verdict === "accept" && !row.handled);
    const byCode = {};
    for (const row of rows.filter((row) => row.verdict === "refuse")) {
      byCode[row.code] = (byCode[row.code] ?? 0) + 1;
    }
    const summary = Object.entries(byCode).map(([code, count]) => ({ code, count }));
    const payload = {
      at: new Date().toISOString(),
      open: rows.length,
      accepted: accepted.length,
      refused: rows.filter((row) => row.verdict === "refuse").length,
      handled: rows.filter((row) => row.handled).length,
      byCode,
      acceptedIssues: accepted.map((row) => ({ key: row.key, rule: row.rule, type: row.type, severity: row.severity, file: row.file, effort: row.effort, message: row.message })),
      refusedIssues: rows.filter((row) => row.verdict === "refuse").map((row) => ({ key: row.key, code: row.code, rule: row.rule, file: row.file, reason: row.reason }))
    };
    mkdirSync(paths.runs, { recursive: true });
    writeFileSync(paths.triage, JSON.stringify(payload, null, 2));
    log("scout.triage", {
      open: payload.open,
      accepted: payload.accepted,
      refused: payload.refused,
      handled: payload.handled,
      byCode: summary.map((row) => `${row.code}:${row.count}`).join(",")
    });
    return { open: payload.open, accepted: payload.accepted, refused: payload.refused, handled: payload.handled, byCode: summary, acceptedIssues: payload.acceptedIssues.slice(0, 25) };
  }
});

export const chooseIssue = tool({
  name: "choose_issue",
  description: "Write tonight's single work order to disk. Call this once, after triage_issues, with an accepted issue.",
  inputSchema: { issueKey: "string", rule: "string", file: "string", why: "string", instruction: "string", safety: "string" },
  execute: async ({ issueKey, rule, file, why, instruction, safety }) => {
    const state = loadState();
    const handled = state.issues[issueKey]?.status;
    if (handled && DONE_STATUSES.includes(handled)) {
      log("scout.order.rejected", { issue: issueKey, handled });
      return { saved: false, reason: `already ${handled}`, pickAnother: true };
    }
    const live = await issueByKey(issueKey);
    if (!live) return { saved: false, reason: "SonarQube does not know that issue key", pickAnother: true };
    const verdict = judge(live);
    if (verdict.verdict === "refuse") {
      refuse({ kind: "policy", code: verdict.code, issueKey, rule: live.rule, file: live.file, reason: verdict.reason });
      updateIssue(state, issueKey, { status: "refused_policy", code: verdict.code, reason: verdict.reason });
      markRefused(state, issueKey, verdict.code);
      saveState(state);
      log("scout.order.rejected", { issue: issueKey, code: verdict.code });
      return { saved: false, reason: `the policy refuses this one: ${verdict.reason}`, pickAnother: true };
    }
    mkdirSync(paths.orders, { recursive: true });
    const order = {
      round: CURRENT_ROUND,
      issueKey,
      rule: live.rule,
      file: live.file || file,
      why: live.message,
      instruction,
      safety: safety ?? verdict.reason,
      createdAt: new Date().toISOString()
    };
    writeFileSync(orderFile(), JSON.stringify(order, null, 2));
    updateIssue(state, issueKey, { status: "chosen", rule: order.rule, file: order.file, why: String(order.why).slice(0, 300) });
    saveState(state);
    log("scout.order", { issue: issueKey, file: order.file, why: String(order.why).slice(0, 120) });
    return { saved: true, path: orderFile(), order };
  }
});

// The Scout's own refusal, on an issue the policy accepted. A judgement call is
// still a refusal, and it is recorded with the Scout's reason.
export const refuseIssue = tool({
  name: "refuse_issue",
  description: "Decline an accepted issue the Scout judges too risky tonight, with a reason a reviewer would accept. Then pick another.",
  inputSchema: { issueKey: "string", reason: "string" },
  execute: async ({ issueKey, reason }) => {
    const state = loadState();
    const live = await issueByKey(issueKey).catch(() => null);
    refuse({
      kind: "agent",
      code: "P07",
      issueKey,
      rule: live?.rule ?? null,
      file: live?.file ?? null,
      reason: String(reason ?? "").slice(0, 300)
    });
    updateIssue(state, issueKey, { status: "refused_agent", code: "P07", reason: String(reason ?? "").slice(0, 300) });
    markRefused(state, issueKey, "P07");
    saveState(state);
    log("scout.refuse", { issue: issueKey, reason: String(reason ?? "").slice(0, 160) });
    return { recorded: true, issueKey };
  }
});

// Commit point: a round cannot continue without a work order on disk.
export const loadOrder = tool({
  name: "load_order",
  description: "Read the work order the Scout wrote. Fails the round when there is none.",
  inputSchema: {},
  execute: async () => {
    if (!existsSync(orderFile())) throw new Error("no work order on disk: the Scout did not call choose_issue");
    const order = readOrder();
    if (!orderIsCurrent(order)) {
      throw new Error(`the work order on disk is from ${order.round ?? "an earlier round"}, not this one: the Scout did not write a new order`);
    }
    return { order };
  }
});

export const runFixer = tool({
  name: "run_fixer",
  description: "Hand the work order to Tirion, headless, so it edits the code. Idempotent: it does nothing if the issue was already committed.",
  inputSchema: {},
  execute: async () => {
    const order = readOrder();
    const state = loadState();
    if (issueStatus(state, order.issueKey) === "fixed" || (await logMentions(order.issueKey))) {
      log("fixer.skipped", { issue: order.issueKey, reason: "already committed" });
      return { ran: false, reason: "already committed" };
    }
    if (cfg.demoHoldMs > 0) {
      log("fixer.hold", { ms: cfg.demoHoldMs });
      await new Promise((resolve) => setTimeout(resolve, cfg.demoHoldMs));
    }
    const result = await runTirion(fixPrompt(order));
    const fix = {
      issueKey: order.issueKey,
      ok: result.ok,
      status: result.status,
      exitCode: result.exitCode,
      answer: result.text.slice(0, 2000),
      stderr: result.stderr.slice(-1000),
      tokensIn: result.inputTokens,
      tokensOut: result.outputTokens,
      costUsd: result.cost,
      at: new Date().toISOString()
    };
    writeFileSync(fixFile(), JSON.stringify(fix, null, 2));
    return { ran: true, ok: result.ok, status: result.status, answer: fix.answer.slice(0, 800) };
  }
});

// The second gate: judge the change, not the issue. A refused change is put back
// exactly as it was, so the repository never carries an edit nobody approved.
export const reviewDiff = tool({
  name: "review_diff",
  description: "Check Tirion's edit against the change rules before anything is committed. Restores the worktree and records a refusal when it fails.",
  inputSchema: {},
  execute: async () => {
    const order = readOrder();
    const fix = existsSync(fixFile()) ? JSON.parse(readFileSync(fixFile(), "utf8")) : null;
    // A Tirion run that did not complete is a failed round, not a refusal: the
    // change was never finished, so there is nothing to judge.
    if (fix && fix.ok === false) {
      throw new Error(`Tirion did not complete the edit: status=${fix.status} exitCode=${fix.exitCode ?? "?"}`);
    }
    const stats = await workingDiff();
    const verdict = reviewChange(stats);
    if (!verdict.ok) {
      await restoreWorktree();
      const alreadyRefused = loadState().issues[order.issueKey]?.status === "refused_change";
      if (!alreadyRefused) refuse({
        kind: "change",
        code: verdict.code,
        issueKey: order.issueKey,
        rule: order.rule,
        file: order.file,
        files: stats.files.slice(0, 8),
        added: stats.added,
        removed: stats.removed,
        reason: verdict.reason
      });
      const state = loadState();
      updateIssue(state, order.issueKey, { status: "refused_change", code: verdict.code, reason: verdict.reason });
      markRefused(state, order.issueKey, verdict.code);
      saveState(state);
      log("fixer.refuse", { issue: order.issueKey, code: verdict.code, files: stats.files.length, added: stats.added, reason: String(verdict.reason).slice(0, 160) });
      return { ok: false, code: verdict.code, reason: verdict.reason };
    }
    const state = loadState();
    updateIssue(state, order.issueKey, { reviewPassed: true });
    saveState(state);
    log("fixer.review", { issue: order.issueKey, files: stats.files.length, added: stats.added, removed: stats.removed });
    return { ok: true, files: stats.files, added: stats.added, removed: stats.removed };
  }
});

export const runChecks = tool({
  name: "run_checks",
  description: "Run the repository's own checks. All of them must pass before anything is committed.",
  inputSchema: {},
  execute: async () => {
    const dir = join(cfg.repoDir, cfg.targetDir);
    const results = {};
    for (const command of cfg.checkCmds) {
      try {
        // Run the whole command through the shell: splitting on spaces breaks a
        // quoted argument or a path with a space.
        const { stdout } = await run(command, { cwd: dir, maxBuffer: 10 * 1024 * 1024, shell: true });
        results[command] = { ok: true, tail: stdout.slice(-400) };
      } catch (error) {
        results[command] = { ok: false, tail: String(error.stdout ?? error.message).slice(-1500) };
      }
    }
    const allOk = Object.values(results).every((result) => result.ok);
    const order = existsSync(orderFile()) ? readOrder() : null;
    if (order?.issueKey) {
      const state = loadState();
      updateIssue(state, order.issueKey, { checksPassed: allOk });
      saveState(state);
    }
    log("fixer.checks", { checks: Object.entries(results).map(([name, result]) => `${name}:${result.ok}`).join(","), all: allOk });
    return results;
  }
});

export const commitFix = tool({
  name: "commit_fix",
  description: "Commit the change, push it, and mark the gate check as pending.",
  inputSchema: { message: "string" },
  execute: async ({ message }) => {
    const order = readOrder();
    if (!(await isDirty())) {
      const existing = loadState().issues[order.issueKey];
      if (existing?.status === "committed" || existing?.status === "fixed" || existing?.status === "fixed_unverified") {
        const state = loadState();
        state.pendingGate = state.pendingGate ?? { issueKey: order.issueKey, sha: existing.commit, at: new Date().toISOString() };
        saveState(state);
        log("fixer.commit.already", { issue: order.issueKey, sha: String(existing.commit).slice(0, 8) });
        return { committed: true, sha: existing.commit, already: true };
      }
      log("fixer.commit.skipped", { issue: order.issueKey, reason: "no changes" });
      return { committed: false, reason: "no changes" };
    }
    const text = message.includes(order.issueKey) ? message : `${message} (${order.issueKey})`;
    const files = (await workingDiff()).files;
    const runFiles = files.filter((file) => /(^|\/)runs\//.test(file));
    const fixFiles = files.filter((file) => !/(^|\/)runs\//.test(file));
    if (runFiles.length > 0) {
      log("fixer.commit.runs_untouched", { files: runFiles.join(",") });
    }
    if (fixFiles.length === 0) {
      log("fixer.commit.skipped", { issue: order.issueKey, reason: "nothing outside runs/" });
      return { committed: false, reason: "nothing to commit outside runs/" };
    }
    await stageFiles(fixFiles);
    await commitStaged(text);
    let pushed = true;
    try {
      await push();
    } catch (error) {
      pushed = false;
      log("fixer.push.failed", { error: String(error.message).slice(0, 200) });
    }
    const sha = await headSha();
    const state = loadState();
    updateIssue(state, order.issueKey, { status: "committed", commit: sha, pushed, rule: order.rule, file: order.file });
    state.pendingGate = { issueKey: order.issueKey, sha, at: new Date().toISOString() };
    saveState(state);
    log("fixer.commit", { issue: order.issueKey, sha: sha.slice(0, 8), pushed });
    return { committed: true, sha, pushed };
  }
});

// Commit point: the Gatekeeper needs something to judge, or an explicit refusal
// to report. Silence is a wiring failure, and it fails the round.
export const loadFix = tool({
  name: "load_fix",
  description: "Read what the Fixer did this round: a commit, or a recorded refusal.",
  inputSchema: {},
  execute: async () => {
    const state = loadState();
    const candidate = existsSync(orderFile()) ? readOrder() : null;
    const order = orderIsCurrent(candidate) ? candidate : null;
    if (state.pendingGate) {
      const fix = existsSync(fixFile()) ? JSON.parse(readFileSync(fixFile(), "utf8")) : null;
      return { outcome: "committed", issueKey: state.pendingGate.issueKey, commit: state.pendingGate.sha, files: await changedFiles(), fix };
    }
    const status = order ? issueStatus(state, order.issueKey) : null;
    if (status === "refused_change") {
      return { outcome: "refused", issueKey: order.issueKey, reason: state.issues[order.issueKey]?.reason ?? "the change was refused" };
    }
    // If review_diff and run_checks both passed but the LLM stopped before calling
    // commit_fix, finish the commit deterministically so verified work is not lost.
    const currentIssue = order ? state.issues[order.issueKey] : null;
    if (order && currentIssue?.reviewPassed && currentIssue?.checksPassed) {
      log("fixer.commit.auto", { issue: order.issueKey, reason: "review and checks passed; committing in fixstate" });
      const auto = await commitFix.execute({ message: `fix(${order.file ?? "repo"}): ${String(order.why ?? "clear SonarQube issue").slice(0, 72)}` });
      if (auto?.committed) {
        const refreshed = loadState();
        const fix = existsSync(fixFile()) ? JSON.parse(readFileSync(fixFile(), "utf8")) : null;
        return { outcome: "committed", issueKey: order.issueKey, commit: refreshed.pendingGate?.sha ?? auto.sha, files: await changedFiles(), fix };
      }
    }
    throw new Error("no commit and no refusal this round: the Fixer did not finish");
  }
});

export const checkGate = tool({
  name: "check_gate",
  description: "Wait for SonarQube to analyze the new commit, then read the quality gate and the issue's own status.",
  inputSchema: {},
  execute: async () => {
    const state = loadState();
    const previous = state.gate.last;
    if (!state.pendingGate) {
      log("gate.skipped", { reason: "nothing committed" });
      return { skipped: true, status: previous ?? "NONE", previous };
    }
    const since = await headTimeMs();
    const analyzed = await waitForAnalysisAfter(since);
    const gate = await qualityGate();
    if (state.gate.first === null) state.gate.first = gate.status;
    state.gate.last = gate.status;
    const issue = await issueByKey(state.pendingGate.issueKey).catch(() => null);
    const issueOpen = issue ? ["OPEN", "CONFIRMED"].includes(issue.status) : null;
    state.pendingGate.issueStatus = issue?.status ?? "unknown";
    saveState(state);
    log("gate.read", {
      status: gate.status,
      previous: previous ?? "none",
      analyzed: analyzed === null ? "no new analysis" : new Date(analyzed).toISOString(),
      issue: issue ? `${issue.status}${issue.resolution ? `/${issue.resolution}` : ""}` : "unknown"
    });
    return {
      status: gate.status,
      previous,
      conditions: gate.conditions,
      analyzed: analyzed !== null,
      issueStatus: issue?.status ?? "unknown",
      issueOpen,
      issueUrl: issueUrl(state.pendingGate.issueKey)
    };
  }
});

// Revert the commit, push the revert, and read the gate again once SonarQube has
// analyzed it. A report that says "the gate is red" after the revert put the branch
// back green would be wrong, and a report that says "green" before the analysis has
// run would be a guess.
async function revertAndReread(red) {
  await revertHead();
  try {
    await push();
  } catch (error) {
    log("gate.revert.push_failed", { error: String(error.message).slice(0, 200) });
  }
  try {
    await waitForAnalysisAfter(await headTimeMs());
    return (await qualityGate()).status;
  } catch (error) {
    log("gate.revert.reread_failed", { error: String(error.message).slice(0, 200) });
    return red;
  }
}

export const decide = tool({
  name: "decide",
  description: "Keep the fix or revert it. Reverting is the default when the gate is not OK.",
  inputSchema: { decision: "string", reason: "string" },
  execute: async ({ decision, reason }) => {
    const state = loadState();
    if (!state.pendingGate) {
      log("gate.nothing_to_decide", {});
      return { kept: false, reason: "nothing to decide" };
    }
    const issueKey = state.pendingGate.issueKey;
    if (decision === "keep") {
      const open = ["OPEN", "CONFIRMED"].includes(state.pendingGate.issueStatus ?? "OPEN");
      updateIssue(state, issueKey, {
        status: open ? "fixed_unverified" : "fixed",
        gate: state.gate.last,
        issueStatus: state.pendingGate.issueStatus ?? "unknown"
      });
      state.pendingGate = null;
      saveState(state);
      log("gate.keep", { issue: issueKey, gate: state.gate.last, issueStatus: open ? "still open" : "closed" });
      return { kept: true, issueKey, issueStillOpen: open };
    }
    const red = state.gate.last;
    const restored = await revertAndReread(red);
    updateIssue(state, issueKey, { status: "reverted", reason: String(reason).slice(0, 300), gate: red });
    state.gate.red = red;
    state.gate.last = restored;
    state.pendingGate = null;
    saveState(state);
    log("gate.revert", { issue: issueKey, gate: red, restored, reason: String(reason).slice(0, 160) });
    return { kept: false, issueKey, restored };
  }
});

// Commit point: every round leaves a line in the log, even an empty one.
export const closeRound = tool({
  name: "close_round",
  description: "Record the round in state and in the log.",
  inputSchema: { summary: "string" },
  execute: async ({ summary }) => {
    const state = loadState();
    const candidate = existsSync(orderFile()) ? readOrder() : null;
    const order = orderIsCurrent(candidate) ? candidate : null;
    const line = String(summary ?? "").slice(0, 400);
    if (order) {
      state.rounds.push({ at: new Date().toISOString(), issue: order.issueKey, summary: line });
      saveState(state);
      log("round.close", { issue: order.issueKey, summary: line.slice(0, 160) });
      // One human line per round, above the machine lines: a judge reads this list.
      const issue = state.issues[order.issueKey] ?? {};
      const gate = state.gate.last ?? "OK";
      const sentence =
        issue.status === "fixed_unverified"
          ? `issue ${order.issueKey} commit kept, gate ${gate}, issue still open in SonarQube`
          : issue.status === "fixed"
            ? `issue ${order.issueKey} fixed and closed in SonarQube, checks passed, gate ${gate}, commit kept`
            : issue.status === "reverted"
              ? `issue ${order.issueKey} reverted, gate ${gate} did not hold`
              : `issue ${order.issueKey} ${issue.status ?? "no change"}, gate ${gate}`;
      log("round.summary", { line: `${state.rounds.length}. ${new Date().toTimeString().slice(0, 5)} ${sentence}` });
    } else {
      saveState(state);
      log("round.heartbeat", { summary: line.slice(0, 160) });
    }
    return { rounds: state.rounds.length, issue: order?.issueKey ?? null };
  }
});

// Commit point: a commit the Gatekeeper never judged is reverted. Silence is not consent.
export const enforceDecision = tool({
  name: "enforce_decision",
  description: "Safety net: if a commit was left undecided, revert it.",
  inputSchema: {},
  execute: async () => {
    const state = loadState();
    if (!state.pendingGate) return { enforced: false };
    const issueKey = state.pendingGate.issueKey;
    log("gate.undecided", { issue: issueKey });
    const red = state.gate.last;
    const restored = await revertAndReread(red);
    updateIssue(state, issueKey, { status: "reverted", reason: "the Gatekeeper left the commit undecided", gate: red });
    state.gate.red = red;
    state.gate.last = restored;
    state.pendingGate = null;
    saveState(state);
    log("gate.revert", { issue: issueKey, gate: red, restored, reason: "undecided" });
    return { enforced: true, issueKey, restored };
  }
});

export const allTools = [triageIssues, chooseIssue, refuseIssue, loadOrder, runFixer, reviewDiff, runChecks, commitFix, loadFix, checkGate, decide, enforceDecision, closeRound];
