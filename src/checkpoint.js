import fs from "node:fs";
import path from "node:path";

/**
 * Durable checkpoint envelope on disk.
 *
 * The workflow checkpoint itself is kept under `workflowCheckpoint`; the
 * surrounding fields let a restarted process find the same logical run and
 * report where it left off.
 *
 * @typedef {{
 *   version: number,
 *   runId: string,
 *   savedAt: string,
 *   sequence: number,
 *   phase: string,
 *   digestPath: string | null,
 *   workflowCheckpoint: unknown
 * }} CheckpointEnvelope
 */

/**
 * Crash-safe checkpoint store.
 *
 * Writes go to a temporary file next to the target and are renamed into place,
 * so a process that dies mid-write leaves the previous checkpoint intact
 * instead of a truncated JSON file.
 *
 * @param {{ stateDir: string, fileName?: string }} options
 */
export function createCheckpointStore({ stateDir, fileName = "checkpoint.json" }) {
  const filePath = path.join(stateDir, fileName);

  function load() {
    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }
    return JSON.parse(raw);
  }

  function save(envelope) {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(envelope, null, 2)}\n`);
    fs.renameSync(tmpPath, filePath);
    return envelope;
  }

  function clear() {
    try {
      fs.rmSync(filePath);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  return { filePath, load, save, clear };
}

/** Builds the envelope written after every workflow superstep. */
export function checkpointEnvelope({ runId, checkpoint, digestPath = null, attempt = 1 }) {
  return {
    version: 1,
    runId,
    attempt,
    savedAt: new Date().toISOString(),
    sequence: checkpoint?.superstep ?? 0,
    phase: checkpoint?.phase ?? "unknown",
    digestPath,
    workflowCheckpoint: checkpoint
  };
}
