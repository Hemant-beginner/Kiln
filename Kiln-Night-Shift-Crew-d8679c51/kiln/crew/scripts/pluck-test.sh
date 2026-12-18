#!/usr/bin/env bash
# The pull-the-plug test, end to end. Run it from the repo root: ./crew/scripts/pluck-test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
LOG=runs/night-shift.log
HOLD_MS=${HOLD_MS:-120000}

echo "1. start the crew with a ${HOLD_MS}ms hold inside the fixer step"
DEMO_HOLD_MS="$HOLD_MS" node crew/src/main.mjs >/tmp/night-shift-run.log 2>&1 &
PID=$!

echo "2. wait for the fixer to be mid-work"
for _ in $(seq 1 180); do
  if grep -q "fixer.hold" "$LOG" 2>/dev/null; then break; fi
  sleep 1
done
if ! grep -q "fixer.hold" "$LOG"; then
  echo "the crew never reached the fixer step. Read runs/night-shift.log"
  kill -9 "$PID" 2>/dev/null || true
  exit 1
fi

echo "3. pull the plug on pid $PID"
kill -9 "$PID"
sleep 2
echo "   killed at $(date -u +%Y-%m-%dT%H:%M:%SZ)"

echo "4. start it again, no changes, no help"
node crew/src/main.mjs >/tmp/night-shift-run-2.log 2>&1 &
PID2=$!
for _ in $(seq 1 180); do
  if grep -q "resume.detected" "$LOG"; then break; fi
  sleep 1
done
sleep 5
kill -9 "$PID2" 2>/dev/null || true

echo "5. the proof"
grep -E "resume.detected|round.checkpoint" "$LOG" | tail -5 || true
if grep -q "resume.detected" "$LOG"; then
  echo "PASS: the restarted crew resumed from its checkpoint"
else
  echo "FAIL: no resume.detected line. The crew started over instead of carrying on."
  exit 1
fi
