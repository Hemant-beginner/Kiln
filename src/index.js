#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { runTeam } from "./team.js";

// Load .env when present, so .env.example is a working starting point.
const envFile = path.resolve(process.cwd(), ".env");
if (fs.existsSync(envFile) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envFile);
}

const argv = process.argv.slice(2);

if (argv.includes("--help") || argv.includes("-h")) {
  console.log(`Omega workspace triage team

Usage:
  node src/index.js           run a fresh triage
  node src/index.js --resume  continue from the last saved checkpoint

Configuration comes from the environment; see .env.example.`);
  process.exit(0);
}

const resume = argv.includes("--resume");

try {
  const config = loadConfig();
  const { result } = await runTeam({ config, resume });
  if (result.status !== "succeeded") process.exitCode = 1;
} catch (error) {
  console.error(`triage failed: ${error.message}`);
  process.exitCode = 1;
}
