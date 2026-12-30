#!/usr/bin/env bun
/**
 * Is a build that leaves dependents out the same as one from nothing?
 *
 * RUSTC=… CARGO=… edits.ts [--shard 1/2] [-v]
 * After each edit in a chain of crates that take over code from each other (generic, inline, const, macros, closures, futures,
 * shared instances), the output of the program (results, panic positions, backtraces with lines) and Cargo's warnings have to
 * be those of a build from nothing.
 */
import { rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { EDITS, FILES } from "./cases/edits.ts";
import { build, edit, readLog, writeFiles } from "./cargo.ts";
import { difference, pool, same, shard, withTemp } from "./harness.ts";

const DEPS: Record<string, string[]> = { a: [], b: ["a"], c: ["a", "b"], n: ["p"], p: [], app: ["a", "b", "c", "n"] };
const manifest = (name: string) =>
  `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\n${name === "p" ? "[lib]\nproc-macro = true\n" : ""}[dependencies]\n${DEPS[name]!.map((dep) => `${dep} = { path = "../${dep}" }\n`).join("")}`;

const PROFILES = [
  { opt: 0, debug: "full", incremental: true },
  { opt: 0, debug: "line-tables-only", incremental: false },
  { opt: 1, debug: "full", incremental: false },
  { opt: 1, debug: "line-tables-only", incremental: true },
  { opt: 2, debug: "line-tables-only", incremental: false },
];
const verbose = process.argv.includes("-v");
const flags = ["--cap-lints=warn"];

const results = await pool(
  shard(PROFILES),
  ({ opt, debug, incremental }) =>
    withTemp(async (dir) => {
      const label = `opt=${opt} ${debug} incremental=${incremental}`;
      const [work, target, log] = [join(dir, "w"), join(dir, "t"), join(dir, "log")];
      const total = { edits: 0, bad: 0, compiled: 0, left: 0 };
      writeFiles(work, {
        ...FILES,
        ...Object.fromEntries(Object.keys(DEPS).map((name) => [`${name}/Cargo.toml`, manifest(name)])),
        "Cargo.toml": `[workspace]\nmembers = [${Object.keys(DEPS).map((name) => `"${name}"`).join(", ")}]\nresolver = "3"\n[profile.dev]\nopt-level = ${opt}\ndebug = "${debug}"\nincremental = ${incremental}\n`,
      });
      const first = await build(work, target, { flags, log, verbose: true });
      if (first.failed) throw new Error(`${label}: the first build failed:\n${first.messages.join("\n")}`);
      // Without lines in the backtraces, wrong ones would not be seen.
      if (!/a\/src\/lib\.rs:\d+/.test(first.stdout ?? "")) throw new Error(`${label}: no lines in the backtraces:\n${first.stdout}\n${first.stderr}`);
      const { notKept } = readLog(log);
      if (notKept.length) throw new Error(`${label}: ${notKept.join("\n")}`);

      for (const [n, [file, old, text]] of EDITS.entries()) {
        // rustc itself has a stale column then: it compares them in bytes, but prints characters.
        if (incremental && /WIDE|WIDTH|H\*\/|\u4e2d/.test(old)) continue;
        total.edits++;
        edit(work, file, old, text, false);
        rmSync(log, { force: true });
        const got = await build(work, target, { flags, log });
        const clean = await build(work, join(dir, "clean"), { flags });
        await rm(join(dir, "clean"), { recursive: true, force: true, maxRetries: 5 });
        const did = readLog(log);
        total.compiled += did.compiled.length;
        total.left += did.same.length;
        const what = `${label} edit ${n} ${JSON.stringify(old)} -> ${JSON.stringify(text)}`;
        if (clean.failed && text !== "pub x: u32, pub z: u8,") {
          total.bad++;
          console.log(`WRONG ${what} does not compile, so it tests nothing:\n${clean.messages.join("\n")}`);
        }
        // Which of several errors come first depends on the order of the crates.
        if (clean.failed && got.failed) continue;
        if (!same(got, clean)) {
          total.bad++;
          console.log(`WRONG ${what}: left out ${did.same.join(", ")}\n${difference(got, clean)}`);
        } else if (verbose) console.log(`ok ${what}: left out ${did.same.join(", ")}; compiled ${did.compiled.join(", ")}`);
      }
      console.log(`${label}: ${JSON.stringify(total)}`);
      if (!total.left) {
        total.bad++;
        console.log(`WRONG ${label}: no library was left out, so this tests nothing`);
      }
      return total;
    }),
  2,
);
const bad = results.reduce((sum, total) => sum + total.bad, 0);
console.log(`${results.reduce((sum, total) => sum + total.edits, 0)} edits, ${bad} wrong`);
process.exit(bad ? 1 : 0);
