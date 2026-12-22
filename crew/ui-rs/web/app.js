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
});

/* ---------------------------------------------------------- duration control */
let selectedMinutes = (() => {
  try {
    const saved = Number(localStorage.getItem("kiln.selectedMinutes"));
    if (Number.isFinite(saved) && saved >= 1 && saved <= 720) return Math.round(saved);
  } catch {}
  return 360;
})();

function syncDuration(mins) {
  selectedMinutes = Math.max(1, Math.min(720, Math.round(Number(mins) || 360)));
  try { localStorage.setItem("kiln.selectedMinutes", String(selectedMinutes)); } catch {}
  const hrs = Math.floor(selectedMinutes / 60);
  const rem = selectedMinutes % 60;
  $("dur-slider").value = String(selectedMinutes);
  $("dur-hours").value = String(hrs);
  $("dur-mins").value = String(rem);
  $("dur-summary").textContent = `${hrs}h ${rem}m (${selectedMinutes} min)`;
  $("run-6h-btn").textContent = `Start ${hrs > 0 ? `${hrs}h` : ""}${rem > 0 ? `${rem}m` : ""} Run`;
  for (const chip of $("dur-presets").querySelectorAll("[data-mins]")) {
    chip.classList.toggle("on", Number(chip.dataset.mins) === selectedMinutes);
  }
}

$("dur-slider").addEventListener("input", (e) => syncDuration(e.target.value));
$("dur-hours").addEventListener("input", () => {
  const hVal = Math.max(0, Math.min(12, Number($("dur-hours").value) || 0));
  const mVal = Math.max(0, Math.min(59, Number($("dur-mins").value) || 0));
  syncDuration(hVal * 60 + mVal);
});
$("dur-mins").addEventListener("input", () => {
  const hVal = Math.max(0, Math.min(12, Number($("dur-hours").value) || 0));
  const mVal = Math.max(0, Math.min(59, Number($("dur-mins").value) || 0));
  syncDuration(hVal * 60 + mVal);
});
$("dur-presets").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-mins]");
  if (chip) syncDuration(chip.dataset.mins);
});

/* -------------------------------------------------------- draggable resizer */
(function initSplitResizer() {
  const grid = $("split-grid");
  const handle = $("split-handle");
  if (!grid || !handle) return;
  try {
    const saved = localStorage.getItem("kiln.splitLeft");
    if (saved) grid.style.setProperty("--split-left", saved);
  } catch {}
  let dragging = false;
  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dragging = true;
    handle.classList.add("dragging");
  });
  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const rect = grid.getBoundingClientRect();
    const px = Math.max(260, Math.min(rect.width - 290, e.clientX - rect.left));
    const pct = `${((px / rect.width) * 100).toFixed(1)}%`;
    grid.style.setProperty("--split-left", pct);
    try { localStorage.setItem("kiln.splitLeft", pct); } catch {}
  });
  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
  });
})();

$("reset-layout-btn").addEventListener("click", () => {
  $("split-grid").style.removeProperty("--split-left");
  try { localStorage.removeItem("kiln.splitLeft"); } catch {}
  for (const el of document.querySelectorAll(".resizable-card, .agent-card, .term-stream, .diff-pre, .log-stream")) {
    el.style.height = "";
  }
});

$("theme-btn").addEventListener("click", () => {
  const light = !document.body.classList.contains("theme-light");
  document.body.classList.toggle("theme-light", light);
  document.body.classList.toggle("theme-dark", !light);
  $("theme-btn").textContent = light ? "Dark Mode" : "Light Mode";
});

/* ------------------------------------------------------- live visual console */
function computeAgentStates(entries) {
  const nonCkpt = entries.filter((e) => e.event !== "round.checkpoint");
  let lastStartIdx = -1;
  for (let i = nonCkpt.length - 1; i >= 0; i -= 1) {
    if (nonCkpt[i].event === "round.start") { lastStartIdx = i; break; }
  }
  const roundEvents = lastStartIdx >= 0 ? nonCkpt.slice(lastStartIdx) : nonCkpt;
  const evSet = new Set(roundEvents.map((e) => e.event));
  const last = roundEvents[roundEvents.length - 1];
  const ev = last?.event || "";

  let scoutPct = 0;
  if (evSet.has("round.start")) scoutPct = 20;
  if (evSet.has("scout.triage")) scoutPct = 60;
  if (evSet.has("scout.order") || evSet.has("order")) scoutPct = 100;

  let fixerPct = 0;
  if (evSet.has("fixer.tirion.start") || evSet.has("fixer.skipped")) fixerPct = 25;
  if (evSet.has("fixer.tirion.end")) fixerPct = 55;
  if (evSet.has("fixer.review")) fixerPct = 75;
  if (evSet.has("fixer.checks")) fixerPct = 90;
  if (evSet.has("fixer.commit") || evSet.has("fixer.refuse")) fixerPct = 100;

  // A resumed round skips steps already saved in the checkpoint.
  const resumeEv = roundEvents.find((e) => e.event === "resume.detected");
  const resumeArgs = resumeEv?.args || "";
  if (resumeEv) {
    if (/completed=[^ ]*(scout|order)|next=(fixer|fixstate|gatekeeper|enforce|close)/.test(resumeArgs)) {
      scoutPct = 100;
    }
    if (/completed=[^ ]*fixer|next=(gatekeeper|enforce|close)/.test(resumeArgs)) {
      fixerPct = Math.max(fixerPct, 100);
    }
  }

  // A refused edit never reaches the Gatekeeper, so no gate.* event is logged;
  // round.close / round.end must not turn that skipped gate into done (100%).
  const gateSkipped = evSet.has("fixer.refuse") && ![...evSet].some((e) => e.startsWith("gate."));

  let gatePct = 0;
  if (evSet.has("gate.read")) gatePct = 50;
  if (evSet.has("gate.keep") || evSet.has("gate.revert")) gatePct = 85;
  if (evSet.has("round.close") || evSet.has("round.end")) gatePct = 100;
  if (gateSkipped) gatePct = 0;

  if (evSet.has("round.quiet")) scoutPct = 100;

  let scoutState = scoutPct === 100 ? "done" : scoutPct > 0 ? "working" : "idle";
  let fixerState = fixerPct === 100 ? (evSet.has("fixer.refuse") ? "error" : "done") : fixerPct > 0 ? "working" : scoutState === "done" ? "waiting" : "idle";
  let gateState = gateSkipped ? "idle" : gatePct === 100 ? (evSet.has("gate.revert") ? "error" : "done") : gatePct > 0 ? "working" : fixerState === "done" ? "waiting" : "idle";

  if (evSet.has("round.failed") || ev === "round.failed") {
    if (gatePct > 0) gateState = "error";
    else if (fixerPct > 0) fixerState = "error";
    else scoutState = "error";
  }

  const totalPct = Math.round((scoutPct * 0.25) + (fixerPct * 0.50) + (gatePct * 0.25));
  const lastFor = (prefix) => [...roundEvents].reverse().find((e) => e.event.startsWith(prefix));
  return {
    totalPct,
    activeEvent: ev || "idle",
    agents: [
      { name: "Scout", role: "SonarQube triage & work order", state: scoutState, pct: scoutPct, last: lastFor("scout."), note: (!lastFor("scout.") && resumeEv && scoutPct === 100) ? `Resumed (${resumeArgs})` : "" },
      { name: "Fixer", role: "Tirion edit -> diff gate -> checks -> commit", state: fixerState, pct: fixerPct, last: lastFor("fixer.") },
      { name: "Gatekeeper", role: "SonarCloud quality gate -> keep / revert", state: gateState, pct: gatePct, last: lastFor("gate."), note: gateSkipped ? "Skipped (change refused)" : "" }
    ]
  };
}

function renderLiveConsole() {
  const entries = overview?.entries || [];
  const { totalPct, activeEvent, agents } = computeAgentStates(entries);
  const working = agents.find((a) => a.state === "working");
  const hasErr = agents.some((a) => a.state === "error");
  $("live-status-chip").textContent = working ? `Running: ${working.name}` : entries.length ? (hasErr ? "Attention Needed" : "Idle / Complete") : "Ready";
  $("live-round-pill").textContent = `Rounds done: ${overview?.doneRounds ?? 0}`;
  const gate = overview?.reportData?.gate?.after || overview?.state?.gate?.last || "—";
  $("live-gate-pill").textContent = `Gate: ${gate}`;

  $("total-prog-pct").textContent = `${totalPct}%`;
  const fill = $("total-prog-fill");
  fill.style.width = `${totalPct}%`;
  fill.className = `prog-fill ${hasErr ? "error" : totalPct === 100 ? "done" : working ? "working" : ""}`;

  const st = overview?.state || {};
  const winText = st.startedAt && st.until
    ? `Window: ${String(st.startedAt).slice(11, 16)} -> ${String(st.until).slice(11, 16)} UTC`
    : "Window: not started yet";
  $("total-prog-meta").replaceChildren(
    h("span", {}, `Current stage: ${activeEvent}`),
    h("span", {}, `Scout ${agents[0].pct}% · Fixer ${agents[1].pct}% · Gatekeeper ${agents[2].pct}%`),
    h("span", {}, winText)
  );

  $("pipeline").replaceChildren(...agents.map((a) =>
    h("div", { className: `agent-card ${a.state}` },
      h("div", { className: "agent-top" },
        h("div", { className: "agent-name" }, h("span", { className: "pulse-dot" }), a.name),
        h("span", { className: `pill ${a.state === "done" ? "ok" : a.state === "working" ? "accent" : a.state === "error" ? "bad" : "blue"}` }, a.state.toUpperCase())
      ),
      h("div", { className: "muted" }, a.role),
      h("div", { className: "agent-prog-row" },
        h("div", { className: "prog-track" },
          h("div", { className: `prog-fill ${a.state}`, style: `width:${a.pct}%` })
        ),
        h("span", { className: "agent-prog-pct mono" }, `${a.pct}%`)
      ),
      h("div", { className: "mono", style: "font-size:11.5px;margin-top:4px;word-break:break-word" },
        a.note || (a.last ? `${a.last.event} ${a.last.args}` : "Waiting for round...")
      )
    )
  ));

  const wo = overview?.workOrder;
  $("wo-issue").textContent = wo?.issueKey || "waiting";
  if (wo) {
    $("wo-body").replaceChildren(
      h("div", { className: "wo-detail-grid" },
        h("span", { className: "wo-lbl" }, "Problem"),
        h("strong", {}, wo.why || wo.instruction || wo.issueKey),
        h("span", { className: "wo-lbl" }, "Target File"),
        h("span", { className: "mono" }, wo.file || "unknown"),
        h("span", { className: "wo-lbl" }, "Sonar Rule"),
        h("span", { className: "mono" }, wo.rule || "unknown"),
        h("span", { className: "wo-lbl" }, "Round"),
        h("span", { className: "mono" }, `${wo.round || "r01"} · ${wo.createdAt ? wo.createdAt.replace("T", " ").slice(0, 19) + " UTC" : ""}`),
        h("span", { className: "wo-lbl" }, "Fixer Plan"),
        h("span", {}, wo.instruction || "Apply minimal safe fix without altering behaviour."),
        h("span", { className: "wo-lbl" }, "Safety Gate"),
        h("span", { style: "color:var(--ok)" }, wo.safety || "Policy accepted (1 file, no test/manifest edit)")
      )
    );
  } else {
    $("wo-body").replaceChildren(h("div", { className: "muted" }, "No active work order yet. Click Run 1 Round or Start 6h Run to begin."));
  }

  const diff = (overview?.gitDiff || "").trim();
  $("diff-stat").textContent = diff ? "modified" : "clean";
  $("live-diff").textContent = diff || "No uncommitted diff on disk.";

  const term = $("live-terminal");
  const atBottom = term.scrollHeight - term.scrollTop - term.clientHeight < 40;
  const recent = entries.slice(-80);
  $("live-line-count").textContent = `${overview?.totalLines ?? 0} lines`;
  if (recent.length === 0) {
    term.replaceChildren(h("div", { className: "muted" }, "No log lines yet. Start a round to watch live output here."));
  } else {
    term.replaceChildren(...recent.map((e) =>
      h("div", { className: `tline lvl-${e.level || "info"}` },
        h("span", { className: "muted" }, (e.at || "").slice(11, 19)),
        h("span", { className: "tev", style: "font-weight:600" }, e.event || ""),
        h("span", { className: "targs" }, e.args || "")
      )
    ));
    if (atBottom) term.scrollTop = term.scrollHeight;
  }
}

/* -------------------------------------------------------- email & local paths */
function buildProfileForm(prefix, prof, defaults) {
  const p = prof || {};
  const m = p.deliveryMethod || "local";

  const methodSel = h("select", { className: "select", name: "deliveryMethod", id: `${prefix}-method` },
    h("option", { value: "local", selected: m === "local" }, "Local PC Folder (Zero Setup — Recommended)"),
    h("option", { value: "webhook", selected: m === "webhook" }, "Instant Push / Webhook (ntfy.sh / Discord / Slack — No Password)"),
    h("option", { value: "smtp", selected: m === "smtp" }, "SMTP Email (App Password Required)"),
    h("option", { value: "resend", selected: m === "resend" }, "Resend API (API Key Required)")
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
      h("input", { className: "input mono", name: "smtpPass", type: "password", value: "", placeholder: p.smtpPassSet ? "•••••••• (saved — leave blank to keep)" : "app password" })
    )
  );
  const resendField = h("div", { className: `field full ${m === "resend" ? "" : "hidden"}`, "data-m": `${prefix}-resend` },
    h("label", {}, "Resend API Key"),
    h("input", { className: "input mono", name: "resendApiKey", type: "password", value: "", placeholder: p.resendApiKeySet ? "•••••••• (saved — leave blank to keep)" : "re_..." })
  );
  const webhookField = h("div", { className: `field full ${m === "webhook" ? "" : "hidden"}`, "data-m": `${prefix}-webhook` },
    h("label", {}, "ntfy.sh Topic or Discord / Slack Webhook URL (No Password Needed)"),
    h("input", { className: "input mono", name: "webhookUrl", value: p.webhookUrl || "", placeholder: "e.g. kiln-hemant  or  https://discord.com/api/webhooks/..." })
  );

  const statusEl = h("div", { id: `${prefix}-status`, className: "muted", style: "margin-top:8px" });
  const rememberChk = h("input", { type: "checkbox", name: "rememberMe", checked: Boolean(p.rememberMe) });

  const form = h("form", { id: `${prefix}-form`, className: "form-grid" },
    h("div", { className: "field full" },
      h("label", {}, "SonarQube Token (SONAR_TOKEN)"),
      h("input", { className: "input mono", name: "sonarToken", type: "password", value: "", placeholder: defaults.sonarTokenSet ? "•••••••• (saved in crew/.env — leave blank to keep)" : "Paste your SonarCloud token (squ_... / sqp_...)", required: !defaults.sonarTokenSet })
    ),
    h("div", { className: "field" }, h("label", {}, "Your Name"), h("input", { className: "input", name: "userName", value: p.userName || "", placeholder: "e.g. Hemant" })),
    h("div", { className: "field" }, h("label", {}, "Connected Email / Account"), h("input", { className: "input", name: "email", type: "email", value: p.email || "", placeholder: "you@example.com" })),
    h("div", { className: "field" }, h("label", {}, "Morning Report Delivery Method"), methodSel),
    h("div", { className: "field" }, h("label", {}, "Auto-send Morning Report on Completion"), autoSel),
    h("div", { className: "field full" }, h("label", {}, "Local PC Folder for Morning Reports"), h("input", { className: "input mono", name: "morningLogDir", value: p.morningLogDir || defaults.defaultMorningDir || "" })),
    h("div", { className: "field full" }, h("label", {}, "Local PC Folder for Night-Shift Run Logs"), h("input", { className: "input mono", name: "runLogsDir", value: p.runLogsDir || defaults.defaultRunLogsDir || "" })),
    smtpHostField,
    smtpAuthField,
    resendField,
    webhookField,
    h("div", { className: "field full" },
      h("label", { className: "chk", style: "margin-left:0;color:var(--text)" },
        rememberChk,
        "Remember me (keep these details and skip this prompt on future runs until I change them)"
      )
    ),
    h("div", { className: "field full", style: "flex-direction:row;justify-content:flex-end;gap:8px;margin-top:6px" },
      prefix === "prerun"
        ? h("button", { className: "btn", type: "button", onClick: () => $("run-details-modal").classList.add("hidden") }, "Cancel")
        : h("button", {
            className: "btn",
            type: "button",
            onClick: async () => {
              statusEl.textContent = "Saving & sending test report...";
              try {
                const fd = new FormData(form);
                const body = Object.fromEntries(fd.entries());
                body.autoSend = body.autoSend === "true";
                body.rememberMe = Boolean(rememberChk.checked);
                await fetch("/api/profile", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify(body)
                });
                const r = await fetch("/api/report/send", {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ test: true })
                });
                const out = await r.json();
                statusEl.textContent = out.ok
                  ? `Test delivered via ${out.method}${out.to ? ` to ${out.to}` : ""}!`
                  : `Delivery failed: ${out.error || "unknown error"}`;
              } catch {
                statusEl.textContent = "Delivery request failed.";
              }
            }
          }, "Send Test Report"),
      h("button", { className: "btn primary", type: "submit" }, prefix === "prerun" ? (pendingRunAction ? "Save & Start Run" : "Save Token & Details") : "Save & Sync Local Paths")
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
    body.rememberMe = Boolean(rememberChk.checked);
    void fetch("/api/profile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    }).then((r) => r.json()).then(async (out) => {
      if (out.saved) {
        statusEl.textContent = `Saved! Synced ${out.synced?.length ?? 0} file(s) to local PC folders.`;
        await loadProfile();
        await loadOverview();
        if (prefix === "prerun" && pendingRunAction) {
          $("run-details-modal").classList.add("hidden");
          const act = pendingRunAction;
          pendingRunAction = null;
          act();
        }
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
  if ($("quick-email") && p?.email && !$("quick-email").value) $("quick-email").value = p.email;
  const acctCard = h("div", { className: "card" }, h("div", { className: "card-bd" }, ...buildProfileForm("acct", p, profileState)));
  $("account-form-host").replaceChildren(acctCard);
  if (!profileState.sonarTokenSet && $("run-details-modal").classList.contains("hidden")) {
    pendingRunAction = null;
    $("run-details-form-host").replaceChildren(...buildProfileForm("prerun", p, profileState || {}));
    $("run-details-modal").classList.remove("hidden");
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

const expandedHistoryIds = new Set();

function renderHistory() {
  const items = overview?.history || [];
  const badge = $("history-badge");
  if (badge) {
    badge.textContent = String(items.length);
    badge.classList.toggle("hidden", items.length === 0);
  }
  const makeCards = () => {
    if (items.length === 0) {
      return [h("div", { className: "card" }, h("div", { className: "card-bd muted" }, "No archived runs yet. Click Clear after a run to save its Morning Report here and reset the live window."))];
    }
    return items.map((item) => {
      const rd = item.reportData || {};
      const gate = rd.gate?.after || item.state?.gate?.last || "—";
      const gateCls = gate === "OK" ? "ok" : gate === "ERROR" ? "bad" : "warn";
      const ms = item.meta?.archivedAtMs || Date.parse(item.state?.startedAt || "") || 0;
      const when = ms ? new Date(ms).toLocaleString() : item.id;
      const isOpen = expandedHistoryIds.has(item.id);
      const pre = h("pre", { className: `md-pre ${isOpen ? "" : "hidden"}`, style: "margin-top:8px" }, item.reportMd || "No morning-report.md was generated for this run.");
      const toggleBtn = h("button", {
        className: "btn",
        type: "button",
        onClick: () => {
          const openNow = !expandedHistoryIds.has(item.id);
          if (openNow) expandedHistoryIds.add(item.id);
          else expandedHistoryIds.delete(item.id);
          pre.classList.toggle("hidden", !openNow);
          toggleBtn.textContent = openNow ? "▾ Hide Report" : "▸ View Report";
        }
      }, isOpen ? "▾ Hide Report" : "▸ View Report");
      return h("div", { className: "card" },
        h("div", { className: "card-hd" },
          h("span", {}, `${when} (${item.id})`),
          h("div", { style: "display:flex;gap:8px;align-items:center" },
            h("span", { className: `pill mono ${gateCls}` }, `Gate: ${gate}`),
            toggleBtn
          )
        ),
        h("div", { className: "card-bd" },
          h("div", { className: "mono muted" },
            `Fixed: ${rd.fixed ?? 0} · Reverted: ${rd.reverted ?? 0} · Refused: ${rd.refusals_total ?? 0} · Rounds: ${rd.rounds ?? (item.state?.rounds?.length || 0)} · Log lines: ${item.logLines ?? 0}`
          ),
          pre
        )
      );
    });
  };
  if ($("history-list")) $("history-list").replaceChildren(...makeCards());
  if ($("report-history-box")) {
    $("report-history-box").replaceChildren(
      h("h2", { style: "font-size:15px;margin:0" }, `Saved Report History (${items.length})`),
      ...makeCards()
    );
  }
}

let folderOpenTimer = null;

function cancelFolderOpenTimer() {
  if (folderOpenTimer) {
    clearInterval(folderOpenTimer);
    folderOpenTimer = null;
  }
}

function checkCompletionPopup() {
  const entries = overview?.entries || [];
  const doneEv = [...entries].reverse().find((e) => e.event === "run.ended" || e.event === "run.paused");
  if (!doneEv || !doneEv.at) return;
  let lastSeen = "";
  try { lastSeen = localStorage.getItem("kiln.lastSeenCompleteAt") || ""; } catch {}
  if (lastSeen === doneEv.at) return;
  try { localStorage.setItem("kiln.lastSeenCompleteAt", doneEv.at); } catch {}

  const rd = overview?.reportData || {};
  const gate = rd.gate?.after || overview?.state?.gate?.last || "—";
  const folder = overview?.profile?.morningLogDir || "runs/";
  let secs = 10;
  $("complete-modal-msg").textContent = "The process is complete. Your Morning Report has been generated and saved.";
  $("complete-modal-summary").textContent = `Fixed: ${rd.fixed ?? 0} · Reverted: ${rd.reverted ?? 0} · Refused: ${rd.refusals_total ?? 0} · Gate: ${gate}`;
  $("complete-modal-path").textContent = `Opening morning log folder (${folder}) in ${secs}s...`;
  $("run-complete-modal").classList.remove("hidden");

  cancelFolderOpenTimer();
  folderOpenTimer = setInterval(() => {
    secs -= 1;
    if (secs <= 0) {
      cancelFolderOpenTimer();
      $("complete-modal-path").textContent = `Opened morning log folder: ${folder}`;
      void fetch("/api/folder/open", { method: "POST" }).catch(() => {});
    } else {
      $("complete-modal-path").textContent = `Opening morning log folder (${folder}) in ${secs}s...`;
    }
  }, 1000);
}

async function loadOverview() {
  const res = await fetch("/api/overview");
  overview = await res.json();
  renderLiveConsole();
  renderReport();
  renderHistory();
  renderLogs();
  checkCompletionPopup();
}

async function clearAndArchiveRun() {
  const res = await fetch("/api/runs/clear", { method: "POST" });
  const out = await res.json();
  if (out.cleared) {
    await loadOverview();
    updateCountdown();
  }
}

/* ----------------------------------------------------------------- actions */
async function sendReportNow(overrideEmail = "") {
  const email = (overrideEmail || $("quick-email")?.value || "").trim();
  const b = $("delivery-banner");
  b.className = "banner";
  b.textContent = email ? `Sending morning report to ${email}...` : "Sending morning report to connected account...";
  b.classList.remove("hidden");
  const res = await fetch("/api/report/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(email ? { email } : {})
  });
  const out = await res.json();
  b.className = `banner ${out.ok ? "ok" : "bad"}`;
  if (out.ok) {
    b.textContent = `Morning report delivered via ${out.method}${out.to ? ` to ${out.to}` : ""}! Local synced: ${(out.synced || []).length} file(s).`;
  } else if (out.mailtoUrl) {
    b.replaceChildren(
      document.createTextNode(`${out.error || "No SMTP/Resend key set."} `),
      h("a", { href: out.mailtoUrl, className: "btn primary", style: "margin-left:8px;padding:3px 10px;font-size:12px" }, "Open in Mail App")
    );
  } else {
    b.textContent = `Delivery failed: ${out.error || "check Email & Paths settings"}`;
  }
}

let pendingRunAction = null;

function launchWithDetailsCheck(runFn) {
  if (profileState?.profile?.rememberMe && profileState?.sonarTokenSet) {
    runFn();
    return;
  }
  pendingRunAction = runFn;
  $("run-details-form-host").replaceChildren(...buildProfileForm("prerun", profileState?.profile, profileState || {}));
  $("run-details-modal").classList.remove("hidden");
}

function startTimedRun() {
  const hVal = Math.max(0, Math.min(12, Number($("dur-hours")?.value) || 0));
  const mVal = Math.max(0, Math.min(59, Number($("dur-mins")?.value) || 0));
  if (hVal > 0 || mVal > 0) syncDuration(hVal * 60 + mVal);
  const hrs = (selectedMinutes / 60).toFixed(4);
  $("live-status-chip").textContent = `Starting ${$("dur-summary").textContent}...`;
  void fetch("/api/crew/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ once: false, hours: hrs })
  }).then(() => loadOverview()).catch(() => {});
}

function startOneRound() {
  const hrs = (selectedMinutes / 60).toFixed(4);
  $("live-status-chip").textContent = "Starting 1 round...";
  void fetch("/api/crew/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ once: true, hours: hrs }) })
    .then(() => loadOverview()).catch(() => {});
}

$("run-once-btn").addEventListener("click", () => launchWithDetailsCheck(startOneRound));
$("run-6h-btn").addEventListener("click", () => launchWithDetailsCheck(startTimedRun));
$("dur-start-btn").addEventListener("click", () => launchWithDetailsCheck(startTimedRun));
$("send-report-btn").addEventListener("click", () => { void sendReportNow().catch(() => {}); });
$("quick-send-btn")?.addEventListener("click", () => { void sendReportNow($("quick-email")?.value || "").catch(() => {}); });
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
$("clear-run-btn")?.addEventListener("click", () => { void clearAndArchiveRun().catch(() => {}); });
$("logs-clear-btn")?.addEventListener("click", () => { void clearAndArchiveRun().catch(() => {}); });
$("history-clear-btn")?.addEventListener("click", () => { void clearAndArchiveRun().catch(() => {}); });
$("close-complete-modal-btn")?.addEventListener("click", () => {
  cancelFolderOpenTimer();
  $("run-complete-modal").classList.add("hidden");
});
$("view-morning-report-btn")?.addEventListener("click", () => {
  cancelFolderOpenTimer();
  $("run-complete-modal").classList.add("hidden");
  $("nav").querySelector('[data-tab="report"]')?.click();
});
$("open-morning-folder-btn")?.addEventListener("click", () => {
  cancelFolderOpenTimer();
  void fetch("/api/folder/open", { method: "POST" }).catch(() => {});
});

syncDuration(selectedMinutes);

function fmtHms(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const h = String(Math.floor(s / 3600)).padStart(2, "0");
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const sec = String(s % 60).padStart(2, "0");
  return `${h}:${m}:${sec}`;
}

function updateCountdown() {
  const el = $("live-countdown");
  if (!el) return;
  const entries = overview?.entries || [];
  const lastEv = entries.length ? entries[entries.length - 1].event : "";
  const untilIso = overview?.state?.until;
  if (untilIso) {
    const remMs = Date.parse(untilIso) - Date.now();
    if (Number.isFinite(remMs)) {
      if (lastEv === "run.ended") {
        el.textContent = "Window Complete (00:00:00)";
        el.className = "pill mono ok";
        return;
      }
      if (lastEv === "run.paused") {
        el.textContent = `Paused · ${fmtHms(remMs / 1000)} left`;
        el.className = "pill mono blue";
        return;
      }
      el.textContent = remMs > 0 ? `Remaining: ${fmtHms(remMs / 1000)}` : "Window Complete (00:00:00)";
      el.className = `pill mono ${remMs > 0 ? "accent" : "ok"}`;
      return;
    }
  }
  el.textContent = `Selected: ${fmtHms(selectedMinutes * 60)}`;
  el.className = "pill mono blue";
}

setInterval(updateCountdown, 1000);
updateCountdown();

void loadProfile().then(() => {
  void loadOverview().catch(() => {});
}).catch(() => {});
setInterval(() => { void loadOverview().catch(() => {}); }, 1500);
