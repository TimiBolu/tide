import * as React from "react";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/playground")({
  head: () => ({
    meta: [{ title: "Playground & Odin Lowering | Tide Language" }],
  }),
  component: PlaygroundPage,
});

interface Sample {
  id: string;
  label: string;
  kind: "valid" | "rejected";
  description: string;
  tide: string;
  outputLabel: string;
  output: string;
}

const SAMPLES: Sample[] = [
  {
    id: "pool",
    label: "pool + List & Map",
    kind: "valid",
    description: "Reclaimable pool with List<T>, Map<K, V> iteration, and inline lambda lowered 1:1 to Odin.",
    tide: `fn fold(xs: i32[], init: i32, f: fn(i32, i32): i32): i32 {
    var acc = init;
    for (let x of xs) {
        acc = f(acc, x);
    }
    return acc;
}

fn main(): void {
    pool db {
        var nums = db.list(i32, 8);
        for (i in 1..=4) {
            nums.push(i * 10);
        }
        let sum = fold(nums[0..nums.len], 0, fn(a: i32, b: i32): i32 => a + b);
        println("sum = \${sum}");
    }
}`,
    outputLabel: "Lowered Odin (verified INV-1..5)",
    output: `package main

import "core:fmt"
import _tide_pool "tide:tidepool"

fold :: proc(xs: []i32, init: i32, f: proc(i32, i32) -> i32) -> i32 {
    acc: i32 = init
    for _tide_item in xs {
        x := _tide_item
        acc = f(acc, x)
    }
    return acc
}

__tide_lambda_0 :: proc(a: i32, b: i32) -> i32 {
    return (a + b)
}

main :: proc() {
    {
        db_pool: _tide_pool.Pool
        _tide_pool.init(&db_pool)
        defer _tide_pool.destroy(&db_pool)
        db_alloc := _tide_pool.allocator(&db_pool)

        nums: [dynamic]i32 = make([dynamic]i32, 0, 8, db_alloc)
        for i: i32 = 1; i <= 4; i += 1 {
            append(&nums, (i * 10))
        }
        sum: i32 = fold(nums[0:i32(len(nums))], 0, __tide_lambda_0)
        fmt.println(fmt.tprintf("sum = %v", sum))
    }
}`,
  },
  {
    id: "traits",
    label: "Traits & Generics",
    kind: "valid",
    description: "Compile-time traits monomorphize directly to specialized concrete procedures with zero vtable overhead.",
    tide: `trait Printable {
    fn label(&self): string;
}

struct User {
    name: string;
}

impl Printable for User {
    fn label(&self): string {
        return "user:" + self.name;
    }
}

fn format_card<T: Printable>(x: &T): string {
    return "[" + x.label() + "]";
}

fn main(): void {
    let u = User { name: "ada" };
    println(format_card<User>(&u));
}`,
    outputLabel: "Monomorphized Odin (zero vtable)",
    output: `package main

import "core:fmt"
import _tide_erg_str "core:strings"

User :: struct {
    name: string,
}

User__label :: proc(self: ^User) -> string {
    return _tide_erg_str.concatenate({"user:", self.name}, context.temp_allocator)
}

format_card__User :: proc(x: ^User) -> string {
    return _tide_erg_str.concatenate({"[", User__label(x), "]"}, context.temp_allocator)
}

main :: proc() {
    u: User = User{name = "ada"}
    fmt.println(format_card__User(&u))
}`,
  },
  {
    id: "inv4",
    label: "INV-4 Escape Reject",
    kind: "rejected",
    description: "Tide rejects inner arena/pool allocations escaping into outer bindings at compile time with zero lifetime annotations.",
    tide: `fn main(): void {
    arena outer {
        var xs = outer.list(i32);
        arena inner {
            xs = inner.list(i32);
        }
        println(xs.len);
    }
}`,
    outputLabel: "Compile-Time Diagnostic (rejected before codegen)",
    output: `error[INV-4]: Dangling arena reference: cannot assign 'List<i32>' from depth 2 to 'xs' declared at depth 1
  --> escape.tide:5:13
   |
 5 |             xs = inner.list(i32);
   |             ^^^^^^^^^^^^^^^^^^^^^
   |
   = note: 'inner' is freed at line 6, before 'xs' goes out of scope at line 8`,
  },
  {
    id: "inv3",
    label: "INV-3 Alias Reject",
    kind: "rejected",
    description: "Single-writer aliasing freedom prevents mutable + shared borrows of the same variable in one call.",
    tide: `fn transfer(from: &mut i32, to: &mut i32, amt: i32): void {
    from -= amt;
    to += amt;
}

fn main(): void {
    var acct = 100;
    transfer(&mut acct, &mut acct, 25);
}`,
    outputLabel: "Compile-Time Diagnostic (rejected before codegen)",
    output: `error[INV-3]: Conflicting mutable borrow of 'acct' in call to 'transfer'
  --> alias.tide:8:25
   |
 8 |     transfer(&mut acct, &mut acct, 25);
   |                         ^^^^^^^^^
   |
   = note: 'acct' is already mutably borrowed as argument 1`,
  },
];

function PlaygroundPage() {
  const [selectedId, setSelectedId] = React.useState(SAMPLES[0]!.id);
  const sample = SAMPLES.find((s) => s.id === selectedId) ?? SAMPLES[0]!;

  return (
    <>
      <section className="flex flex-col gap-y-4">
        <div className="tide-eyebrow">// PLAYGROUND & TCB INSPECTOR</div>
        <h1 className="tide-h1">Tide Playground & Odin Lowering Inspector</h1>
        <p>
          Inspect how Tide source lowers 1:1 into clean, zero-GC Odin code, and see how the static verifier catches
          dangling arena escapes (<code className="tide-code">INV-4</code>) and aliasing bugs (
          <code className="tide-code">INV-3</code>) at compile time.
        </p>

        {/* Sample selector tab strip */}
        <div
          className="grid grid-cols-2 md:grid-cols-4"
          style={{ border: "1px solid var(--border-primary)" }}
        >
          {SAMPLES.map((s, idx) => {
            const active = s.id === sample.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setSelectedId(s.id)}
                className="py-3 px-2 text-center font-semibold text-sm cursor-pointer border-0"
                style={{
                  backgroundColor: active ? "var(--bg-inverted)" : "var(--bg-primary)",
                  color: active ? "var(--text-inverted)" : "var(--text-primary)",
                  borderRight: idx < SAMPLES.length - 1 ? "1px solid var(--border-primary)" : undefined,
                }}
              >
                {s.label}
              </button>
            );
          })}
        </div>

        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
          {sample.description}
        </p>

        {/* Side-by-side Tide -> Odin / Diagnostic panels */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="flex flex-col">
            <div
              className="px-4 py-2 text-xs font-bold uppercase flex items-center justify-between"
              style={{
                borderTop: "1px solid var(--border-primary)",
                borderLeft: "1px solid var(--border-primary)",
                borderRight: "1px solid var(--border-primary)",
                color: "var(--text-contrast)",
              }}
            >
              <span>Tide Source</span>
              <span style={{ color: "var(--text-secondary)" }}>*.tide</span>
            </div>
            <pre
              className="tide-pre flex-1 whitespace-pre-wrap break-words"
              style={{ borderColor: "var(--border-primary)" }}
            >
              {sample.tide}
            </pre>
          </div>

          <div className="flex flex-col">
            <div
              className="px-4 py-2 text-xs font-bold uppercase flex items-center justify-between"
              style={{
                borderTop: "1px solid var(--border-primary)",
                borderLeft: "1px solid var(--border-primary)",
                borderRight: "1px solid var(--border-primary)",
                color: sample.kind === "rejected" ? "var(--signal-err)" : "var(--signal-ok)",
              }}
            >
              <span>{sample.outputLabel}</span>
              <span>{sample.kind === "rejected" ? "FAIL" : "PASS"}</span>
            </div>
            <pre
              className="tide-pre flex-1 whitespace-pre-wrap break-words"
              style={{
                borderColor: sample.kind === "rejected" ? "var(--signal-err)" : "var(--border-primary)",
                color: sample.kind === "rejected" ? "var(--signal-err)" : "var(--text-contrast)",
              }}
            >
              {sample.output}
            </pre>
          </div>
        </div>
      </section>
    </>
  );
}
