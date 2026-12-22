#!/usr/bin/env bash
# Prove the crew works before the night, with no SonarQube project, no Tirion
# session and no model account.
#
#   ./crew/scripts/self-test.sh          # everything
#   ./crew/scripts/self-test.sh round    # one scenario
#
# It builds a throwaway repository in a temp folder, points the crew at stand-ins
# for SonarQube, Tirion and the model (harness/), and runs the real crew code:
# the real Omega runtime, the real refusal policy, the real git commits, the real
# checkpoint and resume. Nothing here touches your repository or your accounts.
#
# What it proves, in order:
#   1. one full round: triage, order, edit, review, checks, commit, gate, keep
#   2. the policy refuses six kinds of issue before anything is picked
#   3. the change gate refuses six kinds of edit and puts the tree back
#   4. a red gate reverts the commit instead of keeping it
#   5. the pull-the-plug test resumes from the checkpoint
#   6. the target audit, the report checker and the gate drill run
#   7. verify-run refuses a log that is too short, as it should
#   8. the six-hour window closes the run by itself, and the log says so
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
HARNESS="$ROOT/harness"
WORK="${WORK:-$(mktemp -d)}"
REPO="$WORK/repo"
BIN="$WORK/bin"
SONAR_PORT="${SONAR_PORT:-8799}"
MODEL_PORT="${MODEL_PORT:-8800}"
ONLY="${1:-all}"

PASS=0
FAIL=0
pass() { echo "  PASS  $*"; PASS=$((PASS + 1)); }
fail() { echo "  FAIL  $*"; FAIL=$((FAIL + 1)); }
say()  { echo; echo "== $*"; }

for tool in node git npm; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing $tool"; exit 2; }
done
[[ -d "$ROOT/crew/node_modules" ]] || { echo "run npm install --prefix crew first"; exit 2; }

# ---------------------------------------------------------------- the fake repo
build_repo() {
  rm -rf "$WORK"; mkdir -p "$REPO/lib" "$REPO/test" "$BIN"
  ln -s "$ROOT/crew" "$REPO/crew"

  cat > "$REPO/package.json" <<'JSON'
{ "name": "fake-target", "private": true, "type": "module", "scripts": { "test": "node test/basic.test.js" } }
JSON
  cat > "$REPO/lib/read.js" <<'JS'
export function readPort(value) {
  return parseInt(value);
}

export function readHost(value) {
  if (value == null) return "localhost";
  return String(value);
}
JS
  cat > "$REPO/lib/auth.js" <<'JS'
const API_KEY = "sk-test-not-a-real-key";

export function authHeader() {
  return { authorization: API_KEY };
}
JS
  cat > "$REPO/lib/util.js" <<'JS'
import { readHost } from "./read.js";

export function label(value) {
  return `host:${readHost(value)}`;
}
JS
  cat > "$REPO/lib/queue.js" <<'JS'
export function take(queue) {
  return queue.shift();
}
JS
  cat > "$REPO/test/basic.test.js" <<'JS'
import assert from "node:assert/strict";
import { readPort } from "../lib/read.js";

assert.equal(readPort("8080"), 8080);
console.log("ok");
JS
  cat > "$REPO/.gitignore" <<'TXT'
runs/
crew
node_modules/
TXT

  # On Windows the stand-in is run as a script through TIRION_BIN (set in
  # crew_env), because a file with no extension cannot be executed there.
  cat > "$BIN/tirion" <<EOF
#!/usr/bin/env bash
exec node "$HARNESS/fake-tirion.mjs" "\$@"
EOF
  chmod +x "$BIN/tirion"

  git -C "$REPO" init -q -b main
  git -C "$REPO" config user.email "crew@example.com"
  git -C "$REPO" config user.name "Night Shift crew"
  git -C "$REPO" add -A
  git -C "$REPO" commit -qm "initial: the target repository"
  git init --bare -q "$WORK/origin.git"
  git -C "$REPO" remote add origin "$WORK/origin.git"
  git -C "$REPO" push -q -u origin main
  BASE_SHA="$(git -C "$REPO" rev-parse HEAD)"
}

reset_repo() {
  git -C "$REPO" reset -q --hard "$BASE_SHA"
  git -C "$REPO" clean -qfd
  git -C "$REPO" push -q -f origin main
  rm -rf "$REPO/runs"
}

# ------------------------------------------------------------------- the servers
start_model() {
  PORT="$MODEL_PORT" node "$HARNESS/fake-model.mjs" > "$WORK/model.log" 2>&1 &
  MODEL_PID=$!
  for _ in $(seq 1 50); do grep -q "up on" "$WORK/model.log" 2>/dev/null && return; sleep 0.2; done
  echo "the model stand-in did not start: $(cat "$WORK/model.log")"; exit 2
}

start_sonar() {
  stop_sonar
  PORT="$SONAR_PORT" REPO_DIR="$REPO" ISSUES_FILE="$HARNESS/issues.json" \
    RED_ON_SUBJECT="${1:-}" CLOSES_ON_FIX="AZ-7" \
    node "$HARNESS/fake-sonar.mjs" > "$WORK/sonar.log" 2>&1 &
  SONAR_PID=$!
  for _ in $(seq 1 50); do grep -q "up on" "$WORK/sonar.log" 2>/dev/null && return; sleep 0.2; done
  echo "the sonar stand-in did not start: $(cat "$WORK/sonar.log")"; exit 2
}

stop_sonar() {
  if [[ -n "${SONAR_PID:-}" ]]; then kill "$SONAR_PID" 2>/dev/null; wait "$SONAR_PID" 2>/dev/null; SONAR_PID=""; fi
}

cleanup() {
  stop_sonar
  [[ -n "${MODEL_PID:-}" ]] && kill "$MODEL_PID" 2>/dev/null
  echo
  echo "work folder: $WORK (delete it when you are done)"
}
trap cleanup EXIT

# ------------------------------------------------------------------ crew runner
crew_env() {
  export REPO_DIR="$REPO"
  export SONAR_HOST="http://127.0.0.1:$SONAR_PORT"
  export SONAR_TOKEN="stub-token"
  export SONAR_PROJECT="acme_repo"
  export LLM_BASE_URL="http://127.0.0.1:$MODEL_PORT/v1"
  export LLM_MODEL="stub"
  export LLM_API_KEY="stub-key"
  export CHECK_CMDS="npm test"
  export TARGET_DIR="."
  export RUN_HOURS="6"
  export MAX_ROUNDS="1"
  export ROUND_SLEEP_MS="1000"
  export ANALYSIS_TIMEOUT_MS="8000"
  export COST_IN_PER_MTOK="0.10"
  export COST_OUT_PER_MTOK="0.50"
  export PATH="$BIN:$PATH"
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) export STANDIN_MARK="$(cygpath -w "$WORK/standin-used")" ;;
    *) export STANDIN_MARK="$WORK/standin-used" ;;
  esac
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) export TIRION_BIN="$(cygpath -w "$HARNESS/fake-tirion.mjs")" ;;
    *) export TIRION_BIN="$BIN/tirion" ;;
  esac
}

run_round() { # $1 label, $2... env assignments
  local label="$1"; shift
  ( cd "$REPO" && env "$@" node crew/src/main.mjs > "$WORK/$label.out" 2>&1 )
  local code=$?
  [[ "$code" -eq 0 ]] || { echo "  (the run exited $code; see $WORK/$label.out)"; tail -20 "$WORK/$label.out" | sed 's/^/    /'; }
  return $code
}

in_log() { grep -q -- "$2" "$REPO/runs/night-shift.log" 2>/dev/null && pass "$1" || fail "$1 (no '$2' in runs/night-shift.log)"; }
not_in_log() { grep -q -- "$2" "$REPO/runs/night-shift.log" 2>/dev/null && fail "$1 (found '$2')" || pass "$1"; }
in_file() { grep -q -- "$3" "$2" 2>/dev/null && pass "$1" || fail "$1 (no '$3' in ${2#$REPO/})"; }
count_refusals() { if [[ -f "$REPO/runs/refusals.jsonl" ]]; then grep -c -- "\"code\":\"$1\"" "$REPO/runs/refusals.jsonl" || true; else echo 0; fi; }

# --------------------------------------------------------------------- scenario 1
scenario_round() {
  say "1. one full round, happy path"
  reset_repo
  start_sonar ""
  run_round happy FAKE_TIRION_MODE=one
  in_log "triage ran and refused the unsafe issues" "scout.triage"
  in_log "a work order was written" "scout.order issue=AZ-7"
  in_log "Tirion was called headless" "fixer.tirion.start"
  [[ -s "$WORK/standin-used" ]] && pass "the Tirion stand-in answered" || fail "the real Tirion was called instead of the stand-in"
  in_log "the change passed review" "fixer.review"
  in_log "the checks passed" "fixer.checks checks=npm test:true all=true"
  in_log "the fix was committed" "fixer.commit issue=AZ-7"
  in_log "the gate was read" "gate.read status=OK"
  in_log "the gatekeeper kept it" "gate.keep issue=AZ-7 gate=OK issueStatus=closed"
  in_log "the round closed" "round.close issue=AZ-7"
  in_log "the report was written" "report.written"
  git -C "$REPO" log --format=%s -n 2 > "$WORK/git-subjects.txt"
  grep -q "^fix(lib/read.js)" "$WORK/git-subjects.txt" && pass "git log has the fix commit" || fail "git log has no fix commit"
  grep -q "Number.parseInt(value, 10)" "$REPO/lib/read.js" && pass "the fix is in the file" || fail "the fix is not in the file"
  [[ "$(count_refusals P01)" -ge 1 ]] && pass "the security finding was refused and recorded" || fail "no P01 refusal recorded"
  [[ "$(count_refusals P02)" -ge 1 ]] && pass "the behaviour-changing rule was refused" || fail "no P02 refusal recorded"
  [[ "$(count_refusals P06)" -ge 1 ]] && pass "the blocker bug was refused" || fail "no P06 refusal recorded"
  [[ "$(count_refusals P04)" -ge 1 ]] && pass "the test-file issue was refused" || fail "no P04 refusal recorded"
  [[ "$(count_refusals P05)" -ge 1 ]] && pass "the over-budget issue was refused" || fail "no P05 refusal recorded"
  grep -q "## What it refused" "$REPO/runs/morning-report.md" && pass "the morning report has a refusals section" || fail "the morning report has no refusals section"
  grep -q "1 fix kept" "$REPO/runs/morning-report.md" && pass "the report says one fix was kept" || fail "the report does not say one fix was kept"
  ( cd "$REPO" && node crew/scripts/verify-report.mjs > "$WORK/verify-report.out" 2>&1 )
  grep -q "^PASS" "$WORK/verify-report.out" && pass "every number in the report is backed by a file" || { fail "verify-report did not pass"; sed 's/^/    /' "$WORK/verify-report.out"; }
  ( cd "$REPO" && node crew/scripts/target-audit.mjs > "$WORK/audit.out" 2>&1 )
  grep -q "^PASS" "$WORK/audit.out" && pass "the target audit accepts this repository" || { fail "the target audit failed"; sed 's/^/    /' "$WORK/audit.out"; }
  ( cd "$REPO" && node crew/scripts/verify-run.mjs > "$WORK/verify-run.out" 2>&1 )
  grep -q "^FAIL" "$WORK/verify-run.out" && pass "verify-run refuses a log that is not six hours long, as it should" || fail "verify-run passed a log that is minutes long"
  stop_sonar
}

# --------------------------------------------------------------------- scenario 2
scenario_policy() {
  say "2. the policy, one issue at a time"
  reset_repo
  start_sonar ""
  ( cd "$REPO" && node crew/src/main.mjs > "$WORK/policy.out" 2>&1 )
  local rows
  rows=$(wc -l < "$REPO/runs/refusals.jsonl" 2>/dev/null || echo 0)
  [[ "$rows" -ge 6 ]] && pass "six refusals recorded in runs/refusals.jsonl" || fail "only $rows refusals recorded"
  node -e '
    const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map(JSON.parse);
    const want = { "AZ-1": "P01", "AZ-2": "P06", "AZ-3": "P02", "AZ-4": "P03", "AZ-5": "P05", "AZ-6": "P04" };
    const got = Object.fromEntries(rows.map((row) => [row.issueKey, row.code]));
    const wrong = Object.entries(want).filter(([key, code]) => got[key] !== code);
    if (wrong.length === 0) { console.log("ok"); } else { console.log(JSON.stringify(wrong)); process.exit(1); }
  ' "$REPO/runs/refusals.jsonl" > "$WORK/codes.out" 2>&1
  grep -q "^ok$" "$WORK/codes.out" && pass "each refused issue carries the right policy code" || { fail "policy codes do not match"; cat "$WORK/codes.out" | sed 's/^/    /'; }
  grep -q '"reason"' "$REPO/runs/refusals.jsonl" && pass "every refusal carries a reason a reviewer can read" || fail "a refusal has no reason"
  stop_sonar
}

# --------------------------------------------------------------------- scenario 3
scenario_changes() {
  say "3. the change gate refuses six kinds of edit"
  for pair in "multi:D01" "test:D02" "manifest:D03" "big:D04" "unexport:D05" "nothing:D06"; do
    local mode="${pair%%:*}" code="${pair##*:}"
    reset_repo
    start_sonar ""
    run_round "change-$mode" FAKE_TIRION_MODE="$mode" >/dev/null 2>&1
    in_log "$mode edit refused with $code" "fixer.refuse issue=AZ-7 code=$code"
    [[ "$(git -C "$REPO" log --format=%s -n 1)" = "initial: the target repository" ]] && pass "$mode edit left no commit" || fail "$mode edit left a commit behind"
    [[ -z $(git -C "$REPO" status --porcelain) ]] && pass "$mode edit left the tree clean" || fail "$mode edit left changes in the tree"
    grep -q "\"code\":\"$code\"" "$REPO/runs/refusals.jsonl" 2>/dev/null && pass "$mode refusal is in the refusal file" || fail "$mode refusal is missing from the refusal file"
    grep -qE "No fix landed tonight|0 fixes kept" "$REPO/runs/morning-report.md" && pass "$mode report says nothing was kept" || fail "$mode report does not say nothing was kept"
  done
  stop_sonar
}

# --------------------------------------------------------------------- scenario 4
scenario_red_gate() {
  say "4. a red gate reverts the commit"
  reset_repo
  start_sonar "fix("
  run_round red FAKE_TIRION_MODE=one
  in_log "the gate was read and was not OK" "gate.read status=ERROR"
  in_log "the gatekeeper reverted" "gate.revert issue=AZ-7"
  in_log "the report was written after the revert" "report.written"
  git -C "$REPO" log --format=%s -n 3 > "$WORK/git-subjects.txt"
  grep -q '^Revert "fix' "$WORK/git-subjects.txt" && pass "git log shows the revert" || fail "git log shows no revert"
  ! grep -q "Number.parseInt(value, 10)" "$REPO/lib/read.js" && pass "the refused fix is gone from the file" || fail "the fix is still in the file after the revert"
  grep -q "1 reverted" "$REPO/runs/morning-report.md" && pass "the report counts the revert" || fail "the report does not count the revert"
  ( cd "$REPO" && node crew/scripts/verify-report.mjs > "$WORK/verify-report-red.out" 2>&1 )
  grep -q "^PASS" "$WORK/verify-report-red.out" && pass "the report still checks out after a revert" || { fail "verify-report failed after the revert"; sed 's/^/    /' "$WORK/verify-report-red.out"; }
  stop_sonar
}

# --------------------------------------------------------------------- scenario 5
scenario_pluck() {
  say "5. pull the plug, start again, carry on"
  reset_repo
  start_sonar ""
  ( cd "$REPO" && HOLD_MS=20000 ./crew/scripts/pluck-test.sh > "$WORK/pluck.out" 2>&1 )
  grep -q "^PASS" "$WORK/pluck.out" && pass "pluck-test.sh resumed from the checkpoint" || { fail "pluck-test.sh did not resume"; tail -20 "$WORK/pluck.out" | sed 's/^/    /'; }
  in_log "the restart logged the checkpoint it found" "resume.detected"
  local next
  next=$(grep -o 'resume.detected.*next=[a-z]*' "$REPO/runs/night-shift.log" | tail -1)
  echo "        $next"
  grep -q "run.resumed" "$REPO/runs/night-shift.log" && pass "the second start knew it was a restart" || fail "the second start did not log run.resumed"
  stop_sonar
}

# --------------------------------------------------------------------- scenario 6
scenario_drill() {
  say "6. the gate drill"
  reset_repo
  start_sonar "chore(gate-drill)"
  ( cd "$REPO" && node crew/scripts/gate-drill.mjs --mode duplicate > "$WORK/drill.out" 2>&1 )
  grep -q "^PASS" "$WORK/drill.out" && pass "the drill proved the gate can fail a bad change and pass again after the revert" || { fail "the drill did not pass"; tail -20 "$WORK/drill.out" | sed 's/^/    /'; }
  stop_sonar
}

# --------------------------------------------------------------------- scenario 7
scenario_window() {
  say "7. the six-hour window closes the run by itself"
  reset_repo
  start_sonar ""
  run_round window RUN_HOURS=0.001 MAX_ROUNDS=5
  in_log "the run ended at the time limit" "run.ended"
  if tail -1 "$REPO/runs/night-shift.log" | grep -q "run.ended.*status=completed"; then
    pass "the ended line says the run completed"
  else
    fail "the ended line does not say status=completed"
  fi
  ( cd "$REPO" && node "$ROOT/crew/scripts/verify-run.mjs" runs/night-shift.log ) > "$WORK/vr.out" 2>&1
  grep -q "PASS: the run ended by itself" "$WORK/vr.out" && pass "verify-run accepts the ended line" || fail "verify-run did not accept the ended line"
  stop_sonar
}

# ------------------------------------------------------------------------- main
echo "Night Shift crew self-test"
echo "project  $ROOT"
echo "scratch  $WORK"
build_repo
start_model
crew_env

say "0. the fix regression checks"
( cd "$(dirname "$0")/.." && node scripts/fix-checks.mjs ) && pass "the fix regression checks" || fail "the fix regression checks"

case "$ONLY" in
  all) scenario_round; scenario_policy; scenario_changes; scenario_red_gate; scenario_pluck; scenario_drill; scenario_window ;;
  round) scenario_round ;;
  policy) scenario_policy ;;
  changes) scenario_changes ;;
  red) scenario_red_gate ;;
  pluck) scenario_pluck ;;
  drill) scenario_drill ;;
  window) scenario_window ;;
  *) echo "unknown scenario: $ONLY"; exit 2 ;;
esac

echo
if [[ "$FAIL" -eq 0 ]]; then
  echo "PASS: $PASS checks passed, nothing failed"
  exit 0
fi
echo "FAIL: $FAIL checks failed, $PASS passed"
exit 1
