import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { execSync } from "node:child_process";
import { compileTide, interpretProgram, runTideTestsFile } from "../src/index";

function resolveOdinBin(): string | undefined {
  for (const bin of ["odin", path.join(process.env.HOME ?? "", ".local/bin/odin")]) {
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

// Builds the Odin and runs it. An Odin error fails the test with its text.
function runNative(name: string, odin: string): string {
  const outOdin = `/tmp/tide_lowfix_${name}.odin`;
  const outBin = `/tmp/tide_lowfix_${name}_bin`;
  fs.writeFileSync(outOdin, odin, "utf8");
  try {
    execSync(`"${ODIN_BIN}" build "${outOdin}" -file ${ODIN_COLLECTION_FLAG} -out:"${outBin}"`, { stdio: "pipe" });
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`odin build failed:\n${e.stdout ?? ""}${e.stderr ?? ""}`);
  }
  return execSync(`"${outBin}"`, { encoding: "utf8" });
}

// The interpreter and a native build must both print `expected`.
function runDifferential(name: string, src: string, expected: string): string {
  const { ast, odin } = compileTide(src);
  expect(interpretProgram(ast).stdout).toBe(expected);
  if (ODIN_BIN) expect(runNative(name, odin)).toBe(expected);
  return odin;
}

const PRELUDE = `
  union Result<T, E> { Ok: T; Err: E; }
  union Option<T> { Some: T; None; }

  fn pos(n: i32): Result<i32, string> {
    if n < 0 {
      return Err("neg \${n}");
    }
    return Ok(n);
  }

  fn show(r: Result<i32, string>): void {
    match r {
      case Ok(v) { println("ok=\${v}"); }
      case Err(e) { println("err=\${e}"); }
    }
  }
`;

describe("? and match expressions in conditions", () => {
  test("if: the hoisted statements go before the test, and inside an else", () => {
    const src = `${PRELUDE}
      enum Color { Red, Green }

      fn grade(n: i32): Result<i32, string> {
        if pos(n)? > 10 {
          return Ok(2);
        } else if pos(n - 5)? > 0 {
          return Ok(1);
        }
        return Ok(0);
      }

      fn main(): void {
        show(grade(20));
        show(grade(7));
        show(grade(5));
        show(grade(3));
        let c = Color.Green;
        if match c { case Red => false, case Green => true } {
          println("green");
        }
      }
    `;
    runDifferential("if_cond", src, "ok=2\nok=1\nok=0\nerr=neg -2\ngreen\n");
  }, 30_000);

  test("while: the condition is evaluated again on every pass", () => {
    const src = `${PRELUDE}
      fn count(limit: i32): Result<i32, string> {
        var i: i32 = 0;
        var n: i32 = 0;
        while pos(limit - i)? > 0 {
          i = i + 1;
          if i == 2 {
            continue;
          }
          if i == 6 {
            break;
          }
          n = n + 1;
        }
        return Ok(n);
      }

      fn until_neg(): Result<i32, string> {
        var i: i32 = 3;
        while pos(i)? >= 0 {
          i = i - 1;
        }
        return Ok(i);
      }

      fn main(): void {
        show(count(4));
        show(count(9));
        show(until_neg());
        var k: i32 = 0;
        while match k { case 3 => false, default => true } {
          k = k + 1;
          if k == 2 {
            continue;
          }
          println(k);
        }
      }
    `;
    runDifferential("while_cond", src, "ok=3\nok=4\nerr=neg -1\n1\n3\n");
  }, 30_000);

  test("for: the step still runs on continue, and init and step may use ?", () => {
    const src = `${PRELUDE}
      fn sum(n: i32): Result<i32, string> {
        var total: i32 = 0;
        for (var j: i32 = 0; pos(n - j)? > 0; j += 1) {
          if j == 1 {
            continue;
          }
          total = total + 10;
        }
        return Ok(total);
      }

      fn stepped(start: i32, n: i32): Result<i32, string> {
        var total: i32 = 0;
        for (var j: i32 = pos(start)?; j < n; j = pos(j + 1)?) {
          if j == 1 {
            continue;
          }
          if j == 5 {
            break;
          }
          total = total + j;
        }
        return Ok(total);
      }

      fn main(): void {
        show(sum(4));
        show(stepped(0, 4));
        show(stepped(0, 9));
        show(stepped(-2, 4));
        for (var m: i32 = 0; match m { case 3 => false, default => true }; m += 1) {
          if m == 1 {
            continue;
          }
          println(m);
        }
      }
    `;
    runDifferential("for_cond", src, "ok=30\nok=5\nok=9\nerr=neg -2\n0\n2\n");
  }, 30_000);

  test("a loop that releases scratch keeps doing so with a hoisted condition", () => {
    // The condition builds a string on every pass, and so does the body.
    // Released scratch is zeroed, so a string freed too early prints wrong.
    const src = `${PRELUDE}
      fn label(i: i32): Result<string, string> {
        if i < 0 {
          return Err("bad \${i}");
        }
        return Ok("label number \${i} with enough text to move the allocator");
      }

      fn walk(n: i32): Result<string, string> {
        var last = "start";
        var acc = "";
        var i: i32 = 0;
        while label(i)?.len > 0 && i < n {
          let s = "item \${i} padded with some more text to move the allocator along";
          i = i + 1;
          if i % 3 == 0 {
            continue;
          }
          if i % 7 == 0 {
            last = s;
          }
          if i % 100 == 1 {
            acc = acc + "[\${i}]";
          }
          if i == 391 {
            break;
          }
        }
        var tail = "";
        for (var j: i32 = 0; label(j)?.len > 0 && j < n; j = pos(j + 1)?) {
          let t = "tail \${j} padded with some more text to move the allocator along";
          if j % 2 == 0 {
            continue;
          }
          if j % 50 == 1 {
            tail = t;
          }
        }
        return Ok(last + "|" + acc + "|" + tail + "|\${i}");
      }

      fn main(): void {
        match walk(400) {
          case Ok(s) { println(s); }
          case Err(e) { println(e); }
        }
      }
    `;
    const odin = runDifferential(
      "scratch_cond",
      src,
      "item 384 padded with some more text to move the allocator along|[1][101][301]|" +
        "tail 351 padded with some more text to move the allocator along|391\n"
    );
    // Both loops still release, and the body still leaves through its block.
    expect(odin.match(/_tide_str\.release\(/g)?.length).toBe(2);
    expect(odin).toMatch(/break _tide_b\d+/);
  }, 30_000);

  test("what is hoisted from the right of && and || runs only when the left allows it", () => {
    const src = `${PRELUDE}
      fn both(a: bool, n: i32): Result<bool, string> {
        let x = a && pos(n)? > 0;
        return Ok(x);
      }

      fn either(a: bool, n: i32): Result<bool, string> {
        if a || pos(n)? > 0 {
          return Ok(true);
        }
        return Ok(false);
      }

      fn say(r: Result<bool, string>): void {
        match r {
          case Ok(v) { println(v); }
          case Err(e) { println(e); }
        }
      }

      fn main(): void {
        say(both(false, -1));
        say(both(true, -1));
        say(both(true, 2));
        say(either(true, -1));
        say(either(false, -1));
        say(either(false, 0));
      }
    `;
    runDifferential("short_circuit", src, "false\nneg -1\ntrue\ntrue\nneg -1\nfalse\n");
  }, 30_000);

  test("? in the subject of a match statement and in what a for-of walks", () => {
    const src = `${PRELUDE}
      fn word(n: i32): Result<string, string> {
        if n < 0 {
          return Err("no word");
        }
        return Ok("hi");
      }

      fn kind(n: i32): Result<i32, string> {
        match pos(n)? {
          case 1 { return Ok(10); }
          default { return Ok(20); }
        }
      }

      fn bytes(n: i32): Result<i32, string> {
        var total: i32 = 0;
        for (let c of word(n)?) {
          total = total + (c as i32);
        }
        return Ok(total);
      }

      fn main(): void {
        show(kind(1));
        show(kind(2));
        show(kind(-1));
        show(bytes(0));
        show(bytes(-1));
      }
    `;
    runDifferential("match_subject", src, "ok=10\nok=20\nerr=neg -1\nok=209\nerr=no word\n");
  }, 30_000);
});

describe("for loop lowering", () => {
  test("^= as the step of a C-style for", () => {
    const src = `
      fn main(): void {
        var x: i32 = 5;
        for (var i: i32 = 0; i < 3; x ^= 3) {
          i = i + 1;
        }
        println(x);
        for (var b: i32 = 1; b != 0; b ^= 1) {
          println("once");
        }
      }
    `;
    const odin = runDifferential("xor_step", src, "6\nonce\n");
    expect(odin).toContain("x ~= 3 {");
    expect(odin).not.toContain("^=");
  }, 30_000);

  test("for-of over a string literal", () => {
    const src = `
      fn main(): void {
        for (let c of "ab") {
          println(c);
        }
        for (let i, c of "xy") {
          println(i, c);
        }
      }
    `;
    runDifferential("string_literal_iter", src, "97\n98\n0 120\n1 121\n");
  }, 30_000);
});

describe("Interpreter agrees with native builds", () => {
  test("?? on Option and Result yields the payload of Some and Ok", () => {
    const src = `
      union Result<T, E> { Ok: T; Err: E; }
      union Option<T> { Some: T; None; }
      struct Limits { max: Option<i32>; name: Option<string>; }

      fn find(n: i32): Option<i32> {
        if n > 0 {
          return Option<i32>.Some(n);
        }
        return Option<i32>.None;
      }

      fn parse(n: i32): Result<i32, string> {
        if n > 0 {
          return Ok(n);
        }
        return Err("bad");
      }

      fn main(): void {
        println(find(7) ?? 1, find(0) ?? 1);
        println(parse(8) ?? 2, parse(0) ?? 2);
        let l = Limits { max: Option<i32>.Some(3) };
        println(l.max ?? 9, l.name ?? "unnamed");
      }
    `;
    runDifferential("coalesce_union", src, "7 1\n8 2\n3 unnamed\n");
  }, 30_000);

  test("json_try_parse yields a Result, and Option fields come back Some or None", () => {
    const src = `
      union Result<T, E> { Ok: T; Err: E; }
      union Option<T> { Some: T; None; }
      struct Fault { code: i32; description: string; }
      struct Config { name: string; }
      struct Resp { error: Option<Fault>; config: Option<Config>; }

      fn name_of(raw: string): Result<string, string> {
        let resp = json_try_parse<Resp>(raw)?;
        match resp.error {
          case Some(f) { return Err(f.description); }
          case None {}
        }
        let cfg = resp.config ?? Config { name: "default" };
        return Ok(cfg.name);
      }

      fn say(r: Result<string, string>): void {
        match r {
          case Ok(v) { println("ok=\${v}"); }
          case Err(e) { println("err=\${e}"); }
        }
      }

      fn main(): void {
        say(name_of(\`{"config":{"name":"EVENTS"}}\`));
        say(name_of(\`{"error":{"code":404,"description":"stream not found"}}\`));
        say(name_of("{}"));
        say(name_of("{not valid json"));
        say(name_of("[1, 2]"));
      }
    `;
    runDifferential(
      "json_try_parse",
      src,
      "ok=EVENTS\nerr=stream not found\nok=default\nerr=invalid JSON\nerr=invalid JSON\n"
    );
  }, 30_000);

  test("the std/io string helpers run under the interpreter", () => {
    const src = `
      extern "tide:tideio" fn str_slice(s: string, start: i32, end: i32): string as str_slice;
      extern "tide:tideio" fn str_trim(s: string): string as str_trim;
      extern "tide:tideio" fn str_upper(s: string): string as str_upper;
      extern "tide:tideio" fn str_lower(s: string): string as str_lower;
      extern "tide:tideio" fn str_split_len(s: string, sep: string): i32 as str_split_len;
      extern "tide:tideio" fn str_split_at(s: string, sep: string, idx: i32): string as str_split_at;

      fn main(): void {
        let line = "INFO payload";
        println("[" + str_slice(line, 5, line.len) + "]");
        println("[" + str_slice(line, -3, 4) + "]");
        println("[" + str_slice(line, 5, 99) + "]");
        println("[" + str_slice(line, 5, -1) + "]");
        println("[" + str_slice(line, 7, 3) + "]");
        println("[" + str_trim("  a b  ") + "]", str_upper("aB"), str_lower("aB"));
        println(str_split_len("a,b,c", ","), str_split_len("", ","), str_split_at("a,b,c", ",", 1));
        println("[" + str_split_at("a,b,c", ",", 5) + "]");
      }
    `;
    runDifferential(
      "io_string_helpers",
      src,
      "[payload]\n[INFO]\n[payload]\n[payload]\n[]\n[a b] AB ab\n3 0 b\n[]\n"
    );
  }, 30_000);

  test("the tests of packages/nats pass under the interpreter", () => {
    const file = path.resolve(import.meta.dir, "../packages/nats/tests/nats_test.tide");
    const results = runTideTestsFile(file);
    expect(results.length).toBe(5);
    expect(results.filter((r) => !r.passed)).toEqual([]);
  });

  test("an integer literal above 2^53 reaches the native build exactly", () => {
    if (!ODIN_BIN) return;
    const { odin } = compileTide(`
      fn main(): void {
        let x: u64 = 18446744073709551615;
        let y: i64 = 9007199254740993;
        let k = match y { case 9007199254740993 => 1, default => 0 };
        println(x);
        println(y);
        println(k);
      }
    `);
    expect(runNative("bigint", odin)).toBe("18446744073709551615\n9007199254740993\n1\n");
  }, 20_000);
});
