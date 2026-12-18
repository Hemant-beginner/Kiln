import fs from "node:fs";
import path from "node:path";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

/**
 * Creates an append-only JSONL run log in `runsDir`.
 *
 * Every line carries an ISO timestamp, the run id, the level and the event
 * name, so a run can be replayed or tailed while it is still going.
 *
 * @param {{ runsDir: string, runId: string, level?: string, echo?: boolean, now?: () => Date }} options
 */
export function createRunLogger({ runsDir, runId, level = "info", echo = true, now = () => new Date() }) {
  fs.mkdirSync(runsDir, { recursive: true });
  const stamp = fileStamp(now());
  const filePath = path.join(runsDir, `run-${stamp}-${runId}.jsonl`);
  const handle = fs.openSync(filePath, "a");
  const threshold = LEVELS[level] ?? LEVELS.info;
  let closed = false;

  function write(entryLevel, event, detail = {}) {
    if (closed) throw new Error("run log is already closed");
    const entry = { ts: now().toISOString(), runId, level: entryLevel, event, ...detail };
    fs.writeSync(handle, `${JSON.stringify(entry)}\n`);
    if (echo && (LEVELS[entryLevel] ?? 0) >= threshold) {
      const suffix = entry.message ? ` ${entry.message}` : "";
      console.log(`[${entry.ts}] ${entryLevel.toUpperCase()} ${event}${suffix}`);
    }
    return entry;
  }

  return {
    filePath,
    debug: (event, detail) => write("debug", event, detail),
    info: (event, detail) => write("info", event, detail),
    warn: (event, detail) => write("warn", event, detail),
    error: (event, detail) => write("error", event, detail),
    close() {
      if (closed) return;
      fs.closeSync(handle);
      closed = true;
    }
  };
}

/** Turns a date into a filename-safe timestamp, e.g. 2026-08-12T21-30-00-000Z. */
export function fileStamp(date) {
  return date.toISOString().replace(/[:.]/g, "-");
}
