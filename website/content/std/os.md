# std/os

`std/os` binds five procedures of Odin's `core:os`: one that ends the process, three that ask what a path is, and one that writes a file from bytes.

```tide fragment
import "std/os";
```

A dependency that imports `std/os` needs the `os` capability in the project's `tide.json`. Code in the project itself needs nothing. [Packages](/docs/tour/packages) shows where `allow` is written.

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

For reading and writing text files see [std/io](/docs/std/io). For positional reads and writes see [std/fs](/docs/std/fs).

## Functions

### Ending the process

`os_exit(code: int): void`

Ends the process at once with exit status `code`. It does not return. Statements registered with `defer` do not run.

Odin knows the call does not return and refuses a build in which another statement follows it in the same block. The error is `Statements after a diverging procedure call are never executed`. Make `os_exit` the last statement of its block.

### Asking about a path

`os_exists(path: string): bool`

`true` when `path` names something that exists, a file or a directory. `false` otherwise.

`os_is_file(path: string): bool`

`true` when `path` names a regular file. `false` for a directory and for a path that does not exist.

`os_is_dir(path: string): bool`

`true` when `path` names a directory. `false` for a file and for a path that does not exist.

None of the three reports why a path could not be examined. A path the process may not look at reads as `false`.

### Writing a file

`os_write_file(name: string, data: u8[]): bool`

Writes the bytes of `data` to the file `name`. The file is created when it is missing and replaced when it exists. It returns `true` when all the bytes were written and `false` otherwise, for example when the directory does not exist.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/os";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/os" as os;`, `os.os_exit(1)` and `os.exit(1)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `os_exit` | `exit` |
| `os_exists` | `exists` |
| `os_is_file` | `is_file` |
| `os_is_dir` | `is_dir` |
| `os_write_file` | `write_entire_file` |

## Examples

Checking the arguments and leaving with a status.

```tide check
import "std/os";
import "std/io";

fn main(): void {
    if io_args_len() < 2 {
        println("usage: tool <path>");
        os_exit(2);
    }
    let path = io_arg(1);
    if os_is_dir(path) {
        println(path, "is a directory");
    } else if os_is_file(path) {
        println(path, "is a file");
    } else {
        println(path, "does not exist");
        os_exit(1);
    }
}
```

Run with no argument, a native build prints the usage line and the shell sees status `2`.

Writing bytes from an arena. [Arenas](/docs/tour/arenas) teaches `alloc`.

```tide check
import "std/os";

fn main(): void {
    arena scratch(1024) {
        var bytes = alloc(scratch, u8, 4);
        bytes[0] = 'T';
        bytes[1] = 'I';
        bytes[2] = 'D';
        bytes[3] = 'E';

        let path = "/tmp/tide_os_example.bin";
        println(os_exists(path));
        println(os_write_file(path, bytes));
        println(os_exists(path), os_is_file(path), os_is_dir(path));
        println(os_write_file("/tmp/no/such/dir/file.bin", bytes));
    }
}
```

On a machine where the file is not there yet, a native build prints:

```
false
true
true true false
false
```
