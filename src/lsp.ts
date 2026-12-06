import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  formatParamType,
  formatType,
  type Expr,
  type FuncDecl,
  type Program,
  type ReturnType,
  type Span,
  type Stmt,
  type StructDecl,
  type TideType,
} from "./ast";
import { LexError, tokenize } from "./lexer";
import { formatTideSource } from "./formatter";
import { LoadError, loadProgramFromFile } from "./loader";
import { ParseError, parseSource } from "./parser";
import { resolvePackageImport } from "./pkg";
import { VerificationError, verifyProgramCollect } from "./verifier";

// ============================================================================
// Tide Language Server v1.3 (LSP over JSON-RPC 2.0 / stdio)
// Features:
//   - Live multi-error diagnostics (INV-1..INV-5, TYPE, SCOPE, PARSE, LEX, LOAD)
//   - Rich Hover: local vars (with inferred types!), params, match bindings,
//     arenas, struct fields, top-level decls + leading `//` doc comments, built-ins
//   - Go-to-Definition: local variables, parameters, & cross-file symbols
//   - Signature Help: live parameter hints & active parameter highlighting on `(` / `,`
//   - Context-aware Completion: dot-completion (`struct.`, `enum.`, `union.`, `slice.len`)
//     + local scope + imported symbols + keywords
//   - Document Symbols outline & LSP Semantic Tokens
// ============================================================================

interface LspMessage {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
}

interface SymbolInfo {
  name: string;
  kind: number;
  detail: string;
  doc: string;
  comment?: string;
  uri: string;
  span: Span;
  params?: { label: string; name: string; type: string }[];
  returnType?: string;
}

interface LocalBinding {
  name: string;
  category: "let" | "var" | "param" | "match" | "arena";
  typeStr: string;
  typeObj?: TideType;
  mutable: boolean;
  span: Span;
  detail: string;
}

interface FuncScopeInfo {
  name: string;
  startLine: number; // 1-based
  endLine: number;   // 1-based
  locals: LocalBinding[];
}

interface DocState {
  uri: string;
  filePath: string;
  text: string;
  ast?: Program;
  mergedProg?: Program;
  symbols: SymbolInfo[];
  funcScopes: FuncScopeInfo[];
}

const LSP_SYMBOL_KIND = {
  Function: 12,
  Constant: 14,
  Struct: 23,
  Enum: 10,
  TypeParameter: 26,
  Interface: 11,
};

const LSP_COMPLETION_KIND = {
  Function: 3,
  Field: 5,
  Variable: 6,
  Struct: 22,
  Enum: 13,
  EnumMember: 20,
  Constant: 21,
  Keyword: 14,
  TypeParameter: 25,
};

const SEMANTIC_TOKEN_TYPES = [
  "keyword",
  "type",
  "function",
  "variable",
  "parameter",
  "property",
  "number",
  "string",
  "comment",
  "operator",
  "enumMember",
] as const;

const TOKEN_TYPE_IDX: Record<(typeof SEMANTIC_TOKEN_TYPES)[number], number> = {
  keyword: 0,
  type: 1,
  function: 2,
  variable: 3,
  parameter: 4,
  property: 5,
  number: 6,
  string: 7,
  comment: 8,
  operator: 9,
  enumMember: 10,
};

const KEYWORDS = [
  "pub", "import", "const", "type", "struct", "enum", "union", "impl", "isolate", "extern",
  "function", "fn", "test", "let", "var", "mut", "if", "else", "while", "for", "of",
  "parallel", "task", "match", "case", "default", "arena", "defer", "break", "continue",
  "return", "as", "true", "false", "alloc", "json", "json_from", "json_parse",
  "print", "println", "assert", "spawn", "send", "after", "self_handle",
  "stop_isolates", "run_isolates",
];

const PRIM_TYPES = [
  "int", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64",
  "f32", "f64", "bool", "char", "string", "void", "Json", "Arena", "Handle",
];

const BUILTIN_DOCS: Record<string, string> = {
  alloc: "```tide\nalloc(arena, T, count): T[]\n```\nAllocates a bounds-checked slice `T[]` of `count` elements inside `arena`. Automatically freed in O(1) when the arena block exits (enforced by `INV-4`).",
  assert: "```tide\nassert(cond: bool, msg?: string): void\n```\nRuntime assertion used in `test \"...\"` blocks and application code.",
  json: "```tide\njson { key: val, ... }: string\njson(expr): string\n```\nSerializes an inline object literal, struct, slice, array, or primitive to a JSON `string` using Odin's `core:encoding/json`.",
  json_from: "```tide\njson_from(raw: string): Json\n```\nWraps a JSON string as a first-class `Json` value supporting dot access (`doc.user.slug`), indexing (`doc.items[0]`), `??` coalescing, and `.trim()` / `.lower()` / `.str()` / `.raw()` methods.",
  json_parse: "```tide\njson_parse<StructType>(jsonStr): StructType\njson_parse(StructType, jsonStr): StructType\n```\nDecodes a JSON `string` directly into a typed Tide `struct`, honoring struct field defaults.",
  Json: "```tide\nJson\n```\nFirst-class dynamic JSON value supporting JS-style property access (`doc.a.b`), array indexing (`doc.items[0]`), `.len`, `??` coalescing, and string/coercion methods.",
  print: "```tide\nprint(...args): void\n```\nWrites formatted values to stdout (lowers to `fmt.print`).",
  println: "```tide\nprintln(...args): void\n```\nWrites formatted values followed by a newline to stdout (lowers to `fmt.println`).",
  Arena: "```tide\nArena (parameter type: &mut Arena)\n```\nScoped bump allocator handle passed as `&mut Arena` (`mem.Allocator` in Odin).",
  Handle: "```tide\nHandle<IsolateName>\n```\nTyped generational handle to a Tina isolate (`i64` at runtime). `send(handle, msg)` statically verifies that `msg` matches `IsolateName`'s `on (msg: T)` handler.",
  spawn: "```tide\nspawn(IsolateName): Handle<IsolateName>\n```\nSpawns a new isolate instance in Tina's pre-allocated Grand Arena and returns its typed generational handle.",
  send: "```tide\nsend(target: Handle<Iso> | i64, msg: T): i32\n```\nLock-free SPSC message send to an isolate. Returns `0` on success or `-1` on stale handle. Enforces `INV-1` (pure values only).",
  after: "```tide\nafter(delay_ms: i32, tag: i32): void\n```\nSchedules a Tina Timer Wheel callback delivering `tag` to the current isolate's `on_timer (tag: i32)` handler after `delay_ms` milliseconds.",
  self_handle: "```tide\nself_handle(): i64\n```\nReturns the generational handle of the currently executing isolate.",
  stop_isolates: "```tide\nstop_isolates(): void\n```\nStops the Tina isolate runtime cleanly.",
  run_isolates: "```tide\nrun_isolates(shards: i32, RootIsolate): void\n```\nBoots `shards` thread-per-core Tina shards with `RootIsolate` as the root child.",
  parallel: "```tide\nparallel for (let i, x of seq) { ... }\nparallel { task f1(...); task f2(...); }\n```\nZero-copy multi-core fork-join compute across OS threads with compile-time `INV-3` data-race freedom.",
};

// ============================================================================
// Leading `//` Doc Comment Extractor
// ============================================================================

function extractLeadingComment(sourceText: string, line1Based: number): string | undefined {
  const lines = sourceText.split("\n");
  const collected: string[] = [];
  let idx = line1Based - 2; // line immediately above declaration

  while (idx >= 0) {
    const trimmed = (lines[idx] ?? "").trim();
    if (trimmed.startsWith("//")) {
      collected.unshift(trimmed.replace(/^\/\/\s?/, ""));
      idx--;
    } else {
      break;
    }
  }
  return collected.length > 0 ? collected.join("\n") : undefined;
}

// ============================================================================
// Lightweight Expression Type Guesser (for Hover, Dot-Completion, Locals)
// ============================================================================

function substGenericType(t: TideType, typeParams?: string[], typeArgs?: ValueType[]): TideType {
  if (!typeParams || !typeArgs || typeParams.length === 0) return t;
  const sub = new Map<string, ValueType>();
  for (let i = 0; i < typeParams.length; i++) {
    if (typeArgs[i]) sub.set(typeParams[i]!, typeArgs[i]!);
  }
  const apply = (vt: ValueType): ValueType => {
    if (vt.kind === "named") {
      if (sub.has(vt.name) && (!vt.typeArgs || vt.typeArgs.length === 0)) return sub.get(vt.name)!;
      if (vt.typeArgs && vt.typeArgs.length > 0) {
        return { ...vt, typeArgs: vt.typeArgs.map(apply) };
      }
    }
    if (vt.kind === "array") return { ...vt, elem: apply(vt.elem) };
    return vt;
  };
  if (t.kind === "slice") return { kind: "slice", elem: apply(t.elem) };
  if (t.kind === "list") return { kind: "list", elem: apply(t.elem) };
  if (t.kind === "map") return { kind: "map", key: apply(t.key), value: apply(t.value) };
  if (t.kind === "arena") return t;
  return apply(t);
}

function collectStructFields(structName: string, prog: Program, seen = new Set<string>()): FieldDecl[] {
  if (seen.has(structName)) return [];
  seen.add(structName);
  const s = prog.structs.find((st) => st.name === structName);
  if (!s) return [];
  const out: FieldDecl[] = [...s.fields];
  const names = new Set(out.map((f) => f.name));
  for (const emb of s.embeds ?? []) {
    for (const bf of collectStructFields(emb.name, prog, seen)) {
      if (!names.has(bf.name)) {
        names.add(bf.name);
        out.push(bf);
      }
    }
  }
  return out;
}

function collectStructMethods(structName: string, prog: Program, seen = new Set<string>()): { name: string; fn: FuncDecl }[] {
  if (seen.has(structName)) return [];
  seen.add(structName);
  const out: { name: string; fn: FuncDecl }[] = [];
  const names = new Set<string>();
  const prefix = `${structName}__`;
  for (const f of prog.functions) {
    if (f.name.startsWith(prefix)) {
      const mName = f.name.slice(prefix.length);
      if (!names.has(mName)) {
        names.add(mName);
        out.push({ name: mName, fn: f });
      }
    }
  }
  const s = prog.structs.find((st) => st.name === structName);
  for (const emb of s?.embeds ?? []) {
    for (const bm of collectStructMethods(emb.name, prog, seen)) {
      if (!names.has(bm.name)) {
        names.add(bm.name);
        out.push(bm);
      }
    }
  }
  return out;
}

function guessType(
  expr: Expr,
  localTypes: Map<string, TideType>,
  prog: Program
): TideType | undefined {
  switch (expr.kind) {
    case "int":
      return { kind: "prim", name: "i32" };
    case "float":
      return { kind: "prim", name: "f64" };
    case "char":
      return { kind: "prim", name: "u8" };
    case "string":
    case "interp":
    case "embed":
    case "json_obj":
    case "json_encode":
      return { kind: "prim", name: "string" };
    case "bool":
      return { kind: "prim", name: "bool" };
    case "coalesce":
      return guessType(expr.right, localTypes, prog);
    case "try": {
      const inner = guessType(expr.expr, localTypes, prog);
      if (inner?.kind === "named") {
        const uDecl = (prog.unions ?? []).find((u) => u.name === inner.name);
        const okVar = uDecl?.variants.find((v) => v.name === "Ok" || v.name === "Some");
        if (uDecl && okVar?.payload) {
          return substGenericType(okVar.payload, uDecl.typeParams, inner.typeArgs);
        }
      }
      return undefined;
    }
    case "tagged_template": {
      const fn = prog.functions.find((f) => f.name === expr.tag);
      if (fn && fn.returnType.kind !== "void") return fn.returnType;
      return undefined;
    }
    case "array_zero":
      return { kind: "array", size: expr.size, elem: expr.elemType };
    case "match_expr":
      return expr.arms.length > 0 ? guessType(expr.arms[0]!.value, localTypes, prog) : undefined;
    case "var": {
      const lt = localTypes.get(expr.name);
      if (lt) return lt;
      const c = (prog.consts ?? []).find((x) => x.name === expr.name);
      if (c) return c.type;
      return undefined;
    }
    case "unary":
      return expr.op === "!"
        ? { kind: "prim", name: "bool" }
        : guessType(expr.operand, localTypes, prog);
    case "binary":
      if (
        ["==", "!=", "<", "<=", ">", ">=", "&&", "||"].includes(expr.op)
      ) {
        return { kind: "prim", name: "bool" };
      }
      return guessType(expr.left, localTypes, prog);
    case "cast":
      return expr.targetType;
    case "struct_init":
      return { kind: "named", name: expr.name, typeArgs: expr.typeArgs };
    case "alloc":
      return { kind: "slice", elem: expr.elemType };
    case "list_new":
      return { kind: "list", elem: expr.elemType };
    case "map_new":
      return { kind: "map", key: expr.keyType, value: expr.valType };
    case "json_parse":
      return expr.targetType;
    case "array_lit": {
      if (expr.elements.length === 0) return undefined;
      const elT = guessType(expr.elements[0]!, localTypes, prog);
      if (elT && elT.kind !== "slice" && elT.kind !== "list" && elT.kind !== "map" && elT.kind !== "arena") {
        return { kind: "array", size: expr.elements.length, elem: elT };
      }
      return undefined;
    }
    case "call": {
      if (expr.func === "clamp") return guessType(expr.args[0]!, localTypes, prog);
      if (expr.func === "json_from") return { kind: "prim", name: "Json" };
      const fn = prog.functions.find((f) => f.name === expr.func);
      if (fn && fn.returnType.kind !== "void") return fn.returnType;
      const ex = (prog.externs ?? []).find((f) => f.name === expr.func);
      if (ex && ex.returnType.kind !== "void") return ex.returnType;
      const lt = localTypes.get(expr.func);
      if (lt?.kind === "fn" && lt.returnType.kind !== "void") return lt.returnType;
      return undefined;
    }
    case "member_call": {
      if (expr.target.kind === "var") {
        if ((prog.unions ?? []).some((u) => u.name === expr.target.name)) {
          return { kind: "named", name: expr.target.name, typeArgs: expr.target.typeArgs };
        }
      }
      const base = guessType(expr.target, localTypes, prog);
      const resolved = base ? resolveAlias(base, prog) : undefined;
      if (resolved?.kind === "prim" && (resolved.name === "string" || resolved.name === "Json")) {
        const m = expr.member;
        if (m === "trim" || m === "lower" || m === "upper" || m === "slice" || m === "str" || m === "raw" || m === "compact") {
          return { kind: "prim", name: "string" };
        }
        if (m === "i64" || m === "parse_i64") return { kind: "prim", name: "i64" };
        if (m === "index_of") return { kind: "prim", name: "i32" };
        if (m === "bool" || m === "is_valid" || m === "has" || m === "contains" || m === "starts_with" || m === "ends_with") {
          return { kind: "prim", name: "bool" };
        }
      }
      if (resolved?.kind === "list") {
        if (expr.member === "pop") return resolved.elem;
      }
      if (resolved?.kind === "map") {
        if (expr.member === "get") return resolved.value;
        if (expr.member === "has") return { kind: "prim", name: "bool" };
      }
      if (resolved?.kind === "named") {
        const mEntry = collectStructMethods(resolved.name, prog).find((x) => x.name === expr.member);
        if (mEntry && mEntry.fn.returnType.kind !== "void") return mEntry.fn.returnType;
      }
      return undefined;
    }
    case "field": {
      if (expr.field === "len") return { kind: "prim", name: "i32" };
      if (expr.target.kind === "var") {
        if ((prog.enums ?? []).some((e) => e.name === expr.target.name)) {
          return { kind: "named", name: expr.target.name };
        }
        if ((prog.unions ?? []).some((u) => u.name === expr.target.name)) {
          return { kind: "named", name: expr.target.name, typeArgs: expr.target.typeArgs };
        }
      }
      const base = guessType(expr.target, localTypes, prog);
      const resolved = base ? resolveAlias(base, prog) : undefined;
      if (resolved?.kind === "prim" && resolved.name === "Json") {
        return { kind: "prim", name: "Json" };
      }
      if (resolved?.kind === "list") {
        if (expr.member === "pop") return resolved.elem;
      }
      if (resolved?.kind === "map") {
        if (expr.member === "get") return resolved.value;
        if (expr.member === "has") return { kind: "prim", name: "bool" };
      }
      if (resolved?.kind === "named") {
        const f = collectStructFields(resolved.name, prog).find((x) => x.name === expr.field);
        return f?.type;
      }
      return undefined;
    }
    case "index": {
      const base = guessType(expr.target, localTypes, prog);
      if (base?.kind === "prim" && base.name === "string") return { kind: "prim", name: "u8" };
      if (base?.kind === "prim" && base.name === "Json") return { kind: "prim", name: "Json" };
      if (base?.kind === "slice" || base?.kind === "array" || base?.kind === "list") return base.elem;
      return undefined;
    }
    case "slice_view": {
      const base = guessType(expr.target, localTypes, prog);
      if (base?.kind === "prim" && base.name === "string") return base;
      if (base?.kind === "slice" || base?.kind === "array" || base?.kind === "list") {
        return { kind: "slice", elem: base.elem };
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

function resolveAlias(t: TideType, prog: Program, depth = 0): TideType {
  if (depth > 8 || t.kind !== "named") return t;
  const alias = (prog.typeAliases ?? []).find((a) => a.name === t.name);
  if (!alias) return t;
  return resolveAlias(alias.target, prog, depth + 1);
}

// ============================================================================
// Tide Language Server
// ============================================================================

export class TideLanguageServer {
  private docs = new Map<string, DocState>();

  constructor(private readonly send: (msg: LspMessage) => void) {}

  handleMessage(msg: LspMessage): void {
    const { id, method, params } = msg;

    if (method === "initialize") {
      this.send({
        jsonrpc: "2.0",
        id,
        result: {
          capabilities: {
            textDocumentSync: 1, // Full sync
            hoverProvider: true,
            definitionProvider: true,
            documentSymbolProvider: true,
            documentFormattingProvider: true,
            signatureHelpProvider: {
              triggerCharacters: ["(", ","],
            },
            completionProvider: {
              triggerCharacters: [".", ":"],
            },
            semanticTokensProvider: {
              legend: {
                tokenTypes: [...SEMANTIC_TOKEN_TYPES],
                tokenModifiers: [],
              },
              full: true,
            },
          },
          serverInfo: {
            name: "tide-lsp",
            version: "1.3.0",
          },
        },
      });
      return;
    }

    if (method === "initialized") return;

    if (method === "shutdown") {
      this.send({ jsonrpc: "2.0", id, result: null });
      return;
    }

    if (method === "exit") {
      process.exit(0);
    }

    if (method === "textDocument/didOpen") {
      const { uri, text } = params.textDocument;
      this.updateDocument(uri, text);
      return;
    }

    if (method === "textDocument/didChange") {
      const uri = params.textDocument.uri;
      const changes = params.contentChanges;
      if (changes && changes.length > 0) {
        this.updateDocument(uri, changes[changes.length - 1].text);
      }
      return;
    }

    if (method === "textDocument/didSave") {
      const uri = params.textDocument.uri;
      const doc = this.docs.get(uri);
      if (doc) this.updateDocument(uri, params.text ?? doc.text);
      return;
    }

    if (method === "textDocument/didClose") {
      const uri = params.textDocument.uri;
      this.docs.delete(uri);
      this.publishDiagnostics(uri, []);
      return;
    }

    if (method === "textDocument/hover") {
      const result = this.handleHover(params.textDocument.uri, params.position);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (method === "textDocument/definition") {
      const result = this.handleDefinition(params.textDocument.uri, params.position);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (method === "textDocument/documentSymbol") {
      const result = this.handleDocumentSymbols(params.textDocument.uri);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (method === "textDocument/signatureHelp") {
      const result = this.handleSignatureHelp(params.textDocument.uri, params.position);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (method === "textDocument/completion") {
      const result = this.handleCompletion(params.textDocument.uri, params.position);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (method === "textDocument/semanticTokens/full") {
      const result = this.handleSemanticTokens(params.textDocument.uri);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (method === "textDocument/formatting") {
      const result = this.handleFormatting(params.textDocument.uri);
      this.send({ jsonrpc: "2.0", id, result });
      return;
    }

    if (id !== undefined) {
      this.send({ jsonrpc: "2.0", id, result: null });
    }
  }

  private uriToPath(uri: string): string {
    try {
      return fileURLToPath(uri);
    } catch {
      return uri.replace(/^file:\/\//, "");
    }
  }

  private updateDocument(uri: string, text: string): void {
    const filePath = this.uriToPath(uri);
    const diagnostics: any[] = [];
    let ast: Program | undefined;
    let mergedProg: Program | undefined;
    let symbols: SymbolInfo[] = [];
    let funcScopes: FuncScopeInfo[] = [];

    try {
      const localAst = parseSource(text);
      ast = localAst;
      symbols = this.extractSymbols(localAst, uri, text);

      let progToVerify = localAst;
      if ((localAst.imports ?? []).length > 0 && fs.existsSync(filePath)) {
        const merged = this.loadWithLiveOverlay(filePath, localAst);
        progToVerify = merged.program;
        symbols = [...symbols, ...merged.importedSymbols];
      }
      mergedProg = progToVerify;
      funcScopes = this.extractFunctionScopes(localAst, progToVerify, text);

      const errors = verifyProgramCollect(progToVerify);
      for (const err of errors) {
        diagnostics.push(this.errorToDiagnostic(err));
      }
    } catch (err) {
      diagnostics.push(this.errorToDiagnostic(err));
      // Keep previous good AST/symbols if user is mid-keystroke so hover/completion stays alive
      const prev = this.docs.get(uri);
      if (prev && !ast) {
        ast = prev.ast;
        mergedProg = prev.mergedProg;
        symbols = prev.symbols;
        funcScopes = prev.funcScopes;
      }
    }

    this.docs.set(uri, { uri, filePath, text, ast, mergedProg, symbols, funcScopes });
    this.publishDiagnostics(uri, diagnostics);
  }

  private loadWithLiveOverlay(
    entryPath: string,
    liveAst: Program
  ): { program: Program; importedSymbols: SymbolInfo[] } {
    const dir = path.dirname(entryPath);
    const stdDir = path.resolve(import.meta.dir, "../std");
    const importedSymbols: SymbolInfo[] = [];

    const merged: Program = {
      imports: [],
      consts: [],
      typeAliases: [],
      structs: [],
      enums: [],
      unions: [],
      externs: [],
      functions: [],
    };

    const visited = new Set<string>([path.resolve(entryPath)]);
    const seenConsts = new Set<string>();
    const seenAliases = new Set<string>();
    const seenStructs = new Set<string>();
    const seenEnums = new Set<string>();
    const seenUnions = new Set<string>();
    const seenExterns = new Set<string>();
    const seenFuncs = new Set<string>();

    const appendMod = (mod: Program, isLive = false) => {
      for (const c of mod.consts ?? []) {
        if (isLive || !seenConsts.has(c.name)) { seenConsts.add(c.name); merged.consts!.push(c); }
      }
      for (const a of mod.typeAliases ?? []) {
        if (isLive || !seenAliases.has(a.name)) { seenAliases.add(a.name); merged.typeAliases!.push(a); }
      }
      for (const s of mod.structs) {
        if (isLive || !seenStructs.has(s.name)) { seenStructs.add(s.name); merged.structs.push(s); }
      }
      for (const e of mod.enums ?? []) {
        if (isLive || !seenEnums.has(e.name)) { seenEnums.add(e.name); merged.enums!.push(e); }
      }
      for (const u of mod.unions ?? []) {
        if (isLive || !seenUnions.has(u.name)) { seenUnions.add(u.name); merged.unions!.push(u); }
      }
      for (const ex of mod.externs ?? []) {
        if (isLive || !seenExterns.has(ex.name)) { seenExterns.add(ex.name); merged.externs!.push(ex); }
      }
      for (const f of mod.functions) {
        if (isLive || !seenFuncs.has(f.name)) { seenFuncs.add(f.name); merged.functions.push(f); }
      }
    };

    for (const imp of liveAst.imports ?? []) {
      let target: string;
      if (imp.path.startsWith("std/")) {
        target = path.resolve(
          stdDir,
          imp.path.endsWith(".tide") ? imp.path.slice(4) : `${imp.path.slice(4)}.tide`
        );
      } else {
        const rel = path.resolve(dir, imp.path.endsWith(".tide") ? imp.path : `${imp.path}.tide`);
        target =
          imp.path.startsWith("./") || imp.path.startsWith("../") || fs.existsSync(rel)
            ? rel
            : resolvePackageImport(dir, imp.path) ?? rel;
      }
      if (visited.has(target) || !fs.existsSync(target)) continue;
      visited.add(target);

      const depText = fs.readFileSync(target, "utf8");
      const depProg = loadProgramFromFile(target);
      appendMod(depProg);
      const depUri = pathToFileURL(target).href;
      importedSymbols.push(...this.extractSymbols(parseSource(depText), depUri, depText));
    }

    appendMod(liveAst, true);
    return { program: merged, importedSymbols };
  }

  private extractFunctionScopes(
    localAst: Program,
    fullProg: Program,
    sourceText: string
  ): FuncScopeInfo[] {
    const totalLines = sourceText.split("\n").length;
    const funcs = localAst.functions;
    const scopes: FuncScopeInfo[] = [];

    for (let i = 0; i < funcs.length; i++) {
      const fn = funcs[i]!;
      const startLine = fn.span?.line ?? 1;
      const nextStart = funcs[i + 1]?.span?.line;
      const endLine = nextStart ? nextStart - 1 : totalLines;

      const locals: LocalBinding[] = [];
      const localTypes = new Map<string, TideType>();

      for (const p of fn.params) {
        const typeStr = formatParamType(p.type);
        localTypes.set(p.name, p.type.type);
        locals.push({
          name: p.name,
          category: "param",
          typeStr,
          typeObj: p.type.type,
          mutable: p.type.kind === "ref" ? p.type.mut : false,
          span: p.span ?? fn.span ?? { line: startLine, col: 1 },
          detail: `(parameter) ${p.name}: ${typeStr}`,
        });
      }

      const walk = (stmts: Stmt[]) => {
        for (const s of stmts) {
          switch (s.kind) {
            case "var": {
              const inferred = s.type ?? guessType(s.init, localTypes, fullProg);
              if (inferred) localTypes.set(s.name, inferred);
              const typeStr = inferred ? formatType(inferred) : "unknown";
              const kw = s.mutable ? "var" : "let";
              locals.push({
                name: s.name,
                category: kw,
                typeStr,
                typeObj: inferred,
                mutable: s.mutable,
                span: s.span ?? { line: startLine, col: 1 },
                detail: `${kw} ${s.name}: ${typeStr}`,
              });
              break;
            }
            case "arena": {
              const sz = s.sizeBytes ?? 65536;
              locals.push({
                name: s.name,
                category: "arena",
                typeStr: "Arena",
                typeObj: { kind: "arena" },
                mutable: true,
                span: s.span ?? { line: startLine, col: 1 },
                detail: `(arena) ${s.name}: Arena (${sz} bytes)`,
              });
              walk(s.body);
              break;
            }
            case "if":
              walk(s.thenBranch);
              if (s.elseBranch) walk(s.elseBranch);
              break;
            case "while":
              walk(s.body);
              break;
            case "for":
              walk([s.init]);
              walk(s.body);
              break;
            case "defer":
              walk(s.body);
              break;
            case "match": {
              const subjT = guessType(s.subject, localTypes, fullProg);
              const unionDecl =
                subjT?.kind === "named"
                  ? (fullProg.unions ?? []).find((u) => u.name === subjT.name)
                  : undefined;
              for (const arm of s.arms) {
                if (arm.binding && arm.variant && unionDecl && subjT?.kind === "named") {
                  const v = unionDecl.variants.find((x) => x.name === arm.variant);
                  if (v?.payload) {
                    const instPayload = substGenericType(v.payload, unionDecl.typeParams, subjT.typeArgs);
                    localTypes.set(arm.binding, instPayload);
                    const typeStr = formatType(instPayload);
                    locals.push({
                      name: arm.binding,
                      category: "match",
                      typeStr,
                      typeObj: instPayload,
                      mutable: false,
                      span: arm.span ?? { line: startLine, col: 1 },
                      detail: `(match binding) ${arm.binding}: ${typeStr}`,
                    });
                  }
                }
                walk(arm.body);
              }
              break;
            }
          }
        }
      };

      walk(fn.body);
      scopes.push({ name: fn.name, startLine, endLine, locals });
    }

    return scopes;
  }

  private extractSymbols(prog: Program, uri: string, sourceText: string): SymbolInfo[] {
    const out: SymbolInfo[] = [];

    const withComment = (code: string, comment?: string) =>
      comment ? `\`\`\`tide\n${code}\n\`\`\`\n---\n${comment}` : `\`\`\`tide\n${code}\n\`\`\``;

    for (const c of prog.consts ?? []) {
      if (!c.span) continue;
      const comment = extractLeadingComment(sourceText, c.span.line);
      const sig = `${c.exported ? "pub " : ""}const ${c.name}: ${formatType(c.type)}`;
      out.push({
        name: c.name,
        kind: LSP_SYMBOL_KIND.Constant,
        detail: sig,
        doc: withComment(sig, comment),
        comment,
        uri,
        span: c.span,
      });
    }

    for (const a of prog.typeAliases ?? []) {
      if (!a.span) continue;
      const comment = extractLeadingComment(sourceText, a.span.line);
      const sig = `${a.exported ? "pub " : ""}type ${a.name} = ${formatType(a.target)};`;
      out.push({
        name: a.name,
        kind: LSP_SYMBOL_KIND.TypeParameter,
        detail: sig,
        doc: withComment(sig, comment),
        comment,
        uri,
        span: a.span,
      });
    }

    for (const s of prog.structs) {
      if (!s.span) continue;
      const comment = extractLeadingComment(sourceText, s.span.line);
      const fields = s.fields.map((f) => `    ${f.name}: ${formatType(f.type)};`).join("\n");
      const code = `${s.exported ? "pub " : ""}struct ${s.name} {\n${fields}\n}`;
      out.push({
        name: s.name,
        kind: LSP_SYMBOL_KIND.Struct,
        detail: `struct ${s.name}`,
        doc: withComment(code, comment),
        comment,
        uri,
        span: s.span,
      });
    }

    for (const e of prog.enums ?? []) {
      if (!e.span) continue;
      const comment = extractLeadingComment(sourceText, e.span.line);
      const vars = e.variants.map((v) => v.name).join(", ");
      const code = `${e.exported ? "pub " : ""}enum ${e.name} { ${vars} }`;
      out.push({
        name: e.name,
        kind: LSP_SYMBOL_KIND.Enum,
        detail: `enum ${e.name}`,
        doc: withComment(code, comment),
        comment,
        uri,
        span: e.span,
      });
    }

    for (const u of prog.unions ?? []) {
      if (!u.span) continue;
      const comment = extractLeadingComment(sourceText, u.span.line);
      const vars = u.variants
        .map((v) => `    ${v.name}${v.payload ? `: ${formatType(v.payload)}` : ""};`)
        .join("\n");
      const code = `${u.exported ? "pub " : ""}union ${u.name} {\n${vars}\n}`;
      out.push({
        name: u.name,
        kind: LSP_SYMBOL_KIND.Interface,
        detail: `union ${u.name}`,
        doc: withComment(code, comment),
        comment,
        uri,
        span: u.span,
      });
    }

    for (const ex of prog.externs ?? []) {
      if (!ex.span) continue;
      const comment = extractLeadingComment(sourceText, ex.span.line);
      const params = ex.params.map((p) => ({
        name: p.name,
        type: formatParamType(p.type),
        label: `${p.name}: ${formatParamType(p.type)}`,
      }));
      const ps = params.map((p) => p.label).join(", ");
      const ret = formatType(ex.returnType);
      const sig = `extern${ex.odinPkg ? ` "${ex.odinPkg}"` : ""} function ${ex.name}(${ps}): ${ret}`;
      out.push({
        name: ex.name,
        kind: LSP_SYMBOL_KIND.Function,
        detail: sig,
        doc: withComment(`${sig};`, comment),
        comment,
        uri,
        span: ex.span,
        params,
        returnType: ret,
      });
    }

    for (const fn of prog.functions) {
      if (!fn.span) continue;
      const comment = extractLeadingComment(sourceText, fn.span.line);
      const params = fn.params.map((p) => ({
        name: p.name,
        type: formatParamType(p.type),
        label: `${p.name}: ${formatParamType(p.type)}`,
      }));
      const ps = params.map((p) => p.label).join(", ");
      const ret = formatType(fn.returnType);
      const sig = `${fn.exported ? "pub " : ""}function ${fn.name}(${ps}): ${ret}`;
      out.push({
        name: fn.name,
        kind: LSP_SYMBOL_KIND.Function,
        detail: sig,
        doc: withComment(sig, comment),
        comment,
        uri,
        span: fn.span,
        params,
        returnType: ret,
      });
    }

    return out;
  }

  private errorToDiagnostic(err: unknown): any {
    let line = 0;
    let col = 0;
    let code = "ERROR";
    let message = err instanceof Error ? err.message : String(err);

    if (err instanceof VerificationError) {
      code = err.invariant;
      message = err.message.replace(/^\[[^\]]+\]\s*/, "");
      if (err.span) {
        line = Math.max(0, err.span.line - 1);
        col = Math.max(0, err.span.col - 1);
      }
    } else if (err instanceof ParseError) {
      code = "PARSE";
      message = err.message.replace(/^\[[^\]]+\]\s*/, "");
      line = Math.max(0, err.span.line - 1);
      col = Math.max(0, err.span.col - 1);
    } else if (err instanceof LexError) {
      code = "LEX";
      message = err.message.replace(/^\[[^\]]+\]\s*/, "");
      line = Math.max(0, err.span.line - 1);
      col = Math.max(0, err.span.col - 1);
    } else if (err instanceof LoadError) {
      code = "LOAD";
      message = err.message.replace(/^\[[^\]]+\]\s*/, "");
    }

    return {
      range: {
        start: { line, character: col },
        end: { line, character: col + 1 },
      },
      severity: 1,
      code,
      source: "tide",
      message,
    };
  }

  private publishDiagnostics(uri: string, diagnostics: any[]): void {
    this.send({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: { uri, diagnostics },
    });
  }

  private wordAndPrefixAt(
    text: string,
    line: number,
    character: number
  ): { word: string; dotOwner?: string } {
    const lines = text.split("\n");
    const l = lines[line] ?? "";
    let start = character;
    let end = character;
    while (start > 0 && /[A-Za-z0-9_]/.test(l[start - 1] ?? "")) start--;
    while (end < l.length && /[A-Za-z0-9_]/.test(l[end] ?? "")) end++;
    const word = l.slice(start, end);

    let dotOwner: string | undefined;
    if (start > 0 && l[start - 1] === ".") {
      let oEnd = start - 1;
      let oStart = oEnd;
      while (oStart > 0 && /[A-Za-z0-9_]/.test(l[oStart - 1] ?? "")) oStart--;
      if (oStart < oEnd) dotOwner = l.slice(oStart, oEnd);
    }
    return { word, dotOwner };
  }

  private findScopeAt(doc: DocState, line0Based: number): FuncScopeInfo | undefined {
    const line1 = line0Based + 1;
    return doc.funcScopes.find((s) => line1 >= s.startLine && line1 <= s.endLine);
  }

  // ==========================================================================
  // Hover (Locals + Inferred Types + Fields + Top-level + Doc Comments + Builtins)
  // ==========================================================================

  private handleHover(uri: string, pos: { line: number; character: number }): any {
    const doc = this.docs.get(uri);
    if (!doc) return null;

    const { word, dotOwner } = this.wordAndPrefixAt(doc.text, pos.line, pos.character);
    if (!word) return null;

    const scope = this.findScopeAt(doc, pos.line);
    const prog = doc.mergedProg ?? doc.ast;

    // 1. Member / struct field hover (e.g. hovering `title` in `task.title` or `len` in `arr.len`)
    if (dotOwner && prog) {
      if (word === "len") {
        return {
          contents: {
            kind: "markdown",
            value: "```tide\n(property) .len: i32\n```\nLength of a slice, fixed-size array, or string.",
          },
        };
      }
      const ownerLocal = scope?.locals.find((l) => l.name === dotOwner);
      const ownerType = ownerLocal?.typeObj
        ? resolveAlias(ownerLocal.typeObj, prog)
        : undefined;
      if (ownerType?.kind === "named") {
        const sDecl = prog.structs.find((s) => s.name === ownerType.name);
        const field = sDecl?.fields.find((f) => f.name === word);
        if (sDecl && field) {
          return {
            contents: {
              kind: "markdown",
              value: `\`\`\`tide\n(field) ${sDecl.name}.${field.name}: ${formatType(field.type)}\n\`\`\``,
            },
          };
        }
      }
      // Enum.Variant or Union.Variant
      const eDecl = (prog.enums ?? []).find((e) => e.name === dotOwner);
      if (eDecl && eDecl.variants.some((v) => v.name === word)) {
        return {
          contents: {
            kind: "markdown",
            value: `\`\`\`tide\n(enum variant) ${eDecl.name}.${word}\n\`\`\``,
          },
        };
      }
      const uDecl = (prog.unions ?? []).find((u) => u.name === dotOwner);
      const uv = uDecl?.variants.find((v) => v.name === word);
      if (uDecl && uv) {
        const payload = uv.payload ? `(${formatType(uv.payload)})` : "";
        return {
          contents: {
            kind: "markdown",
            value: `\`\`\`tide\n(union variant) ${uDecl.name}.${uv.name}${payload}\n\`\`\``,
          },
        };
      }
    }

    // 2. Local variable / parameter / match binding / arena in current function scope
    if (scope) {
      const local = scope.locals.find((l) => l.name === word);
      if (local) {
        const mutNote =
          local.category === "arena"
            ? "Scoped bump allocator (O(1) teardown on block exit)"
            : local.mutable
            ? "Mutable binding"
            : "Immutable binding (`INV-2`)";
        return {
          contents: {
            kind: "markdown",
            value: `\`\`\`tide\n${local.detail}\n\`\`\`\n${mutNote}`,
          },
        };
      }
    }

    // 3. Top-level symbol (current file or imported file, with doc comments!)
    const sym = doc.symbols.find((s) => s.name === word);
    if (sym) {
      return {
        contents: { kind: "markdown", value: sym.doc },
      };
    }

    // 4. Built-in docs
    if (BUILTIN_DOCS[word]) {
      return {
        contents: { kind: "markdown", value: BUILTIN_DOCS[word] },
      };
    }

    return null;
  }

  // ==========================================================================
  // Go to Definition (Locals + Params + Cross-File Top-Level Symbols)
  // ==========================================================================

  private handleDefinition(uri: string, pos: { line: number; character: number }): any {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const { word } = this.wordAndPrefixAt(doc.text, pos.line, pos.character);
    if (!word) return null;

    // 1. Local variable / parameter / arena
    const scope = this.findScopeAt(doc, pos.line);
    const local = scope?.locals.find((l) => l.name === word);
    if (local) {
      const line = Math.max(0, local.span.line - 1);
      const col = Math.max(0, local.span.col - 1);
      return {
        uri,
        range: {
          start: { line, character: col },
          end: { line, character: col + local.name.length },
        },
      };
    }

    // 2. Top-level or imported symbol
    const sym = doc.symbols.find((s) => s.name === word);
    if (!sym) return null;

    const line = Math.max(0, sym.span.line - 1);
    const col = Math.max(0, sym.span.col - 1);
    return {
      uri: sym.uri,
      range: {
        start: { line, character: col },
        end: { line, character: col + sym.name.length },
      },
    };
  }

  // ==========================================================================
  // Signature Help (Live Parameter Hints on `(` and `,`)
  // ==========================================================================

  private handleSignatureHelp(uri: string, pos: { line: number; character: number }): any {
    const doc = this.docs.get(uri);
    if (!doc) return null;

    const lines = doc.text.split("\n");
    const prefix = (lines[pos.line] ?? "").slice(0, pos.character);

    // Scan backwards to find the enclosing unclosed `(` and count commas
    let depth = 0;
    let commas = 0;
    let openIdx = -1;
    for (let i = prefix.length - 1; i >= 0; i--) {
      const ch = prefix[i];
      if (ch === ")") depth++;
      else if (ch === "(") {
        if (depth === 0) {
          openIdx = i;
          break;
        }
        depth--;
      } else if (ch === "," && depth === 0) {
        commas++;
      }
    }

    if (openIdx <= 0) return null;

    let nameEnd = openIdx;
    while (nameEnd > 0 && prefix[nameEnd - 1] === " ") nameEnd--;
    let nameStart = nameEnd;
    while (nameStart > 0 && /[A-Za-z0-9_]/.test(prefix[nameStart - 1] ?? "")) nameStart--;
    const fnName = prefix.slice(nameStart, nameEnd);
    if (!fnName) return null;

    const sym = doc.symbols.find((s) => s.name === fnName && s.params);
    if (!sym || !sym.params) return null;

    return {
      signatures: [
        {
          label: sym.detail,
          documentation: sym.comment
            ? { kind: "markdown", value: sym.comment }
            : undefined,
          parameters: sym.params.map((p) => ({ label: p.label })),
        },
      ],
      activeSignature: 0,
      activeParameter: Math.min(commas, Math.max(0, sym.params.length - 1)),
    };
  }

  // ==========================================================================
  // Document Symbols
  // ==========================================================================

  private handleDocumentSymbols(uri: string): any[] {
    const doc = this.docs.get(uri);
    if (!doc) return [];
    return doc.symbols
      .filter((s) => s.uri === uri)
      .map((s) => {
        const line = Math.max(0, s.span.line - 1);
        const col = Math.max(0, s.span.col - 1);
        const range = {
          start: { line, character: col },
          end: { line, character: col + s.name.length },
        };
        return {
          name: s.name,
          detail: s.detail,
          kind: s.kind,
          range,
          selectionRange: range,
        };
      });
  }

  // ==========================================================================
  // Context-Aware Completion (Dot-Completion + Locals + Symbols + Keywords)
  // ==========================================================================

  private handleCompletion(uri: string, pos?: { line: number; character: number }): any[] {
    const doc = this.docs.get(uri);
    const prog = doc?.mergedProg ?? doc?.ast;

    // Check for dot-completion (`task.`, `self.events.`, `TokKind.`, `slice.`, `str.`, `doc.`)
    if (doc && pos && prog) {
      const lines = doc.text.split("\n");
      const before = (lines[pos.line] ?? "").slice(0, pos.character);
      const dotMatch = /([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\.[A-Za-z0-9_]*$/.exec(before);
      if (dotMatch) {
        const chain = dotMatch[1]!.split(".");
        const owner = chain[0]!;
        const scope = this.findScopeAt(doc, pos.line);
        const local = scope?.locals.find((l) => l.name === owner);

        let curType: TideType | undefined = local?.typeObj;
        for (let ci = 1; ci < chain.length && curType; ci++) {
          const resolved = resolveAlias(curType, prog);
          if (resolved.kind === "prim" && resolved.name === "Json") {
            curType = resolved;
          } else if (resolved.kind === "named") {
            const f = collectStructFields(resolved.name, prog).find((x) => x.name === chain[ci]);
            curType = f?.type;
          } else {
            curType = undefined;
          }
        }

        if (curType) {
          const resolved = resolveAlias(curType, prog);
          if (resolved.kind === "named") {
            const fields = collectStructFields(resolved.name, prog);
            const methods = collectStructMethods(resolved.name, prog);
            if (fields.length > 0 || methods.length > 0) {
              return [
                ...fields.map((f) => ({
                  label: f.name,
                  kind: LSP_COMPLETION_KIND.Field,
                  detail: formatType(f.type),
                })),
                ...methods.map((m) => {
                  const ps = m.fn.params
                    .filter((p) => p.name !== "self")
                    .map((p) => `${p.name}: ${formatParamType(p.type)}`)
                    .join(", ");
                  return {
                    label: m.name,
                    kind: LSP_COMPLETION_KIND.Function,
                    detail: `fn(${ps}): ${formatType(m.fn.returnType)}`,
                  };
                }),
              ];
            }
          }
          if (resolved.kind === "prim" && resolved.name === "string") {
            return [
              { label: "len", kind: LSP_COMPLETION_KIND.Field, detail: "i32" },
              { label: "trim", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "lower", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "upper", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "contains", kind: LSP_COMPLETION_KIND.Function, detail: "fn(sub: string): bool" },
              { label: "starts_with", kind: LSP_COMPLETION_KIND.Function, detail: "fn(prefix: string): bool" },
              { label: "ends_with", kind: LSP_COMPLETION_KIND.Function, detail: "fn(suffix: string): bool" },
              { label: "index_of", kind: LSP_COMPLETION_KIND.Function, detail: "fn(sub: string): i32" },
              { label: "slice", kind: LSP_COMPLETION_KIND.Function, detail: "fn(start: i32, end: i32): string" },
              { label: "parse_i64", kind: LSP_COMPLETION_KIND.Function, detail: "fn(fallback: i64): i64" },
            ];
          }
          if (resolved.kind === "prim" && resolved.name === "Json") {
            return [
              { label: "len", kind: LSP_COMPLETION_KIND.Field, detail: "i32" },
              { label: "str", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "i64", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): i64" },
              { label: "bool", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): bool" },
              { label: "raw", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "compact", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "has", kind: LSP_COMPLETION_KIND.Function, detail: "fn(key: string): bool" },
              { label: "is_valid", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): bool" },
              { label: "trim", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "lower", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
              { label: "upper", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): string" },
            ];
          }
          if (resolved.kind === "slice" || resolved.kind === "array") {
            return [{ label: "len", kind: LSP_COMPLETION_KIND.Field, detail: "i32" }];
          }
          if (resolved.kind === "list") {
            const el = formatType(resolved.elem);
            return [
              { label: "len", kind: LSP_COMPLETION_KIND.Field, detail: "i32" },
              { label: "push", kind: LSP_COMPLETION_KIND.Function, detail: `fn(val: ${el}): void` },
              { label: "pop", kind: LSP_COMPLETION_KIND.Function, detail: `fn(): ${el}` },
              { label: "clear", kind: LSP_COMPLETION_KIND.Function, detail: "fn(): void" },
            ];
          }
          if (resolved.kind === "map") {
            const kt = formatType(resolved.key);
            const vt = formatType(resolved.value);
            return [
              { label: "len", kind: LSP_COMPLETION_KIND.Field, detail: "i32" },
              { label: "set", kind: LSP_COMPLETION_KIND.Function, detail: `fn(key: ${kt}, val: ${vt}): void` },
              { label: "get", kind: LSP_COMPLETION_KIND.Function, detail: `fn(key: ${kt}, fallback: ${vt}): ${vt}` },
              { label: "has", kind: LSP_COMPLETION_KIND.Function, detail: `fn(key: ${kt}): bool` },
              { label: "del", kind: LSP_COMPLETION_KIND.Function, detail: `fn(key: ${kt}): void` },
            ];
          }
          if (resolved.kind === "arena") {
            return [
              { label: "alloc", kind: LSP_COMPLETION_KIND.Function, detail: "alloc(T, count): T[]" },
              { label: "list", kind: LSP_COMPLETION_KIND.Function, detail: "list(T[, cap]): List<T>" },
              { label: "map", kind: LSP_COMPLETION_KIND.Function, detail: "map(K, V[, cap]): Map<K, V>" },
            ];
          }
        }

        // Enum variants
        const eDecl = (prog.enums ?? []).find((e) => e.name === owner);
        if (eDecl) {
          return eDecl.variants.map((v) => ({
            label: v.name,
            kind: LSP_COMPLETION_KIND.EnumMember,
            detail: eDecl.name,
          }));
        }

        // Union variants
        const uDecl = (prog.unions ?? []).find((u) => u.name === owner);
        if (uDecl) {
          return uDecl.variants.map((v) => ({
            label: v.name,
            kind: LSP_COMPLETION_KIND.EnumMember,
            detail: v.payload ? `${uDecl.name}.${v.name}(${formatType(v.payload)})` : `${uDecl.name}.${v.name}`,
          }));
        }
      }
    }

    const items: any[] = [];
    const seen = new Set<string>();

    // Locals in current scope first
    if (doc && pos) {
      const scope = this.findScopeAt(doc, pos.line);
      if (scope) {
        for (const l of scope.locals) {
          if (seen.has(l.name)) continue;
          seen.add(l.name);
          items.push({
            label: l.name,
            kind: LSP_COMPLETION_KIND.Variable,
            detail: l.typeStr,
          });
        }
      }
    }

    // Top-level & imported symbols
    if (doc) {
      for (const s of doc.symbols) {
        if (seen.has(s.name)) continue;
        seen.add(s.name);
        items.push({
          label: s.name,
          kind:
            s.kind === LSP_SYMBOL_KIND.Function
              ? LSP_COMPLETION_KIND.Function
              : s.kind === LSP_SYMBOL_KIND.Struct
              ? LSP_COMPLETION_KIND.Struct
              : s.kind === LSP_SYMBOL_KIND.Enum
              ? LSP_COMPLETION_KIND.Enum
              : LSP_COMPLETION_KIND.Constant,
          detail: s.detail,
          documentation: s.comment ? { kind: "markdown", value: s.comment } : undefined,
        });
      }
    }

    for (const kw of KEYWORDS) {
      if (seen.has(kw)) continue;
      seen.add(kw);
      items.push({ label: kw, kind: LSP_COMPLETION_KIND.Keyword });
    }

    for (const t of PRIM_TYPES) {
      if (seen.has(t)) continue;
      seen.add(t);
      items.push({ label: t, kind: LSP_COMPLETION_KIND.TypeParameter });
    }

    return items;
  }

  // ==========================================================================
  // Semantic Tokens (Exact Compiler-Grade Syntax Coloring for Zed & VS Code)
  // ==========================================================================

  private handleSemanticTokens(uri: string): { data: number[] } {
    const doc = this.docs.get(uri);
    if (!doc) return { data: [] };

    const data: number[] = [];
    let prevLine = 0;
    let prevCol = 0;

    const pushToken = (line0: number, col0: number, len: number, typeIdx: number) => {
      if (len <= 0) return;
      if (line0 < prevLine || (line0 === prevLine && col0 < prevCol)) return;
      const deltaLine = line0 - prevLine;
      const deltaStart = deltaLine === 0 ? col0 - prevCol : col0;
      data.push(deltaLine, deltaStart, len, typeIdx, 0);
      prevLine = line0;
      prevCol = col0;
    };

    const src = doc.text;
    const lineStarts: number[] = [0];
    for (let i = 0; i < src.length; i++) {
      if (src[i] === "\n") lineStarts.push(i + 1);
    }
    const offsetOf = (line0: number, col0: number): number =>
      (lineStarts[line0] ?? src.length) + col0;

    const pushMultilineSpan = (startOffset: number, endOffset: number, typeIdx: number) => {
      // Binary-search starting line
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid]! <= startOffset) lo = mid;
        else hi = mid - 1;
      }
      let curLine = lo;
      let pos = startOffset;
      while (pos < endOffset && curLine < lineStarts.length) {
        const lineStart = lineStarts[curLine]!;
        const nextLineStart =
          curLine + 1 < lineStarts.length ? lineStarts[curLine + 1]! : src.length;
        // Strip trailing \n / \r
        let lineEnd = nextLineStart;
        if (lineEnd > lineStart && src[lineEnd - 1] === "\n") lineEnd--;
        if (lineEnd > lineStart && src[lineEnd - 1] === "\r") lineEnd--;
        const segEnd = Math.min(endOffset, lineEnd);
        if (segEnd > pos) {
          pushToken(curLine, pos - lineStart, segEnd - pos, typeIdx);
        }
        pos = nextLineStart;
        curLine++;
      }
    };

    try {
      const tokens = tokenize(src);
      const funcNames = new Set(
        doc.symbols.filter((s) => s.kind === LSP_SYMBOL_KIND.Function).map((s) => s.name)
      );
      const typeNames = new Set([
        ...PRIM_TYPES,
        ...doc.symbols
          .filter(
            (s) =>
              s.kind === LSP_SYMBOL_KIND.Struct ||
              s.kind === LSP_SYMBOL_KIND.Enum ||
              s.kind === LSP_SYMBOL_KIND.Interface ||
              s.kind === LSP_SYMBOL_KIND.TypeParameter
          )
          .map((s) => s.name),
      ]);

      const emitTokensSlice = (
        toks: ReturnType<typeof tokenize>,
        baseLine0: number,
        baseCol0: number,
        rawSlice: string,
        rawStartOffset: number
      ) => {
        const sliceLineStarts: number[] = [0];
        for (let k = 0; k < rawSlice.length; k++) {
          if (rawSlice[k] === "\n") sliceLineStarts.push(k + 1);
        }
        const sliceOffset = (l0: number, c0: number) =>
          (sliceLineStarts[l0] ?? rawSlice.length) + c0;

        for (let i = 0; i < toks.length; i++) {
          const tok = toks[i]!;
          if (tok.kind === "eof") break;
          const relLine0 = tok.span.line - 1;
          const relCol0 = tok.span.col - 1;
          const line0 = baseLine0 + relLine0;
          const col0 = relLine0 === 0 ? baseCol0 + relCol0 : relCol0;
          const absStart = rawStartOffset + sliceOffset(relLine0, relCol0);

          if (tok.kind === "raw_string" || tok.kind === "string") {
            const quoteCh = tok.kind === "raw_string" ? "`" : '"';
            const isRaw = tok.kind === "raw_string";
            // Walk the exact raw literal, splitting out ${...} interpolations
            let pos = absStart + 1;
            let segStart = absStart;
            let braceDepth = 0;
            while (pos < src.length) {
              const ch = src[pos]!;
              if (!isRaw && ch === "\\" && pos + 1 < src.length) {
                pos += 2;
                continue;
              }
              if (isRaw && ch === "\\" && src[pos + 1] === "$" && src[pos + 2] === "{") {
                pos += 2;
                continue;
              }
              if (ch === quoteCh && braceDepth === 0) {
                pos++;
                pushMultilineSpan(segStart, pos, TOKEN_TYPE_IDX.string);
                break;
              }
              if (ch === "$" && src[pos + 1] === "{" && braceDepth === 0) {
                // Emit string segment before `${`
                if (pos > segStart) {
                  pushMultilineSpan(segStart, pos, TOKEN_TYPE_IDX.string);
                }
                // Emit `${` as operator
                pushMultilineSpan(pos, pos + 2, TOKEN_TYPE_IDX.operator);
                const exprStart = pos + 2;
                pos += 2;
                braceDepth = 1;
                while (pos < src.length && braceDepth > 0) {
                  const ic = src[pos]!;
                  if (ic === '"') {
                    pos++;
                    while (pos < src.length && src[pos] !== '"') {
                      if (src[pos] === "\\") pos++;
                      pos++;
                    }
                    if (pos < src.length) pos++;
                    continue;
                  }
                  if (ic === "`") {
                    pos++;
                    while (pos < src.length && src[pos] !== "`") pos++;
                    if (pos < src.length) pos++;
                    continue;
                  }
                  if (ic === "{") braceDepth++;
                  else if (ic === "}") braceDepth--;
                  if (braceDepth > 0) pos++;
                }
                const exprEnd = pos;
                // Recursively highlight tokens inside `${...}`
                if (exprEnd > exprStart) {
                  const innerSrc = src.slice(exprStart, exprEnd);
                  // Compute line0/col0 of exprStart
                  let lo = 0;
                  let hi = lineStarts.length - 1;
                  while (lo < hi) {
                    const mid = (lo + hi + 1) >> 1;
                    if (lineStarts[mid]! <= exprStart) lo = mid;
                    else hi = mid - 1;
                  }
                  try {
                    const innerToks = tokenize(innerSrc);
                    emitTokensSlice(innerToks, lo, exprStart - lineStarts[lo]!, innerSrc, exprStart);
                  } catch {
                    // Fallback: leave inner unhighlighted if mid-edit invalid
                  }
                }
                // Emit closing `}` as operator
                if (pos < src.length && src[pos] === "}") {
                  pushMultilineSpan(pos, pos + 1, TOKEN_TYPE_IDX.operator);
                  pos++;
                }
                segStart = pos;
                continue;
              }
              pos++;
            }
            continue;
          }

          if (tok.kind === "char") {
            let end = absStart + 1;
            if (end < src.length && src[end] === "\\") end += 2;
            else end++;
            if (end < src.length && src[end] === "'") end++;
            pushToken(line0, col0, end - absStart, TOKEN_TYPE_IDX.string);
            continue;
          }

          const len = tok.lexeme.length;
          if (tok.kind === "at") {
            pushToken(line0, col0, len, TOKEN_TYPE_IDX.keyword);
          } else if (tok.kind === "question" || tok.kind === "question_question") {
            pushToken(line0, col0, len, TOKEN_TYPE_IDX.operator);
          } else if (tok.kind.startsWith("kw_")) {
            const isBuiltinFn =
              tok.kind === "kw_alloc" || tok.kind === "kw_json" || tok.kind === "kw_json_parse";
            pushToken(
              line0,
              col0,
              len,
              isBuiltinFn ? TOKEN_TYPE_IDX.function : TOKEN_TYPE_IDX.keyword
            );
          } else if (tok.kind === "int" || tok.kind === "float") {
            pushToken(line0, col0, len, TOKEN_TYPE_IDX.number);
          } else if (tok.kind === "ident") {
            const prev = toks[i - 1];
            const next = toks[i + 1];
            if (prev?.kind === "at") {
              pushToken(line0, col0, len, TOKEN_TYPE_IDX.keyword);
            } else if (typeNames.has(tok.lexeme)) {
              pushToken(line0, col0, len, TOKEN_TYPE_IDX.type);
            } else if (
              funcNames.has(tok.lexeme) ||
              tok.lexeme === "print" ||
              tok.lexeme === "println" ||
              tok.lexeme === "json_from" ||
              tok.lexeme === "assert" ||
              next?.kind === "lparen" ||
              next?.kind === "raw_string"
            ) {
              pushToken(line0, col0, len, TOKEN_TYPE_IDX.function);
            } else if (prev?.kind === "dot") {
              pushToken(line0, col0, len, TOKEN_TYPE_IDX.property);
            } else if (tok.lexeme === "self" || tok.lexeme === "sender") {
              pushToken(line0, col0, len, TOKEN_TYPE_IDX.parameter);
            } else {
              const scope = this.findScopeAt(doc, line0);
              const local = scope?.locals.find((l) => l.name === tok.lexeme);
              pushToken(
                line0,
                col0,
                len,
                local?.category === "param" ? TOKEN_TYPE_IDX.parameter : TOKEN_TYPE_IDX.variable
              );
            }
          }
        }
      };

      emitTokensSlice(tokens, 0, 0, src, 0);
    } catch {
      // Mid-edit lex error: return empty tokens cleanly
    }

    return { data };
  }

  private handleFormatting(uri: string): any[] {
    const doc = this.docs.get(uri);
    if (!doc) return [];
    try {
      const formatted = formatTideSource(doc.text);
      if (formatted === doc.text) return [];
      const lines = doc.text.split("\n");
      const lastLine = Math.max(0, lines.length - 1);
      const lastChar = (lines[lastLine] ?? "").length;
      return [
        {
          range: {
            start: { line: 0, character: 0 },
            end: { line: lastLine, character: lastChar },
          },
          newText: formatted,
        },
      ];
    } catch {
      return [];
    }
  }
}

// ============================================================================
// Stdio JSON-RPC 2.0 Transport Loop
// ============================================================================

export function startLspServer(): void {
  const send = (msg: LspMessage) => {
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
    process.stdout.write(header);
    process.stdout.write(body);
  };

  const server = new TideLanguageServer(send);
  let buf = Buffer.alloc(0);

  process.stdin.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const headerEnd = buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) break;

      const headerStr = buf.subarray(0, headerEnd).toString("utf8");
      const match = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        buf = buf.subarray(headerEnd + 4);
        continue;
      }

      const contentLen = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (buf.length < bodyStart + contentLen) break;

      const bodyStr = buf.subarray(bodyStart, bodyStart + contentLen).toString("utf8");
      buf = buf.subarray(bodyStart + contentLen);

      try {
        const msg = JSON.parse(bodyStr) as LspMessage;
        server.handleMessage(msg);
      } catch {
        // Ignore malformed JSON-RPC frames
      }
    }
  });
}

if (import.meta.main) {
  startLspServer();
}
