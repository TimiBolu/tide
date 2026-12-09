import { monomorphizeProgram } from "./monomorph";
import {
  formatParamType,
  formatType,
  isFloatType,
  isIntType,
  isNumericType,
  lvalueRootName,
  typesEqual,
  type ArraySize,
  type EnumDecl,
  type Expr,
  type FuncDecl,
  type IsolateDecl,
  type LValue,
  type ParamDecl,
  type ParamType,
  type Program,
  type ReturnType,
  type Span,
  type Stmt,
  type StructDecl,
  type TideType,
  type TypeAliasDecl,
  type UnionDecl,
  type ValueType,
} from "./ast";

export type InvariantCode =
  | "INV-1"
  | "INV-2"
  | "INV-3"
  | "INV-4"
  | "INV-5"
  | "SCOPE"
  | "TYPE";

export class VerificationError extends Error {
  constructor(
    public readonly invariant: InvariantCode,
    message: string,
    public readonly span?: Span
  ) {
    const loc = span ? ` ${span.line}:${span.col}` : "";
    super(`[${invariant}${loc}] ${message}`);
  }
}

export class MultiVerificationError extends Error {
  constructor(public readonly errors: VerificationError[]) {
    super(errors.map((e) => e.message).join("\n"));
  }
}

interface ConstEntry {
  type: ValueType;
  intValue?: number;
}

interface FuncSig {
  params: ParamDecl[];
  returnType: ReturnType;
  span?: Span;
}

interface ProgramCtx {
  consts: Map<string, ConstEntry>;
  typeAliases: Map<string, TypeAliasDecl>;
  structs: Map<string, StructDecl>;
  enums: Map<string, EnumDecl>;
  unions: Map<string, UnionDecl>;
  isolates: Map<string, IsolateDecl>;
  funcs: Map<string, FuncSig>;
  resolveSize: (s: ArraySize) => number | undefined;
  resolveType: (t: TideType) => TideType;
  resolveValueType: (t: ValueType) => ValueType;
  resolveReturnType: (t: ReturnType) => ReturnType;
  currentReturnType: ReturnType;
}

interface VarEntry {
  paramType: ParamType;
  mutable: boolean;
  declDepth: number;
  provenanceDepth: number;
  // For a slice variable: the variables whose storage it may view.
  origins?: Set<string>;
}

interface ExprInfo {
  type: ReturnType;
  provenanceDepth: number;
  isRef: boolean;
  // A view into a List's storage, which moves when the list grows.
  listView?: boolean;
}

class ScopeEnv {
  private scopes: Map<string, VarEntry>[] = [new Map()];
  private arenas = new Map<string, number>();
  public scopeDepth = 0;
  public loopDepth = 0;
  public inDefer = false;
  public parallelFor?: { seqName: string; indexVar?: string; minMutDepth: number; loopDepth: number };
  // Lists and maps being walked by a `for ... of`, by variable name.
  public walking = new Map<string, number>();

  pushScope(): void {
    this.scopeDepth++;
    this.scopes.push(new Map());
  }

  popScope(): void {
    this.scopes.pop();
    this.scopeDepth--;
  }

  declare(name: string, entry: VarEntry, span?: Span): void {
    const top = this.scopes[this.scopes.length - 1]!;
    if (top.has(name)) {
      throw new VerificationError("SCOPE", `Duplicate variable '${name}' in scope`, span);
    }
    top.set(name, entry);
  }

  lookup(name: string): VarEntry | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i]!.get(name);
      if (found) return found;
    }
    return undefined;
  }

  enterArena(name: string, span?: Span): number {
    if (this.arenas.has(name)) {
      throw new VerificationError("SCOPE", `Duplicate active arena '${name}'`, span);
    }
    this.pushScope();
    this.arenas.set(name, this.scopeDepth);
    return this.scopeDepth;
  }

  exitArena(name: string): void {
    this.arenas.delete(name);
    this.popScope();
  }

  lookupArena(name: string): number | undefined {
    return this.arenas.get(name);
  }

  registerArenaParam(name: string): void {
    this.arenas.set(name, 1);
  }
}

const BUILTIN_PRINT_FUNCS = new Set(["print", "println"]);
const RESERVED_BUILTINS = new Set([
  "print",
  "println",
  "assert",
  "spawn",
  "send",
  "after",
  "self_handle",
  "stop_isolates",
  "run_isolates",
  "clamp",
  "json_from",
]);

// ============================================================================
// Public Entry Point (Trusted Computing Base)
// ============================================================================

export function verifyProgramCollect(prog: Program): VerificationError[] {
  try {
    verifyProgram(prog);
    return [];
  } catch (err) {
    if (err instanceof MultiVerificationError) return err.errors;
    if (err instanceof VerificationError) return [err];
    throw err;
  }
}

export function verifyProgram(rawProg: Program): void {
  const prog = monomorphizeProgram(rawProg);
  const consts = new Map<string, ConstEntry>();
  const typeAliases = new Map<string, TypeAliasDecl>();
  const structs = new Map<string, StructDecl>();
  const enums = new Map<string, EnumDecl>();
  const unions = new Map<string, UnionDecl>();
  const isolates = new Map<string, IsolateDecl>();
  const funcs = new Map<string, FuncSig>();
  const typeNames = new Set<string>();

  const registerTypeName = (name: string, span?: Span) => {
    if (typeNames.has(name)) {
      throw new VerificationError("TYPE", `Duplicate type name '${name}'`, span);
    }
    typeNames.add(name);
  };

  for (const a of prog.typeAliases ?? []) {
    registerTypeName(a.name, a.span);
    if (a.target.kind === "slice" || a.target.kind === "list" || a.target.kind === "map" || a.target.kind === "arena") {
      throw new VerificationError(
        "INV-1",
        `Type alias '${a.name}' cannot alias '${formatType(a.target)}'`,
        a.span
      );
    }
    typeAliases.set(a.name, a);
  }
  for (const s of prog.structs) {
    registerTypeName(s.name, s.span);
    structs.set(s.name, s);
  }
  for (const e of prog.enums ?? []) {
    registerTypeName(e.name, e.span);
    enums.set(e.name, e);
  }
  for (const u of prog.unions ?? []) {
    registerTypeName(u.name, u.span);
    unions.set(u.name, u);
  }

  const resolveSize = (s: ArraySize): number | undefined => {
    if (typeof s === "number") return s;
    return consts.get(s)?.intValue;
  };

  // Detect cyclic type aliases
  const resolveValueType = (t: ValueType, seen = new Set<string>()): ValueType => {
    if (t.kind === "named") {
      const alias = typeAliases.get(t.name);
      if (alias) {
        if (seen.has(t.name)) {
          throw new VerificationError("TYPE", `Cyclic type alias '${t.name}'`, alias.span);
        }
        seen.add(t.name);
        return resolveValueType(alias.target as ValueType, seen);
      }
      return t;
    }
    if (t.kind === "array") {
      return { kind: "array", size: t.size, elem: resolveValueType(t.elem, seen) };
    }
    if (t.kind === "fn") {
      return {
        kind: "fn",
        params: t.params.map((p) => resolveValueType(p, seen)),
        returnType: t.returnType.kind === "void" ? t.returnType : resolveType(t.returnType),
      };
    }
    return t;
  };

  const resolveType = (t: TideType): TideType => {
    if (t.kind === "slice") {
      return { kind: "slice", elem: resolveValueType(t.elem) };
    }
    if (t.kind === "list") {
      return { kind: "list", elem: resolveValueType(t.elem) };
    }
    if (t.kind === "map") {
      return { kind: "map", key: resolveValueType(t.key), value: resolveValueType(t.value) };
    }
    if (t.kind === "arena") {
      return t;
    }
    return resolveValueType(t);
  };

  const resolveReturnType = (t: ReturnType): ReturnType => {
    if (t.kind === "void") return t;
    return resolveType(t);
  };

  for (const iso of prog.isolates ?? []) {
    registerTypeName(iso.name, iso.span);
    isolates.set(iso.name, iso);
    // Register isolate state layout in structs so `self.field` resolves uniformly
    structs.set(iso.name, { name: iso.name, fields: iso.fields, span: iso.span });
  }

  const ctx: ProgramCtx = {
    consts,
    typeAliases,
    structs,
    enums,
    unions,
    isolates,
    funcs,
    resolveSize,
    resolveType,
    resolveValueType,
    resolveReturnType,
    currentReturnType: { kind: "void" },
  };

  // Validate type alias targets (cycle check + known targets)
  for (const a of prog.typeAliases ?? []) {
    resolveValueType(a.target as ValueType);
  }

  // 1. Validate top-level const declarations first (so array sizes can reference them)
  for (const c of prog.consts ?? []) {
    if (consts.has(c.name) || typeNames.has(c.name)) {
      throw new VerificationError("SCOPE", `Duplicate constant name '${c.name}'`, c.span);
    }
    if (c.type.kind === "slice" || c.type.kind === "list" || c.type.kind === "map" || c.type.kind === "arena") {
      throw new VerificationError(
        "INV-1",
        `Constant '${c.name}' cannot have type '${formatType(c.type)}'`,
        c.span
      );
    }
    validateValueType(c.type, ctx, c.span);
    const resolvedConstType = ctx.resolveValueType(c.type);
    const emptyEnv = new ScopeEnv();
    const valInfo = inferExpr(c.value, emptyEnv, ctx, resolvedConstType);
    if (!typesEqual(ctx.resolveReturnType(valInfo.type), resolvedConstType, ctx.resolveSize)) {
      throw new VerificationError(
        "TYPE",
        `Constant '${c.name}' declared as '${formatType(c.type)}' but initialized with '${formatType(valInfo.type)}'`,
        c.span
      );
    }
    const intValue = isIntType(resolvedConstType) ? evalConstInt(c.value, consts) : undefined;
    consts.set(c.name, { type: resolvedConstType, intValue });
  }

  // Validate type alias targets after consts are known (in case alias targets [CONST]T)
  for (const a of prog.typeAliases ?? []) {
    validateValueType(a.target as ValueType, ctx, a.span);
  }

  // 2. Validate structs & isolate fields (INV-1: pointer-free state)
  for (const s of [...prog.structs, ...(prog.isolates ?? []).map((iso) => ({ name: iso.name, fields: iso.fields, span: iso.span }))]) {
    const seenFields = new Set<string>();
    for (const f of s.fields) {
      if (seenFields.has(f.name)) {
        throw new VerificationError(
          "TYPE",
          `Duplicate field '${f.name}' in struct '${s.name}'`,
          f.span
        );
      }
      seenFields.add(f.name);
      if (f.type.kind === "slice" || f.type.kind === "list" || f.type.kind === "map" || f.type.kind === "arena") {
        throw new VerificationError(
          "INV-1",
          `Struct '${s.name}' field '${f.name}' cannot have type '${formatType(f.type)}'`,
          f.span
        );
      }
      validateValueType(f.type, ctx, f.span);
    }
    if ("embeds" in s && s.embeds) {
      for (const emb of s.embeds) {
        if (emb.name === s.name) {
          throw new VerificationError("TYPE", `Struct '${s.name}' cannot embed itself`, emb.span);
        }
        if (!ctx.structs.has(emb.name)) {
          throw new VerificationError("TYPE", `Unknown embedded struct '${emb.name}' in '${s.name}'`, emb.span);
        }
      }
    }
  }

  // 3. Validate enums
  for (const e of prog.enums ?? []) {
    if (e.variants.length === 0) {
      throw new VerificationError("TYPE", `Enum '${e.name}' must have at least one variant`, e.span);
    }
    const seen = new Set<string>();
    for (const v of e.variants) {
      if (seen.has(v.name)) {
        throw new VerificationError(
          "TYPE",
          `Duplicate variant '${v.name}' in enum '${e.name}'`,
          v.span
        );
      }
      seen.add(v.name);
    }
  }

  // 4. Validate unions
  for (const u of prog.unions ?? []) {
    if (u.variants.length === 0) {
      throw new VerificationError("TYPE", `Union '${u.name}' must have at least one variant`, u.span);
    }
    const seen = new Set<string>();
    for (const v of u.variants) {
      if (seen.has(v.name)) {
        throw new VerificationError(
          "TYPE",
          `Duplicate variant '${v.name}' in union '${u.name}'`,
          v.span
        );
      }
      seen.add(v.name);
      if (v.payload) {
        if (v.payload.kind === "slice" || v.payload.kind === "list" || v.payload.kind === "map" || v.payload.kind === "arena") {
          throw new VerificationError(
            "INV-1",
            `Union '${u.name}' variant '${v.name}' cannot hold type '${formatType(v.payload)}'`,
            v.span
          );
        }
        validateValueType(v.payload, ctx, v.span);
      }
    }
  }

  // 5. Check for cyclic value types (infinite size)
  checkTypeCycles(ctx);

  // 6. Register and validate extern + regular function signatures
  const registerFunc = (name: string, sig: FuncSig) => {
    if (RESERVED_BUILTINS.has(name)) {
      throw new VerificationError("TYPE", `Cannot redefine built-in '${name}'`, sig.span);
    }
    if (funcs.has(name)) {
      throw new VerificationError("TYPE", `Duplicate function '${name}'`, sig.span);
    }
    if (sig.returnType.kind === "slice" || sig.returnType.kind === "list" || sig.returnType.kind === "map" || sig.returnType.kind === "arena") {
      throw new VerificationError(
        "INV-1",
        `Function '${name}' cannot return type '${formatType(sig.returnType)}'`,
        sig.span
      );
    }
    if (sig.returnType.kind !== "void") {
      validateValueType(sig.returnType, ctx, sig.span);
    }
    const seenParams = new Set<string>();
    for (const p of sig.params) {
      if (seenParams.has(p.name)) {
        throw new VerificationError(
          "TYPE",
          `Duplicate parameter '${p.name}' in function '${name}'`,
          p.span
        );
      }
      seenParams.add(p.name);
      if (p.type.type.kind === "arena" && (p.type.kind !== "ref" || !p.type.mut)) {
        throw new VerificationError(
          "INV-1",
          `Arena parameter '${p.name}' must be passed as '&mut Arena'`,
          p.span
        );
      }
      validateTideType(p.type.type, ctx, p.span);
    }
    funcs.set(name, sig);
  };

  for (const ex of prog.externs ?? []) {
    registerFunc(ex.name, { params: ex.params, returnType: ex.returnType, span: ex.span });
  }
  for (const fn of prog.functions) {
    registerFunc(fn.name, { params: fn.params, returnType: fn.returnType, span: fn.span });
  }

  // 7. Verify function bodies & test blocks (collecting all diagnostics)
  const errors: VerificationError[] = [];

  // A field default is part of the struct, not of the literal that uses it:
  // it is checked here, where no local variable is in scope.
  for (const s of prog.structs) {
    for (const f of s.fields) {
      if (!f.defaultValue) continue;
      try {
        const fieldType = ctx.resolveType(f.type);
        const info = inferExpr(f.defaultValue, new ScopeEnv(), ctx, fieldType);
        if (info.isRef || !typesEqual(ctx.resolveReturnType(info.type), fieldType, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Default of field '${f.name}' in struct '${s.name}' has type '${formatType(info.type)}', expected '${formatType(f.type)}'`,
            f.span
          );
        }
      } catch (err) {
        if (!(err instanceof VerificationError)) throw err;
        errors.push(err);
      }
    }
  }
  for (const fn of prog.functions) {
    verifyFunction(fn, ctx, errors);
  }
  for (const t of prog.tests ?? []) {
    verifyFunction(
      { name: `test "${t.name}"`, params: [], returnType: { kind: "void" }, body: t.body, span: t.span },
      ctx,
      errors
    );
  }
  for (const iso of prog.isolates ?? []) {
    if (iso.msgType) {
      const mt = iso.msgType as TideType;
      if (mt.kind === "slice" || mt.kind === "list" || mt.kind === "map" || mt.kind === "arena") {
        errors.push(
          new VerificationError(
            "INV-1",
            `Isolate '${iso.name}' cannot receive '${formatType(mt)}' (a message must be a pure value)`,
            iso.span
          )
        );
        continue;
      }
      validateValueType(iso.msgType, ctx, iso.span);
      // A handler's strings live in scratch memory that is reset when the
      // handler returns, so none may cross to another isolate or stay in
      // the isolate's fields.
      if (holdsStrings(iso.msgType, ctx)) {
        errors.push(
          new VerificationError(
            "INV-1",
            `Isolate '${iso.name}' message type '${formatType(iso.msgType)}' holds a string, which cannot cross an isolate boundary`,
            iso.span
          )
        );
        continue;
      }
    }
    const stringField = iso.fields.find((f) => holdsStrings(f.type, ctx));
    if (stringField) {
      errors.push(
        new VerificationError(
          "INV-1",
          `Isolate '${iso.name}' field '${stringField.name}' holds a string, which does not outlive the handler that built it`,
          stringField.span ?? iso.span
        )
      );
      continue;
    }
    if (iso.initBody) {
      verifyFunction(
        {
          name: `isolate ${iso.name}.init`,
          params: [
            {
              name: "self",
              type: { kind: "ref", mut: true, type: { kind: "named", name: iso.name } },
              span: iso.span,
            },
          ],
          returnType: { kind: "void" },
          body: iso.initBody,
          span: iso.span,
        },
        ctx,
        errors
      );
    }
    if (iso.onBody && iso.msgParam && iso.msgType) {
      verifyFunction(
        {
          name: `isolate ${iso.name}.on`,
          params: [
            {
              name: "self",
              type: { kind: "ref", mut: true, type: { kind: "named", name: iso.name } },
              span: iso.span,
            },
            {
              name: "sender",
              type: { kind: "value", type: { kind: "prim", name: "i64" } },
              span: iso.span,
            },
            {
              name: iso.msgParam,
              type: { kind: "value", type: iso.msgType },
              span: iso.span,
            },
          ],
          returnType: { kind: "void" },
          body: iso.onBody,
          span: iso.span,
        },
        ctx,
        errors
      );
    }
    if (iso.timerBody && iso.timerParam) {
      verifyFunction(
        {
          name: `isolate ${iso.name}.on_timer`,
          params: [
            {
              name: "self",
              type: { kind: "ref", mut: true, type: { kind: "named", name: iso.name } },
              span: iso.span,
            },
            {
              name: iso.timerParam,
              type: { kind: "value", type: { kind: "prim", name: "i32" } },
              span: iso.span,
            },
          ],
          returnType: { kind: "void" },
          body: iso.timerBody,
          span: iso.span,
        },
        ctx,
        errors
      );
    }
  }
  if (errors.length === 1) {
    throw errors[0]!;
  }
  if (errors.length > 1) {
    throw new MultiVerificationError(errors);
  }
}

function evalConstInt(expr: Expr, consts: Map<string, ConstEntry>): number | undefined {
  switch (expr.kind) {
    case "int":
      return expr.value;
    case "var":
      return consts.get(expr.name)?.intValue;
    case "unary": {
      const v = evalConstInt(expr.operand, consts);
      if (v === undefined) return undefined;
      if (expr.op === "-") return -v;
      if (expr.op === "~") return ~v;
      return undefined;
    }
    case "binary": {
      const l = evalConstInt(expr.left, consts);
      const r = evalConstInt(expr.right, consts);
      if (l === undefined || r === undefined) return undefined;
      switch (expr.op) {
        case "+": return l + r;
        case "-": return l - r;
        case "*": return l * r;
        case "/": return r !== 0 ? Math.trunc(l / r) : undefined;
        case "%": return r !== 0 ? l % r : undefined;
        case "<<": return l << r;
        case ">>": return l >> r;
        case "&": return l & r;
        case "|": return l | r;
        case "^": return l ^ r;
        default: return undefined;
      }
    }
    default:
      return undefined;
  }
}

function checkTypeCycles(ctx: ProgramCtx): void {
  const state = new Map<string, "visiting" | "done">();

  const visitType = (t: TideType, span?: Span): void => {
    if (t.kind === "named") {
      dfs(t.name, span);
    } else if (t.kind === "array") {
      visitType(t.elem, span);
    }
  };

  const dfs = (name: string, span?: Span): void => {
    const st = state.get(name);
    if (st === "visiting") {
      throw new VerificationError("TYPE", `Recursive value type '${name}' has infinite size`, span);
    }
    if (st === "done") return;
    state.set(name, "visiting");

    const s = ctx.structs.get(name);
    if (s) {
      for (const f of s.fields) visitType(f.type, f.span);
      // `use Base;` puts Base's fields inside this struct.
      for (const emb of s.embeds ?? []) dfs(emb.name, emb.span);
    }
    const u = ctx.unions.get(name);
    if (u) {
      for (const v of u.variants) {
        if (v.payload) visitType(v.payload, v.span);
      }
    }
    state.set(name, "done");
  };

  for (const [name, s] of ctx.structs) dfs(name, s.span);
  for (const [name, u] of ctx.unions) dfs(name, u.span);
}

function validateValueType(t: ValueType, ctx: ProgramCtx, span?: Span): void {
  if (t.kind === "named") {
    if (
      !ctx.structs.has(t.name) &&
      !ctx.enums.has(t.name) &&
      !ctx.unions.has(t.name) &&
      !ctx.typeAliases.has(t.name)
    ) {
      throw new VerificationError("TYPE", `Unknown type '${t.name}'`, span);
    }
  } else if (t.kind === "handle") {
    if (!ctx.isolates.has(t.isolate)) {
      throw new VerificationError("TYPE", `Unknown isolate '${t.isolate}' in Handle<${t.isolate}>`, span);
    }
  } else if (t.kind === "array") {
    const resolved = ctx.resolveSize(t.size);
    if (resolved === undefined || !Number.isInteger(resolved) || resolved <= 0) {
      throw new VerificationError(
        "TYPE",
        `Array size '${t.size}' must be a positive integer constant`,
        span
      );
    }
    validateValueType(t.elem, ctx, span);
  } else if (t.kind === "fn") {
    for (const p of t.params) validateValueType(p, ctx, span);
    if (t.returnType.kind === "slice" || t.returnType.kind === "list" || t.returnType.kind === "map" || t.returnType.kind === "arena") {
      throw new VerificationError(
        "INV-1",
        `Function pointer cannot return '${formatType(t.returnType)}'`,
        span
      );
    }
    if (t.returnType.kind !== "void") {
      validateValueType(t.returnType, ctx, span);
    }
  }
}

function validateTideType(t: TideType, ctx: ProgramCtx, span?: Span): void {
  if (t.kind === "slice" || t.kind === "list") {
    validateValueType(t.elem, ctx, span);
  } else if (t.kind === "map") {
    validateValueType(t.key, ctx, span);
    validateValueType(t.value, ctx, span);
  } else if (t.kind === "arena") {
    return;
  } else {
    validateValueType(t, ctx, span);
  }
}

// ============================================================================
// Function & Statement Verification
// ============================================================================

// Calls `visit` on every expression held directly in `node`, which may be
// an expression, a list, or a plain record such as a struct literal's field.
function walkCode(node: unknown, visit: (e: Expr) => void): void {
  if (Array.isArray(node)) {
    for (const n of node) walkCode(n, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  if (typeof (node as { kind?: unknown }).kind === "string") {
    visit(node as Expr);
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key !== "span") walkCode(value, visit);
  }
}

// The variable an expression reads through: `xs`, `xs[i]`, `xs[a..b]`,
// `s.items`. Undefined when it is not a path from one variable.
function exprRootName(e: Expr): string | undefined {
  switch (e.kind) {
    case "var":
      return e.name;
    case "field":
    case "index":
    case "slice_view":
      return exprRootName(e.target);
    default:
      return undefined;
  }
}

// The borrows one call makes, by root variable.
type Borrows = Map<string, "shared" | "mut">;

// A variable and the variables whose storage it may view: for
// `var s = arr[0..4]`, both `s` and `arr`.
function storageRoots(name: string, env: ScopeEnv): string[] {
  const origins = env.lookup(name)?.origins;
  return origins ? [name, ...origins] : [name];
}

function noteBorrow(borrows: Borrows, root: string, mut: boolean, env: ScopeEnv, span?: Span): void {
  for (const name of storageRoots(root, env)) {
    const existing = borrows.get(name);
    if (existing === "mut" || (existing === "shared" && mut)) {
      throw new VerificationError(
        "INV-3",
        `Aliasing violation: '${name}' cannot be borrowed with '&mut' alongside another borrow in the same call`,
        span
      );
    }
  }
  for (const name of storageRoots(root, env)) {
    borrows.set(name, mut ? "mut" : "shared");
  }
}

// Records that `entry` now views what `value` views.
function noteOrigins(entry: VarEntry, value: Expr, info: ExprInfo, env: ScopeEnv): void {
  if (info.type.kind !== "slice") return;
  const root = exprRootName(value);
  if (root === undefined || !env.lookup(root)) return;
  entry.origins ??= new Set();
  for (const name of storageRoots(root, env)) entry.origins.add(name);
}

function isView(t: ReturnType): boolean {
  return t.kind === "slice" || t.kind === "list" || t.kind === "map";
}

// A slice, list or map passed by value still points at its variable's
// storage, so it counts as a shared borrow of that variable.
function noteSharedValue(borrows: Borrows, arg: Expr, type: ReturnType, env: ScopeEnv): void {
  if (!isView(type)) return;
  const root = exprRootName(arg);
  if (root !== undefined && env.lookup(root)) noteBorrow(borrows, root, false, env, arg.span);
}

// Whether `target` goes through `seq[i]` of the enclosing `parallel for`,
// the one place its body may write outside itself.
function isDisjointWrite(target: Expr | LValue, pf: NonNullable<ScopeEnv["parallelFor"]>): boolean {
  let cur: Expr | LValue = target;
  while (cur.kind === "field" || cur.kind === "index" || cur.kind === "slice_view") {
    if (
      cur.kind === "index" &&
      cur.target.kind === "var" &&
      cur.target.name === pf.seqName &&
      pf.indexVar !== undefined &&
      cur.index.kind === "var" &&
      cur.index.name === pf.indexVar
    ) {
      return true;
    }
    cur = cur.target;
  }
  return false;
}

// Checks that the variable `target` is rooted at may be changed here.
// `what` completes "Cannot <what> ...".
function requireWritable(target: Expr | LValue, env: ScopeEnv, ctx: ProgramCtx, what: string, span?: Span): void {
  const root = exprRootName(target as Expr);
  if (root === undefined) return;
  const entry = env.lookup(root);
  if (!entry) {
    if (ctx.consts.has(root)) {
      throw new VerificationError("INV-2", `Cannot ${what} constant '${root}'`, span);
    }
    return;
  }
  if (!entry.mutable) {
    throw new VerificationError("INV-2", `Cannot ${what} immutable binding '${root}'`, span);
  }
  if (env.walking.has(root)) {
    throw new VerificationError(
      "INV-4",
      `Cannot ${what} '${root}' while a 'for ... of' loop is walking it`,
      span
    );
  }
  const pf = env.parallelFor;
  if (pf && entry.declDepth < pf.minMutDepth && !isDisjointWrite(target, pf)) {
    throw new VerificationError(
      "INV-3",
      `Data race in 'parallel for': cannot ${what} outer variable '${root}' (only disjoint '${pf.seqName}[${pf.indexVar ?? "i"}]' writes are allowed)`,
      span
    );
  }
}

// What a variable may be given, beyond having the right type.
function checkStored(
  name: string,
  mutable: boolean,
  value: Expr,
  info: ExprInfo,
  env: ScopeEnv,
  span?: Span
): void {
  if (!isView(info.type)) return;
  if (info.listView) {
    throw new VerificationError(
      "INV-4",
      `Cannot store a view of a List in '${name}': the list's storage moves when it grows. Use the view where it is written.`,
      span
    );
  }
  const root = exprRootName(value);
  if (root === undefined) return;
  const source = env.lookup(root);
  if (!source) return;
  if (value.kind === "var" && (info.type.kind === "list" || info.type.kind === "map")) {
    throw new VerificationError(
      "INV-4",
      `Cannot copy ${info.type.kind === "list" ? "List" : "Map"} '${root}' into '${name}': both would grow the same storage. Pass it with '&' or '&mut' instead.`,
      span
    );
  }
  if (mutable && !source.mutable) {
    throw new VerificationError(
      "INV-2",
      `Cannot bind storage of immutable binding '${root}' to mutable '${name}'`,
      span
    );
  }
}

// Whether a type holds a `string` or `Json` anywhere inside it.
function holdsStrings(t: TideType | ReturnType, ctx: ProgramCtx, seen = new Set<string>()): boolean {
  switch (t.kind) {
    case "prim":
      return t.name === "string" || t.name === "Json";
    case "array":
    case "slice":
    case "list":
      return holdsStrings(t.elem, ctx, seen);
    case "map":
      return holdsStrings(t.key, ctx, seen) || holdsStrings(t.value, ctx, seen);
    case "named": {
      if (seen.has(t.name)) return false;
      seen.add(t.name);
      const alias = ctx.typeAliases.get(t.name);
      if (alias) return holdsStrings(alias.target as ValueType, ctx, seen);
      const s = ctx.structs.get(t.name);
      if (s) {
        return (
          s.fields.some((f) => holdsStrings(f.type, ctx, seen)) ||
          (s.embeds ?? []).some((e) => holdsStrings({ kind: "named", name: e.name }, ctx, seen))
        );
      }
      const u = ctx.unions.get(t.name);
      if (u) return u.variants.some((v) => v.payload !== undefined && holdsStrings(v.payload, ctx, seen));
      return false;
    }
    default:
      return false;
  }
}

function verifyFunction(
  fn: FuncDecl,
  ctx: ProgramCtx,
  errors: VerificationError[]
): void {
  const env = new ScopeEnv();

  // Parameters live at scopeDepth 0
  for (const p of fn.params) {
    const isMut = p.type.kind === "ref" ? p.type.mut : false;
    const resolvedParam: ParamType =
      p.type.kind === "ref"
        ? { kind: "ref", mut: p.type.mut, type: ctx.resolveType(p.type.type) }
        : { kind: "value", type: ctx.resolveType(p.type.type) };
    env.declare(
      p.name,
      {
        paramType: resolvedParam,
        mutable: isMut,
        declDepth: 0,
        // A slice, list or map parameter points at storage the caller owns,
        // which may be gone before another parameter is: depth 1, like an
        // arena parameter, so it cannot be assigned into a `&mut T[]` one.
        provenanceDepth: isView(resolvedParam.type) ? 1 : 0,
      },
      p.span
    );
    if (resolvedParam.type.kind === "arena") {
      // Arena param has provenance depth 1 (> param declDepth 0) so slices cannot escape into &mut T[] params
      env.registerArenaParam(p.name);
    }
  }

  // Function body lives at scopeDepth 1
  const prevRet = ctx.currentReturnType;
  ctx.currentReturnType = fn.returnType;
  env.pushScope();
  let alwaysReturns = false;
  try {
    alwaysReturns = verifyBlock(fn.body, fn, env, ctx, errors);
  } finally {
    env.popScope();
    ctx.currentReturnType = prevRet;
  }

  if (fn.returnType.kind !== "void" && !alwaysReturns) {
    errors.push(
      new VerificationError(
        "INV-5",
        `Function '${fn.name}' must return a value of type '${formatType(fn.returnType)}' on all paths`,
        fn.span
      )
    );
  }
}

function verifyBlock(
  stmts: Stmt[],
  fn: FuncDecl,
  env: ScopeEnv,
  ctx: ProgramCtx,
  errors?: VerificationError[]
): boolean {
  let returned = false;
  for (const stmt of stmts) {
    if (errors) {
      try {
        if (verifyStmt(stmt, fn, env, ctx)) {
          returned = true;
        }
      } catch (err) {
        if (err instanceof VerificationError) {
          errors.push(err);
          // Prevent cascading "Undefined variable" errors when a var initializer fails
          if (stmt.kind === "var" && !env.lookup(stmt.name) && stmt.type) {
            env.declare(stmt.name, {
              paramType: { kind: "value", type: ctx.resolveType(stmt.type) },
              mutable: stmt.mutable,
              declDepth: env.scopeDepth,
              provenanceDepth: 0,
            });
          }
        } else {
          throw err;
        }
      }
    } else {
      if (verifyStmt(stmt, fn, env, ctx)) {
        returned = true;
      }
    }
  }
  return returned;
}

function verifyStmt(
  stmt: Stmt,
  fn: FuncDecl,
  env: ScopeEnv,
  ctx: ProgramCtx
): boolean {
  switch (stmt.kind) {
    case "var": {
      let resolvedVarType: TideType;
      let initInfo: ExprInfo;
      if (stmt.type) {
        if (stmt.type.kind === "arena") {
          throw new VerificationError(
            "INV-1",
            `Cannot store 'Arena' in a variable; use 'arena name { ... }' or '&mut Arena' parameter`,
            stmt.span
          );
        }
        validateTideType(stmt.type, ctx, stmt.span);
        resolvedVarType = ctx.resolveType(stmt.type);
        initInfo = inferExpr(stmt.init, env, ctx, resolvedVarType);
        if (initInfo.isRef) {
          throw new VerificationError(
            "INV-1",
            `Cannot copy borrowed reference into variable '${stmt.name}'`,
            stmt.span
          );
        }
        if (!typesEqual(ctx.resolveReturnType(initInfo.type), resolvedVarType, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Variable '${stmt.name}' declared as '${formatType(stmt.type)}' but initialized with '${formatType(initInfo.type)}'`,
            // Point at the value: that is what has the wrong type.
            (stmt.init as { span?: typeof stmt.span }).span ?? stmt.span
          );
        }
      } else {
        // Type inference from initializer
        initInfo = inferExpr(stmt.init, env, ctx);
        if (initInfo.isRef) {
          throw new VerificationError(
            "INV-1",
            `Cannot copy borrowed reference into variable '${stmt.name}'`,
            stmt.span
          );
        }
        if (initInfo.type.kind === "void" || initInfo.type.kind === "arena") {
          throw new VerificationError(
            "TYPE",
            `Cannot infer variable '${stmt.name}' type from '${formatType(initInfo.type)}'`,
            stmt.span
          );
        }
        resolvedVarType = ctx.resolveType(initInfo.type);
      }
      checkStored(stmt.name, stmt.mutable, stmt.init, initInfo, env, stmt.span);
      if (env.scopeDepth < initInfo.provenanceDepth) {
        throw new VerificationError(
          "INV-4",
          `Slice from inner scope (depth ${initInfo.provenanceDepth}) cannot initialize variable '${stmt.name}' at depth ${env.scopeDepth}`,
          stmt.span
        );
      }
      const declared: VarEntry = {
        paramType: { kind: "value", type: resolvedVarType },
        mutable: stmt.mutable,
        declDepth: env.scopeDepth,
        provenanceDepth: initInfo.provenanceDepth,
      };
      noteOrigins(declared, stmt.init, initInfo, env);
      env.declare(stmt.name, declared, stmt.span);
      return false;
    }

    case "assign": {
      const rootName = lvalueRootName(stmt.target);
      const rootEntry = env.lookup(rootName);
      if (!rootEntry) {
        if (ctx.consts.has(rootName)) {
          throw new VerificationError(
            "INV-2",
            `Cannot assign to immutable constant '${rootName}'`,
            stmt.span
          );
        }
        throw new VerificationError("SCOPE", `Undefined variable '${rootName}'`, stmt.span);
      }
      // INV-2: Immutability by default
      if (!rootEntry.mutable) {
        throw new VerificationError(
          "INV-2",
          `Cannot mutate immutable binding '${rootName}'`,
          stmt.span
        );
      }

      // INV-3: a `parallel for` body writes outside itself only through `seq[i]`.
      const pf = env.parallelFor;
      if (pf && rootEntry.declDepth < pf.minMutDepth && !isDisjointWrite(stmt.target, pf)) {
        throw new VerificationError(
          "INV-3",
          `Data race in 'parallel for': cannot mutate outer variable '${rootName}' (only disjoint '${pf.seqName}[${pf.indexVar ?? "i"}]' writes are allowed)`,
          stmt.span
        );
      }

      const targetType = resolveLValueType(stmt.target, env, ctx);
      const valInfo = inferExpr(stmt.value, env, ctx, targetType);
      if (valInfo.isRef) {
        throw new VerificationError(
          "INV-1",
          `Cannot assign borrowed reference directly to '${rootName}'`,
          stmt.span
        );
      }

      const op = stmt.op ?? "=";
      if (op !== "=") {
        const isIntOnlyOp =
          op === "%=" || op === "&=" || op === "|=" || op === "^=" || op === "<<=" || op === ">>=";
        if (isIntOnlyOp && !isIntType(targetType)) {
          throw new VerificationError(
            "TYPE",
            `Compound assignment '${op}' requires integer target, got '${formatType(targetType)}'`,
            stmt.span
          );
        }
        if (!isIntOnlyOp && !isNumericType(targetType)) {
          throw new VerificationError(
            "TYPE",
            `Compound assignment '${op}' requires numeric target, got '${formatType(targetType)}'`,
            stmt.span
          );
        }
      }
      if (!typesEqual(targetType, valInfo.type, ctx.resolveSize)) {
        throw new VerificationError(
          "TYPE",
          `Type mismatch in assignment: expected '${formatType(targetType)}', got '${formatType(valInfo.type)}'`,
          stmt.span
        );
      }

      if (stmt.target.kind === "var") {
        checkStored(rootName, true, stmt.value, valInfo, env, stmt.span);
        noteOrigins(rootEntry, stmt.value, valInfo, env);
      }
      // INV-4: No dangling arena or stack-view memory when assigning arena-backed values
      if (stmt.target.kind === "var" && (targetType.kind === "slice" || targetType.kind === "list" || targetType.kind === "map")) {
        if (rootEntry.declDepth < valInfo.provenanceDepth) {
          throw new VerificationError(
            "INV-4",
            `Dangling arena reference: cannot assign '${formatType(targetType)}' from depth ${valInfo.provenanceDepth} to '${rootName}' declared at depth ${rootEntry.declDepth}`,
            stmt.span
          );
        }
        rootEntry.provenanceDepth = Math.max(
          rootEntry.provenanceDepth,
          valInfo.provenanceDepth
        );
      }

      return false;
    }

    case "if": {
      const condInfo = inferExpr(stmt.cond, env, ctx, { kind: "prim", name: "bool" });
      if (condInfo.isRef || !typesEqual(condInfo.type, { kind: "prim", name: "bool" })) {
        throw new VerificationError(
          "TYPE",
          `Condition in 'if' must be 'bool', got '${formatType(condInfo.type)}'`,
          stmt.span
        );
      }
      env.pushScope();
      const thenRet = verifyBlock(stmt.thenBranch, fn, env, ctx);
      env.popScope();

      let elseRet = false;
      if (stmt.elseBranch) {
        env.pushScope();
        elseRet = verifyBlock(stmt.elseBranch, fn, env, ctx);
        env.popScope();
      }
      return thenRet && elseRet;
    }

    case "while": {
      const condInfo = inferExpr(stmt.cond, env, ctx, { kind: "prim", name: "bool" });
      if (condInfo.isRef || !typesEqual(condInfo.type, { kind: "prim", name: "bool" })) {
        throw new VerificationError(
          "TYPE",
          `Condition in 'while' must be 'bool', got '${formatType(condInfo.type)}'`,
          stmt.span
        );
      }
      env.pushScope();
      env.loopDepth++;
      verifyBlock(stmt.body, fn, env, ctx);
      env.loopDepth--;
      env.popScope();
      return false;
    }

    case "parallel": {
      const mutRoots = new Map<string, number>(); // root -> task index
      const readRoots = new Map<string, number>(); // root -> task index

      const readVar = (name: string, taskIdx: number, span?: Span) => {
        for (const root of storageRoots(name, env)) {
          const prevMut = mutRoots.get(root);
          if (prevMut !== undefined && prevMut !== taskIdx) {
            throw new VerificationError(
              "INV-3",
              `Data race in 'parallel' block: '${root}' is mutably borrowed in one task and read in another`,
              span
            );
          }
          readRoots.set(root, taskIdx);
        }
      };
      const writeVar = (name: string, taskIdx: number, span?: Span) => {
        for (const root of storageRoots(name, env)) {
          const prevMut = mutRoots.get(root);
          const prevRead = readRoots.get(root);
          if (
            (prevMut !== undefined && prevMut !== taskIdx) ||
            (prevRead !== undefined && prevRead !== taskIdx)
          ) {
            throw new VerificationError(
              "INV-3",
              `Data race in 'parallel' block: conflicting '&mut ${root}' borrow across tasks`,
              span
            );
          }
          mutRoots.set(root, taskIdx);
        }
      };

      const collectReadVars = (e: Expr, taskIdx: number) => {
        switch (e.kind) {
          case "var": {
            if (env.lookup(e.name)) readVar(e.name, taskIdx, e.span);
            break;
          }
          case "borrow": {
            const root = lvalueRootName(e.target);
            if (e.mut) writeVar(root, taskIdx, e.span);
            else readVar(root, taskIdx, e.span);
            break;
          }
          default:
            // Every other expression: look inside whatever it holds, so
            // that no form of argument hides a borrow.
            for (const [key, value] of Object.entries(e)) {
              if (key === "kind" || key === "span") continue;
              walkCode(value, (inner) => collectReadVars(inner, taskIdx));
            }
        }
      };

      for (let i = 0; i < stmt.tasks.length; i++) {
        const t = stmt.tasks[i]!;
        inferExpr(t, env, ctx);
        for (const arg of t.args) {
          collectReadVars(arg, i);
        }
      }
      return false;
    }

    case "for": {
      env.pushScope();
      verifyStmt(stmt.init, fn, env, ctx);
      const condInfo = inferExpr(stmt.cond, env, ctx, { kind: "prim", name: "bool" });
      if (condInfo.isRef || !typesEqual(condInfo.type, { kind: "prim", name: "bool" })) {
        throw new VerificationError(
          "TYPE",
          `Condition in 'for' must be 'bool', got '${formatType(condInfo.type)}'`,
          stmt.span
        );
      }
      verifyStmt(stmt.step, fn, env, ctx);
      env.loopDepth++;
      verifyBlock(stmt.body, fn, env, ctx);
      env.loopDepth--;
      env.popScope();
      return false;
    }

    case "for_of": {
      const iterInfo = inferExpr(stmt.iterable, env, ctx);
      const iterType = ctx.resolveReturnType(iterInfo.type);
      if (iterType.kind === "map") {
        const keyT = ctx.resolveType(iterType.key);
        const valT = ctx.resolveType(iterType.value);
        env.pushScope();
        if (stmt.indexVar) {
          env.declare(
            stmt.indexVar,
            {
              paramType: { kind: "value", type: keyT },
              mutable: false,
              declDepth: env.scopeDepth,
              provenanceDepth: 0,
            },
            stmt.span
          );
          env.declare(
            stmt.itemVar,
            {
              paramType: { kind: "value", type: valT },
              mutable: false,
              declDepth: env.scopeDepth,
              provenanceDepth: 0,
            },
            stmt.span
          );
        } else {
          env.declare(
            stmt.itemVar,
            {
              paramType: { kind: "value", type: keyT },
              mutable: false,
              declDepth: env.scopeDepth,
              provenanceDepth: 0,
            },
            stmt.span
          );
        }
        if (stmt.parallel) {
          throw new VerificationError(
            "TYPE",
            `'parallel for' requires a slice or fixed-array variable as the iterable`,
            stmt.span
          );
        }
        // Setting a key can rehash the map under the walk.
        const walkedMap = exprRootName(stmt.iterable);
        if (walkedMap) env.walking.set(walkedMap, (env.walking.get(walkedMap) ?? 0) + 1);
        env.loopDepth++;
        try {
          verifyBlock(stmt.body, fn, env, ctx);
        } finally {
          env.loopDepth--;
          if (walkedMap) {
            const n = env.walking.get(walkedMap)! - 1;
            if (n === 0) env.walking.delete(walkedMap);
            else env.walking.set(walkedMap, n);
          }
          env.popScope();
        }
        return false;
      }
      let elemType: TideType;
      if (iterType.kind === "slice" || iterType.kind === "array" || iterType.kind === "list") {
        elemType = ctx.resolveType(iterType.elem);
      } else if (iterType.kind === "prim" && iterType.name === "string") {
        elemType = { kind: "prim", name: "u8" };
      } else {
        throw new VerificationError(
          "TYPE",
          `Cannot iterate over type '${formatType(iterType)}' in 'for..of' loop (expected slice, list, map, array, or string)`,
          stmt.span
        );
      }
      env.pushScope();
      if (stmt.indexVar) {
        env.declare(
          stmt.indexVar,
          {
            paramType: { kind: "value", type: { kind: "prim", name: "i32" } },
            mutable: false,
            declDepth: env.scopeDepth,
            provenanceDepth: 0,
          },
          stmt.span
        );
      }
      env.declare(
        stmt.itemVar,
        {
          paramType: { kind: "value", type: elemType },
          mutable: false,
          declDepth: env.scopeDepth,
          provenanceDepth: 0,
        },
        stmt.span
      );
      env.loopDepth++;
      const prevParallelFor = env.parallelFor;
      if (stmt.parallel) {
        if (stmt.iterable.kind !== "var" || (iterType.kind !== "slice" && iterType.kind !== "array")) {
          throw new VerificationError(
            "TYPE",
            `'parallel for' requires a slice or fixed-array variable as the iterable`,
            stmt.span
          );
        }
        env.parallelFor = {
          seqName: stmt.iterable.name,
          indexVar: stmt.indexVar,
          minMutDepth: env.scopeDepth,
          loopDepth: env.loopDepth,
        };
      }
      // A list must not grow while it is walked: growth moves its storage.
      const walked = !stmt.parallel && iterType.kind === "list" ? exprRootName(stmt.iterable) : undefined;
      if (walked) env.walking.set(walked, (env.walking.get(walked) ?? 0) + 1);
      try {
        verifyBlock(stmt.body, fn, env, ctx);
      } finally {
        if (walked) {
          const n = env.walking.get(walked)! - 1;
          if (n === 0) env.walking.delete(walked);
          else env.walking.set(walked, n);
        }
        env.parallelFor = prevParallelFor;
        env.loopDepth--;
        env.popScope();
      }
      return false;
    }

    case "match": {
      return verifyMatchStmt(stmt, fn, env, ctx);
    }

    case "arena": {
      if (stmt.sizeBytes !== undefined && stmt.sizeBytes <= 0) {
        throw new VerificationError(
          "TYPE",
          `Arena '${stmt.name}' size must be positive`,
          stmt.span
        );
      }
      env.enterArena(stmt.name, stmt.span);
      const bodyReturns = verifyBlock(stmt.body, fn, env, ctx);
      env.exitArena(stmt.name);
      return bodyReturns;
    }

    case "defer": {
      const prevDefer = env.inDefer;
      env.inDefer = true;
      env.pushScope();
      verifyBlock(stmt.body, fn, env, ctx);
      env.popScope();
      env.inDefer = prevDefer;
      return false;
    }

    case "break":
    case "continue": {
      if (env.inDefer) {
        throw new VerificationError(
          "INV-5",
          `'${stmt.kind}' is forbidden inside a 'defer' block`,
          stmt.span
        );
      }
      // An ordinary loop inside the parallel body may break; the parallel
      // loop itself may not, since its passes run at once.
      if (stmt.kind === "break" && env.parallelFor && env.loopDepth === env.parallelFor.loopDepth) {
        throw new VerificationError(
          "INV-5",
          `'break' is forbidden inside a 'parallel for' loop`,
          stmt.span
        );
      }
      if (env.loopDepth === 0) {
        throw new VerificationError(
          "INV-5",
          `'${stmt.kind}' is only allowed inside a 'while' or 'for' loop`,
          stmt.span
        );
      }
      return false;
    }

    case "return": {
      if (env.inDefer) {
        throw new VerificationError(
          "INV-5",
          `'return' is forbidden inside a 'defer' block`,
          stmt.span
        );
      }
      if (env.parallelFor) {
        throw new VerificationError(
          "INV-5",
          `'return' is forbidden inside a 'parallel for' loop`,
          stmt.span
        );
      }
      const resolvedRetType = ctx.resolveReturnType(fn.returnType);
      if (stmt.value) {
        if (resolvedRetType.kind === "void") {
          throw new VerificationError(
            "TYPE",
            `Void function '${fn.name}' cannot return a value`,
            stmt.span
          );
        }
        const retInfo = inferExpr(stmt.value, env, ctx, resolvedRetType);
        if (retInfo.isRef) {
          throw new VerificationError(
            "INV-1",
            `Cannot return borrowed reference from '${fn.name}'`,
            stmt.span
          );
        }
        if (!typesEqual(ctx.resolveReturnType(retInfo.type), resolvedRetType, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Return type mismatch in '${fn.name}': expected '${formatType(fn.returnType)}', got '${formatType(retInfo.type)}'`,
            stmt.span
          );
        }
      } else if (resolvedRetType.kind !== "void") {
        throw new VerificationError(
          "TYPE",
          `Missing return value in '${fn.name}' (expected '${formatType(fn.returnType)}')`,
          stmt.span
        );
      }
      return true;
    }

    case "discard": {
      inferExpr(stmt.expr, env, ctx);
      return false;
    }

    case "expr": {
      inferExpr(stmt.expr, env, ctx);
      return false;
    }
  }
}

function verifyMatchStmt(
  stmt: Extract<Stmt, { kind: "match" }>,
  fn: FuncDecl,
  env: ScopeEnv,
  ctx: ProgramCtx
): boolean {
  const subjInfo = inferExpr(stmt.subject, env, ctx);
  const subjType = ctx.resolveReturnType(subjInfo.type);

  // Primitive match (i32, u8, int, string, bool, etc.)
  if (subjType.kind === "prim") {
    const seenKeys = new Set<string>();
    let hasDefault = false;
    let allReturn = stmt.arms.length > 0;

    for (const arm of stmt.arms) {
      if (arm.kind === "default") {
        if (hasDefault) {
          throw new VerificationError("INV-5", "Duplicate 'default' arm in match", arm.span);
        }
        hasDefault = true;
        env.pushScope();
        const r = verifyBlock(arm.body, fn, env, ctx);
        env.popScope();
        if (!r) allReturn = false;
        continue;
      }

      if (!arm.literal) {
        throw new VerificationError(
          "TYPE",
          `Expected literal case in match on primitive '${formatType(subjType)}'`,
          arm.span
        );
      }

      const lit = arm.literal;
      const matchesType =
        (lit.kind === "int" && isIntType(subjType)) ||
        (lit.kind === "char" && subjType.name === "u8") ||
        (lit.kind === "string" && subjType.name === "string") ||
        (lit.kind === "bool" && subjType.name === "bool");
      if (!matchesType) {
        throw new VerificationError(
          "TYPE",
          `Match case literal '${lit.kind}' does not match subject type '${formatType(subjType)}'`,
          arm.span
        );
      }

      const key = `${lit.kind}:${String(lit.value)}`;
      if (!arm.guard) {
        if (seenKeys.has(key)) {
          throw new VerificationError("INV-5", `Duplicate match case '${lit.value}'`, arm.span);
        }
        seenKeys.add(key);
      }

      env.pushScope();
      if (arm.guard) {
        const gInfo = inferExpr(arm.guard, env, ctx, { kind: "prim", name: "bool" });
        if (gInfo.isRef || !typesEqual(gInfo.type, { kind: "prim", name: "bool" })) {
          throw new VerificationError("TYPE", `Match guard must be 'bool', got '${formatType(gInfo.type)}'`, arm.guard.span);
        }
      }
      const r = verifyBlock(arm.body, fn, env, ctx);
      env.popScope();
      if (!r) allReturn = false;
    }

    // INV-5: Exhaustiveness for primitives
    const boolComplete =
      subjType.name === "bool" && seenKeys.has("bool:true") && seenKeys.has("bool:false");
    if (!hasDefault && !boolComplete) {
      throw new VerificationError(
        "INV-5",
        `Non-exhaustive match on '${formatType(subjType)}': add a 'default' arm`,
        stmt.span
      );
    }

    return allReturn;
  }

  if (subjType.kind !== "named") {
    throw new VerificationError(
      "TYPE",
      `'match' subject must be a union, enum, or primitive type, got '${formatType(subjType)}'`,
      stmt.span
    );
  }

  const unionDecl = ctx.unions.get(subjType.name);
  const enumDecl = ctx.enums.get(subjType.name);
  if (!unionDecl && !enumDecl) {
    throw new VerificationError(
      "TYPE",
      `'match' subject '${subjType.name}' is not a union, enum, or primitive`,
      stmt.span
    );
  }

  const covered = new Set<string>();
  let hasDefault = false;
  let allReturn = stmt.arms.length > 0;

  for (const arm of stmt.arms) {
    if (arm.kind === "default") {
      if (hasDefault) {
        throw new VerificationError("INV-5", "Duplicate 'default' arm in match", arm.span);
      }
      hasDefault = true;
      env.pushScope();
      const r = verifyBlock(arm.body, fn, env, ctx);
      env.popScope();
      if (!r) allReturn = false;
      continue;
    }

    const vName = arm.variant!;
    if (!arm.guard && covered.has(vName)) {
      throw new VerificationError("INV-5", `Duplicate match arm for variant '${vName}'`, arm.span);
    }

    if (unionDecl) {
      const variant = unionDecl.variants.find((v) => v.name === vName);
      if (!variant) {
        throw new VerificationError(
          "TYPE",
          `Union '${unionDecl.name}' has no variant '${vName}'`,
          arm.span
        );
      }
      if (!arm.guard) covered.add(vName);
      env.pushScope();
      if (arm.binding) {
        if (!variant.payload) {
          throw new VerificationError(
            "TYPE",
            `Unit variant '${unionDecl.name}.${vName}' has no payload to bind`,
            arm.span
          );
        }
        env.declare(
          arm.binding,
          {
            paramType: { kind: "value", type: ctx.resolveType(variant.payload) },
            mutable: false, // INV-2: match bindings are immutable
            declDepth: env.scopeDepth,
            provenanceDepth: 0,
          },
          arm.span
        );
      }
      if (arm.guard) {
        const gInfo = inferExpr(arm.guard, env, ctx, { kind: "prim", name: "bool" });
        if (gInfo.isRef || !typesEqual(gInfo.type, { kind: "prim", name: "bool" })) {
          throw new VerificationError("TYPE", `Match guard must be 'bool', got '${formatType(gInfo.type)}'`, arm.guard.span);
        }
      }
      const r = verifyBlock(arm.body, fn, env, ctx);
      env.popScope();
      if (!r) allReturn = false;
    } else if (enumDecl) {
      const variant = enumDecl.variants.find((v) => v.name === vName);
      if (!variant) {
        throw new VerificationError(
          "TYPE",
          `Enum '${enumDecl.name}' has no variant '${vName}'`,
          arm.span
        );
      }
      if (arm.binding) {
        throw new VerificationError(
          "TYPE",
          `Enum variant '${enumDecl.name}.${vName}' cannot have a payload binding`,
          arm.span
        );
      }
      // A guarded arm may not run, so it covers nothing.
      if (!arm.guard) covered.add(vName);
      env.pushScope();
      if (arm.guard) {
        const gInfo = inferExpr(arm.guard, env, ctx, { kind: "prim", name: "bool" });
        if (gInfo.isRef || !typesEqual(gInfo.type, { kind: "prim", name: "bool" })) {
          throw new VerificationError("TYPE", `Match guard must be 'bool', got '${formatType(gInfo.type)}'`, arm.guard.span);
        }
      }
      const r = verifyBlock(arm.body, fn, env, ctx);
      env.popScope();
      if (!r) allReturn = false;
    }
  }

  // INV-5: Exhaustiveness check
  if (!hasDefault) {
    const allVariants = unionDecl
      ? unionDecl.variants.map((v) => v.name)
      : enumDecl!.variants.map((v) => v.name);
    const missing = allVariants.filter((v) => !covered.has(v));
    if (missing.length > 0) {
      throw new VerificationError(
        "INV-5",
        `Non-exhaustive match on '${subjInfo.type.name}': missing case(s) ${missing.map((m) => `'${m}'`).join(", ")}`,
        stmt.span
      );
    }
  }

  return allReturn;
}

function allStructFields(s: StructDecl, ctx: ProgramCtx, seen = new Set<string>()): FieldDecl[] {
  if (seen.has(s.name)) return [];
  seen.add(s.name);
  const out: FieldDecl[] = [...s.fields];
  const names = new Set(out.map((f) => f.name));
  for (const emb of s.embeds ?? []) {
    const base = ctx.structs.get(emb.name);
    if (!base) continue;
    for (const bf of allStructFields(base, ctx, seen)) {
      if (!names.has(bf.name)) {
        names.add(bf.name);
        out.push(bf);
      }
    }
  }
  return out;
}

function findStructMethod(structName: string, methodName: string, ctx: ProgramCtx, seen = new Set<string>()): FuncSig | undefined {
  if (seen.has(structName)) return undefined;
  seen.add(structName);
  const direct = ctx.funcs.get(`${structName}__${methodName}`);
  if (direct) return direct;
  const s = ctx.structs.get(structName);
  for (const emb of s?.embeds ?? []) {
    const found = findStructMethod(emb.name, methodName, ctx, seen);
    if (found) return found;
  }
  return undefined;
}

function resolveLValueType(
  lv: LValue,
  env: ScopeEnv,
  ctx: ProgramCtx
): TideType {
  switch (lv.kind) {
    case "var": {
      const entry = env.lookup(lv.name);
      if (!entry) {
        throw new VerificationError("SCOPE", `Undefined variable '${lv.name}'`, lv.span);
      }
      return entry.paramType.type;
    }
    case "field": {
      const baseType = resolveLValueType(lv.target, env, ctx);
      if ((baseType.kind === "slice" || baseType.kind === "array" || baseType.kind === "list" || baseType.kind === "map") && lv.field === "len") {
        throw new VerificationError(
          "INV-2",
          `Cannot assign to immutable length '.len'`,
          lv.span
        );
      }
      if (baseType.kind !== "named" || !ctx.structs.has(baseType.name)) {
        throw new VerificationError(
          "TYPE",
          `Cannot access field '${lv.field}' on non-struct type '${formatType(baseType)}'`,
          lv.span
        );
      }
      const s = ctx.structs.get(baseType.name)!;
      const field = allStructFields(s, ctx).find((f) => f.name === lv.field);
      if (!field) {
        throw new VerificationError(
          "TYPE",
          `Struct '${s.name}' has no field '${lv.field}'`,
          lv.span
        );
      }
      return ctx.resolveType(field.type);
    }
    case "index": {
      const baseType = resolveLValueType(lv.target, env, ctx);
      if (baseType.kind !== "slice" && baseType.kind !== "array" && baseType.kind !== "list") {
        throw new VerificationError(
          "TYPE",
          `Cannot index non-slice/non-array/non-list type '${formatType(baseType)}'`,
          lv.span
        );
      }
      const idxInfo = inferExpr(lv.index, env, ctx, { kind: "prim", name: "i32" });
      if (idxInfo.isRef || !isIntType(idxInfo.type)) {
        throw new VerificationError(
          "TYPE",
          `Index must be an integer type, got '${formatType(idxInfo.type)}'`,
          lv.span
        );
      }
      return baseType.elem;
    }
  }
}

// ============================================================================
// Expression Type & Borrow Checking
// ============================================================================

function inferExpr(
  expr: Expr,
  env: ScopeEnv,
  ctx: ProgramCtx,
  expected?: TideType
): ExprInfo {
  switch (expr.kind) {
    case "int": {
      if (expected && isIntType(expected)) {
        return { type: expected, provenanceDepth: 0, isRef: false };
      }
      return { type: { kind: "prim", name: "i32" }, provenanceDepth: 0, isRef: false };
    }

    case "float": {
      if (expected && isFloatType(expected)) {
        return { type: expected, provenanceDepth: 0, isRef: false };
      }
      return { type: { kind: "prim", name: "f64" }, provenanceDepth: 0, isRef: false };
    }

    case "char":
      return { type: { kind: "prim", name: "u8" }, provenanceDepth: 0, isRef: false };

    case "string":
      return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };

    case "interp": {
      for (const p of expr.parts) {
        if (typeof p === "string") continue;
        const pInfo = inferExpr(p, env, ctx);
        if (pInfo.isRef || pInfo.type.kind === "void" || pInfo.type.kind === "arena") {
          throw new VerificationError(
            "TYPE",
            `Cannot interpolate '${formatType(pInfo.type)}' in string`,
            expr.span
          );
        }
      }
      return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
    }

    case "bool":
      return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };

    case "var": {
      const entry = env.lookup(expr.name);
      if (entry) {
        return {
          type: entry.paramType.type,
          provenanceDepth: entry.provenanceDepth,
          isRef: entry.paramType.kind === "ref",
        };
      }
      const constEntry = ctx.consts.get(expr.name);
      if (constEntry) {
        return {
          type: constEntry.type,
          provenanceDepth: 0,
          isRef: false,
        };
      }
      // Pure function reference -> fn(T1, T2): R
      const fnSig = ctx.funcs.get(expr.name);
      if (fnSig) {
        const valueParams: ValueType[] = [];
        for (const p of fnSig.params) {
          if (p.type.kind !== "value" || p.type.type.kind === "slice" || p.type.type.kind === "list" || p.type.type.kind === "map" || p.type.type.kind === "arena") {
            throw new VerificationError(
              "TYPE",
              `Function '${expr.name}' cannot be used as a function pointer because parameter '${p.name}' is not a plain value type`,
              expr.span
            );
          }
          valueParams.push(ctx.resolveValueType(p.type.type));
        }
        return {
          type: {
            kind: "fn",
            params: valueParams,
            returnType: ctx.resolveReturnType(fnSig.returnType),
          },
          provenanceDepth: 0,
          isRef: false,
        };
      }
      throw new VerificationError("SCOPE", `Undefined variable '${expr.name}'`, expr.span);
    }

    case "borrow":
      throw new VerificationError(
        "INV-1",
        `Borrow expression '${expr.mut ? "&mut " : "&"}${lvalueRootName(expr.target)}' is only allowed as a direct function call argument`,
        expr.span
      );

    case "unary": {
      const opInfo = inferExpr(expr.operand, env, ctx, expected);
      if (opInfo.isRef) {
        throw new VerificationError(
          "INV-1",
          "Cannot apply unary operator directly to borrowed reference",
          expr.span
        );
      }
      if (expr.op === "-") {
        if (!isNumericType(opInfo.type)) {
          throw new VerificationError(
            "TYPE",
            `Unary '-' requires numeric type, got '${formatType(opInfo.type)}'`,
            expr.span
          );
        }
        return { type: opInfo.type, provenanceDepth: 0, isRef: false };
      } else if (expr.op === "~") {
        if (!isIntType(opInfo.type)) {
          throw new VerificationError(
            "TYPE",
            `Bitwise '~' requires integer type, got '${formatType(opInfo.type)}'`,
            expr.span
          );
        }
        return { type: opInfo.type, provenanceDepth: 0, isRef: false };
      } else {
        if (!typesEqual(opInfo.type, { kind: "prim", name: "bool" })) {
          throw new VerificationError(
            "TYPE",
            `Unary '!' requires 'bool', got '${formatType(opInfo.type)}'`,
            expr.span
          );
        }
        return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
      }
    }

    case "binary": {
      const isCmp =
        expr.op === "==" ||
        expr.op === "!=" ||
        expr.op === "<" ||
        expr.op === "<=" ||
        expr.op === ">" ||
        expr.op === ">=";
      const isLogic = expr.op === "&&" || expr.op === "||";
      const operandExpected = isCmp || isLogic ? undefined : expected;

      const left = inferExpr(expr.left, env, ctx, operandExpected);
      const rightHint =
        left.type.kind !== "void" && !isLogic ? left.type : operandExpected;
      const right = inferExpr(expr.right, env, ctx, rightHint);

      if (left.isRef || right.isRef) {
        throw new VerificationError(
          "INV-1",
          "Cannot apply binary operator directly to borrowed reference",
          expr.span
        );
      }

      switch (expr.op) {
        case "+": {
          const bothStr =
            left.type.kind === "prim" &&
            left.type.name === "string" &&
            right.type.kind === "prim" &&
            right.type.name === "string";
          if (bothStr) {
            return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
          }
          if (!isNumericType(left.type) || !typesEqual(left.type, right.type)) {
            throw new VerificationError(
              "TYPE",
              `Operator '+' requires matching numeric or string types, got '${formatType(left.type)}' and '${formatType(right.type)}'`,
              expr.span
            );
          }
          return { type: left.type, provenanceDepth: 0, isRef: false };
        }
        case "-":
        case "*":
        case "/": {
          if (!isNumericType(left.type) || !typesEqual(left.type, right.type)) {
            throw new VerificationError(
              "TYPE",
              `Operator '${expr.op}' requires matching numeric types, got '${formatType(left.type)}' and '${formatType(right.type)}'`,
              expr.span
            );
          }
          return { type: left.type, provenanceDepth: 0, isRef: false };
        }
        case "%":
        case "&":
        case "|":
        case "^":
        case "<<":
        case ">>": {
          if (!isIntType(left.type) || !typesEqual(left.type, right.type)) {
            throw new VerificationError(
              "TYPE",
              `Operator '${expr.op}' requires matching integer types, got '${formatType(left.type)}' and '${formatType(right.type)}'`,
              expr.span
            );
          }
          return { type: left.type, provenanceDepth: 0, isRef: false };
        }
        case "<":
        case "<=":
        case ">":
        case ">=": {
          if (!isNumericType(left.type) || !typesEqual(left.type, right.type)) {
            throw new VerificationError(
              "TYPE",
              `Operator '${expr.op}' requires matching numeric types, got '${formatType(left.type)}' and '${formatType(right.type)}'`,
              expr.span
            );
          }
          return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
        }
        case "==":
        case "!=": {
          const leftIsEnum = left.type.kind === "named" && ctx.enums.has(left.type.name);
          if (
            (left.type.kind !== "prim" && !leftIsEnum) ||
            !typesEqual(left.type, right.type)
          ) {
            throw new VerificationError(
              "TYPE",
              `Operator '${expr.op}' requires matching primitive or enum types, got '${formatType(left.type)}' and '${formatType(right.type)}'`,
              expr.span
            );
          }
          return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
        }
        case "&&":
        case "||": {
          const boolT: TideType = { kind: "prim", name: "bool" };
          if (!typesEqual(left.type, boolT) || !typesEqual(right.type, boolT)) {
            throw new VerificationError(
              "TYPE",
              `Operator '${expr.op}' requires 'bool' operands`,
              expr.span
            );
          }
          return { type: boolT, provenanceDepth: 0, isRef: false };
        }
      }
    }

    case "cast": {
      validateValueType(expr.targetType, ctx, expr.span);
      const resolvedTarget = ctx.resolveValueType(expr.targetType);
      const srcInfo = inferExpr(expr.expr, env, ctx);
      if (srcInfo.isRef) {
        throw new VerificationError("INV-1", "Cannot cast a borrowed reference", expr.span);
      }
      const resolvedSrc = ctx.resolveReturnType(srcInfo.type);
      const srcIsEnum = resolvedSrc.kind === "named" && ctx.enums.has(resolvedSrc.name);
      const dstIsEnum = resolvedTarget.kind === "named" && ctx.enums.has(resolvedTarget.name);
      const strJsonCast =
        resolvedSrc.kind === "prim" &&
        resolvedTarget.kind === "prim" &&
        ((resolvedSrc.name === "string" && resolvedTarget.name === "Json") ||
          (resolvedSrc.name === "Json" && resolvedTarget.name === "string"));
      const valid =
        typesEqual(resolvedSrc, resolvedTarget, ctx.resolveSize) ||
        (isNumericType(resolvedSrc) && isNumericType(resolvedTarget)) ||
        (srcIsEnum && isIntType(resolvedTarget)) ||
        (isIntType(resolvedSrc) && dstIsEnum) ||
        strJsonCast;

      if (!valid) {
        throw new VerificationError(
          "TYPE",
          `Invalid cast from '${formatType(srcInfo.type)}' to '${formatType(expr.targetType)}'`,
          expr.span
        );
      }
      return { type: resolvedTarget, provenanceDepth: 0, isRef: false };
    }

    case "field": {
      // Check for Enum.Variant or Union.UnitVariant
      if (expr.target.kind === "var") {
        const enumDecl = ctx.enums.get(expr.target.name);
        if (enumDecl) {
          if (!enumDecl.variants.some((v) => v.name === expr.field)) {
            throw new VerificationError(
              "TYPE",
              `Enum '${enumDecl.name}' has no variant '${expr.field}'`,
              expr.span
            );
          }
          return { type: { kind: "named", name: enumDecl.name }, provenanceDepth: 0, isRef: false };
        }
        const unionDecl = ctx.unions.get(expr.target.name);
        if (unionDecl) {
          const variant = unionDecl.variants.find((v) => v.name === expr.field);
          if (!variant) {
            throw new VerificationError(
              "TYPE",
              `Union '${unionDecl.name}' has no variant '${expr.field}'`,
              expr.span
            );
          }
          if (variant.payload) {
            throw new VerificationError(
              "TYPE",
              `Union variant '${unionDecl.name}.${expr.field}' requires a payload argument of type '${formatType(variant.payload)}'`,
              expr.span
            );
          }
          return { type: { kind: "named", name: unionDecl.name }, provenanceDepth: 0, isRef: false };
        }
      }

      const targetInfo = inferExpr(expr.target, env, ctx);
      if (targetInfo.type.kind === "prim" && targetInfo.type.name === "Json") {
        if (expr.field === "len") {
          return { type: { kind: "prim", name: "i32" }, provenanceDepth: 0, isRef: false };
        }
        return { type: { kind: "prim", name: "Json" }, provenanceDepth: 0, isRef: false };
      }
      if (
        (targetInfo.type.kind === "slice" ||
          targetInfo.type.kind === "array" ||
          targetInfo.type.kind === "list" ||
          targetInfo.type.kind === "map" ||
          (targetInfo.type.kind === "prim" && targetInfo.type.name === "string")) &&
        expr.field === "len"
      ) {
        return { type: { kind: "prim", name: "i32" }, provenanceDepth: 0, isRef: false };
      }
      if (targetInfo.type.kind !== "named" || !ctx.structs.has(targetInfo.type.name)) {
        throw new VerificationError(
          "TYPE",
          `Cannot access field '${expr.field}' on type '${formatType(targetInfo.type)}'`,
          expr.span
        );
      }
      const s = ctx.structs.get(targetInfo.type.name)!;
      const field = allStructFields(s, ctx).find((f) => f.name === expr.field);
      if (!field) {
        throw new VerificationError(
          "TYPE",
          `Struct '${s.name}' has no field '${expr.field}'`,
          expr.span
        );
      }
      return { type: ctx.resolveType(field.type), provenanceDepth: 0, isRef: false };
    }

    case "member_call": {
      // Union.Variant(payload) constructor
      if (expr.target.kind === "var") {
        const unionDecl = ctx.unions.get(expr.target.name);
        if (unionDecl) {
          const variant = unionDecl.variants.find((v) => v.name === expr.member);
          if (!variant) {
            throw new VerificationError(
              "TYPE",
              `Union '${unionDecl.name}' has no variant '${expr.member}'`,
              expr.span
            );
          }
          if (!variant.payload) {
            throw new VerificationError(
              "TYPE",
              `Unit variant '${unionDecl.name}.${expr.member}' takes no arguments`,
              expr.span
            );
          }
          if (expr.args.length !== 1) {
            throw new VerificationError(
              "TYPE",
              `Union variant '${unionDecl.name}.${expr.member}' expects 1 argument, got ${expr.args.length}`,
              expr.span
            );
          }
          const expectedPayload = ctx.resolveType(variant.payload);
          const argInfo = inferExpr(expr.args[0]!, env, ctx, expectedPayload);
          if (argInfo.isRef) {
            throw new VerificationError(
              "INV-1",
              `Cannot store borrowed reference inside union '${unionDecl.name}'`,
              expr.span
            );
          }
          if (!typesEqual(ctx.resolveReturnType(argInfo.type), expectedPayload, ctx.resolveSize)) {
            throw new VerificationError(
              "TYPE",
              `Variant '${unionDecl.name}.${expr.member}' expects '${formatType(variant.payload)}', got '${formatType(argInfo.type)}'`,
              expr.span
            );
          }
          return {
            type: { kind: "named", name: unionDecl.name },
            provenanceDepth: 0,
            isRef: false,
          };
        }
      }
      // Built-in string & Json methods, plus `impl Struct` methods
      const targetInfo = inferExpr(expr.target, env, ctx);
      const isStr = targetInfo.type.kind === "prim" && targetInfo.type.name === "string";
      const isJson = targetInfo.type.kind === "prim" && targetInfo.type.name === "Json";

      if (isJson) {
        const m = expr.member;
        if (m === "str" || m === "raw" || m === "compact" || m === "trim" || m === "lower" || m === "upper") {
          if (expr.args.length !== 0) {
            throw new VerificationError("TYPE", `Json.${m}() takes 0 arguments`, expr.span);
          }
          return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "i64") {
          if (expr.args.length !== 0) {
            throw new VerificationError("TYPE", `Json.i64() takes 0 arguments`, expr.span);
          }
          return { type: { kind: "prim", name: "i64" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "bool" || m === "is_valid") {
          if (expr.args.length !== 0) {
            throw new VerificationError("TYPE", `Json.${m}() takes 0 arguments`, expr.span);
          }
          return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "has" || m === "contains" || m === "starts_with" || m === "ends_with") {
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `Json.${m}(s) expects 1 string argument`, expr.span);
          }
          const a0 = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "string" });
          if (!typesEqual(a0.type, { kind: "prim", name: "string" })) {
            throw new VerificationError("TYPE", `Json.${m}() expects 'string', got '${formatType(a0.type)}'`, expr.span);
          }
          return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
        }
      }

      if (isStr) {
        const m = expr.member;
        if (m === "trim" || m === "lower" || m === "upper") {
          if (expr.args.length !== 0) {
            throw new VerificationError("TYPE", `string.${m}() takes 0 arguments`, expr.span);
          }
          return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "contains" || m === "starts_with" || m === "ends_with") {
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `string.${m}(s) expects 1 string argument`, expr.span);
          }
          const a0 = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "string" });
          if (!typesEqual(a0.type, { kind: "prim", name: "string" })) {
            throw new VerificationError("TYPE", `string.${m}() expects 'string', got '${formatType(a0.type)}'`, expr.span);
          }
          return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "index_of") {
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `string.index_of(s) expects 1 string argument`, expr.span);
          }
          const a0 = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "string" });
          if (a0.isRef || !typesEqual(a0.type, { kind: "prim", name: "string" })) {
            throw new VerificationError("TYPE", `string.index_of() expects 'string', got '${formatType(a0.type)}'`, expr.args[0]!.span);
          }
          return { type: { kind: "prim", name: "i32" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "slice") {
          if (expr.args.length !== 2) {
            throw new VerificationError("TYPE", `string.slice(start, end) expects 2 integer arguments`, expr.span);
          }
          for (const a of expr.args) {
            const aInfo = inferExpr(a, env, ctx, { kind: "prim", name: "i32" });
            if (aInfo.isRef || !isIntType(aInfo.type)) {
              throw new VerificationError("TYPE", `string.slice() expects integer bounds, got '${formatType(aInfo.type)}'`, a.span);
            }
          }
          return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
        }
        if (m === "parse_i64") {
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `string.parse_i64(fallback) expects 1 i64 argument`, expr.span);
          }
          const a0 = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "i64" });
          if (a0.isRef || !typesEqual(a0.type, { kind: "prim", name: "i64" })) {
            throw new VerificationError("TYPE", `string.parse_i64() expects an 'i64' fallback, got '${formatType(a0.type)}'`, expr.args[0]!.span);
          }
          return { type: { kind: "prim", name: "i64" }, provenanceDepth: 0, isRef: false };
        }
      }

      // User `impl StructName` method call (including promoted methods from `use Base;` embeds)
      if (targetInfo.type.kind === "list") {
        const elemT = ctx.resolveType(targetInfo.type.elem);
        const requireMutTarget = () =>
          requireWritable(expr.target, env, ctx, `call mutating method '.${expr.member}()' on`, expr.span);
        if (expr.member === "push") {
          requireMutTarget();
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `List.push expects 1 argument, got ${expr.args.length}`, expr.span);
          }
          const aInfo = inferExpr(expr.args[0]!, env, ctx, elemT);
          if (aInfo.isRef || !typesEqual(ctx.resolveReturnType(aInfo.type), elemT, ctx.resolveSize)) {
            throw new VerificationError(
              "TYPE",
              `List.push expects '${formatType(elemT)}', got '${formatType(aInfo.type)}'`,
              expr.args[0]!.span
            );
          }
          return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
        }
        if (expr.member === "clear") {
          requireMutTarget();
          if (expr.args.length !== 0) {
            throw new VerificationError("TYPE", `List.clear expects 0 arguments, got ${expr.args.length}`, expr.span);
          }
          return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
        }
        if (expr.member === "pop") {
          requireMutTarget();
          if (expr.args.length !== 0) {
            throw new VerificationError("TYPE", `List.pop expects 0 arguments, got ${expr.args.length}`, expr.span);
          }
          return { type: elemT, provenanceDepth: 0, isRef: false };
        }
      }

      if (targetInfo.type.kind === "map") {
        const keyT = ctx.resolveType(targetInfo.type.key);
        const valT = ctx.resolveType(targetInfo.type.value);
        const requireMutTarget = () =>
          requireWritable(expr.target, env, ctx, `call mutating method '.${expr.member}()' on`, expr.span);
        if (expr.member === "set") {
          requireMutTarget();
          if (expr.args.length !== 2) {
            throw new VerificationError("TYPE", `Map.set expects 2 arguments (key, value), got ${expr.args.length}`, expr.span);
          }
          const kInfo = inferExpr(expr.args[0]!, env, ctx, keyT);
          const vInfo = inferExpr(expr.args[1]!, env, ctx, valT);
          if (kInfo.isRef || !typesEqual(ctx.resolveReturnType(kInfo.type), keyT, ctx.resolveSize)) {
            throw new VerificationError("TYPE", `Map.set key expects '${formatType(keyT)}', got '${formatType(kInfo.type)}'`, expr.args[0]!.span);
          }
          if (vInfo.isRef || !typesEqual(ctx.resolveReturnType(vInfo.type), valT, ctx.resolveSize)) {
            throw new VerificationError("TYPE", `Map.set value expects '${formatType(valT)}', got '${formatType(vInfo.type)}'`, expr.args[1]!.span);
          }
          return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
        }
        if (expr.member === "get") {
          if (expr.args.length !== 2) {
            throw new VerificationError("TYPE", `Map.get expects 2 arguments (key, fallback), got ${expr.args.length}`, expr.span);
          }
          const kInfo = inferExpr(expr.args[0]!, env, ctx, keyT);
          const fbInfo = inferExpr(expr.args[1]!, env, ctx, valT);
          if (kInfo.isRef || !typesEqual(ctx.resolveReturnType(kInfo.type), keyT, ctx.resolveSize)) {
            throw new VerificationError("TYPE", `Map.get key expects '${formatType(keyT)}', got '${formatType(kInfo.type)}'`, expr.args[0]!.span);
          }
          if (fbInfo.isRef || !typesEqual(ctx.resolveReturnType(fbInfo.type), valT, ctx.resolveSize)) {
            throw new VerificationError("TYPE", `Map.get fallback expects '${formatType(valT)}', got '${formatType(fbInfo.type)}'`, expr.args[1]!.span);
          }
          return { type: valT, provenanceDepth: 0, isRef: false };
        }
        if (expr.member === "has") {
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `Map.has expects 1 argument (key), got ${expr.args.length}`, expr.span);
          }
          const kInfo = inferExpr(expr.args[0]!, env, ctx, keyT);
          if (kInfo.isRef || !typesEqual(ctx.resolveReturnType(kInfo.type), keyT, ctx.resolveSize)) {
            throw new VerificationError("TYPE", `Map.has key expects '${formatType(keyT)}', got '${formatType(kInfo.type)}'`, expr.args[0]!.span);
          }
          return { type: { kind: "prim", name: "bool" }, provenanceDepth: 0, isRef: false };
        }
        if (expr.member === "del") {
          requireMutTarget();
          if (expr.args.length !== 1) {
            throw new VerificationError("TYPE", `Map.del expects 1 argument (key), got ${expr.args.length}`, expr.span);
          }
          const kInfo = inferExpr(expr.args[0]!, env, ctx, keyT);
          if (kInfo.isRef || !typesEqual(ctx.resolveReturnType(kInfo.type), keyT, ctx.resolveSize)) {
            throw new VerificationError("TYPE", `Map.del key expects '${formatType(keyT)}', got '${formatType(kInfo.type)}'`, expr.args[0]!.span);
          }
          return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
        }
      }

      if (targetInfo.type.kind === "named") {
        const mFn = findStructMethod(targetInfo.type.name, expr.member, ctx);
        if (mFn) {
          const hasSelf = mFn.params.length > 0 && mFn.params[0]!.name === "self";
          const expectedArgCount = hasSelf ? mFn.params.length - 1 : mFn.params.length;
          if (expr.args.length !== expectedArgCount) {
            throw new VerificationError(
              "TYPE",
              `Method '${targetInfo.type.name}.${expr.member}' expects ${expectedArgCount} args, got ${expr.args.length}`,
              expr.span
            );
          }
          // The receiver is borrowed for the call, like any other argument.
          const borrows: Borrows = new Map();
          if (hasSelf && mFn.params[0]!.type.kind === "ref") {
            const selfMut = mFn.params[0]!.type.mut;
            if (selfMut) {
              requireWritable(expr.target, env, ctx, `call '&mut self' method '${expr.member}' on`, expr.span);
            }
            const recvRoot = exprRootName(expr.target);
            if (recvRoot !== undefined && env.lookup(recvRoot)) {
              noteBorrow(borrows, recvRoot, selfMut, env, expr.span);
            }
          }
          const offset = hasSelf ? 1 : 0;
          for (let i = 0; i < expr.args.length; i++) {
            const p = mFn.params[i + offset]!;
            const a = expr.args[i]!;
            if (p.type.kind === "value") {
              const expectedT = ctx.resolveType(p.type.type);
              const aInfo = inferExpr(a, env, ctx, expectedT);
              if (aInfo.isRef) {
                throw new VerificationError(
                  "INV-1",
                  `Cannot pass borrowed reference by value to '${p.name}'`,
                  a.span
                );
              }
              if (!typesEqual(ctx.resolveReturnType(aInfo.type), expectedT, ctx.resolveSize)) {
                throw new VerificationError(
                  "TYPE",
                  `Method '${expr.member}' arg '${p.name}' expects '${formatType(p.type.type)}', got '${formatType(aInfo.type)}'`,
                  a.span
                );
              }
              noteSharedValue(borrows, a, aInfo.type, env);
            } else {
              // Ref parameter (&T or &mut T) in `impl` method call
              const expectedT = ctx.resolveType(p.type.type);
              if (a.kind === "borrow") {
                if (p.type.mut && !a.mut) {
                  throw new VerificationError(
                    "INV-2",
                    `Method '${expr.member}' arg '${p.name}' requires '&mut', got '&'`,
                    a.span
                  );
                }
                if (!p.type.mut && a.mut) {
                  throw new VerificationError(
                    "TYPE",
                    `Method '${expr.member}' arg '${p.name}' takes '&', got '&mut'`,
                    a.span
                  );
                }
                const borrowedType = resolveLValueType(a.target, env, ctx);
                if (a.mut) requireWritable(a.target, env, ctx, "mutably borrow", a.span);
                noteBorrow(borrows, lvalueRootName(a.target), a.mut, env, a.span);
                if (!typesEqual(ctx.resolveType(borrowedType), expectedT, ctx.resolveSize)) {
                  throw new VerificationError(
                    "TYPE",
                    `Method '${expr.member}' arg '${p.name}' expects '${formatType(p.type.type)}', got '${formatType(borrowedType)}'`,
                    a.span
                  );
                }
              } else if (a.kind === "var") {
                const entry = env.lookup(a.name);
                if (!entry || entry.paramType.kind !== "ref") {
                  throw new VerificationError(
                    "TYPE",
                    `Method '${expr.member}' arg '${p.name}' expects a borrow ('&' / '&mut')`,
                    a.span
                  );
                }
                if (p.type.mut && !entry.mutable) {
                  throw new VerificationError(
                    "INV-2",
                    `Cannot pass immutable reference '${a.name}' to '&mut' parameter '${p.name}'`,
                    a.span
                  );
                }
                if (p.type.mut) requireWritable(a, env, ctx, "mutably borrow", a.span);
                noteBorrow(borrows, a.name, p.type.mut, env, a.span);
                if (!typesEqual(ctx.resolveType(entry.paramType.type), expectedT, ctx.resolveSize)) {
                  throw new VerificationError(
                    "TYPE",
                    `Method '${expr.member}' arg '${p.name}' expects '${formatType(p.type.type)}', got '${formatType(entry.paramType.type)}'`,
                    a.span
                  );
                }
              } else {
                throw new VerificationError(
                  "TYPE",
                  `Method '${expr.member}' arg '${p.name}' expects a borrow ('&' / '&mut')`,
                  a.span
                );
              }
            }
          }
          return { type: ctx.resolveReturnType(mFn.returnType), provenanceDepth: 0, isRef: false };
        }
      }

      throw new VerificationError(
        "TYPE",
        `Unknown method '.${expr.member}(...)' on type '${formatType(targetInfo.type)}'`,
        expr.span
      );
    }

    case "index": {
      const targetInfo = inferExpr(expr.target, env, ctx);
      const isStr = targetInfo.type.kind === "prim" && targetInfo.type.name === "string";
      const isJson = targetInfo.type.kind === "prim" && targetInfo.type.name === "Json";
      if (targetInfo.type.kind !== "slice" && targetInfo.type.kind !== "array" && targetInfo.type.kind !== "list" && !isStr && !isJson) {
        throw new VerificationError(
          "TYPE",
          `Cannot index type '${formatType(targetInfo.type)}'`,
          expr.span
        );
      }
      const idxInfo = inferExpr(expr.index, env, ctx, { kind: "prim", name: "i32" });
      if (idxInfo.isRef || !isIntType(idxInfo.type)) {
        throw new VerificationError(
          "TYPE",
          `Index must be an integer type, got '${formatType(idxInfo.type)}'`,
          expr.span
        );
      }
      if (isStr) {
        return { type: { kind: "prim", name: "u8" }, provenanceDepth: 0, isRef: false };
      }
      if (isJson) {
        return { type: { kind: "prim", name: "Json" }, provenanceDepth: 0, isRef: false };
      }
      return { type: (targetInfo.type as { elem: ValueType }).elem, provenanceDepth: 0, isRef: false };
    }

    case "slice_view": {
      const targetInfo = inferExpr(expr.target, env, ctx);
      const isStr = targetInfo.type.kind === "prim" && targetInfo.type.name === "string";
      if (targetInfo.type.kind !== "slice" && targetInfo.type.kind !== "array" && targetInfo.type.kind !== "list" && !isStr) {
        throw new VerificationError(
          "TYPE",
          `Cannot sub-slice type '${formatType(targetInfo.type)}'`,
          expr.span
        );
      }
      const startInfo = inferExpr(expr.start, env, ctx, { kind: "prim", name: "i32" });
      const endInfo = inferExpr(expr.end, env, ctx, { kind: "prim", name: "i32" });
      if (startInfo.isRef || !isIntType(startInfo.type) || endInfo.isRef || !isIntType(endInfo.type)) {
        throw new VerificationError(
          "TYPE",
          `Slice range bounds must be integer types`,
          expr.span
        );
      }
      if (isStr) {
        return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
      }
      // Compute provenance depth:
      // - For a slice, inherit its provenanceDepth
      // - For a stack array variable, use its declDepth so stack-views cannot escape their block!
      let provDepth = targetInfo.provenanceDepth;
      if (targetInfo.type.kind === "array") {
        if (expr.target.kind === "var") {
          const entry = env.lookup(expr.target.name);
          // An array parameter is the caller's array or a copy of it;
          // either may be gone before another parameter is.
          provDepth = entry ? Math.max(entry.declDepth, 1) : env.scopeDepth;
        } else {
          provDepth = env.scopeDepth;
        }
      }
      return {
        type: { kind: "slice", elem: (targetInfo.type as { elem: ValueType }).elem },
        provenanceDepth: provDepth,
        isRef: false,
        listView: targetInfo.type.kind === "list" || targetInfo.listView,
      };
    }

    case "array_lit": {
      if (expr.elements.length === 0) {
        throw new VerificationError("TYPE", "Empty array literal is not allowed", expr.span);
      }
      const expectedElem = expected?.kind === "array" ? expected.elem : undefined;
      const firstInfo = inferExpr(expr.elements[0]!, env, ctx, expectedElem);
      if (firstInfo.isRef || firstInfo.type.kind === "void" || firstInfo.type.kind === "slice" || firstInfo.type.kind === "list" || firstInfo.type.kind === "map" || firstInfo.type.kind === "arena") {
        throw new VerificationError(
          "INV-1",
          `Array literal elements must be value types, got '${formatType(firstInfo.type)}'`,
          expr.span
        );
      }
      for (let i = 1; i < expr.elements.length; i++) {
        const elInfo = inferExpr(expr.elements[i]!, env, ctx, firstInfo.type);
        if (elInfo.isRef || !typesEqual(elInfo.type, firstInfo.type, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Array literal element ${i} has type '${formatType(elInfo.type)}', expected '${formatType(firstInfo.type)}'`,
            expr.span
          );
        }
      }
      return {
        type: { kind: "array", size: expr.elements.length, elem: firstInfo.type },
        provenanceDepth: 0,
        isRef: false,
      };
    }

    case "alloc": {
      const depth = env.lookupArena(expr.arena);
      if (depth === undefined) {
        throw new VerificationError(
          "SCOPE",
          `Unknown or out-of-scope arena '${expr.arena}'`,
          expr.span
        );
      }
      validateValueType(expr.elemType, ctx, expr.span);
      const countInfo = inferExpr(expr.count, env, ctx, { kind: "prim", name: "i32" });
      if (countInfo.isRef || !isIntType(countInfo.type)) {
        throw new VerificationError(
          "TYPE",
          `alloc count must be an integer type, got '${formatType(countInfo.type)}'`,
          expr.span
        );
      }
      return {
        type: { kind: "slice", elem: ctx.resolveValueType(expr.elemType) },
        provenanceDepth: depth,
        isRef: false,
      };
    }

    case "list_new": {
      const depth = env.lookupArena(expr.arena);
      if (depth === undefined) {
        throw new VerificationError(
          "SCOPE",
          `Unknown or out-of-scope arena '${expr.arena}'`,
          expr.span
        );
      }
      validateValueType(expr.elemType, ctx, expr.span);
      if (expr.cap) {
        const capInfo = inferExpr(expr.cap, env, ctx, { kind: "prim", name: "i32" });
        if (capInfo.isRef || !isIntType(capInfo.type)) {
          throw new VerificationError(
            "TYPE",
            `list capacity must be an integer type, got '${formatType(capInfo.type)}'`,
            expr.cap.span
          );
        }
      }
      return {
        type: { kind: "list", elem: ctx.resolveValueType(expr.elemType) },
        provenanceDepth: depth,
        isRef: false,
      };
    }

    case "map_new": {
      const depth = env.lookupArena(expr.arena);
      if (depth === undefined) {
        throw new VerificationError(
          "SCOPE",
          `Unknown or out-of-scope arena '${expr.arena}'`,
          expr.span
        );
      }
      validateValueType(expr.keyType, ctx, expr.span);
      validateValueType(expr.valType, ctx, expr.span);
      if (expr.cap) {
        const capInfo = inferExpr(expr.cap, env, ctx, { kind: "prim", name: "i32" });
        if (capInfo.isRef || !isIntType(capInfo.type)) {
          throw new VerificationError(
            "TYPE",
            `map capacity must be an integer type, got '${formatType(capInfo.type)}'`,
            expr.cap.span
          );
        }
      }
      return {
        type: { kind: "map", key: ctx.resolveValueType(expr.keyType), value: ctx.resolveValueType(expr.valType) },
        provenanceDepth: depth,
        isRef: false,
      };
    }

    case "struct_init": {
      const s = ctx.structs.get(expr.name);
      if (!s) {
        throw new VerificationError("SCOPE", `Unknown struct '${expr.name}'`, expr.span);
      }
      const provided = new Map<string, Expr>();
      for (const f of expr.fields) {
        if (provided.has(f.name)) {
          throw new VerificationError(
            "TYPE",
            `Duplicate field '${f.name}' in '${expr.name}' initializer`,
            expr.span
          );
        }
        provided.set(f.name, f.value);
      }
      const allFields = allStructFields(s, ctx);
      for (const declField of allFields) {
        const valExpr = provided.get(declField.name) ?? declField.defaultValue;
        const resolvedFieldType = ctx.resolveType(declField.type);
        if (!valExpr) {
          // Deterministic zero-value default for primitives, arrays, structs, enums, and Option<T>
          let hasZeroDefault =
            resolvedFieldType.kind === "prim" ||
            resolvedFieldType.kind === "array" ||
            (resolvedFieldType.kind === "named" &&
              (ctx.structs.has(resolvedFieldType.name) || ctx.enums.has(resolvedFieldType.name)));
          if (!hasZeroDefault && resolvedFieldType.kind === "named") {
            const u = ctx.unions.get(resolvedFieldType.name);
            if (u && u.variants.some((v) => v.name === "None" && !v.payload)) {
              hasZeroDefault = true;
            }
          }
          if (!hasZeroDefault) {
            throw new VerificationError(
              "INV-5",
              `Missing initializer for field '${declField.name}' in struct '${expr.name}'`,
              expr.span
            );
          }
          continue;
        }
        const valInfo = inferExpr(valExpr, env, ctx, resolvedFieldType);
        if (valInfo.isRef) {
          throw new VerificationError(
            "INV-1",
            `Cannot store borrowed reference in struct field '${declField.name}'`,
            expr.span
          );
        }
        if (!typesEqual(ctx.resolveReturnType(valInfo.type), resolvedFieldType, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Field '${declField.name}' of '${expr.name}' expects '${formatType(declField.type)}', got '${formatType(valInfo.type)}'`,
            expr.span
          );
        }
      }
      for (const name of provided.keys()) {
        if (!allFields.some((f) => f.name === name)) {
          throw new VerificationError(
            "TYPE",
            `Unknown field '${name}' in '${expr.name}' initializer`,
            expr.span
          );
        }
      }
      return { type: { kind: "named", name: expr.name }, provenanceDepth: 0, isRef: false };
    }

    case "json_obj": {
      const seen = new Set<string>();
      for (const f of expr.fields) {
        if (seen.has(f.name)) {
          throw new VerificationError("TYPE", `Duplicate field '${f.name}' in json object`, expr.span);
        }
        seen.add(f.name);
        const fInfo = inferExpr(f.value, env, ctx);
        if (fInfo.type.kind === "void" || fInfo.type.kind === "arena") {
          throw new VerificationError(
            "TYPE",
            `Cannot serialize '${formatType(fInfo.type)}' in json field '${f.name}'`,
            expr.span
          );
        }
      }
      return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
    }

    case "json_encode": {
      const valInfo = inferExpr(expr.value, env, ctx);
      if (valInfo.type.kind === "void" || valInfo.type.kind === "arena") {
        throw new VerificationError(
          "TYPE",
          `Cannot serialize '${formatType(valInfo.type)}' to JSON`,
          expr.span
        );
      }
      return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
    }

    case "json_parse": {
      validateValueType(expr.targetType, ctx, expr.span);
      if (expr.fallible && expr.resultType) {
        validateValueType(expr.resultType, ctx, expr.span);
      }
      const srcInfo = inferExpr(expr.source, env, ctx, { kind: "prim", name: "string" });
      if (srcInfo.isRef || !typesEqual(srcInfo.type, { kind: "prim", name: "string" })) {
        throw new VerificationError(
          "TYPE",
          `'${expr.fallible ? "json_try_parse" : "json_parse"}' expects a 'string' argument, got '${formatType(srcInfo.type)}'`,
          expr.span
        );
      }
      return {
        type: ctx.resolveValueType(expr.fallible && expr.resultType ? expr.resultType : expr.targetType),
        provenanceDepth: 0,
        isRef: false,
      };
    }

    case "try": {
      const innerInfo = inferExpr(expr.expr, env, ctx);
      if (innerInfo.type.kind !== "named") {
        throw new VerificationError(
          "TYPE",
          `Operator '?' requires a Result/Option union type, got '${formatType(innerInfo.type)}'`,
          expr.span
        );
      }
      const uDecl = ctx.unions.get(innerInfo.type.name);
      const okVar = uDecl?.variants.find((v) => v.name === "Ok" || v.name === "Some");
      const errVar = uDecl?.variants.find((v) => v.name === "Err" || v.name === "None");
      if (!uDecl || !okVar || !errVar) {
        throw new VerificationError(
          "TYPE",
          `Operator '?' requires a union with Ok/Err or Some/None variants, got '${innerInfo.type.name}'`,
          expr.span
        );
      }
      const fnRet = ctx.resolveReturnType(ctx.currentReturnType);
      if (fnRet.kind !== "named" || !ctx.unions.has(fnRet.name)) {
        throw new VerificationError(
          "TYPE",
          `Operator '?' can only be used inside a function returning a Result/Option union (current return type: '${formatType(ctx.currentReturnType)}')`,
          expr.span
        );
      }
      const retUnion = ctx.unions.get(fnRet.name)!;
      const retErr = retUnion.variants.find((v) => v.name === errVar.name);
      if (!retErr) {
        throw new VerificationError(
          "TYPE",
          `Enclosing function return union '${fnRet.name}' has no '${errVar.name}' variant for '?' propagation`,
          expr.span
        );
      }
      if (errVar.payload && retErr.payload) {
        const e1 = ctx.resolveType(errVar.payload);
        const e2 = ctx.resolveType(retErr.payload);
        if (!typesEqual(e1, e2, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Error type mismatch in '?': expression has '${formatType(e1)}' but function returns '${formatType(e2)}'`,
            expr.span
          );
        }
      }
      const okType: ReturnType = okVar.payload ? ctx.resolveType(okVar.payload) : { kind: "void" };
      return { type: okType, provenanceDepth: 0, isRef: false };
    }

    case "coalesce": {
      const leftInfo = inferExpr(expr.left, env, ctx);
      if (leftInfo.type.kind === "prim" && leftInfo.type.name === "Json") {
        const rightInfo = inferExpr(expr.right, env, ctx);
        if (
          rightInfo.type.kind === "prim" &&
          (rightInfo.type.name === "string" || rightInfo.type.name === "bool" || isIntType(rightInfo.type))
        ) {
          return { type: rightInfo.type, provenanceDepth: 0, isRef: false };
        }
        throw new VerificationError(
          "TYPE",
          `Operator '??' on Json expects a string, integer, or bool fallback, got '${formatType(rightInfo.type)}'`,
          expr.span
        );
      }
      if (leftInfo.type.kind === "named") {
        const u = ctx.unions.get(leftInfo.type.name);
        if (u) {
          const okVar =
            u.variants.find((v) => v.name === "Some" && v.payload) ??
            u.variants.find((v) => v.name === "Ok" && v.payload);
          if (okVar && okVar.payload) {
            const innerType = ctx.resolveType(okVar.payload);
            const rightInfo = inferExpr(expr.right, env, ctx, innerType);
            if (!typesEqual(rightInfo.type, innerType, ctx.resolveSize)) {
              throw new VerificationError(
                "TYPE",
                `Operator '??' fallback type mismatch: expected '${formatType(innerType)}', got '${formatType(rightInfo.type)}'`,
                expr.span
              );
            }
            return { type: innerType, provenanceDepth: 0, isRef: false };
          }
        }
      }
      throw new VerificationError(
        "TYPE",
        `Operator '??' requires a 'Json', 'Option<T>', or 'Result<T, E>' left-hand side, got '${formatType(leftInfo.type)}'`,
        expr.span
      );
    }

    case "embed": {
      return { type: { kind: "prim", name: "string" }, provenanceDepth: 0, isRef: false };
    }

    case "array_zero": {
      const resolvedSize = ctx.resolveSize(expr.size);
      if (resolvedSize === undefined || resolvedSize <= 0) {
        throw new VerificationError("TYPE", `Array size '${expr.size}' must be a positive integer constant`, expr.span);
      }
      validateValueType(expr.elemType, ctx, expr.span);
      return {
        type: { kind: "array", size: expr.size, elem: ctx.resolveValueType(expr.elemType) },
        provenanceDepth: 0,
        isRef: false,
      };
    }

    case "match_expr": {
      if (expr.arms.length === 0) {
        throw new VerificationError("INV-5", `Match expression must have at least one arm`, expr.span);
      }
      const subjInfo = inferExpr(expr.subject, env, ctx);
      const subjType = ctx.resolveReturnType(subjInfo.type);
      const isPrim = subjType.kind === "prim" && (isIntType(subjType) || subjType.name === "string" || subjType.name === "bool");
      const enumDecl = subjType.kind === "named" ? ctx.enums.get(subjType.name) : undefined;
      const unionDecl = subjType.kind === "named" ? ctx.unions.get(subjType.name) : undefined;
      if (!isPrim && !enumDecl && !unionDecl) {
        throw new VerificationError("TYPE", `Cannot match on type '${formatType(subjType)}'`, expr.span);
      }
      let hasDefault = false;
      let seenDefault = false;
      const covered = new Set<string>();
      let resultType: ReturnType | undefined;
      for (const arm of expr.arms) {
        env.pushScope();
        try {
          if (arm.kind === "default") {
            hasDefault = true;
          } else if (unionDecl && arm.variant) {
            const vDecl = unionDecl.variants.find((v) => v.name === arm.variant);
            if (!vDecl) {
              throw new VerificationError("TYPE", `Union '${unionDecl.name}' has no variant '${arm.variant}'`, arm.span);
            }
            if (arm.binding && vDecl.payload) {
              const pType = ctx.resolveType(vDecl.payload);
              env.declare(arm.binding, {
                paramType: { kind: "value", type: pType },
                mutable: false,
                declDepth: env.scopeDepth,
                provenanceDepth: 0,
              }, arm.span);
            }
          } else if (enumDecl && arm.variant) {
            if (!enumDecl.variants.some((v) => v.name === arm.variant)) {
              throw new VerificationError("TYPE", `Enum '${enumDecl.name}' has no variant '${arm.variant}'`, arm.span);
            }
          } else if (isPrim && subjType.kind === "prim" && arm.literal) {
            const lit = arm.literal;
            const matchesType =
              (lit.kind === "int" && isIntType(subjType)) ||
              (lit.kind === "char" && subjType.name === "u8") ||
              (lit.kind === "string" && subjType.name === "string") ||
              (lit.kind === "bool" && subjType.name === "bool");
            if (!matchesType) {
              throw new VerificationError(
                "TYPE",
                `Match case literal '${lit.kind}' does not match subject type '${formatType(subjType)}'`,
                arm.span
              );
            }
          } else {
            throw new VerificationError(
              "TYPE",
              `Match arm does not fit subject type '${formatType(subjType)}'`,
              arm.span
            );
          }
          if (arm.kind !== "default" && !arm.guard) {
            const key = arm.variant ?? `${arm.literal!.kind}:${String(arm.literal!.value)}`;
            if (covered.has(key)) {
              throw new VerificationError(
                "INV-5",
                `Duplicate match case '${arm.variant ?? String(arm.literal!.value)}'`,
                arm.span
              );
            }
            covered.add(key);
          } else if (arm.kind === "default" && seenDefault) {
            throw new VerificationError("INV-5", "Duplicate 'default' arm in match", arm.span);
          }
          if (arm.kind === "default") seenDefault = true;
          if (arm.guard) {
            const gInfo = inferExpr(arm.guard, env, ctx, { kind: "prim", name: "bool" });
            if (gInfo.isRef || !typesEqual(gInfo.type, { kind: "prim", name: "bool" })) {
              throw new VerificationError("TYPE", `Match guard must be 'bool', got '${formatType(gInfo.type)}'`, arm.guard.span);
            }
          }
          const valInfo = inferExpr(arm.value, env, ctx, resultType ?? expected);
          const vt = ctx.resolveReturnType(valInfo.type);
          if (!resultType) {
            resultType = vt;
          } else if (!typesEqual(resultType, vt, ctx.resolveSize)) {
            throw new VerificationError(
              "TYPE",
              `Match expression arm type mismatch: expected '${formatType(resultType)}', got '${formatType(vt)}'`,
              arm.span
            );
          }
        } finally {
          env.popScope();
        }
      }
      if (!hasDefault) {
        const boolComplete =
          subjType.kind === "prim" && subjType.name === "bool" && covered.has("bool:true") && covered.has("bool:false");
        if (isPrim && !boolComplete) {
          throw new VerificationError("INV-5", `Non-exhaustive match expression on '${formatType(subjType)}': add a 'default => ...' arm`, expr.span);
        }
        if (enumDecl && enumDecl.variants.some((v) => !covered.has(v.name))) {
          throw new VerificationError("INV-5", `Non-exhaustive match expression on enum '${enumDecl.name}'`, expr.span);
        }
        if (unionDecl && unionDecl.variants.some((v) => !covered.has(v.name))) {
          throw new VerificationError("INV-5", `Non-exhaustive match expression on union '${unionDecl.name}'`, expr.span);
        }
      }
      return { type: resultType!, provenanceDepth: 0, isRef: false };
    }

    case "tagged_template": {
      const fn = ctx.funcs.get(expr.tag);
      if (!fn) {
        throw new VerificationError("SCOPE", `Unknown template tag function '${expr.tag}'`, expr.span);
      }
      if (fn.params.length !== 2) {
        throw new VerificationError(
          "TYPE",
          `Template tag '${expr.tag}' must take 2 parameters (parts: string[], values: Json[]), got ${fn.params.length}`,
          expr.span
        );
      }
      const p0 = ctx.resolveType(fn.params[0]!.type.type);
      const p1 = ctx.resolveType(fn.params[1]!.type.type);
      const isStrSlice = p0.kind === "slice" && p0.elem.kind === "prim" && p0.elem.name === "string";
      const isJsonSlice = p1.kind === "slice" && p1.elem.kind === "prim" && (p1.elem.name === "Json" || p1.elem.name === "string");
      if (!isStrSlice || !isJsonSlice) {
        throw new VerificationError(
          "TYPE",
          `Template tag '${expr.tag}' must have signature (parts: string[], values: Json[]), got (${formatType(p0)}, ${formatType(p1)})`,
          expr.span
        );
      }
      for (const v of expr.values) {
        const vInfo = inferExpr(v, env, ctx);
        if (vInfo.type.kind === "void") {
          throw new VerificationError("TYPE", `Cannot interpolate 'void' inside tagged template '${expr.tag}'`, v.span);
        }
      }
      return { type: ctx.resolveReturnType(fn.returnType), provenanceDepth: 0, isRef: false };
    }

    case "call": {
      if (expr.func === "clamp") {
        if (expr.args.length !== 3) {
          throw new VerificationError("TYPE", `clamp(val, lo, hi) expects 3 arguments, got ${expr.args.length}`, expr.span);
        }
        const vInfo = inferExpr(expr.args[0]!, env, ctx, expected);
        const loInfo = inferExpr(expr.args[1]!, env, ctx, vInfo.type);
        const hiInfo = inferExpr(expr.args[2]!, env, ctx, vInfo.type);
        if (!isNumericType(vInfo.type) || !typesEqual(vInfo.type, loInfo.type) || !typesEqual(vInfo.type, hiInfo.type)) {
          throw new VerificationError(
            "TYPE",
            `clamp(val, lo, hi) requires matching numeric types, got (${formatType(vInfo.type)}, ${formatType(loInfo.type)}, ${formatType(hiInfo.type)})`,
            expr.span
          );
        }
        return { type: vInfo.type, provenanceDepth: 0, isRef: false };
      }

      if (expr.func === "json_from") {
        if (expr.args.length !== 1) {
          throw new VerificationError("TYPE", `'json_from' expects 1 string argument`, expr.span);
        }
        const a0 = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "string" });
        if (!typesEqual(a0.type, { kind: "prim", name: "string" })) {
          throw new VerificationError("TYPE", `'json_from' expects 'string', got '${formatType(a0.type)}'`, expr.span);
        }
        return { type: { kind: "prim", name: "Json" }, provenanceDepth: 0, isRef: false };
      }
      // Built-in isolate primitives: spawn, send, after, self_handle, stop_isolates, run_isolates
      if (expr.func === "spawn") {
        if (expr.args.length !== 1 || expr.args[0]!.kind !== "var") {
          throw new VerificationError(
            "TYPE",
            `'spawn' expects 1 isolate name argument (e.g. spawn(Worker))`,
            expr.span
          );
        }
        const isoName = expr.args[0]!.name;
        if (!ctx.isolates.has(isoName)) {
          throw new VerificationError("SCOPE", `Unknown isolate '${isoName}'`, expr.args[0]!.span);
        }
        return { type: { kind: "handle", isolate: isoName }, provenanceDepth: 0, isRef: false };
      }

      if (expr.func === "send") {
        if (expr.args.length !== 2) {
          throw new VerificationError(
            "TYPE",
            `'send' expects 2 arguments (target: Handle<T> | i64, message: M), got ${expr.args.length}`,
            expr.span
          );
        }
        const targetInfo = inferExpr(expr.args[0]!, env, ctx);
        const isTypedHandle = targetInfo.type.kind === "handle";
        const isRawHandle = typesEqual(targetInfo.type, { kind: "prim", name: "i64" });
        if (targetInfo.isRef || (!isTypedHandle && !isRawHandle)) {
          throw new VerificationError(
            "TYPE",
            `'send' target must be 'Handle<Isolate>' or 'i64', got '${formatType(targetInfo.type)}'`,
            expr.args[0]!.span
          );
        }

        let expectedMsgType: ValueType | undefined;
        let targetIsoName: string | undefined;
        if (isTypedHandle) {
          targetIsoName = (targetInfo.type as { kind: "handle"; isolate: string }).isolate;
          const targetIso = ctx.isolates.get(targetIsoName);
          if (!targetIso?.msgType) {
            throw new VerificationError(
              "TYPE",
              `Isolate '${targetIsoName}' has no 'on (msg: T)' handler to receive messages`,
              expr.span
            );
          }
          expectedMsgType = ctx.resolveValueType(targetIso.msgType);
        }

        const msgInfo = inferExpr(expr.args[1]!, env, ctx, expectedMsgType);
        if (msgInfo.isRef || msgInfo.type.kind === "slice" || msgInfo.type.kind === "list" || msgInfo.type.kind === "map" || msgInfo.type.kind === "arena" || msgInfo.type.kind === "void") {
          throw new VerificationError(
            "INV-1",
            `Cannot send '${formatType(msgInfo.type)}' across isolate boundary (must be a pure value)`,
            expr.args[1]!.span
          );
        }
        if (holdsStrings(msgInfo.type, ctx)) {
          throw new VerificationError(
            "INV-1",
            `Cannot send '${formatType(msgInfo.type)}' across isolate boundary: it holds a string, which lives in the sender's scratch memory`,
            expr.args[1]!.span
          );
        }
        if (!expectedMsgType) {
          // An `i64` target names no isolate, so the message must at least
          // be one that some isolate receives.
          const sent = ctx.resolveReturnType(msgInfo.type);
          const received = [...ctx.isolates.values()].some(
            (iso) => iso.msgType && typesEqual(ctx.resolveValueType(iso.msgType), sent, ctx.resolveSize)
          );
          if (!received) {
            throw new VerificationError(
              "TYPE",
              `Cannot send '${formatType(msgInfo.type)}': no isolate has an 'on' handler for it`,
              expr.args[1]!.span
            );
          }
        }
        if (expectedMsgType && !typesEqual(ctx.resolveReturnType(msgInfo.type), expectedMsgType, ctx.resolveSize)) {
          throw new VerificationError(
            "TYPE",
            `Cannot send '${formatType(msgInfo.type)}' to Handle<${targetIsoName}> (expected '${formatType(expectedMsgType)}')`,
            expr.args[1]!.span
          );
        }
        return { type: { kind: "prim", name: "i32" }, provenanceDepth: 0, isRef: false };
      }

      if (expr.func === "after") {
        if (expr.args.length !== 2) {
          throw new VerificationError(
            "TYPE",
            `'after' expects 2 arguments (delay_ms: i32, tag: i32), got ${expr.args.length}`,
            expr.span
          );
        }
        const delayInfo = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "i32" });
        const tagInfo = inferExpr(expr.args[1]!, env, ctx, { kind: "prim", name: "i32" });
        if (delayInfo.isRef || !isIntType(delayInfo.type)) {
          throw new VerificationError("TYPE", `'after' delay_ms must be an integer`, expr.args[0]!.span);
        }
        if (tagInfo.isRef || !isIntType(tagInfo.type)) {
          throw new VerificationError("TYPE", `'after' tag must be an integer`, expr.args[1]!.span);
        }
        return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
      }

      if (expr.func === "self_handle") {
        if (expr.args.length !== 0) {
          throw new VerificationError("TYPE", `'self_handle' takes 0 arguments`, expr.span);
        }
        return { type: { kind: "prim", name: "i64" }, provenanceDepth: 0, isRef: false };
      }

      if (expr.func === "stop_isolates") {
        if (expr.args.length !== 0) {
          throw new VerificationError("TYPE", `'stop_isolates' takes 0 arguments`, expr.span);
        }
        return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
      }

      if (expr.func === "run_isolates") {
        if (expr.args.length !== 2 || expr.args[1]!.kind !== "var") {
          throw new VerificationError(
            "TYPE",
            `'run_isolates' expects (shards: i32, RootIsolate)`,
            expr.span
          );
        }
        const shardInfo = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "i32" });
        if (shardInfo.isRef || !isIntType(shardInfo.type)) {
          throw new VerificationError(
            "TYPE",
            `'run_isolates' shard count must be an integer, got '${formatType(shardInfo.type)}'`,
            expr.args[0]!.span
          );
        }
        const rootName = expr.args[1]!.name;
        if (!ctx.isolates.has(rootName)) {
          throw new VerificationError("SCOPE", `Unknown root isolate '${rootName}'`, expr.args[1]!.span);
        }
        return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
      }

      // Built-in assert(cond: bool, msg?: string): void
      if (expr.func === "assert") {
        if (expr.args.length < 1 || expr.args.length > 2) {
          throw new VerificationError(
            "TYPE",
            `'assert' expects 1 or 2 arguments (cond: bool, msg?: string), got ${expr.args.length}`,
            expr.span
          );
        }
        const condInfo = inferExpr(expr.args[0]!, env, ctx, { kind: "prim", name: "bool" });
        if (condInfo.isRef || !typesEqual(condInfo.type, { kind: "prim", name: "bool" })) {
          throw new VerificationError(
            "TYPE",
            `'assert' condition must be 'bool', got '${formatType(condInfo.type)}'`,
            expr.span
          );
        }
        if (expr.args.length === 2) {
          const msgInfo = inferExpr(expr.args[1]!, env, ctx, { kind: "prim", name: "string" });
          if (msgInfo.isRef || !typesEqual(msgInfo.type, { kind: "prim", name: "string" })) {
            throw new VerificationError(
              "TYPE",
              `'assert' message must be 'string', got '${formatType(msgInfo.type)}'`,
              expr.span
            );
          }
        }
        return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
      }

      // Built-in print / println
      if (BUILTIN_PRINT_FUNCS.has(expr.func)) {
        for (const arg of expr.args) {
          const argInfo = inferExpr(arg, env, ctx);
          if (argInfo.isRef || argInfo.type.kind === "void") {
            throw new VerificationError(
              "TYPE",
              `Invalid argument to '${expr.func}'`,
              arg.span
            );
          }
        }
        return { type: { kind: "void" }, provenanceDepth: 0, isRef: false };
      }

      let targetFn = ctx.funcs.get(expr.func);
      if (!targetFn) {
        // Check if calling through a function pointer variable/parameter
        const localVar = env.lookup(expr.func);
        if (localVar && localVar.paramType.type.kind === "fn") {
          const fnT = localVar.paramType.type;
          targetFn = {
            params: fnT.params.map((pt, i) => ({
              name: `arg${i}`,
              type: { kind: "value", type: pt },
            })),
            returnType: fnT.returnType,
          };
        }
      }
      if (!targetFn) {
        throw new VerificationError("SCOPE", `Unknown function '${expr.func}'`, expr.span);
      }
      if (expr.args.length !== targetFn.params.length) {
        throw new VerificationError(
          "TYPE",
          `Function '${expr.func}' expects ${targetFn.params.length} args, got ${expr.args.length}`,
          expr.span
        );
      }

      // INV-3: Aliasing XOR Mutability within a single call frame
      const activeBorrows: Borrows = new Map();

      for (let idx = 0; idx < expr.args.length; idx++) {
        const arg = expr.args[idx]!;
        const expectedParam = targetFn.params[idx]!;

        if (arg.kind === "borrow") {
          const rootName = lvalueRootName(arg.target);
          // Support borrowing an active `arena` block as `&mut Arena`
          const arenaDepth = arg.target.kind === "var" ? env.lookupArena(rootName) : undefined;
          const varEntry = env.lookup(rootName);
          if (!varEntry && arenaDepth !== undefined) {
            if (!arg.mut || expectedParam.type.kind !== "ref" || !expectedParam.type.mut || expectedParam.type.type.kind !== "arena") {
              throw new VerificationError(
                "TYPE",
                `Arena '${rootName}' can only be passed as '&mut Arena'`,
                arg.span
              );
            }
            const existing = activeBorrows.get(rootName);
            if (existing) {
              throw new VerificationError(
                "INV-3",
                `Aliasing violation: arena '${rootName}' cannot be borrowed multiple times in the same call`,
                arg.span
              );
            }
            activeBorrows.set(rootName, "mut");
            continue;
          }
          if (!varEntry) {
            if (ctx.consts.has(rootName)) {
              throw new VerificationError(
                "INV-2",
                `Cannot borrow constant '${rootName}'`,
                arg.span
              );
            }
            throw new VerificationError(
              "SCOPE",
              `Undefined variable '${rootName}'`,
              arg.span
            );
          }

          // INV-2, INV-3, INV-4: the root must be writable here.
          if (arg.mut) requireWritable(arg.target, env, ctx, "mutably borrow", arg.span);

          // INV-3: Single writer check on root binding
          noteBorrow(activeBorrows, rootName, arg.mut, env, arg.span);

          if (expectedParam.type.kind !== "ref") {
            throw new VerificationError(
              "TYPE",
              `Parameter '${expectedParam.name}' of '${expr.func}' expects value '${formatParamType(expectedParam.type)}', not a borrow`,
              arg.span
            );
          }
          if (expectedParam.type.mut !== arg.mut) {
            throw new VerificationError(
              "TYPE",
              `Borrow mutability mismatch for parameter '${expectedParam.name}' of '${expr.func}': expected '${formatParamType(expectedParam.type)}'`,
              arg.span
            );
          }
          const borrowedType = resolveLValueType(arg.target, env, ctx);
          const expectedResolved = ctx.resolveType(expectedParam.type.type);
          if (!typesEqual(ctx.resolveType(borrowedType), expectedResolved, ctx.resolveSize)) {
            throw new VerificationError(
              "TYPE",
              `Borrow type mismatch for parameter '${expectedParam.name}' of '${expr.func}': expected '${formatType(expectedParam.type.type)}', got '${formatType(borrowedType)}'`,
              arg.span
            );
          }
        } else {
          if (expectedParam.type.kind === "ref") {
            // Auto-reborrow: allow passing an existing `&T` / `&mut T` parameter directly
            if (arg.kind === "var") {
              const varEntry = env.lookup(arg.name);
              if (varEntry && varEntry.paramType.kind === "ref") {
                if (expectedParam.type.mut && !varEntry.mutable) {
                  throw new VerificationError(
                    "INV-2",
                    `Cannot pass immutable reference '${arg.name}' as '&mut' to '${expectedParam.name}'`,
                    arg.span
                  );
                }
                if (expectedParam.type.mut) requireWritable(arg, env, ctx, "mutably borrow", arg.span);
                noteBorrow(activeBorrows, arg.name, expectedParam.type.mut, env, arg.span);
                const actualResolved = ctx.resolveType(varEntry.paramType.type);
                const expectedResolved = ctx.resolveType(expectedParam.type.type);
                if (!typesEqual(actualResolved, expectedResolved, ctx.resolveSize)) {
                  throw new VerificationError(
                    "TYPE",
                    `Reference type mismatch for '${expectedParam.name}' of '${expr.func}': expected '${formatType(expectedParam.type.type)}', got '${formatType(varEntry.paramType.type)}'`,
                    arg.span
                  );
                }
                continue;
              }
            }
            throw new VerificationError(
              "TYPE",
              `Parameter '${expectedParam.name}' of '${expr.func}' expects reference '${formatParamType(expectedParam.type)}'`,
              arg.span
            );
          }
          const expectedResolved = ctx.resolveType(expectedParam.type.type);
          const argInfo = inferExpr(arg, env, ctx, expectedResolved);
          if (argInfo.isRef) {
            throw new VerificationError(
              "INV-1",
              `Cannot pass borrowed reference by value to '${expectedParam.name}'`,
              arg.span
            );
          }
          if (!typesEqual(ctx.resolveReturnType(argInfo.type), expectedResolved, ctx.resolveSize)) {
            throw new VerificationError(
              "TYPE",
              `Argument type mismatch for '${expectedParam.name}' of '${expr.func}': expected '${formatType(expectedParam.type.type)}', got '${formatType(argInfo.type)}'`,
              arg.span
            );
          }
          noteSharedValue(activeBorrows, arg, argInfo.type, env);
        }
      }

      return { type: ctx.resolveReturnType(targetFn.returnType), provenanceDepth: 0, isRef: false };
    }
  }
}
