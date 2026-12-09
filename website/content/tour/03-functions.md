# Functions

A function is a named piece of a program that takes values in and gives a value back. This chapter covers how to declare one, how to call it, and how arguments reach it.

## Declaring a function

`main` is a function. Here is a second one beside it.

```tide
fn greet(): void {
    println("Hello");
}

fn main(): void {
    greet();
    greet();
}
```

```output
Hello
Hello
```

`fn greet(): void { ... }` declares the function. `greet();` calls it: the program runs the body of `greet` and then carries on after the call. It is called twice, so the body runs twice.

## Parameters

A parameter is a variable that the caller fills in. It is written in the parentheses as a name, a colon and a type.

```tide
fn greet(name: string): void {
    println("Hello,", name);
}

fn main(): void {
    greet("Ada");
    greet("Grace");
}
```

```output
Hello, Ada
Hello, Grace
```

The value given in the call is the argument. `"Ada"` is the argument for the parameter `name`.

Several parameters are separated by commas. Each has its own type. Arguments are matched to parameters by position.

```tide
fn show_area(width: i32, height: i32): void {
    println(width, "by", height, "is", width * height);
}

fn main(): void {
    show_area(4, 3);
    show_area(10, 2);
}
```

```output
4 by 3 is 12
10 by 2 is 20
```

## Returning a value

The type after the parentheses is the return type. `return` ends the function and hands a value of that type back to the caller.

```tide
fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    let nine = square(3);
    println(nine);
    println(square(5));
}
```

```output
9
25
```

A call is an expression. Its value is what the function returned, so a call can stand anywhere a value can: in a `let`, in arithmetic, as an argument.

```tide
fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    println(square(3) + square(4));
    println(square(square(2)));
}
```

```output
25
16
```

## The return type is always written

Every function says what it returns. A function that returns nothing says `void`. Leaving the return type out is a `PARSE` error.

```tide reject PARSE
fn greet() {
    println("Hello");
}

fn main(): void {
    greet();
}
```

## `void` functions

A `void` function returns no value. It ends when its body ends. It can also end early with `return;` and no value.

`if` is taught in the next chapter. Here it runs its block only when the condition is true.

```tide
fn report(count: i32): void {
    if count == 0 {
        println("nothing to report");
        return;
    }
    println("items:", count);
}

fn main(): void {
    report(0);
    report(3);
}
```

```output
nothing to report
items: 3
```

A `void` call has no value. It cannot be stored in a variable.

```tide reject TYPE
fn greet(): void {
    println("Hello");
}

fn main(): void {
    let result = greet();
}
```

A `void` function cannot return a value either.

```tide reject TYPE
fn greet(): void {
    return 1;
}

fn main(): void {
    greet();
}
```

## Every path returns

A function with a return type must reach a `return` however it runs. In this one, nothing is returned when `x` is zero or less. The compiler refuses it with `INV-5`.

```tide reject INV-5
fn sign(x: i32): i32 {
    if x > 0 {
        return 1;
    }
}

fn main(): void {
    println(sign(5));
}
```

Add the missing `return` and it is accepted.

```tide
fn sign(x: i32): i32 {
    if x > 0 {
        return 1;
    }
    return 0;
}

fn main(): void {
    println(sign(5));
    println(sign(-5));
}
```

```output
1
0
```

## The types must match

An argument has the type of its parameter. Tide does not convert it. Passing an `i64` where an `i32` is expected is a `TYPE` error.

```tide reject TYPE
fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    let big: i64 = 3;
    println(square(big));
}
```

Convert at the call with `as`.

```tide
fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    let big: i64 = 3;
    println(square(big as i32));
}
```

```output
9
```

The number of arguments must match too. One too many or one too few is a `TYPE` error.

```tide reject TYPE
fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    println(square(3, 4));
}
```

The returned value has the return type. Returning an `i32` from a function declared to return `string` is a `TYPE` error.

```tide reject TYPE
fn label(x: i32): string {
    return x;
}

fn main(): void {
    println(label(1));
}
```

## Functions calling functions

A function can call any other function.

```tide
fn square(x: i32): i32 {
    return x * x;
}

fn sum_of_squares(a: i32, b: i32): i32 {
    return square(a) + square(b);
}

fn main(): void {
    println(sum_of_squares(3, 4));
}
```

```output
25
```

Build a program this way: small functions that each do one thing, and larger ones that put them together.

## Order of declaration

Functions can be declared in any order. A function may be called above the place it is written.

```tide
fn main(): void {
    println(double(21));
}

fn double(x: i32): i32 {
    return x * 2;
}
```

```output
42
```

Each function name is declared once. Two functions with the same name are a `TYPE` error, even when their parameters differ.

```tide reject TYPE
fn area(side: i32): i32 {
    return side * side;
}

fn area(width: i32, height: i32): i32 {
    return width * height;
}

fn main(): void {
    println(area(3));
}
```

Calling a function that does not exist is a `SCOPE` error.

```tide reject SCOPE
fn main(): void {
    println(triple(3));
}
```

## Local variables

Variables declared in a function belong to that call of the function. Two functions can use the same name without touching each other.

```tide
fn first(): i32 {
    let value = 1;
    return value;
}

fn second(): i32 {
    let value = 2;
    return value;
}

fn main(): void {
    let value = 0;
    println(value, first(), second());
}
```

```output
0 1 2
```

A function sees its own parameters, its own variables, the constants of the program and the other functions. It does not see the variables of its caller.

```tide reject SCOPE
fn show(): void {
    println(total);
}

fn main(): void {
    let total = 10;
    show();
}
```

Pass what the function needs as an argument.

## Arguments are evaluated left to right

The arguments of a call are evaluated in the order they are written, and then the function runs.

```tide
fn first(): i32 {
    println("first");
    return 1;
}

fn second(): i32 {
    println("second");
    return 2;
}

fn add(a: i32, b: i32): i32 {
    return a + b;
}

fn main(): void {
    println(add(first(), second()));
}
```

```output
first
second
3
```

## Recursion

A function can call itself. Each call has its own parameters and variables.

```tide
fn factorial(n: i32): i32 {
    if n <= 1 {
        return 1;
    }
    return n * factorial(n - 1);
}

fn main(): void {
    println(factorial(1));
    println(factorial(5));
    println(factorial(10));
}
```

```output
1
120
3628800
```

`factorial(5)` calls `factorial(4)`, which calls `factorial(3)`, down to `factorial(1)`, which returns without calling again. A recursive function needs a case like that, where it stops.

A `void` function can recurse too.

```tide
fn count_down(n: i32): void {
    if n == 0 {
        println("go");
        return;
    }
    println(n);
    count_down(n - 1);
}

fn main(): void {
    count_down(3);
}
```

```output
3
2
1
go
```

Two functions can call each other. Order of declaration does not matter, so neither has to come first.

```tide
fn is_even(n: i32): bool {
    if n == 0 {
        return true;
    }
    return is_odd(n - 1);
}

fn is_odd(n: i32): bool {
    if n == 0 {
        return false;
    }
    return is_even(n - 1);
}

fn main(): void {
    println(is_even(10), is_odd(10));
}
```

```output
true false
```

## Arguments are passed by value

A parameter written `name: Type` receives a copy of the argument. The function works on its copy. The caller's variable is untouched.

A by-value parameter is also immutable, like a `let`. Assigning to it is refused with `INV-2`.

```tide reject INV-2
fn add_one(x: i32): void {
    x = x + 1;
}

fn main(): void {
    var count = 1;
    add_one(count);
}
```

To work with a changed value, make a variable for it.

```tide
fn add_one(x: i32): i32 {
    var result = x;
    result += 1;
    return result;
}

fn main(): void {
    let count = 1;
    let next = add_one(count);
    println(count, next);
}
```

```output
1 2
```

`count` is still `1`. The function returned a new value and the caller chose what to do with it. This is the usual way for a function to produce something: return it.

## Mutable references: `&mut`

Sometimes a function should change the caller's variable itself. For that the parameter is written `name: &mut Type`. It is a mutable reference: it stands for the caller's variable, not for a copy.

The caller writes `&mut` in front of the variable at the call. Both sides say it, so a reader of the call can see that the variable may change.

```tide
fn reset(x: &mut i32): void {
    x = 0;
}

fn main(): void {
    var count = 42;
    reset(&mut count);
    println(count);
}
```

```output
0
```

Assigning to `x` inside `reset` assigns to `count` in `main`.

The compound assignments work through a mutable reference as well.

```tide
fn add_to(total: &mut i32, amount: i32): void {
    total += amount;
}

fn main(): void {
    var total = 0;
    add_to(&mut total, 5);
    add_to(&mut total, 7);
    println(total);
}
```

```output
12
```

A function that has a `&mut` parameter can pass it on to another function that takes one. It writes the name alone.

```tide
fn double(x: &mut i32): void {
    x *= 2;
}

fn quadruple(x: &mut i32): void {
    double(x);
    double(x);
}

fn main(): void {
    var n = 3;
    quadruple(&mut n);
    println(n);
}
```

```output
12
```

## Shared references: `&`

A parameter written `name: &Type` is a shared reference. It also stands for the caller's variable, without a copy, and the function may only read through it. The caller writes `&` in front of the variable.

```tide
fn length_of(text: &string): i32 {
    return text.len;
}

fn main(): void {
    let title = "Tide";
    println(length_of(&title));
}
```

```output
4
```

`text.len` is the length of the string. [Strings](/docs/tour/strings) covers it.

A shared reference saves the copy. That matters for large values. Its main use is with structs, in [Structs](/docs/tour/structs).

## What a reference cannot do

A reference in Tide is a way of passing an argument and nothing more. It lasts for the call it is passed to. This is the first of the five invariants, `INV-1`, and it has three plain consequences.

A borrow, `&x` or `&mut x`, is written only as an argument of a call. It cannot be put in a variable.

```tide reject INV-1
fn main(): void {
    var count = 1;
    let r = &count;
}
```

A reference parameter cannot be copied into a variable either.

```tide reject INV-1
fn keep(x: &i32): void {
    let copy = x;
}

fn main(): void {
    let count = 1;
    keep(&count);
}
```

And a reference cannot be an operand. A `&i32` or `&mut i32` parameter cannot be used in `x + 1`.

```tide reject INV-1
fn add_one(x: &mut i32): void {
    x = x + 1;
}

fn main(): void {
    var count = 1;
    add_one(&mut count);
}
```

Write `x += 1;` there. For a number that a function only reads, pass it by value: `x: i32`. A number is cheap to copy.

What a reference parameter can do:

| Use | Example |
| --- | --- |
| be assigned, when it is `&mut` | `x = 0;` `x += 1;` |
| be passed on to another reference parameter | `double(x);` |
| have a field or `.len` read | `text.len` |
| have a method called on it | chapter 6 |
| be indexed, matched on or looped over | later chapters |

There is also no reference return type. A function returns a value.

## `&mut` needs a `var`

Only a mutable variable can be borrowed with `&mut`. Borrowing a `let` that way is refused with `INV-2`.

```tide reject INV-2
fn reset(x: &mut i32): void {
    x = 0;
}

fn main(): void {
    let count = 42;
    reset(&mut count);
}
```

A function that takes `&mut` must be given `&mut`. Passing the plain variable is a `TYPE` error.

```tide reject TYPE
fn reset(x: &mut i32): void {
    x = 0;
}

fn main(): void {
    var count = 42;
    reset(count);
}
```

A shared reference cannot be assigned through. It is immutable, and this is `INV-2`.

```tide reject INV-2
fn reset(x: &i32): void {
    x = 0;
}

fn main(): void {
    var count = 42;
    reset(&count);
}
```

## One writer at a time

One variable cannot be borrowed with `&mut` twice in the same call. If it could, the two parameters would be two names for one variable, and a write through one would change the other behind its back. The compiler refuses it with `INV-3`.

```tide reject INV-3
fn move_all(from: &mut i32, to: &mut i32): void {
    to += 1;
    from = 0;
}

fn main(): void {
    var stock = 5;
    move_all(&mut stock, &mut stock);
}
```

Two different variables are fine.

```tide
fn move_all(from: &mut i32, to: &mut i32): void {
    to += 5;
    from = 0;
}

fn main(): void {
    var shelf = 5;
    var cart = 0;
    move_all(&mut shelf, &mut cart);
    println(shelf, cart);
}
```

```output
0 5
```

[The five invariants](/docs/tour/the-five-invariants) puts these rules together.

## The three ways to pass an argument

| Parameter | At the call | The function gets | Can it assign? |
| --- | --- | --- | --- |
| `x: T` | `f(a)` | a copy | no |
| `x: &T` | `f(&a)` | the caller's variable, to read | no |
| `x: &mut T` | `f(&mut a)` | the caller's variable, to change | yes |

## Ignoring a result

A call can be written as a statement. Its result is then dropped. `_ = call();` says the same on purpose.

```tide
fn log(message: string): i32 {
    println(message);
    return message.len;
}

fn main(): void {
    log("started");
    _ = log("stopped");
}
```

```output
started
stopped
```

## Built-in functions

A few functions are part of the language and need no declaration.

| Function | Meaning |
| --- | --- |
| `print(a, b, ...)` | writes the arguments, separated by spaces |
| `println(a, b, ...)` | the same, then a new line |
| `assert(cond)`, `assert(cond, message)` | stops the program when `cond` is `false` |
| `clamp(v, lo, hi)` | `v` limited to the range `lo` to `hi`; three values of one numeric type |

```tide
fn main(): void {
    println(clamp(15, 0, 10));
    println(clamp(-3, 0, 10));
    println(clamp(7, 0, 10));
    println(clamp(2.5, 0.0, 1.0));
    assert(clamp(7, 0, 10) == 7, "seven is in range");
    println("done");
}
```

```output
10
0
7
1
done
```

`assert` checks something that must be true. When it is, nothing happens. When it is not, the program stops with the message. [Testing](/docs/tour/testing) uses it.

`print`, `println` and `assert` cannot be declared again with your own function.

```tide reject TYPE
fn println(x: i32): void {
}

fn main(): void {
}
```

## `main`

A program starts at `main`, and `main` takes no parameters. It is usually declared `fn main(): void`. It may be declared with a return type. The value it returns is discarded.

```tide
fn main(): i32 {
    println("running");
    return 0;
}
```

```output
running
```

## What to remember

- `fn name(param: Type, ...): ReturnType { ... }` declares a function.
- The return type is always written. `void` means no value.
- `return value;` ends the function with a value. `return;` ends a `void` function.
- A function with a return type returns on every path.
- Arguments match parameters in number and type. Nothing is converted.
- Functions can be declared in any order and can call themselves.
- A function sees its parameters, its own variables, constants and other functions.
- `x: T` is a copy and cannot be assigned.
- `x: &T` reads the caller's variable. The caller writes `&a`.
- `x: &mut T` changes the caller's variable. The caller writes `&mut a`, and `a` is a `var`.
- A reference exists only as a parameter and an argument. It is not stored, returned or used as an operand.
- One variable is not borrowed with `&mut` twice in one call.
