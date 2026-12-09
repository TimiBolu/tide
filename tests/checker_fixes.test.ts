import { describe, expect, test } from "bun:test";
import { compileTide, MultiVerificationError, VerificationError } from "../src/index";

// The program must be refused with a diagnostic of this kind. An internal
// error of the compiler is not a diagnostic and fails the test.
function rejects(source: string, code: string): void {
  let caught: unknown;
  try {
    compileTide(source);
  } catch (err) {
    caught = err;
  }
  if (caught instanceof MultiVerificationError) {
    expect(caught.errors.map((e) => e.invariant)).toContain(code);
    return;
  }
  expect(caught).toBeInstanceOf(VerificationError);
  expect((caught as VerificationError).invariant).toBe(code);
}

function accepts(source: string): void {
  compileTide(source);
}

describe("Loops over a Map", () => {
  test("an error in the body is a diagnostic, and break belongs to the loop", () => {
    rejects(
      `fn main(): void {
        pool p {
          var m = p.map(string, i32, 4);
          for (let k, v of m) { missing = v; }
        }
      }`,
      "SCOPE"
    );
    accepts(
      `fn main(): void {
        pool p {
          var m = p.map(string, i32, 4);
          m.set("a", 1);
          for (let k, v of m) { if v == 1 { break; } continue; }
        }
      }`
    );
  });

  test("a Map cannot be the sequence of a parallel for", () => {
    rejects(
      `fn main(): void {
        pool p {
          var m = p.map(string, i32, 4);
          parallel for let k, v of m { println(v); }
        }
      }`,
      "TYPE"
    );
  });
});

describe("INV-2: immutable bindings", () => {
  test("a '&mut self' method cannot be reached through a field of a let", () => {
    rejects(
      `struct Inner { n: i32; }
      impl Inner { fn bump(&mut self): void { self.n += 1; } }
      struct Outer { inner: Inner; }
      fn main(): void {
        let o = Outer { inner: Inner { n: 0 } };
        o.inner.bump();
      }`,
      "INV-2"
    );
  });

  test("the storage of an immutable binding cannot be bound to a var", () => {
    rejects(
      `fn main(): void {
        let a: [3]i32 = [1, 2, 3];
        var s = a[0..2];
        s[0] = 9;
      }`,
      "INV-2"
    );
    rejects(
      `fn poke(s: i32[]): void {
        var t = s;
        t[0] = 9;
      }
      fn main(): void { }`,
      "INV-2"
    );
    rejects(
      `fn main(): void {
        let a: [3]i32 = [1, 2, 3];
        var b: [3]i32 = [4, 5, 6];
        var s = b[0..2];
        s = a[0..2];
      }`,
      "INV-2"
    );
    accepts(
      `fn main(): void {
        var a: [3]i32 = [1, 2, 3];
        var s = a[0..2];
        s[0] = 9;
        let r = a[0..2];
        println(r[0]);
      }`
    );
  });
});

describe("INV-3: one writer at a time", () => {
  test("the receiver of a method call is a borrow", () => {
    rejects(
      `struct Cell { n: i32; }
      impl Cell { fn take(&mut self, other: &mut Cell): void { self.n = other.n; } }
      fn main(): void {
        var a = Cell { n: 1 };
        a.take(&mut a);
      }`,
      "INV-3"
    );
    rejects(
      `struct Cell { n: i32; }
      impl Cell { fn read(&self, other: &mut Cell): void { other.n = self.n; } }
      fn main(): void {
        var a = Cell { n: 1 };
        a.read(&mut a);
      }`,
      "INV-3"
    );
    accepts(
      `struct Cell { n: i32; }
      impl Cell { fn take(&mut self, other: &Cell): void { self.n = other.n; } }
      fn main(): void {
        var a = Cell { n: 1 };
        let b = Cell { n: 2 };
        a.take(&b);
        a.take(&b);
      }`
    );
  });

  test("a slice passed by value is a shared borrow of its variable", () => {
    rejects(
      `fn mix(out: &mut i32[], src: i32[]): void { out[0] = src[0]; }
      fn main(): void {
        var a: [3]i32 = [1, 2, 3];
        var xs = a[0..3];
        mix(&mut xs, xs);
      }`,
      "INV-3"
    );
    rejects(
      `fn mix(src: i32[], out: &mut [3]i32): void { out[0] = src[0]; }
      fn main(): void {
        var a: [3]i32 = [1, 2, 3];
        mix(a[0..2], &mut a);
      }`,
      "INV-3"
    );
  });

  test("two views of one array are one variable to the borrow check", () => {
    rejects(
      `fn mix(out: &mut i32[], src: i32[]): void { out[0] = src[0]; }
      fn main(): void {
        var arr: [6]i32 = [1, 2, 3, 4, 5, 6];
        var a = arr[0..4];
        var b = arr[2..6];
        mix(&mut a, b);
      }`,
      "INV-3"
    );
    rejects(
      `fn fill(out: &mut i32[]): void { out[0] = 1; }
      fn read(src: &[6]i32): void { println(src[0]); }
      fn main(): void {
        var arr: [6]i32 = [1, 2, 3, 4, 5, 6];
        var a = arr[0..4];
        parallel {
          task fill(&mut a);
          task read(&arr);
        }
      }`,
      "INV-3"
    );
    accepts(
      `fn mix(out: &mut i32[], src: i32[]): void { out[0] = src[0]; }
      fn main(): void {
        var one: [3]i32 = [1, 2, 3];
        var two: [3]i32 = [4, 5, 6];
        var a = one[0..3];
        var b = two[0..3];
        mix(&mut a, b);
      }`
    );
  });

  test("a parallel for body cannot borrow or grow what is outside it", () => {
    rejects(
      `fn bump(t: &mut i32): void { t = 1; }
      fn main(): void {
        var data: [4]i32 = [1, 2, 3, 4];
        var total = 0;
        parallel for let i, x of data { bump(&mut total); }
      }`,
      "INV-3"
    );
    rejects(
      `fn main(): void {
        pool p {
          var out = p.list(i32, 4);
          var data: [4]i32 = [1, 2, 3, 4];
          parallel for let i, x of data { out.push(x); }
        }
      }`,
      "INV-3"
    );
    rejects(
      `struct Acc { n: i32; }
      impl Acc { fn add(&mut self, v: i32): void { self.n += v; } }
      fn main(): void {
        var acc = Acc { n: 0 };
        var data: [4]i32 = [1, 2, 3, 4];
        parallel for let i, x of data { acc.add(x); }
      }`,
      "INV-3"
    );
  });

  test("a parallel for body may write its own element and break its own loops", () => {
    accepts(
      `fn double(v: &mut i32): void { v = 2; }
      fn main(): void {
        var data: [4]i32 = [1, 2, 3, 4];
        parallel for let i, x of data {
          var local = 0;
          for (j in 0..10) { if j == x { break; } local += 1; }
          double(&mut local);
          double(&mut data[i]);
          data[i] = local;
        }
      }`
    );
    rejects(
      `fn main(): void {
        var data: [4]i32 = [1, 2, 3, 4];
        parallel for let i, x of data { break; }
      }`,
      "INV-5"
    );
  });

  test("a parallel block sees a variable read inside ?? and match", () => {
    rejects(
      `struct Acc { n: i32; }
      fn work(a: &mut Acc): void { a.n += 1; }
      fn show(v: i32): void { println(v); }
      fn main(): void {
        var acc = Acc { n: 0 };
        parallel {
          task work(&mut acc);
          task show(match acc.n { case 0 => 1, default => 2 });
        }
      }`,
      "INV-3"
    );
  });
});

describe("INV-4: no value outlives its memory", () => {
  test("a view of one parameter cannot be assigned into another", () => {
    rejects(
      `fn leak(out: &mut i32[], a: &mut [4]i32): void { out = a[0..2]; }
      fn main(): void { }`,
      "INV-4"
    );
    rejects(
      `fn leak(out: &mut i32[], a: &mut [4]i32): void {
        var mid = a[1..3];
        out = mid;
      }
      fn main(): void { }`,
      "INV-4"
    );
    accepts(
      `fn sum(a: i32[]): i32 {
        let head = a[0..1];
        return head[0];
      }
      fn main(): void { }`
    );
  });

  test("a list cannot grow, and a map cannot change, while a loop walks it", () => {
    rejects(
      `fn main(): void {
        pool p {
          var xs = p.list(i32, 2);
          xs.push(1);
          for (let x of xs) { xs.push(x); }
        }
      }`,
      "INV-4"
    );
    rejects(
      `fn grow(xs: &mut List<i32>): void { xs.push(1); }
      fn main(): void {
        pool p {
          var xs = p.list(i32, 2);
          xs.push(1);
          for (let x of xs) { grow(&mut xs); }
        }
      }`,
      "INV-4"
    );
    rejects(
      `fn main(): void {
        pool p {
          var m = p.map(string, i32, 4);
          m.set("a", 1);
          for (let k, v of m) { m.del(k); }
        }
      }`,
      "INV-4"
    );
    accepts(
      `fn main(): void {
        pool p {
          var xs = p.list(i32, 2);
          var ys = p.list(i32, 2);
          xs.push(1);
          for (let x of xs) { ys.push(x); }
          xs.push(2);
        }
      }`
    );
  });

  test("a view of a list is used where it is written, and a list is not copied", () => {
    rejects(
      `fn main(): void {
        pool p {
          var xs = p.list(i32, 2);
          xs.push(1);
          let v = xs[0..1];
          xs.push(2);
          println(v[0]);
        }
      }`,
      "INV-4"
    );
    rejects(
      `fn main(): void {
        pool p {
          var xs = p.list(i32, 2);
          var ys = xs;
          ys.push(1);
        }
      }`,
      "INV-4"
    );
    rejects(
      `fn both(xs: &mut List<i32>, head: i32[]): void { xs.push(head[0]); }
      fn main(): void {
        pool p {
          var xs = p.list(i32, 2);
          xs.push(1);
          both(&mut xs, xs[0..1]);
        }
      }`,
      "INV-3"
    );
  });
});

describe("INV-5 and types", () => {
  test("a guarded enum arm does not cover its variant, and its guard is a bool", () => {
    rejects(
      `enum Color { Red, Green }
      fn pick(c: Color, ok: bool): i32 {
        match c {
          case Red if ok { return 1; }
          case Green { return 2; }
        }
      }
      fn main(): void { }`,
      "INV-5"
    );
    rejects(
      `enum Color { Red, Green }
      fn pick(c: Color): i32 {
        match c {
          case Red if 3 { return 1; }
          default { return 2; }
        }
      }
      fn main(): void { }`,
      "TYPE"
    );
  });

  test("a match expression checks its literals and reports a repeated arm", () => {
    rejects(
      `fn name(n: i32): string {
        return match n { case "one" => "1", default => "?" };
      }
      fn main(): void { }`,
      "TYPE"
    );
    rejects(
      `fn name(n: i32): string {
        return match n { case 1 => "a", case 1 => "b", default => "?" };
      }
      fn main(): void { }`,
      "INV-5"
    );
    accepts(
      `fn name(b: bool): string {
        return match b { case true => "yes", case false => "no" };
      }
      fn main(): void { }`
    );
  });

  test("the string methods check their arguments", () => {
    rejects(`fn main(): void { let s = "abc"; println(s.index_of(1)); }`, "TYPE");
    rejects(`fn main(): void { let s = "abc"; println(s.slice("a", 2)); }`, "TYPE");
    rejects(`fn main(): void { let s = "12"; println(s.parse_i64("x")); }`, "TYPE");
  });

  test("structs that embed each other are refused", () => {
    rejects(
      `struct A { use B; x: i32; }
      struct B { use A; y: i32; }
      fn main(): void { }`,
      "TYPE"
    );
  });

  test("a field default is checked where the struct is declared", () => {
    rejects(
      `struct Conf { port: i32 = base + 1; }
      fn main(): void {
        let base = 8000;
        let c = Conf { };
        println(c.port);
      }`,
      "SCOPE"
    );
    rejects(
      `struct Conf { port: i32 = "eighty"; }
      fn main(): void { }`,
      "TYPE"
    );
    accepts(
      `const BASE: i32 = 8000;
      struct Conf { port: i32 = BASE + 1; }
      fn main(): void { let c = Conf { }; println(c.port); }`
    );
  });

  test("clamp and json_from cannot be redefined", () => {
    rejects(`fn clamp(a: i32, b: i32, c: i32): i32 { return a; } fn main(): void { }`, "TYPE");
    rejects(`fn json_from(s: string): i32 { return 0; } fn main(): void { }`, "TYPE");
  });
});

describe("Isolates", () => {
  test("a string cannot be a message or stay in an isolate's fields", () => {
    rejects(
      `union Msg { Say: string; Done; }
      isolate W { on (msg: Msg) { } }
      fn main(): void { run_isolates(1, W); }`,
      "INV-1"
    );
    rejects(
      `union Msg { Add: i32; Done; }
      isolate W {
        last: string;
        on (msg: Msg) { }
      }
      fn main(): void { run_isolates(1, W); }`,
      "INV-1"
    );
  });

  test("a message sent to an i64 target is one some isolate receives", () => {
    rejects(
      `union Msg { Add: i32; Done; }
      isolate W {
        on (msg: Msg) { send(sender, 42); }
      }
      fn main(): void { run_isolates(1, W); }`,
      "TYPE"
    );
    accepts(
      `union Msg { Add: i32; Done; }
      isolate W {
        on (msg: Msg) { send(sender, Msg.Add(1)); }
      }
      fn main(): void { run_isolates(1, W); }`
    );
  });
});
