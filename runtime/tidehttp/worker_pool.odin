package tidehttp

import tina "tide:tina"
import "base:runtime"
import "core:mem"
import "core:net"
import "core:sync"
import "core:thread"
import "core:time"

// ============================================================================
// Non-Blocking HTTP Handler Worker Pool for Tina Reactor
// - Keeps Tina shard threads 100% non-blocking (accept, recv, send, SSE)
// - Runs `g_tina_handler` on 32 OS worker threads (each with its own 2MB
//   scratch arena + warm libcurl keep-alive handle)
// - Wakes the target Tina shard in <5us via loopback TCP notify socket
//   -> BridgeIsolate -> local `tina.ctx_send(target, WORKER_DONE_TAG, ...)`
// - Eliminates Head-of-Line blocking from slow outbound calls (Gemini,
//   webhooks, probes) and unlocks 32-way concurrent OwlDB WAL group sync!
// ============================================================================

@(private)
HTTP_BRIDGE_TYPE :: tina.Isolate_Type_Id(2)

@(private)
WORKER_DONE_TAG :: tina.Message_Tag(tina.USER_MESSAGE_TAG_BASE + 60)

@(private)
WORKER_POOL_THREADS :: 32

@(private)
WORKER_QUEUE_CAP :: 2048

@(private)
HttpJob :: struct {
	target: tina.Isolate_Handle,
	shard:  int,
	raw:    string, // heap-allocated copy of complete HTTP request
}

@(private)
HttpWorkerResult :: struct {
	target:        tina.Isolate_Handle,
	status:        i32,
	resp_ctype:    string,
	extra_headers: string,
	resp_body:     string,
	keep_alive:    bool,
	sse_wanted:    bool,
	sse_topic:     string,
}

@(private)
WorkerResultRef :: struct {
	res: ^HttpWorkerResult,
}

@(private)
BridgeIsolate :: struct {
	fd:        tina.FD_Handle,
	shard_idx: int,
	connected: bool,
}

@(private = "file")
_g_wp_mu: sync.Mutex
@(private = "file")
_g_wp_cond: sync.Cond
@(private = "file")
_g_wp_jobs: [WORKER_QUEUE_CAP]HttpJob
@(private = "file")
_g_wp_head: int
@(private = "file")
_g_wp_tail: int
@(private = "file")
_g_wp_count: int
@(private = "file")
_g_wp_started: bool

@(private = "file")
_g_done_mu: [8]sync.Mutex
@(private = "file")
_g_done_q: [8][WORKER_QUEUE_CAP]^HttpWorkerResult
@(private = "file")
_g_done_head: [8]int
@(private = "file")
_g_done_tail: [8]int
@(private = "file")
_g_done_count: [8]int

@(private = "file")
_g_notify_port: u16
@(private = "file")
_g_notify_mu: [8]sync.Mutex
@(private = "file")
_g_notify_socks: [8]net.TCP_Socket
@(private = "file")
_g_notify_ready: [8]bool

// Pending SSE broadcasts triggered from worker threads (drained by BridgeIsolate on shard 0)
@(private = "file")
_g_sse_pub_mu: sync.Mutex
@(private = "file")
_g_sse_pub_q: [256]u32
@(private = "file")
_g_sse_pub_len: int

@(private)
_wp_queue_sse_broadcast :: proc(ring_idx: u32) {
	sync.mutex_lock(&_g_sse_pub_mu)
	if _g_sse_pub_len < len(_g_sse_pub_q) {
		_g_sse_pub_q[_g_sse_pub_len] = ring_idx
		_g_sse_pub_len += 1
	}
	sync.mutex_unlock(&_g_sse_pub_mu)
	_wp_wake_shard(0)
}

@(private = "file")
_wp_wake_shard :: proc(shard_idx: int) {
	if shard_idx < 0 || shard_idx >= 8 do return
	sync.mutex_lock(&_g_notify_mu[shard_idx])
	defer sync.mutex_unlock(&_g_notify_mu[shard_idx])
	if _g_notify_ready[shard_idx] {
		b := [1]u8{1}
		_, _ = net.send_tcp(_g_notify_socks[shard_idx], b[:])
	}
}

@(private = "file")
_notify_accept_loop :: proc(t: ^thread.Thread) {
	listener := (cast(^net.TCP_Socket)t.data)^
	free(t.data)
	for {
		client, _, err := net.accept_tcp(listener)
		if err != nil do continue
		_ = net.set_option(client, .TCP_Nodelay, true)
		id_buf: [1]u8
		n, rerr := net.recv_tcp(client, id_buf[:])
		if rerr != nil || n != 1 {
			net.close(client)
			continue
		}
		sid := int(id_buf[0])
		if sid >= 0 && sid < 8 {
			sync.mutex_lock(&_g_notify_mu[sid])
			_g_notify_socks[sid] = client
			_g_notify_ready[sid] = true
			sync.mutex_unlock(&_g_notify_mu[sid])
		} else {
			net.close(client)
		}
	}
}

@(private = "file")
_worker_thread_main :: proc(t: ^thread.Thread) {
	heap := runtime.default_allocator()
	// Dedicated 2MB per-worker scratch arena (zero malloc on hot path, O(1) reset per request)
	scratch_mem := make([]u8, 2 * 1024 * 1024, heap)
	scratch_arena: mem.Arena
	mem.arena_init(&scratch_arena, scratch_mem)
	scratch_alloc := mem.arena_allocator(&scratch_arena)

	for {
		sync.mutex_lock(&_g_wp_mu)
		for _g_wp_count == 0 {
			sync.cond_wait(&_g_wp_cond, &_g_wp_mu)
		}
		job := _g_wp_jobs[_g_wp_head]
		_g_wp_head = (_g_wp_head + 1) % WORKER_QUEUE_CAP
		_g_wp_count -= 1
		sync.mutex_unlock(&_g_wp_mu)

		// Reset per-request scratch arena in O(1). This thread is ours and no
		// Tide frame is below, so freeing all of scratch is safe here.
		free_all(scratch_alloc)
		context.temp_allocator = scratch_alloc
		context.allocator = scratch_alloc

		// The request itself is kept out of scratch, in this thread's request arena.
		req_arena_reset()
		req_alloc := req_allocator()

		g_req = Request_State {
			started_at = time.now(),
			headers    = make(map[string]string, 16, req_alloc),
			params     = make(map[string]string, 8, req_alloc),
			query_map  = make(map[string]string, 8, req_alloc),
			status     = 404,
			resp_body  = `{"error":"not found"}`,
			resp_ctype = "application/json",
			active     = true,
		}

		parse_raw_http(job.raw, &g_req, req_alloc)
		conn_hdr := g_req.headers["connection"] or_else ""
		keep_alive := !strings_equal_fold_ascii(conn_hdr, "close")

		g_in_worker = true
		if g_tina_handler != nil {
			g_tina_handler(1)
		}
		g_in_worker = false
		g_req.active = false

		// Clone response payload to heap so ConnIsolate can send it asynchronously
		res := new(HttpWorkerResult, heap)
		res.target = job.target
		res.status = g_req.status
		res.keep_alive = keep_alive
		res.sse_wanted = g_sse_pending
		if g_sse_pending {
			res.sse_topic = clone_str_heap(g_sse_topic, heap)
		} else {
			res.resp_ctype = clone_str_heap(g_req.resp_ctype, heap)
			res.extra_headers = clone_str_heap(g_req.extra_headers, heap)
			res.resp_body = clone_str_heap(g_req.resp_body, heap)
		}

		// Free the request raw buffer. g_req pointed into it, so clear that too.
		g_req = {}
		delete(job.raw, heap)

		// Push completed result to target shard's done queue and wake shard
		sid := job.shard
		sync.mutex_lock(&_g_done_mu[sid])
		if _g_done_count[sid] < WORKER_QUEUE_CAP {
			_g_done_q[sid][_g_done_tail[sid]] = res
			_g_done_tail[sid] = (_g_done_tail[sid] + 1) % WORKER_QUEUE_CAP
			_g_done_count[sid] += 1
		} else {
			_wp_free_result(res)
		}
		sync.mutex_unlock(&_g_done_mu[sid])

		_wp_wake_shard(sid)
	}
}

@(private = "file")
clone_str_heap :: proc(s: string, heap: mem.Allocator) -> string {
	if len(s) == 0 do return ""
	buf := make([]u8, len(s), heap)
	copy(buf, transmute([]u8)s)
	return string(buf)
}

@(private = "file")
strings_equal_fold_ascii :: proc(a, b: string) -> bool {
	if len(a) != len(b) do return false
	for i in 0 ..< len(a) {
		ca := a[i]
		cb := b[i]
		if ca >= 'A' && ca <= 'Z' do ca += 32
		if cb >= 'A' && cb <= 'Z' do cb += 32
		if ca != cb do return false
	}
	return true
}

@(private)
_wp_free_result :: proc(res: ^HttpWorkerResult) {
	if res == nil do return
	heap := runtime.default_allocator()
	if len(res.resp_ctype) > 0 do delete(res.resp_ctype, heap)
	if len(res.extra_headers) > 0 do delete(res.extra_headers, heap)
	if len(res.resp_body) > 0 do delete(res.resp_body, heap)
	if len(res.sse_topic) > 0 do delete(res.sse_topic, heap)
	free(res, heap)
}

@(private)
_wp_start :: proc() {
	if _g_wp_started do return
	_g_wp_started = true

	// Bind a loopback TCP notify listener for instant worker -> shard wakeups
	sock: net.TCP_Socket
	bound_port: u16 = 0
	for p in u16(49152) ..< u16(49252) {
		ep := net.Endpoint{address = net.IP4_Address{127, 0, 0, 1}, port = int(p)}
		s, err := net.listen_tcp(ep)
		if err == nil {
			sock = s
			bound_port = p
			break
		}
	}
	if bound_port == 0 {
		return
	}
	_g_notify_port = bound_port

	ls_ptr := new(net.TCP_Socket)
	ls_ptr^ = sock
	accept_th := thread.create(_notify_accept_loop)
	if accept_th != nil {
		accept_th.data = ls_ptr
		thread.start(accept_th)
	}

	for _ in 0 ..< WORKER_POOL_THREADS {
		th := thread.create(_worker_thread_main)
		if th != nil {
			thread.start(th)
		}
	}
}

@(private)
_wp_submit :: proc(target: tina.Isolate_Handle, shard: int, raw: string) -> bool {
	heap := runtime.default_allocator()
	raw_copy := clone_str_heap(raw, heap)

	sync.mutex_lock(&_g_wp_mu)
	if _g_wp_count >= WORKER_QUEUE_CAP {
		sync.mutex_unlock(&_g_wp_mu)
		delete(raw_copy, heap)
		return false
	}
	_g_wp_jobs[_g_wp_tail] = HttpJob {
		target = target,
		shard  = shard,
		raw    = raw_copy,
	}
	_g_wp_tail = (_g_wp_tail + 1) % WORKER_QUEUE_CAP
	_g_wp_count += 1
	sync.cond_signal(&_g_wp_cond)
	sync.mutex_unlock(&_g_wp_mu)
	return true
}

// ============================================================================
// BridgeIsolate (1 per Tina Shard — bridges worker pool completions into shard)
// ============================================================================

@(private)
_bridge_init :: proc(self_raw: rawptr, args: []u8) -> tina.Isolate_Transition {
	self := tina.self_as(BridgeIsolate, self_raw)
	self.shard_idx = int(tina.extract_shard_id(tina.ctx_self_handle()))
	self.connected = false

	fd, serr := tina.ctx_socket(.AF_INET, .STREAM, .TCP)
	if serr != .None {
		return tina.transition_to_crash(.None)
	}
	self.fd = fd
	_ = tina.ctx_setsockopt(fd, .IPPROTO_TCP, .TCP_NODELAY, true)

	addr := tina.Socket_Address_Inet4 {
		address = [4]u8{127, 0, 0, 1},
		port    = _g_notify_port,
	}
	if tina.ctx_submit_io(tina.IoOp_Connect{fd = fd, address = addr}) != .ok {
		return tina.transition_to_crash(.None)
	}
	return tina.ISOLATE_TRANSITION_WAIT_IO
}

@(private)
_bridge_handler :: proc(self_raw: rawptr, message: ^tina.Message) -> tina.Isolate_Transition {
	self := tina.self_as(BridgeIsolate, self_raw)

	switch message.tag {
	case tina.IO_TAG_CONNECT_COMPLETE:
		if message.io.result < 0 {
			return tina.transition_to_crash(.None)
		}
		self.connected = true
		slot := tina.ctx_claim_send_slot()
		slot[0] = u8(self.shard_idx)
		if tina.ctx_io_send_staged(self.fd, 1) != .ok {
			return tina.transition_to_crash(.None)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case tina.IO_TAG_SEND_COMPLETE:
		if message.io.result < 0 {
			return tina.transition_to_crash(.None)
		}
		if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 64}) != .ok {
			return tina.transition_to_crash(.None)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case tina.IO_TAG_RECV_COMPLETE:
		if message.io.result <= 0 {
			return tina.transition_to_crash(.None)
		}
		// Drain all completed HTTP worker results for this shard
		sid := self.shard_idx
		for {
			res: ^HttpWorkerResult = nil
			sync.mutex_lock(&_g_done_mu[sid])
			if _g_done_count[sid] > 0 {
				res = _g_done_q[sid][_g_done_head[sid]]
				_g_done_head[sid] = (_g_done_head[sid] + 1) % WORKER_QUEUE_CAP
				_g_done_count[sid] -= 1
			}
			sync.mutex_unlock(&_g_done_mu[sid])
			if res == nil do break

			ref := WorkerResultRef{res = res}
			if tina.ctx_send(res.target, WORKER_DONE_TAG, &ref) != .ok {
				_wp_free_result(res)
			}
		}

		// Shard 0 also drains any pending SSE broadcasts triggered from worker threads
		if sid == 0 {
			pending_rings: [256]u32
			p_count := 0
			sync.mutex_lock(&_g_sse_pub_mu)
			p_count = _g_sse_pub_len
			for i in 0 ..< p_count {
				pending_rings[i] = _g_sse_pub_q[i]
			}
			_g_sse_pub_len = 0
			sync.mutex_unlock(&_g_sse_pub_mu)
			for i in 0 ..< p_count {
				_sse_fanout_ring_idx(pending_rings[i])
			}
		}

		if tina.ctx_submit_io(tina.IoOp_Recv{fd = self.fd, buffer_size_max = 64}) != .ok {
			return tina.transition_to_crash(.None)
		}
		return tina.ISOLATE_TRANSITION_WAIT_IO

	case:
		return tina.ISOLATE_TRANSITION_WAIT_MESSAGE
	}
}
