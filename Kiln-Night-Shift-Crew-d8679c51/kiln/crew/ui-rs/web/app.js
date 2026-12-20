const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "className") node.className = v;
    else if (k === "style" && typeof v === "string") node.setAttribute("style", v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "checked" || k === "selected" || k === "required") node[k] = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.appendChild(typeof child === "string" || typeof child === "number" ? document.createTextNode(String(child)) : child);
  }
  return node;
}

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
  if (tab === "hackathon") void loadHackathon().catch(() => {});
});

$("theme-btn").addEventListener("click", () => {
  const light = !document.body.classList.contains("theme-light");
  document.body.classList.toggle("theme-light", light);
  document.body.classList.toggle("theme-dark", !light);
  $("theme-btn").textContent = light ? "Dark Mode" : "Light Mode";
});

/* -------------------------------------------------------- profile & signup */
function buildProfileForm(prefix, prof, defaults) {
  const p = prof || {};
  const m = p.deliveryMethod || "smtp";

  const methodSel = h("select", { className: "select", name: "deliveryMethod", id: `${prefix}-method` },
    h("option", { value: "smtp", selected: m === "smtp" }, "SMTP Email (Gmail / Outlook / Custom)"),
    h("option", { value: "resend", selected: m === "resend" }, "Resend API (HTTPS Email)"),
    h("option", { value: "webhook", selected: m === "webhook" }, "Connected Account Webhook (Slack / Discord)"),
    h("option", { value: "local", selected: m === "local" }, "Local PC Folders Only")
  );

  const autoSel = h("select", { className: "select", name: "autoSend" },
    h("option", { value: "true", selected: p.autoSend !== false }, "Yes, send automatically in the morning"),
    h("option", { value: "false", selected: p.autoSend === false }, "Manual send from dashboard only")
  );

  const smtpHostField = h("div", { className: `field ${m === "smtp" ? "" : "hidden"}`, "data-m": `${prefix}-smtp` },
    h("label", {}, "SMTP Host & Port"),
    h("div", { style: "display:flex;gap:6px" },
      h("input", { className: "input mono", name: "smtpHost", value: p.smtpHost || "smtp.gmail.com", placeholder: "smtp.gmail.com" }),
      h("input", { className: "input mono", name: "smtpPort", value: p.smtpPort || "587", style: "width:90px" })
    )
  );
  const smtpAuthField = h("div", { className: `field ${m === "smtp" ? "" : "hidden"}`, "data-m": `${prefix}-smtp` },
    h("label", {}, "SMTP Username & App Password"),
    h("div", { style: "display:flex;gap:6px" },
      h("input", { className: "input mono", name: "smtpUser", value: p.smtpUser || "", placeholder: "you@gmail.com" }),
      h("input", { className: "input mono", name: "smtpPass", type: "password", value: p.smtpPass || "", placeholder: "app password" })
    )
  );
  const resendField = h("div", { className: `field full ${m === "resend" ? "" : "hidden"}`, "data-m": `${prefix}-resend` },
    h("label", {}, "Resend API Key"),
    h("input", { className: "input mono", name: "resendApiKey", type: "password", value: p.resendApiKey || "", placeholder: "re_..." })
  );
  const webhookField = h("div", { className: `field full ${m === "webhook" ? "" : "hidden"}`, "data-m": `${prefix}-webhook` },
    h("label", {}, "Webhook URL (Slack / Discord / Custom)"),
    h("input", { className: "input mono", name: "webhookUrl", value: p.webhookUrl || "", placeholder: "https://hooks.slack.com/services/..." })
  );

  const statusEl = h("div", { id: `${prefix}-status`, className: "muted", style: "margin-top:8px" });

  const form = h("form", { id: `${prefix}-form`, className: "form-grid" },
    h("div", { className: "field" }, h("label", {}, "Your Name"), h("input", { className: "input", name: "userName", value: p.userName || "", placeholder: "e.g. Kellen", required: true })),
    h("div", { className: "field" }, h("label", {}, "Connected Email / Account"), h("input", { className: "input", name: "email", type: "email", value: p.email || "", placeholder: "you@example.com" })),
    h("div", { className: "field" }, h("label", {}, "Morning Report Delivery Method"), methodSel),
    h("div", { className: "field" }, h("label", {}, "Auto-send Morning Report on Completion"), autoSel),
    h("div", { className: "field full" }, h("label", {}, "Where should Morning Logs / Reports be saved on your PC?"), h("input", { className: "input mono", name: "morningLogDir", value: p.morningLogDir || defaults.defaultMorningDir || "", required: true })),
    h("div", { className: "field full" }, h("label", {}, "Where should Night-Shift Run Logs be kept on your PC?"), h("input", { className: "input mono", name: "runLogsDir", value: p.runLogsDir || defaults.defaultRunLogsDir || "", required: true })),
    smtpHostField,
    smtpAuthField,
    resendField,
    webhookField,
    h("div", { className: "field full", style: "flex-direction:row;justify-content:flex-end;gap:8px;margin-top:6px" },
      prefix === "acct" ? h("button", {
        className: "btn",
        type: "button",
        onClick: () => {
          statusEl.textContent = "Sending test report...";
          void fetch("/api/report/send", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ test: true })
          }).then((r) => r.json()).then((out) => {
            statusEl.textContent = out.ok
              ? `Test delivered via ${out.method}${out.to ? ` to ${out.to}` : ""}!`
              : `Delivery failed: ${out.error || "unknown error"}`;
          }).catch(() => { statusEl.textContent = "Delivery request failed."; });
        }
      }, "Send Test Report") : null,
      h("button", { className: "btn primary", type: "submit" }, prefix === "onboard" ? "Save & Open Dashboard" : "Save & Sync Local Paths")
    )
  );

  methodSel.addEventListener("change", () => {
    const v = methodSel.value;
    for (const el of form.querySelectorAll(`[data-m^="${prefix}-"]`)) {
      el.classList.toggle("hidden", el.dataset.m !== `${prefix}-${v}`);
    }
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const body = Object.fromEntries(fd.entries());
    body.autoSend = body.autoSend === "true";
    void fetch("/api/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }).then((r) => r.json()).then(async (out) => {
      if (out.saved) {
        statusEl.textContent = `Saved! Synced ${out.synced?.length ?? 0} file(s) to local PC folders.`;
        $("onboard-modal").classList.add("hidden");
        await loadProfile();
        await loadOverview();
      } else {
        statusEl.textContent = out.error || "Failed to save profile.";
      }
    }).catch(() => { statusEl.textContent = "Failed to save profile."; });
  });

  return [form, statusEl];
}

async function loadProfile() {
  const res = await fetch("/api/profile");
  profileState = await res.json();
  const p = profileState.profile;
  $("user-chip").textContent = p ? `${p.userName || "User"} (${p.email || p.deliveryMethod || "local"})` : "Setup required";

  const acctCard = h("div", { className: "card" }, h("div", { className: "card-bd" }, ...buildProfileForm("acct", p, profileState)));
  $("account-form-host").replaceChildren(acctCard);

  if (!profileState.onboarded) {
    $("onboard-form-host").replaceChildren(...buildProfileForm("onboard", null, profileState));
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
  const commits = d.commits || [];

  const kpis = h("div", { className: "kpis" },
    h("div", { className: "kpi ok" }, h("div", { className: "lbl" }, "Fixed & Closed"), h("div", { className: "val" }, closed)),
    h("div", { className: "kpi warn" }, h("div", { className: "lbl" }, "Still Open"), h("div", { className: "val" }, d.fixed_unverified ?? 0)),
    h("div", { className: "kpi bad" }, h("div", { className: "lbl" }, "Reverted / Failed"), h("div", { className: "val" }, (d.reverted ?? 0) + (d.failed_rounds ?? 0))),
    h("div", { className: "kpi accent" }, h("div", { className: "lbl" }, "Refused"), h("div", { className: "val" }, d.refusals_total ?? overview?.refusalCount ?? 0)),
    h("div", { className: "kpi blue" }, h("div", { className: "lbl" }, "Quality Gate"), h("div", { className: "val" }, gate)),
    h("div", { className: "kpi blue" }, h("div", { className: "lbl" }, "Run Span"), h("div", { className: "val" }, `${d.span_hours ?? "0"}h`))
  );

  const commitsBody = commits.length === 0
    ? h("div", { className: "muted" }, "No fix commits landed in this session yet.")
    : h("table", { className: "table" },
        h("thead", {}, h("tr", {}, h("th", {}, "SHA"), h("th", {}, "Issue"), h("th", {}, "File"), h("th", {}, "Rule"), h("th", {}, "Status"))),
        h("tbody", {}, ...commits.map((c) => h("tr", {},
          h("td", { className: "mono" }, String(c.sha || "").slice(0, 7)),
          h("td", { className: "mono" }, c.key || ""),
          h("td", { className: "mono" }, c.file || ""),
          h("td", { className: "mono" }, c.rule || ""),
          h("td", {}, h("span", { className: `pill ${c.status === "fixed_unverified" ? "warn" : "ok"}` }, c.status === "fixed_unverified" ? "Still Open" : "Closed"))
        )))
      );

  const commitsCard = h("div", { className: "card" },
    h("div", { className: "card-hd" }, h("span", {}, "Commits & Fixes"), h("span", { className: `pill ${commits.length ? "ok" : "warn"}` }, `${commits.length} commit(s)`)),
    h("div", { className: "card-bd" }, commitsBody)
  );

  const flawsCard = h("div", { className: "card" },
    h("div", { className: "card-hd" }, h("span", {}, "Detected Flaws in Kiln Project"), h("span", { className: `pill ${flaws.length ? "bad" : "ok"}` }, `${flaws.length} flaw(s)`)),
    h("div", { className: "card-bd" },
      flaws.length === 0
        ? h("div", { style: "color:var(--ok)" }, "No flaws detected in the current log.")
        : flaws.slice(0, 8).map((f) => h("div", { className: `flaw ${f.severity || ""}` },
            h("strong", {}, f.event || ""),
            f.line ? h("span", { className: "mono muted" }, ` (line ${f.line})`) : null,
            h("div", { className: "mono muted", style: "margin-top:3px" }, f.detail || "")
          ))
    )
  );

  $("report-dashboard").replaceChildren(kpis, commitsCard, flawsCard);
}

function renderLogs() {
  const flaws = overview?.flaws || [];
  const badge = $("flaw-badge");
  badge.textContent = String(flaws.length);
  badge.classList.toggle("hidden", flaws.length === 0);

  if (flaws.length === 0) {
    $("flaws-box").replaceChildren(h("div", { className: "banner ok" }, "No flaws detected in runs/night-shift.log."));
  } else {
    $("flaws-box").replaceChildren(...flaws.slice(0, 6).map((f) =>
      h("div", { className: `flaw ${f.severity || ""}` },
        h("strong", {}, f.event || ""),
        f.line ? h("span", { className: "mono muted" }, ` L${f.line}`) : null,
        " — ",
        h("span", { className: "mono" }, f.detail || "")
      )
    ));
  }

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
  if (entries.length === 0) {
    $("log-stream").replaceChildren(h("div", { className: "muted", style: "padding:12px" }, "No matching log lines."));
    return;
  }
  $("log-stream").replaceChildren(...entries.map((e) =>
    h("div", { className: `lrow lvl-${e.level || "info"}` },
      h("span", { className: "muted" }, e.line),
      h("span", { className: "muted" }, (e.at || "").slice(11, 23)),
      h("span", { className: "ltag" }, e.tag || ""),
      h("strong", {}, e.event || ""),
      h("span", {}, e.args || "")
    )
  ));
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

  const autoCard = h("div", { className: "card" },
    h("div", { className: "card-hd" },
      h("span", {}, "Automated Repository & Runtime Checks"),
      h("span", { className: `pill ${missingReq === 0 ? "ok" : "warn"}` }, `${checks.filter((c) => c.ok).length} / ${checks.length} passing`)
    ),
    h("div", { className: "card-bd" }, ...checks.map((c) =>
      h("div", { style: "display:flex;justify-content:space-between;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--line)" },
        h("div", {}, h("strong", {}, c.label), h("div", { className: "muted" }, c.note)),
        h("span", { className: `pill ${c.ok ? "ok" : c.required ? "bad" : "warn"}` }, c.ok ? "PASS" : c.required ? "MISSING" : "OPTIONAL")
      )
    ))
  );

  const manualCard = h("div", { className: "card" },
    h("div", { className: "card-hd" }, h("span", {}, "Manual Submission Items (wemakedevs.org/hackathons/nightshift)"), h("span", { className: "pill blue" }, "Deadline: 23 Dec 2026")),
    h("div", { className: "card-bd" },
      h("div", {}, "1. Public GitHub Repository — Fork/repo created & committed inside Dec 17–23, 2026."),
      h("div", {}, "2. SonarQube Project Link — Quality Gate passing on default branch."),
      h("div", {}, "3. 6-Hour Run Log — Run unattended overnight and verify with node crew/scripts/verify-run.mjs."),
      h("div", {}, "4. Demo Video (<= 3 min) — Show Tirion + SonarQube, Omega agents, pull-the-plug resume, and a refusal."),
      h("div", {}, "5. Feedback Form + Social Posts — Post on X & LinkedIn (Keychron prize) and star Omega on GitHub.")
    )
  );

  $("hackathon-list").replaceChildren(autoCard, manualCard);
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

$("send-now-btn").addEventListener("click", () => { void sendReportNow().catch(() => {}); });
$("send-report-btn").addEventListener("click", () => { void sendReportNow().catch(() => {}); });
$("regen-btn").addEventListener("click", () => {
  void fetch("/api/report/generate", { method: "POST" }).then(() => loadOverview()).catch(() => {});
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
$("refresh-log-btn").addEventListener("click", () => { void loadOverview().catch(() => {}); });

void loadProfile().then(() => {
  void loadOverview().catch(() => {});
  void loadHackathon().catch(() => {});
}).catch(() => {});
setInterval(() => { void loadOverview().catch(() => {}); }, 5000);
