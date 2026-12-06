package tidetime

import "core:fmt"
import "core:time"

// Current UTC wall-clock timestamp in milliseconds since Unix epoch.
unix_ms :: proc() -> i64 {
	return time.to_unix_nanoseconds(time.now()) / 1_000_000
}

// Current UTC wall-clock timestamp in seconds since Unix epoch.
unix_sec :: proc() -> i64 {
	return time.to_unix_seconds(time.now())
}

// Current UTC timestamp formatted as RFC 3339 (e.g. "2026-12-06T05:57:00Z").
now_rfc3339 :: proc() -> string {
	now := time.now()
	y, m, d := time.date(now)
	h, min, sec := time.clock(now)
	return fmt.aprintf("%04d-%02d-%02dT%02d:%02d:%02dZ", y, int(m), d, h, min, sec)
}

// Sleep current thread for `ms` milliseconds.
sleep_ms :: proc(ms: i32) {
	if ms > 0 {
		time.sleep(time.Duration(ms) * time.Millisecond)
	}
}
