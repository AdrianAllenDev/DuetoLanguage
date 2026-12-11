// Recompute fixture fingerprints after an intentional change to a program's
// instruction or union. Usage:
//   npm run fixtures:rekey -- [source.dueto] [function] [fixtures.json]
// Each recorded response stays attached to its `input`; only the key changes.
// Review the recordings before re-keying: a changed instruction may deserve a
// different answer, and this script cannot know that.
import { readFileSync, writeFileSync } from "node:fs";
import { compileFile, fingerprintRequest, formatDiagnostics, loadModule } from "../dist/src/index.js";

const [source = "examples/location.dueto", fnName = "assessLocation", fixturesArg] = process.argv.slice(2);
const fixturesPath = fixturesArg ?? source.replace(/\.dueto$/, "") + ".fixtures.json";

const compiled = compileFile(source);
if (!compiled.ok) {
  console.error(formatDiagnostics(compiled.diagnostics, compiled.source));
  process.exit(1);
}
const file = JSON.parse(readFileSync(fixturesPath, "utf8"));
const loaded = await loadModule(compiled);
try {
  for (const entry of file.fixtures) {
    if (typeof entry.input !== "string") throw new Error("every fixture needs an input to be re-keyed");
    let fingerprint;
    // Capture the exact request the compiled function sends; answer nothing.
    const capture = {
      infer(request) {
        fingerprint = fingerprintRequest(request);
        return { ok: false, error: { code: "missing_fixture", message: "capture only" } };
      },
    };
    await loaded.exports[fnName](entry.input, { model: capture });
    if (fingerprint === undefined) throw new Error(`${fnName} made no model request`);
    entry.fingerprint = fingerprint;
  }
} finally {
  loaded.dispose();
}
writeFileSync(fixturesPath, `${JSON.stringify(file, null, 2)}\n`);
console.log(`re-keyed ${file.fixtures.length} fixtures in ${fixturesPath}`);
