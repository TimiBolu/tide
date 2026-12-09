# Enums, unions and match

An enum is a type with a fixed list of named values. A union is a type whose value is one of several named cases, each of which may carry data. `match` is the statement that looks at such a value and runs the code for the case it finds. This chapter covers all three.

## Enums

An `enum` declaration lists the values of the type. They are called variants. The declaration goes at the top of the file.

```tide
enum Color { Red, Green, Blue }

fn main(): void {
    let c = Color.Green;
    println(c);
}
```

```output
Green
```

`Color` is a new type. It has exactly three values. A value is written with the type name, a dot, and the variant name: `Color.Green`. Printing one prints the variant's name.

A longer enum is written one variant to a line. The last may be followed by a comma.

```tide
enum Weekday {
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
}

fn main(): void {
    let today = Weekday.Thursday;
    println("today is ${today}");
}
```

```output
today is Thursday
```

A variant the enum does not have is a `TYPE` error.

```tide reject TYPE
enum Color { Red, Green, Blue }

fn main(): void {
    let c = Color.Purple;
}
```

An enum has at least one variant, and each variant name is used once.

## Using an enum

An enum is a value like any other. It is stored in a variable, passed to a function, returned, and kept in a struct field.

```tide
enum Level { Low, Medium, High }

struct Alert {
    message: string;
    level: Level;
}

fn default_level(): Level {
    return Level.Medium;
}

fn main(): void {
    var level = default_level();
    println(level);
    level = Level.High;
    println(level);

    let alert = Alert { message: "disk full", level: Level.High };
    println(alert.message, alert.level);
}
```

```output
Medium
High
disk full High
```

Enums say what a value means. A function that takes a `Level` cannot be handed a number that stands for no level, and a reader does not have to remember what `2` meant.

## Comparing enums

`==` and `!=` compare two values of the same enum.

```tide
enum Level { Low, Medium, High }

fn main(): void {
    let level = Level.High;
    println(level == Level.High);
    println(level != Level.Low);
    if level == Level.High {
        println("act now");
    }
}
```

```output
true
true
act now
```

Both sides are the same enum type. An enum is not a number, and comparing one with a number is a `TYPE` error. So is comparing values of two different enums.

```tide reject TYPE
enum Level { Low, Medium, High }

fn main(): void {
    let level = Level.Low;
    println(level == 0);
}
```

Enums are not ordered. `<` and `>` do not apply to them.

## `match` on an enum

`match` takes a value, called the subject, and a list of arms. Each arm starts with `case` and a pattern, and has a block. The arm whose pattern fits the subject runs.

For an enum, a pattern is a variant name. It is written bare, without the type name.

```tide
enum Light { Red, Amber, Green }

fn main(): void {
    let light = Light.Amber;
    match light {
        case Red {
            println("stop");
        }
        case Amber {
            println("wait");
        }
        case Green {
            println("go");
        }
    }
}
```

```output
wait
```

One arm runs and then the `match` is over. Control does not fall from one arm into the next, and there is no `break` to write.

## A match covers every case

A `match` on an enum must say what happens for every variant. Leave one out and the compiler refuses the program. This is `INV-5`, and the message names the variants that are missing.

```tide reject INV-5
enum Light { Red, Amber, Green }

fn main(): void {
    let light = Light.Amber;
    match light {
        case Red {
            println("stop");
        }
        case Green {
            println("go");
        }
    }
}
```

This rule earns its keep when a program grows. Add a variant to an enum, and the compiler points at every `match` that has not yet been told what to do with it.

Naming the same variant in two arms is refused as well.

```tide reject INV-5
enum Light { Red, Amber, Green }

fn main(): void {
    let light = Light.Red;
    match light {
        case Red { println("stop"); }
        case Red { println("halt"); }
        case Amber { println("wait"); }
        case Green { println("go"); }
    }
}
```

## `default`

A `default` arm runs when no other arm fits. With it, the `match` covers every case without naming each one.

```tide
enum Weekday { Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday }

fn main(): void {
    let day = Weekday.Wednesday;
    match day {
        case Saturday {
            println("weekend");
        }
        case Sunday {
            println("weekend");
        }
        default {
            println("working day");
        }
    }
}
```

```output
working day
```

`default` gives up the check of the last section. A new variant added later falls into `default` without a word from the compiler. List the variants when each one deserves a decision. Use `default` when the rest really are all alike.

## Several patterns in one arm

An arm can list several patterns with `|` between them. It runs when any of them fits.

```tide
enum Weekday { Monday, Tuesday, Wednesday, Thursday, Friday, Saturday, Sunday }

fn is_weekend(day: Weekday): bool {
    match day {
        case Saturday | Sunday {
            return true;
        }
        case Monday | Tuesday | Wednesday | Thursday | Friday {
            return false;
        }
    }
}

fn main(): void {
    println(is_weekend(Weekday.Sunday));
    println(is_weekend(Weekday.Monday));
}
```

```output
true
false
```

Every arm of this `match` returns, and the `match` covers every variant. The compiler therefore knows that `is_weekend` returns on every path. No `return` is needed after the `match`.

## `match` on numbers

The subject of a `match` can be a primitive value. The patterns are then literals. For an integer, a pattern is an integer literal, which may be negative.

```tide
fn describe(n: i32): void {
    match n {
        case 0 {
            println("zero");
        }
        case 1 {
            println("one");
        }
        case -1 {
            println("minus one");
        }
        case 2 | 3 | 5 | 7 {
            println("a small prime");
        }
        default {
            println("something else");
        }
    }
}

fn main(): void {
    describe(0);
    describe(-1);
    describe(5);
    describe(100);
}
```

```output
zero
minus one
a small prime
something else
```

No list of literals can cover every integer, so a `match` on a number needs a `default` arm. Without one it is refused with `INV-5`.

```tide reject INV-5
fn main(): void {
    let n = 1;
    match n {
        case 0 { println("zero"); }
        case 1 { println("one"); }
    }
}
```

A pattern is a literal. It is not a variable, a constant, a range or a calculation. For those tests use a guard, described below, or `if`.

A pattern has the type of the subject. A string pattern for an integer subject is a `TYPE` error.

## `match` on characters, strings and booleans

A `u8` subject takes character literals as patterns.

```tide
fn kind(byte: u8): string {
    match byte {
        case 'a' | 'e' | 'i' | 'o' | 'u' {
            return "vowel";
        }
        case ' ' {
            return "space";
        }
        default {
            return "other";
        }
    }
}

fn main(): void {
    println(kind('e'));
    println(kind(' '));
    println(kind('x'));
}
```

```output
vowel
space
other
```

A `string` subject takes string literals. The whole string must be equal to the pattern.

```tide
fn run(command: string): void {
    match command {
        case "start" {
            println("starting");
        }
        case "stop" | "quit" {
            println("stopping");
        }
        default {
            println("unknown command: ${command}");
        }
    }
}

fn main(): void {
    run("start");
    run("quit");
    run("dance");
}
```

```output
starting
stopping
unknown command: dance
```

A `bool` has two values. A `match` with a `true` arm and a `false` arm covers both and needs no `default`. It is the one match on a primitive that can do without.

```tide
fn main(): void {
    let ready = true;
    match ready {
        case true {
            println("ready");
        }
        case false {
            println("not ready");
        }
    }
}
```

```output
ready
```

| Subject | Patterns | Needs `default` |
| --- | --- | --- |
| an enum | variant names | when a variant is not named |
| a union | variant names, with or without a binding | when a variant is not named |
| an integer | `42`, `-1`, `0xFF` | always |
| a `u8` | `'a'` or an integer | always |
| a `string` | `"text"` or a raw string | always |
| a `bool` | `true`, `false` | when one of the two is missing |

A float is not matched on. Compare floats with `if`.

## Guards

An arm can carry a guard: `if` and a condition after the pattern. The arm is taken only when the pattern fits and the guard is `true`. Otherwise the `match` moves on to the next arm.

```tide
fn describe(n: i32, strict: bool): void {
    match n {
        case 0 if strict {
            println("zero is not allowed");
        }
        case 0 {
            println("zero");
        }
        default {
            println("not zero");
        }
    }
}

fn main(): void {
    describe(0, true);
    describe(0, false);
    describe(4, true);
}
```

```output
zero is not allowed
zero
not zero
```

Arms are tried from the top. The first arm that fits, guard included, is the one that runs. Put the guarded arm above the plain arm for the same pattern.

A guarded arm may not be taken even when its pattern fits. So it does not count toward covering every case. This `match` names all three variants and is still refused, because the only arm for `Amber` has a guard.

```tide reject INV-5
enum Light { Red, Amber, Green }

fn main(): void {
    let light = Light.Amber;
    let late = true;
    match light {
        case Red { println("stop"); }
        case Amber if late { println("hurry"); }
        case Green { println("go"); }
    }
}
```

Add a plain `case Amber` arm after it, or a `default`.

## Unions

An enum value is a name and nothing more. Often a case needs data with it: a circle has a radius, a rectangle has two sides, and an empty shape has nothing. A `union` is a type for that.

```tide
struct Size {
    w: f64;
    h: f64;
}

union Shape {
    Circle: f64;
    Rect: Size;
    Empty;
}

fn main(): void {
    let a = Shape.Circle(1.5);
    let b = Shape.Rect(Size { w: 2.0, h: 4.5 });
    let c = Shape.Empty;
    println("three shapes");
}
```

```output
three shapes
```

Each line of the declaration is a variant and ends with `;`. A variant has a name. After a colon it may have one payload type. `Circle` carries an `f64`, `Rect` carries a `Size`, and `Empty` carries nothing.

A value of type `Shape` is exactly one of the three at any time. It records which one it is, and it holds that variant's payload.

A variant with a payload is built like a call: `Shape.Circle(1.5)`. A variant without one is written like an enum value: `Shape.Empty`.

A payload is one value. A variant that needs several values carries a struct, as `Rect` does.

## Building union values

The payload has the declared type. `Shape.Circle(2)` gives an integer where an `f64` is expected and is a `TYPE` error.

```tide reject TYPE
union Shape {
    Circle: f64;
    Empty;
}

fn main(): void {
    let s = Shape.Circle(2);
}
```

Leaving the payload off a variant that has one, or giving one to a variant that has none, is a `TYPE` error too.

```tide reject TYPE
union Shape {
    Circle: f64;
    Empty;
}

fn main(): void {
    let s = Shape.Circle;
}
```

## Reading a union with `match`

The payload of a union cannot be read with a dot. There is no `shape.Circle`. A program first has to find out which variant it holds, and `match` is how.

A pattern for a union is a variant name. After it, in parentheses, comes a name for the payload. This is a binding. Inside the arm's block the binding holds the payload.

```tide
struct Size {
    w: f64;
    h: f64;
}

union Shape {
    Circle: f64;
    Rect: Size;
    Empty;
}

fn describe(shape: Shape): void {
    match shape {
        case Circle(radius) {
            println("a circle of radius", radius);
        }
        case Rect(size) {
            println("a rectangle", size.w, "by", size.h);
        }
        case Empty {
            println("nothing");
        }
    }
}

fn main(): void {
    describe(Shape.Circle(1.5));
    describe(Shape.Rect(Size { w: 2.0, h: 4.5 }));
    describe(Shape.Empty);
}
```

```output
a circle of radius 1.5
a rectangle 2 by 4.5
nothing
```

In the `Circle` arm, `radius` is an `f64`. In the `Rect` arm, `size` is a `Size`. Each binding exists only inside its own arm. There is no arm in which the program could read a radius from a rectangle.

This is the reason unions are read through `match`: the payload is in reach only where the variant is known.

A dot does not reach a payload. It is a `TYPE` error.

```tide reject TYPE
union Shape {
    Circle: f64;
    Empty;
}

fn main(): void {
    let s = Shape.Circle(1.5);
    println(s.Circle);
}
```

## Exhaustiveness for unions

A `match` on a union covers every variant, as for an enum. A missing variant is refused with `INV-5`.

```tide reject INV-5
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn main(): void {
    let s = Shape.Circle(1.5);
    match s {
        case Circle(r) { println(r); }
        case Empty { println("nothing"); }
    }
}
```

`default` covers the variants that are not named.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn main(): void {
    let s = Shape.Square(2.5);
    match s {
        case Circle(r) {
            println("circle", r);
        }
        default {
            println("not a circle");
        }
    }
}
```

```output
not a circle
```

## Ignoring a payload

When an arm does not need the payload, write `_` for the binding, or leave the parentheses off.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn name(shape: Shape): string {
    match shape {
        case Circle(_) {
            return "circle";
        }
        case Square {
            return "square";
        }
        case Empty {
            return "empty";
        }
    }
}

fn main(): void {
    println(name(Shape.Circle(1.5)));
    println(name(Shape.Square(2.5)));
    println(name(Shape.Empty));
}
```

```output
circle
square
empty
```

A variant without a payload has nothing to bind. `case Empty(x)` is a `TYPE` error.

## Bindings are immutable

A binding is a copy of the payload, and it cannot be assigned. This is `INV-2`.

```tide reject INV-2
union Shape {
    Circle: f64;
    Empty;
}

fn main(): void {
    let s = Shape.Circle(1.5);
    match s {
        case Circle(r) {
            r = 2.5;
        }
        case Empty {
        }
    }
}
```

To change a union, assign a whole new value to the variable that holds it.

```tide
union Shape {
    Circle: f64;
    Empty;
}

fn show(s: Shape): void {
    match s {
        case Circle(r) { println("circle", r); }
        case Empty { println("empty"); }
    }
}

fn main(): void {
    var s = Shape.Circle(1.5);
    show(s);
    match s {
        case Circle(r) {
            s = Shape.Circle(r * 2.0);
        }
        case Empty {
        }
    }
    show(s);
    s = Shape.Empty;
    show(s);
}
```

```output
circle 1.5
circle 3
empty
```

## Guards and `|` on unions

A guard can test the binding of its arm.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn describe(shape: Shape): string {
    match shape {
        case Circle(r) if r > 100.0 {
            return "big circle";
        }
        case Circle(r) {
            return "circle ${r}";
        }
        case Square(_) | Empty {
            return "other";
        }
    }
}

fn main(): void {
    println(describe(Shape.Circle(250.5)));
    println(describe(Shape.Circle(2.5)));
    println(describe(Shape.Square(1.5)));
    println(describe(Shape.Empty));
}
```

```output
big circle
circle 2.5
other
other
```

The first arm takes large circles. A circle that fails the guard goes on to the second arm, which has no guard and so covers `Circle`. The third arm joins two variants with `|`.

Patterns joined with `|` can share a binding when their payloads have the same type.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn size(shape: Shape): f64 {
    match shape {
        case Circle(n) | Square(n) {
            return n;
        }
        case Empty {
            return 0.0;
        }
    }
}

fn main(): void {
    println(size(Shape.Circle(1.5)));
    println(size(Shape.Square(2.5)));
}
```

```output
1.5
2.5
```

## Unions in functions and structs

A union is a value. It is copied when assigned or passed, kept in struct fields, and passed by reference like a struct. A `&Shape` or `&mut Shape` parameter can be the subject of a `match`.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

struct Item {
    name: string;
    shape: Shape;
}

fn area(shape: &Shape): f64 {
    match shape {
        case Circle(r) {
            return 3.0 * r * r;
        }
        case Square(side) {
            return side * side;
        }
        case Empty {
            return 0.0;
        }
    }
}

fn clear(shape: &mut Shape): void {
    shape = Shape.Empty;
}

fn main(): void {
    var item = Item { name: "tile", shape: Shape.Square(2.5) };
    println(item.name, area(&item.shape));
    clear(&mut item.shape);
    println(item.name, area(&item.shape));
}
```

```output
tile 6.25
tile 0
```

A struct literal must give a union field a value. A number left out is zero, but a `Shape` has no zero to fall back on. Leaving it out is refused with `INV-5`.

```tide reject INV-5
union Shape {
    Circle: f64;
    Empty;
}

struct Item {
    name: string;
    shape: Shape;
}

fn main(): void {
    let item = Item { name: "tile" };
}
```

Unions are not compared with `==`. Use `match` to find out what a union holds.

A union cannot hold itself as a payload, directly or through a struct. Like a struct that holds itself, it would have no end.

## A shorter way to build a variant

Inside a function whose return type is a union, a variant that has a payload can be built by its bare name. `Circle(1.5)` there means `Shape.Circle(1.5)`.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn make(kind: string, size: f64): Shape {
    if kind == "circle" {
        return Circle(size);
    }
    if kind == "square" {
        return Square(size);
    }
    return Shape.Empty;
}

fn main(): void {
    match make("square", 2.5) {
        case Circle(r) { println("circle", r); }
        case Square(s) { println("square", s); }
        case Empty { println("empty"); }
    }
}
```

```output
square 2.5
```

The short form looks only at the return type of the function it is written in. It does not cover variants without a payload, which are still written in full: `Shape.Empty`. In a `void` function such as `main` there is no union return type, so the full form is needed there too.

```tide reject SCOPE
union Shape {
    Circle: f64;
    Empty;
}

fn main(): void {
    let s = Circle(1.5);
}
```

The next chapter, [Option and Result](/docs/tour/option-and-result), uses the short form all the time.

## `match` as an expression

So far `match` has been a statement: each arm is a block of statements. `match` can also be an expression that gives a value. Each arm is then a pattern, `=>`, and one expression. The value of the arm that fits is the value of the `match`.

```tide
fn main(): void {
    let status = 404;
    let label = match status {
        case 200 | 201 | 204 => "ok",
        case 404 => "missing",
        default => "other"
    };
    println(label);
}
```

```output
missing
```

Arms are separated by `,`. A `;` works as well, and the separator after the last arm is optional. The whole `let` statement still ends with its own `;` after the closing brace.

Every arm has the same type. A `match` that gives a string in one arm and a number in another is a `TYPE` error.

```tide reject TYPE
fn main(): void {
    let n = 1;
    let label = match n {
        case 0 => "zero",
        default => 1
    };
}
```

A match expression follows the rules of the statement. It must cover every case, patterns can be joined with `|`, and an arm can have a guard.

```tide
enum Level { Low, Medium, High }

fn weight(level: Level): i32 {
    return match level {
        case Low => 1,
        case Medium => 5,
        case High => 20
    };
}

fn main(): void {
    println(weight(Level.Low), weight(Level.High));

    let score = 72;
    let passed = true;
    let note = match score {
        case 100 => "perfect",
        case 72 if passed => "a pass at 72",
        default => "a score"
    };
    println(note);
}
```

```output
1 20
a pass at 72
```

On a union, the arms can use their bindings.

```tide
union Shape {
    Circle: f64;
    Square: f64;
    Empty;
}

fn main(): void {
    let shape = Shape.Square(2.5);
    let area: f64 = match shape {
        case Circle(r) => 3.0 * r * r,
        case Square(side) => side * side,
        case Empty => 0.0
    };
    println(area);

    let name = match shape {
        case Circle(_) => "circle",
        case Square(_) => "square",
        case Empty => "empty"
    };
    println("a ${name} of area ${area}");
}
```

```output
6.25
a square of area 6.25
```

A match expression can stand wherever an expression can: on the right of a `let`, after `return`, as an argument, inside arithmetic, and as a condition.

```tide
fn main(): void {
    let day = 6;
    let hours = 8 + match day {
        case 6 | 7 => -8,
        default => 0
    };
    println(hours);

    if match day { case 6 | 7 => true, default => false } {
        println("weekend");
    }
}
```

```output
0
weekend
```

Use the statement form when the arms do things. Use the expression form when the arms only pick a value.

## Putting it together

This program models the steps of a small drawing robot. A union holds the commands, an enum holds the pen state, and `match` reads them.

```tide
enum Pen { Up, Down }

union Command {
    Move: i32;
    Turn: i32;
    SetPen: Pen;
    Home;
}

struct Robot {
    position: i32;
    heading: i32;
    pen: Pen;
    drawn: i32;
}

fn apply(robot: &mut Robot, command: Command): void {
    match command {
        case Move(steps) {
            robot.position += steps;
            if robot.pen == Pen.Down {
                robot.drawn += steps;
            }
        }
        case Turn(degrees) {
            robot.heading = (robot.heading + degrees) % 360;
        }
        case SetPen(pen) {
            robot.pen = pen;
        }
        case Home {
            robot.position = 0;
            robot.heading = 0;
        }
    }
}

fn describe(command: Command): string {
    return match command {
        case Move(steps) if steps > 50 => "a long move",
        case Move(_) => "a move",
        case Turn(_) => "a turn",
        case SetPen(_) => "a pen change",
        case Home => "going home"
    };
}

fn main(): void {
    var robot = Robot { position: 0, heading: 0, pen: Pen.Up, drawn: 0 };

    apply(&mut robot, Command.Move(10));
    apply(&mut robot, Command.SetPen(Pen.Down));
    apply(&mut robot, Command.Move(60));
    apply(&mut robot, Command.Turn(450));
    println(robot.position, robot.heading, robot.pen, robot.drawn);

    apply(&mut robot, Command.Home);
    println(robot.position, robot.heading);

    println(describe(Command.Move(60)));
    println(describe(Command.Home));
}
```

```output
70 90 Down 60
0 0
a long move
going home
```

## When the compiler says no

| Code | Refused |
| --- | --- |
| `INV-5` | a `match` that misses a variant and has no `default` |
| `INV-5` | a `match` on a number, a byte or a string with no `default` |
| `INV-5` | the same variant or literal in two unguarded arms |
| `INV-5` | a struct literal that leaves out a field of a union type such as `Shape` |
| `INV-2` | assigning to a binding |
| `TYPE` | a variant that does not exist, a payload of the wrong type, a payload missing or not wanted |
| `TYPE` | a pattern that is not of the subject's type, a guard that is not a `bool` |
| `TYPE` | arms of a match expression with different types |
| `TYPE` | `==` on unions, or between an enum and anything but the same enum |

## What to remember

- `enum Name { A, B, C }` declares a type with a fixed list of values, written `Name.A`.
- Enums compare with `==` and `!=`.
- `union Name { A: T; B; }` declares a type whose value is one variant, with at most one payload each.
- `Name.A(value)` builds a variant with a payload. `Name.B` builds one without.
- `match subject { case Pattern { ... } ... }` runs the first arm that fits. Nothing falls through.
- Patterns: variant names for enums and unions, literals for integers, bytes, strings and booleans.
- `case A(x)` binds the payload to `x` inside the arm. `x` is immutable. `case A(_)` and `case A` ignore it.
- `match` is the only way to read a union's payload.
- `case A | B` fits either. `case A(x) if cond` also needs the guard to be `true`.
- A `match` covers every case. Name every variant, or add `default`. A guarded arm does not count.
- A match on a number, byte or string always needs `default`.
- `match subject { case P => expr, ... }` is an expression. All arms have one type.
- Inside a function that returns a union, `A(value)` is short for `Name.A(value)`.
