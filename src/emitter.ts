import type {
  EnumDecl,
  Expr,
  FuncDecl,
  IsolateDecl,
  LValue,
  ParamType,
  Program,
  ReturnType,
  Stmt,
  StructDecl,
  TideType,
  UnionDecl,
  ValueType,
} from "./ast";
import { holds, scanLoop, type Shapes } from "./scratch";

// ============================================================================
// Tide — Deterministic Odin Code Emitter
// ============================================================================

export interface EmitOdinOptions {
  testMode?: boolean;
  testFilter?: string;
}

interface GlobalCtx {
  structs: Map<string, StructDecl>;
  enums: Map<string, EnumDecl>;
  unions: Map<string, UnionDecl>;
  consts: Map<string, TideType>;
  funcReturnTypes: Map<string, ReturnType>;
  funcParams: Map<string, ParamType[]>;
  odinExternCalls: Map<string, string>; // Tide local name -> "_odin_pkg.sym"
  testMode?: boolean;
  extraJsonHelpers: string[];
  emittedJsonDecoders: Set<string>;
  // Scratch release in loops (see src/scratch.ts and runtime/tidestr).
  shapes: Shapes;
  loopCounter: { n: number };
  // Types that need a procedure walking their strings.
  walkers: Set<string>;
  // Functions that may send a message to an isolate. Unset when the
  // program has no isolates.
  maySend?: Set<string>;
  usesScratch: boolean;
}

interface ScopeVar {
  type?: TideType;
  mutable: boolean;
  // A `&mut` parameter: the Odin name is already a pointer.
  ref: boolean;
}

interface LoopPlan {
  id: number;
  roots: { name: string; type: TideType; ref: boolean }[];
  label: boolean;
  flag: boolean;
}

interface EmitCtx {
  global: GlobalCtx;
  refParams: Map<string, TideType>;
  varTypes: Map<string, TideType>;
  arenaParams: Set<string>;
  localArenas: Set<string>;
  currentReturnType?: ReturnType;
  tryCounter?: { n: number };
  // The mutable variables in scope, innermost block last. Unset where
  // loops must not release scratch (the body of a `parallel for`).
  scopes?: Map<string, ScopeVar>[];
  // The loops around the statement being emitted, innermost last.
  loops?: (LoopPlan | undefined)[];
}

interface ProgramUsage {
  usesArena: boolean;
  usesPool: boolean;
  usesErgJson: boolean;
  usesErgStr: boolean;
  usesFmt: boolean;
  usesJsonEncode: boolean;
  usesJsonParse: boolean;
  usesParallel: boolean;
  calledFuncs: Set<string>;
}

function scanProgramUsage(prog: Program, includeTests = false): ProgramUsage {
  const hasJsonType = (t: TideType | ReturnType | undefined): boolean =>
    Boolean(t && t.kind === "prim" && t.name === "Json");

  const u: ProgramUsage = {
    usesArena: prog.functions.some((f) => f.params.some((p) => p.type.type.kind === "arena")),
    usesPool: false,
    usesErgJson:
      prog.functions.some((f) => hasJsonType(f.returnType) || f.params.some((p) => hasJsonType(p.type.type))) ||
      prog.structs.some((s) => s.fields.some((f) => hasJsonType(f.type))),
    usesErgStr: false,
    usesFmt: false,
    usesJsonEncode: false,
    usesJsonParse: false,
    usesParallel: false,
    calledFuncs: new Set<string>(),
  };

  const scanExpr = (e: Expr): void => {
    switch (e.kind) {
      case "call":
        u.calledFuncs.add(e.func);
        if (e.func === "print" || e.func === "println") u.usesFmt = true;
        if (e.func === "json_from") u.usesErgJson = true;
        for (const a of e.args) scanExpr(a);
        break;
      case "member_call":
        if (BUILTIN_STR_METHODS.has(e.member)) u.usesErgStr = true;
        scanExpr(e.target);
        for (const a of e.args) scanExpr(a);
        break;
      case "interp":
        u.usesFmt = true;
        for (const p of e.parts) if (typeof p !== "string") scanExpr(p);
        break;
      case "tagged_template":
        u.calledFuncs.add(e.tag);
        if (e.values.length > 0) u.usesJsonEncode = true;
        for (const v of e.values) scanExpr(v);
        break;
      case "json_obj":
        u.usesJsonEncode = true;
        for (const f of e.fields) scanExpr(f.value);
        break;
      case "json_encode":
        u.usesJsonEncode = true;
        scanExpr(e.value);
        break;
      case "json_parse":
        u.usesJsonParse = true;
        scanExpr(e.source);
        break;
      case "coalesce":
        u.usesErgJson = true;
        scanExpr(e.left);
        scanExpr(e.right);
        break;
      case "cast":
        if (hasJsonType(e.targetType)) u.usesErgJson = true;
        scanExpr(e.expr);
        break;
      case "unary":
        scanExpr(e.operand);
        break;
      case "binary":
        scanExpr(e.left);
        scanExpr(e.right);
        break;
      case "try":
        scanExpr(e.expr);
        break;
      case "field":
        scanExpr(e.target);
        break;
      case "index":
        scanExpr(e.target);
        scanExpr(e.index);
        break;
      case "slice_view":
        scanExpr(e.target);
        scanExpr(e.start);
        scanExpr(e.end);
        break;
      case "array_lit":
        for (const el of e.elements) scanExpr(el);
        break;
      case "alloc":
        scanExpr(e.count);
        break;
      case "list_new":
      case "map_new":
        if (e.cap) scanExpr(e.cap);
        break;
      case "struct_init":
        for (const f of e.fields) scanExpr(f.value);
        break;
      case "match_expr":
        scanExpr(e.subject);
        for (const a of e.arms) scanExpr(a.value);
        break;
    }
  };

  const scanStmts = (stmts: Stmt[]): void => {
    for (const s of stmts) {
      switch (s.kind) {
        case "var":
          if (hasJsonType(s.type)) u.usesErgJson = true;
          scanExpr(s.init);
          break;
        case "assign":
          scanExpr(s.value);
          break;
        case "if":
          scanExpr(s.cond);
          scanStmts(s.thenBranch);
          if (s.elseBranch) scanStmts(s.elseBranch);
          break;
        case "while":
          scanExpr(s.cond);
          scanStmts(s.body);
          break;
        case "for":
          scanExpr(s.init.init);
          scanExpr(s.cond);
          scanExpr(s.step.value);
          scanStmts(s.body);
          break;
        case "for_of":
          if (s.parallel) u.usesParallel = true;
          scanExpr(s.iterable);
          scanStmts(s.body);
          break;
        case "match":
          scanExpr(s.subject);
          for (const a of s.arms) scanStmts(a.body);
          break;
        case "arena":
          if (s.reclaimable) {
            u.usesPool = true;
          } else {
            u.usesArena = true;
          }
          scanStmts(s.body);
          break;
        case "defer":
          scanStmts(s.body);
          break;
        case "parallel":
          u.usesParallel = true;
          for (const t of s.tasks) scanExpr(t);
          break;
        case "return":
          if (s.value) scanExpr(s.value);
          break;
        case "discard":
        case "expr":
          scanExpr(s.expr);
          break;
      }
    }
  };

  for (const body of allBodies(prog, includeTests)) scanStmts(body);
  if (u.usesErgStr) u.usesFmt = true;
  return u;
}

function computeReachableProgram(prog: Program): Program {
  const hasMain = prog.functions.some((f) => f.name === "main");
  if (!hasMain) return prog;

  const fnMap = new Map<string, FuncDecl>();
  const methodBySuffix = new Map<string, string[]>();
  for (const fn of prog.functions) {
    fnMap.set(fn.name, fn);
    const dunder = fn.name.lastIndexOf("__");
    if (dunder > 0) {
      const m = fn.name.slice(dunder + 2);
      const list = methodBySuffix.get(m);
      if (list) list.push(fn.name);
      else methodBySuffix.set(m, [fn.name]);
    }
  }

  const reachable = new Set<string>(["main"]);
  const queue: Stmt[][] = [];
  const enqueueFn = (name: string) => {
    if (reachable.has(name)) return;
    const f = fnMap.get(name);
    if (!f) return;
    reachable.add(name);
    queue.push(f.body);
  };

  queue.push(fnMap.get("main")!.body);
  for (const iso of prog.isolates ?? []) {
    if (iso.initBody) queue.push(iso.initBody);
    if (iso.onBody) queue.push(iso.onBody);
    if (iso.timerBody) queue.push(iso.timerBody);
  }
  for (const t of prog.tests ?? []) {
    queue.push(t.body);
  }

  const visitExpr = (e: Expr): void => {
    switch (e.kind) {
      case "var":
        if (fnMap.has(e.name)) enqueueFn(e.name);
        break;
      case "call":
        enqueueFn(e.func);
        for (const a of e.args) visitExpr(a);
        break;
      case "member_call": {
        const cands = methodBySuffix.get(e.member);
        if (cands) {
          for (const c of cands) enqueueFn(c);
        }
        visitExpr(e.target);
        for (const a of e.args) visitExpr(a);
        break;
      }
      case "tagged_template":
        enqueueFn(e.tag);
        for (const v of e.values) visitExpr(v);
        break;
      case "interp":
        for (const p of e.parts) if (typeof p !== "string") visitExpr(p);
        break;
      case "unary":
        visitExpr(e.operand);
        break;
      case "binary":
        visitExpr(e.left);
        visitExpr(e.right);
        break;
      case "coalesce":
        visitExpr(e.left);
        visitExpr(e.right);
        break;
      case "try":
        visitExpr(e.expr);
        break;
      case "cast":
        visitExpr(e.expr);
        break;
      case "field":
        visitExpr(e.target);
        break;
      case "index":
        visitExpr(e.target);
        visitExpr(e.index);
        break;
      case "slice_view":
        visitExpr(e.target);
        visitExpr(e.start);
        visitExpr(e.end);
        break;
      case "array_lit":
        for (const el of e.elements) visitExpr(el);
        break;
      case "alloc":
        visitExpr(e.count);
        break;
      case "list_new":
      case "map_new":
        if (e.cap) visitExpr(e.cap);
        break;
      case "struct_init":
        for (const f of e.fields) visitExpr(f.value);
        break;
      case "json_obj":
        for (const f of e.fields) visitExpr(f.value);
        break;
      case "json_encode":
        visitExpr(e.value);
        break;
      case "json_parse":
        visitExpr(e.source);
        break;
      case "match_expr":
        visitExpr(e.subject);
        for (const a of e.arms) {
          if (a.guard) visitExpr(a.guard);
          visitExpr(a.value);
        }
        break;
    }
  };

  const visitStmts = (stmts: Stmt[]): void => {
    for (const s of stmts) {
      switch (s.kind) {
        case "var":
          visitExpr(s.init);
          break;
        case "assign":
          visitExpr(s.value);
          break;
        case "if":
          visitExpr(s.cond);
          visitStmts(s.thenBranch);
          if (s.elseBranch) visitStmts(s.elseBranch);
          break;
        case "while":
          visitExpr(s.cond);
          visitStmts(s.body);
          break;
        case "for":
          visitExpr(s.init.init);
          visitExpr(s.cond);
          visitExpr(s.step.value);
          visitStmts(s.body);
          break;
        case "for_of":
          visitExpr(s.iterable);
          visitStmts(s.body);
          break;
        case "match":
          visitExpr(s.subject);
          for (const a of s.arms) {
            if (a.guard) visitExpr(a.guard);
            visitStmts(a.body);
          }
          break;
        case "arena":
        case "defer":
          visitStmts(s.body);
          break;
        case "parallel":
          for (const t of s.tasks) visitExpr(t);
          break;
        case "return":
          if (s.value) visitExpr(s.value);
          break;
        case "discard":
        case "expr":
          visitExpr(s.expr);
          break;
      }
    }
  };

  while (queue.length > 0) {
    visitStmts(queue.pop()!);
  }

  return {
    ...prog,
    functions: prog.functions.filter((f) => reachable.has(f.name)),
  };
}

export function emitOdin(rawProg: Program, opts?: EmitOdinOptions): string {
  const testMode = Boolean(opts?.testMode);
  const testFilter = (opts?.testFilter ?? "").toLowerCase();
  const selectedTests = testMode
    ? (rawProg.tests ?? []).filter((t) => !testFilter || t.name.toLowerCase().includes(testFilter))
    : [];
  const prog = computeReachableProgram(
    testMode ? { ...rawProg, tests: selectedTests } : rawProg
  );
  const lines: string[] = ["package main", ""];

  const usage = scanProgramUsage(prog, testMode);
  const usesArena = usage.usesArena;
  const usesPool = usage.usesPool;
  const usesErgJson = usage.usesErgJson;
  const usesErgStr = usage.usesErgStr;
  const usesFmt = usage.usesFmt;
  const usesJsonEncode = usage.usesJsonEncode;
  const usesJsonParse = usage.usesJsonParse;
  const usesJson = usesJsonEncode || usesJsonParse;
  const usesIsolates = (prog.isolates ?? []).length > 0;
  const usesParallel = usage.usesParallel;

  // Collect Odin package externs (e.g. extern "core:math" function sqrt_f64(...))
  const odinPkgAliases = new Map<string, string>();
  const odinExternCalls = new Map<string, string>();
  const cExterns = [];

  for (const ex of prog.externs ?? []) {
    if (ex.odinPkg) {
      let alias = odinPkgAliases.get(ex.odinPkg);
      if (!alias) {
        const safeSlug = ex.odinPkg.replace(/[^A-Za-z0-9]/g, "_");
        alias = `_tide_${safeSlug}`;
        odinPkgAliases.set(ex.odinPkg, alias);
      }
      odinExternCalls.set(ex.name, `${alias}.${ex.odinName ?? ex.name}`);
    } else {
      cExterns.push(ex);
    }
  }

  // Only emit Odin package imports that are actually referenced in the program (O(E) lookup)
  const usedPkgAliases = new Map<string, string>();
  for (const ex of prog.externs ?? []) {
    if (ex.odinPkg && usage.calledFuncs.has(ex.name)) {
      usedPkgAliases.set(ex.odinPkg, odinPkgAliases.get(ex.odinPkg)!);
    }
  }

  if (usesArena) lines.push('import "core:mem"');
  if (usesPool) lines.push('import _tide_pool "tide:tidepool"');
  if (usesFmt) lines.push('import "core:fmt"');
  if (usesJson) lines.push('import _tide_json "core:encoding/json"');
  if (usesErgJson) lines.push('import _tide_erg_json "tide:tidejson"');
  if (usesErgStr) {
    lines.push('import _tide_erg_str "core:strings"');
    lines.push('import _tide_erg_io "tide:tideio"');
  }
  if (usesIsolates) {
    lines.push('import _tina "tide:tina"');
    lines.push('import _tina_os "core:os"');
  }
  if (usesParallel) {
    lines.push('import _tide_thread "core:thread"');
    lines.push('import _tide_sync "core:sync"');
    lines.push('import _tide_par_os "core:os"');
  }
  if (testMode) {
    lines.push('import _tide_test_fmt "core:fmt"');
    lines.push('import _tide_test_time "core:time"');
    lines.push('import _tide_test_os "core:os"');
  }
  for (const [pkg, alias] of usedPkgAliases) {
    lines.push(`import ${alias} "${pkg}"`);
  }
  if (usesArena || usesPool || usesFmt || usesJson || usesIsolates || usesParallel || testMode || usedPkgAliases.size > 0) lines.push("");

  if (testMode) {
    lines.push(
      "_tide_test_failed: bool",
      "_tide_test_err: string",
      '_tide_test_assert :: proc(cond: bool, msg: string = "assertion failed") {',
      "    if !cond && !_tide_test_failed {",
      "        _tide_test_failed = true",
      // The message may be in scratch that a loop gives back before the
      // runner prints it.
      '        _tide_test_err = _tide_test_fmt.aprintf("%s", msg)',
      "    }",
      "}",
      ""
    );
  }

  if (usesJsonEncode) {
    lines.push(
      "_tide_to_json :: proc(v: any) -> string {",
      "    data, err := _tide_json.marshal(v, {}, context.temp_allocator)",
      '    if err != nil { return "null" }',
      "    return string(data)",
      "}",
      ""
    );
  }
  if (usesJsonParse) {
    lines.push(
      "_tide_from_json :: proc($T: typeid, s: string) -> T {",
      "    out: T",
      "    _ = _tide_json.unmarshal(transmute([]u8)s, &out, .JSON, context.temp_allocator)",
      "    return out",
      "}",
      "_tide_from_json_def :: proc(defaults: $T, s: string) -> T {",
      "    out := defaults",
      "    _ = _tide_json.unmarshal(transmute([]u8)s, &out, .JSON, context.temp_allocator)",
      "    return out",
      "}",
      ""
    );
  }

  const global: GlobalCtx = {
    structs: new Map([
      ...prog.structs.map((s) => [s.name, s] as const),
      ...(prog.isolates ?? []).map((iso) => [iso.name, { name: iso.name, fields: iso.fields }] as const),
    ]),
    enums: new Map((prog.enums ?? []).map((e) => [e.name, e])),
    unions: new Map((prog.unions ?? []).map((u) => [u.name, u])),
    consts: new Map((prog.consts ?? []).map((c) => [c.name, c.type])),
    funcReturnTypes: new Map([
      ...(prog.externs ?? []).map((f) => [f.name, f.returnType] as const),
      ...prog.functions.map((f) => [f.name, f.returnType] as const),
    ]),
    funcParams: new Map([
      ...(prog.externs ?? []).map((f) => [f.name, f.params.map((p) => p.type)] as const),
      ...prog.functions.map((f) => [f.name, f.params.map((p) => p.type)] as const),
    ]),
    odinExternCalls,
    testMode,
    extraJsonHelpers: [],
    emittedJsonDecoders: new Set(),
    shapes: {
      structs: new Map<string, { fields: { name: string; type: ValueType }[]; embeds?: { name: string }[] }>([
        ...prog.structs.map((s) => [s.name, s] as const),
        ...(prog.isolates ?? []).map((iso) => [iso.name, { fields: iso.fields }] as const),
      ]),
      unions: new Map((prog.unions ?? []).map((u) => [u.name, u])),
      enums: new Map((prog.enums ?? []).map((e) => [e.name, e])),
      aliases: new Map((prog.typeAliases ?? []).map((a) => [a.name, a.target])),
    },
    loopCounter: { n: 0 },
    walkers: new Set(),
    maySend: computeMaySend(prog),
    usesScratch: false,
  };

  // Top-level constants
  if ((prog.consts ?? []).length > 0) {
    const emptyCtx: EmitCtx = {
      global,
      refParams: new Map(),
      varTypes: new Map(),
      arenaParams: new Set(),
      localArenas: new Set(),
    };
    for (const c of prog.consts ?? []) {
      lines.push(`${c.name}: ${emitTideType(c.type)} : ${emitExpr(c.value, emptyCtx, c.type)}`);
    }
    lines.push("");
  }

  // Type aliases
  if ((prog.typeAliases ?? []).length > 0) {
    for (const a of prog.typeAliases ?? []) {
      lines.push(`${a.name} :: ${emitTideType(a.target)}`);
    }
    lines.push("");
  }

  // Enums
  for (const e of prog.enums ?? []) {
    lines.push(`${e.name} :: enum {`);
    for (const v of e.variants) {
      lines.push(`    ${v.name},`);
    }
    lines.push("}", "");
  }

  // Structs
  for (const s of prog.structs) {
    lines.push(`${s.name} :: struct {`);
    for (const emb of s.embeds ?? []) {
      lines.push(`    using _use_${emb.name}: ${emb.name},`);
    }
    for (const f of s.fields) {
      lines.push(`    ${f.name}: ${emitTideType(f.type)},`);
    }
    lines.push("}", "");
  }

  // Tagged Unions (wrapper structs guarantee distinct variant types in Odin)
  for (const u of prog.unions ?? []) {
    const variantNames: string[] = [];
    for (const v of u.variants) {
      const wName = `${u.name}_${v.name}`;
      variantNames.push(wName);
      if (v.payload) {
        lines.push(`${wName} :: struct { value: ${emitTideType(v.payload)} }`);
      } else {
        lines.push(`${wName} :: struct {}`);
      }
    }
    lines.push(`${u.name} :: union { ${variantNames.join(", ")} }`, "");
  }

  // Extern C FFI declarations
  if (cExterns.length > 0) {
    lines.push("foreign {");
    for (const ex of cExterns) {
      const params = ex.params
        .map((p) => `${p.name}: ${emitParamType(p.type)}`)
        .join(", ");
      const ret = emitReturnType(ex.returnType);
      lines.push(`    ${ex.name} :: proc "c" (${params})${ret} ---`);
    }
    lines.push("}", "");
  }

  // Isolates (lowered directly to Tina thread-per-core Shards & Grand Arena)
  if (usesIsolates) {
    emitIsolates(prog.isolates!, global, lines);
  }

  // Functions
  let hasNonVoidMain = false;
  for (const fn of prog.functions) {
    if (testMode && fn.name === "main") continue;
    const isNonVoidMain = fn.name === "main" && fn.returnType.kind !== "void";
    if (isNonVoidMain) hasNonVoidMain = true;
    emitFunction(fn, isNonVoidMain ? "tide_main" : fn.name, global, lines);
    lines.push("");
  }

  if (testMode) {
    for (let i = 0; i < selectedTests.length; i++) {
      const t = selectedTests[i]!;
      const synthFn: FuncDecl = {
        name: `_tide_test_${i}`,
        params: [],
        returnType: { kind: "void" },
        body: t.body,
        span: t.span,
      };
      emitFunction(synthFn, `_tide_test_${i}`, global, lines);
      lines.push("");
    }
    lines.push("main :: proc() {");
    lines.push("    _failed_count := 0");
    for (let i = 0; i < selectedTests.length; i++) {
      const t = selectedTests[i]!;
      const escapedName = JSON.stringify(t.name);
      lines.push("    {");
      lines.push("        _tide_test_failed = false");
      lines.push('        _tide_test_err = ""');
      lines.push("        _t0 := _tide_test_time.tick_now()");
      lines.push(`        _tide_test_${i}()`);
      lines.push("        _ms := _tide_test_time.duration_milliseconds(_tide_test_time.tick_since(_t0))");
      lines.push("        if _tide_test_failed {");
      lines.push("            _failed_count += 1");
      lines.push(`            _tide_test_fmt.printf("TIDE_TEST_FAIL\\t%s\\t%.2f\\t%s\\n", ${escapedName}, _ms, _tide_test_err)`);
      lines.push("        } else {");
      lines.push(`            _tide_test_fmt.printf("TIDE_TEST_PASS\\t%s\\t%.2f\\n", ${escapedName}, _ms)`);
      lines.push("        }");
      lines.push("    }");
    }
    lines.push("    if _failed_count > 0 {");
    lines.push("        _tide_test_os.exit(1)");
    lines.push("    }");
    lines.push("}", "");
  } else if (hasNonVoidMain) {
    lines.push("main :: proc() {");
    lines.push("    _ = tide_main()");
    lines.push("}", "");
  }

  if (global.extraJsonHelpers.length > 0) {
    lines.push(...global.extraJsonHelpers, "");
  }

  if (global.usesScratch) {
    emitWalkers(global, lines);
    // Whether any loop releases scratch is known only now.
    lines.splice(2, 0, 'import _tide_str "tide:tidestr"');
  }

  return lines.join("\n");
}

function walkStmts(stmts: Stmt[], visitor: (s: Stmt) => boolean): boolean {
  for (const s of stmts) {
    if (visitor(s)) return true;
    if (s.kind === "if") {
      if (walkStmts(s.thenBranch, visitor)) return true;
      if (s.elseBranch && walkStmts(s.elseBranch, visitor)) return true;
    } else if (s.kind === "while" || s.kind === "for" || s.kind === "for_of" || s.kind === "arena" || s.kind === "defer") {
      if (walkStmts(s.body, visitor)) return true;
    } else if (s.kind === "match") {
      for (const arm of s.arms) {
        if (walkStmts(arm.body, visitor)) return true;
      }
    }
  }
  return false;
}

function exprContainsCall(expr: Expr, names: Set<string>): boolean {
  switch (expr.kind) {
    case "call":
      return names.has(expr.func) || expr.args.some((a) => exprContainsCall(a, names));
    case "member_call":
      return (
        exprContainsCall(expr.target, names) ||
        expr.args.some((a) => exprContainsCall(a, names))
      );
    case "unary":
      return exprContainsCall(expr.operand, names);
    case "binary":
      return exprContainsCall(expr.left, names) || exprContainsCall(expr.right, names);
    case "cast":
      return exprContainsCall(expr.expr, names);
    case "field":
      return exprContainsCall(expr.target, names);
    case "index":
      return exprContainsCall(expr.target, names) || exprContainsCall(expr.index, names);
    case "slice_view":
      return (
        exprContainsCall(expr.target, names) ||
        exprContainsCall(expr.start, names) ||
        exprContainsCall(expr.end, names)
      );
    case "array_lit":
      return expr.elements.some((e) => exprContainsCall(e, names));
    case "alloc":
      return exprContainsCall(expr.count, names);
    case "list_new":
    case "map_new":
      return expr.cap ? exprContainsCall(expr.cap, names) : false;
    case "struct_init":
      return expr.fields.some((f) => exprContainsCall(f.value, names));
    case "json_obj":
      return expr.fields.some((f) => exprContainsCall(f.value, names));
    case "json_encode":
      return exprContainsCall(expr.value, names);
    case "json_parse":
      return exprContainsCall(expr.source, names);
    case "interp":
      return expr.parts.some((p) => typeof p !== "string" && exprContainsCall(p, names));
    case "tagged_template":
      return names.has(expr.tag) || expr.values.some((v) => exprContainsCall(v, names));
    case "match_expr":
      return exprContainsCall(expr.subject, names) || expr.arms.some((a) => exprContainsCall(a.value, names));
    default:
      return false;
  }
}

function exprHasJson(expr: Expr, mode: "encode" | "parse"): boolean {
  switch (expr.kind) {
    case "json_obj":
      return mode === "encode" || expr.fields.some((f) => exprHasJson(f.value, mode));
    case "json_encode":
      return mode === "encode" || exprHasJson(expr.value, mode);
    case "json_parse":
      return mode === "parse" || exprHasJson(expr.source, mode);
    case "interp":
      return expr.parts.some((p) => typeof p !== "string" && exprHasJson(p, mode));
    case "tagged_template":
      return (mode === "encode" && expr.values.length > 0) || expr.values.some((v) => exprHasJson(v, mode));
    case "match_expr":
      return exprHasJson(expr.subject, mode) || expr.arms.some((a) => exprHasJson(a.value, mode));
    case "call":
      return expr.args.some((a) => exprHasJson(a, mode));
    case "member_call":
      return exprHasJson(expr.target, mode) || expr.args.some((a) => exprHasJson(a, mode));
    case "unary":
      return exprHasJson(expr.operand, mode);
    case "binary":
      return exprHasJson(expr.left, mode) || exprHasJson(expr.right, mode);
    case "cast":
      return exprHasJson(expr.expr, mode);
    case "field":
      return exprHasJson(expr.target, mode);
    case "index":
      return exprHasJson(expr.target, mode) || exprHasJson(expr.index, mode);
    case "slice_view":
      return (
        exprHasJson(expr.target, mode) ||
        exprHasJson(expr.start, mode) ||
        exprHasJson(expr.end, mode)
      );
    case "array_lit":
      return expr.elements.some((e) => exprHasJson(e, mode));
    case "alloc":
      return exprHasJson(expr.count, mode);
    case "list_new":
    case "map_new":
      return expr.cap ? exprHasJson(expr.cap, mode) : false;
    case "struct_init":
      return expr.fields.some((f) => exprHasJson(f.value, mode));
    default:
      return false;
  }
}

function allBodies(prog: Program, includeTests = false): Stmt[][] {
  const bodies: Stmt[][] = prog.functions.map((f) => f.body);
  for (const iso of prog.isolates ?? []) {
    if (iso.initBody) bodies.push(iso.initBody);
    if (iso.onBody) bodies.push(iso.onBody);
    if (iso.timerBody) bodies.push(iso.timerBody);
  }
  if (includeTests) {
    for (const t of prog.tests ?? []) {
      bodies.push(t.body);
    }
  }
  return bodies;
}

function programUsesJsonKind(prog: Program, mode: "encode" | "parse"): boolean {
  return allBodies(prog).some((body) =>
    walkStmts(body, (s) => {
      if (s.kind === "expr") return exprHasJson(s.expr, mode);
      if (s.kind === "var") return exprHasJson(s.init, mode);
      if (s.kind === "assign") return exprHasJson(s.value, mode);
      if (s.kind === "if") return exprHasJson(s.cond, mode);
      if (s.kind === "while") return exprHasJson(s.cond, mode);
      if (s.kind === "for") {
        return (
          exprHasJson(s.init.init, mode) ||
          exprHasJson(s.cond, mode) ||
          exprHasJson(s.step.value, mode)
        );
      }
      if (s.kind === "for_of") return exprHasJson(s.iterable, mode);
      if (s.kind === "match") return exprHasJson(s.subject, mode);
      if (s.kind === "return" && s.value) return exprHasJson(s.value, mode);
      return false;
    })
  );
}

function programUsesParallel(prog: Program): boolean {
  return allBodies(prog).some((body) =>
    walkStmts(body, (s) => s.kind === "parallel" || (s.kind === "for_of" && Boolean(s.parallel)))
  );
}

function programUsesArena(prog: Program): boolean {
  return (
    prog.functions.some((f) => f.params.some((p) => p.type.type.kind === "arena")) ||
    allBodies(prog).some((body) => walkStmts(body, (s) => s.kind === "arena"))
  );
}

function programCallsFunc(prog: Program, name: string): boolean {
  const names = new Set([name]);
  return allBodies(prog).some((body) =>
    walkStmts(body, (s) => {
      if (s.kind === "expr") return exprContainsCall(s.expr, names);
      if (s.kind === "var") return exprContainsCall(s.init, names);
      if (s.kind === "assign") return exprContainsCall(s.value, names);
      if (s.kind === "if") return exprContainsCall(s.cond, names);
      if (s.kind === "while") return exprContainsCall(s.cond, names);
      if (s.kind === "for") {
        return (
          exprContainsCall(s.init.init, names) ||
          exprContainsCall(s.cond, names) ||
          exprContainsCall(s.step.value, names)
        );
      }
      if (s.kind === "for_of") return exprContainsCall(s.iterable, names);
      if (s.kind === "match") return exprContainsCall(s.subject, names);
      if (s.kind === "return" && s.value) return exprContainsCall(s.value, names);
      return false;
    })
  );
}

function exprHasInterp(expr: Expr): boolean {
  switch (expr.kind) {
    case "interp": return true;
    case "unary": return exprHasInterp(expr.operand);
    case "binary": return exprHasInterp(expr.left) || exprHasInterp(expr.right);
    case "cast": return exprHasInterp(expr.expr);
    case "field": return exprHasInterp(expr.target);
    case "index": return exprHasInterp(expr.target) || exprHasInterp(expr.index);
    case "slice_view": return exprHasInterp(expr.target) || exprHasInterp(expr.start) || exprHasInterp(expr.end);
    case "call": return expr.args.some(exprHasInterp);
    case "member_call": return exprHasInterp(expr.target) || expr.args.some(exprHasInterp);
    case "array_lit": return expr.elements.some(exprHasInterp);
    case "alloc": return exprHasInterp(expr.count);
    case "list_new":
    case "map_new": return expr.cap ? exprHasInterp(expr.cap) : false;
    case "struct_init": return expr.fields.some((f) => exprHasInterp(f.value));
    case "json_obj": return expr.fields.some((f) => exprHasInterp(f.value));
    case "json_encode": return exprHasInterp(expr.value);
    case "json_parse": return exprHasInterp(expr.source);
    default: return false;
  }
}

function programUsesFmt(prog: Program): boolean {
  if (programCallsFunc(prog, "print") || programCallsFunc(prog, "println")) return true;
  return allBodies(prog).some((body) =>
    walkStmts(body, (s) => {
      if (s.kind === "expr") return exprHasInterp(s.expr);
      if (s.kind === "var") return exprHasInterp(s.init);
      if (s.kind === "assign") return exprHasInterp(s.value);
      if (s.kind === "if") return exprHasInterp(s.cond);
      if (s.kind === "while") return exprHasInterp(s.cond);
      if (s.kind === "for") {
        return exprHasInterp(s.init.init) || exprHasInterp(s.cond) || exprHasInterp(s.step.value);
      }
      if (s.kind === "for_of") return exprHasInterp(s.iterable);
      if (s.kind === "match") return exprHasInterp(s.subject);
      if (s.kind === "return" && s.value) return exprHasInterp(s.value);
      return false;
    })
  );
}

function exprWalk(expr: Expr, pred: (e: Expr) => boolean): boolean {
  if (pred(expr)) return true;
  switch (expr.kind) {
    case "interp": return expr.parts.some((p) => typeof p !== "string" && exprWalk(p, pred));
    case "tagged_template": return expr.values.some((v) => exprWalk(v, pred));
    case "match_expr": return exprWalk(expr.subject, pred) || expr.arms.some((a) => exprWalk(a.value, pred));
    case "unary": return exprWalk(expr.operand, pred);
    case "binary": return exprWalk(expr.left, pred) || exprWalk(expr.right, pred);
    case "coalesce": return exprWalk(expr.left, pred) || exprWalk(expr.right, pred);
    case "try": return exprWalk(expr.expr, pred);
    case "cast": return exprWalk(expr.expr, pred);
    case "field": return exprWalk(expr.target, pred);
    case "index": return exprWalk(expr.target, pred) || exprWalk(expr.index, pred);
    case "slice_view": return exprWalk(expr.target, pred) || exprWalk(expr.start, pred) || exprWalk(expr.end, pred);
    case "call": return expr.args.some((a) => exprWalk(a, pred));
    case "member_call": return exprWalk(expr.target, pred) || expr.args.some((a) => exprWalk(a, pred));
    case "array_lit": return expr.elements.some((e) => exprWalk(e, pred));
    case "alloc": return exprWalk(expr.count, pred);
    case "list_new":
    case "map_new": return expr.cap ? exprWalk(expr.cap, pred) : false;
    case "struct_init": return expr.fields.some((f) => exprWalk(f.value, pred));
    case "json_obj": return expr.fields.some((f) => exprWalk(f.value, pred));
    case "json_encode": return exprWalk(expr.value, pred);
    case "json_parse": return exprWalk(expr.source, pred);
    default: return false;
  }
}

function programAnyExpr(prog: Program, pred: (e: Expr) => boolean): boolean {
  return allBodies(prog).some((body) =>
    walkStmts(body, (s) => {
      if (s.kind === "var") return exprWalk(s.init, pred);
      if (s.kind === "assign") return exprWalk(s.value, pred);
      if (s.kind === "if") return exprWalk(s.cond, pred);
      if (s.kind === "while") return exprWalk(s.cond, pred);
      if (s.kind === "for") return exprWalk(s.init.init, pred) || exprWalk(s.cond, pred) || exprWalk(s.step.value, pred);
      if (s.kind === "for_of") return exprWalk(s.iterable, pred);
      if (s.kind === "match") return exprWalk(s.subject, pred);
      if (s.kind === "return" && s.value) return exprWalk(s.value, pred);
      if (s.kind === "discard") return exprWalk(s.expr, pred);
      if (s.kind === "expr") return exprWalk(s.expr, pred);
      return false;
    })
  );
}

function programUsesErgJson(prog: Program): boolean {
  const hasJsonType = (t: TideType | ReturnType | undefined): boolean =>
    Boolean(t && t.kind === "prim" && t.name === "Json");
  if (prog.functions.some((f) => hasJsonType(f.returnType) || f.params.some((p) => hasJsonType(p.type.type)))) return true;
  if (prog.structs.some((s) => s.fields.some((f) => hasJsonType(f.type)))) return true;
  return (
    allBodies(prog).some((body) => walkStmts(body, (s) => s.kind === "var" && hasJsonType(s.type))) ||
    programAnyExpr(
      prog,
      (e) =>
        e.kind === "coalesce" ||
        (e.kind === "call" && e.func === "json_from") ||
        (e.kind === "cast" && hasJsonType(e.targetType))
    )
  );
}

const BUILTIN_STR_METHODS = new Set([
  "trim",
  "lower",
  "upper",
  "contains",
  "starts_with",
  "ends_with",
  "index_of",
  "slice",
  "parse_i64",
]);

function programUsesErgStr(prog: Program): boolean {
  return programAnyExpr(
    prog,
    (e) =>
      (e.kind === "member_call" && BUILTIN_STR_METHODS.has(e.member)) ||
      (e.kind === "binary" && e.op === "+" && (e.left.kind === "string" || e.right.kind === "string" || e.left.kind === "interp" || e.right.kind === "interp"))
  );
}

function emitValueType(t: ValueType): string {
  switch (t.kind) {
    case "prim":
      return t.name === "Json" ? "string" : t.name;
    case "named":
      return t.name;
    case "handle":
      return "i64";
    case "array":
      return `[${t.size}]${emitValueType(t.elem)}`;
    case "fn":
      return `proc(${t.params.map(emitValueType).join(", ")})${emitReturnType(t.returnType)}`;
  }
}

function emitTideType(t: TideType): string {
  if (t.kind === "slice") return `[]${emitValueType(t.elem)}`;
  if (t.kind === "list") return `[dynamic]${emitValueType(t.elem)}`;
  if (t.kind === "map") return `map[${emitValueType(t.key)}]${emitValueType(t.value)}`;
  if (t.kind === "arena") return "mem.Allocator";
  return emitValueType(t);
}

function emitReturnType(t: ReturnType): string {
  if (t.kind === "void") return "";
  return ` -> ${emitTideType(t)}`;
}

function emitParamType(p: ParamType): string {
  if (p.type.kind === "arena") return "mem.Allocator";
  if (p.kind === "value") return emitTideType(p.type);
  return `^${emitTideType(p.type)}`;
}

function emitFunction(
  fn: FuncDecl,
  emitName: string,
  global: GlobalCtx,
  lines: string[]
): void {
  const refParams = new Map<string, TideType>();
  const varTypes = new Map<string, TideType>();
  const arenaParams = new Set<string>();
  const localArenas = new Set<string>();

  for (const p of fn.params) {
    varTypes.set(p.name, p.type.type);
    if (p.type.type.kind === "arena") {
      arenaParams.add(p.name);
    } else if (p.type.kind === "ref") {
      refParams.set(p.name, p.type.type);
    }
  }

  const paramScope = new Map<string, ScopeVar>();
  for (const p of fn.params) {
    const isRef = p.type.kind === "ref";
    paramScope.set(p.name, { type: p.type.type, mutable: isRef && p.type.mut, ref: isRef });
  }

  const ctx: EmitCtx = {
    global,
    refParams,
    varTypes,
    arenaParams,
    localArenas,
    currentReturnType: fn.returnType,
    tryCounter: { n: 0 },
    scopes: [paramScope],
    loops: [],
  };
  const params = fn.params
    .map((p) => `${p.name}: ${emitParamType(p.type)}`)
    .join(", ");
  const ret = emitReturnType(fn.returnType);

  lines.push(`${emitName} :: proc(${params})${ret} {`);
  emitBlock(fn.body, ctx, "    ", lines);
  // Odin's return-path checker doesn't treat exhaustive enum/union switches as terminating without a fallback
  const lastStmt = fn.body[fn.body.length - 1];
  if (fn.returnType.kind !== "void" && lastStmt?.kind === "match") {
    lines.push("    unreachable()");
  }
  lines.push("}");
}

function emitBlock(
  stmts: Stmt[],
  ctx: EmitCtx,
  indent: string,
  lines: string[]
): void {
  ctx.scopes?.push(new Map());
  for (const stmt of stmts) {
    emitStmt(stmt, ctx, indent, lines);
  }
  ctx.scopes?.pop();
}

function declareVar(ctx: EmitCtx, name: string, type: TideType | undefined, mutable: boolean): void {
  ctx.scopes?.[ctx.scopes.length - 1]?.set(name, { type, mutable, ref: false });
}

// The functions that may send a message to an isolate, themselves or
// through what they call. A message carries its strings by pointer, so a
// loop that may send one must not release the scratch they are in.
function computeMaySend(prog: Program): Set<string> | undefined {
  if ((prog.isolates ?? []).length === 0) return undefined;
  const uses = prog.functions.map((f) => {
    const use = scanLoop(f.body);
    const locals = new Set(f.params.map((p) => p.name));
    walkStmts(f.body, (s) => {
      if (s.kind === "var") locals.add(s.name);
      return false;
    });
    return { name: f.name, calls: use.calls, locals };
  });
  const out = new Set<string>();
  for (let changed = true; changed; ) {
    changed = false;
    for (const u of uses) {
      if (out.has(u.name)) continue;
      for (const c of u.calls) {
        // A call through a local is a function value: it could be anything.
        if (c === "send" || u.locals.has(c) || callsInto(out, c)) {
          out.add(u.name);
          changed = true;
          break;
        }
      }
    }
  }
  return out;
}

// Whether a call by this name could reach one of `fns`. A method call
// knows only the method's name, so it matches any function ending in it.
function callsInto(fns: Set<string>, call: string): boolean {
  if (fns.has(call)) return true;
  for (const f of fns) {
    if (f.endsWith(`_${call}`) || f.endsWith(`.${call}`)) return true;
  }
  return false;
}

// Decides whether a loop may release the scratch of each pass, and which
// outer variables' strings it must keep when it does.
function planLoop(
  ctx: EmitCtx,
  body: Stmt[],
  header: { exprs?: Expr[]; stmts?: Stmt[] } = {}
): LoopPlan | undefined {
  if (!ctx.scopes) return undefined;
  const use = scanLoop(body, header);
  const builds =
    use.builds ||
    use.sums.some((e) => {
      const t = guessExprType(e, ctx);
      return !t || (t.kind === "prim" && (t.name === "string" || t.name === "Json"));
    });
  if (!builds) return undefined;

  const visible = new Map<string, ScopeVar>();
  for (let i = ctx.scopes.length - 1; i >= 0; i--) {
    for (const [name, v] of ctx.scopes[i]!) {
      if (!visible.has(name)) visible.set(name, v);
    }
  }

  const roots: LoopPlan["roots"] = [];
  for (const [name, v] of visible) {
    const u = use.names.get(name);
    if (!u || !v.mutable) continue;
    const h = holds(v.type, ctx.global.shapes);
    if (h === "none") continue;
    if (h === "walk") {
      roots.push({ name, type: v.type!, ref: v.ref });
    } else if (u.total !== u.reading) {
      // The body may put strings where they cannot be found again.
      return undefined;
    }
  }

  if (ctx.global.maySend) {
    for (const c of use.calls) {
      if (c === "send" || visible.has(c) || ctx.varTypes.has(c) || callsInto(ctx.global.maySend, c)) {
        return undefined;
      }
    }
  }

  ctx.global.usesScratch = true;
  return {
    id: ++ctx.global.loopCounter.n,
    roots,
    label: use.hasBreak || use.hasContinue,
    flag: use.hasBreak,
  };
}

// Statements that hand every string reachable from `addr` (a pointer to a
// value of type `t`) to the release under way.
function emitKeep(
  t: TideType,
  addr: string,
  mark: string,
  global: GlobalCtx,
  indent: string,
  lines: string[],
  depth = 0
): void {
  switch (t.kind) {
    case "prim":
      if (t.name === "string" || t.name === "Json") {
        lines.push(`${indent}_tide_str.keep(${mark}, ${addr})`);
      }
      return;
    case "array":
      if (holds(t.elem, global.shapes) !== "walk") return;
      lines.push(`${indent}for &_tide_e${depth} in (${addr})^ {`);
      emitKeep(t.elem, `&_tide_e${depth}`, mark, global, indent + "    ", lines, depth + 1);
      lines.push(`${indent}}`);
      return;
    case "named": {
      if (holds(t, global.shapes) !== "walk") return;
      const alias = global.shapes.aliases.get(t.name);
      if (alias) {
        emitKeep(alias, addr, mark, global, indent, lines, depth);
        return;
      }
      global.walkers.add(t.name);
      lines.push(`${indent}_tide_strs_${t.name}(${mark}, ${addr})`);
      return;
    }
    default:
      return;
  }
}

// One procedure per type that holds strings, walking them field by field.
function emitWalkers(global: GlobalCtx, lines: string[]): void {
  const done = new Set<string>();
  for (let again = true; again; ) {
    again = false;
    for (const name of [...global.walkers]) {
      if (done.has(name)) continue;
      done.add(name);
      again = true;
      lines.push(`_tide_strs_${name} :: proc(m: ^_tide_str.Mark, v: ^${name}) {`);
      const s = global.shapes.structs.get(name);
      const u = global.shapes.unions.get(name);
      if (s) {
        for (const e of s.embeds ?? []) {
          emitKeep({ kind: "named", name: e.name }, `&v._use_${e.name}`, "m", global, "    ", lines);
        }
        for (const f of s.fields) {
          emitKeep(f.type, `&v.${f.name}`, "m", global, "    ", lines);
        }
      } else if (u) {
        lines.push("    #partial switch &x in v {");
        for (const variant of u.variants) {
          if (!variant.payload || holds(variant.payload, global.shapes) !== "walk") continue;
          lines.push(`    case ${name}_${variant.name}:`);
          emitKeep(variant.payload, "&x.value", "m", global, "        ", lines);
        }
        lines.push("    }");
      }
      lines.push("}", "");
    }
  }
}

// The body of a loop, and after it the release of what the pass allocated.
// `continue` and `break` in the body leave through the labelled block so
// that the release runs first; a `return` skips it, which keeps the value
// being returned.
function emitLoopBody(
  plan: LoopPlan | undefined,
  body: Stmt[],
  ctx: EmitCtx,
  inner: string,
  lines: string[]
): void {
  ctx.loops?.push(plan);
  if (!plan) {
    emitBlock(body, ctx, inner, lines);
    ctx.loops?.pop();
    return;
  }
  const mark = `&_tide_m${plan.id}`;
  if (plan.flag) lines.push(`${inner}_tide_x${plan.id} := false`);
  lines.push(`${inner}${plan.label ? `_tide_b${plan.id}: ` : ""}{`);
  emitBlock(body, ctx, inner + "    ", lines);
  lines.push(`${inner}}`);
  ctx.loops?.pop();
  lines.push(`${inner}if _tide_str.grew(${mark}) {`);
  for (const r of plan.roots) {
    emitKeep(r.type, r.ref ? r.name : `&${r.name}`, mark, ctx.global, inner + "    ", lines);
  }
  lines.push(`${inner}    _tide_str.release(${mark})`);
  lines.push(`${inner}}`);
  if (plan.flag) lines.push(`${inner}if _tide_x${plan.id} { break }`);
}

function emitMark(plan: LoopPlan | undefined, indent: string, lines: string[]): void {
  if (plan) lines.push(`${indent}_tide_m${plan.id} := _tide_str.mark()`);
}

// Whether evaluating an expression can allocate: only a plain place cannot.
function isPlace(e: Expr): boolean {
  return e.kind === "var" || (e.kind === "field" && isPlace(e.target));
}

// Whether an expression holds a `?` or a match expression, which are
// lowered to statements written before the expression's own statement.
function needsHoist(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(needsHoist);
  if (!node || typeof node !== "object") return false;
  const kind = (node as { kind?: unknown }).kind;
  if (kind === "try" || kind === "match_expr") return true;
  for (const [key, value] of Object.entries(node)) {
    if (key !== "span" && needsHoist(value)) return true;
  }
  return false;
}

// The test of a loop whose condition needs statements of its own. It is
// written at the top of each pass, outside the block the body's `continue`
// leaves through, so it runs after the release of the pass before and what
// it builds lives until the release of this one.
function emitLoopCond(cond: Expr, ctx: EmitCtx, inner: string, lines: string[]): void {
  const c = hoistTryExpr(cond, ctx, inner, lines);
  lines.push(`${inner}if !(${emitExpr(c, ctx)}) { break }`);
}

// Odin spells XOR-assign `~=`.
function assignOp(op: string | undefined): string {
  return op === "^=" ? "~=" : op ?? "=";
}

function hoistTryExpr(
  expr: Expr,
  ctx: EmitCtx,
  indent: string,
  lines: string[],
  expectedType?: TideType
): Expr {
  switch (expr.kind) {
    case "try": {
      const inner = hoistTryExpr(expr.expr, ctx, indent, lines);
      const innerT = guessExprType(inner, ctx);
      const uName = innerT?.kind === "named" ? innerT.name : "";
      const uDecl = ctx.global.unions.get(uName);
      const okVar = uDecl?.variants.find((v) => v.name === "Ok" || v.name === "Some");
      const errVar = uDecl?.variants.find((v) => v.name === "Err" || v.name === "None");
      const retName = ctx.currentReturnType?.kind === "named" ? ctx.currentReturnType.name : uName;
      const counter = ctx.tryCounter ?? (ctx.tryCounter = { n: 0 });
      const id = counter.n++;
      const resVar = `_tide_try_r_${id}`;
      const okValVar = `_tide_try_v_${id}`;
      lines.push(`${indent}${resVar} := ${emitExpr(inner, ctx)}`);
      if (okVar?.payload) {
        const okType = okVar.payload;
        ctx.varTypes.set(okValVar, okType);
        lines.push(`${indent}${okValVar}: ${emitTideType(okType)}`);
        lines.push(`${indent}switch _tm in ${resVar} {`);
        lines.push(`${indent}case ${uName}_${okVar.name}:`);
        lines.push(`${indent}    ${okValVar} = _tm.value`);
        if (errVar) {
          lines.push(`${indent}case ${uName}_${errVar.name}:`);
          if (errVar.payload) {
            lines.push(`${indent}    return ${retName}(${retName}_${errVar.name}{value = _tm.value})`);
          } else {
            lines.push(`${indent}    return ${retName}(${retName}_${errVar.name}{})`);
          }
        }
        lines.push(`${indent}}`);
        return { kind: "var", name: okValVar, span: expr.span };
      } else {
        lines.push(`${indent}switch _tm in ${resVar} {`);
        if (okVar) lines.push(`${indent}case ${uName}_${okVar.name}:`);
        if (errVar) {
          lines.push(`${indent}case ${uName}_${errVar.name}:`);
          if (errVar.payload) {
            lines.push(`${indent}    return ${retName}(${retName}_${errVar.name}{value = _tm.value})`);
          } else {
            lines.push(`${indent}    return ${retName}(${retName}_${errVar.name}{})`);
          }
        }
        lines.push(`${indent}}`);
        return { kind: "int", value: 0, span: expr.span };
      }
    }
    case "interp":
      return { ...expr, parts: expr.parts.map((p) => (typeof p === "string" ? p : hoistTryExpr(p, ctx, indent, lines))) };
    case "tagged_template":
      return { ...expr, values: expr.values.map((v) => hoistTryExpr(v, ctx, indent, lines)) };
    case "match_expr": {
      const subj = hoistTryExpr(expr.subject, ctx, indent, lines);
      const counter = ctx.tryCounter ?? (ctx.tryCounter = { n: 0 });
      const tmp = `_tide_m_${counter.n++}`;
      const resType = expectedType ?? guessExprType(expr, ctx);
      const odinT = resType ? emitTideType(resType) : "i32";
      lines.push(`${indent}${tmp}: ${odinT}`);
      const subjType = guessExprType(subj, ctx);
      const unionName = subjType?.kind === "named" && ctx.global.unions.has(subjType.name) ? subjType.name : undefined;
      const enumName = subjType?.kind === "named" && ctx.global.enums.has(subjType.name) ? subjType.name : undefined;
      const hasGuards = expr.arms.some((a) => Boolean(a.guard));
      if (hasGuards) {
        const subjTmp = `_tide_ms_${counter.n++}`;
        const doneTmp = `_tide_md_${counter.n++}`;
        lines.push(`${indent}${subjTmp} := ${emitExpr(subj, ctx)}`);
        lines.push(`${indent}${doneTmp} := false`);
        for (const arm of expr.arms) {
          if (arm.kind === "default") {
            lines.push(`${indent}if !${doneTmp} {`);
            lines.push(`${indent}    ${doneTmp} = true`);
            const valExpr = hoistTryExpr(arm.value, ctx, `${indent}    `, lines);
            lines.push(`${indent}    ${tmp} = ${emitExpr(valExpr, ctx, resType)}`);
            lines.push(`${indent}}`);
          } else if (unionName && arm.variant) {
            const wName = `${unionName}_${arm.variant}`;
            lines.push(`${indent}if !${doneTmp} {`);
            lines.push(`${indent}    if _mu, _ok := ${subjTmp}.(${wName}); _ok {`);
            if (arm.binding && arm.binding !== "_") {
              const uDecl = ctx.global.unions.get(unionName);
              const vDecl = uDecl?.variants.find((v) => v.name === arm.variant);
              if (vDecl?.payload) ctx.varTypes.set(arm.binding, vDecl.payload);
              lines.push(`${indent}        ${arm.binding} := _mu.value`);
              lines.push(`${indent}        _ = ${arm.binding}`);
            } else {
              lines.push(`${indent}        _ = _mu`);
            }
            if (arm.guard) {
              lines.push(`${indent}        if ${emitExpr(arm.guard, ctx)} {`);
              lines.push(`${indent}            ${doneTmp} = true`);
              const valExpr = hoistTryExpr(arm.value, ctx, `${indent}            `, lines);
              lines.push(`${indent}            ${tmp} = ${emitExpr(valExpr, ctx, resType)}`);
              lines.push(`${indent}        }`);
            } else {
              lines.push(`${indent}        ${doneTmp} = true`);
              const valExpr = hoistTryExpr(arm.value, ctx, `${indent}        `, lines);
              lines.push(`${indent}        ${tmp} = ${emitExpr(valExpr, ctx, resType)}`);
            }
            lines.push(`${indent}    }`);
            lines.push(`${indent}}`);
          } else {
            let cond = "true";
            if (arm.literal) {
              const litStr =
                arm.literal.kind === "string"
                  ? JSON.stringify(arm.literal.value)
                  : arm.literal.kind === "char"
                  ? `u8(${arm.literal.value})`
                  : (arm.literal.kind === "int" ? arm.literal.raw : undefined) ?? String(arm.literal.value);
              cond = `${subjTmp} == ${litStr}`;
            } else if (enumName && arm.variant) {
              cond = `${subjTmp} == .${arm.variant}`;
            }
            const fullCond = arm.guard ? `(${cond}) && (${emitExpr(arm.guard, ctx)})` : cond;
            lines.push(`${indent}if !${doneTmp} && ${fullCond} {`);
            lines.push(`${indent}    ${doneTmp} = true`);
            const valExpr = hoistTryExpr(arm.value, ctx, `${indent}    `, lines);
            lines.push(`${indent}    ${tmp} = ${emitExpr(valExpr, ctx, resType)}`);
            lines.push(`${indent}}`);
          }
        }
      } else if (unionName) {
        lines.push(`${indent}switch _ms in ${emitExpr(subj, ctx)} {`);
        for (const arm of expr.arms) {
          if (arm.kind === "default") {
            lines.push(`${indent}case:`);
          } else {
            lines.push(`${indent}case ${unionName}_${arm.variant}:`);
            if (arm.binding && arm.binding !== "_") {
              lines.push(`${indent}    ${arm.binding} := _ms.value`);
            }
          }
          const valExpr = hoistTryExpr(arm.value, ctx, `${indent}    `, lines);
          lines.push(`${indent}    ${tmp} = ${emitExpr(valExpr, ctx, resType)}`);
        }
        lines.push(`${indent}}`);
      } else {
        lines.push(`${indent}switch ${emitExpr(subj, ctx)} {`);
        for (const arm of expr.arms) {
          if (arm.kind === "default") {
            lines.push(`${indent}case:`);
          } else if (arm.literal) {
            const litStr =
              arm.literal.kind === "string"
                ? JSON.stringify(arm.literal.value)
                : arm.literal.kind === "char"
                ? `u8(${arm.literal.value})`
                : (arm.literal.kind === "int" ? arm.literal.raw : undefined) ?? String(arm.literal.value);
            lines.push(`${indent}case ${litStr}:`);
          } else if (enumName && arm.variant) {
            lines.push(`${indent}case .${arm.variant}:`);
          }
          const valExpr = hoistTryExpr(arm.value, ctx, `${indent}    `, lines);
          lines.push(`${indent}    ${tmp} = ${emitExpr(valExpr, ctx, resType)}`);
        }
        lines.push(`${indent}}`);
      }
      ctx.varTypes.set(tmp, resType ?? { kind: "prim", name: "i32" });
      return { kind: "var", name: tmp, span: expr.span };
    }
    case "unary":
      return { ...expr, operand: hoistTryExpr(expr.operand, ctx, indent, lines) };
    case "binary": {
      const left = hoistTryExpr(expr.left, ctx, indent, lines);
      if (expr.op !== "&&" && expr.op !== "||") {
        return { ...expr, left, right: hoistTryExpr(expr.right, ctx, indent, lines) };
      }
      // The right side runs only when the left does not decide the result,
      // so what is hoisted out of it must sit behind the same test.
      const rightLines: string[] = [];
      const right = hoistTryExpr(expr.right, ctx, `${indent}    `, rightLines);
      if (rightLines.length === 0) return { ...expr, left, right };
      const counter = ctx.tryCounter ?? (ctx.tryCounter = { n: 0 });
      const tmp = `_tide_sc_${counter.n++}`;
      lines.push(`${indent}${tmp}: bool = ${emitExpr(left, ctx)}`);
      lines.push(`${indent}if ${expr.op === "&&" ? "" : "!"}${tmp} {`);
      lines.push(...rightLines);
      lines.push(`${indent}    ${tmp} = ${emitExpr(right, ctx)}`);
      lines.push(`${indent}}`);
      ctx.varTypes.set(tmp, { kind: "prim", name: "bool" });
      return { kind: "var", name: tmp, span: expr.span };
    }
    case "coalesce":
      return { ...expr, left: hoistTryExpr(expr.left, ctx, indent, lines), right: hoistTryExpr(expr.right, ctx, indent, lines) };
    case "cast":
      return { ...expr, expr: hoistTryExpr(expr.expr, ctx, indent, lines) };
    case "field":
      return { ...expr, target: hoistTryExpr(expr.target, ctx, indent, lines) };
    case "index":
      return { ...expr, target: hoistTryExpr(expr.target, ctx, indent, lines), index: hoistTryExpr(expr.index, ctx, indent, lines) };
    case "slice_view":
      return { ...expr, target: hoistTryExpr(expr.target, ctx, indent, lines), start: hoistTryExpr(expr.start, ctx, indent, lines), end: hoistTryExpr(expr.end, ctx, indent, lines) };
    case "call":
      return { ...expr, args: expr.args.map((a) => hoistTryExpr(a, ctx, indent, lines)) };
    case "member_call":
      return { ...expr, target: hoistTryExpr(expr.target, ctx, indent, lines), args: expr.args.map((a) => hoistTryExpr(a, ctx, indent, lines)) };
    case "array_lit":
      return { ...expr, elements: expr.elements.map((e) => hoistTryExpr(e, ctx, indent, lines)) };
    case "struct_init":
      return { ...expr, fields: expr.fields.map((f) => ({ name: f.name, value: hoistTryExpr(f.value, ctx, indent, lines) })) };
    case "json_obj":
      return { ...expr, fields: expr.fields.map((f) => ({ name: f.name, value: hoistTryExpr(f.value, ctx, indent, lines) })) };
    case "json_encode":
      return { ...expr, value: hoistTryExpr(expr.value, ctx, indent, lines) };
    case "json_parse":
      return { ...expr, source: hoistTryExpr(expr.source, ctx, indent, lines) };
    default:
      return expr;
  }
}

function emitStmt(
  stmt: Stmt,
  ctx: EmitCtx,
  indent: string,
  lines: string[]
): void {
  switch (stmt.kind) {
    case "var": {
      const initExpr = hoistTryExpr(stmt.init, ctx, indent, lines, stmt.type);
      const inferredType = stmt.type ?? guessExprType(initExpr, ctx);
      if (inferredType) {
        ctx.varTypes.set(stmt.name, inferredType);
        lines.push(
          `${indent}${stmt.name}: ${emitTideType(inferredType)} = ${emitExpr(initExpr, ctx, inferredType)}`
        );
      } else {
        lines.push(`${indent}${stmt.name} := ${emitExpr(initExpr, ctx)}`);
      }
      declareVar(ctx, stmt.name, inferredType, stmt.mutable);
      if (stmt.name.startsWith("_")) {
        lines.push(`${indent}_ = ${stmt.name}`);
      }
      break;
    }

    case "assign": {
      const valExpr = hoistTryExpr(stmt.value, ctx, indent, lines);
      const lhs = emitLValue(stmt.target, ctx, true);
      const rhs = emitExpr(valExpr, ctx);
      lines.push(`${indent}${lhs} ${assignOp(stmt.op)} ${rhs}`);
      break;
    }

    case "if": {
      const cond = hoistTryExpr(stmt.cond, ctx, indent, lines);
      lines.push(`${indent}if ${emitExpr(cond, ctx)} {`);
      emitBlock(stmt.thenBranch, ctx, indent + "    ", lines);
      if (stmt.elseBranch) {
        lines.push(`${indent}} else {`);
        emitBlock(stmt.elseBranch, ctx, indent + "    ", lines);
      }
      lines.push(`${indent}}`);
      break;
    }

    case "while": {
      const plan = planLoop(ctx, stmt.body, { exprs: [stmt.cond] });
      emitMark(plan, indent, lines);
      if (needsHoist(stmt.cond)) {
        // The condition is evaluated again on every pass, inside the loop.
        lines.push(`${indent}for {`);
        emitLoopCond(stmt.cond, ctx, indent + "    ", lines);
      } else {
        lines.push(`${indent}for ${emitExpr(stmt.cond, ctx)} {`);
      }
      emitLoopBody(plan, stmt.body, ctx, indent + "    ", lines);
      lines.push(`${indent}}`);
      break;
    }

    case "for": {
      // A step that needs statements of its own cannot sit in Odin's loop
      // header. The loop is then written in a block of its own, and the
      // step runs at the top of every pass but the first, which is also
      // where a `continue` arrives.
      const split = needsHoist(stmt.step.value);
      const at = split ? indent + "    " : indent;
      const inner = at + "    ";
      if (split) lines.push(`${indent}{`);
      const initExpr = hoistTryExpr(stmt.init.init, ctx, at, lines, stmt.init.type);
      const initType = stmt.init.type ?? guessExprType(initExpr, ctx);
      if (initType) ctx.varTypes.set(stmt.init.name, initType);
      // The loop variable is declared outside the body and may hold a string.
      ctx.scopes?.push(new Map());
      declareVar(ctx, stmt.init.name, initType, stmt.init.mutable);
      const plan = planLoop(ctx, stmt.body, { exprs: [stmt.cond], stmts: [stmt.step] });
      const initStr = initType
        ? `${stmt.init.name}: ${emitTideType(initType)} = ${emitExpr(initExpr, ctx, initType)}`
        : `${stmt.init.name} := ${emitExpr(initExpr, ctx)}`;
      const stepStr = (value: Expr): string =>
        `${emitLValue(stmt.step.target, ctx, true)} ${assignOp(stmt.step.op)} ${emitExpr(value, ctx)}`;
      if (split) {
        const first = `_tide_f${(ctx.tryCounter ?? (ctx.tryCounter = { n: 0 })).n++}`;
        lines.push(`${at}${initStr}`);
        lines.push(`${at}${first} := true`);
        emitMark(plan, at, lines);
        lines.push(`${at}for {`);
        lines.push(`${inner}if !${first} {`);
        const stepValue = hoistTryExpr(stmt.step.value, ctx, inner + "    ", lines);
        lines.push(`${inner}    ${stepStr(stepValue)}`);
        lines.push(`${inner}}`);
        lines.push(`${inner}${first} = false`);
        emitLoopCond(stmt.cond, ctx, inner, lines);
      } else if (needsHoist(stmt.cond)) {
        emitMark(plan, at, lines);
        lines.push(`${at}for ${initStr}; ; ${stepStr(stmt.step.value)} {`);
        emitLoopCond(stmt.cond, ctx, inner, lines);
      } else {
        emitMark(plan, at, lines);
        lines.push(`${at}for ${initStr}; ${emitExpr(stmt.cond, ctx)}; ${stepStr(stmt.step.value)} {`);
      }
      emitLoopBody(plan, stmt.body, ctx, inner, lines);
      lines.push(`${at}}`);
      if (split) lines.push(`${indent}}`);
      ctx.scopes?.pop();
      break;
    }

    case "for_of": {
      const iterable = hoistTryExpr(stmt.iterable, ctx, indent, lines);
      const iterType = guessExprType(iterable, ctx);
      const isRef = stmt.iterable.kind === "var" && ctx.refParams.has(stmt.iterable.name);
      const rawIter = `${emitExpr(iterable, ctx)}${isRef ? "^" : ""}`;
      // What is iterated is evaluated once. If that allocates, the first
      // release would free it under the loop.
      const plan = !stmt.parallel && isPlace(stmt.iterable) ? planLoop(ctx, stmt.body) : undefined;

      if (iterType?.kind === "map") {
        if (stmt.indexVar) {
          ctx.varTypes.set(stmt.indexVar, iterType.key);
          ctx.varTypes.set(stmt.itemVar, iterType.value);
          emitMark(plan, indent, lines);
          lines.push(`${indent}for _tide_k, _tide_v in ${rawIter} {`);
          lines.push(`${indent}    ${stmt.indexVar} := _tide_k`);
          lines.push(`${indent}    ${stmt.itemVar} := _tide_v`);
          lines.push(`${indent}    _ = ${stmt.indexVar}`);
          lines.push(`${indent}    _ = ${stmt.itemVar}`);
        } else {
          ctx.varTypes.set(stmt.itemVar, iterType.key);
          emitMark(plan, indent, lines);
          lines.push(`${indent}for _tide_k in ${rawIter} {`);
          lines.push(`${indent}    ${stmt.itemVar} := _tide_k`);
          lines.push(`${indent}    _ = ${stmt.itemVar}`);
        }
        emitLoopBody(plan, stmt.body, ctx, indent + "    ", lines);
        lines.push(`${indent}}`);
        break;
      }

      const isStr = iterType?.kind === "prim" && iterType.name === "string";
      const elemType: TideType | undefined = isStr
        ? { kind: "prim", name: "u8" }
        : iterType?.kind === "slice" || iterType?.kind === "array" || iterType?.kind === "list"
        ? iterType.elem
        : undefined;
      if (elemType) ctx.varTypes.set(stmt.itemVar, elemType);
      if (stmt.indexVar) ctx.varTypes.set(stmt.indexVar, { kind: "prim", name: "i32" });

      // A string literal is untyped in Odin and cannot be transmuted as it is.
      const iterExpr = !isStr
        ? rawIter
        : iterable.kind === "string"
        ? `transmute([]u8)string(${rawIter})`
        : `transmute([]u8)${rawIter}`;

      if (stmt.parallel && stmt.iterable.kind === "var") {
        emitParallelForStmt(stmt, ctx, indent, lines);
        break;
      }

      emitMark(plan, indent, lines);
      if (stmt.indexVar) {
        lines.push(`${indent}for _tide_item, _tide_idx in ${iterExpr} {`);
        lines.push(`${indent}    ${stmt.indexVar}: i32 = i32(_tide_idx)`);
        lines.push(`${indent}    ${stmt.itemVar} := _tide_item`);
        lines.push(`${indent}    _ = ${stmt.indexVar}`);
        lines.push(`${indent}    _ = ${stmt.itemVar}`);
        emitLoopBody(plan, stmt.body, ctx, indent + "    ", lines);
        lines.push(`${indent}}`);
      } else {
        lines.push(`${indent}for _tide_item in ${iterExpr} {`);
        lines.push(`${indent}    ${stmt.itemVar} := _tide_item`);
        lines.push(`${indent}    _ = ${stmt.itemVar}`);
        emitLoopBody(plan, stmt.body, ctx, indent + "    ", lines);
        lines.push(`${indent}}`);
      }
      break;
    }

    case "parallel": {
      emitParallelTasksStmt(stmt, ctx, indent, lines);
      break;
    }

    case "match": {
      const subject = hoistTryExpr(stmt.subject, ctx, indent, lines);
      emitMatchStmt(subject === stmt.subject ? stmt : { ...stmt, subject }, ctx, indent, lines);
      break;
    }

    case "arena": {
      lines.push(`${indent}{`);
      const inner = indent + "    ";
      if (stmt.reclaimable) {
        lines.push(`${inner}${stmt.name}_pool: _tide_pool.Pool`);
        lines.push(`${inner}_tide_pool.init(&${stmt.name}_pool)`);
        lines.push(`${inner}defer _tide_pool.destroy(&${stmt.name}_pool)`);
        lines.push(`${inner}${stmt.name}_alloc := _tide_pool.allocator(&${stmt.name}_pool)`);
      } else {
        const size = stmt.sizeBytes ?? 65536;
        lines.push(`${inner}${stmt.name}_buf: [${size}]u8`);
        lines.push(`${inner}${stmt.name}: mem.Arena`);
        lines.push(`${inner}mem.arena_init(&${stmt.name}, ${stmt.name}_buf[:])`);
        lines.push(`${inner}${stmt.name}_alloc := mem.arena_allocator(&${stmt.name})`);
      }
      lines.push(`${inner}_ = ${stmt.name}_alloc`);
      ctx.localArenas.add(stmt.name);
      emitBlock(stmt.body, ctx, inner, lines);
      ctx.localArenas.delete(stmt.name);
      lines.push(`${indent}}`);
      break;
    }

    case "defer": {
      lines.push(`${indent}defer {`);
      emitBlock(stmt.body, ctx, indent + "    ", lines);
      lines.push(`${indent}}`);
      break;
    }

    case "break": {
      const loop = ctx.loops?.[ctx.loops.length - 1];
      if (loop) {
        lines.push(`${indent}_tide_x${loop.id} = true`);
        lines.push(`${indent}break _tide_b${loop.id}`);
      } else {
        lines.push(`${indent}break`);
      }
      break;
    }

    case "continue": {
      const loop = ctx.loops?.[ctx.loops.length - 1];
      lines.push(loop ? `${indent}break _tide_b${loop.id}` : `${indent}continue`);
      break;
    }

    case "return": {
      if (stmt.value) {
        const retExpr = hoistTryExpr(stmt.value, ctx, indent, lines);
        lines.push(`${indent}return ${emitExpr(retExpr, ctx)}`);
      } else {
        lines.push(`${indent}return`);
      }
      break;
    }

    case "discard": {
      const discExpr = hoistTryExpr(stmt.expr, ctx, indent, lines);
      lines.push(`${indent}_ = ${emitExpr(discExpr, ctx)}`);
      break;
    }

    case "expr": {
      const e = hoistTryExpr(stmt.expr, ctx, indent, lines);
      lines.push(`${indent}${emitExpr(e, ctx)}`);
      break;
    }
  }
}

function guessExprType(expr: Expr, ctx: EmitCtx): TideType | undefined {
  switch (expr.kind) {
    case "int":
      return { kind: "prim", name: "i32" };
    case "float":
      return { kind: "prim", name: "f64" };
    case "char":
      return { kind: "prim", name: "u8" };
    case "string":
    case "interp":
    case "json_obj":
    case "json_encode":
      return { kind: "prim", name: "string" };
    case "bool":
      return { kind: "prim", name: "bool" };
    case "var":
      return ctx.varTypes.get(expr.name) ?? ctx.global.consts.get(expr.name);
    case "unary":
      return expr.op === "!" ? { kind: "prim", name: "bool" } : guessExprType(expr.operand, ctx);
    case "binary":
      if (
        expr.op === "==" || expr.op === "!=" || expr.op === "<" ||
        expr.op === "<=" || expr.op === ">" || expr.op === ">=" ||
        expr.op === "&&" || expr.op === "||"
      ) {
        return { kind: "prim", name: "bool" };
      }
      return guessExprType(expr.left, ctx);
    case "cast":
      return expr.targetType;
    case "struct_init":
      return { kind: "named", name: expr.name };
    case "alloc":
      return { kind: "slice", elem: expr.elemType };
    case "list_new":
      return { kind: "list", elem: expr.elemType };
    case "map_new":
      return { kind: "map", key: expr.keyType, value: expr.valType };
    case "json_parse":
      return expr.fallible && expr.resultType ? expr.resultType : expr.targetType;
    case "coalesce":
      return guessExprType(expr.right, ctx);
    case "call": {
      if (expr.func === "clamp") return guessExprType(expr.args[0]!, ctx);
      if (expr.func === "json_from") return { kind: "prim", name: "Json" };
      const rt = ctx.global.funcReturnTypes.get(expr.func);
      return rt && rt.kind !== "void" ? rt : undefined;
    }
    case "field": {
      if (expr.field === "len") return { kind: "prim", name: "i32" };
      if (expr.target.kind === "var") {
        if (ctx.global.enums.has(expr.target.name)) {
          return { kind: "named", name: expr.target.name };
        }
        if (ctx.global.unions.has(expr.target.name)) {
          return { kind: "named", name: expr.target.name };
        }
      }
      const base = guessExprType(expr.target, ctx);
      if (base?.kind === "prim" && base.name === "Json") {
        return { kind: "prim", name: "Json" };
      }
      if (base?.kind === "list") {
        if (expr.member === "pop") return base.elem;
      }
      if (base?.kind === "map") {
        if (expr.member === "get") return base.value;
        if (expr.member === "has") return { kind: "prim", name: "bool" };
      }
      if (base?.kind === "named") {
        const ft = findEmbedFieldType(base.name, expr.field, ctx.global);
        return ft;
      }
      return undefined;
    }
    case "member_call": {
      if (expr.target.kind === "var" && ctx.global.unions.has(expr.target.name)) {
        return { kind: "named", name: expr.target.name };
      }
      const base = guessExprType(expr.target, ctx);
      if (base?.kind === "prim" && (base.name === "string" || base.name === "Json")) {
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
      if (base?.kind === "list") {
        if (expr.member === "pop") return base.elem;
      }
      if (base?.kind === "map") {
        if (expr.member === "get") return base.value;
        if (expr.member === "has") return { kind: "prim", name: "bool" };
      }
      if (base?.kind === "named") {
        const found = findEmbedMethod(base.name, expr.member, ctx.global);
        if (found) {
          const rt = ctx.global.funcReturnTypes.get(found.mangled);
          return rt && rt.kind !== "void" ? rt : undefined;
        }
      }
      return undefined;
    }
    case "index": {
      const base = guessExprType(expr.target, ctx);
      if (base?.kind === "prim" && base.name === "string") return { kind: "prim", name: "u8" };
      if (base?.kind === "prim" && base.name === "Json") return { kind: "prim", name: "Json" };
      if (base?.kind === "slice" || base?.kind === "array" || base?.kind === "list") return base.elem;
      return undefined;
    }
    case "coalesce":
      return guessExprType(expr.right, ctx);
    case "embed":
      return { kind: "prim", name: "string" };
    case "tagged_template": {
      const rt = ctx.global.funcReturnTypes.get(expr.tag);
      return rt && rt.kind !== "void" ? rt : undefined;
    }
    case "array_zero":
      return { kind: "array", size: expr.size, elem: expr.elemType };
    case "match_expr":
      return expr.arms.length > 0 ? guessExprType(expr.arms[0]!.value, ctx) : undefined;
    case "slice_view": {
      const base = guessExprType(expr.target, ctx);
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

function emitMatchStmt(
  stmt: Extract<Stmt, { kind: "match" }>,
  ctx: EmitCtx,
  indent: string,
  lines: string[]
): void {
  const subjType = guessExprType(stmt.subject, ctx);
  const subjIsRef =
    stmt.subject.kind === "var" && ctx.refParams.has(stmt.subject.name);
  const subjStr = `${emitExpr(stmt.subject, ctx)}${subjIsRef ? "^" : ""}`;

  const unionDecl =
    subjType?.kind === "named" ? ctx.global.unions.get(subjType.name) : undefined;
  const enumDecl =
    subjType?.kind === "named" ? ctx.global.enums.get(subjType.name) : undefined;
  const hasDefault = stmt.arms.some((a) => a.kind === "default");
  const hasGuards = stmt.arms.some((a) => Boolean(a.guard));

  if (hasGuards) {
    const id = ctx.tryCounter ? ctx.tryCounter.n++ : 0;
    const subjTmp = `_tide_ms_${id}`;
    const doneTmp = `_tide_md_${id}`;
    lines.push(`${indent}{`);
    const inner = indent + "    ";
    lines.push(`${inner}${subjTmp} := ${subjStr}`);
    lines.push(`${inner}${doneTmp} := false`);
    for (const arm of stmt.arms) {
      if (arm.kind === "default") {
        lines.push(`${inner}if !${doneTmp} {`);
        lines.push(`${inner}    ${doneTmp} = true`);
        emitBlock(arm.body, ctx, inner + "    ", lines);
        lines.push(`${inner}}`);
      } else if (unionDecl) {
        const vName = arm.variant!;
        const wName = `${unionDecl.name}_${vName}`;
        lines.push(`${inner}if !${doneTmp} {`);
        lines.push(`${inner}    if _m, _ok := ${subjTmp}.(${wName}); _ok {`);
        if (arm.binding) {
          const variant = unionDecl.variants.find((v) => v.name === vName);
          if (variant?.payload) ctx.varTypes.set(arm.binding, variant.payload);
          if (arm.binding === "_") {
            lines.push(`${inner}        _ = _m.value`);
          } else {
            lines.push(`${inner}        ${arm.binding} := _m.value`);
            lines.push(`${inner}        _ = ${arm.binding}`);
          }
        } else {
          lines.push(`${inner}        _ = _m`);
        }
        if (arm.guard) {
          lines.push(`${inner}        if ${emitExpr(arm.guard, ctx)} {`);
          lines.push(`${inner}            ${doneTmp} = true`);
          emitBlock(arm.body, ctx, inner + "            ", lines);
          lines.push(`${inner}        }`);
        } else {
          lines.push(`${inner}        ${doneTmp} = true`);
          emitBlock(arm.body, ctx, inner + "        ", lines);
        }
        lines.push(`${inner}    }`);
        lines.push(`${inner}}`);
      } else if (enumDecl) {
        const cond = arm.guard
          ? `(${subjTmp} == .${arm.variant!}) && (${emitExpr(arm.guard, ctx)})`
          : `${subjTmp} == .${arm.variant!}`;
        lines.push(`${inner}if !${doneTmp} && ${cond} {`);
        lines.push(`${inner}    ${doneTmp} = true`);
        emitBlock(arm.body, ctx, inner + "    ", lines);
        lines.push(`${inner}}`);
      } else if (arm.literal) {
        const lit = arm.literal;
        let litStr = "";
        if (lit.kind === "int") litStr = lit.raw ?? `${lit.value}`;
        else if (lit.kind === "bool") litStr = `${lit.value}`;
        else if (lit.kind === "char") litStr = `u8('${lit.raw}')`;
        else if (lit.kind === "string") litStr = JSON.stringify(lit.value);
        const cond = arm.guard
          ? `(${subjTmp} == ${litStr}) && (${emitExpr(arm.guard, ctx)})`
          : `${subjTmp} == ${litStr}`;
        lines.push(`${inner}if !${doneTmp} && ${cond} {`);
        lines.push(`${inner}    ${doneTmp} = true`);
        emitBlock(arm.body, ctx, inner + "    ", lines);
        lines.push(`${inner}}`);
      }
    }
    lines.push(`${indent}}`);
    return;
  }

  if (unionDecl) {
    const switchKw = hasDefault ? "#partial switch" : "switch";
    lines.push(`${indent}${switchKw} _m in ${subjStr} {`);
    for (const arm of stmt.arms) {
      if (arm.kind === "default") {
        lines.push(`${indent}case:`);
        emitBlock(arm.body, ctx, indent + "    ", lines);
      } else {
        const vName = arm.variant!;
        const wName = `${unionDecl.name}_${vName}`;
        lines.push(`${indent}case ${wName}:`);
        if (arm.binding) {
          const variant = unionDecl.variants.find((v) => v.name === vName);
          if (variant?.payload) {
            ctx.varTypes.set(arm.binding, variant.payload);
          }
          if (arm.binding === "_") {
            lines.push(`${indent}    _ = _m.value`);
          } else {
            lines.push(`${indent}    ${arm.binding} := _m.value`);
          }
        }
        emitBlock(arm.body, ctx, indent + "    ", lines);
      }
    }
    lines.push(`${indent}}`);
  } else if (enumDecl) {
    const switchKw = hasDefault ? "#partial switch" : "switch";
    lines.push(`${indent}${switchKw} ${subjStr} {`);
    for (const arm of stmt.arms) {
      if (arm.kind === "default") {
        lines.push(`${indent}case:`);
      } else {
        lines.push(`${indent}case .${arm.variant!}:`);
      }
      emitBlock(arm.body, ctx, indent + "    ", lines);
    }
    lines.push(`${indent}}`);
  } else {
    // Primitive switch
    lines.push(`${indent}switch ${subjStr} {`);
    for (const arm of stmt.arms) {
      if (arm.kind === "default") {
        lines.push(`${indent}case:`);
      } else if (arm.literal) {
        const lit = arm.literal;
        let litStr = "";
        if (lit.kind === "int") litStr = lit.raw ?? `${lit.value}`;
        else if (lit.kind === "bool") litStr = `${lit.value}`;
        else if (lit.kind === "char") litStr = `u8('${lit.raw}')`;
        else if (lit.kind === "string") litStr = JSON.stringify(lit.value);
        lines.push(`${indent}case ${litStr}:`);
      }
      emitBlock(arm.body, ctx, indent + "    ", lines);
    }
    lines.push(`${indent}}`);
  }
}

function emitLValue(lv: LValue, ctx: EmitCtx, isTopLevel: boolean): string {
  switch (lv.kind) {
    case "var": {
      if (isTopLevel && ctx.refParams.has(lv.name)) {
        return `${lv.name}^`;
      }
      return lv.name;
    }
    case "field": {
      return `${emitLValue(lv.target, ctx, false)}.${lv.field}`;
    }
    case "index": {
      const base = emitLValue(lv.target, ctx, false);
      const needsDeref =
        lv.target.kind === "var" && ctx.refParams.has(lv.target.name);
      return `${base}${needsDeref ? "^" : ""}[${emitExpr(lv.index, ctx)}]`;
    }
  }
}

function extractJsonFieldChain(
  expr: Expr,
  ctx: EmitCtx
): { root: Expr; keys: string[] } | undefined {
  const keys: string[] = [];
  let cur: Expr = expr;
  while (cur.kind === "field" && cur.field !== "len") {
    const t = guessExprType(cur.target, ctx);
    if (t?.kind === "prim" && t.name === "Json") {
      keys.push(cur.field);
      cur = cur.target;
    } else {
      break;
    }
  }
  if (keys.length === 0) return undefined;
  keys.reverse();
  return { root: cur, keys };
}

function getOptionUnion(
  t: TideType,
  global: GlobalCtx
): { unionName: string; innerType: TideType } | undefined {
  if (t.kind !== "named") return undefined;
  const u = global.unions.get(t.name);
  if (!u || u.variants.length !== 2) return undefined;
  const someV = u.variants.find((v) => v.name === "Some" && v.payload);
  const noneV = u.variants.find((v) => v.name === "None" && !v.payload);
  if (!someV || !noneV || !someV.payload) return undefined;
  return { unionName: u.name, innerType: someV.payload };
}

function structHasOptionField(
  structName: string,
  global: GlobalCtx,
  visited = new Set<string>()
): boolean {
  if (visited.has(structName)) return false;
  visited.add(structName);
  const s = global.structs.get(structName);
  if (!s) return false;
  for (const f of s.fields) {
    if (getOptionUnion(f.type, global)) return true;
    if (f.type.kind === "named" && structHasOptionField(f.type.name, global, visited)) {
      return true;
    }
  }
  return false;
}

function emitStructDefaultLiteral(structName: string, ctx: EmitCtx): string {
  const sDecl = ctx.global.structs.get(structName);
  if (!sDecl) return `${structName}{}`;
  const parts: string[] = [];
  for (const f of sDecl.fields) {
    const opt = getOptionUnion(f.type, ctx.global);
    if (opt) {
      parts.push(`${f.name} = ${opt.unionName}_None{}`);
    } else if (f.defaultValue) {
      parts.push(`${f.name} = ${emitExpr(f.defaultValue, ctx, f.type)}`);
    } else if (f.type.kind === "named" && ctx.global.structs.has(f.type.name)) {
      parts.push(`${f.name} = ${emitStructDefaultLiteral(f.type.name, ctx)}`);
    }
  }
  return `${structName}{${parts.join(", ")}}`;
}

function emitDecodeJsonValueLines(
  valVar: string,
  targetLhs: string,
  targetType: TideType,
  indent: string,
  ctx: EmitCtx,
  out: string[]
): void {
  if (targetType.kind === "prim") {
    if (targetType.name === "string" || targetType.name === "Json") {
      out.push(`${indent}if _sv, _sok := ${valVar}.(_tide_json.String); _sok { ${targetLhs} = _sv }`);
      return;
    }
    if (targetType.name === "bool") {
      out.push(`${indent}if _bv, _bok := ${valVar}.(_tide_json.Boolean); _bok { ${targetLhs} = _bv }`);
      return;
    }
    const odinT = emitTideType(targetType);
    out.push(
      `${indent}if _iv, _iok := ${valVar}.(_tide_json.Integer); _iok { ${targetLhs} = ${odinT}(_iv) } else if _fv, _fok := ${valVar}.(_tide_json.Float); _fok { ${targetLhs} = ${odinT}(_fv) }`
    );
    return;
  }
  if (targetType.kind === "named" && ctx.global.structs.has(targetType.name)) {
    const subName = targetType.name;
    out.push(`${indent}if _mb, _merr := _tide_json.marshal(${valVar}, {}, context.temp_allocator); _merr == nil {`);
    if (structHasOptionField(subName, ctx.global)) {
      const subDec = ensureJsonStructDecoder(subName, ctx);
      out.push(`${indent}    if _sub, _sub_ok := ${subDec}(string(_mb)); _sub_ok { ${targetLhs} = _sub }`);
    } else {
      const defLit = emitStructDefaultLiteral(subName, ctx);
      out.push(`${indent}    _sub := ${defLit}`);
      out.push(`${indent}    if _uerr := _tide_json.unmarshal(_mb, &_sub, .JSON, context.temp_allocator); _uerr == nil { ${targetLhs} = _sub }`);
    }
    out.push(`${indent}}`);
    return;
  }
  const odinT = emitTideType(targetType);
  out.push(`${indent}if _mb, _merr := _tide_json.marshal(${valVar}, {}, context.temp_allocator); _merr == nil {`);
  out.push(`${indent}    _sub: ${odinT}`);
  out.push(`${indent}    if _uerr := _tide_json.unmarshal(_mb, &_sub, .JSON, context.temp_allocator); _uerr == nil { ${targetLhs} = _sub }`);
  out.push(`${indent}}`);
}

function ensureJsonStructDecoder(structName: string, ctx: EmitCtx): string {
  const fnName = `_tide_decode_json_${structName}`;
  if (ctx.global.emittedJsonDecoders.has(fnName)) return fnName;
  ctx.global.emittedJsonDecoders.add(fnName);

  const sDecl = ctx.global.structs.get(structName);
  const defLit = emitStructDefaultLiteral(structName, ctx);
  const h: string[] = [
    `${fnName} :: proc(raw: string) -> (out: ${structName}, ok: bool) {`,
    `    out = ${defLit}`,
    `    v, err := _tide_json.parse(transmute([]u8)raw, _tide_json.DEFAULT_SPECIFICATION, true, context.temp_allocator)`,
    `    if err != .None { return out, false }`,
    `    obj, is_obj := v.(_tide_json.Object)`,
    `    if !is_obj { return out, false }`,
  ];
  for (const f of sDecl?.fields ?? []) {
    const keyLit = JSON.stringify(f.name);
    const opt = getOptionUnion(f.type, ctx.global);
    h.push(`    if fv, exists := obj[${keyLit}]; exists && fv != nil {`);
    if (opt) {
      const innerT = emitTideType(opt.innerType);
      const innerDef =
        opt.innerType.kind === "named" && ctx.global.structs.has(opt.innerType.name)
          ? emitStructDefaultLiteral(opt.innerType.name, ctx)
          : `${innerT}{}`;
      const initLine =
        opt.innerType.kind === "prim"
          ? `        _opt_v: ${innerT}`
          : `        _opt_v := ${innerDef}`;
      h.push(initLine);
      emitDecodeJsonValueLines("fv", "_opt_v", opt.innerType, "        ", ctx, h);
      h.push(`        out.${f.name} = ${opt.unionName}_Some{value = _opt_v}`);
    } else {
      emitDecodeJsonValueLines("fv", `out.${f.name}`, f.type, "        ", ctx, h);
    }
    h.push(`    }`);
  }
  h.push(`    return out, true`, `}`, "");
  ctx.global.extraJsonHelpers.push(...h);
  return fnName;
}

function ensureJsonOptParser(structName: string, ctx: EmitCtx): string {
  const fnName = `_tide_from_json_opt_${structName}`;
  if (ctx.global.emittedJsonDecoders.has(fnName)) return fnName;
  ctx.global.emittedJsonDecoders.add(fnName);
  const dec = ensureJsonStructDecoder(structName, ctx);
  ctx.global.extraJsonHelpers.push(
    `${fnName} :: proc(raw: string) -> ${structName} {`,
    `    out, _ := ${dec}(raw)`,
    `    return out`,
    `}`,
    ""
  );
  return fnName;
}

function ensureJsonTryParser(
  targetType: ValueType,
  resultUnionName: string,
  ctx: EmitCtx
): string {
  const fnName = `_tide_try_json_${resultUnionName}`;
  if (ctx.global.emittedJsonDecoders.has(fnName)) return fnName;
  ctx.global.emittedJsonDecoders.add(fnName);

  const h: string[] = [`${fnName} :: proc(raw: string) -> ${resultUnionName} {`];
  if (targetType.kind === "named" && structHasOptionField(targetType.name, ctx.global)) {
    const dec = ensureJsonStructDecoder(targetType.name, ctx);
    h.push(
      `    out, ok := ${dec}(raw)`,
      `    if !ok { return ${resultUnionName}_Err{value = "invalid JSON"} }`,
      `    return ${resultUnionName}_Ok{value = out}`
    );
  } else if (targetType.kind === "named" && ctx.global.structs.has(targetType.name)) {
    const defLit = emitStructDefaultLiteral(targetType.name, ctx);
    h.push(
      `    out := ${defLit}`,
      `    if err := _tide_json.unmarshal(transmute([]u8)raw, &out, .JSON, context.temp_allocator); err != nil {`,
      `        return ${resultUnionName}_Err{value = "invalid JSON"}`,
      `    }`,
      `    return ${resultUnionName}_Ok{value = out}`
    );
  } else {
    const odinT = emitValueType(targetType);
    h.push(
      `    out: ${odinT}`,
      `    if err := _tide_json.unmarshal(transmute([]u8)raw, &out, .JSON, context.temp_allocator); err != nil {`,
      `        return ${resultUnionName}_Err{value = "invalid JSON"}`,
      `    }`,
      `    return ${resultUnionName}_Ok{value = out}`
    );
  }
  h.push(`}`, "");
  ctx.global.extraJsonHelpers.push(...h);
  return fnName;
}

function emitExpr(expr: Expr, ctx: EmitCtx, expected?: TideType): string {
  switch (expr.kind) {
    case "int":
      // `raw` is set when the value is too large for a JavaScript number.
      return expr.raw ?? `${expr.value}`;
    case "float":
      return expr.raw ?? `${expr.value}`;
    case "char":
      return `u8('${expr.raw}')`;
    case "string":
      return JSON.stringify(expr.value);
    case "interp": {
      let fmtStr = "";
      const fmtArgs: string[] = [];
      for (const p of expr.parts) {
        if (typeof p === "string") {
          fmtStr += p.replaceAll("%", "%%").replaceAll("{", "{{").replaceAll("}", "}}");
        } else {
          fmtStr += "%v";
          fmtArgs.push(emitExpr(p, ctx));
        }
      }
      return `fmt.tprintf(${JSON.stringify(fmtStr)}, ${fmtArgs.join(", ")})`;
    }
    case "bool":
      return `${expr.value}`;
    case "var":
      return expr.name;
    case "borrow": {
      if (expr.target.kind === "var") {
        const name = expr.target.name;
        if (ctx.arenaParams.has(name)) return name;
        if (ctx.localArenas.has(name)) return `${name}_alloc`;
        return ctx.refParams.has(name) ? name : `&${name}`;
      }
      return `&${emitLValue(expr.target, ctx, false)}`;
    }
    case "unary":
      return `${expr.op}${emitExpr(expr.operand, ctx)}`;
    case "binary": {
      if (expr.op === "+") {
        const lt = guessExprType(expr.left, ctx);
        if (lt?.kind === "prim" && lt.name === "string") {
          return `fmt.tprintf("%s%s", ${emitExpr(expr.left, ctx)}, ${emitExpr(expr.right, ctx)})`;
        }
      }
      // In Odin, bitwise XOR is '~' (not '^')
      const odinOp = expr.op === "^" ? "~" : expr.op;
      return `(${emitExpr(expr.left, ctx)} ${odinOp} ${emitExpr(expr.right, ctx)})`;
    }
    case "cast": {
      const srcT = guessExprType(expr.expr, ctx);
      if (
        srcT?.kind === "prim" &&
        expr.targetType.kind === "prim" &&
        ((srcT.name === "string" && expr.targetType.name === "Json") ||
          (srcT.name === "Json" && expr.targetType.name === "string"))
      ) {
        return emitExpr(expr.expr, ctx);
      }
      return `${emitValueType(expr.targetType)}(${emitExpr(expr.expr, ctx)})`;
    }
    case "field": {
      // Enum.Variant
      if (expr.target.kind === "var" && ctx.global.enums.has(expr.target.name)) {
        return `${expr.target.name}.${expr.field}`;
      }
      // Union.UnitVariant
      if (expr.target.kind === "var" && ctx.global.unions.has(expr.target.name)) {
        return `${expr.target.name}(${expr.target.name}_${expr.field}{})`;
      }
      const targetType = guessExprType(expr.target, ctx);
      if (targetType?.kind === "prim" && targetType.name === "Json") {
        if (expr.field === "len") {
          const tStr = emitExpr(expr.target, ctx);
          return `_tide_erg_json.array_len(${tStr})`;
        }
        const chain = extractJsonFieldChain(expr, ctx);
        if (chain && chain.keys.length > 1) {
          const rootStr = emitExpr(chain.root, ctx);
          const keysLit = `[]string{${chain.keys.map((k) => JSON.stringify(k)).join(", ")}}`;
          return `_tide_erg_json.get_path_raw(${rootStr}, ${keysLit})`;
        }
        const tStr = emitExpr(expr.target, ctx);
        return `_tide_erg_json.get_raw(${tStr}, ${JSON.stringify(expr.field)})`;
      }
      // .len on slice, array, or string
      if (expr.field === "len") {
        if (
          targetType?.kind === "slice" ||
          targetType?.kind === "array" ||
          targetType?.kind === "list" ||
          targetType?.kind === "map" ||
          (targetType?.kind === "prim" && targetType.name === "string")
        ) {
          const isRef =
            expr.target.kind === "var" && ctx.refParams.has(expr.target.name);
          return `i32(len(${emitExpr(expr.target, ctx)}${isRef ? "^" : ""}))`;
        }
      }
      return `${emitExpr(expr.target, ctx)}.${expr.field}`;
    }
    case "member_call": {
      // Union.Variant(payload)
      if (expr.target.kind === "var" && ctx.global.unions.has(expr.target.name)) {
        const uName = expr.target.name;
        const wName = `${uName}_${expr.member}`;
        const argStr = emitExpr(expr.args[0]!, ctx);
        return `${uName}(${wName}{value = ${argStr}})`;
      }
      const targetType = guessExprType(expr.target, ctx);
      const tStr = emitExpr(expr.target, ctx);
      const m = expr.member;
      if (targetType?.kind === "prim" && targetType.name === "Json") {
        const chain = extractJsonFieldChain(expr.target, ctx);
        if (chain && chain.keys.length >= 1) {
          const rootStr = emitExpr(chain.root, ctx);
          const keysLit = `[]string{${chain.keys.map((k) => JSON.stringify(k)).join(", ")}}`;
          if (m === "str") return `_tide_erg_json.get_path_str(${rootStr}, ${keysLit}, "")`;
          if (m === "i64") return `_tide_erg_json.get_path_i64(${rootStr}, ${keysLit}, 0)`;
          if (m === "bool") return `_tide_erg_json.get_path_bool(${rootStr}, ${keysLit}, false)`;
          if (m === "has") {
            const fullKeys = `[]string{${[...chain.keys.map((k) => JSON.stringify(k)), emitExpr(expr.args[0]!, ctx)].join(", ")}}`;
            return `_tide_erg_json.has_path(${rootStr}, ${fullKeys})`;
          }
        }
        if (m === "str") return `_tide_erg_json.as_str(${tStr}, "")`;
        if (m === "raw") return tStr;
        if (m === "compact") return `_tide_erg_json.compact(${tStr})`;
        if (m === "i64") return `_tide_erg_json.as_i64(${tStr}, 0)`;
        if (m === "bool") return `_tide_erg_json.as_bool(${tStr}, false)`;
        if (m === "is_valid") return `_tide_erg_json.is_valid(${tStr})`;
        if (m === "has") return `_tide_erg_json.has_key(${tStr}, ${emitExpr(expr.args[0]!, ctx)})`;
        const unq = `_tide_erg_json.as_str(${tStr}, "")`;
        if (m === "trim") return `_tide_erg_str.trim_space(${unq})`;
        if (m === "lower") return `_tide_erg_str.to_lower(${unq}, context.temp_allocator)`;
        if (m === "upper") return `_tide_erg_str.to_upper(${unq}, context.temp_allocator)`;
        if (m === "contains") return `_tide_erg_str.contains(${unq}, ${emitExpr(expr.args[0]!, ctx)})`;
        if (m === "starts_with") return `_tide_erg_str.has_prefix(${unq}, ${emitExpr(expr.args[0]!, ctx)})`;
        if (m === "ends_with") return `_tide_erg_str.has_suffix(${unq}, ${emitExpr(expr.args[0]!, ctx)})`;
      }
      if (targetType?.kind === "prim" && targetType.name === "string") {
        if (m === "trim") return `_tide_erg_str.trim_space(${tStr})`;
        if (m === "lower") return `_tide_erg_str.to_lower(${tStr}, context.temp_allocator)`;
        if (m === "upper") return `_tide_erg_str.to_upper(${tStr}, context.temp_allocator)`;
        if (m === "contains") return `_tide_erg_str.contains(${tStr}, ${emitExpr(expr.args[0]!, ctx)})`;
        if (m === "starts_with") return `_tide_erg_str.has_prefix(${tStr}, ${emitExpr(expr.args[0]!, ctx)})`;
        if (m === "ends_with") return `_tide_erg_str.has_suffix(${tStr}, ${emitExpr(expr.args[0]!, ctx)})`;
        if (m === "index_of") return `i32(_tide_erg_str.index(${tStr}, ${emitExpr(expr.args[0]!, ctx)}))`;
        if (m === "slice") return `_tide_erg_io.str_slice(${tStr}, i32(${emitExpr(expr.args[0]!, ctx)}), i32(${emitExpr(expr.args[1]!, ctx)}))`;
        if (m === "parse_i64") return `_tide_erg_io.str_parse_i64(${tStr}, i64(${emitExpr(expr.args[0]!, ctx)}))`;
      }
      if (targetType?.kind === "list") {
        const isRef = expr.target.kind === "var" && ctx.refParams.has(expr.target.name);
        const ptr = isRef ? tStr : `&${tStr}`;
        if (m === "push") return `append(${ptr}, ${emitExpr(expr.args[0]!, ctx, targetType.elem)})`;
        if (m === "clear") return `clear(${ptr})`;
        if (m === "pop") return `pop(${ptr})`;
      }
      if (targetType?.kind === "map") {
        const isRef = expr.target.kind === "var" && ctx.refParams.has(expr.target.name);
        const deref = isRef ? `${tStr}^` : tStr;
        const ptr = isRef ? tStr : `&${tStr}`;
        if (m === "set") {
          const kStr = emitExpr(expr.args[0]!, ctx, targetType.key);
          const vStr = emitExpr(expr.args[1]!, ctx, targetType.value);
          return `${deref}[${kStr}] = ${vStr}`;
        }
        if (m === "has") {
          const kStr = emitExpr(expr.args[0]!, ctx, targetType.key);
          return `((${kStr}) in ${deref})`;
        }
        if (m === "get") {
          const kStr = emitExpr(expr.args[0]!, ctx, targetType.key);
          const fbStr = emitExpr(expr.args[1]!, ctx, targetType.value);
          return `(${deref}[${kStr}] if (${kStr}) in ${deref} else ${fbStr})`;
        }
        if (m === "del") {
          const kStr = emitExpr(expr.args[0]!, ctx, targetType.key);
          return `delete_key(${ptr}, ${kStr})`;
        }
      }
      if (targetType?.kind === "named") {
        const found = findEmbedMethod(targetType.name, m, ctx.global);
        if (found) {
          const selfParam = found.params[0];
          const isRefTarget = expr.target.kind === "var" && ctx.refParams.has(expr.target.name);
          const chainSuffix = found.chain.length > 0 ? `.${found.chain.join(".")}` : "";
          let selfArg = `${tStr}${chainSuffix}`;
          if (found.chain.length > 0) {
            if (selfParam?.kind === "ref") {
              selfArg = `&${tStr}${chainSuffix}`;
            }
          } else {
            if (selfParam?.kind === "ref" && !isRefTarget) {
              selfArg = `&${tStr}`;
            } else if (selfParam?.kind === "value" && isRefTarget) {
              selfArg = `${tStr}^`;
            }
          }
          const rest = expr.args.map((a) => emitExpr(a, ctx));
          return `${found.mangled}(${[selfArg, ...rest].join(", ")})`;
        }
      }
      return `${tStr}.${m}(${expr.args.map((a) => emitExpr(a, ctx)).join(", ")})`;
    }
    case "index": {
      const targetType = guessExprType(expr.target, ctx);
      if (targetType?.kind === "prim" && targetType.name === "Json") {
        return `_tide_erg_json.array_get(${emitExpr(expr.target, ctx)}, i32(${emitExpr(expr.index, ctx)}))`;
      }
      const base = emitExpr(expr.target, ctx);
      const needsDeref =
        expr.target.kind === "var" && ctx.refParams.has(expr.target.name);
      return `${base}${needsDeref ? "^" : ""}[${emitExpr(expr.index, ctx)}]`;
    }
    case "slice_view": {
      const base = emitExpr(expr.target, ctx);
      const needsDeref =
        expr.target.kind === "var" && ctx.refParams.has(expr.target.name);
      return `${base}${needsDeref ? "^" : ""}[${emitExpr(expr.start, ctx)}:${emitExpr(expr.end, ctx)}]`;
    }
    case "array_lit": {
      const elemExpected = expected?.kind === "array" ? expected.elem : undefined;
      const elems = expr.elements
        .map((e) => emitExpr(e, ctx, elemExpected))
        .join(", ");
      if (expected?.kind === "array") {
        return `${emitValueType(expected)}{${elems}}`;
      }
      return `[${expr.elements.length}]i32{${elems}}`;
    }
    case "call": {
      if (expr.func === "clamp") {
        const t = guessExprType(expr.args[0]!, ctx);
        return `clamp(${emitExpr(expr.args[0]!, ctx, t)}, ${emitExpr(expr.args[1]!, ctx, t)}, ${emitExpr(expr.args[2]!, ctx, t)})`;
      }
      if (expr.func === "json_from") {
        return emitExpr(expr.args[0]!, ctx);
      }
      if (expr.func === "spawn" && expr.args[0]?.kind === "var") {
        return `_tide_iso_spawn(_TIDE_ISO_ID_${expr.args[0].name})`;
      }
      if (expr.func === "send") {
        return `_tide_iso_send(${emitExpr(expr.args[0]!, ctx)}, ${emitExpr(expr.args[1]!, ctx)})`;
      }
      if (expr.func === "after") {
        return `_tina.ctx_register_timer(u64(${emitExpr(expr.args[0]!, ctx)}) * 1_000_000, _tina.Message_Tag(_TIDE_ISO_TIMER_BASE + u16(${emitExpr(expr.args[1]!, ctx)})))`;
      }
      if (expr.func === "self_handle") {
        return `i64(u64(_tina.ctx_self_handle()))`;
      }
      if (expr.func === "stop_isolates") {
        return `_tina_os.exit(0)`;
      }
      if (expr.func === "run_isolates" && expr.args[1]?.kind === "var") {
        return `_tide_iso_run(${emitExpr(expr.args[0]!, ctx)}, _TIDE_ISO_ID_${expr.args[1].name})`;
      }
      const args = expr.args.map((a) => emitExpr(a, ctx)).join(", ");
      if (expr.func === "assert") return ctx.global.testMode ? `_tide_test_assert(${args})` : `assert(${args})`;
      if (expr.func === "print") return `fmt.print(${args})`;
      if (expr.func === "println") return `fmt.println(${args})`;
      const odinQualified = ctx.global.odinExternCalls.get(expr.func);
      if (odinQualified) return `${odinQualified}(${args})`;
      return `${expr.func}(${args})`;
    }
    case "alloc": {
      const allocExpr = ctx.arenaParams.has(expr.arena)
        ? expr.arena
        : `${expr.arena}_alloc`;
      return `make([]${emitValueType(expr.elemType)}, ${emitExpr(expr.count, ctx)}, ${allocExpr})`;
    }
    case "list_new": {
      const allocExpr = ctx.arenaParams.has(expr.arena)
        ? expr.arena
        : `${expr.arena}_alloc`;
      const capStr = expr.cap ? emitExpr(expr.cap, ctx) : "16";
      return `make([dynamic]${emitValueType(expr.elemType)}, 0, ${capStr}, ${allocExpr})`;
    }
    case "map_new": {
      const allocExpr = ctx.arenaParams.has(expr.arena)
        ? expr.arena
        : `${expr.arena}_alloc`;
      const capStr = expr.cap ? emitExpr(expr.cap, ctx) : "16";
      return `make(map[${emitValueType(expr.keyType)}]${emitValueType(expr.valType)}, ${capStr}, ${allocExpr})`;
    }
    case "struct_init": {
      const provided = new Map<string, Expr>();
      for (const f of expr.fields) provided.set(f.name, f.value);
      return emitStructLiteral(expr.name, provided, ctx);
    }
    case "json_obj":
      return `_tide_to_json(${emitAnonJsonStruct(expr, ctx)})`;
    case "json_encode": {
      const isRef = expr.value.kind === "var" && ctx.refParams.has(expr.value.name);
      return `_tide_to_json(${emitExpr(expr.value, ctx)}${isRef ? "^" : ""})`;
    }
    case "json_parse": {
      const srcCode = emitExpr(expr.source, ctx);
      if (expr.fallible && expr.resultType?.kind === "named") {
        const helper = ensureJsonTryParser(expr.targetType, expr.resultType.name, ctx);
        return `${helper}(${srcCode})`;
      }
      if (expr.targetType.kind === "named") {
        if (structHasOptionField(expr.targetType.name, ctx.global)) {
          const helper = ensureJsonOptParser(expr.targetType.name, ctx);
          return `${helper}(${srcCode})`;
        }
        const sDecl = ctx.global.structs.get(expr.targetType.name);
        if (sDecl && sDecl.fields.some((f) => f.defaultValue)) {
          const defParts = sDecl.fields
            .filter((f) => f.defaultValue)
            .map((f) => `${f.name} = ${emitExpr(f.defaultValue!, ctx, f.type)}`);
          return `_tide_from_json_def(${expr.targetType.name}{${defParts.join(", ")}}, ${srcCode})`;
        }
      }
      return `_tide_from_json(${emitValueType(expr.targetType)}, ${srcCode})`;
    }
    case "coalesce": {
      const lt = guessExprType(expr.left, ctx);
      if (lt?.kind === "named") {
        const u = ctx.global.unions.get(lt.name);
        const okVar =
          u?.variants.find((v) => v.name === "Some" && v.payload) ??
          u?.variants.find((v) => v.name === "Ok" && v.payload);
        if (okVar?.payload) {
          const fnName = `_tide_coalesce_${lt.name}`;
          if (!ctx.global.emittedJsonDecoders.has(fnName)) {
            ctx.global.emittedJsonDecoders.add(fnName);
            const innerT = emitTideType(okVar.payload);
            ctx.global.extraJsonHelpers.push(
              `${fnName} :: proc(v: ${lt.name}, fallback: ${innerT}) -> ${innerT} {`,
              `    if _ok, _is_ok := v.(${lt.name}_${okVar.name}); _is_ok { return _ok.value }`,
              `    return fallback`,
              `}`,
              ""
            );
          }
          return `${fnName}(${emitExpr(expr.left, ctx)}, ${emitExpr(expr.right, ctx, okVar.payload)})`;
        }
      }
      const rt = guessExprType(expr.right, ctx);
      const rStr = emitExpr(expr.right, ctx);
      const chain = extractJsonFieldChain(expr.left, ctx);
      if (chain && chain.keys.length >= 1) {
        const rootStr = emitExpr(chain.root, ctx);
        const keysLit = `[]string{${chain.keys.map((k) => JSON.stringify(k)).join(", ")}}`;
        if (rt?.kind === "prim" && rt.name === "bool") {
          return `_tide_erg_json.get_path_bool(${rootStr}, ${keysLit}, ${rStr})`;
        }
        if (rt?.kind === "prim" && rt.name !== "string" && rt.name !== "Json") {
          return `${emitValueType(rt)}(_tide_erg_json.get_path_i64(${rootStr}, ${keysLit}, i64(${rStr})))`;
        }
        return `_tide_erg_json.get_path_str(${rootStr}, ${keysLit}, ${rStr})`;
      }
      const lStr = emitExpr(expr.left, ctx);
      if (rt?.kind === "prim" && rt.name === "bool") {
        return `_tide_erg_json.as_bool(${lStr}, ${rStr})`;
      }
      if (rt?.kind === "prim" && rt.name !== "string" && rt.name !== "Json") {
        return `${emitValueType(rt)}(_tide_erg_json.as_i64(${lStr}, i64(${rStr})))`;
      }
      return `_tide_erg_json.as_str(${lStr}, ${rStr})`;
    }
    case "try":
      return emitExpr(expr.expr, ctx);
    case "array_zero":
      return `[${expr.size}]${emitValueType(expr.elemType)}{}`;
    case "match_expr":
      return "0";
    case "embed":
      return JSON.stringify("");
    case "tagged_template": {
      const partsArr = `[]string{${expr.parts.map((p) => JSON.stringify(p)).join(", ")}}`;
      const valsArr = `[]string{${expr.values
        .map((v) => {
          const isRef = v.kind === "var" && ctx.refParams.has(v.name);
          const vType = guessExprType(v, ctx);
          if (vType?.kind === "prim" && vType.name === "Json") {
            return `${emitExpr(v, ctx)}${isRef ? "^" : ""}`;
          }
          return `_tide_to_json(${emitExpr(v, ctx)}${isRef ? "^" : ""})`;
        })
        .join(", ")}}`;
      return `${expr.tag}(${partsArr}, ${valsArr})`;
    }
  }
}

function findEmbedFieldType(
  structName: string,
  fieldName: string,
  global: GlobalCtx,
  seen = new Set<string>()
): TideType | undefined {
  if (seen.has(structName)) return undefined;
  seen.add(structName);
  const s = global.structs.get(structName);
  if (!s) return undefined;
  const direct = s.fields.find((f) => f.name === fieldName);
  if (direct) return direct.type;
  for (const emb of s.embeds ?? []) {
    const found = findEmbedFieldType(emb.name, fieldName, global, seen);
    if (found) return found;
  }
  return undefined;
}

function findEmbedMethod(
  structName: string,
  methodName: string,
  global: GlobalCtx,
  seen = new Set<string>()
): { mangled: string; chain: string[]; params: ParamType[] } | undefined {
  if (seen.has(structName)) return undefined;
  seen.add(structName);
  const mangled = `${structName}__${methodName}`;
  const params = global.funcParams.get(mangled);
  if (params) return { mangled, chain: [], params };
  const s = global.structs.get(structName);
  for (const emb of s?.embeds ?? []) {
    const sub = findEmbedMethod(emb.name, methodName, global, seen);
    if (sub) {
      return { mangled: sub.mangled, chain: [`_use_${emb.name}`, ...sub.chain], params: sub.params };
    }
  }
  return undefined;
}

function emitStructLiteral(
  structName: string,
  provided: Map<string, Expr>,
  ctx: EmitCtx
): string {
  const sDecl = ctx.global.structs.get(structName);
  const parts: string[] = [];
  if (sDecl) {
    for (const emb of sDecl.embeds ?? []) {
      parts.push(`_use_${emb.name} = ${emitStructLiteral(emb.name, provided, ctx)}`);
    }
    for (const fDecl of sDecl.fields) {
      const v = provided.get(fDecl.name) ?? fDecl.defaultValue;
      if (v) {
        parts.push(`${fDecl.name} = ${emitExpr(v, ctx, fDecl.type)}`);
      } else {
        const opt = getOptionUnion(fDecl.type, ctx.global);
        if (opt) {
          parts.push(`${fDecl.name} = ${opt.unionName}_None{}`);
        } else if (fDecl.type.kind === "named" && ctx.global.structs.has(fDecl.type.name)) {
          const defLit = emitStructDefaultLiteral(fDecl.type.name, ctx);
          if (defLit !== `${fDecl.type.name}{}`) {
            parts.push(`${fDecl.name} = ${defLit}`);
          }
        }
      }
    }
  } else {
    for (const [k, v] of provided) {
      parts.push(`${k} = ${emitExpr(v, ctx)}`);
    }
  }
  return `${structName}{${parts.join(", ")}}`;
}

const ODIN_RESERVED_FIELDS = new Set([
  "context", "map", "in", "not_in", "matrix", "proc", "struct", "enum", "union",
  "package", "import", "foreign", "when", "defer", "cast", "transmute", "auto_cast",
  "distinct", "dynamic", "bit_set", "bit_field", "using", "or_else", "or_return",
  "or_break", "or_continue", "where", "switch", "case", "fallthrough", "for",
  "if", "else", "return", "break", "continue", "asm", "typeid", "any", "nil",
]);

function safeOdinFieldName(name: string): string {
  return ODIN_RESERVED_FIELDS.has(name) ? `_f_${name}` : name;
}

function emitAnonJsonStructType(
  expr: Extract<Expr, { kind: "json_obj" }>,
  ctx: EmitCtx
): string {
  const fieldDefs = expr.fields.map((f) => {
    const oName = safeOdinFieldName(f.name);
    const tag = oName !== f.name ? ` \`json:"${f.name}"\`` : "";
    if (f.value.kind === "json_obj") {
      return `${oName}: ${emitAnonJsonStructType(f.value, ctx)}${tag}`;
    }
    const t = guessExprType(f.value, ctx);
    return `${oName}: ${t ? emitTideType(t) : "i32"}${tag}`;
  });
  return `struct{${fieldDefs.join(", ")}}`;
}

function emitAnonJsonStruct(
  expr: Extract<Expr, { kind: "json_obj" }>,
  ctx: EmitCtx
): string {
  const typeStr = emitAnonJsonStructType(expr, ctx);
  const initFields = expr.fields.map((f) => {
    const oName = safeOdinFieldName(f.name);
    if (f.value.kind === "json_obj") {
      return `${oName} = ${emitAnonJsonStruct(f.value, ctx)}`;
    }
    const isRef = f.value.kind === "var" && ctx.refParams.has(f.value.name);
    return `${oName} = ${emitExpr(f.value, ctx)}${isRef ? "^" : ""}`;
  });
  return `${typeStr}{${initFields.join(", ")}}`;
}

function emitIsolates(isolates: IsolateDecl[], global: GlobalCtx, lines: string[]): void {
  lines.push(
    "_TIDE_ISO_MSG_TAG :: _tina.Message_Tag(_tina.USER_MESSAGE_TAG_BASE + 1)",
    "_TIDE_ISO_TIMER_BASE :: u16(_tina.USER_MESSAGE_TAG_BASE + 100)",
    "",
    "_Tide_Iso_Envelope :: struct($T: typeid) {",
    "    sender:  i64,",
    "    payload: T,",
    "}",
    "",
    "_tide_iso_spawn :: proc(type_id: _tina.Isolate_Type_Id) -> i64 {",
    "    spec := _tina.Spawn_Spec{",
    "        group_id     = 0,",
    "        type_id      = type_id,",
    "        restart_type = .temporary,",
    "    }",
    "    res := _tina.ctx_spawn(spec)",
    "    switch h in res {",
    "    case _tina.Isolate_Handle: return i64(u64(h))",
    "    case _tina.Spawn_Error:    return 0",
    "    }",
    "    return 0",
    "}",
    "",
    "_tide_iso_send :: proc(target: i64, payload: $T) -> i32 {",
    "    env := _Tide_Iso_Envelope(T){",
    "        sender  = i64(u64(_tina.ctx_self_handle())),",
    "        payload = payload,",
    "    }",
    "    res := _tina.ctx_send(_tina.Isolate_Handle(u64(target)), _TIDE_ISO_MSG_TAG, &env)",
    "    if res == .ok { return 0 }",
    "    return -1",
    "}",
    ""
  );

  for (let idx = 0; idx < isolates.length; idx++) {
    const iso = isolates[idx]!;
    lines.push(`_TIDE_ISO_ID_${iso.name} :: _tina.Isolate_Type_Id(${idx})`);
    lines.push(`${iso.name} :: struct {`);
    if (iso.fields.length === 0) {
      lines.push("    _dummy: u8,");
    } else {
      for (const f of iso.fields) {
        lines.push(`    ${f.name}: ${emitTideType(f.type)},`);
      }
    }
    lines.push("}", "");

    // Emit init body helper + Tina trampoline
    if (iso.initBody) {
      emitFunction(
        {
          name: `_tide_iso_init_body_${iso.name}`,
          params: [
            {
              name: "self",
              type: { kind: "ref", mut: true, type: { kind: "named", name: iso.name } },
            },
          ],
          returnType: { kind: "void" },
          body: iso.initBody,
        },
        `_tide_iso_init_body_${iso.name}`,
        global,
        lines
      );
      lines.push("");
    }
    lines.push(
      `_tide_iso_init_${iso.name} :: proc(self_raw: rawptr, args: []u8) -> _tina.Isolate_Transition {`,
      `    self := _tina.self_as(${iso.name}, self_raw)`,
      ...(iso.initBody ? [`    _tide_iso_init_body_${iso.name}(self)`] : [`    _ = self`]),
      "    return _tina.ISOLATE_TRANSITION_WAIT_MESSAGE",
      "}",
      ""
    );

    // Emit on-message body helper + Tina trampoline
    if (iso.onBody && iso.msgParam && iso.msgType) {
      emitFunction(
        {
          name: `_tide_iso_on_body_${iso.name}`,
          params: [
            {
              name: "self",
              type: { kind: "ref", mut: true, type: { kind: "named", name: iso.name } },
            },
            {
              name: "sender",
              type: { kind: "value", type: { kind: "prim", name: "i64" } },
            },
            {
              name: iso.msgParam,
              type: { kind: "value", type: iso.msgType },
            },
          ],
          returnType: { kind: "void" },
          body: iso.onBody,
        },
        `_tide_iso_on_body_${iso.name}`,
        global,
        lines
      );
      lines.push("");
    }
    if (iso.timerBody && iso.timerParam) {
      emitFunction(
        {
          name: `_tide_iso_timer_body_${iso.name}`,
          params: [
            {
              name: "self",
              type: { kind: "ref", mut: true, type: { kind: "named", name: iso.name } },
            },
            {
              name: iso.timerParam,
              type: { kind: "value", type: { kind: "prim", name: "i32" } },
            },
          ],
          returnType: { kind: "void" },
          body: iso.timerBody,
        },
        `_tide_iso_timer_body_${iso.name}`,
        global,
        lines
      );
      lines.push("");
    }
    lines.push(
      `_tide_iso_handler_${iso.name} :: proc(self_raw: rawptr, message: ^_tina.Message) -> _tina.Isolate_Transition {`,
      `    self := _tina.self_as(${iso.name}, self_raw)`
    );
    if (iso.timerBody && iso.timerParam) {
      lines.push(
        `    if u16(message.tag) >= _TIDE_ISO_TIMER_BASE {`,
        `        _tide_iso_timer_body_${iso.name}(self, i32(u16(message.tag) - _TIDE_ISO_TIMER_BASE))`,
        `        return _tina.ISOLATE_TRANSITION_WAIT_MESSAGE`,
        `    }`
      );
    }
    if (iso.onBody && iso.msgParam && iso.msgType) {
      const msgOdinT = emitValueType(iso.msgType);
      lines.push(
        `    if message.tag == _TIDE_ISO_MSG_TAG && int(message.user.payload_size) >= size_of(_Tide_Iso_Envelope(${msgOdinT})) {`,
        `        env := _tina.payload_as(_Tide_Iso_Envelope(${msgOdinT}), message.user.payload[:])`,
        `        _tide_iso_on_body_${iso.name}(self, env.sender, env.payload)`,
        "    }"
      );
    } else if (!iso.timerBody) {
      lines.push("    _ = self");
    }
    lines.push("    return _tina.ISOLATE_TRANSITION_WAIT_MESSAGE", "}", "");
  }

  // Emit `_tide_iso_run` booting Tina with all declared isolate descriptors
  lines.push("_tide_iso_run :: proc(shards: i32, root_id: _tina.Isolate_Type_Id) {");
  lines.push("    n_shards := shards > 0 ? int(shards) : 1");
  lines.push("    if n_shards > 8 { n_shards = 8 }");
  lines.push(`    types := [${isolates.length}]_tina.IsolateTypeDescriptor{`);
  for (const iso of isolates) {
    lines.push(
      "        {",
      `            id = _TIDE_ISO_ID_${iso.name},`,
      "            slot_count = 64,",
      `            stride = size_of(${iso.name}),`,
      "            soa_metadata_size = size_of(_tina.Isolate_Metadata),",
      `            init_handler = _tide_iso_init_${iso.name},`,
      `            handler_fn = _tide_iso_handler_${iso.name},`,
      "            mailbox_capacity = 64,",
      "        },"
    );
  }
  lines.push(
    "    }",
    "    children := [1]_tina.Child_Spec{",
    "        _tina.Static_Child_Spec{type_id = root_id, restart_type = .temporary},",
    "    }",
    "    root_group := _tina.Group_Spec{",
    "        strategy = .One_For_One,",
    "        restart_count_max = 8,",
    "        window_duration_ticks = 5_000,",
    "        children = children[:],",
    "        child_count_dynamic_max = 64,",
    "    }",
    "    shard_specs: [8]_tina.ShardSpec",
    "    for s in 0 ..< n_shards {",
    "        shard_specs[s] = _tina.ShardSpec{shard_id = _tina.Shard_Id(s), root_group = root_group, target_core = -1}",
    "    }",
    "    spec := _tina.SystemSpec{",
    "        quarantine_policy = .Quarantine,",
    "        watchdog = _tina.Watchdog_Config{",
    "            check_interval_ms = 500,",
    "            shard_restart_window_ms = 30_000,",
    "            shard_restart_max = 3,",
    "            phase_2_threshold = 2,",
    "        },",
    "        shard_count = u8(n_shards),",
    "        types = types[:],",
    "        shard_specs = shard_specs[:n_shards],",
    "        timer_resolution_ns = 1_000_000,",
    "        pool_slot_count = 4096,",
    "        timer_entry_count = 1024,",
    "        log_ring_size = 65536,",
    "        default_ring_size = 16,",
    "        scratch_memory_size = 65536,",
    "        fd_table_slot_count = 16,",
    "        fd_entry_size = size_of(_tina.FD_Entry),",
    "        supervision_groups_max = 4,",
    "        reactor_buffer_slot_count = 16,",
    "        reactor_buffer_slot_size = 4096,",
    "        staging_slot_count = 16,",
    "        staging_slot_size = 1024,",
    "        transfer_slot_count = 16,",
    "        transfer_slot_size = 4096,",
    "        shutdown_timeout_ms = 1_000,",
    "    }",
    "    _tina.tina_start(&spec)",
    "}",
    ""
  );
}

let _parSeqCounter = 0;

function collectFreeVarsInStmts(stmts: Stmt[], bound: Set<string>, out: Set<string>): void {
  const visitExpr = (e: Expr) => {
    switch (e.kind) {
      case "var":
        if (!bound.has(e.name)) out.add(e.name);
        break;
      case "borrow": {
        let cur: LValue = e.target;
        while (cur.kind !== "var") {
          if (cur.kind === "index") visitExpr(cur.index);
          cur = cur.target;
        }
        if (!bound.has(cur.name)) out.add(cur.name);
        break;
      }
      case "unary": visitExpr(e.operand); break;
      case "binary": visitExpr(e.left); visitExpr(e.right); break;
      case "cast": visitExpr(e.expr); break;
      case "field": visitExpr(e.target); break;
      case "index": visitExpr(e.target); visitExpr(e.index); break;
      case "slice_view": visitExpr(e.target); visitExpr(e.start); visitExpr(e.end); break;
      case "call": for (const a of e.args) visitExpr(a); break;
      case "member_call": visitExpr(e.target); for (const a of e.args) visitExpr(a); break;
      case "array_lit": for (const el of e.elements) visitExpr(el); break;
      case "alloc": visitExpr(e.count); break;
      case "list_new":
      case "map_new": if (e.cap) visitExpr(e.cap); break;
      case "struct_init": for (const f of e.fields) visitExpr(f.value); break;
      case "json_obj": for (const f of e.fields) visitExpr(f.value); break;
      case "json_encode": visitExpr(e.value); break;
      case "json_parse": visitExpr(e.source); break;
      case "interp": for (const p of e.parts) if (typeof p !== "string") visitExpr(p); break;
      case "tagged_template": for (const v of e.values) visitExpr(v); break;
    }
  };
  const visitLValue = (lv: LValue) => {
    if (lv.kind === "var") {
      if (!bound.has(lv.name)) out.add(lv.name);
    } else if (lv.kind === "field") {
      visitLValue(lv.target);
    } else {
      visitLValue(lv.target);
      visitExpr(lv.index);
    }
  };
  for (const s of stmts) {
    switch (s.kind) {
      case "var":
        visitExpr(s.init);
        bound.add(s.name);
        break;
      case "assign":
        visitLValue(s.target);
        visitExpr(s.value);
        break;
      case "if":
        visitExpr(s.cond);
        collectFreeVarsInStmts(s.thenBranch, new Set(bound), out);
        if (s.elseBranch) collectFreeVarsInStmts(s.elseBranch, new Set(bound), out);
        break;
      case "while":
        visitExpr(s.cond);
        collectFreeVarsInStmts(s.body, new Set(bound), out);
        break;
      case "for": {
        const inner = new Set(bound);
        visitExpr(s.init.init);
        inner.add(s.init.name);
        visitExpr(s.cond);
        visitExpr(s.step.value);
        collectFreeVarsInStmts(s.body, inner, out);
        break;
      }
      case "for_of": {
        visitExpr(s.iterable);
        const inner = new Set(bound);
        if (s.indexVar) inner.add(s.indexVar);
        inner.add(s.itemVar);
        collectFreeVarsInStmts(s.body, inner, out);
        break;
      }
      case "match":
        visitExpr(s.subject);
        for (const arm of s.arms) {
          const inner = new Set(bound);
          if (arm.binding) inner.add(arm.binding);
          collectFreeVarsInStmts(arm.body, inner, out);
        }
        break;
      case "arena":
      case "defer":
        collectFreeVarsInStmts(s.body, new Set(bound), out);
        break;
      case "return":
        if (s.value) visitExpr(s.value);
        break;
      case "expr":
        visitExpr(s.expr);
        break;
      case "parallel":
        for (const t of s.tasks) visitExpr(t);
        break;
    }
  }
}

function emitParallelTasksStmt(
  stmt: Extract<Stmt, { kind: "parallel" }>,
  ctx: EmitCtx,
  indent: string,
  lines: string[]
): void {
  const id = ++_parSeqCounter;
  lines.push(`${indent}{`);
  const inner = indent + "    ";
  const wgVar = `_pwg_${id}`;
  const spawned: string[] = [];

  if (stmt.tasks.length > 1) {
    lines.push(`${inner}${wgVar}: _tide_sync.Wait_Group`);
    lines.push(`${inner}_tide_sync.wait_group_add(&${wgVar}, ${stmt.tasks.length - 1})`);
  }

  for (let i = 0; i < stmt.tasks.length; i++) {
    const t = stmt.tasks[i]!;
    const isLast = i === stmt.tasks.length - 1;
    if (isLast) {
      // Run last task directly on calling thread (avoids 1 unnecessary OS thread)
      lines.push(`${inner}${emitExpr(t, ctx)}`);
      continue;
    }

    const pTypes = ctx.global.funcParams.get(t.func) ?? [];
    const ctxType = `_ParTask_${id}_${i}`;
    const ctxVar = `_pt_${id}_${i}`;
    const thVar = `_th_${id}_${i}`;

    const fields = [
      `_wg: ^_tide_sync.Wait_Group`,
      ...t.args.map((_, idx) => {
        const pt = pTypes[idx];
        const odinT = pt ? emitParamType(pt) : "int";
        return `a${idx}: ${odinT}`;
      }),
    ];
    const inits = [
      `_wg = &${wgVar}`,
      ...t.args.map((arg, idx) => `a${idx} = ${emitExpr(arg, ctx)}`),
    ];
    const callArgs = t.args.map((_, idx) => `_c.a${idx}`).join(", ");
    const targetName = ctx.global.odinExternCalls.get(t.func) ?? t.func;

    lines.push(`${inner}${ctxType} :: struct { ${fields.join(", ")} }`);
    lines.push(`${inner}${ctxVar} := ${ctxType}{ ${inits.join(", ")} }`);
    lines.push(
      `${inner}${thVar} := _tide_thread.create_and_start_with_data(&${ctxVar}, proc(_raw: rawptr) { _c := cast(^${ctxType})_raw; defer _tide_sync.wait_group_done(_c._wg); ${targetName}(${callArgs}) })`
    );
    spawned.push(thVar);
  }

  if (spawned.length > 0) {
    lines.push(`${inner}_tide_sync.wait_group_wait(&${wgVar})`);
  }
  for (const thVar of spawned) {
    lines.push(`${inner}_tide_thread.join(${thVar})`);
    lines.push(`${inner}_tide_thread.destroy(${thVar})`);
  }
  lines.push(`${indent}}`);
}

function emitParallelForStmt(
  stmt: Extract<Stmt, { kind: "for_of" }>,
  ctx: EmitCtx,
  indent: string,
  lines: string[]
): void {
  const id = ++_parSeqCounter;
  const seqName = (stmt.iterable as Extract<Expr, { kind: "var" }>).name;
  const seqType = ctx.varTypes.get(seqName);
  const seqIsRef = ctx.refParams.has(seqName);
  const seqIsArray = seqType?.kind === "array";
  const seqOdinType = seqType ? emitTideType(seqType) : "[]i32";

  // Collect captured outer local variables (excluding seqName, indexVar, itemVar, consts, funcs, types)
  const bound = new Set<string>([seqName, stmt.itemVar]);
  if (stmt.indexVar) bound.add(stmt.indexVar);
  const freeVars = new Set<string>();
  collectFreeVarsInStmts(stmt.body, bound, freeVars);

  const captures: { name: string; odinType: string; isRef: boolean }[] = [];
  for (const v of freeVars) {
    const vt = ctx.varTypes.get(v);
    if (!vt) continue;
    const isRef = ctx.refParams.has(v);
    captures.push({ name: v, odinType: isRef ? `^${emitTideType(vt)}` : emitTideType(vt), isRef });
  }

  lines.push(`${indent}{`);
  const inner = indent + "    ";
  const sharedType = `_ParForShared_${id}`;
  const chunkType = `_ParForChunk_${id}`;

  const sharedFields = [
    `${seqName}: ${seqIsArray ? `^${seqOdinType}` : seqOdinType}`,
    ...captures.map((c) => `${c.name}: ${c.odinType}`),
  ];
  const sharedInits = [
    `${seqName} = ${seqIsArray ? (seqIsRef ? seqName : `&${seqName}`) : seqIsRef ? `${seqName}^` : seqName}`,
    ...captures.map((c) => `${c.name} = ${c.name}`),
  ];

  lines.push(`${inner}${sharedType} :: struct { ${sharedFields.join(", ")} }`);
  lines.push(`${inner}${chunkType} :: struct { shared: ^${sharedType}, wg: ^_tide_sync.Wait_Group, start: int, end: int }`);
  lines.push(`${inner}_pf_shared := ${sharedType}{ ${sharedInits.join(", ")} }`);
  lines.push(`${inner}_pf_len := len(${seqIsRef ? `${seqName}^` : seqName})`);
  lines.push(`${inner}_pf_workers := _tide_par_os.processor_core_count()`);
  lines.push(`${inner}if _pf_workers < 1 { _pf_workers = 1 }`);
  lines.push(`${inner}if _pf_workers > 16 { _pf_workers = 16 }`);
  lines.push(`${inner}if _pf_workers > _pf_len { _pf_workers = _pf_len }`);
  lines.push(`${inner}_pf_worker_fn :: proc(_raw: rawptr) {`);
  lines.push(`${inner}    _c := cast(^${chunkType})_raw`);
  lines.push(`${inner}    defer if _c.wg != nil { _tide_sync.wait_group_done(_c.wg) }`);
  lines.push(`${inner}    ${seqName} := _c.shared.${seqName}`);
  lines.push(`${inner}    _ = ${seqName}`);
  for (const c of captures) {
    lines.push(`${inner}    ${c.name} := _c.shared.${c.name}`);
    lines.push(`${inner}    _ = ${c.name}`);
  }
  lines.push(`${inner}    for _tide_idx := _c.start; _tide_idx < _c.end; _tide_idx += 1 {`);
  if (stmt.indexVar) {
    lines.push(`${inner}        ${stmt.indexVar}: i32 = i32(_tide_idx)`);
    lines.push(`${inner}        _ = ${stmt.indexVar}`);
  }
  lines.push(`${inner}        ${stmt.itemVar} := ${seqName}[_tide_idx]`);
  lines.push(`${inner}        _ = ${stmt.itemVar}`);

  // Emit body with worker ctx (seqName is a slice or ^[N]T, both directly indexable as seqName[i])
  const workerCtx: EmitCtx = {
    global: ctx.global,
    refParams: new Map(captures.filter((c) => c.isRef).map((c) => [c.name, ctx.varTypes.get(c.name)!])),
    varTypes: new Map(ctx.varTypes),
    arenaParams: new Set(),
    localArenas: new Set(),
  };
  emitBlock(stmt.body, workerCtx, inner + "        ", lines);

  lines.push(`${inner}    }`);
  lines.push(`${inner}}`);
  lines.push(`${inner}if _pf_len > 0 {`);
  lines.push(`${inner}    _pf_wg: _tide_sync.Wait_Group`);
  lines.push(`${inner}    _pf_chunks: [16]${chunkType}`);
  lines.push(`${inner}    _pf_threads: [16]^_tide_thread.Thread`);
  lines.push(`${inner}    _pf_step := (_pf_len + _pf_workers - 1) / _pf_workers`);
  lines.push(`${inner}    _pf_spawned := 0`);
  lines.push(`${inner}    for _w := 0; _w < _pf_workers; _w += 1 {`);
  lines.push(`${inner}        _s := _w * _pf_step`);
  lines.push(`${inner}        if _s >= _pf_len { break }`);
  lines.push(`${inner}        _e := _s + _pf_step`);
  lines.push(`${inner}        if _e > _pf_len { _e = _pf_len }`);
  lines.push(`${inner}        _pf_chunks[_w] = ${chunkType}{ shared = &_pf_shared, wg = _w > 0 ? &_pf_wg : nil, start = _s, end = _e }`);
  lines.push(`${inner}        if _w > 0 {`);
  lines.push(`${inner}            _tide_sync.wait_group_add(&_pf_wg, 1)`);
  lines.push(`${inner}            _pf_threads[_pf_spawned] = _tide_thread.create_and_start_with_data(&_pf_chunks[_w], _pf_worker_fn)`);
  lines.push(`${inner}            _pf_spawned += 1`);
  lines.push(`${inner}        }`);
  lines.push(`${inner}    }`);
  lines.push(`${inner}    _pf_worker_fn(&_pf_chunks[0])`);
  lines.push(`${inner}    if _pf_spawned > 0 { _tide_sync.wait_group_wait(&_pf_wg) }`);
  lines.push(`${inner}    for _k := 0; _k < _pf_spawned; _k += 1 {`);
  lines.push(`${inner}        _tide_thread.join(_pf_threads[_k])`);
  lines.push(`${inner}        _tide_thread.destroy(_pf_threads[_k])`);
  lines.push(`${inner}    }`);
  lines.push(`${inner}}`);
  lines.push(`${indent}}`);
}
