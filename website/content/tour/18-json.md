# JSON, templates and embedded files

JSON is built into Tide. This chapter turns values into JSON text and back, reads JSON without declaring a type for it, and then covers two more features of strings: tagged templates and files embedded at compile time.

## Encode a value

`json(expr)` encodes a value as JSON text. The result is a `string`.

```tide
fn main(): void {
    println(json(42));
    println(json(-5));
    println(json(true));
    println(json("tide"));
}
```

```output
42
-5
true
"tide"
```

A number or a `bool` becomes its JSON form. A string gets its quotes.

## Strings are escaped

Characters that JSON does not allow raw inside a string are escaped.

```tide
fn main(): void {
    println(json("she said \"hi\""));
    println(json("tab\there"));
    println(json(""));
}
```

```output
"she said \"hi\""
"tab\there"
""
```

## Encode a struct

A struct becomes a JSON object. Each field becomes a member, in the order the struct declares them.

```tide
struct User {
    name: string;
    age: i32;
    admin: bool;
}

fn main(): void {
    let u = User { name: "Ada", age: 36, admin: true };
    println(json(u));
}
```

```output
{"name":"Ada","age":36,"admin":true}
```

No code is written per type. Any struct can be encoded.

## Nested structs and arrays

A struct field becomes a nested object. An array becomes a JSON array.

```tide
struct Line {
    sku: string;
    qty: i32;
}

struct Order {
    id: i32;
    paid: bool;
    first: Line;
    lines: [2]Line;
    codes: [3]i32;
}

fn main(): void {
    println(json([1, 2, 3]));

    let o = Order {
        id: 7,
        paid: true,
        first: Line { sku: "A1", qty: 2 },
        lines: [Line { sku: "B2", qty: 1 }, Line { sku: "C3", qty: 4 }],
        codes: [1, 2, 3],
    };
    println(json(o));
}
```

```output
[1,2,3]
{"id":7,"paid":true,"first":{"sku":"A1","qty":2},"lines":[{"sku":"B2","qty":1},{"sku":"C3","qty":4}],"codes":[1,2,3]}
```

## Lists and slices

A `List` and a slice encode as JSON arrays, like a fixed array.

```tide
struct Line {
    sku: string;
    qty: i32;
}

fn main(): void {
    arena a {
        var names = a.list(string);
        names.push("ada");
        names.push("bob");
        println(json(names));
        println(json(names[0..1]));

        var lines = a.list(Line);
        lines.push(Line { sku: "A1", qty: 2 });
        println(json(lines));

        var counts = alloc(a, i32, 3);
        counts[1] = 5;
        println(json(counts));
    }
}
```

```output
["ada","bob"]
["ada"]
[{"sku":"A1","qty":2}]
[0,5,0]
```

## Build an object without a struct

`json { ... }` encodes an object written in place. Each member is a key, a colon and an expression.

```tide
fn main(): void {
    let name = "Ada";
    let age = 36;
    println(json { name: name, age: age + 1, admin: false });
}
```

```output
{"name":"Ada","age":37,"admin":false}
```

This form is for a response or a message whose shape is used once. It also has type `string`.

## Short members

A key alone uses the variable of the same name, as in a struct literal.

```tide
fn main(): void {
    let name = "Ada";
    let age = 36;
    println(json { name, age });
}
```

```output
{"name":"Ada","age":36}
```

## Nested objects

A `{` straight after the colon starts a nested object. A struct value may be a member.

```tide
struct Line {
    sku: string;
    qty: i32;
}

fn main(): void {
    let line = Line { sku: "A1", qty: 2 };
    println(json { status: "ok", data: { count: 1, meta: { page: 1 } } });
    println(json { status: "ok", line });
}
```

```output
{"status":"ok","data":{"count":1,"meta":{"page":1}}}
{"status":"ok","line":{"sku":"A1","qty":2}}
```

## Keys

A key is an identifier, a string literal, or a keyword. So a key may be a word that Tide reserves, such as `type` or `match`.

```tide
fn main(): void {
    println(json { type: "user", match: 1, fn: true });
    println(json { "full_name": "Ada Lovelace" });
    println(json {});
}
```

```output
{"type":"user","match":1,"fn":true}
{"full_name":"Ada Lovelace"}
{}
```

## The result is a string

Both forms produce an ordinary `string`. It has a length, can be searched, and can be passed anywhere a string goes.

```tide
struct User {
    name: string;
    age: i32;
}

fn main(): void {
    let text: string = json(User { name: "Ada", age: 36 });
    println(text.len);
    println(text.contains("Ada"));
    println("payload: " + text);
}
```

```output
23
true
payload: {"name":"Ada","age":36}
```

## Decode into a struct

`json_parse<T>(s)` goes the other way. It reads the string `s` and builds a value of type `T`. A raw string, in backticks, holds JSON text without escaping every quote.

```tide
struct User {
    name: string;
    age: i32;
    admin: bool;
}

fn main(): void {
    let u = json_parse<User>(`{"name": "Ada", "age": 36, "admin": true}`);
    println(u.name);
    println(u.age + 1);
    println(u.admin);
}
```

```output
Ada
37
true
```

Each member of the JSON object is matched to the field of the same name. `u` is an ordinary `User`.

The call can also be written with the type as the first argument: `json_parse(User, text)`. The two forms are the same.

## Nested structs decode too

```tide
struct Address {
    city: string;
    zip: i32;
}

struct User {
    name: string;
    address: Address;
}

fn main(): void {
    let u = json_parse(User, `{"name":"Ada","address":{"city":"Lagos","zip":100001}}`);
    println(u.name, u.address.city, u.address.zip);
}
```

```output
Ada Lagos 100001
```

## `json_parse` does not fail

`json_parse` always returns a value. What the text does not supply is left at its default.

- A field the text does not mention keeps the default written in the struct, or zero.
- A member with no matching field is ignored.
- Text that is not JSON at all gives a struct of defaults.

```tide
struct Settings {
    host: string;
    port: i32 = 8080;
    debug: bool;
}

fn main(): void {
    let a = json_parse<Settings>(`{"host":"example.org"}`);
    println(a.host, a.port, a.debug);

    let b = json_parse<Settings>(`{"host":"example.org","debug":true,"colour":"red"}`);
    println(b.host, b.port, b.debug);

    let c = json_parse<Settings>("this is not json");
    println(c.host == "", c.port, c.debug);
}
```

```output
example.org 8080 false
example.org 8080 true
true 8080 false
```

Use `json_parse` for input you trust, or where a default is the right answer for anything missing.

## Optional fields

A field of type `Option<U>` tells a missing member apart from a zero. It decodes to `None` when the key is absent and to `Some` when it is present.

```tide
import "std/result";

struct Profile {
    name: string;
    nick: Option<string>;
    age: Option<i32>;
}

fn show(p: Profile): void {
    match p.nick {
        case Some(n) {
            println(p.name, "is called", n);
        }
        case None {
            println(p.name, "has no nickname");
        }
    }
    println("age:", p.age ?? -1);
}

fn main(): void {
    show(json_parse<Profile>(`{"name":"Ada","nick":"Countess","age":36}`));
    show(json_parse<Profile>(`{"name":"Bob"}`));
}
```

```output
Ada is called Countess
age: 36
Bob has no nickname
age: -1
```

## Decode and learn of bad input

`json_try_parse<T>(s)` returns a `Result<T, string>`. It is `Err` with a message when the text is not valid JSON. It needs `import "std/result";`.

```tide
import "std/result";

struct Line {
    sku: string;
    qty: i32;
}

fn report(text: string): void {
    let r = json_try_parse<Line>(text);
    match r {
        case Ok(line) {
            println("ok:", line.sku, line.qty);
        }
        case Err(msg) {
            println("error:", msg);
        }
    }
}

fn main(): void {
    report(`{"sku":"A1","qty":2}`);
    report(`{"sku":"A1"}`);
    report(`{"sku": `);
    report("hello");
}
```

```output
ok: A1 2
ok: A1 0
error: invalid JSON
error: invalid JSON
```

A missing member is still not an error: the second line decodes with `qty` at zero. Use `json_try_parse` for text that comes from outside the program. The type-first form works here too: `json_try_parse(Line, text)`.

Because the result is a `Result`, it works with `?` and `??` from [Option and Result](/docs/tour/option-and-result).

```tide
import "std/result";

struct Line {
    sku: string;
    qty: i32;
}

fn quantity(text: string): Result<i32, string> {
    let line = json_try_parse<Line>(text)?;
    return Ok(line.qty);
}

fn main(): void {
    println(quantity(`{"sku":"A1","qty":2}`) ?? -1);
    println(quantity("garbage") ?? -1);
}
```

```output
2
-1
```

## There and back

What `json` writes, `json_parse` reads.

```tide
struct Line {
    sku: string;
    qty: i32;
}

struct Order {
    id: i32;
    first: Line;
}

fn main(): void {
    let before = Order { id: 7, first: Line { sku: "A1", qty: 2 } };
    let text = json(before);
    let after = json_parse<Order>(text);
    println(text);
    println(after.id, after.first.sku, after.first.qty);
}
```

```output
{"id":7,"first":{"sku":"A1","qty":2}}
7 A1 2
```

## The `Json` type

Sometimes there is no struct for the text: its shape is not known ahead, or only one member matters. The type `Json` holds JSON text and reads it piece by piece.

`json_from(s)` turns a string into a `Json`. So does `s as Json`.

```tide
fn main(): void {
    let j = json_from(`{"name": "Ada", "age": 36, "admin": true}`);
    println(j.name.str());
    println(j.age.i64());
    println(j.admin.bool());

    let k: Json = `{"name": "Bob"}` as Json;
    println(k.name.str());
}
```

```output
Ada
36
true
Bob
```

`j.name` is the member `name`. It is again a `Json`. To get a Tide value out, say what kind it is: `.str()` for a `string`, `.i64()` for an `i64`, `.bool()` for a `bool`.

A `Json` is not a number or a string by itself. `j.age + 1` is refused; `j.age.i64() + 1` is an `i64`.

## Go deeper

Members chain. `j[i]` is an element of an array, and `.len` is the array's length.

```tide
fn main(): void {
    let j = json_from(`{
        "name": "Ada",
        "address": { "city": "Lagos", "zip": 100001 },
        "tags": ["x", "y", "z"],
        "items": [ { "id": 1 }, { "id": 2 } ]
    }`);
    println(j.address.city.str(), j.address.zip.i64());
    println(j.tags.len, j.tags[0].str(), j.tags[2].str());
    println(j.items.len, j.items[1].id.i64());
}
```

```output
Lagos 100001
3 x z
2 2
```

## Walk an array

A range loop over `.len` visits each element.

```tide
fn main(): void {
    let j = json_from(`{"scores": [70, 85, 91]}`);
    var total: i64 = 0;
    for i in 0..j.scores.len {
        println(i, j.scores[i].i64());
        total += j.scores[i].i64();
    }
    println("total", total);
}
```

```output
0 70
1 85
2 91
total 246
```

## Missing things are empty

Reading a `Json` never fails. A member that is not there, an index past the end, or a value of another kind gives the empty value of what was asked for: `""`, `0` or `false`. A missing member can be chained further and stays missing.

```tide
fn main(): void {
    let j = json_from(`{"name": "Ada", "tags": ["x"]}`);
    println(j.missing.str() == "");
    println(j.missing.i64());
    println(j.missing.bool());
    println(j.missing.deeper.still.i64());
    println(j.tags[9].str() == "");
    println(j.name.i64());
    println(j.name.len);
}
```

```output
true
0
false
0
true
0
0
```

## Ask before reading

`j.has(key)` says whether a member is present. `j.is_valid()` says whether the text is JSON at all.

```tide
fn main(): void {
    let j = json_from(`{"name": "Ada", "address": {"zip": 100001}}`);
    println(j.has("name"), j.has("phone"));
    println(j.address.has("zip"));

    println(j.is_valid());
    println(json_from("{oops").is_valid());
    println(json_from("").is_valid());
    println(j.missing.is_valid());
}
```

```output
true false
true
true
false
false
false
```

Check `is_valid()` first on text from outside. A `Json` made from text that is not JSON reads as empty everywhere.

## A fallback with `??`

On a `Json`, `a ?? b` reads `a` as the type of `b`, and yields `b` when the value is missing or of another kind. The fallback may be a `string`, an integer or a `bool`.

```tide
fn main(): void {
    let j = json_from(`{"name": "Ada", "age": 36, "admin": true}`);

    let name: string = j.name ?? "anonymous";
    let nick: string = j.nick ?? "none";
    println(name, nick);

    let age: i32 = j.age ?? 0;
    let level: i32 = j.level ?? 1;
    println(age, level);

    let admin: bool = j.admin ?? false;
    let active: bool = j.active ?? true;
    println(admin, active);

    println(j.name ?? 0);
}
```

```output
Ada none
36 1
true true
0
```

The fallback decides the type. `j.age ?? 0` is an `i32`, where `j.age.i64()` is always an `i64`. The last line asks for the name as a number and gets the fallback.

## The text itself

`j.raw()` is the JSON text of a value. `j.compact()` is the text without the spaces and line breaks that carry no meaning. A `Json` also casts back to a `string` with `as`, which gives the same text as `raw()`.

```tide
fn main(): void {
    let j = json_from(`{ "name": "Ada",   "tags": [ "x",  "y" ] }`);
    println(j.raw());
    println(j.compact());
    println(j.name.raw());
    println(j.tags.raw());

    let text: string = j.tags as string;
    println(text.len);
}
```

```output
{ "name": "Ada",   "tags": [ "x",  "y" ] }
{"name":"Ada","tags":["x","y"]}
"Ada"
["x","y"]
9
```

`raw()` of the whole value is the text as it was given. The text of a member comes without the spacing around it.

`j.name.raw()` keeps the quotes, because it is JSON text. `j.name.str()` is the string value, without them.

## String methods on a `Json`

Six string methods apply to a `Json` directly. They act on its string value.

```tide
fn main(): void {
    let j = json_from(`{"name": "Ada", "note": "  spaced  "}`);
    println(j.name.upper(), j.name.lower());
    println(j.name.contains("d"), j.name.starts_with("A"), j.name.ends_with("z"));
    println(j.note.trim());
}
```

```output
ADA ada
true true false
spaced
```

## `Json` and structs together

A `Json` is a value. It can be a parameter. A piece of it can be decoded into a struct by handing its text to `json_parse`.

```tide
struct Line {
    sku: string;
    qty: i32;
}

fn count_units(lines: Json): i32 {
    var total = 0;
    for i in 0..lines.len {
        let line = json_parse<Line>(lines[i].raw());
        println(line.sku, line.qty);
        total += line.qty;
    }
    return total;
}

fn main(): void {
    let j = json_from(`{"order": 7, "lines": [{"sku":"A1","qty":2},{"sku":"B2","qty":5}]}`);
    println(count_units(j.lines));

    let back = json_from(json(Line { sku: "C3", qty: 1 }));
    println(back.sku.str(), back.qty.i64());
}
```

```output
A1 2
B2 5
7
C3 1
```

The other direction works as well: `json_from(json(value))` gives a `Json` view of any value.

## Every `Json` operation

| Expression | Result |
| --- | --- |
| `json_from(s)`, `s as Json` | `Json`, from a `string` |
| `j.key` | `Json`, the member `key` |
| `j[i]` | `Json`, the array element |
| `j.len` | `i32`, the array length |
| `j.str()` | `string` value, or `""` |
| `j.i64()` | `i64` value, or `0` |
| `j.bool()` | `bool` value, or `false` |
| `j.raw()` | `string`, the JSON text |
| `j.compact()` | `string`, the JSON text without insignificant whitespace |
| `j.is_valid()` | `bool`, whether the text is JSON |
| `j.has(key)` | `bool`, whether the member is present |
| `j ?? fallback` | the value read as the type of `fallback` |
| `j.trim()`, `j.lower()`, `j.upper()` | `string`, from the string value |
| `j.contains(t)`, `j.starts_with(t)`, `j.ends_with(t)` | `bool`, on the string value |
| `j as string` | `string`, the JSON text |

## Tagged templates

A raw string, in backticks, can be handed to a function piece by piece. Write the function's name straight before the opening backtick. This is a tagged template, and the function is the tag.

The tag does not receive one finished string. It receives two slices: the literal parts, and the values of the `${...}` expressions, each encoded as JSON.

```tide
fn show(parts: string[], values: Json[]): string {
    var out = "";
    for (let i, part of parts) {
        out = out + "[" + part + "]";
        if i < values.len {
            out = out + "<" + values[i].raw() + ">";
        }
    }
    return out;
}

fn main(): void {
    let name = "Ada";
    let age = 36;
    println(show`hello ${name}, you are ${age} today`);
    println(show`no values`);
    println(show`${name}`);
}
```

```output
[hello ]<"Ada">[, you are ]<36>[ today]
[no values]
[]<"Ada">[]
```

There is always one more part than there are values. A template that starts or ends with a value has an empty part there.

A tag function has exactly this signature: `fn tag(parts: string[], values: Json[]): R`. The return type `R` is the tag's choice, and it is the type of the whole template expression.

## What a tag is for

A tag sees which pieces of the text the programmer wrote and which came from values. So it can treat the two differently. The usual case is a database query: the text goes to the database with placeholders, and the values travel beside it. A value is never spliced into the query text, so a value cannot change what the query means.

```tide
struct Query {
    text: string;
    count: i32;
}

fn sql(parts: string[], values: Json[]): Query {
    var text = "";
    for (let i, part of parts) {
        text = text + part;
        if i < values.len {
            text = text + "?${i + 1}";
        }
    }
    return Query { text, count: values.len };
}

fn main(): void {
    let name = "Ada'; drop table users; --";
    let min_age = 18;
    let q = sql`select * from users where name = ${name} and age > ${min_age}`;
    println(q.text);
    println(q.count, "values sent apart from the text");
}
```

```output
select * from users where name = ?1 and age > ?2
2 values sent apart from the text
```

The hostile `name` never reaches the query text. A real tag would hand `values` to the database driver with the text.

A value in a template may be any expression, as in an ordinary interpolation.

## `@embed`

`@embed("path")` is a string literal whose content is a file. The compiler reads the file when it compiles the program. The path is relative to the source file that contains the `@embed`.

With this file named `greeting.txt` beside the program:

```tide file=greeting.txt
Dear reader,
welcome aboard.
```

```tide
const BANNER: string = @embed("greeting.txt");

fn main(): void {
    let text = @embed("greeting.txt");
    print(text);
    println(text.len, BANNER.len);
}
```

```output
Dear reader,
welcome aboard.
29 29
```

The content becomes part of the built program. The program does not open `greeting.txt` when it runs, and the file does not have to ship with it. Since `@embed` is a literal, it can be the value of a constant.

Use it for templates, SQL, help text, test data and default configuration.

## Embedded JSON

An embedded file is a string, so it can go straight into `json_parse` or `json_from`.

```tide file=config.json
{
    "host": "localhost",
    "port": 8080
}
```

```tide
struct Config {
    host: string;
    port: i32;
}

fn main(): void {
    let cfg = json_parse<Config>(@embed("config.json"));
    println(cfg.host, cfg.port);

    let j = json_from(@embed("config.json"));
    println(j.port.i64() + 1);
}
```

```output
localhost 8080
8081
```

## `std/json_dyn`

The module `std/json_dyn` has functions that work on JSON held in plain strings: read a member with a fallback, count the members of an object, and build an array by appending. They are for native builds made with `tide build`.

```tide check
import "std/json_dyn";

fn main(): void {
    let text = `{"name":"Ada","age":36,"tags":["x","y"]}`;
    println(json_get_str(text, "name", "?"), json_get_i64(text, "age", 0));
    println(json_has_key(text, "zip"), json_obj_len(text));

    let tags = json_get_raw(text, "tags");
    println(json_array_len(tags), json_array_get(tags, 1));
    println(json_array_push_raw(tags, json_quote_str("z")));
}
```

Built and run, it prints:

```
Ada 36
false 3
2 "y"
["x","y","z"]
```

The full list is on the [std/json_dyn](/docs/std/json_dyn) page.

## When the compiler says no

A `Json` is not converted to a number or a string without being asked.

```tide reject TYPE
fn main(): void {
    let j = json_from(`{"age": 36}`);
    let n: i32 = j.age;
    println(n);
}
```

Write `j.age.i64()` or `j.age ?? 0`.

`json_try_parse` returns a `Result`, so the program must import `std/result`.

```tide reject TYPE
struct Line {
    sku: string;
    qty: i32;
}

fn main(): void {
    let r = json_try_parse<Line>(`{"sku":"A1","qty":2}`);
}
```

`json_parse` decodes a string and nothing else.

```tide reject TYPE
struct Line {
    sku: string;
    qty: i32;
}

fn main(): void {
    let line = json_parse<Line>(42);
    println(line.qty);
}
```

A tag function takes the two slices and nothing else.

```tide reject TYPE
fn tag(parts: string[]): string {
    return "x";
}

fn main(): void {
    println(tag`a ${1} b`);
}
```

The name before the backtick must be a function.

```tide reject SCOPE
fn main(): void {
    println(nope`a ${1} b`);
}
```

The file of an `@embed` must exist when the program is compiled.

```tide reject LOAD
fn main(): void {
    println(@embed("no_such_file.txt"));
}
```

## What to remember

- `json(value)` encodes any value. `json { key: value }` encodes an object written in place. Both give a `string`.
- `json_parse<T>(text)` decodes into a struct and never fails. Missing members are defaults.
- `json_try_parse<T>(text)` returns `Result<T, string>` and is `Err` for text that is not JSON.
- An `Option<U>` field is `None` when its key is absent.
- `Json` reads JSON without a struct: `j.key`, `j[i]`, `j.len`, then `.str()`, `.i64()`, `.bool()`.
- Reading a `Json` never fails. Missing values are `""`, `0` and `false`. `j ?? fallback` supplies another.
- `` tag`text ${value}` `` calls `fn tag(parts: string[], values: Json[]): R`.
- `@embed("path")` is the content of a file, read at compile time.
