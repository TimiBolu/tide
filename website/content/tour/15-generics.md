# Generics

A generic function or type is written once with a type left open, and used with many types. This chapter covers generic functions, structs, unions and aliases, bounds on them, and how the compiler turns each use into ordinary code.

## The same function twice

These two functions differ only in a type.

```tide
fn pick_i32(first: bool, a: i32, b: i32): i32 {
    if first {
        return a;
    }
    return b;
}

fn pick_string(first: bool, a: string, b: string): string {
    if first {
        return a;
    }
    return b;
}

fn main(): void {
    println(pick_i32(true, 1, 2));
    println(pick_string(false, "one", "two"));
}
```

```output
1
two
```

A generic function says this once.

## A generic function

A type parameter goes in angle brackets after the function's name. Inside the function it is used like any type.

```tide
fn pick<T>(first: bool, a: T, b: T): T {
    if first {
        return a;
    }
    return b;
}

fn main(): void {
    println(pick(true, 1, 2));
    println(pick(false, "one", "two"));
    println(pick(true, 2.5, 7.5));
}
```

```output
1
two
2.5
```

`T` is the type parameter. At each call the compiler works out what `T` is from the arguments: `i32` for the first call, `string` for the second, `f64` for the third. The type it settles on is the type argument.

## Write the type argument

The type argument can be written at the call, in angle brackets before the parentheses.

```tide
fn same<T>(x: T): T {
    return x;
}

fn main(): void {
    println(same<i32>(5));
    println(same<string>("five"));
    let big = same<i64>(5);
    println(big);
}
```

```output
5
five
5
```

With `same<i64>(5)` the literal `5` is an `i64`, because that is what the parameter now expects.

## When the argument must be written

The compiler infers a type parameter from the arguments. A type parameter that no argument mentions cannot be inferred, so it is written.

```tide
fn zero_of<T>(): i32 {
    return 0;
}

fn main(): void {
    println(zero_of<string>());
}
```

```output
0
```

## Two type parameters

A function may have several type parameters, separated by commas.

```tide
fn show_both<A, B>(a: A, b: B): void {
    println("first: ${a}, second: ${b}");
}

fn main(): void {
    show_both(1, "one");
    show_both(true, 2.5);
    show_both<string, i32>("x", 9);
}
```

```output
first: 1, second: one
first: true, second: 2.5
first: x, second: 9
```

## A generic struct

A struct takes type parameters after its name. A field may have a parameter as its type.

```tide
struct Box<T> {
    value: T;
}

fn main(): void {
    let n = Box<i32> { value: 7 };
    let s = Box<string> { value: "tide" };
    println(n.value);
    println(s.value);
}
```

```output
7
tide
```

`Box<i32>` and `Box<string>` are two different types. A `Box<i32>` cannot be given where a `Box<string>` is expected.

A struct literal always names its type arguments. `Box { value: 7 }` is refused; write `Box<i32> { value: 7 }`.

## A struct with two parameters

```tide
struct Pair<A, B> {
    first: A;
    second: B;
}

fn main(): void {
    let p = Pair<i32, string> { first: 1, second: "one" };
    println(p.first, p.second);
    let q: Pair<bool, bool> = Pair<bool, bool> { first: true, second: false };
    println(q.first, q.second);
}
```

```output
1 one
true false
```

## Methods on a generic struct

The `impl` block declares the type parameters after `impl`, then names them again after the type.

```tide
struct Box<T> {
    value: T;
}

impl<T> Box<T> {
    fn get(&self): T {
        return self.value;
    }
    fn put(&mut self, v: T): void {
        self.value = v;
    }
}

fn main(): void {
    var n = Box<i32> { value: 1 };
    n.put(9);
    println(n.get());

    var s = Box<string> { value: "low" };
    s.put("high");
    println(s.get());
}
```

```output
9
high
```

Read `impl<T> Box<T>` as: for every type `T`, these are the methods of `Box<T>`.

## A method that returns another instance

A method may build the same generic struct with other arguments.

```tide
struct Pair<A, B> {
    first: A;
    second: B;
}

impl<A, B> Pair<A, B> {
    fn swap(&self): Pair<B, A> {
        return Pair<B, A> { first: self.second, second: self.first };
    }
}

fn main(): void {
    let p = Pair<i32, string> { first: 1, second: "one" };
    let q = p.swap();
    println(q.first, q.second);
}
```

```output
one 1
```

`q` is a `Pair<string, i32>`.

## Generic functions over generic structs

A parameter's type may use the type parameter inside another type. The compiler still infers it.

```tide
struct Box<T> {
    value: T;
}

struct Pair<A, B> {
    first: A;
    second: B;
}

fn unbox<T>(b: &Box<T>): T {
    return b.value;
}

fn make_pair<A, B>(a: A, b: B): Pair<A, B> {
    return Pair<A, B> { first: a, second: b };
}

fn main(): void {
    let b = Box<string> { value: "inside" };
    println(unbox(&b));

    let p = make_pair(3, true);
    println(p.first, p.second);
}
```

```output
inside
3 true
```

From `&b`, a `Box<string>`, the compiler takes `T` to be `string`.

## A generic union

A union takes type parameters the same way. The type arguments follow the union's name when a value is built.

```tide
union Maybe<T> {
    Just: T;
    Nothing;
}

fn or_else<T>(m: Maybe<T>, fallback: T): T {
    match m {
        case Just(v) {
            return v;
        }
        case Nothing {
            return fallback;
        }
    }
}

fn main(): void {
    let a = Maybe<i32>.Just(4);
    let b = Maybe<i32>.Nothing;
    println(or_else(a, 0), or_else(b, 0));
    println(or_else(Maybe<string>.Nothing, "none"));
}
```

```output
4 0
none
```

`Option<T>` and `Result<T, E>` from [Option and Result](/docs/tour/option-and-result) are generic unions of exactly this kind, declared in `std/result`.

## Generics inside generics

A type argument may itself be generic. `>>` closes two lists at once.

```tide
import "std/result";

struct Pair<A, B> {
    first: A;
    second: B;
}

struct Box<T> {
    value: T;
}

fn first_or<A, B>(p: Option<Pair<A, B>>, fallback: A): A {
    match p {
        case Some(v) {
            return v.first;
        }
        case None {
            return fallback;
        }
    }
}

fn main(): void {
    let nested = Box<Box<i32>> { value: Box<i32> { value: 7 } };
    println(nested.value.value);

    let p = Option<Pair<i32, string>>.Some(Pair<i32, string> { first: 3, second: "x" });
    println(first_or(p, 0));
    println(first_or(Option<Pair<i32, string>>.None, -1));
}
```

```output
7
3
-1
```

## A generic alias

A type alias takes type parameters too. It gives a shorter name to a generic type with some arguments filled in.

```tide
struct Pair<A, B> {
    first: A;
    second: B;
}

type Twin<T> = Pair<T, T>;
type Entry = Pair<string, i32>;

fn sum(t: Twin<i32>): i32 {
    return t.first + t.second;
}

fn main(): void {
    let t: Twin<i32> = Pair<i32, i32> { first: 2, second: 3 };
    println(sum(t));

    let e: Entry = Pair<string, i32> { first: "age", second: 36 };
    println(e.first, e.second);
}
```

```output
5
age 36
```

`Twin<i32>` and `Pair<i32, i32>` are the same type. The alias is used where a type is written. A struct literal is still written with the struct's own name.

## Slices and arrays of a parameter

A type parameter can be the element type of a slice or of a fixed array.

```tide
fn first<T>(xs: T[]): T {
    return xs[0];
}

fn fill<T>(xs: &mut T[], v: T): void {
    for i in 0..xs.len {
        xs[i] = v;
    }
}

struct Stack<T> {
    items: [4]T;
    count: i32;
}

impl<T> Stack<T> {
    fn push(&mut self, v: T): void {
        self.items[self.count] = v;
        self.count += 1;
    }
    fn top(&self): T {
        return self.items[self.count - 1];
    }
}

fn main(): void {
    let names: [3]string = ["ada", "bob", "cy"];
    println(first(names[0..3]));

    arena scratch {
        var xs = alloc(scratch, i32, 3);
        fill(&mut xs, 7);
        println(xs[0], xs[2]);
    }

    var s = Stack<string> { count: 0 };
    s.push("a");
    s.push("b");
    println(s.top(), s.count);
}
```

```output
ada
7 7
b 2
```

## Lists and maps need the argument written

The compiler infers a type parameter from a plain value, from a generic struct or union, and from a slice of an array or of an arena. It does not infer through a `List` or a `Map`. Write the type argument for those.

```tide
fn size<T>(xs: &List<T>): i32 {
    return xs.len;
}

fn add<T>(xs: &mut List<T>, v: T): void {
    xs.push(v);
}

fn entries<K, V>(m: &Map<K, V>): i32 {
    return m.len;
}

fn main(): void {
    arena a {
        var names = a.list(string);
        add(&mut names, "ada");
        add(&mut names, "bob");
        println(size<string>(&names));

        var ages = a.map(string, i32);
        ages.set("ada", 36);
        println(entries<string, i32>(&ages));
    }
}
```

```output
2
1
```

`add` is inferred from its second argument, the plain value. `size` and `entries` have only the list or the map to go by, so the call names the types.

## Bounds

A plain `T` promises nothing about the type. A bound, from [Traits](/docs/tour/traits), says the type must implement a trait.

```tide
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "${self.name} says woof";
    }
}

fn twice<T: Speaker>(who: &T): string {
    return who.speak() + ", " + who.speak();
}

fn main(): void {
    let d = Dog { name: "Rex" };
    println(twice(&d));
}
```

```output
Rex says woof, Rex says woof
```

## Bounds on a type and on an impl

A struct or a union may put a bound on its parameter. The type can then be used only with arguments that implement the trait.

An `impl` block may carry a bound of its own. Its methods can then be called only when the type argument implements the trait. The struct itself stays usable with any type.

```tide
struct Dog {
    name: string;
}

struct Rock {
    weight: i32;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

struct Kennel<T: Speaker> {
    guest: T;
}

struct Box<T> {
    value: T;
}

impl<T: Speaker> Box<T> {
    fn hear(&self): string {
        return "from the box: " + self.value.speak();
    }
}

fn main(): void {
    let k = Kennel<Dog> { guest: Dog { name: "Rex" } };
    println(k.guest.speak());

    let b = Box<Dog> { value: Dog { name: "Max" } };
    println(b.hear());

    let r = Box<Rock> { value: Rock { weight: 3 } };
    println(r.value.weight);
}
```

```output
woof
from the box: woof
3
```

`Box<Rock>` is allowed, because `Box` has no bound. `r.hear()` would be refused, because `hear` belongs to an `impl` that asks for `Speaker`. `Kennel<Rock>` would be refused outright.

## A trait for a generic type

A generic type implements a trait with `impl<T> Trait for Type<T>`.

```tide
struct Box<T> {
    value: T;
}

trait Describe {
    fn describe(&self): string;
}

impl<T> Describe for Box<T> {
    fn describe(&self): string {
        return "a box of ${self.value}";
    }
}

fn show<D: Describe>(item: &D): void {
    println(item.describe());
}

fn main(): void {
    let n = Box<i32> { value: 3 };
    let s = Box<string> { value: "tea" };
    show(&n);
    show(&s);
}
```

```output
a box of 3
a box of tea
```

## One copy for each use

Generics are compiled away. For every set of type arguments a generic is used with, the compiler writes one concrete copy and gives it a name made from the arguments. `Box<i32>` becomes a struct named `Box__i32`. `same<i32>` becomes a function named `same__i32`. This step is called monomorphization. After it, the program has no type parameters left.

The copies are ordinary declarations, and the names can be seen from the program itself.

```tide
struct Box<T> {
    value: T;
}

fn same<T>(x: T): T {
    return x;
}

fn main(): void {
    println(same(5));
    println(same__i32(6));

    let b = Box<i32> { value: 2 };
    let c: Box__i32 = b;
    println(c.value);
}
```

```output
5
6
2
```

`same(5)` makes the compiler write `same__i32`. `Box<i32>` makes it write `Box__i32`. Write the generic form in your own programs; the generated names are shown here only to make the step visible.

This has three consequences.

- A generic costs nothing when the program runs. A call of `same(5)` is a call of a plain function that takes an `i32`.
- Each distinct use adds a copy to the built program. `same` used with four types is four functions.
- A generic is checked once per copy, against the real types, as the next two sections show.

## The body is checked against the real types

The compiler does not check a generic body against its bounds. It checks each copy with the type arguments filled in. So a body may use any operation, and each use must make sense for the types it is called with.

```tide
fn largest<T>(a: T, b: T): T {
    if a > b {
        return a;
    }
    return b;
}

fn main(): void {
    println(largest(3, 8));
    println(largest(2.5, 1.5));
}
```

```output
8
2.5
```

`largest` has no bound, and uses `>`. The copies for `i32` and `f64` are correct, because `>` works on numbers. A call with two strings would make a third copy, and that copy would be refused, because strings do not compare with `>`.

The same holds for methods. A body may call `x.speak()` with no bound on `T`. Each call of the function is then accepted or refused by whether its type has that method. A bound is still worth writing: it puts the requirement in the signature, and the error for a wrong type names the trait at the call instead of a line inside the body.

## A generic that is never used is never checked

No use means no copy, and no copy means nothing to check.

```tide
fn broken<T>(x: T): i32 {
    return x.no_such_method();
}

fn main(): void {
    println("broken is never called");
}
```

```output
broken is never called
```

The program is accepted. The first call of `broken` would bring the error out. A generic function is finished only when something calls it, so test each one with the types it is meant for.

## When the compiler says no

A type parameter that no argument mentions cannot be inferred.

```tide reject TYPE
fn zero_of<T>(): i32 {
    return 0;
}

fn main(): void {
    println(zero_of());
}
```

One type parameter stands for one type within a call. Here `T` is `i32` from the first value, and the second is a `string`.

```tide reject TYPE
fn pick<T>(first: bool, a: T, b: T): T {
    if first {
        return a;
    }
    return b;
}

fn main(): void {
    println(pick(true, 1, "two"));
}
```

A generic struct literal needs its type arguments. Without them the compiler looks for a plain struct named `Box` and finds none.

```tide reject SCOPE
struct Box<T> {
    value: T;
}

fn main(): void {
    let b = Box { value: 1 };
    println(b.value);
}
```

The number of type arguments must match the number of parameters.

```tide reject TYPE
struct Pair<A, B> {
    first: A;
    second: B;
}

fn main(): void {
    let p = Pair<i32> { first: 1, second: 2 };
    println(p.first);
}
```

A copy whose body does not fit its types is refused. The error points into the generic function.

```tide reject TYPE
fn largest<T>(a: T, b: T): T {
    if a > b {
        return a;
    }
    return b;
}

fn main(): void {
    println(largest("a", "b"));
}
```

A bound on a struct refuses a type argument without the trait.

```tide reject TYPE
struct Rock {
    weight: i32;
}

trait Speaker {
    fn speak(&self): string;
}

struct Kennel<T: Speaker> {
    guest: T;
}

fn main(): void {
    let k = Kennel<Rock> { guest: Rock { weight: 1 } };
    println(k.guest.weight);
}
```

A method from a bounded `impl` refuses a value whose type argument lacks the trait.

```tide reject TYPE
struct Rock {
    weight: i32;
}

struct Box<T> {
    value: T;
}

trait Speaker {
    fn speak(&self): string;
}

impl<T: Speaker> Box<T> {
    fn hear(&self): string {
        return self.value.speak();
    }
}

fn main(): void {
    let r = Box<Rock> { value: Rock { weight: 1 } };
    println(r.hear());
}
```

## What to remember

- `fn name<T>(x: T): T` is a generic function. `T` is a type parameter.
- Type arguments are inferred from the arguments, or written: `name<i32>(5)`.
- `struct Box<T>`, `union Maybe<T>` and `type Twin<T> = ...` are generic types.
- A generic struct literal always names its arguments: `Box<i32> { value: 1 }`.
- Methods go in `impl<T> Box<T> { ... }`. A trait is implemented with `impl<T> Trait for Box<T>`.
- `T: Trait` is a bound. It can stand on a function, an `impl`, a struct or a union.
- Write the type arguments when a parameter appears in no argument, and for `List` and `Map` parameters.
- Each use makes one concrete copy, named like `Box__i32`. Nothing generic is left at run time.
- A body is checked per copy, against the real types. A generic that is never used is never checked.
