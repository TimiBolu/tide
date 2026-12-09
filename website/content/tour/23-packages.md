# Packages and capabilities

A package is a directory of Tide code that another project can depend on. This chapter covers the `tide.json` manifest, adding and installing dependencies, the lock file and the store, and the capability sandbox: what a dependency may touch, and what happens when it reaches for something it was not granted.

## A project

A project is a directory with a file named `tide.json` in it. `tide init` makes one.

```sh
mkdir trip
cd trip
tide init trip
```

```
Initialized Tide project in /home/ada/trip
```

It writes three things.

- `tide.json`, the manifest.
- `src/main.tide`, a first program.
- `.gitignore`, which lists `tide_modules/` and `*.odin`.

The manifest is JSON.

```json
{
  "name": "trip",
  "version": "0.1.0",
  "entry": "src/main.tide",
  "dependencies": {}
}
```

| Key | Meaning |
| --- | --- |
| `name` | The project's name |
| `version` | Its version |
| `entry` | The file the program starts in. Defaults to `src/main.tide` |
| `dependencies` | The packages this project uses, by name |

The name given to `tide init` is optional. Without one, the directory's name is used.

## The entry file

Inside a project, `tide run`, `tide build`, `tide check` and `tide emit` can be given no file. They look for `tide.json` in the current directory and then in each directory above it, and use its `entry`.

```sh
tide run
```

```
Hello from trip!
```

The repository's `examples/server` is a project of this kind. Its `tide.json` names `main.tide` as the entry and has no dependencies. Its code is split over `models/` and `routes/` with plain [imports](/docs/tour/modules).

## A library

A library is a project made to be depended on. `tide init --lib` makes one. Its entry is `src/lib.tide`, and it has no `main`.

```sh
mkdir units
cd units
tide init units --lib
```

```
Initialized Tide library in /home/ada/units
```

Put the library's code in `src/lib.tide`. Mark what it offers with `pub`.

```tide check
// units: conversions between units of length

pub const KM_PER_MILE: f64 = 1.609344;

pub fn km_to_miles(km: f64): f64 {
    return km / KM_PER_MILE;
}

pub fn miles_to_km(miles: f64): f64 {
    return miles * KM_PER_MILE;
}
```

A library can have more files. Here is a second, `src/temperature.tide`.

```tide check
pub fn c_to_f(c: f64): f64 {
    return c * 1.8 + 32.0;
}
```

A project and a library are the same kind of thing. Each is a directory with a `tide.json`. The repository's `packages/nats` is a library: its manifest is three lines, and its entry is `src/nats.tide`.

```json
{
  "name": "nats",
  "version": "0.1.0",
  "entry": "src/nats.tide"
}
```

## Adding a dependency

`tide add` adds a package to the project in the current directory. The argument says where the package is. `file:` followed by a path names a directory on this machine.

```sh
cd ../trip
tide add file:../units
```

```
Added 'units' (pure) [sha256-b661a9c107cd]
```

The line says three things: the name the dependency goes by, the capabilities it was granted (`pure` means none), and the start of the SHA-256 hash of its files.

`tide add` did four things.

1. It wrote the dependency into `tide.json`.
2. It copied the package into the store.
3. It linked `tide_modules/units` to that copy.
4. It recorded the hash in `tide.lock`.

The manifest now reads:

```json
{
  "name": "trip",
  "version": "0.1.0",
  "entry": "src/main.tide",
  "dependencies": {
    "units": "file:../units"
  }
}
```

## Importing a package

An import whose path does not start with `std/`, `./` or `../`, and does not name a file beside the importing file, is looked up in `tide_modules`. The first segment of the path is the package's name.

```tide fragment
import "units";
import "units/temperature";

fn main(): void {
    println(miles_to_km(26.2));
    println(c_to_f(100.0));
}
```

```sh
tide run
```

```
42.1648128
212
```

`import "units";` loads the package's entry file. The loader finds it in this order:

1. the `entry` of the package's own `tide.json`
2. `src/lib.tide`
3. `index.tide`

`import "units/temperature";` loads one file of the package. The loader looks for `temperature.tide` at the package's root and then under its `src/`.

After the import, everything is as in [Modules](/docs/tour/modules). The `pub` names are used directly, or through an alias with `import "units" as units;`.

## Where a package can come from

The argument of `tide add`, and the value in `dependencies`, is a source. There are three kinds.

| Source | Meaning |
| --- | --- |
| `file:../units` | A directory on this machine, relative to the project |
| `github:owner/repo` | A GitHub repository |
| `github:owner/repo/sub/dir` | A directory inside a GitHub repository |
| `https://host/owner/repo.git` | Any Git repository, by URL |
| `git@host:owner/repo.git` | Any Git repository, over SSH |
| `https://host/owner/repo.git//sub/dir` | A directory inside a Git repository |

A Git source may end in `@ref`, where `ref` is a branch, a tag or a commit: `github:owner/repo@v1.0.0`.

A whole library need not be a whole repository. The NATS client lives in a subdirectory of Tide's own repository, so its source is `github:TimiBolu/tide/packages/nats@main`.

A package fetched from Git is cloned with the `git` on your machine. A package has no install script. Nothing in it runs when it is installed.

## The name of a dependency

The name is the last part of the source: `units` for `file:../units`, `nats` for `github:TimiBolu/tide/packages/nats`. That name is the directory under `tide_modules` and the first segment of the import path.

`--as` chooses another name.

```sh
tide add file:../units --as measures
```

```
Added 'measures' (pure) [sha256-b661a9c107cd]
```

The program then writes `import "measures";`.

## The store and the lock file

A package is not copied into each project that uses it. It is kept once, in the store, in a directory named by the SHA-256 hash of its files. The store is `~/.tide/store`. The environment variable `TIDE_STORE_DIR` moves it.

`tide_modules/units` is a link to the store's copy.

```
tide_modules/units -> /home/ada/.tide/store/b661a9c107cd8b400e2da4908317225c840affb8f16794b80399a9d9b0543a4f
```

Two projects that depend on the same version of a package share one copy. The hash covers every file of the package except `.git` and `tide_modules`.

`tide.lock` records what was installed.

```json
{
  "lockfileVersion": 1,
  "packages": {
    "units": {
      "source": "file:../units",
      "resolved": "/home/ada/units",
      "integrity": "sha256-b661a9c107cd8b400e2da4908317225c840affb8f16794b80399a9d9b0543a4f"
    }
  }
}
```

| Key | Meaning |
| --- | --- |
| `source` | The source as written in `tide.json` |
| `resolved` | Exactly what was fetched: a Git commit, or the full path of a local directory |
| `integrity` | The hash of the package's files |

Commit `tide.json` and `tide.lock`. Do not commit `tide_modules`. The `.gitignore` that `tide init` wrote already leaves it out.

## Installing

`tide install` reads `tide.json` and `tide.lock` and fetches every dependency. Run it after cloning a project, since `tide_modules` is not in the repository.

```sh
tide install
```

```
Installed 1 package(s): units
```

For a Git dependency, `tide install` checks out the commit that the lock file recorded, not whatever the branch points at today. Then it hashes what it fetched and compares the hash with the lock file. Everyone who installs gets the same files, or an error.

With no dependencies it prints `No dependencies to install.`

## When a package changes

Suppose the library changes after it was added. Here `units` starts keeping a log.

```tide check
// units: conversions between units of length

import "std/io";

pub const KM_PER_MILE: f64 = 1.609344;

pub fn km_to_miles(km: f64): f64 {
    return km / KM_PER_MILE;
}

pub fn miles_to_km(miles: f64): f64 {
    io_write_file("/tmp/units.log", "miles_to_km was called\n");
    return miles * KM_PER_MILE;
}
```

The project does not see the change. `tide_modules/units` still links to the copy that was hashed, and that copy is as it was.

`tide install` fetches the directory again, finds that its hash is not the one in the lock file, and stops.

```sh
tide install
```

```
[PKG] Integrity mismatch for 'units': lockfile expects sha256-b661a9c107cd8b400e2da4908317225c840affb8f16794b80399a9d9b0543a4f, got sha256-caee7f59eeddb36134078fa4d9f4da1f4d02a4ec492132f4a761b21c72b400c6
```

This is the lock file doing its work. A dependency that changes underneath a project is reported, not accepted in silence.

To take the new version on purpose, add the package again. `tide add` replaces the lock entry.

```sh
tide add file:../units
```

```
Added 'units' (pure) [sha256-caee7f59eedd]
```

The hash is new. The same step moves a Git dependency to a newer commit.

## Capabilities

The new `units` writes a file. The project never said it could. Now the build stops.

```sh
tide run
```

```
error[ERROR]: [CAP] Package 'units' requires capability 'io' (import "std/io"), which is not granted in tide.json. Add "allow": ["io"] to permit it.
```

`tide check` and `tide build` stop with the same message. Nothing is built.

A dependency is *pure* unless the project grants it something. A pure package can compute. It can use strings, numbers, structs, arenas, lists, maps, JSON, isolates and `parallel`. It cannot read or write a file, open a socket, read the environment, end the process, or call foreign code.

A conversion library has no business writing files. The sandbox makes that visible on the day the library starts doing it, and makes the project's owner decide.

## The four capabilities

There are four capabilities. A package needs one when any of its files does what the second column says.

| Capability | Required when a file of the package |
| --- | --- |
| `io` | imports `std/io` or `std/fs`, or declares an extern from `tide:tideio` or `tide:tidefs` |
| `net` | imports `std/net`, `std/http` or `std/http_client`, or declares an extern from `core:net`, `tide:tidenet`, `tide:tidehttp` or `tide:tideclient` |
| `os` | imports `std/os`, or declares an extern from `core:os` |
| `ffi` | declares a C extern, or an extern from any other Odin package |

What each lets a package do:

| Capability | What it allows |
| --- | --- |
| `io` | Reading and writing files and directories. Everything else in `std/io` comes with it, which includes reading environment variables and running other programs |
| `net` | TCP sockets, serving HTTP, making HTTP requests |
| `os` | The `std/os` module: ending the process with an exit code, asking whether a path exists, writing a whole file |
| `ffi` | Calling any Odin procedure or C function the package declares with [`extern`](/docs/tour/extern). This is the widest grant: foreign code can do anything |

Some things need no capability.

- The standard library modules that are not in the table: `std/result`, `std/strings`, `std/text`, `std/math`, `std/bytes`, `std/crypto`, `std/json_dyn`, `std/time` and `std/tina`.
- Externs from five Odin packages that only compute: `core:math`, `core:strings`, `tide:tidebytes`, `tide:tidejson` and `tide:tidecrypto`.
- Isolates and `parallel` blocks.

## Granting a capability

A grant is written in the project's `tide.json`. The dependency's value becomes an object with a `source` and an `allow` list.

```json
{
  "name": "trip",
  "version": "0.1.0",
  "entry": "src/main.tide",
  "dependencies": {
    "units": {
      "source": "file:../units",
      "allow": [
        "io"
      ]
    }
  }
}
```

Edit the file by hand, or let `tide add` write it with `--allow`.

```sh
tide add file:../units --allow io
```

```
Added 'units' (io) [sha256-caee7f59eedd]
```

Several capabilities are separated by commas: `--allow net,io`.

Now the project builds.

```sh
tide build
./main
```

```
Built native binary: /home/ada/trip/main
42.1648128
212
```

The grant belongs to the project that depends, not to the package. A package cannot grant itself anything. Its own `tide.json` has no say.

Each dependency has its own grant. Giving `io` to `units` gives nothing to any other package.

## Auditing

`tide audit` reports on every dependency: whether its files still match the lock file, what it was granted, and what it uses.

```sh
tide audit
```

```
Tide Supply-Chain Audit (1 package):
PACKAGE           INTEGRITY     GRANTED       USED          STATUS
units             sha256 OK     io            io            PASS
```

Before the grant, the same command reported the failure and exited with status 1.

```
Tide Supply-Chain Audit (1 package):
PACKAGE           INTEGRITY     GRANTED       USED          STATUS
units             sha256 OK     pure          io            FAIL (unauthorized: io)
```

| Column | Meaning |
| --- | --- |
| `PACKAGE` | The dependency's name |
| `INTEGRITY` | `sha256 OK` when the files under `tide_modules` hash to what `tide.lock` records. `MISMATCH!` when they do not, or when the package is not installed |
| `GRANTED` | The `allow` list, or `pure` |
| `USED` | The capabilities the package's files need, or `pure` |
| `STATUS` | `PASS`, `FAIL (unauthorized: ...)` or `FAIL (integrity)` |

A project with no dependencies prints one line.

```
Tide Supply-Chain Audit: 0 dependencies (100% pure)
```

`tide audit` is stricter than the build in one way. It reads every `.tide` file in the package. The build checks only the files the program imports. The NATS client shows the difference. Its library file imports `std/net` and `std/io`, so a project that uses it grants `net` and `io` and builds. Its `examples/demo.tide` also imports `std/os`, and the audit counts that file too.

```
PACKAGE           INTEGRITY     GRANTED       USED          STATUS
nats              sha256 OK     net,io        os,net,io     FAIL (unauthorized: os)
```

Read `USED` beside `GRANTED` before trusting a package with more.

## What the sandbox is

The check is static and by declaration. When the loader reads a file that lies under `tide_modules/`, it looks at that file's `import` and `extern` declarations. If one of them needs a capability that the package was not granted, the build stops there. It happens at compile time. Nothing is checked while the program runs, and nothing needs to be: code that was never compiled cannot run.

It works because of how Tide reaches the outside world. A Tide function cannot open a file by itself. It must call an `extern`, its own or the standard library's. Those are exactly the declarations the loader reads.

Its limits are these.

- It covers dependencies. The project's own files may import and declare anything.
- A grant is to a whole package, not to one file or function of it.
- `io` is broad. It covers all of `std/io`.
- `ffi` is a grant of complete trust. Foreign code is outside every check Tide makes.

## Odin code in a package

A package may carry Odin source of its own in a directory named `runtime`. When the project is built, each `tide_modules/<name>/runtime` is given to Odin as a collection named after the package, with any character that is not a letter, digit or underscore turned into `_`. The package's Tide files reach it with `extern "<name>:<odin package>" fn ...`.

Such an extern is from "any other Odin package", so the dependency needs `ffi`.

## When the compiler says no

A capability the package lacks stops the build with `[CAP]`. The message names the package, the capability, and the line that needs it.

```
error[ERROR]: [CAP] Package 'units' requires capability 'ffi' (extern "core:time" function units_tick), which is not granted in tide.json. Add "allow": ["ffi"] to permit it.
```

A capability that does not exist is refused by `tide add`.

```sh
tide add file:../units --allow disk
```

```
[PKG] Unknown capability 'disk'. Valid: io, net, os, ffi
```

A source must say what kind it is. A bare path is refused.

```sh
tide add ../units
```

```
[PKG] Unsupported dependency spec '../units'. Use 'file:../path', 'github:owner/repo[/subdir][@ref]', or a git URL.
```

`tide install` and `tide audit` need a project.

```
[PKG] No tide.json found in current or parent directories.
```

## The commands

| Command | What it does |
| --- | --- |
| `tide init [name]` | Make a project in the current directory |
| `tide init [name] --lib` | Make a library in the current directory |
| `tide add <source>` | Add a dependency, pure |
| `tide add <source> --allow io,net` | Add a dependency with capabilities |
| `tide add <source> --as name` | Add a dependency under another name |
| `tide install` | Fetch every dependency and verify its hash |
| `tide audit` | Report integrity and capabilities for every dependency |

## What to remember

- A project is a directory with a `tide.json`. `entry` names the file the program starts in.
- `tide add <source>` adds a dependency. Sources are `file:path`, `github:owner/repo[/subdir][@ref]` or a Git URL.
- `import "name";` loads a package's entry file. `import "name/file";` loads one of its files.
- Packages live once in `~/.tide/store`, named by the hash of their files. `tide_modules` holds links.
- `tide.lock` records the commit and the hash. `tide install` refuses files that do not match.
- A dependency is pure by default. `io`, `net`, `os` and `ffi` are granted per dependency with `allow`.
- A package that needs a capability it was not granted stops the build with `[CAP]`.
- `tide audit` shows what each dependency was granted and what it uses.
- The project's own code is not sandboxed. A package has no install script.
