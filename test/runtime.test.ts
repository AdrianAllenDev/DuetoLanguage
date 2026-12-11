import assert from "node:assert/strict";
import { test } from "node:test";
import { data, LOCATION_TYPES, stubProvider, withModule } from "./helpers.js";

/** Run assessLocation from the emitted module against one canned provider reply. */
const assess = (advert: unknown, reply: Parameters<typeof stubProvider>[0]) =>
  withModule(LOCATION_TYPES, (m) => m.assessLocation(advert, { model: stubProvider(reply) }));

const errorCode = async (advert: string, reply: Parameters<typeof stubProvider>[0]) => {
  const result = await assess(advert, reply);
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(typeof result.error.message, "string");
  assert.deepEqual(Object.keys(result.error), ["code", "message"]);
  return result.error.code;
};

test("a payload-free variant returns only its tag", async () => {
  assert.deepEqual(await assess("Remote. UK hours.", data("Unclear", null)), { ok: true, value: { tag: "Unclear" } });
});

test("a decisive variant carries the exact quote and its span", async () => {
  const advert = "Our HQ is in London. You may work from anywhere in Portugal.";
  const result = await assess(advert, data("Allowed", "You may work from anywhere in Portugal"));
  assert.deepEqual(result, {
    ok: true,
    value: { tag: "Allowed", quote: { text: "You may work from anywhere in Portugal", start: 21, end: 59 } },
  });
  assert.equal(advert.slice(result.value.quote.start, result.value.quote.end), result.value.quote.text);
});

test("a repeated quote resolves to its first exact occurrence", async () => {
  const advert = "EU only. Really, EU only.";
  const result = await assess(advert, data("Excluded", "EU only"));
  assert.deepEqual(result.value.quote, { text: "EU only", start: 0, end: 7 });
});

test("offsets are UTF-16 indices when an emoji precedes the quote", async () => {
  const advert = "🌍 Remote across the EU.";
  const result = await assess(advert, data("Allowed", "Remote across the EU"));
  assert.deepEqual(result.value.quote, { text: "Remote across the EU", start: 3, end: 23 });
  assert.equal(advert.slice(3, 23), "Remote across the EU");
});

test("quotes are matched without normalization", async () => {
  assert.equal(await errorCode("Remote across the EU.", data("Allowed", "remote across the EU")), "ungrounded_evidence");
  assert.equal(await errorCode("Remote  across the EU.", data("Allowed", "Remote across the EU")), "ungrounded_evidence");
});

test("a fabricated quote is ungrounded evidence", async () => {
  assert.equal(await errorCode("Remote. UK hours.", data("Allowed", "Work from anywhere in Portugal")), "ungrounded_evidence");
});

test("empty, blank, missing or mistyped quotes are an invalid shape", async () => {
  for (const quote of ["", "   ", null, 42, ["Remote"]]) {
    assert.equal(await errorCode("Remote. UK hours.", data("Allowed", quote)), "invalid_provider_shape", JSON.stringify(quote));
  }
  assert.equal(await errorCode("Remote.", { ok: true, data: { tag: "Allowed" } }), "invalid_provider_shape");
});

test("a payload-free variant must not carry a quote", async () => {
  assert.equal(await errorCode("Remote. UK hours.", data("Unclear", "UK hours")), "invalid_provider_shape");
  assert.equal(await errorCode("Remote. UK hours.", { ok: true, data: { tag: "Unclear" } }), "invalid_provider_shape");
});

test("extra fields are an invalid shape", async () => {
  const reply = { ok: true as const, data: { tag: "Unclear", quote: null, confidence: 0.9 } };
  assert.equal(await errorCode("Remote. UK hours.", reply), "invalid_provider_shape");
});

test("non-object data is an invalid shape", async () => {
  for (const value of [null, "Unclear", 7, [], [{ tag: "Unclear", quote: null }], undefined]) {
    assert.equal(await errorCode("x", { ok: true, data: value }), "invalid_provider_shape", JSON.stringify(value));
  }
  assert.equal(await errorCode("x", data(3, null)), "invalid_provider_shape");
});

test("an undeclared tag is an unsupported variant, including near misses", async () => {
  for (const tag of ["ContractorOnly", "allowed", "Allowed ", "", "__proto__", "toString"]) {
    assert.equal(await errorCode("Remote.", data(tag, "Remote")), "unsupported_variant", tag);
  }
});

test("provider errors keep their stable codes", async () => {
  for (const code of ["provider_refusal", "provider_timeout", "provider_failure", "incomplete_response", "missing_fixture", "missing_live_configuration", "invalid_provider_shape"]) {
    assert.equal(await errorCode("x", { ok: false, error: { code, message: "m" } }), code);
  }
});

test("unknown provider codes and thrown errors become provider_failure", async () => {
  assert.equal(await errorCode("x", { ok: false, error: { code: "quota_exceeded", message: "m" } }), "provider_failure");
  assert.equal(await errorCode("x", () => { throw new Error("socket hang up"); }), "provider_failure");
  assert.equal(await errorCode("x", "not an envelope" as any), "provider_failure");
});

test("a missing context or non-Text input is a typed error, not an exception", async () => {
  await withModule(LOCATION_TYPES, async (m) => {
    assert.equal((await m.assessLocation("x")).error.code, "missing_context");
    assert.equal((await m.assessLocation("x", {})).error.code, "missing_context");
  });
  const result = await assess(42, data("Unclear", null));
  assert.equal(result.error.code, "invalid_input");
});

test("Unclear is never produced from a failure", async () => {
  const replies = [data("Allowed", "invented"), data("Maybe", null), { ok: false as const, error: { code: "provider_timeout", message: "m" } }];
  for (const reply of replies) {
    const result = await assess("Remote. UK hours.", reply);
    assert.equal(result.ok, false);
    assert.equal("value" in result, false);
  }
});

test("providers receive the instruction and input as separate fields", async () => {
  await withModule(LOCATION_TYPES, async (m) => {
    const provider = stubProvider(data("Unclear", null));
    await m.assessLocation("ADVERT TEXT", { model: provider });
    const [request] = provider.requests;
    assert.equal(request!.instruction, "Decide.");
    assert.equal(request!.input, "ADVERT TEXT");
    assert.ok(!request!.instruction.includes("ADVERT TEXT"));
  });
});
