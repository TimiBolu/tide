# std/http

`std/http` is an HTTP/1.1 server: it accepts requests, matches them against routes, reads their parts, and writes responses, static files and server-sent events.

```tide fragment
import "std/http";
```

A dependency that imports `std/http` needs the `net` capability in the project's `tide.json`. Code in the project itself needs nothing. [Packages](/docs/tour/packages) shows where `allow` is written.

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

To call other servers, use [std/http_client](/docs/std/http_client). There is no TLS here: put a proxy that speaks HTTPS in front of a public server.

## How it fits together

There are two ways to run a server. A program picks one.

**The handler form.** `http_serve` takes a function and does not return. The runtime accepts connections, reads each request in full, and calls the function with it on one of 32 worker threads. When the function returns, the runtime sends the response and keeps the connection open for the next request. This is the form for a real service.

```tide fragment
fn handle(req: i32): void {
    if req_match(req, "GET", "/hello") {
        res_text(req, 200, "hello");
    }
}

fn main(): void {
    http_serve("127.0.0.1", 8080, 1, handle);
}
```

**The loop form.** `http_listen` opens the port, and the program asks for one request at a time with `http_next`, answers it, and sends the answer with `http_finish`. Everything happens on the calling thread, one request after another, and each connection is closed after its response. This form lets the handler borrow the program's own variables, such as a list in an arena, because no other thread is involved.

```tide fragment
let server = http_listen("127.0.0.1", 8080);
while true {
    let req = http_next(server);
    if req < 0 {
        continue;
    }
    res_text(req, 200, "hello");
    http_finish(req);
}
```

The two forms share everything else.

**The request.** A handler is given a request number, and passes it to every `req_` and `res_` function. The number is a formality: each thread has one current request, and the functions act on that. It cannot be kept and used later or from another thread.

**Order of calls in a handler.** Test routes with `req_match` until one matches. Read what the request carries with the `req_` functions. Set the response with one of `res_json`, `res_text`, `res_error`, `res_no_content` or `res_static_dir`. A later response call replaces an earlier one. A handler that sets none sends `404` with the body `{"error":"not found"}`.

**Memory.** Every string a `req_` function returns is a copy, safe to keep for the rest of the handler. The strings passed to `res_` functions are copied in turn, so the response does not depend on the handler's variables. Nothing has to be freed. In the handler form, strings the handler builds are released after each request.

**Shared state in the handler form.** Up to 32 requests run at once, and the handler is a plain function that sees no local variables of `main`. What requests share has to live somewhere built for it: a file, a database, or the cache in [std/io](/docs/std/io) (`io_kv_set`, `io_kv_get`).

**What must be closed.** In the loop form, every request from `http_next` must reach `http_finish`, or its connection stays open. `defer http_finish(req);` as the first line of the handling function does it on every path. `http_close` gives back the port. In the handler form there is nothing to close.

**What the server prints.** The loop form prints a line when it starts listening and a line for every request. The handler form prints start-up lines that include a memory map of its runtime. Both go to standard output.

## Functions

### Starting a server

`http_serve(host: string, port: i32, shards: i32, handler: fn(i32): void): void`

Starts the server on `host` and `port` and runs it for the life of the process. `handler` is called once for every request, with the request number. Pass a named function or a lambda. [Lambdas](/docs/tour/lambdas) explains why it cannot use the variables around it.

`host` must be an IPv4 address written in numbers, such as `"127.0.0.1"` or `"0.0.0.0"`. With anything else, `"localhost"` included, the call prints `invalid IPv4 host` to standard error and returns at once. That is the only case in which it returns.

`shards` is the number of threads that accept connections and move bytes, from 1 to 8. Values outside that range are brought into it. On macOS it is always 1. Handlers do not run on these threads, so one shard is enough for most programs. Each shard holds up to 256 connections.

A request is handed to the handler when its headers and the whole body named by `Content-Length` have arrived. When more requests are waiting than the workers can take, new ones are answered `503` with `{"error":"server busy"}`.

`http_listen(host: string, port: i32): i32`

Opens the port for the loop form and returns the server number, which is `1`. It returns `-1` when `host` is not an IPv4 address written in numbers and when the port cannot be opened, for example because it is in use. A process has one such server at a time.

`http_next(server: i32): i32`

Waits for the next connection, reads its request and returns the request number, which is `1`. It returns `-1` when `server` is not a listening server and when the connection sent nothing. A caller that gets `-1` goes round its loop again.

The request is read with a single receive of up to 16384 bytes. A request larger than that, or a body that arrives after its headers, is cut short. The handler form does not have this limit.

`http_finish(req: i32): void`

Sends the response that was set for the request and closes the connection. A second call for the same request does nothing. Loop form only: in a handler given to `http_serve` the runtime sends the response itself, and the handler must not call this.

`http_close(server: i32): void`

Stops listening and frees the port. Loop form only. After it, `http_next` returns `-1`.

### Counters

`http_uptime_ms(): i32`

Milliseconds since the server started. It is `0` when no server is running.

`http_total_requests(): i32`

The number of requests received since the server started, counting the one being handled.

### Routing

`req_match(req: i32, method: string, pattern: string): bool`

`true` when the request has the given method and its path fits `pattern`.

- `method` is compared exactly and is written in capitals: `"GET"`, `"POST"`.
- The path is the part of the address before `?`. Path and pattern are cut at `/` and compared piece by piece. They must have the same number of pieces. A `/` at the start or the end of either makes no difference, so `/users/7/` fits `/users/:id`.
- A piece of the pattern that starts with `:` fits any text and names it. After a match, `req_param(req, "id")` returns what stood in the place of `:id`.
- Every other piece must be equal to the path's piece, letter case included.

There is no wildcard for several pieces and no pattern for a method. Routes are tried in the order the program writes them, so put `/users/me` before `/users/:id`.

The named pieces belong to the last call that matched. Read them before calling `req_match` again.

### Reading the request

`req_method(req: i32): string`

The method, in capitals as it was sent: `GET`, `POST`, `OPTIONS`.

`req_path(req: i32): string`

The path, without the query string. For `/search?q=tide` it is `/search`.

`req_body(req: i32): string`

The body as it was sent, or `""` when there is none. Decode a JSON body with `json_parse<T>(req_body(req))` or read it with `json_from(req_body(req))`. [JSON](/docs/tour/json) teaches both.

`req_param(req: i32, key: string): string`

The text that matched `:key` in the pattern of the last successful `req_match`. It returns `""` when the pattern had no such name.

`req_param_i32(req: i32, key: string): i32`

The same piece as a number. It returns `-1` when there is no such name and when the text is not a whole number, as with `/users/abc`. A path cannot be told apart from one that really holds `-1`, so use ids that are zero or more.

`req_query(req: i32, key: string): string`

The value of `key` in the query string. For `/search?q=tide&page=2`, `req_query(req, "page")` is `2`. It returns `""` when the key is absent. A key written without `=`, as in `?debug`, has the value `true`. When a key appears twice, the last value is returned.

The value is not decoded. `?q=a%20b` gives `a%20b`, and a `+` stays a `+`.

`req_header(req: i32, key: string): string`

The value of the request header `key`, without the space around it. The name is matched without regard to letter case. It returns `""` when the header is absent.

`req_cookie(req: i32, name: string): string`

The value of the cookie `name` from the `Cookie` header, or `""` when there is no such cookie.

`req_json_has(req: i32, key: string): bool`

`true` when the body is a JSON object that has a member named `key` at its top level. It is `false` when the body is empty, is not JSON, or is a JSON array. Use it to tell a member that was left out from one sent with an empty value.

### Writing the response

Each of these sets the response. It is sent when the handler returns, or at `http_finish` in the loop form.

`res_json(req: i32, status: i32, body: string): void`

Sets the status and the body, with `Content-Type: application/json`. The body is sent as given and is not checked. Build it with `json(value)` or `json { ... }`.

`res_text(req: i32, status: i32, body: string): void`

Sets the status and the body, with `Content-Type: text/plain`.

`res_error(req: i32, status: i32, msg: string): void`

Sets the status and the JSON body `{"error":"..."}` holding `msg`, quoted and escaped.

`res_no_content(req: i32): void`

Sets status `204` with an empty body.

`res_set_header(req: i32, name: string, value: string): void`

Adds a header to the response. Each call adds one more line, so calling it twice with one name sends that header twice. An empty `name` is ignored. It may be called before or after the response is set.

The headers are sent in the handler form only. The loop form drops them.

Every response also carries `Content-Length`, `Access-Control-Allow-Origin: *` and a `Connection` header. The handler form adds `Access-Control-Allow-Headers` and `Access-Control-Allow-Methods`.

The status line gets its reason text from a short table: 200, 201, 204, 400, 404, 405, 409, 500 and 507. Any other status is sent with the right number and the text `OK`, as in `HTTP/1.1 418 OK`. Clients go by the number.

### Static files

`res_static_dir(req: i32, root_dir: string): bool`

Answers the request with a file from the directory `root_dir`, and returns `true` when it has set a response.

- Only `GET` and `HEAD` requests are served. For any other method it returns `false`.
- The request path is taken as a file path under `root_dir`. The path `/` means `index.html`.
- A path that contains `..` is refused: the response is `400` with `{"error":"invalid path"}`, and the result is `true`.
- When the file is not there and the path has no file extension, `root_dir/index.html` is served in its place. This lets a single-page application own every address that is not a file.
- When nothing was found it returns `false` and leaves the response as it was.

`Content-Type` is chosen from the file's extension: `.html`, `.htm`, `.js`, `.mjs`, `.css`, `.json`, `.svg`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.ico`, `.woff`, `.woff2`, `.ttf` and `.txt` are known. Anything else is `application/octet-stream`.

Call it after the API routes, as the last thing a handler tries.

### Server-sent events

A browser opens a stream with `new EventSource("/events")` and the server pushes events down it for as long as the page stays open. Handler form only.

`res_sse_subscribe(req: i32, topic: string): void`

Turns this request's connection into an event stream subscribed to `topic`. When the handler returns, the runtime sends the stream's headers and a first event named `connected`, and then keeps the connection open. A response set with a `res_` function in the same handler is not sent.

A topic is any text up to 64 bytes. A subscriber with the topic `""` receives every event. The server holds up to 256 subscribers. A stream that has nothing to send gets a comment line every 25 seconds, which keeps proxies from closing it.

In the loop form the call does nothing.

`sse_publish(topic: string, event: string, data: string): i32`

Sends an event to every subscriber of `topic`. With the topic `""` it goes to all subscribers. It may be called from a handler or from any other thread, such as the callback of `time_spawn_interval` in [std/time](/docs/std/time).

`event` is the event's name, up to 32 bytes. With `""` the event has no name and arrives at the browser's `onmessage`. `data` is its text, up to 1024 bytes. Longer values are cut. `data` must be one line, because a newline ends an event. JSON written by `json { ... }` is one line.

It returns `0` when the server has no subscribers at all, and then nothing is sent. Otherwise it returns `1`. The result does not say how many subscribers the topic had, or whether it had any.

### Outbound requests

`http_fetch(req: i32, host: string, port: i32, path: string, cb: fn(i32, i32, string): void): void`

`http_fetch_post(req: i32, host: string, port: i32, path: string, body: string, cb: fn(i32, i32, string): void): void`

These are declared for calling another server from a handler without holding a thread: `cb` would be called with the request number, the other server's status and its body, and would set the response.

In the current runtime they have no effect. Handlers run on worker threads, where the calls return without starting a request. `cb` is never called, and the response stays whatever the handler set, which is `404` when it set nothing.

Use [std/http_client](/docs/std/http_client) in a handler instead. Its calls wait, but they hold only the worker thread of that one request.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/http";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/http" as http;`, `http.http_listen(host, port)` and `http.listen(host, port)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `http_serve` | `serve` |
| `http_listen` | `listen` |
| `http_close` | `close_server` |
| `http_next` | `next_request` |
| `http_finish` | `finish_request` |
| `http_uptime_ms` | `uptime_ms` |
| `http_total_requests` | `total_requests` |
| `req_match` | `match_route` |
| `http_fetch` | `fetch` |
| `http_fetch_post` | `fetch_post` |

The other functions have one name each: `req_method`, `req_path`, `req_body`, `req_param`, `req_param_i32`, `req_query`, `req_header`, `req_cookie`, `req_json_has`, `res_set_header`, `res_json`, `res_text`, `res_error`, `res_no_content`, `res_static_dir`, `res_sse_subscribe`, `sse_publish`.

## Examples

A service in the handler form: routes, a path parameter, a query value, a JSON body and a header.

```tide check
import "std/http";

struct NewUser {
    name: string;
    admin: bool;
}

fn handle(req: i32): void {
    if req_match(req, "GET", "/health") {
        res_json(req, 200, json {
            status: "ok",
            uptime_ms: http_uptime_ms(),
            requests: http_total_requests(),
        });
        return;
    }

    if req_match(req, "GET", "/users/:id") {
        let id = req_param_i32(req, "id");
        if id < 0 {
            res_error(req, 400, "id must be a number");
            return;
        }
        let verbose = req_query(req, "verbose") == "true";
        res_set_header(req, "Cache-Control", "no-store");
        res_json(req, 200, json { id: id, name: "user ${id}", verbose: verbose });
        return;
    }

    if req_match(req, "POST", "/users") {
        if !req_json_has(req, "name") {
            res_error(req, 400, "name is required");
            return;
        }
        let user = json_parse<NewUser>(req_body(req));
        res_json(req, 201, json(user));
        return;
    }

    if req_method(req) == "OPTIONS" {
        res_no_content(req);
        return;
    }

    res_error(req, 404, "no route for ${req_path(req)}");
}

fn main(): void {
    http_serve("127.0.0.1", 8080, 1, handle);
}
```

Trying it from a shell:

```sh
curl 'http://127.0.0.1:8080/users/7?verbose'
curl -X POST http://127.0.0.1:8080/users -d '{"name":"ada","admin":true}'
```

```
{"id":7,"name":"user 7","verbose":true}
{"name":"ada","admin":true}
```

The same in the loop form, where the handler can change a variable of `main`.

```tide check
import "std/http";

fn handle(req: i32, hits: &mut i32): void {
    defer http_finish(req);

    if req_match(req, "GET", "/count") {
        hits += 1;
        res_text(req, 200, "request number ${http_total_requests()}");
        return;
    }
    res_error(req, 404, "not found");
}

fn main(): void {
    let server = http_listen("127.0.0.1", 8080);
    if server < 0 {
        println("cannot listen on 8080");
        return;
    }
    defer http_close(server);

    var hits = 0;
    while true {
        let req = http_next(server);
        if req < 0 {
            continue;
        }
        handle(req, &mut hits);
    }
}
```

An API and a website from one server. The API routes come first, and the files in `public/` answer everything else.

```tide check
import "std/http";

fn handle(req: i32): void {
    if req_match(req, "GET", "/api/time") {
        res_json(req, 200, json { uptime_ms: http_uptime_ms() });
        return;
    }
    if res_static_dir(req, "public") {
        return;
    }
    res_error(req, 404, "not found");
}

fn main(): void {
    http_serve("0.0.0.0", 8080, 1, handle);
}
```

Reading a session cookie and a header.

```tide check
import "std/http";

fn handle(req: i32): void {
    let session = req_cookie(req, "session");
    if session.len == 0 {
        res_set_header(req, "Set-Cookie", "session=abc123; HttpOnly; Path=/");
        res_text(req, 200, "welcome, new visitor");
        return;
    }
    let agent = req_header(req, "User-Agent");
    res_text(req, 200, "welcome back, ${session}, using ${agent}");
}

fn main(): void {
    http_serve("127.0.0.1", 8080, 1, handle);
}
```

Server-sent events. A browser subscribes at `/events`, and a timer publishes to every subscriber once a second. A `POST` to `/say` publishes its body at once.

```tide check
import "std/http";
import "std/time";

fn tick(): void {
    sse_publish("clock", "tick", json { at: time_unix_sec() });
}

fn handle(req: i32): void {
    if req_match(req, "GET", "/events") {
        res_sse_subscribe(req, "clock");
        return;
    }
    if req_match(req, "POST", "/say") {
        let reached = sse_publish("clock", "said", json { text: req_body(req) });
        res_json(req, 200, json { subscribers: reached > 0 });
        return;
    }
    res_error(req, 404, "not found");
}

fn main(): void {
    time_spawn_interval(1000, tick);
    http_serve("127.0.0.1", 8080, 1, handle);
}
```

A subscriber sees this, with one more `tick` every second:

```
event: connected
data: {"topic":"clock"}

event: tick
data: {"at":1796812200}
```

The two fetch functions are part of the module and compile, but see their entry above before relying on them.

```tide check
import "std/http";

fn on_reply(req: i32, status: i32, body: string): void {
    res_json(req, 200, json { upstream_status: status, upstream_body: body });
}

fn handle(req: i32): void {
    if req_match(req, "GET", "/proxy") {
        http_fetch(req, "127.0.0.1", 9000, "/data", on_reply);
        return;
    }
    if req_match(req, "POST", "/proxy") {
        http_fetch_post(req, "127.0.0.1", 9000, "/data", req_body(req), on_reply);
        return;
    }
    res_error(req, 404, "not found");
}

fn main(): void {
    http_serve("127.0.0.1", 8080, 1, handle);
}
```
