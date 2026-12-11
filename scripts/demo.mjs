// npm run demo: an offline walk through what a reviewer can check in v0.1.
// Every step asserts what it shows, so the demo fails loudly if a claim stops
// being true. No network access and no API key are used.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(root, "dist/src/cli.js");
if (!existsSync(cli)) {
  console.error("dist/ not found. Run `npm run build` first.");
  process.exit(2);
}
const { createFixtureProvider, createOpenAIProvider } = await import("../dist/src/index.js");

const env = { ...process.env };
delete env.OPENAI_API_KEY;
delete env.DUETO_OPENAI_MODEL;
const dueto = (...args) => spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: "utf8" });
const heading = (n, title) => console.log(`\n── ${n}. ${title} ${"─".repeat(Math.max(0, 66 - title.length))}`);
const show = (value) => console.log(JSON.stringify(value, null, 2).replace(/^/gm, "   "));

heading(1, "Check and build examples/location.dueto");
const check = dueto("check", "examples/location.dueto");
assert.equal(check.status, 0, check.stderr);
const build = dueto("build", "examples/location.dueto", "--out", "build/location.mjs");
assert.equal(build.status, 0, build.stderr);
console.log(`   ${check.stdout.trim()}\n   built build/location.mjs (+ build/dueto-runtime.mjs)`);
const { assessLocation, displayLabel } = await import(pathToFileURL(join(root, "build/location.mjs")).href);
const fixtures = { model: createFixtureProvider({ path: join(root, "examples/location.fixtures.json") }) };

heading(2, "A decisive verdict carries an exact source span");
const advert = "Our HQ is in London. You may work from anywhere in Portugal.";
const decisive = await assessLocation(advert, fixtures);
console.log(`   advert: ${JSON.stringify(advert)}`);
show(decisive);
assert.equal(decisive.value.tag, "Allowed");
const { text, start, end } = decisive.value.quote;
assert.equal(advert.slice(start, end), text);
console.log(`   advert.slice(${start}, ${end}) === quote.text  ✓   label: ${JSON.stringify(displayLabel(decisive.value))}`);

heading(3, "A fabricated quote fails validation");
const fabricating = { model: { infer: () => ({ ok: true, data: { tag: "Allowed", quote: "Work from anywhere in Portugal" } }) } };
const fabricated = await assessLocation("Remote. UK hours.", fabricating);
console.log('   provider claims: {"tag":"Allowed","quote":"Work from anywhere in Portugal"} for "Remote. UK hours."');
show(fabricated);
assert.equal(fabricated.error.code, "ungrounded_evidence");

heading(4, "An ambiguous advert is a successful Unclear decision");
const ambiguous = await assessLocation("Remote. UK hours.", fixtures);
show(ambiguous);
assert.deepEqual(ambiguous, { ok: true, value: { tag: "Unclear" } });
console.log(`   label: ${JSON.stringify(displayLabel(ambiguous.value))}`);

heading(5, "A provider timeout takes the separate error path");
const { APIConnectionTimeoutError } = await import("openai");
const timingOut = {
  model: createOpenAIProvider({
    env: { OPENAI_API_KEY: "demo-not-a-real-key", DUETO_OPENAI_MODEL: "demo-model" },
    // Stubbed transport: the real adapter, with the SDK's own timeout error raised locally.
    client: { responses: { create: async () => { throw new APIConnectionTimeoutError(); } } },
  }),
};
const timedOut = await assessLocation("Remote. UK hours.", timingOut);
console.log("   (OpenAI adapter with a stubbed transport that times out; no network)");
show(timedOut);
assert.equal(timedOut.ok, false);
assert.equal(timedOut.error.code, "provider_timeout");

heading(6, "A fourth verdict makes the compiler point at the incomplete match");
const dir = mkdtempSync(join(tmpdir(), "dueto-demo-"));
try {
  const file = join(dir, "location.dueto");
  const source = readFileSync(join(root, "examples/location.dueto"), "utf8");
  const widened = source.replace("    | Unclear\n", "    | Unclear\n    | ContractorOnly(Quote)\n");
  assert.notEqual(widened, source);
  writeFileSync(file, widened);
  console.log("   temporary copy: added `| ContractorOnly(Quote)` to PortugalEligibility");
  const failing = dueto("check", file, "--json");
  assert.equal(failing.status, 1);
  const report = JSON.parse(failing.stdout);
  report.file = report.file.replace(dir, "<tmp>");
  for (const d of report.diagnostics) d.file = d.file.replace(dir, "<tmp>");
  console.log("   $ dueto check <tmp>/location.dueto --json   (exit 1)");
  show(report);
  assert.equal(report.diagnostics[0].code, "DUE121");
  assert.match(report.diagnostics[0].message, /missing ContractorOnly/);
  console.log(dueto("check", file).stderr.replaceAll(dir, "<tmp>").trimEnd().replace(/^/gm, "   "));

  const fixed = widened.replace(
    '        Unclear     => "Location needs checking"\n',
    '        Unclear     => "Location needs checking"\n        ContractorOnly(_) => "Contractors only"\n',
  );
  assert.notEqual(fixed, widened);
  writeFileSync(file, fixed);
  const passing = dueto("check", file, "--json");
  assert.equal(passing.status, 0);
  console.log('   added `ContractorOnly(_) => "Contractors only"` to displayLabel');
  console.log(`   $ dueto check <tmp>/location.dueto --json   (exit 0)  ${JSON.stringify(JSON.parse(passing.stdout)).replace(JSON.stringify(dir).slice(1, -1), "<tmp>")}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

heading(7, "The host script: explicit statuses for both result paths");
const host = spawnSync(process.execPath, [join(root, "examples/host.mjs")], { cwd: root, env, encoding: "utf8" });
assert.equal(host.status, 0, host.stderr);
console.log(host.stdout.trimEnd().replace(/^/gm, "   "));
for (const status of ["eligible", "needs_review", "assessment_failed"]) assert.ok(host.stdout.includes(`"status": "${status}"`));

console.log("\nDemo complete: all seven checks held. Everything above ran offline.");
