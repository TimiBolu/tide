import * as React from "react";
import { Link } from "@tanstack/react-router";

function TideMark() {
  return (
    <svg width="28" height="28" viewBox="0 0 64 64" fill="none" aria-label="Tide logo">
      <circle cx="32" cy="32" r="30" fill="var(--text-contrast)" />
      <path
        d="M14 24 C20 16, 27 16, 32 22 C37 28, 44 28, 50 20"
        stroke="var(--bg-primary)"
        strokeWidth="6"
        strokeLinecap="square"
      />
      <path
        d="M32 24 L32 49"
        stroke="var(--bg-primary)"
        strokeWidth="6"
        strokeLinecap="square"
      />
    </svg>
  );
}

export function SiteShell({ children }: { children: React.ReactNode }) {
  const [light, setLight] = React.useState(false);

  const toggleTheme = () => {
    const next = !light;
    setLight(next);
    if (typeof document !== "undefined") {
      document.documentElement.classList.toggle("light", next);
    }
  };

  return (
    <div className="min-h-screen flex flex-col" style={{ backgroundColor: "var(--bg-primary)", color: "var(--text-primary)" }}>
      {/* Full-bleed yellow announcement bar (#fbca00, matching PlanetScale top bar) */}
      <div
        className="w-full px-3 py-2 text-center font-semibold text-sm sm:text-base"
        style={{ backgroundColor: "var(--color-yellow-banner)", color: "#111" }}
      >
        <span>Tide v2.0 is here: traits, reclaimable pools, and multi-arch Docker builds. </span>
        <Link
          to="/docs"
          className="inline-block px-1.5 font-semibold whitespace-nowrap no-underline"
          style={{ backgroundColor: "#111", color: "#fff" }}
        >
          Read docs
        </Link>
      </div>

      {/* Main container matching PlanetScale max-w-7xl px-3 sm:px-5 lg:px-12 */}
      <div className="mx-auto w-full max-w-[1280px] px-4 sm:px-6 lg:px-24 flex-1 flex flex-col">
        {/* Header navbar */}
        <header className="mt-8 mb-12 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Link to="/" className="mr-2 flex items-center gap-2 no-underline" style={{ color: "var(--text-contrast)" }}>
              <TideMark />
              <span className="font-bold tracking-tight">tide</span>
            </Link>
            <nav className="flex flex-wrap items-center gap-x-2 text-base font-semibold">
              <Link
                to="/"
                className="no-underline transition-colors"
                style={{ color: "var(--text-primary)" }}
                activeProps={{ style: { color: "var(--text-contrast)" } }}
              >
                Overview
              </Link>
              <span style={{ color: "var(--text-disabled)" }}>|</span>
              <Link
                to="/docs"
                className="no-underline transition-colors"
                style={{ color: "var(--text-primary)" }}
                activeProps={{ style: { color: "var(--text-contrast)" } }}
              >
                Documentation
              </Link>
              <span style={{ color: "var(--text-disabled)" }}>|</span>
              <Link
                to="/stdlib"
                className="no-underline transition-colors"
                style={{ color: "var(--text-primary)" }}
                activeProps={{ style: { color: "var(--text-contrast)" } }}
              >
                Stdlib
              </Link>
              <span style={{ color: "var(--text-disabled)" }}>|</span>
              <Link
                to="/playground"
                className="no-underline transition-colors"
                style={{ color: "var(--text-primary)" }}
                activeProps={{ style: { color: "var(--text-contrast)" } }}
              >
                Playground
              </Link>
              <span style={{ color: "var(--text-disabled)" }}>|</span>
              <a
                href="https://github.com/TimiBolu/tide"
                target="_blank"
                rel="noreferrer"
                className="no-underline transition-colors"
                style={{ color: "var(--text-primary)" }}
              >
                GitHub
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={toggleTheme}
              className="font-semibold text-sm cursor-pointer bg-transparent border-0 p-0"
              style={{ color: "var(--text-secondary)" }}
              title="Toggle dark / light theme"
            >
              [{light ? "dark" : "light"}]
            </button>
            <Link to="/playground" className="ps-btn-outline">
              Try playground
            </Link>
            <Link to="/docs" hash="install" className="ps-btn">
              Install Tide
            </Link>
          </div>
        </header>

        {/* Page body */}
        <main className="flex-1 flex flex-col gap-y-6 mb-12">{children}</main>

        {/* 5-column dashed-box footer matching PlanetScale */}
        <footer className="mt-10 pb-10">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5">
            <div className="dashed-box p-6 flex flex-col gap-3">
              <h2 className="ps-h2 font-semibold">Language</h2>
              <div className="flex flex-col gap-1.5 text-sm">
                <Link to="/" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Overview</Link>
                <Link to="/docs" hash="invariants" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Safety Invariants</Link>
                <Link to="/docs" hash="memory" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Arenas & Pools</Link>
                <Link to="/docs" hash="traits" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Traits & Generics</Link>
                <Link to="/docs" hash="isolates" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Isolates</Link>
              </div>
            </div>

            <div className="dashed-box p-6 flex flex-col gap-3">
              <h2 className="ps-h2 font-semibold">Toolchain</h2>
              <div className="flex flex-col gap-1.5 text-sm">
                <Link to="/docs" hash="install" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Install CLI</Link>
                <Link to="/docs" hash="docker" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Docker Builder</Link>
                <Link to="/docs" hash="packages" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Package Sandbox</Link>
                <Link to="/docs" hash="editor" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>tide-lsp & Zed</Link>
                <Link to="/playground" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Odin Lowering</Link>
              </div>
            </div>

            <div className="dashed-box p-6 flex flex-col gap-3">
              <h2 className="ps-h2 font-semibold">Stdlib</h2>
              <div className="flex flex-col gap-1.5 text-sm">
                <Link to="/stdlib" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>std/fs & std/bytes</Link>
                <Link to="/stdlib" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>std/crypto</Link>
                <Link to="/stdlib" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>std/http & client</Link>
                <Link to="/stdlib" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>std/json_dyn</Link>
                <Link to="/stdlib" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>std/tina</Link>
              </div>
            </div>

            <div className="dashed-box p-6 flex flex-col gap-3">
              <h2 className="ps-h2 font-semibold">Examples</h2>
              <div className="flex flex-col gap-1.5 text-sm">
                <a href="https://github.com/TimiBolu/tide/blob/main/examples/v2_showcase.tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>v2_showcase.tide</a>
                <a href="https://github.com/TimiBolu/tide/blob/main/examples/mini_wal.tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>mini_wal.tide</a>
                <a href="https://github.com/TimiBolu/tide/blob/main/examples/isolates.tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>isolates.tide</a>
                <a href="https://github.com/TimiBolu/tide/blob/main/examples/calc_engine.tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>calc_engine.tide</a>
                <a href="https://github.com/TimiBolu/tide/blob/main/examples/server/main.tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>server/main.tide</a>
              </div>
            </div>

            <div className="dashed-box p-6 flex flex-col gap-3">
              <h2 className="ps-h2 font-semibold">Open Source</h2>
              <div className="flex flex-col gap-1.5 text-sm">
                <a href="https://github.com/TimiBolu/tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>GitHub</a>
                <a href="https://github.com/TimiBolu/tide/blob/main/SPEC.md" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Language Spec</a>
                <a href="https://github.com/TimiBolu/tide/pkgs/container/tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>GHCR Docker</a>
                <a href="/install.sh" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>install.sh</a>
                <a href="https://odin-lang.org" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Odin Backend</a>
              </div>
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-1 text-sm" style={{ color: "var(--text-secondary)" }}>
            <div className="flex flex-wrap items-center gap-x-2">
              <a href="https://github.com/TimiBolu/tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>MIT License</a>
              <span>|</span>
              <a href="https://github.com/TimiBolu/tide/blob/main/SPEC.md" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>SPEC.md</a>
              <span>|</span>
              <a href="https://github.com/TimiBolu/tide/actions" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>CI Status</a>
              <span>|</span>
              <a href="/install.sh" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Installer</a>
            </div>
            <div>&copy; 2026 Tide Language (tidelang.org). Built with TanStack Start.</div>
          </div>
        </footer>
      </div>
    </div>
  );
}
