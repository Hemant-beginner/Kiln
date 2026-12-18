import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkpointEnvelope, createCheckpointStore } from "../src/checkpoint.js";

function makeStore() {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "triage-state-"));
  return { stateDir, store: createCheckpointStore({ stateDir }) };
}

test("load returns undefined before the first save", () => {
  const { stateDir, store } = makeStore();
  try {
    assert.equal(store.load(), undefined);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("save writes an envelope that load reads back", () => {
  const { stateDir, store } = makeStore();
  try {
    const checkpoint = { superstep: 2, phase: "after_superstep", completedNodeIds: ["start", "scan"] };
    store.save(checkpointEnvelope({ runId: "run-1", attempt: 1, checkpoint }));
    const loaded = store.load();
    assert.equal(loaded.runId, "run-1");
    assert.equal(loaded.sequence, 2);
    assert.deepEqual(loaded.workflowCheckpoint, checkpoint);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a second save replaces the first and clear removes the file", () => {
  const { stateDir, store } = makeStore();
  try {
    store.save(checkpointEnvelope({ runId: "run-1", checkpoint: { superstep: 1 } }));
    store.save(checkpointEnvelope({ runId: "run-1", checkpoint: { superstep: 3 } }));
    assert.equal(store.load().sequence, 3);
    store.clear();
    assert.equal(store.load(), undefined);
    store.clear();
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("checkpointEnvelope records the attempt and digest path", () => {
  const envelope = checkpointEnvelope({
    runId: "run-2",
    attempt: 4,
    digestPath: "digests/a.md",
    checkpoint: { superstep: 5, phase: "finished" }
  });
  assert.equal(envelope.attempt, 4);
  assert.equal(envelope.digestPath, "digests/a.md");
  assert.equal(envelope.phase, "finished");
});
