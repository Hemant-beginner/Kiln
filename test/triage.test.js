import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { rankFindings, renderDigest, scanWorkspace } from "../src/triage.js";

function makeWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "triage-scan-"));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "a.js"), "// TODO: first\nconst value = 1; // FIXME later\n");
  fs.writeFileSync(path.join(root, "src", "big.txt"), "x".repeat(4096));
  fs.mkdirSync(path.join(root, "node_modules"));
  fs.writeFileSync(path.join(root, "node_modules", "ignored.js"), "// TODO ignored\n");
  return root;
}

test("scanWorkspace collects markers, large files and skips excluded folders", () => {
  const root = makeWorkspace();
  try {
    const scan = scanWorkspace({ root, maxFileBytes: 1024, exclude: ["node_modules"] });
    assert.equal(scan.fileCount, 2);
    assert.deepEqual(scan.markers.map((marker) => marker.kind).sort(), ["FIXME", "TODO"]);
    assert.equal(scan.markers.find((marker) => marker.kind === "TODO").line, 1);
    assert.equal(scan.largeFiles.length, 1);
    assert.equal(scan.largeFiles[0].path, path.join("src", "big.txt"));
    assert.equal(scan.truncated, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scanWorkspace stops at maxFiles", () => {
  const root = makeWorkspace();
  try {
    const scan = scanWorkspace({ root, maxFiles: 1, exclude: ["node_modules"] });
    assert.equal(scan.fileCount, 1);
    assert.equal(scan.truncated, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rankFindings scores markers by kind and puts the worst file first", () => {
  const ranked = rankFindings({
    markers: [
      { file: "b.js", kind: "TODO" },
      { file: "a.js", kind: "FIXME" },
      { file: "a.js", kind: "FIXME" }
    ],
    largeFiles: [{ path: "c.txt", bytes: 2048 }]
  });
  assert.deepEqual(ranked.map((entry) => entry.file), ["a.js", "b.js", "c.txt"]);
  assert.equal(ranked[0].rank, 1);
  assert.equal(ranked[0].markerCount, 2);
  assert.match(ranked[0].reasons[0], /FIXME x2/);
});

test("renderDigest renders the priority table and marker mix", () => {
  const digest = renderDigest({
    generatedAt: "2026-01-01T00:00:00.000Z",
    brief: {
      root: "/tmp/work",
      fileCount: 3,
      markerCount: 2,
      largeFileCount: 1,
      byKind: { FIXME: 1, TODO: 1 },
      ranked: [{ rank: 1, file: "src/a.js", score: 25, reasons: ["2 marker(s): FIXME x1, TODO x1"] }]
    }
  });
  assert.match(digest, /# Workspace triage digest/);
  assert.match(digest, /Root: `\/tmp\/work`/);
  assert.match(digest, /\| 1 \| `src\/a\.js` \| 25 \|/);
  assert.match(digest, /- TODO: 1/);
});

test("renderDigest handles an empty brief", () => {
  const digest = renderDigest({ brief: {} });
  assert.match(digest, /No findings: the workspace is clean\./);
  assert.match(digest, /No TODO\/FIXME\/HACK\/XXX markers\./);
});
