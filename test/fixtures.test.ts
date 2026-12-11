import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, before, test } from "node:test";
import { compileFile, createFixtureProvider, fingerprintRequest, writeModule } from "../src/index.js";
import { LOCATION, ROOT, tempDir } from "./helpers.js";

const FIXTURES = join(ROOT, "examples/location.fixtures.json");
const inputs: Array<{ id: string; advert: string }> = JSON.parse(
  readFileSync(join(ROOT, "examples/corpus/location.inputs.json"), "utf8"),
);
const labels: Record<string, { expected: string; reason: string }> = JSON.parse(
  readFileSync(join(ROOT, "examples/corpus/location.labels.json"), "utf8"),
);

// Build the example exactly as `dueto build` does and import the emitted file.
const scratch = tempDir();
let location: Record<string, any>;
before(async () => {
  const out = join(scratch.dir, "location.mjs");
  writeModule(compileFile(LOCATION), out);
  location = await import(pathToFileURL(out).href);
});
after(() => scratch.cleanup());

const ctx = () => ({ model: createFixtureProvider({ path: FIXTURES }) });

test("the corpus has the eight labelled adverts", () => {
  assert.equal(inputs.length, 8);
  assert.deepEqual(Object.keys(labels).sort(), inputs.map((c) => c.id).sort());
  const counts = Object.values(labels).reduce<Record<string, number>>((acc, l) => ({ ...acc, [l.expected]: (acc[l.expected] ?? 0) + 1 }), {});
  assert.deepEqual(counts, { Allowed: 2, Excluded: 3, Unclear: 3 });
});

for (const { id, advert } of inputs) {
  test(`corpus ${id}: the emitted module returns the labelled verdict from fixtures`, async () => {
    const result = await location.assessLocation(advert, ctx());
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.value.tag, labels[id]!.expected);
    if (result.value.tag === "Unclear") {
      assert.deepEqual(result.value, { tag: "Unclear" });
    } else {
      const { text, start, end } = result.value.quote;
      assert.ok(text.trim().length > 0);
      assert.equal(advert.slice(start, end), text);
    }
    assert.equal(typeof location.displayLabel(result.value), "string");
  });
}

test("fixtures store raw responses only: no labels, exactly tag and quote", () => {
  const file = JSON.parse(readFileSync(FIXTURES, "utf8"));
  assert.equal(file.fixtures.length, 8);
  for (const entry of file.fixtures) {
    assert.deepEqual(Object.keys(entry).sort(), ["fingerprint", "input", "response"]);
    assert.deepEqual(Object.keys(entry.response).sort(), ["quote", "tag"]);
    assert.match(entry.fingerprint, /^sha256:[0-9a-f]{64}$/);
  }
});

test("an advert without a recording fails explicitly with missing_fixture", async () => {
  const result = await location.assessLocation("Remote, worldwide.", ctx());
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "missing_fixture");
});

test("a missing or malformed fixture file is missing_fixture, not a crash or a live call", async () => {
  const absent = await location.assessLocation("Remote across the EU.", { model: createFixtureProvider({ path: join(scratch.dir, "absent.json") }) });
  assert.equal(absent.error.code, "missing_fixture");
  const unconfigured = await location.assessLocation("Remote across the EU.", { model: createFixtureProvider({}) });
  assert.equal(unconfigured.error.code, "missing_fixture");
});

test("the fingerprint covers instruction, input and contract", () => {
  const base = {
    instruction: "Decide.",
    input: "Remote.",
    contract: { name: "V", variants: [{ name: "A", payload: "Quote" as const }, { name: "B", payload: null }] },
  };
  const key = fingerprintRequest(base);
  assert.equal(fingerprintRequest(structuredClone(base)), key);
  const changed = [
    { ...base, instruction: "Decide!" },
    { ...base, input: "Remote" },
    { ...base, contract: { ...base.contract, name: "W" } },
    { ...base, contract: { ...base.contract, variants: [...base.contract.variants, { name: "C", payload: null }] } },
    { ...base, contract: { ...base.contract, variants: [{ name: "A", payload: null }, { name: "B", payload: null }] } },
  ];
  assert.equal(new Set([key, ...changed.map(fingerprintRequest)]).size, 6);
});

test("fixture replies pass through the same validation as live replies", async () => {
  const captured: any[] = [];
  await location.assessLocation("Remote. UK hours.", { model: { infer: (r: any) => (captured.push(r), { ok: false, error: { code: "missing_fixture", message: "" } }) } });
  const fabricated = createFixtureProvider({
    fixtures: [{ fingerprint: fingerprintRequest(captured[0]), response: { tag: "Allowed", quote: "Work from Lisbon" } }],
  });
  const result = await location.assessLocation("Remote. UK hours.", { model: fabricated });
  assert.equal(result.error.code, "ungrounded_evidence");
});
