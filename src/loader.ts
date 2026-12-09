import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Expr, ExternFuncDecl, LValue, ParamDecl, Program, ReturnType, Stmt, TideType } from "./ast";
import { parseSource } from "./parser";
import {
  CapabilityError,
  detectProgramCapabilities,
  getPackageContextForFile,
  resolvePackageImport,
} from "./pkg";

export class LoadError extends Error {
  constructor(message: string) {
    super(`[LOAD] ${message}`);
  }
}

const STD_DIR = path.resolve(import.meta.dir, "../std");

// Content-addressed parsed AST cache (skips re-lexing & re-parsing unchanged files)
const PARSED_AST_CACHE = new Map<string, Program>();

function resolveEmbedsExpr(expr: Expr, baseDir: string): Expr {
  switch (expr.kind) {
    case "embed": {
      const target = path.resolve(baseDir, expr.path);
      if (!fs.existsSync(target)) {
        throw new LoadError(`@embed file not found: '${expr.path}' (resolved: '${target}')`);
      }
      return { kind: "string", value: fs.readFileSync(target, "utf8"), span: expr.span };
    }
    case "interp":
      return { ...expr, parts: expr.parts.map((p) => (typeof p === "string" ? p : resolveEmbedsExpr(p, baseDir))) };
    case "tagged_template":
      return { ...expr, values: expr.values.map((v) => resolveEmbedsExpr(v, baseDir)) };
    case "match_expr":
      return {
        ...expr,
        subject: resolveEmbedsExpr(expr.subject, baseDir),
        arms: expr.arms.map((a) => ({ ...a, value: resolveEmbedsExpr(a.value, baseDir) })),
      };
    case "unary":
      return { ...expr, operand: resolveEmbedsExpr(expr.operand, baseDir) };
    case "binary":
      return { ...expr, left: resolveEmbedsExpr(expr.left, baseDir), right: resolveEmbedsExpr(expr.right, baseDir) };
    case "coalesce":
      return { ...expr, left: resolveEmbedsExpr(expr.left, baseDir), right: resolveEmbedsExpr(expr.right, baseDir) };
    case "try":
      return { ...expr, expr: resolveEmbedsExpr(expr.expr, baseDir) };
    case "cast":
      return { ...expr, expr: resolveEmbedsExpr(expr.expr, baseDir) };
    case "field":
      return { ...expr, target: resolveEmbedsExpr(expr.target, baseDir) };
    case "index":
      return { ...expr, target: resolveEmbedsExpr(expr.target, baseDir), index: resolveEmbedsExpr(expr.index, baseDir) };
    case "slice_view":
      return { ...expr, target: resolveEmbedsExpr(expr.target, baseDir), start: resolveEmbedsExpr(expr.start, baseDir), end: resolveEmbedsExpr(expr.end, baseDir) };
    case "call":
      return { ...expr, args: expr.args.map((a) => resolveEmbedsExpr(a, baseDir)) };
    case "member_call":
      return { ...expr, target: resolveEmbedsExpr(expr.target, baseDir), args: expr.args.map((a) => resolveEmbedsExpr(a, baseDir)) };
    case "array_lit":
      return { ...expr, elements: expr.elements.map((e) => resolveEmbedsExpr(e, baseDir)) };
    case "alloc":
      return { ...expr, count: resolveEmbedsExpr(expr.count, baseDir) };
    case "struct_init":
      return { ...expr, fields: expr.fields.map((f) => ({ name: f.name, value: resolveEmbedsExpr(f.value, baseDir) })) };
    case "json_obj":
      return { ...expr, fields: expr.fields.map((f) => ({ name: f.name, value: resolveEmbedsExpr(f.value, baseDir) })) };
    case "json_encode":
      return { ...expr, value: resolveEmbedsExpr(expr.value, baseDir) };
    case "json_parse":
      return { ...expr, source: resolveEmbedsExpr(expr.source, baseDir) };
    default:
      return expr;
  }
}

function resolveEmbedsStmt(stmt: Stmt, baseDir: string): Stmt {
  switch (stmt.kind) {
    case "var": return { ...stmt, init: resolveEmbedsExpr(stmt.init, baseDir) };
    case "assign": return { ...stmt, value: resolveEmbedsExpr(stmt.value, baseDir) };
    case "if": return { ...stmt, cond: resolveEmbedsExpr(stmt.cond, baseDir), thenBranch: stmt.thenBranch.map((s) => resolveEmbedsStmt(s, baseDir)), elseBranch: stmt.elseBranch?.map((s) => resolveEmbedsStmt(s, baseDir)) };
    case "while": return { ...stmt, cond: resolveEmbedsExpr(stmt.cond, baseDir), body: stmt.body.map((s) => resolveEmbedsStmt(s, baseDir)) };
    case "for": return { ...stmt, init: resolveEmbedsStmt(stmt.init, baseDir) as Extract<Stmt, { kind: "var" }>, cond: resolveEmbedsExpr(stmt.cond, baseDir), step: resolveEmbedsStmt(stmt.step, baseDir) as Extract<Stmt, { kind: "assign" }>, body: stmt.body.map((s) => resolveEmbedsStmt(s, baseDir)) };
    case "for_of": return { ...stmt, iterable: resolveEmbedsExpr(stmt.iterable, baseDir), body: stmt.body.map((s) => resolveEmbedsStmt(s, baseDir)) };
    case "match": return { ...stmt, subject: resolveEmbedsExpr(stmt.subject, baseDir), arms: stmt.arms.map((a) => ({ ...a, body: a.body.map((s) => resolveEmbedsStmt(s, baseDir)) })) };
    case "arena": return { ...stmt, body: stmt.body.map((s) => resolveEmbedsStmt(s, baseDir)) };
    case "defer": return { ...stmt, body: stmt.body.map((s) => resolveEmbedsStmt(s, baseDir)) };
    case "return": return { ...stmt, value: stmt.value ? resolveEmbedsExpr(stmt.value, baseDir) : undefined };
    case "discard": return { ...stmt, expr: resolveEmbedsExpr(stmt.expr, baseDir) };
    case "expr": return { ...stmt, expr: resolveEmbedsExpr(stmt.expr, baseDir) };
    default: return stmt;
  }
}

function resolveEmbedsInProgram(prog: Program, baseDir: string): Program {
  return {
    ...prog,
    consts: prog.consts?.map((c) => ({ ...c, value: resolveEmbedsExpr(c.value, baseDir) })),
    structs: prog.structs.map((s) => ({
      ...s,
      fields: s.fields.map((f) => (f.defaultValue ? { ...f, defaultValue: resolveEmbedsExpr(f.defaultValue, baseDir) } : f)),
    })),
    functions: prog.functions.map((f) => ({ ...f, body: f.body.map((s) => resolveEmbedsStmt(s, baseDir)) })),
    tests: prog.tests?.map((t) => ({ ...t, body: t.body.map((s) => resolveEmbedsStmt(s, baseDir)) })),
  };
}

function parseCached(source: string, filePath: string): Program {
  const hash = crypto.createHash("sha256").update(filePath).update("\0").update(source).digest("hex");
  const hit = PARSED_AST_CACHE.get(hash);
  if (hit) return structuredClone(hit);
  const parsed = parseSource(source, filePath);
  if (PARSED_AST_CACHE.size > 512) PARSED_AST_CACHE.clear();
  // The caller renames the tree in place for an aliased import, so the
  // cache keeps a copy of its own. Without it, the first compile's
  // names would be what every later compile in the process is given.
  PARSED_AST_CACHE.set(hash, structuredClone(parsed));
  return parsed;
}

function resolveImportPath(fromDir: string, importSpec: string): string {
  if (importSpec.startsWith("std/")) {
    const rel = importSpec.endsWith(".tide")
      ? importSpec.slice(4)
      : `${importSpec.slice(4)}.tide`;
    return path.resolve(STD_DIR, rel);
  }

  // Relative file import (`./foo.tide`, `../bar.tide`, or local sibling file)
  const withExt = importSpec.endsWith(".tide") ? importSpec : `${importSpec}.tide`;
  const relCandidate = path.resolve(fromDir, withExt);
  if (importSpec.startsWith("./") || importSpec.startsWith("../") || fs.existsSync(relCandidate)) {
    return relCandidate;
  }

  // Installed package in `tide_modules/<pkg>`
  const pkgResolved = resolvePackageImport(fromDir, importSpec);
  if (pkgResolved) {
    return pkgResolved;
  }

  return relCandidate;
}

/**
 * Recursively loads a Tide entry file and all its `import "..."` / `import "..." as alias;`
 * dependencies in topological order, detecting circular imports, deduplicating diamond
 * imports, and applying module namespace qualification for aliased imports.
 */
export function loadProgramFromFile(entryPath: string): Program {
  const absEntry = path.resolve(entryPath);
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: Program[] = [];
  const modulePrefixes = new Map<string, string>(); // resolvedPath -> prefix (if aliased)
  const modulePrivateSymbols = new Map<string, Set<string>>(); // resolvedPath -> private symbol names (when module uses `pub`)
  const modulePrivateTypes = new Map<string, Set<string>>(); // resolvedPath -> private type names (when module uses `pub`)
  let nextModId = 0;

  function getOrAssignPrefix(resolved: string, alias: string): string {
    const existing = modulePrefixes.get(resolved);
    if (existing) return existing;
    const slug = alias.replace(/[^A-Za-z0-9_]/g, "_");
    const prefix = `${slug}_${nextModId++}__`;
    modulePrefixes.set(resolved, prefix);
    return prefix;
  }

  function visit(filePath: string, chain: string[], prefix?: string): void {
    const resolved = path.resolve(filePath);
    if (visiting.has(resolved)) {
      const cycle = [...chain, resolved].map((p) => path.basename(p)).join(" -> ");
      throw new LoadError(`Circular import detected: ${cycle}`);
    }
    if (visited.has(resolved)) return;

    if (!fs.existsSync(resolved)) {
      throw new LoadError(`Imported file not found: '${resolved}'`);
    }

    visiting.add(resolved);
    const source = fs.readFileSync(resolved, "utf8");
    const prog = resolveEmbedsInProgram(parseCached(source, resolved), path.dirname(resolved));
    const dir = path.dirname(resolved);

    // Compile-time per-package capability sandbox (pure by default!)
    const pkgCtx = getPackageContextForFile(resolved);
    if (pkgCtx) {
      const allowed = new Set(pkgCtx.allow);
      for (const req of detectProgramCapabilities(prog)) {
        if (!allowed.has(req.cap)) {
          throw new CapabilityError(
            pkgCtx.pkgName,
            req.cap,
            `Package '${pkgCtx.pkgName}' requires capability '${req.cap}' (${req.reason}), which is not granted in tide.json. Add "allow": ["${req.cap}"] to permit it.`
          );
        }
      }
    }

    const aliasMap = new Map<string, { prefix: string; targetPath: string }>(); // local alias -> target info
    const flatImports: string[] = [];
    const allImports = new Set<string>();

    for (const imp of prog.imports ?? []) {
      const target = resolveImportPath(dir, imp.path);
      allImports.add(target);
      if (imp.alias) {
        if (aliasMap.has(imp.alias)) {
          throw new LoadError(`Duplicate import alias '${imp.alias}' in '${path.basename(resolved)}'`);
        }
        const targetPrefix = getOrAssignPrefix(target, imp.alias);
        aliasMap.set(imp.alias, { prefix: targetPrefix, targetPath: target });
        visit(target, [...chain, resolved], targetPrefix);
      } else {
        flatImports.push(target);
        visit(target, [...chain, resolved]);
      }
    }

    // Enforce `pub` visibility for flat imports that opt into `pub`
    for (const target of flatImports) {
      const privates = modulePrivateSymbols.get(target);
      if (privates && privates.size > 0) {
        checkNoPrivateAccess(prog, privates, path.basename(target));
      }
    }

    // A type has one global name whichever way its module is imported, so a
    // private type is checked the same way for both kinds of import.
    for (const target of allImports) {
      const privateTypes = modulePrivateTypes.get(target);
      if (privateTypes && privateTypes.size > 0) {
        checkNoPrivateTypes(prog, privateTypes, path.basename(target));
      }
    }

    // Rewrite `alias.fn(...)` and `alias.CONST` in this module (enforcing `pub` visibility)
    if (aliasMap.size > 0) {
      rewriteQualifiedRefs(prog, aliasMap, modulePrivateSymbols);
    }

    // Record private symbols if this module uses `pub` on at least one declaration
    const allDecls: { name: string; exported?: boolean }[] = [
      ...(prog.consts ?? []),
      ...(prog.externs ?? []),
      ...prog.functions,
    ];
    const hasAnyPub =
      allDecls.some((d) => d.exported) ||
      (prog.typeAliases ?? []).some((d) => d.exported) ||
      prog.structs.some((d) => d.exported) ||
      (prog.enums ?? []).some((d) => d.exported) ||
      (prog.unions ?? []).some((d) => d.exported);
    if (hasAnyPub) {
      const privSet = new Set<string>();
      for (const d of allDecls) {
        if (!d.exported && d.name !== "main") privSet.add(d.name);
      }
      modulePrivateSymbols.set(resolved, privSet);

      const privTypes = new Set<string>();
      const typeDecls: { name: string; exported?: boolean }[] = [
        ...prog.structs,
        ...(prog.enums ?? []),
        ...(prog.unions ?? []),
        ...(prog.typeAliases ?? []),
      ];
      for (const d of typeDecls) {
        if (!d.exported) privTypes.add(d.name);
      }
      modulePrivateTypes.set(resolved, privTypes);
    }

    // If this module was imported under a namespace prefix, mangle its top-level functions, externs, and consts
    if (prefix) {
      mangleModuleSymbols(prog, prefix);
    }

    visiting.delete(resolved);
    visited.add(resolved);
    ordered.push(prog);
  }

  visit(absEntry, []);

  // Merge all modules in dependency-first topological order
  const merged: Program = {
    imports: [],
    consts: [],
    typeAliases: [],
    structs: [],
    enums: [],
    unions: [],
    traits: [],
    traitImpls: [],
    isolates: [],
    externs: [],
    functions: [],
    tests: [],
  };

  for (const mod of ordered) {
    merged.consts!.push(...(mod.consts ?? []));
    merged.typeAliases!.push(...(mod.typeAliases ?? []));
    merged.structs.push(...mod.structs);
    merged.enums!.push(...(mod.enums ?? []));
    merged.unions!.push(...(mod.unions ?? []));
    merged.traits!.push(...(mod.traits ?? []));
    merged.traitImpls!.push(...(mod.traitImpls ?? []));
    merged.isolates!.push(...(mod.isolates ?? []));
    merged.externs!.push(...(mod.externs ?? []));
    merged.functions.push(...mod.functions);
    merged.tests!.push(...(mod.tests ?? []));
  }

  return merged;
}

// ============================================================================
// AST Rewriters for Module Namespacing
// ============================================================================

function rewriteExpr(expr: Expr, fn: (e: Expr) => Expr): Expr {
  let e = expr;
  switch (e.kind) {
    case "unary":
      e = { ...e, operand: rewriteExpr(e.operand, fn) };
      break;
    case "borrow":
      e = { ...e, target: rewriteLValue(e.target, fn) };
      break;
    case "binary":
      e = { ...e, left: rewriteExpr(e.left, fn), right: rewriteExpr(e.right, fn) };
      break;
    case "cast":
      e = { ...e, expr: rewriteExpr(e.expr, fn) };
      break;
    case "field":
      e = { ...e, target: rewriteExpr(e.target, fn) };
      break;
    case "index":
      e = { ...e, target: rewriteExpr(e.target, fn), index: rewriteExpr(e.index, fn) };
      break;
    case "slice_view":
      e = {
        ...e,
        target: rewriteExpr(e.target, fn),
        start: rewriteExpr(e.start, fn),
        end: rewriteExpr(e.end, fn),
      };
      break;
    case "call":
      e = { ...e, args: e.args.map((a) => rewriteExpr(a, fn)) };
      break;
    case "member_call":
      e = {
        ...e,
        target: rewriteExpr(e.target, fn),
        args: e.args.map((a) => rewriteExpr(a, fn)),
      };
      break;
    case "array_lit":
      e = { ...e, elements: e.elements.map((el) => rewriteExpr(el, fn)) };
      break;
    case "alloc":
      e = { ...e, count: rewriteExpr(e.count, fn) };
      break;
    case "struct_init":
      e = {
        ...e,
        fields: e.fields.map((f) => ({ ...f, value: rewriteExpr(f.value, fn) })),
      };
      break;
    case "json_obj":
      e = {
        ...e,
        fields: e.fields.map((f) => ({ ...f, value: rewriteExpr(f.value, fn) })),
      };
      break;
    case "json_encode":
      e = { ...e, value: rewriteExpr(e.value, fn) };
      break;
    case "json_parse":
      e = { ...e, source: rewriteExpr(e.source, fn) };
      break;
    case "interp":
      e = {
        ...e,
        parts: e.parts.map((p) => (typeof p === "string" ? p : rewriteExpr(p, fn))),
      };
      break;
    case "tagged_template":
      e = {
        ...e,
        values: e.values.map((v) => rewriteExpr(v, fn)),
      };
      break;
    case "match_expr":
      e = {
        ...e,
        subject: rewriteExpr(e.subject, fn),
        arms: e.arms.map((a) => ({
          ...a,
          guard: a.guard ? rewriteExpr(a.guard, fn) : undefined,
          value: rewriteExpr(a.value, fn),
        })),
      };
      break;
    case "list_new":
    case "map_new":
      e = { ...e, cap: e.cap ? rewriteExpr(e.cap, fn) : undefined };
      break;
  }
  return fn(e);
}

function rewriteLValue(lv: LValue, fn: (e: Expr) => Expr): LValue {
  switch (lv.kind) {
    case "var":
      return lv;
    case "field":
      return { ...lv, target: rewriteLValue(lv.target, fn) };
    case "index":
      return {
        ...lv,
        target: rewriteLValue(lv.target, fn),
        index: rewriteExpr(lv.index, fn),
      };
  }
}

function rewriteStmts(stmts: Stmt[], fn: (e: Expr) => Expr): Stmt[] {
  return stmts.map((s): Stmt => {
    switch (s.kind) {
      case "var":
        return { ...s, init: rewriteExpr(s.init, fn) };
      case "assign":
        return {
          ...s,
          target: rewriteLValue(s.target, fn),
          value: rewriteExpr(s.value, fn),
        };
      case "if":
        return {
          ...s,
          cond: rewriteExpr(s.cond, fn),
          thenBranch: rewriteStmts(s.thenBranch, fn),
          elseBranch: s.elseBranch ? rewriteStmts(s.elseBranch, fn) : undefined,
        };
      case "while":
        return {
          ...s,
          cond: rewriteExpr(s.cond, fn),
          body: rewriteStmts(s.body, fn),
        };
      case "for":
        return {
          ...s,
          init: { ...s.init, init: rewriteExpr(s.init.init, fn) },
          cond: rewriteExpr(s.cond, fn),
          step: {
            ...s.step,
            target: rewriteLValue(s.step.target, fn),
            value: rewriteExpr(s.step.value, fn),
          },
          body: rewriteStmts(s.body, fn),
        };
      case "for_of":
        return {
          ...s,
          iterable: rewriteExpr(s.iterable, fn),
          body: rewriteStmts(s.body, fn),
        };
      case "match":
        return {
          ...s,
          subject: rewriteExpr(s.subject, fn),
          arms: s.arms.map((arm) => ({
            ...arm,
            guard: arm.guard ? rewriteExpr(arm.guard, fn) : undefined,
            body: rewriteStmts(arm.body, fn),
          })),
        };
      case "parallel":
        // A task stays a call: the rewriters only give a call another name.
        return {
          ...s,
          tasks: s.tasks.map((t) => rewriteExpr(t, fn) as Extract<Expr, { kind: "call" }>),
        };
      case "discard":
        return { ...s, expr: rewriteExpr(s.expr, fn) };
      case "arena":
        return { ...s, body: rewriteStmts(s.body, fn) };
      case "defer":
        return { ...s, body: rewriteStmts(s.body, fn) };
      case "return":
        return { ...s, value: s.value ? rewriteExpr(s.value, fn) : undefined };
      case "expr":
        return { ...s, expr: rewriteExpr(s.expr, fn) };
      default:
        return s;
    }
  });
}

// Applies `fn` to every expression of the program that can name a function
// or a constant: constant values, struct field defaults, function bodies,
// test blocks and the three handlers of an isolate.
function rewriteProgramExprs(prog: Program, fn: (e: Expr) => Expr): void {
  for (const c of prog.consts ?? []) {
    c.value = rewriteExpr(c.value, fn);
  }
  for (const s of prog.structs) {
    for (const f of s.fields) {
      if (f.defaultValue) f.defaultValue = rewriteExpr(f.defaultValue, fn);
    }
  }
  for (const f of prog.functions) {
    f.body = rewriteStmts(f.body, fn);
  }
  for (const t of prog.tests ?? []) {
    t.body = rewriteStmts(t.body, fn);
  }
  for (const iso of prog.isolates ?? []) {
    if (iso.initBody) iso.initBody = rewriteStmts(iso.initBody, fn);
    if (iso.onBody) iso.onBody = rewriteStmts(iso.onBody, fn);
    if (iso.timerBody) iso.timerBody = rewriteStmts(iso.timerBody, fn);
  }
}

function privateError(name: string, targetFile: string, what = "Symbol"): LoadError {
  return new LoadError(`${what} '${name}' in '${targetFile}' is private; mark it 'pub' to export`);
}

// `task alias.work(x)` reaches the loader as a call to the name "alias.work".
function splitQualified(func: string): { alias: string; name: string } | undefined {
  const dot = func.indexOf(".");
  if (dot < 0) return undefined;
  return { alias: func.slice(0, dot), name: func.slice(dot + 1) };
}

function checkNoPrivateAccess(
  prog: Program,
  privates: Set<string>,
  targetFile: string
): void {
  const inspect = (e: Expr): Expr => {
    if (e.kind === "call" && privates.has(e.func)) {
      throw privateError(e.func, targetFile);
    }
    if (e.kind === "var" && privates.has(e.name)) {
      throw privateError(e.name, targetFile);
    }
    return e;
  };
  rewriteProgramExprs(prog, inspect);
}

function forEachStmt(stmts: Stmt[], visit: (s: Stmt) => void): void {
  for (const s of stmts) {
    visit(s);
    switch (s.kind) {
      case "if":
        forEachStmt(s.thenBranch, visit);
        if (s.elseBranch) forEachStmt(s.elseBranch, visit);
        break;
      case "while":
      case "for_of":
      case "arena":
      case "defer":
        forEachStmt(s.body, visit);
        break;
      case "for":
        visit(s.init);
        forEachStmt(s.body, visit);
        break;
      case "match":
        for (const arm of s.arms) forEachStmt(arm.body, visit);
        break;
    }
  }
}

// Rejects any place where `prog` names a private type of the file it
// imports: in a declared type, a struct literal, type arguments, or as the
// owner in `Type.Variant` and `Type.method(...)`.
function checkNoPrivateTypes(prog: Program, privates: Set<string>, targetFile: string): void {
  const name = (n: string): void => {
    if (privates.has(n)) throw privateError(n, targetFile, "Type");
  };
  const type = (t: TideType | ReturnType | undefined): void => {
    if (!t) return;
    switch (t.kind) {
      case "named":
        name(t.name);
        for (const a of t.typeArgs ?? []) type(a);
        break;
      case "array":
      case "slice":
      case "list":
        type(t.elem);
        break;
      case "map":
        type(t.key);
        type(t.value);
        break;
      case "fn":
        for (const p of t.params) type(p);
        type(t.returnType);
        break;
    }
  };
  const params = (ps: ParamDecl[]): void => {
    for (const p of ps) type(p.type.type);
  };
  const inspect = (e: Expr): Expr => {
    switch (e.kind) {
      case "var":
        for (const a of e.typeArgs ?? []) type(a);
        break;
      case "call":
        for (const a of e.typeArgs ?? []) type(a);
        break;
      case "field":
      case "member_call":
        if (e.target.kind === "var") name(e.target.name);
        break;
      case "struct_init":
        name(e.name);
        for (const a of e.typeArgs ?? []) type(a);
        break;
      case "cast":
        type(e.targetType);
        break;
      case "alloc":
      case "list_new":
      case "array_zero":
        type(e.elemType);
        break;
      case "map_new":
        type(e.keyType);
        type(e.valType);
        break;
      case "json_parse":
        type(e.targetType);
        break;
    }
    return e;
  };
  const body = (stmts: Stmt[] | undefined): void => {
    if (!stmts) return;
    forEachStmt(stmts, (s) => {
      if (s.kind === "var") type(s.type);
    });
    rewriteStmts(stmts, inspect);
  };

  for (const c of prog.consts ?? []) {
    type(c.type);
    rewriteExpr(c.value, inspect);
  }
  for (const a of prog.typeAliases ?? []) type(a.target);
  for (const s of prog.structs) {
    for (const emb of s.embeds ?? []) name(emb.name);
    for (const f of s.fields) {
      type(f.type);
      if (f.defaultValue) rewriteExpr(f.defaultValue, inspect);
    }
  }
  for (const u of prog.unions ?? []) {
    for (const v of u.variants) type(v.payload);
  }
  for (const tr of prog.traits ?? []) {
    for (const m of tr.methods) {
      params(m.params);
      type(m.returnType);
    }
  }
  for (const ti of prog.traitImpls ?? []) name(ti.targetType);
  for (const ex of prog.externs ?? []) {
    params(ex.params);
    type(ex.returnType);
  }
  for (const f of prog.functions) {
    if (f.implFor) name(f.implFor);
    params(f.params);
    type(f.returnType);
    body(f.body);
  }
  for (const t of prog.tests ?? []) body(t.body);
  for (const iso of prog.isolates ?? []) {
    for (const f of iso.fields) type(f.type);
    type(iso.msgType);
    body(iso.initBody);
    body(iso.onBody);
    body(iso.timerBody);
  }
}

function rewriteQualifiedRefs(
  prog: Program,
  aliasMap: Map<string, { prefix: string; targetPath: string }>,
  modulePrivateSymbols: Map<string, Set<string>>
): void {
  const resolve = (alias: string, name: string): string | undefined => {
    const info = aliasMap.get(alias);
    if (!info) return undefined;
    if (modulePrivateSymbols.get(info.targetPath)?.has(name)) {
      throw privateError(name, path.basename(info.targetPath));
    }
    return `${info.prefix}${name}`;
  };
  const transform = (e: Expr): Expr => {
    if (e.kind === "member_call" && e.target.kind === "var") {
      const func = resolve(e.target.name, e.member);
      if (func) return { kind: "call", func, args: e.args, span: e.span };
    }
    if (e.kind === "field" && e.target.kind === "var") {
      const name = resolve(e.target.name, e.field);
      if (name) return { kind: "var", name, span: e.span };
    }
    if (e.kind === "call") {
      const q = splitQualified(e.func);
      const func = q ? resolve(q.alias, q.name) : undefined;
      if (func) return { ...e, func };
    }
    return e;
  };

  rewriteProgramExprs(prog, transform);
}

function mangleModuleSymbols(prog: Program, prefix: string): void {
  const renamedFuncs = new Set<string>();
  const renamedConsts = new Set<string>();

  for (const c of prog.consts ?? []) {
    renamedConsts.add(c.name);
    c.name = `${prefix}${c.name}`;
  }
  // An extern declared `fn sleep_ms(...) as time_sleep_ms` carries its
  // module's name in the alias, because a plain import puts it in the one
  // global scope. Under a namespace that is said twice, so the extern also
  // answers to the name it was declared with: `time.sleep_ms`.
  const taken = new Set<string>([
    ...(prog.consts ?? []).map((c) => c.name),
    ...(prog.externs ?? []).map((ex) => ex.name),
    ...prog.functions.map((fn) => fn.name),
  ]);
  const declared: ExternFuncDecl[] = [];
  // A module that marks anything `pub` keeps the rest private, under
  // either name.
  const hasPub =
    (prog.consts ?? []).some((c) => c.exported) ||
    (prog.externs ?? []).some((ex) => ex.exported) ||
    prog.functions.some((fn) => fn.exported);
  for (const ex of prog.externs ?? []) {
    const open = ex.exported || !hasPub;
    if (open && ex.odinName && ex.odinName !== ex.name && !taken.has(ex.odinName)) {
      taken.add(ex.odinName);
      declared.push({ ...ex, name: `${prefix}${ex.odinName}` });
    }
    renamedFuncs.add(ex.name);
    ex.name = `${prefix}${ex.name}`;
  }
  prog.externs?.push(...declared);
  for (const fn of prog.functions) {
    // A method keeps its name. Its type is not renamed, and `value.method()`
    // is looked up as `Type__method`.
    if (fn.implFor) continue;
    // A lifted lambda already has a name of its own, and it is used as a
    // value, which the renaming below does not follow.
    if (fn.name.startsWith("__tide_lambda_")) continue;
    if (fn.name !== "main") {
      renamedFuncs.add(fn.name);
      fn.name = `${prefix}${fn.name}`;
    }
  }

  const transform = (e: Expr): Expr => {
    if (e.kind === "call" && renamedFuncs.has(e.func)) {
      return { ...e, func: `${prefix}${e.func}` };
    }
    if (e.kind === "var" && renamedConsts.has(e.name)) {
      return { ...e, name: `${prefix}${e.name}` };
    }
    return e;
  };

  rewriteProgramExprs(prog, transform);
}
