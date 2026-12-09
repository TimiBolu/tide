# Strings

A `string` is a sequence of bytes that holds text. This chapter covers how to write strings, how to take them apart and put them together, the methods they have, and how to go between strings and numbers.

## String literals

A string literal is text between double quotes. It starts and ends on the same line.

```tide
fn main(): void {
    let name = "Tide";
    println(name);
    println("A string can hold spaces, digits 123 and signs: !?");
}
```

```output
Tide
A string can hold spaces, digits 123 and signs: !?
```

The empty string is `""`.

A literal that does not close on its line is refused by the lexer, the part of the compiler that reads characters. The code is `LEX`.

```tide reject LEX
fn main(): void {
    let name = "Tide;
    println(name);
}
```

## Escapes

Some characters cannot be typed directly inside double quotes. They are written with a backslash. This is called an escape.

```tide
fn main(): void {
    println("first line\nsecond line");
    println("name:\tTide");
    println("She said \"hello\".");
    println("C:\\tide\\bin");
    println("price: \$5");
}
```

```output
first line
second line
name:	Tide
She said "hello".
C:\tide\bin
price: $5
```

| Escape | Means |
| --- | --- |
| `\n` | new line |
| `\t` | tab |
| `\r` | carriage return |
| `\"` | a double quote |
| `\\` | a backslash |
| `\0` | the zero byte |
| `\$` | a dollar sign |

A backslash before any other character is a `LEX` error.

```tide reject LEX
fn main(): void {
    println("50\% off");
}
```

## Raw strings

A raw string is written between backticks. Backslashes and double quotes in it are ordinary characters, and it may run over several lines.

```tide
fn main(): void {
    let path = `C:\tide\bin`;
    let quote = `She said "hello".`;
    println(path);
    println(quote);
}
```

```output
C:\tide\bin
She said "hello".
```

```tide
fn main(): void {
    let poem = `The tide goes out.
The tide comes in.`;
    println(poem);
}
```

```output
The tide goes out.
The tide comes in.
```

The line break in the source is part of the string. So is any indentation on the later lines.

Raw strings suit text that is full of backslashes or quotes, and text of several lines.

## Length

`s.len` is the length of a string. It is an `i32`.

```tide
fn main(): void {
    let name = "Tide";
    let empty = "";
    println(name.len);
    println(empty.len);
    println("one two".len);
}
```

```output
4
0
7
```

The length counts bytes. Each letter, digit and sign of plain English text is one byte. An escape such as `\n` is one byte, though it is written with two characters.

```tide
fn main(): void {
    println("a\nb".len);
    println("\\".len);
}
```

```output
3
1
```

`len` is a field, not a method. It is written without parentheses.

## Bytes

`s[i]` is the byte at position `i`. Positions start at zero, so the last one is `s.len - 1`. A byte is a `u8`, a number from 0 to 255.

```tide
fn main(): void {
    let word = "Tide";
    println(word[0]);
    println(word[1]);
    println(word[word.len - 1]);
}
```

```output
84
105
101
```

84 is the code of `T`. A character literal in single quotes gives the code of a character, so a byte can be compared with one.

```tide
fn main(): void {
    let word = "Tide";
    println(word[0] == 'T');
    println(word[0] == 't');
}
```

```output
true
false
```

Character literals have their own escapes: `'\n'`, `'\t'`, `'\r'`, `'\\'` and `'\''`.

Because a byte is a number, arithmetic works on it. The digits `'0'` to `'9'` have codes in a row, so subtracting `'0'` from a digit gives its value.

```tide
fn main(): void {
    let text = "7";
    let digit = text[0] - '0';
    println(digit);
}
```

```output
7
```

A position outside the string stops the program when it runs. The check is made at run time, not by the compiler. `word[9]` on a four-byte string ends the program with an error that names the index and the length.

## Walking the bytes

`for ... of` over a string gives each byte in turn. With two names it gives the position as well.

```tide
fn main(): void {
    let word = "Tide";
    for (let i, byte of word) {
        println(i, byte);
    }
}
```

```output
0 84
1 105
2 100
3 101
```

This function counts how often one byte appears.

```tide
fn count(text: string, wanted: u8): i32 {
    var found = 0;
    for (let byte of text) {
        if byte == wanted {
            found += 1;
        }
    }
    return found;
}

fn main(): void {
    println(count("mississippi", 's'));
    println(count("mississippi", 'z'));
}
```

```output
4
0
```

## Slicing

`s[lo..hi]` is the part of the string from position `lo` up to, and not including, position `hi`. The result is a string.

```tide
fn main(): void {
    let text = "Hello, Tide";
    println(text[0..5]);
    println(text[7..11]);
    println(text[7..text.len]);
}
```

```output
Hello
Tide
Tide
```

`hi - lo` is the length of the slice. `text[0..5]` has five bytes, at positions 0, 1, 2, 3 and 4.

Both bounds are written. `lo` equal to `hi` gives the empty string.

```tide
fn main(): void {
    let text = "Hello";
    let none = text[2..2];
    println(none.len);
}
```

```output
0
```

The bounds are any integer expressions.

```tide
fn main(): void {
    let text = "key=value";
    let split = text.index_of("=");
    println(text[0..split]);
    println(text[split + 1..text.len]);
}
```

```output
key
value
```

`index_of` is one of the methods described below.

A slice whose bounds fall outside the string, or whose `lo` is above its `hi`, stops the program when it runs.

## Strings do not change

A string is immutable. No operation changes the bytes of a string. Every operation that seems to change one makes a new string. A byte cannot be assigned.

```tide reject TYPE
fn main(): void {
    var word = "tide";
    word[0] = 'T';
}
```

A `var` that holds a string can be given a different string. That replaces what the variable holds. The old string is not altered.

```tide
fn main(): void {
    let first = "tide";
    var second = first;
    second = "Tide";
    println(first, second);
}
```

```output
tide Tide
```

## Comparison

`==` and `!=` compare two strings byte by byte. Two strings are equal when they have the same bytes in the same order.

```tide
fn main(): void {
    let a = "tide";
    let b = "tide";
    let c = "Tide";
    println(a == b);
    println(a == c);
    println(a != c);
}
```

```output
true
false
true
```

Upper and lower case are different bytes, so `"tide"` and `"Tide"` are not equal.

Strings are not ordered. `<`, `<=`, `>` and `>=` take numbers only.

```tide reject TYPE
fn main(): void {
    println("apple" < "banana");
}
```

## Concatenation

`+` joins two strings into a new one.

```tide
fn main(): void {
    let first = "Ada";
    let last = "Lovelace";
    let full = first + " " + last;
    println(full);
    println(full.len);
}
```

```output
Ada Lovelace
12
```

Both sides are strings. A string plus a number is a `TYPE` error. Nothing converts on its own.

```tide reject TYPE
fn main(): void {
    let count = 3;
    println("count: " + count);
}
```

The next section shows how to put a number into a string.

A string is built up in a loop by assigning to a `var`. There is no `+=` for strings. Write `s = s + more`.

```tide
fn main(): void {
    var line = "";
    for i in 0..5 {
        line = line + "ab";
    }
    println(line);
}
```

```output
ababababab
```

## Interpolation

`${expr}` inside a string literal puts the value of an expression into the string.

```tide
fn main(): void {
    let name = "Ada";
    let age = 36;
    println("${name} is ${age} years old");
}
```

```output
Ada is 36 years old
```

Any expression can go between the braces: arithmetic, a comparison, a call, a field.

```tide
fn square(x: i32): i32 {
    return x * x;
}

fn main(): void {
    let n = 7;
    println("next is ${n + 1}");
    println("${n} squared is ${square(n)}");
    println("${n} is big: ${n > 100}");
    println("the word has ${"tide".len} bytes");
}
```

```output
next is 8
7 squared is 49
7 is big: false
the word has 4 bytes
```

A value of any type can be interpolated: integers, floats, booleans, strings, and the types of later chapters. The one thing that cannot is a call that returns `void`, since it has no value.

```tide
fn main(): void {
    let count: i64 = 5000000000;
    let ratio = 0.75;
    let ready = true;
    let byte = 'a';
    println("${count} ${ratio} ${ready} ${byte}");
}
```

```output
5000000000 0.75 true 97
```

A byte is a number, and it is written as one.

An interpolated string is an ordinary string value. It can be stored, passed and joined.

```tide
fn label(id: i32): string {
    return "item-${id}";
}

fn main(): void {
    let first = label(1);
    let both = first + "," + label(2);
    println(both);
}
```

```output
item-1,item-2
```

Raw strings interpolate in the same way.

```tide
fn main(): void {
    let user = "ada";
    println(`"${user}" lives in C:\home`);
}
```

```output
"ada" lives in C:\home
```

## A literal `${`

To write the characters `${` themselves, escape the dollar sign. In a double-quoted string write `\$`. In a raw string write `\${`.

```tide
fn main(): void {
    let n = 5;
    println("write \${n} to get ${n}");
    println(`write \${n} to get ${n}`);
}
```

```output
write ${n} to get 5
write ${n} to get 5
```

A `$` that is not followed by `{` needs no escape.

```tide
fn main(): void {
    println("it costs $5");
}
```

```output
it costs $5
```

## Numbers to strings

Interpolation is how a number becomes a string.

```tide
fn main(): void {
    let n = 1234;
    let text = "${n}";
    println(text.len);
    println(text + "5");
    println(text[0] == '1');
}
```

```output
4
12345
true
```

`text` is the four-byte string `"1234"`. Adding `"5"` joins two strings. It does not add numbers.

## Strings to numbers

`s.parse_i64(fallback)` reads a string as a whole number. The result is an `i64`. When the string is not a whole number, the result is the fallback.

```tide
fn main(): void {
    println("42".parse_i64(0));
    println("-17".parse_i64(0));
    println("forty".parse_i64(0));
    println("".parse_i64(-1));
}
```

```output
42
-17
0
-1
```

Choose a fallback that makes sense for the program: a default, or a value such as `-1` that the program can test for.

The result is an `i64`. Convert it with `as` to use it with an `i32`.

```tide
fn main(): void {
    let input = "250";
    let width = input.parse_i64(0) as i32;
    let margin = 10;
    println(width + margin * 2);
}
```

```output
270
```

Give `parse_i64` the digits alone. Use `trim`, below, to remove spaces around them first.

## Methods

A method is a function that belongs to a type. It is called with a dot after a value: `text.trim()`. A string has nine methods. None of them changes the string it is called on. Each returns a new value.

| Method | Result |
| --- | --- |
| `s.trim()` | `string`: `s` without the whitespace at its start and end |
| `s.lower()` | `string`: `s` in lower case |
| `s.upper()` | `string`: `s` in upper case |
| `s.contains(t)` | `bool`: is `t` somewhere in `s` |
| `s.starts_with(t)` | `bool`: does `s` begin with `t` |
| `s.ends_with(t)` | `bool`: does `s` end with `t` |
| `s.index_of(t)` | `i32`: the position of the first `t` in `s`, or `-1` |
| `s.slice(lo, hi)` | `string`: the bytes from `lo` up to `hi` |
| `s.parse_i64(fallback)` | `i64`: `s` as an integer, or `fallback` |

The sections below take them one at a time.

## `trim`

`trim` removes spaces, tabs and new lines from both ends. Whitespace in the middle stays.

```tide
fn main(): void {
    let raw = "   two words \n";
    let clean = raw.trim();
    println("[${clean}]");
    println(raw.len, clean.len);
}
```

```output
[two words]
14 9
```

`raw` is unchanged. A method call whose result is not used does nothing useful.

```tide
fn main(): void {
    let padded = "  x  ";
    padded.trim();
    println("[${padded}]");
}
```

```output
[  x  ]
```

## `lower` and `upper`

```tide
fn main(): void {
    let title = "The Tide";
    println(title.lower());
    println(title.upper());
    println(title);
}
```

```output
the tide
THE TIDE
The Tide
```

To compare two strings without regard to case, put both in one case first.

```tide
fn main(): void {
    let typed = "YES";
    println(typed == "yes");
    println(typed.lower() == "yes");
}
```

```output
false
true
```

## `contains`, `starts_with`, `ends_with`

Each takes a string and answers with a `bool`.

```tide
fn main(): void {
    let file = "report-2024.csv";
    println(file.contains("2024"));
    println(file.contains("2025"));
    println(file.starts_with("report"));
    println(file.ends_with(".csv"));
    println(file.ends_with(".txt"));
}
```

```output
true
false
true
true
false
```

The argument is a string, not a character. `file.contains('r')` is a `TYPE` error, because `'r'` is a `u8`.

```tide reject TYPE
fn main(): void {
    let file = "report.csv";
    println(file.contains('r'));
}
```

## `index_of`

`index_of` gives the position where a string first appears, or `-1` when it does not appear.

```tide
fn main(): void {
    let text = "banana";
    println(text.index_of("b"));
    println(text.index_of("an"));
    println(text.index_of("x"));
}
```

```output
0
1
-1
```

Test the result before using it as a position.

```tide
fn domain(email: string): string {
    let at = email.index_of("@");
    if at < 0 {
        return "";
    }
    return email[at + 1..email.len];
}

fn main(): void {
    println(domain("ada@example.com"));
    println(domain("not an email").len);
}
```

```output
example.com
0
```

## `slice`

`s.slice(lo, hi)` gives the same part of the string as `s[lo..hi]`.

```tide
fn main(): void {
    let text = "Hello, Tide";
    println(text.slice(0, 5));
    println(text[0..5]);
}
```

```output
Hello
Hello
```

The two differ at the edges. `s[lo..hi]` stops the program when a bound is outside the string. `slice` limits the bounds to the string and carries on.

```tide
fn main(): void {
    let text = "Hello";
    println(text.slice(3, 99));
    println(text.slice(4, 2).len);
}
```

```output
lo
0
```

## Chaining methods

A method that returns a string can have another method called on its result.

```tide
fn main(): void {
    let input = "  Hello, TIDE  ";
    println(input.trim().lower());
    println(input.trim().lower().ends_with("tide"));
    println(input.trim().len);
}
```

```output
hello, tide
true
11
```

The calls run left to right. `trim` runs first, then `lower` on what `trim` returned.

A method can be called on a literal and inside an interpolation.

```tide
fn main(): void {
    let name = "ada";
    println("tide".upper());
    println("Hello, ${name.upper()}");
}
```

```output
TIDE
Hello, ADA
```

A method that a string does not have is a `TYPE` error.

```tide reject TYPE
fn main(): void {
    println("tide".reverse());
}
```

## Strings and functions

A string is passed and returned like any other value.

```tide
fn shout(text: string): string {
    return text.upper() + "!";
}

fn initial(name: string): string {
    return name[0..1];
}

fn main(): void {
    println(shout("land ahoy"));
    println(initial("Grace") + ". Hopper");
}
```

```output
LAND AHOY!
G. Hopper
```

Passing a string does not copy its bytes. A string value is a pointer to the bytes and a length, so it is cheap to pass by value.

## Putting it together

This program reads a line of `name=value` settings, one by one, and adds up the numbers.

```tide
fn value_of(setting: string): i64 {
    let equals = setting.index_of("=");
    if equals < 0 {
        return 0;
    }
    let digits = setting[equals + 1..setting.len].trim();
    return digits.parse_i64(0);
}

fn name_of(setting: string): string {
    let equals = setting.index_of("=");
    if equals < 0 {
        return setting.trim();
    }
    return setting[0..equals].trim().lower();
}

fn main(): void {
    let a = "Width = 80";
    let b = "HEIGHT=24";
    let c = "title";
    println("${name_of(a)} is ${value_of(a)}");
    println("${name_of(b)} is ${value_of(b)}");
    println("${name_of(c)} is ${value_of(c)}");
    println("total ${value_of(a) + value_of(b)}");
}
```

```output
width is 80
height is 24
title is 0
total 104
```

## More string functions

The methods above are built into the language. The standard library module [std/strings](/docs/std/strings) adds functions that count occurrences, compare two strings for order and compare without regard to case.

Two more features build on strings. A tagged template passes the parts of an interpolated string to a function, and `@embed` reads a file into a string when the program is compiled. Both are in [JSON](/docs/tour/json).

## What to remember

- `"..."` is a string on one line, with escapes `\n` `\t` `\r` `\"` `\\` `\0` `\$`.
- `` `...` `` is a raw string: no escapes, and it may span lines.
- `s.len` is the length in bytes. `s[i]` is the byte at `i`, a `u8`. `'a'` is the code of a character.
- `s[lo..hi]` is the part from `lo` up to, not including, `hi`.
- Indexing and slicing outside the string stop the program at run time.
- A string never changes. Operations make new strings.
- `==` and `!=` compare strings. There is no `<` for strings.
- `+` joins two strings. There is no `+=` for strings.
- `"${expr}"` puts a value into a string. This is how a number becomes a string.
- `s.parse_i64(fallback)` turns a string into an `i64`.
- Methods: `trim`, `lower`, `upper`, `contains`, `starts_with`, `ends_with`, `index_of`, `slice`, `parse_i64`.
