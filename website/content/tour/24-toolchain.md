# The toolchain

Everything Tide does is behind one command, `tide`. This chapter goes through each of its subcommands and flags and shows what each prints, then the formatter, the language server and the editor extensions, and building in Docker.

## One command

```sh
tide --help
```

```
Tide Compiler & Package Manager v0.1.0

Usage:
  tide init  [name] [--lib]                    Scaffold a new Tide project (tide.json + src/)
  tide add   <spec> [--as name] [--allow ...]  Add package (pure by default; --allow io,net,os,ffi)
  tide install                                 Install & SHA-256 verify packages from tide.json
  tide audit                                   Audit dependency integrity & static capabilities
  tide build [file.tide] [-o <binary>] [--release] [--timings]  Compile to native binary via Odin
  tide run   [file.tide]                  Verify & run in reference interpreter
  tide test  [path]                       Run native `test "..."` blocks (*_test.tide)
  tide check [file.tide]                  Verify safety invariants & run 'odin check'
  tide emit  [file.tide] [-o <out.odin>]  Emit generated Odin source
  tide fmt   <file.tide> [--write]        Format Tide source code
  tide lsp                                Start Tide Language Server (JSON-RPC / stdio)
  tide --version | --help
```

`tide --help`, `tide -h` and `tide help` print this and succeed. `tide` with no arguments prints it and fails.

```sh
tide --version
```

```
tide 0.1.0
```

`tide -v` and `tide version` print the same line.

The commands fall into four groups.

| Group | Commands |
| --- | --- |
| Compile and run | `run`, `build`, `check`, `emit` |
| Test | `test` |
| Source | `fmt`, `lsp` |
| Packages | `init`, `add`, `install`, `audit` |

The examples in this chapter use one small file, `hello.tide`.

```tide
fn main(): void {
    println("Hello, Tide");
}
```

```output
Hello, Tide
```

## What every compile command does first

`run`, `build`, `check` and `emit` all begin the same way. They take the file through the front of the compiler:

1. Load the file and every file it [imports](/docs/tour/modules).
2. Expand [generics](/docs/tour/generics) into concrete copies.
3. Verify: types, names and the [five invariants](/docs/tour/the-five-invariants).
4. Write the Odin.

A program with an error stops at the step that finds it. The four commands differ only in what they do after step 4.

Each takes one file. Inside a [project](/docs/tour/packages), the file may be left out, and the `entry` of `tide.json` is used.

## `tide run`

`tide run` runs the program in the interpreter. It needs no Odin and no build.

```sh
tide run hello.tide
```

```
Hello, Tide
```

The interpreter reads the verified program and carries it out directly. It is the quick way to try something.

It is a reference, not a second compiler, and it has limits.

- It stops a program after 100,000 steps of work. A long loop ends with `[RUNTIME] Execution exceeded step limit (100000)`.
- It implements a fixed list of [extern](/docs/tour/extern) functions. A program that reads files, opens sockets or asks the time must be built.
- It holds numbers as 64-bit floats, so an integer above 2^53 is rounded.
- It runs [`parallel`](/docs/tour/parallel) blocks and [isolates](/docs/tour/isolates) on one thread.

For anything beyond a small program, build it.

If `main` returns an integer other than zero, `tide run` exits with that status.

## `tide build`

`tide build` makes a native program. It writes the Odin to a temporary file and runs the Odin compiler on it.

```sh
tide build hello.tide -o hello
./hello
```

```
Built native binary: /home/ada/demo/hello
Hello, Tide
```

| Flag | Meaning |
| --- | --- |
| `-o <path>` | Where to write the program. Without it, the name is the file's name without `.tide`, in the current directory. Missing directories in the path are created |
| `--release` | Build optimized |
| `--target <os>/<arch>` | Build for another platform, such as `linux/amd64` |
| `--timings` | Print how long each stage took |

Without `--release`, Odin is asked for no optimization, which builds fastest. With `--release` it is asked to optimize for speed, and Odin's own bounds checks are turned off.

```sh
tide build --release hello.tide -o hello --timings
```

```
Built native binary (release): /home/ada/demo/hello
[timings] frontend=10.01ms (load/parse=2.87ms, monomorph=0.60ms, verify=3.67ms, emit=2.86ms) | odin=1887.65ms
```

The front of the compiler takes milliseconds. Nearly all of a build is Odin.

`--target` is passed to Odin as its `-target`, with the `/` written as `_`. `tide build --release --target linux/amd64 app.tide -o bin/app-linux` builds a Linux program on another system, if the Odin installation can link for that target.

## The build cache

`tide build` keeps every program it builds in `~/.tide/build-cache`, under a key made from the generated Odin and the build flags. If nothing that matters has changed, the next build copies the stored program and does not run Odin.

```sh
tide build hello.tide -o hello
```

```
Built native binary (cached): /home/ada/demo/hello
```

The key is the generated Odin, not the Tide source. Changing a comment, or a function that `main` never reaches, changes no Odin and so hits the cache.

## `tide check`

`tide check` verifies the program and builds nothing you can run. It does two things: Tide's own checks, and then `odin check` on the generated Odin.

```sh
tide check hello.tide
```

```
odin check: PASS
```

Tide's checks come first. When they fail, the errors are printed and Odin is not run.

`odin check` is a second line. It catches what Tide cannot see: an [extern](/docs/tour/extern) whose signature does not match the Odin procedure, for one. When it fails, the output starts `odin check: FAIL` and then shows Odin's own message.

If Odin is not installed, `tide check` still runs Tide's checks and prints `odin check: SKIP ('odin' binary not found)`.

## Reading an error

Here is a file with two mistakes.

```tide reject INV-2
fn main(): void {
    let total = 10;
    total = 20;
    let name: i32 = "tide";
    println(total, name);
}
```

```sh
tide check bad.tide
```

```
error[INV-2]: Cannot mutate immutable binding 'total'
 --> bad.tide:3:5
  |
3 |     total = 20;
  |     ^

error[TYPE]: Variable 'name' declared as 'i32' but initialized with 'string'
 --> bad.tide:4:21
  |
4 |     let name: i32 = "tide";
  |                     ^

error: aborting due to 2 previous errors
```

Each error has four parts.

- `error[INV-2]` is the code. It says which kind of rule was broken.
- The sentence after it says what is wrong, naming the variable or type.
- `--> bad.tide:3:5` is the file, the line and the column.
- The source line follows, with `^` under the column.

The verifier does not stop at the first mistake. It reports one error for each top-level statement of a function body that has one, and then counts them. The lexer and the parser do stop at their first error, since nothing after it can be trusted.

The exit status is 1 whenever there is an error. `run`, `build`, `check` and `emit` all print errors in this form. [Tide at a glance](/docs/tour/cheat-sheet) lists every code.

An error that happens while the interpreter is running a program has no source line. It carries the tag `[RUNTIME]`.

```
error[ERROR]: [RUNTIME] Array index 5 out of bounds (len 3)
```

## `tide emit`

`tide emit` prints the generated Odin and stops.

```sh
tide emit hello.tide
```

```
package main

import "core:fmt"

main :: proc() {
    fmt.println("Hello, Tide")
}
```

With `-o` it writes the Odin to a file.

```sh
tide emit hello.tide -o out/hello.odin
```

```
Compiled hello.tide -> out/hello.odin
```

The output is one Odin file, `package main`. Only what `main` can reach is in it. Read it to see what a piece of Tide costs, or to find out what Odin is complaining about.

A file name given with no command at all does the same as `emit`: `tide hello.tide` prints the Odin.

## `tide test`

`tide test` finds [test](/docs/tour/testing) blocks and runs them. Its argument is a file or a directory. With a directory it walks down from there and takes every file whose name ends in `_test.tide`. With no argument it starts in the current directory. It does not look inside `.git`, `node_modules`, `tide_modules` or `target`.

Take a file `math_test.tide`:

```tide check
fn double(n: i32): i32 {
    return n * 2;
}

test "double doubles" {
    assert(double(4) == 8, "double(4)");
}

test "double of zero" {
    assert(double(0) == 0, "double(0)");
}

test "double is wrong on purpose" {
    assert(double(1) == 3, "double(1) should be 3");
}
```

```sh
tide test .
```

```

math_test.tide:
  ✓ double doubles [3.84ms]
  ✓ double of zero [0.09ms]
  ✗ double is wrong on purpose [0.24ms]
      [RUNTIME] Assertion failed: double(1) should be 3

2 pass, 1 fail (1 file) [13.27ms]
```

Each file is named, then each test with a mark and its time. A failed test shows the message of the `assert` that failed. The run goes on to the next test. The last line counts passes, failures and files.

The exit status is 1 if any test failed and 0 otherwise.

| Flag | Meaning |
| --- | --- |
| `-t <text>`, `--filter <text>` | Run only the tests whose name contains `text`. Letter case is ignored |
| `--native`, `-n` | Build the tests with Odin and run the binary |

```sh
tide test . -t zero
```

```

math_test.tide:
  ✓ double of zero [0.07ms]

1 pass, 0 fail (1 file) [13.22ms]
```

Without `--native` the tests run in the interpreter, with the interpreter's limits. With `--native`, each test file is compiled to a program that runs its tests and reports each result. Use it for tests that read files, call externs, or loop for long.

```sh
tide test math_test.tide --native
```

```

math_test.tide:
  ✓ double doubles [0.00ms]
  ✓ double of zero [0.00ms]
  ✗ double is wrong on purpose [0.02ms]
      double(1) should be 3

2 pass, 1 fail (1 file) [1168.10ms]
```

A test file that does not compile counts as one failure, and its error is printed in the usual form.

```

broken_test.tide:
  ✗ (compile/verify error)
error[TYPE]: Variable 'x' declared as 'i32' but initialized with 'string'
 --> broken_test.tide:2:18
  |
2 |     let x: i32 = "no";
  |                  ^

0 pass, 1 fail (1 file) [8.80ms]
```

When there are no test files under the path, `tide test` prints `No *_test.tide files found.` and succeeds.

## `tide fmt`

`tide fmt` rewrites a file in the standard layout. Without a flag it prints the result and leaves the file alone.

Here is a file written carelessly, `messy.tide`.

```tide
struct Point{x:i32;y:i32;}
fn   add(a:i32,b:i32):i32{
return a+b;
}
fn main():void{
let p=Point{x:1,y:2};
let xs=[1,2,3];
      var total=0;
for (let x of xs){
if (x>=2&&total==0){total+=add(x,p.x);}else{total-=1;}
  }
println( total ) ;   // done
}
```

```output
-3
```

```sh
tide fmt messy.tide
```

```
struct Point {
    x: i32;
    y: i32;
}

fn add(a: i32, b: i32): i32 {
    return a+b;
}

fn main(): void {
    let p = Point { x: 1, y: 2 };
    let xs = [1, 2, 3];
    var total = 0;
    for let x of xs {
        if x >= 2 && total == 0 {
            total += add(x, p.x);
        } else {
            total -= 1;
        }
    }
    println(total); // done
}
```

What it does:

- Indents with four spaces, one level for each open brace.
- Puts each statement of a block on its own line.
- Puts one blank line between top-level declarations and between methods.
- Puts one space after `,` and after `:`, none before `;`, and one before `{`.
- Puts one space around `=`, the compound assignments, `==`, `!=`, `<=`, `>=`, `&&`, `||` and `??`.
- Removes the parentheses around the header of `if`, `while`, `for` and `match`.
- Breaks a struct literal or JSON literal that would pass 100 columns into one field per line.

It leaves the inside of strings, raw strings and comments exactly as written. It does not add spaces around `+`, `-`, `*`, `/`, `<` or `>`, as `a+b` above shows.

`--write`, or `-w`, writes the result back to the file.

```sh
tide fmt messy.tide --write
```

```
Formatted messy.tide
```

The formatter parses the file before it starts, and parses its own output before it finishes. A file with a syntax error is not touched. The error is printed and the status is 1.

```
error[PARSE]: Expected ')' after call arguments
 --> broken.tide:3:1
  |
3 | }
  | ^
```

`tide fmt` takes one file. It checks syntax only, so a file with a type error still formats.

## `tide lsp`

`tide lsp` starts the language server. An editor starts it, not a person: it speaks the Language Server Protocol, JSON-RPC 2.0, on standard input and output, and prints nothing a reader would want.

The installer also puts a second command, `tide-lsp`, beside `tide`. It starts the same server and takes no arguments. Editor settings usually name that one.

What the server gives an editor:

| Feature | What you see |
| --- | --- |
| Diagnostics | The compiler's errors under the code as you type, with their codes: `LEX`, `PARSE`, `TYPE`, `SCOPE`, `INV-1` to `INV-5` |
| Hover | The signature of the function, struct, enum, union, constant or alias under the cursor |
| Go to definition | A jump to where a name is declared, across imported files too |
| Document symbols | An outline of the file |
| Completion | Names in scope, keywords, primitive types and built-ins. Triggered by `.` and `:` as well |
| Signature help | The parameters of the function being called. Triggered by `(` and `,` |
| Formatting | The same layout as `tide fmt` |
| Semantic tokens | Highlighting from the compiler's own reading of the file |

The server checks the whole text of the file each time it changes, so an error appears and goes as you type.

## Editors

The repository carries two editor extensions under `editors/`.

**Zed**, in `editors/zed`. It registers the Tide language for `.tide` files, with highlighting, bracket matching and comment toggling, and it starts `tide-lsp`. To install it, open Zed's command palette, run `zed: install dev extension`, and choose the `editors/zed` directory. The extension looks for `tide-lsp` on your `PATH`. If Zed cannot find it, name it in Zed's `settings.json`:

```json
{
  "lsp": {
    "tide-lsp": {
      "binary": {
        "path": "/home/ada/.local/bin/tide-lsp"
      }
    }
  }
}
```

**VS Code**, in `editors/vscode`. It is a grammar extension: it gives `.tide` files syntax highlighting, comment toggling and bracket matching. It does not start the language server.

Any other editor that speaks the Language Server Protocol can use the server. Tell it to run `tide-lsp` for files ending in `.tide`.

## The package commands

The four package commands are taught in [Packages and capabilities](/docs/tour/packages). In brief:

| Command | What it does | What it prints |
| --- | --- | --- |
| `tide init [name] [--lib]` | Writes `tide.json`, `src/main.tide` or `src/lib.tide`, and `.gitignore` in the current directory | `Initialized Tide project in <dir>` |
| `tide add <source> [--as name] [--allow caps]` | Adds a dependency and installs it | `Added 'name' (pure) [sha256-...]` |
| `tide install` | Fetches every dependency and checks its hash against `tide.lock` | `Installed 1 package(s): name` |
| `tide audit` | Reports each dependency's integrity and capabilities | A table, one row for each dependency |

## Flags that are not there

A flag the command does not know is an error. The usage text follows it.

```sh
tide run hello.tide --fast
```

```
Unknown flag: --fast
```

A file that does not exist is reported by the loader.

```
error[ERROR]: [LOAD] Imported file not found: '/home/ada/demo/nope.tide'
```

## Where things are kept

| Path | What is there |
| --- | --- |
| `~/.tide/src` | The compiler, when installed with the install script |
| `~/.local/bin/tide`, `~/.local/bin/tide-lsp` | The two commands |
| `~/.tide/build-cache` | Programs that `tide build` has built |
| `~/.tide/store` | Packages, each under the hash of its files |
| `tide_modules/` in a project | Links into the store |

`tide build` and `tide check` need the `odin` command. They look for it on the `PATH` and then at `~/.local/bin/odin`. `run`, `emit`, `fmt`, `lsp` and `test` without `--native` need only Bun.

## Building in Docker

The repository has a `Dockerfile` at its root. It builds an image that holds the whole toolchain: Bun, a prebuilt Odin, `clang` and `lld` for linking, `git` for fetching packages, and the `tide` and `tide-lsp` commands. A workflow in the repository publishes it for `linux/amd64` and `linux/arm64` as `ghcr.io/timibolu/tide:latest`.

With the image, a machine needs neither Tide nor Odin to build a Tide program. The usual shape is a build in two stages. The first stage compiles. The second holds only the program.

```dockerfile
FROM ghcr.io/timibolu/tide:latest AS builder
WORKDIR /src
COPY tide.json tide.lock ./
RUN tide install
COPY src/ ./src/
RUN tide build --release src/main.tide -o /out/app

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4 tzdata \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /out/app /app/app
ENTRYPOINT ["/app/app"]
```

Read it one stage at a time.

- The manifest and the lock file are copied first, and `tide install` runs before the source is copied. Docker keeps that layer, so dependencies are fetched again only when one of the two files changes.
- `tide build --release` writes the program to `/out/app`.
- The second stage starts from a small Debian image, adds the libraries a Tide program may need at run time, and copies the one file across.

The final image has no compiler in it.

To use the toolchain image directly, mount the project at `/workspace`, the image's working directory.

```sh
docker run --rm -v "$PWD":/workspace ghcr.io/timibolu/tide:latest tide check src/main.tide
```

To build the toolchain image yourself, run this at the root of the repository.

```sh
docker build -t tide .
```

## What to remember

- `tide run file.tide` runs in the interpreter. Quick, and limited.
- `tide build file.tide -o name` makes a native program. `--release` optimizes, `--target` cross-compiles, `--timings` shows the stages.
- `tide check file.tide` runs Tide's checks and then `odin check`.
- `tide emit file.tide` prints the generated Odin. `-o` writes it to a file.
- `tide test [path]` runs the tests of every `*_test.tide`. `-t` filters by name. `--native` builds them.
- `tide fmt file.tide` prints the formatted file. `--write` changes it.
- `tide lsp`, or `tide-lsp`, is the language server for editors.
- `tide init`, `add`, `install` and `audit` manage packages.
- Inside a project the file argument can be left out.
- An error has a code, a message, a place and the source line.
