package tideio

import "base:runtime"
import "core:fmt"
import "core:os"
import "core:os/os2"
import "core:strconv"
import "core:strings"
import "core:sync"
import "core:time"

read_file :: proc(path: string) -> string {
	data, ok := os.read_entire_file(path, context.temp_allocator)
	if !ok do return ""
	return string(data)
}

write_file :: proc(path: string, content: string) -> bool {
	return os.write_entire_file(path, transmute([]u8)content)
}

file_exists :: proc(path: string) -> bool {
	return os.exists(path)
}

delete_file :: proc(path: string) -> bool {
	return os.remove(path) == os.ERROR_NONE
}

get_env :: proc(key: string, fallback: string) -> string {
	val, found := os.lookup_env(key, context.temp_allocator)
	if !found || len(val) == 0 do return fallback
	return val
}

@(private = "file")
g_kv_mu: sync.RW_Mutex
@(private = "file")
g_kv_keys: [256]string
@(private = "file")
g_kv_vals: [256]string
@(private = "file")
g_kv_len: int = 0

// Thread-safe in-memory KV cache (heap-backed + RWLock-protected for fast concurrent reads).
kv_set :: proc(key: string, val: string) {
	sync.rw_mutex_lock(&g_kv_mu)
	defer sync.rw_mutex_unlock(&g_kv_mu)
	heap := runtime.default_allocator()
	for i in 0 ..< g_kv_len {
		if g_kv_keys[i] == key {
			delete(g_kv_vals[i], heap)
			g_kv_vals[i] = strings.clone(val, heap)
			return
		}
	}
	if g_kv_len < len(g_kv_keys) {
		g_kv_keys[g_kv_len] = strings.clone(key, heap)
		g_kv_vals[g_kv_len] = strings.clone(val, heap)
		g_kv_len += 1
	}
}

kv_get :: proc(key: string, fallback: string) -> string {
	sync.rw_mutex_shared_lock(&g_kv_mu)
	defer sync.rw_mutex_shared_unlock(&g_kv_mu)
	for i in 0 ..< g_kv_len {
		if g_kv_keys[i] == key {
			// kv_set frees the stored value when it replaces it. Return a copy in scratch.
			return strings.clone(g_kv_vals[i], context.temp_allocator)
		}
	}
	return fallback
}

kv_clear_prefix :: proc(prefix: string) {
	sync.rw_mutex_lock(&g_kv_mu)
	defer sync.rw_mutex_unlock(&g_kv_mu)
	heap := runtime.default_allocator()
	w := 0
	for i in 0 ..< g_kv_len {
		if strings.has_prefix(g_kv_keys[i], prefix) {
			// The cache owns these copies, so free them when the entry goes.
			delete(g_kv_keys[i], heap)
			delete(g_kv_vals[i], heap)
			continue
		}
		if w != i {
			g_kv_keys[w] = g_kv_keys[i]
			g_kv_vals[w] = g_kv_vals[i]
		}
		w += 1
	}
	g_kv_len = w
}

append_line :: proc(base: string, line: string) -> string {
	return strings.concatenate({base, line, "\n"}, context.temp_allocator)
}

args_len :: proc() -> i32 {
	return i32(len(os.args))
}

arg_at :: proc(i: i32) -> string {
	if i < 0 || int(i) >= len(os.args) do return ""
	return strings.clone(os.args[int(i)], context.temp_allocator)
}

@(private = "file")
g_stdin_eof := false

stdin_eof :: proc() -> bool {
	return g_stdin_eof
}

read_stdin_line :: proc() -> string {
	b := strings.builder_make(context.temp_allocator)
	ch: [1]u8
	for {
		n, err := os.read(os.stdin, ch[:])
		if err != os.ERROR_NONE || n == 0 {
			g_stdin_eof = true
			break
		}
		if ch[0] == '\n' {
			break
		}
		if ch[0] != '\r' {
			strings.write_byte(&b, ch[0])
		}
	}
	return strings.to_string(b)
}

str_trim :: proc(s: string) -> string {
	return strings.trim_space(s)
}

str_lower :: proc(s: string) -> string {
	return strings.to_lower(s, context.temp_allocator)
}

str_upper :: proc(s: string) -> string {
	return strings.to_upper(s, context.temp_allocator)
}

str_slice :: proc(s: string, start: i32, end: i32) -> string {
	st := int(start)
	en := int(end)
	if st < 0 do st = 0
	if en < 0 || en > len(s) do en = len(s)
	if st >= en || st >= len(s) do return ""
	return s[st:en]
}

str_split_len :: proc(s: string, sep: string) -> i32 {
	if len(s) == 0 do return 0
	parts := strings.split(s, sep, context.temp_allocator)
	return i32(len(parts))
}

str_split_at :: proc(s: string, sep: string, idx: i32) -> string {
	if len(s) == 0 || idx < 0 do return ""
	parts := strings.split(s, sep, context.temp_allocator)
	if int(idx) >= len(parts) do return ""
	return parts[int(idx)]
}

str_parse_i64 :: proc(s: string, fallback: i64) -> i64 {
	v, ok := strconv.parse_i64(strings.trim_space(s))
	if !ok do return fallback
	return v
}

url_encode :: proc(s: string) -> string {
	b := strings.builder_make(context.temp_allocator)
	for i in 0 ..< len(s) {
		c := s[i]
		is_unreserved := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~'
		if is_unreserved {
			strings.write_byte(&b, c)
		} else {
			fmt.sbprintf(&b, "%%%02X", c)
		}
	}
	return strings.to_string(b)
}

@(private = "file", thread_local)
g_sb: strings.Builder
@(private = "file", thread_local)
g_sb_inited: bool

// O(N) thread-local string builder (heap-backed so large JSON batches never exhaust scratch arena).
str_buf_reset :: proc() {
	if !g_sb_inited {
		g_sb = strings.builder_make(runtime.default_allocator())
		g_sb_inited = true
	} else {
		strings.builder_reset(&g_sb)
	}
}

str_buf_push :: proc(s: string) {
	if !g_sb_inited {
		str_buf_reset()
	}
	strings.write_string(&g_sb, s)
}

str_buf_finish :: proc() -> string {
	if !g_sb_inited do return ""
	// The builder is reused by the next str_buf_reset. Return a copy in scratch.
	return strings.clone(strings.to_string(g_sb), context.temp_allocator)
}

@(private = "file", thread_local)
g_exec_stdout: string

// The next exec_capture frees this, so callers get a copy in scratch.
exec_last_stdout :: proc() -> string {
	return strings.clone(g_exec_stdout, context.temp_allocator)
}

// Run an external command with newline-separated argv (no shell), capturing stdout.
// Inherits stderr so interactive auth errors remain visible. Returns exit code or -1.
exec_capture :: proc(binary: string, args_nl: string, timeout_ms: i32) -> i32 {
	heap := runtime.default_allocator()
	if len(g_exec_stdout) > 0 {
		delete(g_exec_stdout, heap)
		g_exec_stdout = ""
	}
	if len(binary) == 0 do return -1

	cmd := make([dynamic]string, 0, 16, heap)
	defer delete(cmd)
	append(&cmd, binary)
	if len(args_nl) > 0 {
		parts := strings.split(args_nl, "\n", heap)
		defer delete(parts, heap)
		for p in parts {
			if len(p) > 0 do append(&cmd, p)
		}
	}

	r, w, pipe_err := os2.pipe()
	if pipe_err != nil do return -1

	proc_handle, start_err := os2.process_start({
		command = cmd[:],
		stdout  = w,
		stderr  = os2.stderr,
	})
	os2.close(w)
	if start_err != nil {
		os2.close(r)
		return -1
	}

	out_bytes, _ := os2.read_entire_file(r, heap)
	os2.close(r)

	t := timeout_ms > 0 ? time.Duration(timeout_ms) * time.Millisecond : 15 * time.Second
	state, wait_err := os2.process_wait(proc_handle, t)
	_ = os2.process_close(proc_handle)
	if wait_err != nil {
		delete(out_bytes, heap)
		return -1
	}
	g_exec_stdout = string(out_bytes)
	return i32(state.exit_code)
}
