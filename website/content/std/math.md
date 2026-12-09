# std/math

`std/math` holds the floating-point functions of Odin's `core:math`, four small integer helpers written in Tide, and two constants. It needs no capability.

```tide fragment
import "std/math";
```

Every function here runs under `tide run` and in a native build, except where a function's entry says otherwise.

## Constants

| Name | Type | Value | Meaning |
| --- | --- | --- | --- |
| `MATH_PI` | `f64` | `3.141592653589793` | The ratio of a circle's circumference to its diameter |
| `MATH_TAU` | `f64` | `6.283185307179586` | Two times `MATH_PI`, a full turn in radians |

## Functions

### Roots and powers

`math_sqrt(x: f64): f64`

The square root of `x`. A negative `x` gives `NaN`. It does not fail.

`math_sqrt_f32(x: f32): f32`

The square root of an `f32`. The result is an `f32`, so it carries about seven digits. `tide run` prints it with more digits than a native build does, because the interpreter holds every number as a 64-bit float.

`math_pow(x: f64, y: f64): f64`

`x` raised to the power `y`. `math_pow(2.0, 0.5)` is the square root of two.

### Trigonometry

`math_sin(x: f64): f64`

The sine of `x`, where `x` is in radians.

`math_cos(x: f64): f64`

The cosine of `x`, where `x` is in radians.

The results are floating point. `math_sin(MATH_PI)` is `1.2246467991473532e-16`, not `0`.

### Rounding

`math_floor(x: f64): f64`

The largest whole number that is not above `x`. `math_floor(-1.5)` is `-2`.

`math_ceil(x: f64): f64`

The smallest whole number that is not below `x`. `math_ceil(-1.5)` is `-1`.

`math_round(x: f64): f64`

The whole number nearest to `x`. A native build rounds a half away from zero: `2.5` gives `3` and `-2.5` gives `-3`. Under `tide run` a negative half rounds up instead, so `-2.5` gives `-2`. The two agree on every other value.

All three return an `f64`. Convert with `as` to get an integer: `math_floor(x) as i32`.

### Absolute value

`math_abs_f64(x: f64): f64`

The absolute value of an `f64`. It works under `tide run` only. A native build of a program that calls it stops with an Odin error, because `core:math` has no procedure named `abs_f64`. Until that changes, write `if x < 0.0 { ... }` in a program you build.

`math_abs_i32(x: i32): i32`

The absolute value of an `i32`.

### Integers

`math_min_i32(a: i32, b: i32): i32`

The smaller of `a` and `b`.

`math_max_i32(a: i32, b: i32): i32`

The larger of `a` and `b`.

`math_clamp_i32(x: i32, lo: i32, hi: i32): i32`

`x` limited to the range `lo` to `hi`: `lo` when `x` is below it, `hi` when `x` is above it, `x` otherwise. The low bound is tested first, so when `lo` is greater than `hi` a value below `lo` gives `lo`.

The built-in `clamp(v, lo, hi)` does the same for any numeric type and needs no import.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/math";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/math" as m;`, `m.math_sqrt(x)` and `m.sqrt_f64(x)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

The short names work in a native build. The interpreter knows these functions by their usual names only, so under `tide run` a call by a short name stops with `No interpreter implementation for extern`.

| Usual name | Short name |
| --- | --- |
| `math_sqrt` | `sqrt_f64` |
| `math_sqrt_f32` | `sqrt_f32` |
| `math_pow` | `pow_f64` |
| `math_sin` | `sin_f64` |
| `math_cos` | `cos_f64` |
| `math_floor` | `floor_f64` |
| `math_ceil` | `ceil_f64` |
| `math_round` | `round_f64` |
| `math_abs_f64` | `abs_f64` |

The four integer helpers are written in Tide and have one name each.

## Examples

The length of the long side of a right triangle.

```tide
import "std/math";

fn hypot(a: f64, b: f64): f64 {
    return math_sqrt(math_pow(a, 2.0) + math_pow(b, 2.0));
}

fn main(): void {
    println(hypot(3.0, 4.0));
    println(hypot(1.0, 1.0));
}
```

```output
5
1.4142135623730951
```

Rounding a value three ways, and turning the result into an integer.

```tide
import "std/math";

fn main(): void {
    let x: f64 = 7.6;
    println(math_floor(x), math_ceil(x), math_round(x));
    println(math_floor(-7.6), math_ceil(-7.6), math_round(-7.6));

    let whole: i32 = math_round(x) as i32;
    println(whole + 1);
}
```

```output
7 8 8
-8 -7 -8
9
```

Sine and cosine take radians. `MATH_TAU` is one full turn.

```tide
import "std/math";

fn main(): void {
    println(math_sin(0.0), math_cos(0.0));
    println(math_cos(MATH_PI));
    println(math_cos(MATH_TAU));
}
```

```output
0 1
-1
1
```

The integer helpers.

```tide
import "std/math";

fn main(): void {
    println(math_abs_i32(-4));
    println(math_min_i32(3, 9), math_max_i32(3, 9));
    println(math_clamp_i32(150, 0, 100));
    println(math_clamp_i32(-5, 0, 100));
    println(math_clamp_i32(42, 0, 100));
}
```

```output
4
3 9
100
0
42
```

With an alias, the names are reached through it. [Modules](/docs/tour/modules) explains the alias form.

```tide
import "std/math" as m;

fn main(): void {
    println(m.math_sqrt(81.0));
    println(m.math_max_i32(1, 2));
    println(m.MATH_TAU);
}
```

```output
9
2
6.283185307179586
```
