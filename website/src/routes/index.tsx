import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: HomePage,
});

type ArchTab = "memory" | "isolates" | "compiler";

const PILLARS = [
  { label: "Zero GC", sub: "deterministic memory" },
  { label: "INV-1..5", sub: "O(N) static verifier" },
  { label: "arena / pool", sub: "bump + reclaimable" },
  { label: "Odin / LLVM", sub: "native binaries" },
  { label: "Traits", sub: "bounded generics" },
  { label: "Isolates", sub: "thread-per-core" },
  { label: "List & Map", sub: "scope-bound O(1)" },
  { label: "Capabilities", sub: "pure-by-default pkg" },
  { label: "924 KB", sub: "real REST+SSE server" },
  { label: "tide-lsp", sub: "Zed & VS Code" },
];

const ASCII_MEMORY = `
              ┌────────────────────────────────────────────────┐
              │░░░░░░░░░░░░░  Lexical Function  ░░░░░░░░░░░░░░░│
              └───────────────────────┬────────────────────────┘
                                      │
                  ┌───────────────────┴───────────────────┐
                  ▼                                       ▼
      ╔═══════════════════════╗               ╔═══════════════════════╗
      ║   arena scratch { }   ║               ║     pool db_mem { }   ║
      ║   Bump Allocator      ║               ║   Reclaimable Heap    ║
      ╚═══════════╤═══════════╝               ╚═══════════╤═══════════╝
                  │                                       │
          ┌───────┴───────┐                       ┌───────┴───────┐
          ▼               ▼                       ▼               ▼
    ┌───────────┐   ┌───────────┐           ┌───────────┐   ┌───────────┐
    │ scratch   │   │ scratch   │           │ db_mem    │   │ db_mem    │
    │ .list(T)  │   │ .alloc()  │           │ .map(K,V) │   │ .list(T)  │
    └───────────┘   └───────────┘           └───────────┘   └───────────┘
     O(1) bulk free on scope exit           Frees on resize/del + exit
     INV-4 statically forbids any slice, List, or Map escaping its block
`;

const ASCII_ISOLATES = `
              ┌────────────────────────────────────────────────┐
              │░░░░░░░░░░  Tina Thread-per-Core Runtime  ░░░░░░│
              └───────────────────────┬────────────────────────┘
                                      │
          ┌───────────────────────────┼───────────────────────────┐
          ▼                           ▼                           ▼
   ╔═══════════════╗           ╔═══════════════╗           ╔═══════════════╗
   ║   Shard #0    ║           ║   Shard #1    ║           ║   Shard #2    ║
   ║  HTTP / SSE   ║           ║  WAL Writer   ║           ║  Compaction   ║
   ╚═══════╤═══════╝           ╚═══════╤═══════╝           ╚═══════╤═══════╝
           │                           │                           │
           └─── send(Handle<T>, Msg) ──┴─── Timer Wheel (after) ───┘
                        │
                        ▼
           Pure value messages only (INV-1)
           Zero shared mutable state. Zero mutexes on the hot path.
`;

const ASCII_COMPILER = `
   ┌─────────────┐   ┌─────────────┐   ┌────────────────┐   ┌──────────────┐
   │  *.tide     │──▶│ Lex / Parse │──▶│ Monomorphizer  │──▶│ INV-1..5 TCB │
   │  (multi)    │   │ per-file    │   │ traits/impl<T> │   │ O(N) safety  │
   └─────────────┘   └─────────────┘   └────────────────┘   └──────┬───────┘
                                                                   │
                                                                   ▼
   ┌─────────────┐   ┌─────────────┐   ┌────────────────┐   ┌──────────────┐
   │ Native Bin  │◀──│ Odin / LLVM │◀──│  Odin Emitter  │◀──│  Reachable   │
   │  (~924 KB)  │   │ -o:speed    │   │  single-pass   │   │  DCE Pruner  │
   └─────────────┘   └─────────────┘   └────────────────┘   └──────────────┘
`;

const TAB_DATA: Record<
  ArchTab,
  {
    title: string;
    lead: string;
    detail: string;
    diagram: string;
    code: string;
    quote: string;
    attribution: string;
  }
> = {
  memory: {
    title: "Memory Model",
    lead: "Explicit lexical arenas and reclaimable pools give you deterministic memory with zero garbage collection pauses and zero lifetime annotations.",
    detail:
      "Use arena blocks for per-request or per-query scratch memory that reclaims in O(1) on exit. Use pool blocks for long-lived dynamic List<T> and Map<K, V> structures that reclaim memory on resize and key deletion while still guaranteeing zero leaks at scope exit. INV-4 proves statically that nothing outlives its scope.",
    diagram: ASCII_MEMORY,
    code: `pool db {
    var index = db.map(string, i64, 64);
    var batch = db.list(Entry, 64);

    arena req {
        var scratch = req.alloc(u8, 4096);
        let crc = bytes_crc32c(scratch[0..60]);
        index.set("wal:0001", crc as i64);
    } // scratch freed in O(1)
} // all live pool allocations deterministically freed`,
    quote:
      "Every query runs in its own lexical arena like PostgreSQL MemoryContext, while long-lived indexes live in a reclaimable pool. Zero GC pauses, zero borrow-checker lifetimes.",
    attribution: "Tide Memory Safety Model (INV-1 + INV-4)",
  },
  isolates: {
    title: "Isolate Concurrency",
    lead: "First-class isolates and parallel for loops compile to native OS threads and Tina thread-per-core shards with compile-time data-race freedom.",
    detail:
      "Isolates own private state and communicate exclusively through typed Handle<T> mailboxes carrying pure values (INV-1). For data-parallel loops over slices and arrays, parallel for enforces single-writer disjoint access at compile time (INV-3) with zero heap-allocated closures.",
    diagram: ASCII_ISOLATES,
    code: `isolate Worker {
    processed: i64 = 0;

    on (msg: Job) {
        self.processed += 1;
        if (self.processed % 1000 == 0) {
            after(5000, 1);
        }
    }
}

fn dispatch(h: Handle<Worker>, job: Job): void {
    _ = send(h, job);
}`,
    quote:
      "No async/await function coloring. Blocking I/O inside isolated shards compiles to a single native binary with predictable tail latency.",
    attribution: "Tide + Tina Concurrency Architecture",
  },
  compiler: {
    title: "Compiler Pipeline",
    lead: "Tide verifies all five safety invariants in a linear O(N) pass, prunes dead code, and emits clean Odin lowered directly by LLVM.",
    detail:
      "Dev builds compile in parallel with -o:none -use-separate-modules and content-addressed binary caching (~290 ms cached). Release builds emit -o:speed -no-bounds-check binaries under 1 MB. Cross-compile with --target linux/amd64 or build in Docker with ghcr.io/timibolu/tide:latest.",
    diagram: ASCII_COMPILER,
    code: `# Fast local dev build (cached ~290 ms)
tide build src/cmd_server.tide -o bin/server

# Optimized release binary for Linux
tide build --release --target linux/amd64 src/cmd_server.tide -o bin/server

# Capability-sandboxed supply-chain audit
tide audit`,
    quote:
      "Migrating Loggr from Go to Tide cut the server binary from 9.93 MB to 924 KB (10.5x smaller) and the CLI from 8.13 MB to 219 KB (39x smaller) with 100% feature parity.",
    attribution: "Loggr Production Migration Benchmark",
  },
};

function HomePage() {
  const [activeTab, setActiveTab] = React.useState<ArchTab>("memory");
  const [copied, setCopied] = React.useState(false);

  const installCmd = "curl -fsSL https://tidelang.org/install.sh | sh";

  const copyInstall = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(installCmd).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      });
    }
  };

  const tab = TAB_DATA[activeTab];

  return (
    <>
      {/* Hero section */}
      <section className="flex flex-col gap-y-5">
        <h1 className="ps-h1">Zero-GC, compile-time memory-safe systems language targeting Odin</h1>

        <p>
          Tide gives you{" "}
          <Link to="/docs" hash="invariants" className="ps-link">
            compile-time memory and data-race safety
          </Link>{" "}
          without garbage collection pauses or lifetime annotations. Write clean, expressive systems code with explicit{" "}
          <strong style={{ color: "var(--text-contrast)" }}>arenas and reclaimable pools</strong>,{" "}
          <Link to="/docs" hash="traits" className="ps-link">
            traits and bounded generics
          </Link>
          , first-class isolates, native JSON, and a capability-sandboxed package manager.
        </p>

        <p>
          Tide lowers directly to{" "}
          <a href="https://odin-lang.org" target="_blank" rel="noreferrer" className="ps-link">
            Odin and LLVM
          </a>
          , producing sub-megabyte standalone binaries with predictable P99 latency. Build locally or in CI with our
          multi-arch{" "}
          <Link to="/docs" hash="docker" className="ps-link">
            Docker builder image
          </Link>{" "}
          (<code className="ps-code">ghcr.io/timibolu/tide:latest</code>).
        </p>

        {/* Copyable one-line install bar */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
          style={{
            backgroundColor: "var(--bg-secondary)",
            border: "1px solid var(--border-primary)",
          }}
        >
          <code className="text-sm sm:text-base" style={{ color: "var(--text-contrast)" }}>
            <span style={{ color: "var(--text-orange)" }}>$ </span>
            {installCmd}
          </code>
          <button type="button" onClick={copyInstall} className="ps-btn-outline text-sm">
            {copied ? "Copied" : "Copy"}
          </button>
        </div>

        {/* 5x2 Hairline Pillar Wall (exact PlanetScale .logo-wall grid) */}
        <div className="mt-2">
          <p className="mb-3">
            Built for{" "}
            <Link to="/playground" className="ps-link">
              databases, backend services, and CLI tools
            </Link>
            :
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5">
            {PILLARS.map((item) => (
              <div
                key={item.label}
                className="ps-grid-cell flex flex-col items-center justify-center p-4 text-center min-h-[96px]"
              >
                <span className="font-bold text-base" style={{ color: "var(--text-contrast)" }}>
                  {item.label}
                </span>
                <span className="text-xs mt-1" style={{ color: "var(--text-secondary)" }}>
                  {item.sub}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <hr className="dot-fill" />

      {/* Interactive 3-Tab Architecture Section (exact PlanetScale tab strip + ASCII diagram) */}
      <section className="flex flex-col gap-y-4">
        <h2 className="ps-h2">Architecture</h2>
        <p>
          Every Tide program is verified by a small, auditable Trusted Computing Base (TCB) before a single line of
          native code is emitted.
        </p>

        <div>
          {/* 3-column hairline tablist */}
          <div
            role="tablist"
            className="grid grid-cols-1 md:grid-cols-3"
            style={{
              borderTop: "1px solid var(--border-primary)",
              borderLeft: "1px solid var(--border-primary)",
              borderRight: "1px solid var(--border-primary)",
            }}
          >
            {(["memory", "isolates", "compiler"] as ArchTab[]).map((key, idx) => {
              const selected = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(key)}
                  className="py-3.5 text-center font-semibold cursor-pointer border-0 transition-colors"
                  style={{
                    backgroundColor: selected ? "var(--bg-inverted)" : "var(--bg-primary)",
                    color: selected ? "var(--text-inverted)" : "var(--text-primary)",
                    borderRight: idx < 2 ? "1px solid var(--border-primary)" : undefined,
                  }}
                >
                  {TAB_DATA[key].title}
                </button>
              );
            })}
          </div>

          {/* Tab panel */}
          <div
            role="tabpanel"
            className="p-6 flex flex-col gap-y-5"
            style={{ border: "1px solid var(--border-primary)" }}
          >
            <p style={{ color: "var(--text-contrast)" }}>{tab.lead}</p>
            <p>{tab.detail}</p>

            {/* Centered ASCII architecture diagram matching PlanetScale VTGate panel */}
            <div className="overflow-x-auto">
              <pre
                className="w-fit mx-auto text-left text-xs sm:text-sm leading-5 py-2 m-0"
                style={{ backgroundColor: "var(--bg-primary)", color: "var(--text-contrast)" }}
              >
                {tab.diagram}
              </pre>
            </div>

            {/* Matching Tide snippet */}
            <pre className="ps-pre">{tab.code}</pre>

            <div className="flex flex-col gap-y-2 pt-2">
              <blockquote className="ps-quote">"{tab.quote}"</blockquote>
              <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
                - {tab.attribution}
              </p>
            </div>
          </div>
        </div>
      </section>

      <hr className="dot-fill" />

      {/* Performance & Binary Footprint Section */}
      <section className="flex flex-col gap-y-4">
        <h2 className="ps-h2">Performance & Binary Footprint</h2>
        <p>
          Because Tide compiles to native Odin/LLVM with zero runtime garbage collector and dead-function elimination,
          production services compile to tiny binaries with sub-millisecond cold starts.
        </p>

        <div className="p-5" style={{ border: "1px solid var(--border-primary)", backgroundColor: "var(--bg-secondary)" }}>
          <div className="text-sm font-bold mb-4" style={{ color: "var(--text-contrast)" }}>
            Real-World Production Comparison: Loggr (HTTP API + SSE + Probes + CLI + MCP)
          </div>
          <pre className="m-0 overflow-x-auto text-xs sm:text-sm leading-6" style={{ color: "var(--text-contrast)" }}>
{`loggr-server   Go   [████████████████████████████████████████]  9.93 MB
               Tide [████                                    ]  0.92 MB  (10.5x smaller)

loggr (CLI)    Go   [████████████████████████████████        ]  8.13 MB
               Tide [█                                       ]  0.22 MB  (37.0x smaller)

loggr-mcp      Go   [█████████████████████████████████       ]  8.22 MB
               Tide [█                                       ]  0.24 MB  (34.7x smaller)`}
          </pre>
        </div>

        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          Measured on macOS arm64 with <code className="ps-code">tide build --release</code> vs{" "}
          <code className="ps-code">go build -ldflags="-s -w"</code>. Zero GC pauses, zero runtime VM.
        </p>
      </section>

      <hr className="dot-fill" />

      {/* Five Static Invariants & Feature List */}
      <section className="flex flex-col gap-y-4">
        <h2 className="ps-h2">Five Static Safety Invariants</h2>
        <p>
          Instead of a complex lifetime calculus or a tracing garbage collector, Tide enforces five simple, orthogonal
          rules at compile time:
        </p>

        <ul className="ps-list">
          <li>
            <strong style={{ color: "var(--text-contrast)" }}>INV-1 (Pointer-Free Value State)</strong>: Structs,
            unions, constants, and return values hold pure values only. Borrowed references, slices,{" "}
            <code className="ps-code">List&lt;T&gt;</code>, and <code className="ps-code">Map&lt;K, V&gt;</code>{" "}
            cannot hide inside long-lived data structures.
          </li>
          <li>
            <strong style={{ color: "var(--text-contrast)" }}>INV-2 (Explicit Mutability)</strong>:{" "}
            <code className="ps-code">let</code> bindings and <code className="ps-code">&amp;T</code> borrows are
            strictly immutable. Mutation requires <code className="ps-code">var</code> or{" "}
            <code className="ps-code">&amp;mut T</code>.
          </li>
          <li>
            <strong style={{ color: "var(--text-contrast)" }}>INV-3 (Aliasing Freedom)</strong>: No call site or{" "}
            <code className="ps-code">parallel</code> block may alias a mutable borrow with any other borrow of the
            same root binding.
          </li>
          <li>
            <strong style={{ color: "var(--text-contrast)" }}>INV-4 (Scope-Depth Escape Analysis)</strong>: Slices,
            lists, and maps track integer lexical scope depth. Assigning an inner arena/pool allocation to an outer
            variable is rejected at compile time.
          </li>
          <li>
            <strong style={{ color: "var(--text-contrast)" }}>INV-5 (Exhaustive Control Flow)</strong>: Every{" "}
            <code className="ps-code">match</code> over enums, unions, and primitives must be exhaustive (guarded arms
            never fake coverage), and every non-void path must return.
          </li>
        </ul>
      </section>

      <hr className="dot-fill" />

      {/* Security & Supply-Chain Sandbox */}
      <section className="flex flex-col gap-y-4">
        <h2 className="ps-h2">Supply-Chain Capability Sandbox</h2>
        <p>
          Third-party dependencies are <strong style={{ color: "var(--text-contrast)" }}>pure by default</strong>. A
          math or parser package cannot touch the filesystem, network, or C FFI unless explicitly granted in{" "}
          <code className="ps-code">tide.json</code>.
        </p>

        <ul className="ps-list">
          <li>
            Content-addressed global store in <code className="ps-code">~/.tide/store</code> verified by SHA-256
            directory hashes in <code className="ps-code">tide.lock</code>.
          </li>
          <li>
            Zero post-install scripts. Packages are pure Tide source and auditable Odin runtime modules.
          </li>
          <li>
            Monorepo GitHub subdirectory imports (<code className="ps-code">github:owner/repo/sub/dir@ref</code>) with
            full commit SHA pinning.
          </li>
          <li>
            Database-ready standard library: <Link to="/stdlib" className="ps-link">std/fs</Link> (pread/pwrite,
            fsync, flock), <Link to="/stdlib" className="ps-link">std/bytes</Link> (endian framing, CRC32C), and{" "}
            <Link to="/stdlib" className="ps-link">std/crypto</Link> (X25519, HKDF-SHA256, XChaCha20-Poly1305).
          </li>
        </ul>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Link to="/docs" className="ps-btn">
            Read the documentation
          </Link>
          <Link to="/playground" className="ps-btn-outline">
            Explore Tide to Odin lowering
          </Link>
        </div>
      </section>
    </>
  );
}
