# std/time

`std/time` reads the wall clock, formats and parses UTC timestamps, sleeps, and runs a function on an interval. It needs no capability.

```tide fragment
import "std/time";
```

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

All times are UTC. There are no time zones and no local time in this module. The clock is the system's wall clock, which can be set backward, so the difference of two readings is not a reliable stopwatch across a clock change.

## Functions

### The clock

`time_unix_ms(): i64`

The current time as milliseconds since 1 January 1970 UTC.

`time_unix_sec(): i64`

The current time as whole seconds since 1 January 1970 UTC.

Neither can fail.

### Formatting

`time_now_rfc3339(): string`

The current time as an RFC 3339 timestamp in UTC, to the second: `2026-12-09T10:30:00Z`. The string is always 20 bytes.

`time_rfc3339_add_sec(offset_sec: i64): string`

The time `offset_sec` seconds from now, in the same form. A negative offset gives a time in the past: `time_rfc3339_add_sec(-86400 as i64)` is this moment yesterday.

`time_format_hm(unix_sec: i64): string`

The hour and minute of a Unix time in seconds, as `HH:MM` on the 24-hour clock in UTC. `time_format_hm(0 as i64)` is `00:00`.

`time_format_md(unix_sec: i64): string`

The month and day of a Unix time in seconds, as `MM-DD` in UTC. `time_format_md(0 as i64)` is `01-01`.

Both accept a negative time, which is a moment before 1970. There is no function that formats a full timestamp from a given Unix time.

### Parsing

`time_parse_rfc3339_unix(ts: string): i64`

Reads a timestamp of the form `YYYY-MM-DDTHH:MM:SS` and returns it as Unix seconds.

It reads the first 19 bytes and nothing else. This has three consequences:

- Whatever follows the seconds is ignored. Fractions of a second are dropped, and a zone offset such as `+02:00` is not applied. The time is always taken as UTC.
- The separators are not checked. `2026-12-09 10:30:00` parses the same as the form with `T`.
- A text shorter than 19 bytes is invalid.

It returns `0` when the text is invalid: too short, a field that is not a number, or a date or time that does not exist, such as month 13, 30 February, hour 24 or second 60. `0` is also the correct answer for `1970-01-01T00:00:00Z`, so the two cannot be told apart.

### Waiting

`time_sleep_ms(ms: i32): void`

Stops the calling thread for `ms` milliseconds. Zero or a negative number returns at once.

`time_spawn_interval(interval_ms: i32, cb: fn(): void): void`

Starts a background thread that calls `cb` every `interval_ms` milliseconds, and returns at once. The first call comes one interval after the start. An interval of zero or less is taken as 1000.

The thread cannot be stopped and it does not keep the program alive: when `main` returns, the process ends and the thread with it. If the thread cannot be created, nothing happens and nothing reports it.

`cb` runs on its own thread, at the same time as the rest of the program. It is a plain function or a lambda, and a lambda captures nothing, so it reaches the rest of the program only through functions and constants. [Lambdas](/docs/tour/lambdas) explains this. Strings that `cb` builds are released before its next call.

## Names under an alias

Each function that comes from the runtime is declared under a short name and given its usual name with `as`. With a plain `import "std/time";` only the usual name exists. When the module is imported with an alias, the function answers to both: after `import "std/time" as time;`, `time.time_sleep_ms(50)` and `time.sleep_ms(50)` are the same call. [Modules](/docs/tour/modules) teaches aliases.

| Usual name | Short name |
| --- | --- |
| `time_unix_ms` | `unix_ms` |
| `time_unix_sec` | `unix_sec` |
| `time_now_rfc3339` | `now_rfc3339` |
| `time_rfc3339_add_sec` | `rfc3339_add_sec` |
| `time_parse_rfc3339_unix` | `parse_rfc3339_unix` |
| `time_format_hm` | `format_hm` |
| `time_format_md` | `format_md` |
| `time_sleep_ms` | `sleep_ms` |
| `time_spawn_interval` | `spawn_interval` |

## Examples

Reading the clock and measuring a wait.

```tide check
import "std/time";

fn main(): void {
    println("now:", time_now_rfc3339());
    println("in an hour:", time_rfc3339_add_sec(3600 as i64));
    println("a day ago:", time_rfc3339_add_sec(-86400 as i64));

    let start = time_unix_ms();
    time_sleep_ms(250);
    let took = time_unix_ms() - start;
    println("slept for", took, "ms");
}
```

Formatting and parsing do not depend on the clock when the time is given.

```tide check
import "std/time";

fn main(): void {
    let t = time_parse_rfc3339_unix("2026-12-09T10:30:00Z");
    println(t);
    println(time_format_hm(t), time_format_md(t));

    // The offset is ignored: this is read as 10:30 UTC.
    println(time_parse_rfc3339_unix("2026-12-09T10:30:00+02:00"));

    // Invalid input gives 0.
    println(time_parse_rfc3339_unix("2026-12-09"));
    println(time_parse_rfc3339_unix("2026-02-30T10:30:00Z"));

    // A moment before 1970 is negative.
    let before = time_parse_rfc3339_unix("1969-12-31T23:59:00Z");
    println(before, time_format_hm(before), time_format_md(before));
}
```

A native build prints:

```
1796812200
10:30 12-09
1796812200
0
0
-60 23:59 12-31
```

How long until a deadline.

```tide check
import "std/time";

fn main(): void {
    let deadline = time_parse_rfc3339_unix("2030-01-01T00:00:00Z");
    let left = deadline - time_unix_sec();
    if left <= (0 as i64) {
        println("the deadline has passed");
    } else {
        println(left / (86400 as i64), "days to go");
    }
}
```

A function on an interval. `main` sleeps to keep the program alive while the ticks arrive.

```tide check
import "std/time";

fn tick(): void {
    println("tick at", time_format_hm(time_unix_sec()));
}

fn main(): void {
    time_spawn_interval(200, tick);
    time_sleep_ms(1000);
    println("done");
}
```
