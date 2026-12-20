import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "./config.mjs";

const useColor = () => process.env.FORCE_COLOR === "1" || (process.env.NO_COLOR !== "1" && Boolean(process.stdout.isTTY));

const ANSI = {
  reset: "\x1b[0m",
  dim: "\x1b[90m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  orange: "\x1b[38;5;208m",
  bold: "\x1b[1m"
};

function eventColor(event, flat) {
  if (event === "round.checkpoint") return ANSI.dim;
  if (event === "round.failed" || event === "gate.revert" || event.endsWith("spawn_failed") || event.endsWith("push.failed")) return ANSI.red;
  if (event === "fixer.refuse" || event === "scout.order.rejected") return ANSI.orange;
  if (event === "gate.keep" && flat.includes("still open")) return ANSI.yellow;
  if (event === "round.quiet" || event === "round.sleep" || event === "run.paused" || event === "resume.detected") return ANSI.yellow;
  if (event === "gate.keep" || event === "fixer.commit" || event === "run.ended" || (event === "fixer.checks" && flat.includes("all=true")) || (event === "round.end" && flat.includes("succeeded"))) return ANSI.green;
  if (event.startsWith("scout.") || event.startsWith("fixer.") || event.startsWith("gate.")) return ANSI.cyan;
  return ANSI.blue;
}

export function log(event, fields = {}) {
  const at = new Date().toISOString();
  const flat = Object.entries(fields)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}=${String(value).replace(/\s+/g, " ").slice(0, 400)}`)
    .join(" ");
  const line = `${at} ${event}${flat ? ` ${flat}` : ""}`;
  mkdirSync(dirname(paths.log), { recursive: true });
  appendFileSync(paths.log, `${line}\n`);
  appendFileSync(paths.jsonl, `${JSON.stringify({ at, event, ...fields })}\n`);
  if (useColor()) {
    const color = eventColor(event, flat);
    console.log(`${ANSI.dim}${at}${ANSI.reset} ${color}${ANSI.bold}${event}${ANSI.reset}${flat ? ` ${color}${flat}${ANSI.reset}` : ""}`);
  } else {
    console.log(line);
  }
  return line;
}

// One refusal, in its own file, so it can be counted without parsing prose.
export function refuse(record) {
  mkdirSync(dirname(paths.refusals), { recursive: true });
  const row = { at: new Date().toISOString(), ...record };
  appendFileSync(paths.refusals, `${JSON.stringify(row)}\n`);
  return row;
}
