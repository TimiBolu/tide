package tidenet

import "base:runtime"
import "core:fmt"
import "core:mem"
import "core:net"
import "core:strings"
import "core:sync"
import "core:time"

// Simple handle table for TCP sockets (zero raw pointers exposed to Tide)
MAX_SOCKETS :: 256

@(private)
Socket_Slot :: struct {
	used: bool,
	sock: net.TCP_Socket,
	buf:  [dynamic]u8,
	pos:  int,
}

@(private)
table_mu: sync.Mutex
@(private)
slots: [MAX_SOCKETS]Socket_Slot

@(private = "file", thread_local)
_tl_last_ok: bool

last_ok :: proc() -> bool {
	return _tl_last_ok
}

@(private)
alloc_handle :: proc(s: net.TCP_Socket) -> i32 {
	sync.mutex_lock(&table_mu)
	defer sync.mutex_unlock(&table_mu)
	for i in 0 ..< MAX_SOCKETS {
		if !slots[i].used {
			slots[i].used = true
			slots[i].sock = s
			// The read buffer lives as long as the socket. Give it the heap by name,
			// or it would take whatever allocator the first reader's context has.
			slots[i].buf = make([dynamic]u8, 0, 0, runtime.default_allocator())
			slots[i].pos = 0
			return i32(i)
		}
	}
	net.close(s)
	return -1
}

@(private)
valid_handle :: proc(h: i32) -> bool {
	return h >= 0 && h < MAX_SOCKETS && slots[h].used
}

listen :: proc(host: string, port: i32) -> i32 {
	addr, ok := net.parse_ip4_address(host)
	if !ok {
		return -1
	}
	ep := net.Endpoint{address = addr, port = int(port)}
	sock, err := net.listen_tcp(ep)
	if err != nil {
		return -1
	}
	return alloc_handle(sock)
}

connect :: proc(host: string, port: i32) -> i32 {
	sock, err := net.dial_tcp_from_hostname_with_port_override(host, int(port))
	if err != nil {
		_tl_last_ok = false
		return -1
	}
	_tl_last_ok = true
	return alloc_handle(sock)
}

set_timeout :: proc(sock: i32, timeout_ms: i32) -> bool {
	if !valid_handle(sock) {
		return false
	}
	dur := time.Duration(timeout_ms) * time.Millisecond
	e1 := net.set_option(slots[sock].sock, .Receive_Timeout, dur)
	e2 := net.set_option(slots[sock].sock, .Send_Timeout, dur)
	return e1 == nil && e2 == nil
}

accept :: proc(listener: i32) -> i32 {
	if !valid_handle(listener) {
		return -1
	}
	client, _, err := net.accept_tcp(slots[listener].sock)
	if err != nil {
		return -1
	}
	return alloc_handle(client)
}

recv_bytes :: proc(client: i32, buf: ^[]u8) -> i32 {
	if !valid_handle(client) {
		return -1
	}
	n, err := net.recv_tcp(slots[client].sock, buf^)
	if err != nil {
		return -1
	}
	return i32(n)
}

send_str :: proc(client: i32, data: string) -> i32 {
	if !valid_handle(client) {
		return -1
	}
	n, err := net.send_tcp(slots[client].sock, transmute([]u8)data)
	if err != nil {
		return -1
	}
	return i32(n)
}

send_all :: proc(client: i32, data: string) -> i32 {
	if !valid_handle(client) {
		_tl_last_ok = false
		return -1
	}
	raw := transmute([]u8)data
	sent := 0
	for sent < len(raw) {
		n, err := net.send_tcp(slots[client].sock, raw[sent:])
		if err != nil || n <= 0 {
			_tl_last_ok = false
			return -1
		}
		sent += n
	}
	_tl_last_ok = true
	return i32(sent)
}

@(private)
fill_buf :: proc(slot: ^Socket_Slot) -> bool {
	if slot.pos > 0 {
		rem := len(slot.buf) - slot.pos
		if rem > 0 {
			copy(slot.buf[:rem], slot.buf[slot.pos:])
		}
		resize(&slot.buf, rem)
		slot.pos = 0
	}
	tmp: [4096]u8
	n, err := net.recv_tcp(slot.sock, tmp[:])
	if err != nil || n <= 0 {
		return false
	}
	append(&slot.buf, ..tmp[:n])
	return true
}

// Read a single '\n'-terminated line (stripping trailing '\r\n' or '\n').
// Sets `last_ok()` to false on EOF or socket error.
recv_line :: proc(client: i32) -> string {
	if !valid_handle(client) {
		_tl_last_ok = false
		return ""
	}
	slot := &slots[client]
	for {
		for i := slot.pos; i < len(slot.buf); i += 1 {
			if slot.buf[i] == '\n' {
				end := i
				if end > slot.pos && slot.buf[end - 1] == '\r' {
					end -= 1
				}
				line := strings.clone(string(slot.buf[slot.pos:end]), context.temp_allocator)
				slot.pos = i + 1
				if slot.pos == len(slot.buf) {
					clear(&slot.buf)
					slot.pos = 0
				}
				_tl_last_ok = true
				return line
			}
		}
		if !fill_buf(slot) {
			_tl_last_ok = false
			return ""
		}
	}
}

// Read exactly `n` bytes from the buffered TCP stream.
// Sets `last_ok()` to false on EOF or socket error.
recv_exact :: proc(client: i32, n: i32) -> string {
	if !valid_handle(client) || n < 0 {
		_tl_last_ok = false
		return ""
	}
	want := int(n)
	if want == 0 {
		_tl_last_ok = true
		return ""
	}
	slot := &slots[client]
	for len(slot.buf) - slot.pos < want {
		if !fill_buf(slot) {
			_tl_last_ok = false
			return ""
		}
	}
	out := strings.clone(string(slot.buf[slot.pos:slot.pos + want]), context.temp_allocator)
	slot.pos += want
	if slot.pos == len(slot.buf) {
		clear(&slot.buf)
		slot.pos = 0
	}
	_tl_last_ok = true
	return out
}

close_sock :: proc(sock: i32) {
	sync.mutex_lock(&table_mu)
	defer sync.mutex_unlock(&table_mu)
	if sock < 0 || sock >= MAX_SOCKETS || !slots[sock].used {
		return
	}
	net.close(slots[sock].sock)
	delete(slots[sock].buf)
	slots[sock].buf = nil
	slots[sock].pos = 0
	slots[sock].used = false
}

bytes_as_str :: proc(buf: ^[]u8, n: i32) -> string {
	if n <= 0 {
		return ""
	}
	limit := min(int(n), len(buf^))
	// The next recv overwrites the buffer. Return a copy in scratch, not a view of it.
	return strings.clone_from_bytes(buf^[:limit], context.temp_allocator)
}

str_cat :: proc(a: mem.Allocator, s1: string, s2: string) -> string {
	return strings.concatenate({s1, s2}, a)
}

int_to_str :: proc(a: mem.Allocator, n: i32) -> string {
	return fmt.aprintf("%d", n, allocator = a)
}
