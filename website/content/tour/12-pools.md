# Pools

An arena has a fixed size. A `pool` is the same kind of block without one: it takes memory from the system as it is needed and gives all of it back when the block ends. This chapter shows how a pool is written, what differs from an arena, and when to choose which.

## A pool block

`pool name { ... }` opens a pool. It takes no size. Inside the block it is used exactly as an arena is.

```tide
fn main(): void {
    pool heap {
        var xs = heap.list(i32);
        xs.push(1);
        xs.push(2);
        xs.push(3);
        println(xs);
    }
}
```

```output
[1, 2, 3]
```

## Everything an arena gives

A pool gives slices with `alloc`, lists with `list` and maps with `map`. The forms are the ones from [Memory and arenas](/docs/tour/arenas) and [Lists and maps](/docs/tour/lists-and-maps).

```tide
fn main(): void {
    pool heap {
        var buf = alloc(heap, i32, 3);
        var also = heap.alloc(u8, 2);
        buf[0] = 7;
        println(buf, also);

        var names = heap.list(string, 8);
        names.push("Ada");
        println(names.len);

        var ages = heap.map(string, i32);
        ages.set("Ada", 36);
        println(ages.get("Ada", 0));
    }
}
```

```output
[7, 0, 0] [0, 0]
1
36
```

## A pool grows

An arena's buffer is reserved once, in the stack frame, and is never larger. A pool allocates from the system heap, piece by piece. It has no limit of its own.

```tide
fn main(): void {
    pool heap {
        var xs = heap.list(i64);
        for i in 0..10_000 {
            xs.push(1);
        }
        println(xs.len);

        var squares = heap.map(i32, i32);
        for i in 0..500 {
            squares.set(i, i * i);
        }
        println(squares.len, squares.get(70, 0));
    }
}
```

```output
10000
500 4900
```

Ten thousand `i64` need 80,000 bytes. An arena of the default size, 65536 bytes, does not hold them. The pool asks the system for more as the list grows.

## Memory a list gives up

A list keeps its elements in one piece of memory. When the piece is full, the list takes a larger piece, copies the elements over, and has no more use for the old piece.

In an arena the old piece stays where it is until the block ends, because an arena frees nothing one piece at a time. In a pool the old piece goes back to the system straight away. The same is true of a map when it grows.

So a pool that lives for a long time, around a list that grows many times, holds only what the list currently needs.

```tide
fn main(): void {
    pool heap {
        var queue = heap.list(i32);
        var handled = 0;
        for round in 0..20 {
            for i in 0..100 {
                queue.push(i);
            }
            while queue.len > 0 {
                let job = queue.pop();
                handled += 1;
            }
        }
        println(handled, queue.len);
    }
}
```

```output
2000 0
```

## The end of the block

A pool tracks every piece it has handed out. When the block ends, everything still held is released. There is nothing to free by hand, and nothing can be freed early.

As with an arena, results leave the block as values.

```tide
fn count_distinct(xs: i32[]): i32 {
    pool heap {
        var seen = heap.map(i32, bool);
        for (let x of xs) {
            seen.set(x, true);
        }
        return seen.len;
    }
}

fn main(): void {
    let rolls: [8]i32 = [3, 5, 3, 6, 3, 5, 1, 3];
    println(count_distinct(rolls[0..8]));
}
```

```output
4
```

The `return` leaves the function through the end of the block, and the map is released on the way out.

## Passing a pool to a function

A pool is passed as `&mut Arena`, the same parameter type an arena is passed as. A function written to allocate in "the caller's memory" works with both and cannot tell them apart.

```tide
fn evens(heap: &mut Arena, n: i32): i32 {
    var xs = heap.list(i32);
    for i in 0..n {
        if i % 2 == 0 {
            xs.push(i);
        }
    }
    return xs.len;
}

fn main(): void {
    arena fixed {
        println(evens(&mut fixed, 10));
    }
    pool growing {
        println(evens(&mut growing, 10));
    }
}
```

```output
5
5
```

## Pools, arenas and nesting

Pool blocks and arena blocks nest in any order. The inner block ends first. A common shape is a pool for what lasts and a small arena for the working memory of each step.

```tide
fn main(): void {
    pool results {
        var totals = results.list(i32);
        for n in 1..5 {
            arena step(1024) {
                var work = alloc(step, i32, n);
                for i in 0..n {
                    work[i] = n * (i + 1);
                }
                var sum = 0;
                for (let w of work) {
                    sum += w;
                }
                totals.push(sum);
            }
        }
        println(totals);
    }
}
```

```output
[1, 6, 18, 40]
```

Two blocks that are open at the same time have different names, whether they are arenas or pools. A name can be used again after its block has ended.

```tide
fn main(): void {
    pool heap {
        var a = heap.list(i32);
        a.push(1);
        println(a.len);
    }
    pool heap {
        var b = heap.list(i32);
        println(b.len);
    }
}
```

```output
1
0
```

## The word `pool`

`pool` is not a reserved word. It begins a pool block only when a name and `{` follow it. Elsewhere it is an ordinary name.

```tide
fn main(): void {
    let pool = 3;
    pool heap {
        var xs = heap.list(i32);
        xs.push(pool);
        println(xs);
    }
}
```

```output
[3]
```

## When to choose a pool

Both blocks release everything at the end and both are checked by the same rules. They differ in where the memory comes from.

| | `arena` | `pool` |
| --- | --- | --- |
| Size | Fixed, written in the source, 65536 bytes by default | Grows as needed |
| Memory comes from | The function's stack frame | The system heap |
| Cost of an allocation | Moving a position forward | A call to the system allocator |
| Memory a growing list gives up | Held until the block ends | Returned at once |
| Released | All at once, when the block ends | All that is still held, when the block ends |

Choose an arena when the most the block will need is known and modest: a buffer for one request, the working memory of one step of a loop. It is the cheapest memory there is.

Choose a pool when the amount is not known in advance, when it may be large, or when the block runs for a long time around lists and maps that keep growing.

## When the compiler says no

A pool takes no size.

```tide reject PARSE
fn main(): void {
    pool heap(4096) {
        println("never runs");
    }
}
```

The rules that guard an arena guard a pool. A slice, list or map cannot be kept past the pool it points into.

```tide reject INV-4
fn main(): void {
    var store: [2]i32 = [1, 2];
    var keep = store[0..2];
    pool heap {
        var xs = alloc(heap, i32, 2);
        keep = xs;
    }
    println(keep);
}
```

The names declared in the block end with it.

```tide reject SCOPE
fn main(): void {
    pool heap {
        var xs = heap.list(i32);
        xs.push(1);
    }
    println(xs.len);
}
```

Two open blocks cannot share a name, even when one is an arena and the other a pool.

```tide reject SCOPE
fn main(): void {
    arena heap {
        pool heap {
            println("never runs");
        }
    }
}
```

A pool is passed at most once in a call.

```tide reject INV-3
fn join(a: &mut Arena, b: &mut Arena): void {
    println("never runs");
}

fn main(): void {
    pool heap {
        join(&mut heap, &mut heap);
    }
}
```

## What to remember

- `pool name { ... }` opens a pool. It takes no size.
- A pool gives `alloc`, `list` and `map`, as an arena does, and is passed to functions as `&mut Arena`.
- A pool allocates from the system heap and grows as needed.
- Memory that a list or map gives up when it grows goes back to the system at once.
- Everything still held is released when the block ends. Nothing is freed by hand.
- The compiler's rules for arenas apply to pools without change.
- Use an arena for a known, modest amount of working memory. Use a pool when the amount is unknown, large, or long-lived.
