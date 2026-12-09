# Calling Odin

Tide compiles to [Odin](https://odin-lang.org), and an `extern` declaration lets a Tide program call an Odin procedure or a C function directly. This chapter covers the declaration, the `as` rename, how Tide types appear on the Odin side, what the interpreter does with an extern, and how to read the Odin the compiler writes.

## What is underneath

`tide build` does not write machine code itself. It writes one Odin source file and hands it to the Odin compiler. Everything in a Tide program becomes Odin first.

So Odin's libraries are within reach. Odin ships a large `core` collection: math, strings, sorting, Unicode, hashing and more. An `extern` declaration names one procedure from it and gives it a Tide signature.

Tide's own [standard library](/docs/std/math) is built this way. Most of its functions are `extern` declarations and nothing else.

## Declaring an Odin procedure

An extern is declared at the top level. It has no body.

```tide
extern "core:math" fn sqrt_f64(x: f64): f64 as math_sqrt;

fn main(): void {
    println(math_sqrt(81.0));
}
```

```output
9
```

Read the declaration one piece at a time.

- `extern` begins it.
- `"core:math"` is the Odin package the procedure lives in.
- `fn sqrt_f64` is the procedure's name in that package. Odin's square root for `f64` is `math.sqrt_f64`.
- `(x: f64): f64` is the signature, written in Tide types. The return type is required, as for any function.
- `as math_sqrt` is the name the Tide program calls it by.
- `;` ends it. There are no braces.

After the declaration, `math_sqrt` is called like any function. The compiler checks the arguments against the signature you wrote.

## More than one

Each procedure needs its own declaration. They can come from one package or several.

```tide
extern "core:math" fn sqrt_f64(x: f64): f64 as math_sqrt;
extern "core:math" fn pow_f64(x: f64, y: f64): f64 as math_pow;
extern "core:math" fn floor_f64(x: f64): f64 as math_floor;

fn hypotenuse(a: f64, b: f64): f64 {
    return math_sqrt(math_pow(a, 2.0) + math_pow(b, 2.0));
}

fn main(): void {
    println(hypotenuse(3.0, 4.0));
    println(math_floor(7.9));
}
```

```output
5
7
```

An extern is an ordinary function from then on. `hypotenuse` wraps two of them, and the rest of the program need not know they are foreign.

## The `as` rename

Odin's procedures often carry a type in the name: `sqrt_f64`, `sqrt_f32`, `pow_f64`. `as` gives the procedure a name that suits the Tide program.

Without `as`, the Tide name is the Odin name.

```tide check
extern "core:math" fn gcd(a: i64, b: i64): i64;

fn main(): void {
    let a: i64 = 12;
    let b: i64 = 18;
    println(gcd(a, b));
}
```

```
6
```

With `as`, only the new name exists in the program. After `extern "core:math" fn sqrt_f64(x: f64): f64 as math_sqrt;` there is a function `math_sqrt` and no function `sqrt_f64`.

The new name shares one space with every other function. Two functions cannot have one name, whether they are written in Tide or declared `extern`.

## Tide types and Odin types

The signature of an extern is written in Tide types. The compiler writes the matching Odin type for each. For an extern to work, that Odin type must be the one the procedure really takes.

| Tide | Odin |
| --- | --- |
| `i8` `i16` `i32` `i64` | `i8` `i16` `i32` `i64` |
| `u8` `u16` `u32` `u64` | `u8` `u16` `u32` `u64` |
| `int` | `int` |
| `f32` `f64` | `f32` `f64` |
| `bool` | `bool` |
| `string` | `string` |
| `Json` | `string` |
| `[N]T` | `[N]T` |
| `T[]` | `[]T` |
| `List<T>` | `[dynamic]T` |
| `Map<K, V>` | `map[K]V` |
| `fn(A, B): R` | `proc(A, B) -> R` |
| `Handle<Iso>` | `i64` |
| `void` as a return type | no return value |

A parameter's mode changes the Odin type.

| Tide parameter | Odin parameter |
| --- | --- |
| `x: T` | `x: T` |
| `x: &T` | `x: ^T`, a pointer |
| `x: &mut T` | `x: ^T`, a pointer |
| `a: &mut Arena` | `a: mem.Allocator` |

The primitive types have the same names in both languages. That is by design, and it is why most externs read the same on both sides.

## `int`

Many Odin procedures count with `int`, the signed integer of the machine's word size. Tide has `int` for exactly this. A Tide integer literal is an `i32` unless the place it stands expects another integer type, and an extern parameter of type `int` is such a place.

```tide check
extern "core:unicode/utf8" fn rune_count_in_string(s: string): int as rune_count;

fn main(): void {
    let word = "naïve";
    let bytes = word.len;
    let letters = rune_count(word);
    println(bytes, letters);
}
```

```
6 5
```

`word.len` is the length in bytes, an `i32`. Odin's `rune_count_in_string` counts Unicode characters and returns an `int`. The letter `ï` takes two bytes, so the counts differ.

`letters` is an `int`. To use it with an `i32`, convert one of them: `letters as i32`.

## Slices

A Tide slice `T[]` is an Odin slice `[]T`: a pointer and a length. Passing one to Odin copies neither the elements nor anything else. The Odin procedure works on the same storage.

```tide check
extern "core:slice" fn reverse(xs: i32[]): void as reverse_i32;

fn main(): void {
    var numbers = [5, 1, 4, 2];
    reverse_i32(numbers[0..4]);
    println(numbers[0], numbers[1], numbers[2], numbers[3]);
}
```

```
2 4 1 5
```

Odin's `slice.reverse` is generic over the element type. The Tide declaration fixes it to `i32[]`. For another element type, declare it again under another name.

## Function pointers

A Tide function pointer `fn(A, B): R` is an Odin `proc(A, B) -> R`. A named function or a [lambda](/docs/tour/lambdas) can be passed where Odin expects a procedure.

```tide check
extern "core:slice" fn sort_by(xs: i32[], less: fn(i32, i32): bool): void as sort_i32_by;

fn main(): void {
    var numbers = [5, 1, 4, 2];
    sort_i32_by(numbers[0..4], fn(a: i32, b: i32): bool => a < b);
    println(numbers[0], numbers[1], numbers[2], numbers[3]);

    sort_i32_by(numbers[0..4], fn(a: i32, b: i32): bool => a > b);
    println(numbers[0], numbers[1], numbers[2], numbers[3]);
}
```

```
1 2 4 5
5 4 2 1
```

Odin calls back into Tide code for each comparison.

## What the compiler checks, and what Odin checks

The Tide compiler trusts an extern's signature. It checks every call against it. A wrong argument is a `TYPE` error like any other.

```tide reject TYPE
extern "core:math" fn sqrt_f64(x: f64): f64 as root;

fn main(): void {
    println(root("nine"));
}
```

It does not check the signature against Odin. It cannot: it never reads Odin's source. This program passes Tide's checks although the real `sqrt_f64` takes an `f64` and not a `string`.

```tide check
extern "core:math" fn sqrt_f64(x: string): f64 as root;

fn main(): void {
    let text = "nine";
    println(root(text));
}
```

The mistake is caught one step later, by Odin. `tide check` runs Tide's checks and then `odin check` on the generated file.

```sh
tide check wrong.tide
```

```
odin check: FAIL
/private/tmp/tide_check_out.odin(8:42) Error: Cannot assign value 'text' of type 'string' to 'f64' in a procedure argument 
	fmt.println(_tide_core_math.sqrt_f64(text)) 
	                                     ^~~^ 
```

A procedure that does not exist is caught the same way.

```
odin check: FAIL
/private/tmp/tide_check_out.odin(7:17) Error: 'no_such_proc' is not declared by '_tide_core_math' 
	fmt.println(_tide_core_math.no_such_proc(4.0)) 
	            ^~~~~~~~~~~~~~~~~~~~~~~~~~~^ 
```

The error names a line of the generated Odin, not of the Tide file. Run `tide check` after writing an extern, before anything else depends on it.

## Reading the emitted Odin

`tide emit` prints the Odin that the compiler writes for a program. It builds nothing.

```sh
tide emit hypot.tide
```

For the `hypotenuse` program above it prints this.

```
package main

import "core:fmt"
import _tide_core_math "core:math"

hypotenuse :: proc(a: f64, b: f64) -> f64 {
    return _tide_core_math.sqrt_f64((_tide_core_math.pow_f64(a, 2.0) + _tide_core_math.pow_f64(b, 2.0)))
}

main :: proc() {
    fmt.println(hypotenuse(3.0, 4.0))
    fmt.println(_tide_core_math.floor_f64(7.9))
}
```

Three things to see.

- The package string became an import. `"core:math"` is imported under the name `_tide_core_math`.
- The `as` names are gone. Each call of `math_sqrt` became `_tide_core_math.sqrt_f64`. The rename exists only in Tide.
- There is no declaration for the extern. An Odin import needs none.

`tide emit file.tide -o out.odin` writes the Odin to a file instead. An extern that is never called leaves no import behind.

When an extern misbehaves, read the emitted Odin. The call is there as Odin will see it.

## Externs and the interpreter

`tide run` uses the interpreter, and the interpreter is not Odin. It cannot call an Odin procedure. It has its own implementation of a fixed list of externs, found by the name the program calls:

- the `std/math` functions: `math_sqrt`, `math_sqrt_f32`, `math_pow`, `math_sin`, `math_cos`, `math_floor`, `math_ceil`, `math_round`, `math_abs_f64`
- the `std/strings` functions: `str_contains`, `str_has_prefix`, `str_has_suffix`, `str_index`, `str_compare`, `str_equal_fold`, `str_count`
- the string helpers of `std/io`: `str_trim`, `str_lower`, `str_upper`, `str_slice`, `str_split_len`, `str_split_at`
- the C function `abs`

That is why the first programs of this chapter run under `tide run`: they name their externs `math_sqrt`, `math_pow` and `math_floor`.

Any other extern stops the interpreter when it is called.

```sh
tide run gcd.tide
```

```
error[ERROR]: [RUNTIME] No interpreter implementation for extern 'gcd'
```

The program is not wrong. It passes `tide check`, and `tide build` makes a working binary. A program with externs of its own is one to build and run natively.

```sh
tide build gcd.tide -o gcd
./gcd
```

```
6
```

The same holds for [tests](/docs/tour/testing). `tide test` uses the interpreter. `tide test --native` builds the tests with Odin, and there every extern works.

## C functions

Leave out the package string and the extern names a C function. The linker finds it in the C library.

```tide
extern fn abs(n: i32): i32;

fn main(): void {
    println(abs(-7));
    println(abs(12));
}
```

```output
7
12
```

In the Odin output a C extern becomes a `foreign` block.

```
foreign {
    abs :: proc "c" (n: i32) -> i32 ---
}
```

Keep C externs to numbers. A Tide `string` is a pointer and a length. It is not a C string, which is a pointer to bytes that end in a zero, and a C function that expects one will not get one.

Declare a C function under its own name. Odin's libraries are the better road when both offer the same thing: Odin procedures take Tide's strings and slices as they are.

## Externs in modules

An extern can be `pub`, and it is exported and imported like a function. A file of externs with good names is a small library.

```tide file=geometry.tide
pub extern "core:math" fn sqrt_f64(x: f64): f64 as math_sqrt;

pub fn diagonal(side: f64): f64 {
    return side * math_sqrt(2.0);
}
```

```tide
import "geometry.tide";

fn main(): void {
    println(math_sqrt(49.0));
    println(diagonal(1.0) > 1.41);
}
```

```output
7
true
```

[Modules](/docs/tour/modules) has the rules for `pub` and for `import ... as`.

## Externs and packages

In a program's own files an extern may name any Odin package. In a dependency it may not. A package that declares an extern needs a capability for it, granted by the project that depends on it. A C extern needs the `ffi` capability. [Packages and capabilities](/docs/tour/packages) has the table.

## When the compiler says no

An extern has a return type. Leaving it out is a `PARSE` error. Write `void` for none.

```tide reject PARSE
extern "core:math" fn sqrt_f64(x: f64) as root;

fn main(): void {
    println(root(4.0));
}
```

Two functions cannot share a name. Here the `as` name collides with a Tide function, and the code is `TYPE`.

```tide reject TYPE
extern "core:math" fn sqrt_f64(x: f64): f64 as root;

fn root(x: f64): f64 {
    return x;
}

fn main(): void {
    println(root(4.0));
}
```

A call is checked against the signature. Too few arguments is a `TYPE` error.

```tide reject TYPE
extern "core:math" fn pow_f64(x: f64, y: f64): f64 as math_pow;

fn main(): void {
    println(math_pow(2.0));
}
```

## What to remember

- `extern "pkg" fn name(params): R as local;` binds the Odin procedure `pkg.name` and calls it `local`.
- Without `as`, the Tide name is the Odin name.
- `extern fn name(params): R;` with no package string declares a C function.
- The signature is written in Tide types. Primitives keep their names, `T[]` is `[]T`, `fn(A): R` is `proc(A) -> R`, and `&T` is a pointer.
- Tide checks calls against the signature you wrote. Only `odin check`, run by `tide check`, compares the signature with Odin.
- `tide emit file.tide` prints the generated Odin.
- The interpreter runs a fixed list of externs by name. Others need `tide build`.
- In a dependency, externs need capabilities.
