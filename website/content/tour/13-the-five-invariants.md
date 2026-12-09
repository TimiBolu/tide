# The five invariants

Tide's compiler holds every program to five rules, named INV-1 to INV-5. Earlier chapters met each of them in passing. This chapter states each one in plain words, shows a program that breaks it and the same program put right, and says why the rule exists. It ends with what the compiler does not check.

## What an invariant is

An invariant is something that is true of every program the compiler accepts. The part of the compiler that checks them is called the verifier. It runs on every `tide check`, `tide run` and `tide build`, before anything is executed or built.

A program that breaks a rule is reported with the rule's code, the place, and the line.

```
error[INV-4]: Dangling arena reference: cannot assign 'i32[]' from depth 2 to 'keep' declared at depth 1
 --> keep.tide:6:9
  |
6 |         keep = xs;
  |         ^
```

The verifier does not stop at the first error. It reports at most one error for each statement of a function body and goes on to the next, so one run can list several.

Besides the five invariants there are three other codes. `PARSE` means the text is not shaped like Tide. `TYPE` means a value has the wrong type for its place. `SCOPE` means a name is unknown, or is declared twice.

| Code | The rule in one line |
| --- | --- |
| INV-1 | References and arena-backed values are not stored |
| INV-2 | A binding is immutable unless it is declared mutable |
| INV-3 | One writer at a time |
| INV-4 | No value outlives the memory it points into |
| INV-5 | Everything is initialized, every case is handled, every path returns |

## INV-1: references and arena-backed values are not stored

Some things in Tide point at memory that belongs to something else. A reference, `&x` or `&mut x`, points at a variable. A slice, a `List` and a `Map` point into an arena, a pool or an array.

INV-1 says where such things can be. They can be local variables and parameters. They cannot be put inside data, and they cannot be returned. A reference is narrower still: it exists only as an argument at a call and as the parameter that receives it.

### A slice cannot be a field

A struct holds only values. This one tries to hold a slice.

```tide reject INV-1
struct Report {
    title: string;
    scores: i32[];
}

fn main(): void {
    println("never runs");
}
```

The same refusal meets a `List` or a `Map` as a field, as a union payload, as an element of an array, as a constant, and as the return type of a function.

The corrected program keeps the struct to plain values. The scores stay in a local slice, and a function that needs both takes both.

```tide
struct Report {
    title: string;
    best: i32;
}

fn summarize(title: string, scores: i32[]): Report {
    var best = scores[0];
    for (let s of scores) {
        if s > best {
            best = s;
        }
    }
    return Report { title: title, best: best };
}

fn main(): void {
    arena scratch {
        var scores = alloc(scratch, i32, 3);
        scores[0] = 70;
        scores[1] = 95;
        scores[2] = 80;
        let r = summarize("spring", scores);
        println(r.title, r.best);
    }
}
```

```output
spring 95
```

When a struct must carry a sequence, a fixed array is a value and can be a field: `scores: [3]i32;`.

### A borrow exists only at a call

`&x` and `&mut x` are written as arguments. Anywhere else they are refused.

```tide reject INV-1
fn main(): void {
    var count = 1;
    let r = &mut count;
    println(count);
}
```

The corrected program passes the borrow straight to the function that uses it.

```tide
fn add(n: &mut i32, amount: i32): void {
    n += amount;
}

fn main(): void {
    var count = 1;
    add(&mut count, 4);
    println(count);
}
```

```output
5
```

### A reference parameter cannot be copied

Inside the function, the parameter that received a borrow cannot be copied into a variable, returned, or stored. This function tries to return it.

```tide reject INV-1
struct Counter {
    n: i32;
}

fn latest(c: &Counter): Counter {
    return c;
}

fn main(): void {
    println("never runs");
}
```

What a reference parameter can do is narrower: have a field read, be indexed, have `.len` read, be the subject of `match` or `for ... of`, be passed on to another reference parameter, and, when it is `&mut`, be assigned to. The corrected function reads the field it needs, and what it returns is a plain value.

```tide
struct Counter {
    n: i32;
}

fn bump(c: &mut Counter): void {
    c.n += 1;
}

fn reading(c: &Counter): i32 {
    return c.n;
}

fn main(): void {
    var c = Counter { n: 41 };
    bump(&mut c);
    println(reading(&c));
}
```

```output
42
```

One consequence surprises at first. A reference to a number cannot be used in arithmetic, because that would be using the reference as a value.

```tide reject INV-1
fn next(n: &i32): i32 {
    return n + 1;
}

fn main(): void {
    let x = 4;
    println(next(&x));
}
```

A number is cheap to copy. Pass it by value.

```tide
fn next(n: i32): i32 {
    return n + 1;
}

fn main(): void {
    let x = 4;
    println(next(x));
}
```

```output
5
```

### Why

If a reference could be put in a struct, the struct could be kept after the variable it points at is gone. Finding that out would mean tracking every struct through the whole program.

Since nothing can hold a reference, a borrow lasts exactly as long as the call it is passed to. When the call returns, the borrow is over, and that is known without looking any further. Every other invariant leans on this.

The rule also covers what one isolate sends to another: a message cannot be a reference, slice, list, map or arena. See [Isolates](/docs/tour/isolates).

## INV-2: a binding is immutable unless it is declared mutable

A name is either one that can be changed or one that cannot, and it says so where it is declared.

| Immutable | Mutable |
| --- | --- |
| `let` variables | `var` variables |
| constants | `&mut T` parameters |
| by-value parameters | the index variable of a range loop |
| `&T` parameters | |
| `match` bindings | |
| the variables of `for ... of` | |

### Assigning needs a mutable name

```tide reject INV-2
struct Counter {
    n: i32;
}

fn main(): void {
    let c = Counter { n: 0 };
    c.n = 5;
    println(c.n);
}
```

The compiler follows the target of an assignment back to its root variable. `c.n = 5` writes into `c`, and `c` is a `let`. The same holds for `a[i] = x` and for longer paths such as `a.b[i].c = x`.

The corrected program declares what it means.

```tide
struct Counter {
    n: i32;
}

fn main(): void {
    var c = Counter { n: 0 };
    c.n = 5;
    println(c.n);
}
```

```output
5
```

### A mutable borrow needs a mutable name

A function that takes `&mut` may write. So the variable lent to it must be one that can be written.

```tide reject INV-2
fn reset(n: &mut i32): void {
    n = 0;
}

fn main(): void {
    let total = 10;
    reset(&mut total);
    println(total);
}
```

A `&T` parameter is immutable too, so it cannot be passed on as `&mut`.

```tide reject INV-2
fn reset(n: &mut i32): void {
    n = 0;
}

fn peek_then_reset(n: &i32): void {
    reset(&mut n);
}

fn main(): void {
    println("never runs");
}
```

The corrected program makes the variable a `var` and asks for `&mut` all the way down.

```tide
fn reset(n: &mut i32): void {
    n = 0;
}

fn reset_twice(n: &mut i32): void {
    reset(&mut n);
    reset(&mut n);
}

fn main(): void {
    var total = 10;
    reset_twice(&mut total);
    println(total);
}
```

```output
0
```

### Growing and shrinking need a mutable name

`push`, `pop`, `clear`, `set` and `del` change a list or a map. They need a `var` or a `&mut` parameter. `.len` is never assigned.

```tide reject INV-2
fn main(): void {
    arena scratch {
        let xs = scratch.list(i32);
        xs.push(1);
        println(xs.len);
    }
}
```

### Immutable storage stays immutable

A slice is a second way to reach the same elements. If a `var` slice could view a `let` array, the array could be written through the slice.

```tide reject INV-2
fn main(): void {
    let fixed: [3]i32 = [1, 2, 3];
    var view = fixed[0..3];
    view[0] = 99;
    println(fixed);
}
```

A `let` view of the same array is accepted. It can only read.

```tide
fn main(): void {
    let fixed: [3]i32 = [1, 2, 3];
    let view = fixed[0..3];
    println(view[0], view.len);
}
```

```output
1 3
```

### Why

A reader of a function can tell from a declaration alone whether a value changes later. `let` is a promise that it does not, and the compiler keeps the promise through fields, indexes, borrows and views.

A function's signature makes the same promise to its callers. A parameter `xs: &List<i32>` or `p: Point` says the caller's value is the same after the call. Only `&mut` says it may differ.

## INV-3: one writer at a time

While something is able to write a variable, nothing else is able to read or write it. Any number of readers may share a variable as long as there is no writer.

Because of INV-1, the only place two borrows can meet is one call. So the rule is checked call by call.

### One call, one mutable borrow of a variable

```tide reject INV-3
struct Account {
    balance: i32;
}

fn transfer(from: &mut Account, to: &mut Account, amount: i32): void {
    from.balance -= amount;
    to.balance += amount;
}

fn main(): void {
    var a = Account { balance: 100 };
    transfer(&mut a, &mut a, 30);
    println(a.balance);
}
```

Inside `transfer`, `from` and `to` are meant to be two accounts. The call makes them one. The function would be writing through two names to the same place, and each write would change what the other name reads.

A `&mut` borrow beside a `&` borrow of the same variable is refused for the same reason. Borrows are counted by root variable: `&mut a`, `&mut a.balance` and `&mut a[i]` all borrow `a`.

The corrected program gives the function two different variables.

```tide
struct Account {
    balance: i32;
}

fn transfer(from: &mut Account, to: &mut Account, amount: i32): void {
    from.balance -= amount;
    to.balance += amount;
}

fn main(): void {
    var a = Account { balance: 100 };
    var b = Account { balance: 0 };
    transfer(&mut a, &mut b, 30);
    println(a.balance, b.balance);
}
```

```output
70 30
```

Many shared borrows of one variable are accepted.

```tide
struct Account {
    balance: i32;
}

fn richer(x: &Account, y: &Account): bool {
    return x.balance > y.balance;
}

fn main(): void {
    let a = Account { balance: 100 };
    println(richer(&a, &a));
}
```

```output
false
```

### A slice counts as a borrow of what it views

A slice, list or map passed by value still points at its variable's storage. So it counts as a shared borrow of that variable. A view of an array counts as a borrow of the array.

```tide reject INV-3
fn copy_into(dst: &mut i32[], src: i32[]): void {
    for i in 0..src.len {
        dst[i] = src[i];
    }
}

fn main(): void {
    var a: [4]i32 = [1, 2, 3, 4];
    var front = a[0..2];
    copy_into(&mut front, a[2..4]);
    println(a);
}
```

`front` views `a`, and `a[2..4]` views `a`. The two ranges do not overlap, and the compiler refuses the call all the same. It tracks which variable is borrowed and does not compare ranges.

The corrected program reads from a separate array.

```tide
fn copy_into(dst: &mut i32[], src: i32[]): void {
    for i in 0..src.len {
        dst[i] = src[i];
    }
}

fn main(): void {
    var a: [4]i32 = [1, 2, 3, 4];
    let back: [2]i32 = [a[2], a[3]];
    var front = a[0..2];
    copy_into(&mut front, back[0..2]);
    println(a);
}
```

```output
[3, 4, 3, 4]
```

### An arena is passed once per call

An arena or pool passed as `&mut Arena` is a mutable borrow of it.

```tide reject INV-3
fn merge(left: &mut Arena, right: &mut Arena): void {
    println("never runs");
}

fn main(): void {
    arena scratch {
        merge(&mut scratch, &mut scratch);
    }
}
```

### Across threads

The same rule guards code that runs at the same time. In a `parallel` block, a variable borrowed with `&mut` by one task cannot be named in the arguments of another task at all. In the body of a `parallel for`, a variable from outside the loop cannot be changed, except the one element that belongs to the current pass. [Parallel](/docs/tour/parallel) shows both, and [Isolates](/docs/tour/isolates) shows the other way Tide keeps threads apart, by sharing nothing.

### Why

When two names can write the same memory, a function cannot be understood by reading it. A write through one name silently changes what the other reads. A list that is pushed to through one name may move its storage while the other name still points at the old place.

On two threads the same thing is a data race, and the result depends on timing. With one writer at a time, neither can happen, and no lock is needed to prevent it.

## INV-4: no value outlives the memory it points into

A slice, a list and a map point into an arena, a pool or an array. That memory ends at a known place: the end of its block. INV-4 says nothing that points into it is still usable after that place.

### Depth

The compiler gives every scope a depth. Parameters are at depth 0. The body of a function is at depth 1. Each block inside it, whether `if`, a loop, a `match` arm, `arena`, `pool` or `defer`, is one deeper. An arena has the depth of its own block.

Every slice, list and map carries the depth of the memory it points into. A value from `alloc`, `.list` or `.map` has the depth of its arena. A view has the depth of what it views. A copy keeps the depth of its source.

The rule is then one comparison: a value cannot be assigned to a variable declared at a shallower depth than the value's memory.

### A slice kept past its arena

```tide reject INV-4
fn main(): void {
    var store: [3]i32 = [0, 0, 0];
    var keep = store[0..3];
    arena scratch {
        var squares = alloc(scratch, i32, 3);
        for i in 0..3 {
            squares[i] = i * i;
        }
        keep = squares;
    }
    println(keep);
}
```

`keep` is declared at depth 1. `squares` points into `scratch`, at depth 2. After the block, `keep` would point at memory that has been released.

The corrected program copies the elements, which are plain numbers, into memory that lives long enough.

```tide
fn main(): void {
    var store: [3]i32 = [0, 0, 0];
    var keep = store[0..3];
    arena scratch {
        var squares = alloc(scratch, i32, 3);
        for i in 0..3 {
            squares[i] = i * i;
        }
        for i in 0..3 {
            keep[i] = squares[i];
        }
    }
    println(keep);
}
```

```output
[0, 1, 4]
```

The rule is the same for a view of an array declared in an inner block, and for a list or a map.

### A function cannot repoint its caller's slice

A slice, list or map parameter is at depth 0, and an `&mut Arena` parameter counts as depth 1. So a function can change the elements a `&mut` slice points at and can grow a list through `&mut`, and it cannot make the caller's variable point at other storage.

```tide reject INV-4
fn replace(xs: &mut i32[], space: &mut Arena): void {
    xs = alloc(space, i32, 8);
}

fn main(): void {
    println("never runs");
}
```

The function does not know how long the caller's variable lives compared with the arena. The corrected program lets the caller, who knows both, do the allocating.

```tide
fn fill(xs: &mut i32[], value: i32): void {
    for i in 0..xs.len {
        xs[i] = value;
    }
}

fn main(): void {
    arena scratch {
        var xs = alloc(scratch, i32, 4);
        fill(&mut xs, 7);
        println(xs);
    }
}
```

```output
[7, 7, 7, 7]
```

### A list does not move under its readers

When a list grows, its elements may move to a new place. Three refusals keep anything from pointing at the old one. All were met in [Lists and maps](/docs/tour/lists-and-maps).

A list or map cannot change size inside a `for ... of` loop that walks it.

```tide reject INV-4
fn main(): void {
    arena scratch {
        var xs = scratch.list(i32);
        xs.push(1);
        xs.push(2);
        for (let x of xs) {
            if x == 1 {
                xs.push(3);
            }
        }
        println(xs);
    }
}
```

The corrected program walks first and changes afterward.

```tide
fn main(): void {
    arena scratch {
        var xs = scratch.list(i32);
        xs.push(1);
        xs.push(2);
        var ones = 0;
        for (let x of xs) {
            if x == 1 {
                ones += 1;
            }
        }
        for i in 0..ones {
            xs.push(3);
        }
        println(xs);
    }
}
```

```output
[1, 2, 3]
```

A view of a list cannot be stored in a variable.

```tide reject INV-4
fn main(): void {
    arena scratch {
        var xs = scratch.list(i32);
        xs.push(1);
        let firsts = xs[0..1];
        xs.push(2);
        println(firsts);
    }
}
```

A list or map cannot be copied into a second variable.

```tide reject INV-4
fn main(): void {
    arena scratch {
        var xs = scratch.list(i32);
        var same = xs;
        same.push(1);
        println(xs.len);
    }
}
```

### Why

Reading memory after it is released is the classic fault of languages without a garbage collector. The memory may have been handed to something else, and the program then reads or overwrites data that has nothing to do with it. Such faults are hard to find because the program often appears to work.

Tide's memory is released only at the end of a block, and INV-1 leaves only local variables to check. So the compiler can prove, by comparing depths, that the fault cannot happen, and the running program pays nothing for it.

A `string` is outside this invariant. Its bytes are never in an arena, as [Memory and arenas](/docs/tour/arenas) explained.

## INV-5: initialized, exhaustive, and returning

INV-5 gathers the rules that keep a program from reaching a state nobody wrote: a variable with no value, a case with no arm, a function that falls off its end.

### Every variable has a value

A `let` or a `var` is always written with `=` and a value. There is no declared-but-empty variable. This one is caught by the parser, so its code is `PARSE`.

```tide reject PARSE
fn main(): void {
    var total: i32;
    total = 5;
    println(total);
}
```

A struct literal gives every field a value. A field the literal leaves out takes its default, or the zero of its type. When a field has neither, the literal is refused. Here `shape` is a union with no variant named `None`, so it has no zero.

```tide reject INV-5
union Shape {
    Circle: f64;
    Square: f64;
}

struct Tile {
    id: i32;
    shape: Shape;
}

fn main(): void {
    let t = Tile { id: 1 };
    println(t.id);
}
```

The corrected program says what the shape is. `id` could still be left out, because a number has a zero.

```tide
union Shape {
    Circle: f64;
    Square: f64;
}

struct Tile {
    id: i32;
    shape: Shape;
}

fn main(): void {
    let t = Tile { shape: Shape.Square(2.0) };
    println(t.id);
    match t.shape {
        case Circle(r) { println("circle", r); }
        case Square(side) { println("square", side); }
    }
}
```

```output
0
square 2
```

### Every case has an arm

A `match` on an enum or a union covers every variant, or has a `default` arm.

```tide reject INV-5
enum Light { Red, Amber, Green }

fn action(light: Light): string {
    match light {
        case Red { return "stop"; }
        case Green { return "go"; }
    }
}

fn main(): void {
    println(action(Light.Amber));
}
```

A guarded arm does not count, because its guard may be false. A match on a number or a string needs `default`, since no list of literals covers them all.

```tide
enum Light { Red, Amber, Green }

fn action(light: Light): string {
    match light {
        case Red { return "stop"; }
        case Amber { return "slow"; }
        case Green { return "go"; }
    }
}

fn main(): void {
    println(action(Light.Amber));
}
```

```output
slow
```

The gain comes later. When a variant is added to `Light`, every `match` that has no arm for it stops compiling, and the compiler lists each place that needs a decision.

### Every path returns

A function that returns a value returns one on every path.

```tide reject INV-5
fn sign(n: i32): i32 {
    if n > 0 {
        return 1;
    }
    if n < 0 {
        return -1;
    }
}

fn main(): void {
    println(sign(0));
}
```

The compiler counts a path as returning when it ends in `return`, in an `if` and `else` that both return, in a `match` whose arms all return, or in an `arena` or `pool` block whose body returns. A loop never counts, even one that always returns when run.

```tide
fn sign(n: i32): i32 {
    if n > 0 {
        return 1;
    }
    if n < 0 {
        return -1;
    }
    return 0;
}

fn main(): void {
    println(sign(0), sign(-8), sign(3));
}
```

```output
0 -1 1
```

### Control flow stays where it makes sense

`break` and `continue` appear only inside a loop.

```tide reject INV-5
fn main(): void {
    println("before");
    break;
}
```

`return`, `break` and `continue` do not appear inside `defer`, and `?` appears only in a function whose return type can carry the failure. [Option and Result](/docs/tour/option-and-result) showed both.

INV-5 also covers naming and shape: two declarations in one scope cannot share a name, a struct cannot contain itself by value, and files cannot import each other in a circle.

### Why

Each of these is a way for a program to mean something its author did not write. A variable without a value holds whatever was in memory. A missing arm means a case is silently skipped. A function that falls off its end returns something nobody chose. The compiler asks for the decision to be written down.

## What the compiler does not check

The invariants are exact about what they cover. Some things are left to the running program, and some are not checked at all.

- **Indexes and bounds.** An index or a slice bound out of range is found when the program runs. The program stops at that point. It does not read or write outside the sequence.
- **Arena size.** The size of an `arena` is not compared with what is allocated from it. See [Memory and arenas](/docs/tour/arenas) for what happens when it is too small.
- **Overlap of ranges.** INV-3 tracks variables, not ranges. Two views of one array that do not overlap are still treated as the same variable, so some safe programs are refused.
- **Strings.** A `string` has no depth and is outside INV-4. The runtime manages string memory.
- **Unused and unreachable code.** There is no check for a variable that is never read or a statement that can never run.
- **Generic code that is never used.** A generic function is checked once for each set of types it is used with. One that is never called is not checked. See [Generics](/docs/tour/generics).

## Known gaps

The specification lists places where the current compiler does not behave as its own rules say. They are defects, not rules, and they are stated here so that no reader is surprised by one. Several concern features that later chapters teach.

In the parser:

- `name<A, B>(...)` is read as a generic call when every name between the angle brackets looks like a type. A comparison chain `a < LIMIT > (c)`, where `LIMIT` is a constant imported from another file, is read as a generic call too.

In generics:

- Trait bounds on the parameters of a generic type alias are read and then ignored. Bounds on functions, structs and unions are checked.
- An `impl Trait for Type` is compared with the trait as written. A method that names a parameter type through a type alias, where the trait names the underlying type, is reported as a mismatch.

In modules:

- Inside a module imported with `as alias`, a named function passed as a value is not found. Calling it directly works.
- `@embed` is not resolved inside a `match` guard or an isolate handler.
- A `task` call through a module alias works in a program built from files, and not in source handed straight to the compiler's API.

In the interpreter, which is what `tide run` uses:

- It holds numbers as 64-bit floating point, so an integer above 2^53 is rounded. A native build is exact.
- Of the functions in `std/io` it implements the string helpers only.
- `json_try_parse` returns `Ok` with a default where a field has the wrong JSON type. A native build returns `Err`.
- `a ?? b` evaluates `b` only when it is needed. A native build always evaluates it. The two differ only when `b` has a side effect.

In the native build:

- A JSON `null` for an `Option` field decodes to `Some` of the zero value, not `None`.
- A `?` or a match expression inside a larger expression is evaluated before the rest of it. In `g() + f()?`, the call to `f` runs first.

A native build passes through the Odin compiler, which checks types a second time. Odin knows nothing of the five invariants. They are Tide's own.

## What to remember

- INV-1: a reference exists only at a call. A slice, list or map lives in a local variable or a parameter, never in a struct, never returned.
- INV-2: `let`, by-value parameters, `&T` parameters and loop and match bindings cannot be changed. `var` and `&mut T` can.
- INV-3: in one call, a variable borrowed with `&mut` is borrowed by nothing else. The same holds across parallel tasks.
- INV-4: a slice, list or map cannot be assigned to a variable that outlives the arena, pool or array it points into. A list is not resized while it is walked, viewed or copied.
- INV-5: every variable and field has a value, every `match` covers every case, every non-`void` function returns on every path.
- Indexes, slice bounds and arena sizes are matters for the running program, not the compiler.
- An error names its code. Read the code first, then the line.
