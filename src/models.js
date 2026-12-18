import { liveOrScripted } from "@future-agi/omega-core/testing";
import { rankFindings, renderDigest } from "./triage.js";

const MAX_RANKED = 20;

/**
 * Builds the two agents' model providers.
 *
 * Without `OMEGA_LIVE_MODEL` each provider is a deterministic, keyless
 * function model so the team runs offline. With it, `liveOrScripted` returns
 * the real vendor model instead and the same agent code runs live.
 *
 * @param {NodeJS.ProcessEnv} [env]
 */
export function createModels(env = process.env) {
  const scanner = liveOrScripted({
    env,
    scripted: { id: "scanner-offline", turns: [scannerTurn] }
  });
  const prioritizer = liveOrScripted({
    env,
    scripted: { id: "prioritizer-offline", turns: [prioritizerTurn] }
  });
  return { scanner, prioritizer };
}

/** Offline stand-in for the scanner agent: turns the scan JSON into a compact brief. */
function scannerTurn(request) {
  const scan = parseJsonObject(lastMessageText(request.messages));
  if (!scan || !Array.isArray(scan.markers)) {
    return JSON.stringify({ error: "scanner received no scan payload", ranked: [] });
  }

  const byKind = {};
  for (const marker of scan.markers) {
    byKind[marker.kind] = (byKind[marker.kind] ?? 0) + 1;
  }

  const ranked = rankFindings(scan)
    .slice(0, MAX_RANKED)
    .map(({ rank, file, score, reasons }) => ({ rank, file, score, reasons }));

  return JSON.stringify({
    root: scan.root,
    fileCount: scan.fileCount ?? 0,
    markerCount: scan.markers.length,
    byKind,
    largeFileCount: scan.largeFiles?.length ?? 0,
    ranked
  });
}

/** Offline stand-in for the prioritizer agent: renders the brief as Markdown. */
function prioritizerTurn(request) {
  const brief = parseJsonObject(lastMessageText(request.messages)) ?? {};
  return renderDigest({ brief });
}

/** Concatenates the text of a message whose content may be a string or content parts. */
export function messageText(message) {
  if (typeof message?.content === "string") return message.content;
  if (Array.isArray(message?.content)) {
    return message.content
      .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
      .join("");
  }
  return "";
}

/** Returns the text of the last non-empty message, which is where a step's input lands. */
export function lastMessageText(messages = []) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const text = messageText(messages[index]);
    if (text) return text;
  }
  return "";
}

/** Parses the first JSON object embedded in free text, or returns undefined. */
export function parseJsonObject(text) {
  if (typeof text !== "string") return undefined;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}
