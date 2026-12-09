import type { Span } from "./ast";

export type TokenKind =
  | "kw_pub"
  | "kw_import"
  | "kw_type"
  | "kw_defer"
  | "kw_const"
  | "kw_struct"
  | "kw_enum"
  | "kw_union"
  | "kw_extern"
  | "kw_let"
  | "kw_var"
  | "kw_if"
  | "kw_else"
  | "kw_while"
  | "kw_for"
  | "kw_match"
  | "kw_case"
  | "kw_default"
  | "kw_arena"
  | "kw_break"
  | "kw_continue"
  | "kw_return"
  | "kw_true"
  | "kw_false"
  | "kw_mut"
  | "kw_alloc"
  | "kw_as"
  | "kw_fn"
  | "kw_json"
  | "kw_json_parse"
  | "kw_json_try_parse"
  | "kw_test"
  | "kw_isolate"
  | "kw_parallel"
  | "kw_impl"
  | "ident"
  | "int"
  | "float"
  | "char"
  | "string"
  | "raw_string"
  | "lbrace"
  | "rbrace"
  | "lparen"
  | "rparen"
  | "lbracket"
  | "rbracket"
  | "colon"
  | "semi"
  | "comma"
  | "dot"
  | "dot_dot"
  | "amp"
  | "pipe"
  | "caret"
  | "tilde"
  | "shl"
  | "shr"
  | "and_and"
  | "or_or"
  | "bang"
  | "eq"
  | "plus_eq"
  | "minus_eq"
  | "star_eq"
  | "slash_eq"
  | "percent_eq"
  | "amp_eq"
  | "pipe_eq"
  | "caret_eq"
  | "shl_eq"
  | "shr_eq"
  | "eq_eq"
  | "bang_eq"
  | "lt"
  | "lt_eq"
  | "gt"
  | "gt_eq"
  | "plus"
  | "minus"
  | "star"
  | "slash"
  | "percent"
  | "question"
  | "question_question"
  | "fat_arrow"
  | "at"
  | "eof";

export interface Token {
  kind: TokenKind;
  lexeme: string;
  span: Span;
  // For a string with `${...}`: where the text of each interpolation starts
  // in the file, in order. The lexeme has its escapes already replaced, so
  // these positions cannot be worked out from it.
  interps?: Span[];
}

export class LexError extends Error {
  constructor(public span: Span, message: string) {
    super(`[LEX ${span.line}:${span.col}] ${message}`);
  }
}

const KEYWORDS: Record<string, TokenKind> = {
  pub: "kw_pub",
  import: "kw_import",
  type: "kw_type",
  defer: "kw_defer",
  const: "kw_const",
  struct: "kw_struct",
  enum: "kw_enum",
  union: "kw_union",
  extern: "kw_extern",
  let: "kw_let",
  var: "kw_var",
  if: "kw_if",
  else: "kw_else",
  while: "kw_while",
  for: "kw_for",
  match: "kw_match",
  case: "kw_case",
  default: "kw_default",
  arena: "kw_arena",
  break: "kw_break",
  continue: "kw_continue",
  return: "kw_return",
  true: "kw_true",
  false: "kw_false",
  mut: "kw_mut",
  alloc: "kw_alloc",
  as: "kw_as",
  fn: "kw_fn",
  json: "kw_json",
  json_parse: "kw_json_parse",
  json_try_parse: "kw_json_try_parse",
  test: "kw_test",
  isolate: "kw_isolate",
  parallel: "kw_parallel",
  impl: "kw_impl",
};

// `start` is the position of the first character of `source` in its file.
// The parser gives it when it lexes the text of a `${...}` on its own, so
// that the tokens carry file positions.
export function tokenize(source: string, file?: string, start?: Span): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = start?.line ?? 1;
  let col = start?.col ?? 1;

  const peek = (offset = 0): string => source[i + offset] ?? "";
  const advance = (): string => {
    const ch = source[i++] ?? "";
    if (ch === "\n") {
      line++;
      col = 1;
    } else {
      col++;
    }
    return ch;
  };

  while (i < source.length) {
    const ch = peek();

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      advance();
      continue;
    }

    // Line comments //
    if (ch === "/" && peek(1) === "/") {
      while (i < source.length && peek() !== "\n") advance();
      continue;
    }

    // Block comments /* ... */
    if (ch === "/" && peek(1) === "*") {
      const startSpan: Span = { line, col };
      advance();
      advance();
      let closed = false;
      while (i < source.length) {
        if (peek() === "*" && peek(1) === "/") {
          advance();
          advance();
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        throw new LexError(startSpan, "Unterminated block comment");
      }
      continue;
    }

    const span: Span = file ? { line, col, file } : { line, col };

    // Char/Byte literals 'a', '\n', '\0'
    if (ch === "'") {
      advance(); // consume opening '
      if (i >= source.length) throw new LexError(span, "Unterminated char literal");
      let raw = "";
      const c = advance();
      if (c === "'") throw new LexError(span, "Empty char literal");
      if (c === "\\") {
        if (i >= source.length) throw new LexError(span, "Unterminated escape in char literal");
        const esc = advance();
        if (!["n", "t", "r", "\\", "'", "0"].includes(esc)) {
          throw new LexError(span, `Unknown escape sequence '\\${esc}' in char literal`);
        }
        raw = `\\${esc}`;
      } else {
        raw = c;
      }
      if (peek() !== "'") {
        throw new LexError(span, "Expected closing single quote for char literal");
      }
      advance(); // consume closing '
      tokens.push({ kind: "char", lexeme: raw, span });
      continue;
    }

    // Raw / multiline template strings `...` (no quote escaping needed; supports ${...} interpolation & \${ escape)
    if (ch === "`") {
      advance(); // consume opening `
      let value = "";
      let closed = false;
      const interps: Span[] = [];
      while (i < source.length) {
        const c = advance();
        if (c === "`") {
          closed = true;
          break;
        }
        if (c === "\\" && peek() === "$" && peek(1) === "{") {
          advance(); // consume $
          value += "\u0000ESC_DOLLAR\u0000";
          continue;
        }
        if (c === "$" && peek() === "{") {
          value += "${";
          advance(); // consume '{'
          interps.push(file ? { line, col, file } : { line, col });
          let depth = 1;
          while (i < source.length && depth > 0) {
            const ic = advance();
            value += ic;
            if (ic === '"') {
              while (i < source.length) {
                const sc = advance();
                value += sc;
                if (sc === "\\" && i < source.length) {
                  value += advance();
                } else if (sc === '"') {
                  break;
                }
              }
            } else if (ic === "`") {
              while (i < source.length) {
                const sc = advance();
                value += sc;
                if (sc === "`") break;
              }
            } else if (ic === "{") {
              depth++;
            } else if (ic === "}") {
              depth--;
            }
          }
          if (depth !== 0) {
            throw new LexError(span, "Unterminated '${...}' in template string interpolation");
          }
          continue;
        }
        value += c;
      }
      if (!closed) {
        throw new LexError(span, "Unterminated raw string literal");
      }
      tokens.push({ kind: "raw_string", lexeme: value, span, ...(interps.length > 0 ? { interps } : {}) });
      continue;
    }

    // String literals "..." (supports nested quotes & braces inside ${...})
    if (ch === '"') {
      advance(); // consume opening "
      let value = "";
      let closed = false;
      const interps: Span[] = [];
      while (i < source.length) {
        const c = advance();
        if (c === '"') {
          closed = true;
          break;
        }
        if (c === "\n") {
          throw new LexError(span, "Unterminated string literal");
        }
        if (c === "$" && peek() === "{") {
          value += "${";
          advance(); // consume '{'
          interps.push(file ? { line, col, file } : { line, col });
          let depth = 1;
          while (i < source.length && depth > 0) {
            const ic = advance();
            value += ic;
            if (ic === '"') {
              // Nested string literal inside ${...}
              while (i < source.length) {
                const sc = advance();
                value += sc;
                if (sc === "\\" && i < source.length) {
                  value += advance();
                } else if (sc === '"') {
                  break;
                }
              }
            } else if (ic === "`") {
              while (i < source.length) {
                const sc = advance();
                value += sc;
                if (sc === "`") break;
              }
            } else if (ic === "{") {
              depth++;
            } else if (ic === "}") {
              depth--;
            }
          }
          if (depth !== 0) {
            throw new LexError(span, "Unterminated '${...}' in string interpolation");
          }
          continue;
        }
        if (c === "\\") {
          if (i >= source.length) throw new LexError(span, "Unterminated escape sequence");
          const esc = advance();
          switch (esc) {
            case "n": value += "\n"; break;
            case "t": value += "\t"; break;
            case "r": value += "\r"; break;
            case '"': value += '"'; break;
            case "\\": value += "\\"; break;
            case "0": value += "\0"; break;
            case "$": value += "\u0000ESC_DOLLAR\u0000"; break;
            default:
              throw new LexError(span, `Unknown escape sequence '\\${esc}'`);
          }
        } else {
          value += c;
        }
      }
      if (!closed) {
        throw new LexError(span, "Unterminated string literal");
      }
      tokens.push({ kind: "string", lexeme: value, span, ...(interps.length > 0 ? { interps } : {}) });
      continue;
    }

    // Identifiers and keywords
    if (/[A-Za-z_]/.test(ch)) {
      let lexeme = "";
      while (i < source.length && /[A-Za-z0-9_]/.test(peek())) {
        lexeme += advance();
      }
      const kw = KEYWORDS[lexeme];
      tokens.push({ kind: kw ?? "ident", lexeme, span });
      continue;
    }

    // Numeric literals (decimal, hex 0x, binary 0b, float)
    if (/[0-9]/.test(ch)) {
      let lexeme = "";
      if (ch === "0" && (peek(1) === "x" || peek(1) === "X")) {
        lexeme += advance() + advance();
        while (i < source.length && /[0-9a-fA-F_]/.test(peek())) {
          const d = advance();
          if (d !== "_") lexeme += d;
        }
        if (lexeme.length <= 2) {
          throw new LexError(span, "Invalid hexadecimal literal");
        }
        tokens.push({ kind: "int", lexeme, span });
        continue;
      }
      if (ch === "0" && (peek(1) === "b" || peek(1) === "B")) {
        lexeme += advance() + advance();
        while (i < source.length && /[01_]/.test(peek())) {
          const d = advance();
          if (d !== "_") lexeme += d;
        }
        if (lexeme.length <= 2) {
          throw new LexError(span, "Invalid binary literal");
        }
        tokens.push({ kind: "int", lexeme, span });
        continue;
      }

      while (i < source.length && /[0-9_]/.test(peek())) {
        const d = advance();
        if (d !== "_") lexeme += d;
      }

      // Float literal only if '.' is followed by a digit (avoids clashing with '..')
      if (peek() === "." && /[0-9]/.test(peek(1))) {
        lexeme += advance(); // '.'
        while (i < source.length && /[0-9_]/.test(peek())) {
          const d = advance();
          if (d !== "_") lexeme += d;
        }
        tokens.push({ kind: "float", lexeme, span });
      } else {
        tokens.push({ kind: "int", lexeme, span });
      }
      continue;
    }

    // Three-character operators
    const three = ch + peek(1) + peek(2);
    if (three === "<<=") {
      advance(); advance(); advance();
      tokens.push({ kind: "shl_eq", lexeme: three, span });
      continue;
    }
    if (three === ">>=") {
      advance(); advance(); advance();
      tokens.push({ kind: "shr_eq", lexeme: three, span });
      continue;
    }

    // Two-character operators
    const two = ch + peek(1);
    const twoCharMap: Record<string, TokenKind> = {
      "..": "dot_dot",
      "=>": "fat_arrow",
      "&&": "and_and",
      "||": "or_or",
      "==": "eq_eq",
      "!=": "bang_eq",
      "<=": "lt_eq",
      ">=": "gt_eq",
      "<<": "shl",
      ">>": "shr",
      "+=": "plus_eq",
      "-=": "minus_eq",
      "*=": "star_eq",
      "/=": "slash_eq",
      "%=": "percent_eq",
      "&=": "amp_eq",
      "|=": "pipe_eq",
      "^=": "caret_eq",
      "??": "question_question",
    };
    const twoKind = twoCharMap[two];
    if (twoKind) {
      advance();
      advance();
      tokens.push({ kind: twoKind, lexeme: two, span });
      continue;
    }

    // Single-character punctuation & operators
    const oneCharMap: Record<string, TokenKind> = {
      "{": "lbrace",
      "}": "rbrace",
      "(": "lparen",
      ")": "rparen",
      "[": "lbracket",
      "]": "rbracket",
      ":": "colon",
      ";": "semi",
      ",": "comma",
      ".": "dot",
      "&": "amp",
      "|": "pipe",
      "^": "caret",
      "~": "tilde",
      "!": "bang",
      "=": "eq",
      "<": "lt",
      ">": "gt",
      "+": "plus",
      "-": "minus",
      "*": "star",
      "/": "slash",
      "%": "percent",
      "?": "question",
      "@": "at",
    };
    const oneKind = oneCharMap[ch];
    if (oneKind) {
      advance();
      tokens.push({ kind: oneKind, lexeme: ch, span });
      continue;
    }

    throw new LexError(span, `Unexpected character '${ch}'`);
  }

  tokens.push({ kind: "eof", lexeme: "", span: file ? { line, col, file } : { line, col } });
  return tokens;
}
