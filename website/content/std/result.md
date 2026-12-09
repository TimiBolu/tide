# std/result

`std/result` declares the two unions a function uses to say that it may have no value or may have failed: `Option<T>` and `Result<T, E>`. It also holds one helper for each. It needs no capability.

```tide fragment
import "std/result";
```

The module is written in Tide alone. Everything in it runs under `tide run` and in a native build.

[Option and Result](/docs/tour/option-and-result) teaches the two types, `match` on them, and the operators `?` and `??`.

## Types

```tide fragment
pub union Option<T> {
    Some: T;
    None;
}

pub union Result<T, E> {
    Ok: T;
    Err: E;
}
```

| Type | Variants | Meaning |
| --- | --- | --- |
| `Option<T>` | `Some: T`, `None` | A `T`, or nothing |
| `Result<T, E>` | `Ok: T`, `Err: E` | A `T`, or an error value of type `E` |

Type names are not namespaced. With `import "std/result" as r;` the types are still written `Option<T>` and `Result<T, E>`, and the functions become `r.unwrap_or` and `r.result_or`.

A program that calls `json_try_parse` must import this module, because that call returns a `Result`.

## Functions

`unwrap_or<T>(opt: Option<T>, fallback: T): T`

The payload of `opt` when it is `Some`, and `fallback` when it is `None`. The type argument is inferred from the arguments. It cannot fail.

`result_or<T, E>(res: Result<T, E>, fallback: T): T`

The payload of `res` when it is `Ok`, and `fallback` when it is `Err`. The error value is dropped. It cannot fail.

The operator `??` does the same for both types: `find(3) ?? 0`.

## Examples

A function that may have no answer returns an `Option`.

```tide
import "std/result";

fn first_even(a: i32, b: i32): Option<i32> {
    if a % 2 == 0 {
        return Some(a);
    }
    if b % 2 == 0 {
        return Some(b);
    }
    return Option<i32>.None;
}

fn main(): void {
    println(unwrap_or(first_even(3, 8), -1));
    println(unwrap_or(first_even(3, 5), -1));
}
```

```output
8
-1
```

A function that may fail returns a `Result`. `result_or` takes the value or a fallback.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("odd number");
    }
    return Ok(n / 2);
}

fn main(): void {
    println(result_or(half(10), 0));
    println(result_or(half(7), 0));
}
```

```output
5
0
```

`match` reads the error that `result_or` drops.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("odd number");
    }
    return Ok(n / 2);
}

fn main(): void {
    match half(7) {
        case Ok(v) {
            println("half is", v);
        }
        case Err(why) {
            println("failed:", why);
        }
    }
}
```

```output
failed: odd number
```

`?` passes a failure up to the caller, and `??` is the operator form of the two helpers.

```tide
import "std/result";

fn half(n: i32): Result<i32, string> {
    if n % 2 != 0 {
        return Err("odd number");
    }
    return Ok(n / 2);
}

fn quarter(n: i32): Result<i32, string> {
    let h = half(n)?;
    return half(h);
}

fn main(): void {
    println(quarter(20) ?? -1);
    println(quarter(10) ?? -1);
    println(result_or(quarter(7), -1));
}
```

```output
5
-1
-1
```
