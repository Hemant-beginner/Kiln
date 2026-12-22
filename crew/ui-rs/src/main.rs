use std::env;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

const INDEX_HTML: &str = include_str!("../web/index.html");
const STYLES_CSS: &str = include_str!("../web/styles.css");
const APP_JS: &str = include_str!("../web/app.js");
const KILN_LOGO: &str = include_str!("../assets/kiln-logo.svg");

#[derive(Clone)]
struct Config {
    host: String,
    port: u16,
    crew_dir: PathBuf,
    repo_root: PathBuf,
}

fn find_crew_dir() -> PathBuf {
    if let Ok(cwd) = env::current_dir() {
        if cwd.join("src").join("main.mjs").exists() {
            return cwd;
        }
        if cwd.join("crew").join("src").join("main.mjs").exists() {
            return cwd.join("crew");
        }
        if let Some(p) = cwd.parent() {
            if p.join("src").join("main.mjs").exists() {
                return p.to_path_buf();
            }
        }
    }
    PathBuf::from(".")
}

fn parse_args() -> Config {
    let args: Vec<String> = env::args().collect();
    let mut host = String::from("127.0.0.1");
    let mut port: u16 = 7878;
    let mut crew_dir = find_crew_dir();

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--host" if i + 1 < args.len() => {
                host = args[i + 1].clone();
                i += 1;
            }
            "--port" if i + 1 < args.len() => {
                port = args[i + 1].parse().unwrap_or(7878);
                i += 1;
            }
            "--crew-dir" if i + 1 < args.len() => {
                crew_dir = PathBuf::from(&args[i + 1]);
                i += 1;
            }
            _ => {}
        }
        i += 1;
    }

    let crew_abs = clean_win_path(&fs::canonicalize(&crew_dir).unwrap_or(crew_dir));
    let repo_root = crew_abs.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| crew_abs.clone());
    Config {
        host,
        port,
        crew_dir: crew_abs,
        repo_root,
    }
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

fn clean_win_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        p.to_path_buf()
    }
}

fn read_to_string_opt(path: &Path) -> String {
    fs::read_to_string(path)
        .unwrap_or_default()
        .trim_start_matches('\u{FEFF}')
        .to_string()
}

fn profile_path(cfg: &Config) -> PathBuf {
    cfg.crew_dir.join("runs").join("kiln-profile.json")
}

fn extract_json_str(json: &str, key: &str) -> Option<String> {
    let pattern = format!("\"{}\"", key);
    let pos = json.find(&pattern)?;
    let rest = &json[pos + pattern.len()..];
    let colon = rest.find(':')?;
    let after_colon = rest[colon + 1..].trim_start();
    if !after_colon.starts_with('"') {
        return None;
    }
    let mut out = String::new();
    let mut chars = after_colon[1..].chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                match next {
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    '"' => out.push('"'),
                    '\\' => out.push('\\'),
                    other => out.push(other),
                }
            }
        } else if c == '"' {
            return Some(out);
        } else {
            out.push(c);
        }
    }
    None
}

const SECRET_KEYS: [&str; 4] = ["smtpPass", "resendApiKey", "sonarToken", "llmApiKey"];

fn env_var_set(cfg: &Config, key: &str) -> bool {
    if env::var(key).map(|v| !v.trim().is_empty()).unwrap_or(false) {
        return true;
    }
    let env_raw = read_to_string_opt(&cfg.crew_dir.join(".env"));
    let prefix = format!("{}=", key);
    for line in env_raw.lines() {
        let trimmed = line.trim();
        if let Some(val) = trimmed.strip_prefix(&prefix) {
            let clean = val.trim().trim_matches('"').trim_matches('\'');
            if !clean.is_empty() {
                return true;
            }
        }
    }
    false
}

fn upsert_env_key(cfg: &Config, key: &str, value: &str) {
    let clean: String = value.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    let clean = clean.trim();
    if clean.is_empty() {
        return;
    }
    let env_path = cfg.crew_dir.join(".env");
    let raw = read_to_string_opt(&env_path);
    let prefix = format!("{}=", key);
    let mut found = false;
    let mut lines: Vec<String> = raw
        .lines()
        .map(|line| {
            if line.trim_start().starts_with(&prefix) {
                found = true;
                format!("{}={}", key, clean)
            } else {
                line.to_string()
            }
        })
        .collect();
    if !found {
        lines.push(format!("{}={}", key, clean));
    }
    let mut out = lines.join("\n");
    out.push('\n');
    let _ = fs::write(env_path, out.as_bytes());
}

fn replace_json_str(json: &str, key: &str, new_val: &str) -> Option<String> {
    let pattern = format!("\"{}\"", key);
    let pos = json.find(&pattern)?;
    let rest = &json[pos + pattern.len()..];
    let colon = rest.find(':')?;
    let ws = rest[colon + 1..].len() - rest[colon + 1..].trim_start().len();
    let val_start = pos + pattern.len() + colon + 1 + ws;
    if !json[val_start..].starts_with('"') {
        return None;
    }
    let mut escaped = false;
    let mut end_rel = None;
    for (idx, ch) in json[val_start + 1..].char_indices() {
        if escaped {
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '"' {
            end_rel = Some(idx);
            break;
        }
    }
    let end_abs = val_start + 1 + end_rel? + 1;
    let mut out = String::with_capacity(json.len() + new_val.len());
    out.push_str(&json[..val_start]);
    out.push('"');
    out.push_str(&json_escape(new_val));
    out.push('"');
    out.push_str(&json[end_abs..]);
    Some(out)
}

fn redact_profile_json(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "null" {
        return String::from("null");
    }
    let mut out = trimmed.to_string();
    let mut flags = Vec::new();
    for key in SECRET_KEYS {
        let is_set = extract_json_str(&out, key).map(|v| !v.is_empty()).unwrap_or(false);
        flags.push(format!("\"{}Set\":{}", key, is_set));
        if let Some(redacted) = replace_json_str(&out, key, "") {
            out = redacted;
        }
    }
    if let Some(brace) = out.rfind('}') {
        let prefix = out[..brace].trim_end();
        let sep = if prefix.ends_with('{') || prefix.ends_with(',') { "" } else { "," };
        return format!("{}{}{}}}", prefix, sep, flags.join(","));
    }
    out
}

fn preserve_profile_secrets(new_json: &str, old_json: &str) -> String {
    let mut out = new_json.to_string();
    for key in SECRET_KEYS {
        let incoming = extract_json_str(&out, key).unwrap_or_default();
        if incoming.is_empty() {
            if let Some(existing) = extract_json_str(old_json, key) {
                if !existing.is_empty() {
                    if let Some(updated) = replace_json_str(&out, key, &existing) {
                        out = updated;
                    }
                }
            }
        }
    }
    out
}

fn is_local_origin(origin: &str) -> bool {
    let lower = origin.trim().to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1:")
        || lower == "http://127.0.0.1"
        || lower.starts_with("http://localhost:")
        || lower == "http://localhost"
}

fn copy_dir_files(src_dir: &Path, dest_dir: &Path, names: &[&str], synced: &mut Vec<String>) {
    if fs::create_dir_all(dest_dir).is_ok() {
        for name in names {
            let src = src_dir.join(name);
            if src.exists() {
                let dst = dest_dir.join(name);
                if fs::copy(&src, &dst).is_ok() {
                    synced.push(dst.to_string_lossy().to_string());
                }
            }
        }
    }
}

fn sync_local_dirs(cfg: &Config, profile_json: &str) -> Vec<String> {
    let mut synced = Vec::new();
    let runs = cfg.crew_dir.join("runs");

    if let Some(morning_dir) = extract_json_str(profile_json, "morningLogDir") {
        if !morning_dir.trim().is_empty() {
            copy_dir_files(
                &runs,
                &PathBuf::from(morning_dir.trim()),
                &["morning-report.md", "morning-report.json"],
                &mut synced,
            );
        }
    }

    if let Some(logs_dir) = extract_json_str(profile_json, "runLogsDir") {
        if !logs_dir.trim().is_empty() {
            let dest_dir = PathBuf::from(logs_dir.trim());
            if dest_dir != runs {
                copy_dir_files(
                    &runs,
                    &dest_dir,
                    &["night-shift.log", "night-shift.jsonl", "refusals.jsonl"],
                    &mut synced,
                );
            }
        }
    }
    synced
}

fn classify_log(raw: &str) -> (&'static str, &'static str) {
    let mut parts = raw.splitn(3, ' ');
    let _ts = parts.next().unwrap_or("");
    let event = parts.next().unwrap_or("");
    let args = parts.next().unwrap_or("");

    if event == "round.checkpoint" {
        return ("trace", "CKPT");
    }
    if event == "round.failed"
        || event == "gate.revert"
        || event.ends_with("spawn_failed")
        || event.ends_with("push.failed")
        || (event == "round.end" && args.contains("status=failed"))
    {
        return ("error", "FAIL");
    }
    if event == "fixer.refuse" || event == "scout.order.rejected" {
        return ("orange", "RFUS");
    }
    if event == "gate.keep" && args.contains("still open") {
        return ("warn", "OPEN");
    }
    if event == "round.quiet"
        || event == "round.sleep"
        || event == "run.paused"
        || event == "resume.detected"
    {
        return ("warn", if event == "resume.detected" { "RSM" } else { "WARN" });
    }
    if event == "gate.keep"
        || event == "fixer.commit"
        || event == "run.ended"
        || (event == "fixer.checks" && args.contains("all=true"))
        || (event == "round.end" && args.contains("succeeded"))
    {
        return ("ok", "OK");
    }
    if event.starts_with("scout.") || event.starts_with("fixer.") || event.starts_with("gate.") {
        return ("agent", "STEP");
    }
    ("info", "INFO")
}

fn build_overview_json(cfg: &Config) -> String {
    let runs = cfg.crew_dir.join("runs");
    let log_raw = read_to_string_opt(&runs.join("night-shift.log"));
    let report_md = read_to_string_opt(&runs.join("morning-report.md"));
    let report_json = read_to_string_opt(&runs.join("morning-report.json"));
    let state_json = read_to_string_opt(&runs.join("state.json"));
    let refusals_raw = read_to_string_opt(&runs.join("refusals.jsonl"));
    let profile_raw = read_to_string_opt(&profile_path(cfg));
    let work_order_raw = read_to_string_opt(&runs.join("work-orders").join("current.json"));
    let done_count = fs::read_dir(runs.join("checkpoints"))
        .map(|d| d.filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".done")).count())
        .unwrap_or(0);
    let git_diff = Command::new("git")
        .args(["-C", &cfg.repo_root.to_string_lossy(), "diff", "--unified=5", "--no-color"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).chars().take(12000).collect::<String>())
        .unwrap_or_default();

    let lines: Vec<&str> = log_raw.lines().filter(|l| !l.trim().is_empty()).collect();
    let total_lines = lines.len();
    let start_idx = total_lines.saturating_sub(400);

    let mut log_entries_json = String::from("[");
    let mut flaws_json = String::from("[");
    let mut flaw_count = 0usize;
    let mut prev_ckpt = "";
    let mut dup_ckpts = 0usize;

    for (offset, raw) in lines[start_idx..].iter().enumerate() {
        let line_no = start_idx + offset + 1;
        let mut parts = raw.splitn(3, ' ');
        let at = parts.next().unwrap_or("");
        let event = parts.next().unwrap_or("");
        let args = parts.next().unwrap_or("");
        let (mut level, mut tag) = classify_log(raw);

        if event == "round.checkpoint" {
            if args == prev_ckpt {
                dup_ckpts += 1;
                level = "warn";
                tag = "DUP!";
            }
            prev_ckpt = args;
        } else {
            prev_ckpt = "";
            if level == "error" || level == "orange" || (event == "gate.keep" && args.contains("still open")) {
                if flaw_count > 0 {
                    flaws_json.push(',');
                }
                flaw_count += 1;
                flaws_json.push_str(&format!(
                    "{{\"severity\":\"{}\",\"line\":{},\"event\":\"{}\",\"detail\":\"{}\"}}",
                    level,
                    line_no,
                    json_escape(event),
                    json_escape(args)
                ));
            }
        }

        if offset > 0 {
            log_entries_json.push(',');
        }
        log_entries_json.push_str(&format!(
            "{{\"line\":{},\"at\":\"{}\",\"event\":\"{}\",\"args\":\"{}\",\"level\":\"{}\",\"tag\":\"{}\"}}",
            line_no,
            json_escape(at),
            json_escape(event),
            json_escape(args),
            level,
            tag
        ));
    }
    if dup_ckpts > 0 {
        if flaw_count > 0 {
            flaws_json.push(',');
        }
        flaws_json.push_str(&format!(
            "{{\"severity\":\"warn\",\"line\":0,\"event\":\"round.checkpoint\",\"detail\":\"{} duplicate consecutive checkpoint line(s)\"}}",
            dup_ckpts
        ));
    }
    log_entries_json.push(']');
    flaws_json.push(']');

    let refusal_count = refusals_raw.lines().filter(|l| !l.trim().is_empty()).count();
    let report_json_val = if report_json.trim().is_empty() { "{}" } else { report_json.trim() };
    let state_json_val = if state_json.trim().is_empty() { "{}" } else { state_json.trim() };
    let profile_val = redact_profile_json(&profile_raw);
    let order_val = if work_order_raw.trim().is_empty() { "null" } else { work_order_raw.trim() };
    let history_json = build_history_json(cfg);

    format!(
        "{{\"totalLines\":{},\"refusalCount\":{},\"doneRounds\":{},\"workOrder\":{},\"gitDiff\":\"{}\",\"entries\":{},\"flaws\":{},\"reportMd\":\"{}\",\"reportData\":{},\"state\":{},\"profile\":{},\"history\":{}}}",
        total_lines,
        refusal_count,
        done_count,
        order_val,
        json_escape(&git_diff),
        log_entries_json,
        flaws_json,
        json_escape(&report_md),
        report_json_val,
        state_json_val,
        profile_val,
        history_json
    )
}

fn archive_and_clear_run(cfg: &Config) -> Result<Option<String>, String> {
    let runs = cfg.crew_dir.join("runs");
    let run_files = [
        "morning-report.md",
        "morning-report.json",
        "night-shift.log",
        "night-shift.jsonl",
        "refusals.jsonl",
        "state.json",
    ];
    let has_data = run_files
        .iter()
        .any(|name| fs::metadata(runs.join(name)).map(|m| m.len() > 0).unwrap_or(false));

    let mut archived_id: Option<String> = None;
    if has_data {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let id = format!("run-{}", now_ms);
        let hist_dir = runs.join("history").join(&id);
        fs::create_dir_all(&hist_dir).map_err(|e| e.to_string())?;
        for name in run_files {
            let src = runs.join(name);
            if src.exists() {
                let _ = fs::copy(&src, hist_dir.join(name));
            }
        }
        let meta = format!("{{\"id\":\"{}\",\"archivedAtMs\":{}}}", json_escape(&id), now_ms);
        let _ = fs::write(hist_dir.join("archived.json"), meta.as_bytes());
        archived_id = Some(id);
    }

    for name in run_files {
        let p = runs.join(name);
        if p.exists() {
            let _ = fs::remove_file(&p);
        }
    }
    for extra in ["work-orders/current.json", ".mail-body.html"] {
        let p = runs.join(extra);
        if p.exists() {
            let _ = fs::remove_file(&p);
        }
    }
    if let Ok(entries) = fs::read_dir(runs.join("checkpoints")) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                let _ = fs::remove_file(&p);
            }
        }
    }
    Ok(archived_id)
}

fn build_history_json(cfg: &Config) -> String {
    let hist_root = cfg.crew_dir.join("runs").join("history");
    let Ok(entries) = fs::read_dir(&hist_root) else {
        return String::from("[]");
    };
    let mut dirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));

    let mut out = String::from("[");
    for (idx, (id, dir)) in dirs.into_iter().take(25).enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let meta_raw = read_to_string_opt(&dir.join("archived.json"));
        let report_md = read_to_string_opt(&dir.join("morning-report.md"));
        let report_json = read_to_string_opt(&dir.join("morning-report.json"));
        let state_json = read_to_string_opt(&dir.join("state.json"));
        let log_raw = read_to_string_opt(&dir.join("night-shift.log"));
        let log_lines = log_raw.lines().filter(|l| !l.trim().is_empty()).count();
        let meta_val = if meta_raw.trim().is_empty() { "{}" } else { meta_raw.trim() };
        let report_val = if report_json.trim().is_empty() { "{}" } else { report_json.trim() };
        let state_val = if state_json.trim().is_empty() { "{}" } else { state_json.trim() };
        out.push_str(&format!(
            "{{\"id\":\"{}\",\"meta\":{},\"logLines\":{},\"reportMd\":\"{}\",\"reportData\":{},\"state\":{}}}",
            json_escape(&id),
            meta_val,
            log_lines,
            json_escape(&report_md),
            report_val,
            state_val
        ));
    }
    out.push(']');
    out
}

fn build_hackathon_json(cfg: &Config) -> String {
    let has_license = cfg.repo_root.join("LICENSE").exists() || cfg.repo_root.join("LICENSE.md").exists();
    let readme = read_to_string_opt(&cfg.repo_root.join("README.md"));
    let has_readme = !readme.is_empty();
    let readme_clean = has_readme
        && !readme.contains("<owner>")
        && !readme.contains("<fork point>")
        && !readme.contains("<link>");
    let gitignore = read_to_string_opt(&cfg.repo_root.join(".gitignore"));
    let env_ignored = gitignore.contains(".env");
    let pkg = read_to_string_opt(&cfg.crew_dir.join("package.json"));
    let has_omega = pkg.contains("@future-agi/omega-core");
    let has_tirion = cfg.crew_dir.join("src").join("tirion.mjs").exists();
    let has_sonar = cfg.crew_dir.join("src").join("sonar.mjs").exists();
    let has_report = cfg.crew_dir.join("runs").join("morning-report.md").exists();
    let has_profile = profile_path(cfg).exists();

    let log_raw = read_to_string_opt(&cfg.crew_dir.join("runs").join("night-shift.log"));
    let ends_completed = log_raw
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(|l| l.contains("run.ended") && l.contains("status=completed"))
        .unwrap_or(false);

    format!(
        "{{\"checks\":[\
{{\"id\":\"license\",\"label\":\"Open-source LICENSE file at repo root\",\"ok\":{},\"required\":true,\"note\":\"Required by WeMakeDevs Night Shift rules\"}},\
{{\"id\":\"secrets\",\"label\":\".env excluded in .gitignore (no hardcoded secrets)\",\"ok\":{},\"required\":true,\"note\":\"Protects SONAR_TOKEN, LLM_API_KEY, and mail credentials\"}},\
{{\"id\":\"omega\",\"label\":\"Omega framework (@future-agi/omega-core) integrated\",\"ok\":{},\"required\":true,\"note\":\"Mandatory multi-agent runtime\"}},\
{{\"id\":\"tirion\",\"label\":\"Tirion coding agent integration (src/tirion.mjs)\",\"ok\":{},\"required\":true,\"note\":\"Mandatory coding agent\"}},\
{{\"id\":\"sonar\",\"label\":\"SonarQube API & Quality Gate integration (src/sonar.mjs)\",\"ok\":{},\"required\":true,\"note\":\"Mandatory quality gate\"}},\
{{\"id\":\"readme\",\"label\":\"README.md has no unfilled placeholders\",\"ok\":{},\"required\":true,\"note\":\"Fill <owner>, <fork point>, <link>, and run counts before submission\"}},\
{{\"id\":\"runlog\",\"label\":\"6-hour unattended run log ending with run.ended status=completed\",\"ok\":{},\"required\":true,\"note\":\"Verify with node crew/scripts/verify-run.mjs\"}},\
{{\"id\":\"report\",\"label\":\"Morning Report generated (runs/morning-report.md)\",\"ok\":{},\"required\":false,\"note\":\"Eligible for Best Morning Report prize (AirPods)\"}},\
{{\"id\":\"profile\",\"label\":\"User account & local log directories configured\",\"ok\":{},\"required\":false,\"note\":\"Delivers morning report to email/account & local PC\"}}\
]}}",
        has_license, env_ignored, has_omega, has_tirion, has_sonar, readme_clean, ends_completed, has_report, has_profile
    )
}

fn run_node_script(cfg: &Config, args: &[&str]) -> Result<String, String> {
    let out = Command::new("node")
        .args(args)
        .current_dir(&cfg.crew_dir)
        .output()
        .map_err(|e| format!("failed to spawn node: {}", e))?;
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if out.status.success() {
        Ok(if stdout.is_empty() { "{}".into() } else { stdout })
    } else {
        Err(if !stdout.is_empty() { stdout } else { stderr })
    }
}

fn send_response(stream: &mut TcpStream, status: &str, content_type: &str, body: &[u8]) {
    let header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        status,
        content_type,
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn handle_client(mut stream: TcpStream, cfg: Config) {
    let mut reader = BufReader::new(&stream);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
        return;
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    let mut content_length: usize = 0;
    let mut origin_header = String::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() || line == "\r\n" || line == "\n" || line.is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if let Some(val) = lower.strip_prefix("content-length:") {
            content_length = val.trim().parse().unwrap_or(0);
        } else if let Some(val) = lower.strip_prefix("origin:") {
            origin_header = val.trim().to_string();
        }
    }

    if method == "POST" && !origin_header.is_empty() && !is_local_origin(&origin_header) {
        send_response(&mut stream, "403 Forbidden", "application/json; charset=utf-8", b"{\"error\":\"forbidden origin\"}");
        return;
    }

    let mut body_bytes = vec![0u8; content_length.min(1024 * 1024)];
    if content_length > 0 {
        let _ = reader.read_exact(&mut body_bytes);
    }
    let body_str = String::from_utf8_lossy(&body_bytes).to_string();

    match (method, path) {
        ("GET", "/") | ("GET", "/index.html") => {
            send_response(&mut stream, "200 OK", "text/html; charset=utf-8", INDEX_HTML.as_bytes());
        }
        ("GET", "/styles.css") => {
            send_response(&mut stream, "200 OK", "text/css; charset=utf-8", STYLES_CSS.as_bytes());
        }
        ("GET", "/app.js") => {
            send_response(&mut stream, "200 OK", "application/javascript; charset=utf-8", APP_JS.as_bytes());
        }
        ("GET", "/assets/kiln-logo.svg") => {
            send_response(&mut stream, "200 OK", "image/svg+xml", KILN_LOGO.as_bytes());
        }
        ("GET", "/api/overview") => {
            let payload = build_overview_json(&cfg);
            send_response(&mut stream, "200 OK", "application/json; charset=utf-8", payload.as_bytes());
        }
        ("GET", "/api/hackathon") => {
            let payload = build_hackathon_json(&cfg);
            send_response(&mut stream, "200 OK", "application/json; charset=utf-8", payload.as_bytes());
        }
        ("GET", "/api/profile") => {
            let p_path = profile_path(&cfg);
            let exists = p_path.exists();
            let raw = read_to_string_opt(&p_path);
            let profile_json = redact_profile_json(&raw);
            let sonar_set = env_var_set(&cfg, "SONAR_TOKEN");
            let llm_set = env_var_set(&cfg, "LLM_API_KEY");
            let home_docs = env::var("USERPROFILE")
                .or_else(|_| env::var("HOME"))
                .map(|h| PathBuf::from(h).join("Documents"))
                .unwrap_or_else(|_| cfg.crew_dir.join("runs"));
            let default_morning = home_docs.join("Kiln-Reports");
            let default_logs = home_docs.join("Kiln-Logs");
            let payload = format!(
                "{{\"onboarded\":{},\"sonarTokenSet\":{},\"llmApiKeySet\":{},\"profile\":{},\"defaultMorningDir\":\"{}\",\"defaultRunLogsDir\":\"{}\"}}",
                exists,
                sonar_set,
                llm_set,
                profile_json,
                json_escape(&default_morning.to_string_lossy()),
                json_escape(&default_logs.to_string_lossy())
            );
            send_response(&mut stream, "200 OK", "application/json; charset=utf-8", payload.as_bytes());
        }
        ("POST", "/api/profile") => {
            if let Some(tok) = extract_json_str(&body_str, "sonarToken") {
                upsert_env_key(&cfg, "SONAR_TOKEN", &tok);
            }
            if let Some(key) = extract_json_str(&body_str, "llmApiKey") {
                upsert_env_key(&cfg, "LLM_API_KEY", &key);
            }
            let runs_dir = cfg.crew_dir.join("runs");
            let _ = fs::create_dir_all(&runs_dir);
            let p_path = profile_path(&cfg);
            let existing_raw = read_to_string_opt(&p_path);
            let mut merged_profile = preserve_profile_secrets(&body_str, &existing_raw);
            for env_key in ["sonarToken", "llmApiKey"] {
                if let Some(stripped) = replace_json_str(&merged_profile, env_key, "") {
                    merged_profile = stripped;
                }
            }
            match fs::write(&p_path, merged_profile.as_bytes()) {
                Ok(_) => {
                    let synced = sync_local_dirs(&cfg, &merged_profile);
                    let synced_json: Vec<String> = synced.iter().map(|s| format!("\"{}\"", json_escape(s))).collect();
                    let resp = format!("{{\"saved\":true,\"synced\":[{}]}}", synced_json.join(","));
                    send_response(&mut stream, "200 OK", "application/json; charset=utf-8", resp.as_bytes());
                }
                Err(e) => {
                    let resp = format!("{{\"saved\":false,\"error\":\"{}\"}}", json_escape(&e.to_string()));
                    send_response(&mut stream, "500 Internal Server Error", "application/json; charset=utf-8", resp.as_bytes());
                }
            }
        }
        ("POST", "/api/report/generate") => {
            match run_node_script(&cfg, &["-e", "import('./src/report.mjs').then(m => m.writeMorningReport())"]) {
                Ok(_) => {
                    let profile_raw = read_to_string_opt(&profile_path(&cfg));
                    let _ = sync_local_dirs(&cfg, &profile_raw);
                    let overview = build_overview_json(&cfg);
                    send_response(&mut stream, "200 OK", "application/json; charset=utf-8", overview.as_bytes());
                }
                Err(e) => {
                    let resp = format!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(&e));
                    send_response(&mut stream, "500 Internal Server Error", "application/json; charset=utf-8", resp.as_bytes());
                }
            }
        }
        ("POST", "/api/crew/start") => {
            let is_once = body_str.contains("\"once\":true") || body_str.contains("\"once\": true");
            let hours_val = extract_json_str(&body_str, "hours").unwrap_or_default();
            let mut cmd = Command::new("node");
            cmd.arg("src/main.mjs")
                .current_dir(&cfg.crew_dir)
                .env("KILN_NO_OPEN", "1")
                .env("KILN_NO_UI", "1");
            if is_once {
                cmd.env("RUN_ONCE", "1");
            }
            if let Ok(h) = hours_val.trim().parse::<f64>() {
                if h > 0.0 {
                    cmd.env("RUN_HOURS", format!("{:.4}", h));
                    if h < 1.0 {
                        cmd.env("ROUND_SLEEP_MS", "120000");
                    }
                }
            }
            match cmd.spawn() {
                Ok(child) => {
                    let resp = format!("{{\"started\":true,\"pid\":{},\"once\":{}}}", child.id(), is_once);
                    send_response(&mut stream, "200 OK", "application/json; charset=utf-8", resp.as_bytes());
                }
                Err(e) => {
                    let resp = format!("{{\"started\":false,\"error\":\"{}\"}}", json_escape(&e.to_string()));
                    send_response(&mut stream, "500 Internal Server Error", "application/json; charset=utf-8", resp.as_bytes());
                }
            }
        }
        ("POST", "/api/folder/open") => {
            let profile_raw = read_to_string_opt(&profile_path(&cfg));
            let target = extract_json_str(&profile_raw, "morningLogDir")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| cfg.crew_dir.join("runs"));
            let _ = fs::create_dir_all(&target);
            let mut opener = if cfg!(target_os = "windows") {
                let mut c = Command::new("C:\\Windows\\explorer.exe");
                c.arg(&target);
                c
            } else if cfg!(target_os = "macos") {
                let mut c = Command::new("/usr/bin/open");
                c.arg(&target);
                c
            } else {
                let mut c = Command::new("/usr/bin/xdg-open");
                c.arg(&target);
                c
            };
            match opener.spawn() {
                Ok(_) => {
                    let resp = format!("{{\"opened\":true,\"path\":\"{}\"}}", json_escape(&target.to_string_lossy()));
                    send_response(&mut stream, "200 OK", "application/json; charset=utf-8", resp.as_bytes());
                }
                Err(e) => {
                    let resp = format!("{{\"opened\":false,\"error\":\"{}\"}}", json_escape(&e.to_string()));
                    send_response(&mut stream, "500 Internal Server Error", "application/json; charset=utf-8", resp.as_bytes());
                }
            }
        }
        ("POST", "/api/runs/clear") => {
            match archive_and_clear_run(&cfg) {
                Ok(archived_id) => {
                    let id_json = archived_id
                        .map(|id| format!("\"{}\"", json_escape(&id)))
                        .unwrap_or_else(|| String::from("null"));
                    let resp = format!("{{\"cleared\":true,\"archivedId\":{}}}", id_json);
                    send_response(&mut stream, "200 OK", "application/json; charset=utf-8", resp.as_bytes());
                }
                Err(e) => {
                    let resp = format!("{{\"cleared\":false,\"error\":\"{}\"}}", json_escape(&e));
                    send_response(&mut stream, "500 Internal Server Error", "application/json; charset=utf-8", resp.as_bytes());
                }
            }
        }
        ("POST", "/api/report/send") => {
            let is_test = body_str.contains("\"test\":true") || body_str.contains("\"test\": true");
            let email = extract_json_str(&body_str, "email").unwrap_or_default();
            let mut args: Vec<&str> = vec!["src/notify.mjs"];
            if is_test {
                args.push("--test");
            }
            if !email.trim().is_empty() {
                args.push("--to");
                args.push(email.trim());
            }
            match run_node_script(&cfg, &args) {
                Ok(out) => send_response(&mut stream, "200 OK", "application/json; charset=utf-8", out.as_bytes()),
                Err(out) => send_response(&mut stream, "400 Bad Request", "application/json; charset=utf-8", out.as_bytes()),
            }
        }
        _ => {
            send_response(&mut stream, "404 Not Found", "application/json; charset=utf-8", b"{\"error\":\"not found\"}");
        }
    }
}

fn main() {
    let cfg = parse_args();
    let addr = format!("{}:{}", cfg.host, cfg.port);
    let listener = TcpListener::bind(&addr).expect("failed to bind Rust dashboard port");
    println!("Kiln Rust Dashboard listening on http://{} (crew: {})", addr, cfg.crew_dir.display());

    for stream in listener.incoming() {
        if let Ok(s) = stream {
            let c = cfg.clone();
            thread::spawn(move || handle_client(s, c));
        }
    }
}
