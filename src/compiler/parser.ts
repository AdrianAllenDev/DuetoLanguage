import type {
  Decl,
  ExampleDecl,
  Expr,
  FnDecl,
  Ident,
  MatchArm,
  Program,
  StringLit,
  TypeRef,
  UnionDecl,
  VariantDecl,
} from "./ast.js";
import { Codes, type DiagnosticBag, type Span } from "./diagnostics.js";
import type { Token } from "./lexer.js";

class ParseError extends Error {}

const TOP_LEVEL = new Set(["type", "fn", "example"]);

function describe(token: Token): string {
  switch (token.kind) {
    case "eof":
      return "end of file";
    case "string":
      return "a string literal";
    case "keyword":
      return `keyword '${token.text}'`;
    default:
      return `'${token.text}'`;
  }
}

export function parse(tokens: Token[], diagnostics: DiagnosticBag): Program {
  let index = 0;

  const peek = (): Token => tokens[index]!;
  const next = (): Token => {
    const token = tokens[index]!;
    if (token.kind !== "eof") index++;
    return token;
  };
  const previousEnd = (): Span["end"] => tokens[Math.max(0, index - 1)]!.span.end;
  const fail = (expected: string): never => {
    const token = peek();
    diagnostics.error(Codes.Syntax, `expected ${expected}, found ${describe(token)}`, token.span);
    throw new ParseError();
  };
  const isPunct = (text: string): boolean => peek().kind === "punct" && peek().text === text;
  const isKeyword = (text: string): boolean => peek().kind === "keyword" && peek().text === text;
  const expectPunct = (text: string): Token => (isPunct(text) ? next() : fail(`'${text}'`));
  const expectKeyword = (text: string): Token => (isKeyword(text) ? next() : fail(`'${text}'`));
  const expectIdent = (what: string): Ident => {
    if (peek().kind !== "ident") fail(what);
    const token = next();
    return { name: token.text, span: token.span };
  };
  const expectString = (what: string): StringLit => {
    if (peek().kind !== "string") fail(what);
    const token = next();
    return { kind: "string", value: token.value, span: token.span };
  };

  function parseType(): TypeRef {
    const name = expectIdent("a type name");
    const args: TypeRef[] = [];
    if (isPunct("<")) {
      next();
      args.push(parseType());
      while (isPunct(",")) {
        next();
        args.push(parseType());
      }
      expectPunct(">");
    }
    return { name, args, span: { start: name.span.start, end: previousEnd() } };
  }

  function parseVariant(): VariantDecl {
    const name = expectIdent("a variant name");
    let payload: TypeRef | null = null;
    if (isPunct("(")) {
      next();
      payload = parseType();
      expectPunct(")");
    }
    return { name, payload, span: { start: name.span.start, end: previousEnd() } };
  }

  function parseUnion(): UnionDecl {
    const start = expectKeyword("type").span.start;
    const name = expectIdent("a type name");
    expectPunct("=");
    if (isPunct("|")) next();
    const variants = [parseVariant()];
    while (isPunct("|")) {
      next();
      variants.push(parseVariant());
    }
    return { kind: "union", name, variants, span: { start, end: previousEnd() } };
  }

  function parseFn(): FnDecl {
    const start = expectKeyword("fn").span.start;
    const name = expectIdent("a function name");
    expectPunct("(");
    const paramName = expectIdent("a parameter name");
    expectPunct(":");
    const paramType = parseType();
    if (isPunct(",")) fail("')' (functions take exactly one parameter in v0.1)");
    expectPunct(")");
    expectPunct("->");
    const returnType = parseType();
    const effects: Ident[] = [];
    if (isKeyword("uses")) {
      next();
      effects.push(expectIdent("an effect name"));
      while (isPunct(",")) {
        next();
        effects.push(expectIdent("an effect name"));
      }
    }
    expectPunct("{");
    const body = parseExpr();
    if (!isPunct("}")) fail("'}' (a function body is a single expression)");
    next();
    return {
      kind: "fn",
      name,
      param: { name: paramName, type: paramType },
      returnType,
      effects,
      body,
      span: { start, end: previousEnd() },
    };
  }

  function parseExample(): ExampleDecl {
    const start = expectKeyword("example").span.start;
    const fn = expectIdent("a function name");
    expectPunct("(");
    const input = expectString("a string literal input");
    expectPunct(")");
    expectKeyword("expects");
    const expects = expectIdent("a variant name");
    return { kind: "example", fn, input, expects, span: { start, end: previousEnd() } };
  }

  function parseMatchArm(): MatchArm {
    const variant = expectIdent("a variant name or '}'");
    let payload: Ident | null = null;
    if (isPunct("(")) {
      next();
      payload = expectIdent("'_'");
      expectPunct(")");
    }
    expectPunct("=>");
    const body = parseExpr();
    return { variant, payload, body, span: { start: variant.span.start, end: previousEnd() } };
  }

  function parseExpr(): Expr {
    const token = peek();
    if (token.kind === "string") {
      next();
      return { kind: "string", value: token.value, span: token.span };
    }
    if (isKeyword("match")) {
      const start = next().span.start;
      const scrutinee = parseExpr();
      const headSpan = { start, end: previousEnd() };
      expectPunct("{");
      const arms: MatchArm[] = [];
      while (!isPunct("}")) arms.push(parseMatchArm());
      next();
      return { kind: "match", scrutinee, arms, headSpan, span: { start, end: previousEnd() } };
    }
    if (isKeyword("infer")) {
      const start = next().span.start;
      const target = parseType();
      expectKeyword("from");
      const input = parseExpr();
      expectPunct("{");
      const instruction = expectString("a string literal instruction");
      expectPunct("}");
      return { kind: "infer", target, input, instruction, span: { start, end: previousEnd() } };
    }
    if (token.kind === "ident") {
      next();
      if (isPunct("(")) {
        next();
        const arg = parseExpr();
        if (isPunct(",")) fail("')' (calls take exactly one argument in v0.1)");
        expectPunct(")");
        return {
          kind: "call",
          callee: { name: token.text, span: token.span },
          arg,
          span: { start: token.span.start, end: previousEnd() },
        };
      }
      return { kind: "name", name: token.text, span: token.span };
    }
    return fail("an expression");
  }

  const decls: Decl[] = [];
  while (peek().kind !== "eof") {
    const declStart = index;
    try {
      if (isKeyword("type")) decls.push(parseUnion());
      else if (isKeyword("fn")) decls.push(parseFn());
      else if (isKeyword("example")) decls.push(parseExample());
      else fail("'type', 'fn' or 'example'");
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      // Recover at the next declaration so one mistake yields one diagnostic.
      if (index === declStart) next();
      while (peek().kind !== "eof" && !(peek().kind === "keyword" && TOP_LEVEL.has(peek().text))) {
        next();
      }
    }
  }
  return { decls };
}
