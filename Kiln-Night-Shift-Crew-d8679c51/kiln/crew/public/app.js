// Kiln crew console. Reads /api/summary and renders the crew, the work order, the
// diff and the activity strip. Everything shown here comes from the crew's own run
// files; nothing in this file invents state.

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const ICONS = {
  Scout: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 14 14"/>',
  Fixer: '<path d="M10.6 2.2a3.6 3.6 0 0 0-4.3 4.6L2.4 10.7a1.6 1.6 0 0 0 2.3 2.3l3.9-3.9a3.6 3.6 0 0 0 4.6-4.3l-2 2-1.9-1.9 2-2Z"/>',
  Gatekeeper: '<path d="M8 1.8 13.4 4v4.2c0 3.1-2.2 5.2-5.4 6-3.2-.8-5.4-2.9-5.4-6V4L8 1.8Z"/><path d="m5.7 7.9 1.6 1.6 3-3.1"/>'
};

/* ------------------------------------------------------------------ theme */

function applyTheme(theme) {
  document.body.classList.toggle("theme-light", theme === "light");
  document.body.classList.toggle("theme-dark", theme !== "light");
  for (const el of $("theme-seg").children) el.classList.toggle("on", el.dataset.theme === theme);
  try { localStorage.setItem("kiln-theme", theme); } catch {}
}
$("theme-seg").addEventListener("click", (event) => {
  const target = event.target.closest("[data-theme]");
  if (target) applyTheme(target.dataset.theme);
});
try {
  const saved = localStorage.getItem("kiln-theme");
  if (saved) applyTheme(saved);
} catch {}

/* -------------------------------------------------------------- keep awake */

let wakeLock = null;
let audioLoop = null;
let keepAwakeOn = localStorage.getItem("kiln.awake") === null ? true : localStorage.getItem("kiln.awake") === "1";
let runActive = false;
const closedTabs = new Set();

function silentLoop() {
  const rate = 8000;
  const samples = rate;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
  write(0, "RIFF"); view.setUint32(4, 36 + samples * 2, true); write(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, "data"); view.setUint32(40, samples * 2, true);
  const audio = new Audio(URL.createObjectURL(new Blob([buffer], { type: "audio/wav" })));
  audio.loop = true;
  audio.volume = 0.001;
  audio.play().catch(() => {});
  return audio;
}

function setAwakeLabel(kind) {
  const held = kind === "lock";
  const fallback = kind === "audio";
  const label = held ? "Wake lock held · re-armed when the window regains focus"
    : fallback ? "System refused the lock · silent audio loop running"
    : "Off · the laptop may sleep mid-run";
  const short = held ? "awake lock held" : fallback ? "awake · audio loop" : "awake off";
  for (const id of ["awake-foot"]) {
    const el = $(id);
    if (!el) continue;
    el.className = "state" + (held || fallback ? "" : " mute");
    el.innerHTML = `<i></i>${esc(label)}`;
  }
  for (const id of ["awake-state", "awake-state2"]) {
    const el = $(id);
    if (!el) continue;
    el.textContent = short;
    el.style.color = held || fallback ? "var(--accent)" : "var(--dim)";
  }
}

// A wake lock request can hang on some systems; a lock that never resolves is a lock
// that never protects the night, so give it two seconds and fall back.
const withTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error("wake lock timed out")), ms))
]);

async function holdAwake() {
  if (!keepAwakeOn || !runActive) { setAwakeLabel("off"); return; }
  try {
    if ("wakeLock" in navigator && navigator.wakeLock) {
      wakeLock = await withTimeout(navigator.wakeLock.request("screen"), 2000);
      setAwakeLabel("lock");
      wakeLock.addEventListener("release", () => { if (keepAwakeOn && runActive) holdAwake(); });
      return;
    }
  } catch {}
  if (!audioLoop) audioLoop = silentLoop();
  setAwakeLabel("audio");
}

function releaseAwake() {
  try { if (wakeLock) { wakeLock.release(); wakeLock = null; } } catch {}
  if (audioLoop) { audioLoop.pause(); audioLoop = null; }
  setAwakeLabel("off");
}

$("awake-switch").addEventListener("click", () => {
  keepAwakeOn = !keepAwakeOn;
  localStorage.setItem("kiln.awake", keepAwakeOn ? "1" : "0");
  $("idle-awake").checked = keepAwakeOn;
  $("awake-switch").classList.toggle("off", !keepAwakeOn);
  $("awake-switch-label").textContent = keepAwakeOn ? "On" : "Off";
  keepAwakeOn ? holdAwake() : releaseAwake();
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && keepAwakeOn && runActive) holdAwake();
});

/* ------------------------------------------------------------------- views */

const runView = $("run-view");
const logView = $("log-view");
const reportView = $("report-view");
const settingsView = $("settings-view");
const gear = $("gear");
const navTabs = $("nav-tabs");
let currentView = "run";

function switchView(name) {
  currentView = name;
  runView.classList.toggle("hidden", name !== "run");
  logView.classList.toggle("hidden", name !== "log");
  reportView.classList.toggle("hidden", name !== "report");
  settingsView.classList.toggle("hidden", name !== "settings");
  gear.classList.toggle("on", name === "settings");
  for (const btn of navTabs.querySelectorAll(".nav-tab")) {
    btn.classList.toggle("on", btn.dataset.view === name);
  }
  if (name === "log") loadLogView();
  if (name === "report") loadReportView();
}
function showSettings(on) {
  switchView(on ? "settings" : "run");
}
gear.addEventListener("click", () => switchView(currentView === "settings" ? "run" : "settings"));
navTabs.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-view]");
  if (btn) switchView(btn.dataset.view);
});

/* -------------------------------------------------------------- formatting */

const pad = (n) => String(n).padStart(2, "0");
const hhmmUtc = (iso) => {
  if (!iso) return "--:--";
  const d = new Date(iso);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};
const hhmm = (iso) => {
  if (!iso) return "--:--";
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const hhmmss = (ms) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
};

let runStart = null;
let frozenElapsed = 0;
setInterval(() => {
  if (!runStart) { $("clock").textContent = "--:--:--"; return; }
  $("clock").textContent = runActive ? hhmmss(Date.now() - runStart) : hhmmss(frozenElapsed);
}, 1000);

/* ----------------------------------------------------------- code rendering */

const KEY = new Set(["const", "let", "var", "function", "return", "if", "else", "throw", "new", "try", "catch", "require", "module", "exports", "null", "true", "false", "of", "in", "async", "await", "class", "import", "export", "from", "default"]);

function highlight(src) {
  const out = [];
  const re = /(\/\/[^\n]*)|(`(?:\\[\s\S]|[^`\\])*`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")|(\b\d[\d_]*\b)|([A-Za-z_$][\w$]*)|(\s+)|([^\sA-Za-z0-9_$])/g;
  let match;
  let previous = "";
  while ((match = re.exec(src)) !== null) {
    if (match[1]) { out.push(`<span class="cm">${esc(match[1])}</span>`); previous = ""; }
    else if (match[2]) { out.push(`<span class="str">${esc(match[2])}</span>`); previous = ""; }
    else if (match[3]) { out.push(`<span class="num">${esc(match[3])}</span>`); previous = ""; }
    else if (match[4]) {
      const word = match[4];
      const call = src.slice(re.lastIndex).match(/^\s*\(/);
      if (KEY.has(word)) out.push(`<span class="kw">${word}</span>`);
      else if (previous === ".") out.push(`<span class="prop">${word}</span>`);
      else if (call) out.push(`<span class="fn">${word}</span>`);
      else out.push(esc(word));
      previous = word;
    } else if (match[5]) out.push(match[5]);
    else { out.push(`<span class="punc">${esc(match[6])}</span>`); previous = match[6]; }
  }
  return out.join("");
}

function renderDiff(summary) {
  const code = $("code");
  const files = summary.diff ?? [];
  const order = summary.order;
  if (!files.length) {
    code.innerHTML = `<div class="empty"><b>${order ? "No change on disk yet" : "No work order yet"}</b>
      <span>${order ? "The Fixer has not written to " + esc(order.file ?? "the repository") + " in this round yet." : "Nothing is running. Start the crew, or run npm start in a terminal and this fills in."}</span></div>`;
    return;
  }
  const file = files[0];
  const rows = file.rows.map((row) => {
    const sign = row.type === "add" ? "+" : row.type === "del" ? "−" : "";
    const body = row.type === "hunk" ? `<span class="cm">${esc(row.text)}</span>` : highlight(row.text);
    return `<div class="row ${row.type}"><div class="ln">${row.n ?? ""}</div><div class="sign">${sign}</div><div class="src">${body}</div></div>`;
  }).join("");
  code.innerHTML = rows + `<div class="rev" id="rev"></div>`;

  const review = [...(summary.log ?? [])].reverse().map(parseLine).find((line) => line.event === "fixer.review");
  const rev = $("rev");
  if (review) {
    const added = /added=(\d+)/.exec(review.args)?.[1] ?? file.added;
    const removed = /removed=(\d+)/.exec(review.args)?.[1] ?? file.removed;
    const passed = /pass=(\w+)/.exec(review.args)?.[1] ?? "true";
    rev.innerHTML = `<div class="rev-top"><div class="who">Fixer</div><div class="what">review</div><div class="when">${esc(hhmmUtc(review.at))}</div></div>
      <div class="rev-body">One file, ${esc(added)} line${added === "1" ? "" : "s"} added, ${esc(removed)} removed. ${passed === "true" ? "Review passed." : "Review refused the change."}</div>
      <div class="rev-foot ${passed === "true" ? "ok" : ""}"><i></i>review_diff <span>· pass=${esc(passed)}</span></div>`;
    const addedRow = code.querySelector(".row.add");
    if (addedRow) rev.style.top = `${addedRow.offsetTop + 20}px`;
  } else {
    rev.remove();
  }
}

/* --------------------------------------------------------------- rendering */

const parseLine = (line) => {
  const match = line.match(/^(\S+)\s+([a-z0-9_.]+)\s*(.*)$/i);
  return match ? { at: match[1], event: match[2], args: match[3] ?? "" } : { at: "", event: line, args: "" };
};

const STATE_LABEL = { working: "Working", waiting: "Waiting", idle: "Idle" };
// Shorter words for the narrow layouts, where the full label squeezes the agent name.
const STATE_SHORT = { working: "Work", waiting: "Wait", idle: "Idle" };

// "issue=AZ-7 file=src/triage.js why=..." -> "AZ-7 · src/triage.js"
function emptyLine(member) {
  if (member.state === "waiting") return "queued after the push";
  if (member.state === "working") return "starting";
  return "idle tonight";
}

function shortArgs(args) {
  const parts = {};
  for (const part of String(args).split(/\s+/)) {
    const index = part.indexOf("=");
    if (index > 0) parts[part.slice(0, index)] = part.slice(index + 1);
  }
  if (parts.checks) return `${parts.checks} · ${/all=true/.test(args) ? "passed" : "failed"}`;
  const pick = [parts.issue, parts.file, parts.round, parts.status, parts.reason]
    .filter(Boolean).slice(0, 2).join(" · ");
  return pick || String(args).slice(0, 30);
}

function renderCrew(summary) {
  $("crew").innerHTML = (summary.crew ?? []).map((member) => `
    <div class="card ${member.state === "working" ? "active" : ""}">
      <div class="card-top">
        <div class="ico"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">${ICONS[member.name] ?? ""}</svg></div>
        <div class="name">${esc(member.name)}</div>
        <div class="pill ${member.state}"><i></i><span class="st">${STATE_LABEL[member.state] ?? "Idle"}</span><span class="st2">${STATE_SHORT[member.state] ?? "Idle"}</span></div>
      </div>
      <div class="role">${esc(member.role)}</div>
      <div class="last mono">${member.last ? `<b>${esc(member.last.event)}</b> ${esc(shortArgs(member.last.args))}` : esc(emptyLine(member))}</div>
    </div>`).join("");
}

function renderOrder(summary) {
  const order = summary.order;
  const round = summary.round ?? { current: 0, total: 0 };
  $("order-eyebrow").innerHTML = order
    ? `Work order <span class="dot"></span> Round ${pad(round.current)} <span class="dot"></span> Scout → Fixer`
    : `Work order <span class="dot"></span> waiting for the first round`;
  $("order-title").textContent = order ? (order.why ?? order.instruction ?? order.issueKey ?? "Work order") : "No work order yet";

  const chips = [];
  if (order?.issueKey) chips.push(`<div class="chip key">${esc(order.issueKey)}</div>`);
  if (order?.file) chips.push(`<div class="chip mono">${esc(order.file)}</div>`);
  if (order?.rule) chips.push(`<div class="chip mono">${esc(order.rule)}</div>`);
  if (summary.demo) chips.push(`<div class="chip preview">preview data</div>`);
  const files = summary.diff ?? [];
  if (files.length) {
    const added = files.reduce((sum, file) => sum + file.added, 0);
    const removed = files.reduce((sum, file) => sum + file.removed, 0);
    chips.push(`<div class="stat"><span class="files">${files.length} file${files.length === 1 ? "" : "s"}</span><span class="plus">+${added}</span><span class="minus">−${removed}</span></div>`);
  }
  $("order-meta").innerHTML = chips.join("");

  const tabs = [];
  for (const file of files) {
    if (closedTabs.has(file.path)) continue;
    tabs.push(`<div class="tab on"><span class="m"></span><span class="f">${esc(file.path)}</span><button class="tab-x" type="button" data-path="${esc(file.path)}" title="Hide this tab">×</button></div>`);
  }
  if (order?.file && !closedTabs.has(order.file) && !files.some((file) => file.path === order.file)) {
    tabs.push(`<div class="tab on"><span class="f">${esc(order.file)}</span><button class="tab-x" type="button" data-path="${esc(order.file)}" title="Hide this tab">×</button></div>`);
  }
  $("tabs").innerHTML = tabs.join("");
}

function eventLevel(event, args) {
  if (event === "round.checkpoint") return "trace";
  if (event === "round.failed" || event === "gate.revert" || event.endsWith("spawn_failed") || event.endsWith("push.failed") || (event === "round.end" && /status=failed/.test(args))) return "error";
  if (event === "fixer.refuse" || event === "scout.order.rejected") return "orange";
  if ((event === "gate.keep" && /still open/.test(args)) || event === "round.quiet" || event === "round.sleep" || event === "run.paused" || event === "resume.detected") return "warn";
  if (event === "gate.keep" || event === "fixer.commit" || event === "run.ended" || (event === "fixer.checks" && /all=true/.test(args)) || (event === "round.end" && /succeeded/.test(args))) return "ok";
  if (event.startsWith("scout.") || event.startsWith("fixer.") || event.startsWith("gate.")) return "agent";
  return "info";
}

function renderActivity(summary) {
  const lines = (summary.log ?? []).slice(-6);
  $("log").innerHTML = lines.map((line, index) => {
    const parsed = parseLine(line);
    const lvl = eventLevel(parsed.event, parsed.args);
    const hot = index === lines.length - 1 ? "hot" : "";
    const caret = index === lines.length - 1 ? '<span class="caret"></span>' : "";
    return `<div class="log-line lvl-${lvl}"><span class="t">${esc(parsed.at.slice(11, 23))}</span> <span class="e ${hot}">${esc(parsed.event)}</span> <span class="a">${esc(parsed.args)}</span>${caret}</div>`;
  }).join("") || `<div><span class="a">no events yet</span></div>`;
}

function renderStatus(summary) {
  const git = summary.git ?? {};
  const counters = summary.counters ?? {};
  const gate = summary.gate ?? {};
  const tokens = summary.tokens ?? {};
  const checksLine = [...(summary.log ?? [])].reverse().map(parseLine).find((line) => line.event === "fixer.checks");
  const checksOk = checksLine ? /all=true/.test(checksLine.args) : false;

  $("s-branch").textContent = git.branch ?? "no branch";
  $("s-branch2").textContent = git.branch ?? "no branch";
  $("s-sha").textContent = git.sha ?? "no commit";
  $("s-sha2").textContent = git.sha ?? "no commit";
  $("s-when").textContent = git.pushed ? `committed ${hhmmUtc(git.pushed)}` : "not committed yet";
  $("s-checks").textContent = checksLine ? `checks ${checksOk ? "✓" : "✗"}` : "checks —";
  $("s-checks2").textContent = $("s-checks").textContent;
  $("s-gate").textContent = gate.last ? `gate ${gate.last}${gate.red ? ` · was ${gate.red}` : ""}` : "gate —";
  $("s-gate2").textContent = $("s-gate").textContent;
  $("s-tokens").textContent = tokens.turns
    ? `${tokens.turns} turn${tokens.turns === 1 ? "" : "s"}${tokens.usd ? ` · $${tokens.usd.toFixed(2)}` : ""}`
    : "no turns yet";

  $("branch").textContent = git.branch ?? "night-shift";
  $("repo").textContent = git.repo ?? "night shift crew";
  $("round").textContent = `r${pad(summary.round?.current ?? 0)} / ${summary.round?.total ?? 0}`;
  const pct = summary.round?.total ? Math.min(100, (summary.round.current / summary.round.total) * 100) : 0;
  $("progress").style.width = `${Math.max(2, pct)}%`;
  $("window").textContent = `${hhmmUtc(summary.run?.startedAt)} → ${hhmmUtc(summary.run?.until)}`;
  $("kept-refused").textContent = `${counters.kept ?? 0} kept · ${counters.refused ?? 0} refused`;
}

function renderRun(summary) {
  runActive = Boolean(summary.running);
  runStart = summary.run?.startedAt ? Date.parse(summary.run.startedAt) : null;
  if (runStart) frozenElapsed = Date.now() - runStart;
  $("run-label").textContent = summary.run?.error ? "Crew stopped with an error" : runActive ? "Night shift running" : "Night shift stopped";
  $("run-label").style.color = summary.run?.error ? "var(--del-fg)" : "";
  if (summary.run?.error) $("s-when").textContent = String(summary.run.error).split("\n")[0].slice(0, 90);
  $("live").style.opacity = runActive ? "1" : ".3";
  $("run-btn-label").textContent = runActive ? "Pause" : "Start";
}

/* ---------------------------------------------------------------- settings */

let settingsLoaded = false;
async function loadSettings() {
  const response = await fetch("/api/settings");
  const settings = await response.json();
  $("s-base").value = settings.provider.baseUrl ?? "";
  $("s-model").value = settings.provider.model ?? "";
  $("s-project").value = settings.sonar.project ?? "";
  $("s-keyhint").textContent = settings.provider.keySet ? `key stored · ends ${settings.provider.keyHint.slice(-4)}` : "no key stored yet";
  $("s-key").placeholder = settings.provider.keySet ? `${settings.provider.keyHint} · leave empty to keep` : "paste the provider key";
  $("s-sonar-token").placeholder = settings.sonar.tokenSet ? "token stored" : "token";
  $("auto-restart").checked = Boolean(settings.night?.autoRestart);
  settingsLoaded = true;
}

$("s-preset").addEventListener("change", (event) => {
  if (event.target.value) $("s-base").value = event.target.value;
});

$("s-save").addEventListener("click", async () => {
  const body = {
    baseUrl: $("s-base").value,
    model: $("s-model").value,
    sonarProject: $("s-project").value
  };
  if ($("s-key").value) body.apiKey = $("s-key").value;
  if ($("s-sonar-token").value) body.sonarToken = $("s-sonar-token").value;
  const response = await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  const state = $("s-saved");
  state.className = "state";
  state.innerHTML = "<i></i>" + (result.saved ? "saved to crew/.env" : "could not save");
  $("s-key").value = "";
  $("s-sonar-token").value = "";
  await loadSettings();
});

$("run-btn").addEventListener("click", async () => {
  await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: runActive ? "stop" : "start" }) });
  refresh();
});

$("tabs").addEventListener("click", (event) => {
  const close = event.target.closest(".tab-x");
  if (!close) return;
  closedTabs.add(close.dataset.path);
  refresh();
});

$("reset-btn").addEventListener("click", async () => {
  await fetch("/api/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "reset" }) });
  closedTabs.clear();
  refresh();
});

$("auto-restart").addEventListener("change", async (event) => {
  await fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ autoRestart: event.target.checked }) });
});

$("idle-awake").addEventListener("change", (event) => {
  keepAwakeOn = event.target.checked;
  localStorage.setItem("kiln.awake", keepAwakeOn ? "1" : "0");
  $("awake-switch").classList.toggle("off", !keepAwakeOn);
  $("awake-switch-label").textContent = keepAwakeOn ? "On" : "Off";
  keepAwakeOn ? holdAwake() : releaseAwake();
});

/* ----------------------------------------------------- log & flaw diagnostics */

let cachedLog = null;
let activeLogFilter = "all";

async function loadLogView() {
  try {
    const res = await fetch("/api/log");
    cachedLog = await res.json();
    renderFlawsPanel(cachedLog.flaws ?? []);
    renderColorLog();
  } catch {
    $("color-log").innerHTML = `<div class="empty">Could not load runs/night-shift.log</div>`;
  }
}

function renderFlawsPanel(flaws) {
  const badge = $("flaw-badge");
  if (badge) {
    badge.textContent = String(flaws.length);
    badge.classList.toggle("hidden", flaws.length === 0);
  }
  const panel = $("flaws-panel");
  if (!panel) return;
  if (flaws.length === 0) {
    panel.innerHTML = `<div class="flaws-banner clean"><span><strong>No flaws detected</strong> — All logged rounds, checkpoints, and gate checks look clean.</span></div>`;
    return;
  }
  panel.innerHTML = `
    <div class="flaws-banner has-flaws">
      <span><strong>${flaws.length} ${flaws.length === 1 ? "flaw" : "flaws"} detected in Kiln run</strong> — Review the highlighted items below to see what failed, was refused, or stayed open.</span>
    </div>
    <div class="flaw-list">
      ${flaws.slice(0, 8).map((f) => `
        <div class="flaw-card ${esc(f.severity)}">
          <div class="flaw-top">
            <span>${esc(f.title)}</span>
            <span class="flaw-code mono">${f.line ? `L${f.line}` : esc(f.event)}</span>
          </div>
          <div class="flaw-detail mono">${esc(f.detail)}</div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderColorLog() {
  if (!cachedLog) return;
  const search = ($("log-search")?.value ?? "").trim().toLowerCase();
  const hideCkpt = Boolean($("hide-ckpt")?.checked);
  const filtered = (cachedLog.entries ?? []).filter((e) => {
    if (hideCkpt && e.event === "round.checkpoint" && e.level === "trace") return false;
    if (activeLogFilter === "flaws" && !["error", "orange", "warn"].includes(e.level)) return false;
    if (activeLogFilter === "refusals" && !["orange"].includes(e.level) && !/refuse|P0\d|D0\d/.test(e.raw)) return false;
    if (activeLogFilter === "ok" && e.level !== "ok") return false;
    if (activeLogFilter === "agents" && e.level !== "agent") return false;
    if (search && !e.raw.toLowerCase().includes(search)) return false;
    return true;
  });
  $("log-count").textContent = `${filtered.length} / ${cachedLog.totalLines ?? 0} lines`;
  $("color-log").innerHTML = filtered.map((e) => `
    <div class="clog-row lvl-${esc(e.level)}">
      <span class="clog-ln">${e.line}</span>
      <span class="clog-ts">${esc(e.at ? e.at.slice(11, 23) : "")}</span>
      <span class="clog-tag">${esc(e.tag)}</span>
      <span class="clog-ev">${esc(e.event)}</span>
      <span class="clog-args">${esc(e.args)}</span>
    </div>
  `).join("") || `<div class="empty">No matching log lines.</div>`;
}

$("log-filters")?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-filter]");
  if (!btn) return;
  activeLogFilter = btn.dataset.filter;
  for (const el of $("log-filters").querySelectorAll(".fchip")) el.classList.toggle("on", el === btn);
  renderColorLog();
});
$("hide-ckpt")?.addEventListener("change", renderColorLog);
$("log-search")?.addEventListener("input", renderColorLog);
$("log-refresh")?.addEventListener("click", loadLogView);

/* ----------------------------------------------------------- morning report */

let reportMdMode = false;
let lastReportMd = "";

async function loadReportView() {
  try {
    const res = await fetch("/api/report");
    const rep = await res.json();
    renderReport(rep);
  } catch {
    $("rep-body").innerHTML = `<div class="empty">Could not load morning report.</div>`;
  }
}

function renderReport(rep) {
  const d = rep.data ?? {};
  const codes = rep.codes ?? {};
  const refusals = rep.refusals ?? [];
  const stateIssues = rep.stateIssues ?? {};
  lastReportMd = rep.markdown ?? "";
  $("rep-md-pre").textContent = lastReportMd;
  $("rep-title").textContent = `Morning Report · ${d.at ? d.at.slice(0, 10) : "Current Session"}`;

  const gateAfter = d.gate?.after ?? "unknown";
  const gateBefore = d.gate?.before ?? "unknown";
  const hasErr = (d.reverted ?? 0) + (d.failed_rounds ?? 0) > 0 || gateAfter === "ERROR";
  const hasWarn = (d.fixed_unverified ?? 0) > 0 || (d.refused_changes ?? 0) > 0;
  const headlineClass = hasErr ? "err" : hasWarn ? "warn" : "ok";
  const closedCount = Math.max(0, (d.fixed ?? 0) - (d.fixed_unverified ?? 0));

  const byCode = new Map();
  for (const r of refusals) {
    const list = byCode.get(r.code) ?? [];
    list.push(r);
    byCode.set(r.code, list);
  }

  const unverifiedRows = Object.entries(stateIssues).filter(([, v]) => v.status === "fixed_unverified");
  const revertedRows = Object.entries(stateIssues).filter(([, v]) => v.status === "reverted");
  const refusedChangeRows = Object.entries(stateIssues).filter(([, v]) => v.status === "refused_change");

  $("rep-body").innerHTML = `
    <div class="rep-headline ${headlineClass}">
      <div>
        <div style="font-size:14px;font-weight:600">
          ${d.fixed ?? 0} fix(es) kept · ${d.reverted ?? 0} reverted · ${d.refusals_total ?? 0} refused
        </div>
        <div style="font-size:12px;color:var(--dim);margin-top:3px">
          ${d.rounds ?? 0} rounds over ${d.span_hours ?? "?"} hours (${d.quiet_rounds ?? 0} quiet) · Gate: ${esc(gateBefore)} → ${esc(gateAfter)}
        </div>
      </div>
      <span class="pill ${gateAfter === "OK" ? "green" : gateAfter === "ERROR" ? "red" : "amber"}">
        Quality Gate: ${esc(gateAfter)}
      </span>
    </div>

    <div class="rep-kpis">
      <div class="kpi green"><div class="k-lbl">Fixed &amp; Closed</div><div class="k-val">${closedCount}</div></div>
      <div class="kpi amber"><div class="k-lbl">Still Open (Unverified)</div><div class="k-val">${d.fixed_unverified ?? 0}</div></div>
      <div class="kpi red"><div class="k-lbl">Reverted / Failed</div><div class="k-val">${(d.reverted ?? 0) + (d.failed_rounds ?? 0)}</div></div>
      <div class="kpi orange"><div class="k-lbl">Refused (Policy/Diff)</div><div class="k-val">${d.refusals_total ?? 0}</div></div>
      <div class="kpi blue"><div class="k-lbl">Tirion Turns</div><div class="k-val">${d.tirion_turns ?? 0}</div></div>
      <div class="kpi blue"><div class="k-lbl">Cost (USD)</div><div class="k-val">${d.cost_usd != null ? `$${Number(d.cost_usd).toFixed(2)}` : "n/a"}</div></div>
    </div>

    ${(d.flaws ?? []).length ? `
      <div class="rep-sec">
        <div class="rep-sec-hd"><span>Detected Flaws in Kiln Run</span><span class="pill amber">${d.flaws.length} item(s)</span></div>
        <div class="rep-sec-body">
          ${d.flaws.map((f) => `
            <div class="flaw-card ${esc(f.severity)}">
              <div class="flaw-top"><span>${esc(f.title)}</span><span class="flaw-code mono">${esc(f.code)}</span></div>
              <div class="flaw-detail mono">${esc(f.detail)}</div>
            </div>
          `).join("")}
        </div>
      </div>
    ` : ""}

    <div class="rep-sec">
      <div class="rep-sec-hd"><span>What Changed</span><span class="pill green">${(d.commits ?? []).length} commit(s)</span></div>
      <div class="rep-sec-body">
        ${(d.commits ?? []).length === 0 ? `<div style="color:var(--dim)">No commits kept in this session.</div>` : `
          <table class="rep-table">
            <thead><tr><th>Commit</th><th>Issue</th><th>File</th><th>Rule</th><th>SonarQube Status</th></tr></thead>
            <tbody>
              ${d.commits.map((c) => `
                <tr>
                  <td class="mono">${esc(String(c.sha ?? "").slice(0, 7))}</td>
                  <td class="mono">${esc(c.key)}</td>
                  <td class="mono">${esc(c.file ?? "")}</td>
                  <td class="mono">${esc(c.rule ?? "")}</td>
                  <td><span class="pill ${c.status === "fixed_unverified" ? "amber" : "green"}">${c.status === "fixed_unverified" ? "Still Open" : "Closed"}</span></td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        `}
      </div>
    </div>

    <div class="rep-sec">
      <div class="rep-sec-hd"><span>What It Refused</span><span class="pill orange">${refusals.length} row(s)</span></div>
      <div class="rep-sec-body">
        ${byCode.size === 0 ? `<div style="color:var(--dim)">No refusals recorded.</div>` : `
          <table class="rep-table">
            <thead><tr><th>Code</th><th>Count</th><th>Policy Reason</th><th>Example</th></tr></thead>
            <tbody>
              ${[...byCode.entries()].map(([code, rows]) => `
                <tr>
                  <td><span class="pill ${code === "P01" ? "red" : code.startsWith("D") ? "orange" : "amber"} mono">${esc(code)}</span></td>
                  <td class="mono">${rows.length}</td>
                  <td>${esc(codes[code] ?? rows[0]?.reason ?? "")}</td>
                  <td class="mono">${esc(rows[0]?.issueKey ?? "")} · ${esc(rows[0]?.file ?? "")}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        `}
      </div>
    </div>

    ${(unverifiedRows.length || revertedRows.length || refusedChangeRows.length) ? `
      <div class="rep-sec">
        <div class="rep-sec-hd"><span>Needs Attention &amp; Refused Changes</span><span class="pill red">${unverifiedRows.length + revertedRows.length + refusedChangeRows.length}</span></div>
        <div class="rep-sec-body">
          ${revertedRows.map(([k, v]) => `<div><span class="pill red">Reverted</span> <span class="mono">${esc(k)}</span> · ${esc(v.file ?? "")} — ${esc(v.reason ?? "")}</div>`).join("")}
          ${refusedChangeRows.map(([k, v]) => `<div><span class="pill orange">Diff Refused (${esc(v.code ?? "")})</span> <span class="mono">${esc(k)}</span> · ${esc(v.reason ?? "")}</div>`).join("")}
          ${unverifiedRows.map(([k, v]) => `<div><span class="pill amber">Still Open</span> <span class="mono">${esc(k)}</span> · ${esc(v.file ?? "")}</div>`).join("")}
        </div>
      </div>
    ` : ""}
  `;
}

$("rep-toggle-md")?.addEventListener("click", () => {
  reportMdMode = !reportMdMode;
  $("rep-body").classList.toggle("hidden", reportMdMode);
  $("rep-md-wrap").classList.toggle("hidden", !reportMdMode);
  $("rep-toggle-md").textContent = reportMdMode ? "View Dashboard" : "View Markdown";
});
$("rep-copy-md")?.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(lastReportMd);
    $("rep-copy-md").textContent = "Copied!";
    setTimeout(() => { $("rep-copy-md").textContent = "Copy Markdown"; }, 1500);
  } catch {}
});
$("rep-generate")?.addEventListener("click", async () => {
  const res = await fetch("/api/report/generate", { method: "POST" });
  const rep = await res.json();
  renderReport(rep);
});

/* ------------------------------------------------------------------ refresh */

async function refresh() {
  try {
    const response = await fetch("/api/summary");
    const summary = await response.json();
    renderCrew(summary);
    renderOrder(summary);
    renderDiff(summary);
    renderActivity(summary);
    renderStatus(summary);
    renderRun(summary);
    if (summary.version) $("version").textContent = summary.version;
    if (!settingsLoaded) await loadSettings();
    if (summary.running) holdAwake(); else releaseAwake();
  } catch (error) {
    $("run-label").textContent = "console disconnected";
  }
}

// The log is the one thing that should not wait for the five-second poll: the crew
// writes a line per step, so the strip is fed straight from the server's stream.
let source = null;
function connectStream() {
  if (!("EventSource" in window)) return;
  source = new EventSource("/api/events");
  source.onmessage = (event) => {
    try {
      const payload = JSON.parse(event.data);
      if (Array.isArray(payload.lines)) {
        renderActivity({ log: payload.lines });
        refresh();
      }
    } catch {}
  };
  source.onerror = () => {
    source.close();
    setTimeout(connectStream, 5000);
  };
}

$("idle-awake").checked = keepAwakeOn;
refresh();
// ?nostream=1 renders the same screen without the live connection, which is what the
// screenshot harness needs: an open stream keeps the page from ever going idle.
if (!query.get("nostream")) connectStream();
setInterval(refresh, 5000);

// Deep links, used by the screenshot renders and handy for a bookmark.
if (query.get("theme") === "light") applyTheme("light");
if (query.get("view") === "settings") switchView("settings");
if (query.get("view") === "log") switchView("log");
if (query.get("view") === "report") switchView("report");
fetch("/api/log").then((r) => r.json()).then((d) => renderFlawsPanel(d.flaws ?? [])).catch(() => {});
