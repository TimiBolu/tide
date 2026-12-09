# Control flow

A program does not always run every line once, top to bottom. This chapter covers the statements that choose which lines run and how many times: `if`, `while`, `for`, `break` and `continue`.

## `if`

`if` runs a block when a condition is `true`.

```tide
fn main(): void {
    let temperature = 31;
    if temperature > 30 {
        println("hot");
    }
    println("done");
}
```

```output
hot
done
```

When the condition is `false` the block is skipped.

```tide
fn main(): void {
    let temperature = 12;
    if temperature > 30 {
        println("hot");
    }
    println("done");
}
```

```output
done
```

## `else`

`else` gives a block to run when the condition is `false`. One of the two blocks runs, never both.

```tide
fn main(): void {
    let balance = -20;
    if balance >= 0 {
        println("in credit");
    } else {
        println("overdrawn");
    }
}
```

```output
overdrawn
```

## `else if`

`else if` tests another condition when the first is `false`. The conditions are tried from the top. The first one that is `true` has its block run, and the rest are skipped. A final `else` catches what is left.

```tide
fn grade(score: i32): string {
    if score >= 90 {
        return "A";
    } else if score >= 80 {
        return "B";
    } else if score >= 70 {
        return "C";
    } else {
        return "F";
    }
}

fn main(): void {
    println(grade(95));
    println(grade(84));
    println(grade(70));
    println(grade(12));
}
```

```output
A
B
C
F
```

A score of 95 is also 80 or more, and 70 or more. Only the first matching block runs.

The final `else` is optional. Without it, nothing runs when every condition is `false`.

```tide
fn main(): void {
    let n = 5;
    if n < 0 {
        println("negative");
    } else if n == 0 {
        println("zero");
    }
    println("checked");
}
```

```output
checked
```

## The condition is a `bool`

The condition is any expression of type `bool`: a comparison, a `bool` variable, a call that returns `bool`, or several joined with `&&`, `||` and `!`.

```tide
fn is_leap(year: i32): bool {
    return year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
}

fn main(): void {
    let year = 2024;
    let verbose = true;
    if is_leap(year) {
        println(year, "is a leap year");
    }
    if verbose && !is_leap(1900) {
        println("1900 is not");
    }
}
```

```output
2024 is a leap year
1900 is not
```

A number is not a condition. There is no rule that zero is false and anything else is true. This is a `TYPE` error.

```tide reject TYPE
fn main(): void {
    let count = 1;
    if count {
        println("some");
    }
}
```

Write the comparison: `if count != 0`.

## Parentheses and braces

Parentheses around the condition are optional. These two forms mean the same.

```tide
fn main(): void {
    let n = 7;
    if n > 5 {
        println("without");
    }
    if (n > 5) {
        println("with");
    }
}
```

```output
without
with
```

The braces are not optional. A body is always a block, even when it holds one statement.

```tide reject PARSE
fn main(): void {
    let n = 7;
    if n > 5 println("big");
}
```

## `if` inside `if`

A block can hold any statements, including another `if`.

```tide
fn describe(n: i32): void {
    if n > 0 {
        if n % 2 == 0 {
            println(n, "is positive and even");
        } else {
            println(n, "is positive and odd");
        }
    } else {
        println(n, "is not positive");
    }
}

fn main(): void {
    describe(4);
    describe(7);
    describe(-1);
}
```

```output
4 is positive and even
7 is positive and odd
-1 is not positive
```

## `if` is a statement

`if` chooses which statements run. It does not produce a value, so it cannot be written on the right of `=`. To pick one of two values, declare a `var` and assign it in each branch.

```tide
fn main(): void {
    let stock = 3;
    var label = "in stock";
    if stock == 0 {
        label = "sold out";
    } else if stock < 5 {
        label = "few left";
    }
    println(label);
}
```

```output
few left
```

A function with a `return` in each branch does the same job and keeps the result a `let`.

```tide
fn larger(a: i32, b: i32): i32 {
    if a > b {
        return a;
    } else {
        return b;
    }
}

fn main(): void {
    let top = larger(3, 9);
    println(top);
}
```

```output
9
```

When both branches of an `if`/`else` return, the compiler knows the function returns on every path.

## Blocks belong to statements

A `{` does not start a statement on its own. Braces come only as the body of something: a function, an `if`, a loop. A bare block is a `PARSE` error.

```tide reject PARSE
fn main(): void {
    {
        println("inside");
    }
}
```

## `while`

`while` runs its block again and again for as long as the condition is `true`. The condition is tested before each pass.

```tide
fn main(): void {
    var n = 3;
    while n > 0 {
        println(n);
        n -= 1;
    }
    println("lift off");
}
```

```output
3
2
1
lift off
```

When the condition is `false` at the start, the block does not run at all.

```tide
fn main(): void {
    var n = 0;
    while n > 0 {
        println(n);
        n -= 1;
    }
    println("nothing to count");
}
```

```output
nothing to count
```

The condition follows the rules of `if`: it is a `bool`, and its parentheses are optional.

`while` suits a loop whose number of passes is not known ahead. This one halves a number until it reaches one.

```tide
fn main(): void {
    var n = 40;
    var steps = 0;
    while n > 1 {
        n /= 2;
        steps += 1;
    }
    println(steps);
}
```

```output
5
```

Something in the block must move the condition toward `false`. A loop whose condition never changes runs for ever.

## `for` over a range

`for i in a..b` runs its block once for each whole number from `a` up to, and not including, `b`.

```tide
fn main(): void {
    for i in 0..4 {
        println(i);
    }
}
```

```output
0
1
2
3
```

`0..4` gives four passes: 0, 1, 2 and 3. Counting from zero and stopping short of the end is the common case, because that is how positions are numbered.

`..=` includes the end.

```tide
fn main(): void {
    for i in 1..=4 {
        println(i);
    }
}
```

```output
1
2
3
4
```

The bounds are any `i32` expressions.

```tide
fn main(): void {
    let first = 10;
    let count = 3;
    for i in first..first + count {
        println(i);
    }
}
```

```output
10
11
12
```

When the start is not below the end, there are no passes.

```tide
fn main(): void {
    for i in 5..2 {
        println(i);
    }
    println("no passes");
}
```

```output
no passes
```

The loop variable is declared by the loop. It is an `i32`, and it exists only inside the block. Both bounds must be `i32` too. An `i64` bound is a `TYPE` error.

```tide reject TYPE
fn main(): void {
    let limit: i64 = 3;
    for i in 0..limit {
        println(i);
    }
}
```

Using the variable after the loop is a `SCOPE` error.

```tide reject SCOPE
fn main(): void {
    for i in 0..3 {
        println(i);
    }
    println(i);
}
```

A range has no step and does not count down. For those, use the next form.

## Details of the range loop

The end of the range is evaluated before every pass, not once at the start. A loop that changes its own end sees the change.

```tide
fn main(): void {
    var limit = 2;
    for i in 0..limit {
        if i == 0 {
            limit = 4;
        }
        println(i);
    }
}
```

```output
0
1
2
3
```

The loop variable of a range loop is mutable. Assigning to it moves the loop.

```tide
fn main(): void {
    for i in 0..10 {
        if i == 2 {
            i = 7;
        }
        println(i);
    }
}
```

```output
0
1
7
8
9
```

Both are legal and both make a loop harder to read. Prefer a range whose bounds stay put.

## `for` with three parts

The second form of `for` has three parts in its header: a variable declaration, a condition, and a step.

```tide
fn main(): void {
    for (var i = 0; i < 3; i += 1) {
        println(i);
    }
}
```

```output
0
1
2
```

It runs like this:

1. The declaration `var i = 0;` runs once.
2. The condition `i < 3` is tested. If it is `false`, the loop ends.
3. The block runs.
4. The step `i += 1` runs. Then back to 2.

The step is any assignment, so this form counts by any amount and in either direction.

```tide
fn main(): void {
    for (var i = 10; i > 0; i -= 3) {
        println(i);
    }
}
```

```output
10
7
4
1
```

```tide
fn main(): void {
    for (var size = 1; size <= 64; size *= 2) {
        print(size, "");
    }
    println();
}
```

```output
1 2 4 8 16 32 64 
```

The variable can be given a type. It is not limited to `i32`.

```tide
fn main(): void {
    for (var big: i64 = 5000000000; big < 5000000003; big += 1) {
        println(big);
    }
}
```

```output
5000000000
5000000001
5000000002
```

The variable is declared with `var`, because the step assigns to it. With `let` the step is refused by `INV-2`.

```tide reject INV-2
fn main(): void {
    for (let i = 0; i < 3; i += 1) {
        println(i);
    }
}
```

All three parts are required.

## `for ... of`

The third form walks the elements of a sequence, one per pass. The sequences of Tide are arrays, slices, lists and maps, which come in later chapters, and strings.

Over a string, each element is one byte, a `u8`.

```tide
fn main(): void {
    for (let byte of "abc") {
        println(byte);
    }
}
```

```output
97
98
99
```

With two names, the first is the position, an `i32` counted from zero, and the second is the element.

```tide
fn main(): void {
    for (let i, byte of "abc") {
        println(i, byte);
    }
}
```

```output
0 97
1 98
2 99
```

This loop counts the spaces in a sentence.

```tide
fn main(): void {
    let sentence = "the tide comes in";
    var spaces = 0;
    for (let byte of sentence) {
        if byte == ' ' {
            spaces += 1;
        }
    }
    println(spaces);
}
```

```output
3
```

The variables of a `for ... of` loop are immutable, whether written with `let` or `var`. Assigning to one is refused with `INV-2`.

```tide reject INV-2
fn main(): void {
    for (let byte of "abc") {
        byte = 0;
    }
}
```

[Arrays and slices](/docs/tour/arrays-and-slices) and [Lists and maps](/docs/tour/lists-and-maps) use this loop over their own sequences.

## Parentheses around a `for` header

The parentheses around the header are optional in every form. Each pair below is the same loop written both ways.

```tide
fn main(): void {
    for i in 0..2 { print(i, ""); }
    for (i in 0..2) { print(i, ""); }
    println();

    for (var i = 0; i < 2; i += 1) { print(i, ""); }
    for var i = 0; i < 2; i += 1 { print(i, ""); }
    println();

    for (let b of "hi") { print(b, ""); }
    for let b of "hi" { print(b, ""); }
    println();
}
```

```output
0 1 0 1 
0 1 0 1 
104 105 104 105 
```

This tour writes range loops without parentheses and the other two forms with them.

| Form | Runs |
| --- | --- |
| `for i in a..b { }` | `i` from `a` to `b - 1` |
| `for i in a..=b { }` | `i` from `a` to `b` |
| `for (var i = a; cond; step) { }` | while `cond` is `true`, with `step` after each pass |
| `for (let x of seq) { }` | once per element |
| `for (let i, x of seq) { }` | once per element, with its position |

## `break`

`break` leaves the loop at once. The program carries on after the loop's closing brace.

```tide
fn main(): void {
    for i in 1..100 {
        if i * i > 50 {
            println("first square over 50 is at", i);
            break;
        }
    }
    println("after the loop");
}
```

```output
first square over 50 is at 8
after the loop
```

`while true` with a `break` inside is the way to write a loop whose exit test sits in the middle.

```tide
fn main(): void {
    var total = 0;
    var next = 1;
    while true {
        total += next;
        if total > 20 {
            break;
        }
        next += 1;
    }
    println(next, total);
}
```

```output
6 21
```

## `continue`

`continue` ends the current pass and starts the next one. The rest of the block is skipped for this pass only.

```tide
fn main(): void {
    for i in 1..=6 {
        if i % 2 == 0 {
            continue;
        }
        println(i);
    }
}
```

```output
1
3
5
```

In a three-part `for`, the step still runs after `continue`.

```tide
fn main(): void {
    for (var i = 0; i < 5; i += 1) {
        if i == 2 {
            continue;
        }
        print(i, "");
    }
    println();
}
```

```output
0 1 3 4 
```

In a `while`, `continue` goes straight back to the condition. Change the loop's variable before the `continue`, or the loop will not end.

```tide
fn main(): void {
    var i = 0;
    while i < 6 {
        i += 1;
        if i % 3 != 0 {
            continue;
        }
        println(i);
    }
}
```

```output
3
6
```

`break` and `continue` belong inside a loop. Anywhere else they are refused with `INV-5`.

```tide reject INV-5
fn main(): void {
    println("start");
    break;
}
```

## `return` inside a loop

`return` leaves the whole function, and so it leaves any loop it is in.

```tide
fn first_multiple(of: i32, above: i32): i32 {
    for i in above + 1..above + of + 1 {
        if i % of == 0 {
            return i;
        }
    }
    return -1;
}

fn main(): void {
    println(first_multiple(7, 30));
    println(first_multiple(10, 95));
}
```

```output
35
100
```

The `return -1;` after the loop is required. The compiler does not count a loop as returning, because a loop may make no passes. Without a `return` after it, the function is refused with `INV-5`.

```tide reject INV-5
fn forever(): i32 {
    while true {
        return 1;
    }
}

fn main(): void {
    println(forever());
}
```

## Nested loops

A loop can hold another loop. The inner loop runs in full on every pass of the outer one.

```tide
fn main(): void {
    for row in 1..=3 {
        for column in 1..=4 {
            print(row * column, "");
        }
        println();
    }
}
```

```output
1 2 3 4 
2 4 6 8 
3 6 9 12 
```

`break` and `continue` act on the nearest loop around them. Here `break` ends the inner loop, and the outer loop goes on to its next row.

```tide
fn main(): void {
    for row in 1..=4 {
        for column in 1..=4 {
            if column > row {
                break;
            }
            print("*");
        }
        println();
    }
}
```

```output
*
**
***
****
```

There is no way to name a loop and break out of an outer one. To leave several loops at once, put them in a function and `return`.

```tide
fn find_pair(target: i32): void {
    for a in 1..10 {
        for b in a..10 {
            if a * b == target {
                println(a, "times", b);
                return;
            }
        }
    }
    println("no pair");
}

fn main(): void {
    find_pair(42);
    find_pair(97);
}
```

```output
6 times 7
no pair
```

## Loops and scope

The body of a loop is a block. A variable declared in it is made anew on each pass and is gone when the pass ends.

```tide
fn main(): void {
    var total = 0;
    for i in 1..=3 {
        let square = i * i;
        total += square;
    }
    println(total);
}
```

```output
14
```

`total` is declared outside the loop, so it keeps its value from pass to pass. `square` is declared inside, so each pass has its own. After the loop, `square` does not exist.

```tide reject SCOPE
fn main(): void {
    for i in 1..=3 {
        let square = i * i;
    }
    println(square);
}
```

A loop variable may reuse a name from outside. It shadows the outer one for the length of the loop.

```tide
fn main(): void {
    let i = 99;
    for i in 0..2 {
        println(i);
    }
    println(i);
}
```

```output
0
1
99
```

## Putting it together

This program prints the prime numbers below 30. It uses a function, a `while`, a range `for`, `continue` and early `return`.

```tide
fn is_prime(n: i32): bool {
    if n < 2 {
        return false;
    }
    var divisor = 2;
    while divisor * divisor <= n {
        if n % divisor == 0 {
            return false;
        }
        divisor += 1;
    }
    return true;
}

fn main(): void {
    for n in 0..30 {
        if !is_prime(n) {
            continue;
        }
        print(n, "");
    }
    println();
}
```

```output
2 3 5 7 11 13 17 19 23 29 
```

## What to remember

- `if cond { } else if cond { } else { }` runs the first block whose condition is `true`.
- A condition is a `bool`. Its parentheses are optional. The braces are required.
- `if` is a statement. It has no value.
- `while cond { }` repeats while the condition is `true`.
- `for i in a..b { }` counts from `a` to `b - 1`. `..=` includes `b`. The variable and the bounds are `i32`.
- `for (var i = a; cond; step) { }` is the three-part loop, for any step and any numeric type.
- `for (let x of seq) { }` walks a sequence. `for (let i, x of seq) { }` gives the position too. Over a string the elements are bytes.
- The variables of `for ... of` are immutable.
- `break` leaves the nearest loop. `continue` starts its next pass.
- `return` leaves the function from inside any loop.
- A loop never counts as returning. A function with a return type needs a `return` after it.
- A variable declared in a block is gone at the end of the block.
