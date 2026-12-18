import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { paths } from "./config.mjs";

const empty = () => ({ startedAt: null, until: null, rounds: [], issues: {}, refused: {}, gate: { first: null, last: null, red: null } });

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Merge the saved state over the defaults, field by field. A shallow spread would
// let an older state.json that lacks, say, gate.red wipe the whole gate default.
// Arrays are replaced, never concatenated: rounds and issues are snapshots.
export function mergeState(defaults, saved) {
  if (!isObject(saved)) return saved === undefined ? defaults : saved;
  if (!isObject(defaults)) return saved;
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(saved)) {
    merged[key] = key in defaults ? mergeState(defaults[key], value) : value;
  }
  return merged;
}

export function loadState() {
  if (!existsSync(paths.state)) return empty();
  return mergeState(empty(), JSON.parse(readFileSync(paths.state, "utf8")));
}

export function saveState(state) {
  mkdirSync(dirname(paths.state), { recursive: true });
  writeFileSync(`${paths.state}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${paths.state}.tmp`, paths.state);
  return state;
}

export function updateIssue(state, key, patch) {
  state.issues[key] = { ...(state.issues[key] ?? {}), ...patch, updatedAt: new Date().toISOString() };
  return state.issues[key];
}

export function issueStatus(state, key) {
  return state.issues[key]?.status ?? "open";
}

// An issue is off the table for the rest of the night once it has any of these.
export const DONE_STATUSES = ["fixed", "reverted", "refused_policy", "refused_agent", "refused_change", "fixed_unverified"];
