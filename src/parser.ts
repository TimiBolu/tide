import {
  PRIMITIVE_TYPES,
  type ArraySize,
  type AssignOp,
  type BinaryOp,
  type ConstDecl,
  type EnumDecl,
  type Expr,
  type ExternFuncDecl,
  type FieldDecl,
  type FuncDecl,
  type ImportDecl,
  type IsolateDecl,
  type LValue,
  type MatchArm,
  type MatchExprArm,
  type MatchLiteral,
  type ParamDecl,
  type ParamType,
  type PrimitiveType,
  type Program,
  type ReturnType,
  type Span,
  type Stmt,
  type StructDecl,
  type StructField,
  type TestDecl,
  type TideType,
  type TraitDecl,
  type TraitImplDecl,
  type TraitMethodSig,
  type TypeAliasDecl,
  type UnionDecl,
  type ValueType,
  type VariantDecl,
} from "./ast";
import { tokenize, type Token, type TokenKind } from "./lexer";

export class ParseError extends Error {
  constructor(public span: Span, message: string) {
    super(`[PARSE ${span.line}:${span.col}] ${message}`);
  }
}

export function parseSource(source: string, file?: string): Program {
  const tokens = tokenize(source, file);
  return new Parser(tokens).parseProgram();
}

function parseIntLexeme(lexeme: string): number {
  if (lexeme.startsWith("0x") || lexeme.startsWith("0X")) {
    return parseInt(lexeme.slice(2), 16);
  }
  if (lexeme.startsWith("0b") || lexeme.startsWith("0B")) {
    return parseInt(lexeme.slice(2), 2);
  }
  return Number(lexeme);
}

// The literal in decimal, when a 64-bit float cannot hold it exactly.
// The emitter prints this text, so an i64 or u64 literal reaches Odin whole.
function exactIntText(lexeme: string): string | undefined {
  if (Number.isSafeInteger(parseIntLexeme(lexeme))) return undefined;
  return BigInt(lexeme).toString();
}

function intLiteral(lexeme: string, negative = false): { kind: "int"; value: number; raw?: string } {
  const value = parseIntLexeme(lexeme);
  const exact = exactIntText(lexeme);
  return {
    kind: "int",
    value: negative ? -value : value,
    ...(exact ? { raw: negative ? `-${exact}` : exact } : {}),
  };
}

// What a parser of `${...}` text shares with the parser of the file.
interface ParseContext {
  // Lambdas lifted to top-level functions. One list, so that a lambda
  // written inside `${...}` is declared with the rest.
  liftedLambdas: FuncDecl[];
  // Names this file declares as types or type parameters, and as constants.
  // They tell `f<T>(x)` from the comparison `a < b > (x)`.
  typeNames: Set<string>;
  constNames: Set<string>;
  // Names given by `import "..." as name`.
  importAliases: Set<string>;
}

// Reads the declared names off the token stream before parsing starts.
function scanDeclaredNames(tokens: Token[]): ParseContext {
  const ctx: ParseContext = {
    liftedLambdas: [],
    typeNames: new Set(),
    constNames: new Set(),
    importAliases: new Set(),
  };
  const kindAt = (i: number): TokenKind | undefined => tokens[i]?.kind;
  for (let i = 0; i < tokens.length; i++) {
    const k = tokens[i]!.kind;
    let paramsAt = -1;
    if (k === "kw_struct" || k === "kw_enum" || k === "kw_union" || k === "kw_type" || k === "kw_isolate") {
      if (kindAt(i + 1) === "ident") {
        ctx.typeNames.add(tokens[i + 1]!.lexeme);
        paramsAt = i + 2;
      }
    } else if (k === "kw_fn" && kindAt(i + 1) === "ident") {
      paramsAt = i + 2;
    } else if (k === "kw_impl") {
      paramsAt = i + 1;
    } else if (k === "kw_const" && kindAt(i + 1) === "ident") {
      ctx.constNames.add(tokens[i + 1]!.lexeme);
    } else if (k === "kw_import" && kindAt(i + 2) === "kw_as" && kindAt(i + 3) === "ident") {
      ctx.importAliases.add(tokens[i + 3]!.lexeme);
    }
    // Type parameters: `<T, U: Bound + Other>`.
    if (paramsAt >= 0 && kindAt(paramsAt) === "lt") {
      let j = paramsAt + 1;
      while (kindAt(j) === "ident") {
        ctx.typeNames.add(tokens[j]!.lexeme);
        j++;
        if (kindAt(j) === "colon") {
          j++;
          while (kindAt(j) === "ident") {
            j++;
            if (kindAt(j) !== "plus") break;
            j++;
          }
        }
        if (kindAt(j) !== "comma") break;
        j++;
      }
    }
  }
  return ctx;
}

function parseCharLexeme(raw: string): number {
  if (raw.startsWith("\\")) {
    switch (raw[1]) {
      case "n": return 10;
      case "t": return 9;
      case "r": return 13;
      case "\\": return 92;
      case "'": return 39;
      case "0": return 0;
    }
  }
  return raw.charCodeAt(0);
}

let GLOBAL_LAMBDA_ID = 0;

class Parser {
  private pos = 0;
  private noStructLit = false;
  private readonly ctx: ParseContext;

  private parseExprNoStructLit(): Expr {
    const prev = this.noStructLit;
    this.noStructLit = true;
    try {
      return this.parseExpr();
    } finally {
      this.noStructLit = prev;
    }
  }

  private withStructLit<T>(fn: () => T): T {
    const prev = this.noStructLit;
    this.noStructLit = false;
    try {
      return fn();
    } finally {
      this.noStructLit = prev;
    }
  }

  constructor(private readonly tokens: Token[], ctx?: ParseContext) {
    this.ctx = ctx ?? scanDeclaredNames(tokens);
  }

  private peek(offset = 0): Token {
    const idx = Math.min(this.pos + offset, this.tokens.length - 1);
    return this.tokens[idx]!;
  }

  private advance(): Token {
    const tok = this.peek();
    if (tok.kind !== "eof") this.pos++;
    return tok;
  }

  private check(kind: TokenKind, offset = 0): boolean {
    return this.peek(offset).kind === kind;
  }

  private match(kind: TokenKind): Token | undefined {
    if (this.check(kind)) return this.advance();
    return undefined;
  }

  private expect(kind: TokenKind, msg?: string): Token {
    const tok = this.peek();
    if (tok.kind !== kind) {
      throw new ParseError(
        tok.span,
        msg ?? `Expected '${kind}', got '${tok.lexeme || tok.kind}'`
      );
    }
    return this.advance();
  }

  // ==========================================================================
  // Top-level Declarations
  // ==========================================================================

  parseProgram(): Program {
    const imports: ImportDecl[] = [];
    const consts: ConstDecl[] = [];
    const typeAliases: TypeAliasDecl[] = [];
    const structs: StructDecl[] = [];
    const enums: EnumDecl[] = [];
    const unions: UnionDecl[] = [];
    const traits: TraitDecl[] = [];
    const traitImpls: TraitImplDecl[] = [];
    const isolates: IsolateDecl[] = [];
    const externs: ExternFuncDecl[] = [];
    const functions: FuncDecl[] = [];
    const tests: TestDecl[] = [];

    while (!this.check("eof")) {
      const exported = Boolean(this.match("kw_pub"));
      const tok = this.peek();
      if (tok.kind === "kw_test") {
        if (exported) {
          throw new ParseError(tok.span, "'pub' cannot be applied to 'test'");
        }
        tests.push(this.parseTestDecl());
      } else if (tok.kind === "kw_import") {
        if (exported) {
          throw new ParseError(tok.span, "'pub' cannot be applied to 'import'");
        }
        imports.push(this.parseImportDecl());
      } else if (tok.kind === "kw_const") {
        const d = this.parseConstDecl();
        d.exported = exported;
        consts.push(d);
      } else if (tok.kind === "kw_type") {
        const d = this.parseTypeAliasDecl();
        d.exported = exported;
        typeAliases.push(d);
      } else if (tok.kind === "kw_struct") {
        const d = this.parseStructDecl();
        d.exported = exported;
        structs.push(d);
      } else if (tok.kind === "kw_enum") {
        const d = this.parseEnumDecl();
        d.exported = exported;
        enums.push(d);
      } else if (tok.kind === "kw_union") {
        const d = this.parseUnionDecl();
        d.exported = exported;
        unions.push(d);
      } else if (tok.kind === "kw_isolate") {
        const d = this.parseIsolateDecl();
        d.exported = exported;
        isolates.push(d);
      } else if (tok.kind === "kw_extern") {
        const d = this.parseExternFuncDecl();
        d.exported = exported;
        externs.push(d);
      } else if (tok.kind === "kw_fn") {
        const d = this.parseFuncDecl();
        d.exported = exported;
        functions.push(d);
      } else if (tok.kind === "ident" && tok.lexeme === "trait") {
        const d = this.parseTraitDecl();
        d.exported = exported;
        traits.push(d);
      } else if (tok.kind === "kw_impl") {
        if (exported) {
          throw new ParseError(tok.span, "'pub' goes on methods inside 'impl', not on 'impl' itself");
        }
        const { methods, traitImpl } = this.parseImplDecl();
        for (const m of methods) functions.push(m);
        if (traitImpl) traitImpls.push(traitImpl);
      } else {
        throw new ParseError(
          tok.span,
          `Expected top-level declaration ('pub', 'import', 'const', 'type', 'struct', 'enum', 'union', 'extern', or 'fn'), got '${tok.lexeme || tok.kind}'`
        );
      }
    }

    for (const lam of this.ctx.liftedLambdas) functions.push(lam);
    return { imports, consts, typeAliases, structs, enums, unions, traits, traitImpls, isolates, externs, functions, tests };
  }

  private parseIsolateDecl(): IsolateDecl {
    const kw = this.expect("kw_isolate");
    const nameTok = this.expect("ident", "Expected isolate name");
    this.expect("lbrace", "Expected '{' after isolate name");

    const fields: StructField[] = [];
    let initBody: Stmt[] | undefined;
    let msgParam: string | undefined;
    let msgType: ValueType | undefined;
    let onBody: Stmt[] | undefined;
    let timerParam: string | undefined;
    let timerBody: Stmt[] | undefined;

    while (!this.check("rbrace") && !this.check("eof")) {
      const tok = this.peek();
      if (tok.kind === "ident" && tok.lexeme === "init" && this.peek(1).kind === "lparen") {
        if (initBody) {
          throw new ParseError(tok.span, `Duplicate 'init' block in isolate '${nameTok.lexeme}'`);
        }
        this.advance(); // 'init'
        this.expect("lparen", "Expected '(' after 'init'");
        this.expect("rparen", "Expected ')' after 'init('");
        initBody = this.parseBlock();
      } else if (tok.kind === "ident" && tok.lexeme === "on" && this.peek(1).kind === "lparen") {
        if (onBody) {
          throw new ParseError(tok.span, `Duplicate 'on' handler in isolate '${nameTok.lexeme}'`);
        }
        this.advance(); // 'on'
        this.expect("lparen", "Expected '(' after 'on'");
        const pName = this.expect("ident", "Expected message parameter name").lexeme;
        this.expect("colon", "Expected ':' after message parameter name");
        const pType = this.parseTideType();
        if (pType.kind === "slice" || pType.kind === "arena") {
          throw new ParseError(tok.span, "Isolate message type cannot be a slice or arena (INV-1)");
        }
        this.expect("rparen", "Expected ')' after message parameter");
        msgParam = pName;
        msgType = pType;
        onBody = this.parseBlock();
      } else if (tok.kind === "ident" && tok.lexeme === "on_timer" && this.peek(1).kind === "lparen") {
        if (timerBody) {
          throw new ParseError(tok.span, `Duplicate 'on_timer' handler in isolate '${nameTok.lexeme}'`);
        }
        this.advance(); // 'on_timer'
        this.expect("lparen", "Expected '(' after 'on_timer'");
        const tName = this.expect("ident", "Expected timer tag parameter name").lexeme;
        if (this.match("colon")) {
          const tType = this.parseTideType();
          if (tType.kind !== "prim" || tType.name !== "i32") {
            throw new ParseError(tok.span, "on_timer parameter must have type 'i32'");
          }
        }
        this.expect("rparen", "Expected ')' after on_timer parameter");
        timerParam = tName;
        timerBody = this.parseBlock();
      } else {
        const fName = this.expect("ident", "Expected field name, 'init()', 'on (msg: T)', or 'on_timer (tag: i32)' inside isolate");
        this.expect("colon", "Expected ':' after isolate field name");
        const fType = this.parseTideType();
        this.expect("semi", "Expected ';' after isolate field declaration");
        fields.push({ name: fName.lexeme, type: fType, span: fName.span });
      }
    }

    this.expect("rbrace", "Expected '}' to close isolate declaration");
    return {
      name: nameTok.lexeme,
      fields,
      initBody,
      msgParam,
      msgType,
      onBody,
      timerParam,
      timerBody,
      span: kw.span,
    };
  }

  private parseTestDecl(): TestDecl {
    const kw = this.expect("kw_test");
    const nameTok = this.expect("string", "Expected test name string after 'test'");
    const body = this.parseBlock();
    return { name: nameTok.lexeme, body, span: kw.span };
  }

  private parseImportDecl(): ImportDecl {
    const kw = this.expect("kw_import");
    const pathTok = this.expect("string", "Expected string path after 'import'");
    let alias: string | undefined;
    if (this.match("kw_as")) {
      alias = this.expect("ident", "Expected module alias name after 'as'").lexeme;
    }
    this.expect("semi", "Expected ';' after import path");
    return { path: pathTok.lexeme, alias, span: kw.span };
  }

  private parseTypeAliasDecl(): TypeAliasDecl {
    const kw = this.expect("kw_type");
    const name = this.expect("ident", "Expected type alias name").lexeme;
    const typeParams = this.parseTypeParams();
    this.expect("eq", "Expected '=' in type alias declaration");
    const target = this.parseTideType();
    this.expect("semi", "Expected ';' after type alias declaration");
    return { name, typeParams, target, span: kw.span };
  }

  private parseConstDecl(): ConstDecl {
    const kw = this.expect("kw_const");
    const name = this.expect("ident", "Expected constant name").lexeme;
    this.expect("colon", "Expected ':' after constant name");
    const type = this.parseTideType();
    this.expect("eq", "Expected '=' in constant declaration");
    const value = this.parseExpr();
    this.expect("semi", "Expected ';' after constant declaration");
    return { name, type, value, span: kw.span };
  }

  private consumeClosingGt(msg?: string): boolean {
    if (this.match("gt")) return true;
    const tok = this.peek();
    if (tok.kind === "shr") {
      // Split '>>' into two '>' tokens for nested generics like Option<Pair<i32, string>>
      this.tokens[this.pos] = {
        kind: "gt",
        lexeme: ">",
        span: { line: tok.span.line, col: tok.span.col + 1 },
      };
      return true;
    }
    if (msg) {
      throw new ParseError(tok.span, msg);
    }
    return false;
  }

  private parseTypeParamsWithBounds(): { params?: string[]; bounds?: Record<string, string[]> } {
    if (!this.match("lt")) return {};
    const params: string[] = [];
    let bounds: Record<string, string[]> | undefined;
    do {
      const name = this.expect("ident", "Expected type parameter name").lexeme;
      params.push(name);
      if (this.match("colon")) {
        const req: string[] = [];
        do {
          req.push(this.expect("ident", "Expected trait bound name").lexeme);
        } while (this.match("plus"));
        if (!bounds) bounds = {};
        bounds[name] = req;
      }
    } while (this.match("comma"));
    this.consumeClosingGt("Expected '>' after type parameters");
    return { params, bounds };
  }

  private parseTypeParams(): string[] | undefined {
    return this.parseTypeParamsWithBounds().params;
  }

  private tryParseExprTypeArgs(): ValueType[] | undefined {
    if (!this.check("lt")) return undefined;
    const savedPos = this.pos;
    const savedTokens = this.tokens.slice(this.pos, Math.min(this.tokens.length, this.pos + 32));
    try {
      this.advance(); // '<'
      const args: ValueType[] = [];
      do {
        args.push(this.parseValueType());
      } while (this.match("comma"));
      if (!this.consumeClosingGt()) {
        this.tokens.splice(savedPos, savedTokens.length, ...savedTokens);
        this.pos = savedPos;
        return undefined;
      }
      // Type arguments are followed by '(', '{' or '.', and each of them is
      // plainly a type. Without the second test `f(a < b, c > (d))` and
      // `a < b > (c)` would be read as generic calls.
      if (
        (this.check("lparen") || this.check("lbrace") || this.check("dot")) &&
        args.every((a) => this.isPlainlyType(a))
      ) {
        return args;
      }
      this.tokens.splice(savedPos, savedTokens.length, ...savedTokens);
      this.pos = savedPos;
      return undefined;
    } catch {
      this.tokens.splice(savedPos, savedTokens.length, ...savedTokens);
      this.pos = savedPos;
      return undefined;
    }
  }

  // Whether a type argument can only be a type. A bare name is one when this
  // file declares it as a type or type parameter. A name from another file is
  // not known here, so it is taken for a type when it starts with a capital
  // letter, as every type does, and this file does not declare it a constant.
  private isPlainlyType(t: ValueType): boolean {
    if (t.kind !== "named") return true;
    if (t.typeArgs && t.typeArgs.length > 0) return true;
    if (this.ctx.typeNames.has(t.name)) return true;
    return /^[A-Z]/.test(t.name) && !this.ctx.constNames.has(t.name);
  }

  private parseStructDecl(): StructDecl {
    const kw = this.expect("kw_struct");
    const name = this.expect("ident", "Expected struct name").lexeme;
    const { params: typeParams, bounds: typeBounds } = this.parseTypeParamsWithBounds();
    this.expect("lbrace", "Expected '{' after struct name");

    const fields: FieldDecl[] = [];
    const embeds: { name: string; span?: Span }[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      if (this.check("ident") && this.peek().lexeme === "use" && this.peek(1).kind === "ident") {
        const useTok = this.advance();
        const baseTok = this.expect("ident", "Expected struct name after 'use'");
        this.expect("semi", "Expected ';' after 'use' embed");
        embeds.push({ name: baseTok.lexeme, span: useTok.span });
        continue;
      }
      const fTok = this.expect("ident", "Expected field name");
      this.expect("colon", "Expected ':' after field name");
      const type = this.parseTideType();
      let defaultValue: Expr | undefined;
      if (this.match("eq")) {
        defaultValue = this.parseExpr();
      }
      this.expect("semi", "Expected ';' after field declaration");
      fields.push({ name: fTok.lexeme, type, defaultValue, span: fTok.span });
    }

    this.expect("rbrace", "Expected '}' to close struct declaration");
    return {
      name,
      typeParams,
      ...(typeBounds ? { typeBounds } : {}),
      fields,
      embeds: embeds.length > 0 ? embeds : undefined,
      span: kw.span,
    };
  }

  private parseEnumDecl(): EnumDecl {
    const kw = this.expect("kw_enum");
    const name = this.expect("ident", "Expected enum name").lexeme;
    this.expect("lbrace", "Expected '{' after enum name");

    const variants: { name: string; span?: Span }[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const vTok = this.expect("ident", "Expected enum variant name");
      variants.push({ name: vTok.lexeme, span: vTok.span });
      if (!this.match("comma")) break;
    }

    this.expect("rbrace", "Expected '}' to close enum declaration");
    return { name, variants, span: kw.span };
  }

  private parseUnionDecl(): UnionDecl {
    const kw = this.expect("kw_union");
    const name = this.expect("ident", "Expected union name").lexeme;
    const { params: typeParams, bounds: typeBounds } = this.parseTypeParamsWithBounds();
    this.expect("lbrace", "Expected '{' after union name");

    const variants: VariantDecl[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const vTok = this.expect("ident", "Expected union variant name");
      let payload: TideType | undefined;
      if (this.match("colon")) {
        payload = this.parseTideType();
      }
      this.expect("semi", "Expected ';' after union variant");
      variants.push({ name: vTok.lexeme, payload, span: vTok.span });
    }

    this.expect("rbrace", "Expected '}' to close union declaration");
    return { name, typeParams, ...(typeBounds ? { typeBounds } : {}), variants, span: kw.span };
  }

  private parseExternFuncDecl(): ExternFuncDecl {
    const kw = this.expect("kw_extern");
    let odinPkg: string | undefined;
    if (this.check("string")) {
      odinPkg = this.advance().lexeme;
    }
    this.expect("kw_fn", "Expected 'fn' after 'extern'");
    const origName = this.expect("ident", "Expected extern function name").lexeme;
    this.expect("lparen", "Expected '(' after extern function name");

    const params: ParamDecl[] = [];
    if (!this.check("rparen")) {
      do {
        params.push(this.parseParamDecl());
      } while (this.match("comma"));
    }

    this.expect("rparen", "Expected ')' after parameter list");
    this.expect("colon", "Expected ':' before return type");
    const returnType = this.parseReturnType();

    let localName = origName;
    if (this.match("kw_as")) {
      localName = this.expect("ident", "Expected alias name after 'as'").lexeme;
    }

    this.expect("semi", "Expected ';' after extern function declaration");

    return {
      name: localName,
      odinPkg,
      odinName: origName,
      params,
      returnType,
      span: kw.span,
    };
  }

  private parseFuncDecl(): FuncDecl {
    const kw = this.expect("kw_fn", "Expected 'fn'");
    const name = this.expect("ident", "Expected function name").lexeme;
    const { params: typeParams, bounds: typeBounds } = this.parseTypeParamsWithBounds();
    this.expect("lparen", "Expected '(' after function name");

    const params: ParamDecl[] = [];
    if (!this.check("rparen")) {
      do {
        params.push(this.parseParamDecl());
      } while (this.match("comma"));
    }

    this.expect("rparen", "Expected ')' after parameter list");
    this.expect("colon", "Expected ':' before return type");
    const returnType = this.parseReturnType();
    const body = this.parseBlock();

    return { name, typeParams, ...(typeBounds ? { typeBounds } : {}), params, returnType, body, span: kw.span };
  }

  private parseParamDecl(): ParamDecl {
    const pTok = this.expect("ident", "Expected parameter name");
    this.expect("colon", "Expected ':' after parameter name");

    let type: ParamType;
    if (this.match("amp")) {
      const mut = Boolean(this.match("kw_mut"));
      const inner = this.parseTideType();
      type = { kind: "ref", mut, type: inner };
    } else {
      type = { kind: "value", type: this.parseTideType() };
    }

    return { name: pTok.lexeme, type, span: pTok.span };
  }

  // ==========================================================================
  // Types
  // ==========================================================================

  private parseValueType(): ValueType {
    // Pure C function pointer type: fn(T1, T2): ReturnType
    if (this.match("kw_fn")) {
      this.expect("lparen", "Expected '(' after 'fn'");
      const params: ValueType[] = [];
      if (!this.check("rparen")) {
        do {
          params.push(this.parseValueType());
        } while (this.match("comma"));
      }
      this.expect("rparen", "Expected ')' after fn parameter types");
      this.expect("colon", "Expected ':' before fn return type");
      const returnType = this.parseReturnType();
      return { kind: "fn", params, returnType };
    }

    // Fixed-size array type: [N]T or [CONST]T
    if (this.match("lbracket")) {
      let size: ArraySize;
      if (this.check("int")) {
        size = parseIntLexeme(this.advance().lexeme);
      } else if (this.check("ident")) {
        size = this.advance().lexeme;
      } else {
        const tok = this.peek();
        throw new ParseError(tok.span, "Expected integer or const name for array length");
      }
      this.expect("rbracket", "Expected ']' after array length");
      const elem = this.parseValueType();
      return { kind: "array", size, elem };
    }

    const tok = this.expect("ident", "Expected type name");
    if (tok.lexeme === "Handle" && this.match("lt")) {
      const isoTok = this.expect("ident", "Expected isolate name inside Handle<...>");
      this.consumeClosingGt("Expected '>' after isolate name in Handle<...>");
      return { kind: "handle", isolate: isoTok.lexeme };
    }
    if (PRIMITIVE_TYPES.has(tok.lexeme)) {
      return { kind: "prim", name: tok.lexeme as PrimitiveType };
    }
    if (tok.lexeme === "void") {
      throw new ParseError(tok.span, "'void' is only valid as a function return type");
    }
    if (this.match("lt")) {
      const typeArgs: ValueType[] = [];
      do {
        typeArgs.push(this.parseValueType());
      } while (this.match("comma"));
      this.consumeClosingGt(`Expected '>' after type arguments for '${tok.lexeme}'`);
      return { kind: "named", name: tok.lexeme, typeArgs };
    }
    return { kind: "named", name: tok.lexeme };
  }

  private parseTideType(): TideType {
    if (this.check("ident") && this.peek().lexeme === "Arena") {
      this.advance();
      return { kind: "arena" };
    }
    if (this.check("ident") && this.peek().lexeme === "List" && this.check("lt", 1)) {
      this.advance();
      this.advance(); // '<'
      const elem = this.parseValueType();
      this.consumeClosingGt("Expected '>' after List element type");
      return { kind: "list", elem };
    }
    if (this.check("ident") && this.peek().lexeme === "Map" && this.check("lt", 1)) {
      this.advance();
      this.advance(); // '<'
      const key = this.parseValueType();
      this.expect("comma", "Expected ',' between Map key and value types");
      const value = this.parseValueType();
      this.consumeClosingGt("Expected '>' after Map value type");
      return { kind: "map", key, value };
    }
    const base = this.parseValueType();
    if (this.match("lbracket")) {
      this.expect("rbracket", "Expected ']' in slice type");
      return { kind: "slice", elem: base };
    }
    return base;
  }

  private parseReturnType(): ReturnType {
    if (this.check("ident") && this.peek().lexeme === "void") {
      this.advance();
      return { kind: "void" };
    }
    return this.parseTideType();
  }

  // ==========================================================================
  // Blocks & Statements
  // ==========================================================================

  private parseBlock(): Stmt[] {
    this.expect("lbrace", "Expected '{'");
    const stmts: Stmt[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      stmts.push(this.parseStmt());
    }
    this.expect("rbrace", "Expected '}'");
    return stmts;
  }

  private parseStmt(): Stmt {
    const tok = this.peek();

    if (tok.kind === "kw_let" || tok.kind === "kw_var") {
      return this.parseVarDecl();
    }
    if (tok.kind === "kw_if") {
      return this.parseIfStmt();
    }
    if (tok.kind === "kw_while") {
      return this.parseWhileStmt();
    }
    if (tok.kind === "kw_for") {
      return this.parseForStmt();
    }
    if (tok.kind === "kw_parallel") {
      return this.parseParallelStmt();
    }
    if (tok.kind === "kw_match") {
      return this.parseMatchStmt();
    }
    if (tok.kind === "kw_arena") {
      return this.parseArenaStmt(false);
    }
    if (
      tok.kind === "ident" &&
      tok.lexeme === "pool" &&
      this.peek(1).kind === "ident" &&
      this.peek(2).kind === "lbrace"
    ) {
      return this.parseArenaStmt(true);
    }
    if (tok.kind === "kw_defer") {
      return this.parseDeferStmt();
    }
    if (tok.kind === "kw_break") {
      this.advance();
      this.expect("semi", "Expected ';' after 'break'");
      return { kind: "break", span: tok.span };
    }
    if (tok.kind === "kw_continue") {
      this.advance();
      this.expect("semi", "Expected ';' after 'continue'");
      return { kind: "continue", span: tok.span };
    }
    if (tok.kind === "kw_return") {
      return this.parseReturnStmt();
    }

    // Discard statement: _ = expr;
    if (tok.kind === "ident" && tok.lexeme === "_" && this.peek(1).kind === "eq") {
      this.advance(); // _
      this.advance(); // =
      const expr = this.parseExpr();
      this.expect("semi", "Expected ';' after discard statement");
      return { kind: "discard", expr, span: tok.span };
    }

    // Either AssignStmt (LValue op Expr;) or ExprStmt (Expr;)
    const expr = this.parseExpr();
    const assignOp = this.matchAssignOp();
    if (assignOp) {
      const target = this.exprToLValue(expr);
      const value = this.parseExpr();
      this.expect("semi", "Expected ';' after assignment");
      return { kind: "assign", op: assignOp, target, value, span: tok.span };
    }

    this.expect("semi", "Expected ';' after expression statement");
    return { kind: "expr", expr, span: tok.span };
  }

  private matchAssignOp(): AssignOp | undefined {
    const map: Partial<Record<TokenKind, AssignOp>> = {
      eq: "=",
      plus_eq: "+=",
      minus_eq: "-=",
      star_eq: "*=",
      slash_eq: "/=",
      percent_eq: "%=",
      amp_eq: "&=",
      pipe_eq: "|=",
      caret_eq: "^=",
      shl_eq: "<<=",
      shr_eq: ">>=",
    };
    const op = map[this.peek().kind];
    if (op) {
      this.advance();
      return op;
    }
    return undefined;
  }

  private exprToLValue(expr: Expr): LValue {
    switch (expr.kind) {
      case "var":
        return { kind: "var", name: expr.name, span: expr.span };
      case "field":
        return {
          kind: "field",
          target: this.exprToLValue(expr.target),
          field: expr.field,
          span: expr.span,
        };
      case "index":
        return {
          kind: "index",
          target: this.exprToLValue(expr.target),
          index: expr.index,
          span: expr.span,
        };
      default:
        throw new ParseError(
          expr.span ?? this.peek().span,
          "Invalid assignment target"
        );
    }
  }

  private parseVarDecl(): Extract<Stmt, { kind: "var" }> {
    const kw = this.advance();
    const mutable = kw.kind === "kw_var";
    const name = this.expect("ident", "Expected variable name").lexeme;
    let type: TideType | undefined;
    if (this.match("colon")) {
      type = this.parseTideType();
    }
    this.expect("eq", "Expected '=' and explicit initializer (INV-5)");
    const init = this.parseExpr();
    this.expect("semi", "Expected ';' after variable declaration");
    return { kind: "var", mutable, name, type, init, span: kw.span };
  }

  private parseIfStmt(): Stmt {
    const kw = this.expect("kw_if");
    const cond = this.parseExprNoStructLit();
    const thenBranch = this.parseBlock();

    let elseBranch: Stmt[] | undefined;
    if (this.match("kw_else")) {
      if (this.check("kw_if")) {
        elseBranch = [this.parseIfStmt()];
      } else {
        elseBranch = this.parseBlock();
      }
    }

    return { kind: "if", cond, thenBranch, elseBranch, span: kw.span };
  }

  private parseWhileStmt(): Stmt {
    const kw = this.expect("kw_while");
    const cond = this.parseExprNoStructLit();
    const body = this.parseBlock();
    return { kind: "while", cond, body, span: kw.span };
  }

  private parseParallelStmt(): Stmt {
    const kw = this.expect("kw_parallel");
    if (this.check("kw_for")) {
      const forStmt = this.parseForStmt();
      if (forStmt.kind !== "for_of") {
        throw new ParseError(kw.span, "'parallel for' only supports 'for (let [i,] item of seq)' loops");
      }
      return { ...forStmt, parallel: true, span: kw.span };
    }
    this.expect("lbrace", "Expected 'for' or '{' after 'parallel'");
    const tasks: Extract<Expr, { kind: "call" }>[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const tTok = this.expect("ident", "Expected 'task' inside 'parallel { ... }' block");
      if (tTok.lexeme !== "task") {
        throw new ParseError(tTok.span, `Expected 'task' inside 'parallel' block, got '${tTok.lexeme}'`);
      }
      let callExpr = this.parseExpr();
      // `task alias.work(x)` names a function of a module imported with an
      // alias. It is kept as a call to the dotted name, and the loader puts
      // the module's real name for it.
      if (
        callExpr.kind === "member_call" &&
        callExpr.target.kind === "var" &&
        !callExpr.target.typeArgs &&
        this.ctx.importAliases.has(callExpr.target.name)
      ) {
        callExpr = {
          kind: "call",
          func: `${callExpr.target.name}.${callExpr.member}`,
          args: callExpr.args,
          span: callExpr.target.span,
        };
      }
      if (callExpr.kind !== "call") {
        throw new ParseError(tTok.span, "'task' inside 'parallel' block must be a function call");
      }
      this.expect("semi", "Expected ';' after parallel task call");
      tasks.push(callExpr);
    }
    this.expect("rbrace", "Expected '}' to close 'parallel' block");
    if (tasks.length === 0) {
      throw new ParseError(kw.span, "'parallel' block must contain at least one 'task'");
    }
    return { kind: "parallel", tasks, span: kw.span };
  }

  private parseForStmt(): Stmt {
    const kw = this.expect("kw_for");
    const hasParen = Boolean(this.match("lparen"));

    // Range loop: `for i in start..end` or `for (i in start..=end)`
    if (this.check("ident") && this.check("ident", 1) && this.peek(1).lexeme === "in") {
      const idxTok = this.advance();
      this.advance(); // consume 'in'
      const startExpr = this.parseExpr();
      this.expect("dot_dot", "Expected '..' in range 'for i in start..end'");
      const inclusive = Boolean(this.match("eq"));
      const endExpr = hasParen ? this.parseExpr() : this.parseExprNoStructLit();
      if (hasParen) this.expect("rparen", "Expected ')' after range for header");
      const body = this.parseBlock();
      return {
        kind: "for",
        init: {
          kind: "var",
          mutable: true,
          name: idxTok.lexeme,
          type: { kind: "prim", name: "i32" },
          init: startExpr,
          span: idxTok.span,
        },
        cond: {
          kind: "binary",
          op: inclusive ? "<=" : "<",
          left: { kind: "var", name: idxTok.lexeme, span: idxTok.span },
          right: endExpr,
          span: idxTok.span,
        },
        step: {
          kind: "assign",
          op: "+=",
          target: { kind: "var", name: idxTok.lexeme, span: idxTok.span },
          value: { kind: "int", value: 1, span: idxTok.span },
          span: idxTok.span,
        },
        body,
        span: kw.span,
      };
    }

    if (!this.check("kw_var") && !this.check("kw_let")) {
      throw new ParseError(this.peek().span, "Expected 'var' or 'let' initializer in 'for' loop");
    }

    // Look ahead for `for let item of expr` or `for (let i, item of expr)`
    if (
      this.check("ident", 1) &&
      ((this.check("ident", 2) && this.peek(2).lexeme === "of") ||
        (this.check("comma", 2) &&
          this.check("ident", 3) &&
          this.check("ident", 4) &&
          this.peek(4).lexeme === "of"))
    ) {
      this.advance(); // consume `let` / `var`
      const first = this.expect("ident").lexeme;
      let indexVar: string | undefined;
      let itemVar: string;
      if (this.match("comma")) {
        indexVar = first;
        itemVar = this.expect("ident", "Expected item variable name").lexeme;
      } else {
        itemVar = first;
      }
      this.expect("ident", "Expected 'of' in range for loop");
      const iterable = hasParen ? this.parseExpr() : this.parseExprNoStructLit();
      if (hasParen) this.expect("rparen", "Expected ')' after range for header");
      const body = this.parseBlock();
      return { kind: "for_of", indexVar, itemVar, iterable, body, span: kw.span };
    }

    const init = this.parseVarDecl();
    const cond = this.parseExpr();
    this.expect("semi", "Expected ';' after 'for' condition");

    const stepStart = this.peek().span;
    const stepLhs = this.parseExpr();
    const stepOp = this.matchAssignOp();
    if (!stepOp) {
      throw new ParseError(this.peek().span, "Expected assignment operator in 'for' step");
    }
    const stepTarget = this.exprToLValue(stepLhs);
    const stepVal = hasParen ? this.parseExpr() : this.parseExprNoStructLit();
    const step: Extract<Stmt, { kind: "assign" }> = {
      kind: "assign",
      op: stepOp,
      target: stepTarget,
      value: stepVal,
      span: stepStart,
    };

    if (hasParen) this.expect("rparen", "Expected ')' after 'for' header");
    const body = this.parseBlock();
    return { kind: "for", init, cond, step, body, span: kw.span };
  }

  private parseMatchStmt(): Stmt {
    const kw = this.expect("kw_match");
    const subject = this.parseExprNoStructLit();
    this.expect("lbrace", "Expected '{' to open match arms");

    const arms: MatchArm[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const armTok = this.peek();
      if (this.match("kw_case")) {
        const patterns: { variant?: string; binding?: string; literal?: MatchLiteral }[] = [];
        do {
          let variant: string | undefined;
          let binding: string | undefined;
          let literal: MatchLiteral | undefined;

          if (this.check("int")) {
            literal = intLiteral(this.advance().lexeme);
          } else if (this.check("minus") && this.check("int", 1)) {
            this.advance();
            literal = intLiteral(this.advance().lexeme, true);
          } else if (this.check("char")) {
            const raw = this.advance().lexeme;
            literal = { kind: "char", value: parseCharLexeme(raw), raw };
          } else if (this.check("string") || this.check("raw_string")) {
            literal = { kind: "string", value: this.advance().lexeme };
          } else if (this.check("kw_true") || this.check("kw_false")) {
            literal = { kind: "bool", value: this.advance().kind === "kw_true" };
          } else {
            variant = this.expect("ident", "Expected variant name or literal after 'case'").lexeme;
            if (this.match("lparen")) {
              binding = this.expect("ident", "Expected binding name in match case").lexeme;
              this.expect("rparen", "Expected ')' after match binding");
            }
          }
          patterns.push({ variant, binding, literal });
        } while (this.match("pipe"));
        let guard: Expr | undefined;
        if (this.match("kw_if")) {
          guard = this.parseExprNoStructLit();
        }
        const body = this.parseBlock();
        for (const p of patterns) {
          arms.push({ kind: "case", variant: p.variant, binding: p.binding, literal: p.literal, guard, body, span: armTok.span });
        }
      } else if (this.match("kw_default")) {
        const body = this.parseBlock();
        arms.push({ kind: "default", body, span: armTok.span });
      } else {
        throw new ParseError(
          armTok.span,
          `Expected 'case' or 'default' inside match, got '${armTok.lexeme || armTok.kind}'`
        );
      }
    }

    this.expect("rbrace", "Expected '}' to close match");
    return { kind: "match", subject, arms, span: kw.span };
  }

  private parseArenaStmt(reclaimable = false): Stmt {
    const kw = reclaimable ? this.advance() : this.expect("kw_arena");
    const name = this.expect("ident", reclaimable ? "Expected pool name" : "Expected arena name").lexeme;
    let sizeBytes: number | undefined;
    if (!reclaimable && this.match("lparen")) {
      const sizeTok = this.expect("int", "Expected integer byte size for arena");
      sizeBytes = parseIntLexeme(sizeTok.lexeme);
      this.expect("rparen", "Expected ')' after arena size");
    }
    const body = this.parseBlock();
    return { kind: "arena", name, sizeBytes, ...(reclaimable ? { reclaimable: true } : {}), body, span: kw.span };
  }

  private parseDeferStmt(): Stmt {
    const kw = this.expect("kw_defer");
    if (this.check("lbrace")) {
      const body = this.parseBlock();
      return { kind: "defer", body, span: kw.span };
    }
    const single = this.parseStmt();
    return { kind: "defer", body: [single], span: kw.span };
  }

  private parseReturnStmt(): Stmt {
    const kw = this.expect("kw_return");
    if (this.match("semi")) {
      return { kind: "return", span: kw.span };
    }
    const value = this.parseExpr();
    this.expect("semi", "Expected ';' after return value");
    return { kind: "return", value, span: kw.span };
  }

  // ==========================================================================
  // Expressions (Precedence Climbing)
  // ==========================================================================

  private parseExpr(): Expr {
    return this.parseCoalesce();
  }

  private parseCoalesce(): Expr {
    let left = this.parseOr();
    while (this.match("question_question")) {
      const right = this.parseOr();
      left = { kind: "coalesce", left, right, span: left.span };
    }
    return left;
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.match("or_or")) {
      const right = this.parseAnd();
      left = { kind: "binary", op: "||", left, right, span: left.span };
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseBitOr();
    while (this.match("and_and")) {
      const right = this.parseBitOr();
      left = { kind: "binary", op: "&&", left, right, span: left.span };
    }
    return left;
  }

  private parseBitOr(): Expr {
    let left = this.parseBitXor();
    while (this.match("pipe")) {
      const right = this.parseBitXor();
      left = { kind: "binary", op: "|", left, right, span: left.span };
    }
    return left;
  }

  private parseBitXor(): Expr {
    let left = this.parseBitAnd();
    while (this.match("caret")) {
      const right = this.parseBitAnd();
      left = { kind: "binary", op: "^", left, right, span: left.span };
    }
    return left;
  }

  private parseBitAnd(): Expr {
    let left = this.parseEquality();
    while (this.match("amp")) {
      const right = this.parseEquality();
      left = { kind: "binary", op: "&", left, right, span: left.span };
    }
    return left;
  }

  private parseEquality(): Expr {
    let left = this.parseRelational();
    while (this.check("eq_eq") || this.check("bang_eq")) {
      const op = this.advance().lexeme as BinaryOp;
      const right = this.parseRelational();
      left = { kind: "binary", op, left, right, span: left.span };
    }
    return left;
  }

  private parseRelational(): Expr {
    let left = this.parseShift();
    while (
      this.check("lt") ||
      this.check("lt_eq") ||
      this.check("gt") ||
      this.check("gt_eq")
    ) {
      const op = this.advance().lexeme as BinaryOp;
      const right = this.parseShift();
      left = { kind: "binary", op, left, right, span: left.span };
    }
    return left;
  }

  private parseShift(): Expr {
    let left = this.parseAdditive();
    while (this.check("shl") || this.check("shr")) {
      const op = this.advance().lexeme as BinaryOp;
      const right = this.parseAdditive();
      left = { kind: "binary", op, left, right, span: left.span };
    }
    return left;
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.check("plus") || this.check("minus")) {
      const op = this.advance().lexeme as BinaryOp;
      const right = this.parseMultiplicative();
      left = { kind: "binary", op, left, right, span: left.span };
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseCast();
    while (this.check("star") || this.check("slash") || this.check("percent")) {
      const op = this.advance().lexeme as BinaryOp;
      const right = this.parseCast();
      left = { kind: "binary", op, left, right, span: left.span };
    }
    return left;
  }

  private parseCast(): Expr {
    let expr = this.parseUnary();
    while (this.match("kw_as")) {
      const targetType = this.parseValueType();
      expr = { kind: "cast", expr, targetType, span: expr.span };
    }
    return expr;
  }

  private parseUnary(): Expr {
    if (this.check("minus") || this.check("bang") || this.check("tilde")) {
      const tok = this.advance();
      const operand = this.parseUnary();
      return {
        kind: "unary",
        op: tok.lexeme as "-" | "!" | "~",
        operand,
        span: tok.span,
      };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match("dot")) {
        // Arena method sugar: `scratch.alloc(T, count)`, `scratch.list(T[, cap])`, `scratch.map(K, V[, cap])`
        if (expr.kind === "var" && this.match("kw_alloc")) {
          this.expect("lparen", "Expected '(' after '.alloc'");
          const elemType = this.parseValueType();
          this.expect("comma", "Expected ',' after element type in '.alloc'");
          const count = this.parseExpr();
          this.expect("rparen", "Expected ')' after '.alloc' count");
          expr = { kind: "alloc", arena: expr.name, elemType, count, span: expr.span };
          continue;
        }
        if (expr.kind === "var" && this.check("ident") && this.peek().lexeme === "list" && this.check("lparen", 1)) {
          this.advance(); // 'list'
          this.advance(); // '('
          const elemType = this.parseValueType();
          let cap: Expr | undefined;
          if (this.match("comma")) {
            cap = this.parseExpr();
          }
          this.expect("rparen", "Expected ')' after '.list(...)'");
          expr = { kind: "list_new", arena: expr.name, elemType, cap, span: expr.span };
          continue;
        }
        if (expr.kind === "var" && this.check("ident") && this.peek().lexeme === "map" && this.check("lparen", 1)) {
          this.advance(); // 'map'
          this.advance(); // '('
          const keyType = this.parseValueType();
          this.expect("comma", "Expected ',' between key and value types in '.map(K, V)'");
          const valType = this.parseValueType();
          let cap: Expr | undefined;
          if (this.match("comma")) {
            cap = this.parseExpr();
          }
          this.expect("rparen", "Expected ')' after '.map(...)'");
          expr = { kind: "map_new", arena: expr.name, keyType, valType, cap, span: expr.span };
          continue;
        }
        const member = this.expect("ident", "Expected field or variant name after '.'");
        if (this.match("lparen")) {
          const args: Expr[] = [];
          if (!this.check("rparen")) {
            this.withStructLit(() => {
              do {
                args.push(this.parseExpr());
              } while (this.match("comma"));
            });
          }
          this.expect("rparen", "Expected ')' after arguments");
          expr = {
            kind: "member_call",
            target: expr,
            member: member.lexeme,
            args,
            span: member.span,
          };
        } else {
          expr = { kind: "field", target: expr, field: member.lexeme, span: member.span };
        }
      } else if (this.match("lbracket")) {
        const first = this.parseExpr();
        if (this.match("dot_dot")) {
          const end = this.parseExpr();
          this.expect("rbracket", "Expected ']' after slice range");
          expr = { kind: "slice_view", target: expr, start: first, end, span: expr.span };
        } else {
          this.expect("rbracket", "Expected ']' after index expression");
          expr = { kind: "index", target: expr, index: first, span: expr.span };
        }
      } else if (this.match("question")) {
        expr = { kind: "try", expr, span: expr.span };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const tok = this.peek();

    if (tok.kind === "int") {
      this.advance();
      return { ...intLiteral(tok.lexeme), span: tok.span };
    }

    if (tok.kind === "float") {
      this.advance();
      return { kind: "float", value: Number(tok.lexeme), raw: tok.lexeme, span: tok.span };
    }

    if (tok.kind === "char") {
      this.advance();
      return {
        kind: "char",
        value: parseCharLexeme(tok.lexeme),
        raw: tok.lexeme,
        span: tok.span,
      };
    }

    if (tok.kind === "raw_string" || tok.kind === "string") {
      this.advance();
      return this.parseStringOrInterp(tok.lexeme, tok.span, tok.interps);
    }

    // Compile-time directives: @embed("path")
    if (tok.kind === "at") {
      this.advance();
      const dir = this.expect("ident", "Expected directive name after '@'").lexeme;
      if (dir !== "embed") {
        throw new ParseError(tok.span, `Unknown compile-time directive '@${dir}' (supported: @embed)`);
      }
      this.expect("lparen", "Expected '(' after '@embed'");
      const pathTok = this.expect("string", "Expected string path in @embed(\"...\")");
      this.expect("rparen", "Expected ')' after @embed path");
      return { kind: "embed", path: pathTok.lexeme, span: tok.span };
    }

    if (tok.kind === "kw_true") {
      this.advance();
      return { kind: "bool", value: true, span: tok.span };
    }

    if (tok.kind === "kw_false") {
      this.advance();
      return { kind: "bool", value: false, span: tok.span };
    }

    // Borrow expression: &lvalue or &mut lvalue (verifier restricts to call args via INV-1)
    if (tok.kind === "amp") {
      this.advance();
      const mut = Boolean(this.match("kw_mut"));
      const root = this.expect("ident", "Expected variable name after borrow '&'");
      let target: LValue = { kind: "var", name: root.lexeme, span: root.span };
      while (true) {
        if (this.match("dot")) {
          const f = this.expect("ident", "Expected field name after '.'");
          target = { kind: "field", target, field: f.lexeme, span: f.span };
        } else if (this.match("lbracket")) {
          const idx = this.parseExpr();
          this.expect("rbracket", "Expected ']' after index expression");
          target = { kind: "index", target, index: idx, span: root.span };
        } else {
          break;
        }
      }
      return { kind: "borrow", mut, target, span: tok.span };
    }

    // Zero-initialized fixed array `[N]T{}` OR Array literal `[e1, e2, ...]`
    if (tok.kind === "lbracket") {
      // Look ahead for `[N]T{}`
      const savedPos = this.pos;
      try {
        this.advance(); // '['
        let size: ArraySize | undefined;
        if (this.check("int")) {
          size = parseIntLexeme(this.advance().lexeme);
        } else if (this.check("ident")) {
          size = this.advance().lexeme;
        }
        if (size !== undefined && this.match("rbracket")) {
          const elemType = this.parseValueType();
          if (this.match("lbrace") && this.match("rbrace")) {
            return { kind: "array_zero", size, elemType, span: tok.span };
          }
        }
      } catch {
        // Fall through to normal array literal
      }
      this.pos = savedPos;
      this.advance();
      const elements: Expr[] = [];
      while (!this.check("rbracket") && !this.check("eof")) {
        elements.push(this.parseExpr());
        if (!this.match("comma")) break;
      }
      this.expect("rbracket", "Expected ']' to close array literal");
      return { kind: "array_lit", elements, span: tok.span };
    }

    // Match expression: `match (expr) { case pat => val, default => val }`
    if (tok.kind === "kw_match") {
      return this.parseMatchExpr();
    }

    // Native JSON: json { key: val, ... } or json(expr)
    if (tok.kind === "kw_json") {
      this.advance();
      if (this.check("lbrace")) {
        return this.parseJsonObject(tok.span);
      }
      this.expect("lparen", "Expected '{' or '(' after 'json'");
      const value = this.parseExpr();
      this.expect("rparen", "Expected ')' after json expression");
      return { kind: "json_encode", value, span: tok.span };
    }

    // Native JSON parse: json_parse<StructType>(src) / json_try_parse<StructType>(src)
    if (tok.kind === "kw_json_parse" || tok.kind === "kw_json_try_parse") {
      const fallible = tok.kind === "kw_json_try_parse";
      const kwName = fallible ? "json_try_parse" : "json_parse";
      this.advance();
      const makeResultType = (t: ValueType): ValueType | undefined =>
        fallible
          ? { kind: "named", name: "Result", typeArgs: [t, { kind: "prim", name: "string" }] }
          : undefined;
      if (this.match("lt")) {
        const targetType = this.parseValueType();
        this.expect("gt", `Expected '>' after type in '${kwName}<T>'`);
        this.expect("lparen", `Expected '(' after '${kwName}<T>'`);
        const source = this.parseExpr();
        this.expect("rparen", `Expected ')' after '${kwName}<T>' argument`);
        return {
          kind: "json_parse",
          targetType,
          source,
          ...(fallible ? { fallible: true, resultType: makeResultType(targetType) } : {}),
          span: tok.span,
        };
      }
      this.expect("lparen", `Expected '(' or '<' after '${kwName}'`);
      const targetType = this.parseValueType();
      this.expect("comma", `Expected ',' after target type in '${kwName}'`);
      const source = this.parseExpr();
      this.expect("rparen", `Expected ')' after '${kwName}' arguments`);
      return {
        kind: "json_parse",
        targetType,
        source,
        ...(fallible ? { fallible: true, resultType: makeResultType(targetType) } : {}),
        span: tok.span,
      };
    }

    // Arena allocation: alloc(arenaIdent, ValueType, countExpr)
    if (tok.kind === "kw_alloc") {
      this.advance();
      this.expect("lparen", "Expected '(' after 'alloc'");
      const arena = this.expect("ident", "Expected arena name as first argument to alloc").lexeme;
      this.expect("comma", "Expected ',' after arena name");
      const elemType = this.parseValueType();
      this.expect("comma", "Expected ',' after element type");
      const count = this.parseExpr();
      this.expect("rparen", "Expected ')' after alloc count");
      return { kind: "alloc", arena, elemType, count, span: tok.span };
    }

    // Parenthesized expression
    if (tok.kind === "lparen") {
      this.advance();
      const inner = this.withStructLit(() => this.parseExpr());
      this.expect("rparen", "Expected ')'");
      return inner;
    }

    // Identifier, CallExpr, TaggedTemplate, or StructInit (with optional generic <T, U> type arguments)
    if (tok.kind === "ident") {
      this.advance();
      const typeArgs = this.tryParseExprTypeArgs();

      if (this.check("raw_string") && (!typeArgs || typeArgs.length === 0)) {
        const rawTok = this.advance();
        return this.parseTaggedTemplate(tok.lexeme, rawTok.lexeme, tok.span, rawTok.interps);
      }

      if (this.match("lparen")) {
        const args: Expr[] = [];
        if (!this.check("rparen")) {
          this.withStructLit(() => {
            do {
              args.push(this.parseExpr());
            } while (this.match("comma"));
          });
        }
        this.expect("rparen", "Expected ')' after call arguments");
        return { kind: "call", func: tok.lexeme, typeArgs, args, span: tok.span };
      }

      if (!this.noStructLit && this.check("lbrace")) {
        this.advance();
        const fields: { name: string; value: Expr }[] = [];
        while (!this.check("rbrace") && !this.check("eof")) {
          const fTok = this.expect("ident", "Expected field name in struct literal");
          let value: Expr;
          if (this.match("colon")) {
            value = this.parseExpr();
          } else {
            value = { kind: "var", name: fTok.lexeme, span: fTok.span };
          }
          fields.push({ name: fTok.lexeme, value });
          if (!this.match("comma")) break;
        }
        this.expect("rbrace", "Expected '}' to close struct literal");
        return { kind: "struct_init", name: tok.lexeme, typeArgs, fields, span: tok.span };
      }

      return { kind: "var", name: tok.lexeme, typeArgs, span: tok.span };
    }

    if (tok.kind === "kw_fn") {
      return this.parseLambdaExpr();
    }

    throw new ParseError(
      tok.span,
      `Unexpected token '${tok.lexeme || tok.kind}' in expression`
    );
  }

  private parseLambdaExpr(): Expr {
    const kw = this.advance(); // 'fn' or 'function'
    this.expect("lparen", "Expected '(' after 'fn' in lambda expression");
    const params: ParamDecl[] = [];
    while (!this.check("rparen") && !this.check("eof")) {
      params.push(this.parseParamDecl());
      if (!this.match("comma")) break;
    }
    this.expect("rparen", "Expected ')' after lambda parameters");
    let returnType: ReturnType = { kind: "void" };
    if (this.match("colon")) {
      returnType = this.parseReturnType();
    }
    let body: Stmt[];
    if (this.match("fat_arrow")) {
      const expr = this.parseExpr();
      body =
        returnType.kind === "void"
          ? [{ kind: "expr", expr, span: expr.span }]
          : [{ kind: "return", value: expr, span: expr.span }];
    } else {
      body = this.parseBlock();
    }
    const name = `__tide_lambda_${GLOBAL_LAMBDA_ID++}`;
    this.ctx.liftedLambdas.push({
      name,
      params,
      returnType,
      body,
      span: kw.span,
    });
    return { kind: "var", name, span: kw.span };
  }

  private parseMatchExpr(): Extract<Expr, { kind: "match_expr" }> {
    const kw = this.expect("kw_match");
    const subject = this.parseExprNoStructLit();
    this.expect("lbrace", "Expected '{' to start match expression");

    const arms: MatchExprArm[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const armTok = this.peek();
      if (this.match("kw_case")) {
        const patterns: { variant?: string; binding?: string; literal?: MatchLiteral }[] = [];
        do {
          let variant: string | undefined;
          let binding: string | undefined;
          let literal: MatchLiteral | undefined;
          if (this.check("int")) {
            literal = intLiteral(this.advance().lexeme);
          } else if (this.check("minus") && this.check("int", 1)) {
            this.advance();
            literal = intLiteral(this.advance().lexeme, true);
          } else if (this.check("char")) {
            const raw = this.advance().lexeme;
            literal = { kind: "char", value: parseCharLexeme(raw), raw };
          } else if (this.check("string") || this.check("raw_string")) {
            literal = { kind: "string", value: this.advance().lexeme };
          } else if (this.check("kw_true")) {
            this.advance();
            literal = { kind: "bool", value: true };
          } else if (this.check("kw_false")) {
            this.advance();
            literal = { kind: "bool", value: false };
          } else {
            variant = this.expect("ident", "Expected variant name or literal after 'case'").lexeme;
            if (this.match("lparen")) {
              binding = this.expect("ident", "Expected payload binding name").lexeme;
              this.expect("rparen", "Expected ')' after payload binding");
            }
          }
          patterns.push({ variant, binding, literal });
        } while (this.match("pipe"));
        let guard: Expr | undefined;
        if (this.match("kw_if")) {
          guard = this.parseExprNoStructLit();
        }
        this.expect("fat_arrow", "Expected '=>' after match expression pattern");
        const value = this.parseExpr();
        this.match("comma") || this.match("semi");
        for (const p of patterns) {
          arms.push({ kind: "case", variant: p.variant, binding: p.binding, literal: p.literal, guard, value, span: armTok.span });
        }
      } else if (this.match("kw_default")) {
        this.expect("fat_arrow", "Expected '=>' after 'default'");
        const value = this.parseExpr();
        this.match("comma") || this.match("semi");
        arms.push({ kind: "default", value, span: armTok.span });
      } else {
        throw new ParseError(armTok.span, `Expected 'case' or 'default' in match expression, got '${armTok.lexeme || armTok.kind}'`);
      }
    }
    this.expect("rbrace", "Expected '}' to close match expression");
    return { kind: "match_expr", subject, arms, span: kw.span };
  }

  private parseTraitDecl(): TraitDecl {
    const kw = this.advance(); // 'trait'
    const name = this.expect("ident", "Expected trait name").lexeme;
    this.expect("lbrace", "Expected '{' after trait name");
    const methods: TraitMethodSig[] = [];
    const selfPlaceholder: ValueType = { kind: "named", name: "Self" };
    while (!this.check("rbrace") && !this.check("eof")) {
      const fnKw = this.expect("kw_fn", "Expected 'fn' inside 'trait' declaration");
      const mName = this.expect("ident", "Expected trait method name").lexeme;
      this.expect("lparen", "Expected '(' after trait method name");
      const params: ParamDecl[] = [];
      if (!this.check("rparen")) {
        if (this.check("amp") && (this.peek(1).lexeme === "self" || (this.peek(1).kind === "kw_mut" && this.peek(2).lexeme === "self"))) {
          const ampTok = this.advance();
          const mut = Boolean(this.match("kw_mut"));
          this.expect("ident", "Expected 'self'");
          params.push({ name: "self", type: { kind: "ref", mut, type: selfPlaceholder }, span: ampTok.span });
          this.match("comma");
        } else if (this.check("ident") && this.peek().lexeme === "self" && this.peek(1).kind !== "colon") {
          const sTok = this.advance();
          params.push({ name: "self", type: { kind: "value", type: selfPlaceholder }, span: sTok.span });
          this.match("comma");
        }
        while (!this.check("rparen") && !this.check("eof")) {
          params.push(this.parseParamDecl());
          if (!this.match("comma")) break;
        }
      }
      this.expect("rparen", "Expected ')' after trait method parameters");
      this.expect("colon", "Expected ':' and return type after trait method parameters");
      const returnType = this.parseReturnType();
      this.expect("semi", "Expected ';' after trait method signature");
      methods.push({ name: mName, params, returnType, span: fnKw.span });
    }
    this.expect("rbrace", "Expected '}' to close trait declaration");
    return { name, methods, span: kw.span };
  }

  private parseImplDecl(): { methods: FuncDecl[]; traitImpl?: TraitImplDecl } {
    const implKw = this.expect("kw_impl");
    const { params: implTypeParams, bounds: implTypeBounds } = this.parseTypeParamsWithBounds();
    const firstName = this.expect("ident", "Expected type or trait name after 'impl'").lexeme;
    let traitName: string | undefined;
    let typeName = firstName;
    if (this.match("kw_for")) {
      traitName = firstName;
      typeName = this.expect("ident", "Expected target type name after 'for'").lexeme;
    }
    const targetTypeArgs = this.parseTypeParams();
    const selfTypeArgs: ValueType[] | undefined = (targetTypeArgs ?? implTypeParams)?.map((tp) => ({
      kind: "named",
      name: tp,
    }));
    const selfNamedType: ValueType = { kind: "named", name: typeName, typeArgs: selfTypeArgs };
    this.expect("lbrace", "Expected '{' after impl type name");
    const methods: FuncDecl[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const exported = Boolean(this.match("kw_pub"));
      const fnKw = this.expect("kw_fn", "Expected 'fn' inside 'impl' block");
      const mName = this.expect("ident", "Expected method name").lexeme;
      const { params: mTypeParams, bounds: mTypeBounds } = this.parseTypeParamsWithBounds();
      const typeParams =
        implTypeParams || mTypeParams
          ? [...(implTypeParams ?? []), ...(mTypeParams ?? [])]
          : undefined;
      const typeBounds =
        implTypeBounds || mTypeBounds
          ? { ...(implTypeBounds ?? {}), ...(mTypeBounds ?? {}) }
          : undefined;
      this.expect("lparen", "Expected '(' after method name");
      const params: ParamDecl[] = [];
      if (!this.check("rparen")) {
        // Optional receiver: &self, &mut self, or self
        if (this.check("amp") && (this.peek(1).lexeme === "self" || (this.peek(1).kind === "kw_mut" && this.peek(2).lexeme === "self"))) {
          const ampTok = this.advance();
          const mut = Boolean(this.match("kw_mut"));
          this.expect("ident", "Expected 'self'");
          params.push({
            name: "self",
            type: { kind: "ref", mut, type: selfNamedType },
            span: ampTok.span,
          });
          this.match("comma");
        } else if (this.check("ident") && this.peek().lexeme === "self" && !this.check("colon") && this.peek(1).kind !== "colon") {
          const sTok = this.advance();
          params.push({
            name: "self",
            type: { kind: "value", type: selfNamedType },
            span: sTok.span,
          });
          this.match("comma");
        }
        while (!this.check("rparen") && !this.check("eof")) {
          params.push(this.parseParamDecl());
          if (!this.match("comma")) break;
        }
      }
      this.expect("rparen", "Expected ')' after method parameters");
      this.expect("colon", "Expected ':' and return type after method parameters");
      const returnType = this.parseReturnType();
      const body = this.parseBlock();
      methods.push({
        name: `${typeName}__${mName}`,
        implFor: typeName,
        typeParams,
        ...(typeBounds ? { typeBounds } : {}),
        params,
        returnType,
        body,
        exported,
        span: fnKw.span,
      });
    }
    this.expect("rbrace", "Expected '}' to close impl block");
    return {
      methods,
      ...(traitName
        ? {
            traitImpl: {
              traitName,
              targetType: typeName,
              ...(selfTypeArgs ? { targetTypeArgs: (targetTypeArgs ?? implTypeParams)! } : {}),
              span: implKw.span,
            },
          }
        : {}),
    };
  }

  private parseJsonObject(span: Span): Extract<Expr, { kind: "json_obj" }> {
    this.expect("lbrace", "Expected '{' for json object");
    const fields: { name: string; value: Expr }[] = [];
    while (!this.check("rbrace") && !this.check("eof")) {
      const keyTok =
        this.check("string") || this.peek().kind.startsWith("kw_")
          ? this.advance()
          : this.expect("ident", "Expected field name in json object");
      let value: Expr;
      if (this.match("colon")) {
        value = this.check("lbrace")
          ? this.parseJsonObject(this.peek().span)
          : this.parseExpr();
      } else {
        value = { kind: "var", name: keyTok.lexeme, span: keyTok.span };
      }
      fields.push({ name: keyTok.lexeme, value });
      if (!this.match("comma")) break;
    }
    this.expect("rbrace", "Expected '}' to close json object");
    return { kind: "json_obj", fields, span };
  }

  private parseTaggedTemplate(
    tag: string,
    raw: string,
    span: Span,
    interps?: Span[]
  ): Extract<Expr, { kind: "tagged_template" }> {
    const restoreDollar = (s: string) => s.replaceAll("\u0000ESC_DOLLAR\u0000", "$");
    const parts: string[] = [];
    const values: Expr[] = [];
    let nth = 0;
    let i = 0;
    let literalBuf = "";
    while (i < raw.length) {
      if (raw[i] === "$" && raw[i + 1] === "{") {
        parts.push(restoreDollar(literalBuf));
        literalBuf = "";
        i += 2;
        let depth = 1;
        let exprSrc = "";
        while (i < raw.length && depth > 0) {
          const ch = raw[i]!;
          if (ch === '"') {
            exprSrc += ch;
            i++;
            while (i < raw.length) {
              const sc = raw[i]!;
              exprSrc += sc;
              i++;
              if (sc === "\\" && i < raw.length) {
                exprSrc += raw[i]!;
                i++;
              } else if (sc === '"') {
                break;
              }
            }
            continue;
          }
          if (ch === "`") {
            exprSrc += ch;
            i++;
            while (i < raw.length) {
              const sc = raw[i]!;
              exprSrc += sc;
              i++;
              if (sc === "`") break;
            }
            continue;
          }
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
          if (depth > 0) exprSrc += ch;
          i++;
        }
        if (depth !== 0) {
          throw new ParseError(span, "Unterminated '${...}' in tagged template");
        }
        values.push(this.parseInterpolation(exprSrc, span, interps?.[nth++]));
      } else {
        literalBuf += raw[i]!;
        i++;
      }
    }
    parts.push(restoreDollar(literalBuf));
    return { kind: "tagged_template", tag, parts, values, span };
  }

  // Parses the text of one `${...}`. `start` is where that text begins in
  // the file, so tokens and errors carry file positions. The whole text must
  // be one expression. Lambdas in it join the file's lifted lambdas.
  private parseInterpolation(exprSrc: string, strSpan: Span, start?: Span): Expr {
    const sub = new Parser(tokenize(exprSrc, strSpan.file, start ?? strSpan), this.ctx);
    const expr = sub.parseExpr();
    const rest = sub.peek();
    if (rest.kind !== "eof") {
      throw new ParseError(
        rest.span,
        `Expected '}' after the expression in '\${...}', got '${rest.lexeme || rest.kind}'`
      );
    }
    return expr;
  }

  private parseStringOrInterp(raw: string, span: Span, interps?: Span[]): Expr {
    const restoreDollar = (s: string) => s.replaceAll("\u0000ESC_DOLLAR\u0000", "$");
    if (!raw.includes("${")) {
      return { kind: "string", value: restoreDollar(raw), span };
    }

    const parts: (string | Expr)[] = [];
    let nth = 0;
    let i = 0;
    let lit = "";

    while (i < raw.length) {
      if (raw[i] === "$" && raw[i + 1] === "{") {
        if (lit.length > 0) {
          parts.push(restoreDollar(lit));
          lit = "";
        }
        i += 2;
        let depth = 1;
        let exprSrc = "";
        while (i < raw.length && depth > 0) {
          const c = raw[i++]!;
          if (c === '"') {
            exprSrc += c;
            while (i < raw.length) {
              const sc = raw[i++]!;
              exprSrc += sc;
              if (sc === "\\" && i < raw.length) {
                exprSrc += raw[i++]!;
              } else if (sc === '"') {
                break;
              }
            }
            continue;
          }
          if (c === "`") {
            exprSrc += c;
            while (i < raw.length) {
              const sc = raw[i++]!;
              exprSrc += sc;
              if (sc === "`") break;
            }
            continue;
          }
          if (c === "{") depth++;
          else if (c === "}") {
            depth--;
            if (depth === 0) break;
          }
          exprSrc += c;
        }
        if (depth !== 0) {
          throw new ParseError(span, "Unterminated '${...}' in string interpolation");
        }
        parts.push(this.parseInterpolation(restoreDollar(exprSrc), span, interps?.[nth++]));
      } else {
        lit += raw[i++]!;
      }
    }
    if (lit.length > 0) {
      parts.push(restoreDollar(lit));
    }
    return { kind: "interp", parts, span };
  }
}
