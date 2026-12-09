# A complete program

This chapter builds one program from nothing: a small key-value store that takes commands as lines of text. Each step is a whole program that runs. The last section is the finished program, with its tests.

## What it will do

The store holds numbers under names. It understands five commands.

| Line | Meaning |
| --- | --- |
| `set apples 5` | Store 5 under `apples` |
| `add apples 3` | Add 3 to what `apples` holds, starting from 0 |
| `get apples` | Print what `apples` holds |
| `del apples` | Remove `apples` |
| `count` | Print how many names are stored |

A line it does not understand gets an error message, and the program carries on.

The work divides into four parts, and the steps follow them.

1. Say what a command is.
2. Turn a line of text into a command, or into an error.
3. Carry a command out against the store.
4. Run a list of lines and report.

Nothing here is new. Every piece comes from an earlier chapter, and each step names the chapter.

## Step 1: a command is a value

Start with the data. A command is one of five things, and some of them carry something. That is a [union](/docs/tour/enums-and-unions).

`set` and `add` carry a name and a number, so they share a [struct](/docs/tour/structs), `Pair`. `get` and `del` carry a name. `count` carries nothing.

`describe` turns a command into a sentence with a `match` expression. It is there so that the program can show what it understood.

```tide
struct Pair {
    key: string;
    amount: i64;
}

union Command {
    Set: Pair;
    Add: Pair;
    Get: string;
    Del: string;
    Count;
}

fn describe(cmd: Command): string {
    return match cmd {
        case Set(p) => "set ${p.key} to ${p.amount}",
        case Add(p) => "add ${p.amount} to ${p.key}",
        case Get(key) => "look up ${key}",
        case Del(key) => "delete ${key}",
        case Count => "count the keys"
    };
}

fn main(): void {
    let first = Command.Set(Pair { key: "apples", amount: 5 });
    let second = Command.Get("apples");
    let third = Command.Count;
    println(describe(first));
    println(describe(second));
    println(describe(third));
}
```

```output
set apples to 5
look up apples
count the keys
```

The `match` has one arm for each variant and no `default`. If a sixth command is added to the union later, this function stops compiling until it has a sixth arm. The compiler keeps the list of places to change.

## Step 2: taking a line apart

A line is a verb and then its arguments, separated by spaces. Two small functions do all the splitting the program needs. `first_word` returns the text up to the first space. `after_first_word` returns the rest.

Both use the [string](/docs/tour/strings) methods `trim`, `index_of` and `slice`.

```tide
fn first_word(line: string): string {
    let text = line.trim();
    let space = text.index_of(" ");
    if space < 0 {
        return text;
    }
    return text.slice(0, space);
}

fn after_first_word(line: string): string {
    let text = line.trim();
    let space = text.index_of(" ");
    if space < 0 {
        return "";
    }
    return text.slice(space + 1, text.len).trim();
}

fn main(): void {
    let line = "  set apples 5 ";
    println("[${first_word(line)}]");
    println("[${after_first_word(line)}]");

    let rest = after_first_word(line);
    println("[${first_word(rest)}]");
    println("[${after_first_word(rest)}]");

    println("[${first_word("count")}]");
    println("[${after_first_word("count")}]");
}
```

```output
[set]
[apples 5]
[apples]
[5]
[count]
[]
```

The square brackets in the output show where each result starts and ends. The spaces around the line are gone, and so are the spaces between the words.

Applying the pair twice walks along the line: the first word of the rest is the second word. A line with one word has an empty rest.

## Step 3: reading a number

The amount in `set apples 5` arrives as the text `"5"`. It must become an `i64`, and text that is not a number must be refused with a reason.

A function that can fail returns a [`Result`](/docs/tour/option-and-result). `parse_int` returns `Result<i64, string>`: the number, or a message.

```tide
import "std/result";

fn parse_int(text: string): Result<i64, string> {
    if text.len == 0 {
        return Err("expected a number");
    }
    var start = 0;
    var sign: i64 = 1;
    if text[0] == '-' {
        sign = -1;
        start = 1;
    }
    if start == text.len {
        return Err("'${text}' is not a number");
    }
    var value: i64 = 0;
    for i in start..text.len {
        let c = text[i];
        if c < '0' || c > '9' {
            return Err("'${text}' is not a number");
        }
        value = value * 10 + ((c - '0') as i64);
    }
    return Ok(sign * value);
}

fn try_it(text: string): void {
    match parse_int(text) {
        case Ok(n) { println("'${text}' is ${n}"); }
        case Err(why) { println("refused: ${why}"); }
    }
}

fn main(): void {
    try_it("42");
    try_it("-7");
    try_it("4x");
    try_it("-");
    try_it("");
    println(parse_int("100") ?? 0);
    println(parse_int("lots") ?? 0);
}
```

```output
'42' is 42
'-7' is -7
refused: '4x' is not a number
refused: '-' is not a number
refused: expected a number
100
0
```

Read `parse_int` from the top.

- Empty text is refused at once.
- A leading `-` sets the sign and moves the start past it. A `-` with nothing after it is refused.
- The loop takes one byte at a time. A byte outside `'0'` to `'9'` is refused. Otherwise `c - '0'` is the digit's value, a `u8`, and `as i64` widens it.
- `return Ok(...)` and `return Err(...)` need no union name in front, because the function returns a `Result`.

`try_it` reads the result with `match`. The last two lines of `main` use `??` to take the number or fall back to `0`.

## Step 4: from a line to a command

Now the pieces meet. `parse` takes a line and returns `Result<Command, string>`.

It gets help from two functions. `parse_pair` reads a name and a number. `parse_key` reads one name and refuses anything more. Both can fail, so both return a `Result`.

The `?` operator does the plumbing. `parse_int(...)?` yields the number when there is one. When there is not, it returns the `Err` from the enclosing function at once. An error found three calls down comes out of `parse` without any code to carry it.

```tide
import "std/result";

struct Pair {
    key: string;
    amount: i64;
}

union Command {
    Set: Pair;
    Add: Pair;
    Get: string;
    Del: string;
    Count;
}

fn describe(cmd: Command): string {
    return match cmd {
        case Set(p) => "set ${p.key} to ${p.amount}",
        case Add(p) => "add ${p.amount} to ${p.key}",
        case Get(key) => "look up ${key}",
        case Del(key) => "delete ${key}",
        case Count => "count the keys"
    };
}

fn first_word(line: string): string {
    let text = line.trim();
    let space = text.index_of(" ");
    if space < 0 {
        return text;
    }
    return text.slice(0, space);
}

fn after_first_word(line: string): string {
    let text = line.trim();
    let space = text.index_of(" ");
    if space < 0 {
        return "";
    }
    return text.slice(space + 1, text.len).trim();
}

fn parse_int(text: string): Result<i64, string> {
    if text.len == 0 {
        return Err("expected a number");
    }
    var start = 0;
    var sign: i64 = 1;
    if text[0] == '-' {
        sign = -1;
        start = 1;
    }
    if start == text.len {
        return Err("'${text}' is not a number");
    }
    var value: i64 = 0;
    for i in start..text.len {
        let c = text[i];
        if c < '0' || c > '9' {
            return Err("'${text}' is not a number");
        }
        value = value * 10 + ((c - '0') as i64);
    }
    return Ok(sign * value);
}

fn parse_pair(args: string): Result<Pair, string> {
    let key = first_word(args);
    if key.len == 0 {
        return Err("expected a key");
    }
    let amount = parse_int(after_first_word(args))?;
    return Ok(Pair { key, amount });
}

fn parse_key(args: string): Result<string, string> {
    if args.len == 0 {
        return Err("expected a key");
    }
    if args.contains(" ") {
        return Err("expected one key, got '${args}'");
    }
    return Ok(args);
}

fn parse(line: string): Result<Command, string> {
    let verb = first_word(line).lower();
    let args = after_first_word(line);
    match verb {
        case "set" { return Ok(Command.Set(parse_pair(args)?)); }
        case "add" { return Ok(Command.Add(parse_pair(args)?)); }
        case "get" { return Ok(Command.Get(parse_key(args)?)); }
        case "del" { return Ok(Command.Del(parse_key(args)?)); }
        case "count" { return Ok(Command.Count); }
        case "" { return Err("empty line"); }
        default { return Err("unknown command '${verb}'"); }
    }
}

fn main(): void {
    let lines: [6]string = [
        "set apples 5",
        "GET apples",
        "count",
        "set apples",
        "get apples pears",
        "fly away",
    ];
    for (let line of lines) {
        match parse(line) {
            case Ok(cmd) { println("${line} -> ${describe(cmd)}"); }
            case Err(why) { println("${line} -> error: ${why}"); }
        }
    }
}
```

```output
set apples 5 -> set apples to 5
GET apples -> look up apples
count -> count the keys
set apples -> error: expected a number
get apples pears -> error: expected one key, got 'apples pears'
fly away -> error: unknown command 'fly'
```

`parse` matches on the verb, a string. A match on a string cannot list every possible value, so it must have a `default`, and that arm is the "unknown command" error.

`.lower()` on the verb makes `GET` mean `get`. The key keeps its case.

Look at the fourth line of output. `set apples` has no amount. `parse_pair` asked `parse_int` to read an empty string, `parse_int` returned `Err("expected a number")`, and two `?` operators handed it up to `main`.

`Pair { key, amount }` is the short form of `Pair { key: key, amount: amount }`.

## Step 5: the store

The store is a [`Map<string, i64>`](/docs/tour/lists-and-maps). A map needs memory that can grow and shrink, so it lives in a [pool](/docs/tour/pools).

`apply` carries out one command. It takes the map by `&mut`, since it changes it, and returns a `Reply`: another union, one variant for each kind of answer. `reply_text` turns a reply into text.

This step leaves the parser out and builds the commands by hand. `apply` does not care where a command came from.

```tide
struct Pair {
    key: string;
    amount: i64;
}

union Command {
    Set: Pair;
    Add: Pair;
    Get: string;
    Del: string;
    Count;
}

union Reply {
    Value: i64;
    Missing: string;
    Removed: string;
    Size: i32;
    Done;
}

fn reply_text(reply: Reply): string {
    return match reply {
        case Value(n) => "${n}",
        case Missing(key) => "no key '${key}'",
        case Removed(key) => "removed ${key}",
        case Size(n) => "${n} keys",
        case Done => "ok"
    };
}

fn apply(store: &mut Map<string, i64>, cmd: Command): Reply {
    match cmd {
        case Set(p) {
            store.set(p.key, p.amount);
            return Reply.Done;
        }
        case Add(p) {
            let total = store.get(p.key, 0) + p.amount;
            store.set(p.key, total);
            return Reply.Value(total);
        }
        case Get(key) {
            if !store.has(key) {
                return Reply.Missing(key);
            }
            return Reply.Value(store.get(key, 0));
        }
        case Del(key) {
            if !store.has(key) {
                return Reply.Missing(key);
            }
            store.del(key);
            return Reply.Removed(key);
        }
        case Count {
            return Reply.Size(store.len);
        }
    }
}

fn main(): void {
    pool mem {
        var store = mem.map(string, i64);
        println(reply_text(apply(&mut store, Command.Set(Pair { key: "apples", amount: 5 }))));
        println(reply_text(apply(&mut store, Command.Add(Pair { key: "apples", amount: 3 }))));
        println(reply_text(apply(&mut store, Command.Add(Pair { key: "pears", amount: 2 }))));
        println(reply_text(apply(&mut store, Command.Get("plums"))));
        println(reply_text(apply(&mut store, Command.Count)));
        println(reply_text(apply(&mut store, Command.Del("pears"))));
        println(reply_text(apply(&mut store, Command.Count)));
    }
}
```

```output
ok
8
2
no key 'plums'
2 keys
removed pears
1 keys
```

`apply` is a `match` statement in which every arm returns, so the function returns on every path and needs no `return` at the end.

`store.get(key, 0)` returns the value or the fallback `0`. That makes `add` work on a name that is not there yet: `pears` started from nothing and became 2. For `get`, a missing name must be told apart from a stored zero, so that arm asks `store.has(key)` first.

Keeping the answer as a `Reply` value, and not printing inside `apply`, is what will let a test call `apply` and look at the map afterwards.

## Step 6: something to report

At the end the program reports how many commands ran and what the store holds. Two different types need a one-line summary: the counters and an entry. A [trait](/docs/tour/traits) says what they have in common, and a [generic](/docs/tour/generics) function prints anything that has it.

```tide
struct Pair {
    key: string;
    amount: i64;
}

struct Stats {
    ran: i32;
    failed: i32;
}

trait Summary {
    fn summary(&self): string;
}

impl Summary for Pair {
    fn summary(&self): string {
        return "${self.key} = ${self.amount}";
    }
}

impl Summary for Stats {
    fn summary(&self): string {
        return "${self.ran} ran, ${self.failed} failed";
    }
}

fn report<T: Summary>(label: string, item: &T): void {
    println("${label}: ${item.summary()}");
}

fn main(): void {
    let stats = Stats { ran: 8, failed: 2 };
    let entry = Pair { key: "apples", amount: 8 };
    report<Stats>("commands", &stats);
    report<Pair>("kept", &entry);
}
```

```output
commands: 8 ran, 2 failed
kept: apples = 8
```

`report` is written once. `report<Stats>` and `report<Pair>` are two concrete copies of it, made by the compiler. Nothing is looked up while the program runs.

## The whole program

Here is the finished program. It adds three things to the steps above.

- `run_line` handles one line from start to finish: print it, parse it, apply it, print the reply, count it.
- A [list](/docs/tour/lists-and-maps), `history`, keeps every command that ran.
- [Tests](/docs/tour/testing) at the end check the parts.

```tide
import "std/result";

// ---- commands and replies ----

struct Pair {
    key: string;
    amount: i64;
}

union Command {
    Set: Pair;
    Add: Pair;
    Get: string;
    Del: string;
    Count;
}

union Reply {
    Value: i64;
    Missing: string;
    Removed: string;
    Size: i32;
    Done;
}

fn reply_text(reply: Reply): string {
    return match reply {
        case Value(n) => "${n}",
        case Missing(key) => "no key '${key}'",
        case Removed(key) => "removed ${key}",
        case Size(n) => "${n} keys",
        case Done => "ok"
    };
}

fn describe(cmd: Command): string {
    return match cmd {
        case Set(p) => "set ${p.key} to ${p.amount}",
        case Add(p) => "add ${p.amount} to ${p.key}",
        case Get(key) => "look up ${key}",
        case Del(key) => "delete ${key}",
        case Count => "count the keys"
    };
}

// ---- parsing ----

fn first_word(line: string): string {
    let text = line.trim();
    let space = text.index_of(" ");
    if space < 0 {
        return text;
    }
    return text.slice(0, space);
}

fn after_first_word(line: string): string {
    let text = line.trim();
    let space = text.index_of(" ");
    if space < 0 {
        return "";
    }
    return text.slice(space + 1, text.len).trim();
}

fn parse_int(text: string): Result<i64, string> {
    if text.len == 0 {
        return Err("expected a number");
    }
    var start = 0;
    var sign: i64 = 1;
    if text[0] == '-' {
        sign = -1;
        start = 1;
    }
    if start == text.len {
        return Err("'${text}' is not a number");
    }
    var value: i64 = 0;
    for i in start..text.len {
        let c = text[i];
        if c < '0' || c > '9' {
            return Err("'${text}' is not a number");
        }
        value = value * 10 + ((c - '0') as i64);
    }
    return Ok(sign * value);
}

fn parse_pair(args: string): Result<Pair, string> {
    let key = first_word(args);
    if key.len == 0 {
        return Err("expected a key");
    }
    let amount = parse_int(after_first_word(args))?;
    return Ok(Pair { key, amount });
}

fn parse_key(args: string): Result<string, string> {
    if args.len == 0 {
        return Err("expected a key");
    }
    if args.contains(" ") {
        return Err("expected one key, got '${args}'");
    }
    return Ok(args);
}

fn parse(line: string): Result<Command, string> {
    let verb = first_word(line).lower();
    let args = after_first_word(line);
    match verb {
        case "set" { return Ok(Command.Set(parse_pair(args)?)); }
        case "add" { return Ok(Command.Add(parse_pair(args)?)); }
        case "get" { return Ok(Command.Get(parse_key(args)?)); }
        case "del" { return Ok(Command.Del(parse_key(args)?)); }
        case "count" { return Ok(Command.Count); }
        case "" { return Err("empty line"); }
        default { return Err("unknown command '${verb}'"); }
    }
}

// ---- the store ----

fn apply(store: &mut Map<string, i64>, cmd: Command): Reply {
    match cmd {
        case Set(p) {
            store.set(p.key, p.amount);
            return Reply.Done;
        }
        case Add(p) {
            let total = store.get(p.key, 0) + p.amount;
            store.set(p.key, total);
            return Reply.Value(total);
        }
        case Get(key) {
            if !store.has(key) {
                return Reply.Missing(key);
            }
            return Reply.Value(store.get(key, 0));
        }
        case Del(key) {
            if !store.has(key) {
                return Reply.Missing(key);
            }
            store.del(key);
            return Reply.Removed(key);
        }
        case Count {
            return Reply.Size(store.len);
        }
    }
}

// ---- reporting ----

struct Stats {
    ran: i32;
    failed: i32;
}

trait Summary {
    fn summary(&self): string;
}

impl Summary for Pair {
    fn summary(&self): string {
        return "${self.key} = ${self.amount}";
    }
}

impl Summary for Stats {
    fn summary(&self): string {
        return "${self.ran} ran, ${self.failed} failed";
    }
}

fn report<T: Summary>(label: string, item: &T): void {
    println("${label}: ${item.summary()}");
}

// ---- running ----

fn run_line(
    store: &mut Map<string, i64>,
    history: &mut List<Command>,
    stats: &mut Stats,
    line: string
): void {
    println("> ${line}");
    match parse(line) {
        case Ok(cmd) {
            let reply = apply(&mut store, cmd);
            println("  ${reply_text(reply)}");
            history.push(cmd);
            stats.ran += 1;
        }
        case Err(why) {
            println("  error: ${why}");
            stats.failed += 1;
        }
    }
}

fn main(): void {
    let script: [10]string = [
        "set apples 5",
        "add apples 3",
        "add pears 2",
        "get apples",
        "get plums",
        "count",
        "del pears",
        "count",
        "set apples many",
        "fly away",
    ];

    pool mem {
        var store = mem.map(string, i64);
        var history = mem.list(Command);
        var stats = Stats { ran: 0, failed: 0 };

        for (let line of script) {
            run_line(&mut store, &mut history, &mut stats, line);
        }

        println("");
        report<Stats>("commands", &stats);
        for (let key, amount of store) {
            let entry = Pair { key, amount };
            report<Pair>("kept", &entry);
        }

        println("");
        println("history:");
        for (let i, cmd of history) {
            println("  ${i + 1}. ${describe(cmd)}");
        }
    }
}

// ---- tests ----

test "parse_int reads digits and a sign" {
    assert((parse_int("42") ?? -1) == 42, "42");
    assert((parse_int("-7") ?? 0) == -7, "-7");
    assert((parse_int("4x") ?? -1) == -1, "4x is refused");
    assert((parse_int("") ?? -1) == -1, "empty is refused");
}

test "parse reads each command" {
    assert(describe(result_or(parse("set a 1"), Command.Count)) == "set a to 1", "set");
    assert(describe(result_or(parse("  GET  a "), Command.Count)) == "look up a", "get");
    assert(describe(result_or(parse("count"), Command.Get("x"))) == "count the keys", "count");
}

test "add counts up from nothing" {
    pool mem {
        var store = mem.map(string, i64);
        _ = apply(&mut store, Command.Add(Pair { key: "k", amount: 4 }));
        _ = apply(&mut store, Command.Add(Pair { key: "k", amount: 5 }));
        assert(store.get("k", 0) == 9, "4 + 5");
        assert(store.len == 1, "one key");
    }
}
```

```output
> set apples 5
  ok
> add apples 3
  8
> add pears 2
  2
> get apples
  8
> get plums
  no key 'plums'
> count
  2 keys
> del pears
  removed pears
> count
  1 keys
> set apples many
  error: 'many' is not a number
> fly away
  error: unknown command 'fly'

commands: 8 ran, 2 failed
kept: apples = 8

history:
  1. set apples to 5
  2. add 3 to apples
  3. add 2 to pears
  4. look up apples
  5. look up plums
  6. count the keys
  7. delete pears
  8. count the keys
```

## Reading `main`

The script is a fixed array of ten strings. Its type is written out, `[10]string`.

The `pool mem` block holds everything that grows: the map and the list. Both are released when the block ends. Nothing in the program frees anything by hand.

`run_line` takes three `&mut` parameters and `main` lends it three different variables. Inside, `apply(&mut store, cmd)` passes the map on. `store` is already a reference there, and it is lent again for the length of that one call.

A failed line does not stop the loop. `parse` returned an `Err`, `run_line` printed it and counted it, and the next line ran. The last two lines of the script show that.

After the loop, `for (let key, amount of store)` walks the map. One name is left, so there is one line. With more names, the order of the lines would not be fixed: a map has no order.

`for (let i, cmd of history)` walks the list with an index. The history has eight entries, not ten. Only commands that parsed were pushed.

## Running the tests

`tide run` and `tide build` ignore the `test` blocks. `tide test` runs them and ignores `main`. Given a file by name, it runs that file's tests whatever the file is called.

```sh
tide test kv.tide
```

```

kv.tide:
  ✓ parse_int reads digits and a sign [11.13ms]
  ✓ parse reads each command [1.60ms]
  ✓ add counts up from nothing [0.78ms]

3 pass, 0 fail (1 file) [79.68ms]
```

Each test goes after one part.

- The first calls `parse_int` alone. The parentheses matter: `??` binds more loosely than `==`.
- The second calls `parse` and checks the result through `describe`. `result_or`, from [`std/result`](/docs/std/result), takes the `Ok` value or a fallback. The fallback is chosen so that a failed parse cannot pass.
- The third builds a store in its own pool and calls `apply`. It never touches text.

The tests are possible because of how the program is cut. Parsing knows nothing of the store. The store knows nothing of text. Printing happens at the edge, in `run_line` and `main`.

## What to remember

- Start with the data. The `Command` union came first, and every function after it was a `match` on it or a way to build one.
- A function that can fail returns a `Result`, and `?` carries the failure upward.
- An exhaustive `match` turns "did I handle every case" into a compile error.
- Memory that grows lives in a `pool` or an `arena`, declared in `main` and lent downward with `&mut`.
- Keep printing at the edges. Functions that return values can be tested.
- A trait and a generic function give one piece of code to several types, at no cost when the program runs.
