# std/fs

`std/fs` works on files the way a storage engine needs to: open a file once, read and write bytes at exact offsets, force them to disk, lock the file against other processes, and rename, remove and list paths. For reading or writing a whole text file in one call, [std/io](/docs/std/io) is shorter.

```tide fragment
import "std/fs";
```

A dependency that imports `std/fs` needs the `io` capability in the project's `tide.json`. Code in the project itself needs nothing. [Packages](/docs/tour/packages) shows where `allow` is written.

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`. It is built on POSIX calls and is meant for macOS and Linux.

## Constants

The flags of `fs_open`. Combine them with `|`.

| Name | Type | Value | Meaning |
| --- | --- | --- | --- |
| `FS_RDONLY` | `i32` | `0` | Open for reading only. This is what an open without `FS_RDWR` is |
| `FS_RDWR` | `i32` | `1` | Open for reading and writing |
| `FS_CREATE` | `i32` | `2` | Create the file when it does not exist |
| `FS_APPEND` | `i32` | `4` | Every `fs_append` goes to the end of the file |
| `FS_TRUNC` | `i32` | `8` | Empty the file as it is opened |

## How it fits together

A file is used in four steps.

1. **Open.** `fs_open` returns a file descriptor, an `i32` of `0` or more, or `-1` when the file could not be opened. Test it before going on. Every other file function takes this number.
2. **Read and write.** `fs_pread` and `fs_pwrite` name the offset on every call. There is no current position to keep track of and no seek. `fs_append` is the one exception, described under its entry.
3. **Sync.** A write that has returned is in the operating system's cache, not yet on the disk. `fs_sync` returns once it is on the disk. Call it at the points where losing the data after a crash would be wrong.
4. **Close.** `fs_close` gives the descriptor back. Nothing closes a file for you, so write `defer fs_close(fd);` on the line after a successful open. Closing also drops a lock taken with `fs_lock`.

The module owns no memory. Bytes are read into and written from a `u8[]` that the caller allocates, usually with `alloc` in an arena, and the slice's length says how many bytes to move. [Arenas](/docs/tour/arenas) teaches `alloc`. [std/bytes](/docs/std/bytes) puts numbers and text into such a slice and takes them out. The only string the module returns is the listing of `fs_list_dir`, which is a copy.

No function stops the program. Each reports failure through its result: `-1`, `false` or `""`. None says why it failed.

## Functions

### Opening and closing

`fs_open(path: string, flags: i32): i32`

Opens the file at `path` and returns its descriptor, or `-1` on failure. It fails when the file does not exist and `FS_CREATE` is not given, when the directory does not exist, when `path` is a directory opened for writing, and when the process may not open the file.

Without `FS_RDWR` the file is open for reading only, and writes to it return `-1`. That holds with `FS_CREATE` too: `fs_open(path, FS_CREATE)` creates the file and then cannot write to it. The usual call for a data file is `fs_open(path, FS_RDWR | FS_CREATE)`.

A file made by `FS_CREATE` can be read and written by its owner and read by everyone else.

`fs_close(fd: i32): bool`

Closes the descriptor. It returns `true` on success and `false` when `fd` is negative or is not an open descriptor, which includes one that was already closed.

### Reading and writing at an offset

`fs_pread(fd: i32, buf: u8[], offset: i64): i32`

Reads up to `buf.len` bytes from the file, starting `offset` bytes from its beginning, into `buf`. It returns the number of bytes read. That is less than `buf.len` when the file ends first, and `0` when `offset` is at or past the end. It returns `-1` on an error, such as a negative offset or a descriptor that is not open.

It returns `0` and reads nothing when `fd` is negative or `buf` is empty. A failed `fs_open` followed by a read therefore looks like an empty file, which is one more reason to test the descriptor.

`fs_pwrite(fd: i32, buf: u8[], offset: i64): i32`

Writes all of `buf` to the file, starting `offset` bytes from its beginning, over whatever is there. It returns the number of bytes written, or `-1` on an error, such as a file opened for reading only. Writing past the end makes the file longer, and a gap left between the old end and `offset` reads back as zero bytes.

It returns `0` and writes nothing when `fd` is negative or `buf` is empty.

`fs_pwrite_str(fd: i32, data: string, offset: i64): i32`

The same as `fs_pwrite`, taking the bytes from a string.

### Appending

`fs_append(fd: i32, buf: u8[]): i32`

Writes all of `buf` at the descriptor's own position and moves that position past it. It returns the number of bytes written, `-1` on an error, and `0` when `fd` is negative or `buf` is empty.

Where that position is depends on how the file was opened:

- Opened with `FS_APPEND`, every `fs_append` goes to the end of the file, wherever other writers have left it. This is the way to keep a log.
- Opened without `FS_APPEND`, the position starts at the beginning of the file, and only `fs_append` moves it. `fs_pread` and `fs_pwrite` leave it alone. The first `fs_append` on such a file overwrites its first bytes.

On a file opened with `FS_APPEND`, use `fs_append` for writes and not `fs_pwrite`. What `fs_pwrite` does there differs between macOS and Linux.

### Size and durability

`fs_size(fd: i32): i64`

The length of the file in bytes, or `-1` when `fd` is negative or not open.

`fs_truncate(fd: i32, size: i64): bool`

Sets the length of the file to `size`. A shorter length cuts the end off. A longer one adds zero bytes. It returns `false` when `fd` or `size` is negative and when the change fails.

`fs_sync(fd: i32): bool`

Asks the operating system to put the file's data on the disk and returns when that is done. It returns `false` when `fd` is negative or the sync fails. It is slow next to a write, so group several writes before one sync.

### Locking

`fs_lock(fd: i32, exclusive: bool): bool`

Takes an advisory lock on the file and returns `true`, or returns `false` at once when the lock is held in a way that conflicts. It never waits.

- With `exclusive` set to `true` the lock is for a writer. It is granted only when nobody else holds any lock.
- With `false` it is a shared lock for a reader. Any number of readers can hold one together.

The lock is advisory: it stops other callers of `fs_lock`, not reads and writes. It works only between programs that all ask for it.

The lock belongs to the open descriptor, not to the process. A second `fs_open` of the same file in the same program gets a different descriptor and competes with the first. Calling `fs_lock` again on a descriptor that already holds a lock changes its kind.

`fs_unlock(fd: i32): bool`

Releases the lock held through `fd`. It returns `true` even when no lock was held, and `false` when `fd` is negative or not open. Closing the descriptor releases the lock as well.

### Paths

`fs_mkdir_all(path: string): bool`

Creates the directory `path` and any missing directories above it. It returns `true` when the directory was created.

It returns `false` when `path` already exists, so `false` alone does not mean the directory is missing. It also returns `false` for an empty path and when a directory could not be made.

Give an absolute path. With a relative path such as `data/logs` it creates nothing and returns `false`.

`fs_rename(old_path: string, new_path: string): bool`

Renames a file or a directory. When a file already exists at `new_path` it is replaced, and the replacement is atomic: another process sees either the old file or the new one, never a part of each. It returns `false` when `old_path` does not exist or the rename fails. Both paths must be on the same file system.

`fs_remove(path: string): bool`

Removes a file or an empty directory. It returns `false` when `path` does not exist and when it is a directory that still has entries.

`fs_list_dir(dir_path: string): string`

The names of the entries in the directory, one per line, sorted by byte value and joined with `\n`. There is no newline after the last name. Files and directories are both listed, by name only, without the directory's path. `.` and `..` are left out. Names that begin with a dot are included.

It returns `""` when the directory is empty, when it does not exist, and when `dir_path` is not a directory. Read the names with `str_split_len` and `str_split_at` from [std/io](/docs/std/io).

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/fs";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/fs" as fs;`, `fs.fs_open(path, fs.FS_RDWR)` and `fs.open_file(path, fs.FS_RDWR)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `fs_open` | `open_file` |
| `fs_close` | `close_file` |
| `fs_pread` | `pread_bytes` |
| `fs_pwrite` | `pwrite_bytes` |
| `fs_pwrite_str` | `pwrite_str` |
| `fs_append` | `append_bytes` |
| `fs_sync` | `sync_file` |
| `fs_size` | `file_size` |
| `fs_truncate` | `truncate_file` |
| `fs_lock` | `lock_file` |
| `fs_unlock` | `unlock_file` |
| `fs_mkdir_all` | `mkdir_all` |
| `fs_rename` | `rename_path` |
| `fs_remove` | `remove_path` |
| `fs_list_dir` | `list_dir` |

## Examples

Writing at offsets and reading back. The gap between the two writes is zero bytes.

```tide check
import "std/fs";
import "std/bytes";

fn main(): void {
    let path = "/tmp/tide_fs_example.db";
    fs_remove(path);

    let fd = fs_open(path, FS_RDWR | FS_CREATE);
    if fd < 0 {
        println("cannot open", path);
        return;
    }
    defer fs_close(fd);

    println(fs_pwrite_str(fd, "hello world", 0 as i64));
    println(fs_pwrite_str(fd, "END", 16 as i64));
    println(fs_size(fd));

    arena scratch(1024) {
        var buf = alloc(scratch, u8, 5);
        println(fs_pread(fd, buf, 6 as i64), bytes_read_str(buf, 0, 5));

        // Near the end of the file a read comes back short.
        let n = fs_pread(fd, buf, 16 as i64);
        println(n, bytes_read_str(buf, 0, n));
        println(fs_pread(fd, buf, 100 as i64));

        // The gap was never written.
        println(fs_pread(fd, buf, 11 as i64), buf[0], buf[4]);
    }

    println(fs_sync(fd));
    fs_remove(path);
}
```

A native build prints:

```
11
3
19
5 world
3 END
0
5 0 0
true
```

A log that is only ever added to. `FS_APPEND` sends every `fs_append` to the end.

```tide check
import "std/fs";
import "std/bytes";

fn add_line(fd: i32, line: string): bool {
    arena scratch(1024) {
        var buf = alloc(scratch, u8, line.len + 1);
        bytes_write_str(buf, 0, line);
        buf[line.len] = '\n';
        return fs_append(fd, buf) == buf.len;
    }
}

fn main(): void {
    let path = "/tmp/tide_fs_example.log";
    fs_remove(path);

    let fd = fs_open(path, FS_RDWR | FS_CREATE | FS_APPEND);
    if fd < 0 {
        println("cannot open", path);
        return;
    }
    defer fs_close(fd);

    println(add_line(fd, "started"));
    println(add_line(fd, "working"));
    println(fs_sync(fd), fs_size(fd));

    arena scratch(1024) {
        let size = fs_size(fd) as i32;
        var all = alloc(scratch, u8, size);
        fs_pread(fd, all, 0 as i64);
        print(bytes_read_str(all, 0, size));
    }
    fs_remove(path);
}
```

A native build prints:

```
true
true
true 16
started
working
```

Replacing a file so that a reader never sees half of it: write a new file beside it, sync, then rename over the old one.

```tide check
import "std/fs";
import "std/io";

fn save(path: string, content: string): bool {
    let tmp = path + ".tmp";
    let fd = fs_open(tmp, FS_RDWR | FS_CREATE | FS_TRUNC);
    if fd < 0 {
        return false;
    }
    let wrote = fs_pwrite_str(fd, content, 0 as i64);
    let synced = fs_sync(fd);
    fs_close(fd);
    if wrote != content.len || !synced {
        fs_remove(tmp);
        return false;
    }
    return fs_rename(tmp, path);
}

fn main(): void {
    let path = "/tmp/tide_fs_example.json";
    println(save(path, "{\"version\":1}"));
    println(save(path, "{\"version\":2}"));
    println(io_read_file(path));
    println(io_file_exists(path + ".tmp"));
    fs_remove(path);
}
```

A native build prints:

```
true
true
{"version":2}
false
```

One writer at a time. The second descriptor stands in for a second program.

```tide check
import "std/fs";

fn main(): void {
    let path = "/tmp/tide_fs_example.lock";
    let first = fs_open(path, FS_RDWR | FS_CREATE);
    let second = fs_open(path, FS_RDWR);
    if first < 0 || second < 0 {
        println("cannot open", path);
        return;
    }

    println(fs_lock(first, true));
    println(fs_lock(second, true));
    println(fs_lock(second, false));

    println(fs_unlock(first));
    println(fs_lock(second, true));

    // Closing releases the lock.
    fs_close(second);
    println(fs_lock(first, true));

    fs_close(first);
    fs_remove(path);
}
```

A native build prints:

```
true
false
false
true
true
true
```

Making a directory, listing it and clearing it away.

```tide check
import "std/fs";
import "std/io";

fn main(): void {
    let dir = "/tmp/tide_fs_example_dir";
    println(fs_mkdir_all(dir + "/logs/2026"));
    println(fs_mkdir_all(dir + "/logs/2026"));

    io_write_file(dir + "/b.txt", "b");
    io_write_file(dir + "/a.txt", "a");

    let names = fs_list_dir(dir);
    for i in 0..str_split_len(names, "\n") {
        println(str_split_at(names, "\n", i));
    }

    // A directory must be empty before it can be removed.
    println(fs_remove(dir));
    fs_remove(dir + "/a.txt");
    fs_remove(dir + "/b.txt");
    fs_remove(dir + "/logs/2026");
    fs_remove(dir + "/logs");
    println(fs_remove(dir), fs_list_dir(dir).len);
}
```

A native build prints:

```
true
false
a.txt
b.txt
logs
false
true 0
```
