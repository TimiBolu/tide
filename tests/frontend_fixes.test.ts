import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  compileTide,
  compileTideFile,
  loadProgramFromFile,
  LoadError,
  monomorphizeProgram,
  ParseError,
  parseSource,
  VerificationError,
  type Expr,
  type FuncDecl,
  type Program,
  type Stmt,
} from "../src/index";

// Tests for the defects of SPEC.md section 9.6 that live in the lexer, the
// parser, the module loader and the monomorphizer.

function fnNamed(prog: Program, name: string): FuncDecl {
  const f = prog.functions.find((x) => x.name === name);
  if (!f) throw new Error(`no function '${name}' in [${prog.functions.map((x) => x.name).join(", ")}]`);
  return f;
}

// The initializer of `let <name> = ...` in the body of `main`.
function initOf(prog: Program, name: string): Expr {
  for (const s of fnNamed(prog, "main").body) {
    if (s.kind === "var" && s.name === name) return s.init;
  }
  throw new Error(`no variable '${name}' in main`);
}

function parseError(source: string, file?: string): ParseError {
  let caught: unknown;
  try {
    parseSource(source, file);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ParseError);
  return caught as ParseError;
}

function monoError(source: string): VerificationError {
  let caught: unknown;
  try {
    monomorphizeProgram(parseSource(source));
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(VerificationError);
  return caught as VerificationError;
}

// Multi-file programs are written to a temporary directory.
const tmpDirs: string[] = [];

function writeFiles(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide_frontend_"));
  tmpDirs.push(dir);
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), text, "utf8");
  }
  return path.join(dir, "main.tide");
}

function loadError(files: Record<string, string>): LoadError {
  let caught: unknown;
  try {
    loadProgramFromFile(writeFiles(files));
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(LoadError);
  return caught as LoadError;
}

afterAll(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

// ============================================================================
// Parsing
// ============================================================================

describe("String interpolation", () => {
  test("tokens after the expression in ${...} are a parse error", () => {
    const err = parseError(`fn main(): void {\n    let a = 1;\n    let b = 2;\n    println("\${a b}");\n}\n`);
    expect(err.message).toContain("after the expression");
    expect(err.message).toContain("'b'");
    // The error is at `b`, in the file.
    expect(err.span.line).toBe(4);
    expect(err.span.col).toBe(18);
  });

  test("the same holds in a tagged template", () => {
    const err = parseError("fn main(): void {\n    let a = 1;\n    let v = tag`x ${a a}`;\n}\n");
    expect(err.message).toContain("after the expression");
    expect(err.span.line).toBe(3);
  });

  test("a lambda inside ${...} is lifted with the file's other lambdas", () => {
    const prog = parseSource(`
fn ap(f: fn(i32): i32, x: i32): i32 { return f(x); }
fn main(): void {
    let s = "\${ap(fn(a: i32): i32 => a + 1, 2)}";
}
`);
    const interp = initOf(prog, "s");
    if (interp.kind !== "interp") throw new Error("expected an interpolated string");
    const call = interp.parts[0] as Extract<Expr, { kind: "call" }>;
    const lambdaRef = call.args[0] as Extract<Expr, { kind: "var" }>;
    expect(lambdaRef.name).toStartWith("__tide_lambda_");
    expect(prog.functions.map((f) => f.name)).toContain(lambdaRef.name);
  });

  test("a lambda inside a tagged template is lifted too", () => {
    const prog = parseSource(
      "fn ap(f: fn(i32): i32, x: i32): i32 { return f(x); }\n" +
        "fn tag(parts: string[], vals: Json[]): i32 { return vals.len; }\n" +
        "fn main(): void {\n    let v = tag`a ${ap(fn(a: i32): i32 => a * 3, 2)} b`;\n}\n"
    );
    const tpl = initOf(prog, "v");
    if (tpl.kind !== "tagged_template") throw new Error("expected a tagged template");
    const call = tpl.values[0] as Extract<Expr, { kind: "call" }>;
    const lambdaRef = call.args[0] as Extract<Expr, { kind: "var" }>;
    expect(prog.functions.map((f) => f.name)).toContain(lambdaRef.name);
  });

  test("a program with a lambda in ${...} compiles", () => {
    const { odin } = compileTide(`
fn ap(f: fn(i32): i32, x: i32): i32 { return f(x); }
fn main(): void {
    println("\${ap(fn(a: i32): i32 => a + 1, 2)}");
}
`);
    expect(odin).toContain("__tide_lambda_");
  });

  test("a parse error inside ${...} has its position in the file", () => {
    // The `\t` is two characters in the file and one in the string's value.
    const err = parseError(`fn main(): void {\n    let a = 1;\n\n    println("yy\\t \${a +}");\n}\n`);
    expect(err.span.line).toBe(4);
    expect(err.span.col).toBe(24);
  });

  test("expressions inside ${...} carry file positions and the file name", () => {
    const prog = parseSource(`fn main(): void {\n    let a = 1;\n    let s = "xx \${a + nope}";\n}\n`, "pos.tide");
    const interp = initOf(prog, "s");
    if (interp.kind !== "interp") throw new Error("expected an interpolated string");
    const sum = interp.parts[1] as Extract<Expr, { kind: "binary" }>;
    expect(sum.right.span).toEqual({ line: 3, col: 23, file: "pos.tide" });
  });

  test("positions follow the lines of a raw string", () => {
    const prog = parseSource("fn main(): void {\n    let v = 1;\n    let s = `line one\n  ${v +\n     nope}`;\n}\n");
    const interp = initOf(prog, "s");
    if (interp.kind !== "interp") throw new Error("expected an interpolated string");
    const sum = interp.parts[1] as Extract<Expr, { kind: "binary" }>;
    expect(sum.left.span).toEqual({ line: 4, col: 5 });
    expect(sum.right.span).toEqual({ line: 5, col: 6 });
  });

  test("positions are right in a string nested inside ${...}", () => {
    const err = parseError(`fn main(): void {\n    let a = 1;\n    println("p \${"in \${a +}"}");\n}\n`);
    expect(err.span.line).toBe(3);
    expect(err.span.col).toBe(27);
  });
});

describe("Comparison chains and generic calls", () => {
  const prelude = `
struct Box<T> { v: T; }
union Option<T> { Some: T; None; }
const MAX: i32 = 10;
fn id<T>(x: T): T { return x; }
fn both(x: bool, y: bool): bool { return x && y; }
`;

  test("`a < b > (c)` is a comparison chain", () => {
    const prog = parseSource(`${prelude}fn main(): void {\n    let r = a < b > (c);\n}\n`);
    const r = initOf(prog, "r");
    expect(r.kind).toBe("binary");
    if (r.kind !== "binary") return;
    expect(r.op).toBe(">");
    expect(r.left.kind).toBe("binary");
    expect(r.right).toMatchObject({ kind: "var", name: "c" });
  });

  test("`f(a < b, c > (d))` passes two arguments", () => {
    const prog = parseSource(`${prelude}fn main(): void {\n    let r = both(a < b, c > (d));\n}\n`);
    const r = initOf(prog, "r");
    expect(r.kind).toBe("call");
    if (r.kind !== "call") return;
    expect(r.args.length).toBe(2);
    expect(r.args[0]).toMatchObject({ kind: "binary", op: "<" });
    expect(r.args[1]).toMatchObject({ kind: "binary", op: ">" });
  });

  test("a constant of this file is not a type argument", () => {
    const prog = parseSource(`${prelude}fn main(): void {\n    let r = both(a < MAX, c > (d));\n}\n`);
    const r = initOf(prog, "r");
    if (r.kind !== "call") throw new Error("expected a call");
    expect(r.args.length).toBe(2);
  });

  test("generic calls, constructors and literals still parse", () => {
    const prog = parseSource(`${prelude}
fn wrap<T>(x: T): Box<T> { return Box<T> { v: id<T>(x) }; }
fn main(): void {
    let p = id<i32>(5);
    let q = format_card<Service>(&svc);
    let o = Option<i32>.Some(42);
    let n = Option<Option<i32>>.None;
    let b = Box<i32> { v: 1 };
    let j = json_parse<Config>(src);
    let k = result_or<i32, string>(x, 0);
    let a = id<[4]i32>(arr);
}
`);
    expect(initOf(prog, "p")).toMatchObject({ kind: "call", func: "id", typeArgs: [{ kind: "prim", name: "i32" }] });
    // `Service` is not declared in this file: it may come from an import.
    expect(initOf(prog, "q")).toMatchObject({ kind: "call", func: "format_card", typeArgs: [{ kind: "named", name: "Service" }] });
    expect(initOf(prog, "o")).toMatchObject({ kind: "member_call", member: "Some", target: { kind: "var", name: "Option" } });
    expect(initOf(prog, "n")).toMatchObject({ kind: "field", field: "None" });
    expect(initOf(prog, "b")).toMatchObject({ kind: "struct_init", name: "Box", typeArgs: [{ kind: "prim", name: "i32" }] });
    expect(initOf(prog, "j")).toMatchObject({ kind: "json_parse", targetType: { kind: "named", name: "Config" } });
    expect((initOf(prog, "k") as Extract<Expr, { kind: "call" }>).typeArgs?.length).toBe(2);
    expect(initOf(prog, "a")).toMatchObject({ kind: "call", func: "id", typeArgs: [{ kind: "array" }] });
    // Type parameters of the enclosing function are types.
    const ret = fnNamed(prog, "wrap").body[0] as Extract<Stmt, { kind: "return" }>;
    expect(ret.value).toMatchObject({ kind: "struct_init", name: "Box", typeArgs: [{ kind: "named", name: "T" }] });
  });

  test("a call with a comparison chain compiles to two comparisons", () => {
    const { odin } = compileTide(`
fn both(x: bool, y: bool): bool { return x && y; }
fn main(): void {
    let a = 1;
    let b = 2;
    let c = 3;
    let d = 4;
    println(both(a < b, c > (d)));
}
`);
    expect(odin).toContain("both(");
  });
});

describe("Integer literals above 2^53", () => {
  test("the literal's exact text is kept on the node", () => {
    const prog = parseSource(`
fn main(): void {
    let x: u64 = 18446744073709551615;
    let y: i64 = 9007199254740993;
    let z: u64 = 0xFFFF_FFFF_FFFF_FFFF;
    let w: u64 = 0b1000000000000000000000000000000000000000000000000000001;
    let small = 42;
    let edge = 9007199254740991;
}
`);
    expect(initOf(prog, "x")).toMatchObject({ kind: "int", raw: "18446744073709551615" });
    expect(initOf(prog, "y")).toMatchObject({ kind: "int", raw: "9007199254740993" });
    expect(initOf(prog, "z")).toMatchObject({ kind: "int", raw: "18446744073709551615" });
    expect(initOf(prog, "w")).toMatchObject({ kind: "int", raw: "18014398509481985" });
    // A literal a float holds exactly has no `raw`.
    expect(initOf(prog, "small")).toEqual({ kind: "int", value: 42, span: { line: 7, col: 17 } });
    expect("raw" in initOf(prog, "edge")).toBe(false);
  });

  test("a match pattern keeps its exact text and sign", () => {
    const prog = parseSource(`
fn main(): void {
    let v: i64 = 0;
    match v {
        case -9223372036854775807 { }
        case 9223372036854775806 { }
        case 7 { }
        default { }
    }
    let r = match v { case -9007199254740993 => 1, default => 0 };
}
`);
    const m = fnNamed(prog, "main").body[1] as Extract<Stmt, { kind: "match" }>;
    expect(m.arms[0]!.literal).toMatchObject({ kind: "int", raw: "-9223372036854775807" });
    expect(m.arms[1]!.literal).toMatchObject({ kind: "int", raw: "9223372036854775806" });
    expect(m.arms[2]!.literal).toEqual({ kind: "int", value: 7 });
    const r = initOf(prog, "r") as Extract<Expr, { kind: "match_expr" }>;
    expect(r.arms[0]!.literal).toMatchObject({ kind: "int", raw: "-9007199254740993" });
  });
});

// ============================================================================
// Generics and traits
// ============================================================================

describe("Trait bounds on struct and union type parameters", () => {
  const decls = `
trait Show { fn show(&self): string; }
trait Named { fn name(&self): string; }
struct A { x: i32; }
impl Show for A { fn show(&self): string { return "a"; } }
struct B { x: i32; }
struct Box<T: Show> { v: T; }
union Maybe<T: Show + Named> { Just: T; Nothing; }
`;

  test("the bounds are kept on the declarations", () => {
    const prog = parseSource(decls);
    expect(prog.structs.find((s) => s.name === "Box")!.typeBounds).toEqual({ T: ["Show"] });
    expect(prog.unions!.find((u) => u.name === "Maybe")!.typeBounds).toEqual({ T: ["Show", "Named"] });
    // A declaration without bounds has none.
    expect(parseSource("struct P<T> { v: T; }").structs[0]!.typeBounds).toBeUndefined();
  });

  test("a struct literal with a type that lacks the trait is rejected", () => {
    const err = monoError(`${decls}fn main(): void {\n    let b = Box<B> { v: B { x: 1 } };\n}\n`);
    expect(err.invariant).toBe("TYPE");
    expect(err.message).toContain("Type 'B' does not implement trait 'Show' required by struct 'Box'");
  });

  test("a type annotation instantiates the struct and is checked too", () => {
    const err = monoError(`${decls}fn take(b: Box<i32>): void { }\nfn main(): void { }\n`);
    expect(err.message).toContain("Type 'i32' does not implement trait 'Show'");
  });

  test("a union constructor with a type that lacks one of the traits is rejected", () => {
    const err = monoError(`${decls}fn main(): void {\n    let m = Maybe<A>.Just(A { x: 1 });\n}\n`);
    expect(err.message).toContain("Type 'A' does not implement trait 'Named' required by union 'Maybe'");
  });

  test("an unknown trait in a bound is rejected", () => {
    const err = monoError(`struct A { x: i32; }\nstruct Box<T: Nope> { v: T; }\nfn main(): void {\n    let b = Box<A> { v: A { x: 1 } };\n}\n`);
    expect(err.message).toContain("Unknown trait bound 'Nope'");
  });

  test("a type that has the trait is accepted", () => {
    const { odin } = compileTide(`${decls}fn main(): void {\n    let b = Box<A> { v: A { x: 1 } };\n    println(b.v.show());\n}\n`);
    expect(odin).toContain("Box__A");
  });
});

describe("impl Trait for Type is checked against the trait's signatures", () => {
  const head = `
trait Show { fn show(&self): string; }
trait Eq { fn eq(&self, other: &Self): bool; }
trait Scale { fn scale(&mut self, by: i32): void; }
struct A { x: i32; }
`;

  test("a different receiver is rejected", () => {
    const err = monoError(`${head}impl Show for A { fn show(&mut self): string { return "a"; } }\nfn main(): void { }\n`);
    expect(err.invariant).toBe("TYPE");
    expect(err.message).toContain("Method 'show' of 'A' has '&mut self', but trait 'Show' declares '&self'");
  });

  test("a missing receiver is rejected", () => {
    const err = monoError(`${head}impl Show for A { fn show(): string { return "a"; } }\nfn main(): void { }\n`);
    expect(err.message).toContain("has no receiver, but trait 'Show' declares '&self'");
  });

  test("a by-value receiver is rejected where the trait has a reference", () => {
    const err = monoError(`${head}impl Show for A { fn show(self): string { return "a"; } }\nfn main(): void { }\n`);
    expect(err.message).toContain("has 'self', but trait 'Show' declares '&self'");
  });

  test("an extra parameter is rejected", () => {
    const err = monoError(`${head}impl Show for A { fn show(&self, extra: i32): string { return "a"; } }\nfn main(): void { }\n`);
    expect(err.message).toContain("Method 'show' of 'A' takes 1 parameter(s), but trait 'Show' declares 0");
  });

  test("a different parameter type is rejected", () => {
    const err = monoError(`${head}impl Scale for A { fn scale(&mut self, by: i64): void { } }\nfn main(): void { }\n`);
    expect(err.message).toContain("parameter 'by' has type 'i64', but trait 'Scale' declares 'i32'");
  });

  test("a value parameter where the trait takes a reference is rejected", () => {
    const err = monoError(`${head}impl Eq for A { fn eq(&self, other: A): bool { return true; } }\nfn main(): void { }\n`);
    expect(err.message).toContain("parameter 'other' has type 'A', but trait 'Eq' declares '&A'");
  });

  test("a different return type is rejected", () => {
    const err = monoError(`${head}impl Show for A { fn show(&self): i32 { return 1; } }\nfn main(): void { }\n`);
    expect(err.message).toContain("Method 'show' of 'A' returns 'i32', but trait 'Show' declares 'string'");
    // The error points at the method, not at the `impl`.
    expect(err.span?.col).toBe(19);
  });

  test("matching impls are accepted, with Self and with a generic target", () => {
    const prog = monomorphizeProgram(
      parseSource(`${head}
impl Show for A { fn show(&self): string { return "a"; } }
impl Eq for A { fn eq(&self, other: &A): bool { return self.x == other.x; } }
impl Scale for A { fn scale(&mut self, by: i32): void { self.x = self.x * by; } }
trait Same { fn same(&self, other: &Self): bool; }
struct Box<T> { v: T; }
impl<T> Show for Box<T> { fn show(&self): string { return "box"; } }
impl<T> Same for Box<T> { fn same(&self, other: &Box<T>): bool { return true; } }
fn main(): void {
    let b = Box<i32> { v: 1 };
    println(b.show());
}
`)
    );
    expect(prog.functions.map((f) => f.name)).toContain("Box__i32__show");
  });
});

describe("A match guard inside a generic function", () => {
  test("is rewritten for the instantiation", () => {
    const prog = monomorphizeProgram(
      parseSource(`
union Opt<T> { Some: T; None; }
fn weight<T>(v: T): i32 { return 1; }
fn pick<T>(o: Opt<T>, d: T): T {
    match o {
        case Some(v) if weight<T>(v) > 0 { return v; }
        default { return d; }
    }
    return d;
}
fn main(): void {
    println(pick<i32>(Opt<i32>.Some(4), 0));
}
`)
    );
    const m = fnNamed(prog, "pick__i32").body[0] as Extract<Stmt, { kind: "match" }>;
    const guard = m.arms[0]!.guard as Extract<Expr, { kind: "binary" }>;
    expect(guard.left).toMatchObject({ kind: "call", func: "weight__i32" });
    expect((guard.left as Extract<Expr, { kind: "call" }>).typeArgs).toBeUndefined();
    expect(prog.functions.map((f) => f.name)).toContain("weight__i32");
  });

  test("the program compiles", () => {
    const { odin } = compileTide(`
union Opt<T> { Some: T; None; }
fn weight<T>(v: T): i32 { return 1; }
fn pick<T>(o: Opt<T>, d: T): T {
    match o {
        case Some(v) if weight<T>(v) > 0 { return v; }
        default { return d; }
    }
    return d;
}
fn main(): void {
    println(pick<i32>(Opt<i32>.Some(4), 0));
}
`);
    expect(odin).toContain("weight__i32");
  });
});

// ============================================================================
// Modules
// ============================================================================

const MOD = `
pub struct P { x: i32; }
struct Hidden { y: i32; }
enum Secret { A, B }
union Priv { One: i32; Two; }
type PrivId = i32;
impl P { pub fn get(&self): i32 { return helper() + self.x; } }
pub fn mk(): P { return P { x: 3 }; }
pub fn work(n: i32): void { println(n); }
pub const LIMIT: i32 = 7;
fn helper(): i32 { return 1; }
fn hidden(): i32 { return 1; }
`;

// True when some expression still names the alias `m` as a variable.
function namesAlias(prog: Program): boolean {
  return JSON.stringify(prog).includes('{"kind":"var","name":"m"');
}

describe("Methods of a type in an aliased module", () => {
  const files = {
    "mod.tide": MOD,
    "main.tide": `import "mod.tide" as m;\nfn main(): void {\n    let p = m.mk();\n    println(p.get());\n}\n`,
  };

  test("the method keeps its type's name, and its body still finds the module", () => {
    const prog = loadProgramFromFile(writeFiles(files));
    const get = fnNamed(prog, "P__get");
    const ret = get.body[0] as Extract<Stmt, { kind: "return" }>;
    const sum = ret.value as Extract<Expr, { kind: "binary" }>;
    const helperCall = sum.left as Extract<Expr, { kind: "call" }>;
    expect(helperCall.func).toEndWith("__helper");
    expect(prog.functions.map((f) => f.name)).toContain(helperCall.func);
  });

  test("the method can be called", () => {
    const { odin } = compileTideFile(writeFiles(files));
    expect(odin).toContain("P__get");
  });

  test("a lambda in an aliased module keeps the name its use refers to", () => {
    const { ast } = compileTideFile(
      writeFiles({
        "lam.tide":
          "fn ap(f: fn(i32): i32, x: i32): i32 { return f(x); }\n" +
          "fn inc(x: i32): i32 { return x + 1; }\n" +
          "pub fn run(): i32 { return ap(fn(a: i32): i32 => inc(a) + 1, 2); }\n",
        "main.tide": `import "lam.tide" as l;\nfn main(): void {\n    println(l.run());\n}\n`,
      })
    );
    expect(ast.functions.some((f) => f.name.startsWith("__tide_lambda_"))).toBe(true);
  });
});

describe("alias.name is rewritten everywhere", () => {
  test("in a discard statement", () => {
    const entry = writeFiles({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nfn main(): void {\n    _ = m.mk();\n}\n`,
    });
    expect(namesAlias(loadProgramFromFile(entry))).toBe(false);
    compileTideFile(entry);
  });

  test("in the guards of a match statement and a match expression", () => {
    const entry = writeFiles({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;
fn main(): void {
    let x = 3;
    match x {
        case 3 if x < m.LIMIT { println("lt"); }
        default { println("no"); }
    }
    let y = match x { case 3 if x < m.LIMIT => 1, default => 0 };
    println(y);
}
`,
    });
    expect(namesAlias(loadProgramFromFile(entry))).toBe(false);
    compileTideFile(entry);
  });

  test("in a struct field default", () => {
    const entry = writeFiles({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nstruct Cfg { lim: i32 = m.LIMIT; }\nfn main(): void {\n    let c = Cfg {};\n    println(c.lim);\n}\n`,
    });
    const prog = loadProgramFromFile(entry);
    const dflt = prog.structs.find((s) => s.name === "Cfg")!.fields[0]!.defaultValue as Extract<Expr, { kind: "var" }>;
    expect(dflt.kind).toBe("var");
    expect(dflt.name).toEndWith("__LIMIT");
    compileTideFile(entry);
  });

  test("in the handlers of an isolate", () => {
    const entry = writeFiles({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;
isolate W {
    n: i32;
    init() { self.n = m.LIMIT; }
    on (v: i32) { m.work(v); }
    on_timer (t) { m.work(t); }
}
fn main(): void { }
`,
    });
    const prog = loadProgramFromFile(entry);
    expect(namesAlias(prog)).toBe(false);
    const iso = prog.isolates![0]!;
    const onCall = (iso.onBody![0] as Extract<Stmt, { kind: "expr" }>).expr as Extract<Expr, { kind: "call" }>;
    const timerCall = (iso.timerBody![0] as Extract<Stmt, { kind: "expr" }>).expr as Extract<Expr, { kind: "call" }>;
    expect(onCall).toMatchObject({ kind: "call" });
    expect(onCall.func).toEndWith("__work");
    expect(timerCall.func).toEndWith("__work");
    compileTideFile(entry);
  });

  test("inside an aliased module, in its own isolate handlers and field defaults", () => {
    const prog = loadProgramFromFile(
      writeFiles({
        "inner.tide": `
const BASE: i32 = 2;
fn bump(n: i32): i32 { return n + BASE; }
struct Opts { start: i32 = BASE; }
isolate Counter {
    n: i32;
    init() { self.n = bump(0); }
    on (v: i32) { self.n = bump(v); }
}
`,
        "main.tide": `import "inner.tide" as inner;\nfn main(): void { }\n`,
      })
    );
    const bump = prog.functions.find((f) => f.name.endsWith("__bump"))!.name;
    const iso = prog.isolates![0]!;
    const assign = iso.onBody![0] as Extract<Stmt, { kind: "assign" }>;
    expect(assign.value).toMatchObject({ kind: "call", func: bump });
    const dflt = prog.structs.find((s) => s.name === "Opts")!.fields[0]!.defaultValue as Extract<Expr, { kind: "var" }>;
    expect(dflt.name).toBe(prog.consts![0]!.name);
  });
});

describe("Tasks and module aliases", () => {
  test("a task calls a function through a module alias", () => {
    const entry = writeFiles({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nfn main(): void {\n    parallel {\n        task m.work(1);\n        task m.work(2);\n    }\n}\n`,
    });
    const prog = loadProgramFromFile(entry);
    const par = fnNamed(prog, "main").body[0] as Extract<Stmt, { kind: "parallel" }>;
    const work = prog.functions.find((f) => f.name.endsWith("__work"))!.name;
    expect(par.tasks.map((t) => t.func)).toEqual([work, work]);
    const { odin } = compileTideFile(entry);
    expect(odin).toContain(work);
  });

  test("a task in an aliased module finds a function of its own module", () => {
    const entry = writeFiles({
      "fan.tide": `pub fn work(n: i32): void { println(n); }\npub fn fan(): void {\n    parallel {\n        task work(1);\n        task work(2);\n    }\n}\n`,
      "main.tide": `import "fan.tide" as f;\nfn main(): void {\n    f.fan();\n}\n`,
    });
    const prog = loadProgramFromFile(entry);
    const fan = prog.functions.find((f) => f.name.endsWith("__fan"))!;
    const par = fan.body[0] as Extract<Stmt, { kind: "parallel" }>;
    const work = prog.functions.find((f) => f.name.endsWith("__work"))!.name;
    expect(par.tasks.map((t) => t.func)).toEqual([work, work]);
    compileTideFile(entry);
  });

  test("a task cannot reach a private function through the alias", () => {
    const err = loadError({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nfn main(): void {\n    parallel {\n        task m.hidden();\n    }\n}\n`,
    });
    expect(err.message).toContain("Symbol 'hidden' in 'mod.tide' is private");
  });

  test("a task that is a method call on a value is still a parse error", () => {
    const err = parseError(`fn main(): void {\n    let v = 1;\n    parallel {\n        task v.work(1);\n    }\n}\n`);
    expect(err.message).toContain("must be a function call");
  });
});

describe("pub is enforced for types", () => {
  const cases: [string, string, string][] = [
    ["a struct in a literal", "fn main(): void {\n    let h = Hidden { y: 1 };\n}\n", "Hidden"],
    ["a struct in a parameter type", "fn take(h: &Hidden): void { }\nfn main(): void { }\n", "Hidden"],
    ["an enum in a parameter type", "fn take(s: Secret): void { }\nfn main(): void { }\n", "Secret"],
    ["an enum variant", "fn main(): void {\n    let s = Secret.A;\n}\n", "Secret"],
    ["a union constructor", "fn main(): void {\n    let u = Priv.One(1);\n}\n", "Priv"],
    ["a type alias in a variable type", "fn main(): void {\n    let i: PrivId = 3;\n}\n", "PrivId"],
    ["a struct as a field type", "struct Outer { h: Hidden; }\nfn main(): void { }\n", "Hidden"],
    ["a struct as a type argument", "struct Box<T> { v: T; }\nfn take(b: Box<Hidden>): void { }\nfn main(): void { }\n", "Hidden"],
    ["a struct in a return type", "fn give(): Hidden[] { return []; }\nfn main(): void { }\n", "Hidden"],
    ["a struct as an isolate message", "isolate W {\n    on (h: Hidden) { }\n}\nfn main(): void { }\n", "Hidden"],
    ["a struct in a test block", 'fn main(): void { }\ntest "t" {\n    let h = Hidden { y: 1 };\n}\n', "Hidden"],
    ["a struct given methods", "impl Hidden { fn y2(&self): i32 { return self.y; } }\nfn main(): void { }\n", "Hidden"],
  ];

  for (const [what, body, name] of cases) {
    test(`a plain import cannot name ${what}`, () => {
      const err = loadError({ "mod.tide": MOD, "main.tide": `import "mod.tide";\n${body}` });
      expect(err.message).toContain(`Type '${name}' in 'mod.tide' is private; mark it 'pub' to export`);
    });
  }

  test("an aliased import cannot name a private type either", () => {
    const err = loadError({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nfn main(): void {\n    let h = Hidden { y: 1 };\n}\n`,
    });
    expect(err.message).toContain("Type 'Hidden' in 'mod.tide' is private");
  });

  test("a pub type can be named, and a private one can be held without naming it", () => {
    const entry = writeFiles({
      "mod.tide": `${MOD}pub fn hide(): Hidden { return Hidden { y: 5 }; }\n`,
      "main.tide": `import "mod.tide";\nfn main(): void {\n    let p: P = P { x: 1 };\n    let h = hide();\n    println(p.x + h.y);\n}\n`,
    });
    compileTideFile(entry);
  });

  test("a module that marks nothing pub exports all its types", () => {
    const entry = writeFiles({
      "open.tide": "struct Open { v: i32; }\nfn mk(): Open { return Open { v: 1 }; }\n",
      "main.tide": `import "open.tide";\nfn main(): void {\n    let o: Open = mk();\n    println(o.v);\n}\n`,
    });
    compileTideFile(entry);
  });
});

describe("Private names are checked in test blocks and isolate handlers", () => {
  test("a test block cannot call a private function of a plain import", () => {
    const err = loadError({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide";\nfn main(): void { }\ntest "private" {\n    let v = hidden();\n}\n`,
    });
    expect(err.message).toContain("Symbol 'hidden' in 'mod.tide' is private");
  });

  test("an isolate handler cannot call a private function of a plain import", () => {
    const err = loadError({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide";\nisolate W {\n    on (v: i32) { println(hidden()); }\n}\nfn main(): void { }\n`,
    });
    expect(err.message).toContain("Symbol 'hidden' in 'mod.tide' is private");
  });

  test("an isolate handler cannot reach a private function through an alias", () => {
    const err = loadError({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nisolate W {\n    on_timer (t) { println(m.hidden()); }\n}\nfn main(): void { }\n`,
    });
    expect(err.message).toContain("Symbol 'hidden' in 'mod.tide' is private");
  });

  test("a test block cannot reach a private function through an alias", () => {
    const err = loadError({
      "mod.tide": MOD,
      "main.tide": `import "mod.tide" as m;\nfn main(): void { }\ntest "private" {\n    let v = m.hidden();\n}\n`,
    });
    expect(err.message).toContain("Symbol 'hidden' in 'mod.tide' is private");
  });

  test("a struct field default cannot use a private constant", () => {
    const err = loadError({
      "mod.tide": `${MOD}const INNER: i32 = 1;\n`,
      "main.tide": `import "mod.tide";\nstruct Cfg { v: i32 = INNER; }\nfn main(): void { }\n`,
    });
    expect(err.message).toContain("Symbol 'INNER' in 'mod.tide' is private");
  });
});
