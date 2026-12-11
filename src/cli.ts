#!/usr/bin/env node
import { compileFile, loadModule, writeModule, type CompileResult } from "./compiler/compile.js";
import { formatDiagnostics } from "./compiler/diagnostics.js";
import { createFixtureProvider } from "./providers/fixture.js";
import { createOpenAIProvider } from "./providers/openai.js";
import type { DuetoContext, ModelProvider } from "./runtime/core.js";

const USAGE = `Dueto Language v0.1

Usage:
  dueto check <file.dueto> [--json]
  dueto build <file.dueto> --out <file.mjs>
  dueto test  <file.dueto> [--provider fixtures|openai] [--fixtures <file.json>]
  dueto run   <file.dueto> --fn <name> --input <text> [--provider fixtures|openai] [--fixtures <file.json>]

The default provider is 'fixtures', replayed from <file>.fixtures.json beside the
source. Nothing contacts a live model unless --provider openai is given.

Exit status: 0 success; 1 compile error, failed example or error result; 2 usage error.`;

const VALUE_FLAGS = new Set(["out", "provider", "fixtures", "fn", "input"]);
const BOOLEAN_FLAGS = new Set(["json", "help"]);

class UsageError extends Error {}

interface Args {
  command: string | undefined;
  file: string | undefined;
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    if (BOOLEAN_FLAGS.has(name)) {
      flags.set(name, true);
    } else if (VALUE_FLAGS.has(name)) {
      const value = equals === -1 ? argv[++i] : arg.slice(equals + 1);
      if (value === undefined) throw new UsageError(`--${name} needs a value`);
      flags.set(name, value);
    } else {
      throw new UsageError(`unknown option --${name}`);
    }
  }
  if (positional.length > 2) throw new UsageError(`unexpected argument '${positional[2]}'`);
  return { command: positional[0], file: positional[1], flags };
}

function requireValue(args: Args, name: string): string {
  const value = args.flags.get(name);
  if (typeof value !== "string") throw new UsageError(`missing required option --${name}`);
  return value;
}

function makeContext(args: Args, file: string): { ctx: DuetoContext; provider: string } {
  const provider = args.flags.get("provider") ?? "fixtures";
  let model: ModelProvider;
  if (provider === "fixtures") {
    const fixtures = args.flags.get("fixtures");
    const path = typeof fixtures === "string" ? fixtures : file.replace(/\.dueto$/, "") + ".fixtures.json";
    model = createFixtureProvider({ path });
  } else if (provider === "openai") {
    model = createOpenAIProvider();
  } else {
    throw new UsageError(`unknown provider '${String(provider)}'; expected fixtures or openai`);
  }
  return { ctx: { model }, provider };
}

/** Compile, and on failure report diagnostics on stderr. */
function compileOrReport(file: string): CompileResult | null {
  const result = compileFile(file);
  if (!result.ok) {
    process.stderr.write(`${formatDiagnostics(result.diagnostics, result.source)}\n`);
    return null;
  }
  return result;
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args.flags.has("help") || args.command === undefined || args.command === "help") {
    process.stdout.write(`${USAGE}\n`);
    return args.command === undefined && !args.flags.has("help") ? 2 : 0;
  }
  const file = args.file;
  if (!["check", "build", "test", "run"].includes(args.command)) {
    throw new UsageError(`unknown command '${args.command}'`);
  }
  if (file === undefined) throw new UsageError(`${args.command} needs a .dueto source file`);

  switch (args.command) {
    case "check": {
      const result = compileFile(file);
      if (args.flags.has("json")) {
        const document = { ok: result.ok, file: result.file, diagnostics: result.diagnostics };
        process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
      } else if (result.ok) {
        process.stdout.write(`${file}: ok\n`);
      } else {
        process.stderr.write(`${formatDiagnostics(result.diagnostics, result.source)}\n`);
      }
      return result.ok ? 0 : 1;
    }

    case "build": {
      const out = requireValue(args, "out");
      const result = compileOrReport(file);
      if (result === null) {
        process.stderr.write(`build failed: ${out} was not written\n`);
        return 1;
      }
      for (const path of writeModule(result, out)) process.stdout.write(`wrote ${path}\n`);
      return 0;
    }

    case "test": {
      const { ctx, provider } = makeContext(args, file);
      const result = compileOrReport(file);
      if (result === null) return 1;
      const loaded = await loadModule(result);
      try {
        const examples: Array<{ fn: string; input: string; expects: string; line: number }> =
          loaded.exports.__dueto.examples;
        let failed = 0;
        for (const example of examples) {
          const call = `${example.fn}(${JSON.stringify(example.input)})`;
          const effects: string[] = loaded.exports.__dueto.functions[example.fn].effects;
          const fn = loaded.exports[example.fn];
          const outcome = effects.length > 0 ? await fn(example.input, ctx) : fn(example.input);
          // A Model function yields a Result; a pure function yields the variant itself.
          const value = effects.length > 0 || typeof outcome?.ok === "boolean" ? outcome : { ok: true, value: outcome };
          if (value.ok && value.value?.tag === example.expects) {
            process.stdout.write(`PASS  ${file}:${example.line}  ${call} -> ${example.expects}\n`);
            continue;
          }
          failed++;
          const got = value.ok
            ? `got ${String(value.value?.tag)}`
            : `got error ${value.error.code}: ${value.error.message}`;
          process.stdout.write(`FAIL  ${file}:${example.line}  ${call} expected ${example.expects}, ${got}\n`);
        }
        process.stdout.write(
          `${examples.length - failed} passed, ${failed} failed, ${examples.length} total (provider: ${provider})\n`,
        );
        return failed === 0 ? 0 : 1;
      } finally {
        loaded.dispose();
      }
    }

    case "run": {
      const name = requireValue(args, "fn");
      const input = requireValue(args, "input");
      const { ctx } = makeContext(args, file);
      const result = compileOrReport(file);
      if (result === null) return 1;
      const loaded = await loadModule(result);
      try {
        const info = loaded.exports.__dueto.functions[name] as
          | { param: { type: string }; effects: string[] }
          | undefined;
        if (info === undefined || !Object.hasOwn(loaded.exports.__dueto.functions, name)) {
          const known = Object.keys(loaded.exports.__dueto.functions).join(", ");
          throw new UsageError(`${file} has no function '${name}' (functions: ${known})`);
        }
        if (info.param.type !== "Text") {
          throw new UsageError(`'${name}' takes ${info.param.type}; dueto run can only pass Text input`);
        }
        const fn = loaded.exports[name];
        const output = info.effects.length > 0 ? await fn(input, ctx) : fn(input);
        process.stdout.write(`${JSON.stringify(output)}\n`);
        return output !== null && typeof output === "object" && output.ok === false ? 1 : 0;
      } finally {
        loaded.dispose();
      }
    }
  }
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof UsageError) {
      process.stderr.write(`dueto: ${error.message}\n\n${USAGE}\n`);
      process.exitCode = 2;
    } else {
      process.stderr.write(`dueto: internal error: ${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 70;
    }
  },
);
