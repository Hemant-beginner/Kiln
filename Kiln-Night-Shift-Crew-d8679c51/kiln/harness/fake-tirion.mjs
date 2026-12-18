// A stand-in for `tirion --prompt ... --format result-json`, for the self-test
// only. It edits the file named in the work order the way the chosen mode says,
// then prints the same result-json object a real headless turn prints.
//
// Env: FAKE_TIRION_MODE
//   one      the safe fix: parse the port with a radix            (should commit)
//   multi    touches three files                                 (should be refused, D01)
//   test     edits a test file                                   (should be refused, D02)
//   manifest bumps package.json                                   (should be refused, D03)
//   big      adds 200 lines                                      (should be refused, D04)
//   unexport removes an export                                   (should be refused, D05)
//   nothing  edits nothing                                       (should be refused, D06)
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const prompt = argv[argv.indexOf("--prompt") + 1] ?? "";
const mode = process.env.FAKE_TIRION_MODE ?? "one";
let file = (/^File: (.+)$/m.exec(prompt)?.[1] ?? "").trim();
// A Windows .cmd shim can mangle a multi-line argument, so fall back to the
// work order the crew wrote to disk before it called us.
if (!file && existsSync("runs/work-orders/current.json")) {
  try { file = JSON.parse(readFileSync("runs/work-orders/current.json", "utf8")).file ?? ""; } catch {}
}
if (process.env.STANDIN_MARK) appendFileSync(process.env.STANDIN_MARK, `${mode} file=${file || "(none)"} prompt=${prompt.length}\n`);

const edit = (path, change) => {
  if (!path || !existsSync(path)) return false;
  writeFileSync(path, change(readFileSync(path, "utf8")));
  return true;
};

let touched = [];
if (mode === "one") {
  // The order asks for Number.parseInt with a radix; parseInt(v, 10) would not clear S7773.
  if (edit(file, (text) => text.replace("parseInt(value)", "Number.parseInt(value, 10)"))) touched.push(file);
} else if (mode === "multi") {
  for (const path of [file, "lib/auth.js", "package.json"]) {
    if (edit(path, (text) => `${text}\n// touched by the fix\n`)) touched.push(path);
  }
} else if (mode === "test") {
  if (edit("test/basic.test.js", (text) => `${text}\n// the fix edited a test\n`)) touched.push("test/basic.test.js");
} else if (mode === "manifest") {
  if (edit("package.json", (text) => text.replace('"private": true', '"private": true, "version": "9.9.9"'))) touched.push("package.json");
} else if (mode === "big") {
  if (edit(file, (text) => `${text}\n${Array.from({ length: 200 }, (_, index) => `// padding line ${index}`).join("\n")}\n`)) touched.push(file);
} else if (mode === "unexport") {
  if (edit(file, (text) => text.replace("export function readPort", "function readPort"))) touched.push(file);
} else if (mode === "nothing") {
  touched = [];
}

const answer = mode === "nothing"
  ? "I could not make a change that clears this issue without touching behaviour, so I changed nothing."
  : `Changed ${touched.join(", ")}. Ran the checks: they pass.`;

process.stdout.write(JSON.stringify({
  final_text: answer,
  outcome: { status: "completed" },
  usage: { session: { input_tokens: 1800, output_tokens: 120 } }
}));
process.stdout.write("\n");
process.exit(0);
