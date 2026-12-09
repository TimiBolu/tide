import {
  formatParamType,
  formatType,
  typesEqual,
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
  type TypeAliasDecl,
  type UnionDecl,
  type ValueType,
} from "./ast";
import { VerificationError } from "./verifier";

// ============================================================================
// Tide Generics — Compile-Time Monomorphization + Call-Site Type Inference
// Expands generic structs, unions, type aliases, and functions into concrete
// specializations before static safety verification (INV-1..INV-5), Odin
// emission, and interpretation.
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
  if (t.kind === "list") return `list_${mangleValueType(t.elem)}`;
  if (t.kind === "map") return `map_${mangleValueType(t.key)}_${mangleValueType(t.value)}`;
  if (t.kind === "arena") return "Arena";
  return mangleValueType(t);
}

function mangleInstance(base: string, args: ValueType[]): string {
  return `${base}__${args.map(mangleValueType).join("__")}`;
}

// Rewrite bare `Ok(v)` / `Err(e)` / `Some(v)` / `None()` calls inside functions
// returning a union type (e.g. `Result<T, E>` or `Option<T>`) into explicit constructors.
function desugarInferredConstructors(prog: Program): Program {
  const unionDecls = new Map<string, UnionDecl>();
  for (const u of prog.unions ?? []) {
    unionDecls.set(u.name, u);
  }

  function applySub(t: ValueType, sub: Map<string, ValueType>): ValueType {
    if (t.kind === "named") {
      if (sub.has(t.name) && (!t.typeArgs || t.typeArgs.length === 0)) return sub.get(t.name)!;
      if (t.typeArgs && t.typeArgs.length > 0) {
        return { ...t, typeArgs: t.typeArgs.map((a) => applySub(a, sub)) };
      }
    }
    return t;
  }

  function resolveVariantPayload(retType: Extract<ReturnType, { kind: "named" }>, variantName: string): ReturnType {
    const uDecl = unionDecls.get(retType.name);
    const vDecl = uDecl?.variants.find((v) => v.name === variantName);
    if (!uDecl || !vDecl?.payload) return retType;
    if (uDecl.typeParams && uDecl.typeParams.length > 0 && retType.typeArgs) {
      const sub = new Map<string, ValueType>();
      for (let i = 0; i < uDecl.typeParams.length; i++) {
        if (retType.typeArgs[i]) sub.set(uDecl.typeParams[i]!, retType.typeArgs[i]!);
      }
      return applySub(vDecl.payload as ValueType, sub);
    }
    return vDecl.payload;
  }

  function rewriteExpr(expr: Expr, retType: ReturnType): Expr {
    if (
      retType.kind === "named" &&
      unionDecls.has(retType.name) &&
      expr.kind === "call" &&
      (!expr.typeArgs || expr.typeArgs.length === 0) &&
      unionDecls.get(retType.name)!.variants.some((v) => v.name === expr.func)
    ) {
      const childRet = resolveVariantPayload(retType, expr.func);
      return {
        kind: "member_call",
        target: { kind: "var", name: retType.name, typeArgs: retType.typeArgs, span: expr.span },
        member: expr.func,
        args: expr.args.map((a) => rewriteExpr(a, childRet)),
        span: expr.span,
      };
    }
    switch (expr.kind) {
      case "interp": return { ...expr, parts: expr.parts.map((p) => (typeof p === "string" ? p : rewriteExpr(p, retType))) };
      case "tagged_template": return { ...expr, values: expr.values.map((v) => rewriteExpr(v, retType)) };
      case "match_expr": return { ...expr, subject: rewriteExpr(expr.subject, retType), arms: expr.arms.map((a) => ({ ...a, value: rewriteExpr(a.value, retType) })) };
      case "unary": return { ...expr, operand: rewriteExpr(expr.operand, retType) };
      case "binary": return { ...expr, left: rewriteExpr(expr.left, retType), right: rewriteExpr(expr.right, retType) };
      case "coalesce": return { ...expr, left: rewriteExpr(expr.left, retType), right: rewriteExpr(expr.right, retType) };
      case "try": return { ...expr, expr: rewriteExpr(expr.expr, retType) };
      case "cast": return { ...expr, expr: rewriteExpr(expr.expr, retType) };
      case "field": return { ...expr, target: rewriteExpr(expr.target, retType) };
      case "index": return { ...expr, target: rewriteExpr(expr.target, retType), index: rewriteExpr(expr.index, retType) };
      case "slice_view": return { ...expr, target: rewriteExpr(expr.target, retType), start: rewriteExpr(expr.start, retType), end: rewriteExpr(expr.end, retType) };
      case "call": return { ...expr, args: expr.args.map((a) => rewriteExpr(a, retType)) };
      case "member_call": return { ...expr, target: rewriteExpr(expr.target, retType), args: expr.args.map((a) => rewriteExpr(a, retType)) };
      case "array_lit": return { ...expr, elements: expr.elements.map((e) => rewriteExpr(e, retType)) };
      case "alloc": return { ...expr, count: rewriteExpr(expr.count, retType) };
      case "struct_init": return { ...expr, fields: expr.fields.map((f) => ({ name: f.name, value: rewriteExpr(f.value, retType) })) };
      case "json_obj": return { ...expr, fields: expr.fields.map((f) => ({ name: f.name, value: rewriteExpr(f.value, retType) })) };
      case "json_encode": return { ...expr, value: rewriteExpr(expr.value, retType) };
      case "json_parse": return { ...expr, source: rewriteExpr(expr.source, retType) };
      default: return expr;
    }
  }

  function rewriteStmt(stmt: Stmt, retType: ReturnType): Stmt {
    switch (stmt.kind) {
      case "var": return { ...stmt, init: rewriteExpr(stmt.init, retType) };
      case "assign": return { ...stmt, value: rewriteExpr(stmt.value, retType) };
      case "if": return { ...stmt, cond: rewriteExpr(stmt.cond, retType), thenBranch: stmt.thenBranch.map((s) => rewriteStmt(s, retType)), elseBranch: stmt.elseBranch?.map((s) => rewriteStmt(s, retType)) };
      case "while": return { ...stmt, cond: rewriteExpr(stmt.cond, retType), body: stmt.body.map((s) => rewriteStmt(s, retType)) };
      case "for": return { ...stmt, init: rewriteStmt(stmt.init, retType) as Extract<Stmt, { kind: "var" }>, cond: rewriteExpr(stmt.cond, retType), step: rewriteStmt(stmt.step, retType) as Extract<Stmt, { kind: "assign" }>, body: stmt.body.map((s) => rewriteStmt(s, retType)) };
      case "for_of": return { ...stmt, iterable: rewriteExpr(stmt.iterable, retType), body: stmt.body.map((s) => rewriteStmt(s, retType)) };
      case "match": return { ...stmt, subject: rewriteExpr(stmt.subject, retType), arms: stmt.arms.map((a) => ({ ...a, body: a.body.map((s) => rewriteStmt(s, retType)) })) };
      case "arena": return { ...stmt, body: stmt.body.map((s) => rewriteStmt(s, retType)) };
      case "defer": return { ...stmt, body: stmt.body.map((s) => rewriteStmt(s, retType)) };
      case "return": return { ...stmt, value: stmt.value ? rewriteExpr(stmt.value, retType) : undefined };
      case "discard": return { ...stmt, expr: rewriteExpr(stmt.expr, retType) };
      case "expr": return { ...stmt, expr: rewriteExpr(stmt.expr, retType) };
      default: return stmt;
    }
  }

  return {
    ...prog,
    functions: prog.functions.map((f) => ({
      ...f,
      body: f.body.map((s) => rewriteStmt(s, f.returnType)),
    })),
  };
}

export function monomorphizeProgram(rawProg: Program): Program {
  const prog = desugarInferredConstructors(rawProg);
  const genericAliases = new Map<string, TypeAliasDecl>();
  const genericStructs = new Map<string, StructDecl>();
  const genericUnions = new Map<string, UnionDecl>();
  const genericFuncs = new Map<string, FuncDecl>();

  const concreteAliases: TypeAliasDecl[] = [];
  const concreteStructs: StructDecl[] = [];
  const concreteUnions: UnionDecl[] = [];
  const concreteFuncs: FuncDecl[] = [];

  for (const a of prog.typeAliases ?? []) {
    if (a.typeParams && a.typeParams.length > 0) genericAliases.set(a.name, a);
    else concreteAliases.push(a);
  }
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

  // Validate traits and `impl Trait for Type` declarations
  const traitMap = new Map<string, (NonNullable<Program["traits"]>)[number]>();
  for (const tr of prog.traits ?? []) {
    if (traitMap.has(tr.name)) {
      throw new VerificationError("TYPE", `Duplicate trait '${tr.name}'`, tr.span);
    }
    traitMap.set(tr.name, tr);
  }
  const fnByName = new Map(prog.functions.map((f) => [f.name, f]));
  const traitImplSet = new Set<string>();

  // `Self` in a trait's signature stands for the type the impl is for.
  function replaceSelf<T extends TideType | ReturnType>(t: T, self: ValueType): T {
    switch (t.kind) {
      case "named":
        if (t.name === "Self" && (!t.typeArgs || t.typeArgs.length === 0)) return self as T;
        return (t.typeArgs ? { ...t, typeArgs: t.typeArgs.map((a) => replaceSelf(a, self)) } : t) as T;
      case "array":
      case "slice":
      case "list":
        return { ...t, elem: replaceSelf(t.elem, self) } as T;
      case "map":
        return { ...t, key: replaceSelf(t.key, self), value: replaceSelf(t.value, self) } as T;
      case "fn":
        return {
          ...t,
          params: t.params.map((p) => replaceSelf(p, self)),
          returnType: replaceSelf(t.returnType, self),
        } as T;
      default:
        return t;
    }
  }

  function receiverLabel(p: ParamDecl | undefined): string {
    if (!p || p.name !== "self") return "no receiver";
    if (p.type.kind === "value") return "'self'";
    return p.type.mut ? "'&mut self'" : "'&self'";
  }

  for (const ti of prog.traitImpls ?? []) {
    const tr = traitMap.get(ti.traitName);
    if (!tr) {
      throw new VerificationError("TYPE", `Unknown trait '${ti.traitName}' in impl for '${ti.targetType}'`, ti.span);
    }
    for (const req of tr.methods) {
      const mangled = `${ti.targetType}__${req.name}`;
      const impl = fnByName.get(mangled);
      if (!impl) {
        throw new VerificationError(
          "TYPE",
          `Type '${ti.targetType}' is missing required method '${req.name}' for trait '${ti.traitName}'`,
          ti.span
        );
      }
      // The method must have the signature the trait declares: the same
      // receiver, the same parameter types in order, the same return type.
      const self: ValueType = {
        kind: "named",
        name: ti.targetType,
        ...(ti.targetTypeArgs && ti.targetTypeArgs.length > 0
          ? { typeArgs: ti.targetTypeArgs.map((n): ValueType => ({ kind: "named", name: n })) }
          : {}),
      };
      const where = `Method '${req.name}' of '${ti.targetType}'`;
      const span = impl.span ?? ti.span;
      const wantRecv = receiverLabel(req.params[0]);
      const gotRecv = receiverLabel(impl.params[0]);
      if (wantRecv !== gotRecv) {
        throw new VerificationError(
          "TYPE",
          `${where} has ${gotRecv}, but trait '${ti.traitName}' declares ${wantRecv}`,
          span
        );
      }
      if (impl.params.length !== req.params.length) {
        const own = (ps: ParamDecl[]) => ps.filter((q) => q.name !== "self").length;
        throw new VerificationError(
          "TYPE",
          `${where} takes ${own(impl.params)} parameter(s), but trait '${ti.traitName}' declares ${own(req.params)}`,
          span
        );
      }
      for (let i = 0; i < req.params.length; i++) {
        const want = req.params[i]!;
        const got = impl.params[i]!;
        if (want.name === "self") continue; // the receiver was compared above
        const wantType = replaceSelf(want.type.type, self);
        const same =
          want.type.kind === got.type.kind &&
          (want.type.kind !== "ref" || got.type.kind !== "ref" || want.type.mut === got.type.mut) &&
          typesEqual(wantType, got.type.type);
        if (!same) {
          const wantText = formatParamType({ ...want.type, type: wantType });
          throw new VerificationError(
            "TYPE",
            `${where}: parameter '${got.name}' has type '${formatParamType(got.type)}', but trait '${ti.traitName}' declares '${wantText}'`,
            got.span ?? span
          );
        }
      }
      const wantRet = replaceSelf(req.returnType, self);
      if (!typesEqual(wantRet, impl.returnType)) {
        throw new VerificationError(
          "TYPE",
          `${where} returns '${formatType(impl.returnType)}', but trait '${ti.traitName}' declares '${formatType(wantRet)}'`,
          span
        );
      }
    }
    traitImplSet.add(`${ti.traitName}::${ti.targetType}`);
  }

  // Fast path: no generic declarations in this program
  if (
    genericAliases.size === 0 &&
    genericStructs.size === 0 &&
    genericUnions.size === 0 &&
    genericFuncs.size === 0
  ) {
    return prog;
  }

  const emittedStructs = new Map<string, StructDecl>();
  const emittedUnions = new Map<string, UnionDecl>();
  const emittedFuncs = new Map<string, FuncDecl>();
  const funcOrder: string[] = [];
  const structOrder: string[] = [];
  const unionOrder: string[] = [];

  // Tracks `MangledName -> { base, args }` for call-site type inference
  const mangledOrigins = new Map<string, { base: string; args: ValueType[] }>();

  const enumNames = new Set((prog.enums ?? []).map((e) => e.name));
  const constTypes = new Map<string, TideType>();
  const funcReturnTypes = new Map<string, ReturnType>();
  for (const ex of prog.externs ?? []) funcReturnTypes.set(ex.name, ex.returnType);

  const emptySubst = new Map<string, ValueType>();

  function buildSubst(
    kind: string,
    name: string,
    params: string[],
    args: ValueType[],
    span?: Span,
    bounds?: Record<string, string[]>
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
      const tp = params[i]!;
      const arg = args[i]!;
      if (bounds && bounds[tp]) {
        const typeLabel = formatType(arg);
        const targetBase =
          arg.kind === "named"
            ? mangledOrigins.get(arg.name)?.base ?? arg.name
            : typeLabel;
        for (const reqTrait of bounds[tp]!) {
          if (!traitMap.has(reqTrait)) {
            throw new VerificationError("TYPE", `Unknown trait bound '${reqTrait}' on '${name}'`, span);
          }
          if (!traitImplSet.has(`${reqTrait}::${targetBase}`)) {
            throw new VerificationError(
              "TYPE",
              `Type '${typeLabel}' does not implement trait '${reqTrait}' required by ${kind} '${name}'`,
              span
            );
          }
        }
      }
      m.set(tp, arg);
    }
    return m;
  }

  function expandGenericAlias(name: string, args: ValueType[], span?: Span): ValueType {
    const decl = genericAliases.get(name)!;
    const subst = buildSubst("type alias", name, decl.typeParams!, args, span);
    const expanded = substTideType(decl.target, subst, span);
    if (expanded.kind === "slice" || expanded.kind === "arena") {
      throw new VerificationError(
        "INV-1",
        `Generic type alias '${name}' cannot expand to '${formatType(expanded)}'`,
        span
      );
    }
    return expanded;
  }

  function instantiateStruct(name: string, args: ValueType[], span?: Span): string {
    const decl = genericStructs.get(name);
    if (!decl) {
      throw new VerificationError("TYPE", `'${name}' is not a generic struct`, span);
    }
    const subst = buildSubst("struct", name, decl.typeParams!, args, span, decl.typeBounds);
    const mangled = mangleInstance(name, args);
    if (!emittedStructs.has(mangled)) {
      mangledOrigins.set(mangled, { base: name, args });
      const stub: StructDecl = {
        name: mangled,
        fields: [],
        exported: decl.exported,
        span: decl.span,
      };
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
    const subst = buildSubst("union", name, decl.typeParams!, args, span, decl.typeBounds);
    const mangled = mangleInstance(name, args);
    if (!emittedUnions.has(mangled)) {
      mangledOrigins.set(mangled, { base: name, args });
      const stub: UnionDecl = {
        name: mangled,
        variants: [],
        exported: decl.exported,
        span: decl.span,
      };
      emittedUnions.set(mangled, stub);
      unionOrder.push(mangled);
      stub.variants = decl.variants.map((v) => ({
        ...v,
        payload: v.payload ? substTideType(v.payload, subst, v.span) : undefined,
      }));
    }
    return mangled;
  }

  function instantiateFunc(name: string, args: ValueType[], span?: Span, mangledOverride?: string): string {
    const decl = genericFuncs.get(name);
    if (!decl) {
      throw new VerificationError("TYPE", `'${name}' is not a generic function`, span);
    }
    const subst = buildSubst("function", name, decl.typeParams!, args, span, decl.typeBounds);
    const mangled = mangledOverride ?? mangleInstance(name, args);
    if (!emittedFuncs.has(mangled)) {
      const concreteParams = decl.params.map((p) => substParam(p, subst));
      const concreteRet = substReturnType(decl.returnType, subst, decl.span);
      funcReturnTypes.set(mangled, concreteRet);

      const stub: FuncDecl = {
        name: mangled,
        params: concreteParams,
        returnType: concreteRet,
        body: [],
        exported: decl.exported,
        span: decl.span,
      };
      emittedFuncs.set(mangled, stub);
      funcOrder.push(mangled);

      const fnVars = new Map<string, TideType>();
      for (const p of concreteParams) fnVars.set(p.name, p.type.type);
      stub.body = decl.body.map((s) => substStmt(s, subst, fnVars));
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
          if (genericAliases.has(t.name)) {
            return expandGenericAlias(t.name, resolvedArgs, span);
          }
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
    if (t.kind === "list") {
      return { kind: "list", elem: substValueType(t.elem, subst, span) };
    }
    if (t.kind === "map") {
      return {
        kind: "map",
        key: substValueType(t.key, subst, span),
        value: substValueType(t.value, subst, span),
      };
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

  // ==========================================================================
  // Lightweight Type Inference & Unification for Call-Site Type Argument Inference
  // ==========================================================================

  function lookupStruct(name: string): StructDecl | undefined {
    return emittedStructs.get(name) ?? concreteStructs.find((s) => s.name === name);
  }

  function lookupUnion(name: string): UnionDecl | undefined {
    return emittedUnions.get(name) ?? concreteUnions.find((u) => u.name === name);
  }

  function inferLValueType(lv: LValue, varTypes: Map<string, TideType>): TideType | undefined {
    switch (lv.kind) {
      case "var":
        return varTypes.get(lv.name) ?? constTypes.get(lv.name);
      case "field": {
        const base = inferLValueType(lv.target, varTypes);
        if (base?.kind === "named") {
          return lookupStruct(base.name)?.fields.find((f) => f.name === lv.field)?.type;
        }
        return undefined;
      }
      case "index": {
        const base = inferLValueType(lv.target, varTypes);
        if (base?.kind === "prim" && base.name === "string") return { kind: "prim", name: "u8" };
        if (base?.kind === "slice" || base?.kind === "array" || base?.kind === "list") return base.elem;
        return undefined;
      }
    }
  }

  function inferConcreteType(expr: Expr, varTypes: Map<string, TideType>): TideType | undefined {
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
        return varTypes.get(expr.name) ?? constTypes.get(expr.name);
      case "borrow":
        return inferLValueType(expr.target, varTypes);
      case "unary":
        return expr.op === "!" ? { kind: "prim", name: "bool" } : inferConcreteType(expr.operand, varTypes);
      case "binary":
        if (["==", "!=", "<", "<=", ">", ">=", "&&", "||"].includes(expr.op)) {
          return { kind: "prim", name: "bool" };
        }
        return inferConcreteType(expr.left, varTypes);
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
      case "try": {
        const inner = inferConcreteType(expr.expr, varTypes);
        if (inner?.kind === "named") {
          const u = lookupUnion(inner.name);
          const okV = u?.variants.find((v) => v.name === "Ok" || v.name === "Some");
          if (okV?.payload) return okV.payload;
        }
        return undefined;
      }
      case "coalesce":
        return inferConcreteType(expr.right, varTypes);
      case "embed":
        return { kind: "prim", name: "string" };
      case "tagged_template": {
        const fnDecl = prog.functions.find((f) => f.name === expr.tag);
        if (fnDecl && fnDecl.returnType.kind !== "void") return fnDecl.returnType;
        return undefined;
      }
      case "array_zero":
        return { kind: "array", size: expr.size, elem: expr.elemType };
      case "match_expr":
        return expr.arms.length > 0 ? inferConcreteType(expr.arms[0]!.value, varTypes) : undefined;
      case "array_lit": {
        const first = expr.elements[0] ? inferConcreteType(expr.elements[0], varTypes) : undefined;
        if (first && first.kind !== "slice" && first.kind !== "list" && first.kind !== "map" && first.kind !== "arena") {
          return { kind: "array", size: expr.elements.length, elem: first };
        }
        return undefined;
      }
      case "call": {
        if (expr.func === "spawn" && expr.args[0]?.kind === "var") {
          return { kind: "handle", isolate: expr.args[0].name };
        }
        const rt = funcReturnTypes.get(expr.func);
        return rt && rt.kind !== "void" ? rt : undefined;
      }
      case "field": {
        if (expr.field === "len") return { kind: "prim", name: "i32" };
        if (expr.target.kind === "var") {
          if (enumNames.has(expr.target.name) || lookupUnion(expr.target.name)) {
            return { kind: "named", name: expr.target.name };
          }
        }
        const base = inferConcreteType(expr.target, varTypes);
        if (base?.kind === "named") {
          return lookupStruct(base.name)?.fields.find((f) => f.name === expr.field)?.type;
        }
        return undefined;
      }
      case "member_call": {
        if (expr.target.kind === "var" && lookupUnion(expr.target.name)) {
          return { kind: "named", name: expr.target.name };
        }
        return undefined;
      }
      case "index": {
        const base = inferConcreteType(expr.target, varTypes);
        if (base?.kind === "prim" && base.name === "string") return { kind: "prim", name: "u8" };
        if (base?.kind === "slice" || base?.kind === "array" || base?.kind === "list") return base.elem;
        return undefined;
      }
      case "slice_view": {
        const base = inferConcreteType(expr.target, varTypes);
        if (base?.kind === "prim" && base.name === "string") return base;
        if (base?.kind === "slice" || base?.kind === "array" || base?.kind === "list") {
          return { kind: "slice", elem: base.elem };
        }
        return undefined;
      }
    }
  }

  function unifyPattern(
    pattern: TideType,
    actual: TideType,
    typeParamSet: Set<string>,
    inferred: Map<string, ValueType>
  ): void {
    if (pattern.kind === "named" && (!pattern.typeArgs || pattern.typeArgs.length === 0)) {
      if (typeParamSet.has(pattern.name)) {
        if (!inferred.has(pattern.name) && actual.kind !== "slice" && actual.kind !== "list" && actual.kind !== "map" && actual.kind !== "arena") {
          inferred.set(pattern.name, actual);
        }
        return;
      }
    }
    if (pattern.kind === "slice" && actual.kind === "slice") {
      unifyPattern(pattern.elem, actual.elem, typeParamSet, inferred);
      return;
    }
    if (pattern.kind === "list" && actual.kind === "list") {
      unifyPattern(pattern.elem, actual.elem, typeParamSet, inferred);
      return;
    }
    if (pattern.kind === "map" && actual.kind === "map") {
      unifyPattern(pattern.key, actual.key, typeParamSet, inferred);
      unifyPattern(pattern.value, actual.value, typeParamSet, inferred);
      return;
    }
    if (pattern.kind === "array" && actual.kind === "array") {
      unifyPattern(pattern.elem, actual.elem, typeParamSet, inferred);
      return;
    }
    if (pattern.kind === "named" && pattern.typeArgs && pattern.typeArgs.length > 0 && actual.kind === "named") {
      const origin = mangledOrigins.get(actual.name);
      if (origin && origin.base === pattern.name && origin.args.length === pattern.typeArgs.length) {
        for (let i = 0; i < pattern.typeArgs.length; i++) {
          unifyPattern(pattern.typeArgs[i]!, origin.args[i]!, typeParamSet, inferred);
        }
      }
    }
  }

  function inferCallTypeArgs(
    decl: FuncDecl,
    concreteArgs: Expr[],
    varTypes: Map<string, TideType>,
    span?: Span
  ): ValueType[] {
    const typeParams = decl.typeParams!;
    const typeParamSet = new Set(typeParams);
    const inferred = new Map<string, ValueType>();

    const count = Math.min(decl.params.length, concreteArgs.length);
    for (let i = 0; i < count; i++) {
      const actualType = inferConcreteType(concreteArgs[i]!, varTypes);
      if (actualType) {
        unifyPattern(decl.params[i]!.type.type, actualType, typeParamSet, inferred);
      }
    }

    const result: ValueType[] = [];
    for (const tp of typeParams) {
      const bound = inferred.get(tp);
      if (!bound) {
        throw new VerificationError(
          "TYPE",
          `Cannot infer type argument '${tp}' for call to '${decl.name}'; specify it explicitly as ${decl.name}<...>(...)`,
          span
        );
      }
      result.push(bound);
    }
    return result;
  }

  // ==========================================================================
  // Expression & Statement Substitution
  // ==========================================================================

  function substLValue(lv: LValue, subst: Map<string, ValueType>, varTypes: Map<string, TideType>): LValue {
    switch (lv.kind) {
      case "var":
        return lv;
      case "field":
        return { ...lv, target: substLValue(lv.target, subst, varTypes) };
      case "index":
        return {
          ...lv,
          target: substLValue(lv.target, subst, varTypes),
          index: substExpr(lv.index, subst, varTypes),
        };
    }
  }

  function substExpr(expr: Expr, subst: Map<string, ValueType>, varTypes: Map<string, TideType>): Expr {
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
          parts: expr.parts.map((p) => (typeof p === "string" ? p : substExpr(p, subst, varTypes))),
        };
      case "var": {
        if (expr.typeArgs && expr.typeArgs.length > 0) {
          const resolvedArgs = expr.typeArgs.map((a) => substValueType(a, subst, expr.span));
          if (genericAliases.has(expr.name)) {
            const expanded = expandGenericAlias(expr.name, resolvedArgs, expr.span);
            if (expanded.kind === "named") {
              return { kind: "var", name: expanded.name, span: expr.span };
            }
          }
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
        return { ...expr, target: substLValue(expr.target, subst, varTypes) };
      case "unary":
        return { ...expr, operand: substExpr(expr.operand, subst, varTypes) };
      case "binary":
        return {
          ...expr,
          left: substExpr(expr.left, subst, varTypes),
          right: substExpr(expr.right, subst, varTypes),
        };
      case "cast":
        return {
          ...expr,
          expr: substExpr(expr.expr, subst, varTypes),
          targetType: substValueType(expr.targetType, subst, expr.span),
        };
      case "field":
        return { ...expr, target: substExpr(expr.target, subst, varTypes) };
      case "index":
        return {
          ...expr,
          target: substExpr(expr.target, subst, varTypes),
          index: substExpr(expr.index, subst, varTypes),
        };
      case "slice_view":
        return {
          ...expr,
          target: substExpr(expr.target, subst, varTypes),
          start: substExpr(expr.start, subst, varTypes),
          end: substExpr(expr.end, subst, varTypes),
        };
      case "call": {
        const args = expr.args.map((a) => substExpr(a, subst, varTypes));
        if (expr.typeArgs && expr.typeArgs.length > 0) {
          const resolvedArgs = expr.typeArgs.map((a) => substValueType(a, subst, expr.span));
          const mangled = instantiateFunc(expr.func, resolvedArgs, expr.span);
          return { kind: "call", func: mangled, args, span: expr.span };
        }
        // Call-site type inference when calling a generic function without `<...>`
        const genDecl = genericFuncs.get(expr.func);
        if (genDecl) {
          const inferredArgs = inferCallTypeArgs(genDecl, args, varTypes, expr.span);
          const mangled = instantiateFunc(expr.func, inferredArgs, expr.span);
          return { kind: "call", func: mangled, args, span: expr.span };
        }
        return { ...expr, args };
      }
      case "member_call": {
        const target = substExpr(expr.target, subst, varTypes);
        const args = expr.args.map((a) => substExpr(a, subst, varTypes));
        const targetType = inferConcreteType(target, varTypes);
        if (targetType?.kind === "named" && mangledOrigins.has(targetType.name)) {
          const origin = mangledOrigins.get(targetType.name)!;
          const genMethodName = `${origin.base}__${expr.member}`;
          if (genericFuncs.has(genMethodName)) {
            instantiateFunc(genMethodName, origin.args, expr.span, `${targetType.name}__${expr.member}`);
          }
        }
        return {
          ...expr,
          target,
          args,
        };
      }
      case "array_lit":
        return { ...expr, elements: expr.elements.map((e) => substExpr(e, subst, varTypes)) };
      case "alloc":
        return {
          ...expr,
          elemType: substValueType(expr.elemType, subst, expr.span),
          count: substExpr(expr.count, subst, varTypes),
        };
      case "list_new":
        return {
          ...expr,
          elemType: substValueType(expr.elemType, subst, expr.span),
          cap: expr.cap ? substExpr(expr.cap, subst, varTypes) : undefined,
        };
      case "map_new":
        return {
          ...expr,
          keyType: substValueType(expr.keyType, subst, expr.span),
          valType: substValueType(expr.valType, subst, expr.span),
          cap: expr.cap ? substExpr(expr.cap, subst, varTypes) : undefined,
        };
      case "struct_init": {
        const fields = expr.fields.map((f) => ({
          name: f.name,
          value: substExpr(f.value, subst, varTypes),
        }));
        if (expr.typeArgs && expr.typeArgs.length > 0) {
          const resolvedArgs = expr.typeArgs.map((a) => substValueType(a, subst, expr.span));
          if (genericAliases.has(expr.name)) {
            const expanded = expandGenericAlias(expr.name, resolvedArgs, expr.span);
            if (expanded.kind === "named") {
              return { kind: "struct_init", name: expanded.name, fields, span: expr.span };
            }
          }
          const mangled = instantiateStruct(expr.name, resolvedArgs, expr.span);
          return { kind: "struct_init", name: mangled, fields, span: expr.span };
        }
        return { ...expr, fields };
      }
      case "json_obj":
        return {
          ...expr,
          fields: expr.fields.map((f) => ({
            name: f.name,
            value: substExpr(f.value, subst, varTypes),
          })),
        };
      case "json_encode":
        return { ...expr, value: substExpr(expr.value, subst, varTypes) };
      case "json_parse":
        return {
          ...expr,
          targetType: substValueType(expr.targetType, subst, expr.span),
          ...(expr.resultType
            ? { resultType: substValueType(expr.resultType, subst, expr.span) }
            : {}),
          source: substExpr(expr.source, subst, varTypes),
        };
      case "try":
        return { ...expr, expr: substExpr(expr.expr, subst, varTypes) };
      case "coalesce":
        return {
          ...expr,
          left: substExpr(expr.left, subst, varTypes),
          right: substExpr(expr.right, subst, varTypes),
        };
      case "embed":
        return expr;
      case "tagged_template":
        return {
          ...expr,
          values: expr.values.map((v) => substExpr(v, subst, varTypes)),
        };
      case "array_zero":
        return {
          ...expr,
          elemType: substValueType(expr.elemType, subst, expr.span),
        };
      case "match_expr":
        return {
          ...expr,
          subject: substExpr(expr.subject, subst, varTypes),
          arms: expr.arms.map((a) => ({
            ...a,
            guard: a.guard ? substExpr(a.guard, subst, varTypes) : undefined,
            value: substExpr(a.value, subst, varTypes),
          })),
        };
    }
  }

  function substStmt(stmt: Stmt, subst: Map<string, ValueType>, varTypes: Map<string, TideType>): Stmt {
    switch (stmt.kind) {
      case "var": {
        const resolvedType = stmt.type ? substTideType(stmt.type, subst, stmt.span) : undefined;
        const resolvedInit = substExpr(stmt.init, subst, varTypes);
        const inferred = resolvedType ?? inferConcreteType(resolvedInit, varTypes);
        if (inferred) varTypes.set(stmt.name, inferred);
        return { ...stmt, type: resolvedType, init: resolvedInit };
      }
      case "assign":
        return {
          ...stmt,
          target: substLValue(stmt.target, subst, varTypes),
          value: substExpr(stmt.value, subst, varTypes),
        };
      case "if":
        return {
          ...stmt,
          cond: substExpr(stmt.cond, subst, varTypes),
          thenBranch: stmt.thenBranch.map((s) => substStmt(s, subst, new Map(varTypes))),
          elseBranch: stmt.elseBranch?.map((s) => substStmt(s, subst, new Map(varTypes))),
        };
      case "while":
        return {
          ...stmt,
          cond: substExpr(stmt.cond, subst, varTypes),
          body: stmt.body.map((s) => substStmt(s, subst, new Map(varTypes))),
        };
      case "for": {
        const inner = new Map(varTypes);
        const init = substStmt(stmt.init, subst, inner) as Extract<Stmt, { kind: "var" }>;
        return {
          ...stmt,
          init,
          cond: substExpr(stmt.cond, subst, inner),
          step: substStmt(stmt.step, subst, inner) as Extract<Stmt, { kind: "assign" }>,
          body: stmt.body.map((s) => substStmt(s, subst, inner)),
        };
      }
      case "for_of": {
        const iterable = substExpr(stmt.iterable, subst, varTypes);
        const inner = new Map(varTypes);
        if (stmt.indexVar) inner.set(stmt.indexVar, { kind: "prim", name: "i32" });
        const itT = inferConcreteType(iterable, varTypes);
        if (itT?.kind === "slice" || itT?.kind === "array") inner.set(stmt.itemVar, itT.elem);
        else if (itT?.kind === "prim" && itT.name === "string") inner.set(stmt.itemVar, { kind: "prim", name: "u8" });
        return {
          ...stmt,
          iterable,
          body: stmt.body.map((s) => substStmt(s, subst, inner)),
        };
      }
      case "parallel":
        return {
          ...stmt,
          tasks: stmt.tasks.map((t) => substExpr(t, subst, varTypes) as Extract<Expr, { kind: "call" }>),
        };
      case "match": {
        const subject = substExpr(stmt.subject, subst, varTypes);
        const subjT = inferConcreteType(subject, varTypes);
        const unionDecl = subjT?.kind === "named" ? lookupUnion(subjT.name) : undefined;
        return {
          ...stmt,
          subject,
          arms: stmt.arms.map((arm) => {
            const inner = new Map(varTypes);
            if (arm.binding && arm.variant && unionDecl) {
              const v = unionDecl.variants.find((vd) => vd.name === arm.variant);
              if (v?.payload) inner.set(arm.binding, v.payload);
            }
            return {
              ...arm,
              // The guard sees the arm's binding, like the body.
              guard: arm.guard ? substExpr(arm.guard, subst, inner) : undefined,
              body: arm.body.map((s) => substStmt(s, subst, inner)),
            };
          }),
        };
      }
      case "arena":
        return { ...stmt, body: stmt.body.map((s) => substStmt(s, subst, new Map(varTypes))) };
      case "defer":
        return { ...stmt, body: stmt.body.map((s) => substStmt(s, subst, new Map(varTypes))) };
      case "break":
      case "continue":
        return stmt;
      case "return":
        return { ...stmt, value: stmt.value ? substExpr(stmt.value, subst, varTypes) : undefined };
      case "discard":
        return { ...stmt, expr: substExpr(stmt.expr, subst, varTypes) };
      case "expr":
        return { ...stmt, expr: substExpr(stmt.expr, subst, varTypes) };
    }
  }

  // Rewrite all concrete declarations, registering return/const types first for inference
  const outConsts = (prog.consts ?? []).map((c) => {
    const t = substTideType(c.type, emptySubst, c.span);
    constTypes.set(c.name, t);
    return { ...c, type: t, value: substExpr(c.value, emptySubst, new Map()) };
  });
  const outAliases = concreteAliases.map((a) => ({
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

  // Pre-populate concrete function signatures before walking bodies so call-site inference knows return types
  const preparedFuncs = concreteFuncs.map((f) => {
    const params = f.params.map((p) => substParam(p, emptySubst));
    const returnType = substReturnType(f.returnType, emptySubst, f.span);
    funcReturnTypes.set(f.name, returnType);
    return { f, params, returnType };
  });

  const outConcreteFuncs = preparedFuncs.map(({ f, params, returnType }) => {
    const fnVars = new Map<string, TideType>();
    for (const p of params) fnVars.set(p.name, p.type.type);
    return {
      ...f,
      params,
      returnType,
      body: f.body.map((s) => substStmt(s, emptySubst, fnVars)),
    };
  });

  const outIsolates: IsolateDecl[] = (prog.isolates ?? []).map((iso) => {
    const fields = iso.fields.map((f) => ({ ...f, type: substTideType(f.type, emptySubst, f.span) }));
    const msgType = iso.msgType ? substValueType(iso.msgType, emptySubst, iso.span) : undefined;
    const baseVars = new Map<string, TideType>([["self", { kind: "named", name: iso.name }]]);
    const onVars = new Map(baseVars);
    onVars.set("sender", { kind: "prim", name: "i64" });
    if (iso.msgParam && msgType) onVars.set(iso.msgParam, msgType);
    const timerVars = new Map(baseVars);
    if (iso.timerParam) timerVars.set(iso.timerParam, { kind: "prim", name: "i32" });
    return {
      ...iso,
      fields,
      msgType,
      initBody: iso.initBody?.map((s) => substStmt(s, emptySubst, new Map(baseVars))),
      onBody: iso.onBody?.map((s) => substStmt(s, emptySubst, onVars)),
      timerBody: iso.timerBody?.map((s) => substStmt(s, emptySubst, timerVars)),
    };
  });

  const outTests = (prog.tests ?? []).map((t) => {
    const testVars = new Map<string, TideType>();
    return {
      ...t,
      body: t.body.map((s) => substStmt(s, emptySubst, testVars)),
    };
  });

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
