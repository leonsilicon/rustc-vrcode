// Workspaces of three crates, and the edits of each history.
// From tests/holes.py of rustc-brr (https://github.com/eisbaw/rustc-brr), MIT License, Copyright (c) 2026 Mark Ruvald Pedersen.

type Files = Record<string, string>;
/** File, old, new. */
export type Edit = [string, string, string];
/** The files, and in each step one or more edits. */
export type History = [Files, (Edit | Edit[])[]];

const crate = (name: string, deps: string, files: Files): Files => ({
  [`${name}/Cargo.toml`]: `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n[dependencies]\n${[...deps].map((dep) => `${dep} = { path = "../${dep}" }\n`).join("")}`,
  ...Object.fromEntries(Object.entries(files).map(([file, text]) => [`${name}/src/${file}.rs`, text])),
});

/** So that dependents start before the crate is done. */
const FILLER = `pub mod filler { ${Array.from({ length: 600 }, (_, i) => `pub fn f${i}(x: u64) -> String { let v: Vec<u64> = (0..x).map(|y| y * ${i}).collect(); format!("{v:?}") }`).join(" ")} }\n`;
const HOOK = 'std::panic::set_hook(Box::new(|i| { println!("{}", i.location().unwrap()); println!("{}", std::backtrace::Backtrace::force_capture()) })); let _ = std::panic::catch_unwind(|| ';
const MAC = '\n\n\n#[macro_export] #[collapse_debuginfo(no)] macro_rules! check { ($e:expr) => { if !$e {\n panic!("{}", stringify!($e)) } } }\n';
const order: Files = {...crate('a', '', {lib: 'pub mod mac; pub mod plain; pub fn last<T>(_: T) {}\n' + FILLER, plain: 'pub fn p() {}\n', mac: MAC}),
  ...crate('b', 'a', {lib: 'pub fn w<T>(_: T) { a::check!(1 > 2); }\n'}), ...crate('app', 'ab', {main: 'mod other;\nfn main() { ' + HOOK + 'b::w(1u8)); a::plain::p(); other::o() }\n', other: 'pub fn o() {}\n'})};

const [APP, A] = ['app/src/main.rs', 'a/src/lib.rs'];
const TEXT = '#[inline(never)] pub fn text() -> String { String::from("one") }\npub mod other;\n';
const OTHER = 'pub fn unused() {}\n';
const linked = ({ a = TEXT, b = 'pub fn g() -> String { a::text() }\n', main = 'fn main() { let x = 1; println!("{x} {}", b::g()) }\n', deps = 'b', other = OTHER } = {}): Files =>
  ({...crate('a', '', {lib: a, other}), ...crate('b', 'a', {lib: b}), ...crate('app', deps, {main})});
const FIRST: Edit = [A, '"one"', '"two"'], SECOND: Edit = [A, '"two"', '"three\\n"'], THIRD: Edit = [A, '"three\\n"', '"one"'];
/** Runs code before `main`. */
const MORE = '#[used] #[unsafe(link_section = "__DATA,__mod_init_func")] static S: extern "C" fn() = { extern "C" fn f() { println!("before main") } f };\n';
const COUNT = 'pub struct C; pub static N: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);\nunsafe impl std::alloc::GlobalAlloc for C { unsafe fn alloc(&self, l: std::alloc::Layout) -> *mut u8 { N.store(true, std::sync::atomic::Ordering::Relaxed); unsafe { std::alloc::System.alloc(l) } }\n unsafe fn dealloc(&self, p: *mut u8, l: std::alloc::Layout) { unsafe { std::alloc::System.dealloc(p, l) } } }\n';
const EARLY = '#[unsafe(no_mangle)] pub extern "C" fn early() -> i32 { 1 }\n';

export const HISTORIES: Record<string, History> = {
  'drop glue behind a failed build': [{...crate('a', '', {lib: 'pub struct P;\n'}), ...crate('b', 'a', {lib: 'pub fn g<T>(_: T) { let _p = a::P; }\n'}), ...crate('app', 'b', {main: 'fn main() { b::g(1u8) }\n'})},
   [['a/src/lib.rs', 'struct P;', 'struct Q; impl Drop for Q { fn drop(&mut self) { println!("drop") } }'], ['a/src/lib.rs', 'Q', 'P']]],
  'generic body behind a failed build': [{...crate('a', '', {lib: '#[inline] pub fn i() -> u32 { 1 }\npub fn n<T>(_: T) -> u32 { 1 }\n'}), ...crate('b', 'a', {lib: 'pub fn g<T>(t: T) -> u32 { a::i() + a::n(t) }\n'}), ...crate('app', 'b', {main: 'fn main() { println!("{}", b::g(1u8)) }\n'})},
   [['a/src/lib.rs', '{ 1 }', '{ 2 }'], ['a/src/lib.rs', 'fn n<T>(_: T)', 'fn m<T>(_: T)'], ['a/src/lib.rs', '{ 2 }', '{ 5 }'], ['a/src/lib.rs', 'fn m<T>(_: T)', 'fn n<T>(_: T)']]],
  'code that moves by 256 bytes in its line': [{...crate('a', '', {lib: '/*x*/ #[inline(never)] pub fn f(v: Option<u8>) -> u8 { v.unwrap() }\n'}), ...crate('b', 'a', {lib: 'pub fn g() { a::f(None); }\n'}), ...crate('app', 'b', {main: 'fn main() { ' + HOOK + 'b::g()); }\n'})},
   [['a/src/lib.rs', '/*x', '/*x' + 'y'.repeat(256)], ['a/src/lib.rs', 'y'.repeat(256), '']]],
  'files change their order': [order, [['a/src/plain.rs', 'pub fn p() {}', 'pub fn p() {}\npub fn q<T>(_: T) {}'], ['app/src/other.rs', 'pub fn o() {}', 'pub fn o() { b::w(2u16); }'], ['app/src/main.rs', '1u8', '1u32']]],
  'first build, files in another order': [{...order, 'a/src/plain.rs': 'pub fn p() {}\npub fn q<T>(_: T) {}\n'}, [['app/src/main.rs', '1u8', '1u32']]],
  'names from a macro of another crate': [{...order, 'a/src/plain.rs': 'pub fn p() {}\npub fn q<T>(_: T) {}\n', 'a/src/mac.rs': MAC + '#[macro_export] macro_rules! item { () => {\n pub struct FromMacro;\n pub mod made { pub fn f() -> u8 { 1 } } } }\n',
    'b/src/lib.rs': 'a::item!();\npub fn w<T>(_: T) { made::f(); }\n', 'app/src/other.rs': 'pub fn o() { let _ = b::FromMacro; b::made::f(); }\n'},
   [['app/src/other.rs', 'pub fn o() {', 'pub fn o() { let _x = 1;'], ['b/src/lib.rs', 'made::f();', 'made::f(); made::f();'], ['a/src/plain.rs', 'pub fn q<T>(_: T) {}', ''], ['app/src/main.rs', '1u8', '1u32']]],
  'expansions change their order': [{...crate('a', '', {lib: 'pub mod mac; pub mod gen_ { pub fn z() {} }\n' + FILLER, mac: '#[collapse_debuginfo(yes)] macro_rules! inner {\n () => { panic!("inner") } }\n#[collapse_debuginfo(no)] macro_rules! other {\n () => { $crate::mac::fail() } }\n#[inline] pub fn fail() { panic!("other") }\n#[inline] pub fn both(x: u8) { if x > 7 {\n other!() } else {\n inner!() } }\n#[macro_export] macro_rules! outer { ($n:ident) => { pub fn $n<T>(_: T) { $crate::mac::go() } } }\n#[track_caller] #[inline] pub fn go() { inner!() }\nouter!(made);\n'}),
    ...crate('b', 'a', {lib: 'a::outer!(mine);\npub fn w<T>(t: T) { let n = std::mem::size_of_val(&t) as u8; if n < 99 { a::mac::both(n * 2) } a::mac::made(1u8); mine(t) }\n'}), ...crate('app', 'b', {main: 'fn main() { ' + HOOK + 'b::w(1u8)); }\n'})},
   [['a/src/lib.rs', 'pub fn z() {}', 'macro_rules! new { () => { pub fn y<T>(_: T) { println!("{}", 1) } } } new!(); pub fn z() {}'], ['app/src/main.rs', '1u8', '1u32'], ['app/src/main.rs', '1u32', '1u16']]],
  'link: other code in a library': [linked(), [FIRST, SECOND, [APP, 'x = 1', 'x = 2'], THIRD, FIRST]],
  'link: a warning in the program': [linked({main: 'fn main() { let y = 1; println!("{}", b::g()) }\n'}), [FIRST, SECOND]],
  'link: lines that move in a library': [linked({a: '// x\n' + TEXT.replace('String::from("one")', 'panic!("one")'), main: 'fn main() { ' + HOOK + 'b::g()); }\n'}), [[A, '// x', '// x\n\n'], FIRST, [A, '// x\n\n', '']]],
  'link: a library that is used for the first time': [linked({b: 'pub fn g() -> String { String::new() }\n', other: OTHER + MORE}), [['b/src/lib.rs', 'String::new()', 'a::text()'], FIRST, ['b/src/lib.rs', 'a::text()', 'String::new()']]],
  'link: main is in a library': [linked({b: 'pub fn main() { println!("{}", a::text()) }\npub fn also() { println!("also") }\n', main: '#![feature(imported_main)]\nuse b::main;\n'}), [FIRST, ['b/src/lib.rs', '"{}"', '"<{}>"'], SECOND, [APP, 'b::main', 'b::also as main'], ['b/src/lib.rs', '"also"', '"more"']]],
  'link: another allocator': [linked({a: COUNT + TEXT, main: 'fn main() { println!("{} {}", b::g(), a::N.load(std::sync::atomic::Ordering::Relaxed)) }\n', deps: 'ab'}), [FIRST, [A, 'pub struct C;', 'pub struct C; #[global_allocator] static G: C = C;'], SECOND, [A, '#[global_allocator] static G: C = C;', '']]],
  'link: a shared instance goes away': [linked({a: TEXT + 'pub fn n<T>(_: T) -> usize { size_of::<T>() }\n', b: 'pub fn g() -> usize { a::n(1u8) }\n', main: 'fn main() { println!("{} {} {}", b::g(), a::n(2u8), a::text()) }\n', deps: 'ab'}), [['b/src/lib.rs', 'a::n(1u8)', '3'], ['b/src/lib.rs', '3', 'a::n(4u8) + 1'], FIRST]],
  'link: a function for C': [linked({main: 'unsafe extern "C" { safe fn early() -> i32; }\nfn main() { println!("{} {}", early(), b::g()) }\n', other: OTHER + EARLY}), [['a/src/other.rs', '{ 1 }', '{ 2 }'], FIRST, [['a/src/other.rs', EARLY.replace('1', '2'), ''], ['b/src/lib.rs', 'pub fn g', EARLY.replace('1', '3') + 'pub fn g']], SECOND, ['b/src/lib.rs', '{ 3 }', '{ 4 }']]],
};
