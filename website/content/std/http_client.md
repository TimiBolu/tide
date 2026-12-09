# std/http_client

`std/http_client` makes HTTP and HTTPS requests. It is built on the system's libcurl, which handles TLS, name lookup, redirects and connection reuse.

```tide fragment
import "std/http_client";
```

A dependency that imports `std/http_client` needs the `net` capability in the project's `tide.json`. Code in the project itself needs nothing. [Packages](/docs/tour/packages) shows where `allow` is written.

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`. The machine that builds the program needs libcurl to link against. macOS has it. On Linux it comes with the libcurl development package.

## How it fits together

A request is one call, and the call waits until the response has arrived in full or the request has failed.

1. **Call** `http_client_get`, `http_client_post` or `http_client_request`. The result is the HTTP status, such as `200` or `404`.
2. **Test for `0`.** A result of `0` means no response came: the name was not found, the connection was refused, the time ran out. `http_client_last_error()` then holds the reason as text.
3. **Read the body** with `http_client_last_body()`.

A status of `404` or `500` is a response, not a failure. The call returns that number and the body is there to read.

**The last response belongs to the thread.** The body and the error are kept per thread and replaced by that thread's next request. Read them straight after the call. Two threads making requests at the same time do not disturb each other, so the module is safe in the handlers of [std/http](/docs/std/http).

**Memory.** `http_client_last_body()` and `http_client_last_error()` return copies. A string taken from them stays valid after the next request. There is nothing to open and nothing to close. Each thread keeps its connections to recent hosts and uses them again.

**What a request cannot do.** The response's headers are not available, only its status and body. The body is received whole, not as a stream.

### Headers

Every request function takes its headers as one string, one header to a line, lines separated by `\n`:

```tide fragment
let headers = "Authorization: Bearer ${token}\nAccept: application/json";
```

Blank lines are skipped and the space around a line is removed. Pass `""` for no extra headers.

When a request has a body and no `Content-Type` header, libcurl sends `Content-Type: application/x-www-form-urlencoded`. Set the header when the body is anything else, such as JSON.

### Timeouts

`timeout_ms` is the limit for the whole request in milliseconds, from the name lookup to the last byte of the body. Zero or a negative number means 15000. Connecting is limited to the smaller of `timeout_ms` and 5000. A request that runs out of time returns `0`.

## Functions

### Making a request

`http_client_get(url: string, headers: string, timeout_ms: i32): i32`

Sends a `GET` request to `url` and returns the status of the response, or `0` when no response came. Redirects are followed.

`http_client_post(url: string, body: string, headers: string, timeout_ms: i32): i32`

Sends a `POST` request with `body` and returns the status, or `0` when no response came. Redirects are followed. An empty `body` sends a request with no body.

`http_client_request(method: string, url: string, body: string, headers: string, timeout_ms: i32): i32`

Sends a request with any method: `"PUT"`, `"PATCH"`, `"DELETE"`, `"HEAD"`. The method is sent as written, so use capitals. `body` is sent when it is not empty, whatever the method. It returns the status, or `0` when no response came. Redirects are followed, and the status returned is that of the last response.

`http_client_get` and `http_client_post` are this function with the method filled in.

`http_client_request_no_redirect(method: string, url: string, body: string, headers: string, timeout_ms: i32): i32`

The same as `http_client_request`, except that a redirect is not followed. A `302` comes back as `302`, with its own body. Use it to see where a server sends a client, or when following a redirect would be wrong.

`http_client_unix_request(socket_path: string, method: string, path: string, body: string, headers: string, timeout_ms: i32): i32`

Sends a request over the Unix domain socket at `socket_path`, the way local daemons such as Docker are reached. `path` is the path and query of the request, starting with `/`. The `Host` header is `localhost`. Redirects are not followed. It returns the status, or `0` when no response came, for example because nothing listens on the socket.

The `url` of the other functions starts with `http://` or `https://`. A URL that libcurl cannot read gives `0`.

### Reading the result

`http_client_last_body(): string`

The body of the response to the last request on this thread. It is `""` when the response had no body, when the last request returned `0`, and before the first request.

`http_client_last_error(): string`

Why the last request on this thread returned `0`, in libcurl's words: `Couldn't connect to server`, `Couldn't resolve host name`, `URL using bad/illegal format or missing URL`. It is `""` when the last request got a response, and before the first request.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/http_client";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/http_client" as client;`, `client.http_client_get(url, "", 0)` and `client.get(url, "", 0)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `http_client_request` | `request` |
| `http_client_get` | `get` |
| `http_client_post` | `post` |
| `http_client_last_body` | `last_body` |
| `http_client_last_error` | `last_error` |
| `http_client_request_no_redirect` | `request_no_redirect` |
| `http_client_unix_request` | `unix_request` |

## Examples

A `GET` with the three steps: call, test for `0`, read the body.

```tide check
import "std/http_client";

fn main(): void {
    let status = http_client_get("https://example.com/", "", 5000);
    if status == 0 {
        println("request failed:", http_client_last_error());
        return;
    }
    let body = http_client_last_body();
    println("status", status, "with", body.len, "bytes");
}
```

Posting JSON and reading a JSON reply. [JSON](/docs/tour/json) teaches `json { ... }` and the `Json` type.

```tide check
import "std/http_client";

fn main(): void {
    let payload = json { name: "tide", stars: 1200 };
    let headers = "Content-Type: application/json\nAccept: application/json";

    let status = http_client_post("http://127.0.0.1:8080/repos", payload, headers, 3000);
    if status == 0 {
        println("no response:", http_client_last_error());
        return;
    }
    if status >= 400 {
        println("server said", status, http_client_last_body());
        return;
    }

    let reply = json_from(http_client_last_body());
    println("created with id", reply.id.i64());
}
```

Other methods, and a token in a header.

```tide check
import "std/http_client";
import "std/io";

fn main(): void {
    let token = io_env("API_TOKEN", "");
    let auth = "Authorization: Bearer ${token}";
    let base = "http://127.0.0.1:8080";

    let put = http_client_request("PUT", base + "/items/7", json { done: true },
        auth + "\nContent-Type: application/json", 3000);
    println("PUT", put);

    let del = http_client_request("DELETE", base + "/items/7", "", auth, 3000);
    println("DELETE", del);
}
```

Seeing a redirect without following it.

```tide check
import "std/http_client";

fn main(): void {
    let url = "http://127.0.0.1:8080/old-page";

    let seen = http_client_request_no_redirect("GET", url, "", "", 3000);
    println("first answer:", seen);

    let followed = http_client_get(url, "", 3000);
    println("after following:", followed);
}
```

Against a server that answers `/old-page` with a `302` to a page that exists, a native build prints `first answer: 302` and `after following: 200`.

What failure looks like. Nothing listens on port 1 of this machine.

```tide check
import "std/http_client";

fn main(): void {
    let status = http_client_get("http://127.0.0.1:1/", "", 2000);
    println(status);
    println(http_client_last_error());
    println(http_client_last_body().len);

    println(http_client_get("not a url", "", 2000));
    println(http_client_last_error());
}
```

A native build prints:

```
0
Couldn't connect to server
0
0
URL using bad/illegal format or missing URL
```

A request to a daemon on a Unix socket.

```tide check
import "std/http_client";

fn main(): void {
    let status = http_client_unix_request("/var/run/docker.sock", "GET", "/version", "", "", 2000);
    if status == 0 {
        println("no daemon:", http_client_last_error());
        return;
    }
    println(status, http_client_last_body());
}
```

Retrying a request that got no response. [std/time](/docs/std/time) supplies the pause.

```tide check
import "std/http_client";
import "std/time";

fn get_with_retry(url: string, tries: i32): i32 {
    for attempt in 0..tries {
        let status = http_client_get(url, "", 2000);
        if status != 0 {
            return status;
        }
        println("attempt", attempt + 1, "failed:", http_client_last_error());
        time_sleep_ms(200 * (attempt + 1));
    }
    return 0;
}

fn main(): void {
    let status = get_with_retry("http://127.0.0.1:8080/health", 3);
    println("final status", status);
}
```
