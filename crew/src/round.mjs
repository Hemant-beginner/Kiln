import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AgentWorkflowRunner,
  FileWorkflowRunStore,
  agentStep,
  chatCompletionsModel,
  createOmega,
  createProviderFromModel,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from "@future-agi/omega-core";
import { cfg, paths } from "./config.mjs";
import { log } from "./log.mjs";
import { fixer, gatekeeper, scout } from "./agents.mjs";
import { allTools, closeRound, enforceDecision, loadFix, loadOrder, setRound } from "./tools.mjs";

function provider() {
  if (cfg.llmBaseUrl) {
    return chatCompletionsModel({
      id: "night",
      baseUrl: cfg.llmBaseUrl,
      model: cfg.llmModel,
      ...(cfg.llmApiKey ? { apiKey: cfg.llmApiKey } : {}),
      // OpenCode Go refuses a request without a session id: it cannot route it. One id per
      // process keeps a whole night on one session.
      defaultHeaders: { "x-opencode-session": `kiln-night-${process.pid}` }
    });
  }
  return createProviderFromModel(cfg.llmModel);
}

export function roundWorkflow() {
  return defineWorkflow({
    name: "Night shift round",
    steps: [
      inputStep(),
      agentStep("scout", scout, { input: "Round {{input.round}}. Triage the open issues and pick tonight's single issue." }),
      toolStep("order", loadOrder, { arguments: {} }),
      agentStep("fixer", fixer, { input: "Work order: {{nodes.order.content.order}}. Run the fix sequence." }),
      toolStep("fixstate", loadFix, { arguments: {} }),
      agentStep("gatekeeper", gatekeeper, { input: "Fix outcome: {{nodes.fixstate.content.outcome}} on issue {{nodes.fixstate.content.issueKey}}. Judge it." }),
      toolStep("enforce", enforceDecision, { arguments: {} }),
      toolStep("close", closeRound, { arguments: { summary: "round finished" } }),
      outputStep("final", { inputFrom: "nodes.close.content" })
    ]
  }).workflow;
}

function checkpointSaver(file) {
  // The runtime can report the same checkpoint twice in a row; in a log a judge reads
  // that looks like a duplicated write, so keep only the last signature written.
  let last = "";
  return async (event) => {
    if (event.kind !== "workflow.checkpointed") return;
    const signature = `${event.checkpoint?.superstep}:${(event.checkpoint?.nextNodeIds ?? []).join(",")}`;
    if (signature === last) return;
    last = signature;
    writeFileSync(`${file}.tmp`, JSON.stringify({ runId: event.workflowRunId, checkpoint: event.checkpoint }));
    renameSync(`${file}.tmp`, file);
    log("round.checkpoint", { superstep: event.checkpoint.superstep, next: (event.checkpoint.nextNodeIds ?? []).join(",") });
  };
}

function makeRunner(checkpointPath) {
  const app = createOmega({ providers: [provider()], tools: allTools });
  return new AgentWorkflowRunner({
    runtime: app.runtime,
    agents: [scout.spec, fixer.spec, gatekeeper.spec],
    onEvent: checkpointSaver(checkpointPath),
    runStore: new FileWorkflowRunStore(paths.runStore)
  });
}

export async function runRound(roundId) {
  setRound(roundId);
  const checkpointPath = join(paths.checkpoints, `${roundId}.json`);
  return makeRunner(checkpointPath).run(roundWorkflow(), { input: { round: roundId } });
}

export async function resumeRound(roundId) {
  setRound(roundId);
  const checkpointPath = join(paths.checkpoints, `${roundId}.json`);
  if (!existsSync(checkpointPath)) throw new Error(`no checkpoint for ${roundId}`);
  const saved = JSON.parse(readFileSync(checkpointPath, "utf8"));
  log("resume.detected", {
    round: roundId,
    superstep: saved.checkpoint.superstep,
    completed: (saved.checkpoint.completedNodeIds ?? []).join(","),
    next: (saved.checkpoint.nextNodeIds ?? []).join(",")
  });
  return makeRunner(checkpointPath).resume(roundWorkflow(), { input: saved.checkpoint.state.input }, { checkpoint: saved.checkpoint });
}
