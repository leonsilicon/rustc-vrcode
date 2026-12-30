// A library and a program with marks, and what an edit can put at each of them.
// From tests/histories.py of rustc-brr (https://github.com/eisbaw/rustc-brr), MIT License, Copyright (c) 2026 Mark Ruvald Pedersen.

export const LIB = String.raw`/*L0*/ use std::fmt::Debug;
#[macro_export] macro_rules! sum { ($($x:expr),*) => {{ let mut s = 0u64; $( s += ($x) as u64; )* /*LM*/ s }}; }
#[macro_export] macro_rules! make { ($n:ident, $t:ty) => { #[derive(Debug, Clone, PartialEq, Default)] pub struct $n { pub a: $t, pub b: Option<Box<$t>> } impl $n { pub fn show(&self) -> String { format!("{self:?} {}", line!()) } } }; }
pub fn show<T: Debug>(t: &T) -> String { /*LG*/ format!("<{t:?}>") }
#[inline] pub fn small(x: u32) -> u32 { x /*LI*/ + 1 }
pub fn plain(x: u32) -> u32 { x /*LP*/ * 2 }
pub const TABLE: &[&str] = &["one", "two", /*LC*/];
pub static WORDS: [&[u8]; 2] = [b"alpha", b"beta"/*LS*/];
pub trait Area { const SIDES: u32; fn area(&self) -> f64; fn name(&self) -> String { format!("{}-gon", Self::SIDES) } }
make!(FromLib, u16);
`;

export const APP: Record<string, string> = {
"main.rs": String.raw`/*A0*/
mod a; mod b; mod c; mod d;
fn main() { a::run(); b::run(); c::run(); d::run(); println!("{}", lib::plain(4)); }
`,
"a.rs": String.raw`/*B0*/
use lib::*; use std::collections::BTreeMap;
make!(Local, String); /*B1*/
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)] pub enum Kind { Tiny, Large(u8), Named { n: i32 }, /*BE*/ }
pub static TEXTS: [(&str, &[u8]); 3] = [("a", b"\x00\x01"), ("b", b"bytes"), ("c", b""/*BS*/)];
pub const NESTED: &[&[Option<&'static str>]] = &[&[Some("x"), None], &[/*BC*/]];
pub fn count(kinds: &[Kind]) -> BTreeMap<Kind, usize> { let mut m = BTreeMap::new(); for k in kinds { *m.entry(*k).or_default() += 1; } /*BB*/ m }
pub fn run() {
    let l = Local { a: "x".into(), b: Some(Box::new("y".into())) }; println!("{} {}", l.show(), FromLib::default().show());
    println!("{:?} {:?} {:?}", count(&[Kind::Tiny, Kind::Large(3), Kind::Tiny, Kind::Named { n: -1 }]), TEXTS, NESTED);
    println!("{} {}", sum!(1, 2, small(3)), show(&TABLE)); /*BR*/
}
`,
"b.rs": String.raw`/*C0*/
use std::{future::Future, pin::pin, task::{Context, Poll, Waker}};
fn block<F: Future>(f: F) -> F::Output { let mut f = pin!(f); let mut c = Context::from_waker(Waker::noop()); loop { if let Poll::Ready(x) = f.as_mut().poll(&mut c) { return x } } }
async fn step(x: u32) -> u32 { /*CS*/ let kept = [x; 3]; std::future::ready(()).await; kept[1] + 1 }
async fn all(n: u32) -> u32 { let mut s = 0; for i in 0..n { s += step(i).await; /*CA*/ } s }
fn adder(k: i64) -> impl Fn(i64) -> i64 { move |x| { let f = |y: i64| y + k; f(x) /*CC*/ } }
fn numbers(n: usize) -> impl Iterator<Item = usize> + Clone { (0..n).filter(|x| x % 2 == 0).map(|x| x * 3 /*CI*/) }
fn unused_one() -> u32 { 7 /*CU*/ }
pub fn run() { println!("{} {} {:?}", block(all(4)), adder(5)(6), numbers(9).collect::<Vec<_>>()); /*CR*/ }
`,
"c.rs": String.raw`/*D0*/
use lib::Area; use std::rc::Rc;
struct Square(f64); struct Tri(f64);
impl Area for Square { const SIDES: u32 = 4; fn area(&self) -> f64 { self.0 * self.0 /*DS*/ } }
impl Area for Tri { const SIDES: u32 = 3; fn area(&self) -> f64 { self.0 /*DT*/ } /*DI*/ }
trait Speak { fn speak(&self) -> String; } impl<T: Area> Speak for T { fn speak(&self) -> String { format!("{} {:.1}", self.name(), self.area()) } }
macro_rules! caught { ($e:expr) => { match std::panic::catch_unwind(|| $e) { Ok(v) => format!("{v:?}"), Err(e) => format!("panic {:?}", e.downcast_ref::<String>()) } } }
fn index(v: &[u32], i: usize) -> u32 { /*DX*/ v[i] }
pub fn run() { let all: Vec<Rc<dyn Speak>> = vec![Rc::new(Square(2.0)), Rc::new(Tri(3.0))]; for s in &all { println!("{}", s.speak()); } println!("{} {}", caught!(index(&[1, 2], 1)), caught!(index(&[1, 2], 5))); /*DR*/ }
`,
"d.rs": String.raw`/*E0*/
const fn fib(n: u32) -> u64 { let (mut a, mut b, mut i) = (0, 1, 0); while i < n { (a, b) = (b, a + b); i += 1; } a }
const FIBS: [u64; 5] = { let mut r = [0; 5]; let mut i = 0; while i < 5 { r[i] = fib(i as u32 * 7 /*EF*/); i += 1; } r };
static NAMES: &[(&str, fn(u32) -> u32)] = &[("small", lib::small), ("own", own) /*EN*/];
fn own(x: u32) -> u32 { x ^ 0x55 /*EO*/ }
struct Loud(&'static str); impl Drop for Loud { fn drop(&mut self) { println!("drop {}", self.0); } }
fn generic<const N: usize, T: Copy + Into<u64>>(v: [T; N]) -> u64 { v.iter().map(|&x| x.into()).sum::<u64>() * N as u64 /*EG*/ }
pub fn run() { let _l = Loud("end"); println!("{FIBS:?} {:?} {} {}", NAMES.iter().map(|(n, f)| (*n, f(9))).collect::<Vec<_>>(), generic([1u8, 2, 3]), generic([7u32])); println!("{} {}", file!(), line!()); /*ER*/ }
`,
};

/** New lines, other bodies, new items, warnings, new constants. */
export const MORE: Record<string, string> = {'L0': '\n\n', 'LM': 's += 1;', 'LG': 'let _n = 3; ', 'LI': '+ 7', 'LP': '+ 5', 'LC': '"three", "four"', 'A0': '// a comment\n\n', 'B0': '\n', 'B1': 'make!(Another, u8); pub fn another() -> String { Another::default().show() }',
    'BE': 'More(u64),', 'BB': 'm.insert(Kind::Large(9), 77);', 'BC': 'Some("deep"), Some("deeper")', 'BR': 'let unused = sum!(4); println!("{:?}", caught());} fn caught() -> &\'static str { "caught"', 'C0': '#![allow(dead_code)]\n', 'CS': 'println!("step {x}");',
    'CA': 'if s > 3 { s += step(s).await; }', 'CC': '+ { let g = |z: i64| z * 2; g(k) }', 'CI': '+ 1', 'CU': '+ other() } fn other() -> u32 { 1', 'CR': 'let x = unused_one();', 'D0': '\n\n\n', 'DS': '+ 0.5', 'DT': '* 1.5', 'DI': 'fn name(&self) -> String { "tri".into() }',
    'DX': 'if i == 1 { return 99 }', 'DR': 'println!("{}", caught!({ let v: Vec<u8> = vec![]; v[3] }));', 'E0': '//! docs\n', 'EF': '+ 1', 'EN': ', ("third", |x| x + 1000)', 'EO': '+ 3', 'EG': '+ 1', 'ER': 'let s: &\'static [&\'static str] = &["promoted", "slice"]; println!("{s:?}"); let mut m = 3;'};

export const ERROR: Record<string, string> = {'BR': 'let e: u32 = "text";', 'CR': 'nothing();', 'DR': 'let r; { let t = 1; r = &t; } println!("{r}");'};
