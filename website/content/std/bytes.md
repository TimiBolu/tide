# std/bytes

`std/bytes` reads and writes numbers and text inside a byte slice, compares and copies byte slices, and computes the CRC32C checksum. It is what a program uses to lay out a binary record or a network frame. It needs no capability.

```tide fragment
import "std/bytes";
```

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

A byte slice is a `u8[]`. It comes from `alloc(a, u8, n)` in an arena or a pool, or from a view such as `buf[0..8]`. [Arenas](/docs/tour/arenas) and [Arrays and slices](/docs/tour/arrays-and-slices) teach both.

## Functions

No function here stops the program on a bad offset. A read that does not fit returns `0`, and a write that does not fit does nothing. Neither reports it, so check offsets against `buf.len` where the difference matters.

### Fixed-width integers

Each function takes the slice and a byte offset `off`. Little-endian (`_le`) puts the lowest byte first. Big-endian (`_be`) puts the highest byte first, which is network order.

| Function | Bytes | Order |
| --- | --- | --- |
| `bytes_read_u16_le(buf: u8[], off: i32): u16` | 2 | little-endian |
| `bytes_write_u16_le(buf: u8[], off: i32, v: u16): void` | 2 | little-endian |
| `bytes_read_u32_le(buf: u8[], off: i32): u32` | 4 | little-endian |
| `bytes_write_u32_le(buf: u8[], off: i32, v: u32): void` | 4 | little-endian |
| `bytes_read_u64_le(buf: u8[], off: i32): u64` | 8 | little-endian |
| `bytes_write_u64_le(buf: u8[], off: i32, v: u64): void` | 8 | little-endian |
| `bytes_read_i64_le(buf: u8[], off: i32): i64` | 8 | little-endian, signed |
| `bytes_write_i64_le(buf: u8[], off: i32, v: i64): void` | 8 | little-endian, signed |
| `bytes_read_u32_be(buf: u8[], off: i32): u32` | 4 | big-endian |
| `bytes_write_u32_be(buf: u8[], off: i32, v: u32): void` | 4 | big-endian |
| `bytes_read_u64_be(buf: u8[], off: i32): u64` | 8 | big-endian |
| `bytes_write_u64_be(buf: u8[], off: i32, v: u64): void` | 8 | big-endian |

A read returns the number stored at `buf[off]` and the bytes after it. When `off` is negative or the number would run past the end of `buf`, it returns `0`.

A write stores `v` at `buf[off]` and the bytes after it. When `off` is negative or the number would run past the end of `buf`, it writes nothing.

`bytes_read_i64_le` and `bytes_write_i64_le` store the same eight bytes as the `u64` pair and read them as a signed number.

There is no 16-bit big-endian pair and no signed big-endian pair.

### Text and copying

`bytes_write_str(dst: u8[], off: i32, s: string): i32`

Copies the bytes of `s` into `dst` starting at `off`. When `s` does not fit, it copies as many bytes as do. It returns the number of bytes copied. That is `0` when `off` is negative or at or past the end of `dst`, and when `s` is empty.

`bytes_read_str(src: u8[], off: i32, n: i32): string`

A string holding a copy of `n` bytes of `src` starting at `off`. When fewer than `n` bytes remain, it holds those that do. It returns `""` when `off` is negative or at or past the end of `src`, and when `n` is zero or less. The string is a copy, so later writes to `src` do not change it.

`bytes_copy(dst: u8[], dst_off: i32, src: u8[], src_off: i32, n: i32): i32`

Copies `n` bytes from `src` at `src_off` to `dst` at `dst_off`. When either slice has fewer than `n` bytes left, it copies as many as both have. It returns the number of bytes copied. That is `0` when an offset is negative or at or past the end of its slice, and when `n` is zero or less.

`bytes_zero(buf: u8[]): void`

Sets every byte of `buf` to `0`. Pass a view to clear part of a slice: `bytes_zero(buf[8..16])`.

### Comparing and checksums

`bytes_cmp(a: u8[], b: u8[]): i32`

Orders two slices byte by byte, reading each byte as an unsigned number. The result is `-1` when `a` comes first, `1` when `b` comes first and `0` when they are equal. A slice comes before any longer slice that begins with it.

`bytes_crc32c(buf: u8[]): u32`

The CRC32C checksum (Castagnoli polynomial) of all the bytes of `buf`. An empty slice gives `0`. This is the checksum used by write-ahead logs and by iSCSI. It is not the CRC32 of zip and PNG.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/bytes";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/bytes" as bytes;`, `bytes.bytes_crc32c(buf)` and `bytes.crc32c(buf)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `bytes_read_u16_le` | `read_u16_le` |
| `bytes_write_u16_le` | `write_u16_le` |
| `bytes_read_u32_le` | `read_u32_le` |
| `bytes_write_u32_le` | `write_u32_le` |
| `bytes_read_u64_le` | `read_u64_le` |
| `bytes_write_u64_le` | `write_u64_le` |
| `bytes_read_i64_le` | `read_i64_le` |
| `bytes_write_i64_le` | `write_i64_le` |
| `bytes_read_u32_be` | `read_u32_be` |
| `bytes_write_u32_be` | `write_u32_be` |
| `bytes_read_u64_be` | `read_u64_be` |
| `bytes_write_u64_be` | `write_u64_be` |
| `bytes_copy` | `copy_bytes` |
| `bytes_write_str` | `write_str` |
| `bytes_read_str` | `read_str` |
| `bytes_zero` | `zero_bytes` |
| `bytes_cmp` | `cmp_bytes` |
| `bytes_crc32c` | `crc32c` |

## Examples

Writing numbers and reading them back. The same four bytes read differently in the two orders.

```tide check
import "std/bytes";

fn main(): void {
    arena scratch(1024) {
        var buf = alloc(scratch, u8, 16);

        bytes_write_u16_le(buf, 0, 0x1234 as u16);
        println(buf[0], buf[1], bytes_read_u16_le(buf, 0));

        bytes_write_u32_be(buf, 2, 1 as u32);
        println(buf[2], buf[5]);
        println(bytes_read_u32_be(buf, 2), bytes_read_u32_le(buf, 2));

        bytes_write_i64_le(buf, 8, -2 as i64);
        println(bytes_read_i64_le(buf, 8), bytes_read_u64_le(buf, 8));
    }
}
```

A native build prints:

```
52 18 4660
0 1
1 16777216
-2 18446744073709551614
```

A read or write that does not fit is quiet.

```tide check
import "std/bytes";

fn main(): void {
    arena scratch(1024) {
        var buf = alloc(scratch, u8, 8);

        bytes_write_u32_le(buf, 6, 7 as u32);
        println(buf[6], buf[7]);
        println(bytes_read_u32_le(buf, 6));
        println(bytes_read_u16_le(buf, -1));

        println(bytes_write_str(buf, 5, "hello"));
        println(bytes_read_str(buf, 5, 99));
    }
}
```

A native build prints:

```
0 0
0
0
3
hel
```

A record with a length, a payload and a checksum, written and then checked.

```tide check
import "std/bytes";

// Layout: 4 bytes length, the payload, 4 bytes CRC32C of the payload.
fn encode(dst: u8[], payload: string): i32 {
    let n = payload.len;
    bytes_write_u32_le(dst, 0, n as u32);
    bytes_write_str(dst, 4, payload);
    bytes_write_u32_le(dst, 4 + n, bytes_crc32c(dst[4..4 + n]));
    return 8 + n;
}

fn decode(src: u8[]): string {
    let n = bytes_read_u32_le(src, 0) as i32;
    if 8 + n > src.len {
        return "<short>";
    }
    let want = bytes_read_u32_le(src, 4 + n);
    if bytes_crc32c(src[4..4 + n]) != want {
        return "<corrupt>";
    }
    return bytes_read_str(src, 4, n);
}

fn main(): void {
    arena scratch(1024) {
        var frame = alloc(scratch, u8, 64);
        let size = encode(frame, "hello, tide");
        println(size);
        println(decode(frame[0..size]));

        frame[6] = 'X';
        println(decode(frame[0..size]));
        println(decode(frame[0..10]));
    }
}
```

A native build prints:

```
19
hello, tide
<corrupt>
<short>
```

Comparing keys and copying between slices.

```tide check
import "std/bytes";

fn main(): void {
    arena scratch(1024) {
        var a = alloc(scratch, u8, 3);
        var b = alloc(scratch, u8, 4);
        bytes_write_str(a, 0, "abc");
        bytes_write_str(b, 0, "abd!");

        println(bytes_cmp(a, b), bytes_cmp(b, a), bytes_cmp(a, a));
        println(bytes_cmp(a[0..2], a));

        println(bytes_copy(b, 1, a, 0, 3));
        println(bytes_read_str(b, 0, 4));
        println(bytes_copy(b, 2, a, 0, 3));

        bytes_zero(b[0..2]);
        println(b[0], b[1], b[2]);

        var digits = alloc(scratch, u8, 9);
        bytes_write_str(digits, 0, "123456789");
        println(bytes_crc32c(digits));
    }
}
```

A native build prints:

```
-1 1 0
-1
3
aabc
2
0 0 97
3808858755
```
