import type { Expr, FnDecl, Program, TypeRef, UnionDecl } from "./ast.js";
import { Codes, type DiagnosticBag } from "./diagnostics.js";

/** Semantic types. `error` marks an already-reported problem and suppresses cascades. */
export type Type =
  | { kind: "text" }
  | { kind: "union"; name: string }
  | { kind: "result"; ok: Type }
  | { kind: "error" };

export interface VariantInfo {
  name: string;
  payload: "Quote" | null;
}

export interface UnionInfo {
  name: string;
  variants: VariantInfo[];
}

export interface FnInfo {
  name: string;
  paramName: string;
  paramType: Type;
  returnType: Type;
  /** Declared effects by name, de-duplicated, in source order. */
  effects: string[];
  decl: FnDecl;
}

export interface ExampleInfo {
  fn: string;
  input: string;
  expects: string;
  line: number;
}

export interface CheckedProgram {
  unions: UnionInfo[];
  functions: FnInfo[];
  examples: ExampleInfo[];
}

/** Effects the v0.1 grammar recognises. Effects are plain names everywhere else. */
export const KNOWN_EFFECTS = new Set(["Model"]);

const BUILTIN_TYPES = new Set(["Text", "Quote", "Result", "ModelError"]);

// Names that cannot be emitted as JavaScript bindings in an ES module.
const JS_RESERVED = new Set([
  "arguments", "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "enum", "eval", "export", "extends", "false", "finally",
  "for", "function", "if", "implements", "import", "in", "instanceof", "interface", "let", "new",
  "null", "package", "private", "protected", "public", "return", "static", "super", "switch",
  "this", "throw", "true", "try", "typeof", "undefined", "var", "void", "while", "with", "yield",
]);

export function typeToString(type: Type): string {
  switch (type.kind) {
    case "text":
      return "Text";
    case "union":
      return type.name;
    case "result":
      return `Result<${typeToString(type.ok)}, ModelError>`;
    case "error":
      return "<error>";
  }
}

function sameType(a: Type, b: Type): boolean {
  if (a.kind === "text" && b.kind === "text") return true;
  if (a.kind === "union" && b.kind === "union") return a.name === b.name;
  if (a.kind === "result" && b.kind === "result") return sameType(a.ok, b.ok);
  return false;
}

const ERROR: Type = { kind: "error" };
const TEXT: Type = { kind: "text" };

export function check(program: Program, diagnostics: DiagnosticBag): CheckedProgram {
  const unions = new Map<string, UnionInfo>();
  const functions = new Map<string, FnInfo>();

  const checkBindingName = (name: string, what: string, span: FnDecl["span"]): void => {
    if (JS_RESERVED.has(name) || name.startsWith("__dueto")) {
      diagnostics.error(
        Codes.ReservedName,
        `'${name}' is reserved and cannot be used as a ${what} name`,
        span,
      );
    }
  };

  // Pass 1: union declarations.
  const unionDecls = program.decls.filter((d): d is UnionDecl => d.kind === "union");
  for (const decl of unionDecls) {
    const name = decl.name.name;
    if (BUILTIN_TYPES.has(name)) {
      diagnostics.error(Codes.ReservedName, `'${name}' is a built-in type and cannot be redefined`, decl.name.span);
      continue;
    }
    if (unions.has(name)) {
      diagnostics.error(Codes.DuplicateDefinition, `type '${name}' is already defined`, decl.name.span);
      continue;
    }
    const variants: VariantInfo[] = [];
    for (const variant of decl.variants) {
      if (variants.some((v) => v.name === variant.name.name)) {
        diagnostics.error(
          Codes.DuplicateVariant,
          `variant '${variant.name.name}' is already declared in '${name}'`,
          variant.name.span,
        );
        continue;
      }
      if (variant.payload !== null && (variant.payload.name.name !== "Quote" || variant.payload.args.length > 0)) {
        diagnostics.error(
          Codes.InvalidPayloadType,
          `variant '${variant.name.name}' may carry only a Quote payload in v0.1`,
          variant.payload.span,
        );
      }
      variants.push({ name: variant.name.name, payload: variant.payload === null ? null : "Quote" });
    }
    unions.set(name, { name, variants });
  }

  const resolveType = (ref: TypeRef, position: "parameter" | "return" | "infer"): Type => {
    const name = ref.name.name;
    if (name === "Result") {
      if (position !== "return") {
        diagnostics.error(Codes.InvalidTypeUse, "Result is only valid as a function return type", ref.span);
        return ERROR;
      }
      const [okRef, errRef] = ref.args;
      if (ref.args.length !== 2 || okRef === undefined || errRef === undefined) {
        diagnostics.error(Codes.InvalidTypeUse, "Result takes two arguments: Result<T, ModelError>", ref.span);
        return ERROR;
      }
      if (errRef.name.name !== "ModelError" || errRef.args.length > 0) {
        diagnostics.error(Codes.InvalidTypeUse, "the error type of Result must be ModelError", errRef.span);
        return ERROR;
      }
      const ok = resolveType(okRef, "infer");
      if (ok.kind === "error") return ERROR;
      if (ok.kind !== "union") {
        diagnostics.error(
          Codes.InvalidTypeUse,
          `the success type of Result must be a union type, found ${typeToString(ok)}`,
          okRef.span,
        );
        return ERROR;
      }
      return { kind: "result", ok };
    }
    if (ref.args.length > 0) {
      diagnostics.error(Codes.InvalidTypeUse, `type '${name}' does not take type arguments`, ref.span);
      return ERROR;
    }
    if (name === "Text") return TEXT;
    if (name === "Quote") {
      diagnostics.error(Codes.InvalidTypeUse, "Quote is only valid as a variant payload", ref.span);
      return ERROR;
    }
    if (name === "ModelError") {
      diagnostics.error(Codes.InvalidTypeUse, "ModelError is only valid inside Result<T, ModelError>", ref.span);
      return ERROR;
    }
    if (unions.has(name)) return { kind: "union", name };
    diagnostics.error(Codes.UnknownType, `unknown type '${name}'`, ref.name.span);
    return ERROR;
  };

  // Pass 2: function signatures, so bodies may call functions declared later.
  const fnDecls = program.decls.filter((d): d is FnDecl => d.kind === "fn");
  for (const decl of fnDecls) {
    const name = decl.name.name;
    checkBindingName(name, "function", decl.name.span);
    checkBindingName(decl.param.name.name, "parameter", decl.param.name.span);
    const paramType = resolveType(decl.param.type, "parameter");
    const returnType = resolveType(decl.returnType, "return");
    const effects: string[] = [];
    for (const effect of decl.effects) {
      if (!KNOWN_EFFECTS.has(effect.name)) {
        diagnostics.error(
          Codes.UnknownEffect,
          `unknown effect '${effect.name}'; v0.1 recognises only Model`,
          effect.span,
        );
      } else if (!effects.includes(effect.name)) {
        effects.push(effect.name);
      }
    }
    if (functions.has(name)) {
      diagnostics.error(Codes.DuplicateDefinition, `function '${name}' is already defined`, decl.name.span);
      continue;
    }
    functions.set(name, { name, paramName: decl.param.name.name, paramType, returnType, effects, decl });
  }
  for (const fn of functions.values()) {
    if (functions.has(fn.paramName)) {
      diagnostics.error(
        Codes.ReservedName,
        `parameter '${fn.paramName}' has the same name as a function; rename one of them`,
        fn.decl.param.name.span,
      );
    }
  }

  // Pass 3: function bodies.
  for (const fn of functions.values()) {
    const requireEffect = (effect: string, reason: string, span: Expr["span"]): void => {
      if (!fn.effects.includes(effect)) {
        diagnostics.error(
          Codes.MissingEffect,
          `${reason} requires the ${effect} effect; declare 'uses ${effect}' on function '${fn.name}'`,
          span,
        );
      }
    };

    const typeOf = (expr: Expr): Type => {
      switch (expr.kind) {
        case "string":
          return TEXT;
        case "name": {
          if (expr.name === fn.paramName) return fn.paramType;
          diagnostics.error(Codes.UnknownName, `unknown name '${expr.name}'`, expr.span);
          return ERROR;
        }
        case "call": {
          const argType = typeOf(expr.arg);
          const callee = functions.get(expr.callee.name);
          if (callee === undefined) {
            diagnostics.error(Codes.UnknownFunction, `unknown function '${expr.callee.name}'`, expr.callee.span);
            return ERROR;
          }
          if (argType.kind !== "error" && callee.paramType.kind !== "error" && !sameType(argType, callee.paramType)) {
            diagnostics.error(
              Codes.ArgumentTypeMismatch,
              `function '${callee.name}' expects ${typeToString(callee.paramType)} but received ${typeToString(argType)}`,
              expr.arg.span,
            );
          }
          for (const effect of callee.effects) {
            requireEffect(effect, `calling '${callee.name}'`, expr.span);
          }
          return callee.returnType;
        }
        case "infer": {
          const target = resolveType(expr.target, "infer");
          const inputType = typeOf(expr.input);
          if (inputType.kind !== "error" && inputType.kind !== "text") {
            diagnostics.error(
              Codes.InferInputNotText,
              `infer reads from Text but received ${typeToString(inputType)}`,
              expr.input.span,
            );
          }
          requireEffect("Model", "infer", expr.span);
          if (target.kind === "error") return ERROR;
          if (target.kind !== "union") {
            diagnostics.error(
              Codes.InferTargetNotUnion,
              `infer needs a union type to produce, found ${typeToString(target)}`,
              expr.target.span,
            );
            return ERROR;
          }
          return { kind: "result", ok: target };
        }
        case "match": {
          const scrutinee = typeOf(expr.scrutinee);
          const union = scrutinee.kind === "union" ? unions.get(scrutinee.name) : undefined;
          if (scrutinee.kind !== "error" && union === undefined) {
            const hint = scrutinee.kind === "result" ? "; a Result is handled by the JavaScript caller in v0.1" : "";
            diagnostics.error(
              Codes.MatchOnNonUnion,
              `match needs a union value but received ${typeToString(scrutinee)}${hint}`,
              expr.scrutinee.span,
            );
          }
          const seen = new Set<string>();
          for (const arm of expr.arms) {
            if (union !== undefined) {
              const variant = union.variants.find((v) => v.name === arm.variant.name);
              if (variant === undefined) {
                diagnostics.error(
                  Codes.UnknownBranch,
                  `'${arm.variant.name}' is not a variant of '${union.name}'`,
                  arm.variant.span,
                );
              } else if (seen.has(variant.name)) {
                diagnostics.error(
                  Codes.DuplicateBranch,
                  `variant '${variant.name}' is matched more than once`,
                  arm.variant.span,
                );
              } else {
                seen.add(variant.name);
                if (variant.payload !== null && arm.payload === null) {
                  diagnostics.error(
                    Codes.BranchPayloadMismatch,
                    `variant '${variant.name}' carries a Quote; write ${variant.name}(_)`,
                    arm.variant.span,
                  );
                } else if (variant.payload === null && arm.payload !== null) {
                  diagnostics.error(
                    Codes.BranchPayloadMismatch,
                    `variant '${variant.name}' has no payload; write ${variant.name} without parentheses`,
                    arm.payload.span,
                  );
                }
              }
            }
            if (arm.payload !== null && arm.payload.name !== "_") {
              diagnostics.error(
                Codes.UnsupportedBinding,
                `payload bindings are not supported in v0.1; discard the payload with _ instead of '${arm.payload.name}'`,
                arm.payload.span,
              );
            }
            const armType = typeOf(arm.body);
            if (armType.kind !== "error" && armType.kind !== "text") {
              diagnostics.error(
                Codes.BranchNotText,
                `match branches must produce Text but this one produces ${typeToString(armType)}`,
                arm.body.span,
              );
            }
          }
          if (union !== undefined) {
            const missing = union.variants.filter((v) => !seen.has(v.name)).map((v) => v.name);
            if (missing.length > 0) {
              diagnostics.error(
                Codes.NonExhaustiveMatch,
                `non-exhaustive match on '${union.name}': missing ${missing.join(", ")}`,
                expr.headSpan,
              );
            }
          }
          return TEXT;
        }
      }
    };

    const bodyType = typeOf(fn.decl.body);
    if (bodyType.kind !== "error" && fn.returnType.kind !== "error" && !sameType(bodyType, fn.returnType)) {
      diagnostics.error(
        Codes.ReturnTypeMismatch,
        `function '${fn.name}' declares ${typeToString(fn.returnType)} but its body produces ${typeToString(bodyType)}`,
        fn.decl.body.kind === "match" ? fn.decl.body.headSpan : fn.decl.body.span,
      );
    }
  }

  // Pass 4: examples.
  const examples: ExampleInfo[] = [];
  for (const decl of program.decls) {
    if (decl.kind !== "example") continue;
    const fn = functions.get(decl.fn.name);
    if (fn === undefined) {
      diagnostics.error(Codes.ExampleUnknownFunction, `example calls unknown function '${decl.fn.name}'`, decl.fn.span);
      continue;
    }
    if (fn.paramType.kind !== "error" && fn.paramType.kind !== "text") {
      diagnostics.error(
        Codes.ExampleInputMismatch,
        `example passes Text but function '${fn.name}' expects ${typeToString(fn.paramType)}`,
        decl.input.span,
      );
    }
    const produced = fn.returnType.kind === "result" ? fn.returnType.ok : fn.returnType;
    if (produced.kind === "error") continue;
    const union = produced.kind === "union" ? unions.get(produced.name) : undefined;
    if (union === undefined) {
      diagnostics.error(
        Codes.ExampleNoVariantResult,
        `example expects a variant but function '${fn.name}' returns ${typeToString(fn.returnType)}`,
        decl.fn.span,
      );
      continue;
    }
    if (!union.variants.some((v) => v.name === decl.expects.name)) {
      diagnostics.error(
        Codes.ExampleUnknownVariant,
        `'${decl.expects.name}' is not a variant of '${union.name}' (expected one of ${union.variants.map((v) => v.name).join(", ")})`,
        decl.expects.span,
      );
      continue;
    }
    examples.push({
      fn: fn.name,
      input: decl.input.value,
      expects: decl.expects.name,
      line: decl.span.start.line,
    });
  }

  return { unions: [...unions.values()], functions: [...functions.values()], examples };
}
