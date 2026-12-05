# Tide

**Tide** is a minimalist, compile-time memory-safe systems programming language with TypeScript-inspired syntax, C's philosophy of explicit cost, native JSON support, and **Odin** as its compilation target.

- **Zero hidden allocations or GC** — heap memory exists only inside explicit lexical `arena` blocks
- **Memory safety without lifetime annotations** — enforced in a linear $O(N)$ pass via second-class references (`&T`, `&mut T`), single-writer borrowing, and integer scope-depth escape analysis
- **TypeScript-like ergonomics** — `let`/`var` type inference, field/index borrows (`&mut a.b[i]`), native `json { ... }` / `json(val)` / `json_parse(T, str)` backed by Odin's `core:encoding/json`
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

# Verify safety invariants & run live 'odin check'
tide check examples/systems.tide

# Emit generated Odin source
tide emit examples/game.tide

# Start Tide Language Server (stdio JSON-RPC 2.0)
tide lsp

# Run the full verification & live Odin differential test suite (56 tests)
bun test
```

*(You can also run `bun run src/cli.ts ...` directly without installing the `tide` shim.)*

---

## Native JSON & Backend Example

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

See [examples/server/main.tide](examples/server/main.tide) for a full 10-endpoint REST API server compiling to a ~540 KB native binary (~0.05–0.15ms per request), and [examples/calc_engine.tide](examples/calc_engine.tide) for a zero-GC tokenizer + recursive-descent expression evaluator.

---

## Project Layout

- `SPEC.md` — Formal EBNF grammar, static safety invariants (`INV-1`–`INV-5`), and Odin lowering contract
- `ROADMAP.md` — Live completion checklist
- `src/` — Lexer, parser, multi-file loader, static safety verifier (TCB), Odin emitter, reference interpreter, diagnostics, CLI, and LSP server (`src/lsp.ts`)
- `std/` — Tide standard library modules (`std/math`, `std/strings`, `std/os`, `std/net`, `std/http`, `std/text`)
- `runtime/` — Low-level Odin runtime packages (`runtime/tidehttp`, `runtime/tidenet`)
- `editors/` — Zed extension (`editors/zed/`) and VS Code TextMate grammar (`editors/vscode/`)
- `examples/` — Sample programs (`game.tide`, `systems.tide`, `calc_engine.tide`, `stdlib.tide`, `app/`, `server/`)
- `tests/` — Invariant tests, 400-case property-based fuzzer, live `odin check` oracle, native binary differential tests, and LSP protocol tests
