import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/stdlib")({
  head: () => ({
    meta: [{ title: "Standard Library | Tide Language" }],
  }),
  component: StdlibPage,
});

interface StdModule {
  name: string;
  capability: "pure" | "io" | "net" | "os";
  summary: string;
  exports: string[];
  example: string;
}

const MODULES: StdModule[] = [
  {
    name: "std/fs",
    capability: "io",
    summary: "Database-grade positional file I/O, fsync durability, flock advisory locks, and atomic POSIX renames.",
    exports: [
      "fs_open(path, flags): i32",
      "fs_close(fd): bool",
      "fs_pread(fd, buf, offset): i32",
      "fs_pwrite(fd, buf, offset): i32",
      "fs_sync(fd): bool",
      "fs_size(fd): i64",
      "fs_truncate(fd, size): bool",
      "fs_lock(fd, exclusive): bool",
      "fs_unlock(fd): bool",
      "fs_rename(old, new): bool",
      "fs_list_dir(path): string",
    ],
    example: `import "std/fs";
let fd = fs_open("/tmp/wal.bin", FS_RDWR + FS_CREATE);
assert(fs_lock(fd, true));
assert(fs_sync(fd));`,
  },
  {
    name: "std/bytes",
    capability: "pure",
    summary: "Little/big-endian integer framing, slice copy/compare, and Castagnoli CRC32C checksums.",
    exports: [
      "bytes_read_u16_le / bytes_write_u16_le",
      "bytes_read_u32_le / bytes_write_u32_le",
      "bytes_read_u64_le / bytes_write_u64_le",
      "bytes_read_u32_be / bytes_write_u64_be",
      "bytes_copy / bytes_zero / bytes_cmp",
      "bytes_write_str / bytes_read_str",
      "bytes_crc32c(buf: u8[]): u32",
    ],
    example: `import "std/bytes";
arena a {
    var frame = a.alloc(u8, 32);
    bytes_write_u64_le(frame, 0, 42);
    let crc = bytes_crc32c(frame[0..28]);
}`,
  },
  {
    name: "std/crypto",
    capability: "pure",
    summary: "Modern AEAD and ECDH backed by Odin core:crypto: X25519, HKDF-SHA256, XChaCha20-Poly1305, SHA-256, HMAC.",
    exports: [
      "crypto_rand_hex(n_bytes): string",
      "crypto_sha256_hex(data): string",
      "crypto_hmac_sha256_hex(key, msg): string",
      "crypto_const_eq(a, b): bool",
      "crypto_x25519_keygen / public / shared",
      "crypto_hkdf_sha256(ikm, salt, info, len)",
      "crypto_xchacha20poly1305_seal / open",
    ],
    example: `import "std/crypto";
let sec = crypto_x25519_keygen();
let pub_k = crypto_x25519_public(sec);
let digest = crypto_sha256_hex(pub_k);`,
  },
  {
    name: "std/http",
    capability: "net",
    summary: "Native HTTP/1.1 + SSE server runtime with keep-alive, path/query routing, static file serving, and pub/sub streams.",
    exports: [
      "http_listen(host, port, handler)",
      "req_method / req_path / req_query / req_body",
      "res_json(req, status, body)",
      "sse_subscribe(req, channel)",
      "sse_publish(channel, event, payload)",
    ],
    example: `import "std/http";
fn handler(req: i32): void {
    res_json(req, 200, json { status: "ok" });
}`,
  },
  {
    name: "std/http_client",
    capability: "net",
    summary: "Full HTTPS/TLS client backed by libcurl with custom headers, timeouts, no-redirect mode, and Unix domain sockets.",
    exports: [
      "http_client_get(url, headers, timeout_ms): i32",
      "http_client_post(url, body, headers, timeout_ms): i32",
      "http_client_request_no_redirect(...): i32",
      "http_client_unix_request(sock, method, path, ...): i32",
      "http_client_last_body / last_error",
    ],
    example: `import "std/http_client";
let st = http_client_get("https://tidelang.org/install.sh", "", 5000);
println("HTTP \${st}: \${http_client_last_body().len} bytes");`,
  },
  {
    name: "std/io",
    capability: "io",
    summary: "Environment variables, file helpers, CLI arguments, stdin, thread-safe KV cache, O(N) string builder, and safe subprocess exec.",
    exports: [
      "io_env(key, fallback): string",
      "io_read_file / io_write_file / io_file_exists",
      "io_kv_set / io_kv_get / io_kv_clear_prefix",
      "io_args_len / io_arg(i)",
      "str_buf_reset / str_buf_push / str_buf_finish",
      "io_exec(bin, args_nl, timeout_ms) / io_exec_stdout",
    ],
    example: `import "std/io";
let port = io_env("PORT", "8090").parse_i64(8090);
io_kv_set("port", "\${port}");`,
  },
  {
    name: "std/json_dyn",
    capability: "pure",
    summary: "O(1) cached dynamic JSON inspection paired with Tide's first-class Json dot/index/coalesce syntax.",
    exports: [
      "json_is_valid(raw): bool",
      "json_array_len / json_array_get",
      "json_obj_len / json_has_key",
      "json_get_str / json_get_i64 / json_get_bool",
      "json_quote_str(s): string",
    ],
    example: `let doc = json_from(raw);
let svc = doc.service ?? "unknown";
let count = doc.items.len;`,
  },
  {
    name: "std/result",
    capability: "pure",
    summary: "Generic Result<T, E> and Option<T> tagged unions with inferred Ok/Err/Some/None constructors and ? propagation.",
    exports: [
      "union Result<T, E> { Ok: T; Err: E; }",
      "union Option<T> { Some: T; None; }",
    ],
    example: `import "std/result";
fn load(id: string): Result<i32, string> {
    if (id.len == 0) { return Err("empty id"); }
    return Ok(42);
}`,
  },
  {
    name: "std/tina",
    capability: "pure",
    summary: "Low-level bindings to the bundled Tina thread-per-core runtime that powers Tide's isolate actors, Grand Arena, and Timer Wheel.",
    exports: [
      "spawn(IsolateType): Handle<IsolateType>",
      "send(handle, msg): i32",
      "after(delay_ms, timer_id): void",
      "self_handle(): i64",
      "run_isolates(shards, RootIsolate): void",
      "stop_isolates(): void",
    ],
    example: `// High-level Tide isolates lower directly to Tina shards
let h = spawn(Worker);
_ = send(h, Job { id: 1 });
after(1000, 1);`,
  },
];

function StdlibPage() {
  const [query, setQuery] = React.useState("");
  const [capFilter, setCapFilter] = React.useState<"all" | "pure" | "io" | "net">("all");

  const filtered = MODULES.filter((m) => {
    if (capFilter !== "all" && m.capability !== capFilter) return false;
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      m.name.toLowerCase().includes(q) ||
      m.summary.toLowerCase().includes(q) ||
      m.exports.some((e) => e.toLowerCase().includes(q))
    );
  });

  return (
    <>
      <section className="flex flex-col gap-y-4">
        <div className="tide-eyebrow">// STANDARD LIBRARY</div>
        <h1 className="tide-h1">Standard Library Reference</h1>
        <p>
          Every standard library module maps directly to auditable Odin packages with explicit capability tags for
          Tide's compile-time supply-chain sandbox.
        </p>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter modules or symbols (e.g. crc32c, x25519, fs_sync)..."
            className="flex-1 min-w-[240px] px-3 py-1.5 text-sm outline-none"
            style={{
              backgroundColor: "var(--bg-secondary)",
              color: "var(--text-contrast)",
              border: "1px solid var(--border-primary)",
            }}
          />
          <div className="flex items-center">
            {(["all", "pure", "io", "net"] as const).map((cap) => {
              const active = capFilter === cap;
              return (
                <button
                  key={cap}
                  type="button"
                  onClick={() => setCapFilter(cap)}
                  className="px-3 py-1.5 text-sm font-semibold cursor-pointer"
                  style={{
                    backgroundColor: active ? "var(--bg-inverted)" : "var(--bg-primary)",
                    color: active ? "var(--text-inverted)" : "var(--text-primary)",
                    border: "1px solid var(--border-primary)",
                    marginLeft: "-1px",
                  }}
                >
                  {cap}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="flex flex-col gap-y-6">
        {filtered.map((mod) => (
          <article
            key={mod.name}
            className="p-5 flex flex-col gap-y-3"
            style={{ border: "1px solid var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold m-0" style={{ color: "var(--text-contrast)" }}>{mod.name}</h2>
              <span
                className="px-2 py-0.5 text-xs font-bold uppercase"
                style={{
                  backgroundColor: mod.capability === "pure" ? "var(--signal-ok)" : "var(--accent)",
                  color: "#061018",
                }}
              >
                cap: {mod.capability}
              </span>
            </div>
            <p className="m-0 text-sm">{mod.summary}</p>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
              <ul className="tide-list text-sm m-0">
                {mod.exports.map((sym) => (
                  <li key={sym}>
                    <code style={{ color: "var(--text-contrast)" }}>{sym}</code>
                  </li>
                ))}
              </ul>
              <pre className="tide-pre" style={{ backgroundColor: "var(--bg-primary)" }}>{mod.example}</pre>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
