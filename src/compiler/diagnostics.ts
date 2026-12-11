// Source positions and diagnostics shared by every compiler stage.

export interface Position {
  /** Zero-based UTF-16 offset into the source text. */
  offset: number;
  /** One-based line. */
  line: number;
  /** One-based column, counted in UTF-16 code units. */
  column: number;
}

/** Half-open source range: `end` is exclusive. */
export interface Span {
  start: Position;
  end: Position;
}

export type Severity = "error" | "warning";

export interface Diagnostic {
  code: string;
  severity: Severity;
  message: string;
  file: string;
  start: { line: number; column: number };
  end: { line: number; column: number };
}

/**
 * Stable diagnostic codes. Codes are never reused or renumbered; new checks
 * get new codes.
 */
export const Codes = {
  UnexpectedCharacter: "DUE001",
  UnterminatedString: "DUE002",
  InvalidEscape: "DUE003",
  Syntax: "DUE010",
  DuplicateDefinition: "DUE100",
  DuplicateVariant: "DUE101",
  UnknownType: "DUE102",
  InvalidPayloadType: "DUE103",
  InvalidTypeUse: "DUE104",
  ReservedName: "DUE105",
  UnknownName: "DUE110",
  UnknownFunction: "DUE111",
  ArgumentTypeMismatch: "DUE112",
  ReturnTypeMismatch: "DUE113",
  MatchOnNonUnion: "DUE120",
  NonExhaustiveMatch: "DUE121",
  DuplicateBranch: "DUE122",
  UnknownBranch: "DUE123",
  BranchPayloadMismatch: "DUE124",
  BranchNotText: "DUE125",
  UnsupportedBinding: "DUE126",
  MissingEffect: "DUE130",
  UnknownEffect: "DUE131",
  InferTargetNotUnion: "DUE140",
  InferInputNotText: "DUE141",
  ExampleUnknownFunction: "DUE150",
  ExampleInputMismatch: "DUE151",
  ExampleUnknownVariant: "DUE152",
  ExampleNoVariantResult: "DUE153",
  FileNotReadable: "DUE900",
} as const;

export class DiagnosticBag {
  readonly items: Diagnostic[] = [];
  constructor(readonly file: string) {}

  error(code: string, message: string, span: Span): void {
    this.items.push({
      code,
      severity: "error",
      message,
      file: this.file,
      start: { line: span.start.line, column: span.start.column },
      end: { line: span.end.line, column: span.end.column },
    });
  }

  get hasErrors(): boolean {
    return this.items.some((d) => d.severity === "error");
  }
}

export function sortDiagnostics(items: Diagnostic[]): Diagnostic[] {
  return [...items].sort(
    (a, b) =>
      a.start.line - b.start.line ||
      a.start.column - b.start.column ||
      a.code.localeCompare(b.code),
  );
}

/** Render diagnostics for people: location, code, message and a source excerpt. */
export function formatDiagnostics(items: Diagnostic[], source: string | null): string {
  const lines = source === null ? [] : source.split(/\r\n|\n|\r/);
  const out: string[] = [];
  for (const d of items) {
    out.push(`${d.file}:${d.start.line}:${d.start.column}: ${d.severity}[${d.code}]: ${d.message}`);
    const text = lines[d.start.line - 1];
    if (text !== undefined) {
      const gutter = String(d.start.line).padStart(4, " ");
      const endColumn = d.end.line === d.start.line ? d.end.column : text.length + 1;
      const width = Math.max(1, endColumn - d.start.column);
      out.push(`${gutter} | ${text.replace(/\t/g, " ")}`);
      out.push(`     | ${" ".repeat(d.start.column - 1)}${"^".repeat(width)}`);
    }
  }
  const errors = items.filter((d) => d.severity === "error").length;
  if (errors > 0) out.push(`${errors} error${errors === 1 ? "" : "s"}`);
  return out.join("\n");
}
