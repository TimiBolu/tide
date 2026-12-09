# Memory and arenas

Every value in a running program is kept somewhere. This chapter says where: on the stack, in an arena, or in the program itself. It shows how an `arena` block gives memory whose size is known only when the program runs, when that memory is released, and how the compiler refuses a program that would use it afterward.

## Values live on the stack

A local variable lives in the frame of the function that declares it. So does a parameter. The frame is made when the function is called and is gone when it returns.

Numbers, booleans, structs, unions and fixed arrays are all values of this kind. Assigning one copies it. Passing one to a function copies it.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn moved(p: Point): Point {
    var q = p;
    q.x += 10;
    return q;
}

fn main(): void {
    let a = Point { x: 1, y: 2 };
    let b = moved(a);
    println(a.x, b.x);
}
```

```output
1 11
```

`a`, `p`, `q` and `b` are four separate points. Nothing is shared and nothing needs to be freed. When a function returns, its frame and everything in it are gone at once.

## What the stack cannot hold

The size of every stack value is fixed when the program is compiled. `[100]i32` is always one hundred numbers.

Many programs need a sequence whose length is decided while they run: as many items as a file has lines, as many as the user asks for. That memory has to come from somewhere else, and something has to decide when it is given back.

## No garbage collector

Some languages give the memory back with a garbage collector: a part of the running program that stops the work from time to time, finds the memory nothing points at, and frees it. The program pays for it with pauses and with extra memory, at moments it does not choose.

Other languages leave it to the programmer to free each piece by hand. Free a piece too early and the program reads memory that now belongs to something else. Forget to free it and the program grows without end.

Tide does neither. Memory of run-time size comes from a block with a name. All of it is released when the block ends, at a place that can be read in the source. The compiler checks that nothing which points into the block is still in use after it.

## An arena block

`arena name { ... }` opens an arena. Inside the block, `alloc(name, T, n)` gives a slice of `n` elements of type `T` from it. Every element starts at zero.

```tide
fn main(): void {
    arena scratch {
        var xs = alloc(scratch, i32, 4);
        println(xs);
        println(xs.len);
    }
}
```

```output
[0, 0, 0, 0]
4
```

`xs` has the type `i32[]`, the slice type from [Arrays and slices](/docs/tour/arrays-and-slices). There it was a view of an array. Here it is a view of memory in the arena. It is read, written, walked and sliced in the same way.

```tide
fn main(): void {
    arena scratch {
        var xs = alloc(scratch, i32, 4);
        for i in 0..xs.len {
            xs[i] = (i + 1) * 10;
        }
        println(xs);
        println(xs[1..3]);
    }
}
```

```output
[10, 20, 30, 40]
[20, 30]
```

## A length chosen at run time

The count given to `alloc` is any `i32` expression. This is what an array cannot do.

```tide
fn squares_up_to(n: i32): void {
    arena scratch {
        var xs = alloc(scratch, i32, n);
        for i in 0..n {
            xs[i] = i * i;
        }
        println(xs);
    }
}

fn main(): void {
    squares_up_to(3);
    squares_up_to(6);
}
```

```output
[0, 1, 4]
[0, 1, 4, 9, 16, 25]
```

## Two ways to write it

`scratch.alloc(T, n)` means the same as `alloc(scratch, T, n)`.

```tide
fn main(): void {
    arena scratch {
        var a = alloc(scratch, u8, 3);
        var b = scratch.alloc(u8, 3);
        a[0] = 1;
        b[0] = 2;
        println(a, b);
    }
}
```

```output
[1, 0, 0] [2, 0, 0]
```

## Any value type can be allocated

The element type is any value type: a number, a boolean, a struct, a fixed array.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    arena scratch {
        var points = alloc(scratch, Point, 3);
        points[1] = Point { x: 4, y: 5 };
        points[2].x = 9;
        for (let i, p of points) {
            println(i, p.x, p.y);
        }
    }
}
```

```output
0 0 0
1 4 5
2 9 0
```

## How an arena works

An arena is one buffer and a position in it. An allocation takes the next free bytes and moves the position forward. That is all an allocation costs.

Nothing is freed one piece at a time. Each allocation stays until the block ends.

```tide
fn main(): void {
    arena scratch {
        var a = alloc(scratch, i32, 2);
        var b = alloc(scratch, i32, 2);
        var c = alloc(scratch, i32, 2);
        a[0] = 1;
        b[0] = 2;
        c[0] = 3;
        println(a, b, c);
    }
}
```

```output
[1, 0] [2, 0] [3, 0]
```

The three slices sit one after another in the buffer. Each has its own elements.

## The end of the block

When the block ends, the whole arena is released in one step. Every slice allocated from it is gone with it.

The names declared in the block are out of scope after it, as with any block.

```tide
fn main(): void {
    var total = 0;
    arena scratch {
        var xs = alloc(scratch, i32, 5);
        for i in 0..xs.len {
            xs[i] = i + 1;
        }
        for (let x of xs) {
            total += x;
        }
    }
    println(total);
}
```

```output
15
```

`total` is an `i32`, a plain value on the stack. It is copied out of the arena's elements one at a time and outlives the block. This is the usual shape of arena code: allocate inside, compute, and carry out the answer as a value.

## The size of an arena

An arena has a fixed size in bytes. Written `arena name(bytes) { ... }`, it has that many. The size is an integer literal. Without one, the size is 65536 bytes.

```tide
fn main(): void {
    arena small(256) {
        var xs = alloc(small, i32, 16);
        println(xs.len);
    }
    arena large(1_000_000) {
        var bytes = alloc(large, u8, 900_000);
        println(bytes.len);
    }
}
```

```output
16
900000
```

The buffer is part of the stack frame of the function that contains the block. Opening an arena asks nothing of the operating system.

The compiler does not check the size against what is allocated. The two sides of Tide differ here, and the difference matters:

- `tide run` does not model the size. An allocation always succeeds.
- A program built with `tide build` has only the bytes it reserved. An `alloc` that does not fit gives a slice of length 0, and a list that does not fit stops growing.

Give an arena room for the most it will hold. When the most is not known, use a pool, which grows: see [Pools](/docs/tour/pools).

## Passing arena memory to a function

A slice from an arena is passed like any other slice. By value, the function can read the elements. As `&mut`, it can write them.

```tide
fn fill(xs: &mut i32[], start: i32): void {
    for i in 0..xs.len {
        xs[i] = start + i;
    }
}

fn sum(xs: i32[]): i32 {
    var total = 0;
    for (let x of xs) {
        total += x;
    }
    return total;
}

fn main(): void {
    arena scratch {
        var xs = alloc(scratch, i32, 4);
        fill(&mut xs, 10);
        println(xs);
        println(sum(xs));
        println(sum(xs[0..2]));
    }
}
```

```output
[10, 11, 12, 13]
46
21
```

The function does not know or care whether the slice views an array or an arena. The call ends before the block does, so the memory is there for as long as the function runs.

## Allocating in the caller's arena

A function can allocate in an arena that its caller opened. The parameter has the type `&mut Arena`, and the caller passes `&mut name`.

```tide
fn print_evens(space: &mut Arena, n: i32): void {
    var xs = alloc(space, i32, n);
    for i in 0..n {
        xs[i] = i * 2;
    }
    println(xs);
}

fn main(): void {
    arena scratch {
        print_evens(&mut scratch, 3);
        print_evens(&mut scratch, 5);
    }
}
```

```output
[0, 2, 4]
[0, 2, 4, 6, 8]
```

What the function allocates stays in the arena after the function returns, until the caller's block ends. `Arena` appears only in this form. It is not the type of a variable or of a by-value parameter.

## An arena inside a function

A function that needs working memory only while it runs opens its own arena. The memory is released before the function returns, and the caller sees a plain value.

```tide
fn count_multiples(of: i32, below: i32): i32 {
    arena work {
        var marks = alloc(work, bool, below);
        for (var i = 0; i < below; i += of) {
            marks[i] = true;
        }
        var count = 0;
        for (let m of marks) {
            if m {
                count += 1;
            }
        }
        return count;
    }
}

fn main(): void {
    println(count_multiples(3, 10));
    println(count_multiples(7, 50));
}
```

```output
4
8
```

A `return` inside the block leaves the function. The arena is released on the way out.

## An arena in a loop

An arena block in a loop body is opened and released on every pass. The memory used by the loop does not grow with the number of passes.

```tide
fn main(): void {
    for n in 1..4 {
        arena pass {
            var xs = alloc(pass, i32, n);
            for i in 0..n {
                xs[i] = n;
            }
            println(xs);
        }
    }
}
```

```output
[1]
[2, 2]
[3, 3, 3]
```

## Nested arenas

An arena block can stand inside another. The inner arena ends first. Code in the inner block can use both.

```tide
fn main(): void {
    arena outer {
        var results = alloc(outer, i32, 3);
        for i in 0..3 {
            arena inner {
                var work = alloc(inner, i32, 4);
                for k in 0..4 {
                    work[k] = (i + 1) * k;
                }
                results[i] = work[3];
            }
        }
        println(results);
    }
}
```

```output
[3, 6, 9]
```

`results[i] = work[3];` copies one `i32` from the inner arena into the outer one. A copy of a value is safe. What would not be safe is to keep the slice `work` itself after `inner` ends, and the compiler refuses that, as the last section shows.

Two arenas that are open at the same time have different names. A name can be used again once its block has ended.

```tide
fn main(): void {
    arena scratch {
        var a = alloc(scratch, i32, 1);
        println(a.len);
    }
    arena scratch {
        var b = alloc(scratch, i32, 2);
        println(b.len);
    }
}
```

```output
1
2
```

## Where strings live

A `string` is a pointer and a length, and the bytes are kept elsewhere. They are never kept in an `arena`.

A string literal is part of the program itself. It is there for the whole run and is never freed.

A string built while the program runs is kept in a region the runtime manages, called scratch. Interpolation, `+`, `upper`, `lower` and the functions of the standard library all build their strings there. The end of an `arena` block does not free them, so a string made inside an arena block can be kept after it.

```tide
fn main(): void {
    var label = "";
    arena work {
        var xs = alloc(work, i32, 3);
        label = "made ${xs.len} numbers";
    }
    println(label);
}
```

```output
made 3 numbers
```

The compiler would refuse `label` if it were a slice. A string is outside that rule.

An arena can hold a slice of strings. The slice, which is the row of pointers and lengths, is in the arena. The bytes of each string are not.

```tide
fn main(): void {
    arena work {
        var names = alloc(work, string, 2);
        names[0] = "Ada";
        names[1] = "Bob".upper();
        for (let name of names) {
            println(name);
        }
    }
}
```

```output
Ada
BOB
```

## Strings and loops

A loop that builds strings would fill scratch if nothing were released. So each `while`, `for` and `for ... of` loop marks scratch before it starts, and releases back to the mark at the end of every pass. Before it releases, it keeps the strings that are still reachable from the mutable variables declared outside the loop body.

```tide
fn main(): void {
    var longest = "";
    for i in 0..5 {
        let line = "line ${i} " + "of five";
        if line.len >= longest.len {
            longest = line;
        }
    }
    println(longest);
}
```

```output
line 4 of five
```

Each pass builds a new `line`. At the end of the pass the bytes of `line` are released, except when `longest` now refers to them. The loop uses memory in proportion to what it keeps, not to how many times it has run.

There is nothing to write to get this. A few facts are worth knowing:

- A loop that builds no strings is compiled as written, with no mark.
- `break` and `continue` leave through the release. `return` skips it, so a string being returned stays valid.
- A loop that writes strings into a list, a map or a slice declared outside it does not release. Its strings are held until an enclosing loop releases or the thread ends. The program is still correct.
- Recursion that builds strings without any loop releases nothing between the calls.

## When the compiler says no

A slice cannot be kept past its arena. Here `keep` is declared outside the block, and the assignment would leave it pointing at released memory.

```tide reject INV-4
fn main(): void {
    var store: [2]i32 = [1, 2];
    var keep = store[0..2];
    arena scratch {
        var xs = alloc(scratch, i32, 2);
        keep = xs;
    }
    println(keep);
}
```

The rule is INV-4: no value outlives the memory it points into. The fix is to copy the elements, not the slice: `keep[0] = xs[0];`.

The same holds between two arenas. The inner one ends first.

```tide reject INV-4
fn main(): void {
    arena outer {
        var keep = alloc(outer, i32, 2);
        arena inner {
            var xs = alloc(inner, i32, 2);
            keep = xs;
        }
        println(keep);
    }
}
```

The other direction is accepted. A slice of the outer arena can be held by a variable of the inner block, because the outer arena outlives it.

```tide
fn main(): void {
    arena outer {
        var long_lived = alloc(outer, i32, 2);
        long_lived[0] = 7;
        arena inner {
            var view = alloc(inner, i32, 2);
            view = long_lived;
            println(view);
        }
    }
}
```

```output
[7, 0]
```

A function cannot return a slice, so it cannot hand arena memory to a caller that way.

```tide reject INV-1
fn numbers(space: &mut Arena, n: i32): i32[] {
    return alloc(space, i32, n);
}

fn main(): void {
    println("never runs");
}
```

A function cannot make a caller's slice point at new memory. It can change the elements the slice already views.

```tide reject INV-4
fn regrow(xs: &mut i32[], space: &mut Arena): void {
    xs = alloc(space, i32, 8);
}

fn main(): void {
    println("never runs");
}
```

A name declared in the block does not exist after it.

```tide reject SCOPE
fn main(): void {
    arena scratch {
        var xs = alloc(scratch, i32, 2);
        xs[0] = 1;
    }
    println(xs);
}
```

Allocation needs an arena that is open at that place.

```tide reject SCOPE
fn main(): void {
    arena scratch {
        println("inside");
    }
    var xs = alloc(scratch, i32, 2);
    println(xs);
}
```

Two open arenas cannot share a name.

```tide reject SCOPE
fn main(): void {
    arena scratch {
        arena scratch {
            println("inside");
        }
    }
}
```

An arena is not a value. It cannot be put in a variable.

```tide reject INV-1
fn main(): void {
    arena scratch {
        var other: Arena = scratch;
    }
}
```

An arena parameter is always `&mut Arena`.

```tide reject INV-1
fn work(space: Arena): void {
    println("never runs");
}

fn main(): void {
    println("never runs");
}
```

One arena is passed at most once in a call.

```tide reject INV-3
fn join(a: &mut Arena, b: &mut Arena): void {
    println("never runs");
}

fn main(): void {
    arena scratch {
        join(&mut scratch, &mut scratch);
    }
}
```

## What to remember

- Locals, parameters, structs, unions and fixed arrays are values on the stack. They are copied when assigned or passed.
- There is no garbage collector and no manual free.
- `arena name { ... }` opens an arena. `arena name(bytes) { ... }` gives its size. The default is 65536 bytes.
- `alloc(name, T, n)` or `name.alloc(T, n)` gives a `T[]` of `n` zeroed elements. `n` can be computed at run time.
- Allocation moves a position forward. Nothing is freed until the block ends, and then everything is.
- The size of an arena is not checked by the compiler. Size it for the most it will hold.
- A function allocates in its caller's arena through a `&mut Arena` parameter.
- Carry results out of an arena as values, or write them into memory that lives longer.
- A slice cannot be assigned to a variable that outlives the arena it points into. The compiler reports INV-4.
- A string's bytes are never in an arena. A literal is static. A built string is in scratch, which loops release pass by pass.
