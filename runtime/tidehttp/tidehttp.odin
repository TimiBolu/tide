package tidehttp

import "base:runtime"
import "core:encoding/json"
import "core:fmt"
import "core:mem"
import "core:mem/virtual"
import "core:net"
import "core:strconv"
import "core:strings"
import "core:sync"
import "core:time"

// ============================================================================
// Tide HTTP/1.1 Server Library (Odin Backend)
// Provides clean Express/Chi-style routing, :param extraction, query strings,
// JSON parsing & building, CORS, and per-request O(1) arena cleanup.
// ============================================================================

@(private)
Server_State :: struct {
	listener:   net.TCP_Socket,
	started_at: time.Time,
	req_count:  i32,
	active:     bool,
}

@(private)
Request_State :: struct {
	sock:        net.TCP_Socket,
	started_at:  time.Time,
	method:      string,
	raw_path:    string,
	path:        string,
	query:       string,
	body:        string,
	headers:     map[string]string,
	params:      map[string]string,
	query_map:   map[string]string,
	json_root:   json.Value,
	has_json:    bool,
	status:        i32,
	resp_body:     string,
	resp_ctype:    string,
	extra_headers: string,
	sent:          bool,
	active:        bool,
}

@(private)
g_server: Server_State
@(private, thread_local)
g_req: Request_State
// Everything g_req points to lives here, never in scratch: the request line,
// headers, params, parsed JSON, the response body and the extra headers.
// One arena per thread, emptied when that thread starts its next request.
@(private, thread_local)
g_req_arena: virtual.Arena
// The JSON builder is kept between calls, so it is heap-backed and reused.
@(private, thread_local)
g_jb: strings.Builder
@(private, thread_local)
g_jb_inited: bool
@(private, thread_local)
g_jb_needs_comma: [16]bool
@(private, thread_local)
g_jb_depth: int

@(private)
req_allocator :: proc() -> mem.Allocator {
	return virtual.arena_allocator(&g_req_arena)
}

// Drop the previous request's state on this thread.
@(private)
req_arena_reset :: proc() {
	g_req = {}
	g_sse_pending = false
	g_sse_topic = ""
	free_all(req_allocator())
}

// Copy a string the runtime owns into the caller's scratch before handing it to Tide.
@(private)
to_scratch :: proc(s: string) -> string {
	if len(s) == 0 do return ""
	return strings.clone(s, context.temp_allocator)
}

// Copy a string Tide passed in into the request arena, so it outlives the call.
@(private)
to_req :: proc(s: string) -> string {
	if len(s) == 0 do return ""
	return strings.clone(s, req_allocator())
}

// ============================================================================
// Server Lifecycle
// ============================================================================

listen :: proc(host: string, port: i32) -> i32 {
	addr, ok := net.parse_ip4_address(host)
	if !ok do return -1
	ep := net.Endpoint{address = addr, port = int(port)}
	sock, err := net.listen_tcp(ep)
	if err != nil do return -1

	g_server = Server_State{
		listener   = sock,
		started_at = time.now(),
		req_count  = 0,
		active     = true,
	}
	fmt.printf("[tide/http] listening on http://%s:%d\n", host, port)
	return 1
}

close_server :: proc(server_id: i32) {
	if server_id > 0 && g_server.active {
		net.close(g_server.listener)
		g_server.active = false
	}
}

uptime_ms :: proc() -> i32 {
	if !g_server.active do return 0
	return i32(time.duration_milliseconds(time.since(g_server.started_at)))
}

total_requests :: proc() -> i32 {
	return sync.atomic_load(&g_server.req_count)
}

// ============================================================================
// Request Accept, Parse & Finish (Per-Request Arena Teardown)
// ============================================================================

next_request :: proc(server_id: i32) -> i32 {
	if server_id <= 0 || !g_server.active do return -1

	client, _, err := net.accept_tcp(g_server.listener)
	if err != nil do return -1

	// The caller's scratch is not ours to free: Tide may hold strings there.
	// The request lives in its own arena, emptied here.
	req_arena_reset()
	ta := req_allocator()

	buf := make([]u8, 16384, ta)
	n, rerr := net.recv_tcp(client, buf)
	if rerr != nil || n <= 0 {
		net.close(client)
		return -1
	}

	raw := string(buf[:n])
	sync.atomic_add(&g_server.req_count, 1)

	g_req = Request_State{
		sock       = client,
		started_at = time.now(),
		headers    = make(map[string]string, 16, ta),
		params     = make(map[string]string, 8, ta),
		query_map  = make(map[string]string, 8, ta),
		status     = 404,
		resp_body  = `{"error":"not found"}`,
		resp_ctype = "application/json",
		active     = true,
	}

	parse_raw_http(raw, &g_req, ta)
	return 1
}

@(private)
parse_raw_http :: proc(raw: string, r: ^Request_State, ta: type_of(context.temp_allocator)) {
	head_end := strings.index(raw, "\r\n\r\n")
	head := raw
	if head_end >= 0 {
		head = raw[:head_end]
		r.body = raw[head_end + 4:]
	}

	lines := strings.split(head, "\r\n", ta)
	if len(lines) == 0 do return

	// Request line: METHOD /path?query HTTP/1.1
	parts := strings.split(lines[0], " ", ta)
	if len(parts) >= 2 {
		r.method = parts[0]
		r.raw_path = parts[1]
		qidx := strings.index_byte(r.raw_path, '?')
		if qidx >= 0 {
			r.path = r.raw_path[:qidx]
			r.query = r.raw_path[qidx + 1:]
			parse_query_string(r.query, &r.query_map, ta)
		} else {
			r.path = r.raw_path
		}
	}

	// Headers (lowercased keys)
	for line in lines[1:] {
		colon := strings.index_byte(line, ':')
		if colon > 0 {
			k := strings.to_lower(strings.trim_space(line[:colon]), ta)
			v := strings.trim_space(line[colon + 1:])
			r.headers[k] = v
		}
	}

	// Parse JSON body if present
	trimmed := strings.trim_space(r.body)
	if len(trimmed) > 0 && (trimmed[0] == '{' || trimmed[0] == '[') {
		val, jerr := json.parse(transmute([]u8)trimmed, .JSON, false, ta)
		if jerr == .None {
			r.json_root = val
			r.has_json = true
		}
	}
}

@(private)
parse_query_string :: proc(q: string, out: ^map[string]string, ta: type_of(context.temp_allocator)) {
	pairs := strings.split(q, "&", ta)
	for p in pairs {
		if len(p) == 0 do continue
		eq := strings.index_byte(p, '=')
		if eq >= 0 {
			out[p[:eq]] = p[eq + 1:]
		} else {
			out[p] = "true"
		}
	}
}

finish_request :: proc(req_id: i32) {
	if req_id <= 0 || !g_req.active do return
	defer {
		net.close(g_req.sock)
		g_req.active = false
	}

	ta := context.temp_allocator
	reason := status_reason(g_req.status)
	resp := fmt.aprintf(
		"HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n%s",
		g_req.status,
		reason,
		g_req.resp_ctype,
		len(g_req.resp_body),
		g_req.resp_body,
		allocator = ta,
	)
	_, _ = net.send_tcp(g_req.sock, transmute([]u8)resp)

	elapsed_ms := time.duration_milliseconds(time.since(g_req.started_at))
	fmt.printf("[tide/http] %-6s %-22s -> %d (%.2fms)\n", g_req.method, g_req.raw_path, g_req.status, elapsed_ms)
}

@(private)
status_reason :: proc(code: i32) -> string {
	switch code {
	case 200: return "OK"
	case 201: return "Created"
	case 204: return "No Content"
	case 400: return "Bad Request"
	case 404: return "Not Found"
	case 405: return "Method Not Allowed"
	case 409: return "Conflict"
	case 500: return "Internal Server Error"
	case 507: return "Insufficient Storage"
	}
	return "OK"
}

// ============================================================================
// Pattern Routing (e.g. "/tasks/:id/toggle") & Request Inspection
// ============================================================================

match_route :: proc(req_id: i32, method: string, pattern: string) -> bool {
	if req_id <= 0 || !g_req.active do return false
	if g_req.method != method do return false

	ta := context.temp_allocator
	pat_segs := strings.split(strings.trim(pattern, "/"), "/", ta)
	path_segs := strings.split(strings.trim(g_req.path, "/"), "/", ta)

	if len(pat_segs) != len(path_segs) do return false

	clear(&g_req.params)
	for i in 0 ..< len(pat_segs) {
		ps := pat_segs[i]
		if (len(ps) == 0 || ps[0] != ':') && ps != path_segs[i] {
			return false
		}
	}
	// The route matched. The names come from the caller's pattern, so copy them
	// into the request arena; the values already point into the request.
	if g_req.params.allocator.procedure == nil {
		g_req.params = make(map[string]string, 8, req_allocator())
	}
	for i in 0 ..< len(pat_segs) {
		ps := pat_segs[i]
		if len(ps) > 0 && ps[0] == ':' {
			g_req.params[strings.clone(ps[1:], req_allocator())] = path_segs[i]
		}
	}
	return true
}

req_method :: proc(req_id: i32) -> string {
	return to_scratch(g_req.method)
}

req_path :: proc(req_id: i32) -> string {
	return to_scratch(g_req.path)
}

req_body :: proc(req_id: i32) -> string {
	return to_scratch(g_req.body)
}

req_param :: proc(req_id: i32, key: string) -> string {
	return to_scratch(g_req.params[key] or_else "")
}

req_param_i32 :: proc(req_id: i32, key: string) -> i32 {
	raw := g_req.params[key] or_else ""
	if len(raw) == 0 do return -1
	v, ok := strconv.parse_int(raw)
	if !ok do return -1
	return i32(v)
}

req_query :: proc(req_id: i32, key: string) -> string {
	return to_scratch(g_req.query_map[key] or_else "")
}

req_header :: proc(req_id: i32, key: string) -> string {
	k := strings.to_lower(key, context.temp_allocator)
	return to_scratch(g_req.headers[k] or_else "")
}

req_cookie :: proc(req_id: i32, name: string) -> string {
	raw := g_req.headers["cookie"] or_else ""
	if len(raw) == 0 do return ""
	ta := context.temp_allocator
	parts := strings.split(raw, ";", ta)
	for p in parts {
		trimmed := strings.trim_space(p)
		eq := strings.index_byte(trimmed, '=')
		if eq > 0 && trimmed[:eq] == name {
			return to_scratch(trimmed[eq + 1:])
		}
	}
	return ""
}

res_set_header :: proc(req_id: i32, name: string, value: string) {
	if len(name) == 0 do return
	// Kept until the response is sent, so it goes in the request arena.
	g_req.extra_headers = fmt.aprintf("%s%s: %s\r\n", g_req.extra_headers, name, value, allocator = req_allocator())
}

req_json_str :: proc(req_id: i32, key: string) -> string {
	if !g_req.has_json do return ""
	obj, ok := g_req.json_root.(json.Object)
	if !ok do return ""
	val, exists := obj[key]
	if !exists do return ""
	s, sok := val.(json.String)
	if !sok do return ""
	return to_scratch(s)
}

req_json_bool :: proc(req_id: i32, key: string, fallback: bool) -> bool {
	if !g_req.has_json do return fallback
	obj, ok := g_req.json_root.(json.Object)
	if !ok do return fallback
	val, exists := obj[key]
	if !exists do return fallback
	b, bok := val.(json.Boolean)
	if !bok do return fallback
	return b
}

req_json_has :: proc(req_id: i32, key: string) -> bool {
	if !g_req.has_json do return false
	obj, ok := g_req.json_root.(json.Object)
	if !ok do return false
	_, exists := obj[key]
	return exists
}

// ============================================================================
// Response Writers
// ============================================================================

res_json :: proc(req_id: i32, status: i32, body: string) {
	g_req.status = status
	g_req.resp_body = to_req(body)
	g_req.resp_ctype = "application/json"
	g_req.sent = true
}

res_text :: proc(req_id: i32, status: i32, body: string) {
	g_req.status = status
	g_req.resp_body = to_req(body)
	g_req.resp_ctype = "text/plain"
	g_req.sent = true
}

res_error :: proc(req_id: i32, status: i32, message: string) {
	g_req.status = status
	g_req.resp_body = fmt.aprintf(`{{"error":%q}}`, message, allocator = req_allocator())
	g_req.resp_ctype = "application/json"
	g_req.sent = true
}

res_no_content :: proc(req_id: i32) {
	g_req.status = 204
	g_req.resp_body = ""
	g_req.resp_ctype = "text/plain"
	g_req.sent = true
}

// ============================================================================
// Per-Thread JSON Builder (heap-backed and reused; jb_done copies into scratch)
// ============================================================================

// The builder outlives the call, so it must not sit in scratch or in whatever
// context.allocator happens to be (a per-request arena on worker threads).
@(private)
jb_ensure :: proc() {
	if !g_jb_inited {
		g_jb = strings.builder_make(runtime.default_allocator())
		g_jb_inited = true
	}
}

@(private)
jb_comma :: proc() {
	jb_ensure()
	if g_jb_depth > 0 && g_jb_needs_comma[g_jb_depth - 1] {
		strings.write_byte(&g_jb, ',')
	}
	if g_jb_depth > 0 {
		g_jb_needs_comma[g_jb_depth - 1] = true
	}
}

jb_reset :: proc() {
	jb_ensure()
	strings.builder_reset(&g_jb)
	g_jb_depth = 0
}

jb_begin_obj :: proc() {
	jb_comma()
	strings.write_byte(&g_jb, '{')
	g_jb_needs_comma[g_jb_depth] = false
	g_jb_depth += 1
}

jb_end_obj :: proc() {
	jb_ensure()
	g_jb_depth -= 1
	strings.write_byte(&g_jb, '}')
}

jb_begin_arr :: proc(key: string) {
	jb_comma()
	fmt.sbprintf(&g_jb, "%q:[", key)
	g_jb_needs_comma[g_jb_depth] = false
	g_jb_depth += 1
}

jb_end_arr :: proc() {
	jb_ensure()
	g_jb_depth -= 1
	strings.write_byte(&g_jb, ']')
}

jb_str :: proc(key: string, val: string) {
	jb_comma()
	fmt.sbprintf(&g_jb, "%q:%q", key, val)
}

jb_i32 :: proc(key: string, val: i32) {
	jb_comma()
	fmt.sbprintf(&g_jb, "%q:%d", key, val)
}

jb_bool :: proc(key: string, val: bool) {
	jb_comma()
	fmt.sbprintf(&g_jb, "%q:%t", key, val)
}

jb_done :: proc() -> string {
	return to_scratch(strings.to_string(g_jb))
}

// Safe byte-slice to arena string copy helper
bytes_to_arena_str :: proc(buf: ^[]u8, n: i32) -> string {
	if n <= 0 do return ""
	limit := min(int(n), len(buf^))
	return strings.clone_from_bytes(buf^[:limit], context.temp_allocator)
}
