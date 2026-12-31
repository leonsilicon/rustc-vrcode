#!/usr/bin/env bun
/**
 * Does the metadata of a dependent have positions in another crate whose hash does not cover them?
 *
 * RUSTC=… spans.ts [CASE…] [-v]: compiles a crate and a dependent, moves everything in the crate, and compiles both again. If no
 * hash that the dependent has read is another one, a build system would keep the old dependent, so the new one has to be the same,
 * byte for byte. Only its full hash, which covers all of the crates below it, may differ.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CASES, MODULE, MOVES } from "./cases/spans.ts";
import { crateHash, Items, needs, pool, readSymbols, readUsed, run, stillHolds, tools, withTemp } from "./harness.ts";

const { rustc, flags } = tools();
const verbose = process.argv.includes("-v");
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));

async function compile(dir: string, name: "base" | "above", text: string, incremental: boolean): Promise<void> {
  await Bun.write(join(dir, `${name}.rs`), `${text}\n`);
  const command = [rustc, `${name}.rs`, `--crate-name=${name}`, "--crate-type=lib", "--edition=2024", "--emit=metadata,link", "-Cdebuginfo=line-tables-only", "-Cembed-bitcode=no"];
  command.push("-Zinterface-hash", ...flags, "--out-dir=.", "-Ldependency=.");
  if (incremental) command.push("-Cincremental=inc");
  if (name === "above") command.push("--extern=base=libbase.rmeta");
  const result = await run(command, { cwd: dir, env: { ...process.env, RUSTC_BOOTSTRAP: "1" } });
  if (result.code) throw new Error(`${name}: ${result.stderr}`);
}

/** Whether two files differ in more than one value of 16 bytes, the full hash. */
function differs(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return true;
  const at = [...a.keys()].filter((i) => a[i] !== b[i]);
  return at.length > 0 && at.at(-1)! - at[0]! >= 16;
}

const all = [false, true].flatMap((incremental) =>
  MOVES.flatMap(([moved, move]) => CASES.filter(({ name }) => !only.length || only.includes(name)).map((test) => ({ ...test, incremental, moved, move }))),
);
if (!all.length) throw new Error("no such case");

const wrong = await pool(all, ({ name, base, above, want, incremental, moved, move }) =>
  withTemp(async (dir) => {
    const label = `${incremental ? "incremental" : "plain"}, ${name}, ${moved}`;
    try {
      const read = (file: string) => readFileSync(join(dir, file));
      await Bun.write(join(dir, "m.rs"), MODULE);
      await compile(dir, "base", base, incremental);
      await compile(dir, "above", above, incremental);
      const old = { hash: crateHash(join(dir, "libbase.rmeta")), items: new Items(read("libbase.items")), above: read("libabove.rmeta") };
      const keys = readUsed(read("libabove.used")).find(({ path }) => path.endsWith("libbase.rmeta"))?.keys;
      if (!keys?.length) throw new Error("the dependent has read nothing of the crate");
      const pairs = needs(old.items, keys, readSymbols(read("libabove.symbols")));

      await compile(dir, "base", move(base), incremental);
      const items = new Items(read("libbase.items"));
      if (crateHash(join(dir, "libbase.rmeta")) !== old.hash) throw new Error("another crate hash");
      const got = stillHolds(items, pairs, keys) ? "same" : "new";
      await compile(dir, "above", above, incremental);
      const other = differs(old.above, read("libabove.rmeta"));

      const changed = pairs.filter(([key, value]) => items.value(key, new Set(keys)) !== value).length;
      if (verbose) console.log(`      ${label}: ${got}, ${changed} of ${pairs.length} hashes changed, ${other ? "other" : "the same"} metadata`);
      if (got === "same" && other) console.log(`WRONG ${label}: the metadata of the dependent changes, but no hash that it has read`);
      else if (got !== want) console.log(`WRONG ${label}: ${got}, expected ${want}`);
      else return false;
      return true;
    } catch (error) {
      console.log(`WRONG ${label}: ${error instanceof Error ? error.message : error}`);
      return true;
    }
  }),
);
const bad = wrong.filter(Boolean).length;
console.log(`${all.length} cases, ${bad} wrong`);
process.exit(bad ? 1 : 0);
