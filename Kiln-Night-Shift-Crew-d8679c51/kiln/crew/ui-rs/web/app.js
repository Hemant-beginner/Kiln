const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

let overview = null;
let profileState = null;
let logFilter = "all";
let mdVisible = false;

/* --------------------------------------------------------------- navigation */
$("nav").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-tab]");
  if (!btn) return;
  const tab = btn.dataset.tab;
  for (const b of $("nav").querySelectorAll(".nav-btn")) b.classList.toggle("on", b === btn);
  for (const s of document.querySelectorAll(".tab-view")) s.classList.toggle("hidden", s.id !== `tab-${tab}`);
  if (tab === "hackathon") loadHackathon();
});

$("theme-btn").addEventListener("click", () => {
  const light = !document.body.classList.contains("theme-light");
  document.body.classList.toggle("theme-light", light);
  document.body.classList.toggle("theme-dark", !light);
  $("theme-btn").textContent = light ? "Dark Mode" : "Light Mode";
});

/* -------------------------------------------------------- profile & signup */
function profileFormHtml(prefix, prof, defaults) {
  const p = prof || {};
  const m = p.deliveryMethod || "smtp";
  return `
    <form id="${prefix}-form" class="form-grid">
      <div class="field">
        <label>Your Name</label>
        <input class="input" name="userName" value="${esc(p.userName || "")}" placeholder="e.g. Kellen" required>
      </div>
      <div class="field">
        <label>Connected Email / Account</label>
        <input class="input" name="email" type="email" value="${esc(p.email || "")}" placeholder="you@example.com">
      </div>
      <div class="field">
        <label>Morning Report Delivery Method</label>
        <select class="select" name="deliveryMethod" id="${prefix}-method">
          <option value="smtp" ${m === "smtp" ? "selected" : ""}>SMTP Email (Gmail / Outlook / Custom)</option>
          <option value="resend" ${m === "resend" ? "selected" : ""}>Resend API (HTTPS Email)</option>
          <option value="webhook" ${m === "webhook" ? "selected" : ""}>Connected Account Webhook (Slack / Discord)</option>
          <option value="local" ${m === "local" ? "selected" : ""}>Local PC Folders Only</option>
        </select>
      </div>
      <div class="field">
        <label>Auto-send Morning Report on Completion</label>
        <select class="select" name="autoSend">
          <option value="true" ${p.autoSend !== false ? "selected" : ""}>Yes, send automatically in the morning</option>
          <option value="false" ${p.autoSend === false ? "selected" : ""}>Manual send from dashboard only</option>
        </select>
      </div>

      <div class="field full">
        <label>Where should Morning Logs / Reports be saved on your PC?</label>
        <input class="input mono" name="morningLogDir" value="${esc(p.morningLogDir || defaults.defaultMorningDir || "")}" required>
      </div>
      <div class="field full">
        <label>Where should Night-Shift Run Logs be kept on your PC?</label>
        <input class="input mono" name="runLogsDir" value="${esc(p.runLogsDir || defaults.defaultRunLogsDir || "")}" required>
      </div>

      <div class="field ${m === "smtp" ? "" : "hidden"}" data-m="${prefix}-smtp">
        <label>SMTP Host &amp; Port</label>
        <div style="display:flex;gap:6px">
          <input class="input mono" name="smtpHost" value="${esc(p.smtpHost || "smtp.gmail.com")}" placeholder="smtp.gmail.com">
          <input class="input mono" name="smtpPort" value="${esc(p.smtpPort || "587")}" style="width:90px">
        </div>
      </div>
      <div class="field ${m === "smtp" ? "" : "hidden"}" data-m="${prefix}-smtp">
        <label>SMTP Username &amp; App Password</label>
        <div style="display:flex;gap:6px">
          <input class="input mono" name="smtpUser" value="${esc(p.smtpUser || "")}" placeholder="you@gmail.com">
          <input class="input mono" name="smtpPass" type="password" value="${esc(p.smtpPass || "")}" placeholder="app password">
        </div>
      </div>

      <div class="field full ${m === "resend" ? "" : "hidden"}" data-m="${prefix}-resend">
        <label>Resend API Key</label>
        <input class="input mono" name="resendApiKey" type="password" value="${esc(p.resendApiKey || "")}" placeholder="re_...">
      </div>
      <div class="field full ${m === "webhook" ? "" : "hidden"}" data-m="${prefix}-webhook">
        <label>Webhook URL (Slack / Discord / Custom)</label>
        <input class="input mono" name="webhookUrl" value="${esc(p.webhookUrl || "")}" placeholder="https://hooks.slack.com/services/...">
      </div>

      <div class="field full" style="flex-direction:row;justify-content:flex-end;gap:8px;margin-top:6px">
        ${prefix === "acct" ? `<button class="btn" type="button" id="test-delivery-btn">Send Test Report</button>` : ""}
        <button class="btn primary" type="submit">${prefix === "onboard" ? "Save &amp; Open Dashboard" : "Save &amp; Sync Local Paths"}</button>
      </div>
    </form>
    <div id="${prefix}-status" class="muted" style="margin-top:8px"></div>
  `;
}

function wireProfileForm(prefix) {
  const form = $(`${prefix}-form`);
  const sel = $(`${prefix}-method`);
  const toggleMethodFields = () => {
    const v = sel.value;
    for (const el of form.querySelectorAll(`[data-m^="${prefix}-"]`)) {
      el.classList.toggle("hidden", el.dataset.m !== `${prefix}-${v}`);
    }
  };
  sel.addEventListener("change", toggleMethodFields);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = Object.fromEntries(fd.entries());
    body.autoSend = body.autoSend === "true";
    const res = await fetch("/api/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const out = await res.json();
    if (out.saved) {
      $(`${prefix}-status`).textContent = `Saved! Synced ${out.synced?.length ?? 0} file(s) to local PC folders.`;
      $("onboard-modal").classList.add("hidden");
      await loadProfile();
      await loadOverview();
    } else {
      $(`${prefix}-status`).textContent = out.error || "Failed to save profile.";
    }
  });

  if (prefix === "acct") {
    $("test-delivery-btn")?.addEventListener("click", async () => {
      $(`${prefix}-status`).textContent = "Sending test report...";
      const res = await fetch("/api/report/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ test: true })
      });
      const out = await res.json();
      $(`${prefix}-status`).textContent = out.ok
        ? `Test delivered via ${out.method}${out.to ? ` to ${out.to}` : ""}!`
        : `Delivery failed: ${out.error || "unknown error"}`;
    });
  }
}

async function loadProfile() {
  const res = await fetch("/api/profile");
  profileState = await res.json();
  const p = profileState.profile;
  $("user-chip").textContent = p ? `${p.userName || "User"} (${p.email || p.deliveryMethod || "local"})` : "Setup required";

  $("account-form-host").innerHTML = `<div class="card"><div class="card-bd">${profileFormHtml("acct", p, profileState)}</div></div>`;
  wireProfileForm("acct");

  if (!profileState.onboarded) {
    $("onboard-form-host").innerHTML = profileFormHtml("onboard", null, profileState);
    wireProfileForm("onboard");
    $("onboard-modal").classList.remove("hidden");
  }
}

/* ------------------------------------------------------- overview & report */
function renderReport() {
  const d = overview?.reportData || {};
  const gate = d.gate?.after || "unknown";
  const closed = Math.max(0, (d.fixed ?? 0) - (d.fixed_unverified ?? 0));
  $("report-md-pre").textContent = overview?.reportMd || "No morning report generated yet.";

  const flaws = overview?.flaws || [];
  $("report-dashboard").innerHTML = `
    <div class="kpis">
      <div class="kpi ok"><div class="lbl">Fixed &amp; Closed</div><div class="val">${closed}</div></div>
      <div class="kpi warn"><div class="lbl">Still Open</div><div class="val">${d.fixed_unverified ?? 0}</div></div>
      <div class="kpi bad"><div class="lbl">Reverted / Failed</div><div class="val">${(d.reverted ?? 0) + (d.failed_rounds ?? 0)}</div></div>
      <div class="kpi accent"><div class="lbl">Refused</div><div class="val">${d.refusals_total ?? overview?.refusalCount ?? 0}</div></div>
      <div class="kpi blue"><div class="lbl">Quality Gate</div><div class="val">${esc(gate)}</div></div>
      <div class="kpi blue"><div class="lbl">Run Span</div><div class="val">${d.span_hours ?? "0"}h</div></div>
    </div>

    <div class="card">
      <div class="card-hd">
        <span>Commits &amp; Fixes</span>
        <span class="pill ${(d.commits || []).length ? "ok" : "warn"}">${(d.commits || []).length} commit(s)</span>
      </div>
      <div class="card-bd">
        ${(d.commits || []).length === 0 ? `<div class="muted">No fix commits landed in this session yet.</div>` : `
          <table class="table">
            <thead><tr><th>SHA</th><th>Issue</th><th>File</th><th>Rule</th><th>Status</th></tr></thead>
            <tbody>
              ${d.commits.map((c) => `
                <tr>
                  <td class="mono">${esc(String(c.sha || "").slice(0, 7))}</td>
                  <td class="mono">${esc(c.key)}</td>
                  <td class="mono">${esc(c.file)}</td>
                  <td class="mono">${esc(c.rule)}</td>
                  <td><span class="pill ${c.status === "fixed_unverified" ? "warn" : "ok"}">${c.status === "fixed_unverified" ? "Still Open" : "Closed"}</span></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        `}
      </div>
    </div>

    <div class="card">
      <div class="card-hd">
        <span>Detected Flaws in Kiln Project</span>
        <span class="pill ${flaws.length ? "bad" : "ok"}">${flaws.length} flaw(s)</span>
      </div>
      <div class="card-bd">
        ${flaws.length === 0 ? `<div style="color:var(--ok)">No flaws detected in the current log.</div>` :
          flaws.slice(0, 8).map((f) => `
            <div class="flaw ${esc(f.severity)}">
              <strong>${esc(f.event)}</strong> ${f.line ? `<span class="mono muted">(line ${f.line})</span>` : ""}
              <div class="mono muted" style="margin-top:3px">${esc(f.detail)}</div>
            </div>
          `).join("")}
      </div>
    </div>
  `;
}

function renderLogs() {
  const flaws = overview?.flaws || [];
  const badge = $("flaw-badge");
  badge.textContent = String(flaws.length);
  badge.classList.toggle("hidden", flaws.length === 0);

  $("flaws-box").innerHTML = flaws.length === 0
    ? `<div class="banner ok">No flaws detected in <code>runs/night-shift.log</code>.</div>`
    : flaws.slice(0, 6).map((f) => `
        <div class="flaw ${esc(f.severity)}">
          <strong>${esc(f.event)}</strong> ${f.line ? `<span class="mono muted">L${f.line}</span>` : ""} — <span class="mono">${esc(f.detail)}</span>
        </div>
      `).join("");

  const q = ($("log-search").value || "").trim().toLowerCase();
  const hideCkpt = $("hide-ckpt").checked;
  const entries = (overview?.entries || []).filter((e) => {
    if (hideCkpt && e.event === "round.checkpoint" && e.level === "trace") return false;
    if (logFilter === "flaws" && !["error", "orange", "warn"].includes(e.level)) return false;
    if (logFilter === "ok" && e.level !== "ok") return false;
    if (logFilter === "agent" && e.level !== "agent") return false;
    if (q && !`${e.event} ${e.args}`.toLowerCase().includes(q)) return false;
    return true;
  });
  $("log-count").textContent = `${entries.length} / ${overview?.totalLines ?? 0} lines`;
  $("log-stream").innerHTML = entries.map((e) => `
    <div class="lrow lvl-${esc(e.level)}">
      <span class="muted">${e.line}</span>
      <span class="muted">${esc((e.at || "").slice(11, 23))}</span>
      <span class="ltag">${esc(e.tag)}</span>
      <strong>${esc(e.event)}</strong>
      <span>${esc(e.args)}</span>
    </div>
  `).join("") || `<div class="muted" style="padding:12px">No matching log lines.</div>`;
}

async function loadOverview() {
  const res = await fetch("/api/overview");
  overview = await res.json();
  renderReport();
  renderLogs();
}

/* --------------------------------------------------------- hackathon audit */
async function loadHackathon() {
  const res = await fetch("/api/hackathon");
  const data = await res.json();
  const checks = data.checks || [];
  const missingReq = checks.filter((c) => c.required && !c.ok).length;
  const hb = $("hack-badge");
  hb.textContent = String(missingReq);
  hb.classList.toggle("hidden", missingReq === 0);

  $("hackathon-list").innerHTML = `
    <div class="card">
      <div class="card-hd">
        <span>Automated Repository &amp; Runtime Checks</span>
        <span class="pill ${missingReq === 0 ? "ok" : "warn"}">${checks.filter((c) => c.ok).length} / ${checks.length} passing</span>
      </div>
      <div class="card-bd">
        ${checks.map((c) => `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--line)">
            <div>
              <strong>${esc(c.label)}</strong>
              <div class="muted">${esc(c.note)}</div>
            </div>
            <span class="pill ${c.ok ? "ok" : c.required ? "bad" : "warn"}">${c.ok ? "PASS" : c.required ? "MISSING" : "OPTIONAL"}</span>
          </div>
        `).join("")}
      </div>
    </div>
    <div class="card">
      <div class="card-hd"><span>Manual Submission Items (wemakedevs.org/hackathons/nightshift)</span><span class="pill blue">Deadline: 23 Dec 2026</span></div>
      <div class="card-bd">
        <div>1. <strong>Public GitHub Repository</strong> — Fork/repo created &amp; committed inside Dec 17–23, 2026.</div>
        <div>2. <strong>SonarQube Project Link</strong> — Quality Gate passing on default branch.</div>
        <div>3. <strong>6-Hour Run Log</strong> — Run unattended overnight and verify with <code>node crew/scripts/verify-run.mjs</code>.</div>
        <div>4. <strong>Demo Video (&le; 3 min)</strong> — Show Tirion + SonarQube, Omega agents, pull-the-plug resume, and a refusal.</div>
        <div>5. <strong>Feedback Form + Social Posts</strong> — Post on X &amp; LinkedIn (eligible for Keychron prize) and star Omega on GitHub.</div>
      </div>
    </div>
  `;
}

/* ----------------------------------------------------------------- actions */
async function sendReportNow() {
  const b = $("delivery-banner");
  b.className = "banner";
  b.textContent = "Sending morning report to connected account...";
  b.classList.remove("hidden");
  const res = await fetch("/api/report/send", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const out = await res.json();
  b.className = `banner ${out.ok ? "ok" : "bad"}`;
  b.textContent = out.ok
    ? `Morning report delivered via ${out.method}${out.to ? ` to ${out.to}` : ""}! Local synced: ${(out.synced || []).length} file(s).`
    : `Delivery failed: ${out.error || "check Account & Paths settings"}`;
}

$("send-now-btn").addEventListener("click", sendReportNow);
$("send-report-btn").addEventListener("click", sendReportNow);
$("regen-btn").addEventListener("click", async () => {
  await fetch("/api/report/generate", { method: "POST" });
  await loadOverview();
});
$("toggle-md-btn").addEventListener("click", () => {
  mdVisible = !mdVisible;
  $("report-dashboard").classList.toggle("hidden", mdVisible);
  $("report-md-box").classList.toggle("hidden", !mdVisible);
  $("toggle-md-btn").textContent = mdVisible ? "View Dashboard" : "View Markdown";
});
$("log-filters").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-f]");
  if (!btn) return;
  logFilter = btn.dataset.f;
  for (const c of $("log-filters").querySelectorAll(".chip")) c.classList.toggle("on", c === btn);
  renderLogs();
});
$("hide-ckpt").addEventListener("change", renderLogs);
$("log-search").addEventListener("input", renderLogs);
$("refresh-log-btn").addEventListener("click", loadOverview);

loadProfile().then(() => {
  loadOverview();
  loadHackathon();
});
setInterval(loadOverview, 5000);
