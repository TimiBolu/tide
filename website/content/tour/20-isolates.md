# Isolates

An isolate is a piece of state that only its own code can touch. Other code talks to it by sending it messages. This chapter builds one up a step at a time: the declaration, its state, its handlers, spawning, sending, replying, timers, and what the compiler refuses to let cross from one isolate to another.

## Why isolates

A program that does several things at once has to decide who may change what. Two threads that write one variable give a result that depends on timing.

Tide's answer is to share nothing. Each isolate owns its fields. No other isolate can read or write them. The only way in is a message, and a message is a copy.

The runtime runs one handler of an isolate at a time. So the code inside an isolate reads like ordinary code, with no locks.

## The smallest isolate

An isolate is declared at the top level with `isolate` and a name. This one has a single member, `init`.

```tide check
isolate Greeter {
    init() {
        println("hello from an isolate");
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Greeter);
}
```

```
hello from an isolate
```

Read it one piece at a time.

- `isolate Greeter { ... }` declares an isolate type named `Greeter`.
- `init()` is a handler. It runs once, when an isolate of this type starts.
- `run_isolates(1, Greeter)` starts the isolate runtime with one `Greeter` in it. The `1` is the number of threads. The isolate that `run_isolates` starts is the root isolate.
- `stop_isolates()` stops the runtime and ends the program.

`run_isolates` does not return while the runtime is running. A program with isolates does its work inside them, and `main` only starts the first one.

## State

An isolate has fields. They are written like the fields of a [struct](/docs/tour/structs): a name, a colon, a type, a semicolon.

Inside a handler, `self` is the isolate. `self.count` reads a field and `self.count = 5` writes it. Every field starts at zero.

```tide check
isolate Counter {
    count: i32;
    armed: bool;

    init() {
        println("count starts at", self.count);
        println("armed starts as", self.armed);
        self.count = 5;
        self.armed = true;
        println("count is now", self.count);
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Counter);
}
```

```
count starts at 0
armed starts as false
count is now 5
```

`self` is mutable in every handler. There is no `var` to write and no `&mut` to ask for. The fields belong to this isolate and to nothing else.

## Spawning a second isolate

`spawn(Name)` starts another isolate of the type `Name`. Its `init` runs at once, before `spawn` returns.

```tide check
isolate Helper {
    init() {
        println("helper started");
    }
}

isolate Main {
    init() {
        println("main started");
        spawn(Helper);
        println("main goes on");
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
main started
helper started
main goes on
```

The name `Main` has no special meaning. The root isolate is whichever type is given to `run_isolates`.

## Handles

`spawn` returns a handle. A handle is the address of one running isolate. Its type is `Handle<Name>`, where `Name` is the isolate type.

A handle is a plain value. It can be held in a `let`, kept in a field, and passed to a function.

```tide check
isolate Helper {
    init() {
        println("helper started");
    }
}

isolate Main {
    init() {
        let first: Handle<Helper> = spawn(Helper);
        let second = spawn(Helper);
        println("two helpers are running");
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
helper started
helper started
two helpers are running
```

Each `spawn` makes a new isolate with its own fields. `first` and `second` are two different isolates of one type.

## Receiving a message

An isolate receives messages in its `on` handler. The handler names one parameter and gives its type. That type is the isolate's message type.

`send(target, message)` puts a message in the mailbox of the isolate that `target` names.

```tide check
isolate Printer {
    on (n: i32) {
        println("printer got", n);
        if n == 3 {
            stop_isolates();
        }
    }
}

isolate Main {
    init() {
        let p = spawn(Printer);
        send(p, 1);
        send(p, 2);
        send(p, 3);
        println("main has sent three messages");
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
main has sent three messages
printer got 1
printer got 2
printer got 3
```

Two things show in the output.

`send` does not wait. It puts the message in a mailbox and returns. `Main` prints its line before `Printer` has handled anything.

The messages arrive in the order they were sent. The `on` handler runs once for each, from start to finish, before the next one begins.

## State between messages

The fields of an isolate last as long as the isolate does. A handler can leave something in a field for the next message to find.

```tide check
isolate Adder {
    total: i32;
    seen: i32;

    on (n: i32) {
        self.total += n;
        self.seen += 1;
        println("after", self.seen, "messages the total is", self.total);
        if self.seen == 3 {
            stop_isolates();
        }
    }
}

isolate Main {
    init() {
        let adder = spawn(Adder);
        send(adder, 10);
        send(adder, 20);
        send(adder, 12);
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
after 1 messages the total is 10
after 2 messages the total is 30
after 3 messages the total is 42
```

A local variable of a handler is gone when the handler returns. A field is not.

## More than one kind of message

An isolate has one `on` handler and so one message type. To accept several kinds of message, make the message type a [union](/docs/tour/enums-and-unions) and `match` on it.

```tide check
union Command {
    Add: i32;
    Report;
    Quit;
}

isolate Account {
    balance: i32;

    on (cmd: Command) {
        match cmd {
            case Add(n) {
                self.balance += n;
            }
            case Report {
                println("balance is", self.balance);
            }
            case Quit {
                stop_isolates();
            }
        }
    }
}

isolate Main {
    init() {
        let account = spawn(Account);
        send(account, Command.Add(50));
        send(account, Command.Add(25));
        send(account, Command.Report);
        send(account, Command.Quit);
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
balance is 75
```

The `match` must cover every variant, as it must anywhere else. Add a variant to `Command` and the compiler points at every handler that does not yet deal with it.

Write the union's name in front of the variant: `Command.Add(50)`. The short form `Add(50)` belongs to functions that return a union, and a handler returns nothing.

## A message is a copy

`send` copies the message into the receiver's mailbox. The sender keeps its own value. Changing it afterwards changes nothing that was sent.

```tide check
struct Step {
    dx: i32;
    dy: i32;
}

union Order {
    Move: Step;
    Report;
    Quit;
}

isolate Walker {
    x: i32;
    y: i32;

    on (order: Order) {
        match order {
            case Move(s) {
                self.x += s.dx;
                self.y += s.dy;
            }
            case Report {
                println("walker is at ${self.x},${self.y}");
            }
            case Quit {
                stop_isolates();
            }
        }
    }
}

isolate Main {
    init() {
        let walker = spawn(Walker);
        var step = Step { dx: 1, dy: 2 };
        send(walker, Order.Move(step));
        step.dx = 100;
        send(walker, Order.Move(step));
        send(walker, Order.Report);
        send(walker, Order.Quit);
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
walker is at 101,4
```

The first message carried `dx: 1`. Setting `step.dx = 100` after the first `send` did not reach back into the mailbox. The walker moved by 1 and then by 100.

## Replying

Inside `on`, the name `sender` is defined. It is an `i64` that identifies the isolate that sent the message being handled. `send` accepts it as a target.

```tide check
isolate Squarer {
    on (n: i32) {
        send(sender, n * n);
    }
}

isolate Main {
    answers: i32;

    init() {
        let squarer = spawn(Squarer);
        send(squarer, 3);
        send(squarer, 4);
    }

    on (result: i32) {
        println("main got", result);
        self.answers += 1;
        if self.answers == 2 {
            stop_isolates();
        }
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
main got 9
main got 16
```

`Squarer` does not know who will ask. It answers whoever did. `Main` has an `on` handler of its own, and the replies arrive there.

`sender` exists only in `on`. It is not defined in `init` or `on_timer`.

## Keeping a handle

A handle can be an isolate's field. The isolate can then send to the same partner from any handler.

```tide check
union Ball {
    Ping: i32;
    Pong: i32;
}

isolate Wall {
    on (ball: Ball) {
        match ball {
            case Ping(n) {
                println("wall returns", n);
                send(sender, Ball.Pong(n));
            }
            case Pong(_) {}
        }
    }
}

isolate Player {
    wall: Handle<Wall>;

    init() {
        self.wall = spawn(Wall);
        send(self.wall, Ball.Ping(1));
    }

    on (ball: Ball) {
        match ball {
            case Pong(n) {
                println("player gets", n);
                if n == 3 {
                    stop_isolates();
                } else {
                    send(self.wall, Ball.Ping(n + 1));
                }
            }
            case Ping(_) {}
        }
    }
}

fn main(): void {
    run_isolates(1, Player);
}
```

```
wall returns 1
player gets 1
wall returns 2
player gets 2
wall returns 3
player gets 3
```

`Player` spawns the wall in `init` and stores the handle in `self.wall`. Each `Pong` it receives leads to the next `Ping`.

## Two kinds of target

`send` takes two kinds of target, and the compiler checks them differently.

| Target | What the compiler checks |
| --- | --- |
| `Handle<Iso>` | The message has the message type of `Iso`, and `Iso` has an `on` handler |
| `i64`, such as `sender` | The message has the message type of at least one isolate in the program |

A handle carries the isolate's type, so the check is exact. An `i64` could name any isolate, so the check is loose. At run time the receiver drops a message that is smaller than its own message type and reads any other as its message type.

Prefer a `Handle<Iso>` where you have one. Use `sender` to reply.

## An isolate's own address

`self_handle()` returns the address of the isolate that is running, as an `i64`. An isolate can send to itself with it, or put it in a message so that a third isolate knows where to answer.

```tide check
isolate Countdown {
    on (n: i32) {
        println(n);
        if n == 0 {
            stop_isolates();
        } else {
            send(self_handle(), n - 1);
        }
    }

    init() {
        send(self_handle(), 3);
    }
}

fn main(): void {
    run_isolates(1, Countdown);
}
```

```
3
2
1
0
```

A message to oneself goes to the back of the mailbox like any other. The handler returns first, and the message is handled on a later turn.

## Handles inside messages

A handle is a value type, so it can be a field of a struct that is sent. This is how one isolate introduces two others.

```tide check
struct Intro {
    printer: Handle<Printer>;
    count: i32;
}

isolate Printer {
    on (n: i32) {
        println("printer got", n);
        if n == 0 {
            stop_isolates();
        }
    }
}

isolate Counter {
    on (intro: Intro) {
        var n = intro.count;
        while n >= 0 {
            send(intro.printer, n);
            n -= 1;
        }
    }
}

isolate Main {
    init() {
        let printer = spawn(Printer);
        let counter = spawn(Counter);
        send(counter, Intro { printer: printer, count: 2 });
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
printer got 2
printer got 1
printer got 0
```

`Counter` never spawned the printer. It learned the printer's handle from the `Intro` message and sent to it. A handle is a number underneath, so it crosses safely.

## Timers

`after(delay_ms, tag)` asks the runtime to call this isolate's `on_timer` handler after `delay_ms` milliseconds. `tag` is an `i32` of your choosing. It is handed to `on_timer` so that the handler can tell one timer from another.

```tide check
isolate Ticker {
    ticks: i32;

    init() {
        after(10, 1);
    }

    on_timer (tag: i32) {
        self.ticks += 1;
        println("tick", self.ticks, "with tag", tag);
        if self.ticks == 3 {
            stop_isolates();
        } else {
            after(10, tag + 1);
        }
    }
}

fn main(): void {
    run_isolates(1, Ticker);
}
```

```
tick 1 with tag 1
tick 2 with tag 2
tick 3 with tag 3
```

A timer fires once. To tick again, the handler sets another.

A timer always comes back to the isolate that set it. There is no way to set a timer on another isolate. Send it a message and let it set its own.

The type of the `on_timer` parameter may be left out: `on_timer (tag) { ... }`. If it is written it must be `i32`.

Under `tide run` the interpreter does not wait. It keeps a clock of its own and moves it forward to the next timer when no message is waiting. A native program waits for real time to pass.

## Calling functions from a handler

A handler is ordinary code. It can call functions, use `match`, loop, and build strings. A field of `self` can be lent to a function with `&mut`, as a field of any variable can.

```tide check
struct Stats {
    count: i32;
    sum: i32;
    largest: i32;
}

fn record(stats: &mut Stats, n: i32): void {
    stats.count += 1;
    stats.sum += n;
    if n > stats.largest {
        stats.largest = n;
    }
}

isolate Collector {
    stats: Stats;

    on (n: i32) {
        if n < 0 {
            let s = self.stats;
            println("${s.count} values, sum ${s.sum}, largest ${s.largest}");
            stop_isolates();
        } else {
            record(&mut self.stats, n);
        }
    }
}

isolate Main {
    init() {
        let c = spawn(Collector);
        send(c, 4);
        send(c, 9);
        send(c, 2);
        send(c, -1);
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
3 values, sum 15, largest 9
```

The logic lives in `record`, a plain function that knows nothing of isolates. It can be [tested](/docs/tour/testing) on its own.

## The three handlers

An isolate has fields and up to three handlers. Each handler may appear at most once. All are optional.

| Member | Runs | Names it can use |
| --- | --- | --- |
| `init() { }` | Once, when the isolate is spawned | `self` |
| `on (msg: T) { }` | Once for each message | `self`, `msg`, `sender` |
| `on_timer (tag: i32) { }` | Once for each timer that fires | `self`, `tag` |

The handlers of one isolate never run at the same time. One finishes before the next starts.

## The six functions

| Function | Meaning |
| --- | --- |
| `run_isolates(shards, Root)` | Start the runtime on `shards` threads with one `Root` isolate. Does not return until the runtime stops |
| `spawn(Iso)` | Start an isolate of type `Iso`. Returns `Handle<Iso>` |
| `send(target, msg)` | Queue `msg` for `target`. Returns an `i32`: `0` on success, `-1` on failure |
| `self_handle()` | The address of the running isolate, as an `i64` |
| `after(delay_ms, tag)` | Deliver `tag` to this isolate's `on_timer` after `delay_ms` milliseconds |
| `stop_isolates()` | Stop the runtime and end the program |

These six are built in. A program cannot declare a function with one of their names.

## The result of `send`

`send` returns `0` when the message was queued and `-1` when it was not. A message to an address that names no isolate is one way to fail.

```tide check
isolate Main {
    init() {
        let nobody: i64 = 12345;
        let lost = send(nobody, 1);
        println("to nobody:", lost);

        let kept = send(self_handle(), 2);
        println("to myself:", kept);
    }

    on (n: i32) {
        println("received", n);
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

```
to nobody: -1
to myself: 0
received 2
```

Most code ignores the result, as the earlier examples do. Check it where a lost message would matter.

## Lifetime

The runtime starts when `main` calls `run_isolates`. An isolate lives from its `spawn` until the runtime stops. There is no call that ends a single isolate.

`stop_isolates()` ends the whole program. A native program leaves at that call and runs nothing after it, in the handler or in `main`. So follow two habits.

- Make `stop_isolates()` the last statement of its block. A native build refuses a statement written after it in the same block.
- Write nothing after `run_isolates(...)` in `main`.

A native program whose isolates never call `stop_isolates` keeps running and waiting for messages. That is what a server wants. A program that should finish must say when.

## Shards and limits

The first argument of `run_isolates` is the number of shards. A shard is a thread that runs isolates. With one shard every handler in the program runs in turn on one thread, and the order of the output is fixed. With more shards, isolates on different shards run at the same moment, and lines they print can interleave differently from run to run.

The runtime has fixed sizes.

| Limit | Value |
| --- | --- |
| Shards | At most 8 |
| Instances of one isolate type | 64 |
| Messages waiting in one mailbox | 64 |

Under `tide run` the interpreter runs every handler on one thread whatever the shard count, one message at a time in the order sent.

A native program prints two lines of its own when the isolate runtime starts, one beginning `[WARN]` and one beginning `[SYSTEM]`, and a memory map on the error stream. They come from the runtime, not from the program.

## What may cross

A message leaves one isolate and arrives in another. It must still mean something when it gets there. So a message, and a field of an isolate, may hold only values that carry no pointer.

| May be a message or a field | May not |
| --- | --- |
| Integers, floats, `bool` | `string`, `Json` |
| Enums | Slices `T[]` |
| `Handle<Iso>` and `i64` addresses | `List<T>`, `Map<K, V>` |
| Fixed arrays of the above | `Arena` |
| Structs and unions made only of the above | References `&T`, `&mut T` |

A slice, a list and a map point into an [arena](/docs/tour/arenas) or a [pool](/docs/tour/pools) that belongs to one function on one thread. A reference lasts only for the call it is passed to. None of them can outlive a trip through a mailbox.

A string is refused for a reason of its own. A handler builds its strings in scratch memory that the runtime takes back when the handler returns. A string kept in a field would not last to the next message. A string in a mailbox would point at memory its sender has already given up.

A handler can still build and print strings while it runs, as `println("walker is at ${self.x},${self.y}")` did above. The rule is about what is kept and what is sent.

To send a word, send what it stands for: an enum variant, a number, or a fixed array of bytes such as `[16]u8`.

## When the compiler says no

A message type that is a string is refused with `INV-1`.

```tide reject INV-1
isolate Logger {
    on (line: string) {
        println(line);
    }
}

fn main(): void {
    run_isolates(1, Logger);
}
```

The same holds when the string is inside a struct.

```tide reject INV-1
struct Entry {
    level: i32;
    text: string;
}

isolate Logger {
    on (entry: Entry) {
        println(entry.level);
    }
}

fn main(): void {
    run_isolates(1, Logger);
}
```

A field that is a string is refused too.

```tide reject INV-1
isolate Session {
    user: string;

    init() {
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Session);
}
```

A field cannot be a list, for the same reason a struct field cannot.

```tide reject INV-1
isolate Queue {
    items: List<i32>;

    init() {
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Queue);
}
```

A slice as the message type is refused by the parser, so the code is `PARSE`.

```tide reject PARSE
isolate Summer {
    on (values: i32[]) {
        println(values.len);
    }
}

fn main(): void {
    run_isolates(1, Summer);
}
```

A reference cannot be sent. A borrow is allowed only as an argument to a function that takes a reference, and `send` takes a value.

```tide reject INV-1
isolate Echo {
    on (n: i32) {
        let copy = n;
        send(sender, &copy);
    }
}

fn main(): void {
    run_isolates(1, Echo);
}
```

A message sent to a handle must have that isolate's message type. This is a `TYPE` error.

```tide reject TYPE
isolate Printer {
    on (n: i32) {
        println(n);
    }
}

isolate Main {
    init() {
        let p = spawn(Printer);
        send(p, true);
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

An isolate with no `on` handler cannot be sent to.

```tide reject TYPE
isolate Silent {
    init() {
        println("started");
    }
}

isolate Main {
    init() {
        let s = spawn(Silent);
        send(s, 1);
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

A message sent to an `i64` must be the message type of some isolate. No isolate here takes an `f64`.

```tide reject TYPE
isolate Echo {
    on (n: i32) {
        send(sender, 1.5);
    }
}

fn main(): void {
    run_isolates(1, Echo);
}
```

An isolate has one `on` handler. A second is a `PARSE` error. Use a union as the message type.

```tide reject PARSE
isolate Two {
    on (n: i32) {
        println(n);
    }

    on (flag: bool) {
        println(flag);
    }
}

fn main(): void {
    run_isolates(1, Two);
}
```

`sender` is defined only inside `on`. In `init` it is an unknown name, and the code is `SCOPE`.

```tide reject SCOPE
isolate Main {
    init() {
        println(sender);
        stop_isolates();
    }
}

fn main(): void {
    run_isolates(1, Main);
}
```

## What to remember

- An isolate owns its fields. Nothing outside it can read or write them.
- `init()` runs once. `on (msg: T)` runs for each message. `on_timer (tag: i32)` runs for each timer.
- `self` is the isolate, and it is mutable in every handler.
- `run_isolates(shards, Root)` starts the runtime. `spawn(Iso)` starts another isolate and returns a `Handle<Iso>`.
- `send(target, msg)` copies `msg` into a mailbox and returns at once. Messages arrive in the order sent.
- An isolate has one message type. Use a union for several kinds of message.
- `sender` is who sent the message being handled. `self_handle()` is the isolate's own address.
- `after(ms, tag)` sets a timer on the isolate that calls it.
- `stop_isolates()` ends the program. Make it the last statement of its block.
- Messages and fields hold numbers, booleans, enums, handles, and structs, unions and arrays of those. No strings, slices, lists, maps or references.
- One shard gives a fixed order. More shards run isolates at the same time.
