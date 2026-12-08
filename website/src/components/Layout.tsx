import * as React from "react";
import { Link } from "@tanstack/react-router";

function TideLogo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" aria-label="Tide logo">
      <defs>
        <linearGradient id="tide-ocean-mark" x1="8" y1="12" x2="56" y2="54" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="100%" stopColor="#0284C7" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" stroke="var(--border-strong)" strokeWidth="2" fill="var(--bg-secondary)" />
      <path
        d="M12 22 C19 13, 26 13, 32 20 C38 27, 45 27, 52 18"
        stroke="url(#tide-ocean-mark)"
        strokeWidth="6"
        strokeLinecap="square"
      />
      <path
        d="M32 23 L32 51"
        stroke="url(#tide-ocean-mark)"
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
    <div
      className="min-h-screen flex flex-col"
      style={{ backgroundColor: "var(--bg-primary)", color: "var(--text-primary)" }}
    >
      {/* Top release telemetry bar (distinctly Tide: dark slate + seafoam live dot) */}
      <div
        className="w-full px-4 py-2 text-xs sm:text-sm"
        style={{
          backgroundColor: "var(--bg-secondary)",
          borderBottom: "1px solid var(--border-primary)",
          color: "var(--text-secondary)",
        }}
      >
        <div className="mx-auto max-w-[1220px] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1.5 font-bold" style={{ color: "var(--text-contrast)" }}>
              <span style={{ color: "var(--signal-ok)" }}>●</span>
              Tide v0.1
            </span>
            <span>Odin/LLVM native backend</span>
            <span className="hidden sm:inline">87/87 differential tests passing</span>
            <span className="hidden md:inline">ghcr.io/timibolu/tide:latest</span>
          </div>
          <Link to="/docs" className="tide-link font-semibold">
            Release guide -&gt;
          </Link>
        </div>
      </div>

      {/* Main container */}
      <div className="mx-auto w-full max-w-[1220px] px-4 sm:px-6 lg:px-10 flex-1 flex flex-col">
        {/* Header */}
        <header
          className="py-5 mb-10 flex flex-wrap items-center justify-between gap-4"
          style={{ borderBottom: "1px solid var(--border-primary)" }}
        >
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3">
            <Link to="/" className="flex items-center gap-2.5 no-underline" style={{ color: "var(--text-contrast)" }}>
              <TideLogo size={30} />
              <div className="flex flex-col leading-none">
                <span className="font-bold text-base tracking-tight">tide</span>
                <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  tidelang.org
                </span>
              </div>
            </Link>

            <nav className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-semibold">
              {[
                { to: "/", label: "Overview" },
                { to: "/docs", label: "Docs" },
                { to: "/stdlib", label: "Stdlib" },
                { to: "/playground", label: "Playground" },
              ].map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  className="py-1 no-underline transition-colors"
                  style={{ color: "var(--text-secondary)" }}
                  activeProps={{
                    style: {
                      color: "var(--text-contrast)",
                      borderBottom: "2px solid var(--accent)",
                    },
                  }}
                >
                  {item.label}
                </Link>
              ))}
              <a
                href="https://github.com/TimiBolu/tide"
                target="_blank"
                rel="noreferrer"
                className="py-1 no-underline transition-colors"
                style={{ color: "var(--text-secondary)" }}
              >
                GitHub
              </a>
              <a
                href="https://github.com/sponsors/TimiBolu"
                target="_blank"
                rel="noreferrer"
                className="py-1 no-underline transition-colors"
                style={{ color: "var(--text-secondary)" }}
              >
                ♡ Sponsor
              </a>
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={toggleTheme}
              className="tide-btn-outline h-[36px] px-2.5 text-xs"
              title="Toggle dark / light mode"
            >
              {light ? "DARK" : "LIGHT"}
            </button>
            <Link to="/playground" className="tide-btn-outline">
              Playground
            </Link>
            <Link to="/docs" hash="install" className="tide-btn">
              Install Tide
            </Link>
          </div>
        </header>

        {/* Page content */}
        <main className="flex-1 flex flex-col gap-y-8 mb-16">{children}</main>

        {/* Original Tide architectural footer (2px cyan top bar + 4-column hairline grid) */}
        <footer className="mt-8 pb-12">
          <div
            className="grid grid-cols-1 md:grid-cols-4"
            style={{
              borderTop: "2px solid var(--accent)",
              borderLeft: "1px solid var(--border-primary)",
              borderRight: "1px solid var(--border-primary)",
              borderBottom: "1px solid var(--border-primary)",
              backgroundColor: "var(--bg-secondary)",
            }}
          >
            {/* Brand column */}
            <div
              className="p-6 flex flex-col justify-between gap-4"
              style={{ borderRight: "1px solid var(--border-primary)" }}
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-center gap-2.5">
                  <TideLogo size={26} />
                  <span className="font-bold text-base" style={{ color: "var(--text-contrast)" }}>
                    Tide
                  </span>
                </div>
                <p className="text-xs m-0" style={{ color: "var(--text-secondary)" }}>
                  Zero-GC, compile-time memory-safe systems language targeting Odin and LLVM.
                </p>
              </div>
              <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                &copy; 2026 Tide Language
              </div>
            </div>

            <div className="p-6 flex flex-col gap-3" style={{ borderRight: "1px solid var(--border-primary)" }}>
              <div className="tide-eyebrow">Language</div>
              <div className="flex flex-col gap-1.5 text-sm">
                <Link to="/docs" hash="invariants" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>INV-1..5 Safety</Link>
                <Link to="/docs" hash="memory" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Arenas & Pools</Link>
                <Link to="/docs" hash="traits" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Traits & Generics</Link>
                <Link to="/playground" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Odin Lowering</Link>
              </div>
            </div>

            <div className="p-6 flex flex-col gap-3" style={{ borderRight: "1px solid var(--border-primary)" }}>
              <div className="tide-eyebrow">Toolchain</div>
              <div className="flex flex-col gap-1.5 text-sm">
                <Link to="/docs" hash="install" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Install CLI</Link>
                <Link to="/docs" hash="docker" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Docker Builder</Link>
                <Link to="/docs" hash="packages" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Package Sandbox</Link>
                <Link to="/stdlib" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Standard Library</Link>
              </div>
            </div>

            <div className="p-6 flex flex-col gap-3">
              <div className="tide-eyebrow">Resources</div>
              <div className="flex flex-col gap-1.5 text-sm">
                <a href="https://github.com/TimiBolu/tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>GitHub Repo</a>
                <a href="https://github.com/TimiBolu/tide/blob/main/SPEC.md" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>SPEC.md</a>
                <a href="https://github.com/TimiBolu/tide/pkgs/container/tide" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>GHCR Container</a>
                <a href="/install.sh" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>install.sh</a>
                <a href="https://github.com/sponsors/TimiBolu" target="_blank" rel="noreferrer" className="no-underline hover:underline" style={{ color: "var(--text-primary)" }}>Sponsor Tide</a>
              </div>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
