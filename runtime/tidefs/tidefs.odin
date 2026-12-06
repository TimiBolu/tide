package tidefs

import "base:runtime"
import "core:c"
import "core:os"
import "core:os/os2"
import "core:slice"
import "core:strings"
import "core:sys/posix"

// ============================================================================
// Tide Database-Grade Positional File I/O, Durability & Locking (`std/fs`)
// ============================================================================

foreign import _libc "system:c"
foreign _libc {
	@(link_name = "flock")
	_c_flock :: proc "c" (fd: c.int, operation: c.int) -> c.int ---
}

LOCK_SH :: c.int(1)
LOCK_EX :: c.int(2)
LOCK_NB :: c.int(4)
LOCK_UN :: c.int(8)

// Bitmask flags for fs_open:
//   0 = RDONLY, 1 = RDWR, 2 = CREATE, 4 = APPEND, 8 = TRUNC
open_file :: proc(path: string, flags: i32) -> i32 {
	c_path := strings.clone_to_cstring(path, context.temp_allocator)
	of: posix.O_Flags = {}
	if (flags & 1) != 0 {
		of += {.RDWR}
	}
	if (flags & 2) != 0 {
		of += {.CREAT}
	}
	if (flags & 4) != 0 {
		of += {.APPEND}
	}
	if (flags & 8) != 0 {
		of += {.TRUNC}
	}
	mode: posix.mode_t = {.IRUSR, .IWUSR, .IRGRP, .IROTH}
	fd := posix.open(c_path, of, mode)
	return i32(fd)
}

close_file :: proc(fd: i32) -> bool {
	if fd < 0 do return false
	return posix.close(posix.FD(fd)) == .OK
}

// Positional read at `offset` into `buf`. Returns bytes read (>= 0) or -1 on error.
pread_bytes :: proc(fd: i32, buf: []u8, offset: i64) -> i32 {
	if fd < 0 || len(buf) == 0 do return 0
	n := posix.pread(posix.FD(fd), raw_data(buf), c.size_t(len(buf)), posix.off_t(offset))
	return i32(n)
}

// Positional write of `buf` at `offset`. Returns bytes written (>= 0) or -1 on error.
pwrite_bytes :: proc(fd: i32, buf: []u8, offset: i64) -> i32 {
	if fd < 0 || len(buf) == 0 do return 0
	n := posix.pwrite(posix.FD(fd), raw_data(buf), c.size_t(len(buf)), posix.off_t(offset))
	return i32(n)
}

// Positional write of string `data` at `offset`. Returns bytes written (>= 0) or -1 on error.
pwrite_str :: proc(fd: i32, data: string, offset: i64) -> i32 {
	if fd < 0 || len(data) == 0 do return 0
	n := posix.pwrite(posix.FD(fd), raw_data(data), c.size_t(len(data)), posix.off_t(offset))
	return i32(n)
}

// Append `buf` to the end of the file (uses current file size / O_APPEND).
append_bytes :: proc(fd: i32, buf: []u8) -> i32 {
	if fd < 0 || len(buf) == 0 do return 0
	n := posix.write(posix.FD(fd), raw_data(buf), c.size_t(len(buf)))
	return i32(n)
}

// Durable flush to disk via fsync(2).
sync_file :: proc(fd: i32) -> bool {
	if fd < 0 do return false
	return posix.fsync(posix.FD(fd)) == .OK
}

// Returns current file size in bytes, or -1 on error.
file_size :: proc(fd: i32) -> i64 {
	if fd < 0 do return -1
	st: posix.stat_t
	if posix.fstat(posix.FD(fd), &st) != .OK {
		return -1
	}
	return i64(st.st_size)
}

// Truncates or extends the file to `size` bytes.
truncate_file :: proc(fd: i32, size: i64) -> bool {
	if fd < 0 || size < 0 do return false
	return posix.ftruncate(posix.FD(fd), posix.off_t(size)) == .OK
}

// Non-blocking advisory file lock (exclusive=true for writer, false for shared reader).
lock_file :: proc(fd: i32, exclusive: bool) -> bool {
	if fd < 0 do return false
	op := (exclusive ? LOCK_EX : LOCK_SH) | LOCK_NB
	return _c_flock(c.int(fd), op) == 0
}

unlock_file :: proc(fd: i32) -> bool {
	if fd < 0 do return false
	return _c_flock(c.int(fd), LOCK_UN) == 0
}

// Recursively creates directories (mkdir -p).
mkdir_all :: proc(path: string) -> bool {
	if len(path) == 0 do return false
	err := os2.make_directory_all(path)
	return err == nil
}

// Atomic POSIX rename (e.g. manifest / SSTable commit).
rename_path :: proc(old_path: string, new_path: string) -> bool {
	c_old := strings.clone_to_cstring(old_path, context.temp_allocator)
	c_new := strings.clone_to_cstring(new_path, context.temp_allocator)
	return posix.rename(c_old, c_new) == 0
}

remove_path :: proc(path: string) -> bool {
	return os.remove(path) == os.ERROR_NONE
}

// Returns sorted newline-separated entry names in `dir_path` (excluding . and ..).
list_dir :: proc(dir_path: string) -> string {
	entries, err := os2.read_all_directory_by_path(dir_path, context.temp_allocator)
	if err != nil || len(entries) == 0 do return ""
	names := make([]string, len(entries), context.temp_allocator)
	for e, i in entries {
		names[i] = e.name
	}
	slice.sort(names)
	return strings.join(names, "\n", context.temp_allocator)
}
