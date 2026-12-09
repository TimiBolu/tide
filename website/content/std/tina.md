# std/tina

`std/tina` is the direct interface to Tina, the runtime that runs isolates: small units of state that share nothing and talk by sending messages. Each isolate type is a pair of functions, each message is a number with a tag, and each isolate has eight numbered slots for its state. It needs no capability.

```tide fragment
import "std/tina";
```

The module works only in a native build. The interpreter implements none of its functions, so `tide run` stops at the first call with `No interpreter implementation for extern`.

The language has an `isolate` declaration that gives the same model with named fields, typed messages and compiler checks, and it also runs under `tide run`. [Isolates](/docs/tour/isolates) teaches it, and it is the form to use first. This module is the layer beneath: plain functions and `i64` values, with nothing checked by the compiler.

## Constants

What an init function or a handler returns.

| Name | Type | Value | Meaning |
| --- | --- | --- | --- |
| `TINA_WAIT` | `i32` | `0` | Keep the isolate and wait for its next message |
| `TINA_DONE` | `i32` | `1` | The isolate has finished. It is removed and its slot is free again |
| `TINA_CRASH` | `i32` | `2` | The isolate has failed. It is removed and the runtime logs a fault |

Any other value is taken as `TINA_WAIT`.

## How it fits together

**An isolate type is two functions.**

```tide fragment
fn my_init(arg: i64): i32 { ... }
fn my_handler(sender: i64, tag: i32, payload: i64, me: i64): i32 { ... }
```

- The init function runs once when an isolate of the type starts. `arg` is the number given to `tina_spawn`, or `0` for an isolate started at boot.
- The handler runs once for each message and each timer. `sender` is the handle of the isolate that sent the message, `tag` and `payload` are what it sent, and `me` is this isolate's own handle.

Both return `TINA_WAIT`, `TINA_DONE` or `TINA_CRASH`.

**The order of calls in `main`.**

1. `tina_register` for every type, giving each a type id. Use the ids `0`, `1`, `2` and so on without gaps.
2. `tina_boot_child` for each type that should have an isolate running from the start.
3. `tina_start`. It runs the isolates and does not return while the program is working.

Everything after that happens inside init functions and handlers: `tina_spawn` starts more isolates, `tina_send` sends messages, `tina_timer_ms` asks for a message later, and `tina_exit` ends the program.

**Handles.** An isolate is named by an `i64` handle. `tina_spawn` returns one, a handler receives its sender's, and `tina_self` gives an isolate its own. `0` is never a valid handle. A handle to an isolate that has finished goes stale: sending to it fails and does no harm.

**Messages.** A message is a tag (`i32`) and a payload (`i64`), copied into the receiver's mailbox. The tag says what kind of message it is, and the program chooses the numbers. There is no way to send a string, a struct or a slice. A handler runs to its end before the same isolate handles the next message, so an isolate's state needs no locks. A message sent from a handler is delivered after that handler returns.

**State.** An isolate keeps its state in eight `i64` slots, numbered `0` to `7`, read and written with `tina_state_get` and `tina_state_set`. They start at `0`. The slots belong to the isolate whose init function or handler is running. Local variables of a handler do not last from one message to the next, and a program has no global variables, so the slots are the only memory an isolate has. A handle fits in a slot.

**Memory.** Nothing is allocated per message. Strings a handler builds, for printing say, are released when it returns.

**Shards.** A shard is one thread running its own set of isolates. Each shard starts its own copy of every boot child, with its own state.

**Limits.** 16 types, with ids `0` to `15`. 16 boot children. 8 shards. A mailbox holds 64 messages. Each type has as many live isolates per shard as its `max_slots`.

**Ending.** `tina_start` does not return when the last isolate finishes. The program ends when an isolate calls `tina_exit`, or when the process is stopped from outside. There is nothing to close.

**What the runtime prints.** At start-up Tina prints several lines about its memory, some to standard output and some to standard error. The program's own output follows them.

## Functions

### Setting up

`tina_register(type_id: i32, max_slots: i32, init_fn: fn(i64): i32, handler_fn: fn(i64, i32, i64, i64): i32): void`

Declares an isolate type. `type_id` is the number later given to `tina_boot_child` and `tina_spawn`. `max_slots` is how many isolates of this type can be alive at once on a shard. Zero or less means 16. `init_fn` and `handler_fn` are named functions or lambdas with the signatures above.

Call it before `tina_start`. A `type_id` outside `0` to `15` is ignored, and nothing reports it. Registering an id again replaces the earlier registration.

`tina_boot_child(type_id: i32): void`

Asks for one isolate of the type to be started on every shard when the runtime starts. Its init function is called with `0`. Call it before `tina_start`. A program needs at least one boot child, or nothing will ever run. The seventeenth and later calls are ignored.

`tina_start(shard_count: i32): void`

Starts the runtime with `shard_count` threads and runs it. Zero or less means 1, and more than 8 means 8. The call does not return while the runtime is up. It returns only after the process has been asked to stop with a signal and the runtime has shut down. Code after it is not the place for the program's results: finish from inside an isolate with `tina_exit`.

### Inside an isolate

Call these from an init function or a handler.

`tina_self(): i64`

The handle of the isolate that is running. In a handler it is the same value as the fourth parameter.

`tina_spawn(type_id: i32, arg: i64): i64`

Starts a new isolate of a registered type and returns its handle. The new isolate's init function runs with `arg` before `tina_spawn` returns. It returns `0` when the isolate could not be started: the type is not registered, or all of its slots are in use. Test for `0`.

An isolate that ends is not started again.

`tina_send(target: i64, tag: i32, payload: i64): i32`

Puts a message in the mailbox of `target`. It returns `0` when the message was queued and `-1` when it was not: the handle is stale or was never valid, or the mailbox is full. The receiver's handler is later called with this isolate's handle as `sender`.

A result of `0` means queued, not handled. Keep tags small and positive.

`tina_timer_ms(delay_ms: i32, tag: i32): void`

Asks for the running isolate's handler to be called once, about `delay_ms` milliseconds from now, with the given `tag`, a payload of `0` and a sender of `0`. The timer works in steps of one millisecond and can fire slightly early. For a repeating timer, ask again from the handler.

Timer tags and message tags are the same numbers to the handler. Give timers tags that no message uses.

`tina_exit(code: i32): void`

Ends the whole process at once with exit status `code`. Other isolates are not given a chance to finish.

### State

`tina_state_get(slot: i32): i64`

The value in one of the running isolate's eight slots. It returns `0` for a slot that was never set, for a `slot` outside `0` to `7`, and when called outside an isolate.

`tina_state_set(slot: i32, val: i64): void`

Stores `val` in a slot of the running isolate. A `slot` outside `0` to `7` is ignored, and so is a call outside an isolate.

### Clock

`tina_now_ns(): i64`

The current wall-clock time in nanoseconds since 1 January 1970 UTC. Subtract two readings to time a stretch of work. It may be called anywhere.

## Examples

Two isolates passing a number back and forth. The pinger is the boot child. It spawns the ponger, keeps its handle in slot 0, and stops the program after ten rounds.

```tide check
import "std/tina";

const PINGER: i32 = 0;
const PONGER: i32 = 1;

const TAG_PING: i32 = 1;
const TAG_PONG: i32 = 2;

fn ponger_init(arg: i64): i32 {
    return TINA_WAIT;
}

fn ponger_handler(sender: i64, tag: i32, payload: i64, me: i64): i32 {
    if tag == TAG_PING {
        tina_send(sender, TAG_PONG, payload + (1 as i64));
    }
    return TINA_WAIT;
}

fn pinger_init(arg: i64): i32 {
    let ponger = tina_spawn(PONGER, 0 as i64);
    if ponger == (0 as i64) {
        println("could not start the ponger");
        return TINA_CRASH;
    }
    tina_state_set(0, ponger);
    tina_send(ponger, TAG_PING, 0 as i64);
    return TINA_WAIT;
}

fn pinger_handler(sender: i64, tag: i32, payload: i64, me: i64): i32 {
    if tag == TAG_PONG {
        if payload >= (10 as i64) {
            println("finished after", payload, "rounds");
            tina_exit(0);
            return TINA_DONE;
        }
        tina_send(tina_state_get(0), TAG_PING, payload);
    }
    return TINA_WAIT;
}

fn main(): void {
    tina_register(PINGER, 1, pinger_init, pinger_handler);
    tina_register(PONGER, 1, ponger_init, ponger_handler);
    tina_boot_child(PINGER);
    tina_start(1);
}
```

After the runtime's start-up lines, a native build prints:

```
finished after 10 rounds
```

A repeating timer. The handler counts ticks in slot 0 and asks for the next one each time.

```tide check
import "std/tina";

const TICKER: i32 = 0;
const TAG_TICK: i32 = 100;

fn ticker_init(arg: i64): i32 {
    tina_state_set(1, tina_now_ns());
    tina_timer_ms(50, TAG_TICK);
    return TINA_WAIT;
}

fn ticker_handler(sender: i64, tag: i32, payload: i64, me: i64): i32 {
    if tag != TAG_TICK {
        return TINA_WAIT;
    }
    let ticks = tina_state_get(0) + (1 as i64);
    tina_state_set(0, ticks);
    println("tick", ticks);

    if ticks == (3 as i64) {
        let elapsed_ms = (tina_now_ns() - tina_state_get(1)) / (1000000 as i64);
        println("about 150 ms passed:", elapsed_ms >= (140 as i64) && elapsed_ms < (400 as i64));
        tina_exit(0);
        return TINA_DONE;
    }
    tina_timer_ms(50, TAG_TICK);
    return TINA_WAIT;
}

fn main(): void {
    tina_register(TICKER, 1, ticker_init, ticker_handler);
    tina_boot_child(TICKER);
    tina_start(1);
}
```

After the runtime's start-up lines, a native build prints:

```
tick 1
tick 2
tick 3
about 150 ms passed: true
```

A parent that spawns workers with an argument each, gives each one job, and adds up the answers. A worker returns `TINA_DONE` after its job, which frees its slot.

```tide check
import "std/tina";

const PARENT: i32 = 0;
const WORKER: i32 = 1;

const TAG_JOB: i32 = 1;
const TAG_ANSWER: i32 = 2;

const WORKERS: i64 = 4;

// Slot 0 of a worker: the factor it multiplies by.
fn worker_init(factor: i64): i32 {
    tina_state_set(0, factor);
    return TINA_WAIT;
}

fn worker_handler(sender: i64, tag: i32, payload: i64, me: i64): i32 {
    if tag == TAG_JOB {
        tina_send(sender, TAG_ANSWER, payload * tina_state_get(0));
        return TINA_DONE;
    }
    return TINA_WAIT;
}

// Slots of the parent: 0 is the running sum, 1 is the answers still awaited.
fn parent_init(arg: i64): i32 {
    for i in 1..=4 {
        let worker = tina_spawn(WORKER, i as i64);
        if worker == (0 as i64) {
            println("no slot for worker", i);
            return TINA_CRASH;
        }
        tina_send(worker, TAG_JOB, 10 as i64);
    }
    tina_state_set(1, WORKERS);
    return TINA_WAIT;
}

fn parent_handler(sender: i64, tag: i32, payload: i64, me: i64): i32 {
    if tag == TAG_ANSWER {
        tina_state_set(0, tina_state_get(0) + payload);
        tina_state_set(1, tina_state_get(1) - (1 as i64));

        // The worker has finished, so its handle is stale.
        if tina_state_get(1) == (0 as i64) {
            println("sum:", tina_state_get(0));
            println("send to a finished worker:", tina_send(sender, TAG_JOB, 1 as i64));
            tina_exit(0);
        }
    }
    return TINA_WAIT;
}

fn main(): void {
    tina_register(PARENT, 1, parent_init, parent_handler);
    tina_register(WORKER, 4, worker_init, worker_handler);
    tina_boot_child(PARENT);
    tina_start(1);
}
```

After the runtime's start-up lines, a native build prints:

```
sum: 100
send to a finished worker: -1
```
