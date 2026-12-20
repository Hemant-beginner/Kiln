// A stand-in for SonarQube Cloud, for the self-test only. It answers the four
// endpoints the crew reads, from a JSON file, so a round can be proved without a
// real project, a token or a network.
//
// Env:
//   PORT              port to listen on (default 8799)
//   REPO_DIR          the repository the crew is working in
//   ISSUES_FILE       JSON file holding the issue list
//   RED_ON_SUBJECT    comma-separated prefixes: while the newest commit subject
//                     starts with one of them, the gate answers ERROR instead of OK
//                     (used for the red-gate case and for the gate drill)
//   CLOSES_ON_FIX     the issue key that closes once a "fix(" commit is the head
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";

const port = Number(process.env.PORT ?? 8799);
const repo = process.env.REPO_DIR ?? process.cwd();
const issuesFile = process.env.ISSUES_FILE;
const redOnSubject = (process.env.RED_ON_SUBJECT ?? "").split(",").map((part) => part.trim()).filter(Boolean);
const closesOnFix = process.env.CLOSES_ON_FIX ?? "";

const gitExe = ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe", "/usr/bin/git", "/usr/local/bin/git"].find((p) => existsSync(p));
const headSubject = () => {
  if (!gitExe) return "";
  try {
    return execFileSync(gitExe, ["log", "-1", "--format=%s"], { cwd: repo, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};

// SonarQube writes dates as 2026-12-17T05:00:00+0000.
const sonarDate = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "+0000");

const issues = () => {
  const base = JSON.parse(readFileSync(issuesFile, "utf8"));
  const fixedNow = headSubject().startsWith("fix(");
  return base.map((issue) => {
    if (fixedNow && issue.key === closesOnFix) return { ...issue, status: "CLOSED", resolution: "FIXED" };
    return issue;
  });
};

const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const params = url.searchParams;

  if (url.pathname === "/api/issues/search") {
    const all = issues();
    const only = params.get("issues");
    const rows = only ? all.filter((issue) => issue.key === only) : all;
    return json(res, 200, { total: rows.length, issues: rows, paging: { pageIndex: 1, pageSize: 100, total: rows.length } });
  }

  if (url.pathname === "/api/qualitygates/project_status" || url.pathname === "/api/quality-gates/project_status") {
    const red = redOnSubject.some((prefix) => headSubject().startsWith(prefix));
    const status = red ? "ERROR" : "OK";
    return json(res, 200, {
      projectStatus: {
        status,
        conditions: [
          { metricKey: "new_duplicated_lines_density", status: red ? "ERROR" : "OK", actualValue: red ? "7.4" : "0.0", errorThreshold: "3" },
          { metricKey: "new_security_hotspots", status: "OK", actualValue: "0", errorThreshold: "0" },
          { metricKey: "new_coverage", status: "OK", actualValue: "88.1", errorThreshold: "80" }
        ]
      }
    });
  }

  if (url.pathname === "/api/project_analyses/search") {
    // Always newer than the commit the crew just made, so the gate read is about it.
    return json(res, 200, { analyses: [{ key: "an-1", date: sonarDate(Date.now() + 5000), projectKey: params.get("project") }] });
  }

  if (url.pathname === "/api/new_code_periods/show") {
    return json(res, 200, { newCodePeriod: { type: "NUMBER_OF_DAYS", value: "30", projectKey: params.get("project") } });
  }

  return json(res, 404, { errors: [{ msg: `no stub for ${url.pathname}` }] });
}).listen(port, () => console.log(`fake sonar up on ${port}`));
