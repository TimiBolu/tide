# Hello, Tide

This chapter installs Tide and runs one program. Every later chapter adds one idea to it.

## Install

Tide needs two other tools. [Bun](https://bun.sh) runs the compiler. [Odin](https://odin-lang.org) turns what the compiler writes into a native program.

With both installed, one command installs `tide` and its language server:

```sh
curl -fsSL https://tidelang.org/install.sh | sh
```

Check that it is there:

```sh
tide --help
```

## The first program

Put this in a file named `hello.tide`:

```tide
fn main(): void {
    println("Hello, Tide");
}
```

```output
Hello, Tide
```

Read it one piece at a time.

- `fn` begins a function.
- `main` is the function's name. A program starts at `main`.
- `()` holds the parameters. `main` takes none.
- `: void` is what the function returns. `void` means nothing.
- The braces hold the statements the function runs.
- `println` prints its argument and then a new line.
- A statement ends with `;`.

## Run it

There are two ways to run a program.

```sh
tide run hello.tide
```

`tide run` runs the program in Tide's interpreter. It starts at once and needs no build. Use it while you write.

```sh
tide build hello.tide -o hello
./hello
```

`tide build` writes a native program. This is what you ship. Add `--release` for the optimized build.

Both print the same line.

## Check it

```sh
tide check hello.tide
```

`tide check` runs the compiler's checks and builds nothing. It tells you whether the program is correct Tide. Much of this tour is about what it checks.

## Comments

A comment runs from `//` to the end of the line. The compiler ignores it.

```tide
// This program prints two lines.
fn main(): void {
    println("one"); // the first
    println("two");
}
```

```output
one
two
```

## More than one statement

Statements run in the order they are written.

```tide
fn main(): void {
    println("first");
    println("second");
    println("third");
}
```

```output
first
second
third
```

## When the compiler says no

Leave out the `;` and the compiler stops with a `PARSE` error. It names the file, the line and the column, and prints the line with a mark under the place.

```tide reject PARSE
fn main(): void {
    println("Hello, Tide")
}
```

Nothing is built from a program with an error. Fix the line it names and run the command again.

## What to remember

- A program starts at `fn main(): void`.
- `println` prints a line.
- `tide run` to try, `tide build` to ship, `tide check` to check.
- `//` starts a comment.
