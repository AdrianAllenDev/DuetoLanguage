import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSource, loadModule, type CompileResult } from "../src/index.js";
import type { ModelProvider, ModelRequest, ProviderResponse } from "../src/index.js";

/** Repository root, from dist/test/. */
export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const CLI = join(ROOT, "dist/src/cli.js");
export const LOCATION = join(ROOT, "examples/location.dueto");
export const DELIVERY = join(ROOT, "examples/delivery.dueto");

export const compile = (source: string): CompileResult => compileSource(source, "test.dueto");
export const codes = (result: CompileResult): string[] => result.diagnostics.map((d) => d.code);

/** Environment with live-provider settings removed. */
export function offlineEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.OPENAI_API_KEY;
  delete env.DUETO_OPENAI_MODEL;
  return env;
}

export function runCli(args: string[], cwd: string = ROOT): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, env: offlineEnv(), encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "dueto-test-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Compile and import a program, run `use`, then clean up. */
export async function withModule<T>(source: string, use: (exports: Record<string, any>) => Promise<T> | T): Promise<T> {
  const result = compile(source);
  if (!result.ok) throw new Error(`expected a valid program: ${JSON.stringify(result.diagnostics)}`);
  const loaded = await loadModule(result);
  try {
    return await use(loaded.exports);
  } finally {
    loaded.dispose();
  }
}

/** A provider that answers every request with `reply` and records what it was sent. */
export function stubProvider(reply: ProviderResponse | ((request: ModelRequest) => ProviderResponse | Promise<ProviderResponse>)): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    requests,
    async infer(request) {
      requests.push(request);
      return typeof reply === "function" ? reply(request) : reply;
    },
  };
}

export const data = (tag: unknown, quote: unknown): ProviderResponse => ({ ok: true, data: { tag, quote } });

export const LOCATION_TYPES = `
type PortugalEligibility =
    | Allowed(Quote)
    | Excluded(Quote)
    | Unclear

fn assessLocation(advert: Text) -> Result<PortugalEligibility, ModelError> uses Model {
    infer PortugalEligibility from advert { "Decide." }
}

fn displayLabel(decision: PortugalEligibility) -> Text {
    match decision {
        Allowed(_)  => "yes"
        Excluded(_) => "no"
        Unclear     => "check"
    }
}
`;
