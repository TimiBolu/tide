# Values and variables

This chapter covers the values a program works with: numbers, booleans and strings. It shows how to name them, how to change them, how to compute with them, and how to turn one kind of number into another.

## A name for a value

`let` gives a value a name.

```tide
fn main(): void {
    let age = 30;
    println(age);
}
```

```output
30
```

`let age = 30;` reads: the name `age` stands for the value `30`. Every variable is given a value where it is declared. There is no way to declare one and fill it in later.

`println` takes any number of arguments. It prints them with a space between each.

```tide
fn main(): void {
    let width = 4;
    let height = 3;
    println(width, height);
    println("area", width * height);
}
```

```output
4 3
area 12
```

`print` does the same and does not end the line.

```tide
fn main(): void {
    print("one");
    print("two", "three");
    println();
    println("four");
}
```

```output
onetwo three
four
```

## `let` does not change

A `let` variable keeps its first value for as long as it lives. The compiler refuses a program that assigns to it. The error code is `INV-2`, the second of Tide's five invariants: a binding is immutable unless it is declared mutable.

```tide reject INV-2
fn main(): void {
    let age = 30;
    age = 31;
}
```

## `var` can change

`var` declares a variable that can be assigned again.

```tide
fn main(): void {
    var count = 0;
    println(count);
    count = 5;
    println(count);
    count = count + 1;
    println(count);
}
```

```output
0
5
6
```

Use `let` unless the value has to change. A reader who sees `let` knows the value is the same on every later line.

## Every value has a type

A type says what kind of value a thing is. `30` is an integer. `"tide"` is a string. `true` is a boolean. The compiler works out the type of a variable from the value it is given.

```tide
fn main(): void {
    let count = 30;
    let ratio = 2.5;
    let ready = true;
    let name = "tide";
    println(count, ratio, ready, name);
}
```

```output
30 2.5 true tide
```

Here `count` is an `i32`, `ratio` is an `f64`, `ready` is a `bool` and `name` is a `string`. The next sections say what those names mean.

## Writing the type

The type can be written after the name, with a colon.

```tide
fn main(): void {
    let count: i32 = 30;
    let ratio: f64 = 2.5;
    let ready: bool = true;
    let name: string = "tide";
    println(count, ratio, ready, name);
}
```

```output
30 2.5 true tide
```

This program means the same as the one before it. Write the type when you want a type other than the one the compiler would pick, or when it helps the reader.

The value must have the type that is written. An integer is not a float, so this is refused with a `TYPE` error.

```tide reject TYPE
fn main(): void {
    let ratio: f64 = 2;
}
```

Write `2.0` for the float.

## Integer types

An integer is a whole number. Tide has nine integer types. They differ in how many bits they use and in whether they can be negative.

| Type | Bits | Smallest | Largest |
| --- | --- | --- | --- |
| `i8` | 8 | -128 | 127 |
| `i16` | 16 | -32,768 | 32,767 |
| `i32` | 32 | -2,147,483,648 | 2,147,483,647 |
| `i64` | 64 | about -9.2 quintillion | about 9.2 quintillion |
| `u8` | 8 | 0 | 255 |
| `u16` | 16 | 0 | 65,535 |
| `u32` | 32 | 0 | 4,294,967,295 |
| `u64` | 64 | 0 | about 18.4 quintillion |
| `int` | the machine's word size | | |

The `i` types are signed: they hold negative numbers. The `u` types are unsigned: they start at zero. `int` is a signed integer as wide as the machine's word, which is 64 bits on today's desktops and servers.

A whole number written in a program is an `i32` unless the place it is written expects another integer type.

```tide
fn main(): void {
    let a = 100;
    let b: i64 = 100;
    let c: u8 = 100;
    let d: i8 = -100;
    let e: u16 = 65535;
    let f: u32 = 4000000000;
    let g: i64 = 9000000000000;
    let h: int = 7;
    println(a, b, c, d, e, f, g, h);
}
```

```output
100 100 100 -100 65535 4000000000 9000000000000 7
```

`a` is an `i32` because nothing says otherwise. The other literals take the type written on the variable.

Pick `i32` for ordinary counting. Pick `i64` when the numbers may pass two billion. Pick `u8` for a byte. Keep each value inside the range of its type.

## Integer literals

An integer can be written in decimal, in hexadecimal with `0x`, or in binary with `0b`. An underscore between digits is ignored. It is there to make long numbers readable.

```tide
fn main(): void {
    println(255);
    println(0xFF);
    println(0b1111_1111);
    println(1_000_000);
}
```

```output
255
255
255
1000000
```

A literal has no sign of its own. `-5` is the operator `-` applied to the literal `5`.

## Floating-point types

A float is a number with a fractional part. There are two float types.

| Type | Bits |
| --- | --- |
| `f32` | 32 |
| `f64` | 64 |

A float literal has digits, a point, and at least one digit after the point. It is an `f64` unless the place it is written expects an `f32`.

```tide
fn main(): void {
    let ratio = 1.5;
    let half: f32 = 0.5;
    let negative = -2.75;
    println(ratio, half, negative);
}
```

```output
1.5 0.5 -2.75
```

`1.` and `.5` are not float literals. Write `1.0` and `0.5`. There is no exponent form such as `1e9`.

A float with no fractional part prints without a point.

```tide
fn main(): void {
    let whole = 2.0;
    println(whole);
}
```

```output
2
```

## Booleans

A `bool` is `true` or `false`.

```tide
fn main(): void {
    let open = true;
    let closed = false;
    println(open, closed);
}
```

```output
true false
```

## Strings and characters

A `string` is text between double quotes. Chapter 5, [Strings](/docs/tour/strings), covers strings in full.

```tide
fn main(): void {
    let greeting = "Hello";
    let name = "Ada";
    println(greeting, name);
}
```

```output
Hello Ada
```

A character between single quotes is a `u8`: the number of that byte. It is a number and prints as one.

```tide
fn main(): void {
    let letter = 'a';
    println(letter);
}
```

```output
97
```

## Arithmetic

The arithmetic operators are `+`, `-`, `*`, `/` and `%`.

```tide
fn main(): void {
    let a = 17;
    let b = 5;
    println(a + b);
    println(a - b);
    println(a * b);
    println(a / b);
    println(a % b);
}
```

```output
22
12
85
3
2
```

Dividing two integers gives an integer. The fractional part is dropped. `%` gives the remainder.

With a negative number, division drops the fraction toward zero, and the remainder has the sign of the left side.

```tide
fn main(): void {
    let a = -17;
    let b = 5;
    println(a / b);
    println(a % b);
}
```

```output
-3
-2
```

Floats divide as floats.

```tide
fn main(): void {
    let distance = 7.5;
    let time = 2.0;
    println(distance / time);
    println(distance * time);
    println(distance - time);
}
```

```output
3.75
15
5.5
```

`%` works on integers only.

Unary `-` negates a number.

```tide
fn main(): void {
    let depth = 40;
    println(-depth);
}
```

```output
-40
```

## Precedence and parentheses

`*`, `/` and `%` are done before `+` and `-`. Operators of the same level are done left to right. Parentheses group.

```tide
fn main(): void {
    println(1 + 2 * 3);
    println((1 + 2) * 3);
    println(20 - 5 - 3);
    println(20 - (5 - 3));
}
```

```output
7
9
12
18
```

## Both sides have the same type

Tide does not convert a number from one type to another on its own. Both sides of an operator must have the same type. An `i32` plus an `i64` is refused.

```tide reject TYPE
fn main(): void {
    let small = 5;
    let large: i64 = 7;
    println(small + large);
}
```

The same rule holds between an integer and a float.

```tide reject TYPE
fn main(): void {
    let count = 3;
    let price = 2.5;
    println(count * price);
}
```

A literal takes the type of the other side, so `large + 1` is fine when `large` is an `i64`.

```tide
fn main(): void {
    let large: i64 = 7;
    println(large + 1);
}
```

```output
8
```

## Converting with `as`

`as` converts a number to another numeric type. Write the value, then `as`, then the type.

```tide
fn main(): void {
    let small = 5;
    let large: i64 = 7;
    println(small as i64 + large);
}
```

```output
12
```

`as` binds tighter than the arithmetic operators. `small as i64 + large` converts `small` and then adds.

An integer becomes a float with the same value.

```tide
fn main(): void {
    let count = 3;
    let price = 2.5;
    println(count as f64 * price);
}
```

```output
7.5
```

A float becomes an integer by dropping its fractional part.

```tide
fn main(): void {
    let reading = 3.75;
    let below = -3.75;
    println(reading as i32);
    println(below as i32);
}
```

```output
3
-3
```

A character is a `u8`, so `as` turns it into any other integer type.

```tide
fn main(): void {
    let letter = 'a';
    let code = letter as i32;
    println(code + 1);
}
```

```output
98
```

`as` works between numeric types. A `bool` is not a number, and converting one is a `TYPE` error.

```tide reject TYPE
fn main(): void {
    let ready = true;
    println(ready as i32);
}
```

## Changing a variable in place

`count = count + 1` can be written `count += 1`. Each arithmetic operator has this form.

```tide
fn main(): void {
    var n = 10;
    n += 5;
    println(n);
    n -= 3;
    println(n);
    n *= 2;
    println(n);
    n /= 4;
    println(n);
    n %= 4;
    println(n);
}
```

```output
15
12
24
6
2
```

| Statement | Same as | Works on |
| --- | --- | --- |
| `x += y;` | `x = x + y;` | numbers |
| `x -= y;` | `x = x - y;` | numbers |
| `x *= y;` | `x = x * y;` | numbers |
| `x /= y;` | `x = x / y;` | numbers |
| `x %= y;` | `x = x % y;` | integers |

There is no `++` and no `--`. Write `n += 1`.

## Comparison

A comparison gives a `bool`.

```tide
fn main(): void {
    let a = 3;
    let b = 8;
    println(a == b);
    println(a != b);
    println(a < b);
    println(a <= b);
    println(a > b);
    println(a >= b);
}
```

```output
false
true
true
true
false
false
```

| Operator | Meaning | Takes |
| --- | --- | --- |
| `==` | equal | two numbers, two booleans or two strings |
| `!=` | not equal | the same |
| `<` | less than | two numbers |
| `<=` | less than or equal | two numbers |
| `>` | greater than | two numbers |
| `>=` | greater than or equal | two numbers |

Both sides have the same type, as with arithmetic. Strings and booleans can be tested for equality. They cannot be ordered with `<`.

```tide
fn main(): void {
    let name = "ada";
    let ready = true;
    println(name == "ada");
    println(name != "bob");
    println(ready == false);
    println(2.5 < 3.5);
}
```

```output
true
true
false
true
```

## Logical operators

`&&` is "and". `||` is "or". `!` is "not". They take `bool` values and give a `bool`.

```tide
fn main(): void {
    let age = 25;
    let member = false;
    println(age >= 18 && age < 65);
    println(member || age > 60);
    println(!member);
}
```

```output
true
false
true
```

| Expression | Is `true` when |
| --- | --- |
| `a && b` | both are `true` |
| `a \|\| b` | at least one is `true` |
| `!a` | `a` is `false` |

Comparison is done before `&&`, and `&&` before `||`. So `a < b && c < d || e` reads as `((a < b) && (c < d)) || e`.

The right side of `&&` is not evaluated when the left side is `false`. The right side of `||` is not evaluated when the left side is `true`.

These operators take booleans only. A number is not a condition.

```tide reject TYPE
fn main(): void {
    let count = 1;
    println(count && true);
}
```

## Bit operators

Integers also have operators that work on their bits.

```tide
fn main(): void {
    let a = 0b1100;
    let b = 0b1010;
    println(a & b);
    println(a | b);
    println(a ^ b);
    println(~a);
    println(a << 2);
    println(a >> 2);
}
```

```output
8
14
6
-13
48
3
```

| Operator | Meaning |
| --- | --- |
| `a & b` | bits set in both |
| `a \| b` | bits set in either |
| `a ^ b` | bits set in one and not the other |
| `~a` | every bit flipped |
| `a << n` | bits moved left `n` places |
| `a >> n` | bits moved right `n` places |

Each has an assigning form: `&=`, `|=`, `^=`, `<<=` and `>>=`.

```tide
fn main(): void {
    var flags = 0;
    flags |= 0b0001;
    flags |= 0b0100;
    println(flags);
    flags &= 0b0100;
    println(flags);
    flags <<= 1;
    println(flags);
}
```

```output
5
4
8
```

## All the operators, in order

This table lists the binary operators from the one done last to the one done first. Operators on the same row are done left to right.

| Level | Operators |
| --- | --- |
| 1 | `??` (chapter 8) |
| 2 | `\|\|` |
| 3 | `&&` |
| 4 | `\|` |
| 5 | `^` |
| 6 | `&` |
| 7 | `==` `!=` |
| 8 | `<` `<=` `>` `>=` |
| 9 | `<<` `>>` |
| 10 | `+` `-` |
| 11 | `*` `/` `%` |
| 12 | `as` |
| 13 | unary `-` `!` `~` |

When in doubt, use parentheses.

## Constants

A `const` is a name for a value that is fixed for the whole program. It is declared outside any function. It needs both a type and a value.

```tide
const MAX_USERS: i32 = 64;
const RATE: f64 = 0.25;
const APP_NAME: string = "tide";
const VERBOSE: bool = false;

fn main(): void {
    println(MAX_USERS, RATE, APP_NAME, VERBOSE);
    println(MAX_USERS * 2);
}
```

```output
64 0.25 tide false
128
```

A constant can be built from other constants.

```tide
const ROWS: i32 = 4;
const COLUMNS: i32 = 6;
const CELLS: i32 = ROWS * COLUMNS;

fn main(): void {
    println(CELLS);
}
```

```output
24
```

A constant cannot be assigned. This is `INV-2` again.

```tide reject INV-2
const LIMIT: i32 = 10;

fn main(): void {
    LIMIT = 20;
}
```

`let` and `var` belong inside functions. `const` is the only kind of value declared at the top of a file.

## Scope

A variable lives from the line that declares it to the end of the block it is declared in. A block is the code between `{` and `}`. The body of a function is a block. The next chapters add more: the body of an `if`, of a loop.

`if` is taught in [Control flow](/docs/tour/control-flow). Here it is used only because its body is a block.

```tide
fn main(): void {
    let outer = 1;
    if true {
        let inner = 2;
        println(outer, inner);
    }
    println(outer);
}
```

```output
1 2
1
```

`inner` exists only inside the braces of the `if`. After the closing brace the name is gone, and using it is a `SCOPE` error.

```tide reject SCOPE
fn main(): void {
    if true {
        let inner = 2;
    }
    println(inner);
}
```

A name that was never declared gives the same error.

## Shadowing

An inner block may declare a name that an outer block already uses. Inside the inner block the name means the inner variable. The outer one is hidden, not changed.

```tide
fn main(): void {
    let level = 1;
    if true {
        let level = 2;
        println(level);
    }
    println(level);
}
```

```output
2
1
```

Within one block a name can be declared once. Declaring it twice is a `SCOPE` error.

```tide reject SCOPE
fn main(): void {
    let level = 1;
    let level = 2;
}
```

## Throwing a value away

`_ = expr;` evaluates the expression and discards the result. It says, in the program, that the value is not wanted.

```tide
fn main(): void {
    let total = 40;
    _ = total + 2;
    println(total);
}
```

```output
40
```

It is most useful with a function that returns a value you do not need. Functions are the next chapter.

## Names

A name starts with a letter or `_`, followed by letters, digits and `_`. Upper and lower case are different letters. By habit, variables and functions are written `like_this`, constants `LIKE_THIS` and types `LikeThis`.

The words of the language cannot be used as names:

```
alloc  arena  as  break  case  const  continue  default  defer  else
enum  extern  false  fn  for  if  impl  import  isolate  json
json_parse  json_try_parse  let  match  mut  parallel  pub  return
struct  test  true  type  union  var  while
```

## Longer comments

`//` comments one line. `/*` and `*/` comment everything between them, across lines. A `/* */` comment cannot hold another one inside it.

```tide
fn main(): void {
    /* The price is in cents
       so that it stays an integer. */
    let price = 1999;
    println(price);
}
```

```output
1999
```

## When the compiler says no

The refusals in this chapter are of three kinds.

| Code | Meaning | Example |
| --- | --- | --- |
| `INV-2` | assigning to something immutable | `age = 31;` where `age` is a `let` or a `const` |
| `TYPE` | the types do not fit | `5 + 2.5`, `let x: f64 = 2;`, `1 && true` |
| `SCOPE` | a name is unknown, or declared twice in one block | using `inner` outside its block |

A variable without a value is refused by the parser.

```tide reject PARSE
fn main(): void {
    let total: i32;
}
```

## What to remember

- `let name = value;` names a value. It never changes.
- `var name = value;` names a value that can be assigned again.
- Every variable has a value from the start.
- The type is inferred. Write it as `name: Type` to choose another.
- Integers: `i8` `i16` `i32` `i64`, `u8` `u16` `u32` `u64`, `int`. A literal is `i32` by default.
- Floats: `f32`, `f64`. A literal such as `2.5` is `f64` by default.
- `bool` is `true` or `false`. `string` is text in double quotes. `'a'` is a `u8`.
- Both sides of an operator have the same type. Nothing converts on its own.
- `value as Type` converts between numeric types.
- Integer division drops the fraction. `%` is the remainder.
- `==` `!=` compare numbers, booleans and strings. `<` `<=` `>` `>=` compare numbers.
- `&&`, `||` and `!` take booleans only.
- `const NAME: Type = value;` at the top of the file is fixed for the program.
- A variable lives to the end of its block. An inner block may shadow an outer name.
- `_ = expr;` discards a value.
