<p align="center">
  <img src="assets/logo.svg" alt="Tide Logo" width="88" height="88" />
</p>

<h1 align="center">Tide</h1>

<p align="center">
  A zero-GC, compile-time memory-safe systems language targeting <strong>Odin</strong>. Explicit arenas and reclaimable pools, traits, generics, isolates, native JSON, and capability-sandboxed packages.
</p>

<p align="center">
  <a href="https://tidelang.org">tidelang.org</a>
  &middot;
  <a href="https://github.com/TimiBolu/tide/actions/workflows/ci.yml">
    <img src="https://github.com/TimiBolu/tide/actions/workflows/ci.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/TimiBolu/tide/actions/workflows/docker.yml">
    <img src="https://github.com/TimiBolu/tide/actions/workflows/docker.yml/badge.svg" alt="Docker" />
  </a>
  <a href="https://github.com/sponsors/TimiBolu">
    <img src="https://img.shields.io/badge/Sponsor-Tide-ea4aaa?logo=githubsponsors" alt="Sponsor Tide" />
  </a>
</p>

---

- **No GC, and memory you can see**: collections live only inside explicit lexical `arena` (bump allocator, O(1) bulk teardown) and `pool` (reclaimable allocator) scopes, with arena/pool-backed `List<T>`, `Map<K, V>`, and slices (`T[]`). Strings built at run time live in a per-thread *scratch* region. Each loop gives back the scratch of every pass and keeps the strings still held outside it, so a loop's memory follows what it keeps, not how long it runs. See [Strings](#strings).
- **Memory and data-race safety without lifetime annotations**: enforced in a linear O(N) pass via five static invariants (`INV-1` to `INV-5`): pointer-free value state, second-class borrows (`&T`, `&mut T`), single-writer aliasing freedom, integer scope-depth escape analysis, and exhaustive control flow.
- **Modern systems ergonomics**: `fn`, `let`/`var` type inference, `trait` + bounded generics (`<T: Trait>`), generic `impl<T>`, struct embedding (`use`), inline zero-GC lambdas, tagged unions with multi-pattern (`a | b`) and guarded (`if cond`) `match`, `?` error propagation, `for (i in 0..n)` ranges, tagged templates, and native `Json` / `json { ... }` / `json_parse<T>`.
- **Data-oriented concurrency**: first-class `isolate` actors (typed `Handle<T>` mailboxes and timers, lowered to the bundled **Tina** thread-per-core shard runtime with Grand Arena and Timer Wheel) plus `parallel for` / `parallel { ... }` blocks lowered to native OS threads with compile-time data-race freedom.
- **Capability-sandboxed package manager**: content-addressed SHA-256 global store (`~/.tide/store`), monorepo Git/GitHub subdirectory imports, zero install scripts, and compile-time capability enforcement (`pure` by default; explicit `allow: ["io", "net", "os", "ffi"]`).
- **Built-in tooling**: native `test "..." { ... }` runner (`tide test -t <filter>`), structural formatter (`tide fmt`), JSON-RPC 2.0 Language Server (`tide-lsp`) with Zed and VS Code support, and multi-arch Docker builder images (`ghcr.io/timibolu/tide:latest`).

---

## Quickstart

### Prerequisites
- [Bun](https://bun.sh) (compiler host & test runner)
- [Odin](https://odin-lang.org) (native backend; auto-detected in `PATH` or `~/.local/bin/odin`)

### CLI Commands

```bash
# Build a standalone native executable via Odin (dev or release)
tide build examples/showcase.tide -o /tmp/showcase
tide build --release examples/mini_wal.tide -o /tmp/mini_wal
tide build --release --target linux/amd64 src/main.tide -o bin/app-linux

# Run in the reference interpreter. It exists to check the compiler against:
# the tests run programs both ways and compare. It lags the compiler on newer
# features, so build a program you mean to use.
tide run examples/calc_engine.tide

# Run native `test "..."` blocks (*_test.tide auto-discovery)
tide test examples
tide test examples -t arena

# Verify safety invariants & run live 'odin check'
tide check examples/systems.tide

# Emit generated Odin source
tide emit examples/game.tide

# Package manager (content-addressed + compile-time capability sandbox)
tide init my-app
tide add github:owner/repo/subdir@main --allow net
tide install
tide audit

# Format Tide source & start Language Server (stdio JSON-RPC 2.0)
tide fmt examples/showcase.tide --write
tide lsp

# Run the full compiler, LSP, and package manager test suite
bun test
```

*(You can also run `bun run src/cli.ts ...` directly without installing the `tide` shim.)*

---

## Docker Multi-Stage Builds

Use the official multi-arch builder image (`ghcr.io/timibolu/tide:latest`, `linux/amd64` + `linux/arm64`) to compile Tide services in CI/CD without installing Tide or Odin on the host:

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

---

## Language Taste

```tide
trait Summarizable {
    fn summary(&self): string;
}

struct Service {
    name: string;
    env: string = "prod";
}

impl Summarizable for Service {
    fn summary(&self): string {
        return `${self.name}[${self.env}]`;
    }
}

fn format_card<T: Summarizable>(item: &T): string {
    return `[CARD] ${item.summary()}`;
}

fn fold(xs: i32[], init: i32, f: fn(i32, i32): i32): i32 {
    var acc = init;
    for (let x of xs) {
        acc = f(acc, x);
    }
    return acc;
}

fn main(): void {
    let svc = Service { name: "loggr-api" };
    println(format_card<Service>(&svc));

    pool mem {
        var nums = mem.list(i32, 8);
        for (i in 1..=4) {
            nums.push(i * 10);
        }
        let sum = fold(nums[0..nums.len], 0, fn(a: i32, b: i32): i32 => a + b);

        var hits = mem.map(string, i32, 8);
        hits.set("/health", 3);
        hits.set("/ingest", 12);
        for (let route, count of hits) {
            println("${route}: ${count}");
        }
        println(json { service: svc.name, sum });
    }
}
```

Explore more in [examples/showcase.tide](examples/showcase.tide), [examples/mini_wal.tide](examples/mini_wal.tide) (CRC32C-verified positional WAL using `std/fs` and `std/bytes`), [examples/server/main.tide](examples/server/main.tide), and [examples/calc_engine.tide](examples/calc_engine.tide).

---

## Strings

A string literal is static. A string built at run time (interpolation, `+`, JSON encoding, what the standard library returns) is allocated in the thread's scratch region, not in an `arena` or `pool`.

```tide
var longest = "";
for (i in 0..1000000) {
    let line = "line ${i}";       // built in scratch
    if line.len > longest.len {
        longest = line;           // held outside the loop: kept
    }
}                                 // every other `line` was given back
```

- Each `while`, `for` and `for ... of` marks scratch before it starts and releases back to the mark at the end of every pass. Strings held by variables declared outside the loop body are moved first, so they stay valid.
- A loop does not release when its body can put strings where the compiler cannot find them again cheaply: a `List`, `Map` or slice of strings declared outside the loop, or a message sent to an isolate. It still runs correctly. Its scratch is held until an enclosing loop releases or the thread ends.
- A `return` from inside a loop does not release, so the value returned stays valid.
- A loop that builds no strings is compiled exactly as written.
- The standard library never returns a string that points into its own state. It returns a copy in scratch.

Two things this does not cover. Recursion that builds strings without a loop holds them until a loop above it releases. A string sent to an isolate is carried by pointer into the sender's scratch; the compiler keeps that scratch alive by not releasing in loops that may send, but it does not check what the receiver does with the string after the sender moves on.

A namespaced import reaches the standard library by short names:

```tide
import "std/time" as time;

time.sleep_ms(5);                 // the same function as time_sleep_ms
```

---

## Project Layout

- `SPEC.md`: Formal EBNF grammar, static safety invariants (`INV-1` to `INV-5`), and Odin lowering contract
- `ROADMAP.md`: Completion checklist
- `src/`: Lexer, parser, multi-file loader, monomorphizer, static safety verifier, Odin emitter with DCE and scratch release for loops (`src/scratch.ts`), reference interpreter, package manager (`src/pkg.ts`), formatter, diagnostics, CLI, and LSP server (`src/lsp.ts`)
- `std/`: Standard library modules (`std/io`, `std/fs`, `std/bytes`, `std/crypto`, `std/http`, `std/http_client`, `std/json_dyn`, `std/net`, `std/time`, `std/result`, `std/math`, `std/strings`, `std/text`, `std/os`, `std/tina`)
- `runtime/`: Low-level Odin runtime packages (`tideio`, `tidefs`, `tidebytes`, `tidepool`, `tidecrypto`, `tidehttp`, `tideclient`, `tidejson`, `tidenet`, `tidetime`, `tidestr`, `tina`)
- `editors/`: Zed extension (`editors/zed/`) and VS Code TextMate grammar (`editors/vscode/`)
- `examples/`: Showcase and benchmark programs (`showcase.tide`, `mini_wal.tide`, `game.tide`, `systems.tide`, `calc_engine.tide`, `isolates.tide`, `parallel_compute.tide`, `server/`)
- `tests/`: Invariant tests, 400-case property-based fuzzer, live `odin check` oracle, native binary differential tests, LSP protocol tests, and package manager sandbox tests

---

## License

MIT. See [LICENSE](LICENSE). The bundled Tina runtime under `runtime/tina/` is Apache 2.0, under its own [LICENSE](runtime/tina/LICENSE).

---

## Sponsor

Tide is independent and open source, and no part of it is kept behind a paywall. [Sponsorship](https://github.com/sponsors/TimiBolu), monthly or once, pays for the time and the machines that building and testing a language takes.
