import {
  isIntType,
  type Expr,
  type FuncDecl,
  type IsolateDecl,
  type LValue,
  type Program,
  type Stmt,
  type StructDecl,
  type TypeAliasDecl,
  type ValueType,
} from "./ast";

// ============================================================================
// Tide — Reference AST Interpreter (for --run & Differential Testing)
// ============================================================================

export class RuntimeError extends Error {
  constructor(message: string) {
    super(`[RUNTIME] ${message}`);
  }
}

export interface FnVal {
  __kind: "fn";
  name: string;
}

export interface JsonVal {
  __kind: "json";
  raw: string;
}

export type RuntimeVal =
  | number
  | boolean
  | string
  | undefined
  | StructVal
  | EnumVal
  | UnionVal
  | ArrayVal
  | SliceVal
  | ListVal
  | MapVal
  | FnVal
  | JsonVal;

export interface StructVal {
  __kind: "struct";
  name: string;
  fields: Record<string, RuntimeVal>;
}

export interface EnumVal {
  __kind: "enum";
  name: string;
  variant: string;
}

export interface UnionVal {
  __kind: "union";
  name: string;
  variant: string;
  payload?: RuntimeVal;
}

export interface ArrayVal {
  __kind: "array";
  items: RuntimeVal[];
}

export interface ArenaToken {
  alive: boolean;
}

export interface SliceVal {
  __kind: "slice";
  backing: RuntimeVal[];
  offset: number;
  len: number;
  arena?: ArenaToken;
}

export interface ListVal {
  __kind: "list";
  items: RuntimeVal[];
  arena: ArenaToken;
}

export interface MapVal {
  __kind: "map";
  entries: Map<string, RuntimeVal>;
  rawKeys: Map<string, RuntimeVal>;
  arena: ArenaToken;
}

interface Cell {
  value: RuntimeVal;
}

class BreakSignal {}
class ContinueSignal {}
class ReturnSignal {
  constructor(public readonly value: RuntimeVal) {}
}

export interface InterpretOptions {
  externs?: Record<string, (...args: RuntimeVal[]) => RuntimeVal>;
  maxSteps?: number;
}

export interface InterpretResult {
  exitValue: RuntimeVal;
  stdout: string;
}

const DEFAULT_EXTERNS: Record<string, (...args: RuntimeVal[]) => RuntimeVal> = {
  abs: (x) => Math.abs(x as number),
  // std/math
  math_sqrt: (x) => Math.sqrt(x as number),
  math_sqrt_f32: (x) => Math.fround(Math.sqrt(x as number)),
  math_pow: (x, y) => Math.pow(x as number, y as number),
  math_sin: (x) => Math.sin(x as number),
  math_cos: (x) => Math.cos(x as number),
  math_floor: (x) => Math.floor(x as number),
  math_ceil: (x) => Math.ceil(x as number),
  math_round: (x) => Math.round(x as number),
  math_abs_f64: (x) => Math.abs(x as number),
  // std/strings
  str_contains: (s, sub) => (s as string).includes(sub as string),
  str_has_prefix: (s, p) => (s as string).startsWith(p as string),
  str_has_suffix: (s, p) => (s as string).endsWith(p as string),
  str_index: (s, sub) => (s as string).indexOf(sub as string),
  str_compare: (a, b) => ((a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0),
  str_equal_fold: (a, b) => (a as string).toLowerCase() === (b as string).toLowerCase(),
  str_count: (s, sub) => {
    const str = s as string;
    const needle = sub as string;
    if (needle.length === 0) return str.length + 1;
    return str.split(needle).length - 1;
  },
  // std/io string helpers, as runtime/tideio defines them.
  str_trim: (s) => (s as string).trim(),
  str_lower: (s) => (s as string).toLowerCase(),
  str_upper: (s) => (s as string).toUpperCase(),
  str_slice: (s, start, end) => {
    const str = s as string;
    const st = Math.max(start as number, 0);
    let en = end as number;
    if (en < 0 || en > str.length) en = str.length;
    if (st >= en) return "";
    return str.slice(st, en);
  },
  str_split_len: (s, sep) => ((s as string).length === 0 ? 0 : (s as string).split(sep as string).length),
  str_split_at: (s, sep, idx) => {
    if ((s as string).length === 0 || (idx as number) < 0) return "";
    return (s as string).split(sep as string)[idx as number] ?? "";
  },
};

export function interpretProgram(
  prog: Program,
  opts: InterpretOptions = {}
): InterpretResult {
  const stdoutChunks: string[] = [];
  const externs = { ...DEFAULT_EXTERNS, ...(opts.externs ?? {}) };
  const maxSteps = opts.maxSteps ?? 100_000;
  let steps = 0;

  const structs = new Map<string, StructDecl>([
    ...prog.structs.map((s) => [s.name, s] as const),
    ...(prog.isolates ?? []).map((iso) => [iso.name, { name: iso.name, fields: iso.fields }] as const),
  ]);
  const enums = new Set((prog.enums ?? []).map((e) => e.name));
  const unions = new Set((prog.unions ?? []).map((u) => u.name));
  const unionDecls = new Map((prog.unions ?? []).map((u) => [u.name, u] as const));
  const isolates = new Map<string, IsolateDecl>(
    (prog.isolates ?? []).map((iso) => [iso.name, iso])
  );
  const aliases = new Map<string, TypeAliasDecl>(
    (prog.typeAliases ?? []).map((a) => [a.name, a])
  );
  const funcs = new Map<string, FuncDecl>(prog.functions.map((f) => [f.name, f]));

  // Deterministic FIFO Isolate Simulator (matches Tina semantics in tide run / tide test)
  const isoInstances = new Map<number, { decl: IsolateDecl; cell: Cell }>();
  const isoQueue: { target: number; sender: number; payload: RuntimeVal }[] = [];
  const isoTimers: { target: number; dueMs: number; tag: number }[] = [];
  let simClockMs = 0;
  let nextIsoHandle = 1;
  let currentIsoHandle = 0;
  let isoStopped = false;

  function spawnIsolateRuntime(isoName: string): number {
    const decl = isolates.get(isoName);
    if (!decl) throw new RuntimeError(`Unknown isolate '${isoName}'`);
    const handle = nextIsoHandle++;
    const fields: Record<string, RuntimeVal> = {};
    for (const f of decl.fields) {
      fields[f.name] = defaultValueFor(f.type as ValueType);
    }
    const cell: Cell = { value: { __kind: "struct", name: decl.name, fields } };
    isoInstances.set(handle, { decl, cell });

    if (decl.initBody) {
      const prevHandle = currentIsoHandle;
      currentIsoHandle = handle;
      const isoEnv = new Env();
      isoEnv.pushScope();
      isoEnv.defineCell("self", cell);
      try {
        runBlock(decl.initBody, isoEnv);
      } catch (sig) {
        if (!(sig instanceof ReturnSignal)) throw sig;
      } finally {
        isoEnv.popScope();
        currentIsoHandle = prevHandle;
      }
    }
    return handle;
  }

  const resolveValueType = (t: ValueType): ValueType => {
    if (t.kind === "named") {
      const a = aliases.get(t.name);
      if (a) return resolveValueType(a.target as ValueType);
    }
    return t;
  };

  // Global constants
  const globalConsts = new Map<string, Cell>();

  function tick(): void {
    if (++steps > maxSteps) {
      throw new RuntimeError(`Execution exceeded step limit (${maxSteps})`);
    }
  }

  // The payload type of `Some` when a type is an Option: a union of exactly
  // `Some` with a payload and `None` without one.
  function optionInner(t: ValueType): ValueType | undefined {
    if (t.kind !== "named") return undefined;
    const u = unionDecls.get(t.name);
    if (!u || u.variants.length !== 2) return undefined;
    const some = u.variants.find((v) => v.name === "Some" && v.payload);
    const none = u.variants.find((v) => v.name === "None" && !v.payload);
    return some && none ? (some.payload as ValueType) : undefined;
  }

  function defaultValueFor(t: ValueType): RuntimeVal {
    const rt = resolveValueType(t);
    if (rt.kind === "prim") {
      if (rt.name === "bool") return false;
      if (rt.name === "string") return "";
      return 0;
    }
    if (rt.kind === "handle") {
      return 0;
    }
    if (rt.kind === "array") {
      const size =
        typeof rt.size === "number"
          ? rt.size
          : (globalConsts.get(rt.size)?.value as number);
      return {
        __kind: "array",
        items: Array.from({ length: size }, () => defaultValueFor(rt.elem)),
      };
    }
    const s = structs.get(rt.name);
    if (s) {
      const fields: Record<string, RuntimeVal> = {};
      for (const f of s.fields) {
        fields[f.name] = defaultValueFor(f.type as ValueType);
      }
      return { __kind: "struct", name: s.name, fields };
    }
    // An Option left out is None, as in a native build.
    if (rt.kind === "named" && optionInner(rt)) {
      return { __kind: "union", name: rt.name, variant: "None" };
    }
    return 0;
  }

  function cloneValue(v: RuntimeVal): RuntimeVal {
    if (v === null || typeof v !== "object") return v;
    switch (v.__kind) {
      case "struct": {
        const fields: Record<string, RuntimeVal> = {};
        for (const [k, fv] of Object.entries(v.fields)) {
          fields[k] = cloneValue(fv);
        }
        return { __kind: "struct", name: v.name, fields };
      }
      case "array":
        return { __kind: "array", items: v.items.map(cloneValue) };
      case "union":
        return {
          __kind: "union",
          name: v.name,
          variant: v.variant,
          payload: v.payload !== undefined ? cloneValue(v.payload) : undefined,
        };
      case "enum":
        return { ...v };
      case "slice":
        // Fat pointer copy (shares backing storage)
        return { ...v };
      case "list":
      case "map":
        // Arena-backed handle copy (shares backing storage)
        return v;
      case "fn":
        return { ...v };
      case "json":
        return { ...v };
    }
  }

  function formatRuntimeVal(v: RuntimeVal): string {
    if (v === undefined) return "void";
    if (typeof v !== "object") return String(v);
    switch (v.__kind) {
      case "enum":
        return v.variant;
      case "json": {
        try { return JSON.parse(v.raw); } catch { return v.raw; }
      }
      case "struct": {
        const inner = Object.entries(v.fields)
          .map(([k, fv]) => `${k} = ${formatRuntimeVal(fv)}`)
          .join(", ");
        return `${v.name}{${inner}}`;
      }
      case "union":
        return v.payload !== undefined
          ? `${v.variant}(${formatRuntimeVal(v.payload)})`
          : v.variant;
      case "array":
        return `[${v.items.map(formatRuntimeVal).join(", ")}]`;
      case "slice": {
        const elems: string[] = [];
        for (let i = 0; i < v.len; i++) {
          elems.push(formatRuntimeVal(v.backing[v.offset + i]));
        }
        return `[${elems.join(", ")}]`;
      }
      case "list": {
        checkArenaAlive(v.arena, "list");
        return `[${v.items.map(formatRuntimeVal).join(", ")}]`;
      }
      case "map": {
        checkArenaAlive(v.arena, "map");
        const pairs: string[] = [];
        for (const [k, val] of v.entries.entries()) {
          pairs.push(`${k}: ${formatRuntimeVal(val)}`);
        }
        return `{${pairs.join(", ")}}`;
      }
      case "fn":
        return `<fn ${v.name}>`;
      case "json":
        return v.raw;
    }
  }

  function checkArenaAlive(arena: ArenaToken, label: string): void {
    if (!arena.alive) {
      throw new RuntimeError(`Use-after-free: accessed ${label} from freed arena`);
    }
  }

  function mapKey(k: RuntimeVal): string {
    if (typeof k === "string") return `s:${k}`;
    if (typeof k === "number") return `n:${k}`;
    if (typeof k === "boolean") return `b:${k}`;
    return `v:${JSON.stringify(runtimeValToPlain(k))}`;
  }

  function checkSliceAlive(s: SliceVal): void {
    if (s.arena && !s.arena.alive) {
      throw new RuntimeError("Use-after-free: accessed slice from freed arena");
    }
  }

  function runtimeValToPlain(v: RuntimeVal): unknown {
    if (v === undefined || v === null || typeof v !== "object") return v;
    switch (v.__kind) {
      case "struct": {
        const o: Record<string, unknown> = {};
        for (const [k, fv] of Object.entries(v.fields)) o[k] = runtimeValToPlain(fv);
        return o;
      }
      case "array":
        return v.items.map(runtimeValToPlain);
      case "slice": {
        checkSliceAlive(v);
        const arr: unknown[] = [];
        for (let i = 0; i < v.len; i++) arr.push(runtimeValToPlain(v.backing[v.offset + i]));
        return arr;
      }
      case "list": {
        checkArenaAlive(v.arena, "list");
        return v.items.map(runtimeValToPlain);
      }
      case "map": {
        checkArenaAlive(v.arena, "map");
        const o: Record<string, unknown> = {};
        for (const [k, val] of v.entries.entries()) o[k] = runtimeValToPlain(val);
        return o;
      }
      case "enum":
        return v.variant;
      case "json": {
        try { return JSON.parse(v.raw); } catch { return v.raw; }
      }
      case "union":
        return v.payload !== undefined ? runtimeValToPlain(v.payload) : v.variant;
      case "fn":
        return null;
    }
  }

  function hydrateFromJson(raw: unknown, t: ValueType): RuntimeVal {
    const rt = resolveValueType(t);
    if (rt.kind === "prim") {
      if (rt.name === "bool") return typeof raw === "boolean" ? raw : false;
      if (rt.name === "string") return typeof raw === "string" ? raw : "";
      return typeof raw === "number" ? raw : 0;
    }
    if (rt.kind === "named") {
      // A key that is present is Some, whatever it holds: a native build
      // reads even a JSON null as Some of the zero value.
      const inner = optionInner(rt);
      if (inner) {
        if (raw === undefined) return { __kind: "union", name: rt.name, variant: "None" };
        return { __kind: "union", name: rt.name, variant: "Some", payload: hydrateFromJson(raw, inner) };
      }
      const s = structs.get(rt.name);
      if (s && raw && typeof raw === "object") {
        const rec = raw as Record<string, unknown>;
        const fields: Record<string, RuntimeVal> = {};
        for (const f of s.fields) {
          fields[f.name] =
            f.name in rec
              ? hydrateFromJson(rec[f.name], f.type as ValueType)
              : defaultValueFor(f.type as ValueType);
        }
        return { __kind: "struct", name: s.name, fields };
      }
    }
    return defaultValueFor(t);
  }

  class Env {
    scopes: Map<string, Cell>[] = [];
    arenas: Map<string, { token: ArenaToken; owned: boolean }>[] = [];

    constructor() {
      this.scopes.push(new Map(globalConsts));
      this.arenas.push(new Map());
    }

    pushScope(): void {
      this.scopes.push(new Map());
      this.arenas.push(new Map());
    }

    popScope(): void {
      const topArenas = this.arenas.pop()!;
      for (const entry of topArenas.values()) {
        if (entry.owned) entry.token.alive = false;
      }
      this.scopes.pop();
    }

    define(name: string, val: RuntimeVal): void {
      this.scopes[this.scopes.length - 1]!.set(name, { value: val });
    }

    defineCell(name: string, cell: Cell): void {
      this.scopes[this.scopes.length - 1]!.set(name, cell);
    }

    lookupCell(name: string): Cell {
      for (let i = this.scopes.length - 1; i >= 0; i--) {
        const c = this.scopes[i]!.get(name);
        if (c) return c;
      }
      throw new RuntimeError(`Undefined variable '${name}'`);
    }

    defineArena(name: string, token: ArenaToken, owned = true): void {
      this.arenas[this.arenas.length - 1]!.set(name, { token, owned });
    }

    lookupArena(name: string): ArenaToken {
      for (let i = this.arenas.length - 1; i >= 0; i--) {
        const a = this.arenas[i]!.get(name);
        if (a) return a.token;
      }
      throw new RuntimeError(`Unknown arena '${name}'`);
    }
  }

  // Evaluate top-level constants
  const initEnv = new Env();
  for (const c of prog.consts ?? []) {
    const v = evalExpr(c.value, initEnv);
    globalConsts.set(c.name, { value: v });
    initEnv.define(c.name, v);
  }

  function runBlock(stmts: Stmt[], env: Env): void {
    const defers: Stmt[][] = [];
    try {
      for (const stmt of stmts) {
        tick();
        if (stmt.kind === "defer") {
          defers.push(stmt.body);
        } else {
          execStmt(stmt, env);
        }
      }
    } finally {
      // Execute defers in LIFO order
      for (let i = defers.length - 1; i >= 0; i--) {
        env.pushScope();
        try {
          runBlock(defers[i]!, env);
        } finally {
          env.popScope();
        }
      }
    }
  }

  function execStmt(stmt: Stmt, env: Env): void {
    switch (stmt.kind) {
      case "var": {
        const v = cloneValue(evalExpr(stmt.init, env));
        env.define(stmt.name, v);
        break;
      }

      case "assign": {
        const rhs = cloneValue(evalExpr(stmt.value, env));
        const op = stmt.op ?? "=";
        assignLValue(stmt.target, op, rhs, env);
        break;
      }

      case "if": {
        const cond = evalExpr(stmt.cond, env) as boolean;
        if (cond) {
          env.pushScope();
          try {
            runBlock(stmt.thenBranch, env);
          } finally {
            env.popScope();
          }
        } else if (stmt.elseBranch) {
          env.pushScope();
          try {
            runBlock(stmt.elseBranch, env);
          } finally {
            env.popScope();
          }
        }
        break;
      }

      case "while": {
        while (evalExpr(stmt.cond, env) as boolean) {
          tick();
          env.pushScope();
          try {
            runBlock(stmt.body, env);
          } catch (sig) {
            if (sig instanceof BreakSignal) break;
            if (sig instanceof ContinueSignal) continue;
            throw sig;
          } finally {
            env.popScope();
          }
        }
        break;
      }

      case "for": {
        env.pushScope();
        try {
          execStmt(stmt.init, env);
          while (evalExpr(stmt.cond, env) as boolean) {
            tick();
            env.pushScope();
            let broke = false;
            try {
              runBlock(stmt.body, env);
            } catch (sig) {
              if (sig instanceof BreakSignal) {
                broke = true;
              } else if (!(sig instanceof ContinueSignal)) {
                throw sig;
              }
            } finally {
              env.popScope();
            }
            if (broke) break;
            execStmt(stmt.step, env);
          }
        } finally {
          env.popScope();
        }
        break;
      }

      case "for_of": {
        const iterable = evalExpr(stmt.iterable, env);
        if (iterable && typeof iterable === "object" && iterable.__kind === "map") {
          checkArenaAlive(iterable.arena, "map");
          for (const [mk, val] of iterable.entries.entries()) {
            tick();
            env.pushScope();
            let broke = false;
            try {
              const rawK = iterable.rawKeys.get(mk);
              if (stmt.indexVar) {
                env.define(stmt.indexVar, cloneValue(rawK));
                env.define(stmt.itemVar, cloneValue(val));
              } else {
                env.define(stmt.itemVar, cloneValue(rawK));
              }
              runBlock(stmt.body, env);
            } catch (sig) {
              if (sig instanceof BreakSignal) {
                broke = true;
              } else if (!(sig instanceof ContinueSignal)) {
                throw sig;
              }
            } finally {
              env.popScope();
            }
            if (broke) break;
          }
          break;
        }
        let items: RuntimeVal[];
        if (typeof iterable === "string") {
          items = Array.from({ length: iterable.length }, (_, k) => iterable.charCodeAt(k));
        } else if (iterable && typeof iterable === "object" && iterable.__kind === "array") {
          items = iterable.items;
        } else if (iterable && typeof iterable === "object" && iterable.__kind === "slice") {
          checkSliceAlive(iterable);
          items = iterable.backing.slice(iterable.offset, iterable.offset + iterable.len);
        } else if (iterable && typeof iterable === "object" && iterable.__kind === "list") {
          checkArenaAlive(iterable.arena, "list");
          items = iterable.items;
        } else {
          throw new RuntimeError("Invalid iterable in for..of loop");
        }
        for (let idx = 0; idx < items.length; idx++) {
          tick();
          env.pushScope();
          let broke = false;
          try {
            if (stmt.indexVar) env.define(stmt.indexVar, idx);
            env.define(stmt.itemVar, cloneValue(items[idx]));
            runBlock(stmt.body, env);
          } catch (sig) {
            if (sig instanceof BreakSignal) {
              broke = true;
            } else if (!(sig instanceof ContinueSignal)) {
              throw sig;
            }
          } finally {
            env.popScope();
          }
          if (broke) break;
        }
        break;
      }

      case "parallel": {
        for (const t of stmt.tasks) {
          evalExpr(t, env);
        }
        break;
      }

      case "match": {
        const subj = evalExpr(stmt.subject, env);
        let matched = false;
        for (const arm of stmt.arms) {
          if (arm.kind === "default") {
            env.pushScope();
            try {
              runBlock(arm.body, env);
            } finally {
              env.popScope();
            }
            matched = true;
            break;
          }
          if (arm.literal !== undefined) {
            if (subj === arm.literal.value) {
              env.pushScope();
              try {
                if (arm.guard && !evalExpr(arm.guard, env)) {
                  continue;
                }
                runBlock(arm.body, env);
              } finally {
                env.popScope();
              }
              matched = true;
              break;
            }
            continue;
          }
          if (
            subj &&
            typeof subj === "object" &&
            (subj.__kind === "union" || subj.__kind === "enum") &&
            subj.variant === arm.variant
          ) {
            env.pushScope();
            try {
              if (arm.binding && subj.__kind === "union") {
                env.define(arm.binding, cloneValue(subj.payload));
              }
              if (arm.guard && !evalExpr(arm.guard, env)) {
                continue;
              }
              runBlock(arm.body, env);
            } finally {
              env.popScope();
            }
            matched = true;
            break;
          }
        }
        if (!matched) {
          throw new RuntimeError("Non-exhaustive match at runtime");
        }
        break;
      }

      case "arena": {
        const token: ArenaToken = { alive: true };
        env.pushScope();
        env.defineArena(stmt.name, token);
        try {
          runBlock(stmt.body, env);
        } finally {
          env.popScope();
        }
        break;
      }

      case "defer":
        // Handled in runBlock
        break;

      case "break":
        throw new BreakSignal();

      case "continue":
        throw new ContinueSignal();

      case "return": {
        const val = stmt.value ? cloneValue(evalExpr(stmt.value, env)) : undefined;
        throw new ReturnSignal(val);
      }

      case "discard":
        evalExpr(stmt.expr, env);
        break;

      case "expr":
        evalExpr(stmt.expr, env);
        break;
    }
  }

  function applyAssignOp(oldVal: RuntimeVal, op: string, rhs: RuntimeVal): RuntimeVal {
    if (op === "=") return rhs;
    const a = oldVal as number;
    const b = rhs as number;
    switch (op) {
      case "+=": return a + b;
      case "-=": return a - b;
      case "*=": return a * b;
      case "/=":
        if (b === 0) throw new RuntimeError("Division by zero");
        return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
      case "%=":
        if (b === 0) throw new RuntimeError("Modulo by zero");
        return a % b;
      case "&=": return a & b;
      case "|=": return a | b;
      case "^=": return a ^ b;
      case "<<=": return a << b;
      case ">>=": return a >> b;
      default:
        throw new RuntimeError(`Unknown assign op '${op}'`);
    }
  }

  function assignLValue(lv: LValue, op: string, rhs: RuntimeVal, env: Env): void {
    if (lv.kind === "var") {
      const cell = env.lookupCell(lv.name);
      cell.value = applyAssignOp(cell.value, op, rhs);
      return;
    }
    if (lv.kind === "field") {
      const parent = evalLValueRef(lv.target, env) as StructVal;
      parent.fields[lv.field] = applyAssignOp(parent.fields[lv.field], op, rhs);
      return;
    }
    if (lv.kind === "index") {
      const parent = evalLValueRef(lv.target, env) as ArrayVal | SliceVal | ListVal;
      const idx = evalExpr(lv.index, env) as number;
      if (parent.__kind === "array") {
        if (idx < 0 || idx >= parent.items.length) {
          throw new RuntimeError(`Array index ${idx} out of bounds (len ${parent.items.length})`);
        }
        parent.items[idx] = applyAssignOp(parent.items[idx], op, rhs);
      } else if (parent.__kind === "list") {
        checkArenaAlive(parent.arena, "list");
        if (idx < 0 || idx >= parent.items.length) {
          throw new RuntimeError(`List index ${idx} out of bounds (len ${parent.items.length})`);
        }
        parent.items[idx] = applyAssignOp(parent.items[idx], op, rhs);
      } else {
        checkSliceAlive(parent);
        if (idx < 0 || idx >= parent.len) {
          throw new RuntimeError(`Slice index ${idx} out of bounds (len ${parent.len})`);
        }
        const pos = parent.offset + idx;
        parent.backing[pos] = applyAssignOp(parent.backing[pos], op, rhs);
      }
    }
  }

  function getLValueCell(lv: LValue, env: Env): Cell {
    if (lv.kind === "var") {
      return env.lookupCell(lv.name);
    }
    if (lv.kind === "field") {
      const parent = evalLValueRef(lv.target, env) as StructVal;
      const field = lv.field;
      return {
        get value() { return parent.fields[field]; },
        set value(v: RuntimeVal) { parent.fields[field] = v; },
      };
    }
    const parent = evalLValueRef(lv.target, env) as ArrayVal | SliceVal | ListVal;
    const idx = evalExpr(lv.index, env) as number;
    if (parent.__kind === "array") {
      if (idx < 0 || idx >= parent.items.length) {
        throw new RuntimeError(`Array index ${idx} out of bounds`);
      }
      return {
        get value() { return parent.items[idx]; },
        set value(v: RuntimeVal) { parent.items[idx] = v; },
      };
    }
    if (parent.__kind === "list") {
      checkArenaAlive(parent.arena, "list");
      if (idx < 0 || idx >= parent.items.length) {
        throw new RuntimeError(`List index ${idx} out of bounds`);
      }
      return {
        get value() { return parent.items[idx]; },
        set value(v: RuntimeVal) { parent.items[idx] = v; },
      };
    }
    checkSliceAlive(parent);
    if (idx < 0 || idx >= parent.len) {
      throw new RuntimeError(`Slice index ${idx} out of bounds`);
    }
    const pos = parent.offset + idx;
    return {
      get value() { return parent.backing[pos]; },
      set value(v: RuntimeVal) { parent.backing[pos] = v; },
    };
  }

  function evalLValueRef(lv: LValue, env: Env): RuntimeVal {
    if (lv.kind === "var") {
      return env.lookupCell(lv.name).value;
    }
    if (lv.kind === "field") {
      const parent = evalLValueRef(lv.target, env) as StructVal;
      return parent.fields[lv.field];
    }
    const parent = evalLValueRef(lv.target, env) as ArrayVal | SliceVal | ListVal;
    const idx = evalExpr(lv.index, env) as number;
    if (parent.__kind === "array") {
      if (idx < 0 || idx >= parent.items.length) {
        throw new RuntimeError(`Array index ${idx} out of bounds`);
      }
      return parent.items[idx];
    }
    if (parent.__kind === "list") {
      checkArenaAlive(parent.arena, "list");
      if (idx < 0 || idx >= parent.items.length) {
        throw new RuntimeError(`List index ${idx} out of bounds`);
      }
      return parent.items[idx];
    }
    checkSliceAlive(parent);
    if (idx < 0 || idx >= parent.len) {
      throw new RuntimeError(`Slice index ${idx} out of bounds`);
    }
    return parent.backing[parent.offset + idx];
  }

  function evalExpr(expr: Expr, env: Env): RuntimeVal {
    tick();
    switch (expr.kind) {
      case "int":
      case "float":
      case "char":
      case "string":
      case "bool":
        return expr.value;

      case "interp": {
        let out = "";
        for (const p of expr.parts) {
          out += typeof p === "string" ? p : formatRuntimeVal(evalExpr(p, env));
        }
        return out;
      }

      case "var": {
        try {
          return env.lookupCell(expr.name).value;
        } catch {
          if (funcs.has(expr.name)) {
            return { __kind: "fn", name: expr.name };
          }
          throw new RuntimeError(`Undefined variable '${expr.name}'`);
        }
      }

      case "borrow":
        throw new RuntimeError("Unexpected bare borrow expression");

      case "unary": {
        const v = evalExpr(expr.operand, env);
        if (expr.op === "-") return -(v as number);
        if (expr.op === "!") return !(v as boolean);
        return ~(v as number);
      }

      case "binary": {
        if (expr.op === "&&") {
          return (evalExpr(expr.left, env) as boolean) && (evalExpr(expr.right, env) as boolean);
        }
        if (expr.op === "||") {
          return (evalExpr(expr.left, env) as boolean) || (evalExpr(expr.right, env) as boolean);
        }
        const l = evalExpr(expr.left, env);
        const r = evalExpr(expr.right, env);
        if (expr.op === "==" || expr.op === "!=") {
          const eq =
            l && r && typeof l === "object" && typeof r === "object" && l.__kind === "enum" && r.__kind === "enum"
              ? l.variant === r.variant
              : l === r;
          return expr.op === "==" ? eq : !eq;
        }
        if (expr.op === "+" && typeof l === "string" && typeof r === "string") {
          return l + r;
        }
        const a = l as number;
        const b = r as number;
        switch (expr.op) {
          case "+": return a + b;
          case "-": return a - b;
          case "*": return a * b;
          case "/":
            if (b === 0) throw new RuntimeError("Division by zero");
            return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
          case "%":
            if (b === 0) throw new RuntimeError("Modulo by zero");
            return a % b;
          case "&": return a & b;
          case "|": return a | b;
          case "^": return a ^ b;
          case "<<": return a << b;
          case ">>": return a >> b;
          case "<": return a < b;
          case "<=": return a <= b;
          case ">": return a > b;
          case ">=": return a >= b;
        }
      }

      case "cast": {
        const rawV = evalExpr(expr.expr, env);
        const target = resolveValueType(expr.targetType);
        if (target.kind === "prim" && target.name === "Json") {
          return { __kind: "json", raw: typeof rawV === "string" ? rawV : (rawV as any)?.raw ?? "" };
        }
        if (target.kind === "prim" && target.name === "string") {
          return typeof rawV === "string" ? rawV : (rawV as any)?.raw ?? "";
        }
        const v = rawV as number;
        if (isIntType(target)) {
          const truncated = Math.trunc(v);
          if (target.kind === "prim" && target.name === "u8") return truncated & 0xff;
          if (target.kind === "prim" && target.name === "u16") return truncated & 0xffff;
          if (target.kind === "prim" && target.name === "u32") return truncated >>> 0;
          return truncated;
        }
        return Number(v);
      }

      case "field": {
        if (expr.target.kind === "var") {
          if (enums.has(expr.target.name)) {
            return { __kind: "enum", name: expr.target.name, variant: expr.field };
          }
          if (unions.has(expr.target.name)) {
            return { __kind: "union", name: expr.target.name, variant: expr.field };
          }
        }
        const target = evalExpr(expr.target, env);
        if (target && typeof target === "object" && (target as any).__kind === "json") {
          const raw = (target as any).raw as string;
          try {
            const parsed = JSON.parse(raw);
            if (expr.field === "len") {
              return Array.isArray(parsed) ? parsed.length : 0;
            }
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && expr.field in parsed) {
              return { __kind: "json", raw: JSON.stringify(parsed[expr.field]) };
            }
          } catch {}
          return expr.field === "len" ? 0 : { __kind: "json", raw: "" };
        }
        if (expr.field === "len") {
          if (typeof target === "string") return target.length;
          if (target && typeof target === "object") {
            if (target.__kind === "array") return target.items.length;
            if (target.__kind === "slice") {
              checkSliceAlive(target);
              return target.len;
            }
            if (target.__kind === "list") {
              checkArenaAlive(target.arena, "list");
              return target.items.length;
            }
            if (target.__kind === "map") {
              checkArenaAlive(target.arena, "map");
              return target.entries.size;
            }
          }
        }
        return (target as StructVal).fields[expr.field];
      }

      case "member_call": {
        if (expr.target.kind === "var" && unions.has(expr.target.name)) {
          const payload = cloneValue(evalExpr(expr.args[0]!, env));
          return {
            __kind: "union",
            name: expr.target.name,
            variant: expr.member,
            payload,
          };
        }
        const target = evalExpr(expr.target, env);
        const m = expr.member;
        const evalArgs = () => expr.args.map((a) => evalExpr(a, env));
        if (target && typeof target === "object" && (target as any).__kind === "json") {
          const raw = (target as any).raw as string;
          const asStr = (): string => {
            const t = raw.trim();
            if (!t || t === "null") return "";
            if (t.startsWith('"')) { try { return String(JSON.parse(t)); } catch { return ""; } }
            return t;
          };
          if (m === "str") return asStr();
          if (m === "raw") return raw;
          if (m === "compact") { try { return JSON.stringify(JSON.parse(raw)); } catch { return raw; } }
          if (m === "i64") { try { const v = JSON.parse(raw); return typeof v === "number" ? Math.trunc(v) : 0; } catch { return 0; } }
          if (m === "bool") return raw.trim() === "true";
          if (m === "is_valid") { try { JSON.parse(raw); return true; } catch { return false; } }
          if (m === "has") { const k = evalArgs()[0] as string; try { const v = JSON.parse(raw); return Boolean(v && typeof v === "object" && k in v); } catch { return false; } }
          if (m === "trim") return asStr().trim();
          if (m === "lower") return asStr().toLowerCase();
          if (m === "upper") return asStr().toUpperCase();
          if (m === "contains") return asStr().includes(evalArgs()[0] as string);
          if (m === "starts_with") return asStr().startsWith(evalArgs()[0] as string);
          if (m === "ends_with") return asStr().endsWith(evalArgs()[0] as string);
        }
        if (typeof target === "string") {
          if (m === "trim") return target.trim();
          if (m === "lower") return target.toLowerCase();
          if (m === "upper") return target.toUpperCase();
          if (m === "contains") return target.includes(evalArgs()[0] as string);
          if (m === "starts_with") return target.startsWith(evalArgs()[0] as string);
          if (m === "ends_with") return target.endsWith(evalArgs()[0] as string);
          if (m === "index_of") return target.indexOf(evalArgs()[0] as string);
          if (m === "slice") { const [s, e] = evalArgs() as [number, number]; return target.slice(Math.max(0, s), e); }
          if (m === "parse_i64") { const fb = evalArgs()[0] as number; const n = Number.parseInt(target.trim(), 10); return Number.isNaN(n) ? fb : n; }
        }
        if (target && typeof target === "object" && (target as any).__kind === "list") {
          const listVal = target as ListVal;
          checkArenaAlive(listVal.arena, "list");
          if (m === "push") {
            listVal.items.push(cloneValue(evalArgs()[0]));
            return undefined;
          }
          if (m === "clear") {
            listVal.items.length = 0;
            return undefined;
          }
          if (m === "pop") {
            if (listVal.items.length === 0) {
              throw new RuntimeError("Cannot pop from empty list");
            }
            return listVal.items.pop();
          }
        }
        if (target && typeof target === "object" && (target as any).__kind === "map") {
          const mapVal = target as MapVal;
          checkArenaAlive(mapVal.arena, "map");
          if (m === "set") {
            const [k, v] = evalArgs();
            const mk = mapKey(k);
            mapVal.entries.set(mk, cloneValue(v));
            mapVal.rawKeys.set(mk, cloneValue(k));
            return undefined;
          }
          if (m === "get") {
            const [k, fb] = evalArgs();
            const mk = mapKey(k);
            return mapVal.entries.has(mk) ? cloneValue(mapVal.entries.get(mk)) : cloneValue(fb);
          }
          if (m === "has") {
            const [k] = evalArgs();
            return mapVal.entries.has(mapKey(k));
          }
          if (m === "del") {
            const [k] = evalArgs();
            const mk = mapKey(k);
            mapVal.entries.delete(mk);
            mapVal.rawKeys.delete(mk);
            return undefined;
          }
        }
        if (target && typeof target === "object" && (target as any).__kind === "struct") {
          const sName = (target as StructVal).name;
          const findMethod = (name: string, seen = new Set<string>()): string | undefined => {
            if (seen.has(name)) return undefined;
            seen.add(name);
            const cand = `${name}__${m}`;
            if (funcs.has(cand)) return cand;
            const sd = structs.get(name);
            for (const emb of sd?.embeds ?? []) {
              const found = findMethod(emb.name, seen);
              if (found) return found;
            }
            return undefined;
          };
          const mangled = findMethod(sName);
          const mFn = mangled ? funcs.get(mangled) : undefined;
          if (mFn && mangled) {
            const selfArg: Expr =
              mFn.params[0]?.type.kind === "ref" && expr.target.kind === "var"
                ? { kind: "borrow", mut: mFn.params[0].type.mut, target: { kind: "var", name: expr.target.name } }
                : expr.target;
            return evalExpr({ kind: "call", func: mangled, args: [selfArg, ...expr.args], span: expr.span }, env);
          }
        }
        throw new RuntimeError(`Unsupported member call '.${expr.member}'`);
      }

      case "index": {
        const target = evalExpr(expr.target, env);
        const idx = evalExpr(expr.index, env) as number;
        if (target && typeof target === "object" && (target as any).__kind === "json") {
          try {
            const parsed = JSON.parse((target as any).raw);
            if (Array.isArray(parsed) && idx >= 0 && idx < parsed.length) {
              return { __kind: "json", raw: JSON.stringify(parsed[idx]) };
            }
          } catch {}
          return { __kind: "json", raw: "" };
        }
        if (typeof target === "string") {
          if (idx < 0 || idx >= target.length) {
            throw new RuntimeError(`String index ${idx} out of bounds (len ${target.length})`);
          }
          return target.charCodeAt(idx);
        }
        const seq = target as ArrayVal | SliceVal | ListVal;
        if (seq.__kind === "array") {
          if (idx < 0 || idx >= seq.items.length) {
            throw new RuntimeError(`Array index ${idx} out of bounds (len ${seq.items.length})`);
          }
          return seq.items[idx];
        }
        if (seq.__kind === "list") {
          checkArenaAlive(seq.arena, "list");
          if (idx < 0 || idx >= seq.items.length) {
            throw new RuntimeError(`List index ${idx} out of bounds (len ${seq.items.length})`);
          }
          return seq.items[idx];
        }
        checkSliceAlive(seq);
        if (idx < 0 || idx >= seq.len) {
          throw new RuntimeError(`Slice index ${idx} out of bounds (len ${seq.len})`);
        }
        return seq.backing[seq.offset + idx];
      }

      case "slice_view": {
        const target = evalExpr(expr.target, env);
        const start = evalExpr(expr.start, env) as number;
        const end = evalExpr(expr.end, env) as number;
        if (typeof target === "string") {
          if (start < 0 || end < start || end > target.length) {
            throw new RuntimeError(`String slice [${start}..${end}] out of range (len ${target.length})`);
          }
          return target.slice(start, end);
        }
        const seq = target as ArrayVal | SliceVal | ListVal;
        if (seq.__kind === "array") {
          if (start < 0 || end < start || end > seq.items.length) {
            throw new RuntimeError(`Slice bounds [${start}..${end}] out of range (len ${seq.items.length})`);
          }
          return {
            __kind: "slice",
            backing: seq.items,
            offset: start,
            len: end - start,
          };
        }
        if (seq.__kind === "list") {
          checkArenaAlive(seq.arena, "list");
          if (start < 0 || end < start || end > seq.items.length) {
            throw new RuntimeError(`List slice bounds [${start}..${end}] out of range (len ${seq.items.length})`);
          }
          return {
            __kind: "slice",
            backing: seq.items,
            offset: start,
            len: end - start,
            arena: seq.arena,
          };
        }
        checkSliceAlive(seq);
        if (start < 0 || end < start || end > seq.len) {
          throw new RuntimeError(`Slice bounds [${start}..${end}] out of range (len ${seq.len})`);
        }
        return {
          __kind: "slice",
          backing: seq.backing,
          offset: seq.offset + start,
          len: end - start,
          arena: seq.arena,
        };
      }

      case "array_lit":
        return {
          __kind: "array",
          items: expr.elements.map((e) => cloneValue(evalExpr(e, env))),
        };

      case "alloc": {
        const arena = env.lookupArena(expr.arena);
        const count = evalExpr(expr.count, env) as number;
        if (count < 0) throw new RuntimeError(`Negative alloc count: ${count}`);
        const backing = Array.from({ length: count }, () => defaultValueFor(expr.elemType));
        return { __kind: "slice", backing, offset: 0, len: count, arena };
      }

      case "list_new": {
        const arena = env.lookupArena(expr.arena);
        if (expr.cap) {
          const cap = evalExpr(expr.cap, env) as number;
          if (cap < 0) throw new RuntimeError(`Negative list capacity: ${cap}`);
        }
        return { __kind: "list", items: [], arena };
      }

      case "map_new": {
        const arena = env.lookupArena(expr.arena);
        if (expr.cap) {
          const cap = evalExpr(expr.cap, env) as number;
          if (cap < 0) throw new RuntimeError(`Negative map capacity: ${cap}`);
        }
        return { __kind: "map", entries: new Map<string, RuntimeVal>(), rawKeys: new Map<string, RuntimeVal>(), arena };
      }

      case "struct_init": {
        const fields: Record<string, RuntimeVal> = {};
        const applyDefaults = (name: string, seen = new Set<string>()) => {
          if (seen.has(name)) return;
          seen.add(name);
          const sd = structs.get(name);
          if (!sd) return;
          for (const emb of sd.embeds ?? []) {
            applyDefaults(emb.name, seen);
          }
          for (const df of sd.fields) {
            if (df.defaultValue) {
              fields[df.name] = cloneValue(evalExpr(df.defaultValue, env));
            } else {
              fields[df.name] = defaultValueFor(df.type);
            }
          }
        };
        applyDefaults(expr.name);
        for (const f of expr.fields) {
          fields[f.name] = cloneValue(evalExpr(f.value, env));
        }
        return { __kind: "struct", name: expr.name, fields };
      }

      case "json_obj": {
        const toPlain = (e: Expr): unknown => {
          if (e.kind === "json_obj") {
            const o: Record<string, unknown> = {};
            for (const f of e.fields) o[f.name] = toPlain(f.value);
            return o;
          }
          return runtimeValToPlain(evalExpr(e, env));
        };
        return JSON.stringify(toPlain(expr));
      }

      case "json_encode": {
        return JSON.stringify(runtimeValToPlain(evalExpr(expr.value, env)));
      }

      case "json_parse": {
        const raw = evalExpr(expr.source, env) as string;
        const base = defaultValueFor(expr.targetType);
        if (expr.targetType.kind === "named") {
          const sDecl = structs.get(expr.targetType.name);
          if (sDecl && base && typeof base === "object" && (base as any).__kind === "struct") {
            for (const df of sDecl.fields) {
              if (df.defaultValue) {
                (base as StructVal).fields[df.name] = cloneValue(evalExpr(df.defaultValue, env));
              }
            }
          }
        }
        // json_try_parse yields a Result: Err when the text is not JSON, or
        // is not an object where a struct is wanted.
        const resultName = expr.fallible && expr.resultType?.kind === "named" ? expr.resultType.name : undefined;
        const wrap = (variant: "Ok" | "Err", payload: RuntimeVal): RuntimeVal =>
          resultName ? { __kind: "union", name: resultName, variant, payload } : payload;
        try {
          const parsed = JSON.parse(raw);
          const wantsObject = base && typeof base === "object" && (base as any).__kind === "struct";
          if (resultName && wantsObject && (!parsed || typeof parsed !== "object" || Array.isArray(parsed))) {
            return wrap("Err", "invalid JSON");
          }
          const hydrated = hydrateFromJson(parsed, expr.targetType);
          if (
            expr.targetType.kind === "named" &&
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            hydrated &&
            typeof hydrated === "object" &&
            (hydrated as any).__kind === "struct" &&
            base &&
            typeof base === "object" &&
            (base as any).__kind === "struct"
          ) {
            const sDecl = structs.get(expr.targetType.name);
            for (const df of sDecl?.fields ?? []) {
              if (!(df.name in parsed) && df.defaultValue) {
                (hydrated as StructVal).fields[df.name] = (base as StructVal).fields[df.name]!;
              }
            }
          }
          return wrap("Ok", hydrated);
        } catch {
          return resultName ? wrap("Err", "invalid JSON") : base;
        }
      }

      case "coalesce": {
        const lv = evalExpr(expr.left, env) as any;
        if (lv && typeof lv === "object" && lv.__kind === "union") {
          if (lv.variant === "Some" || lv.variant === "Ok") {
            return lv.payload;
          }
          return evalExpr(expr.right, env);
        }
        const rv = evalExpr(expr.right, env);
        const raw = (lv?.raw ?? "") as string;
        const trimmed = raw.trim();
        if (typeof rv === "boolean") {
          if (trimmed === "true") return true;
          if (trimmed === "false") return false;
          return rv;
        }
        if (typeof rv === "number") {
          try { const p = JSON.parse(trimmed); if (typeof p === "number") return Math.trunc(p); } catch {}
          return rv;
        }
        if (!trimmed || trimmed === "null") return rv;
        if (trimmed.startsWith('"')) {
          try { return String(JSON.parse(trimmed)); } catch { return rv; }
        }
        return trimmed;
      }

      case "try": {
        const inner = evalExpr(expr.expr, env) as UnionVal;
        if (inner.variant === "Ok" || inner.variant === "Some") {
          return inner.payload;
        }
        throw { __tide_try_err: inner };
      }

      case "array_zero": {
        const n = typeof expr.size === "number" ? expr.size : (consts.get(expr.size) as number);
        return {
          __kind: "array",
          items: Array.from({ length: n }, () => defaultValueFor(expr.elemType)),
        };
      }

      case "match_expr": {
        const subj = evalExpr(expr.subject, env);
        for (const arm of expr.arms) {
          if (arm.kind === "default") {
            return evalExpr(arm.value, env);
          }
          if (arm.literal) {
            if (subj === arm.literal.value) {
              if (arm.guard && !evalExpr(arm.guard, env)) continue;
              return evalExpr(arm.value, env);
            }
          } else if (subj && typeof subj === "object") {
            if (subj.__kind === "enum" && subj.variant === arm.variant) {
              if (arm.guard && !evalExpr(arm.guard, env)) continue;
              return evalExpr(arm.value, env);
            }
            if (subj.__kind === "union" && subj.variant === arm.variant) {
              env.pushScope();
              try {
                if (arm.binding && subj.payload !== undefined) {
                  env.define(arm.binding, cloneValue(subj.payload));
                }
                if (arm.guard && !evalExpr(arm.guard, env)) continue;
                return evalExpr(arm.value, env);
              } finally {
                env.popScope();
              }
            }
          }
        }
        throw new RuntimeError("Non-exhaustive match expression");
      }

      case "embed":
        return "";

      case "tagged_template": {
        const fn = funcs.get(expr.tag);
        if (!fn) throw new RuntimeError(`Unknown template tag '${expr.tag}'`);
        const partsSlice: SliceVal = {
          __kind: "slice",
          backing: expr.parts.slice(),
          offset: 0,
          len: expr.parts.length,
        };
        const valsSlice: SliceVal = {
          __kind: "slice",
          backing: expr.values.map((v) => {
            const rv = evalExpr(v, env);
            if (rv && typeof rv === "object" && (rv as any).__kind === "json") {
              return rv;
            }
            return { __kind: "json", raw: JSON.stringify(runtimeValToPlain(rv)) } as JsonVal;
          }),
          offset: 0,
          len: expr.values.length,
        };
        const callEnv = new Env();
        callEnv.pushScope();
        callEnv.define(fn.params[0]!.name, partsSlice);
        callEnv.define(fn.params[1]!.name, valsSlice);
        try {
          runBlock(fn.body, callEnv);
        } catch (sig) {
          if (sig instanceof ReturnSignal) return sig.value;
          throw sig;
        } finally {
          callEnv.popScope();
        }
        return undefined;
      }

      case "call": {
        if (expr.func === "clamp") {
          const v = evalExpr(expr.args[0]!, env) as number;
          const lo = evalExpr(expr.args[1]!, env) as number;
          const hi = evalExpr(expr.args[2]!, env) as number;
          return Math.min(Math.max(v, lo), hi);
        }
        if (expr.func === "json_from") {
          return { __kind: "json", raw: evalExpr(expr.args[0]!, env) as string };
        }
        if (expr.func === "spawn" && expr.args[0]?.kind === "var") {
          return spawnIsolateRuntime(expr.args[0].name);
        }
        if (expr.func === "send") {
          const target = evalExpr(expr.args[0]!, env) as number;
          const payload = cloneValue(evalExpr(expr.args[1]!, env));
          if (!isoInstances.has(target)) return -1;
          isoQueue.push({ target, sender: currentIsoHandle, payload });
          return 0;
        }
        if (expr.func === "after") {
          const delayMs = evalExpr(expr.args[0]!, env) as number;
          const tag = evalExpr(expr.args[1]!, env) as number;
          isoTimers.push({ target: currentIsoHandle, dueMs: simClockMs + Math.max(0, delayMs), tag });
          return undefined;
        }
        if (expr.func === "self_handle") {
          return currentIsoHandle;
        }
        if (expr.func === "stop_isolates") {
          isoStopped = true;
          return undefined;
        }
        if (expr.func === "run_isolates" && expr.args[1]?.kind === "var") {
          evalExpr(expr.args[0]!, env); // evaluate shard count
          isoStopped = false;
          simClockMs = 0;
          spawnIsolateRuntime(expr.args[1].name);
          while (!isoStopped && (isoQueue.length > 0 || isoTimers.length > 0)) {
            tick();
            if (isoQueue.length > 0) {
              const msg = isoQueue.shift()!;
              const inst = isoInstances.get(msg.target);
              if (!inst || !inst.decl.onBody || !inst.decl.msgParam) continue;
              const prevHandle = currentIsoHandle;
              currentIsoHandle = msg.target;
              const isoEnv = new Env();
              isoEnv.pushScope();
              isoEnv.defineCell("self", inst.cell);
              isoEnv.define("sender", msg.sender);
              isoEnv.define(inst.decl.msgParam, msg.payload);
              try {
                runBlock(inst.decl.onBody, isoEnv);
              } catch (sig) {
                if (!(sig instanceof ReturnSignal)) throw sig;
              } finally {
                isoEnv.popScope();
                currentIsoHandle = prevHandle;
              }
            } else if (isoTimers.length > 0) {
              isoTimers.sort((a, b) => a.dueMs - b.dueMs);
              const timer = isoTimers.shift()!;
              simClockMs = timer.dueMs;
              const inst = isoInstances.get(timer.target);
              if (!inst || !inst.decl.timerBody || !inst.decl.timerParam) continue;
              const prevHandle = currentIsoHandle;
              currentIsoHandle = timer.target;
              const isoEnv = new Env();
              isoEnv.pushScope();
              isoEnv.defineCell("self", inst.cell);
              isoEnv.define(inst.decl.timerParam, timer.tag);
              try {
                runBlock(inst.decl.timerBody, isoEnv);
              } catch (sig) {
                if (!(sig instanceof ReturnSignal)) throw sig;
              } finally {
                isoEnv.popScope();
                currentIsoHandle = prevHandle;
              }
            }
          }
          return undefined;
        }
        if (expr.func === "assert") {
          const ok = evalExpr(expr.args[0]!, env) as boolean;
          if (!ok) {
            const msg =
              expr.args.length > 1
                ? String(evalExpr(expr.args[1]!, env))
                : "Assertion failed";
            throw new RuntimeError(`Assertion failed: ${msg}`);
          }
          return undefined;
        }
        if (expr.func === "print" || expr.func === "println") {
          const rendered = expr.args.map((a) => formatRuntimeVal(evalExpr(a, env))).join(" ");
          stdoutChunks.push(expr.func === "println" ? rendered + "\n" : rendered);
          return undefined;
        }

        let fn = funcs.get(expr.func);
        if (!fn) {
          // Try calling through a function pointer variable/parameter
          try {
            const v = env.lookupCell(expr.func).value;
            if (v && typeof v === "object" && v.__kind === "fn") {
              fn = funcs.get(v.name);
            }
          } catch {
            // not a local var
          }
        }
        if (!fn) {
          const baseName = expr.func.includes("__")
            ? expr.func.split("__").pop()!
            : expr.func;
          const ext = externs[expr.func] ?? externs[baseName];
          if (!ext) {
            throw new RuntimeError(`No interpreter implementation for extern '${expr.func}'`);
          }
          const argVals = expr.args.map((a) => evalExpr(a, env));
          return ext(...argVals);
        }

        const callEnv = new Env();
        callEnv.pushScope();
        for (let i = 0; i < fn.params.length; i++) {
          const param = fn.params[i]!;
          const arg = expr.args[i]!;
          if (param.type.type.kind === "arena" && arg.kind === "borrow" && arg.target.kind === "var") {
            callEnv.defineArena(param.name, env.lookupArena(arg.target.name), false);
          } else if (param.type.type.kind === "arena" && arg.kind === "var") {
            callEnv.defineArena(param.name, env.lookupArena(arg.name), false);
          } else if (arg.kind === "borrow") {
            callEnv.defineCell(param.name, getLValueCell(arg.target, env));
          } else if (param.type.kind === "ref" && arg.kind === "var") {
            // Auto-reborrow: pass existing cell directly
            callEnv.defineCell(param.name, env.lookupCell(arg.name));
          } else {
            callEnv.define(param.name, cloneValue(evalExpr(arg, env)));
          }
        }

        try {
          runBlock(fn.body, callEnv);
        } catch (sig) {
          if (sig instanceof ReturnSignal) {
            return sig.value;
          }
          if (sig && typeof sig === "object" && "__tide_try_err" in sig) {
            const errUnion = (sig as { __tide_try_err: UnionVal }).__tide_try_err;
            const retUnionName =
              fn.returnType.kind === "named" ? fn.returnType.name : errUnion.name;
            return { ...errUnion, name: retUnionName };
          }
          throw sig;
        } finally {
          callEnv.popScope();
        }
        return undefined;
      }
    }
  }

  const mainFn = funcs.get("main");
  if (!mainFn) {
    throw new RuntimeError("No 'main' function found");
  }

  const mainEnv = new Env();
  mainEnv.pushScope();
  let exitValue: RuntimeVal = undefined;
  try {
    runBlock(mainFn.body, mainEnv);
  } catch (sig) {
    if (sig instanceof ReturnSignal) {
      exitValue = sig.value;
    } else {
      throw sig;
    }
  } finally {
    mainEnv.popScope();
  }

  return { exitValue, stdout: stdoutChunks.join("") };
}

export interface TestRunResult {
  name: string;
  passed: boolean;
  error?: string;
  stdout: string;
  durationMs: number;
}

/**
 * Execute all `test "name" { ... }` blocks in a verified Tide program,
 * each in an isolated interpreter environment with timing and stdout capture.
 */
export function runProgramTests(
  prog: Program,
  opts: InterpretOptions = {}
): TestRunResult[] {
  const tests = prog.tests ?? [];
  const baseFuncs = prog.functions.filter((f) => f.name !== "main");
  const results: TestRunResult[] = [];

  for (const t of tests) {
    const start = performance.now();
    const testProg: Program = {
      ...prog,
      functions: [
        ...baseFuncs,
        {
          name: "main",
          params: [],
          returnType: { kind: "void" },
          body: t.body,
          span: t.span,
        },
      ],
    };
    try {
      const res = interpretProgram(testProg, opts);
      results.push({
        name: t.name,
        passed: true,
        stdout: res.stdout,
        durationMs: performance.now() - start,
      });
    } catch (err) {
      results.push({
        name: t.name,
        passed: false,
        error: err instanceof Error ? err.message : String(err),
        stdout: "",
        durationMs: performance.now() - start,
      });
    }
  }

  return results;
}
