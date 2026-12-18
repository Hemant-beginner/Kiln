import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "./config.mjs";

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
  console.log(line);
  return line;
}

// One refusal, in its own file, so it can be counted without parsing prose.
export function refuse(record) {
  mkdirSync(dirname(paths.refusals), { recursive: true });
  const row = { at: new Date().toISOString(), ...record };
  appendFileSync(paths.refusals, `${JSON.stringify(row)}\n`);
  return row;
}
