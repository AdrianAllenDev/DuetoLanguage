import { Codes, type DiagnosticBag, type Position, type Span } from "./diagnostics.js";

export type TokenKind = "ident" | "keyword" | "string" | "punct" | "eof";

export interface Token {
  kind: TokenKind;
  /** Source text for identifiers, keywords and punctuation. */
  text: string;
  /** Decoded value for string literals. */
  value: string;
  span: Span;
}

export const KEYWORDS = new Set([
  "type",
  "fn",
  "match",
  "infer",
  "from",
  "uses",
  "example",
  "expects",
]);

const PUNCTUATION = ["->", "=>", "=", "|", "(", ")", "{", "}", ":", "<", ">", ","];

const ESCAPES: Record<string, string> = {
  '"': '"',
  "\\": "\\",
  n: "\n",
  t: "\t",
  r: "\r",
};

const isIdentStart = (c: string): boolean => /[A-Za-z_]/.test(c);
const isIdentPart = (c: string): boolean => /[A-Za-z0-9_]/.test(c);

export function tokenize(source: string, diagnostics: DiagnosticBag): Token[] {
  const tokens: Token[] = [];
  let offset = 0;
  let line = 1;
  let column = 1;

  const here = (): Position => ({ offset, line, column });
  const advance = (count = 1): void => {
    for (let i = 0; i < count; i++) {
      const c = source[offset];
      if (c === "\r" && source[offset + 1] === "\n") {
        offset += 1; // the following "\n" ends the line
        column += 1;
      } else if (c === "\n" || c === "\r") {
        offset += 1;
        line += 1;
        column = 1;
      } else {
        offset += 1;
        column += 1;
      }
    }
  };
  const push = (kind: TokenKind, text: string, value: string, start: Position): void => {
    tokens.push({ kind, text, value, span: { start, end: here() } });
  };

  while (offset < source.length) {
    const c = source[offset]!;

    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "﻿") {
      advance();
      continue;
    }
    if (c === "/" && source[offset + 1] === "/") {
      while (offset < source.length && source[offset] !== "\n" && source[offset] !== "\r") advance();
      continue;
    }

    const start = here();

    if (isIdentStart(c)) {
      let end = offset + 1;
      while (end < source.length && isIdentPart(source[end]!)) end++;
      const text = source.slice(offset, end);
      advance(end - offset);
      push(KEYWORDS.has(text) ? "keyword" : "ident", text, text, start);
      continue;
    }

    if (c === '"') {
      advance();
      let value = "";
      let closed = false;
      while (offset < source.length) {
        const ch = source[offset]!;
        if (ch === '"') {
          advance();
          closed = true;
          break;
        }
        if (ch === "\n" || ch === "\r") break;
        if (ch === "\\") {
          const escStart = here();
          const next = source[offset + 1];
          if (next === undefined || next === "\n" || next === "\r") {
            advance();
            break;
          }
          advance(2);
          const decoded = ESCAPES[next];
          if (decoded === undefined) {
            diagnostics.error(
              Codes.InvalidEscape,
              `invalid escape sequence \\${next}; supported escapes are \\" \\\\ \\n \\t \\r`,
              { start: escStart, end: here() },
            );
          } else {
            value += decoded;
          }
          continue;
        }
        value += ch;
        advance();
      }
      if (!closed) {
        diagnostics.error(
          Codes.UnterminatedString,
          'unterminated string literal; close it with " on the same line and write line breaks as \\n',
          { start, end: here() },
        );
      }
      push("string", source.slice(start.offset, offset), value, start);
      continue;
    }

    const punct = PUNCTUATION.find((p) => source.startsWith(p, offset));
    if (punct !== undefined) {
      advance(punct.length);
      push("punct", punct, punct, start);
      continue;
    }

    // Consume a whole code point so a surrogate pair is reported once.
    const width = String.fromCodePoint(source.codePointAt(offset)!).length;
    advance(width);
    diagnostics.error(
      Codes.UnexpectedCharacter,
      `unexpected character ${JSON.stringify(source.slice(start.offset, offset))}`,
      { start, end: here() },
    );
  }

  const eof = here();
  tokens.push({ kind: "eof", text: "", value: "", span: { start: eof, end: eof } });
  return tokens;
}
