import { spawn } from "node:child_process";
import { cfg } from "./config.mjs";
import { log } from "./log.mjs";

// The four variables Vortex reads in a job, so a headless turn is checked by
// SonarQube without anyone having to sign in on that machine.
function vortexEnv() {
  const env = {};
  if (process.env.TIRION_VORTEX_TOKEN) env.TIRION_VORTEX_TOKEN = process.env.TIRION_VORTEX_TOKEN;
  if (process.env.TIRION_VORTEX_CLOUD) env.TIRION_VORTEX_CLOUD = process.env.TIRION_VORTEX_CLOUD;
  if (process.env.TIRION_VORTEX_ORGANIZATION) env.TIRION_VORTEX_ORGANIZATION = process.env.TIRION_VORTEX_ORGANIZATION;
  if (process.env.TIRION_VORTEX_PROJECT) env.TIRION_VORTEX_PROJECT = process.env.TIRION_VORTEX_PROJECT;
  return env;
}

// usage is documented as usage.turn and usage.session, and the token field names
// have moved between releases, so read the first name that is a number.
function tokens(usage) {
  const scope = usage?.session ?? usage?.turn ?? usage ?? null;
  if (!scope || typeof scope !== "object") return { input: null, output: null };
  const pick = (...names) => {
    for (const name of names) {
      if (typeof scope[name] === "number") return scope[name];
    }
    return null;
  };
  return {
    input: pick("input_tokens", "inputTokens", "prompt_tokens", "promptTokens"),
    output: pick("output_tokens", "outputTokens", "completion_tokens", "completionTokens")
  };
}

export function estimateCost(inputTokens, outputTokens) {
  if (inputTokens === null && outputTokens === null) return null;
  const cost = ((inputTokens ?? 0) / 1e6) * cfg.costInPerMTok + ((outputTokens ?? 0) / 1e6) * cfg.costOutPerMTok;
  return cfg.costInPerMTok || cfg.costOutPerMTok ? Number(cost.toFixed(4)) : null;
}

// One headless Tirion turn. The answer is stdout as a single result-json object.
export function runTirion(prompt, { cwd = cfg.repoDir, timeoutSec = cfg.tirionTimeoutSec, mode = "build" } = {}) {
  const args = ["--prompt", prompt, "--cd", cwd, "--mode", mode, "--format", "result-json", "--timeout", String(timeoutSec)];
  // TIRION_BIN lets the self-test point this at its stand-in; the default is the CLI on PATH.
  // A .mjs value runs under this node, because Windows cannot execute a script directly.
  const bin = process.env.TIRION_BIN || "tirion";
  const asScript = /\.m?js$/i.test(bin);
  log("fixer.tirion.start", { cwd, timeoutSec, mode, bin });
  return new Promise((resolve) => {
    const child = asScript
      ? spawn(process.execPath, [bin, ...args], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...vortexEnv() } })
      : spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...vortexEnv() } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const backstop = setTimeout(() => child.kill("SIGTERM"), (timeoutSec + 120) * 1000);
    child.on("error", (error) => {
      clearTimeout(backstop);
      log("fixer.tirion.spawn_failed", { error: String(error.message) });
      resolve({ ok: false, exitCode: -1, status: "spawn_failed", text: "", stderr: String(error.message), inputTokens: null, outputTokens: null, cost: null });
    });
    child.on("close", (code) => {
      clearTimeout(backstop);
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        parsed = null;
      }
      const status = parsed?.outcome?.status ?? (code === 0 ? "completed" : "failed");
      const text = (parsed?.final_text ?? stdout).trim();
      const counted = tokens(parsed?.usage);
      const cost = estimateCost(counted.input, counted.output);
      log("fixer.tirion.end", {
        exitCode: code,
        status,
        chars: text.length,
        tokensIn: counted.input,
        tokensOut: counted.output,
        costUsd: cost
      });
      resolve({
        ok: code === 0 && status === "completed",
        exitCode: code,
        status,
        text,
        stderr: stderr.slice(-4000),
        inputTokens: counted.input,
        outputTokens: counted.output,
        cost
      });
    });
  });
}
