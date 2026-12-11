import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { check, type CheckedProgram } from "./checker.js";
import { Codes, DiagnosticBag, sortDiagnostics, type Diagnostic } from "./diagnostics.js";
import { emit } from "./emitter.js";
import { tokenize } from "./lexer.js";
import { parse } from "./parser.js";

export interface CompileResult {
  ok: boolean;
  file: string;
  diagnostics: Diagnostic[];
  /** The checked program; `null` when there are errors. */
  program: CheckedProgram | null;
  /** Generated ES module source; `null` when there are errors. */
  js: string | null;
  needsRuntime: boolean;
  /** Source text, when it could be read. */
  source: string | null;
}

/**
 * The single compiler path: tokenize, parse, check, emit. `check`, `build`,
 * `test` and `run` all go through here; JavaScript exists only when there are
 * no errors.
 */
export function compileSource(source: string, file: string): CompileResult {
  const bag = new DiagnosticBag(file);
  const tokens = tokenize(source, bag);
  const ast = parse(tokens, bag);
  // Semantic checks need a trustworthy tree; skip them after syntax errors.
  const program = bag.hasErrors ? null : check(ast, bag);
  const diagnostics = sortDiagnostics(bag.items);
  if (bag.hasErrors || program === null) {
    return { ok: false, file, diagnostics, program: null, js: null, needsRuntime: false, source };
  }
  const emitted = emit(program, basename(file));
  return { ok: true, file, diagnostics, program, js: emitted.js, needsRuntime: emitted.needsRuntime, source };
}

export function compileFile(path: string): CompileResult {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    const at = { line: 1, column: 1 };
    return {
      ok: false,
      file: path,
      diagnostics: [
        {
          code: Codes.FileNotReadable,
          severity: "error",
          message: `cannot read source file: ${error instanceof Error ? error.message : String(error)}`,
          file: path,
          start: at,
          end: at,
        },
      ],
      program: null,
      js: null,
      needsRuntime: false,
      source: null,
    };
  }
  return compileSource(source, path);
}

export const RUNTIME_FILE_NAME = "dueto-runtime.mjs";

/** The compiled, dependency-free runtime shipped with the toolchain. */
export function runtimeSourcePath(): string {
  return fileURLToPath(new URL("../runtime/core.js", import.meta.url));
}

/** Write a compiled module, and the runtime beside it when the module needs one. */
export function writeModule(result: CompileResult, outPath: string): string[] {
  if (!result.ok || result.js === null) {
    throw new Error("refusing to write output for a program with errors");
  }
  const target = resolve(outPath);
  mkdirSync(dirname(target), { recursive: true });
  const written: string[] = [];
  if (result.needsRuntime) {
    const runtime = join(dirname(target), RUNTIME_FILE_NAME);
    copyFileSync(runtimeSourcePath(), runtime);
    written.push(runtime);
  }
  const staging = `${target}.${process.pid}.tmp`;
  writeFileSync(staging, result.js);
  renameSync(staging, target);
  written.push(target);
  return written;
}

export interface LoadedModule {
  exports: Record<string, any>;
  dispose(): void;
}

/** Compile output is executed, never interpreted: write it to a scratch directory and import it. */
export async function loadModule(result: CompileResult): Promise<LoadedModule> {
  const dir = mkdtempSync(join(tmpdir(), "dueto-"));
  try {
    const path = join(dir, "program.mjs");
    writeModule(result, path);
    const exports = (await import(pathToFileURL(path).href)) as Record<string, any>;
    return { exports, dispose: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
