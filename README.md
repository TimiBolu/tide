<p align="center">
  <img src="assets/logo.svg" alt="Tide Logo" width="88" height="88" />
</p>

<h1 align="center">Tide</h1>

<p align="center">
  A minimalist, compile-time memory-safe systems language with TypeScript ergonomics, explicit arenas, native JSON, capability-sandboxed packages, and <strong>Odin</strong> as its native backend.
</p>

<p align="center">
  <a href="https://github.com/TimiBolu/tide/actions/workflows/ci.yml">
    <img src="https://github.com/TimiBolu/tide/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
</p>

---

- **Zero hidden allocations or GC** — heap memory exists only inside explicit lexical `arena` blocks
- **Memory safety without lifetime annotations** — enforced in a linear O(N) pass via second-class references (`&T`, `&mut T`), single-writer borrowing, and integer scope-depth escape analysis
- **TypeScript-like ergonomics** — `let`/`var` type inference, `for (let item of seq)`, string interpolation, field/index borrows (`&mut a.b[i]`), native `json { ... }` / `json(val)` / `json_parse(T, str)` backed by Odin's `core:encoding/json`
- **Built-in zero-dependency test runner** — native `test "description" { ... }` blocks and `assert(cond, msg?)` run via `tide test`
- **Capability-sandboxed package manager** — content-addressed SHA-256 global store (`~/.tide/store`), zero install scripts, and compile-time capability enforcement (`pure` by default; explicit `allow: ["io", "net", "os", "ffi"]`) via `tide init`, `tide add`, `tide install`, and `tide audit`
- **Direct Odin standard library access** — bind any Odin `core:*` or `vendor:*` procedure in one line with zero wrapper overhead
- **First-class editor tooling** — JSON-RPC 2.0 Language Server (`tide-lsp`) with Zed and VS Code support

---

## Quickstart

### Prerequisites
- [Bun](https://bun.sh) (compiler host & test runner)
- [Odin](https://odin-lang.org) (native compilation target; auto-detected in `PATH` or `~/.local/bin/odin`)

### CLI Commands

```bash
# Build a standalone native executable via Odin
tide build examples/server/main.tide -o /tmp/tide_server
tide build examples/calc_engine.tide -o /tmp/tide_calc

# Run directly in Tide's reference AST interpreter
tide run examples/calc_engine.tide

# Run native `test "..."` blocks (*_test.tide auto-discovery)
tide test examples

# Verify safety invariants & run live 'odin check'
tide check examples/systems.tide

# Emit generated Odin source
tide emit examples/game.tide

# Package manager (content-addressed + compile-time capability sandbox)
tide init my-app
tide add ./path/to/pkg --allow io
tide audit

# Format Tide source & start Language Server (stdio JSON-RPC 2.0)
tide fmt examples/game.tide --write
tide lsp

# Run the full compiler, LSP, and package manager test suite
bun test
```

*(You can also run `bun run src/cli.ts ...` directly without installing the `tide` shim.)*

---

## Native JSON, Arenas & Built-in Tests

```ts
import "std/http";

function handle_health(req: i32): void {
    res_json(req, 200, json {
        status: "ok",
        server: "tide",
        uptime_ms: http_uptime_ms(),
    });
}
```

```ts
import "std/math";

test "for..of and arena allocation" {
    arena scratch(1024) {
        var nums = alloc(scratch, i32, 4);
        nums[0] = 10;
        nums[1] = 20;
        nums[2] = 30;
        nums[3] = 40;
        var sum = 0;
        for (let n of nums) {
            sum += n;
        }
        assert(sum == 100, "expected sum to equal 100");
        assert(math_clamp_i32(sum, 0, 50) == 50);
    }
}
```

See [examples/server/main.tide](examples/server/main.tide) for a full 10-endpoint persistent REST API server compiling to a ~540 KB native binary (~0.05–0.15ms per request), [examples/calc_engine.tide](examples/calc_engine.tide) for a zero-GC tokenizer + recursive-descent expression evaluator, and [examples/stdlib_test.tide](examples/stdlib_test.tide) for native Tide tests.

---

## Project Layout

- `SPEC.md` — Formal EBNF grammar, static safety invariants (`INV-1`–`INV-5`), and Odin lowering contract
- `ROADMAP.md` — Live completion checklist
- `src/` — Lexer, parser, multi-file loader, static safety verifier (TCB), Odin emitter, reference interpreter, package manager (`src/pkg.ts`), formatter, diagnostics, CLI, and LSP server (`src/lsp.ts`)
- `std/` — Tide standard library modules (`std/math`, `std/strings`, `std/os`, `std/net`, `std/http`, `std/text`, `std/io`)
- `runtime/` — Low-level Odin runtime packages (`runtime/tidehttp`, `runtime/tidenet`, `runtime/tideio`)
- `editors/` — Zed extension (`editors/zed/`) and VS Code TextMate grammar (`editors/vscode/`)
- `examples/` — Sample programs (`game.tide`, `systems.tide`, `calc_engine.tide`, `stdlib.tide`, `stdlib_test.tide`, `app/`, `server/`)
- `tests/` — Invariant tests, 400-case property-based fuzzer, live `odin check` oracle, native binary differential tests, LSP protocol tests, and package manager sandbox tests
