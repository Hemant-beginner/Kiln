import { cfg } from "./config.mjs";

// SonarCloud accepts Bearer. A self-hosted SonarQube server expects Basic auth with
// the token as the username and an empty password. The scheme is configuration, not a guess.
export function authHeader(scheme = cfg.sonarAuthScheme, token = cfg.sonarToken) {
  if (scheme === "basic") {
    return `Basic ${Buffer.from(`${token}:`).toString("base64")}`;
  }
  return `Bearer ${token}`;
}

async function api(pathname, params = {}) {
  const url = new URL(`${cfg.sonarHost}${pathname}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { headers: { authorization: authHeader() } });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`sonar ${pathname} answered ${response.status}: ${body.slice(0, 300)}`);
  }
  return response.json();
}

// SonarQube dates look like 2026-12-17T05:00:00+0000, which Date.parse does not always accept.
function parseSonarDate(value) {
  if (!value) return null;
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function shape(issue) {
  return {
    key: issue.key,
    rule: issue.rule,
    type: issue.type,
    severity: issue.severity,
    message: issue.message,
    component: issue.component,
    file: issue.component ? String(issue.component).split(":").slice(1).join(":") : "",
    effort: issue.effort ?? null,
    tags: issue.tags ?? [],
    status: issue.status ?? "OPEN",
    line: issue.line ?? null
  };
}

export async function openIssues() {
  const data = await api("/api/issues/search", {
    componentKeys: cfg.sonarProject,
    statuses: "OPEN,CONFIRMED",
    types: "BUG,VULNERABILITY,CODE_SMELL",
    ps: 100,
    s: "SEVERITY",
    asc: false
  });
  return (data.issues ?? []).map(shape);
}

export async function issueByKey(key) {
  const data = await api("/api/issues/search", { issues: key });
  const issue = (data.issues ?? [])[0];
  return issue ? shape(issue) : null;
}

export async function qualityGate() {
  const data = await api("/api/quality-gates/project_status", { projectKey: cfg.sonarProject });
  const status = data.projectStatus ?? {};
  return {
    status: status.status ?? "NONE",
    conditions: (status.conditions ?? []).map((condition) => ({
      metric: condition.metricKey,
      status: condition.status,
      actual: condition.actualValue,
      threshold: condition.errorThreshold
    }))
  };
}

export async function latestAnalysisMs() {
  const data = await api("/api/project_analyses/search", { project: cfg.sonarProject, ps: 1 });
  return parseSonarDate((data.analyses ?? [])[0]?.date ?? null);
}

export async function newCodePeriod() {
  try {
    const data = await api("/api/new_code_periods/show", { project: cfg.sonarProject });
    return data.newCodePeriod ?? null;
  } catch {
    return null;
  }
}

// Wait until SonarQube has analyzed something newer than sinceMs, so the gate we read is about the new commit.
export async function waitForAnalysisAfter(sinceMs, { timeoutMs = cfg.analysisTimeoutMs, pollMs = 15000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const latest = await latestAnalysisMs();
    if (latest !== null && (sinceMs === null || latest > sinceMs)) return latest;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return null;
}

export function issueUrl(key) {
  return `${cfg.sonarHost}/project/issues?id=${encodeURIComponent(cfg.sonarProject)}&issues=${encodeURIComponent(key)}&open=${encodeURIComponent(key)}`;
}

export function projectUrl() {
  return `${cfg.sonarHost}/dashboard?id=${encodeURIComponent(cfg.sonarProject)}`;
}
