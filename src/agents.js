import { agent } from "@future-agi/omega-sdk";

export const SCANNER_INSTRUCTIONS = `You are the scanner agent of a two-agent workspace triage team.
You receive the JSON result of a workspace scan: {root, fileCount, markers:[{file,line,kind,text}], largeFiles:[{path,bytes}], unreadable, truncated}.
Produce a compact JSON brief for the prioritizer agent with these fields:
- root, fileCount, markerCount, byKind (marker kind -> count), largeFileCount
- ranked: the files carrying markers or oversized bytes, highest score first, each {rank, file, score, reasons}
Score a file as 10 per marker plus a kind weight (FIXME 5, HACK 3, XXX 2, TODO 1), and 5 more when it is oversized.
Do not invent findings. Reply with the JSON object only.`;

export const PRIORITIZER_INSTRUCTIONS = `You are the prioritizer agent of a two-agent workspace triage team.
You receive the scanner's JSON brief: {root, fileCount, markerCount, byKind, largeFileCount, ranked}.
Turn it into a concise Markdown digest with:
- a title and a summary of the root, files scanned, markers and oversized files
- a priority table: rank, file, score, why
- a marker-mix section
- a closing note naming the team
Use only the facts in the brief and reply with Markdown only.`;

/**
 * Defines the two agents that hand work to each other in the workflow.
 *
 * @param {{ models: ReturnType<typeof import("./models.js").createModels>, scanTool: unknown }} options
 */
export function createAgents({ models, scanTool }) {
  const scanner = agent({
    name: "Scanner",
    instructions: SCANNER_INSTRUCTIONS,
    model: models.scanner.id,
    tools: [scanTool]
  });

  const prioritizer = agent({
    name: "Prioritizer",
    instructions: PRIORITIZER_INSTRUCTIONS,
    model: models.prioritizer.id
  });

  return { scanner, prioritizer };
}
