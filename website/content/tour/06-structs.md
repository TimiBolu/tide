# Structs

A struct groups several values under one name. This chapter covers declaring a struct, building and changing one, passing it to functions, attaching methods to it, and naming types with `type`.

## Declaring a struct

A struct declaration lists fields. Each field has a name and a type and ends with `;`. The declaration goes at the top of the file, outside any function.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let p = Point { x: 3, y: 4 };
    println(p.x);
    println(p.y);
}
```

```output
3
4
```

`struct Point { ... }` declares a new type named `Point`. `Point { x: 3, y: 4 }` is a struct literal: it builds one value of that type. `p.x` reads a field.

Fields can have different types.

```tide
struct Book {
    title: string;
    pages: i32;
    price: f64;
    in_print: bool;
}

fn main(): void {
    let book = Book { title: "Tides", pages: 320, price: 24.5, in_print: true };
    println(book.title, book.pages, book.price, book.in_print);
}
```

```output
Tides 320 24.5 true
```

## Struct literals

A literal names the fields. They can come in any order, and the last one may be followed by a comma.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let a = Point { x: 1, y: 2 };
    let b = Point { y: 2, x: 1 };
    let c = Point {
        x: 1,
        y: 2,
    };
    println(a.x, b.x, c.x);
}
```

```output
1 1 1
```

Each value has the type of its field. A float for an `i32` field is a `TYPE` error.

```tide reject TYPE
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let p = Point { x: 1.5, y: 2 };
}
```

A field the struct does not have is a `TYPE` error, and so is a field given twice.

```tide reject TYPE
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let p = Point { x: 1, z: 2 };
}
```

The fields are always named. `Point { 1, 2 }` is a `PARSE` error.

## The short form

When a variable has the same name as a field, the literal can name it once. `Point { x, y }` is short for `Point { x: x, y: y }`.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let x = 7;
    let y = 9;
    let p = Point { x, y };
    println(p.x, p.y);
}
```

```output
7 9
```

The two forms can be mixed in one literal: `Point { x, y: 0 }`.

## Reading fields

A field is read with a dot. A field read is an expression and can be used like any value of its type.

```tide
struct Rect {
    width: i32;
    height: i32;
}

fn main(): void {
    let r = Rect { width: 6, height: 4 };
    let area = r.width * r.height;
    println(area);
    if r.width > r.height {
        println("wide");
    }
    println("${r.width} by ${r.height}");
}
```

```output
24
wide
6 by 4
```

Reading a field the struct does not have is a `TYPE` error.

```tide reject TYPE
struct Rect {
    width: i32;
    height: i32;
}

fn main(): void {
    let r = Rect { width: 6, height: 4 };
    println(r.depth);
}
```

## Changing fields

A field of a `var` struct can be assigned. The compound assignments work on fields too.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    var p = Point { x: 1, y: 2 };
    p.x = 10;
    p.y += 5;
    println(p.x, p.y);
}
```

```output
10 7
```

A `let` struct is immutable all the way through. None of its fields can be assigned. This is `INV-2`: the variable at the root of the assignment must be mutable.

```tide reject INV-2
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let p = Point { x: 1, y: 2 };
    p.x = 10;
}
```

There is no way to mark one field as mutable or immutable. `let` or `var` on the variable decides for the whole value.

A `var` can also be given a whole new struct.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    var p = Point { x: 1, y: 2 };
    p = Point { x: 8, y: 9 };
    println(p.x, p.y);
}
```

```output
8 9
```

## Fields left out

A literal may leave fields out. A field that is left out is zero: `0` for a number, `false` for a `bool`, `""` for a string.

```tide
struct Account {
    owner: string;
    balance: i64;
    frozen: bool;
    rate: f64;
}

fn main(): void {
    let a = Account { owner: "ada" };
    println(a.owner, a.balance, a.frozen, a.rate);
    let blank = Account {};
    println(blank.owner.len, blank.balance);
}
```

```output
ada 0 false 0
0 0
```

`Account {}` leaves every field out, so every field is zero.

## Field defaults

A field can be declared with a default value. A literal that leaves the field out gets the default in place of zero.

```tide
struct Server {
    host: string = "localhost";
    port: i32 = 8080;
    secure: bool;
}

fn main(): void {
    let a = Server {};
    println(a.host, a.port, a.secure);

    let b = Server { port: 443, secure: true };
    println(b.host, b.port, b.secure);
}
```

```output
localhost 8080 false
localhost 443 true
```

`secure` has no default, so it is `false` when left out. A field that the literal does give takes the value given.

A default is an expression. It can use constants.

```tide
const BASE_PORT: i32 = 8000;

struct Server {
    port: i32 = BASE_PORT + 80;
    backup_port: i32 = BASE_PORT + 81;
}

fn main(): void {
    let s = Server {};
    println(s.port, s.backup_port);
}
```

```output
8080 8081
```

A default is checked where the struct is declared. It cannot use a local variable of the function that writes the literal, and it cannot use another field. Naming one is a `SCOPE` error.

```tide reject SCOPE
struct Point {
    x: i32;
    y: i32 = x;
}

fn main(): void {
    let p = Point { x: 1 };
}
```

## Structs are values

A struct variable holds the struct itself. Assigning it to another variable copies every field. After the copy the two are separate values.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let first = Point { x: 1, y: 2 };
    var second = first;
    second.x = 100;
    println(first.x, second.x);
}
```

```output
1 100
```

Changing `second` did not change `first`.

Two structs cannot be compared with `==`. Compare the fields that matter.

```tide reject TYPE
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let a = Point { x: 1, y: 2 };
    let b = Point { x: 1, y: 2 };
    println(a == b);
}
```

```tide
struct Point {
    x: i32;
    y: i32;
}

fn same(a: Point, b: Point): bool {
    return a.x == b.x && a.y == b.y;
}

fn main(): void {
    let a = Point { x: 1, y: 2 };
    let b = Point { x: 1, y: 2 };
    println(same(a, b));
}
```

```output
true
```

## Printing a struct

`println` and interpolation accept a whole struct. They write the type name and the fields. This is meant for looking at a value while you work on a program.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn main(): void {
    let p = Point { x: 3, y: 4 };
    println(p);
}
```

```output
Point{x = 3, y = 4}
```

For output that a user will read, print the fields the way you want them.

## Nested structs

A field can be another struct.

```tide
struct Point {
    x: i32;
    y: i32;
}

struct Line {
    from: Point;
    to: Point;
}

fn main(): void {
    let line = Line {
        from: Point { x: 0, y: 0 },
        to: Point { x: 3, y: 4 },
    };
    println(line.to.x, line.to.y);
}
```

```output
3 4
```

`line.to.x` reads the field `to` of `line`, and then the field `x` of that.

The inner struct is stored inside the outer one. It is not a link to a value somewhere else. Copying a `Line` copies both of its points.

A path of fields can be assigned, when the variable at its root is a `var`.

```tide
struct Point {
    x: i32;
    y: i32;
}

struct Line {
    from: Point;
    to: Point;
}

fn main(): void {
    let start = Point { x: 1, y: 1 };
    var line = Line { from: start, to: Point { x: 3, y: 4 } };
    line.to.x = 30;
    line.from = Point { x: 5, y: 5 };
    println(line.from.x, line.to.x);
    println(start.x);
}
```

```output
5 30
1
```

`from: start` copied `start` into the line. Replacing `line.from` later left `start` as it was.

A struct cannot hold itself, directly or through another struct. Such a value would have no end. It is a `TYPE` error.

```tide reject TYPE
struct Node {
    value: i32;
    next: Node;
}

fn main(): void {
}
```

## Structs as parameters

A struct passed by value is copied, like any argument. The parameter is immutable.

```tide
struct Rect {
    width: i32;
    height: i32;
}

fn area(r: Rect): i32 {
    return r.width * r.height;
}

fn main(): void {
    let r = Rect { width: 6, height: 4 };
    println(area(r));
    println(area(Rect { width: 2, height: 2 }));
}
```

```output
24
4
```

Assigning to a field of a by-value parameter is refused with `INV-2`.

```tide reject INV-2
struct Rect {
    width: i32;
    height: i32;
}

fn widen(r: Rect): void {
    r.width += 1;
}

fn main(): void {
    widen(Rect { width: 6, height: 4 });
}
```

## Returning a struct

A function can return a struct. The value is copied out to the caller. This is how a function makes a changed version of a struct.

```tide
struct Rect {
    width: i32;
    height: i32;
}

fn square(side: i32): Rect {
    return Rect { width: side, height: side };
}

fn widened(r: Rect, by: i32): Rect {
    return Rect { width: r.width + by, height: r.height };
}

fn main(): void {
    let a = square(3);
    let b = widened(a, 10);
    println(a.width, a.height);
    println(b.width, b.height);
}
```

```output
3 3
13 3
```

`a` is untouched. `widened` built a new `Rect` from it.

## Structs by reference

A `&Rect` parameter reads the caller's struct without copying it. The caller writes `&` at the call. [Functions](/docs/tour/functions) introduced references. Fields are read through one with the same dot.

```tide
struct Rect {
    width: i32;
    height: i32;
}

fn perimeter(r: &Rect): i32 {
    return 2 * (r.width + r.height);
}

fn main(): void {
    let r = Rect { width: 6, height: 4 };
    println(perimeter(&r));
}
```

```output
20
```

A `&mut Rect` parameter can assign the caller's fields. The caller writes `&mut`, and the variable is a `var`.

```tide
struct Rect {
    width: i32;
    height: i32;
}

fn widen(r: &mut Rect, by: i32): void {
    r.width += by;
}

fn main(): void {
    var r = Rect { width: 6, height: 4 };
    widen(&mut r, 10);
    println(r.width, r.height);
}
```

```output
16 4
```

A part of a struct can be borrowed. `&mut line.to` lends one field.

```tide
struct Point {
    x: i32;
    y: i32;
}

struct Line {
    from: Point;
    to: Point;
}

fn move_right(p: &mut Point, by: i32): void {
    p.x += by;
}

fn main(): void {
    var line = Line { from: Point { x: 0, y: 0 }, to: Point { x: 3, y: 4 } };
    move_right(&mut line.to, 7);
    println(line.to.x);
}
```

```output
10
```

| Parameter | Use it when |
| --- | --- |
| `r: Rect` | the struct is small, or the function wants its own copy |
| `r: &Rect` | the function only reads |
| `r: &mut Rect` | the function changes the caller's struct |

## Methods

A method is a function attached to a type. Methods are declared in an `impl` block that names the type.

```tide
struct Rect {
    width: i32;
    height: i32;
}

impl Rect {
    fn area(&self): i32 {
        return self.width * self.height;
    }
}

fn main(): void {
    let r = Rect { width: 6, height: 4 };
    println(r.area());
}
```

```output
24
```

The first parameter, `&self`, is the receiver. It stands for the value the method is called on. In `r.area()`, `self` is `r`. The fields are reached as `self.width`, never as `width` alone.

A method takes more parameters after the receiver.

```tide
struct Rect {
    width: i32;
    height: i32;
}

impl Rect {
    fn area(&self): i32 {
        return self.width * self.height;
    }

    fn fits(&self, w: i32, h: i32): bool {
        return w <= self.width && h <= self.height;
    }

    fn larger_than(&self, other: &Rect): bool {
        return self.area() > other.area();
    }
}

fn main(): void {
    let page = Rect { width: 210, height: 297 };
    let card = Rect { width: 85, height: 55 };
    println(page.fits(100, 100));
    println(card.fits(100, 100));
    println(page.larger_than(&card));
}
```

```output
true
false
true
```

A method calls another method of the same value through `self`: `self.area()`.

## The three receivers

The receiver is written in one of three ways. They are the three ways of passing an argument, applied to `self`.

| Receiver | The method gets | Use it when |
| --- | --- | --- |
| `&self` | the value, to read | the method only reads. This is the usual one |
| `&mut self` | the value, to change | the method assigns fields |
| `self` | a copy | the method wants its own copy |

At the call there is nothing extra to write. `r.area()` borrows `r` in whatever way the method asks.

## `&mut self`

A method that changes its value takes `&mut self`.

```tide
struct Counter {
    count: i32;
    step: i32 = 1;
}

impl Counter {
    fn tick(&mut self): void {
        self.count += self.step;
    }

    fn reset(&mut self): void {
        self.count = 0;
    }

    fn value(&self): i32 {
        return self.count;
    }
}

fn main(): void {
    var c = Counter { step: 5 };
    c.tick();
    c.tick();
    println(c.value());
    c.reset();
    println(c.value());
}
```

```output
10
0
```

A `&mut self` method needs a mutable value. Calling one on a `let` is refused with `INV-2`.

```tide reject INV-2
struct Counter {
    count: i32;
}

impl Counter {
    fn tick(&mut self): void {
        self.count += 1;
    }
}

fn main(): void {
    let c = Counter { count: 0 };
    c.tick();
}
```

A `&self` method cannot assign fields. Inside it `self` is immutable.

```tide reject INV-2
struct Counter {
    count: i32;
}

impl Counter {
    fn tick(&self): void {
        self.count += 1;
    }
}

fn main(): void {
}
```

## `self` by value

A method with a plain `self` receives a copy. It suits a method that returns a new value built from the old one.

```tide
struct Point {
    x: i32;
    y: i32;
}

impl Point {
    fn scaled(self, factor: i32): Point {
        return Point { x: self.x * factor, y: self.y * factor };
    }
}

fn main(): void {
    let p = Point { x: 2, y: 3 };
    let q = p.scaled(10);
    println(p.x, p.y);
    println(q.x, q.y);
}
```

```output
2 3
20 30
```

## Methods through references

A reference parameter can have methods called on it. A `&mut` parameter may call any method. A `&` parameter may call `&self` and `self` methods only.

```tide
struct Counter {
    count: i32;
}

impl Counter {
    fn tick(&mut self): void {
        self.count += 1;
    }

    fn value(&self): i32 {
        return self.count;
    }
}

fn tick_twice(c: &mut Counter): void {
    c.tick();
    c.tick();
}

fn report(c: &Counter): void {
    println("count is", c.value());
}

fn main(): void {
    var c = Counter { count: 0 };
    tick_twice(&mut c);
    report(&c);
}
```

```output
count is 2
```

Calling `c.tick()` inside `report` would be refused with `INV-2`, since `c` is a shared reference there.

The receiver of a method call counts as a borrow of the variable. A `&mut self` method cannot also be handed the same variable as an argument. That would be two writers at once, which is `INV-3`.

```tide reject INV-3
struct Counter {
    count: i32;
}

impl Counter {
    fn absorb(&mut self, other: &mut Counter): void {
        self.count += other.count;
        other.count = 0;
    }
}

fn main(): void {
    var c = Counter { count: 1 };
    c.absorb(&mut c);
}
```

## Methods without a receiver

A function in an `impl` block may have no receiver. It is not called with a dot. The compiler names every method `Type__method`, with two underscores, and a method without a receiver is called by that name.

```tide
struct Point {
    x: i32;
    y: i32;
}

impl Point {
    fn origin(): Point {
        return Point { x: 0, y: 0 };
    }

    fn sum(&self): i32 {
        return self.x + self.y;
    }
}

fn main(): void {
    let o = Point__origin();
    println(o.x, o.y);
    println(o.sum());
}
```

```output
0 0
0
```

An ordinary function, such as `fn origin(): Point`, does the same job with a plainer name.

## More about `impl`

A type may have several `impl` blocks. Their methods are gathered together. A method name is used once per type. A second method of the same name is a `TYPE` error.

```tide
struct Temperature {
    celsius: f64;
}

impl Temperature {
    fn fahrenheit(&self): f64 {
        return self.celsius * 1.8 + 32.0;
    }
}

impl Temperature {
    fn is_freezing(&self): bool {
        return self.celsius <= 0.0;
    }
}

fn main(): void {
    let t = Temperature { celsius: 22.5 };
    println(t.fahrenheit());
    println(t.is_freezing());
}
```

```output
72.5
false
```

Calling a method the type does not have is a `TYPE` error.

```tide reject TYPE
struct Temperature {
    celsius: f64;
}

fn main(): void {
    let t = Temperature { celsius: 22.5 };
    println(t.kelvin());
}
```

Methods add no hidden data to a struct. A `Temperature` is still one `f64`. A method is a function whose first argument is written before the dot.

## Embedding a struct

`use Base;` inside a struct embeds another struct. The fields and methods of the embedded struct are reached directly on the outer one.

```tide
struct Meta {
    env: string = "prod";
    version: i32 = 1;
}

impl Meta {
    fn tag(&self): string {
        return "${self.env}-v${self.version}";
    }
}

struct Service {
    use Meta;
    name: string;
    latency_ms: i32;
}

fn main(): void {
    var api = Service { name: "api", latency_ms: 3 };
    println(api.name, api.env, api.version);
    println(api.tag());

    api.env = "test";
    println(api.tag());

    let dev = Service { name: "worker", env: "dev" };
    println(dev.tag());
}
```

```output
api prod 1
prod-v1
test-v1
dev-v1
```

`api.env` is the `env` field of the embedded `Meta`. A literal of the outer struct may set embedded fields, as `dev` does, and the defaults of the embedded struct apply to the ones it leaves out.

A field or method declared on the outer struct hides an embedded one of the same name.

```tide
struct Meta {
    env: string = "prod";
}

impl Meta {
    fn kind(&self): string {
        return "meta";
    }
}

struct Service {
    use Meta;
    name: string;
}

impl Service {
    fn kind(&self): string {
        return "service";
    }
}

fn main(): void {
    let s = Service { name: "api" };
    println(s.kind());
}
```

```output
service
```

Embedding copies the shape of one struct into another. It does not make a `Service` usable where a `Meta` is expected. A struct cannot embed itself.

## A struct literal in a condition

In the condition of an `if` or `while`, a name followed by `{` is read as the start of the block, not as a struct literal. To write a struct literal there, put it in parentheses or in the arguments of a call.

```tide
struct Point {
    x: i32;
    y: i32;
}

fn is_origin(p: Point): bool {
    return p.x == 0 && p.y == 0;
}

fn main(): void {
    if is_origin(Point { x: 0, y: 0 }) {
        println("origin");
    }
    if (Point { x: 5, y: 0 }).x == 5 {
        println("five");
    }
}
```

```output
origin
five
```

## Type aliases

`type` gives a second name to an existing type.

```tide
type UserId = u64;
type Celsius = f64;

struct User {
    id: UserId;
    name: string;
}

fn warmer(t: Celsius, by: Celsius): Celsius {
    return t + by;
}

fn main(): void {
    let u = User { id: 42, name: "ada" };
    println(u.id, u.name);
    println(warmer(20.5, 1.25));
}
```

```output
42 ada
21.75
```

An alias is the same type as the one it names. It is not a new type. A `u64` can be used where a `UserId` is expected, and the other way round.

```tide
type UserId = u64;

fn show(id: UserId): void {
    println("user", id);
}

fn main(): void {
    let raw: u64 = 7;
    let id: UserId = raw;
    show(raw);
    show(id);
    println(id + raw);
}
```

```output
user 7
user 7
14
```

An alias documents what a value is for. It does not stop two aliases of one type from being mixed.

An alias can name a struct. Use the alias where a type is written. The literal uses the struct's own name.

```tide
struct Point {
    x: i32;
    y: i32;
}

type Position = Point;

fn show(p: Position): void {
    println(p.x, p.y);
}

fn main(): void {
    let home: Position = Point { x: 1, y: 2 };
    show(home);
}
```

```output
1 2
```

Aliases cannot refer to each other in a circle. That is a `TYPE` error.

```tide reject TYPE
type A = B;
type B = A;

fn main(): void {
}
```

## What goes in a struct

A struct holds values: numbers, booleans, strings, other structs, and the enums, unions and fixed arrays of later chapters. It cannot hold a reference. `&T` is a way to pass an argument and is not a field type. Later chapters name a few more things a struct cannot hold, and [The five invariants](/docs/tour/the-five-invariants) explains why.

## What to remember

- `struct Name { field: Type; ... }` declares a struct at the top of the file.
- `Name { field: value, ... }` builds one. `Name { field }` uses the variable of the same name.
- A field left out is its default, or zero when it has none.
- `value.field` reads. `value.field = x;` assigns, when `value` is a `var`.
- A struct is a value. Assigning or passing one copies it.
- Structs are not compared with `==`.
- `r: &Name` reads the caller's struct. `r: &mut Name` changes it.
- `impl Name { fn method(&self, ...): T { ... } }` declares methods, called as `value.method(...)`.
- `&self` reads, `&mut self` changes and needs a `var`, `self` is a copy.
- `use Base;` embeds the fields and methods of another struct.
- `type New = Old;` gives a type a second name. The two are the same type.
