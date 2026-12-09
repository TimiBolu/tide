# Lambdas

A function can be held in a variable and passed to another function. A lambda is a function written without a name, at the place it is used. This chapter covers function types, lambdas, and what a lambda can and cannot see.

## A function is a value

The name of a function, written without parentheses, is a value. It can be put in a variable and called through the variable.

```tide
fn twice(x: i32): i32 {
    return x * 2;
}

fn main(): void {
    let f = twice;
    println(f(8));
}
```

```output
16
```

`f` holds the function `twice`. `f(8)` calls it.

## Function types

The type of `twice` is `fn(i32): i32`: a function that takes one `i32` and returns an `i32`. The type lists the parameter types in parentheses and the return type after the colon. It has no parameter names.

| Function | Its type |
| --- | --- |
| `fn twice(x: i32): i32` | `fn(i32): i32` |
| `fn add(a: i32, b: i32): i32` | `fn(i32, i32): i32` |
| `fn greet(name: string): void` | `fn(string): void` |
| `fn hello(): void` | `fn(): void` |
| `fn is_even(n: i32): bool` | `fn(i32): bool` |

A variable can be declared with a function type. A `var` can be given another function of the same type later.

```tide
fn twice(x: i32): i32 {
    return x * 2;
}

fn next(x: i32): i32 {
    return x + 1;
}

fn hello(): void {
    println("hello");
}

fn main(): void {
    var f: fn(i32): i32 = twice;
    println(f(10));
    f = next;
    println(f(10));

    let h: fn(): void = hello;
    h();
}
```

```output
20
11
hello
```

## Pass a function to a function

A parameter may have a function type. The caller passes a function, and the body calls it.

```tide
fn apply(x: i32, f: fn(i32): i32): i32 {
    return f(x);
}

fn twice(x: i32): i32 {
    return x * 2;
}

fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    println(apply(5, twice));
    println(apply(5, square));
}
```

```output
10
25
```

`apply` does not know what `f` does. It knows only its type.

## A lambda

A lambda is a function with no name. It is written `fn`, the parameters, the return type, `=>`, and one expression. The value of the expression is what the lambda returns.

```tide
fn main(): void {
    let double = fn(x: i32): i32 => x * 2;
    println(double(4));

    let add = fn(a: i32, b: i32): i32 => a + b;
    println(add(3, 4));

    let seven = fn(): i32 => 7;
    println(seven());
}
```

```output
8
7
7
```

`double` has the type `fn(i32): i32`, the same type as the named function `twice` above.

## A lambda with a block

When one expression is not enough, the body is a block. It is an ordinary function body and uses `return`.

```tide
fn main(): void {
    let repeat = fn(s: string, n: i32): string {
        var out = "";
        for i in 0..n {
            out = out + s;
        }
        return out;
    };
    println(repeat("ab", 3));
}
```

```output
ababab
```

The `;` after the closing brace ends the `let` statement.

## A lambda that returns nothing

Leave out the return type and the lambda is `void`.

```tide
fn main(): void {
    let greet = fn() {
        println("hi");
    };
    greet();

    let say = fn(s: string) => println(s);
    say("one line");
}
```

```output
hi
one line
```

A lambda that returns a value must state its return type. `fn(x: i32) => x * 2` is a `void` lambda, not one that returns an `i32`.

## A lambda as an argument

A lambda is most often written straight into a call.

```tide
fn apply(x: i32, f: fn(i32): i32): i32 {
    return f(x);
}

fn main(): void {
    println(apply(5, fn(x: i32): i32 => x + 100));
    println(apply(5, fn(x: i32): i32 => x * x * x));
}
```

```output
105
125
```

## Walk a slice with a function

A function that takes a slice and a function can do one thing to every element. Each of these three is written once and used with any lambda of the right type.

```tide
fn each(xs: i32[], f: fn(i32): void): void {
    for (let x of xs) {
        f(x);
    }
}

fn count_if(xs: i32[], keep: fn(i32): bool): i32 {
    var n = 0;
    for (let x of xs) {
        if keep(x) {
            n += 1;
        }
    }
    return n;
}

fn fold(xs: i32[], start: i32, f: fn(i32, i32): i32): i32 {
    var acc = start;
    for (let x of xs) {
        acc = f(acc, x);
    }
    return acc;
}

fn main(): void {
    let xs = [1, 2, 3, 4];

    each(xs[0..4], fn(x: i32) {
        println("item ${x}");
    });

    println(count_if(xs[0..4], fn(x: i32): bool => x % 2 == 0));

    println(fold(xs[0..4], 0, fn(a: i32, b: i32): i32 => a + b));
    println(fold(xs[0..4], 1, fn(a: i32, b: i32): i32 { return a * b; }));
}
```

```output
item 1
item 2
item 3
item 4
2
10
24
```

## Change a slice with a function

The function can also write. The slice is passed with `&mut`.

```tide
fn transform(xs: &mut i32[], f: fn(i32): i32): void {
    for i in 0..xs.len {
        xs[i] = f(xs[i]);
    }
}

fn main(): void {
    var ys = [1, 2, 3];
    var view = ys[0..3];
    transform(&mut view, fn(x: i32): i32 => x * 10);
    println(ys[0], ys[1], ys[2]);
}
```

```output
10 20 30
```

## Return a function

A function type can be a return type.

```tide
fn pick(double: bool): fn(i32): i32 {
    if double {
        return fn(x: i32): i32 => x * 2;
    }
    return fn(x: i32): i32 => x + 1;
}

fn main(): void {
    let f = pick(true);
    let g = pick(false);
    println(f(10), g(10));
}
```

```output
20 11
```

The result is put in a variable and then called. A call is always written with a name before the parentheses, so `pick(true)(10)` is not accepted.

## Functions in structs and arrays

A function type is a value type. It can be the type of a struct field or of an array element.

```tide
struct Op {
    name: string;
    run: fn(i32, i32): i32;
}

fn main(): void {
    let ops: [2]Op = [
        Op { name: "add", run: fn(a: i32, b: i32): i32 => a + b },
        Op { name: "mul", run: fn(a: i32, b: i32): i32 => a * b },
    ];
    for (let op of ops) {
        let run = op.run;
        println(op.name, run(3, 4));
    }

    let steps: [2]fn(i32): i32 = [fn(x: i32): i32 => x + 1, fn(x: i32): i32 => x * 2];
    var n = 5;
    for (let step of steps) {
        n = step(n);
    }
    println(n);
}
```

```output
add 7
mul 12
12
```

To call a function held in a field, copy it into a variable first, as `let run = op.run;` does. `op.run(3, 4)` is read as a call of a method named `run`, and `Op` has no such method.

## Lambdas with other types

Parameters and results may be any value type: a string, a struct, a `bool`.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let shift = fn(p: Point, dx: i32): Point => Point { x: p.x + dx, y: p.y };
    let q = shift(Point { x: 1, y: 2 }, 5);
    println(q.x, q.y);

    let shout = fn(s: string): string => s.upper() + " AHOY";
    println(shout("tide"));
}
```

```output
6 2
TIDE AHOY
```

## Function types and generics

A function type may use a type parameter from [Generics](/docs/tour/generics). The compiler infers the parameter from the other arguments.

```tide
fn apply<T>(x: T, f: fn(T): T): T {
    return f(x);
}

fn convert<T, U>(x: T, f: fn(T): U): U {
    return f(x);
}

fn main(): void {
    println(apply(4, fn(x: i32): i32 => x * x));
    println(apply("ab", fn(s: string): string => s + s));
    println(convert<i32, string>(7, fn(n: i32): string => "n=${n}"));
}
```

```output
16
abab
n=7
```

In `convert`, `U` appears only inside the function type. The compiler does not infer a type parameter from there, so the call names both.

## What a lambda can see

A lambda sees three things: its own parameters, constants, and other functions.

```tide
const RATE: i32 = 3;

fn scale(n: i32): i32 {
    return n * RATE;
}

fn apply(x: i32, f: fn(i32): i32): i32 {
    return f(x);
}

fn main(): void {
    println(apply(2, fn(x: i32): i32 => x + RATE));
    println(apply(2, fn(x: i32): i32 => scale(x) + 1));
}
```

```output
5
7
```

## A lambda does not capture

A lambda cannot see the local variables of the function it is written in. The compiler moves every lambda out to the top of the file as an ordinary function. From there the locals of `main` are not in scope.

```tide reject SCOPE
fn apply(x: i32, f: fn(i32): i32): i32 {
    return f(x);
}

fn main(): void {
    let bonus = 10;
    println(apply(5, fn(x: i32): i32 => x + bonus));
}
```

The error is `Undefined variable 'bonus'`.

This is why the value of a lambda is a plain function pointer. It is the address of a function and nothing else. It holds no data, so it needs no memory of its own, and it can be copied and stored freely.

## Pass what the lambda needs

What a lambda needs from outside is passed to it as an argument. The function that calls the lambda takes the extra value and hands it on.

```tide
fn fold_with(xs: i32[], start: i32, extra: i32, f: fn(i32, i32, i32): i32): i32 {
    var acc = start;
    for (let x of xs) {
        acc = f(acc, x, extra);
    }
    return acc;
}

fn main(): void {
    let xs = [1, 2, 3, 4];
    let weight = 10;
    println(fold_with(xs[0..4], 0, weight, fn(acc: i32, x: i32, k: i32): i32 => acc + x * k));
}
```

```output
100
```

`weight` is a local of `main`. It reaches the lambda as the parameter `k`.

A value that never changes can be a constant instead, since a lambda sees constants.

## Which functions can be values

A function can be used as a value when every parameter is a value type passed by value. A function type cannot name a reference, a slice, a `List`, a `Map` or an arena as a parameter, and cannot return a slice, list, map or arena.

So a function with a `&mut` parameter is called by name and is not stored.

```tide reject TYPE
fn bump(x: &mut i32): void {
    x = 1;
}

fn main(): void {
    let f = bump;
}
```

A generic function is not a value either. Its concrete copies exist only where it is called with types.

## When the compiler says no

A lambda must have exactly the type the parameter asks for. This one takes and returns `i64` where `fn(i32): i32` is expected.

```tide reject TYPE
fn apply(x: i32, f: fn(i32): i32): i32 {
    return f(x);
}

fn main(): void {
    println(apply(5, fn(x: i64): i64 => x));
}
```

A lambda cannot change a local of the surrounding function, for the same reason it cannot read one.

```tide reject SCOPE
fn main(): void {
    var total = 0;
    let add = fn(x: i32) {
        total += x;
    };
    add(1);
}
```

A function type holds no slice. The elements go through the function one at a time instead, as `each` does above.

```tide reject PARSE
fn count(xs: i32[]): i32 {
    return xs.len;
}

fn main(): void {
    let f: fn(i32[]): i32 = count;
}
```

The result of a call cannot be called in the same expression.

```tide reject PARSE
fn pick(double: bool): fn(i32): i32 {
    if double {
        return fn(x: i32): i32 => x * 2;
    }
    return fn(x: i32): i32 => x + 1;
}

fn main(): void {
    println(pick(true)(10));
}
```

A function in a field is not a method.

```tide reject TYPE
struct Op {
    name: string;
    run: fn(i32, i32): i32;
}

fn main(): void {
    let op = Op { name: "add", run: fn(a: i32, b: i32): i32 => a + b };
    println(op.run(3, 4));
}
```

Function values cannot be compared.

```tide reject TYPE
fn main(): void {
    let a = fn(x: i32): i32 => x;
    let b = fn(x: i32): i32 => x;
    println(a == b);
}
```

## What to remember

- A function's name without parentheses is a value of type `fn(P1, P2): R`.
- A lambda is `fn(x: i32): i32 => expr` or `fn(x: i32): i32 { ... }`.
- Without a return type a lambda is `void`.
- A parameter of function type takes a named function or a lambda.
- A lambda sees its own parameters, constants and other functions. It does not see local variables.
- Pass what a lambda needs as an argument.
- A function value is a plain pointer. It holds no data.
- Only functions whose parameters are all by-value value types can be values.
- To call a function in a field or returned from a call, put it in a variable first.
