# Testing

A test is a named block of code that checks the program. This chapter covers `assert`, `test` blocks, the `tide test` command and what it prints, how to test a function that can fail, and where to keep tests.

## `assert`

`assert(cond)` checks that a condition is `true`. When it is, nothing happens and the program goes on.

```tide
fn double(x: i32): i32 {
    return x * 2;
}

fn main(): void {
    assert(double(4) == 8);
    assert(double(0) == 0);
    println("all good");
}
```

```output
all good
```

## `assert` with a message

A second argument, a `string`, says what was expected. It is shown when the assertion fails.

```tide
fn double(x: i32): i32 {
    return x * 2;
}

fn main(): void {
    assert(double(4) == 8, "4 doubled is 8");
    println("all good");
}
```

```output
all good
```

Write the message as the fact that should hold. It is what you will read when the check fails.

## A failed `assert` stops the program

Outside a test, an assertion that fails ends the program at that line.

```tide check
fn main(): void {
    println("start");
    assert(1 + 1 == 3, "one and one is three");
    println("never printed");
}
```

`tide run` reports the message and exits with a non-zero status:

```
error[ERROR]: [RUNTIME] Assertion failed: one and one is three
```

Use `assert` in a program for things that must be true if the program is correct. For errors that can really happen, such as bad input, return a `Result` as in [Option and Result](/docs/tour/option-and-result).

## A test block

`test "name" { ... }` declares a test. It is written at the top level of a file, beside the functions. The name is a string and says what the test checks.

```tide
fn double(x: i32): i32 {
    return x * 2;
}

test "double doubles" {
    assert(double(4) == 8, "4 doubled is 8");
}

test "double of zero is zero" {
    assert(double(0) == 0);
}

fn main(): void {
    println(double(21));
}
```

```output
42
```

`tide run` and `tide build` do not run test blocks. The program starts at `main` as always. The compiler still checks the tests, so a test that does not compile is an error.

## `tide test`

`tide test` runs the test blocks. Give it a file. With the program above saved as `calc.tide`:

```sh
tide test calc.tide
```

```

calc.tide:
  ✓ double doubles [3.41ms]
  ✓ double of zero is zero [0.07ms]

2 pass, 0 fail (1 file) [12.15ms]
```

Read the report from the top.

- The file's name, then one line for each test in the order they are written.
- `✓` marks a test that passed. The time it took is in brackets.
- The last line counts the tests that passed and failed, the files, and the total time. The times differ from run to run.

`main` is not run.

## A test that fails

Add a test that expects the wrong answer, and one whose `assert` has no message.

```tide
fn double(x: i32): i32 {
    return x * 2;
}

test "double doubles" {
    assert(double(4) == 8, "4 doubled is 8");
}

test "double of five" {
    assert(double(5) == 11, "5 doubled is 11");
}

test "double of zero is zero" {
    assert(double(0) == 0);
}

test "no message" {
    assert(double(1) == 3);
}

fn main(): void {
    println(double(21));
}
```

```output
42
```

```sh
tide test wrong.tide
```

```

wrong.tide:
  ✓ double doubles [3.48ms]
  ✗ double of five [0.24ms]
      [RUNTIME] Assertion failed: 5 doubled is 11
  ✓ double of zero is zero [0.03ms]
  ✗ no message [0.03ms]
      [RUNTIME] Assertion failed: Assertion failed

2 pass, 2 fail (1 file) [12.18ms]
```

- `✗` marks a test that failed. The line under it carries the message of the `assert`.
- An `assert` without a message reports only `Assertion failed`. This is the reason to write messages.
- A failed test does not stop the run. The tests after it still run.
- When any test fails, `tide test` exits with status 1. When all pass it exits with 0. A script can use that to stop a build.

Inside a test, a failed `assert` marks the test as failed. Outside a test, as shown before, it stops the program.

## What a test may contain

A test block is a function that takes nothing and returns nothing. Its body is ordinary code: variables, loops, arenas, calls. A test may hold several assertions, and passes when all of them hold.

```tide
fn sum(xs: i32[]): i32 {
    var total = 0;
    for (let x of xs) {
        total += x;
    }
    return total;
}

test "sum adds every element" {
    let xs = [1, 2, 3, 4];
    assert(sum(xs[0..4]) == 10, "1 + 2 + 3 + 4");
    assert(sum(xs[0..2]) == 3, "1 + 2");
    assert(sum(xs[0..0]) == 0, "nothing");
}

test "a list grows by one per push" {
    arena a {
        var names = a.list(string);
        for i in 0..5 {
            names.push("n${i}");
            assert(names.len == i + 1, "len after push");
        }
    }
}

test "clamp keeps a value in range" {
    assert(clamp(12, 0, 10) == 10, "above");
    assert(clamp(-3, 0, 10) == 0, "below");
    assert(clamp(5, 0, 10) == 5, "inside");
}

fn main(): void {
    let xs = [5, 6];
    println(sum(xs[0..2]));
}
```

```output
11
```

`clamp(v, lo, hi)` is a built-in function. It returns `v` limited to the range from `lo` to `hi`. The three values have one numeric type.

A bare `return;` leaves a test early.

## Helpers for tests

Tests are code, and repeated code goes in a function. A helper that asserts can be called from many tests.

```tide
fn double(x: i32): i32 {
    return x * 2;
}

fn expect_double(input: i32, want: i32): void {
    assert(double(input) == want, "double(${input}) should be ${want}");
}

test "double of small numbers" {
    expect_double(1, 2);
    expect_double(2, 4);
    expect_double(3, 6);
}

test "double of negative numbers" {
    expect_double(-1, -2);
    expect_double(-50, -100);
}

fn main(): void {
    expect_double(21, 42);
    println("checked");
}
```

```output
checked
```

The message is built with interpolation, so a failure names the input that broke.

## Test a function that can fail

A function that returns a `Result` has two kinds of outcome, and both need tests: the value when it works, and the error when it does not.

For the success, `??` gives the value or a fallback that the test would never accept. For the failure, `match` reaches the error.

```tide
import "std/result";

fn discount(amount: i32, percent: i32): Result<i32, string> {
    if percent < 0 || percent > 100 {
        return Err("percent out of range");
    }
    return Ok(amount - amount * percent / 100);
}

test "discount takes a percent off" {
    assert((discount(200, 25) ?? -1) == 150, "25% off 200");
    assert((discount(80, 0) ?? -1) == 80, "0% off");
}

test "discount refuses a percent above 100" {
    match discount(200, 120) {
        case Ok(_) {
            assert(false, "expected an error");
        }
        case Err(msg) {
            assert(msg == "percent out of range", "the message");
        }
    }
}

test "discount refuses a negative percent" {
    match discount(200, -5) {
        case Ok(_) {
            assert(false, "expected an error");
        }
        case Err(_) {
            assert(true);
        }
    }
}

fn main(): void {
    println(discount(200, 25) ?? -1);
}
```

```output
150
```

`assert(false, "...")` fails whenever it is reached. It marks a branch the test must not take.

## A helper for results

The `match` above is the same in every such test. Put it in helpers.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("odd number");
    }
    return Ok(n / 2);
}

fn expect_ok(r: Result<i32, string>, want: i32): void {
    match r {
        case Ok(v) {
            assert(v == want, "got ${v}, want ${want}");
        }
        case Err(msg) {
            assert(false, "unexpected error: " + msg);
        }
    }
}

fn expect_err(r: Result<i32, string>, want: string): void {
    match r {
        case Ok(v) {
            assert(false, "expected an error, got ${v}");
        }
        case Err(msg) {
            assert(msg == want, "wrong error: " + msg);
        }
    }
}

test "half of an even number" {
    expect_ok(half(10), 5);
    expect_ok(half(0), 0);
}

test "half of an odd number is an error" {
    expect_err(half(7), "odd number");
}

fn main(): void {
    expect_ok(half(4), 2);
    println("checked");
}
```

```output
checked
```

Two rules of `Result` matter in a test, because a test block returns nothing.

- `?` is not allowed in a test. There is no `Result` for it to return through. Use `??` or `match`.
- The bare `Ok(...)` and `Err(...)` forms work only in a function that returns a union. In a test, build a result with its full name, `Result<i32, string>.Ok(1)`, or get it from a function.

## Test files

Tests in the same file as the code are fine for a small program. As a program grows, tests move to files of their own. A test file's name ends in `_test.tide`. It imports the code it checks.

```tide file=price.tide
import "std/result";

pub fn total(price: i32, count: i32): i32 {
    return price * count;
}

pub fn discount(amount: i32, percent: i32): Result<i32, string> {
    if percent < 0 || percent > 100 {
        return Err("percent out of range");
    }
    return Ok(amount - amount * percent / 100);
}
```

This is `price_test.tide`. It has no `main`. A file run only by `tide test` does not need one.

```tide check
import "price";

test "total multiplies price by count" {
    assert(total(5, 3) == 15, "5 * 3");
    assert(total(0, 9) == 0, "zero price");
}

test "discount takes a percent off" {
    assert((discount(200, 25) ?? -1) == 150, "25% off 200");
    assert((discount(80, 0) ?? -1) == 80, "0% off");
}

test "discount refuses a percent above 100" {
    match discount(200, 120) {
        case Ok(_) {
            assert(false, "expected an error");
        }
        case Err(msg) {
            assert(msg == "percent out of range", "the message");
        }
    }
}
```

The rules of [Modules and imports](/docs/tour/modules) hold for a test file. It can name what the imported file exports. A function that `price.tide` keeps private cannot be called from `price_test.tide`; to test a private function, put the test in the same file as the function.

## Run every test file

Given a directory, `tide test` finds every file under it whose name ends in `_test.tide` and runs them in order of path. With no argument it uses the current directory.

Suppose the directory holds `price.tide`, `price_test.tide`, `cart.tide` and `cart_test.tide`.

```sh
tide test
```

```

cart_test.tide:
  ✓ an empty cart costs nothing [3.45ms]
  ✓ a cart adds its lines [0.41ms]

price_test.tide:
  ✓ total multiplies price by count [0.44ms]
  ✓ discount takes a percent off [0.09ms]
  ✓ discount refuses a percent above 100 [0.45ms]

5 pass, 0 fail (2 files) [20.54ms]
```

Only `*_test.tide` files are collected in a directory. Test blocks in `price.tide` itself would not run this way. They run when the file is named: `tide test price.tide`.

The search skips directories named `.git`, `node_modules`, `tide_modules` and `target`.

## Run some of the tests

`-t` takes a piece of text and runs only the tests whose names contain it. Case does not matter.

```sh
tide test -t discount
```

```

cart_test.tide:

price_test.tide:
  ✓ discount takes a percent off [0.09ms]
  ✓ discount refuses a percent above 100 [0.45ms]

2 pass, 0 fail (2 files) [19.19ms]
```

A path and a filter combine: `tide test price_test.tide -t percent`. `--filter` is the long form of `-t`.

## Run the tests natively

`tide test` runs tests in the interpreter, the same one `tide run` uses. `--native` builds each test file with Odin and runs the tests as a native program, the way `tide build` would.

```sh
tide test --native
```

```

cart_test.tide:
  ✓ an empty cart costs nothing [0.05ms]
  ✓ a cart adds its lines [0.00ms]

price_test.tide:
  ✓ total multiplies price by count [0.00ms]
  ✓ discount takes a percent off [0.00ms]
  ✓ discount refuses a percent above 100 [0.00ms]

5 pass, 0 fail (2 files) [2286.16ms]
```

Each test is faster and the whole run is slower, because every file is built first. Use the plain form while you write, and `--native` before you ship, since the native program is what ships. Tests that open files or sockets need `--native`. `-n` is the short form.

A failed test under `--native` shows the message of the `assert` alone, without the `[RUNTIME] Assertion failed:` prefix.

## A test file that does not compile

A file with an error is reported as one failure, with the compiler's message, and the run goes on to the next file.

```

tests/broken_test.tide:
  ✗ (compile/verify error)
error[TYPE]: Variable 'x' declared as 'i32' but initialized with 'string'
 --> tests/broken_test.tide:1:40
  |
1 | test "does not compile" { let x: i32 = "text"; }
  |                                        ^
```

## Organizing tests

- Name a test for the behaviour it checks: `"discount refuses a percent above 100"`, not `"test 3"`. The name is what the report prints.
- Check one behaviour per test. When it fails, the name alone says what broke.
- Give every `assert` a message.
- Keep the test file beside the file it tests: `price.tide` and `price_test.tide`. Or keep them all in a `tests/` directory and import with a path such as `import "../src/price";`. `tide test` finds them either way.
- Test both outcomes of every function that returns a `Result` or an `Option`.
- Put shared checks in helper functions. Helpers that many test files use can live in a file of their own that each test file imports.

## When the compiler says no

The condition of an `assert` is a `bool`.

```tide reject TYPE
test "wrong condition" {
    assert(1, "one is not a condition");
}

fn main(): void {
    println("unreachable");
}
```

The message is a `string`.

```tide reject TYPE
test "wrong message" {
    assert(true, 5);
}

fn main(): void {
    println("unreachable");
}
```

A test returns nothing.

```tide reject TYPE
test "returns a value" {
    return 1;
}

fn main(): void {
    println("unreachable");
}
```

`?` needs a function that returns a `Result` or an `Option`. A test is not one.

```tide reject TYPE
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("odd number");
    }
    return Ok(n / 2);
}

test "question mark in a test" {
    let v = half(4)?;
    assert(v == 2, "half of 4");
}

fn main(): void {
    println("unreachable");
}
```

The bare `Ok(...)` is not known in a test.

```tide reject SCOPE
import "std/result";

test "bare Ok" {
    let r: Result<i32, string> = Ok(1);
}

fn main(): void {
    println("unreachable");
}
```

`pub` does not go on a test. A test is not something another file can import.

```tide reject PARSE
pub test "exported" {
    assert(true);
}

fn main(): void {
    println("unreachable");
}
```

`assert` is built in and cannot be redefined. The same holds for `print` and `println`.

```tide reject TYPE
fn assert(cond: bool): void {
    println("my own assert");
}

fn main(): void {
    println("unreachable");
}
```

A test file follows the `pub` rules. It cannot reach a private function of the file it imports.

```tide file=price.tide
pub fn total(price: i32, count: i32): i32 {
    return price * count + fee();
}

fn fee(): i32 {
    return 50;
}
```

```tide reject LOAD
import "price";

test "the fee is fifty" {
    assert(fee() == 50, "fee");
}
```

## What to remember

- `assert(cond)` and `assert(cond, "message")` check a condition.
- Outside a test, a failed `assert` stops the program. Inside a test, it fails that test and the run goes on.
- `test "name" { ... }` declares a test. It takes nothing and returns nothing.
- `tide run` and `tide build` skip tests. `tide test` runs them and skips `main`.
- `tide test` with a directory runs every `*_test.tide` file under it. With a file, it runs that file.
- `-t text` runs the tests whose names contain the text. `--native` runs them as a native program.
- The report marks each test `✓` or `✗`, and the exit status is 1 when any test fails.
- In a test use `??` or `match` on a `Result`, not `?`.
