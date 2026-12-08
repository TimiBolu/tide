package tidetime

import "base:runtime"
import "core:fmt"
import "core:strconv"
import "core:thread"
import "core:time"

// Current UTC wall-clock timestamp in milliseconds since Unix epoch.
unix_ms :: proc() -> i64 {
	return time.to_unix_nanoseconds(time.now()) / 1_000_000
}

// Current UTC wall-clock timestamp in seconds since Unix epoch.
unix_sec :: proc() -> i64 {
	return time.to_unix_seconds(time.now())
}

// Format a Unix seconds timestamp as RFC 3339 UTC.
format_rfc3339 :: proc(sec: i64) -> string {
	t := time.unix(sec, 0)
	y, m, d := time.date(t)
	h, min, s := time.clock(t)
	return fmt.tprintf("%04d-%02d-%02dT%02d:%02d:%02dZ", y, int(m), d, h, min, s)
}

// Current UTC timestamp formatted as RFC 3339 (e.g. "2026-12-06T05:57:00Z").
now_rfc3339 :: proc() -> string {
	return format_rfc3339(unix_sec())
}

// RFC 3339 UTC timestamp offset by `offset_sec` from now (e.g. -86400*30 for 30 days ago).
rfc3339_add_sec :: proc(offset_sec: i64) -> string {
	return format_rfc3339(unix_sec() + offset_sec)
}

// Format Unix seconds as "HH:MM" UTC.
format_hm :: proc(sec: i64) -> string {
	t := time.unix(sec, 0)
	h, min, _ := time.clock(t)
	return fmt.tprintf("%02d:%02d", h, min)
}

// Format Unix seconds as "MM-DD" UTC.
format_md :: proc(sec: i64) -> string {
	t := time.unix(sec, 0)
	_, m, d := time.date(t)
	return fmt.tprintf("%02d-%02d", int(m), d)
}

// Parse an RFC 3339 UTC timestamp ("YYYY-MM-DDTHH:MM:SS...") into Unix seconds.
// Returns 0 if invalid.
parse_rfc3339_unix :: proc(ts: string) -> i64 {
	if len(ts) < 19 do return 0
	y, ok1 := strconv.parse_int(ts[0:4])
	m, ok2 := strconv.parse_int(ts[5:7])
	d, ok3 := strconv.parse_int(ts[8:10])
	h, ok4 := strconv.parse_int(ts[11:13])
	min, ok5 := strconv.parse_int(ts[14:16])
	s, ok6 := strconv.parse_int(ts[17:19])
	if !(ok1 && ok2 && ok3 && ok4 && ok5 && ok6) do return 0
	t, ok := time.components_to_time(y, m, d, h, min, s)
	if !ok do return 0
	return time.to_unix_seconds(t)
}

// Sleep current thread for `ms` milliseconds.
sleep_ms :: proc(ms: i32) {
	if ms > 0 {
		time.sleep(time.Duration(ms) * time.Millisecond)
	}
}

@(private = "file")
Interval_Task :: struct {
	interval_ms: i32,
	cb:          proc(),
}

@(private = "file")
_interval_worker :: proc(t: ^thread.Thread) {
	task := (^Interval_Task)(t.data)
	ms := task.interval_ms
	cb := task.cb
	free(task, runtime.default_allocator())
	if ms <= 0 do ms = 1000
	for {
		time.sleep(time.Duration(ms) * time.Millisecond)
		free_all(context.temp_allocator)
		cb()
	}
}

// Spawn a background OS thread that invokes `cb` every `interval_ms` milliseconds.
spawn_interval :: proc(interval_ms: i32, cb: proc()) {
	// The task and the thread outlive this call and cross threads, so they go on
	// the heap whatever the caller's allocator is (an HTTP worker's is a per-request arena).
	context.allocator = runtime.default_allocator()
	task := new(Interval_Task)
	task.interval_ms = interval_ms
	task.cb = cb
	th := thread.create(_interval_worker)
	if th != nil {
		th.data = task
		thread.start(th)
	}
}
