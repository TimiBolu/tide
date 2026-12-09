# std/net

`std/net` is TCP: listen on a port, accept connections, connect to a server, and send and receive bytes, lines and fixed-size blocks. It also holds three small helpers for turning bytes and numbers into strings.

```tide fragment
import "std/net";
```

A dependency that imports `std/net` needs the `net` capability in the project's `tide.json`. Code in the project itself needs nothing. [Packages](/docs/tour/packages) shows where `allow` is written.

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

For HTTP, use [std/http](/docs/std/http) to serve and [std/http_client](/docs/std/http_client) to call. This module is for other protocols, and for TLS-free connections only: there is no encryption here.

## How it fits together

**Handles.** A socket is named by an `i32` handle. `net_listen`, `net_accept` and `net_connect` return one, and `-1` when they fail. The runtime keeps the real sockets in a table of 256, shared by the whole process. A handle is a slot in that table.

**A server** calls `net_listen` once, then `net_accept` in a loop. Each accept returns a handle for one client. **A client** calls `net_connect`. From there the two sides are the same: send, receive, close.

**Calls block.** `net_accept` waits for a client, and a receive waits for data. A program that serves several clients at once gives each its own thread with a `parallel` block, or takes them one after another. [Parallel](/docs/tour/parallel) teaches the block. `net_set_timeout` puts a limit on a wait.

**Two ways to receive.** Use one of them on a socket, not both.

- `net_recv` reads whatever has arrived into a `u8[]` that the caller owns, usually from an arena. The caller decides what the bytes mean.
- `net_recv_line` and `net_recv_exact` read through a buffer that the runtime keeps for each socket, and return strings. They are what a text protocol needs.

Bytes that the buffered pair has already taken from the network are in the runtime's buffer. `net_recv` does not look there, so after a `net_recv_line` it can wait for data that has in fact arrived.

**Failure.** The functions that return a string cannot return `-1`, so they record success in a flag. `net_last_ok()` reads it. Call it straight after `net_connect`, `net_send_all`, `net_recv_line` or `net_recv_exact`. An empty string with the flag `true` is an empty line. An empty string with the flag `false` is a closed connection, a timeout or an error.

**Memory.** A string from `net_recv_line`, `net_recv_exact` or `bytes_to_str` is a copy and stays valid after the next receive. `str_concat` and `i32_to_str` are different: their strings live in the arena passed to them and end with it.

**Closing.** Every handle from `net_listen`, `net_accept` and `net_connect` must be given back with `net_close`. `defer net_close(sock);` after a successful call does it on every path. A program that forgets runs out of the 256 slots.

## Functions

### Opening

`net_listen(host: string, port: i32): i32`

Starts listening for TCP connections on `host` and `port` and returns the listener's handle. `host` must be an IPv4 address written in numbers: `"127.0.0.1"` for this machine only, `"0.0.0.0"` for every interface. A name such as `"localhost"` is refused.

It returns `-1` when the address is not valid, when the port is already in use, when the process may not use the port, and when the socket table is full.

`net_accept(listener: i32): i32`

Waits for the next client of `listener` and returns a handle for the connection. It returns `-1` when `listener` is not a valid handle, when accepting fails, and when the socket table is full.

`net_connect(host: string, port: i32): i32`

Connects to `host` on `port` and returns a handle. `host` may be a name, which is looked up, or an IPv4 address. It returns `-1` when the name cannot be found, when the connection is refused, and when the socket table is full. It sets the `net_last_ok()` flag: `true` on success, `false` on failure.

`net_set_timeout(sock: i32, timeout_ms: i32): bool`

Limits how long each later receive and send on `sock` may wait, in milliseconds. It returns `true` when the limit was set and `false` when `sock` is not a valid handle or the system refused.

A receive that runs out of time fails like any other failed receive: `net_recv` returns `-1`, and `net_recv_line` and `net_recv_exact` return `""` with the flag `false`. The connection is still open. Part of a line that had already arrived is kept, and a later `net_recv_line` returns the whole line once the rest comes.

`net_close(sock: i32): void`

Closes the socket and frees its slot. A handle that is not valid is ignored, so closing twice does no harm at the time. The slot is handed to a later socket, though, so do not keep using a handle after closing it: the same number may by then name another connection.

### Sending

`net_send(client: i32, data: string): i32`

Sends the bytes of `data`. It returns the number of bytes sent, or `-1` when `client` is not a valid handle or the send fails. It does not touch the `net_last_ok()` flag.

`net_send_all(client: i32, data: string): i32`

Sends all of `data`, going back to the network until every byte has gone. It returns `data.len`, or `-1` when `client` is not valid or a send fails. It sets the `net_last_ok()` flag. This is the one to use when the flag is how the program tracks a connection's health.

### Receiving bytes

`net_recv(client: i32, buf: &mut u8[]): i32`

Waits for data and reads up to `buf.len` bytes into `buf`. It returns the number of bytes read, which can be anything from `1` to `buf.len`: TCP delivers a stream, and one send on the other side can arrive as several receives or share one with the next send. It returns `0` when the other side has closed the connection, and `-1` when `client` is not valid, on an error, and on a timeout.

Pass the slice as `&mut buf`. The bytes are in `buf[0..n]`.

`bytes_to_str(buf: &u8[], n: i32): string`

A string holding a copy of the first `n` bytes of `buf`. It returns `""` when `n` is zero or less, and the whole of `buf` when `n` is larger than it. Passing the result of `net_recv` straight in is therefore safe: `-1` and `0` give `""`.

### Receiving text

`net_recv_line(client: i32): string`

Waits for a whole line and returns it without its ending. A line ends at `\n`, and a `\r` directly before it is removed too. It sets the `net_last_ok()` flag.

It returns `""` with the flag `false` when the connection closes or fails, or the wait times out, before a line ending arrives. Bytes of an unfinished last line are not returned. A line of any length is accepted, so a peer that never sends `\n` makes the buffer grow.

`net_recv_exact(client: i32, n: i32): string`

Waits until `n` bytes have arrived and returns exactly those. It sets the `net_last_ok()` flag. With `n` of `0` it returns `""` with the flag `true`. It returns `""` with the flag `false` when `n` is negative, when `client` is not valid, and when the connection closes, fails or times out before `n` bytes have come.

A protocol that sends a length and then a body reads the length with `net_recv_line` and the body with `net_recv_exact`.

`net_last_ok(): bool`

Whether the last `net_connect`, `net_send_all`, `net_recv_line` or `net_recv_exact` on this thread succeeded. Each thread has its own flag. `net_listen`, `net_accept`, `net_recv`, `net_send`, `net_set_timeout` and `net_close` do not change it. Before the first of the four calls it is `false`.

### Strings in an arena

`str_concat(a: &mut Arena, s1: string, s2: string): string`

`s1` followed by `s2`, as a new string allocated in the arena or pool `a`. Pass it as `&mut name`.

`i32_to_str(a: &mut Arena, n: i32): string`

`n` in decimal, as a string allocated in the arena or pool `a`.

A string from either function lives in `a`. It must not be used after the `arena` or `pool` block ends, and the compiler does not check this. `s1 + s2` and `"${n}"` build the same strings without that limit, and are the better choice unless the memory has to be the arena's.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/net";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/net" as net;`, `net.net_connect(host, port)` and `net.connect(host, port)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `net_listen` | `listen` |
| `net_connect` | `connect` |
| `net_set_timeout` | `set_timeout` |
| `net_accept` | `accept` |
| `net_recv` | `recv_bytes` |
| `net_recv_line` | `recv_line` |
| `net_recv_exact` | `recv_exact` |
| `net_last_ok` | `last_ok` |
| `net_send` | `send_str` |
| `net_send_all` | `send_all` |
| `net_close` | `close_sock` |
| `bytes_to_str` | `bytes_as_str` |
| `str_concat` | `str_cat` |
| `i32_to_str` | `int_to_str` |

## Examples

An echo server and its client in one program. Each side runs on its own thread.

```tide check
import "std/net";

fn serve_one(listener: i32): void {
    let client = net_accept(listener);
    if client < 0 {
        return;
    }
    defer net_close(client);

    while true {
        let line = net_recv_line(client);
        if !net_last_ok() {
            break;
        }
        net_send_all(client, "echo: " + line + "\n");
    }
    println("server: client left");
}

fn talk(port: i32): void {
    let sock = net_connect("localhost", port);
    if sock < 0 {
        println("client: cannot connect");
        return;
    }
    net_send_all(sock, "one\r\ntwo\n");
    println(net_recv_line(sock));
    println(net_recv_line(sock));
    net_close(sock);
}

fn main(): void {
    let listener = net_listen("127.0.0.1", 9490);
    if listener < 0 {
        println("cannot listen on 9490");
        return;
    }
    defer net_close(listener);

    parallel {
        task serve_one(listener);
        task talk(9490);
    }
}
```

A native build prints:

```
echo: one
echo: two
server: client left
```

Receiving raw bytes into a buffer from an arena. The reads come back in pieces no larger than the buffer, and `0` marks the end.

```tide check
import "std/net";

fn count_bytes(listener: i32): void {
    let client = net_accept(listener);
    if client < 0 {
        return;
    }
    defer net_close(client);

    arena scratch(1024) {
        var buf = alloc(scratch, u8, 8);
        var total = 0;
        while true {
            let n = net_recv(client, &mut buf);
            if n <= 0 {
                break;
            }
            total += n;
        }
        println("received", total, "bytes");
    }
}

fn send_some(port: i32): void {
    let sock = net_connect("127.0.0.1", port);
    if sock < 0 {
        return;
    }
    println(net_send(sock, "0123456789"));
    println(net_send(sock, "abcdefghij"));
    net_close(sock);
}

fn main(): void {
    let listener = net_listen("127.0.0.1", 9491);
    if listener < 0 {
        println("cannot listen on 9491");
        return;
    }
    defer net_close(listener);

    parallel {
        task count_bytes(listener);
        task send_some(9491);
    }
}
```

A native build prints:

```
10
10
received 20 bytes
```

A length and then a body: the header is a line, the body is an exact count of bytes.

```tide check
import "std/net";

fn serve_one(listener: i32): void {
    let client = net_accept(listener);
    if client < 0 {
        return;
    }
    defer net_close(client);

    let header = net_recv_line(client);
    if !net_last_ok() {
        return;
    }
    let size = header.parse_i64(-1 as i64) as i32;
    let body = net_recv_exact(client, size);
    if !net_last_ok() {
        println("server: body was cut short");
        return;
    }
    println("server got:", body);
    net_send_all(client, "OK\n");
}

fn talk(port: i32): void {
    let sock = net_connect("127.0.0.1", port);
    if sock < 0 {
        return;
    }
    defer net_close(sock);

    let body = "line one\nline two";
    net_send_all(sock, "${body.len}\n" + body);
    println("client got:", net_recv_line(sock));
}

fn main(): void {
    let listener = net_listen("127.0.0.1", 9492);
    if listener < 0 {
        println("cannot listen on 9492");
        return;
    }
    defer net_close(listener);

    parallel {
        task serve_one(listener);
        task talk(9492);
    }
}
```

A native build prints:

```
server got: line one
line two
client got: OK
```

A client with a timeout, and what a failed connection looks like.

```tide check
import "std/net";

fn main(): void {
    let sock = net_connect("127.0.0.1", 9);
    println(sock, net_last_ok());

    let listener = net_listen("127.0.0.1", 9493);
    let quiet = net_connect("127.0.0.1", 9493);
    if listener < 0 || quiet < 0 {
        println("cannot set up");
        return;
    }
    defer net_close(listener);
    defer net_close(quiet);

    // Nobody answers on this connection, so the read gives up.
    println(net_set_timeout(quiet, 200));
    let line = net_recv_line(quiet);
    println(line.len, net_last_ok());
}
```

On a machine with nothing listening on port 9, a native build prints:

```
-1 false
true
0 false
```

The two arena helpers. Their strings are used inside the block that owns the memory.

```tide check
import "std/net";

fn main(): void {
    arena scratch(1024) {
        let label = str_concat(&mut scratch, "port ", i32_to_str(&mut scratch, 8080));
        println(label);
    }
}
```

A native build prints:

```
port 8080
```
