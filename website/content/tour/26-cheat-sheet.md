# Tide at a glance

This chapter is the whole language on one page: every construct in compact form, then tables of the types, the operators, the built-in functions and methods, the compiler's diagnostic codes and the commands. Each section names the chapter that teaches it.

## Values, variables and operators

Taught in [Values](/docs/tour/values) and [Functions](/docs/tour/functions).

```tide
// A line comment.
/* A block comment. */

const LIMIT: i32 = 3;
type Score = i64;

fn main(): void {
    let name = "tide";              // immutable, type inferred
    var count: i32 = 0;             // mutable, type given
    count += LIMIT;
    let big: Score = 1_000_000;
    let hex = 0xFF;
    let bits = 0b1010;
    let ratio = 2.5;
    let letter = 'a';
    let yes = true;
    let wide = count as i64 + big;  // no implicit conversions
    _ = wide;                       // evaluate and discard
    println(name, count, big, hex, bits, ratio, letter, yes);
    println(7 / 2, 7 % 2, 2.5 * 2.0, 1 << 4, 6 & 3, 6 | 3, 6 ^ 3, ~count, -count);
    println(3 < 4 && !(3 == 4) || false, clamp(12, 0, 10));
}
```

```output
tide 3 1000000 255 10 2.5 97 true
3 1 5 16 2 7 5 -4 -3
true 10
```

## Control flow

Taught in [Control flow](/docs/tour/control-flow). `match` is in [Enums and unions](/docs/tour/enums-and-unions).

```tide
fn sign(n: i32): string {
    if n < 0 {
        return "negative";
    } else if n == 0 {
        return "zero";
    } else {
        return "positive";
    }
}

fn main(): void {
    println(sign(-4), sign(0), sign(9));

    var n = 0;
    while n < 3 {
        n += 1;
    }

    for i in 0..3 { print(i, ""); }            // 0 1 2
    for i in 0..=3 { print(i, ""); }           // 0 1 2 3
    for (var i = 10; i > 0; i -= 5) { print(i, ""); }
    println("");

    let xs = [10, 20, 30];
    for (let x of xs) { print(x, ""); }        // each element
    for (let i, x of xs) { print(i, x, ""); }  // index and element
    println("");

    for i in 0..10 {
        if i == 1 { continue; }
        if i == 3 { break; }
        print(i, "");
    }
    println("");

    let label = match n {
        case 0 => "none",
        case 1 | 2 => "few",
        default => "many"
    };
    println(label);

    match n {
        case 3 if n > 2 { println("three"); }
        default { println("other"); }
    }
}
```

```output
negative zero positive
0 1 2 0 1 2 3 10 5 
10 20 30 0 10 1 20 2 30 
0 2 
many
three
```

## Strings

Taught in [Strings](/docs/tour/strings).

```tide
fn shout(text: string): string {
    return text.upper() + "!";
}

fn main(): void {
    let s = "  Hello, Tide  ";
    let t = s.trim();
    println(t, t.len, t[0], t[0..5]);
    println(t.lower(), t.upper(), shout("hey"));
    println(t.contains("Tide"), t.starts_with("Hello"), t.ends_with("x"));
    println(t.index_of("Tide"), t.slice(7, 11), "42".parse_i64(0));
    println("sum: ${1 + 2}, name: ${t.slice(7, 11)}, price: \$5");
    let raw = `a "raw" string
on two lines, with ${t.len} interpolated`;
    println(raw);
    for (let b of "hi") { print(b, ""); }
    println(t == "Hello, Tide", "a" + "b");
}
```

```output
Hello, Tide 11 72 Hello
hello, tide HELLO, TIDE HEY!
true true false
7 Tide 42
sum: 3, name: Tide, price: $5
a "raw" string
on two lines, with 11 interpolated
104 105 true ab
```

## Structs, methods, enums and unions

Taught in [Structs](/docs/tour/structs) and [Enums and unions](/docs/tour/enums-and-unions).

```tide
struct Meta {
    env: string = "prod";
}

struct Service {
    use Meta;                       // embed Meta's fields and methods
    name: string;
    latency_ms: i32;                // zero when left out
}

impl Service {
    fn is_slow(&self): bool { return self.latency_ms > 100; }
    fn bump(&mut self): void { self.latency_ms += 1; }
    fn label(self): string { return "${self.name}@${self.env}"; }
}

enum Color { Red, Green, Blue }

struct Size {
    w: f64;
    h: f64;
}

union Shape {
    Circle: f64;                    // a variant with a payload
    Rect: Size;
    Empty;                          // a variant without one
}

fn area(shape: Shape): f64 {
    match shape {
        case Circle(r) if r <= 0.0 { return 0.0; }
        case Circle(r) { return 3.0 * r * r; }
        case Rect(size) { return size.w * size.h; }
        case Empty { return 0.0; }
    }
}

fn main(): void {
    let name = "api";
    var svc = Service { name, latency_ms: 100 };
    svc.bump();
    println(svc.name, svc.env, svc.latency_ms, svc.is_slow(), svc.label());

    let c = Color.Green;
    println(c == Color.Green, c != Color.Red);
    let word = match c {
        case Red => "red",
        case Green | Blue => "cool"
    };
    println(word);

    println(area(Shape.Circle(1.0)), area(Shape.Rect(Size { w: 2.0, h: 3.0 })), area(Shape.Empty));
}
```

```output
api prod 101 true api@prod
true true
cool
3 6 0
```

## Option, Result, `?`, `??` and `defer`

Taught in [Option and Result](/docs/tour/option-and-result).

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("${n} is odd");
    }
    return Ok(n / 2);
}

fn quarter(n: i32): Result<i32, string> {
    let h = half(n)?;               // on Err, return it from quarter
    return half(h);
}

fn first_even(xs: i32[]): Option<i32> {
    for (let x of xs) {
        if x % 2 == 0 { return Some(x); }
    }
    return Option<i32>.None;
}

fn main(): void {
    match quarter(12) {
        case Ok(v) { println("ok", v); }
        case Err(e) { println("err", e); }
    }
    println(quarter(6) ?? -1);      // payload, or the fallback

    let xs = [3, 5, 8];
    println(first_even(xs[0..3]) ?? 0);
    let none = Option<i32>.None;
    println(none ?? 7);

    defer println("deferred runs last");
    defer { println("deferred, registered second, runs first"); }
    println("end of main");
}
```

```output
ok 3
-1
8
7
end of main
deferred, registered second, runs first
deferred runs last
```

## Arrays, slices, arenas, pools, lists and maps

Taught in [Arrays and slices](/docs/tour/arrays-and-slices), [Arenas](/docs/tour/arenas), [Lists and maps](/docs/tour/lists-and-maps) and [Pools](/docs/tour/pools).

```tide
fn total(xs: i32[]): i32 {
    var sum = 0;
    for (let x of xs) { sum += x; }
    return sum;
}

fn fill(a: &mut Arena, n: i32): i32 {
    var squares = alloc(a, i32, n);             // allocate in the caller's arena
    for i in 0..n { squares[i] = i * i; }
    return total(squares);
}

fn add_all(out: &mut List<i32>, xs: &i32[]): void {
    for (let x of xs) { out.push(x); }
}

fn main(): void {
    var grid: [4]i32 = [1, 2, 3, 4];            // fixed array, a value
    let zeros = [3]i32{};                       // three zeros
    grid[0] = 10;
    let view = grid[1..3];                      // slice view, shares storage
    println(grid.len, zeros[2], view.len, total(view), total(grid[0..4]));

    arena scratch(4096) {                       // 4096 bytes, freed at the brace
        var buf = alloc(scratch, u8, 16);       // or scratch.alloc(u8, 16)
        buf[0] = 'x';
        println(buf.len, buf[0], fill(&mut scratch, 4));
    }

    pool mem {                                  // heap-backed, no size
        var items = mem.list(i32);              // or mem.list(i32, 64)
        items.push(5);
        items.push(6);
        items.push(7);
        add_all(&mut items, &view);
        let last = items.pop();
        items[0] = 50;
        println(items.len, items[0], last, total(items[0..2]));
        items.clear();

        var ages = mem.map(string, i32);        // or mem.map(string, i32, 64)
        ages.set("ada", 36);
        ages.set("alan", 41);
        ages.del("alan");
        println(ages.len, ages.has("ada"), ages.get("ada", 0), ages.get("bob", -1));
        for (let name, age of ages) { println(name, age); }
    }
}
```

```output
4 0 2 5 19
16 120 14
4 50 3 56
1 true 36 -1
ada 36
```

## Traits, generics and lambdas

Taught in [Traits](/docs/tour/traits), [Generics](/docs/tour/generics) and [Lambdas](/docs/tour/lambdas).

```tide
trait Area {
    fn area(&self): f64;
}

struct Square { side: f64; }
struct Box<T> { value: T; }

impl Area for Square {
    fn area(&self): f64 { return self.side * self.side; }
}

impl<T> Box<T> {
    fn get(&self): T { return self.value; }
}

fn describe<T: Area>(item: &T): string {
    return "area ${item.area()}";
}

fn first<T>(a: T, b: T): T {
    return a;
}

fn apply(f: fn(i32): i32, x: i32): i32 {
    return f(x);
}

fn triple(x: i32): i32 {
    return x * 3;
}

fn main(): void {
    let sq = Square { side: 3.0 };
    println(describe<Square>(&sq), describe(&sq));

    let b = Box<i32> { value: 7 };
    println(b.get(), first<string>("a", "b"), first(1, 2));

    let double = fn(x: i32): i32 => x * 2;      // expression lambda
    let negate = fn(x: i32): i32 { return -x; }; // block lambda
    println(apply(double, 5), apply(negate, 5), apply(triple, 5));
    println(apply(fn(x: i32): i32 => x + 1, 5));
}
```

```output
area 9 area 9
7 a 1
10 -5 15
6
```

## JSON and tagged templates

Taught in [JSON](/docs/tour/json).

```tide
import "std/result";

struct User {
    name: string;
    age: i32;
    admin: bool = false;
}

fn sql(parts: string[], values: Json[]): string {
    var out = "";
    for (let i, part of parts) {
        out = out + part;
        if i < values.len { out = out + "?"; }
    }
    return "${out} [${values.len} values]";
}

fn main(): void {
    let u = User { name: "Ada", age: 36 };
    println(json(u));                                   // any value to JSON text
    let age = 36;
    println(json { name: u.name, age, tags: { vip: true } });

    let back = json_parse<User>(`{"name": "Alan", "age": 41}`);
    println(back.name, back.age, back.admin);
    match json_try_parse<User>("not json") {
        case Ok(v) { println(v.name); }
        case Err(e) { println("bad json"); }
    }

    let j = json_from(`{"user": {"name": "Ada", "langs": ["tide", "odin"]}, "n": 3}`);
    println(j.user.name.str(), j.user.langs.len, j.user.langs[1].str(), j.n.i64());
    println(j.has("n"), j.is_valid(), j.missing ?? "fallback", j.n ?? 0);

    let id = 7;
    println(sql`select * from users where id = ${id} and name = ${u.name}`);
}
```

```output
{"name":"Ada","age":36,"admin":false}
{"name":"Ada","age":36,"tags":{"vip":true}}
Alan 41 false
bad json
Ada 2 odin 3
true true fallback 3
select * from users where id = ? and name = ? [2 values]
```

`@embed("path")` is a string literal holding the content of the file at `path`, read when the program is compiled.

## Modules and tests

Taught in [Modules](/docs/tour/modules) and [Testing](/docs/tour/testing).

```tide file=shapes.tide
pub const SIDES: i32 = 4;

pub fn square(n: i32): i32 {
    return n * n;
}

fn helper(): i32 {                  // private: the file uses pub
    return 0;
}
```

```tide
import "shapes.tide" as shapes;     // qualified: shapes.square
import "std/math";                  // flat: names used directly

fn main(): void {
    println(shapes.square(shapes.SIDES), math_max_i32(3, 9), math_sqrt(49.0));
}

test "square" {
    assert(shapes.square(3) == 9, "3 squared");
}
```

```output
16 9 7
```

## Isolates

Taught in [Isolates](/docs/tour/isolates).

```tide check
union Msg {
    Add: i32;
    Stop;
}

isolate Counter {
    total: i32;                                 // state: value types, no strings

    init() {                                    // once, at spawn
        self.total = 0;
    }

    on (msg: Msg) {                             // once for each message
        match msg {
            case Add(n) {
                self.total += n;
                send(sender, Msg.Add(self.total));  // reply
            }
            case Stop {
                stop_isolates();                // end the program
            }
        }
    }
}

isolate Root {
    counter: Handle<Counter>;

    init() {
        self.counter = spawn(Counter);          // start another isolate
        send(self.counter, Msg.Add(40));        // queue a message
        send(self.counter, Msg.Add(2));
    }

    on (msg: Msg) {
        match msg {
            case Add(total) {
                println("total", total);
                if total == 42 {
                    after(10, 1);               // timer: 10 ms, tag 1
                }
            }
            case Stop {}
        }
    }

    on_timer (tag: i32) {                       // when a timer fires
        send(self.counter, Msg.Stop);
    }
}

fn main(): void {
    run_isolates(1, Root);                      // 1 shard, Root is the first isolate
}
```

```
total 40
total 42
```

## Parallel blocks and externs

Taught in [Parallel blocks](/docs/tour/parallel) and [Calling Odin](/docs/tour/extern).

```tide
extern "core:math" fn sqrt_f64(x: f64): f64 as math_sqrt;   // an Odin procedure
extern fn abs(n: i32): i32;                                 // a C function

fn sum(xs: &i32[], lo: i32, hi: i32, out: &mut i32): void {
    var acc = 0;
    for i in lo..hi { acc += xs[i]; }
    out = acc;
}

fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 8);

        parallel for (let i, x of xs) {         // passes on threads
            xs[i] = abs(i - 4);                 // may write only xs[i]
        }

        var left = 0;
        var right = 0;
        parallel {                              // tasks on threads, joined at the brace
            task sum(&xs, 0, 4, &mut left);
            task sum(&xs, 4, 8, &mut right);
        }
        println(left, right, math_sqrt(16.0));
    }
}
```

```output
10 6 4
```

## Declarations

Every declaration that can stand at the top level of a file. `pub` may go in front of all but `import`, `test` and `impl`.

| Form | Declares | Chapter |
| --- | --- | --- |
| `import "path";` `import "path" as m;` | The use of another file | [Modules](/docs/tour/modules) |
| `const NAME: T = expr;` | A constant | [Values](/docs/tour/values) |
| `type Name = T;` | An alias for a value type | [Structs](/docs/tour/structs) |
| `struct Name { field: T; other: T = expr; use Base; }` | A struct | [Structs](/docs/tour/structs) |
| `enum Name { A, B }` | An enum | [Enums and unions](/docs/tour/enums-and-unions) |
| `union Name { A: T; B; }` | A tagged union | [Enums and unions](/docs/tour/enums-and-unions) |
| `fn name(a: T, b: &T, c: &mut T): R { }` | A function | [Functions](/docs/tour/functions) |
| `impl Name { fn m(&self): R { } }` | Methods | [Structs](/docs/tour/structs) |
| `trait Name { fn m(&self): R; }` | A trait | [Traits](/docs/tour/traits) |
| `impl Trait for Name { }` | That a type has a trait | [Traits](/docs/tour/traits) |
| `struct Name<T> { }` `fn name<T: Trait>(x: T): R { }` `impl<T> Name<T> { }` | Generic forms | [Generics](/docs/tour/generics) |
| `isolate Name { field: T; init() { } on (m: T) { } on_timer (tag: i32) { } }` | An isolate | [Isolates](/docs/tour/isolates) |
| `extern "pkg" fn name(a: T): R as local;` | An Odin procedure | [Calling Odin](/docs/tour/extern) |
| `extern fn name(a: T): R;` | A C function | [Calling Odin](/docs/tour/extern) |
| `test "name" { }` | A test | [Testing](/docs/tour/testing) |

## Statements

| Form | Chapter |
| --- | --- |
| `let x = e;` `let x: T = e;` `var x = e;` | [Values](/docs/tour/values) |
| `x = e;` `x.f = e;` `xs[i] = e;` `x += e;` | [Values](/docs/tour/values) |
| `_ = e;` | [Functions](/docs/tour/functions) |
| `return;` `return e;` | [Functions](/docs/tour/functions) |
| `if c { } else if d { } else { }` | [Control flow](/docs/tour/control-flow) |
| `while c { }` | [Control flow](/docs/tour/control-flow) |
| `for i in a..b { }` `for i in a..=b { }` | [Control flow](/docs/tour/control-flow) |
| `for (var i = 0; i < n; i += 1) { }` | [Control flow](/docs/tour/control-flow) |
| `for (let x of xs) { }` `for (let i, x of xs) { }` `for (let k, v of map) { }` | [Arrays and slices](/docs/tour/arrays-and-slices) |
| `break;` `continue;` | [Control flow](/docs/tour/control-flow) |
| `match e { case P { } case A \| B { } case P if c { } default { } }` | [Enums and unions](/docs/tour/enums-and-unions) |
| `defer stmt;` `defer { }` | [Option and Result](/docs/tour/option-and-result) |
| `arena name { }` `arena name(bytes) { }` | [Arenas](/docs/tour/arenas) |
| `pool name { }` | [Pools](/docs/tour/pools) |
| `parallel { task f(a); task g(b); }` | [Parallel blocks](/docs/tour/parallel) |
| `parallel for (let i, x of xs) { }` | [Parallel blocks](/docs/tour/parallel) |

There is no bare block statement. Parentheses around the header of `if`, `while`, `for` and `match` are optional.

## Types

| Type | Meaning | Chapter |
| --- | --- | --- |
| `i8` `i16` `i32` `i64` | Signed integers. A literal is `i32` unless the context expects another | [Values](/docs/tour/values) |
| `u8` `u16` `u32` `u64` | Unsigned integers. A character literal is `u8` | [Values](/docs/tour/values) |
| `int` | Signed integer of the machine's word size | [Values](/docs/tour/values) |
| `f32` `f64` | Floating point. A literal is `f64` unless the context expects `f32` | [Values](/docs/tour/values) |
| `bool` | `true` or `false` | [Values](/docs/tour/values) |
| `string` | Immutable bytes | [Strings](/docs/tour/strings) |
| `Json` | A string that holds JSON text | [JSON](/docs/tour/json) |
| `[N]T` | Fixed array, a value | [Arrays and slices](/docs/tour/arrays-and-slices) |
| `T[]` | Slice, a view | [Arrays and slices](/docs/tour/arrays-and-slices) |
| `List<T>` | Growable sequence in an arena or pool | [Lists and maps](/docs/tour/lists-and-maps) |
| `Map<K, V>` | Hash map in an arena or pool | [Lists and maps](/docs/tour/lists-and-maps) |
| `Arena` | An allocator, only as the parameter type `&mut Arena` | [Arenas](/docs/tour/arenas) |
| `fn(A, B): R` | Function pointer | [Lambdas](/docs/tour/lambdas) |
| `Handle<Iso>` | The address of a running isolate | [Isolates](/docs/tour/isolates) |
| `Option<T>` `Result<T, E>` | Unions from `std/result` | [Option and Result](/docs/tour/option-and-result) |
| `Name` `Name<T>` | A struct, enum, union or alias | [Structs](/docs/tour/structs) |

Slices, lists, maps and `Arena` are not value types. They can be a local or a parameter. They cannot be a field, a payload, a constant, an alias target or a return type.

## Parameter modes

| Parameter | Argument | The function may |
| --- | --- | --- |
| `x: T` | `e` | Read its own copy |
| `x: &T` | `&v` | Read the caller's value |
| `x: &mut T` | `&mut v` | Read and change the caller's value |
| `a: &mut Arena` | `&mut arena_or_pool` | Allocate in the caller's arena or pool |
| `&self` `&mut self` `self` | `v.method()` | The same three, for a method's receiver |

A borrow, `&v` or `&mut v`, can be written only as an argument. Taught in [Functions](/docs/tour/functions) and [The five invariants](/docs/tour/the-five-invariants).

## Operators

Lowest precedence first. Binary operators are left-associative.

| Level | Operator | Operands | Result |
| --- | --- | --- | --- |
| 1 | `a ?? b` | A union with `Some`/`None` or `Ok`/`Err`, or a `Json`, and a fallback | The payload, or `b` |
| 2 | `\|\|` | `bool` | `bool` |
| 3 | `&&` | `bool` | `bool` |
| 4 | `\|` | Two values of one integer type | The same type |
| 5 | `^` | Two values of one integer type | The same type |
| 6 | `&` | Two values of one integer type | The same type |
| 7 | `==` `!=` | Two values of one primitive type or one enum type | `bool` |
| 8 | `<` `<=` `>` `>=` | Two values of one numeric type | `bool` |
| 9 | `<<` `>>` | Two values of one integer type | The same type |
| 10 | `+` | Two values of one numeric type, or two strings | The same type |
| 10 | `-` | Two values of one numeric type | The same type |
| 11 | `*` `/` | Two values of one numeric type | The same type |
| 11 | `%` | Two values of one integer type | The same type |
| 12 | `e as T` | Numeric to numeric, enum to or from an integer, `string` to or from `Json` | `T` |
| 13 | `-e` | Numeric | The same type |
| 13 | `!e` | `bool` | `bool` |
| 13 | `~e` | Integer | The same type |
| 14 | `e.f` `e[i]` `e[lo..hi]` `e(args)` `e.m(args)` | Field, index, slice view, call, method call | |
| 14 | `e?` | A union with `Some`/`None` or `Ok`/`Err` | The payload, or an early return of the failure |

Assignment is a statement, not an operator.

| Assignment | Target |
| --- | --- |
| `=` | Any mutable variable, field path or element |
| `+=` `-=` `*=` `/=` | Numeric |
| `%=` `&=` `\|=` `^=` `<<=` `>>=` | Integer |

There are no implicit conversions. Both operands of an operator have one type. Structs, unions and arrays cannot be compared with `==`. Taught in [Values](/docs/tour/values).

## Built-in functions

| Function | Meaning | Chapter |
| --- | --- | --- |
| `print(a, b, ...)` | Write the arguments, separated by spaces | [Hello, Tide](/docs/tour/hello) |
| `println(a, b, ...)` | The same, then a new line | [Hello, Tide](/docs/tour/hello) |
| `assert(cond)` `assert(cond, msg)` | Stop the program, or fail the current test, when `cond` is `false` | [Testing](/docs/tour/testing) |
| `clamp(v, lo, hi)` | `v` limited to `lo..hi`. Three values of one numeric type | [Values](/docs/tour/values) |
| `alloc(a, T, n)` | A slice of `n` zeroed `T` from the arena or pool `a` | [Arenas](/docs/tour/arenas) |
| `json_from(s)` | The string `s` as `Json` | [JSON](/docs/tour/json) |
| `spawn(Iso)` | Start an isolate. Returns `Handle<Iso>` | [Isolates](/docs/tour/isolates) |
| `send(target, msg)` | Queue a message. Returns `0`, or `-1` on failure | [Isolates](/docs/tour/isolates) |
| `after(delay_ms, tag)` | Set a timer on the running isolate | [Isolates](/docs/tour/isolates) |
| `self_handle()` | The running isolate's address, an `i64` | [Isolates](/docs/tour/isolates) |
| `run_isolates(shards, Root)` | Start the isolate runtime | [Isolates](/docs/tour/isolates) |
| `stop_isolates()` | Stop the runtime and end the program | [Isolates](/docs/tour/isolates) |

`print`, `println`, `assert` and the six isolate functions cannot be redefined.

Four more forms look like calls and are keywords.

| Form | Meaning | Chapter |
| --- | --- | --- |
| `json(expr)` | Any value as JSON text | [JSON](/docs/tour/json) |
| `json { key: expr, other }` | An object as JSON text | [JSON](/docs/tour/json) |
| `json_parse<T>(s)` | Decode `s` into a `T`. Missing fields take their defaults | [JSON](/docs/tour/json) |
| `json_try_parse<T>(s)` | Decode `s` into a `Result<T, string>` | [JSON](/docs/tour/json) |

## Built-in methods

| On | Method | Result |
| --- | --- | --- |
| `string` | `s.len` | Length in bytes, `i32` |
| `string` | `s[i]` `s[lo..hi]` | A `u8`, a string view |
| `string` | `s.trim()` `s.lower()` `s.upper()` | `string` |
| `string` | `s.contains(t)` `s.starts_with(t)` `s.ends_with(t)` | `bool` |
| `string` | `s.index_of(t)` | `i32`, or `-1` |
| `string` | `s.slice(lo, hi)` | `string` |
| `string` | `s.parse_i64(fallback)` | `i64` |
| Slice, array | `xs.len` `xs[i]` `xs[lo..hi]` | Count, element, view |
| Arena, pool | `a.alloc(T, n)` `a.list(T)` `a.list(T, cap)` `a.map(K, V)` `a.map(K, V, cap)` | A slice, a list, a map |
| `List<T>` | `l.push(x)` `l.pop()` `l.clear()` | Append, remove the last, remove all |
| `List<T>` | `l.len` `l[i]` `l[lo..hi]` | Count, element, view |
| `Map<K, V>` | `m.set(k, v)` `m.get(k, fallback)` `m.has(k)` `m.del(k)` `m.len` | Insert, read, test, remove, count |
| `Json` | `j.key` `j[i]` `j.len` | Member, element, array length |
| `Json` | `j.str()` `j.i64()` `j.bool()` | The value, or `""`, `0`, `false` |
| `Json` | `j.raw()` `j.compact()` `j.is_valid()` `j.has(key)` | The text, the text without spare whitespace, two tests |

Taught in [Strings](/docs/tour/strings), [Lists and maps](/docs/tour/lists-and-maps) and [JSON](/docs/tour/json).

## Diagnostic codes

Every error the compiler reports carries a code. `tide check`, `tide run` and `tide build` print it in brackets after `error`.

| Code | Meaning | Chapter |
| --- | --- | --- |
| `LEX` | The text cannot be split into tokens: an unclosed string, raw string, comment or character literal, or an escape that does not exist | [Hello, Tide](/docs/tour/hello) |
| `PARSE` | The tokens do not form a program: a missing `;`, a misplaced keyword, a form the grammar does not have | [Hello, Tide](/docs/tour/hello) |
| `LOAD` | A file could not be loaded: an import that is not found, a cycle of imports, a private name used from another file | [Modules](/docs/tour/modules) |
| `CAP` | A dependency needs a capability it was not granted | [Packages and capabilities](/docs/tour/packages) |
| `TYPE` | A value has the wrong type for its place, a call does not fit the function, or a type or function is declared twice | [Values](/docs/tour/values) |
| `SCOPE` | A variable, function, struct or isolate is not defined where it is used, or a variable is declared twice in one scope | [Values](/docs/tour/values) |
| `INV-1` | A reference, slice, list, map or arena is stored where only plain values may be | [The five invariants](/docs/tour/the-five-invariants) |
| `INV-2` | Something immutable is changed | [The five invariants](/docs/tour/the-five-invariants) |
| `INV-3` | Two borrows conflict: one writer and anyone else, in one call or across parallel work | [The five invariants](/docs/tour/the-five-invariants) |
| `INV-4` | A slice, list or map would outlive the memory it points into | [The five invariants](/docs/tour/the-five-invariants) |
| `INV-5` | Something is not initialized, a `match` does not cover every case, a path does not return, or `break`, `continue` or `return` is misplaced | [The five invariants](/docs/tour/the-five-invariants) |

`LEX`, `PARSE`, `TYPE`, `SCOPE` and `INV-1` to `INV-5` are printed as `error[CODE]: message` with the file, line, column and source line. `LOAD` and `CAP` are printed as `error[ERROR]: [LOAD] message` and `error[ERROR]: [CAP] message`, without a source line.

Three more tags come from the tools around the compiler.

| Tag | Meaning | Chapter |
| --- | --- | --- |
| `[RUNTIME]` | The interpreter stopped a running program: a failed `assert`, an index out of bounds, an extern it does not implement, the step limit | [The toolchain](/docs/tour/toolchain) |
| `[PKG]` | A package command failed: no `tide.json`, a source it cannot read, a hash that does not match the lock file | [Packages and capabilities](/docs/tour/packages) |
| `odin check: FAIL` | Odin refused the generated code. Most often an `extern` whose signature does not match | [Calling Odin](/docs/tour/extern) |

One small program for each code the compiler gives follows.

`LEX`: the string never closes.

```tide reject LEX
fn main(): void {
    let s = "no closing quote;
}
```

`PARSE`: the statement has no `;`.

```tide reject PARSE
fn main(): void {
    let x = 1
}
```

`LOAD`: the imported file does not exist.

```tide reject LOAD
import "no_such_file.tide";

fn main(): void {
}
```

`SCOPE`: no variable has this name.

```tide reject SCOPE
fn main(): void {
    println(missing);
}
```

`TYPE`: a string is not an `i32`.

```tide reject TYPE
fn main(): void {
    let n: i32 = "seven";
}
```

`INV-1`: a struct field cannot be a slice.

```tide reject INV-1
struct Holder {
    items: i32[];
}

fn main(): void {
}
```

`INV-2`: a `let` cannot be assigned.

```tide reject INV-2
fn main(): void {
    let n = 1;
    n = 2;
}
```

`INV-3`: one variable is lent with `&mut` twice in one call.

```tide reject INV-3
fn swap(a: &mut i32, b: &mut i32): void {
}

fn main(): void {
    var n = 1;
    swap(&mut n, &mut n);
}
```

`INV-4`: a slice from the inner arena is assigned to a variable that outlives it.

```tide reject INV-4
fn main(): void {
    arena outer {
        var kept = alloc(outer, i32, 1);
        arena inner {
            kept = alloc(inner, i32, 4);
        }
    }
}
```

`INV-5`: the `match` has no arm for `Red`.

```tide reject INV-5
enum Light { Red, Green }

fn go(l: Light): bool {
    match l {
        case Green { return true; }
    }
}

fn main(): void {
}
```

## Commands

Taught in [The toolchain](/docs/tour/toolchain) and [Packages and capabilities](/docs/tour/packages).

| Command | Does |
| --- | --- |
| `tide run [file]` | Check, then run in the interpreter |
| `tide build [file] [-o out] [--release] [--target os/arch] [--timings]` | Check, then build a native program with Odin |
| `tide check [file]` | Check, then run `odin check` on the generated code |
| `tide emit [file] [-o out.odin]` | Print or write the generated Odin |
| `tide test [path] [-t text] [--native]` | Run the tests of every `*_test.tide` under `path` |
| `tide fmt <file> [--write]` | Print the formatted file, or rewrite it |
| `tide lsp` | Start the language server |
| `tide init [name] [--lib]` | Make a project or a library |
| `tide add <source> [--as name] [--allow io,net,os,ffi]` | Add a dependency |
| `tide install` | Fetch and verify dependencies |
| `tide audit` | Report each dependency's integrity and capabilities |
| `tide --version` `tide --help` | Print the version, the usage |

## What to remember

- A program is declarations. It starts at `fn main(): void`.
- `let` is fixed, `var` can change. Types are inferred or written after `:`.
- Data is plain values: structs, enums, unions, fixed arrays.
- Memory that grows comes from an `arena` or a `pool` and ends with its block.
- `&` lends for reading, `&mut` for writing, and only for the length of a call.
- A failure is a value: `Option`, `Result`, `?`, `??`.
- `match` covers every case or has `default`.
- Five invariants, `INV-1` to `INV-5`, are checked before anything runs.
