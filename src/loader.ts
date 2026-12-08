import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { Expr, ExternFuncDecl, LValue, Program, Stmt } from "./ast";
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
  PARSED_AST_CACHE.set(hash, parsed);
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

    for (const imp of prog.imports ?? []) {
      const target = resolveImportPath(dir, imp.path);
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
        arms: e.arms.map((a) => ({ ...a, value: rewriteExpr(a.value, fn) })),
      };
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
          arms: s.arms.map((arm) => ({ ...arm, body: rewriteStmts(arm.body, fn) })),
        };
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

function checkNoPrivateAccess(
  prog: Program,
  privates: Set<string>,
  targetFile: string
): void {
  const inspect = (e: Expr): Expr => {
    if (e.kind === "call" && privates.has(e.func)) {
      throw new LoadError(
        `Symbol '${e.func}' in '${targetFile}' is private; mark it 'pub' to export`
      );
    }
    if (e.kind === "var" && privates.has(e.name)) {
      throw new LoadError(
        `Symbol '${e.name}' in '${targetFile}' is private; mark it 'pub' to export`
      );
    }
    return e;
  };
  for (const c of prog.consts ?? []) rewriteExpr(c.value, inspect);
  for (const fn of prog.functions) rewriteStmts(fn.body, inspect);
}

function rewriteQualifiedRefs(
  prog: Program,
  aliasMap: Map<string, { prefix: string; targetPath: string }>,
  modulePrivateSymbols: Map<string, Set<string>>
): void {
  const transform = (e: Expr): Expr => {
    if (e.kind === "member_call" && e.target.kind === "var") {
      const info = aliasMap.get(e.target.name);
      if (info) {
        const privs = modulePrivateSymbols.get(info.targetPath);
        if (privs?.has(e.member)) {
          throw new LoadError(
            `Symbol '${e.member}' in '${path.basename(info.targetPath)}' is private; mark it 'pub' to export`
          );
        }
        return { kind: "call", func: `${info.prefix}${e.member}`, args: e.args, span: e.span };
      }
    }
    if (e.kind === "field" && e.target.kind === "var") {
      const info = aliasMap.get(e.target.name);
      if (info) {
        const privs = modulePrivateSymbols.get(info.targetPath);
        if (privs?.has(e.field)) {
          throw new LoadError(
            `Symbol '${e.field}' in '${path.basename(info.targetPath)}' is private; mark it 'pub' to export`
          );
        }
        return { kind: "var", name: `${info.prefix}${e.field}`, span: e.span };
      }
    }
    return e;
  };

  for (const c of prog.consts ?? []) {
    c.value = rewriteExpr(c.value, transform);
  }
  for (const fn of prog.functions) {
    fn.body = rewriteStmts(fn.body, transform);
  }
  for (const t of prog.tests ?? []) {
    t.body = rewriteStmts(t.body, transform);
  }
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

  for (const c of prog.consts ?? []) {
    c.value = rewriteExpr(c.value, transform);
  }
  for (const fn of prog.functions) {
    fn.body = rewriteStmts(fn.body, transform);
  }
  for (const t of prog.tests ?? []) {
    t.body = rewriteStmts(t.body, transform);
  }
}
