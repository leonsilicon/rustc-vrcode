#!/usr/bin/env bun
/**
 * Is `libx.symbols` right, also where the "object files" are LLVM bitcode (`-C linker-plugin-lto`)?
 *
 * RUSTC=… bitcode.ts
 * For each target of the toolchain: from bitcode, a crate has to need the same instances of a library as from object code, and it has no
 * list if it has assembly that only an assembler can read. Also checks the version of the compiler.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Items, pool, readSymbols, run, tools, withTemp } from "./harness.ts";
import { description } from "../scripts/description.ts";

const { rustc, flags } = tools();
let [checks, bad] = [0, 0];
function check(what: string, right: boolean, more = ""): void {
  checks++;
  if (!right) {
    bad++;
    console.log(`WRONG ${what}${more && `: ${more}`}`);
  }
}

const LIB = `pub fn shared<T: Copy + Into<u64>>(all: &[T]) -> u64 { all.iter().map(|&x| x.into()).sum() }
pub fn other<T: Copy + Into<u64>>(x: T) -> u64 { x.into() * 3 }
pub fn instances() -> u64 { shared(&[1u8, 2]) + other(1u16) + other(2u8) }
pub fn plain(x: u64) -> u64 { x + 1 }
`;
const USER = "pub fn user() -> u64 { lib::shared(&[3u8]) + lib::plain(1) }\n";
const BOTH = USER + "pub mod second { pub fn user() -> u64 { lib::other(5u16) } }\n";
const ASSEMBLY: Record<string, string> = {
  "global_asm!": `${USER}core::arch::global_asm!(".globl marked", "marked:", "ret");\n`,
  "a naked function": `${USER}#[unsafe(naked)] pub extern "C" fn naked() { core::arch::naked_asm!("ret") }\n`,
};
const OBJECT = ["-Cembed-bitcode=no"];
const LTO = ["-Clinker-plugin-lto"];

const compile = async (dir: string, target: string, name: string, text: string, options: string[]) => {
  await Bun.write(join(dir, `${name}.rs`), text);
  for (const extension of ["symbols", "used", "items"]) rmSync(join(dir, `lib${name}.${extension}`), { force: true });
  const command = [rustc, join(dir, `${name}.rs`), `--crate-name=${name}`, "--crate-type=lib", "--edition=2024", "--emit=metadata,link", `--target=${target}`, "-Zinterface-hash", ...flags, "--out-dir", dir, `-L${dir}`, ...options];
  if (name !== "lib") command.push("--extern", `lib=${dir}/liblib.rmeta`);
  const result = await run(command, { env: { ...process.env, RUSTC_BOOTSTRAP: "1" } });
  if (result.code) throw new Error(`${target} ${name} ${options.join(" ")}: ${result.stderr}`);
  const symbols = join(dir, `lib${name}.symbols`);
  return existsSync(symbols) ? readSymbols(readFileSync(symbols)) : undefined;
};

const TARGETS = ["aarch64-apple-darwin", "aarch64-apple-ios", "aarch64-apple-ios-sim", "aarch64-linux-android", "wasm32-unknown-unknown"];
await pool(TARGETS, (target) =>
  withTemp(async (dir) => {
    try {
      await compile(dir, target, "lib", LIB, OBJECT);
      const items = new Items(readFileSync(join(dir, "liblib.items")));
      /** The instances of the library that a crate links to. */
      const linked = (symbols: bigint[] | undefined) => symbols && symbols.filter((key) => items.hashes.has(key)).map(String).sort().join(" ");
      const count = (symbols: bigint[] | undefined) => symbols?.filter((key) => items.hashes.has(key)).length;

      const object = await compile(dir, target, "user", USER, OBJECT);
      const both = await compile(dir, target, "user", BOTH, OBJECT);
      check(`${target}: an object needs one instance`, count(object) === 1, linked(object));
      check(`${target}: another object needs two`, count(both) === 2, linked(both));
      for (const options of [LTO, [...LTO, ...OBJECT], [...LTO, "-Ccodegen-units=1"]]) {
        const bitcode = await compile(dir, target, "user", USER, options);
        check(`${target} ${options.join(" ")}: bitcode needs what the object needs`, linked(bitcode) === linked(object), `${linked(bitcode)} instead of ${linked(object)}`);
        const two = await compile(dir, target, "user", BOTH, options);
        check(`${target} ${options.join(" ")}: the same for two`, linked(two) === linked(both), `${linked(two)} instead of ${linked(both)}`);
      }
      const names = new Set((await compile(dir, target, "user", USER, LTO))?.map(String));
      check(`${target}: also symbols that are not generic`, names.size > 1, `${names.size}`);

      // Codegen units that did not change come from the last session, and their lists have to as well.
      const incremental = [...LTO, `-Cincremental=${dir}/inc`, "-Ccodegen-units=16"];
      for (const [text, want] of [[BOTH, both], [BOTH, both], [BOTH + "pub fn more() {}\n", both], [USER, object], [BOTH, both]] as const) {
        const got = await compile(dir, target, "user", text, incremental);
        check(`${target} incremental: bitcode needs what the object needs`, linked(got) === linked(want), `${linked(got)} instead of ${linked(want)}`);
      }

      if (target !== "wasm32-unknown-unknown") {
        for (const [what, text] of Object.entries(ASSEMBLY)) {
          check(`${target}: a list for an object with ${what}`, linked(await compile(dir, target, "user", text, OBJECT)) === linked(object));
          check(`${target}: no list for bitcode with ${what}`, (await compile(dir, target, "user", text, LTO)) === undefined);
          check(`${target}: also not from the last session, ${what}`, (await compile(dir, target, "user", text, incremental)) === undefined);
          check(`${target}: not for that either, ${what}`, (await compile(dir, target, "user", text, incremental)) === undefined);
        }
      }
      check(`${target}: no list if an object has bitcode in it`, (await compile(dir, target, "user", USER, ["-Cembed-bitcode=yes"])) === undefined);
      const left = readdirSync(dir).filter((file) => file.includes(".rcgu."));
      check(`${target}: no temporary files are left`, !left.length, left.join(" "));
    } catch (error) {
      check(target, false, error instanceof Error ? error.message : String(error));
    }
  }),
);

const version = (await run([rustc, "-vV"])).stdout;
check("the version names this compiler and these patches", version.startsWith(`rustc 1.101.0-nightly (21b707e3f 2026-09-30) (${await description()})\n`), version);
const without = await withTemp(async (dir) => {
  await Bun.write(join(dir, "x.rs"), LIB);
  const { code } = await run([rustc, join(dir, "x.rs"), "--crate-type=lib", "--emit=metadata,link", "--out-dir", dir]);
  return code ? ["failed"] : readdirSync(dir).sort();
});
check("no other files without -Zinterface-hash", without.join(" ") === "libx.rlib libx.rmeta x.rs", without.join(" "));

console.log(`${checks} checks, ${bad} wrong`);
process.exit(bad ? 1 : 0);
