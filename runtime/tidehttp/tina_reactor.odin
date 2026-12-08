package tidehttp

import "base:runtime"
import tina "tide:tina"
import "core:fmt"
import "core:mem"
import "core:net"
import "core:strconv"
import "core:strings"
import "core:sync"
import "core:time"

// ============================================================================
// Tide HTTP/1.1 Thread-per-Core Reactor (Powered by Tina)
// - 1 OS thread per Shard (kqueue / io_uring / IOCP)
// - SO_REUSEPORT listener per Shard (kernel load-balancing, zero accept lock)
// - Pre-allocated Grand Arena (zero malloc on the hot request path)
// - HTTP/1.1 Keep-Alive connection reuse inside ConnIsolate
// - Non-blocking outbound HTTP (`http_fetch`, `http_fetch_post`) via Tina's
//   IoOp_Connect / IoOp_Send / IoOp_Recv state machine (zero async/await coloring!)
// ============================================================================

@(private = "file")
HTTP_LISTENER_TYPE :: tina.Isolate_Type_Id(0)

@(private = "file")
HTTP_CONN_TYPE :: tina.Isolate_Type_Id(1)

@(private = "file")
HttpHandlerFn :: proc(req_id: i32)

@(private = "file")
FetchCallbackFn :: proc(req_id: i32, status: i32, body: string)

@(private = "file")
ConnPhase :: enum u8 {
	Client_Recv,
	Worker_Pending,
	Upstream_Connect,
	Upstream_Send,
	Upstream_Recv,
	Client_Send,
	Sse_Streaming,
}

@(private)
g_tina_handler: HttpHandlerFn

@(private = "file")
g_tina_addr: [4]u8

@(private = "file")
g_tina_port: u16

@(private = "file")
g_tina_shards: int

@(private = "file")
g_listeners: [8]tina.Isolate_Handle

@(private = "file")
g_rr_cursor: int

@(private, thread_local)
g_active_conn: ^ConnIsolate

@(private = "file", thread_local)
g_fetch_pending: bool

@(private = "file")
ListenerIsolate :: struct {
	listen_fd: tina.FD_Handle,
	shard_idx: int,
}

@(private = "file")
ConnInitArgs :: struct {
	client_fd: tina.FD_Handle,
}

@(private = "file")
ConnIsolate :: struct {
	fd:            tina.FD_Handle,
	upstream_fd:   tina.FD_Handle,
	phase:         ConnPhase,
	keep_alive:    bool,
	on_fetch:      FetchCallbackFn,
	up_addr:       [4]u8,
	up_port:       u16,
	up_method:     [8]u8,
	up_method_len: u8,
	up_host:       [64]u8,
	up_host_len:   u8,
	up_path:       [256]u8,
	up_path_len:   u16,
	up_body:       [512]u8,
	up_body_len:   u16,
	large_resp:    []u8,
	large_off:     int,
	recv_buf:      []u8,
	recv_len:      int,
}

// ============================================================================
// Public Non-Blocking Outbound HTTP Fetch API (called inside http_serve handlers)
// ============================================================================

@(private = "file")
_schedule_fetch :: proc(
	method: string,
	host: string,
	port: i32,
	path: string,
	body: string,
	cb: FetchCallbackFn,
) {
	conn := g_active_conn
	if conn == nil do return

	ip4, ok := net.parse_ip4_address(host)
	if !ok do return

	conn.up_addr = [4]u8{ip4[0], ip4[1], ip4[2], ip4[3]}
	conn.up_port = u16(port)
	conn.on_fetch = cb

	mlen := min(len(method), len(conn.up_method))
	if mlen > 0 do mem.copy(&conn.up_method[0], raw_data(method), mlen)
	conn.up_method_len = u8(mlen)

	hlen := min(len(host), len(conn.up_host))
	if hlen > 0 do mem.copy(&conn.up_host[0], raw_data(host), hlen)
	conn.up_host_len = u8(hlen)

	plen := min(len(path), len(conn.up_path))
	if plen > 0 do mem.copy(&conn.up_path[0], raw_data(path), plen)
	conn.up_path_len = u16(plen)

	blen := min(len(body), len(conn.up_body))
	if blen > 0 do mem.copy(&conn.up_body[0], raw_data(body), blen)
	conn.up_body_len = u16(blen)

	g_fetch_pending = true
}

fetch :: proc(req_id: i32, host: string, port: i32, path: string, cb: FetchCallbackFn) {
	_schedule_fetch("GET", host, port, path, "", cb)
}

fetch_post :: proc(req_id: i32, host: string, port: i32, path: string, body: string, cb: FetchCallbackFn) {
	_schedule_fetch("POST", host, port, path, body, cb)
}

// ============================================================================
// Listener Isolate
// ============================================================================

@(private = "file")
_spawn_local_conn :: proc(client_fd: tina.FD_Handle) {
	init_args := ConnInitArgs{client_fd = client_fd}
	spec := tina.Spawn_Spec {
		group_id     = 0,
		type_id      = HTTP_CONN_TYPE,
		restart_type = .temporary,
		args_size    = u8(size_of(ConnInitArgs)),
		handoff_mode = .Full,
		handoff_fd   = client_fd,
	}
	mem.copy(raw_data(spec.args_payload[:]), &init_args, size_of(ConnInitArgs))
	res := tina.ctx_spawn(spec)
	if _, ok := res.(tina.Spawn_Error); ok {
		_ = tina.ctx_close_fd(client_fd)
	}
}

@(private = "file")
_listener_init :: proc(self_raw: rawptr, args: []u8) -> tina.Isolate_Transition {
	self := tina.self_as(ListenerIsolate, self_raw)
	self_h := tina.ctx_self_handle()
	my_shard := int(tina.extract_shard_id(self_h))
	self.shard_idx = my_shard
	self.listen_fd = tina.FD_HANDLE_NONE
	if my_shard >= 0 && my_shard < len(g_listeners) {
		sync.atomic_store(&g_listeners[my_shard], self_h)
	}

	// On macOS, SO_REUSEPORT does not load-balance TCP accepts across sockets.
	// Bind on shard 0 only and round-robin accepted FDs across shards via Tina FD handoff.
	when ODIN_OS == .Darwin {
		if my_shard > 0 {
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}
	}

	fd, serr := tina.ctx_socket(.AF_INET, .STREAM, .TCP)
	if serr != .None {
		return tina.transition_to_crash(.None)
	}
	self.listen_fd = fd

	_ = tina.ctx_setsockopt(fd, .SOL_SOCKET, .SO_REUSEADDR, true)
	when ODIN_OS != .Darwin {
		_ = tina.ctx_setsockopt(fd, .SOL_SOCKET, .SO_REUSEPORT, true)
	}

	bind_addr := tina.Socket_Address_Inet4 {
		address = g_tina_addr,
		port    = g_tina_port,
	}
	if berr := tina.ctx_bind(fd, bind_addr); berr != .None {
		_ = tina.ctx_close_fd(fd)
		return tina.transition_to_crash(.None)
	}
	if lerr := tina.ctx_listen(fd, 4096); lerr != .None {
		_ = tina.ctx_close_fd(fd)
		return tina.transition_to_crash(.None)
	}

	if tina.ctx_submit_io(tina.IoOp_Accept{listen_fd = fd}) != .ok {
		return tina.transition_to_crash(.None)
	}
	return tina.ISOLATE_TRANSITION_WAIT_IO
}

@(private = "file")
_listener_handler :: proc(self_raw: rawptr, message: ^tina.Message) -> tina.Isolate_Transition {
	self := tina.self_as(ListenerIsolate, self_raw)

	if message.tag == tina.IO_TAG_ACCEPT_COMPLETE {
		if message.io.result >= 0 && message.io.fd != tina.FD_HANDLE_NONE {
			client_fd := message.io.fd
			handed_off := false
			when ODIN_OS == .Darwin {
				if self.listen_fd != tina.FD_HANDLE_NONE && g_tina_shards > 1 {
					target := g_rr_cursor % g_tina_shards
					g_rr_cursor += 1
					if target > 0 {
						dst := sync.atomic_load(&g_listeners[target])
						if dst != tina.ISOLATE_HANDLE_NONE {
							if tina.ctx_fd_handoff(dst, client_fd) == .ok {
								handed_off = true
							}
						}
					}
				}
			}
			if !handed_off {
				_spawn_local_conn(client_fd)
			}
		}
		if self.listen_fd != tina.FD_HANDLE_NONE {
			if tina.ctx_submit_io(tina.IoOp_Accept{listen_fd = self.listen_fd}) != .ok {
				return tina.transition_to_crash(.None)
			}
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}
		return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
	}

	return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
}

// ============================================================================
// Connection Isolate (5-State Non-Blocking HTTP + Outbound Fetch Machine)
// ============================================================================

@(private = "file")
_conn_init :: proc(self_raw: rawptr, args: []u8) -> tina.Isolate_Transition {
	self := tina.self_as(ConnIsolate, self_raw)
	conn := tina.payload_as(ConnInitArgs, args)
	self.fd = conn.client_fd
	self.upstream_fd = tina.FD_HANDLE_NONE
	self.phase = .Client_Recv
	self.keep_alive = true

	if self.fd == tina.FD_HANDLE_NONE {
		return tina.ISOLATE_TRANSITION_DONE
	}

	_ = tina.ctx_setsockopt(self.fd, .IPPROTO_TCP, .TCP_NODELAY, true)
	if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 16384}) != .ok {
		_ = tina.ctx_close_fd(self.fd)
		return tina.ISOLATE_TRANSITION_DONE
	}
	return tina.ISOLATE_TRANSITION_WAIT_IO
}

@(private = "file")
_conn_close_upstream :: #force_inline proc(self: ^ConnIsolate) {
	if self.upstream_fd != tina.FD_HANDLE_NONE {
		_ = tina.ctx_close_fd(self.upstream_fd)
		self.upstream_fd = tina.FD_HANDLE_NONE
	}
}

@(private = "file")
_conn_close :: #force_inline proc(self: ^ConnIsolate) -> tina.Isolate_Transition {
	if len(self.large_resp) > 0 {
		delete(self.large_resp, runtime.default_allocator())
		self.large_resp = nil
		self.large_off = 0
	}
	if len(self.recv_buf) > 0 {
		delete(self.recv_buf, runtime.default_allocator())
		self.recv_buf = nil
		self.recv_len = 0
	}
	if self.phase == .Sse_Streaming {
		_sse_unregister(tina.ctx_self_handle())
	}
	_conn_close_upstream(self)
	if self.fd != tina.FD_HANDLE_NONE {
		if tina.ctx_submit_io(tina.IoOp_Close{fd = self.fd}) == .ok {
			self.fd = tina.FD_HANDLE_NONE
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}
		_ = tina.ctx_close_fd(self.fd)
		self.fd = tina.FD_HANDLE_NONE
	}
	return tina.ISOLATE_TRANSITION_DONE
}

@(private = "file")
_send_next_large_chunk :: proc(self: ^ConnIsolate, slot_in: []u8 = nil) -> tina.Isolate_Transition {
	rem := len(self.large_resp) - self.large_off
	if rem <= 0 {
		delete(self.large_resp, runtime.default_allocator())
		self.large_resp = nil
		self.large_off = 0
		if !self.keep_alive {
			return _conn_close(self)
		}
		self.phase = .Client_Recv
		if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 16384}) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO
	}
	send_slot := slot_in
	if len(send_slot) == 0 {
		send_slot = tina.ctx_claim_send_slot()
	}
	n := rem
	if n > len(send_slot) {
		n = len(send_slot)
	}
	copy(send_slot[:n], self.large_resp[self.large_off:self.large_off + n])
	self.large_off += n
	self.phase = .Client_Send
	if tina.ctx_io_send_staged(self.fd, u32(n)) != .ok {
		return _conn_close(self)
	}
	return tina.ISOLATE_TRANSITION_WAIT_IO
}

@(private = "file")
_flush_client_response :: proc(self: ^ConnIsolate) -> tina.Isolate_Transition {
	conn_str := self.keep_alive ? "keep-alive" : "close"
	reason := status_reason(g_req.status)
	hdr := fmt.aprintf(
		"HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Content-Type, Authorization, X-Loggr-Key\r\nAccess-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS\r\n%sConnection: %s\r\n\r\n",
		g_req.status,
		reason,
		g_req.resp_ctype,
		len(g_req.resp_body),
		g_req.extra_headers,
		conn_str,
		allocator = context.temp_allocator,
	)
	total_len := len(hdr) + len(g_req.resp_body)
	send_slot := tina.ctx_claim_send_slot()

	if total_len <= len(send_slot) {
		copy(send_slot[:len(hdr)], transmute([]u8)hdr)
		copy(send_slot[len(hdr):total_len], transmute([]u8)g_req.resp_body)
		g_req.active = false
		self.phase = .Client_Send
		if tina.ctx_io_send_staged(self.fd, u32(total_len)) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO
	}

	// Large response (> 16KB, e.g. static JS bundle or big JSON list): stream in chunks
	if len(self.large_resp) > 0 {
		delete(self.large_resp, runtime.default_allocator())
	}
	self.large_resp = make([]u8, total_len, runtime.default_allocator())
	copy(self.large_resp[:len(hdr)], transmute([]u8)hdr)
	copy(self.large_resp[len(hdr):total_len], transmute([]u8)g_req.resp_body)
	self.large_off = 0
	g_req.active = false
	return _send_next_large_chunk(self, send_slot)
}

@(private = "file")
_parse_http_response :: proc(raw: string) -> (status: i32, body: string) {
	status = 200
	head_end := strings.index(raw, "\r\n\r\n")
	head := raw
	if head_end >= 0 {
		head = raw[:head_end]
		body = raw[head_end + 4:]
	}
	line_end := strings.index(head, "\r\n")
	status_line := line_end >= 0 ? head[:line_end] : head
	// "HTTP/1.1 200 OK"
	sp1 := strings.index_byte(status_line, ' ')
	if sp1 >= 0 && sp1 + 1 < len(status_line) {
		rest := status_line[sp1 + 1:]
		sp2 := strings.index_byte(rest, ' ')
		code_str := sp2 >= 0 ? rest[:sp2] : rest
		if v, ok := strconv.parse_int(code_str); ok {
			status = i32(v)
		}
	}
	return status, body
}

@(private = "file")
_finish_upstream_callback :: proc(self: ^ConnIsolate, status: i32, body: string) -> tina.Isolate_Transition {
	_conn_close_upstream(self)
	cb := self.on_fetch
	self.on_fetch = nil

	req_arena_reset()
	g_req = Request_State {
		started_at = time.now(),
		status     = 200,
		resp_body  = "",
		resp_ctype = "application/json",
		active     = true,
	}
	if cb != nil {
		prev_alloc := context.allocator
		context.allocator = context.temp_allocator
		// `body` points into a reactor buffer. Hand the callback a copy in scratch.
		cb(1, status, to_scratch(body))
		context.allocator = prev_alloc
	}
	return _flush_client_response(self)
}

@(private = "file")
_conn_handler :: proc(self_raw: rawptr, message: ^tina.Message) -> tina.Isolate_Transition {
	self := tina.self_as(ConnIsolate, self_raw)

	switch message.tag {
	case tina.IO_TAG_RECV_COMPLETE:
		if self.phase == .Upstream_Recv {
			if message.io.result <= 0 {
				return _finish_upstream_callback(self, 502, "")
			}
			data := tina.ctx_read_io_slot(message.io.buffer_index, u32(message.io.result))
			up_status, up_body := _parse_http_response(string(data))
			return _finish_upstream_callback(self, up_status, up_body)
		}

		// Client_Recv
		if message.io.result <= 0 {
			return _conn_close(self)
		}

		data := tina.ctx_read_io_slot(message.io.buffer_index, u32(message.io.result))
		raw: string
		if len(self.recv_buf) > 0 {
			need := self.recv_len + len(data)
			if need > len(self.recv_buf) {
				nb := make([]u8, max(need, len(self.recv_buf) * 2), runtime.default_allocator())
				copy(nb[:self.recv_len], self.recv_buf[:self.recv_len])
				delete(self.recv_buf, runtime.default_allocator())
				self.recv_buf = nb
			}
			copy(self.recv_buf[self.recv_len:need], data)
			self.recv_len = need
			raw = string(self.recv_buf[:self.recv_len])
		} else {
			raw = string(data)
		}

		// Handle split-packet HTTP requests (headers in packet 1, body in packet 2)
		hdr_end := strings.index(raw, "\r\n\r\n")
		if hdr_end < 0 {
			if len(self.recv_buf) == 0 {
				self.recv_buf = make([]u8, max(len(data) * 2, 4096), runtime.default_allocator())
				copy(self.recv_buf[:len(data)], data)
				self.recv_len = len(data)
			}
			if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 16384}) != .ok {
				return _conn_close(self)
			}
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}
		// Check Content-Length to ensure full POST/PATCH body has arrived
		cl_val := 0
		head_part := raw[:hdr_end]
		if cl_idx := strings.index(strings.to_lower(head_part, context.temp_allocator), "content-length:"); cl_idx >= 0 {
			rest := head_part[cl_idx + 15:]
			if nl := strings.index(rest, "\r\n"); nl >= 0 {
				rest = rest[:nl]
			}
			if v, ok := strconv.parse_int(strings.trim_space(rest)); ok && v > 0 {
				cl_val = v
			}
		}
		body_have := len(raw) - (hdr_end + 4)
		if cl_val > 0 && body_have < cl_val {
			if len(self.recv_buf) == 0 {
				total_need := hdr_end + 4 + cl_val
				self.recv_buf = make([]u8, total_need, runtime.default_allocator())
				copy(self.recv_buf[:len(data)], data)
				self.recv_len = len(data)
			}
			if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 16384}) != .ok {
				return _conn_close(self)
			}
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}
		defer if len(self.recv_buf) > 0 {
			delete(self.recv_buf, runtime.default_allocator())
			self.recv_buf = nil
			self.recv_len = 0
		}

		ta := context.temp_allocator

		sync.atomic_add(&g_server.req_count, 1)

		// Offload HTTP handler execution to the 32-thread worker pool so this Tina
		// shard stays 100% non-blocking (zero Head-of-Line blocking on slow outbound I/O).
		my_h := tina.ctx_self_handle()
		my_shard := int(tina.extract_shard_id(my_h))
		if _wp_submit(my_h, my_shard, raw) {
			self.phase = .Worker_Pending
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}

		// Queue full fallback: 503 Service Unavailable
		g_req = Request_State {
			started_at = time.now(),
			status     = 503,
			resp_body  = `{"error":"server busy"}`,
			resp_ctype = "application/json",
			active     = true,
		}
		return _flush_client_response(self)

	case WORKER_DONE_TAG:
		ref := tina.payload_as(WorkerResultRef, message.user.payload[:])
		res := ref.res
		if res == nil || self.phase != .Worker_Pending {
			_wp_free_result(res)
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}
		defer _wp_free_result(res)

		self.keep_alive = res.keep_alive
		if res.sse_wanted {
			_ = _sse_register(tina.ctx_self_handle(), res.sse_topic)
			self.phase = .Sse_Streaming
			self.keep_alive = true
			send_slot := tina.ctx_claim_send_slot()
			hdr := fmt.bprintf(
				send_slot,
				"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\nAccess-Control-Allow-Origin: *\r\nX-Accel-Buffering: no\r\n\r\nevent: connected\ndata: {{\"topic\":%q}}\n\n",
				res.sse_topic,
			)
			tina.ctx_register_timer(25_000 * 1_000_000, SSE_KEEPALIVE_TAG)
			if tina.ctx_io_send_staged(self.fd, u32(len(hdr))) != .ok {
				return _conn_close(self)
			}
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}

		g_req = Request_State {
			started_at    = time.now(),
			status        = res.status,
			resp_body     = res.resp_body,
			resp_ctype    = res.resp_ctype,
			extra_headers = res.extra_headers,
			active        = true,
		}
		tr := _flush_client_response(self)
		// `res` is freed on return. Leave nothing in g_req pointing at it.
		g_req = {}
		return tr

	case tina.IO_TAG_CONNECT_COMPLETE:
		if self.phase != .Upstream_Connect || message.io.result < 0 {
			return _finish_upstream_callback(self, 502, "")
		}

		method := string(self.up_method[:self.up_method_len])
		host := string(self.up_host[:self.up_host_len])
		path := string(self.up_path[:self.up_path_len])
		body := string(self.up_body[:self.up_body_len])

		send_slot := tina.ctx_claim_send_slot()
		req_str: string
		if len(body) > 0 {
			req_str = fmt.bprintf(
				send_slot,
				"%s %s HTTP/1.1\r\nHost: %s:%d\r\nContent-Type: application/json\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s",
				method,
				path,
				host,
				self.up_port,
				len(body),
				body,
			)
		} else {
			req_str = fmt.bprintf(
				send_slot,
				"%s %s HTTP/1.1\r\nHost: %s:%d\r\nConnection: close\r\n\r\n",
				method,
				path,
				host,
				self.up_port,
			)
		}

		self.phase = .Upstream_Send
		if tina.ctx_io_send_staged(self.upstream_fd, u32(len(req_str))) != .ok {
			return _finish_upstream_callback(self, 502, "")
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case tina.IO_TAG_SEND_COMPLETE:
		if self.phase == .Sse_Streaming {
			if message.io.result < 0 {
				return _conn_close(self)
			}
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}
		if self.phase == .Upstream_Send {
			if message.io.result < 0 {
				return _finish_upstream_callback(self, 502, "")
			}
			self.phase = .Upstream_Recv
			if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.upstream_fd, buffer_size_max = 4096}) != .ok {
				return _finish_upstream_callback(self, 502, "")
			}
			return tina.ISOLATE_TRANSITION_WAIT_IO
		}

		// Client_Send
		if message.io.result < 0 {
			return _conn_close(self)
		}
		if len(self.large_resp) > 0 {
			return _send_next_large_chunk(self)
		}
		if !self.keep_alive {
			return _conn_close(self)
		}
		self.phase = .Client_Recv
		if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 16384}) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case SSE_EVENT_TAG:
		if self.phase != .Sse_Streaming {
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}
		ref := tina.payload_as(SseEventRef, message.user.payload[:])
		send_slot := tina.ctx_claim_send_slot()
		chunk := _sse_format_ring_entry(ref.ring_idx, send_slot)
		if tina.ctx_io_send_staged(self.fd, u32(len(chunk))) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case SSE_KEEPALIVE_TAG:
		if self.phase != .Sse_Streaming {
			return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
		}
		tina.ctx_register_timer(25_000 * 1_000_000, SSE_KEEPALIVE_TAG)
		send_slot := tina.ctx_claim_send_slot()
		chunk := fmt.bprintf(send_slot, ": keepalive\n\n")
		if tina.ctx_io_send_staged(self.fd, u32(len(chunk))) != .ok {
			return _conn_close(self)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case tina.IO_TAG_CLOSE_COMPLETE:
		return tina.ISOLATE_TRANSITION_DONE

	case:
		return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
	}
}

serve :: proc(host: string, port: i32, shards: i32, handler: HttpHandlerFn) {
	ip4, ok := net.parse_ip4_address(host)
	if !ok {
		fmt.eprintfln("[tide/http] invalid IPv4 host: %s", host)
		return
	}

	g_tina_addr = [4]u8{ip4[0], ip4[1], ip4[2], ip4[3]}
	g_tina_port = u16(port)
	g_tina_handler = handler

	g_server = Server_State {
		started_at = time.now(),
		req_count  = 0,
		active     = true,
	}

	n_shards := shards > 0 ? int(shards) : 1
	if n_shards > 8 do n_shards = 8
	// On macOS, SO_REUSEPORT does not load-balance accepts across sockets.
	// Since handlers run on the 32-thread worker pool, 1 non-blocking kqueue shard
	// handles 50k+ req/s with zero cross-shard FD-handoff contention.
	when ODIN_OS == .Darwin {
		n_shards = 1
	}
	g_tina_shards = n_shards
	g_rr_cursor = 0
	for i in 0 ..< len(g_listeners) {
		g_listeners[i] = tina.ISOLATE_HANDLE_NONE
	}

	max_conns_per_shard :: 256

	_wp_start()

	types := [3]tina.IsolateTypeDescriptor {
		{
			id                = HTTP_LISTENER_TYPE,
			slot_count        = 1,
			stride            = size_of(ListenerIsolate),
			soa_metadata_size = size_of(tina.Isolate_Metadata),
			init_handler      = _listener_init,
			handler_fn        = _listener_handler,
			mailbox_capacity  = 16,
		},
		{
			id                = HTTP_CONN_TYPE,
			slot_count        = max_conns_per_shard,
			stride            = size_of(ConnIsolate),
			soa_metadata_size = size_of(tina.Isolate_Metadata),
			init_handler      = _conn_init,
			handler_fn        = _conn_handler,
			mailbox_capacity  = 16,
		},
		{
			id                = HTTP_BRIDGE_TYPE,
			slot_count        = 1,
			stride            = size_of(BridgeIsolate),
			soa_metadata_size = size_of(tina.Isolate_Metadata),
			init_handler      = _bridge_init,
			handler_fn        = _bridge_handler,
			mailbox_capacity  = 16,
		},
	}

	children := [2]tina.Child_Spec {
		tina.Static_Child_Spec{type_id = HTTP_LISTENER_TYPE, restart_type = .permanent},
		tina.Static_Child_Spec{type_id = HTTP_BRIDGE_TYPE, restart_type = .permanent},
	}

	root_group := tina.Group_Spec {
		strategy                = .One_For_One,
		restart_count_max       = 16,
		window_duration_ticks   = 5_000,
		children                = children[:],
		child_count_dynamic_max = max_conns_per_shard,
	}

	shard_specs: [8]tina.ShardSpec
	for s in 0 ..< n_shards {
		shard_specs[s] = tina.ShardSpec {
			shard_id    = tina.Shard_Id(s),
			root_group  = root_group,
			target_core = -1,
		}
	}

	spec := tina.SystemSpec {
		quarantine_policy = .Quarantine,
		watchdog = tina.Watchdog_Config {
			check_interval_ms       = 500,
			shard_restart_window_ms = 30_000,
			shard_restart_max       = 3,
			phase_2_threshold       = 2,
		},
		shard_count               = u8(n_shards),
		types                     = types[:],
		shard_specs               = shard_specs[:n_shards],
		timer_resolution_ns       = 1_000_000,
		pool_slot_count           = 4096,
		timer_entry_count         = 256,
		log_ring_size             = 65536,
		default_ring_size         = 16,
		scratch_memory_size       = 2 * 1024 * 1024,
		fd_table_slot_count       = max_conns_per_shard * 2 + 32,
		fd_entry_size             = size_of(tina.FD_Entry),
		fd_handoff_entry_count    = n_shards > 1 ? 64 : 0,
		supervision_groups_max    = 4,
		reactor_buffer_slot_count = max_conns_per_shard,
		reactor_buffer_slot_size  = 16384,
		staging_slot_count        = max_conns_per_shard,
		staging_slot_size         = 16384,
		transfer_slot_count       = 16,
		transfer_slot_size        = 16384,
		shutdown_timeout_ms       = 2_000,
	}

	fmt.printf(
		"[tide/http] Tina reactor listening on http://%s:%d (%d shard%s, %d conns/shard, async outbound fetch enabled)\n",
		host,
		port,
		n_shards,
		n_shards == 1 ? "" : "s",
		max_conns_per_shard,
	)
	tina.tina_start(&spec)
}
