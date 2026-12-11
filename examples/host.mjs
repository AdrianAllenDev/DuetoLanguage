// How a Node service such as Ottertunity's backend would use a compiled Dueto
// module: import the generated functions, supply a context, and decide what to
// show from the plain-data result.
//
//   npm run --silent dueto -- build examples/location.dueto --out build/location.mjs
//   node examples/host.mjs                 # offline, replays recorded fixtures
//   node examples/host.mjs "Some advert"   # your own advert(s)
//   node examples/host.mjs --live "Some advert"   # one OpenAI request per advert
import { fileURLToPath } from "node:url";
import { createFixtureProvider, createOpenAIProvider } from "../dist/src/index.js";

let location;
try {
  location = await import("../build/location.mjs");
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
  console.error("build/location.mjs not found. Build it first:\n  npm run --silent dueto -- build examples/location.dueto --out build/location.mjs");
  process.exit(2);
}
const { assessLocation, displayLabel } = location;

const args = process.argv.slice(2);
const live = args.includes("--live");
const adverts = args.filter((arg) => arg !== "--live");

// The context is the only thing the host supplies to a `uses Model` function.
const ctx = {
  model: live
    ? createOpenAIProvider()
    : createFixtureProvider({ path: fileURLToPath(new URL("./location.fixtures.json", import.meta.url)) }),
};

/** Turn a Dueto result into what the job page would store and display. */
function toJobLocationView(result) {
  if (!result.ok) {
    // Operational failure: no verdict exists. Never shown as "needs checking".
    return {
      status: "assessment_failed",
      label: "Location could not be assessed",
      evidence: null,
      error: result.error,
    };
  }
  const decision = result.value;
  const label = displayLabel(decision); // pure Dueto function: no context needed
  switch (decision.tag) {
    case "Allowed":
      return { status: "eligible", label, evidence: decision.quote };
    case "Excluded":
      return { status: "not_eligible", label, evidence: decision.quote };
    case "Unclear":
      // A successful answer: the advert itself is ambiguous.
      return { status: "needs_review", label, evidence: null };
    default:
      // A variant added in Dueto that this host has not been taught yet.
      return { status: "needs_review", label, evidence: decision.quote ?? null };
  }
}

const inputs = adverts.length > 0
  ? adverts
  : [
      "Our HQ is in London. You may work from anywhere in Portugal.", // decisive
      "Remote. UK hours.", // successful, ambiguous
      "Fully remote, anywhere in the world.", // no recording: the failure path
    ];

for (const advert of inputs) {
  const result = await assessLocation(advert, ctx);
  console.log(JSON.stringify({ advert, ...toJobLocationView(result) }, null, 2));
}
