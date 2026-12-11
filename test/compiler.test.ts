import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { codes, compile, data, LOCATION, LOCATION_TYPES, stubProvider, withModule } from "./helpers.js";

test("the shipped location example compiles without diagnostics", () => {
  const result = compile(readFileSync(LOCATION, "utf8"));
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.ok, true);
  assert.match(result.js!, /export async function assessLocation\(advert, __dueto_ctx\)/);
  assert.match(result.js!, /export function displayLabel\(decision\)/);
});

test("a pure-only program emits no runtime import", () => {
  const result = compile(`type D = | Tracked(Quote) | Unknown\nfn describe(d: D) -> Text { match d { Tracked(_) => "t" Unknown => "u" } }`);
  assert.equal(result.ok, true);
  assert.equal(result.needsRuntime, false);
  assert.doesNotMatch(result.js!, /import /);
});

test("string literals support escaped quotes, backslashes and newlines", async () => {
  const source = String.raw`fn banner(name: Text) -> Text { "say \"hi\"\nC:\\tmp\tend" }`;
  await withModule(source, (m) => {
    assert.equal(m.banner("x"), 'say "hi"\nC:\\tmp\tend');
  });
});

test("literals are emitted as data, never as code", async () => {
  const hostile = "`${globalThis.__dueto_pwned = 1}` '); globalThis.__dueto_pwned = 1; (' */ </script>     \\";
  const literal = hostile.replace(/\\/g, "\\\\");
  const source = `type V = | A(Quote) | B\nfn label(x: Text) -> Text { "${literal}" }\nfn ask(x: Text) -> Result<V, ModelError> uses Model { infer V from x { "${literal}" } }`;
  await withModule(source, async (m) => {
    assert.equal(m.label("x"), hostile);
    const provider = stubProvider(data("B", null));
    await m.ask("input", { model: provider });
    assert.equal(provider.requests[0]!.instruction, hostile);
    assert.equal((globalThis as any).__dueto_pwned, undefined);
  });
});

test("line comments are ignored", () => {
  assert.equal(compile(`// header\nfn f(x: Text) -> Text { x } // trailing`).ok, true);
});

test("spans are one-based with exclusive ends", () => {
  const result = compile(`fn f(x: Text) -> Text {\n    nope\n}`);
  assert.deepEqual(result.diagnostics, [
    {
      code: "DUE110",
      severity: "error",
      message: "unknown name 'nope'",
      file: "test.dueto",
      start: { line: 2, column: 5 },
      end: { line: 2, column: 9 },
    },
  ]);
});

test("columns count UTF-16 code units after an astral character", () => {
  const result = compile(`fn f(x: Text) -> Text { "😀" } #`);
  assert.deepEqual(codes(result), ["DUE001"]);
  assert.deepEqual(result.diagnostics[0]!.start, { line: 1, column: 32 });
  assert.deepEqual(result.diagnostics[0]!.end, { line: 1, column: 33 });
});

const rejected: Array<[name: string, source: string, code: string, message?: RegExp]> = [
  ["unexpected character", `fn f(x: Text) -> Text { x } #`, "DUE001"],
  ["unterminated string", `fn f(x: Text) -> Text { "abc }`, "DUE002"],
  ["raw newline in string", `fn f(x: Text) -> Text { "abc\ndef" }`, "DUE002"],
  ["invalid escape", String.raw`fn f(x: Text) -> Text { "a\qb" }`, "DUE003"],
  ["syntax error", `fn f(x: Text) -> Text { }`, "DUE010", /expected an expression/],
  ["two parameters", `fn f(x: Text, y: Text) -> Text { x }`, "DUE010", /exactly one parameter/],
  ["two expressions in a body", `fn f(x: Text) -> Text { x x }`, "DUE010", /single expression/],
  ["duplicate type", `type A = | X\ntype A = | Y`, "DUE100"],
  ["duplicate function", `fn f(x: Text) -> Text { x }\nfn f(x: Text) -> Text { x }`, "DUE100"],
  ["duplicate variant", `type A = | X | X`, "DUE101"],
  ["unknown parameter type", `fn f(x: Nope) -> Text { "a" }`, "DUE102"],
  ["unknown return type", `fn f(x: Text) -> Nope { x }`, "DUE102"],
  ["payload other than Quote", `type A = | X(Text)`, "DUE103"],
  ["Result as a parameter", `type A = | X\nfn f(x: Result<A, ModelError>) -> Text { "a" }`, "DUE104"],
  ["Result with a foreign error type", `type A = | X\nfn f(x: Text) -> Result<A, Text> uses Model { infer A from x { "i" } }`, "DUE104"],
  ["Quote as a parameter", `fn f(x: Quote) -> Text { "a" }`, "DUE104"],
  ["redefining a built-in type", `type Text = | X`, "DUE105"],
  ["JavaScript reserved function name", `fn delete(x: Text) -> Text { x }`, "DUE105"],
  ["JavaScript reserved parameter name", `fn f(class: Text) -> Text { "a" }`, "DUE105"],
  ["unknown name", `fn f(x: Text) -> Text { y }`, "DUE110"],
  ["unknown function", `fn f(x: Text) -> Text { g(x) }`, "DUE111"],
  ["argument type", `${LOCATION_TYPES}\nfn f(x: Text) -> Text { displayLabel(x) }`, "DUE112"],
  ["return type", `${LOCATION_TYPES}\nfn f(d: PortugalEligibility) -> PortugalEligibility { displayLabel(d) }`, "DUE113"],
  ["match on Text", `fn f(x: Text) -> Text { match x { A => "a" } }`, "DUE120"],
  ["repeated branch", `type A = | X | Y\nfn f(a: A) -> Text { match a { X => "x" X => "again" Y => "y" } }`, "DUE122"],
  ["unknown branch", `type A = | X | Y\nfn f(a: A) -> Text { match a { X => "x" Y => "y" Z => "z" } }`, "DUE123"],
  ["missing payload pattern", `type A = | X(Quote)\nfn f(a: A) -> Text { match a { X => "x" } }`, "DUE124"],
  ["payload pattern on a bare variant", `type A = | X\nfn f(a: A) -> Text { match a { X(_) => "x" } }`, "DUE124"],
  ["branch that is not Text", `type A = | X\nfn f(a: A) -> Text { match a { X => a } }`, "DUE125"],
  ["payload binding", `type A = | X(Quote)\nfn f(a: A) -> Text { match a { X(q) => "x" } }`, "DUE126"],
  ["unknown effect", `fn f(x: Text) -> Text uses Http { x }`, "DUE131"],
  ["infer to Text", `fn f(x: Text) -> Text uses Model { infer Text from x { "i" } }`, "DUE140"],
  ["infer from a union", `type A = | X\nfn f(a: A) -> Result<A, ModelError> uses Model { infer A from a { "i" } }`, "DUE141"],
  ["example of an unknown function", `example nope("a") expects X`, "DUE150"],
  ["example input type", `${LOCATION_TYPES}\nexample displayLabel("a") expects Allowed`, "DUE151"],
  ["example expecting an unknown variant", `${LOCATION_TYPES}\nexample assessLocation("a") expects Maybe`, "DUE152", /Allowed, Excluded, Unclear/],
  ["example of a Text function", `fn f(x: Text) -> Text { x }\nexample f("a") expects X`, "DUE153"],
];

for (const [name, source, code, message] of rejected) {
  test(`rejects: ${name} (${code})`, () => {
    const result = compile(source);
    assert.equal(result.ok, false);
    assert.equal(result.js, null, "no JavaScript may exist for a program with errors");
    assert.ok(codes(result).includes(code), `expected ${code}, got ${JSON.stringify(result.diagnostics)}`);
    if (message) assert.match(result.diagnostics.find((d) => d.code === code)!.message, message);
    for (const d of result.diagnostics) {
      assert.equal(d.severity, "error");
      assert.ok(d.start.line >= 1 && d.start.column >= 1);
      assert.ok(d.end.line > d.start.line || d.end.column >= d.start.column);
    }
  });
}

test("passing Result<PortugalEligibility, ModelError> to displayLabel is a type error", () => {
  const source = `${LOCATION_TYPES}
fn labelAdvert(advert: Text) -> Text uses Model {
    displayLabel(assessLocation(advert))
}`;
  const result = compile(source);
  assert.deepEqual(codes(result), ["DUE112"]);
  assert.equal(
    result.diagnostics[0]!.message,
    "function 'displayLabel' expects PortugalEligibility but received Result<PortugalEligibility, ModelError>",
  );
  assert.equal(result.js, null);
});

test("infer requires the enclosing function to declare uses Model", () => {
  const result = compile(`type A = | X\nfn f(x: Text) -> Result<A, ModelError> { infer A from x { "i" } }`);
  assert.deepEqual(codes(result), ["DUE130"]);
  assert.match(result.diagnostics[0]!.message, /declare 'uses Model' on function 'f'/);
});

test("calling a Model function requires the caller to declare uses Model", () => {
  const result = compile(`${LOCATION_TYPES}\nfn again(advert: Text) -> Result<PortugalEligibility, ModelError> { assessLocation(advert) }`);
  assert.deepEqual(codes(result), ["DUE130"]);
  assert.match(result.diagnostics[0]!.message, /calling 'assessLocation' requires the Model effect/);
});

test("a non-exhaustive match names every missing variant", () => {
  const result = compile(`type A = | X(Quote) | Y | Z\nfn f(a: A) -> Text {\n    match a {\n        Y => "y"\n    }\n}`);
  assert.deepEqual(codes(result), ["DUE121"]);
  const [d] = result.diagnostics;
  assert.equal(d!.message, "non-exhaustive match on 'A': missing X, Z");
  assert.deepEqual([d!.start, d!.end], [{ line: 3, column: 5 }, { line: 3, column: 12 }]);
});

test("one syntax error does not hide the next declaration's error", () => {
  const result = compile(`fn f(x: Text) -> Text { }\nfn g(x: Text) -> Text { ) }`);
  assert.deepEqual(codes(result), ["DUE010", "DUE010"]);
});

test("the compiler threads the context through calls between Model functions", async () => {
  const source = `${LOCATION_TYPES}\nfn assessAgain(advert: Text) -> Result<PortugalEligibility, ModelError> uses Model { assessLocation(advert) }`;
  assert.match(compile(source).js!, /return await assessLocation\(advert, __dueto_ctx\);/);
  await withModule(source, async (m) => {
    const provider = stubProvider(data("Unclear", null));
    assert.deepEqual(await m.assessAgain("x", { model: provider }), { ok: true, value: { tag: "Unclear" } });
    assert.equal(provider.requests.length, 1);
  });
});

test("functions may be called before they are declared, and pure calls nest", async () => {
  const source = `fn outer(x: Text) -> Text { inner(inner(x)) }\nfn inner(x: Text) -> Text { x }`;
  await withModule(source, (m) => assert.equal(m.outer("same"), "same"));
});

test("a compiled match rejects a value outside the union at run time", async () => {
  await withModule(LOCATION_TYPES, (m) => {
    assert.equal(m.displayLabel({ tag: "Unclear" }), "check");
    assert.throws(() => m.displayLabel({ tag: "ContractorOnly" }), TypeError);
    assert.throws(() => m.displayLabel(null), TypeError);
  });
});

test("the same compiler handles a program with different names, prompt and union", async () => {
  const source = `type Sentiment = | Positive(Quote) | Negative(Quote) | Mixed(Quote) | Neutral
fn rate(review: Text) -> Result<Sentiment, ModelError> uses Model { infer Sentiment from review { "Rate it." } }
fn emoji(s: Sentiment) -> Text { match s { Positive(_) => "+" Negative(_) => "-" Mixed(_) => "~" Neutral => "0" } }
example rate("Loved it.") expects Positive`;
  await withModule(source, async (m) => {
    const provider = stubProvider(data("Mixed", "but slow"));
    const result = await m.rate("Great but slow.", { model: provider });
    assert.deepEqual(result, { ok: true, value: { tag: "Mixed", quote: { text: "but slow", start: 6, end: 14 } } });
    assert.equal(m.emoji(result.value), "~");
    assert.deepEqual(provider.requests[0], {
      instruction: "Rate it.",
      input: "Great but slow.",
      contract: {
        name: "Sentiment",
        variants: [
          { name: "Positive", payload: "Quote" },
          { name: "Negative", payload: "Quote" },
          { name: "Mixed", payload: "Quote" },
          { name: "Neutral", payload: null },
        ],
      },
    });
    assert.deepEqual(m.__dueto.examples, [{ fn: "rate", input: "Loved it.", expects: "Positive", line: 4 }]);
  });
});
