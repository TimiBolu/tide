package tidebytes

import "core:encoding/endian"
import "core:mem"
import "core:strings"

// ============================================================================
// Tide Byte-Slice Framing, Endianness & CRC32C (Castagnoli) (`std/bytes`)
// ============================================================================

read_u16_le :: proc(buf: []u8, off: i32) -> u16 {
	i := int(off)
	if i < 0 || i + 2 > len(buf) do return 0
	v, _ := endian.get_u16(buf[i:i + 2], .Little)
	return v
}

write_u16_le :: proc(buf: []u8, off: i32, v: u16) {
	i := int(off)
	if i < 0 || i + 2 > len(buf) do return
	endian.put_u16(buf[i:i + 2], .Little, v)
}

read_u32_le :: proc(buf: []u8, off: i32) -> u32 {
	i := int(off)
	if i < 0 || i + 4 > len(buf) do return 0
	v, _ := endian.get_u32(buf[i:i + 4], .Little)
	return v
}

write_u32_le :: proc(buf: []u8, off: i32, v: u32) {
	i := int(off)
	if i < 0 || i + 4 > len(buf) do return
	endian.put_u32(buf[i:i + 4], .Little, v)
}

read_u64_le :: proc(buf: []u8, off: i32) -> u64 {
	i := int(off)
	if i < 0 || i + 8 > len(buf) do return 0
	v, _ := endian.get_u64(buf[i:i + 8], .Little)
	return v
}

write_u64_le :: proc(buf: []u8, off: i32, v: u64) {
	i := int(off)
	if i < 0 || i + 8 > len(buf) do return
	endian.put_u64(buf[i:i + 8], .Little, v)
}

read_i64_le :: proc(buf: []u8, off: i32) -> i64 {
	return i64(read_u64_le(buf, off))
}

write_i64_le :: proc(buf: []u8, off: i32, v: i64) {
	write_u64_le(buf, off, u64(v))
}

read_u32_be :: proc(buf: []u8, off: i32) -> u32 {
	i := int(off)
	if i < 0 || i + 4 > len(buf) do return 0
	v, _ := endian.get_u32(buf[i:i + 4], .Big)
	return v
}

write_u32_be :: proc(buf: []u8, off: i32, v: u32) {
	i := int(off)
	if i < 0 || i + 4 > len(buf) do return
	endian.put_u32(buf[i:i + 4], .Big, v)
}

read_u64_be :: proc(buf: []u8, off: i32) -> u64 {
	i := int(off)
	if i < 0 || i + 8 > len(buf) do return 0
	v, _ := endian.get_u64(buf[i:i + 8], .Big)
	return v
}

write_u64_be :: proc(buf: []u8, off: i32, v: u64) {
	i := int(off)
	if i < 0 || i + 8 > len(buf) do return
	endian.put_u64(buf[i:i + 8], .Big, v)
}

copy_bytes :: proc(dst: []u8, dst_off: i32, src: []u8, src_off: i32, n: i32) -> i32 {
	d := int(dst_off)
	s := int(src_off)
	cnt := int(n)
	if d < 0 || s < 0 || cnt <= 0 || d >= len(dst) || s >= len(src) do return 0
	avail := min(cnt, min(len(dst) - d, len(src) - s))
	copy(dst[d:d + avail], src[s:s + avail])
	return i32(avail)
}

write_str :: proc(dst: []u8, off: i32, s: string) -> i32 {
	d := int(off)
	if d < 0 || d >= len(dst) || len(s) == 0 do return 0
	avail := min(len(s), len(dst) - d)
	copy(dst[d:d + avail], transmute([]u8)s[:avail])
	return i32(avail)
}

read_str :: proc(src: []u8, off: i32, n: i32) -> string {
	s := int(off)
	cnt := int(n)
	if s < 0 || cnt <= 0 || s >= len(src) do return ""
	avail := min(cnt, len(src) - s)
	return strings.clone_from_bytes(src[s:s + avail], context.temp_allocator)
}

zero_bytes :: proc(buf: []u8) {
	if len(buf) == 0 do return
	mem.zero_slice(buf)
}

// Lexicographical unsigned byte comparison (-1, 0, 1) for B-Tree / LSM keys.
cmp_bytes :: proc(a: []u8, b: []u8) -> i32 {
	m := min(len(a), len(b))
	for i in 0 ..< m {
		if a[i] < b[i] do return -1
		if a[i] > b[i] do return 1
	}
	if len(a) < len(b) do return -1
	if len(a) > len(b) do return 1
	return 0
}

// CRC32C (Castagnoli, reflected polynomial 0x82F63B78) — RocksDB / LevelDB / SQLite WAL standard.
@(private = "file")
_crc32c_table_ready := false
@(private = "file")
_crc32c_table: [256]u32

@(private = "file")
_init_crc32c_table :: proc() {
	for i in 0 ..< 256 {
		c := u32(i)
		for _ in 0 ..< 8 {
			if (c & 1) != 0 {
				c = 0x82F63B78 ~ (c >> 1)
			} else {
				c >>= 1
			}
		}
		_crc32c_table[i] = c
	}
	_crc32c_table_ready = true
}

crc32c :: proc(buf: []u8) -> u32 {
	if !_crc32c_table_ready {
		_init_crc32c_table()
	}
	crc: u32 = 0xFFFFFFFF
	for b in buf {
		crc = _crc32c_table[(crc ~ u32(b)) & 0xFF] ~ (crc >> 8)
	}
	return ~crc
}
