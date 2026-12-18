// A stand-in for the model endpoint, for the self-test only. It speaks the
// OpenAI chat-completions shape and plays each agent's script, reading the real
// tool results the crew's tools returned, so the round is decided by the crew's
// own code (the refusal policy, the gate, the revert) and not by this file.
//
// Env: PORT (default 8800)
import { createServer } from "node:http";

const port = Number(process.env.PORT ?? 8800);

const toolCall = (name, args) => ({
  tool: name,
  args,
  message: {
    role: "assistant",
    content: null,
    tool_calls: [{ id: `call_${name}`, type: "function", function: { name, arguments: JSON.stringify(args) } }]
  }
});

const say = (text) => ({ text, message: { role: "assistant", content: text } });

const lastTool = (messages) => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "tool") return String(messages[index].content ?? "");
  }
  return "";
};

// The tool results are JSON, but whitespace is not guaranteed, so compare on a
// whitespace-free copy and read the FIRST status, which is the top-level one.
const flat = (text) => text.replace(/\s+/g, "");
const topStatus = (text) => /"status":"([A-Z]+)"/.exec(flat(text))?.[1] ?? "NONE";

function decide(body) {
  const offered = (body.tools ?? []).map((entry) => entry.function?.name).filter(Boolean);
  const messages = body.messages ?? [];
  const steps = messages.filter((message) => message.role === "assistant" && (message.tool_calls?.length ?? 0) > 0).length;
  const has = (name) => offered.includes(name);

  // Scout: triage, then pick the first accepted issue.
  if (has("triage_issues")) {
    if (steps === 0) return toolCall("triage_issues", {});
    if (steps === 1) {
      const triage = lastTool(messages);
      const accepted = [...triage.matchAll(/"key":\s*"([^"]+)"/g)].map((match) => match[1]);
      if (accepted.length === 0) return say("NO WORK TONIGHT: every open issue was refused by the policy.");
      return toolCall("choose_issue", {
        issueKey: accepted[0],
        rule: "javascript:S7773",
        file: "lib/read.js",
        why: "Prefer Number.parseInt over parseInt",
        instruction: "use Number.parseInt with an explicit radix",
        safety: "one line, no behaviour change"
      });
    }
    return say("Work order written.");
  }

  // Fixer: run Tirion, judge the change, run the checks, commit only if both pass.
  if (has("run_fixer")) {
    if (steps === 0) return toolCall("run_fixer", {});
    if (steps === 1) return toolCall("review_diff", {});
    if (steps === 2) {
      if (flat(lastTool(messages)).includes('"ok":false')) return say("The change was refused by review_diff. Nothing committed.");
      return toolCall("run_checks", {});
    }
    if (steps === 3) {
      if (flat(lastTool(messages)).includes('"ok":false')) return say("A check failed. Nothing committed.");
      return toolCall("commit_fix", { message: "fix(lib/read.js): parse the port with a radix" });
    }
    return say("Committed after the review and the checks.");
  }

  // Gatekeeper: keep only on a green gate, otherwise revert.
  if (has("check_gate")) {
    if (steps === 0) return toolCall("check_gate", {});
    if (steps === 1) {
      const status = topStatus(lastTool(messages));
      if (status === "OK") return toolCall("decide", { decision: "keep", reason: "the gate is OK on the new commit" });
      return toolCall("decide", { decision: "revert", reason: "the gate is not OK on the new commit" });
    }
    return say("Judged.");
  }

  return say("no tools offered");
}

createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
    const answer = decide(body);
    const base = { id: "stub", object: "chat.completion.chunk", created: 1, model: body.model ?? "stub" };

    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ...base,
        object: "chat.completion",
        choices: [{ index: 0, message: answer.message, finish_reason: answer.tool ? "tool_calls" : "stop" }]
      }));
      return;
    }

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    if (answer.tool) {
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: `call_${answer.tool}`, type: "function", function: { name: answer.tool, arguments: "" } }] }, finish_reason: null }] });
      send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(answer.args) } }] }, finish_reason: null }] });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] });
    } else {
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: answer.text }, finish_reason: null }] });
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    }
    res.write("data: [DONE]\n\n");
    res.end();
  });
}).listen(port, () => console.log(`fake model up on ${port}`));
