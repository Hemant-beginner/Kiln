import path from "node:path";
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  toolStep
} from "@future-agi/omega-core";
import { FileMemoryStore } from "@future-agi/omega-memory";
import { createAgents } from "./agents.js";
import { checkpointEnvelope, createCheckpointStore } from "./checkpoint.js";
import { createRunLogger, fileStamp } from "./logger.js";
import { createModels } from "./models.js";
import { createTriageTools } from "./triage.js";

/**
 * The team's workflow: scan the workspace, let the scanner agent brief the
 * prioritizer agent, then persist the digest. Each step is a durable node.
 */
export function buildWorkflow({ agents, scanTool, saveDigestTool }) {
  return defineWorkflow({
    name: "nightly-workspace-triage",
    steps: [
      inputStep("start"),
      toolStep("scan", scanTool, { arguments: { root: "{{input.root}}" } }),
      agentStep("scanner", agents.scanner, { inputFrom: "nodes.scan.content" }),
      agentStep("prioritizer", agents.prioritizer, { inputFrom: "nodes.scanner.content" }),
      toolStep("save", saveDigestTool, {
        arguments: {
          digest: "{{nodes.prioritizer.content}}",
          root: "{{input.root}}"
        }
      }),
      outputStep("done")
    ]
  });
}

/**
 * Runs (or resumes) the two-agent triage team.
 *
 * @param {{ config: ReturnType<import("./config.js").loadConfig>, resume?: boolean, env?: NodeJS.ProcessEnv }} options
 */
export async function runTeam({ config, resume = false, env = process.env }) {
  const checkpointStore = createCheckpointStore({ stateDir: config.stateDir });
  const previous = resume ? checkpointStore.load() : undefined;
  if (resume && !previous) {
    throw new Error(`No checkpoint found in ${config.stateDir}; run without --resume first.`);
  }
  if (!resume) checkpointStore.clear();

  const attempt = previous ? (previous.attempt ?? 1) + 1 : 1;
  const runId = previous?.runId ?? `triage-${fileStamp(new Date())}`;
  const logger = createRunLogger({ runsDir: config.runsDir, runId, level: config.logLevel });

  logger.info("run.started", {
    mode: resume ? "resume" : "fresh",
    attempt,
    root: config.root,
    resumedFromSuperstep: previous?.sequence ?? null
  });

  try {
    const models = createModels(env);
    const { scanTool, saveDigestTool, state } = createTriageTools(config, logger);
    const agents = createAgents({ models, scanTool });
    const workflow = buildWorkflow({ agents, scanTool, saveDigestTool });

    const providers = new ProviderRegistry().register(models.scanner).register(models.prioritizer);
    const tools = new ToolRegistry().register(scanTool).register(saveDigestTool);
    const runtime = new OmegaRuntime({
      providers,
      tools,
      memory: new FileMemoryStore(path.join(config.stateDir, "memory.json"))
    });

    const crashAfter = readCrashAfter(env);
    const runner = new AgentWorkflowRunner({
      runtime,
      agents: workflow.agents.map((entry) => entry.spec),
      journal: {
        store: new FileOmegaDurableTaskJournalStore(path.join(config.stateDir, "journal.jsonl")),
        runId
      },
      onEvent: (event) =>
        logger.info(event.kind, {
          nodeId: event.nodeId,
          superstep: event.superstep,
          attempt: event.attempt,
          error: event.error?.message
        }),
      onCheckpoint: async (checkpoint) => {
        checkpointStore.save(
          checkpointEnvelope({ runId, attempt, checkpoint, digestPath: state.digestPath })
        );
        logger.info("checkpoint.saved", {
          superstep: checkpoint.superstep,
          phase: checkpoint.phase,
          attempt
        });
        if (crashAfter !== undefined && checkpoint.phase !== "finished" && checkpoint.superstep >= crashAfter) {
          logger.warn("run.simulated_crash", { afterSuperstep: crashAfter });
          logger.close();
          process.exit(7);
        }
      }
    });

    const input = { root: config.root };
    const result = resume
      ? await runner.resume(workflow.workflow, input, { checkpoint: previous.workflowCheckpoint, runId })
      : await runner.run(workflow.workflow, input);

    logger.info("run.finished", { status: result.status, digestPath: state.digestPath });
    if (result.status !== "succeeded") {
      logger.error("run.failed", { error: result.output?.error ?? "unknown error" });
    }
    return { result, logger, checkpointStore, digestPath: state.digestPath };
  } catch (error) {
    logger.error("run.crashed", { message: error.message });
    throw error;
  } finally {
    logger.close();
  }
}

function readCrashAfter(env) {
  const raw = env.TRIAGE_CRASH_AFTER_SUPERSTEP;
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`TRIAGE_CRASH_AFTER_SUPERSTEP must be a non-negative integer, got ${JSON.stringify(raw)}`);
  }
  return value;
}
