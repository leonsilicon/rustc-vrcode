#!/usr/bin/env bun
/**
 * Does `-Zinterface-hash` tell a dependent exactly when something that it read has changed?
 *
 * RUSTC=… hashes.ts [CASE…] [-v]: compiles a small library before and after an edit, and against the old one a dependent that uses
 * all of it, one that calls a single function, and one with a glob import. Each case says whether the first one has to be compiled again.
 */
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { ALL, BASE, cases, GLOB, ONE, type Want } from "./cases/hashes.ts";
import { crateHash, Items, needs, type Pairs, pool, readSymbols, readUsed, run, stillHolds, tools, withTemp } from "./harness.ts";

const { rustc, flags } = tools();

async function compile(dir: string, name: string, text: string, options: string[]): Promise<void> {
  await Bun.write(join(dir, `${name}.rs`), text);
  const command = [rustc, join(dir, `${name}.rs`), `--crate-name=${name}`, "--crate-type=lib", "--edition=2024", "--emit=metadata,link", "-Cdebuginfo=line-tables-only", "-Cembed-bitcode=no"];
  command.push("-Zinterface-hash", ...flags, "--out-dir", dir, `-Ldependency=${dir}`, ...options.map((o) => (o === "incremental" ? `-Cincremental=${dir}/inc` : o)));
  if (name !== "lib") command.push("--extern", `lib=${dir}/liblib.rmeta`);
  const result = await run(command, { env: { ...process.env, RUSTC_BOOTSTRAP: "1" } });
  if (result.code) throw new Error(`${name}: ${result.stderr}`);
}

const items = (dir: string) => ({ hash: crateHash(join(dir, "liblib.rmeta")), list: new Items(readFileSync(join(dir, "liblib.items"))) });

function read(dir: string, name: string, list: Items): { keys: bigint[]; pairs: Pairs } {
  const keys = readUsed(readFileSync(join(dir, `lib${name}.used`))).find(({ path }) => path.endsWith("/liblib.rmeta"))?.keys;
  if (!keys?.length) throw new Error(`${name} has read nothing of the library`);
  if (!existsSync(join(dir, `lib${name}.symbols`))) throw new Error(`${name} has no list of symbols`);
  return { keys, pairs: needs(list, keys, readSymbols(readFileSync(join(dir, `lib${name}.symbols`)))) };
}

const verbose = process.argv.includes("-v");
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const all = [[], ["incremental"], ["-O"]].flatMap((options) => {
  let base = BASE;
  if (options.includes("-O")) {
    // Small functions are inlined into dependents otherwise.
    for (const f of ["pub fn plain", "fn name(&self) -> String {"]) base = base.replaceAll(f, `#[inline(never)] ${f}`);
    base = base.replaceAll("a * 2", "{ std::hint::black_box(vec![a]); a * 2 }");
  }
  const chosen = cases(flags.includes("-Zstable-impl-numbers")).filter(([name]) => !only.length || only.includes(name));
  return chosen.map(([name, change, want]) => ({ options, base, name, change, want }));
});
if (!all.length) throw new Error("no such case");

const wrong = await pool(all, async ({ options, base, name, change, want }) =>
  withTemp(async (dir) => {
    const label = `${options.join(" ") || "plain"}, ${name}`;
    try {
      await compile(dir, "lib", base, options);
      const old = items(dir);
      const users = new Map<string, ReturnType<typeof read>>();
      for (const [user, text] of [["all", ALL], ["one", ONE], ["glob", GLOB]] as const) {
        await compile(dir, user, text, options);
        users.set(user, read(dir, user, old.list));
      }
      await compile(dir, "lib", change(base), options);
      const now = items(dir);
      const got = (user: string): Want => {
        const { keys, pairs } = users.get(user)!;
        return old.hash === now.hash && stillHolds(now.list, pairs, keys) ? "same" : "new";
      };
      const right = want === "new for glob imports" ? got("all") === "same" && got("glob") === "new" : got("all") === want;
      if (verbose) console.log(`      ${label}: ${got("all")}, one: ${got("one")}, glob: ${got("glob")}`);
      if (!right) console.log(`WRONG ${label}: ${got("all")}, glob import ${got("glob")}, expected ${want}${old.hash === now.hash ? "" : ", another crate hash"}`);
      return !right;
    } catch (error) {
      console.log(`WRONG ${label}: ${error instanceof Error ? error.message : error}`);
      return true;
    }
  }),
);
const bad = wrong.filter(Boolean).length;
console.log(`${all.length} cases, ${bad} wrong`);
process.exit(bad ? 1 : 0);
