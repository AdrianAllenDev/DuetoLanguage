// Dueto runtime v0.1.
//
// This file is deliberately self-contained (no imports): `dueto build` copies
// its compiled form beside the generated module as `dueto-runtime.mjs`, so a
// build directory can be imported by any Node process on its own.
//
// The runtime owns everything between a compiled `infer` and the host:
// asking the provider, validating the reply against the union declared in
// Dueto, grounding quotes in the original input and shaping the result.

export const RUNTIME_VERSION = "0.1";

export const ERROR_CODES = [
  "invalid_provider_shape",
  "unsupported_variant",
  "ungrounded_evidence",
  "provider_refusal",
  "provider_timeout",
  "provider_failure",
  "incomplete_response",
  "missing_fixture",
  "missing_live_configuration",
  "missing_context",
  "invalid_input",
] as const;

export type ModelErrorCode = (typeof ERROR_CODES)[number];

export interface ModelError {
  code: ModelErrorCode;
  message: string;
}

export interface Quote {
  text: string;
  /** Zero-based UTF-16 index into the original input. */
  start: number;
  /** Exclusive end: `input.slice(start, end) === text`. */
  end: number;
}

export interface VariantValue {
  tag: string;
  quote?: Quote;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: ModelError };

export interface ContractVariant {
  name: string;
  payload: "Quote" | null;
}

/** The response contract, derived by the compiler from a Dueto union. */
export interface Contract {
  name: string;
  variants: ContractVariant[];
}

export interface ModelRequest {
  /** The instruction written in the Dueto `infer` block. */
  instruction: string;
  /** The runtime input. Kept separate from the instruction. */
  input: string;
  contract: Contract;
}

/**
 * What a provider returns: raw, unvalidated data, or an operational error.
 * `data` should be `{ tag, quote }`; the runtime checks it.
 */
export type ProviderResponse =
  | { ok: true; data: unknown }
  | { ok: false; error: { code: string; message: string } };

export interface ModelProvider {
  name?: string;
  infer(request: ModelRequest): Promise<ProviderResponse> | ProviderResponse;
}

/** The context a host passes as the final argument of a `uses Model` function. */
export interface DuetoContext {
  model: ModelProvider;
}

function fail(code: ModelErrorCode, message: string): Result<never> {
  return { ok: false, error: { code, message } };
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

/**
 * JSON Schema for the wire format of a contract: an object with exactly `tag`
 * and `quote`. Adapters hand this to providers that support structured output.
 */
export function wireSchema(contract: Contract): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      tag: { type: "string", enum: contract.variants.map((v) => v.name) },
      quote: { type: ["string", "null"] },
    },
    required: ["tag", "quote"],
    additionalProperties: false,
  };
}

/**
 * Validate raw provider data against the contract and ground its quote in the
 * input. Applies to every provider, fixtures included.
 */
export function validateResponse(contract: Contract, data: unknown, input: string): Result<VariantValue> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return fail("invalid_provider_shape", `expected an object with tag and quote, received ${describe(data)}`);
  }
  const record = data as Record<string, unknown>;
  const keys = Object.keys(record);
  const extra = keys.filter((key) => key !== "tag" && key !== "quote");
  if (extra.length > 0) {
    return fail("invalid_provider_shape", `unexpected field(s) in response: ${extra.join(", ")}`);
  }
  const missing = ["tag", "quote"].filter((key) => !keys.includes(key));
  if (missing.length > 0) {
    return fail("invalid_provider_shape", `response is missing field(s): ${missing.join(", ")}`);
  }
  const { tag, quote } = record;
  if (typeof tag !== "string") {
    return fail("invalid_provider_shape", `tag must be a string, received ${describe(tag)}`);
  }
  const variant = contract.variants.find((v) => v.name === tag);
  if (variant === undefined) {
    return fail(
      "unsupported_variant",
      `"${tag}" is not a variant of ${contract.name} (${contract.variants.map((v) => v.name).join(", ")})`,
    );
  }
  if (variant.payload === null) {
    if (quote !== null) {
      return fail("invalid_provider_shape", `variant ${tag} carries no quote; quote must be null`);
    }
    return { ok: true, value: { tag } };
  }
  if (typeof quote !== "string" || quote.trim() === "") {
    return fail("invalid_provider_shape", `variant ${tag} requires a non-blank quote, received ${typeof quote === "string" ? "a blank string" : describe(quote)}`);
  }
  // First exact occurrence, no normalization, UTF-16 indices.
  const start = input.indexOf(quote);
  if (start === -1) {
    return fail("ungrounded_evidence", `the quote for ${tag} does not appear verbatim in the input`);
  }
  return { ok: true, value: { tag, quote: { text: quote, start, end: start + quote.length } } };
}

const PROVIDER_ERROR_CODES: ReadonlySet<string> = new Set<ModelErrorCode>([
  "invalid_provider_shape",
  "provider_refusal",
  "provider_timeout",
  "provider_failure",
  "incomplete_response",
  "missing_fixture",
  "missing_live_configuration",
]);

/** Entry point called by compiled `infer` expressions. Never throws. */
export async function infer(
  ctx: DuetoContext | undefined,
  contract: Contract,
  instruction: string,
  input: string,
): Promise<Result<VariantValue>> {
  const provider = ctx?.model;
  if (provider === null || typeof provider !== "object" || typeof provider.infer !== "function") {
    return fail(
      "missing_context",
      "a Model function needs a context as its final argument: { model: provider }",
    );
  }
  if (typeof input !== "string") {
    return fail("invalid_input", `infer reads from Text, received ${describe(input)}`);
  }
  const request: ModelRequest = {
    instruction,
    input,
    contract: { name: contract.name, variants: contract.variants.map((v) => ({ ...v })) },
  };
  let response: ProviderResponse;
  try {
    response = await provider.infer(request);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return fail("provider_failure", `provider threw: ${detail}`);
  }
  if (typeof response !== "object" || response === null || typeof response.ok !== "boolean") {
    return fail("provider_failure", "provider returned a malformed envelope; expected { ok, data } or { ok, error }");
  }
  if (!response.ok) {
    const code = String(response.error?.code);
    const message = String(response.error?.message ?? "provider reported an error");
    return PROVIDER_ERROR_CODES.has(code)
      ? fail(code as ModelErrorCode, message)
      : fail("provider_failure", `${message} (provider code: ${code})`);
  }
  return validateResponse(contract, response.data, input);
}
