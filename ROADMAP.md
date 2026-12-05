# Tide Roadmap & Completion Tracker

A live checklist of what is built, verified, and remaining in Tide.

---

## Completed (v1.1 Language-Complete Core + Odin Stdlib Interop)

- [x] **Formal Specification** (`SPEC.md`) — v1.1 EBNF grammar, `INV-1`–`INV-5`, Odin lowering contract
- [x] **Lexer & Recursive Descent Parser** (`src/lexer.ts`, `src/parser.ts`) — TypeScript-inspired syntax, spans, comments, hex/binary/float/char/string/array literals
- [x] **Type & Value System** (`src/ast.ts`, `src/verifier.ts`)
  - [x] Primitives: `int`, `i8`..`i64`, `u8`..`u64`, `f32`, `f64`, `bool`, `string`, `void`
  - [x] Value composites: `struct`, `enum`, tagged `union`, fixed-size arrays `[N]T`, pure C function pointers `fn(T1, T2): R`, `type` aliases, top-level `const`
  - [x] String byte indexing (`s[i]` → `u8`), zero-copy string views (`s[lo..hi]` → `string`), char literals (`'a'`, `'\n'`)
  - [x] Explicit casts (`expr as T`) and full arithmetic/bitwise compound assignments (`+=`..`>>=`)
- [x] **Compile-Time Memory Safety TCB (`INV-1`–`INV-5`)**
  - [x] Second-class references (`&T`, `&mut T`) — no escaping pointers, arenas, or slices in structs/unions/returns
  - [x] Immutability by default (`let`, `const`, value params, `&T`, `match` bindings)
  - [x] Aliasing XOR Mutability (single-writer call-frame borrow check)
  - [x] Scoped `arena` blocks (`arena name(size) { ... }`), `&mut Arena` parameters (`mem.Allocator`), `alloc(arena, T, n)`, and stack-array sub-slice escape analysis (`s[lo..hi]`)
  - [x] Exhaustive `match` on unions, enums, and primitives; definite initialization; return-path checking; `defer` LIFO control-flow rules
- [x] **Odin Backend & Native Builds** (`src/emitter.ts`, `src/cli.ts`)
  - [x] Deterministic `.odin` emission with auto-imports (`core:mem`, `core:fmt`, `core:*`)
  - [x] Native binary compilation (`--build`) and live `odin check` (`--check`)
- [x] **Odin Standard Library Interop**
  - [x] Zero-overhead `extern "<odin_pkg>" function name(...): R as alias;` syntax
  - [x] Built-in `std/` resolution (`import "std/math";`, `import "std/strings";`, `import "std/os";`)
  - [x] C FFI declarations (`extern function ...;` → `foreign { proc "c" ... }`)
- [x] **Multi-File Modules** (`src/loader.ts`) — `import "path.tide";`, topological merge, cycle detection
- [x] **Reference AST Interpreter & Verification Suite** (`src/interpreter.ts`, `tests/compiler.test.ts`)
  - [x] `--run` direct execution with LIFO `defer`, bounds checks, and arena lifetime checks
  - [x] Live `odin check` oracle + differential native binary testing + 400 property-based fuzz cases

---

## Remaining (Path to Daily-Driver v1.1+)

### P1 — Ergonomics & Scale
- [x] **Module Namespacing**: `import "math.tide" as math;` prevents symbol collisions across modules
- [x] **Rich Multi-Error Diagnostics**: Source-line snippets with line numbers, `^` carets, and multi-error collection per pass (`src/diagnostics.ts`, `MultiVerificationError`)
- [x] **`pub` Visibility & `tide` CLI**: Opt-in `pub` module encapsulation + `tide build|run|check|emit` CLI installed at `~/.local/bin/tide`
- [ ] **Expanded `std/` Wrappers**: `std/time`, `std/io` (safe arena-backed file reading), `std/cli` (safe CLI `args` access)

### P2 — Verification Hardening
- [x] **Differential Fuzzing**: Randomized programs executed through *both* the reference interpreter and compiled native Odin binaries (`tests/compiler.test.ts`)
- [ ] **Full 200-AST `odin check` Sweep**: Run `odin check` on all 200 generated valid fuzz programs in CI

### P3 — Ecosystem & Tooling (Optional)
- [ ] **Editor Support**: TextMate syntax grammar + minimal LSP (diagnostics & go-to-definition)
- [ ] **Self-Hosting Exploration**: Port the compiler frontend to Tide or Odin
