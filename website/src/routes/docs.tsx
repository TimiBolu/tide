import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/docs")({
  head: () => ({
    meta: [{ title: "Documentation | Tide Language" }],
  }),
  component: DocsPage,
});

function DocsPage() {
  return (
    <>
      <section className="flex flex-col gap-y-3">
        <div className="tide-eyebrow">// DOCUMENTATION</div>
        <h1 className="tide-h1">Tide Documentation</h1>
        <p>
          Everything you need to install Tide, write memory-safe zero-GC systems code, manage capability-sandboxed
          packages, and ship native binaries in Docker.
        </p>
      </section>

      <hr className="tide-wave" />

      <section id="install" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">01</span><span>// Installation & Quickstart</span></div>
        <p>
          Tide requires <a href="https://bun.sh" target="_blank" rel="noreferrer" className="tide-link">Bun</a> (compiler
          host) and <a href="https://odin-lang.org" target="_blank" rel="noreferrer" className="tide-link">Odin</a>{" "}
          (native backend). Install <code className="tide-code">tide</code> and{" "}
          <code className="tide-code">tide-lsp</code> in one command:
        </p>
        <pre className="tide-pre">{`curl -fsSL https://tidelang.org/install.sh | sh

# Verify installation
tide --help
tide build examples/showcase.tide -o /tmp/showcase && /tmp/showcase`}</pre>

        <h3 className="tide-h3 mt-2">Core CLI Commands</h3>
        <pre className="tide-pre">{`tide build src/main.tide -o bin/app                     # Fast dev build (-o:none, parallel modules)
tide build --release src/main.tide -o bin/app           # Release build (-o:speed -no-bounds-check)
tide build --release --target linux/amd64 src/main.tide # Cross-compile target
tide run src/main.tide                                  # Run in the reference interpreter (a test oracle; build what you ship)
tide test . -t wal                                      # Run native test "..." blocks with filter
tide check src/main.tide                                # Verify INV-1..5 + live odin check
tide emit src/main.tide                                 # Print lowered Odin source
tide fmt src/main.tide --write                          # Format Tide source in place
tide audit                                              # Verify SHA-256 lockfile + capabilities`}</pre>
      </section>

      <hr className="tide-wave" />

      <section id="memory" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">02</span><span>// Memory Model: arena & pool</span></div>
        <p>
          Tide has no garbage collector. Dynamic memory is scoped to either a bump-allocated{" "}
          <code className="tide-code">arena</code> or a reclaimable <code className="tide-code">pool</code>:
        </p>
        <ul className="tide-list">
          <li>
            <code className="tide-code">arena scratch &#123; ... &#125;</code>: fast bump allocator with O(1) bulk
            teardown on block exit. Ideal for per-request or per-query allocations.
          </li>
          <li>
            <code className="tide-code">pool db &#123; ... &#125;</code>: reclaimable heap allocator. Long-lived{" "}
            <code className="tide-code">List&lt;T&gt;</code> and <code className="tide-code">Map&lt;K, V&gt;</code>{" "}
            reclaim memory immediately on resize or key deletion, and free all remaining allocations on scope exit.
          </li>
        </ul>
        <pre className="tide-pre">{`pool db {
    var idx = db.map(string, i64, 64);
    var rows = db.list(i32, 32);

    rows.push(10);
    rows.push(20);
    let last = rows.pop();       // 20
    let view = rows[0..rows.len]; // i32[] slice view

    idx.set("a", 1);
    for (let k, v of idx) {
        println("\${k} => \${v}");
    }
}`}</pre>
      </section>

      <hr className="tide-wave" />

      <section id="traits" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">03</span><span>// Traits, Bounded Generics, Lambdas & Match</span></div>
        <p>
          Traits and generic <code className="tide-code">impl&lt;T&gt;</code> blocks monomorphize at compile time with
          zero vtable overhead. Inline lambdas lift to pure function pointers with zero heap allocation.
        </p>
        <pre className="tide-pre">{`trait Printable {
    fn label(&self): string;
}

struct User {
    name: string;
    role: string = "member";
}

impl Printable for User {
    fn label(&self): string {
        return "user:\${self.name} (\${self.role})";
    }
}

fn show<T: Printable>(x: &T): void {
    println(x.label());
}

fn classify(code: i32): string {
    return match (code) {
        case 200 | 201 | 204 => "ok",
        case 400 | 401 | 403 | 404 => "client",
        default => "other"
    };
}`}</pre>
      </section>

      <hr className="tide-wave" />

      <section id="isolates" className="flex flex-col gap-y-4">
        <div className="tide-section-head">
          <span className="tide-idx">04</span>
          <span>// Isolates & Concurrency (Tina Runtime)</span>
        </div>
        <p>
          Tide provides two zero-GC concurrency models: <code className="tide-code">parallel for</code> /{" "}
          <code className="tide-code">parallel &#123; ... &#125;</code> for data-parallel work on OS threads, and
          first-class <code className="tide-code">isolate</code> actors lowered to the bundled{" "}
          <strong style={{ color: "var(--text-contrast)" }}>Tina</strong> thread-per-core runtime (Grand Arena,
          generational <code className="tide-code">Handle&lt;T&gt;</code> mailboxes, and Timer Wheel).
        </p>
        <pre className="tide-pre">{`union CounterMsg {
    Add: i32;
    Done;
}

isolate Counter {
    total: i32 = 0;

    on (msg: CounterMsg) {
        match (msg) {
            case Add(n) { self.total += n; }
            case Done { println("total=\${self.total}"); stop_isolates(); }
        }
    }
}`}</pre>
      </section>

      <hr className="tide-wave" />

      <section id="invariants" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">05</span><span>// Static Safety Invariants (INV-1 to INV-5)</span></div>
        <ul className="tide-list">
          <li><strong>INV-1</strong>: Structs, unions, constants, and return types contain value types only.</li>
          <li><strong>INV-2</strong>: <code className="tide-code">let</code> and <code className="tide-code">&amp;T</code> are immutable; mutation requires <code className="tide-code">var</code> or <code className="tide-code">&amp;mut T</code>.</li>
          <li><strong>INV-3</strong>: Single-writer aliasing freedom across function calls and <code className="tide-code">parallel</code> tasks.</li>
          <li><strong>INV-4</strong>: Integer scope-depth escape analysis prevents dangling arena/pool slices, lists, and maps.</li>
          <li><strong>INV-5</strong>: Exhaustive <code className="tide-code">match</code> (guarded arms do not satisfy coverage) and complete return paths.</li>
        </ul>
      </section>

      <hr className="tide-wave" />

      <section id="packages" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">06</span><span>// Capability-Sandboxed Packages</span></div>
        <p>
          Dependencies in <code className="tide-code">tide.json</code> are pure by default and pinned by commit SHA and
          SHA-256 directory hash in <code className="tide-code">tide.lock</code>. Monorepo subdirectories are supported
          natively:
        </p>
        <pre className="tide-pre">{`{
  "name": "my-service",
  "version": "0.1.0",
  "type": "app",
  "entry": "src/main.tide",
  "dependencies": {
    "owl": {
      "source": "github:TimiBolu/owl/drivers/tide@main",
      "allow": ["net"]
    },
    "boxtra": {
      "source": "git@github.com:beaverHQ/boxtra-project.git//sdk/tide@main",
      "allow": ["io", "net"]
    }
  }
}`}</pre>
      </section>

      <hr className="tide-wave" />

      <section id="docker" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">07</span><span>// Docker Multi-Stage Builds</span></div>
        <p>
          Build Tide services on any CI or cloud platform using the official multi-arch image{" "}
          <code className="tide-code">ghcr.io/timibolu/tide:latest</code>:
        </p>
        <pre className="tide-pre">{`FROM ghcr.io/timibolu/tide:latest AS builder
WORKDIR /src
COPY tide.json tide.lock ./
RUN --mount=type=ssh tide install
COPY src/ ./src/
RUN tide build --release src/main.tide -o /out/app

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libcurl4 tzdata \\
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /out/app /app/app
ENTRYPOINT ["/app/app"]`}</pre>
      </section>

      <hr className="tide-wave" />

      <section id="editor" className="flex flex-col gap-y-4">
        <div className="tide-section-head"><span className="tide-idx">08</span><span>// Editor Support (tide-lsp)</span></div>
        <p>
          Tide ships a native JSON-RPC 2.0 language server (<code className="tide-code">tide-lsp</code>) with live
          diagnostics, inferred-type hover, dot-completion (including embedded structs, <code className="tide-code">List&lt;T&gt;</code>,{" "}
          <code className="tide-code">Map&lt;K, V&gt;</code>, and <code className="tide-code">Json</code>), go-to-definition,
          and semantic tokens for Zed and VS Code.
        </p>
        <div className="pt-2">
          <Link to="/stdlib" className="tide-btn-outline">
            Browse Standard Library
          </Link>
        </div>
      </section>
    </>
  );
}
