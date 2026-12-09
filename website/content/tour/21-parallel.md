# Parallel blocks

A `parallel` block runs several pieces of work at the same time on separate threads and waits for all of them. This chapter covers the two forms, `parallel { task ... }` and `parallel for`, what the work may read and write, and what the compiler refuses.

## Work that can be split

Some work divides into parts that do not depend on each other. Summing the left half of a list does not need the right half. Such parts can run at the same moment on different processor cores.

[Isolates](/docs/tour/isolates) share nothing and talk by messages. A `parallel` block is the other way to use more than one core. The parts share memory, and the compiler checks that no two of them write the same thing.

## One task

A `parallel` block holds one or more `task` lines. Each `task` is a call to a function.

```tide
fn store_square(n: i32, out: &mut i32): void {
    out = n * n;
}

fn main(): void {
    var result = 0;
    parallel {
        task store_square(12, &mut result);
    }
    println(result);
}
```

```output
144
```

The block ends when the task has returned. The line after the block sees what the task wrote.

A task hands its result back through a `&mut` parameter, as `store_square` does with `out`. Whatever the function returns is thrown away, so a task function is usually `void`.

## Two tasks

With more than one task the calls run at the same time. Each task gets a thread. The last task runs on the thread that entered the block.

```tide
fn store_square(n: i32, out: &mut i32): void {
    out = n * n;
}

fn main(): void {
    var a = 0;
    var b = 0;
    parallel {
        task store_square(3, &mut a);
        task store_square(4, &mut b);
    }
    println(a, b, a + b);
}
```

```output
9 16 25
```

The block waits for every task. When control reaches `println`, both `a` and `b` are set. There is nothing to join by hand and no task left running.

The two tasks write different variables. That is what makes the block legal, and it is what makes the output the same on every run.

## Sharing input

Tasks often read the same data. A shared borrow, `&`, lets any number of tasks read one variable.

```tide
struct Total {
    sum: i64;
}

fn sum_range(data: &i32[], lo: i32, hi: i32, out: &mut Total): void {
    var acc: i64 = 0;
    for i in lo..hi {
        acc += data[i] as i64;
    }
    out.sum = acc;
}

fn main(): void {
    arena buf {
        var data = alloc(buf, i32, 1000);
        for i in 0..1000 {
            data[i] = i + 1;
        }

        var left = Total { sum: 0 };
        var right = Total { sum: 0 };
        parallel {
            task sum_range(&data, 0, 500, &mut left);
            task sum_range(&data, 500, 1000, &mut right);
        }
        println(left.sum, right.sum, left.sum + right.sum);
    }
}
```

```output
125250 375250 500500
```

Both tasks borrow `data` with `&`. Neither can change it. Each writes its own `Total`. The slice is not copied: both threads read the same thousand numbers in the [arena](/docs/tour/arenas).

## The rule for tasks

The compiler compares the arguments of the tasks in one block. The rule is [INV-3](/docs/tour/the-five-invariants), one writer at a time, applied across tasks.

A variable borrowed with `&mut` in one task cannot be named in any other task of the block. Not as another `&mut`, not as `&`, and not as a plain value.

| First task | Second task | Allowed |
| --- | --- | --- |
| `&data` | `&data` | Yes. Two readers |
| `&mut left` | `&mut right` | Yes. Two writers of different variables |
| `&mut left` | `&mut left` | No. Two writers of one variable |
| `&mut left` | `&left` | No. A writer and a reader |
| `&mut left` | `left.sum` | No. A writer and a reader |

The check looks at the arguments and nothing else. That is enough, because a function can reach a caller's variable only through what it is passed.

## Three and more

A block takes any number of tasks. Each one gets a thread.

```tide
fn count_above(xs: &i32[], limit: i32, out: &mut i32): void {
    var n = 0;
    for (let x of xs) {
        if x > limit {
            n += 1;
        }
    }
    out = n;
}

fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 100);
        for i in 0..100 {
            xs[i] = i;
        }

        var above_10 = 0;
        var above_50 = 0;
        var above_90 = 0;
        parallel {
            task count_above(&xs, 10, &mut above_10);
            task count_above(&xs, 50, &mut above_50);
            task count_above(&xs, 90, &mut above_90);
        }
        println(above_10, above_50, above_90);
    }
}
```

```output
89 49 9
```

## What a task can be

A task is a direct call to a named function: the function's name, type arguments if it is [generic](/docs/tour/generics), and the arguments.

```tide
fn keep_larger<T>(a: T, b: T, a_is_larger: bool, out: &mut T): void {
    if a_is_larger {
        out = a;
    } else {
        out = b;
    }
}

fn main(): void {
    var n = 0;
    var x = 0.0;
    parallel {
        task keep_larger<i32>(3, 8, 3 > 8, &mut n);
        task keep_larger<f64>(2.5, 1.5, 2.5 > 1.5, &mut x);
    }
    println(n, x);
}
```

```output
8 2.5
```

A method call is not a task. Write a function that takes the value by reference and call the method inside it.

A block needs at least one task, and it holds only `task` lines. Other statements go before or after the block.

## `parallel for`

The second form runs the passes of a loop at the same time. Put `parallel` in front of a `for ... of` loop over a slice.

```tide
fn square(n: i32): i32 {
    return n * n;
}

fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 8);
        for i in 0..8 {
            xs[i] = i + 1;
        }

        parallel for (let i, x of xs) {
            xs[i] = square(x);
        }

        for (let x of xs) {
            print(x, "");
        }
        println("");
    }
}
```

```output
1 4 9 16 25 36 49 64 
```

`i` is the index and `x` is the element, as in an ordinary [`for ... of`](/docs/tour/arrays-and-slices). The loop is finished, with every pass run, before the next statement begins.

The runtime splits the indices into contiguous ranges and gives each range to a thread. It uses up to 16 threads. A slice of eight elements might be handled by eight threads or by fewer. The program cannot tell, and need not.

## Writing the element of this pass

In the body of a `parallel for`, a pass may write one outer thing: its own element. That is `seq[i]`, where `seq` is the slice the loop walks and `i` is the loop's own index variable.

Each pass has a different `i`, so no two passes write the same element.

A field of the element counts as the element.

```tide
struct Particle {
    position: f64;
    speed: f64;
}

fn main(): void {
    arena buf {
        var ps = alloc(buf, Particle, 4);
        for i in 0..4 {
            ps[i] = Particle { position: 0.0, speed: (i + 1) as f64 };
        }

        parallel for (let i, p of ps) {
            ps[i].position = p.position + p.speed * 0.5;
        }

        for (let p of ps) {
            println(p.position);
        }
    }
}
```

```output
0.5
1
1.5
2
```

`p` is a copy of the element, made when the pass starts. Read from `p`, write to `ps[i]`.

## Reading outer variables

The body can read any variable declared outside the loop. Each thread gets its own copy of the ones the body names.

```tide
fn main(): void {
    let scale = 10;
    let offset = 3;
    arena buf {
        var ys = alloc(buf, i32, 4);
        parallel for (let i, y of ys) {
            ys[i] = y + i * scale + offset;
        }
        println(ys[0], ys[1], ys[2], ys[3]);
    }
}
```

```output
3 13 23 33
```

A copied slice, list or map still points at the same storage as the original. The copy is of the handle, not of the elements. That is why the body may read such a collection and may not change it.

```tide
fn main(): void {
    pool mem {
        var weights = mem.map(i32, i32);
        weights.set(0, 5);
        weights.set(1, 7);

        var xs = alloc(mem, i32, 6);
        for i in 0..6 {
            xs[i] = i;
        }

        parallel for (let i, x of xs) {
            xs[i] = x * weights.get(x % 2, 1);
        }
        println(xs[0], xs[1], xs[2], xs[3], xs[4], xs[5]);
    }
}
```

```output
0 7 10 21 20 35
```

Every thread looks things up in the one `weights` map. None of them changes it.

## Locals inside the body

A variable declared inside the body belongs to one pass. It can be a `var` and can be changed freely. An ordinary loop inside the body can `break` and `continue`.

```tide
fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 5);
        for i in 0..5 {
            xs[i] = (i + 1) * 10;
        }

        parallel for (let i, x of xs) {
            var steps = 0;
            var left = x;
            while true {
                if left < 7 {
                    break;
                }
                left -= 7;
                steps += 1;
            }
            xs[i] = steps;
        }
        println(xs[0], xs[1], xs[2], xs[3], xs[4]);
    }
}
```

```output
1 2 4 5 7
```

`steps` and `left` are new in every pass. No other pass can see them.

## One name instead of two

The index may be left out. The body then has the element and no way to write it back, so this form suits passes that only call something.

```tide check
fn report(n: i32): void {
    println("checked", n);
}

fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        for i in 0..4 {
            xs[i] = i;
        }
        parallel for (let x of xs) {
            report(x);
        }
    }
}
```

The four lines come out in an order that can change from run to run, because four threads print at once. A native run might print `checked 2` first. Under `tide run` the interpreter runs the passes one after another, so the lines come in index order there.

## What the body may not do

The rules for the body of a `parallel for` are these.

| In the body | Allowed |
| --- | --- |
| Read an outer variable | Yes |
| Declare and change a local | Yes |
| Assign `seq[i]` or a field of it | Yes |
| Assign any other outer variable | No |
| Assign `seq[j]` for any `j` other than the index variable | No |
| Borrow an outer variable with `&mut` | No |
| Call a `&mut self` method on an outer variable | No |
| `push`, `pop`, `clear`, `set` or `del` on an outer list or map | No |
| `return` | No |
| `break` out of the `parallel for` itself | No |
| `break` or `continue` in an ordinary loop inside the body | Yes |

And for the loop header:

- It is the `of` form. A range loop `for i in 0..n` and a C-style loop cannot be parallel.
- The sequence is a slice held in a variable. A `List` or a `Map` is refused. Walk a slice from `alloc` instead.

## When the result is deterministic

Threads run in an order nobody controls. A `parallel` block still gives the same answer on every run when each part's result depends only on its own inputs.

The compiler's rules secure the memory side of this. No part can write what another reads or writes, so no part can see another's half-finished work.

What is left to the program is anything outside memory.

- **Printing.** Two tasks that both call `println` print in an order that varies. Compute in the tasks, print after the block.
- **Files, sockets and the clock.** The outside world sees the parts in the order they happen to run.
- **Order of combination.** The block does not combine results. Do that after it, in a fixed order, as `left.sum + right.sum` did.

The examples in this chapter that show output all write to separate variables or separate elements and print after the block. They print the same thing every time, natively and in the interpreter.

Under `tide run` the interpreter does not start threads. It runs the tasks of a block in the order written and the passes of a `parallel for` in index order. A program that depends on that order is wrong, and a native build will show it.

## Strings in parallel loops

A loop usually gives back the scratch memory its strings used at the end of each pass. A loop inside the body of a `parallel for` does not. Its strings are held until the thread ends, which is when the `parallel for` finishes. The program runs correctly. A parallel body that builds very many strings uses more memory than the same loop written without `parallel`.

## When the compiler says no

Two tasks that borrow the same variable with `&mut` are refused with `INV-3`.

```tide reject INV-3
fn fill(out: &mut i32, v: i32): void {
    out = v;
}

fn main(): void {
    var a = 0;
    parallel {
        task fill(&mut a, 1);
        task fill(&mut a, 2);
    }
    println(a);
}
```

Which task would finish last, and so which value `a` would hold, is not something the program could know.

A variable that one task writes cannot be read by another, even as a plain value.

```tide reject INV-3
fn fill(out: &mut i32, v: i32): void {
    out = v;
}

fn main(): void {
    var a = 0;
    var b = 0;
    parallel {
        task fill(&mut a, 1);
        task fill(&mut b, a);
    }
    println(a, b);
}
```

Two views of one array count as one variable. The compiler does not compare ranges, so these two halves are refused although they do not overlap.

```tide reject INV-3
fn fill(xs: &mut i32[], v: i32): void {
    for i in 0..xs.len {
        xs[i] = v;
    }
}

fn main(): void {
    var arr = [0, 0, 0, 0];
    var lo = arr[0..2];
    var hi = arr[2..4];
    parallel {
        task fill(&mut lo, 1);
        task fill(&mut hi, 2);
    }
    println(arr[0], arr[3]);
}
```

For work on the parts of one slice, use `parallel for`. It hands each pass its own element.

A task must be a call to a named function. A method call is a `PARSE` error.

```tide reject PARSE
struct Counter {
    n: i32;
}

impl Counter {
    fn bump(&mut self): void {
        self.n += 1;
    }
}

fn main(): void {
    var c = Counter { n: 0 };
    parallel {
        task c.bump();
    }
}
```

A block with no task is a `PARSE` error.

```tide reject PARSE
fn main(): void {
    parallel { }
}
```

In a `parallel for`, adding to an outer variable is refused with `INV-3`. Every pass would write `total`.

```tide reject INV-3
fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        var total = 0;
        parallel for (let x of xs) {
            total += x;
        }
        println(total);
    }
}
```

To sum in parallel, split the range with `parallel { task ... }` and give each task its own total, as `sum_range` did.

Writing an element other than this pass's own is refused. Pass `i` and pass `i + 1` would both write `xs[i + 1]`.

```tide reject INV-3
fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        parallel for (let i, x of xs) {
            xs[i + 1] = x;
        }
    }
}
```

Growing an outer list is refused.

```tide reject INV-3
fn main(): void {
    pool mem {
        var seen = mem.list(i32);
        var xs = alloc(mem, i32, 4);
        parallel for (let x of xs) {
            seen.push(x);
        }
    }
}
```

Lending an outer variable with `&mut` is refused.

```tide reject INV-3
fn set(out: &mut i32, v: i32): void {
    out = v;
}

fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        var last = 0;
        parallel for (let x of xs) {
            set(&mut last, x);
        }
    }
}
```

`return` inside the body is refused with `INV-5`. The passes are on other threads, and none of them can return from the function for the rest.

```tide reject INV-5
fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        parallel for (let x of xs) {
            if x == 0 {
                return;
            }
        }
    }
}
```

`break` that would leave the `parallel for` is refused for the same reason.

```tide reject INV-5
fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        parallel for (let i, x of xs) {
            if x == 3 {
                break;
            }
            xs[i] = 0;
        }
    }
}
```

A list cannot be the sequence. The code is `TYPE`.

```tide reject TYPE
fn main(): void {
    pool mem {
        var xs = mem.list(i32);
        xs.push(1);
        parallel for (let x of xs) {
            println(x);
        }
    }
}
```

A range loop cannot be parallel. The parser refuses it.

```tide reject PARSE
fn main(): void {
    arena buf {
        var xs = alloc(buf, i32, 4);
        parallel for i in 0..4 {
            xs[i] = 0;
        }
    }
}
```

## What to remember

- `parallel { task f(...); task g(...); }` runs the calls at the same time and waits for all of them.
- A task is a direct call to a named function. Results come back through `&mut` parameters.
- Any number of tasks may borrow a variable with `&`. A variable borrowed with `&mut` in one task cannot appear in another.
- `parallel for (let i, x of seq) { ... }` runs the passes on up to 16 threads. `seq` is a slice variable.
- The body may read outer variables and may write only `seq[i]`.
- No `return` in the body, and no `break` out of the `parallel for`.
- Compute in parallel, then print and combine after the block. That keeps the result the same on every run.
- The interpreter runs tasks and passes one after another. Threads exist only in the native build.
