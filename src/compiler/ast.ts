import type { Span } from "./diagnostics.js";

export interface Ident {
  name: string;
  span: Span;
}

/** A written type: `Text`, `PortugalEligibility`, `Result<T, ModelError>`. */
export interface TypeRef {
  name: Ident;
  args: TypeRef[];
  span: Span;
}

export interface VariantDecl {
  name: Ident;
  payload: TypeRef | null;
  span: Span;
}

export interface UnionDecl {
  kind: "union";
  name: Ident;
  variants: VariantDecl[];
  span: Span;
}

export interface FnDecl {
  kind: "fn";
  name: Ident;
  param: { name: Ident; type: TypeRef };
  returnType: TypeRef;
  /** Effects named after `uses`, in source order. */
  effects: Ident[];
  body: Expr;
  span: Span;
}

export interface ExampleDecl {
  kind: "example";
  fn: Ident;
  input: StringLit;
  expects: Ident;
  span: Span;
}

export type Decl = UnionDecl | FnDecl | ExampleDecl;

export interface StringLit {
  kind: "string";
  value: string;
  span: Span;
}

export interface NameExpr {
  kind: "name";
  name: string;
  span: Span;
}

export interface CallExpr {
  kind: "call";
  callee: Ident;
  arg: Expr;
  span: Span;
}

export interface MatchArm {
  variant: Ident;
  /** `null` for `Variant =>`; otherwise the single payload pattern. */
  payload: Ident | null;
  body: Expr;
  span: Span;
}

export interface MatchExpr {
  kind: "match";
  scrutinee: Expr;
  arms: MatchArm[];
  /** `match <scrutinee>`, used to anchor coverage diagnostics. */
  headSpan: Span;
  span: Span;
}

export interface InferExpr {
  kind: "infer";
  target: TypeRef;
  input: Expr;
  instruction: StringLit;
  span: Span;
}

export type Expr = StringLit | NameExpr | CallExpr | MatchExpr | InferExpr;

export interface Program {
  decls: Decl[];
}
