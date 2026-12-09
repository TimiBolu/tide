# Traits

A trait names a set of methods. A type implements the trait by supplying those methods. This chapter declares traits, implements them, and uses them to say what a function needs from a type.

## One type, one method

Start from what [Structs](/docs/tour/structs) taught. A struct has a method in an `impl` block.

```tide
struct Dog {
    name: string;
}

impl Dog {
    fn speak(&self): string {
        return "${self.name} says woof";
    }
}

fn main(): void {
    let d = Dog { name: "Rex" };
    println(d.speak());
}
```

```output
Rex says woof
```

A second struct can have a method of the same name. Nothing connects the two. A trait is what connects them.

## Declare a trait

`trait` begins a trait. Inside the braces are method signatures. A signature has a name, parameters and a return type, and ends with `;`. It has no body.

```tide
trait Speaker {
    fn speak(&self): string;
}

fn main(): void {
    println("a trait alone does nothing");
}
```

```output
a trait alone does nothing
```

The trait says: a `Speaker` is any type with a method `speak` that takes `&self` and returns a `string`. No type is a `Speaker` yet.

## Implement a trait

`impl Trait for Type` says that the type implements the trait, and holds the methods.

```tide
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "${self.name} says woof";
    }
}

fn main(): void {
    let d = Dog { name: "Rex" };
    println(d.speak());
}
```

```output
Rex says woof
```

The first name after `impl` is the trait. The name after `for` is the type.

A trait method is called like any other method. `d.speak()` passes `d` as `self`.

## Several types under one trait

Any number of types can implement one trait. Each supplies its own body.

```tide
struct Dog {
    name: string;
}

struct Cat {
    name: string;
    lives: i32;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "${self.name} says woof";
    }
}

impl Speaker for Cat {
    fn speak(&self): string {
        return "${self.name} says meow and has ${self.lives} lives";
    }
}

fn main(): void {
    let d = Dog { name: "Rex" };
    let c = Cat { name: "Tom", lives: 9 };
    println(d.speak());
    println(c.speak());
}
```

```output
Rex says woof
Tom says meow and has 9 lives
```

`Dog` and `Cat` are still two separate types. What they now share is a name for what they can do.

## A trait as a bound

A function can take "any type that is a `Speaker`". It does so with a type parameter. `<T: Speaker>` after the function name reads: `T` stands for a type, and that type must implement `Speaker`. The part after the colon is the bound.

```tide
struct Dog {
    name: string;
}

struct Cat {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "${self.name} says woof";
    }
}

impl Speaker for Cat {
    fn speak(&self): string {
        return "${self.name} says meow";
    }
}

fn announce<T: Speaker>(who: &T): void {
    println("Listen: ${who.speak()}");
}

fn main(): void {
    let d = Dog { name: "Rex" };
    let c = Cat { name: "Tom" };
    announce(&d);
    announce(&c);
}
```

```output
Listen: Rex says woof
Listen: Tom says meow
```

`announce` is written once and works for both types. At `announce(&d)` the compiler sees a `Dog` and takes `T` to be `Dog`. At `announce(&c)` it takes `T` to be `Cat`.

Functions with type parameters are generic functions. [Generics](/docs/tour/generics) covers them in full. This chapter uses the one form above.

## Name the type yourself

The type can be written at the call, in angle brackets after the function name.

```tide
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "${self.name} says woof";
    }
}

fn announce<T: Speaker>(who: &T): void {
    println("Listen: ${who.speak()}");
}

fn main(): void {
    let d = Dog { name: "Rex" };
    announce<Dog>(&d);
}
```

```output
Listen: Rex says woof
```

`announce<Dog>(&d)` and `announce(&d)` are the same call.

## A trait with several methods

A trait can ask for more than one method. A method may take `&mut self` and change the value.

```tide
struct Counter {
    n: i32;
}

trait Resettable {
    fn reset(&mut self): void;
    fn is_zero(&self): bool;
}

impl Resettable for Counter {
    fn reset(&mut self): void {
        self.n = 0;
    }
    fn is_zero(&self): bool {
        return self.n == 0;
    }
}

fn clear<T: Resettable>(item: &mut T): void {
    item.reset();
}

fn main(): void {
    var c = Counter { n: 5 };
    println(c.is_zero());
    clear(&mut c);
    println(c.is_zero());
}
```

```output
false
true
```

`clear` takes `&mut T` because it calls a `&mut self` method. The caller passes `&mut c`, and `c` is a `var`.

## Methods the trait does not ask for

An `impl Trait for Type` block may hold more methods than the trait names. They are ordinary methods of the type.

```tide
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
    fn shout(&self): string {
        return "WOOF";
    }
}

fn main(): void {
    let d = Dog { name: "Rex" };
    println(d.speak(), d.shout());
}
```

```output
woof WOOF
```

A type can also keep a plain `impl Dog { ... }` block beside its trait blocks.

## Several traits on one type

A type can implement many traits. Each gets its own `impl` block.

```tide
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

trait Named {
    fn label(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

impl Named for Dog {
    fn label(&self): string {
        return "dog " + self.name;
    }
}

fn main(): void {
    let d = Dog { name: "Rex" };
    println(d.label(), d.speak());
}
```

```output
dog Rex woof
```

## More than one bound

`T: A + B` asks for both traits. The function may then call the methods of each.

```tide
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

trait Named {
    fn label(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

impl Named for Dog {
    fn label(&self): string {
        return "dog " + self.name;
    }
}

fn introduce<T: Speaker + Named>(who: &T): void {
    println("${who.label()} says ${who.speak()}");
}

fn main(): void {
    let d = Dog { name: "Rex" };
    introduce(&d);
}
```

```output
dog Rex says woof
```

## Two type parameters

Each type parameter has its own bound. The two arguments may be of different types.

```tide
struct Dog {
    name: string;
}

struct Cat {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

impl Speaker for Cat {
    fn speak(&self): string {
        return "meow";
    }
}

fn duet<A: Speaker, B: Speaker>(first: &A, second: &B): void {
    println(first.speak(), second.speak());
}

fn main(): void {
    let d = Dog { name: "Rex" };
    let c = Cat { name: "Tom" };
    duet(&d, &c);
    duet(&c, &d);
    duet<Cat, Cat>(&c, &c);
}
```

```output
woof meow
meow woof
meow meow
```

## Receivers in a trait

A trait method may take `&self`, `&mut self` or `self`. It may also take no receiver at all. A method without a receiver is not called with a dot. It is called by its full name, the type, two underscores, and the method: `Dog__adopt`.

```tide
struct Dog {
    name: string;
}

trait Adoptable {
    fn adopt(name: string): Dog;
    fn tag(self): string;
}

impl Adoptable for Dog {
    fn adopt(name: string): Dog {
        return Dog { name };
    }
    fn tag(self): string {
        return "tag: " + self.name;
    }
}

fn main(): void {
    let d = Dog__adopt("Max");
    println(d.tag());
}
```

```output
tag: Max
```

## A trait with no methods

A trait may be empty. It then only marks the types that implement it.

```tide
struct Invoice {
    total: i32;
}

trait Auditable { }

impl Auditable for Invoice { }

fn audit<T: Auditable>(item: &T): void {
    println("audited");
}

fn main(): void {
    let inv = Invoice { total: 40 };
    audit(&inv);
}
```

```output
audited
```

## Dispatch is decided at compile time

A trait does not exist when the program runs. The compiler turns every method into a plain function named after its type: `speak` on `Dog` is the function `Dog__speak`, and `speak` on `Cat` is `Cat__speak`. `d.speak()` is a direct call of `Dog__speak`.

The full names can be called as written, which shows that they are ordinary functions.

```tide
struct Dog {
    name: string;
}

struct Cat {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

impl Speaker for Cat {
    fn speak(&self): string {
        return "meow";
    }
}

fn announce<T: Speaker>(who: &T): void {
    println(who.speak());
}

fn main(): void {
    let d = Dog { name: "Rex" };
    let c = Cat { name: "Tom" };
    announce(&d);
    announce(&c);
    println(Dog__speak(&d), Cat__speak(&c));
}
```

```output
woof
meow
woof meow
```

The bounded function is treated the same way. The compiler writes one copy of `announce` for each type it is called with. The copy for `Dog` calls `Dog__speak`. The copy for `Cat` calls `Cat__speak`. Which method runs is fixed before the program starts. Nothing is looked up while it runs.

Two things follow.

- A call through a trait costs the same as a call of a plain function.
- A trait is not a type. There is no variable of type `Speaker`, and no array that mixes `Dog` and `Cat` values as speakers. To hold one of several kinds of value in one place, use a union from [Enums and unions](/docs/tour/enums-and-unions).

## When the compiler says no

A trait cannot be used where a type is expected.

```tide reject TYPE
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

fn main(): void {
    let d = Dog { name: "Rex" };
    let s: Speaker = d;
}
```

An `impl` must supply every method of the trait. This one leaves out `label`.

```tide reject TYPE
struct Dog {
    name: string;
}

trait Pet {
    fn speak(&self): string;
    fn label(&self): string;
}

impl Pet for Dog {
    fn speak(&self): string {
        return "woof";
    }
}

fn main(): void {
    println("unreachable");
}
```

A method must match the trait's signature. Here the trait declares a `string` result and the method returns an `i32`. A different parameter type or a different receiver is refused the same way.

```tide reject TYPE
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Speaker for Dog {
    fn speak(&self): i32 {
        return 1;
    }
}

fn main(): void {
    println("unreachable");
}
```

A bounded function refuses a type that does not implement the trait. `Rock` has no `impl Speaker`.

```tide reject TYPE
struct Rock {
    weight: i32;
}

trait Speaker {
    fn speak(&self): string;
}

fn announce<T: Speaker>(who: &T): void {
    println(who.speak());
}

fn main(): void {
    let r = Rock { weight: 3 };
    announce(&r);
}
```

Having a method of the right name is not enough. The type must say `impl Speaker for Dog`. This `Dog` has `speak` in a plain `impl` block, and the bound still refuses it.

```tide reject TYPE
struct Dog {
    name: string;
}

trait Speaker {
    fn speak(&self): string;
}

impl Dog {
    fn speak(&self): string {
        return "woof";
    }
}

fn announce<T: Speaker>(who: &T): void {
    println(who.speak());
}

fn main(): void {
    let d = Dog { name: "Rex" };
    announce(&d);
}
```

A method becomes a function named `Type__method`, so a type cannot have two methods of one name. Two traits that both ask for `id` cannot both be implemented for `Dog`.

```tide reject TYPE
struct Dog {
    name: string;
}

trait Tagged {
    fn id(&self): string;
}

trait Chipped {
    fn id(&self): string;
}

impl Tagged for Dog {
    fn id(&self): string {
        return "tag";
    }
}

impl Chipped for Dog {
    fn id(&self): string {
        return "chip";
    }
}

fn main(): void {
    println("unreachable");
}
```

A `&mut self` method of a trait needs a mutable value, like any other `&mut self` method. `fixed` is a `let`.

```tide reject INV-2
struct Counter {
    n: i32;
}

trait Resettable {
    fn reset(&mut self): void;
}

impl Resettable for Counter {
    fn reset(&mut self): void {
        self.n = 0;
    }
}

fn main(): void {
    let fixed = Counter { n: 1 };
    fixed.reset();
}
```

## What to remember

- `trait Name { fn method(&self): T; }` declares method signatures without bodies.
- `impl Trait for Type { ... }` implements the trait. It must supply every method, with the trait's signature.
- A trait method is called like any method: `value.method()`.
- `fn f<T: Trait>(x: &T)` takes any type that implements the trait.
- `T: A + B` asks for several traits.
- A type implements a trait only by saying so with `impl Trait for Type`.
- A method is the function `Type__method`. A type cannot have two methods of one name.
- Dispatch is decided at compile time. A trait is not a type and has no values.
- Traits have no default methods.
