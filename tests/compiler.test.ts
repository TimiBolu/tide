import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execSync } from "node:child_process";
import {
  compileTide,
  compileTideFile,
  emitOdin,
  formatDiagnostic,
  formatTideSource,
  interpretProgram,
  LoadError,
  MultiVerificationError,
  runProgramTests,
  runTide,
  runTideFile,
  runTideTestsFile,
  RuntimeError,
  verifyProgram,
  verifyProgramCollect,
  VerificationError,
  type Program,
} from "../src/index";

function expectInvariant(source: string, code: string): void {
  let caught: unknown;
  try {
    compileTide(source);
  } catch (err) {
    caught = err;
  }
  if (caught instanceof MultiVerificationError) {
    expect(caught.errors.some((e) => e.invariant === code)).toBe(true);
  } else {
    expect(caught).toBeInstanceOf(VerificationError);
    expect((caught as VerificationError).invariant).toBe(code);
  }
}

function resolveOdinBin(): string | undefined {
  const candidates = [
    "odin",
    path.join(process.env.HOME ?? "", ".local/bin/odin"),
  ];
  for (const bin of candidates) {
    try {
      execSync(`"${bin}" version`, { stdio: "pipe" });
      return bin;
    } catch {
      // try next
    }
  }
  return undefined;
}

const ODIN_BIN = resolveOdinBin();
const TIDE_RUNTIME_DIR = path.resolve(import.meta.dir, "../runtime");
const ODIN_COLLECTION_FLAG = `-collection:tide="${TIDE_RUNTIME_DIR}"`;

function checkOdinOracle(odinCode: string, tag: string): void {
  if (!ODIN_BIN) return;
  const outPath = `/tmp/tide_oracle_${tag}.odin`;
  fs.writeFileSync(outPath, odinCode, "utf8");
  execSync(`"${ODIN_BIN}" check "${outPath}" -file ${ODIN_COLLECTION_FLAG}`, { stdio: "pipe" });
}

// ============================================================================
// 1. End-to-End Valid Programs
// ============================================================================

describe("Valid Programs & Odin Lowering", () => {
  test("compiles examples/game.tide cleanly", () => {
    const gameSrc = fs.readFileSync(
      path.resolve(import.meta.dir, "../examples/game.tide"),
      "utf8"
    );
    const { odin } = compileTide(gameSrc);

    expect(odin).toContain('import "core:mem"');
    expect(odin).not.toContain('import "core:fmt"');
    expect(odin).toContain("Entity :: struct {");
    expect(odin).toContain("move_all :: proc(entities: ^[]Entity, dx: i32, dy: i32) {");
    expect(odin).toContain("for (i < i32(len(entities^))) {");
    expect(odin).toContain("entities^[i].x = (entities^[i].x + dx)");
    expect(odin).toContain("scratch: mem.Arena");
    expect(odin).toContain("batch: []Entity = make([]Entity, 100, scratch_alloc)");
    expect(odin).toContain("move_all(&batch, 5, -2)");
    expect(odin).toContain("tide_main :: proc() -> i32 {");
    expect(odin).toContain("main :: proc() {\n    _ = tide_main()\n}");

    checkOdinOracle(odin, "game");
  });

  test("compiles examples/systems.tide showcase cleanly", () => {
    const sysSrc = fs.readFileSync(
      path.resolve(import.meta.dir, "../examples/systems.tide"),
      "utf8"
    );
    const { odin } = compileTide(sysSrc);

    expect(odin).toContain('import "core:mem"');
    expect(odin).toContain('import "core:fmt"');
    expect(odin).toContain("MAX_SAMPLES: i32 : 4");
    expect(odin).toContain("Mode :: enum {");
    expect(odin).toContain("ParseResult_Ok :: struct { value: i32 }");
    expect(odin).toContain("ParseResult_Empty :: struct {}");
    expect(odin).toContain("ParseResult :: union { ParseResult_Ok, ParseResult_Err, ParseResult_Empty }");
    expect(odin).toContain('abs :: proc "c" (x: i32) -> i32 ---');
    expect(odin).toContain("for i: i32 = 0; (i < i32(len(nums^))); i += 1 {");
    expect(odin).toContain("continue");
    expect(odin).toContain("break");
    expect(odin).toContain("switch _m in res {");
    expect(odin).toContain("case ParseResult_Ok:");
    expect(odin).toContain("val := _m.value");
    expect(odin).toContain("samples[0:3]");
    expect(odin).toContain("((255 & 15) ~ 5)"); // XOR lowered to Odin '~'
    expect(odin).toContain("f32(total)");
    expect(odin).toContain("frame_buf: [8192]u8");
    expect(odin).toContain("fmt.println(");

    checkOdinOracle(odin, "systems");
  });

  test("allows multiple shared borrows of the same variable in one call", () => {
    const src = `
      struct Vec2 { x: i32; y: i32; }
      fn dot(a: &Vec2, b: &Vec2): i32 {
        return a.x * b.x + a.y * b.y;
      }
      fn main(): void {
        let v: Vec2 = Vec2 { x: 3, y: 4 };
        let mag2: i32 = dot(&v, &v);
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).not.toContain('import "core:mem"');
    expect(odin).toContain("dot(&v, &v)");
    expect(odin).toContain("main :: proc() {");
    checkOdinOracle(odin, "shared_borrows");
  });

  test("forwards ref parameter cleanly without double-taking address", () => {
    const src = `
      struct Counter { val: i32; }
      fn bump(c: &mut Counter): void {
        c.val += 1;
      }
      fn bump_twice(c: &mut Counter): void {
        bump(&mut c);
        bump(&mut c);
      }
      fn main(): void {
        var c: Counter = Counter { val: 0 };
        bump_twice(&mut c);
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).toContain("c.val += 1");
    expect(odin).toContain("bump(c)");
    expect(odin).toContain("bump_twice(&c)");
    checkOdinOracle(odin, "forward_ref");
  });

  test("allows inner arena slice to reference outer arena slice without escaping", () => {
    const src = `
      fn main(): void {
        arena outer {
          var a: i32[] = alloc(outer, i32, 8);
          arena inner {
            var b: i32[] = a;
            b[0] = 42;
            a = b;
          }
        }
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).toContain("outer_alloc");
    expect(odin).toContain("inner_alloc");
    checkOdinOracle(odin, "nested_arena_valid");
  });

  test("supports fixed-size arrays inside structs and as return values", () => {
    const src = `
      struct Matrix2 { rows: [2][2]f32; }
      fn identity(): Matrix2 {
        return Matrix2 { rows: [[1.0, 0.0], [0.0, 1.0]] };
      }
      fn main(): void {
        let m: Matrix2 = identity();
        let n: i32 = m.rows.len;
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).toContain("rows: [2][2]f32,");
    checkOdinOracle(odin, "fixed_array_struct");
  });

  test("supports match with default arm and union duplicate payload types", () => {
    const src = `
      union Either { Left: i32; Right: i32; }
      fn unwrap(e: Either): i32 {
        match (e) {
          case Left(x) { return x; }
          default { return 0; }
        }
      }
      fn main(): void {
        let v: i32 = unwrap(Either.Right(99));
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).toContain("Either_Left :: struct { value: i32 }");
    expect(odin).toContain("Either_Right :: struct { value: i32 }");
    expect(odin).toContain("Either(Either_Right{value = 99})");
    expect(odin).toContain("case:");
    checkOdinOracle(odin, "union_dup_payload");
  });
});

// ============================================================================
// 2. Static Safety Invariant Rejection Tests (INV-1 through INV-5)
// ============================================================================

describe("Static Safety Invariants", () => {
  test("INV-1: rejects slices inside struct fields", () => {
    expectInvariant(
      `
      struct Bad { items: i32[]; }
      fn main(): void {}
      `,
      "INV-1"
    );
  });

  test("INV-1: rejects slices inside union variants", () => {
    expectInvariant(
      `
      union Bad { Slice: i32[]; None; }
      fn main(): void {}
      `,
      "INV-1"
    );
  });

  test("INV-1: rejects returning a slice from a function", () => {
    expectInvariant(
      `
      fn leak(): i32[] {
        arena a {
          var s: i32[] = alloc(a, i32, 4);
          return s;
        }
      }
      `,
      "INV-1"
    );
  });

  test("INV-1: rejects storing a borrow expression in a local variable", () => {
    expectInvariant(
      `
      fn main(): void {
        var x: i32 = 10;
        let r: i32 = &x;
      }
      `,
      "INV-1"
    );
  });

  test("INV-1: rejects copying out of a borrowed reference parameter", () => {
    expectInvariant(
      `
      fn bad(x: &i32): i32 {
        let copy: i32 = x;
        return copy;
      }
      `,
      "INV-1"
    );
  });

  test("INV-2: rejects assigning to a 'let' variable or 'const'", () => {
    expectInvariant(
      `
      fn main(): void {
        let x: i32 = 10;
        x = 20;
      }
      `,
      "INV-2"
    );
    expectInvariant(
      `
      const LIMIT: i32 = 10;
      fn main(): void {
        LIMIT = 20;
      }
      `,
      "INV-2"
    );
  });

  test("INV-2: rejects mutating a match binding", () => {
    expectInvariant(
      `
      union Opt { Some: i32; None; }
      fn main(): void {
        let o: Opt = Opt.Some(5);
        match (o) {
          case Some(v) { v = 6; }
          case None {}
        }
      }
      `,
      "INV-2"
    );
  });

  test("INV-2: rejects mutating a field of a '&T' parameter", () => {
    expectInvariant(
      `
      struct Point { x: i32; }
      fn bad(p: &Point): void {
        p.x += 5;
      }
      `,
      "INV-2"
    );
  });

  test("INV-2: rejects '&mut' borrow of an immutable 'let' variable", () => {
    expectInvariant(
      `
      fn inc(x: &mut i32): void {
        x = 1;
      }
      fn main(): void {
        let a: i32 = 0;
        inc(&mut a);
      }
      `,
      "INV-2"
    );
  });

  test("INV-3: rejects aliasing '&x' and '&mut x' in the same call", () => {
    expectInvariant(
      `
      fn alias(a: &i32, b: &mut i32): void {}
      fn main(): void {
        var x: i32 = 5;
        alias(&x, &mut x);
      }
      `,
      "INV-3"
    );
  });

  test("INV-3: rejects double '&mut x' in the same call", () => {
    expectInvariant(
      `
      fn swap(a: &mut i32, b: &mut i32): void {}
      fn main(): void {
        var x: i32 = 5;
        swap(&mut x, &mut x);
      }
      `,
      "INV-3"
    );
  });

  test("INV-4: rejects assigning inner arena slice to outer arena slice variable", () => {
    expectInvariant(
      `
      fn main(): void {
        arena outer {
          var s: i32[] = alloc(outer, i32, 4);
          arena inner {
            var tmp: i32[] = alloc(inner, i32, 4);
            s = tmp;
          }
        }
      }
      `,
      "INV-4"
    );
  });

  test("INV-4: rejects indirect escape through re-assigned inner variable", () => {
    expectInvariant(
      `
      fn main(): void {
        arena outer {
          var s: i32[] = alloc(outer, i32, 4);
          arena inner {
            var alias: i32[] = s;
            alias = alloc(inner, i32, 2);
            s = alias;
          }
        }
      }
      `,
      "INV-4"
    );
  });

  test("INV-4: rejects escaping arena slice into '&mut T[]' parameter", () => {
    expectInvariant(
      `
      fn try_escape(out: &mut i32[]): void {
        arena local {
          var buf: i32[] = alloc(local, i32, 8);
          out = buf;
        }
      }
      `,
      "INV-4"
    );
  });

  test("INV-4: rejects stack-array sub-slice escaping its lexical block", () => {
    expectInvariant(
      `
      fn main(): void {
        arena a {
          var outer: i32[] = alloc(a, i32, 4);
          if (true) {
            var local_arr: [4]i32 = [1, 2, 3, 4];
            outer = local_arr[0..2];
          }
        }
      }
      `,
      "INV-4"
    );
  });

  test("INV-5: rejects struct initializer with missing non-Option union field", () => {
    expectInvariant(
      `
      union Mode { Fast; Safe; }
      struct Config { retries: i32; mode: Mode; }
      fn main(): void {
        let c: Config = Config { retries: 3 };
      }
      `,
      "INV-5"
    );
  });

  test("INV-5: rejects non-exhaustive match on union and enum", () => {
    expectInvariant(
      `
      union Res { Ok: i32; Err: u8; }
      fn main(): void {
        let r: Res = Res.Ok(1);
        match (r) {
          case Ok(v) {}
        }
      }
      `,
      "INV-5"
    );
    expectInvariant(
      `
      enum Dir { Up, Down, Left }
      fn main(): void {
        let d: Dir = Dir.Up;
        match (d) {
          case Up {}
          case Down {}
        }
      }
      `,
      "INV-5"
    );
  });

  test("INV-5: rejects break/continue outside loops", () => {
    expectInvariant(
      `
      fn main(): void {
        break;
      }
      `,
      "INV-5"
    );
    expectInvariant(
      `
      fn main(): void {
        continue;
      }
      `,
      "INV-5"
    );
  });

  test("INV-5: rejects non-void function missing return on a control-flow path", () => {
    expectInvariant(
      `
      fn maybe(flag: bool): i32 {
        if (flag) {
          return 1;
        }
      }
      `,
      "INV-5"
    );
  });

  test("TYPE: rejects implicit lossy numeric conversion without 'as'", () => {
    expectInvariant(
      `
      fn main(): void {
        let big: i32 = 100;
        let small: u8 = big;
      }
      `,
      "TYPE"
    );
  });
});

// ============================================================================
// 3. Property-Based Fuzzer (Deterministic PRNG)
// ============================================================================

describe("Property-Based Fuzzing", () => {
  function makeRng(seed: number) {
    let s = seed >>> 0;
    return () => {
      s = (1664525 * s + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  }

  test("soundness: 200 randomly generated valid ASTs verify and emit clean Odin", () => {
    const rand = makeRng(0x71de0001);

    for (let i = 0; i < 200; i++) {
      const useArena = rand() > 0.35;
      const numVars = 1 + Math.floor(rand() * 3);
      const body: Program["functions"][number]["body"] = [];

      for (let v = 0; v < numVars; v++) {
        body.push({
          kind: "var",
          mutable: rand() > 0.5,
          name: `v${v}`,
          type: { kind: "prim", name: "i32" },
          init: { kind: "int", value: Math.floor(rand() * 100) },
        });
      }

      if (useArena) {
        const count = 1 + Math.floor(rand() * 16);
        body.push({
          kind: "arena",
          name: "scratch",
          sizeBytes: 4096 * (1 + Math.floor(rand() * 4)),
          body: [
            {
              kind: "var",
              mutable: true,
              name: "arr",
              type: { kind: "slice", elem: { kind: "prim", name: "i32" } },
              init: {
                kind: "alloc",
                arena: "scratch",
                elemType: { kind: "prim", name: "i32" },
                count: { kind: "int", value: count },
              },
            },
            {
              kind: "assign",
              target: {
                kind: "index",
                target: { kind: "var", name: "arr" },
                index: { kind: "int", value: 0 },
              },
              value: { kind: "var", name: "v0" },
            },
          ],
        });
      }

      const prog: Program = {
        structs: [],
        functions: [
          {
            name: "main",
            params: [],
            returnType: { kind: "void" },
            body,
          },
        ],
      };

      expect(() => verifyProgram(prog)).not.toThrow();
      const odin = emitOdin(prog);
      expect(odin).toContain("package main");
      expect(odin).toContain("main :: proc()");
    }
  });

  test("completeness: 200 randomly injected invariant violations are always rejected", () => {
    const rand = makeRng(0x71de0002);

    for (let i = 0; i < 200; i++) {
      const kind = i % 4;

      if (kind === 0) {
        const prog: Program = {
          structs: [],
          functions: [
            {
              name: "main",
              params: [],
              returnType: { kind: "void" },
              body: [
                {
                  kind: "var",
                  mutable: false,
                  name: "x",
                  type: { kind: "prim", name: "i32" },
                  init: { kind: "int", value: Math.floor(rand() * 50) },
                },
                {
                  kind: "assign",
                  target: { kind: "var", name: "x" },
                  value: { kind: "int", value: Math.floor(rand() * 50) },
                },
              ],
            },
          ],
        };
        expect(() => verifyProgram(prog)).toThrow(/INV-2/);
      } else if (kind === 1) {
        const prog: Program = {
          structs: [],
          functions: [
            {
              name: "f",
              params: [
                { name: "a", type: { kind: "ref", mut: false, type: { kind: "prim", name: "i32" } } },
                { name: "b", type: { kind: "ref", mut: true, type: { kind: "prim", name: "i32" } } },
              ],
              returnType: { kind: "void" },
              body: [],
            },
            {
              name: "main",
              params: [],
              returnType: { kind: "void" },
              body: [
                {
                  kind: "var",
                  mutable: true,
                  name: "x",
                  type: { kind: "prim", name: "i32" },
                  init: { kind: "int", value: Math.floor(rand() * 50) },
                },
                {
                  kind: "expr",
                  expr: {
                    kind: "call",
                    func: "f",
                    args: [
                      { kind: "borrow", mut: false, target: { kind: "var", name: "x" } },
                      { kind: "borrow", mut: true, target: { kind: "var", name: "x" } },
                    ],
                  },
                },
              ],
            },
          ],
        };
        expect(() => verifyProgram(prog)).toThrow(/INV-3/);
      } else if (kind === 2) {
        const prog: Program = {
          structs: [],
          functions: [
            {
              name: "main",
              params: [],
              returnType: { kind: "void" },
              body: [
                {
                  kind: "arena",
                  name: "outer",
                  body: [
                    {
                      kind: "var",
                      mutable: true,
                      name: "out",
                      type: { kind: "slice", elem: { kind: "prim", name: "i32" } },
                      init: {
                        kind: "alloc",
                        arena: "outer",
                        elemType: { kind: "prim", name: "i32" },
                        count: { kind: "int", value: 4 },
                      },
                    },
                    {
                      kind: "arena",
                      name: "inner",
                      body: [
                        {
                          kind: "assign",
                          target: { kind: "var", name: "out" },
                          value: {
                            kind: "alloc",
                            arena: "inner",
                            elemType: { kind: "prim", name: "i32" },
                            count: { kind: "int", value: 2 },
                          },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        };
        expect(() => verifyProgram(prog)).toThrow(/INV-4/);
      } else {
        // Inject INV-5: non-exhaustive match
        const prog: Program = {
          structs: [],
          unions: [
            {
              name: "U",
              variants: [
                { name: "A", payload: { kind: "prim", name: "i32" } },
                { name: "B" },
              ],
            },
          ],
          functions: [
            {
              name: "main",
              params: [],
              returnType: { kind: "void" },
              body: [
                {
                  kind: "var",
                  mutable: false,
                  name: "u",
                  type: { kind: "named", name: "U" },
                  init: { kind: "field", target: { kind: "var", name: "U" }, field: "B" },
                },
                {
                  kind: "match",
                  subject: { kind: "var", name: "u" },
                  arms: [{ kind: "case", variant: "A", binding: "x", body: [] }],
                },
              ],
            },
          ],
        };
        expect(() => verifyProgram(prog)).toThrow(/INV-5/);
      }
    }
  });
});

// ============================================================================
// 4. Type Aliases, Defer, Multi-File Modules & Reference Interpreter
// ============================================================================

describe("Type Aliases, Defer & Modules", () => {
  test("supports type aliases and lowers them to Odin", () => {
    const src = `
      type EntityId = u64;
      type PlayerId = EntityId;
      struct Record { id: PlayerId; score: i32; }
      fn make_record(id: PlayerId, score: i32): Record {
        return Record { id: id, score: score };
      }
      fn main(): i32 {
        let r: Record = make_record(42, 100);
        println(r.id, r.score);
        return 0;
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).toContain("EntityId :: u64");
    expect(odin).toContain("PlayerId :: EntityId");
    const res = runTide(src);
    expect(res.stdout).toBe("42 100\n");
    expect(res.exitValue).toBe(0);
    checkOdinOracle(odin, "type_alias");
  });

  test("INV-1: rejects type alias to a slice", () => {
    expectInvariant(
      `
      type BadSlice = i32[];
      fn main(): void {}
      `,
      "INV-1"
    );
  });

  test("TYPE: rejects cyclic type aliases", () => {
    expectInvariant(
      `
      type A = B;
      type B = A;
      fn main(): void {}
      `,
      "TYPE"
    );
  });

  test("executes defer statements in LIFO order including on early return", () => {
    const src = `
      fn work(early: bool): i32 {
        defer println("first-registered");
        defer {
          println("second-registered");
        }
        if (early) {
          println("early-return");
          return 7;
        }
        println("normal-end");
        return 0;
      }
      fn main(): i32 {
        return work(true);
      }
    `;
    const { odin } = compileTide(src);
    expect(odin).toContain("defer {");
    const res = runTide(src);
    expect(res.exitValue).toBe(7);
    expect(res.stdout).toBe("early-return\nsecond-registered\nfirst-registered\n");
    checkOdinOracle(odin, "defer_lifo");
  });

  test("INV-5: rejects return/break/continue inside defer", () => {
    expectInvariant(
      `
      fn main(): void {
        defer { return; }
      }
      `,
      "INV-5"
    );
    expectInvariant(
      `
      fn main(): void {
        while (true) {
          defer { break; }
        }
      }
      `,
      "INV-5"
    );
  });

  test("loads, verifies, compiles, and runs multi-file examples/app/main.tide", () => {
    const entry = path.resolve(import.meta.dir, "../examples/app/main.tide");
    const { odin } = compileTideFile(entry);
    expect(odin).toContain("Scalar :: i32");
    expect(odin).toContain("Vec2i :: struct {");
    expect(odin).toContain("defer {");

    const res = runTideFile(entry);
    expect(res.exitValue).toBe(0);
    expect(res.stdout).toBe("sum: 15 17\ncleanup: closing\ncleanup: done\n");
    checkOdinOracle(odin, "multifile_app");
  });

  test("detects circular imports cleanly with LoadError", () => {
    const tmpDir = "/tmp/tide_cycle_test";
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(`${tmpDir}/a.tide`, 'import "b.tide";\nfn fa(): void {}\n');
    fs.writeFileSync(`${tmpDir}/b.tide`, 'import "a.tide";\nfn fb(): void {}\n');
    expect(() => compileTideFile(`${tmpDir}/a.tide`)).toThrow(LoadError);
  });
});

describe("Reference Interpreter & Differential Verification", () => {
  test("executes examples/game.tide and examples/systems.tide cleanly", () => {
    const gameRes = runTideFile(path.resolve(import.meta.dir, "../examples/game.tide"));
    expect(gameRes.exitValue).toBe(0);

    const sysRes = runTideFile(path.resolve(import.meta.dir, "../examples/systems.tide"));
    expect(sysRes.exitValue).toBe(0);
    expect(sysRes.stdout).toContain("Result: 25 Scaled: 75 Mask: 10");
    expect(sysRes.stdout).toContain("Sub-slice len: 4");
  });

  test("mutates caller state through &mut references and preserves value semantics on copy", () => {
    const src = `
      struct Box { v: i32; }
      fn bump(b: &mut Box, delta: i32): void {
        b.v += delta;
      }
      fn no_effect(b: Box): void {
        let x: i32 = b.v + 100;
      }
      fn main(): i32 {
        var b: Box = Box { v: 10 };
        bump(&mut b, 5);
        no_effect(b);
        return b.v;
      }
    `;
    const res = runTide(src);
    expect(res.exitValue).toBe(15);
  });

  test("enforces runtime slice bounds checking in interpreter", () => {
    const src = `
      fn main(): void {
        arena a {
          var s: i32[] = alloc(a, i32, 3);
          s[5] = 1;
        }
      }
    `;
    expect(() => runTide(src)).toThrow(RuntimeError);
  });

  test("differential check: interpreter matches compiled Odin binary when Odin is installed", () => {
    const src = `
      fn fib(n: i32): i32 {
        if (n <= 1) { return n; }
        return fib(n - 1) + fib(n - 2);
      }
      fn main(): void {
        println(fib(10));
      }
    `;
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("55\n");

    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_diff_fib.odin";
      const outBin = "/tmp/tide_diff_fib_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("Odin stdlib interop: std/math and std/strings compile natively and match interpreter", () => {
    const entry = path.resolve(import.meta.dir, "../examples/stdlib.tide");
    const { ast, odin } = compileTideFile(entry);

    expect(odin).toContain('import _tide_core_math "core:math"');
    expect(odin).toContain('import _tide_core_strings "core:strings"');
    expect(odin).toContain("_tide_core_math.sqrt_f64(81.0)");
    expect(odin).toContain('_tide_core_strings.contains("hello tide language", "tide")');

    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("sqrt: 9 clamp: 100\ncontains: true index: 6 count: 2\n");

    checkOdinOracle(odin, "stdlib");

    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_diff_stdlib.odin";
      const outBin = "/tmp/tide_diff_stdlib_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("rich diagnostics format source line and caret pointer cleanly", () => {
    const src = "fn main(): void {\n    let x: i32 = 10;\n    x = 20;\n}\n";
    let caught: unknown;
    try {
      compileTide(src);
    } catch (e) {
      caught = e;
    }
    const formatted = formatDiagnostic(caught, src, "bad.tide");
    expect(formatted).toContain("error[INV-2]:");
    expect(formatted).toContain("--> bad.tide:3:5");
    expect(formatted).toContain("3 |     x = 20;");
    expect(formatted).toContain("^");
  });

  test("module namespacing: import as alias prevents symbol collisions across modules", () => {
    const tmpDir = "/tmp/tide_ns_test";
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(
      `${tmpDir}/alpha.tide`,
      `const FACTOR: i32 = 2;\nfn compute(x: i32): i32 { return x * FACTOR; }\n`
    );
    fs.writeFileSync(
      `${tmpDir}/beta.tide`,
      `const FACTOR: i32 = 10;\nfn compute(x: i32): i32 { return x + FACTOR; }\n`
    );
    fs.writeFileSync(
      `${tmpDir}/main.tide`,
      `import "alpha.tide" as a;\nimport "beta.tide" as b;\nfn main(): void {\n  println(a.compute(5), b.compute(5), a.FACTOR + b.FACTOR);\n}\n`
    );

    const { ast, odin } = compileTideFile(`${tmpDir}/main.tide`);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("10 15 12\n");

    checkOdinOracle(odin, "namespaced_modules");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_diff_ns.odin";
      const outBin = "/tmp/tide_diff_ns_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("differential fuzzer: 10 randomized programs match between interpreter and native Odin binary", () => {
    let seed = 0x71de9999;
    const rand = () => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let i = 0; i < 10; i++) {
      const a = 1 + Math.floor(rand() * 20);
      const b = 1 + Math.floor(rand() * 15);
      const n = 2 + Math.floor(rand() * 6);
      const src = `
        struct Acc { total: i32; }
        fn step(acc: &mut Acc, v: i32): void {
          acc.total += v;
        }
        fn main(): void {
          var acc: Acc = Acc { total: ${a} };
          arena scratch(4096) {
            var arr: i32[] = alloc(scratch, i32, ${n});
            for (var k: i32 = 0; k < arr.len; k += 1) {
              arr[k] = k * ${b} + ${a};
              step(&mut acc, arr[k]);
            }
          }
          println(acc.total);
        }
      `;
      const { ast, odin } = compileTide(src);
      const interp = interpretProgram(ast);
      expect(interp.stdout.trim().length).toBeGreaterThan(0);

      if (ODIN_BIN) {
        const outOdin = `/tmp/tide_fuzz_diff_${i}.odin`;
        const outBin = `/tmp/tide_fuzz_diff_${i}_bin`;
        fs.writeFileSync(outOdin, odin, "utf8");
        execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
        const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
        expect(odinStdout).toBe(interp.stdout);
      }
    }
  }, 60_000);
});

// ============================================================================
// 5. Language-Complete Core (Chars, String Views, Primitive Match,
//    Function Pointers, Arena Parameters, Full Bitwise Compound Ops)
// ============================================================================

describe("Language-Complete Core", () => {
  test("char literals, string indexing, string slicing, and primitive match work natively", () => {
    const src = `
      fn count_words(s: string): i32 {
        var words: i32 = 0;
        var in_word: bool = false;
        for (var i: i32 = 0; i < s.len; i += 1) {
          let ch: u8 = s[i];
          match (ch) {
            case ' ' {
              in_word = false;
            }
            case '\\n' {
              in_word = false;
            }
            default {
              if (!in_word) {
                words += 1;
                in_word = true;
              }
            }
          }
        }
        return words;
      }

      fn main(): void {
        let text: string = "hello tide\\nworld";
        let first: string = text[0..5];
        println(first, count_words(text));
      }
    `;
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("hello 3\n");

    checkOdinOracle(odin, "v11_strings_match");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_v11_strings.odin";
      const outBin = "/tmp/tide_v11_strings_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("INV-5: rejects non-exhaustive primitive match without default", () => {
    expectInvariant(
      `
      fn main(): void {
        let x: i32 = 1;
        match (x) {
          case 1 {}
          case 2 {}
        }
      }
      `,
      "INV-5"
    );
  });

  test("pure C fn pointers (fn(T1, T2): R) work in interpreter and native Odin", () => {
    const src = `
      fn add(a: i32, b: i32): i32 { return a + b; }
      fn mul(a: i32, b: i32): i32 { return a * b; }

      fn apply(x: i32, y: i32, op: fn(i32, i32): i32): i32 {
        return op(x, y);
      }

      fn main(): void {
        let f: fn(i32, i32): i32 = mul;
        println(apply(3, 4, add), apply(3, 4, f));
      }
    `;
    const { ast, odin } = compileTide(src);
    expect(odin).toContain("op: proc(i32, i32) -> i32");
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("7 12\n");

    checkOdinOracle(odin, "v11_fn_ptr");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_v11_fnptr.odin";
      const outBin = "/tmp/tide_v11_fnptr_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("Arena parameters (&mut Arena) allow helpers to allocate safely and forbid escaping", () => {
    const src = `
      fn sum_squares(a: &mut Arena, n: i32): i32 {
        var buf: i32[] = alloc(a, i32, n);
        var total: i32 = 0;
        for (var i: i32 = 0; i < buf.len; i += 1) {
          buf[i] = i * i;
          total += buf[i];
        }
        return total;
      }

      fn main(): void {
        arena scratch(4096) {
          println(sum_squares(&mut scratch, 5));
        }
      }
    `;
    const { ast, odin } = compileTide(src);
    expect(odin).toContain("sum_squares :: proc(a: mem.Allocator, n: i32) -> i32");
    expect(odin).toContain("sum_squares(scratch_alloc, 5)");
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("30\n");

    checkOdinOracle(odin, "v11_arena_param");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_v11_arena.odin";
      const outBin = "/tmp/tide_v11_arena_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }

    // INV-4: slice allocated from &mut Arena cannot escape into &mut i32[] param
    expectInvariant(
      `
      fn bad_escape(a: &mut Arena, out: &mut i32[]): void {
        var buf: i32[] = alloc(a, i32, 4);
        out = buf;
      }
      `,
      "INV-4"
    );
  }, 15_000);

  test("bitwise compound assignments (%=, &=, |=, ^=, <<=, >>=) match between interpreter and Odin", () => {
    const src = `
      fn main(): void {
        var x: i32 = 15;
        x &= 6;
        x |= 8;
        x ^= 3;
        x <<= 2;
        x >>= 1;
        x %= 10;
        println(x);
      }
    `;
    const { ast, odin } = compileTide(src);
    expect(odin).toContain("x ~= 3");
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("6\n");

    checkOdinOracle(odin, "v11_bitwise_compound");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_v11_bitops.odin";
      const outBin = "/tmp/tide_v11_bitops_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("completeness proof: examples/calc_engine.tide compiles natively and matches interpreter", () => {
    const entry = path.resolve(import.meta.dir, "../examples/calc_engine.tide");
    const { ast, odin } = compileTideFile(entry);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toContain("(10 + 20) * 3 - 42 / 7 = 84");
    expect(interp.stdout).toContain("100 / (5 - 5) => ERROR: division by zero");
    expect(interp.stdout).toContain("[done] arena memory reclaimed in O(1)");

    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_v11_calc.odin";
      const outBin = "/tmp/tide_v11_calc_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);
});

// ============================================================================
// 6. Ergonomics — pub Visibility & Multi-Error Diagnostics
// ============================================================================

describe("pub Visibility & Multi-Error Diagnostics", () => {
  test("pub visibility allows exported symbols and rejects private symbols across modules", () => {
    const tmpDir = "/tmp/tide_pub_test";
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(
      `${tmpDir}/vault.tide`,
      `
      const SECRET_KEY: i32 = 999;
      pub const PUBLIC_ID: i32 = 42;
      fn internal_helper(x: i32): i32 { return x + SECRET_KEY; }
      pub fn public_api(x: i32): i32 { return internal_helper(x); }
      `
    );

    // Valid: only accesses `pub` symbols
    fs.writeFileSync(
      `${tmpDir}/ok.tide`,
      `import "vault.tide" as v;\nfn main(): i32 { return v.public_api(1) + v.PUBLIC_ID; }\n`
    );
    const okRes = runTideFile(`${tmpDir}/ok.tide`);
    expect(okRes.exitValue).toBe(1042);

    // Invalid: calls private function `internal_helper`
    fs.writeFileSync(
      `${tmpDir}/bad_fn.tide`,
      `import "vault.tide" as v;\nfn main(): i32 { return v.internal_helper(1); }\n`
    );
    expect(() => compileTideFile(`${tmpDir}/bad_fn.tide`)).toThrow(LoadError);

    // Invalid: accesses private const `SECRET_KEY`
    fs.writeFileSync(
      `${tmpDir}/bad_const.tide`,
      `import "vault.tide" as v;\nfn main(): i32 { return v.SECRET_KEY; }\n`
    );
    expect(() => compileTideFile(`${tmpDir}/bad_const.tide`)).toThrow(LoadError);
  });

  test("multi-error verification collects and formats all errors in a single pass", () => {
    const src = `
      fn f1(): void {
        let x: i32 = 10;
        x = 20;
      }
      fn f2(a: &i32, b: &mut i32): void {}
      fn main(): i32 {
        var y: i32 = 5;
        f2(&y, &mut y);
      }
    `;
    let caught: unknown;
    try {
      compileTide(src);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(MultiVerificationError);
    const multi = caught as MultiVerificationError;
    expect(multi.errors.length).toBe(3);
    expect(multi.errors.map((e) => e.invariant)).toEqual(["INV-2", "INV-3", "INV-5"]);

    const formatted = formatDiagnostic(multi, src, "multi.tide");
    expect(formatted).toContain("error[INV-2]:");
    expect(formatted).toContain("error[INV-3]:");
    expect(formatted).toContain("error[INV-5]:");
    expect(formatted).toContain("aborting due to 3 previous errors");
  });

  test("native JSON: json {}, json(struct/slice), and json_parse() match between interpreter and native Odin", () => {
    const src = `
      struct User {
        id: i32;
        name: string;
        active: bool;
      }

      fn main(): void {
        let u: User = json_parse(User, "{\\"id\\":7,\\"name\\":\\"Tide\\",\\"active\\":true}");
        let encoded_struct: string = json(u);
        let inline_obj: string = json {
          ok: true,
          meta: { version: 1, tag: "v1.2" },
          user: u,
        };
        println(encoded_struct);
        println(inline_obj);
      }
    `;
    const { ast, odin } = compileTide(src);
    expect(odin).toContain('import _tide_json "core:encoding/json"');
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe(
      `{"id":7,"name":"Tide","active":true}\n{"ok":true,"meta":{"version":1,"tag":"v1.2"},"user":{"id":7,"name":"Tide","active":true}}\n`
    );

    checkOdinOracle(odin, "native_json");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_native_json.odin";
      const outBin = "/tmp/tide_native_json_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("type inference on let/var and field/index borrows (&a.b, &mut a.b[i]) work natively", () => {
    const src = `
      struct Inner { val: i32; }
      struct Outer { items: [2]Inner; }

      fn bump(x: &mut Inner, delta: i32): void {
        x.val += delta;
      }
      fn read_val(x: &Inner): i32 {
        return x.val;
      }

      fn main(): void {
        var o = Outer { items: [Inner { val: 10 }, Inner { val: 20 }] };
        for (var i = 0; i < 2; i += 1) {
          bump(&mut o.items[i], 5);
        }
        let sum = read_val(&o.items[0]) + read_val(&o.items[1]);
        println(sum);
      }
    `;
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("40\n");

    checkOdinOracle(odin, "infer_field_borrow");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_infer_borrow.odin";
      const outBin = "/tmp/tide_infer_borrow_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }

    // INV-3: aliasing &o.items[0] and &mut o.items[1] on same root 'o' is still rejected
    expectInvariant(
      `
      struct Inner { val: i32; }
      struct Outer { a: Inner; b: Inner; }
      fn clash(x: &Inner, y: &mut Inner): void {}
      fn main(): void {
        var o = Outer { a: Inner { val: 1 }, b: Inner { val: 2 } };
        clash(&o.a, &mut o.b);
      }
      `,
      "INV-3"
    );
  }, 15_000);

  test("for..of loops and string interpolation match between interpreter and native Odin", () => {
    const src = `
      fn main(): void {
        let nums: [4]i32 = [10, 20, 30, 40];
        var sum = 0;
        for (let i, n of nums) {
          sum += n + i;
        }
        let name = "Tide";
        let msg = "lang=\${name}, sum=\${sum}";
        println(msg);
      }
    `;
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("lang=Tide, sum=106\n");

    checkOdinOracle(odin, "for_of_interp");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_for_of_interp.odin";
      const outBin = "/tmp/tide_for_of_interp_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinStdout = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinStdout).toBe(interp.stdout);
    }
  }, 15_000);

  test("tide fmt normalizes indentation while preserving comments", () => {
    const messy = `// Header comment\nfn main(): void {\nlet x = 10;\nif (x > 5) {\nprintln(x);\n}\n}\n`;
    const formatted = formatTideSource(messy);
    expect(formatted).toBe(
      `// Header comment\nfn main(): void {\n    let x = 10;\n    if x > 5 {\n        println(x);\n    }\n}\n`
    );
  });

  test("native test blocks and assert() built-in execute in isolation", () => {
    const src = `
      fn add(a: i32, b: i32): i32 {
        return a + b;
      }

      test "addition passes" {
        assert(add(2, 3) == 5, "2 + 3 should be 5");
      }

      test "intentional failure reports message" {
        assert(add(2, 2) == 5, "expected 5");
      }
    `;
    const { ast } = compileTide(src);
    const results = runProgramTests(ast);
    expect(results.length).toBe(2);
    expect(results[0]!.name).toBe("addition passes");
    expect(results[0]!.passed).toBe(true);
    expect(results[1]!.name).toBe("intentional failure reports message");
    expect(results[1]!.passed).toBe(false);
    expect(results[1]!.error).toContain("expected 5");

    // Also run the full examples/stdlib_test.tide suite
    const stdlibResults = runTideTestsFile(
      path.resolve(import.meta.dir, "../examples/stdlib_test.tide")
    );
    expect(stdlibResults.length).toBe(5);
    expect(stdlibResults.every((r) => r.passed)).toBe(true);
  });

  test("first-class isolates enforce INV-1 and run identically in interpreter and native Tina", () => {
    // INV-1: isolate fields cannot hold slices
    expectInvariant(
      `
      isolate BadIso {
        buf: i32[];
      }
      fn main(): void {}
      `,
      "INV-1"
    );

    // INV-1: cannot send a slice across isolate boundary
    expectInvariant(
      `
      isolate Sink {
        on (x: i32) {}
      }
      fn main(): void {
        arena a(128) {
          let target: i64 = 1;
          var s = alloc(a, i32, 4);
          send(target, s);
        }
      }
      `,
      "INV-1"
    );

    // TYPE: sending wrong message type to a typed Handle<Worker> is rejected at compile time
    expectInvariant(
      `
      union Job { Run: i32; }
      isolate Worker {
        on (j: Job) {}
      }
      isolate Boss {
        w: Handle<Worker>;
        init() {
          self.w = spawn(Worker);
          send(self.w, 123);
        }
      }
      fn main(): void {
        run_isolates(1, Boss);
      }
      `,
      "TYPE"
    );

    const isoPath = path.resolve(import.meta.dir, "../examples/isolates.tide");
    const interp = runTideFile(isoPath);
    expect(interp.stdout).toContain("Coordinator received 3 replies, final = 42");
    expect(interp.stdout).toContain("Timer fired (tag = 1), shutting down worker");
    expect(interp.stdout).toContain("Worker finished with total = 42");

    if (ODIN_BIN) {
      const { odin } = compileTideFile(isoPath);
      const outOdin = "/tmp/tide_first_class_isolates.odin";
      const outBin = "/tmp/tide_first_class_isolates_bin";
      const runtimeDir = path.resolve(import.meta.dir, "../runtime");
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(
        `"${ODIN_BIN}" build "${outOdin}" -file -collection:tide="${runtimeDir}" -out:"${outBin}"`,
        { stdio: "pipe" }
      );
      const nativeOut = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(nativeOut).toContain("Coordinator received 3 replies, final = 42");
      expect(nativeOut).toContain("Timer fired (tag = 1), shutting down worker");
      expect(nativeOut).toContain("Worker finished with total = 42");
    }
  }, 20_000);

  test("generics (structs, unions, functions, std/result) verify INV-1/INV-3 and match native Odin", () => {
    // Arity mismatch rejected
    expectInvariant(
      `
      struct Box<T> { val: T; }
      fn main(): void {
        let b = Box<i32, string> { val: 1 };
      }
      `,
      "TYPE"
    );

    // INV-3: aliasing &mut x, &mut x in generic swap_box<i32> is still caught!
    expectInvariant(
      `
      struct Box<T> { val: T; }
      fn swap_box<T>(a: &mut Box<T>, b: &mut Box<T>): void {
        let tmp = a.val;
        a.val = b.val;
        b.val = tmp;
      }
      fn main(): void {
        var x = Box<i32> { val: 1 };
        swap_box<i32>(&mut x, &mut x);
      }
      `,
      "INV-3"
    );

    // Run examples/generics_test.tide via tide test runner
    const genResults = runTideTestsFile(
      path.resolve(import.meta.dir, "../examples/generics_test.tide")
    );
    expect(genResults.length).toBe(5);
    expect(genResults.every((r) => r.passed)).toBe(true);

    // Differential check: generic structs + Result<T, E> + swap_box<T> compile natively to Odin and match interpreter
    const src = `
      struct Box<T> { val: T; }
      struct Pair<A, B> {
        first: A;
        second: B;
      }
      union Result<T, E> {
        Ok: T;
        Err: E;
      }
      fn swap_box<T>(a: &mut Box<T>, b: &mut Box<T>): void {
        let tmp = a.val;
        a.val = b.val;
        b.val = tmp;
      }
      fn main(): void {
        var a = Box<i32> { val: 10 };
        var b = Box<i32> { val: 32 };
        swap_box<i32>(&mut a, &mut b);
        let p = Pair<i32, string> { first: a.val + b.val, second: "ok" };
        let r = Result<Pair<i32, string>, string>.Ok(p);
        match (r) {
          case Ok(v) { println(v.first, v.second); }
          case Err(e) { println(e); }
        }
      }
    `;
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("42 ok\n");

    checkOdinOracle(odin, "generics_diff");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_generics_diff.odin";
      const outBin = "/tmp/tide_generics_diff_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinOut = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinOut).toBe(interp.stdout);
    }
  }, 20_000);

  test("parallel for and parallel { task ... } enforce INV-3 data-race freedom and match native multi-core Odin", () => {
    // INV-3: mutating outer scalar inside `parallel for` is a data race
    expectInvariant(
      `
      fn main(): void {
        let nums: [4]i32 = [1, 2, 3, 4];
        var sum = 0;
        parallel for (let i, n of nums) {
          sum += n;
        }
      }
      `,
      "INV-3"
    );

    // INV-3: conflicting &mut borrow across tasks in `parallel { ... }`
    expectInvariant(
      `
      struct Box { v: i32; }
      fn inc(b: &mut Box): void { b.v += 1; }
      fn main(): void {
        var b = Box { v: 0 };
        parallel {
          task inc(&mut b);
          task inc(&mut b);
        }
      }
      `,
      "INV-3"
    );

    // INV-3: read-write race (&mut + &) across tasks in `parallel { ... }`
    expectInvariant(
      `
      struct Box { v: i32; }
      fn inc(b: &mut Box): void { b.v += 1; }
      fn read(b: &Box): void { println(b.v); }
      fn main(): void {
        var b = Box { v: 0 };
        parallel {
          task inc(&mut b);
          task read(&b);
        }
      }
      `,
      "INV-3"
    );

    // INV-5: break inside `parallel for` is forbidden
    expectInvariant(
      `
      fn main(): void {
        var nums: [4]i32 = [1, 2, 3, 4];
        parallel for (let i, n of nums) {
          if (n == 2) { break; }
          nums[i] = n * 2;
        }
      }
      `,
      "INV-5"
    );

    // Differential check: parallel for + parallel tasks match identically between interpreter and native Odin
    const src = `
      struct Out { val: i32; }
      fn sum_half(arr: &i32[], lo: i32, hi: i32, out: &mut Out): void {
        var acc = 0;
        for (var i = lo; i < hi; i += 1) {
          acc += arr[i];
        }
        out.val = acc;
      }
      fn main(): void {
        arena a(4096) {
          var data = alloc(a, i32, 64);
          let factor = 3;
          parallel for (let i, x of data) {
            data[i] = (i + 1) * factor;
          }
          var left = Out { val: 0 };
          var right = Out { val: 0 };
          parallel {
            task sum_half(&data, 0, 32, &mut left);
            task sum_half(&data, 32, 64, &mut right);
          }
          println(left.val + right.val);
        }
      }
    `;
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("6240\n");

    checkOdinOracle(odin, "parallel_compute_diff");
    if (ODIN_BIN) {
      const outOdin = "/tmp/tide_parallel_compute_diff.odin";
      const outBin = "/tmp/tide_parallel_compute_diff_bin";
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
      const odinOut = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinOut).toBe(interp.stdout);
    }
  }, 20_000);
});

describe("Language Ergonomics", () => {
  const RUNTIME_DIR = path.resolve(import.meta.dir, "..", "runtime");

  function runDifferential(name: string, src: string, expectedStdout: string) {
    const { ast, odin } = compileTide(src);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe(expectedStdout);

    if (ODIN_BIN) {
      const outOdin = `/tmp/tide_v2_${name}.odin`;
      const outBin = `/tmp/tide_v2_${name}_bin`;
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(
        `"${ODIN_BIN}" build "${outOdin}" -file -collection:tide="${RUNTIME_DIR}" -out:"${outBin}"`,
        { stdio: "pipe" }
      );
      const odinOut = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinOut).toBe(expectedStdout);
    }
  }

  test("raw backtick strings, nested quotes in interpolation, and string + concatenation", () => {
    const src = `
      fn wrap(s: string): string {
        return "[" + s + "]";
      }
      fn main(): void {
        let raw = \`{"hello": "world", "escaped": \\n}\`;
        let multi = \`line1
line2\`;
        let interp = "id=\${wrap("abc")} ok";
        let joined = "a" + "-" + "b";
        println(raw);
        println(multi);
        println(interp);
        println(joined);
      }
    `;
    runDifferential(
      "strings",
      src,
      `{"hello": "world", "escaped": \\n}\nline1\nline2\nid=[abc] ok\na-b\n`
    );
  }, 20_000);

  test("? error propagation and inferred Ok/Err constructors", () => {
    const src = `
      union Result<T, E> {
        Ok: T;
        Err: E;
      }

      fn parse_pos(n: i32): Result<i32, string> {
        if (n <= 0) {
          return Err("must be positive");
        }
        return Ok(n * 2);
      }

      fn compute(a: i32, b: i32): Result<i32, string> {
        let x = parse_pos(a)?;
        let y = parse_pos(b)?;
        return Ok(x + y);
      }

      fn main(): void {
        match (compute(3, 4)) {
          case Ok(v) { println("ok=\${v}"); }
          case Err(e) { println("err=\${e}"); }
        }
        match (compute(3, -1)) {
          case Ok(v) { println("ok=\${v}"); }
          case Err(e) { println("err=\${e}"); }
        }
      }
    `;
    runDifferential("try_result", src, `ok=14\nerr=must be positive\n`);
  }, 20_000);

  test("first-class Json dot/index/coalesce access and built-in string methods", () => {
    const src = `
      fn main(): void {
        let raw = \`{"user":{"slug":"  My-App  ","age":29,"active":true},"items":[{"name":"alpha"},{"name":"beta"}]}\`;
        let doc = json_from(raw);
        let slug = doc.user.slug.trim().lower();
        let age = doc.user.age ?? 0;
        let missing_s = doc.user.missing ?? "anon";
        let missing_i = doc.user.missing_age ?? 42;
        let active = doc.user.active ?? false;
        let first = doc.items[0].name ?? "none";
        let count = doc.items.len;
        let has_user = doc.has("user");
        let valid = doc.is_valid();

        let s = "  Hello, Tide!  ";
        let t = s.trim();
        let up = t.upper();
        let has_tide = t.contains("Tide");
        let starts = t.starts_with("Hello");
        let ends = t.ends_with("!");
        let idx = t.index_of("Tide");
        let sub = t.slice(7, 11);
        let num = "123".parse_i64(-1);
        let bad = "nope".parse_i64(-1);

        println("\${slug}|\${age}|\${missing_s}|\${missing_i}|\${active}|\${first}|\${count}|\${has_user}|\${valid}");
        println("\${up}|\${has_tide}|\${starts}|\${ends}|\${idx}|\${sub}|\${num}|\${bad}");
      }
    `;
    runDifferential(
      "json_and_strings",
      src,
      `my-app|29|anon|42|true|alpha|2|true|true\nHELLO, TIDE!|true|true|true|7|Tide|123|-1\n`
    );
  }, 20_000);

  test("impl Struct methods, auto-reborrowing, and INV-2/INV-3 preservation", () => {
    const src = `
      struct Counter {
        value: i32 = 10;
      }

      impl Counter {
        fn add(&mut self, delta: i32): void {
          self.value += delta;
        }
        fn get(&self): i32 {
          return self.value;
        }
        fn bump_twice(&mut self): void {
          // Auto-reborrow &mut self into another &mut Counter call
          helper_inc(self, 3);
          self.add(2);
        }
      }

      fn helper_inc(c: &mut Counter, d: i32): void {
        c.value += d;
      }

      fn main(): void {
        var c = Counter {};
        c.bump_twice();
        println(c.get());
      }
    `;
    runDifferential("impl_reborrow", src, `15\n`);

    // INV-2: calling &mut self method on immutable let binding must be rejected
    expectInvariant(
      `
      struct Counter { value: i32 = 0; }
      impl Counter {
        fn inc(&mut self): void { self.value += 1; }
      }
      fn main(): void {
        let c = Counter {};
        c.inc();
      }
      `,
      "INV-2"
    );

    // INV-2: auto-reborrowing &T into &mut T must be rejected
    expectInvariant(
      `
      struct Counter { value: i32 = 0; }
      fn mut_it(c: &mut Counter): void { c.value += 1; }
      fn bad(c: &Counter): void { mut_it(c); }
      fn main(): void {
        let c = Counter {};
        bad(&c);
      }
      `,
      "INV-2"
    );
  }, 20_000);

  test("struct defaults, json_parse<T> defaults, shorthand {}, _ discard, and value match", () => {
    const src = `
      struct Config {
        host: string = "127.0.0.1";
        port: i32 = 8080;
        debug: bool = false;
      }

      fn side_effect(): i32 {
        return 99;
      }

      fn label(code: string): string {
        match (code) {
          case "ok" { return "green"; }
          case "warn" { return "yellow"; }
          default { return "red"; }
        }
      }

      fn main(): void {
        _ = side_effect();
        let port = 9090;
        let c1 = Config { port };
        let c2 = json_parse<Config>(\`{"host":"0.0.0.0"}\`);
        let host = c2.host;
        let j = json { host, port };
        println("\${c1.host}:\${c1.port}:\${c1.debug}");
        println("\${c2.host}:\${c2.port}:\${c2.debug}");
        println(j);
        println("\${label("ok")},\${label("warn")},\${label("err")}");
      }
    `;
    runDifferential(
      "defaults_shorthand_match",
      src,
      `127.0.0.1:9090:false\n0.0.0.0:8080:false\n{"host":"0.0.0.0","port":9090}\ngreen,yellow,red\n`
    );
  }, 20_000);

  test("@embed compiles file contents into string literal", () => {
    const tmpDir = "/tmp/tide_embed_test";
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "greeting.txt"), "Hello from @embed!", "utf8");
    const mainFile = path.join(tmpDir, "main.tide");
    fs.writeFileSync(
      mainFile,
      `fn main(): void {\n  let msg = @embed("greeting.txt");\n  println(msg);\n}\n`,
      "utf8"
    );
    const { ast, odin } = compileTideFile(mainFile);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe("Hello from @embed!\n");

    if (ODIN_BIN) {
      const outOdin = path.join(tmpDir, "main.odin");
      const outBin = path.join(tmpDir, "main_bin");
      fs.writeFileSync(outOdin, odin, "utf8");
      execSync(
        `"${ODIN_BIN}" build "${outOdin}" -file -collection:tide="${RUNTIME_DIR}" -out:"${outBin}"`,
        { stdio: "pipe" }
      );
      const odinOut = execSync(`"${outBin}"`, { encoding: "utf8" });
      expect(odinOut).toBe("Hello from @embed!\n");
    }
  }, 20_000);

  test("tagged template strings (oql`...`) auto-parameterize typed values in interpreter and native Odin", () => {
    const src = `
      struct Query {
        text: string;
        params: string;
      }

      fn oql(parts: string[], values: Json[]): Query {
        var q = "";
        var p = "{";
        for (var i: i32 = 0; i < parts.len; i += 1) {
          q = q + parts[i];
          if (i < values.len) {
            q = q + "\$p\${i}";
            if (i > 0) { p = p + ","; }
            p = p + \`"p\${i}":\${values[i].raw()}\`;
          }
        }
        p = p + "}";
        return Query { text: q, params: p };
      }

      fn main(): void {
        let env = "prod";
        let min_count: i64 = 5;
        let active = true;
        let q = oql\`incidents.where { .env == \${env} && .count >= \${min_count} && .active == \${active} }\`;
        println(q.text);
        println(q.params);
      }
    `;
    runDifferential(
      "tagged_template",
      src,
      `incidents.where { .env == $p0 && .count >= $p1 && .active == $p2 }\n{"p0":"prod","p1":5,"p2":true}\n`
    );
  }, 20_000);

  test("struct embedding (use Base;) promotes fields, defaults, and impl methods in interpreter and native Odin", () => {
    const src = `
      struct QueryBase {
        table: string = "";
        clause: string = "";
      }

      impl QueryBase {
        fn where(self, field: string, val: string): QueryBase {
          return QueryBase { table: self.table, clause: field + "=" + val };
        }
        fn render(self): string {
          return self.table + ":" + self.clause;
        }
      }

      struct EventsTable {
        use QueryBase;
        tag: string = "v2";
      }

      impl EventsTable {
        fn for_incident(self, id: string): QueryBase {
          return self.where("incident", id);
        }
      }

      fn main(): void {
        let events = EventsTable { table: "events" };
        let q1 = events.where("env", "prod").render();
        let q2 = events.for_incident("inc_1").render();
        println("\${events.table}|\${events.tag}|\${q1}|\${q2}");
      }
    `;
    runDifferential("struct_embed", src, `events|v2|events:env=prod|events:incident=inc_1\n`);
  }, 20_000);

  test("[N]T{} zero arrays, arena.alloc(), for..in ranges, match expr, and clamp() match natively", () => {
    const src = `
      struct Bucket {
        count: i32 = 0;
        sum: i64 = 0;
      }

      fn window_sec(w: string): i64 {
        let sec: i64 = match (w) {
          case "1h" => 3600,
          case "7d" => 604800,
          default => 86400
        };
        return sec;
      }

      fn main(): void {
        var buckets = [4]Bucket{};
        var total = 0;
        for (i in 0..4) {
          buckets[i].count = i + 1;
          buckets[i].sum = (i as i64) * 10;
          total += buckets[i].count;
        }
        var inc_sum = 0;
        for (k in 1..=4) {
          inc_sum += k;
        }
        arena scratch {
          var nums = scratch.alloc(i32, 3);
          nums[0] = clamp(-5, 0, 10);
          nums[1] = clamp(7, 0, 10);
          nums[2] = clamp(42, 0, 10);
          println("\${window_sec("1h")}|\${window_sec("24h")}|\${total}|\${inc_sum}|\${nums[0]},\${nums[1]},\${nums[2]}");
        }
      }
    `;
    runDifferential("ergo_sugars", src, `3600|86400|10|10|0,7,10\n`);
  }, 20_000);

  test("per-file Span diagnostics report the imported module file and snippet", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-span-"));
    try {
      const helperPath = path.join(dir, "helper.tide");
      const mainPath = path.join(dir, "main.tide");
      fs.writeFileSync(
        helperPath,
        `fn broken(): i32 {\n  let x: i32 = "not_an_int";\n  return x;\n}\n`
      );
      fs.writeFileSync(
        mainPath,
        `import "./helper.tide";\nfn main(): void {\n  println(broken());\n}\n`
      );
      let caught: unknown;
      try {
        compileTideFile(mainPath);
      } catch (e) {
        caught = e;
      }
      const err =
        caught instanceof MultiVerificationError
          ? caught.errors[0]!
          : (caught as VerificationError);
      expect(err).toBeInstanceOf(VerificationError);
      expect(err.span?.file).toBe(helperPath);
      expect(err.span?.line).toBe(2);
      const rendered = formatDiagnostic(err, fs.readFileSync(mainPath, "utf8"), mainPath);
      expect(rendered).toContain("helper.tide:2:");
      expect(rendered).toContain(`let x: i32 = "not_an_int";`);
      // The caret is under the value, which is what has the wrong type.
      expect(err.span?.col).toBe(16);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("generic impl<T> Struct<T> monomorphizes value, &self, and &mut self methods natively", () => {
    const src = `
      struct Box<T> {
        val: T;
      }

      impl<T> Box<T> {
        fn get(&self): T {
          return self.val;
        }
        fn set(&mut self, next: T): void {
          self.val = next;
        }
        fn clone_val(self): T {
          return self.val;
        }
      }

      fn main(): void {
        var bi = Box<i32> { val: 10 };
        bi.set(42);
        var bs = Box<string> { val: "hi" };
        bs.set("tide");
        println("\${bi.get()}|\${bi.clone_val()}|\${bs.get()}");
      }
    `;
    runDifferential("generic_impl", src, `42|42|tide\n`);
  }, 20_000);

  test("arena-backed List<T> and Map<K, V> match natively across interpreter and Odin", () => {
    const src = `
      struct Endpoint {
        path: string;
        hits: i32;
      }

      fn add_hit(stats: &mut List<Endpoint>, idx_map: &mut Map<string, i32>, ep: string): void {
        if (idx_map.has(ep)) {
          let idx = idx_map.get(ep, 0);
          stats[idx].hits += 1;
        } else {
          let idx = stats.len;
          idx_map.set(ep, idx);
          stats.push(Endpoint { path: ep, hits: 1 });
        }
      }

      fn main(): void {
        arena scratch {
          var stats = scratch.list(Endpoint, 4);
          var idx_map = scratch.map(string, i32, 4);
          add_hit(&mut stats, &mut idx_map, "/a");
          add_hit(&mut stats, &mut idx_map, "/b");
          add_hit(&mut stats, &mut idx_map, "/a");
          add_hit(&mut stats, &mut idx_map, "/c");
          idx_map.del("/b");

          var total = 0;
          for (let s of stats) {
            total += s.hits;
          }
          let missing = idx_map.get("/b", -1);
          let has_a = idx_map.has("/a");
          let map_len = idx_map.len;
          let list_len = stats.len;
          stats.clear();
          println("\${total}|\${missing}|\${has_a}|\${map_len}|\${list_len}|\${stats.len}");
        }
      }
    `;
    runDifferential("arena_list_map", src, `4|-1|true|2|3|0\n`);
  }, 20_000);

  test("List<T> and Map<K, V> enforce INV-1 (no struct field or return) and INV-4 (no arena escape)", () => {
    expectInvariant(
      `
      struct Bad {
        items: List<i32>;
      }
      fn main(): void {}
    `,
      "INV-1"
    );

    expectInvariant(
      `
      fn leak(): Map<string, i32> {
        arena a {
          return a.map(string, i32);
        }
      }
      fn main(): void {}
    `,
      "INV-1"
    );

    expectInvariant(
      `
      fn main(): void {
        arena outer {
          var xs = outer.list(i32);
          arena inner {
            xs = inner.list(i32);
          }
        }
      }
    `,
      "INV-4"
    );
  });

  test("reclaimable pool supports long-lived List<T> and Map<K, V> with INV-4 safety", () => {
    const src = `
      fn main(): void {
        pool db {
          var idx = db.map(string, i64, 4);
          var log = db.list(i32, 4);
          for (i in 0..200) {
            let k = "k_\${i}";
            idx.set(k, (i as i64) * 10);
            log.push(i);
          }
          for (i in 0..100) {
            idx.del("k_\${i}");
          }
          let v = idx.get("k_150", -1);
          let gone = idx.get("k_50", -1);
          println("\${idx.len}|\${log.len}|\${v}|\${gone}");
        }
      }
    `;
    runDifferential("reclaimable_pool", src, `100|200|1500|-1\n`);

    expectInvariant(
      `
      fn main(): void {
        pool outer {
          var m = outer.map(string, i32);
          pool inner {
            m = inner.map(string, i32);
          }
        }
      }
    `,
      "INV-4"
    );
  }, 20_000);

  test("std/fs and std/bytes write, fsync, lock, pread, and verify CRC32C WAL frames natively", () => {
    const odinBin = resolveOdinBin();
    if (!odinBin) return;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-db-"));
    try {
      const srcPath = path.join(dir, "wal_test.tide");
      const binPath = path.join(dir, "wal_test");
      const walPath = path.join(dir, "0001.wal");
      const walPath2 = path.join(dir, "0001.wal.committed");
      fs.writeFileSync(
        srcPath,
        `
        import "std/fs";
        import "std/bytes";

        fn main(): void {
          let fd = fs_open(${JSON.stringify(walPath)}, FS_RDWR + FS_CREATE + FS_TRUNC);
          assert(fd >= 0);
          assert(fs_lock(fd, true));

          pool p {
            var frame = p.alloc(u8, 32);
            bytes_zero(frame);
            bytes_write_u32_le(frame, 0, 0x4F574C31); // magic "OWL1"
            bytes_write_u64_le(frame, 4, 42);         // LSN = 42
            bytes_write_str(frame, 12, "hello_owl");
            let crc = bytes_crc32c(frame[0..28]);
            bytes_write_u32_le(frame, 28, crc);

            assert(fs_pwrite(fd, frame, 0) == 32);
            assert(fs_sync(fd));
            assert(fs_size(fd) == 32);

            var read_buf = p.alloc(u8, 32);
            assert(fs_pread(fd, read_buf, 0) == 32);
            assert(bytes_cmp(frame, read_buf) == 0);
            let magic = bytes_read_u32_le(read_buf, 0);
            let lsn = bytes_read_u64_le(read_buf, 4);
            let payload = bytes_read_str(read_buf, 12, 9);
            let stored_crc = bytes_read_u32_le(read_buf, 28);
            let check_crc = bytes_crc32c(read_buf[0..28]);
            assert(stored_crc == check_crc);
            assert(fs_unlock(fd));
            assert(fs_close(fd));
            assert(fs_rename(${JSON.stringify(walPath)}, ${JSON.stringify(walPath2)}));
            let listing = fs_list_dir(${JSON.stringify(dir)});
            assert(listing.contains("0001.wal.committed"));
            println("\${magic}|\${lsn}|\${payload}|\${stored_crc == check_crc}");
          }
        }
        `
      );
      const { odin } = compileTideFile(srcPath);
      const odinFile = path.join(dir, "wal_test.odin");
      fs.writeFileSync(odinFile, odin);
      execSync(
        `"${odinBin}" build "${odinFile}" -file -collection:tide=${path.resolve("runtime")} -o:none -use-separate-modules -out:"${binPath}"`,
        { stdio: "pipe" }
      );
      const out = execSync(`"${binPath}"`, { encoding: "utf8" });
      expect(out).toBe(`1331121201|42|hello_owl|true\n`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  test("Map for..of iteration, List.pop(), and List[a..b] slice views match natively", () => {
    const src = `
      fn sum_slice(s: i32[]): i32 {
        var total = 0;
        for (let x of s) {
          total += x;
        }
        return total;
      }

      fn main(): void {
        pool p {
          var xs = p.list(i32, 4);
          xs.push(10);
          xs.push(20);
          xs.push(30);
          xs.push(99);
          let popped = xs.pop();
          let sub = xs[0..2];
          let sub_sum = sum_slice(sub);

          var m = p.map(string, i32, 4);
          m.set("a", 5);
          m.set("b", 7);
          var map_sum = 0;
          var key_count = 0;
          for (let k, v of m) {
            if (k.len == 1) {
              map_sum += v;
            }
          }
          for (let k of m) {
            if (k.len == 1) {
              key_count += 1;
            }
          }
          println("\${popped}|\${xs.len}|\${sub_sum}|\${map_sum}|\${key_count}");
        }
      }
    `;
    runDifferential("map_iter_list_pop_slice", src, `99|3|30|12|2\n`);
  }, 20_000);

  test("multi-pattern (a | b) and guarded (if cond) match arms match natively and enforce INV-5", () => {
    const src = `
      union Outcome {
        Ok: i32;
        Err: string;
      }

      fn classify_code(code: i32): string {
        return match (code) {
          case 200 | 201 | 204 => "ok",
          case 400 | 401 | 403 | 404 => "client",
          default => "other"
        };
      }

      fn describe(o: Outcome): string {
        var out = "";
        match (o) {
          case Ok(v) if v > 100 { out = "big"; }
          case Ok(v) if v > 0 { out = "pos"; }
          case Ok(v) { out = "nonpos"; }
          case Err(e) { out = "err:" + e; }
        }
        return out;
      }

      fn main(): void {
        let a = classify_code(201);
        let b = classify_code(404);
        let c = classify_code(500);
        let d = describe(Outcome.Ok(150));
        let e = describe(Outcome.Ok(7));
        let f = describe(Outcome.Ok(0));
        let g = describe(Outcome.Err("boom"));
        println("\${a}|\${b}|\${c}|\${d}|\${e}|\${f}|\${g}");
      }
    `;
    runDifferential("match_or_guards", src, `ok|client|other|big|pos|nonpos|err:boom\n`);

    // Guarded arm does NOT satisfy exhaustiveness on its own!
    expectInvariant(
      `
      union U { A: i32; B; }
      fn bad(u: U): void {
        match (u) {
          case A(v) if v > 0 {}
          case B {}
        }
      }
      fn main(): void {}
    `,
      "INV-5"
    );
  }, 20_000);

  test("inline zero-GC lambdas work as function pointers natively", () => {
    const src = `
      fn apply2(x: i32, y: i32, f: fn(i32, i32): i32): i32 {
        return f(x, y);
      }

      fn main(): void {
        let sum = apply2(6, 7, fn(a: i32, b: i32): i32 => a + b);
        let prod = apply2(6, 7, fn(a: i32, b: i32): i32 {
          let r = a * b;
          return r;
        });
        println("\${sum}|\${prod}");
      }
    `;
    runDifferential("inline_lambdas", src, `13|42\n`);
  }, 20_000);

  test("compile-time traits and bounded generics verify bounds and match natively", () => {
    const src = `
      trait Printable {
        fn label(&self): string;
      }

      struct User {
        name: string;
      }

      struct Metric {
        id: i32;
      }

      impl Printable for User {
        fn label(&self): string {
          return "user:" + self.name;
        }
      }

      impl Printable for Metric {
        fn label(&self): string {
          return "metric:\${self.id}";
        }
      }

      fn format_item<T: Printable>(x: &T): string {
        return "[" + x.label() + "]";
      }

      fn main(): void {
        let u = User { name: "ada" };
        let m = Metric { id: 9 };
        println("\${format_item<User>(&u)}|\${format_item<Metric>(&m)}");
      }
    `;
    runDifferential("traits_bounded_generics", src, `[user:ada]|[metric:9]\n`);

    // Unsatisfied trait bound must be rejected
    expectInvariant(
      `
      trait Printable { fn label(&self): string; }
      struct Secret { x: i32; }
      fn show<T: Printable>(v: T): void {}
      fn main(): void { show<Secret>(Secret { x: 1 }); }
    `,
      "TYPE"
    );

    // Missing required trait method must be rejected
    expectInvariant(
      `
      trait Printable { fn label(&self): string; }
      struct Bad { x: i32; }
      impl Printable for Bad {}
      fn main(): void {}
    `,
      "TYPE"
    );
  }, 20_000);

  test("dead-function elimination omits unreachable functions from emitted Odin", () => {
    const { odin } = compileTide(`
      fn dead_helper(): i32 { return 999; }
      fn live_helper(): i32 { return 42; }
      fn main(): void {
        println(live_helper());
      }
    `);
    expect(odin).toContain("live_helper :: proc");
    expect(odin).not.toContain("dead_helper :: proc");
  });
});

// Strings built at run time live in scratch. A loop gives back the scratch
// of each pass and keeps the strings that variables outside its body hold.
describe("Strings and scratch", () => {
  const KEEPS = `
    struct Inner { label: string; n: i32; }
    union MaybeStr { Some: string; None; }
    struct Note { title: string; tags: [2]string; inner: Inner; best: MaybeStr; }

    fn rename(out: &mut Note, k: i32): void {
      for (i in 0..3) {
        out.title = "title \${k}.\${i}";
        out.inner.label = "label \${k}.\${i}";
      }
    }

    fn first_long(n: i32): string {
      var i: i32 = 0;
      while i < n {
        let s = "candidate \${i} xxxxxxxxxxxxxxxxxxxx";
        if i == 7 {
          return s;
        }
        i = i + 1;
      }
      return "none";
    }

    fn main(): void {
      var last = "start";
      var acc = "";
      var note = Note { title: "t", tags: ["a", "b"], inner: Inner { label: "l", n: 0 }, best: MaybeStr.None };
      var count: i32 = 0;
      for (i in 0..400) {
        let s = "item \${i} padded with some more text to move the allocator along";
        if i % 3 == 0 {
          continue;
        }
        if i % 7 == 0 {
          last = s;
        }
        if i % 100 == 1 {
          acc = acc + "[\${i}]";
          note.tags[1] = "tag \${i}";
          note.best = MaybeStr.Some("best \${i}");
          rename(&mut note, i);
        }
        var j: i32 = 0;
        while j < 5 {
          let t = "inner \${i} \${j}";
          if j == 3 {
            note.tags[0] = t;
            break;
          }
          j = j + 1;
        }
        count = count + 1;
        if i == 390 {
          break;
        }
      }
      println(last);
      println(acc);
      println(note.title, note.tags[0], note.tags[1], note.inner.label);
      match note.best {
        case Some(b) { println(b); }
        case None { println("none"); }
      }
      println(count, first_long(20));

      pool mem {
        var names = mem.list(string, 4);
        for (i in 0..300) {
          let n = "name \${i}";
          if i % 100 == 0 {
            names.push(n);
          }
        }
        var joined = "";
        for (let n of names) {
          joined = joined + n + ";";
        }
        println(joined, names.len);
      }
    }
  `;

  function build(name: string, odin: string): string {
    const outOdin = `/tmp/tide_scratch_${name}.odin`;
    const outBin = `/tmp/tide_scratch_${name}_bin`;
    fs.writeFileSync(outOdin, odin, "utf8");
    execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
    return outBin;
  }

  test("strings held outside a loop survive its releases, in every place one can be held", () => {
    const { ast, odin } = compileTide(KEEPS);
    const interp = interpretProgram(ast);
    expect(interp.stdout).toBe(
      [
        "item 392 padded with some more text to move the allocator along",
        "[1][101][301]",
        "title 301.2 inner 398 3 tag 301 label 301.2",
        "best 301",
        "266 candidate 7 xxxxxxxxxxxxxxxxxxxx",
        "name 0;name 100;name 200; 3",
        "",
      ].join("\n")
    );
    // Released scratch is zeroed, so a string freed too early prints wrong.
    if (ODIN_BIN) {
      expect(execSync(`"${build("keeps", odin)}"`, { encoding: "utf8" })).toBe(interp.stdout);
    }
  }, 30_000);

  test("a loop that builds strings uses the same memory however long it runs", () => {
    if (!ODIN_BIN) return;
    const program = (passes: number) => `
      fn main(): void {
        var i: i32 = 0;
        var total: i32 = 0;
        var last = "";
        while i < ${passes} {
          let s = "note number \${i} of many";
          total = total + (s[0] as i32);
          if i % 1000 == 0 {
            last = s;
          }
          i = i + 1;
        }
        println(total, last);
      }
    `;
    const peak = (passes: number): number => {
      const bin = build(`grow_${passes}`, compileTide(program(passes)).odin);
      const run = Bun.spawnSync([bin]);
      expect(run.exitCode).toBe(0);
      return run.resourceUsage!.maxRSS;
    };
    const short = peak(20_000);
    const long = peak(2_000_000);
    // A hundred times the passes built about 50 MB of strings.
    expect(long).toBeLessThan(short + 4 * 1024 * 1024);
  }, 60_000);

  test("a loop that puts strings in an outer List, Map or slice does not release", () => {
    const { odin } = compileTide(`
      fn main(): void {
        pool mem {
          var names = mem.list(string, 4);
          var seen = mem.map(string, i32, 4);
          for (i in 0..3) {
            names.push("name \${i}");
          }
          for (i in 0..3) {
            seen.set("key \${i}", i);
          }
          println(names.len);
        }
      }
    `);
    expect(odin).not.toContain("_tide_str.");
  });

  test("a loop that builds no strings is left as written", () => {
    const { odin } = compileTide(`
      fn main(): void {
        var total: i32 = 0;
        for (i in 0..10) {
          if i == 3 { continue; }
          total = total + i * 2;
        }
        println(total);
      }
    `);
    expect(odin).not.toContain("tidestr");
    expect(odin).toContain("continue");
  });

  test("reading an outer List in a loop does not stop the release", () => {
    const { odin } = compileTide(`
      fn main(): void {
        pool mem {
          var names = mem.list(string, 4);
          names.push("a");
          var out = "";
          for (i in 0..3) {
            out = out + names[0] + "\${names.len}";
          }
          println(out);
        }
      }
    `);
    expect(odin).toContain("_tide_str.keep(&_tide_m1, &out)");
  });

  test("a loop that may send to an isolate does not release", () => {
    const { odin } = compileTide(`
      union Msg { Say: string; Done; }
      isolate W {
        on (msg: Msg) {
          match msg {
            case Say(s) { println(s); }
            case Done { stop_isolates(); }
          }
        }
      }
      fn tell(w: Handle<W>, k: i32): void {
        send(w, Msg.Say("hello \${k}"));
      }
      isolate C {
        w: Handle<W>;
        init() {
          self.w = spawn(W);
          for (i in 0..3) {
            tell(self.w, i);
          }
          send(self.w, Msg.Done);
        }
        on (msg: Msg) { }
      }
      fn main(): void { run_isolates(1, C); }
    `);
    expect(odin).not.toContain("_tide_str.");
  });
});

describe("Namespaced imports of the standard library", () => {
  test("an extern answers to the name it was declared with, and to its alias", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-ns-"));
    try {
      const mainPath = path.join(dir, "main.tide");
      fs.writeFileSync(
        mainPath,
        [
          `import "std/time" as time;`,
          `fn main(): void {`,
          `  time.sleep_ms(1);`,
          `  println(time.unix_sec() > 0, time.time_unix_ms() > 0);`,
          `}`,
          ``,
        ].join("\n")
      );
      const { odin } = compileTideFile(mainPath);
      expect(odin).toContain("_tide_tide_tidetime.sleep_ms(1)");
      expect(odin).toContain("_tide_tide_tidetime.unix_sec()");
      expect(odin).toContain("_tide_tide_tidetime.unix_ms()");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
