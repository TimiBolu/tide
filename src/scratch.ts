// What a loop body does with the variables around it, for deciding whether
// the loop may give back the scratch memory of each pass.
//
// Strings built at run time live in scratch (see runtime/tidestr). A loop
// may release a pass's scratch only if every string that outlives the pass
// is held somewhere the compiler can reach: a variable declared outside the
// body. This file answers the two questions that decision needs. Which
// outer names does the body touch, and how? And what in a type holds
// strings?

import type { Expr, LValue, Stmt, TideType, ValueType } from "./ast";

export interface NameUse {
  // Every appearance of the name in the loop.
  total: number;
  // Appearances that can only read through it: indexing, `.len`, a reading
  // method, `for ... of`, an immutable borrow.
  reading: number;
}

export interface LoopUse {
  names: Map<string, NameUse>;
  // `break` and `continue` that belong to this loop, not to one inside it.
  hasBreak: boolean;
  hasContinue: boolean;
  // Functions and methods the loop calls, by name.
  calls: Set<string>;
  // Whether the loop can build a string at all. One that cannot has no
  // scratch to give back, and is left exactly as written.
  builds: boolean;
  // `+` expressions, which build a string only when their operands are
  // strings. The caller knows the types.
  sums: Expr[];
}

// Methods of List and Map that put nothing into the container.
const READING_METHODS = new Set(["len", "get", "has", "pop", "clear", "contains"]);

const STMT_KINDS = new Set([
  "assign", "if", "while", "for", "for_of", "parallel", "match", "arena",
  "defer", "break", "continue", "return", "discard", "expr",
]);

// Properties that hold types or positions, never code.
const NOT_CODE = new Set([
  "span", "type", "targetType", "resultType", "typeArgs", "returnType",
  "elemType", "keyType", "valType", "size", "literal",
]);

export function scanLoop(body: Stmt[], header: { exprs?: Expr[]; stmts?: Stmt[] } = {}): LoopUse {
  const use: LoopUse = { names: new Map(), hasBreak: false, hasContinue: false, calls: new Set(), builds: false, sums: [] };

  const touch = (name: string, reading: boolean): void => {
    let n = use.names.get(name);
    if (!n) {
      n = { total: 0, reading: 0 };
      use.names.set(name, n);
    }
    n.total++;
    if (reading) n.reading++;
  };

  const lvalue = (lv: LValue, reading: boolean): void => {
    if (lv.kind === "var") {
      touch(lv.name, reading);
    } else if (lv.kind === "field") {
      lvalue(lv.target, reading);
    } else {
      lvalue(lv.target, reading);
      expr(lv.index, false);
    }
  };

  const isStmt = (n: { kind: string }): boolean =>
    STMT_KINDS.has(n.kind) || (n.kind === "var" && "init" in n);

  // Anything not handled by name: walk whatever code it holds.
  const any = (node: unknown, depth: number): void => {
    if (Array.isArray(node)) {
      for (const n of node) any(n, depth);
      return;
    }
    if (!node || typeof node !== "object") return;
    const n = node as { kind?: unknown };
    if (typeof n.kind === "string") {
      if (isStmt(n as { kind: string })) stmt(n as Stmt, depth);
      else expr(n as Expr, false);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (!NOT_CODE.has(key)) any(value, depth);
    }
  };

  const children = (node: object, depth: number): void => {
    for (const [key, value] of Object.entries(node)) {
      if (key !== "kind" && !NOT_CODE.has(key)) any(value, depth);
    }
  };

  const expr = (e: Expr, reading: boolean): void => {
    switch (e.kind) {
      case "var":
        touch(e.name, reading);
        return;
      case "borrow":
        lvalue(e.target, !e.mut);
        return;
      case "field":
        expr(e.target, true);
        return;
      case "index":
        expr(e.target, true);
        expr(e.index, false);
        return;
      case "slice_view":
        expr(e.target, true);
        expr(e.start, false);
        expr(e.end, false);
        return;
      case "member_call":
        use.calls.add(e.member);
        use.builds = true;
        expr(e.target, READING_METHODS.has(e.member));
        for (const a of e.args) expr(a, false);
        return;
      case "call":
        use.calls.add(e.func);
        use.builds = true;
        for (const a of e.args) expr(a, false);
        return;
      case "binary":
        if (e.op === "+") use.sums.push(e);
        expr(e.left, false);
        expr(e.right, false);
        return;
      case "interp":
      case "json_obj":
      case "json_encode":
      case "json_parse":
      case "tagged_template":
        use.builds = true;
        children(e, 0);
        return;
      default:
        children(e, 0);
    }
  };

  // `depth` counts the loops between this statement and the loop scanned.
  const stmt = (s: Stmt, depth: number): void => {
    switch (s.kind) {
      case "assign":
        lvalue(s.target, false);
        expr(s.value, false);
        return;
      case "while":
        expr(s.cond, false);
        for (const b of s.body) stmt(b, depth + 1);
        return;
      case "for":
        stmt(s.init, depth);
        expr(s.cond, false);
        stmt(s.step, depth);
        for (const b of s.body) stmt(b, depth + 1);
        return;
      case "for_of":
        expr(s.iterable, true);
        for (const b of s.body) stmt(b, depth + 1);
        return;
      case "break":
        if (depth === 0) use.hasBreak = true;
        return;
      case "continue":
        if (depth === 0) use.hasContinue = true;
        return;
      default:
        children(s, depth);
    }
  };

  for (const e of header.exprs ?? []) expr(e, false);
  for (const s of header.stmts ?? []) stmt(s, 0);
  for (const s of body) stmt(s, 0);
  return use;
}

// What a type holds, as far as scratch is concerned.
//   none    no strings
//   walk    strings the compiler can reach field by field
//   opaque  strings behind a List, Map or slice, which it cannot afford to walk
export type Holds = "none" | "walk" | "opaque";

export interface Shapes {
  structs: Map<string, { fields: { name: string; type: ValueType }[]; embeds?: { name: string }[] }>;
  unions: Map<string, { variants: { name: string; payload?: ValueType }[] }>;
  enums: Map<string, unknown>;
  aliases: Map<string, ValueType>;
}

export function holds(t: TideType | undefined, shapes: Shapes, seen: Set<string> = new Set()): Holds {
  if (!t) return "opaque";
  const worst = (parts: Holds[]): Holds =>
    parts.includes("opaque") ? "opaque" : parts.includes("walk") ? "walk" : "none";
  switch (t.kind) {
    case "prim":
      return t.name === "string" || t.name === "Json" ? "walk" : "none";
    case "handle":
    case "fn":
    case "arena":
      return "none";
    case "array":
      return holds(t.elem, shapes, seen);
    case "slice":
    case "list":
      return holds(t.elem, shapes, seen) === "none" ? "none" : "opaque";
    case "map":
      return holds(t.key, shapes, seen) === "none" && holds(t.value, shapes, seen) === "none"
        ? "none"
        : "opaque";
    case "named": {
      if (shapes.enums.has(t.name)) return "none";
      if (seen.has(t.name)) return "none";
      const alias = shapes.aliases.get(t.name);
      const s = shapes.structs.get(t.name);
      const u = shapes.unions.get(t.name);
      if (!alias && !s && !u) return "opaque";
      seen.add(t.name);
      let out: Holds;
      if (alias) {
        out = holds(alias, shapes, seen);
      } else if (s) {
        out = worst([
          ...s.fields.map((f) => holds(f.type, shapes, seen)),
          ...(s.embeds ?? []).map((e) => holds({ kind: "named", name: e.name }, shapes, seen)),
        ]);
      } else {
        out = worst(u!.variants.map((v) => (v.payload ? holds(v.payload, shapes, seen) : "none")));
      }
      seen.delete(t.name);
      return out;
    }
  }
}
