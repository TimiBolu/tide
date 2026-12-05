# Tide Formal Specification v1.1

Tide is a minimalist, compile-time memory-safe systems language with TypeScript-inspired syntax, C's philosophy of explicit cost and simplicity, and Odin as its compilation target.

Every compiler phase—Lexer, Parser, Module Loader, Verifier, Odin Emitter, and Reference Interpreter—must strictly satisfy this contract.

---

## 1. Design Philosophy

1. **Plain Value Data (`struct`, `enum`, `union`, `[N]T`, `type`)**: Composite data types and type aliases contain only value types—never references or slices. No classes, inheritance, or hidden vtables.
2. **Explicit Scoped Arenas (`arena`)**: Heap memory exists only inside lexical `arena` blocks. When the block ends, the arena frees in $O(1)$ time, and the compiler statically forbids slices from escaping.
3. **Bounds-Checked Slices (`T[]`) & Views (`s[lo..hi]`)**: Fat pointers (`ptr + len`) replacing raw pointers; Odin and the reference interpreter enforce bounds checking natively.
4. **Second-Class References (`&T`, `&mut T`)**: References exist only as function parameters and call-site borrows. They cannot be stored in structs, unions, locals, globals, or returned from functions.
5. **Explicit Deterministic Cleanup (`defer`)**: Non-memory resources (handles, locks, instrumentation) use explicit lexical `defer` statements executed in LIFO order on scope exit—zero hidden destructors.
6. **Multi-File Composition (`import`)**: Programs compose across files via explicit relative `import "path.tide";` declarations with cycle detection and topological merging.

---

## 2. Lexical & Syntactic Grammar (EBNF)

```ebnf
Program      ::= Decl*

Decl         ::= ImportDecl
               | ConstDecl
               | TypeAliasDecl
               | StructDecl
               | EnumDecl
               | UnionDecl
               | ExternFuncDecl
               | FuncDecl

ImportDecl   ::= "import" StringLiteral ";"
ConstDecl    ::= "const" Ident ":" ValueType "=" Expr ";"
TypeAliasDecl::= "type" Ident "=" ValueType ";"

StructDecl   ::= "struct" Ident "{" FieldDecl* "}"
FieldDecl    ::= Ident ":" ValueType ";"

EnumDecl     ::= "enum" Ident "{" (Ident ("," Ident)* ","?)? "}"

UnionDecl    ::= "union" Ident "{" VariantDecl* "}"
VariantDecl  ::= Ident (":" ValueType)? ";"

ExternFuncDecl ::= "extern" StringLiteral? "function" Ident "(" ParamList? ")" ":" ReturnType ("as" Ident)? ";"

FuncDecl     ::= "function" Ident "(" ParamList? ")" ":" ReturnType Block
ParamList    ::= Param ("," Param)*
Param        ::= Ident ":" ("&" | "&mut")? Type

Type         ::= ValueType "[]"? | "Arena"
ValueType    ::= PrimType
               | "[" (IntLiteral | Ident) "]" ValueType
               | "fn" "(" (ValueType ("," ValueType)*)? ")" ":" ReturnType
               | Ident
PrimType     ::= "int" | "i8" | "i16" | "i32" | "i64"
               | "u8" | "u16" | "u32" | "u64"
               | "f32" | "f64" | "bool" | "string"
ReturnType   ::= "void" | ValueType

Block        ::= "{" Stmt* "}"
Stmt         ::= VarDecl
               | AssignStmt
               | IfStmt
               | WhileStmt
               | ForStmt
               | MatchStmt
               | ArenaStmt
               | DeferStmt
               | BreakStmt
               | ContinueStmt
               | ReturnStmt
               | ExprStmt

VarDecl      ::= ("let" | "var") Ident ":" Type "=" Expr ";"
AssignStmt   ::= LValue ("=" | "+=" | "-=" | "*=" | "/=" | "%=" | "&=" | "|=" | "^=" | "<<=" | ">>=") Expr ";"
LValue       ::= Ident ( "." Ident | "[" Expr "]" )*
IfStmt       ::= "if" "(" Expr ")" Block ("else" (IfStmt | Block))?
WhileStmt    ::= "while" "(" Expr ")" Block
ForStmt      ::= "for" "(" VarDecl Expr ";" ForStep ")" Block
ForStep      ::= LValue ("=" | "+=" | "-=" | "*=" | "/=" | "%=" | "&=" | "|=" | "^=" | "<<=" | ">>=") Expr
MatchStmt    ::= "match" "(" Expr ")" "{" MatchArm* "}"
MatchArm     ::= "case" (Ident ("(" Ident ")")? | IntLiteral | CharLiteral | StringLiteral | "true" | "false") Block
               | "default" Block
ArenaStmt    ::= "arena" Ident ("(" IntLiteral ")")? Block
DeferStmt    ::= "defer" (Block | Stmt)
BreakStmt    ::= "break" ";"
ContinueStmt ::= "continue" ";"
ReturnStmt   ::= "return" Expr? ";"
ExprStmt     ::= Expr ";"
```

Expressions, literals, operators, and comments follow the v0.2 precedence hierarchy unchanged.

---

## 3. Static Safety Invariants

- **INV-1 (No Escaping References or Slices)**:
  - `&T`, `&mut T`, and slices `T[]` are forbidden as `struct` fields, `union` variant payloads, `[N]T` array elements, `const` types, `type` alias targets, and function `return` types.
  - Borrow expressions (`&x`, `&mut x`) are permitted only as direct arguments to function calls.
  - A borrowed reference parameter cannot be copied out directly as a value.

- **INV-2 (Immutability by Default)**:
  - Bindings declared with `let`, `const`, value parameters, `&T` parameters, and `match` bindings are immutable.
  - Immutable bindings cannot be targets of assignment or passed as `&mut`.

- **INV-3 (Aliasing XOR Mutability / Single Writer)**:
  - Within a single function call, a variable `x` cannot be passed as `&mut x` if `x` is already passed as `&x` or `&mut x` in the same call.

- **INV-4 (No Dangling Arena or Stack-View Memory)**:
  - `alloc(a, T, n)` produces a slice `T[]` with provenance depth equal to the scope depth of `a`.
  - Sub-slicing `s[lo..hi]` inherits the provenance depth of `s` (for slices) or the declaration depth of `a` (for stack arrays `[N]T`).
  - Assigning a slice of provenance depth $d_{\text{src}}$ into a target variable or `&mut T[]` parameter of declaration scope depth $d_{\text{dst}}$ is forbidden if $d_{\text{dst}} < d_{\text{src}}$.

- **INV-5 (Definite Initialization, Exhaustiveness, Control Flow & Type Soundness)**:
  - Every `let` and `var` declaration requires an explicit initial value matching its declared type.
  - Every struct initializer must provide every field of the struct with matching types.
  - Every `match` on a `union` or `enum` must be exhaustive with no duplicate arms.
  - `break` and `continue` are only valid inside `while` or `for` loops.
  - `return`, `break`, and `continue` are forbidden inside `defer` blocks (control flow cannot jump out of a deferred cleanup).
  - Non-`void` functions must return a value of their declared return type on all control-flow paths.
  - Cyclic `type` aliases, cyclic value `struct`/`union` definitions, and cyclic `import` graphs are statically rejected.

---

## 4. Odin Lowering Invariants

| Tide v1.0 Construct | Odin Lowering |
| --- | --- |
| `import "foo.tide" as foo;` | Topologically merged with module namespace qualification |
| `extern "core:math" function sqrt_f64(...): f64 as f;` | `import _tide_core_math "core:math"` + `_tide_core_math.sqrt_f64(...)` |
| `'a'` / `'\n'` (char literal, `u8`) | `u8('a')` / `u8('\n')` |
| `s[i]` / `s[lo..hi]` (on `string`) | `s[i]` (`u8`) / `s[lo:hi]` (`string`) |
| `fn(i32, i32): bool` (function pointer) | `proc(i32, i32) -> bool` |
| `a: &mut Arena` (arena parameter) | `a: mem.Allocator` (passed as `scratch_alloc`) |
| `type Id = u64;` | `Id :: u64` |
| `defer stmt;` / `defer { ... }` | `defer { ... }` |
| `const X: i32 = 10;` | `X: i32 : 10` |
| `struct S { ... }` / `enum E { ... }` | `S :: struct { ... }` / `E :: enum { ... }` |
| `union U { A: i32; B; }` | Distinct wrapper structs + `U :: union { U_A, U_B }` |
| `match (u) { ... }` | `switch _m in u { ... }` (unions) / `switch e { ... }` (enums) |
| `[N]T` / `s[lo..hi]` | `[N]T` / `s[lo:hi]` |
| `expr as T` | `T(expr)` |
| `extern function ...;` | `foreign { ... proc "c" ... --- }` |
| `arena a(N) { ... }` | Stack-backed `mem.Arena` (`[N]u8`) in lexical `{ ... }` block |
| `print(...)` / `println(...)` | `fmt.print(...)` / `fmt.println(...)` |

The generated `.odin` file must pass `odin check <file> -file` with zero errors, and its runtime behavior must match the reference AST interpreter.
