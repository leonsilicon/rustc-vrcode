// A small library, edits of it, and whether a crate that uses all of it has to be compiled again.
// From tests/hashes.py of rustc-brr (https://github.com/eisbaw/rustc-brr), MIT License, Copyright (c) 2026 Mark Ruvald Pedersen.

export type Want = "same" | "new" | "new for glob imports";
const SAME = "same", NEW = "new", NAMES = "new for glob imports";

/** The first occurrence. An edit that finds nothing would test nothing. */
const R = (a: string, b: string) => (t: string) => {
  if (!t.includes(a)) throw new Error(`no ${JSON.stringify(a)}`);
  return t.replace(a, () => b);
};

export const ALL = String.raw`use lib::Shape;
struct Mine; impl Shape for Mine { fn name(&self) -> String { "mine".into() } }
pub fn all() -> String {
    let p = lib::Point::new(1);
    format!("{} {} {} {} {} {} {:?} {} {} {:?} {} {}", lib::plain(1 as _), lib::generic(2), lib::inlined(3), lib::constant(4), lib::LIMIT, lib::TABLE[0],
        lib::opaque().collect::<Vec<_>>(), p.y() + p.x, p.name(), lib::last(), lib::twice!(3), lib::uses_inner(1u8) + Mine.area() + p.area())
}
`
export const GLOB = 'use lib::*; pub fn glob() -> u32 { plain(1 as _) }\n'
export const ONE = 'pub fn one() -> u32 { lib::plain(1 as _) }\n'
export const BASE = String.raw`//! A library.
use std::fmt::Debug;

/// Adds.
pub fn plain(a: u32) -> u32 {
    let b = a + 1;
    helper(b)
}
fn helper(a: u32) -> u32 { a * 2 }
pub fn generic<T: Debug>(t: T) -> String {
    format!("{t:?}")
}
#[inline]
pub fn inlined(a: u32) -> u32 { a + 3 }
pub const fn constant(a: u32) -> u32 { a + 4 }
pub const LIMIT: u32 = constant(1);
pub static TABLE: [u8; 3] = [1, 2, 3];
pub struct Point { pub x: u32, y: u32 }
impl Point {
    pub fn new(x: u32) -> Self { Point { x, y: 7 } }
    pub fn y(&self) -> u32 { self.y }
}
pub trait Shape { fn area(&self) -> u32 { 5 } fn name(&self) -> String; }
impl Shape for Point { fn name(&self) -> String { "point".to_string() } }
#[macro_export]
macro_rules! twice { ($e:expr) => { $e + $e }; }
pub fn opaque() -> impl Iterator<Item = u32> { (0..3).map(|x| x + 1) }
struct Inner; impl Shape for Inner { fn name(&self) -> String { String::new() } }
#[inline(never)] fn far(x: u32) { drop(x) }
pub fn uses_inner<T>(_t: T) -> u32 { far(1); Inner.area() }
pub fn last() -> Vec<u32> { vec![1, 2] }
`

/** `stableNumbers`: without -Zstable-impl-numbers, a new impl gives the later ones other numbers. */
export const cases = (stableNumbers: boolean): [string, (t: string) => string, Want][] => {
  const MOVED = stableNumbers ? SAME : NEW;
  return [
  ['nothing', (t) => t, SAME],
  ['number in a private body', R('a + 1;', 'a + 9;'), SAME],
  ['text in a trait method body of an impl', R('"point"', '"spot"'), SAME],
  ['new statement and lines in a private body', R('let b = a + 1;\n', 'let b = a + 1;\n    let c = b;\n    let b = c + 1;\n'), NEW], // moves lines of generic code below
  ['new statement on the same line', R('let b = a + 1;', 'let c = a; let b = c + 1;'), SAME],
  ['private helper body', R('a * 2', 'a * 3'), SAME],
  ['a body at the end grows by lines', R('{ vec![1, 2] }', '{\n    let v = vec![1, 2];\n    v\n}'), SAME],
  ['comment at the end', (t) => t + '// more\n', SAME],
  ['body of a generic function', R('"{t:?}"', '"{t:#?}"'), NEW],
  ['line of a generic function', R('pub fn generic', '\npub fn generic'), NEW],
  ['body of an inline function', R('a + 3', 'a + 5'), NEW],
  ['body of a const function', R('a + 4', 'a + 6'), NEW],
  ['value of a constant', R('constant(1)', 'constant(2)'), NEW],
  ['signature', R('plain(a: u32) -> u32 {\n    let b = a + 1;', 'plain(a: u64) -> u32 {\n    let b = a as u32 + 1;'), NEW],
  ['new public function', (t) => t + 'pub fn more() {}\n', NAMES],
  ['private function made public', R('fn helper', 'pub fn helper'), NAMES],
  ['private field type', (t) => t.replaceAll('y: u32 }', 'y: u16 }').replaceAll('u32 { self.y }', 'u32 { self.y as u32 }'), NEW],
  ['default method body', R('{ 5 }', '{ 6 }'), NEW],
  ['macro body', R('$e + $e }', '$e * 2 }'), NEW],
  ['hidden type', R('(0..3).map(|x| x + 1)', '(0..3).filter(|x| *x > 1)'), NEW],
  ['derive on a type', R('pub struct Point', '#[derive(Clone)] pub struct Point'), NEW],
  ['doc comment', R('/// Adds.', '/// Sums.'), NEW],
  ['must_use', R('pub fn last', '#[must_use] pub fn last'), NEW],
  ['deprecated', R('pub fn last', '#[deprecated] pub fn last'), NEW],
  ['new macro call in a private body', R('a * 2', '{ assert!(a < 9); println!("{a}"); a * 2 }'), SAME],
  ['new closure in a private body', R('a * 2', '(|| a * 2)()'), SAME],
  ['private function', R('fn helper', 'fn other() {} fn helper'), SAME],
  ['private type with impls', (t) => t + '#[derive(Debug, Clone, PartialEq)] struct Hidden(u32, String); impl Hidden { fn f(&self) {} }\n', SAME],
  ['private type with derived impls before other impls', R('fn helper', '#[derive(Debug, Clone, PartialEq)] struct Hidden(u32, String); fn helper'), SAME],
  ['private type with an impl before other impls, which changes their names', R('fn helper', 'struct Hidden; impl Hidden { fn f(&self) {} } fn helper'), MOVED],
  ['private import', R('fn helper', 'use std::collections::HashMap; fn helper'), SAME],
  ['private method', R('-> u32 { self.y }', '-> u32 { self.y } fn z(&self) {}'), SAME],
  ['private module', R('fn helper', 'mod hidden { pub fn g() {} } fn helper'), SAME],
  ['test module', (t) => t + '#[cfg(test)] mod tests { #[test] fn t() {} }\n', SAME],
  ['private trait with an impl for a public type', (t) => t + 'trait Local { fn l(&self) {} } impl Local for Point {}\n', SAME],
  ['public trait with an impl for a public type', R('fn helper', 'pub trait Local { fn l(&self) {} } impl Local for Point {} fn helper'), MOVED],
  ['public method', R('pub fn y(&self)', 'pub fn z(&self) {} pub fn y(&self)'), NEW],
  ['impl of a public trait', R('fn helper', 'impl Default for Point { fn default() -> Self { Point::new(1) } } fn helper'), MOVED],
  ['drop', R('fn helper', 'impl Drop for Point { fn drop(&mut self) {} } fn helper'), NEW],
  ['public import', R('fn helper', 'pub use std::collections::HashMap; fn helper'), NAMES],
  ['public name in a public module', R('fn helper', 'pub mod hidden { pub fn g() {} } fn helper'), NAMES],
  ['closure in a generic function', R('format!("{t:?}")', '(|| format!("{t:?}"))()'), NEW],
  ['private type in the hidden type', R('(0..3).map(|x| x + 1)', '{ struct It(u32); impl Iterator for It { type Item = u32; fn next(&mut self) -> Option<u32> { None } } It(1) }'), NEW],
  ['field of a private type in a public one', (t) => t.replaceAll('y: u32 }', 'y: In }').replaceAll('y: 7', 'y: In(7)').replaceAll('self.y }', 'self.y.0 }') + 'struct In(u32);\n', NEW],
  ['method of an impl for a type that only a generic body uses', R('impl Shape for Inner {', 'impl Shape for Inner { fn area(&self) -> u32 { 9 }'), NEW],
  ['drop of a type that only a generic body uses', (t) => t + 'impl Drop for Inner { fn drop(&mut self) {} }\n', NEW],
  ['private trait for a type that only a generic body uses', (t) => t + 'trait Other { fn o(&self) {} } impl Other for Inner {}\n', SAME],
  ['signature of a private function in a generic body', R('fn far(x: u32)', 'fn far(x: u64)'), NEW],
  ['body of a private function in a generic body', R('drop(x) }', 'drop(x + 1) }'), SAME],
  ['panic in a private body', R('a * 2', 'a.checked_mul(2).unwrap()'), SAME],
  ['private body uses a new generic instance', R('a * 2', '{ let v: Vec<[u16; 7]> = Vec::with_capacity(a as usize); v.capacity() as u32 }'), SAME],
  ['private enum in a private field', (t) => t.replaceAll('y: u32 }', 'y: E }').replaceAll('y: 7', 'y: E::A').replaceAll('self.y }', 'self.y as u32 }') + '#[derive(Clone, Copy)] enum E { A, B }\n', NEW],
  ['private function made generic', (t) => t.replaceAll('fn helper(a: u32)', 'fn helper<T>(a: u32)').replaceAll('helper(b)', 'helper::<u8>(b)'), SAME],
  ];
};
