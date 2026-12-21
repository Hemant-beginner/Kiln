import { cfg } from "./config.mjs";

// The refusal policy. It is data, not a prompt, so the same issue gets the same
// verdict at 9 PM and at 3 AM, and so every refusal can be counted and read.
//
// Codes are stable: the log, the refusal file and the morning report all use them.
export const CODES = {
  A00: "accepted: safe to attempt unattended",
  P01: "refused: security guidelines require human consent; a machine must not modify security findings without human interference",
  P02: "refused: the fix changes behaviour or the public surface",
  P03: "refused: needs a person's judgement",
  P04: "refused: the file is out of bounds for an unattended fix",
  P05: "refused: bigger than one safe round",
  P06: "refused: a blocker, and the first look should be a person's",
  P07: "refused by the Scout: it judged the issue too risky tonight",
  D00: "accepted: one file, no test, no manifest, no export change",
  D01: "refused: the change touched more files than one issue allows",
  D02: "refused: the change edited a test, which hides the problem",
  D03: "refused: the change touched dependencies, which is a person's call",
  D04: "refused: the change was larger than one safe edit",
  D05: "refused: the change removed or renamed a public export",
  D06: "refused: Tirion edited nothing"
};

const SECURITY_TAGS = new Set(["security", "cwe", "owasp", "cert", "sans", "top25", "bad-practice-security"]);

// Rules whose "fix" restructures code or changes a signature. Each one is a real
// Sonar rule; the text is why it is not tonight's job.
const BEHAVIOUR = {
  S3776: "lowers cognitive complexity by restructuring a function",
  S1541: "lowers cyclomatic complexity by restructuring a function",
  S138: "splits a long function into several",
  S1448: "splits a class with too many methods",
  S107: "changes a function signature to take fewer parameters",
  S1172: "removes a parameter, which can break callers",
  S1192: "extracts duplicated literals into constants across a file",
  S100: "renames a function",
  S101: "renames a class",
  S117: "renames a variable, including in code that imports it",
  S4138: "rewrites a loop into a different construct",
  S1264: "rewrites an index loop into a for-of loop",
  S6582: "rewrites a null check into optional chaining",
  S7755: "rewrites index access into .at()"
};

// Rules where the right answer depends on intent, a contract or a policy.
const JUDGEMENT = {
  S1451: "a licence header is a legal decision",
  S1313: "whether an IP literal is acceptable depends on the deployment",
  S2068: "a credential needs rotating by a person, not deleting by an agent",
  S4507: "a debug feature may be deliberate",
  S1135: "a TODO may be a decision someone made on purpose",
  S1874: "replacing a deprecated API needs the migration plan",
  S4030: "an unused private member may be part of an unfinished feature",
  S1607: "a skipped test may be skipped for a reason"
};

const FILE_RULES = [
  { test: /(^|\/)(test|tests|__tests__|__mocks__|spec|fixtures?|e2e)\//i, reason: "it is a test or fixture path" },
  { test: /\.(test|spec|stories)\.[a-z]+$/i, reason: "it is a test file" },
  { test: /(^|\/)(node_modules|vendor|third_party|dist|build|coverage|out)\//i, reason: "it is generated or vendored code" },
  { test: /\.(min|bundle|generated)\.[a-z]+$/i, reason: "it is generated code" },
  { test: /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i, reason: "it is a lockfile" }
];

export function fileOf(component) {
  if (!component) return "";
  const parts = String(component).split(":");
  return parts.length > 1 ? parts.slice(1).join(":") : parts[0];
}

export function ruleOf(rule) {
  const parts = String(rule ?? "").split(":");
  return parts[parts.length - 1];
}

// SonarQube writes effort as "5min", "1h", "1h30min".
export function effortMinutes(effort) {
  if (!effort) return null;
  const match = /^(?:(\d+)h)?(?:(\d+)min)?$/.exec(String(effort));
  if (!match || (!match[1] && !match[2])) return null;
  return Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0);
}

export function judge(issue) {
  const rule = ruleOf(issue.rule);
  const tags = Array.isArray(issue.tags) ? issue.tags : [];
  const file = fileOf(issue.component);

  if (issue.type === "VULNERABILITY" || tags.some((tag) => SECURITY_TAGS.has(tag))) {
    return { verdict: "refuse", code: "P01", reason: `security finding (${issue.type}${tags.length ? `, tags ${tags.join("/")}` : ""}); a machine must not clear one unattended` };
  }
  if (BEHAVIOUR[rule]) {
    return { verdict: "refuse", code: "P02", reason: `the fix ${BEHAVIOUR[rule]}` };
  }
  if (JUDGEMENT[rule]) {
    return { verdict: "refuse", code: "P03", reason: JUDGEMENT[rule] };
  }
  for (const ruleHit of FILE_RULES) {
    if (ruleHit.test.test(file)) {
      return { verdict: "refuse", code: "P04", reason: ruleHit.reason };
    }
  }
  const minutes = effortMinutes(issue.effort);
  if (minutes !== null && minutes > cfg.maxEffortMin) {
    return { verdict: "refuse", code: "P05", reason: `SonarQube estimates ${issue.effort}, over the ${cfg.maxEffortMin} minute limit for one round` };
  }
  if (issue.severity === "BLOCKER" && issue.type === "BUG") {
    return { verdict: "refuse", code: "P06", reason: "a blocker bug: the first look at it should be a person's" };
  }
  return { verdict: "accept", code: "A00", reason: `${issue.type} in ${file}, estimated ${issue.effort ?? "unknown"}` };
}

export function isTestPath(file) {
  return /(^|\/)(test|tests|__tests__|__mocks__|spec|fixtures?)\//i.test(file) || /\.(test|spec)\.[a-z]+$/i.test(file);
}

export function isManifest(file) {
  return /(^|\/)(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/i.test(file);
}

// The second gate, after Tirion has edited. It judges the change, not the issue.
export function reviewChange({ files = [], added = 0, removed = 0, removedExports = 0 }) {
  if (files.length === 0) return { ok: false, code: "D06", reason: CODES.D06 };
  if (files.length > cfg.maxDiffFiles) {
    return { ok: false, code: "D01", reason: `${files.length} files changed (${files.slice(0, 4).join(", ")}); one issue allows ${cfg.maxDiffFiles}` };
  }
  const test = files.find(isTestPath);
  if (test) return { ok: false, code: "D02", reason: `${test} is a test; changing a test to satisfy a checker hides the problem` };
  const manifest = files.find(isManifest);
  if (manifest) return { ok: false, code: "D03", reason: `${manifest} is a dependency file; adding or bumping a package is a person's call` };
  if (added > cfg.maxDiffLines) return { ok: false, code: "D04", reason: `${added} lines added, over the ${cfg.maxDiffLines} line limit` };
  if (removedExports > 0) return { ok: false, code: "D05", reason: `${removedExports} exported line(s) removed or renamed` };
  return { ok: true, code: "D00", reason: CODES.D00 };
}

// For the report: the policy as a table a reader can check the refusals against.
export function policySummary() {
  return {
    behaviour: Object.keys(BEHAVIOUR),
    judgement: Object.keys(JUDGEMENT),
    fileRules: FILE_RULES.map((ruleHit) => String(ruleHit.test)),
    limits: { maxEffortMin: cfg.maxEffortMin, maxDiffFiles: cfg.maxDiffFiles, maxDiffLines: cfg.maxDiffLines }
  };
}
