import {
  wireSchema,
  type ModelProvider,
  type ModelRequest,
  type ProviderResponse,
} from "../runtime/core.js";

export const DEFAULT_TIMEOUT_MS = 30_000;

/** The slice of the OpenAI SDK this adapter uses. Tests supply a stub. */
export interface ResponsesClient {
  responses: {
    create(
      body: Record<string, unknown>,
      options: { timeout: number; maxRetries: number },
    ): Promise<unknown>;
  };
}

export interface OpenAIProviderOptions {
  /** Defaults to `process.env`. Reads OPENAI_API_KEY and DUETO_OPENAI_MODEL. */
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Transport override for tests. When absent the `openai` SDK is loaded on first use. */
  client?: ResponsesClient;
}

export interface LiveConfiguration {
  apiKey: string;
  model: string;
}

/** Read live settings without contacting anything. */
export function readLiveConfiguration(
  env: Record<string, string | undefined> = process.env,
): { ok: true; config: LiveConfiguration } | { ok: false; message: string } {
  const apiKey = env.OPENAI_API_KEY?.trim() ?? "";
  const model = env.DUETO_OPENAI_MODEL?.trim() ?? "";
  const missing = [apiKey === "" ? "OPENAI_API_KEY" : null, model === "" ? "DUETO_OPENAI_MODEL" : null].filter(
    (name): name is string => name !== null,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      message: `live provider is not configured: set ${missing.join(" and ")} in the environment`,
    };
  }
  return { ok: true, config: { apiKey, model } };
}

function failure(code: string, message: string): ProviderResponse {
  return { ok: false, error: { code, message } };
}

function isTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = `${(error as Error).constructor?.name ?? ""} ${(error as Error).name ?? ""}`;
  return /Timeout/i.test(name) || /timed out/i.test(String((error as Error).message ?? ""));
}

/**
 * OpenAI adapter using the Responses API with strict JSON-schema structured
 * output. One request per classification: a timeout is configured and the
 * SDK's automatic retries are disabled.
 */
export function createOpenAIProvider(options: OpenAIProviderOptions = {}): ModelProvider {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let client: ResponsesClient | undefined = options.client;

  return {
    name: "openai",
    async infer(request: ModelRequest): Promise<ProviderResponse> {
      const live = readLiveConfiguration(options.env);
      if (!live.ok) return failure("missing_live_configuration", live.message);

      let response: any;
      try {
        if (client === undefined) {
          const { default: OpenAI } = await import("openai");
          client = new OpenAI({
            apiKey: live.config.apiKey,
            timeout: timeoutMs,
            maxRetries: 0,
          }) as unknown as ResponsesClient;
        }
        response = await client.responses.create(
          {
            model: live.config.model,
            // The instruction travels as system-level instructions; the
            // advert travels as user input. They are never concatenated.
            instructions: request.instruction,
            input: [{ role: "user", content: request.input }],
            text: {
              format: {
                type: "json_schema",
                name: request.contract.name,
                strict: true,
                schema: wireSchema(request.contract),
              },
            },
            store: false,
          },
          { timeout: timeoutMs, maxRetries: 0 },
        );
      } catch (error) {
        if (isTimeout(error)) {
          return failure("provider_timeout", `OpenAI request timed out after ${timeoutMs} ms`);
        }
        const status = (error as { status?: unknown })?.status;
        const detail = error instanceof Error ? error.message : String(error);
        return failure(
          "provider_failure",
          `OpenAI request failed${typeof status === "number" ? ` (HTTP ${status})` : ""}: ${detail}`,
        );
      }

      if (typeof response !== "object" || response === null) {
        return failure("invalid_provider_shape", "OpenAI returned a non-object response");
      }
      if (response.status === "incomplete") {
        const reason = response.incomplete_details?.reason ?? "unknown reason";
        return failure("incomplete_response", `OpenAI response is incomplete (${reason})`);
      }
      if (response.status !== undefined && response.status !== "completed") {
        const detail = response.error?.message ?? `status ${String(response.status)}`;
        return failure("provider_failure", `OpenAI response did not complete: ${detail}`);
      }

      const texts: string[] = [];
      for (const item of Array.isArray(response.output) ? response.output : []) {
        if (item?.type !== "message" || !Array.isArray(item.content)) continue;
        for (const part of item.content) {
          if (part?.type === "refusal") {
            return failure("provider_refusal", `model refused: ${String(part.refusal ?? "")}`);
          }
          if (part?.type === "output_text" && typeof part.text === "string") texts.push(part.text);
        }
      }
      if (texts.length === 0) {
        return failure("invalid_provider_shape", "OpenAI response contains no output text");
      }
      try {
        return { ok: true, data: JSON.parse(texts.join("")) };
      } catch {
        return failure("invalid_provider_shape", "OpenAI output text is not valid JSON");
      }
    },
  };
}
