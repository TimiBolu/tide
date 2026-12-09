# Lists and maps

A slice from `alloc` has a fixed length. A `List<T>` is a sequence that grows. A `Map<K, V>` finds a value by its key. Both take their memory from an arena. This chapter gives every operation of each and the rules that tie them to the arena they come from.

## A list

`name.list(T)` makes an empty `List<T>` in the arena `name`. `push` appends an element. `len` is the number of elements.

```tide
fn main(): void {
    arena space {
        var xs = space.list(i32);
        println(xs.len);
        xs.push(10);
        xs.push(20);
        xs.push(30);
        println(xs.len);
        println(xs);
    }
}
```

```output
0
3
[10, 20, 30]
```

The list starts empty and grows as elements are pushed. The length does not have to be known in advance, which is what `alloc` could not offer.

The variable is a `var`. `push` changes the list, and a `let` list cannot be changed.

## Reading and writing an element

`xs[i]` reads the element at index `i`, and on a `var` list it can be assigned. Indexes run from 0 to `xs.len - 1`.

```tide
fn main(): void {
    arena space {
        var xs = space.list(i32);
        xs.push(10);
        xs.push(20);
        xs.push(30);
        println(xs[0], xs[2]);
        xs[1] = 25;
        xs[2] += 1;
        println(xs);
    }
}
```

```output
10 30
[10, 25, 31]
```

Assigning to an index changes an element that is already there. It does not add one. Only `push` makes the list longer.

## Taking the last element off

`pop` removes the last element and returns it.

```tide
fn main(): void {
    arena space {
        var stack = space.list(i32);
        stack.push(1);
        stack.push(2);
        stack.push(3);
        let top = stack.pop();
        println(top);
        println(stack);
        println(stack.pop(), stack.pop());
        println(stack.len);
    }
}
```

```output
3
[1, 2]
2 1
0
```

`push` and `pop` together make a stack: the last element in is the first out.

`pop` on an empty list stops the program. Check `len` first when the list may be empty.

## Emptying a list

`clear` removes every element. The list can be filled again.

```tide
fn main(): void {
    arena space {
        var xs = space.list(i32);
        xs.push(1);
        xs.push(2);
        xs.clear();
        println(xs.len);
        xs.push(9);
        println(xs);
    }
}
```

```output
0
[9]
```

## Walking a list

`for ... of` visits the elements in order. With two names, the first is the index.

```tide
fn main(): void {
    arena space {
        var xs = space.list(i32);
        for i in 0..4 {
            xs.push(i * i);
        }
        var total = 0;
        for (let x of xs) {
            total += x;
        }
        println(total);
        for (let i, x of xs) {
            println(i, x);
        }
    }
}
```

```output
14
0 0
1 1
2 4
3 9
```

To change elements while walking, loop over the indexes.

```tide
fn main(): void {
    arena space {
        var xs = space.list(i32);
        xs.push(1);
        xs.push(2);
        xs.push(3);
        for i in 0..xs.len {
            xs[i] *= 10;
        }
        println(xs);
    }
}
```

```output
[10, 20, 30]
```

## A starting capacity

`name.list(T, cap)` makes an empty list with room for `cap` elements before it has to grow. The list is still empty, and it can still grow past `cap`.

```tide
fn main(): void {
    arena space {
        var xs = space.list(i32, 100);
        println(xs.len);
        xs.push(5);
        println(xs.len);
    }
}
```

```output
0
1
```

Give a capacity when the likely size is known. It saves the list from growing step by step.

## Lists of other types

The element type is any value type. A list of structs holds the structs themselves. A field of an element can be assigned in place.

```tide
struct Item {
    name: string;
    count: i32;
}

fn main(): void {
    arena space {
        var items = space.list(Item);
        items.push(Item { name: "nails", count: 40 });
        items.push(Item { name: "screws", count: 12 });
        items[1].count += 8;
        for (let item of items) {
            println(item.name, item.count);
        }
    }
}
```

```output
nails 40
screws 20
```

A list of strings holds the pointer and length of each string. The bytes of the strings are not in the arena, as [Memory and arenas](/docs/tour/arenas) explained.

```tide
fn main(): void {
    arena space {
        var words = space.list(string);
        words.push("tide");
        words.push("goes");
        words.push("out");
        var line = "";
        for (let i, w of words) {
            if i > 0 {
                line = line + " ";
            }
            line = line + w;
        }
        println(line);
    }
}
```

```output
tide goes out
```

## The type of a list

The type is written `List<T>`. It is needed for a parameter. On a variable it can be left to the compiler.

```tide
fn main(): void {
    arena space {
        var xs: List<i32> = space.list(i32);
        xs.push(7);
        println(xs.len);
    }
}
```

```output
1
```

## Passing a list to a function

A function that reads a list takes `&List<T>`, and the caller passes `&xs`. A function that changes it takes `&mut List<T>`, and the caller passes `&mut xs`.

```tide
fn total(xs: &List<i32>): i32 {
    var sum = 0;
    for (let x of xs) {
        sum += x;
    }
    return sum;
}

fn push_range(xs: &mut List<i32>, from: i32, to: i32): void {
    for i in from..to {
        xs.push(i);
    }
}

fn main(): void {
    arena space {
        var xs = space.list(i32);
        push_range(&mut xs, 1, 5);
        println(xs);
        println(total(&xs));
        push_range(&mut xs, 10, 12);
        println(total(&xs));
    }
}
```

```output
[1, 2, 3, 4]
10
31
```

`push_range` grows the caller's list. The new elements come from the arena the list was made in. The function does not need the arena itself.

A function cannot return a list. The caller makes the list and the function fills it, as `push_range` does.

## A view of a list

`xs[lo..hi]` is a slice view of part of a list. It can be used where it is written: indexed, walked, or passed to a function that takes a slice.

```tide
fn sum(xs: i32[]): i32 {
    var total = 0;
    for (let x of xs) {
        total += x;
    }
    return total;
}

fn main(): void {
    arena space {
        var xs = space.list(i32);
        for i in 1..6 {
            xs.push(i);
        }
        println(sum(xs[0..xs.len]));
        println(sum(xs[0..2]));
        println(xs[3..5]);
        for (let x of xs[1..3]) {
            println(x);
        }
    }
}
```

```output
15
3
[4, 5]
2
3
```

A function written for slices therefore works on arrays, on arena slices and on lists.

A view of a list cannot be stored in a variable. When a list grows, its elements may move to a new place, and a stored view would still point at the old one.

## A map

`name.map(K, V)` makes an empty `Map<K, V>` in the arena `name`. `K` is the type of the keys and `V` the type of the values.

`set(k, v)` stores `v` under `k`. `get(k, fallback)` gives the value stored under `k`, or `fallback` when there is none.

```tide
fn main(): void {
    arena space {
        var ages = space.map(string, i32);
        ages.set("Ada", 36);
        ages.set("Bob", 41);
        println(ages.get("Ada", 0));
        println(ages.get("Bob", 0));
        println(ages.get("Cy", 0));
        println(ages.len);
    }
}
```

```output
36
41
0
2
```

`get` always returns a value of type `V`. There is no failure to handle, because the caller says what an absent key is worth.

A map is not indexed with square brackets. Reading is `get` and writing is `set`.

## Replacing a value

`set` on a key that is already there replaces its value. The number of entries does not change.

```tide
fn main(): void {
    arena space {
        var stock = space.map(string, i32);
        stock.set("nails", 40);
        stock.set("nails", 35);
        println(stock.get("nails", 0));
        println(stock.len);
    }
}
```

```output
35
1
```

## Is the key there

`has(k)` says whether a key is present. It tells an absent key apart from a key whose value happens to equal the fallback.

```tide
fn main(): void {
    arena space {
        var stock = space.map(string, i32);
        stock.set("nails", 0);
        println(stock.get("nails", 0), stock.has("nails"));
        println(stock.get("bolts", 0), stock.has("bolts"));
    }
}
```

```output
0 true
0 false
```

## Removing a key

`del(k)` removes a key and its value. Removing a key that is not there does nothing.

```tide
fn main(): void {
    arena space {
        var stock = space.map(string, i32);
        stock.set("nails", 40);
        stock.set("screws", 12);
        stock.del("nails");
        stock.del("bolts");
        println(stock.has("nails"), stock.len);
    }
}
```

```output
false 1
```

## Counting with a map

`get` with a fallback of 0 followed by `set` counts things. This program counts how often each number appears.

```tide
fn main(): void {
    let rolls: [8]i32 = [3, 5, 3, 6, 3, 5, 1, 3];
    arena space {
        var seen = space.map(i32, i32);
        for (let r of rolls) {
            seen.set(r, seen.get(r, 0) + 1);
        }
        println(seen.len);
        println(seen.get(3, 0), seen.get(5, 0), seen.get(2, 0));
    }
}
```

```output
4
4 2 0
```

## Walking a map

`for ... of` over a map with two names gives each key and its value. With one name it gives the key.

```tide
fn main(): void {
    arena space {
        var prices = space.map(string, i32);
        prices.set("tea", 3);
        prices.set("bread", 2);
        prices.set("jam", 4);

        var total = 0;
        for (let name, price of prices) {
            total += price;
        }
        println(total);

        var letters = 0;
        for (let name of prices) {
            letters += name.len;
        }
        println(letters);
    }
}
```

```output
9
11
```

The order in which a map is walked is not specified. It may differ from the order the keys were set in, and from one build to another. Write code that gives the same answer in any order, as these sums do. When order matters, keep the keys in a list as well.

```tide
fn main(): void {
    arena space {
        var prices = space.map(string, i32);
        var order = space.list(string);
        prices.set("tea", 3);
        order.push("tea");
        prices.set("bread", 2);
        order.push("bread");
        prices.set("jam", 4);
        order.push("jam");

        for (let name of order) {
            println(name, prices.get(name, 0));
        }
    }
}
```

```output
tea 3
bread 2
jam 4
```

## Maps of other types

Keys and values are value types. A value can be a struct.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    arena space {
        var places = space.map(string, Point);
        places.set("home", Point { x: 2, y: 3 });
        let p = places.get("home", Point { x: 0, y: 0 });
        println(p.x, p.y);

        var flags = space.map(i32, bool);
        flags.set(404, true);
        println(flags.get(404, false), flags.get(200, false));
    }
}
```

```output
2 3
true false
```

`get` returns a copy of the value. To change a stored struct, change the copy and `set` it again.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    arena space {
        var places = space.map(string, Point);
        places.set("home", Point { x: 2, y: 3 });
        var p = places.get("home", Point { x: 0, y: 0 });
        p.x += 10;
        places.set("home", p);
        println(places.get("home", Point { x: 0, y: 0 }).x);
    }
}
```

```output
12
```

## A starting capacity for a map

`name.map(K, V, cap)` makes an empty map with room for `cap` entries before it has to grow.

```tide
fn main(): void {
    arena space {
        var ids = space.map(i32, string, 64);
        ids.set(7, "seven");
        println(ids.len, ids.get(7, "?"));
    }
}
```

```output
1 seven
```

## Passing a map to a function

The type is written `Map<K, V>`. A function that reads takes `&Map<K, V>`. A function that changes takes `&mut Map<K, V>`.

```tide
fn add_stock(stock: &mut Map<string, i32>, name: string, n: i32): void {
    stock.set(name, stock.get(name, 0) + n);
}

fn in_stock(stock: &Map<string, i32>, name: string): bool {
    return stock.get(name, 0) > 0;
}

fn main(): void {
    arena space {
        var stock = space.map(string, i32);
        add_stock(&mut stock, "nails", 40);
        add_stock(&mut stock, "nails", 10);
        println(stock.get("nails", 0));
        println(in_stock(&stock, "nails"), in_stock(&stock, "bolts"));
    }
}
```

```output
50
true false
```

## The operations in one place

Lists:

| Operation | Meaning |
| --- | --- |
| `a.list(T)`, `a.list(T, cap)` | A new empty `List<T>` in arena `a` |
| `l.push(x)` | Append `x` |
| `l.pop()` | Remove and return the last element |
| `l.clear()` | Remove all elements |
| `l[i]` | Read an element |
| `l[i] = x` | Write an element |
| `l[lo..hi]` | Slice view, used in place |
| `l.len` | Element count |

Maps:

| Operation | Meaning |
| --- | --- |
| `a.map(K, V)`, `a.map(K, V, cap)` | A new empty `Map<K, V>` in arena `a` |
| `m.set(k, v)` | Insert, or replace the value for `k` |
| `m.get(k, fallback)` | The value for `k`, or `fallback` |
| `m.has(k)` | Whether `k` is present |
| `m.del(k)` | Remove `k` |
| `m.len` | Entry count |

`push`, `pop`, `clear`, `set` and `del` need a `var` or a `&mut` parameter.

## Lists, maps and their arena

A list or a map belongs to the arena it was made in. Its elements are in that arena, and it is released with the arena.

A function makes a list or a map through a `&mut Arena` parameter, uses it, and gives back a plain value.

```tide
fn count_distinct(space: &mut Arena, xs: i32[]): i32 {
    var seen = space.map(i32, bool);
    for (let x of xs) {
        seen.set(x, true);
    }
    return seen.len;
}

fn main(): void {
    let rolls: [8]i32 = [3, 5, 3, 6, 3, 5, 1, 3];
    arena space {
        println(count_distinct(&mut space, rolls[0..8]));
    }
}
```

```output
4
```

When a list in an arena grows, it takes a larger piece of the arena and leaves the old piece behind. The old piece is not reused until the block ends. A list that grows many times in one arena therefore uses more of the arena than its final size. Give a capacity, or use a pool, which returns the old piece at once: see [Pools](/docs/tour/pools).

Like a slice, a list or map cannot be kept past its arena. A longer-lived list can take values from shorter-lived memory, because a pushed element is copied.

```tide
fn main(): void {
    arena outer {
        var results = outer.list(i32);
        for n in 1..4 {
            arena inner {
                var work = inner.list(i32);
                for i in 0..n {
                    work.push(i + 1);
                }
                var sum = 0;
                for (let w of work) {
                    sum += w;
                }
                results.push(sum);
            }
        }
        println(results);
    }
}
```

```output
[1, 3, 6]
```

## Out of range

An index into a list is checked when the program runs, like an index into an array. Reading `xs[3]` of a one-element list stops the program. Under `tide run` the message is `List index 3 out of bounds (len 1)`. `pop` on an empty list stops it with `Cannot pop from empty list`.

A map has no such failure. `get` has its fallback, and `del` of an absent key does nothing.

## When the compiler says no

A list that is a `let` cannot be changed.

```tide reject INV-2
fn main(): void {
    arena space {
        let xs = space.list(i32);
        xs.push(1);
    }
}
```

An element has the list's element type.

```tide reject TYPE
fn main(): void {
    arena space {
        var xs = space.list(i32);
        xs.push("one");
    }
}
```

A map is not indexed.

```tide reject TYPE
fn main(): void {
    arena space {
        var ages = space.map(string, i32);
        ages.set("Ada", 36);
        println(ages["Ada"]);
    }
}
```

A list cannot change size while a loop is walking it. The loop holds its place in storage that `push` may move.

```tide reject INV-4
fn main(): void {
    arena space {
        var xs = space.list(i32);
        xs.push(1);
        for (let x of xs) {
            xs.push(x);
        }
    }
}
```

The same holds for a map.

```tide reject INV-4
fn main(): void {
    arena space {
        var ages = space.map(string, i32);
        ages.set("Ada", 36);
        for (let name of ages) {
            ages.del(name);
        }
    }
}
```

To remove while walking, collect the keys in a list first, then walk the list.

```tide
fn main(): void {
    arena space {
        var stock = space.map(string, i32);
        stock.set("nails", 0);
        stock.set("screws", 12);
        stock.set("bolts", 0);

        var empty = space.list(string);
        for (let name, n of stock) {
            if n == 0 {
                empty.push(name);
            }
        }
        for (let name of empty) {
            stock.del(name);
        }
        println(stock.len, stock.has("screws"));
    }
}
```

```output
1 true
```

A view of a list cannot be stored in a variable.

```tide reject INV-4
fn main(): void {
    arena space {
        var xs = space.list(i32);
        xs.push(1);
        var firsts = xs[0..1];
        println(firsts);
    }
}
```

A list cannot be copied into a second variable. Each copy would grow the same storage without the other knowing. Pass it with `&` or `&mut`.

```tide reject INV-4
fn main(): void {
    arena space {
        var xs = space.list(i32);
        var ys = xs;
        ys.push(1);
    }
}
```

A list cannot be kept past its arena.

```tide reject INV-4
fn main(): void {
    arena outer {
        var keep = outer.list(i32);
        arena inner {
            keep = inner.list(i32);
        }
        println(keep.len);
    }
}
```

A list cannot be a struct field, and a function cannot return one.

```tide reject INV-1
struct Basket {
    items: List<i32>;
}

fn main(): void {
    println("never runs");
}
```

```tide reject INV-1
fn numbers(space: &mut Arena): List<i32> {
    return space.list(i32);
}

fn main(): void {
    println("never runs");
}
```

A list needs an arena that is open.

```tide reject SCOPE
fn main(): void {
    var xs = space.list(i32);
    xs.push(1);
}
```

## What to remember

- `a.list(T)` makes an empty `List<T>` in arena `a`. `a.map(K, V)` makes an empty `Map<K, V>`. Both take an optional starting capacity.
- A list has `push`, `pop`, `clear`, `[i]`, `[lo..hi]` and `len`.
- A map has `set`, `get` with a fallback, `has`, `del` and `len`. It is not indexed with `[ ]`.
- `for ... of` walks a list in order and a map in no specified order.
- Changing a list or a map needs a `var` or a `&mut` parameter.
- Pass a list or a map with `&` to read and `&mut` to change. Neither can be returned, stored in a struct, or copied into a second variable.
- A view `l[lo..hi]` of a list is used where it is written and is not stored.
- A list or a map cannot change size while a loop walks it.
- A list or a map lives in its arena and ends with it. Elements pushed or set are copies.
- A list index is checked when the program runs. `pop` on an empty list stops the program.
