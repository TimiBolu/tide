# Modules and imports

A program can be split over several files. Each file is a module. This chapter covers `import`, the `as` form, `pub`, the standard library modules, and what happens when two files use the same name.

## A second file

Until now every program was one file. Put two functions and a constant in a file named `shapes.tide`:

```tide file=shapes.tide
const UNIT: string = "cm";

fn area(w: i32, h: i32): i32 {
    return w * h;
}

fn perimeter(w: i32, h: i32): i32 {
    return 2 * (w + h);
}
```

A file beside it uses them with `import`:

```tide
import "shapes.tide";

fn main(): void {
    println(area(3, 4), UNIT);
    println(perimeter(3, 4), UNIT);
}
```

```output
12 cm
14 cm
```

`import "shapes.tide";` loads the file named in the string. The path is relative to the file that imports. After the import, the functions and constants of `shapes.tide` are used by their plain names, as if they were written in this file.

Imports go at the top of a file, before the declarations.

## The extension is optional

`.tide` may be left out. A path may also start with `./` for the same directory or `../` for the one above.

```tide file=shapes.tide
fn area(w: i32, h: i32): i32 {
    return w * h;
}
```

```tide
import "./shapes";

fn main(): void {
    println(area(5, 5));
}
```

```output
25
```

`import "shapes.tide";`, `import "shapes";` and `import "./shapes";` name the same file. A file in a directory is written with its path: `import "geometry/shapes";` or `import "../common/shapes";`.

## Types come too

An import brings in the types of the file as well: structs, enums, unions, aliases and traits, with their methods.

```tide file=shapes.tide
struct Rect {
    w: i32;
    h: i32;
}

impl Rect {
    fn area(&self): i32 {
        return self.w * self.h;
    }
}

fn square(side: i32): Rect {
    return Rect { w: side, h: side };
}
```

```tide
import "shapes";

fn main(): void {
    let r = Rect { w: 3, h: 4 };
    println(r.area());

    let s = square(5);
    println(s.area());
}
```

```output
12
25
```

## Which file runs

The file given to `tide run` or `tide build` is the entry file. The program is that file plus every file it imports, directly or through another import. It starts at the `main` of the entry file.

A program has one `main`. A file meant to be imported does not declare one.

## Several files

A file that is imported may import other files. Each file is loaded once, however many files import it.

```tide file=units.tide
const UNIT: string = "cm";

fn with_unit(n: i32): string {
    return "${n} ${UNIT}";
}
```

```tide file=shapes.tide
import "units";

fn area_text(w: i32, h: i32): string {
    return "area " + with_unit(w * h);
}
```

```tide file=labels.tide
import "units";

fn width_text(w: i32): string {
    return "width " + with_unit(w);
}
```

```tide
import "shapes";
import "labels";

fn main(): void {
    println(area_text(3, 4));
    println(width_text(3));
    println(with_unit(7));
}
```

```output
area 12 cm
width 3 cm
7 cm
```

`shapes.tide` and `labels.tide` both import `units.tide`. It is loaded once. The entry file can call `with_unit` too, although it does not import `units` itself: with a plain import, the names of all the loaded files form one set. Import what a file uses anyway, so the file says where its names come from.

## Two files, one name

Because plain imports share one set of names, two files cannot both declare a function of the same name.

```tide file=metric.tide
fn convert(n: i32): i32 {
    return n * 100;
}
```

```tide file=imperial.tide
fn convert(n: i32): i32 {
    return n * 12;
}
```

```tide reject TYPE
import "metric";
import "imperial";

fn main(): void {
    println(convert(2));
}
```

The error is `Duplicate function 'convert'`. The same happens when the entry file declares a function that an imported file already has.

## Import under a name

`import "path" as name;` keeps the file's functions and constants behind a name. They are reached as `name.thing`.

```tide file=metric.tide
const BASE: i32 = 100;

fn convert(n: i32): i32 {
    return n * BASE;
}
```

```tide file=imperial.tide
const BASE: i32 = 12;

fn convert(n: i32): i32 {
    return n * BASE;
}
```

```tide
import "metric" as metric;
import "imperial" as imperial;

fn main(): void {
    println(metric.convert(2), imperial.convert(2));
    println(metric.BASE, imperial.BASE);
}
```

```output
200 24
100 12
```

The two `convert` functions and the two `BASE` constants no longer clash. Each lives behind its alias.

A name imported under an alias is reached only through the alias. The plain name is not defined.

```tide file=metric.tide
fn convert(n: i32): i32 {
    return n * 100;
}
```

```tide reject SCOPE
import "metric" as metric;

fn main(): void {
    println(convert(2));
}
```

## Types are not behind the alias

An alias covers functions and constants. Types are not namespaced. A struct, enum, union, alias or trait from an imported file is written by its plain name, with or without an alias on the import.

```tide file=shapes.tide
struct Rect {
    w: i32;
    h: i32;
}

fn area(r: Rect): i32 {
    return r.w * r.h;
}
```

```tide
import "shapes" as shapes;

fn main(): void {
    let r = Rect { w: 2, h: 5 };
    println(shapes.area(r));
}
```

```output
10
```

`Rect` is written bare. `area` goes through `shapes`.

It follows that a type name is used once in a whole program. Two files that each declare a `Rect` conflict, and aliases do not help.

```tide file=shapes.tide
struct Rect {
    w: i32;
    h: i32;
}
```

```tide file=screen.tide
struct Rect {
    left: i32;
    top: i32;
}
```

```tide reject TYPE
import "shapes" as shapes;
import "screen" as screen;

fn main(): void {
    println("unreachable");
}
```

Give types names that say which part of the program they belong to: `ScreenRect`, `ShapeRect`.

## Everything is visible by default

A file with no `pub` anywhere exports everything. That is the case for every file imported so far.

## `pub` marks what a file exports

Once a file uses `pub` on any declaration, only the declarations marked `pub` can be named from another file. The rest are private to the file.

```tide file=account.tide
pub const CURRENCY: string = "NGN";

const FEE: i32 = 50;

pub struct Account {
    owner: string;
    balance: i32;
}

pub fn open(owner: string, amount: i32): Account {
    return Account { owner, balance: amount - fee() };
}

pub fn summary(a: Account): string {
    return "${a.owner}: ${a.balance} ${CURRENCY}";
}

fn fee(): i32 {
    return FEE;
}
```

```tide
import "account";

fn main(): void {
    let a = open("Ada", 1000);
    println(summary(a));
    println(CURRENCY);
}
```

```output
Ada: 950 NGN
NGN
```

`open`, `summary`, `Account` and `CURRENCY` are public. `fee` and `FEE` are private. `open` is free to call `fee`, because they are in the same file. The entry file cannot.

`pub` goes before `const`, `type`, `struct`, `enum`, `union`, `trait`, `isolate`, `extern` and `fn`.

## A private name is refused

Another file that names a private function gets an error when the program is loaded.

```tide file=account.tide
pub fn open_fee(): i32 {
    return fee() * 2;
}

fn fee(): i32 {
    return 50;
}
```

```tide reject LOAD
import "account";

fn main(): void {
    println(fee());
}
```

The error is `Symbol 'fee' in 'account.tide' is private; mark it 'pub' to export`. It is the same through an alias: `account.fee()` is refused too.

A private constant is refused the same way.

```tide file=account.tide
pub const CURRENCY: string = "NGN";
const FEE: i32 = 50;
```

```tide reject LOAD
import "account";

fn main(): void {
    println(FEE);
}
```

## A private type

A private type cannot be named in another file. Its values can still travel: a public function may return one, and the other file may hold it and read its fields.

```tide file=vault.tide
struct Receipt {
    id: i32;
}

pub fn deposit(amount: i32): Receipt {
    return Receipt { id: amount + 1000 };
}
```

```tide
import "vault";

fn main(): void {
    let r = deposit(5);
    println(r.id);
}
```

```output
1005
```

`main` never writes the word `Receipt`. Writing it is what the compiler refuses.

```tide file=vault.tide
struct Receipt {
    id: i32;
}

pub fn deposit(amount: i32): Receipt {
    return Receipt { id: amount + 1000 };
}
```

```tide reject LOAD
import "vault";

fn main(): void {
    let r = Receipt { id: 1 };
    println(r.id);
}
```

## The standard library

Tide's standard library is a set of modules that come with the compiler. Their paths start with `std/`. `std/result`, from [Option and Result](/docs/tour/option-and-result), is one of them.

```tide
import "std/math";
import "std/strings";

fn main(): void {
    println(math_sqrt(16.0), math_pow(2.0, 10.0), math_floor(2.7));
    println(math_max_i32(3, 9), math_abs_i32(-4));
    println(MATH_PI);
    println(str_count("banana", "an"), str_contains("tide", "id"));
}
```

```output
4 1024 2
9 4
3.141592653589793
2 true
```

With a plain import, the names of a standard module carry a prefix, such as `math_` or `str_`, so that they do not clash with yours.

A standard module can be imported under an alias like any file.

```tide
import "std/math" as m;
import "std/strings" as s;

fn main(): void {
    println(m.math_sqrt(81.0), m.math_min_i32(3, 9));
    println(m.MATH_TAU);
    println(s.str_has_prefix("tidelang", "tide"));
}
```

```output
9 3
6.283185307179586
true
```

Each module has a page that lists everything in it: [std/math](/docs/std/math), [std/strings](/docs/std/strings), [std/result](/docs/std/result), and the rest under `/docs/std/`.

## How a path is resolved

The compiler reads the string of an `import` in this order.

| The path | Is |
| --- | --- |
| starts with `std/` | a module of the standard library |
| starts with `./` or `../`, or names a file that exists beside the importing file | that file |
| anything else | a package: the first segment names a package in the project's `tide_modules/` directory |

Packages are the subject of [Packages](/docs/tour/packages).

## A program in several files

Here is a small program in three files. One file holds the data type and the rules. One holds the text formatting. The entry file puts them to work.

```tide file=stock.tide
pub struct Item {
    name: string;
    count: i32;
    price: i32;
}

pub const LOW_STOCK: i32 = 3;

pub fn value(item: Item): i32 {
    return item.count * item.price;
}

pub fn is_low(item: Item): bool {
    return item.count < LOW_STOCK;
}
```

```tide file=report.tide
import "stock";

pub fn line(item: Item): string {
    return "${pad(item.name)} ${item.count} x ${item.price} = ${value(item)}${mark(item)}";
}

fn pad(s: string): string {
    var out = s;
    while out.len < 8 {
        out = out + " ";
    }
    return out;
}

fn mark(item: Item): string {
    if is_low(item) {
        return "  (low)";
    }
    return "";
}
```

```tide
import "stock";
import "report" as report;

fn main(): void {
    let items: [3]Item = [
        Item { name: "rope", count: 12, price: 40 },
        Item { name: "anchor", count: 2, price: 900 },
        Item { name: "lantern", count: 5, price: 150 },
    ];
    var total = 0;
    for (let item of items) {
        println(report.line(item));
        total += value(item);
    }
    println("total ${total}");
}
```

```output
rope     12 x 40 = 480
anchor   2 x 900 = 1800  (low)
lantern  5 x 150 = 750
total 3030
```

`report.tide` exports one function, `line`. Its helpers `pad` and `mark` are private, so the rest of the program cannot come to depend on them.

## When the compiler says no

Two files cannot import each other, directly or through other files.

```tide file=ping.tide
import "pong";

fn ping(): i32 {
    return 1;
}
```

```tide file=pong.tide
import "ping";

fn pong(): i32 {
    return 2;
}
```

```tide reject LOAD
import "ping";

fn main(): void {
    println(ping());
}
```

The error is `Circular import detected` and lists the chain of files. Move what both files need into a third file that each imports.

A path must name a file that exists.

```tide reject LOAD
import "no_such_file";

fn main(): void {
    println("unreachable");
}
```

`pub` does not go on an `import`. An import is never passed on under the importing file's name.

```tide reject PARSE
pub import "std/math";

fn main(): void {
    println("unreachable");
}
```

One alias names one file.

```tide file=metric.tide
fn convert(n: i32): i32 {
    return n * 100;
}
```

```tide file=imperial.tide
fn convert(n: i32): i32 {
    return n * 12;
}
```

```tide reject LOAD
import "metric" as units;
import "imperial" as units;

fn main(): void {
    println(units.convert(1));
}
```

An imported file cannot have its own `main`.

```tide file=tool.tide
fn helper(): i32 {
    return 1;
}

fn main(): void {
    println("tool");
}
```

```tide reject TYPE
import "tool";

fn main(): void {
    println(helper());
}
```

## What to remember

- `import "file";` brings in a file's functions, constants and types under their plain names.
- `import "file" as name;` puts its functions and constants behind `name.`.
- Types are never behind an alias. A type name is used once in the whole program.
- Each file is loaded once. Imports cannot form a cycle.
- A file with no `pub` exports everything. A file with any `pub` exports only what is marked.
- A private name used from another file is a `LOAD` error.
- `std/...` paths are standard library modules.
- A program has one `main`, in the entry file.
