import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenAIProvider, readLiveConfiguration, type ResponsesClient } from "../src/index.js";
import { LOCATION_TYPES, withModule } from "./helpers.js";

const ENV = { OPENAI_API_KEY: "test-key-not-real", DUETO_OPENAI_MODEL: "test-model" };

function stubClient(reply: unknown | (() => unknown)) {
  const calls: Array<{ body: any; options: any }> = [];
  const client: ResponsesClient = {
    responses: {
      async create(body, options) {
        calls.push({ body, options });
        const value = typeof reply === "function" ? (reply as () => unknown)() : reply;
        return value;
      },
    },
  };
  return { client, calls };
}

const completed = (text: string) => ({
  status: "completed",
  output: [
    { type: "reasoning", summary: [] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
  ],
});

/** Run the compiled assessLocation through the adapter with a stubbed transport. */
const assess = (advert: string, reply: unknown | (() => unknown), env: Record<string, string | undefined> = ENV) => {
  const { client, calls } = stubClient(reply);
  const model = createOpenAIProvider({ client, env, timeoutMs: 1234 });
  return withModule(LOCATION_TYPES, async (m) => ({ result: await m.assessLocation(advert, { model }), calls }));
};

test("a structured reply becomes a grounded decision, in one request", async () => {
  const advert = "Hiring anywhere in the EU except Portugal.";
  const { result, calls } = await assess(advert, completed('{"tag":"Excluded","quote":"except Portugal"}'));
  assert.deepEqual(result, { ok: true, value: { tag: "Excluded", quote: { text: "except Portugal", start: 26, end: 41 } } });
  assert.equal(calls.length, 1);
});

test("the request uses strict structured output, a timeout and no retries", async () => {
  const { calls } = await assess("ADVERT", completed('{"tag":"Unclear","quote":null}'));
  const [{ body, options }] = calls as [{ body: any; options: any }];
  assert.equal(body.model, "test-model");
  assert.equal(body.instructions, "Decide.");
  assert.deepEqual(body.input, [{ role: "user", content: "ADVERT" }]);
  assert.ok(!JSON.stringify(body.instructions).includes("ADVERT"), "the advert must stay out of the instruction");
  assert.deepEqual(body.text, {
    format: {
      type: "json_schema",
      name: "PortugalEligibility",
      strict: true,
      schema: {
        type: "object",
        properties: {
          tag: { type: "string", enum: ["Allowed", "Excluded", "Unclear"] },
          quote: { type: ["string", "null"] },
        },
        required: ["tag", "quote"],
        additionalProperties: false,
      },
    },
  });
  assert.deepEqual(options, { timeout: 1234, maxRetries: 0 });
});

test("a refusal is provider_refusal", async () => {
  const reply = { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "I can't help with that." }] }] };
  const { result } = await assess("x", reply);
  assert.equal(result.error.code, "provider_refusal");
  assert.match(result.error.message, /can't help/);
});

test("a timeout is provider_timeout and is not retried", async () => {
  class APIConnectionTimeoutError extends Error {
    constructor() {
      super("Request timed out.");
    }
  }
  const { result, calls } = await assess("x", () => {
    throw new APIConnectionTimeoutError();
  });
  assert.equal(result.error.code, "provider_timeout");
  assert.equal(calls.length, 1);
});

test("the SDK's real timeout error class is recognised", async () => {
  const { APIConnectionTimeoutError } = await import("openai");
  const { result } = await assess("x", () => {
    throw new APIConnectionTimeoutError();
  });
  assert.equal(result.error.code, "provider_timeout");
});

test("an HTTP failure is provider_failure and is not retried", async () => {
  const { result, calls } = await assess("x", () => {
    throw Object.assign(new Error("Rate limit reached"), { status: 429 });
  });
  assert.equal(result.error.code, "provider_failure");
  assert.match(result.error.message, /HTTP 429/);
  assert.equal(calls.length, 1);
});

test("an incomplete response is incomplete_response, even with partial text", async () => {
  const reply = {
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
    output: [{ type: "message", content: [{ type: "output_text", text: '{"tag":"Allowed","quote":"Rem' }] }],
  };
  const { result } = await assess("Remote.", reply);
  assert.equal(result.error.code, "incomplete_response");
  assert.match(result.error.message, /max_output_tokens/);
});

test("a failed response status is provider_failure", async () => {
  const { result } = await assess("x", { status: "failed", error: { message: "server_error" }, output: [] });
  assert.equal(result.error.code, "provider_failure");
});

test("invalid data is rejected: bad JSON, no text, wrong shape, fabricated quote, unknown tag", async () => {
  const cases: Array<[unknown, string]> = [
    [completed("not json"), "invalid_provider_shape"],
    [{ status: "completed", output: [] }, "invalid_provider_shape"],
    [null, "invalid_provider_shape"],
    [completed('{"tag":"Allowed","quote":"Remote","why":"x"}'), "invalid_provider_shape"],
    [completed('{"tag":"Allowed","quote":""}'), "invalid_provider_shape"],
    [completed('{"tag":"Allowed","quote":"Lisbon is fine"}'), "ungrounded_evidence"],
    [completed('{"tag":"ContractorOnly","quote":"Remote"}'), "unsupported_variant"],
  ];
  for (const [reply, code] of cases) {
    const { result } = await assess("Remote. UK hours.", reply);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, code, JSON.stringify(reply));
  }
});

test("missing key or model is a configuration error before any request", async () => {
  for (const env of [{}, { OPENAI_API_KEY: "k" }, { DUETO_OPENAI_MODEL: "m" }, { OPENAI_API_KEY: " ", DUETO_OPENAI_MODEL: "" }]) {
    const { result, calls } = await assess("x", completed('{"tag":"Unclear","quote":null}'), env);
    assert.equal(result.error.code, "missing_live_configuration");
    assert.equal(calls.length, 0);
  }
  const check = readLiveConfiguration({});
  assert.equal(check.ok, false);
  assert.match((check as { message: string }).message, /OPENAI_API_KEY and DUETO_OPENAI_MODEL/);
});

test("creating the provider does nothing until a classification is requested", () => {
  const { client, calls } = stubClient(completed("{}"));
  createOpenAIProvider({ client, env: ENV });
  createOpenAIProvider({ env: {} });
  assert.equal(calls.length, 0);
});
