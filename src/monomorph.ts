import {
  formatType,
  type Expr,
  type FuncDecl,
  type IsolateDecl,
  type LValue,
  type ParamDecl,
  type Program,
  type ReturnType,
  type Span,
  type Stmt,
  type StructDecl,
  type TideType,
  type UnionDecl,
  type ValueType,
} from "./ast";
import { VerificationError } from "./verifier";

// ============================================================================
// Tide Generics — Compile-Time Monomorphization Pass
// Expands generic structs, unions, and functions into concrete specializations
// before static safety verification (INV-1..INV-5), Odin emission, and interp.
// ============================================================================

function mangleValueType(t: ValueType): string {
  switch (t.kind) {
    case "prim":
      return t.name;
    case "named":
      return t.typeArgs && t.typeArgs.length > 0
        ? `${t.name}__${t.typeArgs.map(mangleValueType).join("__")}`
        : t.name;
    case "handle":
      return `Handle__${t.isolate}`;
    case "array":
      return `arr_${t.size}_${mangleValueType(t.elem)}`;
    case "fn": {
      const ps = t.params.map(mangleValueType).join("_");
      const r = t.returnType.kind === "void" ? "void" : mangleTideType(t.returnType);
      return `fn_${ps}_ret_${r}`;
    }
  }
}

function mangleTideType(t: TideType): string {
  if (t.kind === "slice") return `slice_${mangleValueType(t.elem)}`;
  if (t.kind === "arena") return "Arena";
  return mangleValueType(t);
}

function mangleInstance(base: string, args: ValueType[]): string {
  return `${base}__${args.map(mangleValueType).join("__")}`;
}

export function monomorphizeProgram(prog: Program): Program {
  const genericStructs = new Map<string, StructDecl>();
  const genericUnions = new Map<string, UnionDecl>();
  const genericFuncs = new Map<string, FuncDecl>();

  const concreteStructs: StructDecl[] = [];
  const concreteUnions: UnionDecl[] = [];
  const concreteFuncs: FuncDecl[] = [];

  for (const s of prog.structs) {
    if (s.typeParams && s.typeParams.length > 0) genericStructs.set(s.name, s);
    else concreteStructs.push(s);
  }
  for (const u of prog.unions ?? []) {
    if (u.typeParams && u.typeParams.length > 0) genericUnions.set(u.name, u);
    else concreteUnions.push(u);
  }
  for (const f of prog.functions) {
    if (f.typeParams && f.typeParams.length > 0) genericFuncs.set(f.name, f);
    else concreteFuncs.push(f);
  }

  // Fast path: no generic declarations in this program
  if (genericStructs.size === 0 && genericUnions.size === 0 && genericFuncs.size === 0) {
    return prog;
  }

  const emittedStructs = new Map<string, StructDecl>();
  const emittedUnions = new Map<string, UnionDecl>();
  const emittedFuncs = new Map<string, FuncDecl>();
  const funcOrder: string[] = [];
  const structOrder: string[] = [];
  const unionOrder: string[] = [];

  const emptySubst = new Map<string, ValueType>();

  function buildSubst(
    kind: string,
    name: string,
    params: string[],
    args: ValueType[],
    span?: Span
  ): Map<string, ValueType> {
    if (params.length !== args.length) {
      throw new VerificationError(
        "TYPE",
        `Generic ${kind} '${name}' expects ${params.length} type argument(s), got ${args.length}`,
        span
      );
    }
    const m = new Map<string, ValueType>();
    for (let i = 0; i < params.length; i++) {
      m.set(params[i]!, args[i]!);
    }
    return m;
  }

  function instantiateStruct(name: string, args: ValueType[], span?: Span): string {
    const decl = genericStructs.get(name);
    if (!decl) {
      throw new VerificationError("TYPE", `'${name}' is not a generic struct`, span);
    }
    const subst = buildSubst("struct", name, decl.typeParams!, args, span);
    const mangled = mangleInstance(name, args);
    if (!emittedStructs.has(mangled)) {
      // Reserve slot first for self-referential safety
      const stub: StructDecl = { name: mangled, fields: [], exported: decl.exported, span: decl.span };
      emittedStructs.set(mangled, stub);
      structOrder.push(mangled);
      stub.fields = decl.fields.map((f) => ({
        ...f,
        type: substTideType(f.type, subst, f.span),
      }));
    }
    return mangled;
  }

  function instantiateUnion(name: string, args: ValueType[], span?: Span): string {
    const decl = genericUnions.get(name);
    if (!decl) {
      throw new VerificationError("TYPE", `'${name}' is not a generic union`, span);
    }
    const subst = buildSubst("union", name, decl.typeParams!, args, span);
    const mangled = mangleInstance(name, args);
    if (!emittedUnions.has(mangled)) {
      const stub: UnionDecl = { name: mangled, variants: [], exported: decl.exported, span: decl.span };
      emittedUnions.set(mangled, stub);
      unionOrder.push(mangled);
      stub.variants = decl.variants.map((v) => ({
        ...v,
        payload: v.payload ? substTideType(v.payload, subst, v.span) : undefined,
      }));
    }
    return mangled;
  }

  function instantiateFunc(name: string, args: ValueType[], span?: Span): string {
    const decl = genericFuncs.get(name);
    if (!decl) {
      throw new VerificationError("TYPE", `'${name}' is not a generic function`, span);
    }
    const subst = buildSubst("function", name, decl.typeParams!, args, span);
    const mangled = mangleInstance(name, args);
    if (!emittedFuncs.has(mangled)) {
      const stub: FuncDecl = {
        name: mangled,
        params: [],
        returnType: { kind: "void" },
        body: [],
        exported: decl.exported,
        span: decl.span,
      };
      emittedFuncs.set(mangled, stub);
      funcOrder.push(mangled);
      stub.params = decl.params.map((p) => substParam(p, subst));
      stub.returnType = substReturnType(decl.returnType, subst, decl.span);
      stub.body = decl.body.map((s) => substStmt(s, subst));
    }
    return mangled;
  }

  function substValueType(t: ValueType, subst: Map<string, ValueType>, span?: Span): ValueType {
    switch (t.kind) {
      case "prim":
      case "handle":
        return t;
      case "named": {
        if (subst.has(t.name) && (!t.typeArgs || t.typeArgs.length === 0)) {
          return subst.get(t.name)!;
        }
        if (t.typeArgs && t.typeArgs.length > 0) {
          const resolvedArgs = t.typeArgs.map((a) => substValueType(a, subst, span));
          if (genericStructs.has(t.name)) {
            return { kind: "named", name: instantiateStruct(t.name, resolvedArgs, span) };
          }
          if (genericUnions.has(t.name)) {
            return { kind: "named", name: instantiateUnion(t.name, resolvedArgs, span) };
          }
          throw new VerificationError(
            "TYPE",
            `Unknown generic type '${t.name}<${resolvedArgs.map(formatType).join(", ")}>'`,
            span
          );
        }
        return t;
      }
      case "array":
        return { kind: "array", size: t.size, elem: substValueType(t.elem, subst, span) };
      case "fn":
        return {
          kind: "fn",
          params: t.params.map((p) => substValueType(p, subst, span)),
          returnType: substReturnType(t.returnType, subst, span),
        };
    }
  }

  function substTideType(t: TideType, subst: Map<string, ValueType>, span?: Span): TideType {
    if (t.kind === "slice") {
      return { kind: "slice", elem: substValueType(t.elem, subst, span) };
    }
    if (t.kind === "arena") return t;
    return substValueType(t, subst, span);
  }

  function substReturnType(t: ReturnType, subst: Map<string, ValueType>, span?: Span): ReturnType {
    if (t.kind === "void") return t;
    return substTideType(t, subst, span);
  }

  function substParam(p: ParamDecl, subst: Map<string, ValueType>): ParamDecl {
    return {
      ...p,
      type:
        p.type.kind === "ref"
          ? { kind: "ref", mut: p.type.mut, type: substTideType(p.type.type, subst, p.span) }
          : { kind: "value", type: substTideType(p.type.type, subst, p.span) },
    };
  }

  function substLValue(lv: LValue, subst: Map<string, ValueType>): LValue {
    switch (lv.kind) {
      case "var":
        return lv;
      case "field":
        return { ...lv, target: substLValue(lv.target, subst) };
      case "index":
        return { ...lv, target: substLValue(lv.target, subst), index: substExpr(lv.index, subst) };
    }
  }

  function substExpr(expr: Expr, subst: Map<string, ValueType>): Expr {
    switch (expr.kind) {
      case "int":
      case "float":
      case "char":
      case "string":
      case "bool":
        return expr;
      case "interp":
        return {
          ...expr,
          parts: expr.parts.map((p) => (typeof p === "string" ? p : substExpr(p, subst))),
        };
      case "var": {
        if (expr.typeArgs && expr.typeArgs.length > 0) {
          const resolvedArgs = expr.typeArgs.map((a) => substValueType(a, subst, expr.span));
          if (genericUnions.has(expr.name)) {
            return {
              kind: "var",
              name: instantiateUnion(expr.name, resolvedArgs, expr.span),
              span: expr.span,
            };
          }
          if (genericStructs.has(expr.name)) {
            return {
              kind: "var",
              name: instantiateStruct(expr.name, resolvedArgs, expr.span),
              span: expr.span,
            };
          }
          throw new VerificationError("TYPE", `Unknown generic type '${expr.name}'`, expr.span);
        }
        return expr;
      }
      case "borrow":
        return { ...expr, target: substLValue(expr.target, subst) };
      case "unary":
        return { ...expr, operand: substExpr(expr.operand, subst) };
      case "binary":
        return { ...expr, left: substExpr(expr.left, subst), right: substExpr(expr.right, subst) };
      case "cast":
        return {
          ...expr,
          expr: substExpr(expr.expr, subst),
          targetType: substValueType(expr.targetType, subst, expr.span),
        };
      case "field":
        return { ...expr, target: substExpr(expr.target, subst) };
      case "index":
        return { ...expr, target: substExpr(expr.target, subst), index: substExpr(expr.index, subst) };
      case "slice_view":
        return {
          ...expr,
          target: substExpr(expr.target, subst),
          start: substExpr(expr.start, subst),
          end: substExpr(expr.end, subst),
        };
      case "call": {
        const args = expr.args.map((a) => substExpr(a, subst));
        if (expr.typeArgs && expr.typeArgs.length > 0) {
          const resolvedArgs = expr.typeArgs.map((a) => substValueType(a, subst, expr.span));
          const mangled = instantiateFunc(expr.func, resolvedArgs, expr.span);
          return { kind: "call", func: mangled, args, span: expr.span };
        }
        return { ...expr, args };
      }
      case "member_call":
        return {
          ...expr,
          target: substExpr(expr.target, subst),
          args: expr.args.map((a) => substExpr(a, subst)),
        };
      case "array_lit":
        return { ...expr, elements: expr.elements.map((e) => substExpr(e, subst)) };
      case "alloc":
        return {
          ...expr,
          elemType: substValueType(expr.elemType, subst, expr.span),
          count: substExpr(expr.count, subst),
        };
      case "struct_init": {
        const fields = expr.fields.map((f) => ({ name: f.name, value: substExpr(f.value, subst) }));
        if (expr.typeArgs && expr.typeArgs.length > 0) {
          const resolvedArgs = expr.typeArgs.map((a) => substValueType(a, subst, expr.span));
          const mangled = instantiateStruct(expr.name, resolvedArgs, expr.span);
          return { kind: "struct_init", name: mangled, fields, span: expr.span };
        }
        return { ...expr, fields };
      }
      case "json_obj":
        return {
          ...expr,
          fields: expr.fields.map((f) => ({ name: f.name, value: substExpr(f.value, subst) })),
        };
      case "json_encode":
        return { ...expr, value: substExpr(expr.value, subst) };
      case "json_parse":
        return {
          ...expr,
          targetType: substValueType(expr.targetType, subst, expr.span),
          source: substExpr(expr.source, subst),
        };
    }
  }

  function substStmt(stmt: Stmt, subst: Map<string, ValueType>): Stmt {
    switch (stmt.kind) {
      case "var":
        return {
          ...stmt,
          type: stmt.type ? substTideType(stmt.type, subst, stmt.span) : undefined,
          init: substExpr(stmt.init, subst),
        };
      case "assign":
        return {
          ...stmt,
          target: substLValue(stmt.target, subst),
          value: substExpr(stmt.value, subst),
        };
      case "if":
        return {
          ...stmt,
          cond: substExpr(stmt.cond, subst),
          thenBranch: stmt.thenBranch.map((s) => substStmt(s, subst)),
          elseBranch: stmt.elseBranch?.map((s) => substStmt(s, subst)),
        };
      case "while":
        return {
          ...stmt,
          cond: substExpr(stmt.cond, subst),
          body: stmt.body.map((s) => substStmt(s, subst)),
        };
      case "for":
        return {
          ...stmt,
          init: substStmt(stmt.init, subst) as Extract<Stmt, { kind: "var" }>,
          cond: substExpr(stmt.cond, subst),
          step: substStmt(stmt.step, subst) as Extract<Stmt, { kind: "assign" }>,
          body: stmt.body.map((s) => substStmt(s, subst)),
        };
      case "for_of":
        return {
          ...stmt,
          iterable: substExpr(stmt.iterable, subst),
          body: stmt.body.map((s) => substStmt(s, subst)),
        };
      case "parallel":
        return {
          ...stmt,
          tasks: stmt.tasks.map((t) => substExpr(t, subst) as Extract<Expr, { kind: "call" }>),
        };
      case "match":
        return {
          ...stmt,
          subject: substExpr(stmt.subject, subst),
          arms: stmt.arms.map((arm) => ({
            ...arm,
            body: arm.body.map((s) => substStmt(s, subst)),
          })),
        };
      case "arena":
        return { ...stmt, body: stmt.body.map((s) => substStmt(s, subst)) };
      case "defer":
        return { ...stmt, body: stmt.body.map((s) => substStmt(s, subst)) };
      case "break":
      case "continue":
        return stmt;
      case "return":
        return { ...stmt, value: stmt.value ? substExpr(stmt.value, subst) : undefined };
      case "expr":
        return { ...stmt, expr: substExpr(stmt.expr, subst) };
    }
  }

  // Rewrite all concrete declarations, triggering monomorphization on demand
  const outConsts = (prog.consts ?? []).map((c) => ({
    ...c,
    type: substTideType(c.type, emptySubst, c.span),
    value: substExpr(c.value, emptySubst),
  }));
  const outAliases = (prog.typeAliases ?? []).map((a) => ({
    ...a,
    target: substTideType(a.target, emptySubst, a.span),
  }));
  const outConcreteStructs = concreteStructs.map((s) => ({
    ...s,
    fields: s.fields.map((f) => ({ ...f, type: substTideType(f.type, emptySubst, f.span) })),
  }));
  const outConcreteUnions = concreteUnions.map((u) => ({
    ...u,
    variants: u.variants.map((v) => ({
      ...v,
      payload: v.payload ? substTideType(v.payload, emptySubst, v.span) : undefined,
    })),
  }));
  const outIsolates: IsolateDecl[] = (prog.isolates ?? []).map((iso) => ({
    ...iso,
    fields: iso.fields.map((f) => ({ ...f, type: substTideType(f.type, emptySubst, f.span) })),
    msgType: iso.msgType ? substValueType(iso.msgType, emptySubst, iso.span) : undefined,
    initBody: iso.initBody?.map((s) => substStmt(s, emptySubst)),
    onBody: iso.onBody?.map((s) => substStmt(s, emptySubst)),
    timerBody: iso.timerBody?.map((s) => substStmt(s, emptySubst)),
  }));
  const outConcreteFuncs = concreteFuncs.map((f) => ({
    ...f,
    params: f.params.map((p) => substParam(p, emptySubst)),
    returnType: substReturnType(f.returnType, emptySubst, f.span),
    body: f.body.map((s) => substStmt(s, emptySubst)),
  }));
  const outTests = (prog.tests ?? []).map((t) => ({
    ...t,
    body: t.body.map((s) => substStmt(s, emptySubst)),
  }));

  return {
    imports: prog.imports,
    consts: outConsts,
    typeAliases: outAliases,
    structs: [...outConcreteStructs, ...structOrder.map((n) => emittedStructs.get(n)!)],
    enums: prog.enums,
    unions: [...outConcreteUnions, ...unionOrder.map((n) => emittedUnions.get(n)!)],
    isolates: outIsolates,
    externs: prog.externs,
    functions: [...outConcreteFuncs, ...funcOrder.map((n) => emittedFuncs.get(n)!)],
    tests: outTests,
  };
}
