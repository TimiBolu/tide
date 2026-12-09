# std/strings

`std/strings` holds seven functions of Odin's `core:strings` for searching and comparing strings. It needs no capability.

```tide fragment
import "std/strings";
```

Every function here runs under `tide run` and in a native build. None of them changes a string or builds a new one, so none of them can fail.

A string is a sequence of bytes. In a native build, positions and counts are in bytes. For text that is all ASCII the interpreter gives the same answers. For other text the two differ in the places the entries name.

The methods on a string value, such as `s.contains(t)` and `s.index_of(t)`, cover some of the same ground without an import. [Strings](/docs/tour/strings) teaches them.

## Functions

### Searching

`str_contains(s: string, substr: string): bool`

`true` when `substr` appears somewhere in `s`. An empty `substr` is in every string.

`str_has_prefix(s: string, prefix: string): bool`

`true` when `s` begins with `prefix`. An empty prefix matches.

`str_has_suffix(s: string, suffix: string): bool`

`true` when `s` ends with `suffix`. An empty suffix matches.

`str_index(s: string, substr: string): int`

The position of the first `substr` in `s`, counted from `0`, or `-1` when it is not there. An empty `substr` is found at `0`. The result is an `int`, not an `i32`. Convert it with `as i32` to use it with a string's `.len` or as an index.

In a native build the position is a byte offset. Under `tide run` a character outside ASCII counts as one position, so `str_index("héllo", "l")` is `3` natively and `2` in the interpreter.

`str_count(s: string, substr: string): int`

How many times `substr` appears in `s`. Matches do not overlap: `str_count("aaa", "aa")` is `1`. An empty `substr` gives the number of characters in `s` plus one. The result is an `int`.

### Comparing

`str_compare(lhs: string, rhs: string): int`

Orders two strings byte by byte. The result is `-1` when `lhs` comes first, `1` when `rhs` comes first and `0` when they are equal. A string comes before any longer string that begins with it. Upper-case ASCII letters come before lower-case ones, so `str_compare("B", "a")` is `-1`.

`str_equal_fold(a: string, b: string): bool`

`true` when the two strings are equal once the case of their letters is ignored. For ASCII letters the interpreter and a native build agree. For letters outside ASCII they do not: `str_equal_fold("É", "é")` is `true` under `tide run` and `false` in a native build.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/strings";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/strings" as s;`, `s.str_contains(a, b)` and `s.contains(a, b)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

The short names work in a native build. The interpreter knows these functions by their usual names only, so under `tide run` a call by a short name stops with `No interpreter implementation for extern`.

| Usual name | Short name |
| --- | --- |
| `str_contains` | `contains` |
| `str_has_prefix` | `has_prefix` |
| `str_has_suffix` | `has_suffix` |
| `str_index` | `index` |
| `str_compare` | `compare` |
| `str_equal_fold` | `equal_fold` |
| `str_count` | `count` |

## Examples

Searching a string.

```tide
import "std/strings";

fn main(): void {
    let line = "GET /users/42 HTTP/1.1";
    println(str_has_prefix(line, "GET "));
    println(str_has_suffix(line, "HTTP/1.1"));
    println(str_contains(line, "/users/"));
    println(str_index(line, "/"));
    println(str_index(line, "POST"));
}
```

```output
true
true
true
4
-1
```

`str_index` returns an `int`. Cast it to slice the string at that place.

```tide
import "std/strings";

fn main(): void {
    let pair = "name=tide";
    let at: i32 = str_index(pair, "=") as i32;
    if at >= 0 {
        println(pair[0..at]);
        println(pair[at + 1..pair.len]);
    }
}
```

```output
name
tide
```

Counting.

```tide
import "std/strings";

fn main(): void {
    println(str_count("banana", "an"));
    println(str_count("banana", "x"));
    println(str_count("aaa", "aa"));
    println(str_count("abc", ""));
}
```

```output
2
0
1
4
```

Ordering and comparing without case.

```tide
import "std/strings";

fn order(a: string, b: string): string {
    let c = str_compare(a, b);
    if c < 0 {
        return a + " then " + b;
    }
    if c > 0 {
        return b + " then " + a;
    }
    return "equal";
}

fn main(): void {
    println(order("pear", "apple"));
    println(order("tide", "tide"));
    println(order("tide", "tidal"));
    println(str_equal_fold("Content-Type", "content-type"));
    println(str_equal_fold("tide", "tied"));
}
```

```output
apple then pear
equal
tidal then tide
true
false
```
