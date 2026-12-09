# Tide Language Specification 0.1

Tide is a small systems language that compiles to Odin. It has no garbage collector. Memory that outlives a stack frame comes from a lexical `arena` or `pool` block and is freed when the block ends. A static verifier rejects programs that would keep a reference, a slice, or a collection past the memory it points into.

This document describes the language as the compiler in `src/` accepts and checks it today. Where the compiler does not check something a reader would expect it to check, the text says so. Section 9.6 collects those cases.

The pipeline is: lexer (`src/lexer.ts`), parser (`src/parser.ts`), module loader (`src/loader.ts`), monomorphizer (`src/monomorph.ts`), verifier (`src/verifier.ts`), Odin emitter (`src/emitter.ts`). A reference interpreter (`src/interpreter.ts`) runs the same verified program without Odin.

Contents:

1. Design
2. Lexical structure
3. Grammar
4. Types
5. Declarations
6. Statements and expressions
7. Memory
8. Concurrency
9. Static safety invariants
10. Packages and capabilities
11. Odin lowering

---

## 1. Design

1. **Data is plain values.** A `struct`, `enum`, `union`, fixed array `[N]T` or `type` alias holds only values. It cannot hold a reference, a slice, a `List`, a `Map` or an arena. There are no classes, no inheritance and no dynamic dispatch.
2. **Heap memory is scoped.** `arena name { ... }` and `pool name { ... }` are the only sources of run-time-sized memory for slices, lists and maps. The memory is released when the block ends.
3. **Slices are bounds-checked views.** `T[]` is a pointer and a length. Indexing is checked at run time by Odin and by the interpreter.
4. **References are second-class.** `&T` and `&mut T` exist only as parameter types and as arguments at a call. They cannot be stored, returned or copied.
5. **Cleanup is explicit.** `defer` runs a statement when the enclosing block exits, in reverse order of registration. There are no destructors.
6. **Generics are compiled away.** Generic structs, unions, aliases and functions are expanded into concrete copies before verification. Traits constrain type parameters at compile time; they do not exist at run time.
7. **Concurrency shares nothing by default.** An `isolate` owns its state and receives messages by value. `parallel` blocks run function calls on threads and join them before the block ends.

---

## 2. Lexical structure

**Whitespace and comments.** Spaces, tabs, carriage returns and newlines separate tokens. `// ...` runs to the end of the line. `/* ... */` may span lines and does not nest.

**Identifiers.** `[A-Za-z_][A-Za-z0-9_]*`.

**Keywords.** These are reserved and cannot be used as identifiers:

```
alloc  arena  as  break  case  const  continue  default  defer  else
enum  extern  false  fn  for  if  impl  import  isolate  json
json_parse  json_try_parse  let  match  mut  parallel  pub  return
struct  test  true  type  union  var  while
```

**Contextual words.** These are ordinary identifiers that the parser treats specially in one position: `trait`, `use`, `pool`, `in`, `of`, `task`, `init`, `on`, `on_timer`, `self`, `void`, `Arena`, `List`, `Map`, `Handle`, and `_` (in `_ = expr;` and as a match binding).

**Integer literals.** Decimal (`42`), hexadecimal (`0xFF`), binary (`0b1010`). `_` may separate digits (`1_000_000`). There is no sign in the literal; `-` is a unary operator. A literal of any size up to the range of its type reaches the native build exactly. The reference interpreter holds numbers as 64-bit floating point, so under `tide run` an integer above 2^53 is rounded.

**Float literals.** Digits, a `.`, and at least one digit (`3.14`). There is no exponent form. `1.` and `.5` are not floats.

**Character literals.** `'a'` is a `u8`. Escapes: `\n`, `\t`, `\r`, `\\`, `\'`, `\0`.

**String literals.** `"..."` must close on the same line. Escapes: `\n`, `\t`, `\r`, `\"`, `\\`, `\0`, `\$`. `${expr}` inside the string is an interpolation (section 6.9).

**Raw strings.** `` `...` `` may span lines. Backslashes and double quotes are taken literally. `${expr}` is still an interpolation; write `\${` for a literal `${`.

**Operators and punctuation.**

```
{ } ( ) [ ] : ; , . .. @ ? ?? =>
+ - * / % & | ^ ~ << >> && || !
== != < <= > >=
= += -= *= /= %= &= |= ^= <<= >>=
```

In a type argument list, `>>` closes two lists (`Option<Pair<i32, string>>`).

---

## 3. Grammar

The grammar is in EBNF. `X?` is optional, `X*` is zero or more, `X+` is one or more. Quoted words are tokens. Contextual words are quoted like keywords. `Ident`, `Int`, `Float`, `Char`, `String` and `RawString` are the tokens of section 2.

### 3.1 Program and declarations

```ebnf
Program       ::= TopDecl*

TopDecl       ::= ImportDecl
                | TestDecl
                | ImplDecl
                | "pub"? ( ConstDecl | TypeAliasDecl | StructDecl | EnumDecl
                         | UnionDecl | TraitDecl | IsolateDecl
                         | ExternFnDecl | FnDecl )

ImportDecl    ::= "import" String ( "as" Ident )? ";"
TestDecl      ::= "test" String Block

ConstDecl     ::= "const" Ident ":" Type "=" Expr ";"
TypeAliasDecl ::= "type" Ident TypeParams? "=" Type ";"

StructDecl    ::= "struct" Ident TypeParams? "{" StructMember* "}"
StructMember  ::= "use" Ident ";"
                | Ident ":" Type ( "=" Expr )? ";"

EnumDecl      ::= "enum" Ident "{" ( Ident ( "," Ident )* ","? )? "}"

UnionDecl     ::= "union" Ident TypeParams? "{" VariantDecl* "}"
VariantDecl   ::= Ident ( ":" Type )? ";"

TraitDecl     ::= "trait" Ident "{" TraitMethod* "}"
TraitMethod   ::= "fn" Ident "(" MethodParams? ")" ":" ReturnType ";"

ImplDecl      ::= "impl" TypeParams? Ident ( "for" Ident )? TypeParamNames?
                  "{" ImplMethod* "}"
ImplMethod    ::= "pub"? "fn" Ident TypeParams? "(" MethodParams? ")"
                  ":" ReturnType Block

IsolateDecl   ::= "isolate" Ident "{" IsolateMember* "}"
IsolateMember ::= Ident ":" Type ";"
                | "init" "(" ")" Block
                | "on" "(" Ident ":" Type ")" Block
                | "on_timer" "(" Ident ( ":" Type )? ")" Block

ExternFnDecl  ::= "extern" String? "fn" Ident "(" ParamList? ")" ":" ReturnType
                  ( "as" Ident )? ";"
FnDecl        ::= "fn" Ident TypeParams? "(" ParamList? ")" ":" ReturnType Block

TypeParams    ::= "<" TypeParam ( "," TypeParam )* ">"
TypeParam     ::= Ident ( ":" Ident ( "+" Ident )* )?
TypeParamNames::= "<" Ident ( "," Ident )* ">"

ParamList     ::= Param ( "," Param )*
Param         ::= Ident ":" ( "&" "mut"? )? Type
MethodParams  ::= Receiver ( "," ParamList )?
                | ParamList
Receiver      ::= "&" "mut"? "self"
                | "self"
```

Notes:

- `pub` is rejected before `import`, `test` and `impl`. Inside `impl`, `pub` goes on each method.
- In `impl Name for Type`, the first identifier is the trait and the second is the type. In `impl Type`, there is no trait.
- An isolate may have at most one `init`, one `on` and one `on_timer` member. The parser rejects a slice or `Arena` as the `on` parameter type. The `on_timer` parameter type, if written, must be `i32`.
- Return types are mandatory on functions, methods and trait methods. Write `void` for none.
- The top-level declaration of a trait starts with the identifier `trait`; `trait` is not reserved elsewhere.

### 3.2 Types

```ebnf
Type          ::= "Arena"
                | "List" "<" ValueType ">"
                | "Map" "<" ValueType "," ValueType ">"
                | ValueType ( "[" "]" )?

ValueType     ::= "fn" "(" ( ValueType ( "," ValueType )* )? ")" ":" ReturnType
                | "[" ( Int | Ident ) "]" ValueType
                | "Handle" "<" Ident ">"
                | PrimType
                | Ident ( "<" ValueType ( "," ValueType )* ">" )?

PrimType      ::= "int" | "i8" | "i16" | "i32" | "i64"
                | "u8" | "u16" | "u32" | "u64"
                | "f32" | "f64" | "bool" | "string" | "Json"

ReturnType    ::= "void" | Type
```

`ValueType "[" "]"` is a slice. Array and slice elements, `List` and `Map` arguments, and function-pointer parameters are value types, so a slice of slices or a list of lists cannot be written.

The grammar allows `Type` in fields, payloads, constants, aliases and return positions. The verifier then narrows those positions to value types (INV-1, section 9.1).

### 3.3 Statements

```ebnf
Block         ::= "{" Stmt* "}"

Stmt          ::= VarDecl
                | IfStmt
                | WhileStmt
                | ForStmt
                | ParallelStmt
                | MatchStmt
                | ArenaStmt
                | PoolStmt
                | DeferStmt
                | "break" ";"
                | "continue" ";"
                | "return" Expr? ";"
                | "_" "=" Expr ";"
                | Expr AssignOp Expr ";"
                | Expr ";"

VarDecl       ::= ( "let" | "var" ) Ident ( ":" Type )? "=" Expr ";"

AssignOp      ::= "=" | "+=" | "-=" | "*=" | "/=" | "%="
                | "&=" | "|=" | "^=" | "<<=" | ">>="

IfStmt        ::= "if" CondExpr Block ( "else" ( IfStmt | Block ) )?
WhileStmt     ::= "while" CondExpr Block

ForStmt       ::= "for" ( "(" ForHeader ")" | ForHeader ) Block
ForHeader     ::= Ident "in" Expr ".." "="? Expr
                | ( "let" | "var" ) Ident ( "," Ident )? "of" Expr
                | VarDecl Expr ";" Expr AssignOp Expr

ParallelStmt  ::= "parallel" ForStmt
                | "parallel" "{" ( "task" CallExpr ";" )+ "}"

MatchStmt     ::= "match" CondExpr "{" MatchArm* "}"
MatchArm      ::= "case" Pattern ( "|" Pattern )* ( "if" CondExpr )? Block
                | "default" Block
Pattern       ::= Int | "-" Int | Char | String | RawString | "true" | "false"
                | Ident ( "(" Ident ")" )?

ArenaStmt     ::= "arena" Ident ( "(" Int ")" )? Block
PoolStmt      ::= "pool" Ident Block
DeferStmt     ::= "defer" ( Block | Stmt )
```

Notes:

- There is no bare block statement. A `{` cannot start a statement.
- The left side of an assignment is parsed as an expression and must have the form `Ident ( "." Ident | "[" Expr "]" )*`. Anything else is "Invalid assignment target".
- `VarDecl` inside a C-style `for` header includes its own `;`.
- `parallel for` accepts only the `of` form of `ForHeader`.
- A `CallExpr` in a `task` is a direct call `Ident TypeArgs? "(" Args? ")"`. A method call or a call through a module alias is rejected there.
- `CondExpr` is `Expr` parsed with struct literals turned off: `Ident {` is not read as a struct literal, so that `if x { ... }` parses. Struct literals are allowed again inside parentheses, call arguments and method arguments. When a `for` header is written without parentheses, its last expression is a `CondExpr`.
- Parentheses around the condition of `if`, `while` and `match` are ordinary parenthesized expressions. They are optional.
- `pool` starts a pool statement only when followed by an identifier and `{`.
- The body of `defer` may be any single statement or a block.

### 3.4 Expressions

Binary operators, lowest precedence first. All are left-associative.

| Level | Operators |
| --- | --- |
| 1 | `??` |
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
| 12 | `as` (cast, right side is a `ValueType`) |
| 13 | unary `-` `!` `~` |
| 14 | postfix: `.` `[ ]` `( )` `?` |

```ebnf
Expr          ::= Coalesce
Coalesce      ::= OrExpr ( "??" OrExpr )*
OrExpr        ::= AndExpr ( "||" AndExpr )*
AndExpr       ::= BitOr ( "&&" BitOr )*
BitOr         ::= BitXor ( "|" BitXor )*
BitXor        ::= BitAnd ( "^" BitAnd )*
BitAnd        ::= Equality ( "&" Equality )*
Equality      ::= Relational ( ( "==" | "!=" ) Relational )*
Relational    ::= Shift ( ( "<" | "<=" | ">" | ">=" ) Shift )*
Shift         ::= Additive ( ( "<<" | ">>" ) Additive )*
Additive      ::= Multiplicative ( ( "+" | "-" ) Multiplicative )*
Multiplicative::= Cast ( ( "*" | "/" | "%" ) Cast )*
Cast          ::= Unary ( "as" ValueType )*
Unary         ::= ( "-" | "!" | "~" ) Unary
                | Postfix

Postfix       ::= Primary PostfixOp*
PostfixOp     ::= "." "alloc" "(" ValueType "," Expr ")"
                | "." "list" "(" ValueType ( "," Expr )? ")"
                | "." "map" "(" ValueType "," ValueType ( "," Expr )? ")"
                | "." Ident "(" Args? ")"
                | "." Ident
                | "[" Expr "]"
                | "[" Expr ".." Expr "]"
                | "?"

Primary       ::= Int | Float | Char | String | RawString | "true" | "false"
                | "@" "embed" "(" String ")"
                | "&" "mut"? Ident ( "." Ident | "[" Expr "]" )*
                | "[" ( Int | Ident ) "]" ValueType "{" "}"
                | "[" ( Expr ( "," Expr )* ","? )? "]"
                | MatchExpr
                | "json" JsonObject
                | "json" "(" Expr ")"
                | JsonParse
                | "alloc" "(" Ident "," ValueType "," Expr ")"
                | "(" Expr ")"
                | Lambda
                | Ident RawString
                | Ident TypeArgs? "(" Args? ")"
                | Ident TypeArgs? "{" ( FieldInit ( "," FieldInit )* ","? )? "}"
                | Ident TypeArgs?

Args          ::= Expr ( "," Expr )*
TypeArgs      ::= "<" ValueType ( "," ValueType )* ">"
FieldInit     ::= Ident ( ":" Expr )?

MatchExpr     ::= "match" CondExpr "{" MatchExprArm* "}"
MatchExprArm  ::= "case" Pattern ( "|" Pattern )* ( "if" CondExpr )?
                  "=>" Expr ( "," | ";" )?
                | "default" "=>" Expr ( "," | ";" )?

JsonObject    ::= "{" ( JsonField ( "," JsonField )* ","? )? "}"
JsonField     ::= JsonKey ( ":" ( JsonObject | Expr ) )?
JsonKey       ::= Ident | String | Keyword

JsonParse     ::= ( "json_parse" | "json_try_parse" )
                  ( "<" ValueType ">" "(" Expr ")"
                  | "(" ValueType "," Expr ")" )

Lambda        ::= "fn" "(" ( Param ( "," Param )* ","? )? ")" ( ":" ReturnType )?
                  ( "=>" Expr | Block )
```

Notes:

- `TypeArgs` after an identifier in an expression is recognised only when the closing `>` is followed by `(`, `{` or `.`. Otherwise `<` is the less-than operator. `a < b > (c)` therefore parses as a generic call.
- The three arena forms `.alloc`, `.list` and `.map` apply only when the expression before the `.` is a plain identifier.
- `Ident RawString` is a tagged template (section 6.9). It cannot take type arguments.
- A struct literal (`Ident TypeArgs? "{"`) is not available in a `CondExpr`.
- `FieldInit` without `: Expr` uses the variable of the same name. The same holds for `JsonField`.
- In a `JsonField`, a `{` straight after the `:` starts a nested JSON object.
- An array literal may be written empty, but the verifier rejects it.
- The `&` borrow form parses anywhere an expression can appear. The verifier accepts it only as a call argument (INV-1).
- `..` is not an operator. It appears only in slice views and range `for` headers.
- The source text inside `${...}` is parsed as one `Expr`. Anything after the expression is an error, and errors are reported at their position in the file.

---

## 4. Types

### 4.1 Primitive types

| Type | Meaning |
| --- | --- |
| `i8` `i16` `i32` `i64` | Signed integers |
| `u8` `u16` `u32` `u64` | Unsigned integers |
| `int` | Signed integer of the platform word size |
| `f32` `f64` | Floating point |
| `bool` | `true` or `false` |
| `string` | Immutable byte string: pointer and length |
| `Json` | A string that holds JSON text (section 6.10) |

An integer literal has type `i32` unless the context expects another integer type. A float literal has type `f64` unless the context expects `f32`. A character literal has type `u8`.

There are no implicit conversions. Both operands of an arithmetic, bitwise or comparison operator must have the same type. Convert with `as`.

### 4.2 Value types

- **Named types**: a struct, enum, union or alias, with type arguments if generic (`Pair<i32, string>`).
- **Fixed arrays** `[N]T`. `N` is a positive integer literal or the name of an integer constant. Arrays are values; assigning one copies it.
- **Function pointers** `fn(T1, T2): R`. Parameters are value types. The return type cannot be a slice, list, map or arena. A function pointer holds no captured state.
- **Handles** `Handle<Iso>`, the address of a running isolate of type `Iso`.

### 4.3 Non-value types

These types can be the type of a local variable or a parameter. They cannot be stored in a struct, union, array or constant, cannot be the target of an alias, and cannot be returned.

- **Slices** `T[]`: a view of contiguous elements in an arena, pool, list or stack array.
- **`List<T>`**: a growable sequence allocated from an arena or pool.
- **`Map<K, V>`**: a hash map allocated from an arena or pool.
- **`Arena`**: an allocator. It appears only as the parameter type `&mut Arena`. It cannot be the type of a variable.

### 4.4 References

`&T` and `&mut T` are parameter modes, not types. They can wrap any `Type`, including a slice, list, map or `Arena`. Section 9.1 gives the rules.

### 4.5 Operators and types

| Operator | Operands | Result |
| --- | --- | --- |
| `+` | two values of one numeric type, or two strings | same type |
| `-` `*` `/` | two values of one numeric type | same type |
| `%` `&` `\|` `^` `<<` `>>` | two values of one integer type | same type |
| `<` `<=` `>` `>=` | two values of one numeric type | `bool` |
| `==` `!=` | two values of one primitive type or one enum type | `bool` |
| `&&` `\|\|` `!` | `bool` | `bool` |
| unary `-` | numeric | same type |
| `~` | integer | same type |

Structs, unions and arrays cannot be compared with `==`.

Compound assignment `+=` `-=` `*=` `/=` needs a numeric target. `%=` `&=` `|=` `^=` `<<=` `>>=` need an integer target.

`expr as T` is allowed when the two types are equal, when both are numeric, from an enum to an integer type, from an integer type to an enum, and between `string` and `Json`.

---

## 5. Declarations

### 5.1 Modules, `import` and `pub`

A program is an entry file plus every file it imports, directly or indirectly.

```tide
import "math.tide";            // flat: names are used directly
import "geometry" as geo;      // qualified: geo.area(...), geo.PI
import "std/strings";          // standard library module
```

Import paths resolve in this order:

1. A path that starts with `std/` is a file in the compiler's `std` directory.
2. A path that starts with `./` or `../`, or that names an existing file relative to the importing file, is that file.
3. Otherwise the first path segment names a package in `tide_modules/` of the enclosing project (section 10).

The `.tide` extension may be omitted. Each file is loaded once. A cycle of imports is an error.

With `as alias`, the functions, extern functions and constants of the imported file are reached as `alias.name`. An extern declared with `as`, such as `extern "tide:tidetime" fn sleep_ms(ms: i32): void as time_sleep_ms;`, answers to both names under an alias: with `import "std/time" as time;`, `time.sleep_ms(...)` and `time.time_sleep_ms(...)` call the same procedure. The declared name is available only when no other name in the module already uses it and the extern is not private. Types are not namespaced: struct, enum, union, alias, trait and isolate names are global to the whole program, with or without an alias, and two files that declare the same type name conflict.

`pub` marks a declaration as exported. Visibility is opt-in per file: a file with no `pub` on any constant, type or function exports everything. In a file that uses `pub` at least once, the constants, functions and extern functions without `pub` are private, and another file that names them gets a load error. `main` is never private.

The loader enforces `pub` for functions, extern functions, constants, structs, enums, unions and type aliases, in every place a name can appear, including test blocks and isolate handlers. A value of a private type can be held without naming the type, for example as the result of a public function. `pub` is not enforced for isolates and traits.

### 5.2 Constants

```tide
const MAX_USERS: i32 = 64;
```

A constant needs a type and a value. The type must be a value type. An integer constant whose value is built from literals, other constants and integer operators can be used as an array length.

### 5.3 Type aliases

```tide
type UserId = u64;
type Maybe<T> = Option<T>;
```

An alias names a value type. It cannot name a slice, list, map or arena. A cycle of aliases is an error.

### 5.4 Structs

```tide
struct Meta {
    env: string = "prod";
    version: i32 = 1;
}

struct Service {
    use Meta;
    name: string;
    latency_ms: i32;
}
```

A field has a name, a type and an optional default expression. Field types must be value types.

**Struct literals.** `Service { name: "api", latency_ms: 3 }` builds a value. `Service { name }` is short for `Service { name: name }`. For each field the literal does not mention:

1. If the field has a default expression, the default is used.
2. Otherwise, if the field's type is a primitive, an array, a struct, an enum, or a union with a payload-free variant named `None`, the field is zero: `0`, `false`, `""`, the first enum variant, each array element and struct field zero in turn, or `None`.
3. Otherwise the literal is rejected (INV-5).

A default expression is type-checked where the struct is declared. It can name constants and functions. It cannot name a local variable of the function that writes the literal.

**Embedding.** `use Base;` embeds the struct `Base`. The fields and methods of `Base` are reachable directly on the outer struct (`svc.env`), and a literal of the outer struct may set them. A field or method declared on the outer struct hides an embedded one of the same name. A struct cannot embed itself.

A struct that contains itself by value, directly or through other structs and unions, is rejected as infinitely sized.

### 5.5 Enums

```tide
enum Color { Red, Green, Blue }
```

An enum has at least one variant. A value is written `Color.Red`. Enums compare with `==` and `!=` and cast to and from integer types with `as`.

### 5.6 Unions

```tide
union Shape {
    Circle: f64;
    Rect: Size;
    Empty;
}
```

A union is a tagged sum. Each variant has a name and at most one payload, which must be a value type. A union has at least one variant.

A variant with a payload is built with `Shape.Circle(1.5)`. A variant without one is written `Shape.Empty`. For a generic union the type arguments follow the union name: `Option<i32>.Some(4)`, `Option<i32>.None`.

Inside a function whose return type is a union, a call to a bare variant name that has a payload is read as that union's constructor. This is what lets `return Ok(v);` and `return Err("bad");` work in a function that returns `Result<T, E>`. The rule looks only at the enclosing function's return type, so it does not apply in a `void` function, a test block or an isolate handler. It does not cover payload-free variants; write `Option<i32>.None`.

The payload of a union value is read with `match` (section 6.5).

### 5.7 `Option<T>` and `Result<T, E>`

These are ordinary generic unions declared in `std/result`:

```tide
pub union Option<T> { Some: T; None; }
pub union Result<T, E> { Ok: T; Err: E; }
```

A program that uses them must `import "std/result";`. The operators `?` and `??` (section 6.7) work on any union with variants named `Ok`/`Err` or `Some`/`None`.

### 5.8 Functions

```tide
fn area(w: f64, h: f64): f64 {
    return w * h;
}
```

A parameter is passed by value (`x: T`), by shared reference (`x: &T`) or by mutable reference (`x: &mut T`). A function cannot return a slice, list, map or arena.

A non-`void` function must return on every path (INV-5).

A function name used as a value has the type `fn(P1, P2): R`, provided every parameter is a by-value value type.

Program entry is `fn main(): void`. `main` may instead return a value, which is discarded.

### 5.9 Methods

```tide
impl Service {
    pub fn is_slow(&self): bool { return self.latency_ms > 100; }
    fn bump(&mut self): void { self.latency_ms += 1; }
}
```

`impl Type { ... }` declares functions attached to `Type`. A method's first parameter may be a receiver: `&self`, `&mut self`, or `self` (by value). `x.is_slow()` passes `x` as the receiver. A `&mut self` method needs a mutable receiver.

A method is compiled as a function named `Type__method`. A method without a receiver has no call syntax of its own; it is called as `Type__method(...)`.

### 5.10 Traits

```tide
trait Summarizable {
    fn summary(&self): string;
}

impl Summarizable for Service {
    fn summary(&self): string { return self.name; }
}
```

A trait is a set of method signatures. `impl Trait for Type` declares that `Type` implements it and supplies the methods.

The compiler checks that the trait exists and that `Type` has a method with each required name. It does not compare parameter or return types with the trait's signatures. Traits have no default methods, and there are no trait objects.

### 5.11 Generics

```tide
struct Box<T> { value: T; }

impl<T> Box<T> {
    fn get(&self): T { return self.value; }
}

fn describe<T: Summarizable>(item: &T): string {
    return item.summary();
}
```

Structs, unions, type aliases and functions take type parameters. A type parameter of a function or of an `impl` block may carry bounds: `T: A + B` requires an `impl` of each named trait for the type argument.

Every use with concrete type arguments produces one concrete copy (`Box<i32>` becomes the struct `Box__i32`). The verifier checks each copy, so a generic body is checked once per instantiation, against the real types, and not against its bounds. A generic function that is never called is not checked.

At a call, type arguments are written (`describe<Service>(&svc)`) or inferred from the argument types. When inference fails, the compiler asks for explicit arguments. A generic struct literal always needs them: `Box<i32> { value: 1 }`.

Bounds are written on struct, union and alias type parameters too, but the compiler ignores them there.

### 5.12 Extern functions

```tide
extern "core:math" fn sqrt_f64(x: f64): f64 as sqrt;
extern fn puts(s: string): i32;
```

With a package string, the declaration binds a procedure of that Odin package. `as name` gives it a local name. Without a package string, it declares a C function. The compiler does not check that the signature matches the foreign procedure; `odin check` does.

### 5.13 Tests

```tide
test "arena allocation works" {
    assert(1 + 1 == 2, "math");
}
```

A `test` block is a `void` function with no parameters. `tide test` collects the blocks of every `*_test.tide` file. Inside a test, a failed `assert` marks the test failed and the run continues with the next test. Outside a test, a failed `assert` stops the program.

---

## 6. Statements and expressions

### 6.1 Variables

```tide
let name = "tide";        // immutable, type inferred: string
var count: i64 = 0;       // mutable, type given
```

Every variable has an initializer. When the type is omitted it is the type of the initializer. A name can be declared once per scope; an inner scope may reuse a name from an outer one.

`_ = expr;` evaluates `expr` and discards the result.

### 6.2 Assignment

The target is a variable, a field path, or an indexed element of a slice, array or list. The root variable must be mutable (INV-2). `.len` cannot be assigned.

### 6.3 `if` and `while`

The condition has type `bool`. Parentheses are optional. `else if` chains.

### 6.4 `for`

```tide
for (var i = 0; i < n; i += 1) { ... }   // C-style
for i in 0..n { ... }                     // i = 0, 1, ..., n-1
for i in 0..=n { ... }                    // i = 0, 1, ..., n
for (let x of xs) { ... }                 // each element
for (let i, x of xs) { ... }              // index and element
for (let k, v of counts) { ... }          // map: key and value
```

Parentheses around the header are optional in all forms.

In a range loop the variable has type `i32` and both bounds are `i32` expressions. The end bound is evaluated on every pass.

`for ... of` iterates a slice, an array, a `List`, a `Map` or a `string`. Over a string the element is a `u8`. With two names, the first is the index (`i32`) or, for a map, the key. With one name over a map, it is the key. The loop variables are immutable. Map order is unspecified.

`break` leaves the nearest loop. `continue` starts its next pass.

### 6.5 `match`

```tide
match shape {
    case Circle(r) if r > 100.0 { println("big"); }
    case Circle(r) { println(r); }
    case Rect(_) | Empty { println("other"); }
}
```

The subject is a union, an enum or a primitive.

- For a union, a pattern is a variant name, optionally with a binding for the payload. The binding is immutable. `_` as the binding ignores the payload.
- For an enum, a pattern is a variant name.
- For a primitive, a pattern is a literal: integer (optionally negative), character, string or boolean.

An arm may list several patterns separated by `|`. An arm may carry a guard, `if cond`; the arm is taken only when the pattern matches and the guard is `true`. Arms are tried in order.

A `match` must be exhaustive (INV-5): every variant has an unguarded arm, or there is a `default` arm. A match on a primitive needs `default`, except a `bool` match with both `true` and `false`.

**Match expressions.** `match` in expression position yields a value. Each arm is `pattern => expr`, separated by an optional `,` or `;`. All arms have the same type.

```tide
let label = match status {
    case 200 | 201 | 204 => "ok",
    case 404 => "missing",
    default => "other"
};
```

A match expression can stand wherever an expression can, including the condition of `if`, `while` or `for`.

### 6.6 `defer`

`defer stmt;` or `defer { ... }` runs when the enclosing block exits, whether by reaching the end, `return`, `break` or `continue`. Deferred statements run in reverse order. A deferred body cannot contain `return`, `break` or `continue`.

### 6.7 `?` and `??`

`expr?` applies to a union with `Ok`/`Err` or `Some`/`None` variants. If the value is `Ok(v)` or `Some(v)`, the result is `v`. Otherwise the enclosing function returns the `Err` or `None` at once. The enclosing function must return a union that has the same failing variant, and for `Err` the payload types must be equal.

`a ?? b` yields the payload of `a` when `a` is `Some` or `Ok`, and `b` otherwise. `b` has the payload type. On a `Json` value, `a ?? b` reads `a` as the type of `b` (`string`, an integer type or `bool`) and yields `b` when the value is missing or of another kind.

`?` can stand wherever an expression can, including a condition, the init or step of a `for`, and the subject of a `match`. On the right of `&&` or `||` it runs only when the left side lets the right side run.

### 6.8 Lambdas

```tide
let double = fn(x: i32): i32 => x * 2;
let total = fold(xs, 0, fn(a: i32, b: i32): i32 { return a + b; });
```

A lambda is an anonymous function. With `=>` the body is one expression; with a block it is a function body. Without a return type the lambda is `void`.

A lambda does not capture. The parser lifts it to a top-level function, and its body sees only its own parameters, constants and other functions. A lambda that names a local variable of the surrounding function is rejected as an undefined variable. Its value is a plain function pointer.

### 6.9 Strings

A `string` is an immutable sequence of bytes. `s.len` is its length in bytes, `s[i]` is a `u8`, and `s[lo..hi]` is a string view of the bytes from `lo` up to but not including `hi`. Strings compare with `==` and `!=` and concatenate with `+`.

**Interpolation.** `"total: ${n + 1}"` builds a string from the literal parts and the values of the expressions. Any non-`void` value can be interpolated. Raw strings interpolate the same way. `\$` in a `"..."` string and `\${` in a raw string write a literal `$`.

**Methods.**

| Method | Result |
| --- | --- |
| `s.trim()` | `string` without leading and trailing whitespace |
| `s.lower()`, `s.upper()` | `string` in the other case |
| `s.contains(t)`, `s.starts_with(t)`, `s.ends_with(t)` | `bool` |
| `s.index_of(t)` | `i32`, the byte index of `t` or `-1` |
| `s.slice(lo, hi)` | `string` |
| `s.parse_i64(fallback)` | `i64`, or `fallback` when `s` is not an integer |

**Tagged templates.** `` tag`text ${a} more ${b}` `` calls the function `tag` with two slices: the literal parts (`string[]`, one more than the number of values) and the values, each encoded as JSON (`Json[]`). The tag function must have exactly that signature, `fn tag(parts: string[], values: Json[]): R`. The result is whatever `tag` returns. This lets a tag build a parameterized query without splicing values into text.

**`@embed`.** `@embed("path")` is a string literal whose content is the file at `path`, read at compile time. The path is relative to the source file.

How strings are stored is in section 7.5.

### 6.10 JSON

**Encoding.** `json(expr)` encodes any value as JSON text. `json { key: expr, other, nested: { k: v } }` encodes an object. A key may be an identifier, a keyword or a string literal. Both forms have type `string`.

**Decoding into a type.** `json_parse<T>(s)` decodes the string `s` into a value of type `T`. Missing or mismatched fields are left at their defaults; the call does not fail. `json_try_parse<T>(s)` returns `Result<T, string>` and yields `Err` with a message when the text is not valid JSON for `T`; it needs `import "std/result";`. A field of type `Option<U>` decodes to `None` when the key is absent. Both functions also accept the form `json_parse(T, s)`.

**The `Json` type.** A `Json` value holds JSON text and is read without declaring a type for it. `json_from(s)` or `s as Json` turns a string into `Json`.

| Expression | Result |
| --- | --- |
| `j.key` | `Json`, the member `key` |
| `j[i]` | `Json`, the array element |
| `j.len` | `i32`, the array length |
| `j.str()` | `string` value, or `""` |
| `j.i64()` | `i64` value, or `0` |
| `j.bool()` | `bool` value, or `false` |
| `j.raw()` | `string`, the JSON text |
| `j.compact()` | `string`, the JSON text without insignificant whitespace |
| `j.is_valid()` | `bool` |
| `j.has(key)` | `bool` |
| `j ?? fallback` | value read as the type of `fallback` |

The string methods `trim`, `lower`, `upper`, `contains`, `starts_with` and `ends_with` also apply to a `Json` value and act on its string value.

### 6.11 Built-in functions

| Function | Meaning |
| --- | --- |
| `print(a, b, ...)`, `println(a, b, ...)` | Write the arguments, separated by spaces |
| `assert(cond)`, `assert(cond, msg)` | Stop, or fail the current test, when `cond` is `false` |
| `clamp(v, lo, hi)` | `v` limited to `lo..hi`; three values of one numeric type |
| `json_from(s)` | `s` as `Json` |
| `alloc(a, T, n)` | A slice of `n` zeroed `T` from arena or pool `a` |
| `spawn`, `send`, `after`, `self_handle`, `run_isolates`, `stop_isolates` | Section 8.1 |

`print`, `println`, `assert` and the six isolate functions cannot be redefined.

---

## 7. Memory

### 7.1 Stack values

Locals, parameters, structs, unions and fixed arrays are values. They live in the frame of the function that declares them and are copied on assignment and when passed by value.

### 7.2 Arenas

```tide
arena scratch(4096) {
    var buf = alloc(scratch, u8, 256);     // or scratch.alloc(u8, 256)
    ...
}
```

`arena name(bytes) { ... }` reserves `bytes` bytes for the block. The size is an integer literal; the default is 65536. The buffer is part of the function's stack frame. Allocation moves a pointer forward. Nothing is freed until the block ends, and then all of it is.

Two active arenas cannot have the same name.

A function allocates in its caller's arena through a parameter of type `&mut Arena`, and the caller passes `&mut name`.

### 7.3 Pools

```tide
pool mem {
    var items = mem.list(i32, 8);
    ...
}
```

A `pool` is used like an arena and takes no size. It allocates from the system heap and tracks what it hands out. Memory that a list or map gives up when it grows is returned to the system straight away, so a long-running pool does not grow with every reallocation. Everything still held is released when the block ends. A pool is passed to functions as `&mut Arena`, like an arena.

### 7.4 Slices, lists and maps

**Slices.** `alloc(a, T, n)` yields a `T[]` of `n` zeroed elements. `xs[lo..hi]` is a view of a slice, a list or a fixed array; it shares storage with its source. `xs.len` is the element count.

**Lists.** `a.list(T)` or `a.list(T, cap)` creates an empty `List<T>`.

| Operation | Meaning |
| --- | --- |
| `l.push(x)` | Append |
| `l.pop()` | Remove and return the last element |
| `l.clear()` | Remove all elements |
| `l[i]`, `l[i] = x` | Read or write an element |
| `l[lo..hi]` | Slice view |
| `l.len` | Element count |

**Maps.** `a.map(K, V)` or `a.map(K, V, cap)` creates an empty `Map<K, V>`.

| Operation | Meaning |
| --- | --- |
| `m.set(k, v)` | Insert or replace |
| `m.get(k, fallback)` | The value for `k`, or `fallback` |
| `m.has(k)` | `bool` |
| `m.del(k)` | Remove |
| `m.len` | Entry count |

A map is not indexed with `[ ]`.

`push`, `pop`, `clear`, `set` and `del` need a mutable binding.

A slice, list or map cannot outlive the arena, pool or array it points into. Section 9.4 gives the rule and its limits.

### 7.5 String memory

A string literal is static. It is part of the program image and is never freed.

A string built at run time is allocated in the *scratch* region of the thread that builds it. This covers interpolation, `+`, case conversion, JSON encoding, and every string returned by the standard library. A run-time string is not allocated in an `arena` or a `pool`, and the end of an `arena` or `pool` block does not free it. The runtime piece is `runtime/tidestr`; the compiler's analysis is `src/scratch.ts`.

**Loops release scratch.** A `while`, `for` or `for ... of` loop marks the scratch region before it starts and releases back to that mark at the end of every pass. Before it releases, it moves the strings that must survive. A loop that builds strings therefore uses memory in proportion to what it keeps, not to how many passes it has run.

**What is kept.** The kept strings are those reachable from the mutable variables and `&mut` parameters that are declared outside the loop body and that the body mentions. The compiler walks each of these through structs, unions and fixed arrays to find the strings in it.

**Loops that build no strings.** A loop whose body has no interpolation, no string `+`, no JSON expression and no call of any kind cannot build a string. It is compiled exactly as written, with no mark.

**When a loop does not release.** A loop that builds strings still does not release in these cases:

- Its body can write strings into storage the compiler cannot walk cheaply: a `List`, `Map` or slice of strings declared outside the loop.
- It is a `for ... of` loop over something other than a plain variable or field path. An iterable expression could itself allocate in scratch.
- It is inside the body of a `parallel for`.

Such a loop still runs correctly. Its scratch is held until an enclosing loop releases, or until the thread ends.

**Leaving a loop.** `continue` and `break` leave through the release. `return` skips it, so the returned value stays valid.

**Threads with their own scratch.** Marks act only on a thread whose temporary allocator is Odin's default. On other threads, which are the HTTP `serve` workers and Tina isolates, a mark does nothing, and the runtime that owns the thread frees its scratch after each request or each isolate turn.

**Standard library.** The standard library never returns a string that points into its own state. It returns a copy in scratch.

**Not covered.**

- Recursion that builds strings without a loop. Nothing releases between the calls; the scratch grows until an enclosing loop releases or the thread ends.

---

## 8. Concurrency

### 8.1 Isolates

```tide
union CounterMsg { Add: i32; Done; }

isolate Worker {
    total: i32;

    init() { self.total = 0; }

    on (msg: CounterMsg) {
        match msg {
            case Add(n) { self.total += n; send(sender, CounterMsg.Add(self.total)); }
            case Done { stop_isolates(); }
        }
    }

    on_timer (tag: i32) { println("tick", tag); }
}

fn main(): void {
    run_isolates(1, Worker);
}
```

An isolate is a unit of state with a mailbox. Its fields follow the struct rules: value types only. It has up to three handlers:

- `init()` runs once when the isolate is spawned.
- `on (msg: T)` runs for each message. `T` is the isolate's message type. Inside the handler, `sender` is an `i64` that identifies the isolate that sent the message.
- `on_timer (tag: i32)` runs when a timer set with `after` fires.

In every handler `self` is a mutable reference to the isolate's fields. Handlers of one isolate never run at the same time, so its fields need no locks.

| Function | Meaning |
| --- | --- |
| `spawn(Iso)` | Start an isolate of type `Iso`; returns `Handle<Iso>` |
| `send(target, msg)` | Queue `msg` for `target`, a `Handle<Iso>` or an `i64`; returns `i32`, `0` on success and `-1` on failure |
| `after(delay_ms, tag)` | Deliver `tag` to this isolate's `on_timer` after `delay_ms` milliseconds |
| `self_handle()` | This isolate's address as `i64` |
| `run_isolates(shards, Root)` | Start the runtime on `shards` threads with one `Root` isolate; does not return until the runtime stops |
| `stop_isolates()` | Stop the runtime and exit the process |

When `target` is a `Handle<Iso>`, `msg` must have the message type of `Iso`, and `Iso` must have an `on` handler. When `target` is an `i64`, such as `sender`, the compiler cannot know which isolate it names. It checks that `msg` has the message type of at least one isolate in the program. At run time the receiver drops a message that is smaller than its message type and reads any other as its message type.

A message is copied by value into the receiver's mailbox. The verifier rejects a slice, list, map, arena or reference as a message.

A message type cannot hold a `string` or a `Json`, alone or inside a struct, union or array. Neither can the fields of an isolate. A handler builds its strings in scratch memory that the runtime resets when the handler returns, so a string would not outlive the handler that built it, and a copy of it in another isolate's mailbox would point at memory the sender has given back. Messages and isolate state carry numbers, enums, handles, and structs and unions made of them. A handler can still build and print strings while it runs.

The runtime uses at most 8 shards. Each isolate type has room for 64 instances and each mailbox holds 64 messages.

### 8.2 `parallel` blocks

```tide
parallel {
    task sum_range(&data, 0, mid, &mut left);
    task sum_range(&data, mid, n, &mut right);
}
```

Each `task` is a call to a named function. The tasks run at the same time on separate threads, one per task, with the last on the calling thread. The block ends when all have returned. A block has at least one task.

The verifier compares the arguments of the tasks (INV-3): a variable borrowed with `&mut` in one task cannot appear in another task, by borrow or by value.

### 8.3 `parallel for`

```tide
parallel for (let i, x of data) {
    data[i] = heavy(x);
}
```

`parallel for` runs the passes of a `for ... of` loop on up to 16 threads, each taking a contiguous range of indices. The iterable must be a variable of slice or fixed-array type. The loop ends when every pass has run.

In the body:

- A variable declared outside the loop cannot be changed: not assigned, not borrowed with `&mut`, not the receiver of a `&mut self` method, and not grown or shrunk with `push`, `pop`, `clear`, `set` or `del`. The exception is the element `seq[i]` (or a field of it), where `seq` is the iterable and `i` is the loop's own index variable.
- `return` is rejected, and so is a `break` that would leave the `parallel for`. An ordinary loop inside the body can `break`.
- Outer variables that the body reads are copied into each thread. A slice, list or map copied this way still shares its storage with the original, which is why the body may only read it.

---

## 9. Static safety invariants

The verifier runs after generics are expanded. It reports errors under the codes `INV-1` to `INV-5`, plus `TYPE` for type errors and `SCOPE` for unknown or duplicate names. It collects one error per top-level statement of a function body and continues, so a run can report several errors.

Each subsection states what is enforced and then what is not.

### 9.1 INV-1: references and arena-backed values are not stored

Enforced:

- A slice, `List`, `Map` or `Arena` cannot be the type of a struct field, an isolate field, a union payload, a constant, a type alias target, or a function return (including the return of a function-pointer type). An array literal cannot hold them.
- `Arena` cannot be the type of a variable. A parameter of type `Arena` must be `&mut Arena`.
- A borrow, `&x` or `&mut x`, is accepted only as an argument of a function call or a method call. In any other position it is an error.
- A reference parameter cannot be copied. It cannot initialize a variable, be assigned to something, be returned, be stored in a struct or union, be passed where a value is expected, be cast, or be an operand of a unary or binary operator.
- What a reference parameter can do: have a field read, be indexed, have `.len` read, be the receiver of a method call, be the subject of `match` or `for ... of`, be passed on to another reference parameter, and, when it is `&mut`, be assigned to.
- The message argument of `send` cannot be a reference, slice, list, map or arena. The message type of an `on` handler cannot be one either.
- A message type and the fields of an isolate cannot hold a `string` or a `Json`, directly or inside a struct, union or array (section 8.1).

Because nothing can hold a reference, a borrow lasts exactly as long as the call it is passed to.

A consequence: a `&i32` or `&mut i32` parameter cannot be read in an expression such as `x + 1`. A reference to a primitive can only be assigned to or passed on.


### 9.2 INV-2: bindings are immutable unless declared mutable

Immutable: `let` variables, constants, by-value parameters, `&T` parameters, `match` bindings, and the variables of `for ... of`. Mutable: `var` variables, `&mut T` parameters, and the index variable of a range loop.

Enforced:

- The root variable of an assignment target must be mutable. Assigning to a constant is an error.
- The root variable of a `&mut` borrow must be mutable. A constant cannot be borrowed at all.
- A `&T` parameter cannot be passed on as `&mut T`.
- `push`, `pop`, `clear`, `set`, `del` and `&mut self` methods need a mutable receiver. The receiver is followed to its root variable, so `o.inner.bump()` is rejected when `o` is a `let`.
- `.len` cannot be assigned.
- The storage of an immutable binding cannot be bound to a mutable one. A slice, list or map that is a `let`, a by-value parameter, or a view of an immutable array cannot initialize a `var` or be assigned to one. Without this rule elements could be written through the copy.

### 9.3 INV-3: one writer at a time

Enforced, within one call of a function or a method:

- Borrows are tracked by root variable. `&mut x`, `&mut x.f` and `&mut x[i]` all borrow `x`. A slice variable made by `var s = x[lo..hi]` borrows `x` as well as `s`.
- A variable borrowed with `&mut` cannot be borrowed again in the same call, with `&` or `&mut`. Any number of `&` borrows may coexist.
- The receiver of a method call is a borrow of its root variable: `&mut` when the method takes `&mut self`, `&` when it takes `&self`. `a.set(&mut a)` is rejected.
- A slice, list or map passed by value still points at its variable's storage, so it counts as a `&` borrow of that variable. `f(&mut xs, xs)` and `f(&mut xs, xs[0..2])` are rejected.
- An arena or pool can be passed as `&mut Arena` once per call.
- Passing a reference parameter on counts as a borrow of that parameter.

Enforced, across the tasks of a `parallel { }` block:

- A variable borrowed with `&mut` in one task cannot be named anywhere in the arguments of another task, as a borrow or as a value. Every expression in the arguments is examined, whatever its form.

Enforced, in the body of a `parallel for`:

- A variable declared outside the body cannot be assigned, borrowed with `&mut`, be the receiver of a `&mut self` method, or have `push`, `pop`, `clear`, `set` or `del` called on it. The one exception is the element of this pass, `seq[i]`, where `seq` is the sequence and `i` the index variable of the loop.
- `return` is rejected. `break` is rejected when it would leave the `parallel for` itself; in an ordinary loop inside the body it is allowed.
- The sequence is a slice or a fixed array held in a variable. A `List` or a `Map` is rejected.

Not enforced:

- The check follows a slice variable to the arrays, slices and lists it was made from, so two views of one array count as one variable. It does not compare ranges: `arr[0..2]` and `arr[2..4]` do not overlap, and passing one with `&mut` beside the other is still rejected.
- A task of a `parallel { }` block is checked through its arguments. What the called function does with a constant or with another function is not examined, and needs no check: neither can be written.

### 9.4 INV-4: no value outlives the memory it points into

Every scope has a depth. Parameters are at depth 0. The function body is at depth 1. Each nested block (`if`, loop, `match` arm, `arena`, `pool`, `defer`) is one deeper. An arena or pool has the depth of its own block. An `&mut Arena` parameter counts as depth 1.

Every slice, list and map value has a provenance depth:

- `alloc`, `.list` and `.map` give the depth of the arena or pool.
- A view `s[lo..hi]` of a slice or list has the provenance of `s`.
- A slice, list or map parameter has depth 1, by value or by reference. Its storage belongs to the caller and may end before another parameter's does.
- A view of a fixed-array variable has the depth at which the array is declared. A view of an array parameter has depth 1.
- A view of a fixed array reached any other way, such as through a field, has the depth of the current scope.
- A copy keeps the provenance of its source.

Enforced:

- An assignment to a slice, list or map variable is rejected when the value's provenance is deeper than the variable's declaration. The variable's provenance is raised to that of each value assigned to it.
- With INV-1, a variable is the only place one of these values can be kept: they cannot be returned or stored.
- Nothing of depth 1 or more can be assigned to a `&mut T[]`, `&mut List<T>` or `&mut Map<K, V>` parameter, which is at depth 0. A function can change the elements such a parameter points at, and can grow a list or map through it, but cannot make it point at other storage.
- A list cannot grow while something else points into it:
  - Inside `for ... of` over a list or a map, the variable walked cannot have `push`, `pop`, `clear`, `set` or `del` called on it and cannot be borrowed with `&mut`.
  - A view `xs[lo..hi]` of a list cannot be stored in a variable. It can be used where it is written: indexed, walked, or passed to a function. Passed alongside `&mut xs` it is rejected by INV-3.
  - A list or map variable cannot be copied into another variable. Two copies would grow the same storage, each without the other's knowledge. Pass it with `&` or `&mut`.

Not enforced:

- **Bounds and capacity are run-time matters.** Index and slice bounds are checked when the program runs. The size of an `arena` is not checked against what is allocated from it.
- **Strings are outside this invariant.** A `string` has no provenance. Section 7.5 describes where strings live.

### 9.5 INV-5: initialization, exhaustiveness and control flow

Enforced:

- Every `let` and `var` has an initializer of its declared type. A type cannot be inferred from a `void` expression.
- A struct literal gives every field a value, a default or a zero value (section 5.4). Unknown and repeated fields are errors.
- A `match` statement on a union or enum covers every variant with an unguarded arm or has `default`. A guarded arm never counts toward coverage. A repeated unguarded arm is an error. A match on a primitive has `default`, or is a `bool` match with both values. A literal pattern has the subject's type, and a guard is a `bool`.
- A match expression has at least one arm, follows the same rules, and all its arms have one type.
- `break` and `continue` appear only inside a loop.
- `return`, `break` and `continue` do not appear inside `defer`.
- A non-`void` function returns on every path. A path returns when it ends in `return`, in an `if`/`else` whose branches both return, in a `match` whose arms all return, or in an `arena` or `pool` block whose body returns. A loop never counts as returning.
- `?` appears only in a function whose return type can carry the failure.
- Names are unique: types, constants, functions, parameters within a function, fields within a struct, variants within an enum or union, and variables within a scope.
- Type aliases do not form a cycle. Structs and unions do not contain themselves by value, through a field or through a `use` embedding. Files do not import each other in a cycle.
- The arguments of every built-in method have the types the method takes.
- A struct field default is checked once, where the struct is declared. It can name constants and functions, not local variables.

Not enforced:

- There is no check for unreachable code or unused variables.

### 9.6 Known gaps and defects

The items below are behaviours of the current compiler that differ from what the rest of this document would lead a reader to expect. Each is a defect to fix, not a language rule.

Parsing:

- `name<A, B>(...)` is read as a generic call when every argument is plainly a type: a name this file declares as a type, or a capitalised name this file does not declare as a constant. A comparison chain `a < LIMIT > (c)` where `LIMIT` is a constant imported from another file is therefore still read as a generic call.
- Only a name can be called. The grammar of section 3.4 gives `( )` as a postfix of any expression, but `pick(true)(10)` and `table[0](3)` are `PARSE` errors, and a call through a function-typed field, `op.run(3, 4)`, is a `TYPE` error.
- `let x: i32;` is refused by the parser with the code `PARSE`, though its message names INV-5.

Checking:

- An integer literal outside the range of its type (`let y: u8 = 256;`) passes the verifier. The Odin build refuses it.
- A constant index outside a fixed array (`a[5]` on a `[3]i32`) passes the verifier. The Odin build refuses it.
- `case Circle(r) | Square(r)` is accepted when the two payloads have different types.
- `pub` is not enforced on methods. A method without `pub` on a `pub` struct can be called from another file.
- An extern function passed as a value (`apply(math_sqrt, 4.0)`) passes the verifier and then fails in the interpreter and in the Odin build.
- `spawn` and `send` outside `run_isolates` pass the verifier.
- `impl Trait for Type` compares parameter and return types with the trait and reports a mismatch as `TYPE`. Section 5.10 says they are not compared.

Generics:

- Trait bounds on the parameters of a generic type alias are parsed and dropped. Bounds on functions, structs and unions are checked.
- `impl Trait for Type` is compared with the trait as written. A method that spells a parameter type through a type alias where the trait spells the underlying type is reported as a mismatch.
- A method with a type parameter of its own on a generic type cannot be called: `b.with("s")` reports a wrong number of type arguments, and `b.convert<string>(f)` is read as a field.
- A type argument is not inferred through `&List<T>`, `&Map<K, V>`, a view of a list, or a parameter that appears only as the return type of a function type. It has to be written.
- A trait implemented on an embedded struct (`use`) does not satisfy a bound for the outer struct, though the method can be called on it.
- A struct literal and an `impl` cannot name a struct through a type alias (`type P = Point; P { x: 1, y: 2 }` is "Unknown struct").

Modules:

- Inside a module imported with `as alias`, a named function passed as a value (`apply(twice, 5)`) is not found. Calling it directly works.
- `@embed` is not resolved inside a `match` guard or an isolate handler.
- Importing one file both plainly and with `as` breaks the alias: `import "open"; import "open" as o; o.double(2)` is "Unknown function". The same happens when an aliased file imports a file the importer also imports plainly.
- `import "std/text" as t;` does not compile: the constant that sizes its arrays is not found under the alias.
- A `task` call through an alias needs the loader, so it works in a program built from files and not in source passed directly to the compiler API.

The reference interpreter:

- Integers above 2^53 are rounded (section 2).
- Of the `std/io` externs it implements the string helpers only. A test that calls the others runs natively.
- `json_try_parse` returns `Ok` with a default where a field has the wrong JSON type. A native build returns `Err`.
- `a ?? b` evaluates `b` only when needed. A native build always evaluates it. The two differ only when `b` has a side effect.
- Float division truncates when both operands hold whole numbers: `7.0 / 2.0` is `3`. A native build gives `3.5`.
- Integers do not wrap at the width of their type, and a narrowing cast keeps the value: `250 + 10` in `u8` is `260`, and `200 as i8` is `200`.
- `s.len`, `s[i]` and `index_of` count UTF-16 units, not bytes, so they differ from a native build for text outside ASCII. `upper` and case-insensitive comparison follow Unicode rules where a native build follows ASCII.
- `parse_i64` accepts a leading integer and ignores the rest (`"12abc"` is 12, `"3.5"` is 3). A native build returns the fallback for those, and reads `"0x10"` as 16 and `"1_000"` as 1000.
- An enum cast is wrong in both directions: `Color.Green as i32` is `NaN`, and `2 as Color` does not equal `Color.Blue`.
- A method on an enum or union value does not run ("Unsupported member call").
- The zero value of an enum or union field is the number 0, not the first variant, so a `match` on it finds no arm.
- A `&mut self` method called on a nested field (`b.c.bump()`) changes a copy.
- An omitted struct-typed field is all zeros. A native build applies the inner struct's field defaults.
- `[N]T{}` with a constant for `N` fails ("consts is not defined").
- The size of an arena is ignored. A native build gives an empty slice, a list that stops growing, or a map that stays empty when the arena is full, with no error (section 9.4).
- An extern of a standard library module imported with `as` runs only under its `as` name: after `import "std/math" as math;`, `math.math_sqrt(9.0)` runs and `math.sqrt_f64(9.0)` does not.
- The externs of `std/json_dyn` are not implemented.
- A program stops after 100,000 steps ("Execution exceeded step limit").
- Output printed before a run-time error or a failed `assert` is lost.
- After `stop_isolates()` the handler and the code after `run_isolates` keep running. A native program exits at the call.
- `tide run` exits with the value `main` returns. A native binary exits with 0.
- Values print differently from a native build: `f64` (shortest form against 17 significant digits), unions, maps, handles, a struct holding a string or an enum, and a sequence of strings.
- `json(...)` encodes differently from a native build for floats, enums, unions, `Option`, maps and a nested `Json` value. `json_parse` differs for a bare number, a fixed-array field and a field of the wrong type, and `Json` reads (`str`, `raw`, `is_valid`, `??`) differ for numbers and `null`.
- Under `tide test`, a failed `assert` ends the test. A native test runs the rest of its body. Output printed by a test is hidden.
- A test block that calls `main()` overflows the stack.

Lowering:

- A JSON `null` for an `Option` field decodes to `Some` of the zero value, not `None`.
- A hoisted `?` or match expression is evaluated before the rest of the expression it is part of, so in `g() + f()?` the call to `f` runs first.
- An array literal with no type annotation is emitted as `[N]i32` whatever its elements are, and `.len` on it does not build. `let a: [3]f64 = [...]` works.
- An array literal cannot be sliced (`[5, 6][0..2]`) or walked (`for (let x of [1, 2, 3])`) directly.
- `parallel for` over a fixed array does not build. Over a slice it does (section 8.3).
- A cast or `~` applied to a literal (`3.99 as i32`, `~6`) does not build. From a variable it does. `- -x` is emitted as `--x`.
- `'\0'` is an invalid rune literal in the Odin emitted.
- A by-value parameter cannot be borrowed: calling a `&self` method on it, or passing `&p`, fails with "Cannot take the pointer address".
- Chained `&self` methods that return a struct (`p.add(q).add(o)`) do not build.
- A method call on a field whose type is written through a type alias is emitted unlowered.
- A field default that calls a function fails with "Undeclared name" when nothing else calls that function.
- A match expression over an enum or union with an unguarded `default` arm fails with "Unhandled switch cases". The statement form builds.
- A match expression whose first arm is a payload binding gets an `i32` temporary unless the variable is annotated.
- A method on an enum whose `match self` names every variant in expression form does not build.
- A lambda with a value body used where `void` is expected (`let f = fn(x: i32) => x * 2; f(2);`) fails with "Expression is not used".
- An arena named `mem`, and a function named after an Odin builtin or keyword (`make`, `distinct`), collide with Odin's own names.
- A statement after `stop_isolates()` or `os_exit(n)` in the same block fails with "Statements after a diverging procedure call are never executed".
- `as` on a C extern renames the linked symbol, so the program does not link. An unused C extern is still emitted, and `extern fn puts(s: string): i32;` from section 5.12 clashes with Odin's own declaration.
- A `json { }` key that is not an identifier (`"full name"`) is emitted as an Odin field name, and `json { list: [1, 2] }` types the field as `i32`.
- A struct with a `Json` field does not decode: the field and those after it stay empty.
- `json_parse` on a field of the wrong type keeps the default, as section 6.10 says, and then stops decoding the members after it.
- `compact()` on a member object can give its keys in a different order from the source.

Packages and tools:

- A dependency written as a bare path, `"mathx": "../mathx"` as in section 10, is refused. `"file:../mathx"` is accepted.
- `tide audit` reads every `.tide` file of a package, and the build checks only the imported ones, so a package can build and still fail its audit on an example file.
- `tide check` on a file with no `main` passes Tide's checks and then reports Odin's "Undefined entry point".
- `tide test` runs in the interpreter unless `--native` is given. The help text says native.
- `tide fmt` does not put spaces around `+ - * / < >`.

The standard library:

- `math_abs_f64` does not build natively.
- `math_round(-2.5)` is `-2` in the interpreter and `-3` natively.
- `http_fetch` and `http_fetch_post` do nothing: the callback never runs and the client is answered 404.
- In the `http_listen` and `http_next` form, headers set with `res_set_header` are not sent, and a request larger than one receive of 16384 bytes is cut. A status code without a known reason is sent as `OK`.
- `sse_publish` returns 1 when any subscriber exists, whatever the topic.
- `fs_mkdir_all` returns `false` for a relative path, and for a directory that exists.
- `fs_append` on a file opened without `FS_APPEND` writes at the start of the file.
- `io_exec` with a bare program name works once in a process and returns -1 afterwards. Its timeout does not end a program whose standard output is open.
- `crypto_b64_decode` and `crypto_buf_push_b64` never report bad input, and `crypto_b64_decode("=")` ends the program. `crypto_rand_hex` gives at most 256 bytes without saying so.
- `json_is_valid("[ ]")` is `false`, and it accepts trailing commas, single quotes and comments. `json_get_raw` and `json_array_get` return an empty string for `null`.
- `str_parse_i64` returns a wrapped number, not the fallback, for a value too large for `i64`.
- `net_recv` after `net_recv_line` or `net_recv_exact` can wait forever for bytes already read into the socket's buffer.
- `time_parse_rfc3339_unix` ignores the zone offset and returns 0 for invalid input.
- `tina_start` does not return when every isolate has finished. A native program with isolates prints `[SYSTEM]` and `[WARN]` lines on standard output.

`odin check` on the generated code is a second line of checking for type errors. It knows nothing of the aliasing, lifetime and data-race rules of this section.

---

## 10. Packages and capabilities

A project is a directory with a `tide.json` manifest:

```json
{
  "name": "my-app",
  "version": "0.1.0",
  "entry": "src/main.tide",
  "dependencies": {
    "nats": { "source": "github:owner/repo/packages/nats@main", "allow": ["net", "io"] },
    "mathx": "../mathx"
  }
}
```

`tide install` fetches each dependency into a content-addressed store (`~/.tide/store`, keyed by SHA-256 of the package's files), records the hash in `tide.lock`, and places the package under `tide_modules/<name>/`. A package has no install scripts. An import whose first segment is a package name resolves into `tide_modules`.

**Capabilities.** A dependency is *pure* unless its entry in `tide.json` grants capabilities with `allow`. There are four:

| Capability | Required when a file of the package |
| --- | --- |
| `io` | imports `std/io` or `std/fs`, or declares an extern from `tide:tideio` or `tide:tidefs` |
| `net` | imports `std/net`, `std/http` or `std/http_client`, or declares an extern from `core:net`, `tide:tidenet`, `tide:tidehttp` or `tide:tideclient` |
| `os` | imports `std/os`, or declares an extern from `core:os` |
| `ffi` | declares a C extern, or an extern from any other Odin package except `core:math`, `core:strings`, `tide:tidebytes`, `tide:tidejson` and `tide:tidecrypto` |

The check runs at compile time, when the loader reads a file under `tide_modules/`. A file that needs a capability its package was not granted stops the build with a `[CAP]` error. `tide audit` reports, for each dependency, whether its hash still matches and which capabilities it uses and holds.

Limits of the check:

- It is static and by declaration. It looks at the `import` and `extern` declarations of each package file. Code in the project itself is not restricted.
- Standard library modules that are not in the table need no capability. These include `std/time`, `std/crypto`, `std/bytes`, `std/text`, `std/strings`, `std/math`, `std/json_dyn`, `std/result` and `std/tina`.
- `io` covers everything in `std/io`, which includes reading environment variables and running other programs.
- Isolates and `parallel` need no capability.

---

## 11. Odin lowering

The emitter writes one Odin file, `package main`. Declarations that `main` (or, under `tide test`, the selected tests) cannot reach are left out. The generated file must pass `odin check`.

Rows marked † build strings. The scratch region of section 7.5 is Odin's `context.temp_allocator`, which is where `fmt.tprintf` and the other calls in those rows allocate.

### 11.1 Declarations

| Tide | Odin |
| --- | --- |
| `import "m.tide";` | The file's declarations are merged into the one output file, dependencies first |
| `import "m.tide" as m;` | Same, with the functions, externs and constants of `m` renamed `m_<n>__name` |
| `const X: i32 = 10;` | `X: i32 : 10` |
| `type Id = u64;` | `Id :: u64` |
| `struct S { a: i32; }` | `S :: struct { a: i32, }` |
| `use Base;` in a struct | `using _use_Base: Base,` |
| Field default | No Odin default; each struct literal writes the value |
| `enum E { A, B }` | `E :: enum { A, B, }` |
| `union U { A: i32; B; }` | `U_A :: struct { value: i32 }`, `U_B :: struct {}`, `U :: union { U_A, U_B }` |
| `Box<i32>` (generic struct, union or function) | A concrete declaration named `Box__i32` |
| `trait`, `impl Trait for T` | Nothing; checked at compile time only |
| `impl T { fn m(&self) ... }` | `T__m :: proc(self: ^T) ...` |
| `fn f(a: i32, b: &T, c: &mut T): R` | `f :: proc(a: i32, b: ^T, c: ^T) -> R` |
| `p: &mut Arena` | `p: mem.Allocator` |
| `fn main(): T` (non-void) | `tide_main :: proc() -> T` and `main :: proc() { _ = tide_main() }` |
| `extern "core:math" fn sqrt_f64(x: f64): f64 as sqrt;` | `import _tide_core_math "core:math"`; calls become `_tide_core_math.sqrt_f64(...)` |
| `extern fn puts(s: string): i32;` | `foreign { puts :: proc "c" (s: string) -> i32 --- }` |
| `test "name" { ... }` | Under `tide test --native`: `_tide_test_<i> :: proc()` and a generated `main` that runs each test and prints its result. Otherwise nothing |
| Lambda | A top-level `proc` named `__tide_lambda_<n>`; the expression is its name |

### 11.2 Types

| Tide | Odin |
| --- | --- |
| `i8` .. `u64`, `int`, `f32`, `f64`, `bool`, `string` | The same names |
| `Json` | `string` |
| `[N]T` | `[N]T` |
| `T[]` | `[]T` |
| `List<T>` | `[dynamic]T` |
| `Map<K, V>` | `map[K]V` |
| `fn(A, B): R` | `proc(A, B) -> R` |
| `Handle<Iso>` | `i64` |

### 11.3 Statements

| Tide | Odin |
| --- | --- |
| `let x = e;` / `var x: T = e;` | `x: T = e` |
| `x op= e;` | `x op= e`, with `^=` written `~=` |
| Assignment through a `&mut` parameter | `x^ = e` |
| `_ = e;` | `_ = e` |
| `if c { } else { }` | `if c { } else { }` |
| `while c { }` | `for c { }` |
| A loop that can build strings and may release (section 7.5) | `_tide_m<n> := _tide_str.mark()` before the loop; at the end of each pass, `if _tide_str.grew(&_tide_m<n>) { _tide_str.keep(&_tide_m<n>, &v) ...; _tide_str.release(&_tide_m<n>) }` with one `keep` per string to preserve. Other loops are emitted as in the rows below |
| `for (var i = a; c; i += 1) { }` | `for i: T = a; c; i += 1 { }` |
| `for i in a..b { }` | `for i: i32 = a; (i < b); i += 1 { }` (`<=` for `..=`) |
| `for (let i, x of xs) { }` | `for _tide_item, _tide_idx in xs { i: i32 = i32(_tide_idx); x := _tide_item; ... }` |
| `for (let b of s)` over a string | Iterates `transmute([]u8)s` |
| `for (let k, v of m) { }` | `for _tide_k, _tide_v in m { k := _tide_k; v := _tide_v; ... }` |
| `match u { case A(x) { } ... }` | `switch _m in u { case U_A: x := _m.value ... }` |
| `match e { case A { } ... }` on an enum or primitive | `switch e { case .A: ... }` / `switch e { case 1: ... }` |
| `match` with any guard | A block that stores the subject and a `done` flag, then tests each arm in order with `if` |
| `match` as an expression | A temporary declared before the statement, assigned in each arm of a `switch` or `if` chain |
| `arena a(N) { }` | A block with `a_buf: [N]u8`, `a: mem.Arena`, `mem.arena_init`, and `a_alloc := mem.arena_allocator(&a)` |
| `pool p { }` | A block with `p_pool: _tide_pool.Pool`, `init`, `defer _tide_pool.destroy(&p_pool)`, and `p_alloc := _tide_pool.allocator(&p_pool)` |
| `defer s;` | `defer { s }` |
| `return e;`, `break;`, `continue;` | The same |
| `parallel { task f(a); task g(b); }` | A block that starts a `core:thread` thread per task except the last, runs the last inline, waits on a `sync.Wait_Group` and joins |
| `parallel for (let i, x of xs) { }` | A block with a shared struct of the iterable and captured variables, a local worker `proc` over an index range, up to 16 threads, a wait group and joins |

### 11.4 Expressions

| Tide | Odin |
| --- | --- |
| `'a'` | `u8('a')` |
| `"${a} and ${b}"` † | `fmt.tprintf("%v and %v", a, b)` |
| `s + t` on strings † | `fmt.tprintf("%s%s", s, t)` |
| `a ^ b`, `~a` | `(a ~ b)`, `~a` |
| `e as T` | `T(e)`; nothing for `string`/`Json` casts |
| `&x`, `&mut x` | `&x`; the name alone when `x` is already a reference parameter |
| `&mut a` for an arena or pool `a` | `a_alloc` |
| `xs[i]`, `xs[lo..hi]` | `xs[i]`, `xs[lo:hi]` |
| `xs.len` | `i32(len(xs))` |
| `[1, 2, 3]` | `[3]i32{1, 2, 3}` |
| `[N]T{}` | `[N]T{}` |
| `S { a: 1 }` | `S{a = 1, ...}` with defaults filled in |
| `E.A` | `E.A` |
| `U.A(v)`, `U.B` | `U(U_A{value = v})`, `U(U_B{})` |
| `alloc(a, T, n)` | `make([]T, n, a_alloc)` |
| `a.list(T, cap)` | `make([dynamic]T, 0, cap, a_alloc)`; `cap` defaults to 16 |
| `a.map(K, V, cap)` | `make(map[K]V, cap, a_alloc)`; `cap` defaults to 16 |
| `l.push(x)`, `l.pop()`, `l.clear()` | `append(&l, x)`, `pop(&l)`, `clear(&l)` |
| `m.set(k, v)` | `m[k] = v` |
| `m.get(k, d)` | `(m[k] if (k) in m else d)` |
| `m.has(k)`, `m.del(k)` | `((k) in m)`, `delete_key(&m, k)` |
| `x.method(a)` | `T__method(&x, a)`; `x` or `x^` according to the receiver mode |
| `e?` | Before the statement: a temporary, and a `switch` that takes the payload or returns the failing variant |
| `a ?? b` on `Option`/`Result` | A generated `_tide_coalesce_<Union>(a, b)` procedure |
| `j ?? b`, `j.key`, `j.str()`, ... on `Json` | Calls into `tide:tidejson`; a chain of keys becomes one path lookup |
| `json(e)`, `json { ... }` † | `_tide_to_json(e)`, which calls `core:encoding/json` `marshal`; an object literal becomes an anonymous struct |
| `json_parse<T>(s)` | `_tide_from_json(T, s)`, which calls `unmarshal`; a generated decoder when `T` has defaults or `Option` fields |
| `json_try_parse<T>(s)` | A generated procedure that returns `Result__T__string` |
| `` tag`a ${x} b` `` | `tag([]string{"a ", " b"}, []string{_tide_to_json(x)})` |
| `@embed("f")` | A string literal with the file's content |
| `s.trim()`, `s.contains(t)`, ... † | Calls into `core:strings` and `tide:tideio` |
| `print(...)`, `println(...)` | `fmt.print(...)`, `fmt.println(...)` |
| `assert(c, m)` | `assert(c, m)`; `_tide_test_assert(c, m)` in a test build |
| `clamp(v, lo, hi)` | `clamp(v, lo, hi)` |

### 11.5 Isolates

| Tide | Odin |
| --- | --- |
| `isolate W { f: T; ... }` | `W :: struct { f: T, }`, a type id constant, and a Tina isolate descriptor |
| `init() { }` | `_tide_iso_init_body_W :: proc(self: ^W)` called from the Tina init handler |
| `on (m: M) { }` | `_tide_iso_on_body_W :: proc(self: ^W, sender: i64, m: M)` called from the Tina message handler when the tag and payload size match |
| `on_timer (tag: i32) { }` | `_tide_iso_timer_body_W :: proc(self: ^W, tag: i32)` |
| `spawn(W)` | `_tide_iso_spawn(_TIDE_ISO_ID_W)` |
| `send(h, m)` | `_tide_iso_send(h, m)`: wraps `m` with the sender's handle and calls `_tina.ctx_send` |
| `after(ms, tag)` | `_tina.ctx_register_timer(...)` |
| `self_handle()` | `i64(u64(_tina.ctx_self_handle()))` |
| `run_isolates(n, Root)` | `_tide_iso_run(n, _TIDE_ISO_ID_Root)`: builds the system spec and calls `_tina.tina_start` |
| `stop_isolates()` | `os.exit(0)` |
