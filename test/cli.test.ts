import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { DELIVERY, LOCATION, offlineEnv, runCli, tempDir } from "./helpers.js";

const scratch = tempDir();
after(() => scratch.cleanup());

const BROKEN = `fn f(x: Text) -> Text { nope }\n`;

test("check prints ok and exits 0", () => {
  const r = runCli(["check", "examples/location.dueto"]);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "examples/location.dueto: ok\n");
});

test("check --json emits one JSON document on success", () => {
  const r = runCli(["check", "examples/location.dueto", "--json"]);
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, file: "examples/location.dueto", diagnostics: [] });
});

test("check --json stays parseable and exits nonzero on errors", () => {
  const file = join(scratch.dir, "broken.dueto");
  writeFileSync(file, BROKEN);
  const r = runCli(["check", file, "--json"]);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, "");
  assert.deepEqual(JSON.parse(r.stdout), {
    ok: false,
    file,
    diagnostics: [
      { code: "DUE110", severity: "error", message: "unknown name 'nope'", file, start: { line: 1, column: 25 }, end: { line: 1, column: 29 } },
    ],
  });
});

test("check --json reports an unreadable file as a diagnostic", () => {
  const r = runCli(["check", join(scratch.dir, "absent.dueto"), "--json"]);
  assert.equal(r.status, 1);
  assert.equal(JSON.parse(r.stdout).diagnostics[0].code, "DUE900");
});

test("human diagnostics show location, code and a source excerpt", () => {
  const file = join(scratch.dir, "broken-human.dueto");
  writeFileSync(file, BROKEN);
  const r = runCli(["check", file]);
  assert.equal(r.status, 1);
  assert.ok(r.stderr.includes(`${file}:1:25: error[DUE110]: unknown name 'nope'`));
  assert.ok(r.stderr.includes("                        ^^^^"));
});

test("build writes an importable module with its runtime beside it", async () => {
  const out = join(scratch.dir, "out/location.mjs");
  const r = runCli(["build", LOCATION, "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(existsSync(join(scratch.dir, "out/dueto-runtime.mjs")));
  const m = await import(pathToFileURL(out).href);
  assert.equal(m.displayLabel({ tag: "Allowed", quote: { text: "x", start: 0, end: 1 } }), "Can work from Portugal");
});

test("build never writes or refreshes output for a program with errors", () => {
  const file = join(scratch.dir, "broken-build.dueto");
  writeFileSync(file, BROKEN);
  const fresh = join(scratch.dir, "never/broken.mjs");
  assert.equal(runCli(["build", file, "--out", fresh]).status, 1);
  assert.equal(existsSync(fresh), false);

  const existing = join(scratch.dir, "existing.mjs");
  writeFileSync(existing, "// previous good build\n");
  const r = runCli(["build", file, "--out", existing]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /DUE110/);
  assert.equal(readFileSync(existing, "utf8"), "// previous good build\n");
});

test("test and run refuse to execute a program with errors", () => {
  const file = join(scratch.dir, "broken-run.dueto");
  writeFileSync(file, BROKEN);
  for (const args of [["test", file], ["run", file, "--fn", "f", "--input", "x"]]) {
    const r = runCli(args);
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /DUE110/);
  }
});

test("test runs the inline source examples through the emitted module", () => {
  const r = runCli(["test", "examples/location.dueto", "--provider", "fixtures"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.trim().split("\n");
  assert.deepEqual(lines, [
    'PASS  examples/location.dueto:20  assessLocation("Remote across the EU.") -> Allowed',
    'PASS  examples/location.dueto:21  assessLocation("UK residents only.") -> Excluded',
    'PASS  examples/location.dueto:22  assessLocation("Remote. UK hours.") -> Unclear',
    "3 passed, 0 failed, 3 total (provider: fixtures)",
  ]);
});

test("a failed source example exits nonzero", () => {
  const file = join(scratch.dir, "wrong.dueto");
  writeFileSync(file, readFileSync(LOCATION, "utf8").replace('("Remote. UK hours.")       expects Unclear', '("Remote. UK hours.")       expects Allowed'));
  const r = runCli(["test", file, "--fixtures", "examples/location.fixtures.json"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL .* expected Allowed, got Unclear/);
  assert.match(r.stdout, /2 passed, 1 failed, 3 total/);
});

test("an example with no fixture fails explicitly instead of going live", () => {
  const file = join(scratch.dir, "nofixture.dueto");
  writeFileSync(file, `${readFileSync(LOCATION, "utf8")}\nexample assessLocation("Remote, worldwide.") expects Allowed\n`);
  const r = runCli(["test", file, "--fixtures", "examples/location.fixtures.json"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /got error missing_fixture/);
});

test("run prints a single JSON result", () => {
  const r = runCli(["run", "examples/location.dueto", "--fn", "assessLocation", "--input", "Remote. UK hours.", "--provider", "fixtures"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '{"ok":true,"value":{"tag":"Unclear"}}\n');
});

test("run prints the error result and exits nonzero for an assessment error", () => {
  const r = runCli(["run", "examples/location.dueto", "--fn", "assessLocation", "--input", "No recording for this."]);
  assert.equal(r.status, 1);
  const result = JSON.parse(r.stdout);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "missing_fixture");
});

test("--provider openai without configuration fails clearly and makes no request", () => {
  const r = runCli(["run", "examples/location.dueto", "--fn", "assessLocation", "--input", "Remote.", "--provider", "openai"]);
  assert.equal(r.status, 1);
  const result = JSON.parse(r.stdout);
  assert.equal(result.error.code, "missing_live_configuration");
  assert.match(result.error.message, /OPENAI_API_KEY and DUETO_OPENAI_MODEL/);
});

test("usage errors exit 2", () => {
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(["frobnicate", "x.dueto"]).status, 2);
  assert.equal(runCli(["build", "examples/location.dueto"]).status, 2);
  assert.equal(runCli(["run", "examples/location.dueto", "--fn", "nope", "--input", "x"]).status, 2);
  assert.equal(runCli(["run", "examples/location.dueto", "--fn", "displayLabel", "--input", "x"]).status, 2);
  assert.equal(runCli(["run", "examples/location.dueto", "--fn", "assessLocation", "--input", "x", "--provider", "claude"]).status, 2);
});

test("a pure export runs in a fresh Node process with no context, key or model", () => {
  const out = join(scratch.dir, "pure/delivery.mjs");
  assert.equal(runCli(["build", DELIVERY, "--out", out]).status, 0);
  const script = `
    import assert from "node:assert/strict";
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    assert.equal(process.env.DUETO_OPENAI_MODEL, undefined);
    const delivery = await import(${JSON.stringify(pathToFileURL(out).href)});
    const tracked = delivery.describeDelivery({ tag: "Tracked", quote: { text: "AB123", start: 0, end: 5 } });
    const unknown = delivery.describeDelivery({ tag: "Unknown" });
    assert.equal(tracked, "Tracking reference found");
    assert.equal(unknown, "No tracking reference");
    assert.equal(delivery.describeDelivery.constructor.name, "Function");
    console.log(JSON.stringify([tracked, unknown]));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { env: offlineEnv(), cwd: scratch.dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '["Tracking reference found","No tracking reference"]\n');
});

test("rule change: adding ContractorOnly(Quote) fails the check until displayLabel handles it", () => {
  const original = readFileSync(LOCATION, "utf8");
  assert.equal((original.match(/^\s+\| \w+/gm) ?? []).length, 3, "the shipped example keeps three variants");

  // Step 1: the product rule changes. A fourth verdict is added to the union only.
  const file = join(scratch.dir, "location-rule-change.dueto");
  const widened = original.replace("    | Unclear\n", "    | Unclear\n    | ContractorOnly(Quote)\n");
  assert.notEqual(widened, original);
  writeFileSync(file, widened);

  const failing = runCli(["check", file, "--json"]);
  assert.equal(failing.status, 1);
  assert.deepEqual(JSON.parse(failing.stdout), {
    ok: false,
    file,
    diagnostics: [
      {
        code: "DUE121",
        severity: "error",
        message: "non-exhaustive match on 'PortugalEligibility': missing ContractorOnly",
        file,
        start: { line: 14, column: 5 },
        end: { line: 14, column: 19 },
      },
    ],
  });
  const out = join(scratch.dir, "rule-change/location.mjs");
  assert.equal(runCli(["build", file, "--out", out]).status, 1);
  assert.equal(existsSync(out), false);

  // Step 2: the developer adds the branch the compiler asked for.
  const fixed = widened.replace(
    '        Unclear     => "Location needs checking"\n',
    '        Unclear     => "Location needs checking"\n        ContractorOnly(_) => "Contractors only"\n',
  );
  assert.notEqual(fixed, widened);
  writeFileSync(file, fixed);
  const passing = runCli(["check", file, "--json"]);
  assert.equal(passing.status, 0);
  assert.deepEqual(JSON.parse(passing.stdout), { ok: true, file, diagnostics: [] });

  // The old recordings were keyed by the three-variant contract, so they no
  // longer apply: the widened program reports missing fixtures, not stale answers.
  const stale = runCli(["run", file, "--fn", "assessLocation", "--input", "Remote. UK hours.", "--fixtures", "examples/location.fixtures.json"]);
  assert.equal(stale.status, 1);
  assert.equal(JSON.parse(stale.stdout).error.code, "missing_fixture");
});
