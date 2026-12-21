import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { cfg, paths } from "./config.mjs";
import { log } from "./log.mjs";
import { CODES } from "./policy.mjs";
import { projectUrl } from "./sonar.mjs";
import { loadState } from "./state.mjs";

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function hours(first, last) {
  if (!first || !last) return "unknown";
  return ((Date.parse(last) - Date.parse(first)) / 3600000).toFixed(1);
}

const money = (value) => {
  if (value === null || value === undefined) return "not reported";
  if (value === 0) return "$0";
  if (value < 0.01) return "under $0.01";
  return `$${value.toFixed(2)}`;
};
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

// The report is written from state, the log and the refusal file, so every number
// in it can be checked against a file. crew/scripts/verify-report.mjs does that check.
export function buildReport() {
  const state = loadState();
  const events = readJsonl(paths.jsonl);
  const refusals = readJsonl(paths.refusals);

  const entries = Object.entries(state.issues);
  const kept = entries.filter(([, issue]) => issue.status === "fixed");
  const keptUnverified = entries.filter(([, issue]) => issue.status === "fixed_unverified");
  const reverted = entries.filter(([, issue]) => issue.status === "reverted");
  const refusedChanges = entries.filter(([, issue]) => issue.status === "refused_change");

  const first = events[0]?.at ?? state.startedAt ?? null;
  const last = events[events.length - 1]?.at ?? null;
  const span = hours(first, last);
  // A resumed round logs round.start twice, so count distinct round ids, not lines.
  const startedRounds = new Set(events.filter((event) => event.event === "round.start").map((event) => event.round));
  const quiet = events.filter((event) => ["round.heartbeat", "round.quiet"].includes(event.event)).length;
  const rounds = Math.max(startedRounds.size, (state.rounds?.length ?? 0) + quiet);
  const failures = events.filter((event) => event.event === "round.failed");

  const tirion = events.filter((event) => event.event === "fixer.tirion.end");
  const tokensIn = tirion.reduce((sum, event) => sum + (typeof event.tokensIn === "number" ? event.tokensIn : 0), 0);
  const tokensOut = tirion.reduce((sum, event) => sum + (typeof event.tokensOut === "number" ? event.tokensOut : 0), 0);
  const reported = tirion.filter((event) => typeof event.costUsd === "number");
  const cost = reported.length > 0 ? reported.reduce((sum, event) => sum + event.costUsd, 0) : null;
  const tokensKnown = tirion.some((event) => typeof event.tokensIn === "number" || typeof event.tokensOut === "number");

  const byCode = new Map();
  for (const row of refusals) {
    const bucket = byCode.get(row.code) ?? { code: row.code, count: 0, examples: [] };
    bucket.count += 1;
    if (bucket.examples.length < 2) bucket.examples.push(row);
    byCode.set(row.code, bucket);
  }
  const groups = [...byCode.values()].sort((a, b) => b.count - a.count);

  const gateBefore = state.gate.first ?? "unknown";
  const gateAfter = state.gate.last ?? "unknown";
  const gateRed = state.gate.red ?? null;
  const gateBadge = gateAfter === "OK" ? "🟢 OK" : gateAfter === "ERROR" ? "🔴 ERROR" : `🟡 ${gateAfter}`;
  // The one-line opener a person reads first: it greets, it has some fun, and it
  // still states the real counts and the live gate badge rather than a slogan.
  const landed = kept.length + keptUnverified.length;
  const mood = reverted.length + failures.length > 0 ? "😅" : landed > 0 ? "🎉" : "😴";
  const headline =
    landed === 0 && reverted.length === 0
      ? `${mood} **Morning!** No fix landed tonight - ${plural(refusals.length, "issue", "issues")} refused with reasons, none hidden. Quality gate: ${gateBadge} on the default branch.`
      : `${mood} **Morning!** The crew kept ${plural(landed, "fix", "fixes")}, reverted ${reverted.length}, and refused ${plural(refusals.length, "issue", "issues")} with reasons - quality gate ${gateBadge} on the default branch.`;

  const lines = [];
  lines.push(`# Morning report: ${(last ?? new Date().toISOString()).slice(0, 10)}`);
  lines.push("");
  lines.push(`> ${headline}`);
  lines.push("");

  const needs = [];
  for (const [key, issue] of keptUnverified) {
    needs.push(`🟡 **Unverified fix** — \`${key}\` was fixed and the gate held, but the issue is still open in SonarQube. Check it: \`${issue.file ?? ""}\``.trim());
  }
  const security = groups.find((group) => group.code === "P01");
  if (security) {
    needs.push(
      security.count === 1
        ? "🔴 **Security finding (human required)** — 1 security finding was refused (`P01`) and is still open. It needs a person, not an agent."
        : `🔴 **Security findings (human required)** — ${security.count} security findings were refused (\`P01\`) and are still open. They need a person, not an agent.`
    );
  }
  for (const [key, issue] of reverted) {
    needs.push(`🔴 **Reverted by gate** — \`${key}\` in \`${issue.file ?? ""}\` was reverted (${String(issue.reason ?? "gate did not hold").slice(0, 90)}); needs human intervention.`);
  }
  for (const [key, issue] of refusedChanges) {
    needs.push(`🟠 **Change refused (${issue.code ?? "D01"})** — \`${key}\` in \`${issue.file ?? ""}\`: ${String(issue.reason ?? "diff gate refused").slice(0, 90)}; needs human review.`);
  }
  for (const code of ["P03", "P06"]) {
    const grp = groups.find((g) => g.code === code);
    if (grp) {
      needs.push(`🟡 **Human judgement (${code})** — ${grp.count} issue(s) refused (${CODES[code] ?? code}).`);
    }
  }
  if (failures.length > 0) {
    needs.push(`🔴 **Round failure** — ${failures.length} round(s) failed and need inspection.`);
  }
  if (kept.length + keptUnverified.length > 0) {
    const count = kept.length + keptUnverified.length;
    needs.push(count === 1 ? "🔵 **Review commit** — Read the commit below before anyone else sees the branch." : `🔵 **Review commits** — Read the ${count} commits below before anyone else sees the branch.`);
  }
  if (needs.length === 0) needs.push("🟢 **All clear** — Nothing needs attention. Read the refusals if you want to know what it declined.");

  lines.push(`## Needs you (${needs.length})`);
  lines.push("");
  needs.forEach((need, index) => lines.push(`${index + 1}. ${need}`));
  lines.push("");

  lines.push(`## What changed (${kept.length + keptUnverified.length})`);
  lines.push("");
  const changed = [...kept, ...keptUnverified];
  if (changed.length === 0) lines.push("_Nothing._");
  for (const [key, issue] of changed) {
    const badge = issue.status === "fixed_unverified" ? "🟡" : "🟢";
    const flag = issue.status === "fixed_unverified" ? " *(issue still open)*" : "";
    lines.push(`- ${badge} \`${String(issue.commit ?? "").slice(0, 7)}\` \`${issue.file ?? ""}\` — **${issue.rule ?? ""}** — ${String(issue.why ?? "").slice(0, 90)}${flag}`);
  }
  lines.push("");

  lines.push(`## What it refused (${refusals.length})`);
  lines.push("");
  if (groups.length === 0) lines.push("_Nothing._");
  for (const group of groups) {
    const example = group.examples[0];
    const badge = group.code === "P01" ? "🔴" : group.code.startsWith("D") ? "🟠" : "🟡";
    lines.push(`- ${badge} **${group.count} × \`${group.code}\`** ${CODES[group.code] ?? group.code}${example ? ` — e.g. \`${example.issueKey}\` in \`${example.file ?? "unknown file"}\`` : ""}`);
  }
  const policyGroup = groups.find((group) => group.examples[0]?.kind === "policy") ?? groups[0];
  const quoted = policyGroup?.examples[0];
  if (quoted?.reason) {
    lines.push("");
    lines.push(`> **Top policy reason:** ${String(quoted.reason).slice(0, 200)}`);
  }
  lines.push("");

  lines.push(`## What broke (${reverted.length + failures.length})`);
  lines.push("");
  if (reverted.length === 0 && failures.length === 0) lines.push("🟢 _Nothing broke._");
  for (const [key, issue] of reverted) {
    lines.push(`- 🔴 \`${key}\` **reverted**: ${String(issue.reason ?? "the gate did not hold").slice(0, 160)} (the gate was \`${issue.gate ?? "not read"}\`)`);
  }
  for (const failure of failures.slice(0, 4)) {
    lines.push(`- 🔴 **${failure.round ?? "a round"} failed**: ${String(failure.error ?? "").slice(0, 140)}`);
  }
  lines.push("");

  lines.push("## What it cost");
  lines.push("");
  const skippedTime = events.find((event) => event.event === "run.skipped_insufficient_time");
  lines.push(`- 🔵 **${plural(tirion.length, "Tirion turn", "Tirion turns")}**, ${tokensKnown ? `${tokensIn} tokens in / ${tokensOut} out` : "token counts not reported by Tirion"}, **${money(cost)}**`);
  lines.push(`- 🔵 **${plural(rounds, "round", "rounds")}** over **${span} hours**, ${quiet} of them quiet${skippedTime ? ` (stopped early before \`${skippedTime.nextRound}\`: ~${Math.round((skippedTime.estimatedRoundMs ?? 0) / 60000)}m est. > ${Math.round((skippedTime.remainingMs ?? 0) / 60000)}m left)` : ""}`);
  lines.push("");

  lines.push("## Where the evidence is");
  lines.push("");
  lines.push(`- log: \`runs/night-shift.log\`, ${span} hours, checked by \`node crew/scripts/verify-run.mjs\``);
  lines.push(`- refusals: \`runs/refusals.jsonl\`, ${refusals.length} rows, one per issue and one per refused change`);
  lines.push(`- gate: ${projectUrl()}`);
  lines.push(`- this report's numbers: \`node crew/scripts/verify-report.mjs\``);
  lines.push("");
  lines.push(`_Written by the crew from \`runs/state.json\`, \`runs/night-shift.jsonl\` and \`runs/refusals.jsonl\`. The only hand-written part is the opening line Tirion writes in step 8._`);
  lines.push("");

  // Detect project & run flaws so the UI and CLI can surface them immediately.
  const flaws = [];
  if (keptUnverified.length > 0) {
    flaws.push({
      severity: "warn",
      code: "UNVERIFIED_FIX",
      title: `${keptUnverified.length} kept fix(es) still open in SonarQube`,
      detail: keptUnverified.map(([k, i]) => `${k} (${i.file})`).join(", ")
    });
  }
  if (refusedChanges.length > 0) {
    flaws.push({
      severity: "orange",
      code: "CHANGE_GATE_REFUSAL",
      title: `${refusedChanges.length} edit(s) blocked by Fixer change gate`,
      detail: refusedChanges.map(([k, i]) => `${k} [${i.code}]: ${i.reason ?? ""}`).slice(0, 3).join("; ")
    });
  }
  if (reverted.length > 0 || failures.length > 0) {
    flaws.push({
      severity: "error",
      code: "ROUND_FAILURE",
      title: `${reverted.length} revert(s), ${failures.length} failed round(s)`,
      detail: failures.slice(0, 3).map((f) => `${f.round}: ${f.error ?? "failed"}`).join("; ")
    });
  }
  if (cost === null && tirion.length > 0) {
    flaws.push({
      severity: "info",
      code: "COST_UNREPORTED",
      title: "Token cost rates not configured",
      detail: "Set COST_IN_PER_MTOK and COST_OUT_PER_MTOK in crew/.env to track USD cost."
    });
  }
  if (Number(span) > 0 && Number(span) < 6) {
    flaws.push({
      severity: "warn",
      code: "SHORT_RUN",
      title: `Run span is ${span}h (below 6h hackathon requirement)`,
      detail: "verify-run.mjs requires at least 6.0 hours for final submission."
    });
  }

  const data = {
    at: new Date().toISOString(),
    span_hours: Number(span) || null,
    rounds,
    quiet_rounds: quiet,
    gate: { before: gateBefore, after: gateAfter, red: gateRed },
    fixed: kept.length + keptUnverified.length,
    fixed_unverified: keptUnverified.length,
    reverted: reverted.length,
    failed_rounds: failures.length,
    refused_changes: refusedChanges.length,
    refusals_total: refusals.length,
    refusals_by_code: Object.fromEntries(groups.map((group) => [group.code, group.count])),
    tirion_turns: tirion.length,
    tokens_in: tokensKnown ? tokensIn : null,
    tokens_out: tokensKnown ? tokensOut : null,
    cost_usd: cost,
    flaws,
    commits: changed.map(([key, issue]) => ({ key, sha: issue.commit, file: issue.file, rule: issue.rule, status: issue.status }))
  };
  return { markdown: lines.join("\n"), data };
}

export function writeMorningReport() {
  const { markdown, data } = buildReport();
  writeFileSync(paths.report, markdown);
  writeFileSync(paths.reportJson, JSON.stringify(data, null, 2));
  log("report.written", { path: paths.report, fixed: data.fixed, reverted: data.reverted, refusals: data.refusals_total });
  return paths.report;
}
