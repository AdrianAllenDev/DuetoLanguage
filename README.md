# Dueto Language

Dueto is a small typed language for backend decisions that compiles to plain JavaScript ES modules for Node.js. Version 0.1 covers one kind of program: a tagged union, a model-backed function that classifies text into that union with quoted evidence, and pure functions that match on the result.

```
type PortugalEligibility =
    | Allowed(Quote)
    | Excluded(Quote)
    | Unclear

fn assessLocation(advert: Text) -> Result<PortugalEligibility, ModelError> uses Model {
    infer PortugalEligibility from advert {
        "Can a person live in Portugal and do this role? ..."
    }
}

fn displayLabel(decision: PortugalEligibility) -> Text {
    match decision {
        Allowed(_)  => "Can work from Portugal"
        Excluded(_) => "Location excludes Portugal"
        Unclear     => "Location needs checking"
    }
}

example assessLocation("Remote across the EU.")   expects Allowed
```

The full program is [examples/location.dueto](examples/location.dueto). A second, unrelated program is [examples/delivery.dueto](examples/delivery.dueto).

## Setup

Requires Node.js 22 or later (developed and tested on 24.8). Dependencies are locked in `package-lock.json`.

```sh
npm ci
npm run build     # compiles the TypeScript toolchain to dist/
npm test          # rebuilds, then runs the suite; offline, no API key needed
```

## Five-minute demo

```sh
npm run demo
```

The demo runs offline and asserts each thing it prints:

| Step | What you can check |
| --- | --- |
| 2 | A decisive verdict carries an exact span: `advert.slice(21, 59)` equals the quote. |
| 3 | A provider that invents a quote gets `ungrounded_evidence`, not a verdict. |
| 4 | An ambiguous advert is a successful `{ok:true,value:{tag:"Unclear"}}`. |
| 5 | A provider timeout returns `{ok:false,error:{code:"provider_timeout"}}`. It is never turned into `Unclear`. |
| 6 | Adding `ContractorOnly(Quote)` to the union makes `check` fail with `DUE121 ... missing ContractorOnly` at the `match`; adding the branch makes it pass. |
| 7 | The host script maps results to `eligible`, `needs_review` and `assessment_failed`. |

These checks cover structure and evidence, not judgement: a quote that is copied correctly from the advert can still be read wrongly by the model. The labelled corpus and the live evaluation below are how interpretation is measured.

## Commands

### Offline (default)

```sh
npm run --silent dueto -- check examples/location.dueto --json
npm run --silent dueto -- build examples/location.dueto --out build/location.mjs
npm run --silent dueto -- test examples/location.dueto --provider fixtures
npm run --silent dueto -- run examples/location.dueto --fn assessLocation --input "Remote. UK hours." --provider fixtures
node examples/host.mjs        # after the build command above
```

- `check` reports diagnostics. With `--json` it always prints one JSON document: `{ ok, file, diagnostics: [{ code, severity, message, file, start: {line, column}, end: {line, column} }] }`. Lines and columns are one-based, columns count UTF-16 code units, and `end` is exclusive.
- `build` writes the module and, when the program uses `infer`, `dueto-runtime.mjs` beside it. Use an `.mjs` output path. A program with errors writes nothing and leaves any earlier output untouched.
- `test` compiles the program, imports the generated module and runs every `example`.
- `run` calls one Text-taking function and prints its result as a single line of JSON.

Exit status is 0 on success, 1 for a compile error, a failed example or an `{ok:false}` result, and 2 for a usage error.

The provider defaults to `fixtures`, replayed from `<source>.fixtures.json` beside the source file (override with `--fixtures <path>`). Each recording is keyed by a SHA-256 fingerprint of the instruction, the input and the response contract. A request with no recording returns `missing_fixture`; nothing falls back to a live model. After an intentional change to the instruction or the union, review the recordings and run `npm run fixtures:rekey`.

### Live (opt-in)

```sh
export OPENAI_API_KEY=...
export DUETO_OPENAI_MODEL=...     # a model that supports structured outputs

npm run eval:live                 # up to 8 requests: the labelled corpus
npm run --silent dueto -- run examples/location.dueto --fn assessLocation --input "Remote across the EU." --provider openai
node examples/host.mjs --live "Remote across the EU."
```

`eval:live` sends only the eight adverts in `examples/corpus/location.inputs.json`, then compares against `examples/corpus/location.labels.json` and prints actual vs expected verdict and quote per case, exact matches out of eight, mismatches, and provider or validation errors. If either variable is missing it prints a configuration error and exits with status 2 before any request.

The adapter uses the OpenAI Responses API with a strict JSON schema derived from the union, a 30-second timeout and automatic retries disabled, so each classification is exactly one request. The instruction is sent as `instructions`; the advert is sent as the user input. Checking, building and importing a program never contact a model.

## Using a compiled module from Node

```js
import { assessLocation, displayLabel } from "./build/location.mjs";
import { createFixtureProvider } from "./dist/src/index.js"; // or createOpenAIProvider

const ctx = { model: createFixtureProvider({ path: "examples/location.fixtures.json" }) };

const result = await assessLocation(advert, ctx);   // uses Model: async, context last
if (result.ok) displayLabel(result.value);          // pure: synchronous, no context
```

Pure functions are synchronous exports with no context and no dependency on keys or providers. Functions declared `uses Model` are async and take the context as their final argument; the compiler passes it along when one Model function calls another.

**Context.** `{ model }`, where `model.infer({ instruction, input, contract })` returns `{ ok: true, data }` with raw data or `{ ok: false, error: { code, message } }`. `contract` is `{ name, variants: [{ name, payload: "Quote" | null }] }`, derived from the Dueto union. A provider is an ordinary object, so a host can wrap its own client.

**Wire format.** Every provider, fixtures included, must answer with an object containing exactly `tag` and `quote`: `tag` is a declared variant name; `quote` is a non-blank string for a `Quote` variant and `null` otherwise. The runtime validates this for every reply.

**Success.** Plain data:

```json
{ "ok": true, "value": { "tag": "Unclear" } }
{ "ok": true, "value": { "tag": "Allowed", "quote": { "text": "You may work from anywhere in Portugal", "start": 21, "end": 59 } } }
```

`start` and `end` are zero-based UTF-16 indices of the first exact occurrence of the quote in the input, with an exclusive end, so `input.slice(start, end) === text`. No normalization is applied.

**Failure.** `{ "ok": false, "error": { "code": "...", "message": "..." } }`. Model functions return errors; they do not throw.

| Code | Meaning |
| --- | --- |
| `invalid_provider_shape` | Reply is not exactly `{tag, quote}`, or the quote is blank, missing, or present on a payload-free variant. |
| `unsupported_variant` | `tag` is not a variant of the union. |
| `ungrounded_evidence` | The quote does not appear verbatim in the input. |
| `provider_refusal` | The model refused. |
| `provider_timeout` | The request timed out. |
| `provider_failure` | Transport or API failure, or the provider threw. |
| `incomplete_response` | The provider stopped before finishing its answer. |
| `missing_fixture` | No recording for this instruction, input and contract. |
| `missing_live_configuration` | `OPENAI_API_KEY` or `DUETO_OPENAI_MODEL` is not set. |
| `missing_context` | A Model function was called without `{ model }`. |
| `invalid_input` | A Model function was called with a non-string input. |

`Unclear` is a domain answer and only ever comes from a valid provider reply.

## Language subset (v0.1)

One file per compilation. `//` starts a line comment.

- **Unions:** `type Name = | A(Quote) | B`. A variant has no payload or one `Quote`.
- **Functions:** `fn name(param: Type) -> Type [uses Model] { expression }`. One parameter; the body is a single expression. Parameters are `Text` or a union; return types are `Text`, a union, or `Result<Union, ModelError>`.
- **Expressions:** Text literals (`\"`, `\\`, `\n`, `\t`, `\r` escapes; a literal stays on one line), the parameter, calls `f(x)`, `match`, and `infer`.
- **match:** on a union value, exhaustive, each branch producing Text. Patterns are `Variant` or `Variant(_)`.
- **infer:** `infer Union from text { "instruction" }` has type `Result<Union, ModelError>`.
- **Effects:** a function that uses `infer`, or calls a function declared `uses Model`, must declare `uses Model`. `Model` is the only effect in v0.1.
- **Examples:** `example fn("input") expects Variant`, checked at compile time and executed by `dueto test`.

`Result` cannot be matched inside Dueto yet; the JavaScript caller handles both paths. The checker reports unknown and duplicate names, argument and return type mismatches, missing, repeated and unknown `match` branches, missing effects, and invalid examples. Diagnostic codes (`DUE001`–`DUE153`) are listed in [src/compiler/diagnostics.ts](src/compiler/diagnostics.ts) and are stable.

## Example output

```
$ npm run --silent dueto -- test examples/location.dueto --provider fixtures
PASS  examples/location.dueto:20  assessLocation("Remote across the EU.") -> Allowed
PASS  examples/location.dueto:21  assessLocation("UK residents only.") -> Excluded
PASS  examples/location.dueto:22  assessLocation("Remote. UK hours.") -> Unclear
3 passed, 0 failed, 3 total (provider: fixtures)

$ npm run --silent dueto -- run examples/location.dueto --fn assessLocation --input "Remote. UK hours." --provider fixtures
{"ok":true,"value":{"tag":"Unclear"}}
```

A compiler diagnostic, after adding a fourth variant without a branch:

```
location.dueto:14:5: error[DUE121]: non-exhaustive match on 'PortugalEligibility': missing ContractorOnly
  14 |     match decision {
     |     ^^^^^^^^^^^^^^
1 error
```

## The compiler/runtime boundary

The compiler (tokenizer, parser, checker, emitter in `src/compiler/`) knows only the language: types, effects by name, and how to emit JavaScript. It never imports a provider, reads the environment or knows what an advert is. For `infer` it emits a call carrying three things from the source: the union as a response contract, the instruction, and the input expression. Everything that happens at run time belongs to the runtime (`src/runtime/core.ts`, a single dependency-free file copied beside each build): asking the provider in the context, validating the reply against the contract, locating the quote in the input, and shaping the `{ok, ...}` result. Providers (`src/providers/`) are host-side adapters that turn a request into raw data; they are trusted for transport only, and their output is validated like any other input. `check`, `build`, `test` and `run` share one compile path, and `test` and `run` execute the emitted JavaScript rather than interpreting the source.

## Acceptance tests

`npm test` covers the eight labelled adverts through the emitted module (`test/fixtures.test.ts`), the inline source examples and the rule-change regression that adds `ContractorOnly(Quote)` (`test/cli.test.ts`), grounding and validation (`test/runtime.test.ts`), the OpenAI adapter against a stubbed transport (`test/openai.test.ts`) and the checker (`test/compiler.test.ts`). The suite deletes `OPENAI_API_KEY` and `DUETO_OPENAI_MODEL` from the environment of every CLI process it starts.

## Roadmap

Dueto is intended to grow until a backend such as Ottertunity's can be written in it while still running as a compiled Node.js service. The next steps are typed host adapters (declared host functions with their own effects for HTTP, authentication and storage), records, sequencing, and matching on `Result` inside Dueto so a workflow can handle both paths itself. After that comes endpoint-by-endpoint migration: a Dueto workflow behind an existing handler, then a complete AI-free endpoint, then a model-using route, then the remaining operations. Each migrated endpoint keeps its existing client-facing API contract.

## Layout

```
src/compiler/    lexer, parser, checker, emitter, diagnostics
src/runtime/     core.ts: the runtime copied beside builds as dueto-runtime.mjs
src/providers/   fixture.ts, openai.ts
src/cli.ts       the dueto command
examples/        location.dueto, delivery.dueto, fixtures, corpus, host.mjs
scripts/         demo.mjs, eval-live.mjs, rekey-fixtures.mjs
test/            node:test suites
```
