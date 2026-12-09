# std/text

`std/text` holds two string types of fixed capacity, `Str16` and `Str64`. Each keeps its bytes inside the value itself, so it can be a field of a struct, a message to an isolate, or part of an isolate's state, where a `string` is not allowed. It needs no capability.

```tide fragment
import "std/text";
```

`str16_set` and `str64_set` are written in Tide and run under `tide run` and in a native build. `str16_str` and `str64_str` call into the runtime and work only in a native build. Under `tide run` they stop the program with `No interpreter implementation for extern '_text_bytes_str'`.

## Constants

| Name | Type | Value | Meaning |
| --- | --- | --- | --- |
| `STR16_CAP` | `i32` | `16` | The most bytes a `Str16` holds |
| `STR64_CAP` | `i32` | `64` | The most bytes a `Str64` holds |

## Types

```tide fragment
struct Str16 {
    len: i32;
    data: [STR16_CAP]u8;
}

struct Str64 {
    len: i32;
    data: [STR64_CAP]u8;
}
```

| Field | Meaning |
| --- | --- |
| `len` | How many bytes of `data` are in use |
| `data` | The bytes. Those from `len` onward are not part of the text |

Both are plain structs. Assigning one copies it, and a struct literal that leaves one out gets an empty one, with `len` of `0`. Import the module without an alias.

## Functions

`str16_set(dst: &mut Str16, src: string): void`

Copies `src` into `dst` and sets `dst.len`. When `src` is longer than 16 bytes, only the first 16 are kept. Nothing reports the cut. The cut is made on a byte, so it can fall inside a character that takes more than one byte. Bytes of an earlier, longer value stay in `data` beyond the new `len`.

`str16_str(s: &Str16): string`

The text of `s` as a `string` of `s.len` bytes. The string is a copy and stays valid after `s` changes. Native builds only.

`str64_set(dst: &mut Str64, src: string): void`

The same as `str16_set` with a limit of 64 bytes.

`str64_str(s: &Str64): string`

The same as `str16_str` for a `Str64`. Native builds only.

`_text_bytes_str(buf: &u8[], n: i32): string`

The runtime helper the two `_str` functions are built on. It is the procedure `bytes_to_arena_str` of the runtime package `tide:tidehttp`, bound here under a private-looking name. It returns a string holding a copy of the first `n` bytes of `buf`, fewer when `buf` is shorter, and `""` when `n` is zero or less. The name starts with `_` because it is meant for this module's own use.

## Examples

Setting a value and reading its length. This part of the module runs in the interpreter.

```tide
import "std/text";

struct Player {
    name: Str16;
    score: i32;
}

fn main(): void {
    var p = Player { score: 3 };
    println(p.name.len);

    str16_set(&mut p.name, "ada");
    println(p.name.len, p.name.data[0]);

    str16_set(&mut p.name, "a name that is too long");
    println(p.name.len);
}
```

```output
0
3 97
16
```

Reading the text back needs a native build.

```tide check
import "std/text";

struct Player {
    name: Str16;
    bio: Str64;
}

fn main(): void {
    var p = Player {};
    str16_set(&mut p.name, "ada");
    str64_set(&mut p.bio, "wrote the first program");
    println(str16_str(&p.name), "-", str64_str(&p.bio));

    str16_set(&mut p.name, "0123456789abcdefXYZ");
    println(str16_str(&p.name));

    let copy = p;
    str16_set(&mut p.name, "changed");
    println(str16_str(&copy.name), str16_str(&p.name));
}
```

A native build prints:

```
ada - wrote the first program
0123456789abcdef
0123456789abcdef changed
```

A message to an isolate cannot hold a `string`. It can hold a `Str16`. [Isolates](/docs/tour/isolates) explains the rule.

```tide check
import "std/text";

struct Greeting {
    who: Str16;
}

isolate Greeter {
    count: i32;

    on (msg: Greeting) {
        self.count += 1;
        let who = msg.who;
        println("hello,", str16_str(&who));
        stop_isolates();
    }
}

isolate Root {
    started: bool;

    init() {
        var g = Greeting {};
        str16_set(&mut g.who, "tide");
        send(spawn(Greeter), g);
    }
}

fn main(): void {
    run_isolates(1, Root);
}
```

A native build prints `hello, tide` after the start-up lines of the isolate runtime. The message is copied to a local first, because a field of a handler's message cannot be borrowed directly in a native build.
