// A crate, a dependent, and whether the dependent has to be compiled again once everything in the crate has moved.

export type Case = { name: string; base: string; above: string; want: "new" | "same" };

/** `m.rs`, next to the crate. */
export const MODULE = "pub fn hi() {}\n";
const M = '#[path = "m.rs"] pub mod m;';

const NEW: [name: string, base: string, above: string][] = [
  // A glob import copies the names with their positions into the metadata, a private one too.
  ["module, public glob import", M, "pub use base::*;"],
  ["module, private glob import", M, "use base::*; pub fn f() { m::hi() }"],
  ["import, glob import", "mod a { pub struct S; } pub use a::S;", "pub use base::*;"],
  ["renamed import, glob import", "mod a { pub fn f() {} } pub use a::f as g;", "pub use base::*;"],
  ["glob import of a glob import", "mod a { pub struct S; } pub use a::*;", "pub use base::*;"],
  ["glob import of a nested module", "pub mod n { pub mod o { pub fn f() {} } }", "pub use base::n::o::*;"],
  ["ambiguous names", "mod a { pub struct S; } mod b { pub struct S; } pub use a::*; pub use b::*;", "pub use base::*;"],
  ["crate as a name", "pub extern crate core as c;", "pub use base::*;"],
  ["exported macro", "#[macro_export] macro_rules! mm { () => { 1 } }", "pub use base::*;"],
  ["names from a macro", "macro_rules! mk { ($n:ident) => { pub struct $n; pub struct Fixed; } } mk!(Q);", "pub use base::*;"],
  ["foreign function", 'unsafe extern "C" { pub fn abs(x: i32) -> i32; }', "pub use base::*;"],
  ["other items", "pub const C: u32 = 1; pub static S: u32 = 2; pub fn f() {} pub struct T(pub u8); pub trait X {}", "pub use base::*;"],
  ["variants", "pub enum E { A, B(u8) }", "pub use base::E::*;"],
  // A type takes over the bounds that a type or a trait in its fields needs, with their positions.
  ["bound of a type", "pub struct B<'a, T: 'a>(pub &'a T);", "pub struct A<'a, T>(pub base::B<'a, T>);"],
  ["inferred bound of a type", "pub struct B<'a, T>(pub &'a T);", "pub struct A<'a, T>(pub base::B<'a, T>);"],
  ["inferred bound of an enum", "pub enum B<'a, T> { X(&'a T) }", "pub enum A<'a, T> { Y(base::B<'a, T>) }"],
  ["bound of a lifetime", "pub struct B<'a, 'b: 'a>(pub &'a u8, pub &'b u8);", "pub struct A<'a, 'b>(pub base::B<'a, 'b>);"],
  ["bound of a trait", "pub trait B<'a, T: 'a> { type X; }", "pub struct A<'a, T, U: base::B<'a, T>>(pub U::X, pub &'a u8, pub std::marker::PhantomData<T>);"],
  ["bound of a trait object", "pub trait B<'a, T: 'a> {}", "pub struct A<'a, T>(pub Box<dyn base::B<'a, T> + 'a>);"],
];

// Positions that do not end up in the dependent. If these were "new", each new line would compile far too much.
const SAME: typeof NEW = [
  ["path to a module", M, "pub fn f() { base::m::hi() }"],
  ["import of one name", M, "pub use base::m; pub fn f() { m::hi() }"],
  ["import of one variant", "pub enum E { A, B(u8) }", "pub use base::E::A;"],
  ["other bounds", "pub trait X {} pub struct B<T: X>(pub T);", "pub struct A<T: base::X>(pub base::B<T>);"],
  ["bounds of a function", "#[inline(never)] pub fn w<'a>(t: &'a u8) -> &'a u8 { t }", "pub fn v<'a>(t: &'a u8) -> &'a u8 { base::w(t) }"],
  ["impl of a trait", "pub trait R { fn r(&self) -> impl Iterator<Item = u32> + '_; }", "pub struct A; impl base::R for A { fn r(&self) -> impl Iterator<Item = u32> + '_ { 0..3 } }"],
  ["type alias", "pub type T<U> = Vec<U>;", "pub type V = base::T<u8>; pub fn v() -> V { vec![] }"],
  ["derived impls", "#[derive(Clone, Debug, PartialEq)] pub struct D(pub u32);", "#[derive(Clone, Debug, PartialEq)] pub struct A(pub base::D);"],
];

export const CASES: Case[] = ([["new", NEW], ["same", SAME]] as const).flatMap(([want, all]) => all.map(([name, base, above]) => ({ name, base, above, want })));

/** Each moves everything and changes nothing else. */
export const MOVES: [name: string, move: (text: string) => string][] = [
  ["4 lines down", (text) => `\n\n\n\n${text}`],
  ["to the right", (text) => `/* */ ${text}`],
];
