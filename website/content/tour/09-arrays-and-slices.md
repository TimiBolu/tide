# Arrays and slices

An array holds a fixed number of values of one type. A slice is a view of part of an array. This chapter covers both: how to build them, read them, walk them, pass them to functions, and what happens when an index is out of range.

## A fixed array

The type `[3]i32` is an array of three `i32`. The number is part of the type. An array literal lists the elements between square brackets.

```tide
fn main(): void {
    let primes: [3]i32 = [2, 3, 5];
    println(primes);
}
```

```output
[2, 3, 5]
```

The elements can be of any value type: numbers, booleans, strings, structs.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let ratios: [2]f64 = [0.5, 1.5];
    let flags: [3]bool = [true, false, true];
    let names: [2]string = ["Ada", "Bob"];
    let corners: [2]Point = [Point { x: 0, y: 0 }, Point { x: 4, y: 3 }];
    println(ratios);
    println(flags);
    println(names[0], names[1]);
    println(corners[1].x, corners[1].y);
}
```

```output
[0.5, 1.5]
[true, false, true]
Ada Bob
4 3
```

## Reading an element

`a[i]` is the element at index `i`. The first index is 0. The last is one less than the length.

```tide
fn main(): void {
    let primes: [3]i32 = [2, 3, 5];
    println(primes[0]);
    println(primes[2]);
    let i = 1;
    println(primes[i]);
}
```

```output
2
5
3
```

## The length

`a.len` is the number of elements. It is an `i32`.

```tide
fn main(): void {
    let primes: [3]i32 = [2, 3, 5];
    println(primes.len);
    println(primes[primes.len - 1]);
}
```

```output
3
5
```

## Writing an element

An element of a `var` array can be assigned. Compound assignment works too.

```tide
fn main(): void {
    var scores: [3]i32 = [10, 20, 30];
    scores[0] = 11;
    scores[2] += 5;
    println(scores);
}
```

```output
[11, 20, 35]
```

## An array of zeros

`[N]T{}` is an array of `N` elements, each the zero of its type: `0`, `false`, or the empty string.

```tide
fn main(): void {
    var counts: [5]i32 = [5]i32{};
    println(counts);
    counts[3] = 7;
    println(counts);
    let flags: [2]bool = [2]bool{};
    println(flags);
}
```

```output
[0, 0, 0, 0, 0]
[0, 0, 0, 7, 0]
[false, false]
```

## A length from a constant

The length in an array type is an integer literal or the name of an integer constant. A constant gives the size one place to change.

```tide
const DAYS: i32 = 7;

fn main(): void {
    var hours: [DAYS]i32 = [8, 8, 8, 8, 6, 0, 0];
    println(hours.len);
    hours[5] = 2;
    println(hours);
}
```

```output
7
[8, 8, 8, 8, 6, 2, 0]
```

The length is fixed when the program is compiled. A variable cannot be a length. Sequences whose size is known only when the program runs are the subject of [Memory and arenas](/docs/tour/arenas) and [Lists and maps](/docs/tour/lists-and-maps).

## Walking an array

`for ... of` visits each element in order.

```tide
fn main(): void {
    let primes: [4]i32 = [2, 3, 5, 7];
    var total = 0;
    for (let p of primes) {
        total += p;
    }
    println(total);
}
```

```output
17
```

With two names, the first is the index and the second is the element.

```tide
fn main(): void {
    let names: [3]string = ["Ada", "Bob", "Cy"];
    for (let i, name of names) {
        println(i, name);
    }
}
```

```output
0 Ada
1 Bob
2 Cy
```

The loop variables are immutable. To change elements while walking, loop over the indexes and assign through the array.

```tide
fn main(): void {
    var xs: [4]i32 = [1, 2, 3, 4];
    for i in 0..xs.len {
        xs[i] = xs[i] * xs[i];
    }
    println(xs);
}
```

```output
[1, 4, 9, 16]
```

## An array is a value

Assigning an array copies every element. The two arrays are then separate.

```tide
fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    var b = a;
    b[0] = 100;
    println(a);
    println(b);
}
```

```output
[1, 2, 3]
[100, 2, 3]
```

## Arrays and functions

An array passed to a function is copied, like any value. The function cannot change the caller's array.

A function can also return an array. The caller receives its own copy.

```tide
fn sum(xs: [3]i32): i32 {
    var total = 0;
    for (let x of xs) {
        total += x;
    }
    return total;
}

fn doubled(xs: [3]i32): [3]i32 {
    var out = xs;
    for i in 0..out.len {
        out[i] *= 2;
    }
    return out;
}

fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    let b = doubled(a);
    println(sum(a), sum(b));
    println(a);
    println(b);
}
```

```output
6 12
[1, 2, 3]
[2, 4, 6]
```

To let a function change the caller's array, pass it by mutable reference. The parameter is `&mut [3]i32` and the caller writes `&mut a`. To let a function read a large array without a copy, pass it by shared reference, `&[3]i32` and `&a`.

```tide
fn reset(xs: &mut [3]i32): void {
    for i in 0..xs.len {
        xs[i] = 0;
    }
}

fn largest(xs: &[3]i32): i32 {
    var best = xs[0];
    for (let x of xs) {
        if x > best {
            best = x;
        }
    }
    return best;
}

fn main(): void {
    var a: [3]i32 = [4, 9, 2];
    println(largest(&a));
    reset(&mut a);
    println(a);
}
```

```output
9
[0, 0, 0]
```

## Arrays in structs

An array is a value type, so a struct can hold one. A struct literal that leaves the field out gets an array of zeros.

```tide
struct Board {
    cells: [4]i32;
}

fn main(): void {
    var board = Board { cells: [1, 2, 3, 4] };
    board.cells[2] = 30;
    println(board.cells);
    println(board.cells.len);

    let empty = Board { };
    println(empty.cells);
}
```

```output
[1, 2, 30, 4]
4
[0, 0, 0, 0]
```

## Arrays of arrays

The element of an array can be another array. `[2][3]i32` is two rows of three.

```tide
fn main(): void {
    var grid: [2][3]i32 = [[1, 2, 3], [4, 5, 6]];
    grid[1][2] = 60;
    println(grid);
    println(grid.len, grid[0].len);

    let row = grid[1];
    println(row);
}
```

```output
[[1, 2, 3], [4, 5, 60]]
2 3
[4, 5, 60]
```

`row` is a copy of the second row, because an array is a value.

## A slice is a view

The type `i32[]` is a slice of `i32`. A slice is a pointer to the first element and a length. It holds no elements of its own.

`a[lo..hi]` makes a slice of the array `a`. It starts at index `lo` and stops before index `hi`.

```tide
fn main(): void {
    let a: [5]i32 = [10, 20, 30, 40, 50];
    let middle = a[1..4];
    println(middle);
    println(middle.len);
    println(middle[0]);
}
```

```output
[20, 30, 40]
3
20
```

A slice has its own indexes, from 0. `middle[0]` is `a[1]`.

`a[0..a.len]` is a view of the whole array. `a[2..2]` is an empty slice.

```tide
fn main(): void {
    let a: [3]i32 = [7, 8, 9];
    let all = a[0..a.len];
    let none = a[2..2];
    println(all, all.len);
    println(none.len);
}
```

```output
[7, 8, 9] 3
0
```

## A view shares storage

A slice does not copy. It looks at the array's own elements. A change to the array shows through the slice.

```tide
fn main(): void {
    var a: [4]i32 = [1, 2, 3, 4];
    let tail = a[2..4];
    println(tail);
    a[3] = 99;
    println(tail);
}
```

```output
[3, 4]
[3, 99]
```

A change through a `var` slice shows in the array.

```tide
fn main(): void {
    var a: [4]i32 = [1, 2, 3, 4];
    var head = a[0..2];
    head[0] = 50;
    head[1] = 60;
    println(a);
}
```

```output
[50, 60, 3, 4]
```

This is the difference between a value and a view. `var b = a;` makes a second array. `var s = a[0..4];` makes a second way to reach the same array.

## A slice of a slice

A slice can be sliced again. The result is still a view of the same array.

```tide
fn main(): void {
    var a: [6]i32 = [0, 1, 2, 3, 4, 5];
    let inner = a[1..5];
    let core = inner[1..3];
    println(inner);
    println(core);
    a[2] = 22;
    println(core);
}
```

```output
[1, 2, 3, 4]
[2, 3]
[22, 3]
```

## Walking a slice

A slice is walked exactly as an array is.

```tide
fn main(): void {
    let a: [5]i32 = [10, 20, 30, 40, 50];
    for (let i, x of a[3..5]) {
        println(i, x);
    }
}
```

```output
0 40
1 50
```

## Slices and functions

An array parameter fixes the length: `fn sum(xs: [3]i32)` takes arrays of three and no other. A slice parameter takes a view of any length, so one function serves every array.

```tide
fn sum(xs: i32[]): i32 {
    var total = 0;
    for (let x of xs) {
        total += x;
    }
    return total;
}

fn main(): void {
    let small: [2]i32 = [1, 2];
    let large: [5]i32 = [1, 2, 3, 4, 5];
    println(sum(small[0..2]));
    println(sum(large[0..5]));
    println(sum(large[3..5]));
}
```

```output
3
15
9
```

Passing a slice copies the pointer and the length, not the elements. A slice passed by value is immutable inside the function: the function can read the elements and cannot write them.

To write the elements, the function takes `&mut i32[]` and the caller passes `&mut` a `var` slice.

```tide
fn fill(xs: &mut i32[], value: i32): void {
    for i in 0..xs.len {
        xs[i] = value;
    }
}

fn main(): void {
    var a: [5]i32 = [1, 2, 3, 4, 5];
    var middle = a[1..4];
    fill(&mut middle, 0);
    println(a);
}
```

```output
[1, 0, 0, 0, 5]
```

## Where a slice can go

A slice is not a value type. It can be a local variable and a parameter. It cannot be a struct field, an element of an array, a constant, or the return value of a function. A slice that could be stored or returned could outlast the array it looks at. [The five invariants](/docs/tour/the-five-invariants) gives the rule as INV-1 and INV-4.

When a function needs to hand back several values, it returns an array, or it fills a slice the caller passes in.

```tide
fn squares(out: &mut i32[]): void {
    for i in 0..out.len {
        out[i] = i * i;
    }
}

fn main(): void {
    var store: [5]i32 = [5]i32{};
    var view = store[0..5];
    squares(&mut view);
    println(store);
}
```

```output
[0, 1, 4, 9, 16]
```

## Out of range

An index must be at least 0 and less than the length. The bounds of a slice view must lie inside what is sliced, with `lo` not above `hi`. These are checked when the program runs, on every access. A program that breaks them stops at once. It does not read or write memory outside the array.

This program passes the compiler's checks, because the index is a variable.

```tide check
fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    let i = 5;
    println(a[i]);
}
```

Run with `tide run`, it stops with this error:

```
error[ERROR]: [RUNTIME] Array index 5 out of bounds (len 3)
```

Built with `tide build`, the program stops at the same place with a message that names the index and the valid range, `Index 5 is out of range 0..<3`.

The same holds for a slice view. `a[1..7]` of a three-element array stops the program with `Slice bounds [1..7] out of range (len 3)` under `tide run`.

Check an index that comes from outside the program before using it.

```tide
import "std/result";

fn at(xs: i32[], i: i32): Option<i32> {
    if i < 0 || i >= xs.len {
        return Option<i32>.None;
    }
    return Some(xs[i]);
}

fn main(): void {
    let a: [3]i32 = [10, 20, 30];
    println(at(a[0..3], 1) ?? -1);
    println(at(a[0..3], 5) ?? -1);
}
```

```output
20
-1
```

## When the compiler says no

An element of a `let` array cannot be assigned.

```tide reject INV-2
fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    a[0] = 5;
}
```

The loop variable of `for ... of` is immutable.

```tide reject INV-2
fn main(): void {
    var a: [3]i32 = [1, 2, 3];
    for (let x of a) {
        x = 0;
    }
}
```

A `var` slice could write elements. It cannot be a view of a `let` array.

```tide reject INV-2
fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    var view = a[0..2];
    view[0] = 9;
}
```

A slice passed by value is immutable in the function that receives it. Writing its elements needs `&mut i32[]`.

```tide reject INV-2
fn clear(xs: i32[]): void {
    xs[0] = 0;
}

fn main(): void {
    println("never runs");
}
```

The length is part of the type. An array of three does not fit a variable of four.

```tide reject TYPE
fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    let b: [4]i32 = a;
    println(b);
}
```

All elements of a literal have one type.

```tide reject TYPE
fn main(): void {
    let a: [2]i32 = [1, "two"];
    println(a);
}
```

An empty literal has no element to take a type from. Write `[N]T{}` for an array of zeros.

```tide reject TYPE
fn main(): void {
    let a = [];
    println(a);
}
```

A length must be known when the program is compiled.

```tide reject TYPE
fn main(): void {
    let n = 3;
    let a: [n]i32 = [1, 2, 3];
    println(a);
}
```

Arrays are not compared with `==`. Compare the elements in a loop.

```tide reject TYPE
fn main(): void {
    let a: [2]i32 = [1, 2];
    let b: [2]i32 = [1, 2];
    println(a == b);
}
```

An array is not a slice. A function that takes `i32[]` is given a view, `a[0..a.len]`.

```tide reject TYPE
fn sum(xs: i32[]): i32 {
    var total = 0;
    for (let x of xs) {
        total += x;
    }
    return total;
}

fn main(): void {
    let a: [3]i32 = [1, 2, 3];
    println(sum(a));
}
```

A slice cannot be a struct field.

```tide reject INV-1
struct Window {
    items: i32[];
}

fn main(): void {
    println("never runs");
}
```

A slice cannot be returned.

```tide reject INV-1
fn firsts(xs: i32[]): i32[] {
    return xs[0..2];
}

fn main(): void {
    println("never runs");
}
```

A slice cannot live longer than the array it views. Here `inner` ends with the `if` block while `view` goes on.

```tide reject INV-4
fn main(): void {
    var outer: [3]i32 = [1, 2, 3];
    var view = outer[0..3];
    if view.len > 0 {
        var inner: [3]i32 = [4, 5, 6];
        view = inner[0..3];
    }
    println(view);
}
```

## What to remember

- `[N]T` is an array of exactly `N` values of type `T`. `N` is a literal or an integer constant.
- `[1, 2, 3]` is a literal. `[N]T{}` is an array of zeros.
- `a[i]` reads and, on a `var`, writes. `a.len` is the length.
- `for (let x of a)` and `for (let i, x of a)` walk an array or a slice.
- An array is a value. Assigning it or passing it copies it.
- `T[]` is a slice: a pointer and a length. `a[lo..hi]` views the elements from `lo` up to, not including, `hi`.
- A slice shares storage with its source. Writing through one shows in the other.
- A slice parameter accepts a view of any length. `&mut T[]` lets the function write the elements.
- A slice lives in a local variable or a parameter. It is never stored in a struct and never returned.
- Indexes and slice bounds are checked when the program runs. A bad one stops the program.
