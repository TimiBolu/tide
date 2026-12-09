# Option and Result

Some values may be absent, and some work may fail. Tide has no null and no exceptions. This chapter shows the two unions that carry absence and failure, the operators `?` and `??` that read them, and `defer`, which runs cleanup however a block ends.

## Two unions from the standard library

`Option` and `Result` are ordinary unions, of the kind [Enums and unions](/docs/tour/enums-and-unions) taught. They are declared in the standard library file `std/result`:

```tide fragment
pub union Option<T> { Some: T; None; }
pub union Result<T, E> { Ok: T; Err: E; }
```

The names in angle brackets stand for types that the user of the union fills in. `Option<i32>` is a union whose `Some` holds an `i32`. `Result<i32, string>` is a union whose `Ok` holds an `i32` and whose `Err` holds a `string`. [Generics](/docs/tour/generics) explains how such declarations are written. Using them needs only this chapter.

A program that uses either one begins with an import:

```tide fragment
import "std/result";
```

## A value that may be absent

`Option<T>` has two variants. `Some` holds a value of type `T`. `None` holds nothing.

A variant is built by writing the union's name with its type, a dot, and the variant.

```tide
import "std/result";

fn main(): void {
    let found = Option<i32>.Some(4);
    let missing = Option<i32>.None;

    match found {
        case Some(n) { println("found", n); }
        case None { println("nothing"); }
    }
    match missing {
        case Some(n) { println("found", n); }
        case None { println("nothing"); }
    }
}
```

```output
found 4
nothing
```

The value inside `Some` is reached only through `match`. There is no way to take it out without saying what happens for `None`.

## Returning an Option

A function that may have no answer returns an `Option`.

Inside a function whose return type is a union, a variant that has a payload can be written by its bare name. `return Some(i);` builds an `Option<i32>` because the function returns `Option<i32>`. A variant without a payload has no short form, so `None` is written in full.

```tide
import "std/result";

fn index_of(xs: [4]i32, want: i32): Option<i32> {
    for (let i, x of xs) {
        if x == want {
            return Some(i);
        }
    }
    return Option<i32>.None;
}

fn report(r: Option<i32>): void {
    match r {
        case Some(i) { println("at index", i); }
        case None { println("not there"); }
    }
}

fn main(): void {
    let xs: [4]i32 = [10, 20, 30, 40];
    report(index_of(xs, 30));
    report(index_of(xs, 99));
}
```

```output
at index 2
not there
```

`[4]i32` is an array of four `i32`. The next chapter, [Arrays and slices](/docs/tour/arrays-and-slices), teaches arrays in full.

## A default with `??`

`a ?? b` reads an `Option` in one step. When `a` is `Some`, the result is the value inside. When `a` is `None`, the result is `b`. The type of `b` is the type inside the `Option`.

```tide
import "std/result";

fn first_even(xs: [3]i32): Option<i32> {
    for (let x of xs) {
        if x % 2 == 0 {
            return Some(x);
        }
    }
    return Option<i32>.None;
}

fn main(): void {
    let a: [3]i32 = [3, 8, 5];
    let b: [3]i32 = [3, 7, 5];
    println(first_even(a) ?? -1);
    println(first_even(b) ?? -1);
}
```

```output
8
-1
```

`??` binds more loosely than every other operator. `x ?? 1 + 1` means `x ?? (1 + 1)`. Use parentheses to add to the result.

```tide
import "std/result";

fn main(): void {
    let x = Option<i32>.Some(10);
    println(x ?? 1 + 1);
    println((x ?? 1) + 1);
}
```

```output
10
11
```

Write a plain value on the right of `??`, not a call that prints or changes something. The interpreter evaluates the right side only when it is needed, and a native build always evaluates it. The result is the same either way. Only a side effect on the right would show the difference.

## An Option in a struct

A struct field can be an `Option`. A struct literal that leaves the field out gives it `None`.

```tide
import "std/result";

struct User {
    name: string;
    age: Option<i32>;
}

fn main(): void {
    let ada = User { name: "Ada", age: Option<i32>.Some(36) };
    let bob = User { name: "Bob" };
    println(ada.name, ada.age ?? 0);
    println(bob.name, bob.age ?? 0);
}
```

```output
Ada 36
Bob 0
```

## Work that may fail

`Result<T, E>` has two variants. `Ok` holds the answer, of type `T`. `Err` holds the reason for failure, of type `E`. A `string` is a common choice for `E`.

Both variants have a payload, so both have the short form inside a function that returns the `Result`.

```tide
import "std/result";

fn divide(a: i32, b: i32): Result<i32, string> {
    if b == 0 {
        return Err("division by zero");
    }
    return Ok(a / b);
}

fn main(): void {
    match divide(12, 4) {
        case Ok(v) { println("ok", v); }
        case Err(msg) { println("failed:", msg); }
    }
    match divide(1, 0) {
        case Ok(v) { println("ok", v); }
        case Err(msg) { println("failed:", msg); }
    }
}
```

```output
ok 3
failed: division by zero
```

The caller cannot use the answer without also writing an arm for `Err`. A `match` that leaves a variant out is refused, as [Enums and unions](/docs/tour/enums-and-unions) showed.

## Building a Result outside a function that returns one

The short forms `Ok(...)`, `Err(...)` and `Some(...)` look only at the return type of the function they are written in. In `main`, which returns `void`, write the union in full.

```tide
import "std/result";

fn main(): void {
    let good = Result<i32, string>.Ok(7);
    let bad = Result<i32, string>.Err("no value");
    println(good ?? 0);
    println(bad ?? 0);
}
```

```output
7
0
```

`??` works on a `Result` as it does on an `Option`. It gives the `Ok` value, or the right side when the value is `Err`. The reason inside `Err` is dropped.

## Ignoring a payload

A binding named `_` matches a variant and ignores what it holds.

```tide
import "std/result";

fn divide(a: i32, b: i32): Result<i32, string> {
    if b == 0 {
        return Err("division by zero");
    }
    return Ok(a / b);
}

fn worked(r: Result<i32, string>): bool {
    match r {
        case Ok(_) { return true; }
        case Err(_) { return false; }
    }
}

fn main(): void {
    println(worked(divide(8, 2)));
    println(worked(divide(8, 0)));
}
```

```output
true
false
```

## Match as an expression

A `match` can yield a value. Each arm is `pattern => value`. This turns an `Option` or a `Result` into another value in one statement.

```tide
import "std/result";

fn divide(a: i32, b: i32): Result<i32, string> {
    if b == 0 {
        return Err("division by zero");
    }
    return Ok(a / b);
}

fn main(): void {
    let r = divide(9, 3);
    let text = match r {
        case Ok(v) => "the answer is ${v}",
        case Err(msg) => "error: ${msg}"
    };
    println(text);
}
```

```output
the answer is 3
```

## Guards on a variant

An arm may carry a guard. The arm is taken only when the variant matches and the guard is `true`. A guarded arm does not count toward covering the variant, so an unguarded arm for it follows.

```tide
import "std/result";

fn describe(r: Option<i32>): string {
    match r {
        case Some(n) if n > 100 { return "large"; }
        case Some(n) { return "small ${n}"; }
        case None { return "nothing"; }
    }
}

fn main(): void {
    println(describe(Option<i32>.Some(500)));
    println(describe(Option<i32>.Some(5)));
    println(describe(Option<i32>.None));
}
```

```output
large
small 5
nothing
```

## Passing failure up with `?`

A function often calls another that may fail, and can do nothing about the failure except report it to its own caller. Written with `match`, that is four lines for every call.

`expr?` does it in one character. If the value is `Ok(v)`, the result of `expr?` is `v` and the function goes on. If the value is `Err(e)`, the enclosing function returns that `Err` at once.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("${n} is odd");
    }
    return Ok(n / 2);
}

fn quarter(n: i32): Result<i32, string> {
    let h = half(n)?;
    let q = half(h)?;
    return Ok(q);
}

fn show(r: Result<i32, string>): void {
    match r {
        case Ok(v) { println("ok", v); }
        case Err(msg) { println("failed:", msg); }
    }
}

fn main(): void {
    show(quarter(8));
    show(quarter(6));
    show(quarter(3));
}
```

```output
ok 2
failed: 3 is odd
failed: 3 is odd
```

`quarter(8)` passes both steps. `quarter(6)` passes the first and fails at the second, with the message the second call made. `quarter(3)` fails at the first, and the second call never runs.

## `?` on an Option

`?` works the same way on an `Option`. `Some(v)` gives `v`. `None` makes the enclosing function return `None`.

```tide
import "std/result";

fn first_over(xs: [3]i32, limit: i32): Option<i32> {
    for (let x of xs) {
        if x > limit {
            return Some(x);
        }
    }
    return Option<i32>.None;
}

fn doubled_first_over(xs: [3]i32, limit: i32): Option<i32> {
    let v = first_over(xs, limit)?;
    return Some(v * 2);
}

fn main(): void {
    let xs: [3]i32 = [4, 15, 30];
    println(doubled_first_over(xs, 10) ?? 0);
    println(doubled_first_over(xs, 99) ?? 0);
}
```

```output
30
0
```

## `?` inside a larger expression

`?` is a postfix operator, like a call or an index. It can stand wherever an expression can: in a condition, in an argument, in arithmetic.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("${n} is odd");
    }
    return Ok(n / 2);
}

fn is_big(n: i32): Result<bool, string> {
    if half(n)? > 10 {
        return Ok(true);
    }
    return Ok(false);
}

fn sum_of_halves(a: i32, b: i32): Result<i32, string> {
    return Ok(half(a)? + half(b)?);
}

fn main(): void {
    println(is_big(40) ?? false);
    println(is_big(4) ?? false);
    println(sum_of_halves(10, 20) ?? -1);
    println(sum_of_halves(10, 21) ?? -1);
}
```

```output
true
false
15
-1
```

`is_big` returns `Result<bool, string>` and `half` returns `Result<i32, string>`. The `Ok` types differ and that is allowed. Only the `Err` types must be the same, because the `Err` is what `?` passes up.

Keep an expression with `?` free of other calls that print or change something. In a native build a `?` is evaluated before the rest of the expression it is part of, so in `g() + f()?` the call to `f` runs first.

## Your own union with `?` and `??`

`?` and `??` are not tied to the two unions of `std/result`. They work on any union that has variants named `Ok` and `Err`, or `Some` and `None`. This program declares its own and imports nothing.

```tide
union Parsed {
    Ok: i32;
    Err: string;
}

fn digit(s: string): Parsed {
    if s.len != 1 {
        return Err("want one character, got ${s.len}");
    }
    let c = s[0];
    if c < '0' || c > '9' {
        return Err("'${s}' is not a digit");
    }
    return Ok((c - '0') as i32);
}

fn add_digits(a: string, b: string): Parsed {
    let x = digit(a)?;
    let y = digit(b)?;
    return Ok(x + y);
}

fn main(): void {
    println(add_digits("3", "4") ?? -1);
    match add_digits("3", "x") {
        case Ok(v) { println(v); }
        case Err(msg) { println(msg); }
    }
}
```

```output
7
'x' is not a digit
```

## Two helpers

`std/result` also has two functions that do what `??` does. `unwrap_or(opt, fallback)` reads an `Option`. `result_or(res, fallback)` reads a `Result`.

```tide
import "std/result";

fn main(): void {
    let some = Option<i32>.Some(3);
    let none = Option<i32>.None;
    let bad = Result<i32, string>.Err("broken");
    println(unwrap_or(some, 0), unwrap_or(none, 0));
    println(result_or(bad, -1));
}
```

```output
3 0
-1
```

## Cleanup with `defer`

A function that can leave early, by `return` or by `?`, has many exits. Work that must happen at every exit would have to be written before each one.

`defer` takes one statement and holds it. The statement runs when the enclosing block exits.

```tide
fn main(): void {
    println("open");
    defer println("close");
    println("work");
}
```

```output
open
work
close
```

`close` is printed last, though it is written second.

## Deferred statements run in reverse

Several `defer` statements in one block run in the reverse of the order they were written. What was set up last is cleaned up first.

```tide
fn main(): void {
    defer println("first deferred, runs last");
    defer println("second deferred, runs first");
    println("body");
}
```

```output
body
second deferred, runs first
first deferred, runs last
```

## A deferred block

`defer { ... }` holds several statements. They run in the order written inside the block.

```tide
fn main(): void {
    var count = 0;
    defer {
        println("count was", count);
        println("done");
    }
    count += 5;
    println("working");
}
```

```output
working
count was 5
done
```

The deferred block sees `count` as it is when the block runs, which is 5.

## `defer` runs on every exit

A deferred statement runs when the block ends in any way: by reaching the end, by `return`, and so by `?` too.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("${n} is odd");
    }
    return Ok(n / 2);
}

fn work(n: i32): Result<i32, string> {
    println("start", n);
    defer println("finish", n);
    let h = half(n)?;
    println("halved to", h);
    return Ok(h);
}

fn main(): void {
    println(work(8) ?? -1);
    println(work(7) ?? -1);
}
```

```output
start 8
halved to 4
finish 8
4
start 7
finish 7
-1
```

`work(7)` leaves at the `?`. The line `halved to` is skipped and `finish 7` still prints.

## `defer` belongs to its block

The block is the nearest pair of braces, not the function. A `defer` in a loop body runs at the end of every pass, and also when `break` or `continue` leaves the pass.

```tide
fn main(): void {
    for i in 0..4 {
        defer println("end of pass", i);
        if i == 1 {
            continue;
        }
        if i == 3 {
            break;
        }
        println("pass", i);
    }
    println("after the loop");
}
```

```output
pass 0
end of pass 0
end of pass 1
pass 2
end of pass 2
end of pass 3
after the loop
```

## When the compiler says no

`Option` and `Result` do not exist until `std/result` is imported.

```tide reject TYPE
fn find(): Option<i32> {
    return Option<i32>.None;
}

fn main(): void {
    println(find() ?? 0);
}
```

The short form `Some(3)` is read from the enclosing function's return type. `main` returns `void`, so there is no union to build and `Some` is an unknown name.

```tide reject SCOPE
import "std/result";

fn main(): void {
    let x = Some(3);
    println(x ?? 0);
}
```

`None` has no payload, so it has no short form even in a function that returns an `Option`.

```tide reject SCOPE
import "std/result";

fn find(): Option<i32> {
    return None;
}

fn main(): void {
    println(find() ?? 0);
}
```

`?` returns from the enclosing function, so that function must return a union that can carry the failure. `main` returns `void`.

```tide reject TYPE
import "std/result";

fn half(n: i32): Result<i32, string> {
    return Ok(n / 2);
}

fn main(): void {
    let h = half(4)?;
    println(h);
}
```

The `Err` passed up must have the type the enclosing function's `Err` holds. Here `half` fails with a `string` and `count` fails with an `i32`.

```tide reject TYPE
import "std/result";

fn half(n: i32): Result<i32, string> {
    return Ok(n / 2);
}

fn count(n: i32): Result<i32, i32> {
    let h = half(n)?;
    return Ok(h);
}

fn main(): void {
    println(count(4) ?? 0);
}
```

A deferred statement runs while the block is already leaving. It cannot contain `return`, `break` or `continue`.

```tide reject INV-5
fn main(): void {
    defer {
        return;
    }
    println("body");
}
```

## What to remember

- `import "std/result";` brings in `Option<T>` and `Result<T, E>`.
- `Option<T>` is `Some` with a value or `None`. `Result<T, E>` is `Ok` with a value or `Err` with a reason.
- Build one in full with `Option<i32>.Some(4)`, `Option<i32>.None`, `Result<i32, string>.Ok(7)`.
- In a function that returns the union, `Some(v)`, `Ok(v)` and `Err(e)` are enough. `None` is always written in full.
- Read one with `match`. Every variant needs an arm.
- `a ?? b` gives the value inside `a`, or `b` when `a` is `None` or `Err`. It has the lowest precedence of all operators.
- `expr?` gives the value inside, or returns the `None` or `Err` from the enclosing function at once.
- `?` needs an enclosing function that returns a union with the same failing variant, and for `Err` the same payload type.
- `?` and `??` work on any union with variants named `Ok` and `Err`, or `Some` and `None`.
- `defer` runs a statement when its block exits, on every way out, in reverse order of writing.
- A deferred statement cannot contain `return`, `break` or `continue`.
