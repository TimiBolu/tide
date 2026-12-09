# std/io

`std/io` is the everyday link between a program and the machine it runs on: whole-file reads and writes, environment variables, command-line arguments, standard input, a small in-memory cache, running another program, and a set of string helpers.

```tide fragment
import "std/io";
```

A dependency that imports `std/io` needs the `io` capability in the project's `tide.json`. The capability covers everything here, including reading the environment and running other programs. Code in the project itself needs nothing. [Packages](/docs/tour/packages) shows where `allow` is written.

The interpreter implements six of these functions: `str_trim`, `str_lower`, `str_upper`, `str_slice`, `str_split_len` and `str_split_at`. Every other function works only in a native build, and `tide run` stops at the first call to one with `No interpreter implementation for extern`.

Every string this module returns is a copy. It stays valid after the file, the cache entry or the buffer it came from changes.

## Functions

### Files

These read and write a whole file at a time. For reads and writes at an offset, locks and directories, see [std/fs](/docs/std/fs).

`io_read_file(path: string): string`

The whole content of the file at `path`. It returns `""` when the file cannot be read: it does not exist, it is a directory, or the process may not open it. An empty file also gives `""`, so call `io_file_exists` first when the difference matters.

`io_write_file(path: string, content: string): bool`

Writes `content` to the file at `path`. The file is created when it is missing and its old content is replaced when it exists. It returns `true` on success and `false` otherwise, for example when the directory does not exist. It does not create directories.

`io_file_exists(path: string): bool`

`true` when `path` names something that exists. A directory counts.

`io_delete_file(path: string): bool`

Removes the file at `path`. It returns `true` when the file was removed and `false` otherwise, which includes a file that was not there.

### Environment and arguments

`io_env(key: string, fallback: string): string`

The value of the environment variable `key`. It returns `fallback` when the variable is not set and also when it is set to the empty string.

`io_args_len(): i32`

The number of command-line arguments, counting the program's own name. A program started with no arguments has `1`.

`io_arg(i: i32): string`

Argument `i`. `io_arg(0)` is the name the program was started with, and `io_arg(1)` is the first argument after it. It returns `""` when `i` is negative or past the last argument.

### Standard input

`io_read_stdin_line(): string`

Reads standard input up to the next newline and returns the line without the newline. Carriage returns are dropped, so a line that ends in `\r\n` comes back clean. The call waits until a line arrives.

At the end of input it returns what it has read so far, which is `""` unless the last line had no newline, and from then on `io_stdin_eof()` is `true`.

`io_stdin_eof(): bool`

`true` once `io_read_stdin_line` has reached the end of standard input or failed to read. It is `false` before the first read.

An empty string alone does not mean the input has ended, because an empty line also reads as `""`. Test `io_stdin_eof()` after each read. A last line without a newline comes back together with `io_stdin_eof()` already `true`, so use the line before leaving the loop when it is not empty.

### In-memory cache

One table of string keys and string values, shared by the whole process. Every thread sees the same table, and the functions are safe to call from several threads at once. Nothing is written to disk.

`io_kv_set(key: string, val: string): void`

Stores `val` under `key`, replacing an earlier value. The table holds 256 keys. When it is full, a call with a new key does nothing and nothing reports it. Replacing the value of a key that is already there always works.

`io_kv_get(key: string, fallback: string): string`

The value stored under `key`, or `fallback` when there is none.

`io_kv_clear_prefix(prefix: string): void`

Removes every entry whose key starts with `prefix`. An empty prefix removes them all.

### String helpers

These six run in the interpreter as well as in a native build. Positions are in bytes in a native build. The string methods `s.trim()`, `s.lower()`, `s.upper()` and `s.slice(lo, hi)` do the same work without an import. [Strings](/docs/tour/strings) teaches them.

`str_trim(s: string): string`

`s` without the spaces, tabs and newlines at its two ends.

`str_lower(s: string): string`

`s` with its letters in lower case.

`str_upper(s: string): string`

`s` with its letters in upper case.

`str_slice(s: string, start: i32, end: i32): string`

The part of `s` from `start` up to but not including `end`. Unlike `s[start..end]`, it never stops the program on a bad range. A negative `start` is taken as `0`. An `end` that is negative or past the end of `s` is taken as the length of `s`, so `str_slice(s, 3, -1)` is everything from position 3. When `start` is at or past `end`, the result is `""`.

`str_split_len(s: string, sep: string): i32`

The number of parts `s` falls into when cut at every `sep`. A string with no `sep` in it is one part. Two separators side by side have an empty part between them, which counts. An empty `s` has `0` parts. An empty `sep` cuts between every character.

`str_split_at(s: string, sep: string, idx: i32): string`

Part `idx` of the same cut, counted from `0`. It returns `""` when `idx` is negative or past the last part, and when `s` is empty.

There is no function that returns all the parts at once, because a function cannot return a slice. Loop from `0` to `str_split_len`. Each call cuts the string again, so for a long string with many parts, walk the bytes instead.

### Parsing and encoding

`str_parse_i64(s: string, fallback: i64): i64`

The integer written in `s`. Space around the number is ignored. A leading `+` or `-`, `_` between digits and a `0x` prefix for hexadecimal are accepted. It returns `fallback` when `s` is not an integer: empty, a number with a fraction, or digits followed by anything else.

A number too large for an `i64` is not refused. It comes back as some other number, so check the length of untrusted input first.

The method `s.parse_i64(fallback)` is the same function.

`url_encode(s: string): string`

`s` with every byte percent-encoded except ASCII letters, digits, `-`, `_`, `.` and `~`. A space becomes `%20`, not `+`. A `/` becomes `%2F`, so encode the parts of a path one at a time. The hexadecimal digits are upper case.

### String builder

One growing buffer per thread, for joining many pieces without building a new string at each step.

`str_buf_reset(): void`

Empties the buffer. Call it before starting a new string.

`str_buf_push(s: string): void`

Adds `s` to the end of the buffer.

`str_buf_finish(): string`

The content of the buffer as a string. It does not empty the buffer: a second call returns the same text, and pushing more adds to it. It returns `""` when nothing has been pushed on this thread.

There is one buffer per thread, not one per caller. A function that uses the builder must not call another function that uses it before it has called `str_buf_finish`.

### Running a program

`io_exec(binary: string, args_nl: string, timeout_ms: i32): i32`

Runs the program `binary` and waits for it. No shell is involved, so nothing in the arguments is expanded or split.

- `binary` is the program. Give its full path, such as `/bin/echo`. A bare name is not looked up reliably: in a run of several calls with bare names, the later ones return `-1`.
- `args_nl` holds the arguments, one per line, separated by `\n`. An argument may contain spaces. Empty lines are skipped, so an empty argument cannot be passed. `""` means no arguments.
- `timeout_ms` is how long to wait for the program to end after it has closed its standard output. Zero or less means 15 seconds.

The program's standard output is collected in full before the wait begins, and `io_exec_stdout()` returns it afterwards. Its standard error goes to the same place as this program's.

It returns the program's exit status. It returns `-1` when `binary` is empty, when the program could not be started, and when the wait failed or timed out. After `-1` the collected output is gone.

The timeout does not cut a program short while it still holds its standard output open. A program that writes nothing and sleeps for a minute is waited on for a minute.

`io_exec_stdout(): string`

Everything the program of the last `io_exec` on this thread wrote to standard output, including its final newline. It returns `""` before the first `io_exec` and after one that returned `-1`.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/io";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/io" as io;`, `io.io_read_file(path)` and `io.read_file(path)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `io_read_file` | `read_file` |
| `io_write_file` | `write_file` |
| `io_file_exists` | `file_exists` |
| `io_delete_file` | `delete_file` |
| `io_env` | `get_env` |
| `io_kv_set` | `kv_set` |
| `io_kv_get` | `kv_get` |
| `io_kv_clear_prefix` | `kv_clear_prefix` |
| `io_args_len` | `args_len` |
| `io_arg` | `arg_at` |
| `io_read_stdin_line` | `read_stdin_line` |
| `io_stdin_eof` | `stdin_eof` |
| `io_exec` | `exec_capture` |
| `io_exec_stdout` | `exec_last_stdout` |

The other functions have one name each: `str_trim`, `str_lower`, `str_upper`, `str_slice`, `str_split_len`, `str_split_at`, `str_parse_i64`, `url_encode`, `str_buf_reset`, `str_buf_push`, `str_buf_finish`.

## Examples

The string helpers. This program runs under `tide run` and in a native build.

```tide
import "std/io";

fn main(): void {
    let line = "  Name , Tide ,, 2026 ";
    println("[" + str_trim(line) + "]");
    println(str_upper("tide"), str_lower("TIDE"));

    let parts = str_split_len(line, ",");
    println(parts);
    for i in 0..parts {
        println(i, "[" + str_trim(str_split_at(line, ",", i)) + "]");
    }
    println("[" + str_split_at(line, ",", 9) + "]");
}
```

```output
[Name , Tide ,, 2026]
TIDE tide
4
0 [Name]
1 [Tide]
2 []
3 [2026]
[]
```

`str_slice` forgives a range that an index expression would refuse.

```tide
import "std/io";

fn main(): void {
    let s = "hello";
    println(str_slice(s, 1, 3));
    println(str_slice(s, 3, -1));
    println(str_slice(s, -4, 99));
    println("[" + str_slice(s, 4, 2) + "]");
}
```

```output
el
lo
hello
[]
```

Writing a file, reading it back and removing it.

```tide check
import "std/io";

fn main(): void {
    let path = "/tmp/tide_io_example.txt";

    println(io_write_file(path, "first line\nsecond line\n"));
    println(io_file_exists(path));

    let text = io_read_file(path);
    println(text.len);
    println(str_split_at(text, "\n", 1));

    println(io_delete_file(path));
    println(io_delete_file(path));
    println(io_read_file(path).len);
    println(io_write_file("/tmp/no/such/dir/file.txt", "x"));
}
```

A native build prints:

```
true
true
23
second line
true
false
0
false
```

Configuration from the environment and the command line.

```tide check
import "std/io";

fn main(): void {
    let port = str_parse_i64(io_env("PORT", "8080"), 8080 as i64);
    println("port:", port);

    println("program:", io_arg(0));
    for i in 1..io_args_len() {
        println("argument", i, io_arg(i));
    }
}
```

Reading standard input to its end, one line at a time.

```tide check
import "std/io";

fn main(): void {
    var count = 0;
    while true {
        let line = io_read_stdin_line();
        if io_stdin_eof() && line.len == 0 {
            break;
        }
        count += 1;
        println(count, str_upper(line));
        if io_stdin_eof() {
            break;
        }
    }
    println(count, "lines");
}
```

Given the two lines `one` and `two`, a native build prints `1 ONE`, `2 TWO` and `2 lines`.

Parsing numbers and encoding a query value.

```tide check
import "std/io";

fn main(): void {
    println(str_parse_i64("42", -1 as i64));
    println(str_parse_i64("  -7 ", -1 as i64));
    println(str_parse_i64("1_000", -1 as i64), str_parse_i64("0x10", -1 as i64));
    println(str_parse_i64("12 apples", -1 as i64));
    println(str_parse_i64("3.5", -1 as i64), str_parse_i64("", -1 as i64));

    println("/search?q=" + url_encode("tide & odin/100%"));
}
```

A native build prints:

```
42
-7
1000 16
-1
-1 -1
/search?q=tide%20%26%20odin%2F100%25
```

Joining pieces with the string builder.

```tide check
import "std/io";

fn csv_row(a: string, b: string, c: string): string {
    str_buf_reset();
    str_buf_push(a);
    str_buf_push(",");
    str_buf_push(b);
    str_buf_push(",");
    str_buf_push(c);
    str_buf_push("\n");
    return str_buf_finish();
}

fn main(): void {
    print(csv_row("id", "name", "year"));
    print(csv_row("1", "tide", "2026"));
    println(str_buf_finish().len);
}
```

A native build prints:

```
id,name,year
1,tide,2026
12
```

The in-memory cache.

```tide check
import "std/io";

fn main(): void {
    io_kv_set("user:1", "ada");
    io_kv_set("user:2", "grace");
    io_kv_set("theme", "dark");
    io_kv_set("user:1", "ada lovelace");

    println(io_kv_get("user:1", "?"));
    println(io_kv_get("user:9", "nobody"));

    io_kv_clear_prefix("user:");
    println(io_kv_get("user:2", "gone"), io_kv_get("theme", "gone"));
}
```

A native build prints:

```
ada lovelace
nobody
gone dark
```

Running another program and reading what it printed.

```tide check
import "std/io";

fn main(): void {
    let code = io_exec("/bin/echo", "hello\nwide world", 0);
    println(code);
    print(io_exec_stdout());

    let failed = io_exec("/bin/sh", "-c\nexit 3", 0);
    println(failed, io_exec_stdout().len);

    println(io_exec("/no/such/program", "", 0));
}
```

A native build prints:

```
0
hello wide world
3 0
-1
```
