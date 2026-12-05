import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  formatParamType,
  formatType,
  type Program,
  type Span,
} from "./ast";
import { LexError } from "./lexer";
import { LoadError, loadProgramFromFile } from "./loader";
import { ParseError, parseSource } from "./parser";
import { VerificationError, verifyProgramCollect } from "./verifier";

// ============================================================================
// Tide Language Server (LSP over JSON-RPC 2.0 / stdio)
// Works with Zed, VS Code, Neovim, Helix, and any LSP-compliant editor.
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
  kind: number; // LSP SymbolKind
  detail: string;
  doc: string;
  uri: string;
  span: Span;
}

interface DocState {
  uri: string;
  filePath: string;
  text: string;
  ast?: Program;
  symbols: SymbolInfo[];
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
  Struct: 22,
  Enum: 13,
  Constant: 21,
  Keyword: 14,
  TypeParameter: 25,
};

const KEYWORDS = [
  "pub", "import", "const", "type", "struct", "enum", "union", "extern",
  "function", "fn", "let", "var", "mut", "if", "else", "while", "for",
  "match", "case", "default", "arena", "defer", "break", "continue",
  "return", "as", "true", "false", "alloc", "json", "json_parse",
  "print", "println",
];

const PRIM_TYPES = [
  "int", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64",
  "f32", "f64", "bool", "string", "void", "Arena",
];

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
            completionProvider: {
              triggerCharacters: [".", ":"],
            },
          },
          serverInfo: {
            name: "tide-lsp",
            version: "1.2.0",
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

    if (method === "textDocument/completion") {
      const result = this.handleCompletion(params.textDocument.uri);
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
    let symbols: SymbolInfo[] = [];

    try {
      const localAst = parseSource(text);
      ast = localAst;
      symbols = this.extractSymbols(localAst, uri);

      // If this file has imports and exists on disk, verify with full module graph
      let progToVerify = localAst;
      if ((localAst.imports ?? []).length > 0 && fs.existsSync(filePath)) {
        // Load dependencies while using the live in-memory buffer for the open file
        const merged = this.loadWithLiveOverlay(filePath, localAst);
        progToVerify = merged.program;
        symbols = [...symbols, ...merged.importedSymbols];
      }

      const errors = verifyProgramCollect(progToVerify);
      for (const err of errors) {
        diagnostics.push(this.errorToDiagnostic(err));
      }
    } catch (err) {
      diagnostics.push(this.errorToDiagnostic(err));
    }

    this.docs.set(uri, { uri, filePath, text, ast, symbols });
    this.publishDiagnostics(uri, diagnostics);
  }

  private loadWithLiveOverlay(
    entryPath: string,
    liveAst: Program
  ): { program: Program; importedSymbols: SymbolInfo[] } {
    const dir = path.dirname(entryPath);
    const stdDir = path.resolve(import.meta.dir, "../std");
    const importedSymbols: SymbolInfo[] = [];

    // Try full loader if file matches disk; otherwise merge direct imports cleanly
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
    const appendMod = (mod: Program) => {
      merged.consts!.push(...(mod.consts ?? []));
      merged.typeAliases!.push(...(mod.typeAliases ?? []));
      merged.structs.push(...mod.structs);
      merged.enums!.push(...(mod.enums ?? []));
      merged.unions!.push(...(mod.unions ?? []));
      merged.externs!.push(...(mod.externs ?? []));
      merged.functions.push(...mod.functions);
    };

    for (const imp of liveAst.imports ?? []) {
      const target = imp.path.startsWith("std/")
        ? path.resolve(stdDir, imp.path.endsWith(".tide") ? imp.path.slice(4) : `${imp.path.slice(4)}.tide`)
        : path.resolve(dir, imp.path.endsWith(".tide") ? imp.path : `${imp.path}.tide`);
      if (visited.has(target)) continue;
      visited.add(target);

      const depProg = loadProgramFromFile(target);
      appendMod(depProg);
      const depUri = pathToFileURL(target).href;
      importedSymbols.push(...this.extractSymbols(depProg, depUri));
    }

    appendMod(liveAst);
    return { program: merged, importedSymbols };
  }

  private extractSymbols(prog: Program, uri: string): SymbolInfo[] {
    const out: SymbolInfo[] = [];

    for (const c of prog.consts ?? []) {
      if (!c.span) continue;
      out.push({
        name: c.name,
        kind: LSP_SYMBOL_KIND.Constant,
        detail: `const ${c.name}: ${formatType(c.type)}`,
        doc: `\`\`\`tide\nconst ${c.name}: ${formatType(c.type)}\n\`\`\``,
        uri,
        span: c.span,
      });
    }

    for (const a of prog.typeAliases ?? []) {
      if (!a.span) continue;
      out.push({
        name: a.name,
        kind: LSP_SYMBOL_KIND.TypeParameter,
        detail: `type ${a.name} = ${formatType(a.target)}`,
        doc: `\`\`\`tide\ntype ${a.name} = ${formatType(a.target)};\n\`\`\``,
        uri,
        span: a.span,
      });
    }

    for (const s of prog.structs) {
      if (!s.span) continue;
      const fields = s.fields.map((f) => `    ${f.name}: ${formatType(f.type)};`).join("\n");
      out.push({
        name: s.name,
        kind: LSP_SYMBOL_KIND.Struct,
        detail: `struct ${s.name}`,
        doc: `\`\`\`tide\nstruct ${s.name} {\n${fields}\n}\n\`\`\``,
        uri,
        span: s.span,
      });
    }

    for (const e of prog.enums ?? []) {
      if (!e.span) continue;
      const vars = e.variants.map((v) => v.name).join(", ");
      out.push({
        name: e.name,
        kind: LSP_SYMBOL_KIND.Enum,
        detail: `enum ${e.name}`,
        doc: `\`\`\`tide\nenum ${e.name} { ${vars} }\n\`\`\``,
        uri,
        span: e.span,
      });
    }

    for (const u of prog.unions ?? []) {
      if (!u.span) continue;
      const vars = u.variants
        .map((v) => `    ${v.name}${v.payload ? `: ${formatType(v.payload)}` : ""};`)
        .join("\n");
      out.push({
        name: u.name,
        kind: LSP_SYMBOL_KIND.Interface,
        detail: `union ${u.name}`,
        doc: `\`\`\`tide\nunion ${u.name} {\n${vars}\n}\n\`\`\``,
        uri,
        span: u.span,
      });
    }

    for (const ex of prog.externs ?? []) {
      if (!ex.span) continue;
      const ps = ex.params.map((p) => `${p.name}: ${formatParamType(p.type)}`).join(", ");
      const sig = `extern${ex.odinPkg ? ` "${ex.odinPkg}"` : ""} function ${ex.name}(${ps}): ${formatType(ex.returnType)}`;
      out.push({
        name: ex.name,
        kind: LSP_SYMBOL_KIND.Function,
        detail: sig,
        doc: `\`\`\`tide\n${sig};\n\`\`\``,
        uri,
        span: ex.span,
      });
    }

    for (const fn of prog.functions) {
      if (!fn.span) continue;
      const ps = fn.params.map((p) => `${p.name}: ${formatParamType(p.type)}`).join(", ");
      const sig = `${fn.exported ? "pub " : ""}function ${fn.name}(${ps}): ${formatType(fn.returnType)}`;
      out.push({
        name: fn.name,
        kind: LSP_SYMBOL_KIND.Function,
        detail: sig,
        doc: `\`\`\`tide\n${sig}\n\`\`\``,
        uri,
        span: fn.span,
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
      severity: 1, // Error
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

  private wordAt(text: string, line: number, character: number): string {
    const lines = text.split("\n");
    const l = lines[line] ?? "";
    let start = character;
    let end = character;
    while (start > 0 && /[A-Za-z0-9_]/.test(l[start - 1] ?? "")) start--;
    while (end < l.length && /[A-Za-z0-9_]/.test(l[end] ?? "")) end++;
    return l.slice(start, end);
  }

  private handleHover(uri: string, pos: { line: number; character: number }): any {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const word = this.wordAt(doc.text, pos.line, pos.character);
    if (!word) return null;

    const sym = doc.symbols.find((s) => s.name === word);
    if (sym) {
      return {
        contents: { kind: "markdown", value: sym.doc },
      };
    }
    return null;
  }

  private handleDefinition(uri: string, pos: { line: number; character: number }): any {
    const doc = this.docs.get(uri);
    if (!doc) return null;
    const word = this.wordAt(doc.text, pos.line, pos.character);
    if (!word) return null;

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

  private handleCompletion(uri: string): any[] {
    const items: any[] = [];
    const seen = new Set<string>();

    const doc = this.docs.get(uri);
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
