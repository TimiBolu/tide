import * as React from "react";
import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: HomePage,
});

type HeroTab = "arena" | "pool" | "inv4";
type ArchTab = "memory" | "isolates" | "compiler";

const HERO_SNIPPETS: Record<
  HeroTab,
  { filename: string; ok: boolean; status: string; code: string }
> = {
  arena: {
    filename: "request.tide",
    ok: true,
    status: "TCB PASS (INV-1..5)  |  O(1) arena teardown  |  0 GC",
    code: `fn aggregate(rows: Json): string {
    arena req {
        var stats = req.list(Stat, 64);
        var idx = req.map(string, i32, 64);
        for (i in 0..rows.len) {
            let key = rows[i].route ?? "/";
            var pos = idx.get(key, -1);
            if (pos < 0) {
                pos = stats.len;
                idx.set(key, pos);
                stats.push(Stat { route: key, hits: 0 });
            }
            stats[pos].hits += 1;
        }
        return json { count: stats.len };
    }
}`,
  },
  pool: {
    filename: "wal_index.tide",
    ok: true,
    status: "TCB PASS (INV-1..5)  |  reclaimable heap pool  |  CRC32C",
    code: `import "std/fs";
import "std/bytes";

fn run_wal(fd: i32): void {
    pool db {
        var index = db.map(string, i64, 128);
        var buf = db.alloc(u8, 64);
        bytes_write_u64_le(buf, 0, 42);
        let crc = bytes_crc32c(buf[0..60]);
        bytes_write_u32_le(buf, 60, crc);
        assert(fs_pwrite(fd, buf, 0) == 64);
        assert(fs_sync(fd));
        index.set("lsn:42", 0);
    }
}`,
  },
  inv4: {
    filename: "escape.tide",
    ok: false,
    status: "TCB REJECTED [INV-4]  |  Dangling arena reference at line 5",
    code: `fn main(): void {
    arena outer {
        var xs = outer.list(i32);
        arena inner {
            xs = inner.list(i32);
            // ^^^^^^^^^^^^^^^^^^
            // error[INV-4]: cannot assign 'List<i32>'
            // from depth 2 to 'xs' declared at depth 1
        }
        println(xs.len);
    }
}`,
  },
};

const METRICS = [
  { value: "924 KB", label: "loggr-server binary", detail: "10.5x smaller than Go" },
  { value: "0 ms", label: "GC stop-the-world", detail: "deterministic arena/pool" },
  { value: "5 rules", label: "static invariants", detail: "O(N) verifier, no lifetimes" },
  { value: "290 ms", label: "cached native build", detail: "content-addressed cache" },
];

const ASCII_MEMORY = `
            ┌────────────────────────────────────────────────┐
            │░░░░░░░░░░░░░░  Lexical Function  ░░░░░░░░░░░░░░│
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
   INV-4 forbids any slice, List, or Map from escaping its scope
`;

const ASCII_ISOLATES = `
            ┌────────────────────────────────────────────────┐
            │░░░░░░░░  Tina Thread-per-Core Runtime  ░░░░░░░░│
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
  { title: string; lead: string; detail: string; diagram: string; code: string }
> = {
  memory: {
    title: "01. Memory Model",
    lead: "Explicit lexical arenas and reclaimable pools deliver deterministic memory with zero GC pauses and zero lifetime annotations.",
    detail:
      "Use arena blocks for per-request or per-query scratch memory that frees in O(1) on exit. Use pool blocks for long-lived dynamic List<T> and Map<K, V> tables that reclaim memory immediately on resize or deletion while freeing all remaining allocations on exit.",
    diagram: ASCII_MEMORY,
    code: `pool db {
    var index = db.map(string, i64, 64);
    arena req {
        var scratch = req.alloc(u8, 4096);
        let crc = bytes_crc32c(scratch[0..60]);
        index.set("wal:0001", crc as i64);
    } // scratch freed in O(1)
}`,
  },
  isolates: {
    title: "02. Isolate Concurrency",
    lead: "First-class isolates lower to the bundled Tina thread-per-core shard runtime, while parallel for loops compile to native OS threads.",
    detail:
      "Isolates own private state and communicate only via typed Handle<T> mailboxes carrying pure values (INV-1), backed by Tina's Grand Arena, generational handles, and Timer Wheel. No async/await function coloring, and INV-3 verifies data-race freedom statically.",
    diagram: ASCII_ISOLATES,
    code: `isolate Worker {
    processed: i64;
    on (msg: Job) {
        self.processed += 1;
        if (self.processed % 1000 == 0) {
            after(5000, 1);
        }
    }
}`,
  },
  compiler: {
    title: "03. Compiler Pipeline",
    lead: "A linear O(N) safety verifier, dead-function eliminator, and direct Odin/LLVM native backend.",
    detail:
      "Dev builds compile in parallel with -o:none -use-separate-modules and content-addressed binary caching. Release builds emit sub-megabyte binaries with -o:speed -no-bounds-check, or build in Docker with ghcr.io/timibolu/tide:latest.",
    diagram: ASCII_COMPILER,
    code: `tide build src/cmd_server.tide -o bin/server
tide build --release --target linux/amd64 src/cmd_server.tide -o bin/server
tide audit`,
  },
};

const INVARIANTS = [
  {
    code: "INV-1",
    title: "Pointer-Free Value State",
    desc: "Structs, unions, constants, and return types hold pure values only. No hidden references, slices, Lists, or Maps inside long-lived data.",
  },
  {
    code: "INV-2",
    title: "Explicit Mutability",
    desc: "let bindings and &T borrows are strictly immutable. Mutation requires var or &mut T.",
  },
  {
    code: "INV-3",
    title: "Aliasing Freedom",
    desc: "No call site or parallel block may alias a &mut borrow with any other borrow of the same root binding.",
  },
  {
    code: "INV-4",
    title: "Scope-Depth Escape Check",
    desc: "Slices, List<T>, and Map<K, V> track integer lexical depth. Inner allocations can never escape to outer bindings.",
  },
  {
    code: "INV-5",
    title: "Exhaustive Control Flow",
    desc: "Every match over enums, unions, and primitives is exhaustive (guarded arms never fake coverage), and every non-void path returns.",
  },
];

function HomePage() {
  const [heroTab, setHeroTab] = React.useState<HeroTab>("arena");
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

  const hero = HERO_SNIPPETS[heroTab];
  const tab = TAB_DATA[activeTab];

  return (
    <>
      {/* 2-Column Original Hero Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-6 flex flex-col gap-y-5">
          <div className="tide-eyebrow">// ZERO-GC SYSTEMS LANGUAGE</div>
          <h1 className="tide-h1">
            Systems performance without garbage collection or lifetime calculus.
          </h1>
          <p className="m-0">
            Tide is a compile-time memory-safe language targeting{" "}
            <a href="https://odin-lang.org" target="_blank" rel="noreferrer" className="tide-link">
              Odin and LLVM
            </a>
            . Write expressive services, databases, and CLI tools with explicit{" "}
            <strong style={{ color: "var(--text-contrast)" }}>arenas and reclaimable pools</strong>,{" "}
            <Link to="/docs" className="tide-link">
              traits and bounded generics
            </Link>
            , isolates, and capability-sandboxed packages.
          </p>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Link to="/docs" className="tide-btn">
              Get Started
            </Link>
            <Link to="/playground" className="tide-btn-outline">
              Inspect Odin Lowering
            </Link>
          </div>

          {/* Copyable install bar */}
          <div
            className="flex items-center justify-between gap-3 px-3.5 py-2.5 mt-1"
            style={{
              backgroundColor: "var(--bg-secondary)",
              border: "1px solid var(--border-primary)",
            }}
          >
            <code className="text-xs sm:text-sm overflow-x-auto whitespace-nowrap" style={{ color: "var(--text-contrast)" }}>
              <span style={{ color: "var(--accent)" }}>$ </span>
              {installCmd}
            </code>
            <button
              type="button"
              onClick={copyInstall}
              className="text-xs font-bold px-2.5 py-1 cursor-pointer border-0 shrink-0"
              style={{
                backgroundColor: copied ? "var(--signal-ok)" : "var(--bg-surface)",
                color: copied ? "#061018" : "var(--accent)",
                border: "1px solid var(--border-strong)",
              }}
            >
              {copied ? "COPIED" : "COPY"}
            </button>
          </div>
        </div>

        {/* Right column: Interactive Live Preview Terminal */}
        <div
          className="lg:col-span-6 flex flex-col"
          style={{
            border: "1px solid var(--border-strong)",
            backgroundColor: "var(--bg-secondary)",
          }}
        >
          {/* Terminal tab bar */}
          <div
            className="flex items-center justify-between px-3 py-2 text-xs"
            style={{ borderBottom: "1px solid var(--border-primary)", backgroundColor: "var(--bg-primary)" }}
          >
            <div className="flex items-center gap-1">
              {(["arena", "pool", "inv4"] as HeroTab[]).map((k) => {
                const active = heroTab === k;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setHeroTab(k)}
                    className="px-2.5 py-1 font-semibold cursor-pointer border-0"
                    style={{
                      backgroundColor: active ? "var(--bg-surface)" : "transparent",
                      color: active ? "var(--accent)" : "var(--text-secondary)",
                      borderBottom: active ? "2px solid var(--accent)" : "2px solid transparent",
                    }}
                  >
                    {HERO_SNIPPETS[k].filename}
                  </button>
                );
              })}
            </div>
            <span style={{ color: "var(--text-muted)" }}>tide v0.1</span>
          </div>

          <pre
            className="m-0 p-4 overflow-x-auto text-xs sm:text-[13px] leading-6 min-h-[296px]"
            style={{ color: "var(--text-contrast)", backgroundColor: "var(--bg-secondary)" }}
          >
            {hero.code}
          </pre>

          {/* Bottom TCB verification bar */}
          <div
            className="px-4 py-2 text-xs font-semibold flex items-center justify-between gap-2"
            style={{
              borderTop: "1px solid var(--border-primary)",
              backgroundColor: "var(--bg-primary)",
              color: hero.ok ? "var(--signal-ok)" : "var(--signal-err)",
            }}
          >
            <span>{hero.status}</span>
            <span>{hero.ok ? "[OK]" : "[BLOCKED]"}</span>
          </div>
        </div>
      </section>

      {/* 4-Column Structural Metrics Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4">
        {METRICS.map((m) => (
          <div key={m.label} className="tide-cell p-5 flex flex-col gap-1">
            <span className="text-xl font-bold" style={{ color: "var(--accent)" }}>
              {m.value}
            </span>
            <span className="text-sm font-bold" style={{ color: "var(--text-contrast)" }}>
              {m.label}
            </span>
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {m.detail}
            </span>
          </div>
        ))}
      </section>

      <hr className="tide-wave" />

      {/* 01 // ARCHITECTURE */}
      <section className="flex flex-col gap-y-5">
        <div className="tide-section-head">
          <span className="tide-idx">01</span>
          <span>// Architecture</span>
        </div>
        <p className="m-0">
          Every Tide program passes through a small, auditable Trusted Computing Base (TCB) before a single line of
          native Odin is emitted.
        </p>

        <div>
          <div
            role="tablist"
            className="grid grid-cols-1 md:grid-cols-3"
            style={{
              borderTop: "1px solid var(--border-strong)",
              borderLeft: "1px solid var(--border-strong)",
              borderRight: "1px solid var(--border-strong)",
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
                  className="py-3.5 text-center font-bold text-sm cursor-pointer border-0 transition-colors"
                  style={{
                    backgroundColor: selected ? "var(--bg-inverted)" : "var(--bg-primary)",
                    color: selected ? "var(--text-inverted)" : "var(--text-primary)",
                    borderRight: idx < 2 ? "1px solid var(--border-strong)" : undefined,
                  }}
                >
                  {TAB_DATA[key].title}
                </button>
              );
            })}
          </div>

          <div
            role="tabpanel"
            className="p-6 flex flex-col gap-y-5"
            style={{
              border: "1px solid var(--border-strong)",
              backgroundColor: "var(--bg-secondary)",
            }}
          >
            <p className="m-0 font-semibold" style={{ color: "var(--text-contrast)" }}>
              {tab.lead}
            </p>
            <p className="m-0 text-sm">{tab.detail}</p>

            {/* Pixel-aligned centered ASCII diagram */}
            <div
              className="overflow-x-auto p-4"
              style={{ backgroundColor: "var(--bg-primary)", border: "1px solid var(--border-primary)" }}
            >
              <pre
                className="w-fit mx-auto text-left text-xs sm:text-[13px] leading-5 m-0"
                style={{ color: "var(--text-contrast)" }}
              >
                {tab.diagram}
              </pre>
            </div>

            <pre className="tide-pre" style={{ backgroundColor: "var(--bg-primary)" }}>
              {tab.code}
            </pre>
          </div>
        </div>
      </section>

      <hr className="tide-wave" />

      {/* 02 // FOOTPRINT */}
      <section className="flex flex-col gap-y-5">
        <div className="tide-section-head">
          <span className="tide-idx">02</span>
          <span>// Production Footprint</span>
        </div>
        <p className="m-0">
          Migrating Loggr (a full HTTP API + SSE + synthetic probes + CLI + MCP platform) from Go to Tide kept 100%
          feature parity while cutting total binary size by 19x.
        </p>

        <div
          className="p-5 overflow-x-auto"
          style={{ border: "1px solid var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}
        >
          <pre className="w-fit m-0 text-xs sm:text-sm leading-7" style={{ color: "var(--text-contrast)" }}>
{`loggr-server   Go   [████████████████████████████████████████]  9.93 MB
               Tide [████                                    ]  0.92 MB  (10.5x smaller)

loggr (CLI)    Go   [████████████████████████████████        ]  8.13 MB
               Tide [█                                       ]  0.22 MB  (37.0x smaller)

loggr-mcp      Go   [█████████████████████████████████       ]  8.22 MB
               Tide [█                                       ]  0.24 MB  (34.7x smaller)`}
          </pre>
        </div>
      </section>

      <hr className="tide-wave" />

      {/* 03 // FIVE STATIC INVARIANTS */}
      <section className="flex flex-col gap-y-5">
        <div className="tide-section-head">
          <span className="tide-idx">03</span>
          <span>// Five Static Invariants</span>
        </div>
        <p className="m-0">
          Five orthogonal rules verified in linear time give you memory and concurrency safety without fighting a
          borrow checker.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5">
          {INVARIANTS.map((inv) => (
            <div key={inv.code} className="tide-cell p-5 flex flex-col gap-2">
              <span className="text-xs font-bold" style={{ color: "var(--accent)" }}>
                {inv.code}
              </span>
              <h3 className="tide-h3">{inv.title}</h3>
              <p className="m-0 text-xs leading-5" style={{ color: "var(--text-secondary)" }}>
                {inv.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      <hr className="tide-wave" />

      {/* 04 // SUPPLY-CHAIN SANDBOX */}
      <section className="flex flex-col gap-y-5">
        <div className="tide-section-head">
          <span className="tide-idx">04</span>
          <span>// Supply-Chain Capability Sandbox</span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-6 flex flex-col gap-y-4">
            <p className="m-0">
              Dependencies in Tide are <strong style={{ color: "var(--text-contrast)" }}>pure by default</strong>. A
              package cannot touch the filesystem, network, or FFI unless explicitly allowed in{" "}
              <code className="tide-code">tide.json</code>.
            </p>
            <ul className="tide-list m-0 text-sm">
              <li>Content-addressed store in <code className="tide-code">~/.tide/store</code> with SHA-256 verification.</li>
              <li>Zero post-install scripts. Monorepo Git/GitHub subdirectory imports with commit SHA pinning.</li>
              <li>
                Database-ready stdlib: <Link to="/docs" hash="std" className="tide-link">std/fs</Link>,{" "}
                <Link to="/docs" hash="std" className="tide-link">std/bytes</Link> (CRC32C), and{" "}
                <Link to="/docs" hash="std" className="tide-link">std/crypto</Link> (X25519 + XChaCha20-Poly1305).
              </li>
            </ul>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link to="/docs" className="tide-btn">
                Read documentation
              </Link>
              <Link to="/docs" hash="std" className="tide-btn-outline">
                Browse Stdlib
              </Link>
            </div>
          </div>

          <div className="lg:col-span-6">
            <pre className="tide-pre text-xs sm:text-[13px] leading-6">
{`$ tide audit
Tide Supply-Chain Audit (2 packages):
PACKAGE     INTEGRITY    GRANTED   USED     STATUS
owl         sha256 OK    net       net      PASS
boxtra      sha256 OK    io,net    io,net   PASS`}
            </pre>
          </div>
        </div>
      </section>
    </>
  );
}
