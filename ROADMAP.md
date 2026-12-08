# Tide Roadmap

Version 0.1. This file lists what exists in the repository and what does not. Each done item names the file or directory that holds it.

---

## Done

### Language

- [x] **Specification** (`SPEC.md`): grammar, type rules, memory model, invariants `INV-1` to `INV-5` as enforced, Odin lowering
- [x] **Lexer and parser** (`src/lexer.ts`, `src/parser.ts`): spans, comments, decimal, hex and binary integers, floats, characters, strings, raw strings
- [x] **Primitive and value types** (`src/ast.ts`): `int`, `i8`..`i64`, `u8`..`u64`, `f32`, `f64`, `bool`, `string`, `Json`; `struct`, `enum`, tagged `union`, `[N]T`, `fn(...)` pointers, `type` aliases, `const`
- [x] **`fn` declarations, inferred `let`/`var`, optional parentheses** on `if`, `while`, `for`, `match`
- [x] **Struct field defaults, zero defaults, embedding** (`use Base;`)
- [x] **Methods** (`impl Type`) with `&self`, `&mut self` and `self` receivers
- [x] **Traits and bounded generics** (`src/monomorph.ts`): generic structs, unions, aliases and functions, `impl<T>`, `T: A + B` bounds, call-site inference
- [x] **`Option<T>` and `Result<T, E>`** (`std/result.tide`), `?` propagation, `??` fallback
- [x] **`match`** statements and expressions, multi-pattern arms, guards
- [x] **Loops**: C-style `for`, `for i in a..b`, `for ... of` over slices, arrays, lists, maps and strings
- [x] **Lambdas** without capture, lifted to top-level functions
- [x] **Strings**: interpolation, raw strings, tagged templates, `@embed`, built-in string methods
- [x] **JSON**: `json(...)`, `json { }`, `json_parse<T>`, `json_try_parse<T>`, the `Json` type (`runtime/tidejson`, `std/json_dyn.tide`)
- [x] **`defer`**, casts with `as`, compound assignment

### Memory and safety

- [x] **Verifier** (`src/verifier.ts`): second-class references, immutability by default, per-call aliasing check, scope-depth escape check, exhaustive `match`, return-path check, `defer` control-flow rules
- [x] **Arenas**: `arena name(size) { }`, `&mut Arena` parameters, `alloc`
- [x] **Pools**: `pool name { }` backed by `runtime/tidepool`
- [x] **`List<T>` and `Map<K, V>`** allocated from an arena or pool
- [x] **Scratch-region string memory** (`src/scratch.ts`, `runtime/tidestr`): run-time strings in a per-thread scratch region that loops mark and release
- [x] **Diagnostics** (`src/diagnostics.ts`): source snippets, carets, several errors per run

### Concurrency

- [x] **Isolates**: `isolate`, `Handle<T>`, `spawn`, `send`, `after`, `init`, `on`, `on_timer`, lowered to the bundled Tina runtime (`runtime/tina`, `examples/isolates.tide`)
- [x] **`parallel for` and `parallel { task ... }`** on OS threads (`examples/parallel_compute.tide`)

### Compiler and tools

- [x] **Odin backend** (`src/emitter.ts`): one-file emission, unreachable declarations dropped, imports only for what is used
- [x] **Native builds** (`tide build`, `--release`, `--target`), `tide check` with `odin check`, `tide emit`
- [x] **Reference interpreter** (`src/interpreter.ts`, `tide run`): a test oracle for the compiler, not a way to run programs; see below
- [x] **Modules** (`src/loader.ts`): `import`, `import ... as`, `pub`, cycle detection, `std/` resolution
- [x] **Odin and C interop**: `extern "<pkg>" fn ... as name;`, `extern fn ...;`
- [x] **Test runner** (`tide test`, `tide test --native`, `-t` filter): `test "..." { }` blocks in `*_test.tide` files
- [x] **Formatter** (`src/formatter.ts`, `tide fmt`)
- [x] **Language server** (`src/lsp.ts`, `tide lsp`): diagnostics, hover, go-to-definition, document symbols, signature help, completion, semantic tokens, formatting; protocol tests in `tests/lsp.test.ts`
- [x] **Editor support** (`editors/`): Zed extension (`editors/zed`), VS Code TextMate grammar (`editors/vscode/syntaxes/tide.tmLanguage.json`)
- [x] **Package manager** (`src/pkg.ts`, `tide init`, `add`, `install`, `audit`): content-addressed store, lockfile, Git and GitHub sources with subdirectories, per-package capabilities (`io`, `net`, `os`, `ffi`); tests in `tests/pkg.test.ts`
- [x] **Docker image** (`Dockerfile`, `.github/workflows/docker.yml`): `linux/amd64` and `linux/arm64`, published to `ghcr.io/timibolu/tide`
- [x] **Compiler test suite** (`tests/compiler.test.ts`): invariant tests, 200 generated valid programs, 200 generated violations, differential runs of interpreter against native binary

### Libraries

- [x] **Standard library** (`std/`): `math`, `strings`, `text`, `bytes`, `result`, `time`, `io` (files, environment, command-line arguments, stdin), `fs`, `os`, `net`, `crypto`, `json_dyn`, `http`, `http_client`, `tina`
- [x] **HTTP server and client** (`std/http.tide`, `std/http_client.tide`, `runtime/tidehttp`, `runtime/tideclient`, `examples/server`)
- [x] **NATS and JetStream client** (`packages/nats`), written in Tide, with tests in `packages/nats/tests`

### Project

- [x] **License**: MIT (`LICENSE`)
- [x] **Website** (`website/`), deployed to tidelang.org (`.pubp/github.json`)
- [x] **CI workflow** (`.github/workflows/ci.yml`): runs `bun test` and `tide test examples`. It does not install Odin; see below

---

## Not done

### Distribution

- [ ] **A compiler binary that does not need Bun.** The `tide` command is a shell script that runs `bun src/cli.ts`, on a developer machine and in the Docker image alike
- [ ] **Self-hosting.** The compiler is TypeScript. No part of it is written in Tide

### Verification

- [ ] **CI that runs the Odin-backed tests.** The CI job installs only Bun. Without Odin, the `odin check` oracle and the native-binary differential tests in `tests/compiler.test.ts` return early and count as passing, and `tide test examples` runs on the interpreter instead of native code
- [ ] **Bring the interpreter level with the compiler, or narrow what it claims.** The interpreter lags the compiler: three of the five `packages/nats` tests fail under it and pass natively, and it evaluates `??` on `Option` and `Result` to the fallback. `tide run` and the default mode of `tide test` use it
- [ ] **`odin check` on the generated fuzz programs.** The 200 generated valid programs are verified and emitted but are not passed to `odin check`
- [ ] **Close the checking gaps listed in `SPEC.md` section 9.** The ones that affect safety claims:
  - references passed to a function can carry a stack view out of its block (INV-4)
  - slice views and loops over a `List` are not invalidated by `push` (INV-4)
  - `parallel for` checks assignments only; calls with `&mut`, list and map methods, and `Map` iterables are unchecked (INV-3)
  - method calls are not checked for aliasing (INV-3)
  - a guarded enum arm counts as exhaustive (INV-5)
  - strings in isolate messages are carried by pointer into the sender's scratch, and the receiver's use of them is not checked
  - recursion that builds strings without a loop never releases scratch
  - `impl Trait for Type` is checked by method name only
- [ ] **Fix the defects listed in `SPEC.md` section 9.6**: the compiler crash on an error inside a `for ... of` over a `Map`, methods and `task` calls across `import ... as`, `?` and match expressions in conditions, lambdas inside interpolation, `??` on `Option` in the interpreter

### Housekeeping

- [ ] **One version number.** `package.json` and the website say 0.1. `tide --version` prints 1.3.0 (`src/cli.ts`)
