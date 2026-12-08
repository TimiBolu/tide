package tidehttp

import tina "tide:tina"
import "core:fmt"
import "core:mem"
import "core:sync"

// ============================================================================
// Server-Sent Events (SSE) Broker on Tina Isolates
// - Up to 256 concurrent SSE subscribers (pre-allocated, zero GC)
// - Safe to call `sse_publish` from ANY thread (Tina isolates OR worker pool!)
// - 25-second Timer Wheel keepalives (`: keepalive\n\n`)
// ============================================================================

@(private)
SSE_EVENT_TAG :: tina.Message_Tag(tina.USER_MESSAGE_TAG_BASE + 50)

@(private)
SSE_KEEPALIVE_TAG :: tina.Message_Tag(tina.USER_MESSAGE_TAG_BASE + 51)

@(private)
SSE_MAX_SUBSCRIBERS :: 256

@(private)
SSE_EVENT_RING_SIZE :: 64

@(private)
SseSubscriber :: struct {
	active:    bool,
	handle:    tina.Isolate_Handle,
	topic:     [64]u8,
	topic_len: u8,
}

@(private)
SseRingEntry :: struct {
	topic:     [64]u8,
	topic_len: u8,
	event:     [32]u8,
	event_len: u8,
	data:      [1024]u8,
	data_len:  u16,
}

@(private)
SseEventRef :: struct {
	ring_idx: u32,
}

@(private = "file")
_g_sse_mu: sync.Mutex

@(private = "file")
_g_sse_subs: [SSE_MAX_SUBSCRIBERS]SseSubscriber

@(private = "file")
_g_sse_ring: [SSE_EVENT_RING_SIZE]SseRingEntry

@(private = "file")
_g_sse_ring_next: u32 = 0

@(private, thread_local)
g_sse_pending: bool

@(private, thread_local)
g_sse_topic: string

@(private, thread_local)
g_in_worker: bool

// Called from inside an `http_serve` handler to upgrade this connection to SSE.
res_sse_subscribe :: proc(req_id: i32, topic: string) {
	if req_id <= 0 || (g_active_conn == nil && !g_in_worker) do return
	g_sse_pending = true
	// Read after the handler returns, so keep a copy in the request arena.
	g_sse_topic = to_req(topic)
}

@(private)
_sse_register :: proc(handle: tina.Isolate_Handle, topic: string) -> i32 {
	sync.mutex_lock(&_g_sse_mu)
	defer sync.mutex_unlock(&_g_sse_mu)
	for i in 0 ..< SSE_MAX_SUBSCRIBERS {
		if !_g_sse_subs[i].active {
			_g_sse_subs[i].active = true
			_g_sse_subs[i].handle = handle
			tlen := min(len(topic), len(_g_sse_subs[i].topic))
			if tlen > 0 do mem.copy(&_g_sse_subs[i].topic[0], raw_data(topic), tlen)
			_g_sse_subs[i].topic_len = u8(tlen)
			return i32(i)
		}
	}
	return -1
}

@(private)
_sse_unregister :: proc(handle: tina.Isolate_Handle) {
	sync.mutex_lock(&_g_sse_mu)
	defer sync.mutex_unlock(&_g_sse_mu)
	for i in 0 ..< SSE_MAX_SUBSCRIBERS {
		if _g_sse_subs[i].active && _g_sse_subs[i].handle == handle {
			_g_sse_subs[i].active = false
		}
	}
}

@(private)
_sse_format_ring_entry :: proc(ring_idx: u32, dst: []u8) -> string {
	sync.mutex_lock(&_g_sse_mu)
	defer sync.mutex_unlock(&_g_sse_mu)
	entry := &_g_sse_ring[ring_idx % SSE_EVENT_RING_SIZE]
	ev := string(entry.event[:entry.event_len])
	dt := string(entry.data[:entry.data_len])
	if len(ev) > 0 {
		return fmt.bprintf(dst, "event: %s\ndata: %s\n\n", ev, dt)
	}
	return fmt.bprintf(dst, "data: %s\n\n", dt)
}

@(private)
_sse_fanout_ring_idx :: proc(ring_idx: u32) -> i32 {
	targets: [SSE_MAX_SUBSCRIBERS]tina.Isolate_Handle
	target_count := 0

	{
		sync.mutex_lock(&_g_sse_mu)
		defer sync.mutex_unlock(&_g_sse_mu)
		e := &_g_sse_ring[ring_idx % SSE_EVENT_RING_SIZE]
		topic := string(e.topic[:e.topic_len])

		for i in 0 ..< SSE_MAX_SUBSCRIBERS {
			sub := &_g_sse_subs[i]
			if !sub.active do continue
			sub_topic := string(sub.topic[:sub.topic_len])
			if len(sub_topic) == 0 || len(topic) == 0 || sub_topic == topic {
				targets[target_count] = sub.handle
				target_count += 1
			}
		}
	}

	sent: i32 = 0
	ref := SseEventRef{ring_idx = ring_idx}
	for i in 0 ..< target_count {
		res := tina.ctx_send(targets[i], SSE_EVENT_TAG, &ref)
		if res == .ok {
			sent += 1
		} else if res == .stale_handle {
			_sse_unregister(targets[i])
		}
	}
	return sent
}

// Broadcast an SSE event to all matching subscribers (empty topic matches all).
// Safe to call from worker threads, background watchers, or Tina isolates.
sse_publish :: proc(topic: string, event: string, data: string) -> i32 {
	ring_idx: u32
	has_subs := false

	{
		sync.mutex_lock(&_g_sse_mu)
		defer sync.mutex_unlock(&_g_sse_mu)

		for i in 0 ..< SSE_MAX_SUBSCRIBERS {
			if _g_sse_subs[i].active {
				has_subs = true
				break
			}
		}
		if !has_subs do return 0

		ring_idx = _g_sse_ring_next % SSE_EVENT_RING_SIZE
		_g_sse_ring_next += 1
		e := &_g_sse_ring[ring_idx]
		tlen := min(len(topic), len(e.topic))
		if tlen > 0 do mem.copy(&e.topic[0], raw_data(topic), tlen)
		e.topic_len = u8(tlen)
		elen := min(len(event), len(e.event))
		if elen > 0 do mem.copy(&e.event[0], raw_data(event), elen)
		e.event_len = u8(elen)
		dlen := min(len(data), len(e.data))
		if dlen > 0 do mem.copy(&e.data[0], raw_data(data), dlen)
		e.data_len = u16(dlen)
	}

	if g_in_worker || g_active_conn == nil {
		_wp_queue_sse_broadcast(ring_idx)
		return 1
	}
	return _sse_fanout_ring_idx(ring_idx)
}
