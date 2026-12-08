package tidestr

import "base:intrinsics"
import "base:runtime"

// ============================================================================
// Scratch: where strings built at run time live.
//
// A string a Tide program builds (interpolation, `+`, JSON encoding, what the
// standard library returns) is allocated in the thread's temp allocator. Left
// alone that memory is never given back, so a loop that builds one string per
// pass grows without bound.
//
// The compiler brackets every loop with a mark. At the end of each pass it
// hands this package the strings that variables outside the loop body may
// still hold, and releases everything allocated since the mark. The held
// strings are copied aside first and copied back after, so they stay valid
// and the loop's memory follows what it keeps, not how long it has run.
//
// This works only on Odin's default temp allocator, whose arena can be cut
// back to a mark. On any other temp allocator a mark is empty and every call
// here does nothing: the memory is then whoever installed that allocator's to
// free.
// ============================================================================

Mark :: struct {
	arena: ^runtime.Arena,
	// Where scratch stood when the loop began.
	block: ^runtime.Memory_Block,
	used:  uint,
	// Where it stood after the last release put the kept strings back.
	// Nothing allocated since then means there is nothing to release.
	floor_block: ^runtime.Memory_Block,
	floor_used:  uint,
}

@(private)
Kept :: struct {
	at:  ^string,
	off: int,
	len: int,
}

// The strings being kept across one release, and their bytes. Both are
// filled and emptied inside a single run of `grew` ... `release`, with no
// Tide code between, so one of each per thread is enough for nested loops.
@(private, thread_local)
kept: [dynamic]Kept
@(private, thread_local)
aside: [dynamic]u8

mark :: proc() -> (m: Mark) {
	if context.temp_allocator.data != &runtime.global_default_temp_allocator_data {
		return
	}
	arena := &runtime.global_default_temp_allocator_data.arena
	if arena.curr_block == nil {
		// A mark needs a block to point into, or there is nothing to
		// cut back to.
		_, _ = runtime.arena_alloc(arena, 1, 1)
		if arena.curr_block == nil {
			return
		}
	}
	m.arena = arena
	m.block = arena.curr_block
	m.used = arena.curr_block.used
	m.floor_block = m.block
	m.floor_used = m.used
	return
}

// Whether anything was allocated since the last release. Starts a release
// when it was.
grew :: proc(m: ^Mark) -> bool {
	if m.arena == nil {
		return false
	}
	now := m.arena.curr_block
	if now == m.floor_block && now.used == m.floor_used {
		return false
	}
	if kept == nil {
		kept = make([dynamic]Kept, 0, 16, runtime.default_allocator())
		aside = make([dynamic]u8, 0, 1024, runtime.default_allocator())
	}
	clear(&kept)
	clear(&aside)
	return true
}

// Whether `p` was allocated after the mark.
@(private)
after :: proc(m: ^Mark, p: rawptr) -> bool {
	at := uintptr(p)
	for block := m.arena.curr_block; block != nil; block = block.prev {
		base := uintptr(block.base)
		if block == m.block {
			return at >= base + uintptr(m.used) && at < base + uintptr(block.capacity)
		}
		if at >= base && at < base + uintptr(block.capacity) {
			return true
		}
	}
	return false
}

// A string a variable outside the loop body may hold. If it was built since
// the mark it is copied aside, to be put back by `release`.
keep :: proc(m: ^Mark, s: ^string) {
	n := len(s^)
	if n == 0 || !after(m, raw_data(s^)) {
		return
	}
	off := len(aside)
	append(&aside, s^)
	append(&kept, Kept{at = s, off = off, len = n})
}

// Gives back everything allocated since the mark, then puts the kept
// strings back where scratch now starts.
release :: proc(m: ^Mark) {
	arena := m.arena
	for arena.curr_block != m.block && arena.curr_block != nil {
		runtime.arena_free_last_memory_block(arena)
	}
	if block := arena.curr_block; block != nil && block.used > m.used {
		// The arena hands out memory it takes to be zero.
		intrinsics.mem_zero(block.base[m.used:], block.used - m.used)
		block.used = m.used
	}
	for k in kept {
		data, err := runtime.arena_alloc(arena, uint(k.len), 1)
		if err != nil {
			k.at^ = ""
			continue
		}
		copy(data, aside[k.off:k.off + k.len])
		k.at^ = string(data)
	}
	m.floor_block = arena.curr_block
	m.floor_used = arena.curr_block != nil ? arena.curr_block.used : 0
}
