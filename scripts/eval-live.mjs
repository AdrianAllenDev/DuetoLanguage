// Opt-in live evaluation of the eight labelled adverts. Makes up to eight
// OpenAI requests (one per advert, no retries).
//
//   OPENAI_API_KEY=... DUETO_OPENAI_MODEL=... npm run eval:live
//
// Only the runtime inputs are submitted. Labels are read after the last
// request has finished and are used solely for the comparison below.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileFile, createOpenAIProvider, formatDiagnostics, loadModule, readLiveConfiguration } from "../dist/src/index.js";

const root = new URL("../", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));

const live = readLiveConfiguration();
if (!live.ok) {
  console.error(`Configuration error: ${live.message}.\nNo request was made.`);
  process.exit(2);
}

const compiled = compileFile(fileURLToPath(new URL("examples/location.dueto", root)));
if (!compiled.ok) {
  console.error(formatDiagnostics(compiled.diagnostics, compiled.source));
  process.exit(1);
}

const inputs = read("examples/corpus/location.inputs.json");
const ctx = { model: createOpenAIProvider() };
const loaded = await loadModule(compiled);
const outcomes = [];
try {
  for (const { id, advert } of inputs) {
    outcomes.push({ id, advert, result: await loaded.exports.assessLocation(advert, ctx) });
  }
} finally {
  loaded.dispose();
}

const labels = read("examples/corpus/location.labels.json");
let matches = 0;
let mismatches = 0;
let errors = 0;
console.log(`Live evaluation: model ${live.config.model}, ${outcomes.length} requests\n`);
for (const { id, advert, result } of outcomes) {
  const expected = labels[id].expected;
  let verdict;
  let actual;
  let quote = "-";
  if (!result.ok) {
    errors++;
    verdict = "ERROR";
    actual = `${result.error.code}: ${result.error.message}`;
  } else {
    actual = result.value.tag;
    if (result.value.quote) quote = `${JSON.stringify(result.value.quote.text)} [${result.value.quote.start}, ${result.value.quote.end})`;
    if (actual === expected) {
      matches++;
      verdict = "MATCH";
    } else {
      mismatches++;
      verdict = "MISMATCH";
    }
  }
  console.log(`${verdict.padEnd(8)} ${id}`);
  console.log(`         advert:   ${advert}`);
  console.log(`         expected: ${expected}`);
  console.log(`         actual:   ${actual}`);
  console.log(`         quote:    ${quote}\n`);
}
console.log(`Exact matches: ${matches}/${outcomes.length}`);
console.log(`Mismatches: ${mismatches}`);
console.log(`Provider or validation errors: ${errors}`);
process.exit(matches === outcomes.length ? 0 : 1);
