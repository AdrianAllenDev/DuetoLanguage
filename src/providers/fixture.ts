import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ModelProvider, ModelRequest, ProviderResponse } from "../runtime/core.js";

export interface FixtureEntry {
  /** Stable fingerprint of instruction + input + response contract. */
  fingerprint: string;
  /** Informational copy of the input, for reviewers. Not used for lookup. */
  input?: string;
  /** The raw provider response, stored before validation and without labels. */
  response: unknown;
}

export interface FixtureFile {
  version: 1;
  fixtures: FixtureEntry[];
}

/**
 * A request's fixture key. Changing the instruction, the input or the union
 * changes the key, so stale recordings are reported as missing, never replayed.
 */
export function fingerprintRequest(request: ModelRequest): string {
  const canonical = JSON.stringify([
    request.instruction,
    request.input,
    request.contract.name,
    request.contract.variants.map((v) => [v.name, v.payload]),
  ]);
  return `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

export interface FixtureProviderOptions {
  /** Path to a fixture file. Read on first use. */
  path?: string;
  /** In-memory fixtures, used instead of `path`. */
  fixtures?: FixtureEntry[];
}

/** Replays recorded responses. It has no network access and no fallback. */
export function createFixtureProvider(options: FixtureProviderOptions): ModelProvider {
  let table: Map<string, unknown> | null = null;
  let loadError: string | null = null;

  const load = (): void => {
    if (table !== null || loadError !== null) return;
    try {
      let entries = options.fixtures;
      if (entries === undefined) {
        if (options.path === undefined) throw new Error("no fixture file was configured");
        const parsed = JSON.parse(readFileSync(options.path, "utf8")) as FixtureFile;
        if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.fixtures)) {
          throw new Error('expected { "version": 1, "fixtures": [...] }');
        }
        entries = parsed.fixtures;
      }
      table = new Map(entries.map((entry) => [entry.fingerprint, entry.response]));
    } catch (error) {
      const where = options.path === undefined ? "" : ` ${options.path}`;
      loadError = `cannot load fixture file${where}: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  return {
    name: "fixtures",
    infer(request: ModelRequest): ProviderResponse {
      load();
      if (table === null) {
        return { ok: false, error: { code: "missing_fixture", message: loadError ?? "no fixtures loaded" } };
      }
      const key = fingerprintRequest(request);
      if (!table.has(key)) {
        return {
          ok: false,
          error: {
            code: "missing_fixture",
            message: `no recorded response for this instruction, input and contract (${key.slice(0, 19)}…, input ${JSON.stringify(request.input.slice(0, 60))})`,
          },
        };
      }
      // Hand back a copy so callers cannot mutate the recording.
      return { ok: true, data: structuredClone(table.get(key)) };
    },
  };
}
