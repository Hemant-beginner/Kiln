import fs from "node:fs";
import path from "node:path";
import { tool } from "@future-agi/omega-sdk";
import { fileStamp } from "./logger.js";

const MARKER_PATTERN = /\b(TODO|FIXME|HACK|XXX)\b/g;
const KIND_WEIGHT = { FIXME: 5, HACK: 3, XXX: 2, TODO: 1 };
const MAX_MARKERS = 500;
const MAX_RANKED = 20;
const MAX_LINE_LENGTH = 160;
const MAX_REASON_ITEMS = 5;

/**
 * Walks a folder and collects TODO/FIXME/HACK/XXX markers and oversized files.
 *
 * Symlinks are not followed, excluded directory names are skipped at any depth,
 * and the walk stops after `maxFiles` files so one huge tree cannot hang a run.
 *
 * @param {{ root: string, maxFileBytes?: number, maxFiles?: number, exclude?: string[] }} options
 */
export function scanWorkspace({ root, maxFileBytes = 262_144, maxFiles = 5_000, exclude = [] }) {
  const excluded = new Set(exclude);
  const files = [];
  const markers = [];
  const largeFiles = [];
  const unreadable = [];
  const pending = [root];
  let truncated = false;

  while (pending.length > 0 && !truncated) {
    const directory = pending.shift();
    let entries;
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      unreadable.push({ path: directory, reason: error.code ?? error.message });
      continue;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));

    for (const entry of entries) {
      if (excluded.has(entry.name) || entry.isSymbolicLink()) continue;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        pending.push(absolutePath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= maxFiles) {
        truncated = true;
        break;
      }
      const relativePath = path.relative(root, absolutePath) || entry.name;
      let stats;
      try {
        stats = fs.statSync(absolutePath);
      } catch (error) {
        unreadable.push({ path: relativePath, reason: error.code ?? error.message });
        continue;
      }
      files.push({ path: relativePath, bytes: stats.size });
      if (stats.size > maxFileBytes) {
        largeFiles.push({ path: relativePath, bytes: stats.size });
        continue;
      }
      collectMarkers(absolutePath, relativePath, markers);
    }
  }

  return {
    root,
    scannedAt: new Date().toISOString(),
    fileCount: files.length,
    totalBytes: files.reduce((total, file) => total + file.bytes, 0),
    truncated,
    markers,
    largeFiles,
    unreadable
  };
}

function collectMarkers(absolutePath, relativePath, markers) {
  if (markers.length >= MAX_MARKERS) return;
  let text;
  try {
    text = fs.readFileSync(absolutePath, "utf8");
  } catch {
    return;
  }
  // A NUL byte means binary: skip it rather than emit noise.
  if (text.includes("\u0000")) return;

  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length && markers.length < MAX_MARKERS; index += 1) {
    const line = lines[index];
    for (const match of line.matchAll(MARKER_PATTERN)) {
      markers.push({
        file: relativePath,
        line: index + 1,
        kind: match[1],
        text: line.trim().slice(0, MAX_LINE_LENGTH)
      });
    }
  }
}

/**
 * Scores the files that carry markers or are oversized, highest first.
 *
 * @param {{ markers?: Array<{file: string, kind: string}>, largeFiles?: Array<{path: string, bytes: number}> }} scan
 */
export function rankFindings(scan) {
  const byFile = new Map();

  function entryFor(file) {
    if (!byFile.has(file)) {
      byFile.set(file, { file, markerCount: 0, kinds: {}, largeBytes: 0, score: 0 });
    }
    return byFile.get(file);
  }

  for (const marker of scan.markers ?? []) {
    const entry = entryFor(marker.file);
    entry.markerCount += 1;
    entry.kinds[marker.kind] = (entry.kinds[marker.kind] ?? 0) + 1;
    entry.score += 10 + (KIND_WEIGHT[marker.kind] ?? 1);
  }

  for (const large of scan.largeFiles ?? []) {
    const entry = entryFor(large.path);
    entry.largeBytes = large.bytes;
    entry.score += 5;
  }

  return [...byFile.values()]
    .map((entry) => ({ ...entry, reasons: describeReasons(entry) }))
    .sort((left, right) => right.score - left.score || left.file.localeCompare(right.file))
    .map((entry, index) => ({ rank: index + 1, ...entry }));
}

function describeReasons(entry) {
  const reasons = [];
  if (entry.markerCount > 0) {
    const kinds = Object.entries(entry.kinds)
      .map(([kind, count]) => `${kind} x${count}`)
      .join(", ");
    reasons.push(`${entry.markerCount} marker(s): ${kinds}`);
  }
  if (entry.largeBytes > 0) reasons.push(`oversized (${entry.largeBytes} bytes)`);
  return reasons;
}

/**
 * Renders the Markdown digest from the scanner's brief.
 *
 * @param {{ brief: Record<string, any>, generatedAt?: string }} options
 */
export function renderDigest({ brief, generatedAt = new Date().toISOString() }) {
  const ranked = Array.isArray(brief.ranked) ? brief.ranked.slice(0, MAX_RANKED) : [];
  const byKind = brief.byKind ?? {};
  const kinds = Object.keys(byKind).sort((a, b) => a.localeCompare(b));
  const lines = [
    "# Workspace triage digest",
    "",
    `- Root: \`${brief.root ?? "."}\``,
    `- Generated: ${generatedAt}`,
    `- Files scanned: ${brief.fileCount ?? 0}`,
    `- Markers found: ${brief.markerCount ?? 0}`,
    `- Oversized files: ${brief.largeFileCount ?? 0}`,
    "",
    "## Priority queue",
    ""
  ];

  if (ranked.length === 0) {
    lines.push("No findings: the workspace is clean.");
  } else {
    lines.push("| Rank | File | Score | Why |", "| ---: | --- | ---: | --- |");
    for (const entry of ranked) {
      const reasons = (entry.reasons ?? []).slice(0, MAX_REASON_ITEMS).join("; ");
      lines.push(`| ${entry.rank} | \`${entry.file}\` | ${entry.score} | ${reasons} |`);
    }
  }

  lines.push("", "## Marker mix", "");
  if (kinds.length === 0) {
    lines.push("No TODO/FIXME/HACK/XXX markers.");
  } else {
    for (const kind of kinds) lines.push(`- ${kind}: ${byKind[kind]}`);
  }
  lines.push("", "---", "", "_Written by the Omega triage team (scanner -> prioritizer)._", "");
  return lines.join("\n");
}

/**
 * Builds the tools the two agents and the workflow call.
 *
 * @param {ReturnType<import("./config.js").loadConfig>} config
 * @param {ReturnType<import("./logger.js").createRunLogger>} logger
 */
export function createTriageTools(config, logger) {
  const state = { digestPath: null };

  const scanTool = tool({
    name: "scan_workspace",
    description: "Walk a folder and return file sizes, TODO/FIXME/HACK/XXX markers and unreadable paths.",
    inputSchema: { root: "string" },
    execute: async ({ root }) => {
      const resolvedRoot = path.resolve(config.root, root ?? ".");
      logger.info("tool.scan.started", { root: resolvedRoot });
      const scan = scanWorkspace({
        root: resolvedRoot,
        maxFileBytes: config.maxFileBytes,
        maxFiles: config.maxFiles,
        exclude: config.exclude
      });
      logger.info("tool.scan.finished", {
        root: resolvedRoot,
        fileCount: scan.fileCount,
        markerCount: scan.markers.length,
        largeFileCount: scan.largeFiles.length,
        truncated: scan.truncated
      });
      return scan;
    }
  });

  const saveDigestTool = tool({
    name: "save_digest",
    description: "Write the triage digest to a timestamped Markdown file under the digests folder.",
    inputSchema: { digest: "string", root: "string" },
    execute: async ({ digest, root }) => {
      const text = typeof digest === "string" ? digest : JSON.stringify(digest, null, 2);
      fs.mkdirSync(config.digestsDir, { recursive: true });
      const filePath = path.join(config.digestsDir, `triage-${fileStamp(new Date())}.md`);
      fs.writeFileSync(filePath, `${text.trim()}\n`);
      state.digestPath = filePath;
      logger.info("digest.written", { path: filePath, bytes: Buffer.byteLength(text) });
      return { path: filePath, root };
    }
  });

  return { scanTool, saveDigestTool, state };
}
