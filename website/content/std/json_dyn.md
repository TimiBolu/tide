# std/json_dyn

`std/json_dyn` reads JSON text whose shape is not known when the program is written. Each function takes the JSON as a `string` and looks at one level of it: the keys of an object or the elements of an array. It needs no capability.

```tide fragment
import "std/json_dyn";
```

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

When the shape is known, `json_parse<T>` decodes straight into a struct, and the `Json` type reads members with `j.key`. Both need no import and run in the interpreter. [JSON](/docs/tour/json) teaches them. Reach for this module when the text is a `string` in hand and one or two values are wanted from it.

## Functions

No function here stops the program on bad input. Each one returns a fallback: `false`, `0`, `""`, or the fallback passed in.

The functions that take a key look at the top level of an object only. A key is a name, not a path. To go deeper, take the inner value with `json_get_raw` and ask again.

### Checking

`json_is_valid(raw: string): bool`

`true` when `raw` parses as one JSON value: an object, an array, a string, a number, `true`, `false` or `null`. Space around the value is allowed. An empty or all-space string is not valid.

The parser is more lenient than strict JSON. It also accepts unquoted keys, single-quoted strings, a trailing comma and `//` comments, so `true` here does not mean every other JSON reader will take the text.

An empty array written with space between the brackets, `[ ]`, reads as not valid. `[]` is valid.

`json_has_key(raw: string, key: string): bool`

`true` when `raw` is an object with a member named `key`. A member whose value is `null` counts. It is `false` when `raw` is not an object or does not parse.

`json_obj_len(raw: string): i32`

The number of members of the object `raw`. It is `0` for an empty object, for anything that is not an object, and for text that does not parse.

### Reading members of an object

`json_get_str(raw: string, key: string, fallback: string): string`

The string value of the member `key`. It returns `fallback` when the member is missing, when its value is not a JSON string, and when `raw` is not an object. A number is not turned into text.

`json_get_i64(raw: string, key: string, fallback: i64): i64`

The integer value of the member `key`. A number with a fraction is cut toward zero: `2.9` gives `2` and `-2.9` gives `-2`. It returns `fallback` when the member is missing, when its value is not a number, and when `raw` is not an object. A string that holds digits, such as `"12"`, is not a number.

`json_get_bool(raw: string, key: string, fallback: bool): bool`

The boolean value of the member `key`. It returns `fallback` when the member is missing, when its value is not `true` or `false`, and when `raw` is not an object.

`json_get_raw(raw: string, key: string): string`

The value of the member `key` as JSON text, written without extra space. A string comes back with its quotes, an object or an array as its whole text. This is how a nested value is taken out to be read in turn.

The text is written again from the parsed value, not copied from `raw`, so the members of an object can come back in a different order.

It returns `""` when the member is missing and when `raw` is not an object. Two values do not come back as they were written: a `null` comes back as `""`, and a number with a fraction comes back in a long form, so `2.5` becomes `2.5000000000000000`. Whole numbers are unchanged.

### Reading arrays

`json_array_len(raw: string): i32`

The number of elements of the array `raw`. It is `0` for an empty array, for anything that is not an array, and for text that does not parse.

`json_array_get(raw: string, idx: i32): string`

Element `idx` of the array `raw`, counted from `0`, as JSON text. It is written the way `json_get_raw` writes a value, with the same two exceptions for `null` and for numbers with a fraction. It returns `""` when `idx` is out of range and when `raw` is not an array.

### Building

`json_quote_str(s: string): string`

`s` as a JSON string: wrapped in double quotes, with `"`, `\`, newlines, tabs and other control characters escaped. Use it when putting text of unknown content into JSON written by hand. The `json { ... }` expression does this by itself.

`json_array_push_raw(arr_json: string, item_json: string): string`

The text of the array `arr_json` with `item_json` added as its last element. It returns the new text and changes nothing.

`item_json` is placed as it is and is not checked, so it must already be JSON: quote a string with `json_quote_str` first. When `arr_json` is not text that starts with `[` and ends with `]`, the result is a new array holding only the item. That makes `""` a fine starting value.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/json_dyn";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/json_dyn" as jd;`, `jd.json_get_str(raw, key, "")` and `jd.get_str(raw, key, "")` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `json_is_valid` | `is_valid` |
| `json_array_len` | `array_len` |
| `json_array_get` | `array_get` |
| `json_has_key` | `has_key` |
| `json_get_str` | `get_str` |
| `json_get_i64` | `get_i64` |
| `json_get_bool` | `get_bool` |
| `json_get_raw` | `get_raw` |
| `json_quote_str` | `quote_str` |
| `json_array_push_raw` | `array_push_raw` |
| `json_obj_len` | `obj_len` |

## Examples

Reading a few values from an object.

```tide check
import "std/json_dyn";

fn main(): void {
    let body = `{"name": "tide", "stars": 1200, "ratio": 2.9, "public": true, "license": null}`;

    println(json_is_valid(body), json_obj_len(body));
    println(json_get_str(body, "name", "?"));
    println(json_get_i64(body, "stars", 0 as i64));
    println(json_get_i64(body, "ratio", 0 as i64));
    println(json_get_bool(body, "public", false));

    // Missing members and members of another kind give the fallback.
    println(json_get_str(body, "owner", "nobody"));
    println(json_get_str(body, "stars", "not a string"));
    println(json_get_i64(body, "name", -1 as i64));

    // A null member is there, but has no text.
    println(json_has_key(body, "license"), json_has_key(body, "owner"));
    println(json_get_raw(body, "license").len);
}
```

A native build prints:

```
true 5
tide
1200
2
true
nobody
not a string
-1
true false
0
```

Going one level deeper with `json_get_raw`, and walking an array.

```tide check
import "std/json_dyn";

fn main(): void {
    let body = `{"user": {"name": "ada", "id": 7}, "tags": ["math", "engines", 1843]}`;

    let user = json_get_raw(body, "user");
    println(json_obj_len(user));
    println(json_get_str(user, "name", "?"), json_get_i64(user, "id", 0 as i64));

    let tags = json_get_raw(body, "tags");
    println(json_array_len(tags));
    for i in 0..json_array_len(tags) {
        println(i, json_array_get(tags, i));
    }
    println(json_array_get(tags, 3).len);
}
```

A native build prints:

```
2
ada 7
3
0 "math"
1 "engines"
2 1843
0
```

An element that is a string comes back with its quotes. The `Json` type takes them off.

```tide check
import "std/json_dyn";

fn main(): void {
    let tags = `["math", "engines"]`;
    let first = json_array_get(tags, 0);
    println(first);
    println(json_from(first).str());
}
```

A native build prints:

```
"math"
math
```

Building an array one element at a time.

```tide check
import "std/json_dyn";

fn main(): void {
    var list = "";
    list = json_array_push_raw(list, "1");
    list = json_array_push_raw(list, json_quote_str("two"));
    list = json_array_push_raw(list, json_quote_str("say \"hi\"\n"));
    list = json_array_push_raw(list, json { ok: true });
    println(list);
    println(json_is_valid(list), json_array_len(list));
}
```

A native build prints:

```
[1,"two","say \"hi\"\n",{"ok":true}]
true 4
```

What `json_is_valid` accepts.

```tide check
import "std/json_dyn";

fn main(): void {
    println(json_is_valid("[1, 2]"), json_is_valid(" 12 "), json_is_valid("null"));
    println(json_is_valid(""), json_is_valid("nope"), json_is_valid("[1,"));
    println(json_is_valid("{a: 1,}"));
    println(json_is_valid("[]"), json_is_valid("[ ]"));
}
```

A native build prints:

```
true true true
false false false
true
true false
```
