#!/usr/bin/env bun
/**
 * Short histories of builds that `edits.ts` does not have: a build that fails between two edits, files and expansions that change
 * their order, a shared instance that goes away.
 *
 * RUSTC=… CARGO=… holes.ts [NAME…] [-v]
 * After every step, the program and Cargo's messages have to be those of a build from nothing. With "link-time optimized", Cargo
 * compiles the libraries with `-C linker-plugin-lto`, to nothing but bitcode.
 */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type History, HISTORIES } from "./cases/holes.ts";
import { build, edit, readLog, writeFiles } from "./cargo.ts";
import { difference, pool, same, withTemp } from "./harness.ts";

type Variant = { name: string; profile: string; incremental: boolean };
const VARIANTS: Variant[] = [
  { name: "incremental", profile: "", incremental: true },
  { name: "not incremental", profile: "", incremental: false },
  { name: "optimized", profile: "opt-level = 1\n", incremental: true },
  { name: "link-time optimized", profile: 'lto = "fat"\n', incremental: false },
];
const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
const verbose = process.argv.includes("-v");
const all = Object.entries(HISTORIES)
  .filter(([name]) => !only.length || only.some((part) => name.includes(part)))
  .flatMap(([name, history]) => VARIANTS.map((variant): [string, History, Variant] => [`${name}, ${variant.name}`, history, variant]));

const results = await pool(all, ([name, [files, steps], { profile, incremental }]) =>
  withTemp(async (dir) => {
    const [work, target, log] = [join(dir, "w"), join(dir, "t"), join(dir, "log")];
    writeFiles(work, { ...files, "Cargo.toml": `[workspace]\nmembers = ["a", "b", "app"]\nresolver = "3"\n${profile && `[profile.dev]\n${profile}`}` });
    let [builds, bad] = [0, 0];
    for (const [n, step] of [[], ...steps].entries()) {
      for (const [file, old, text] of (Array.isArray(step[0]) || !step.length ? step : [step]) as [string, string, string][]) edit(work, file, old, text);
      const got = await build(work, target, { log, incremental, verbose: !n });
      const clean = await build(work, join(dir, "clean"), { incremental });
      await rm(join(dir, "clean"), { recursive: true, force: true, maxRetries: 5 });
      builds++;
      if (!n && clean.failed) {
        console.log(`WRONG ${name} does not compile, so it tests nothing:\n${clean.messages.join("\n")}`);
        bad++;
        break;
      }
      if (!same(got, clean)) {
        console.log(`WRONG ${name}, step ${n}:\n${difference(got, clean)}`);
        bad++;
        break;
      }
    }
    const did = readLog(log);
    if (did.notKept.length) {
      console.log(`WRONG ${name}: ${did.notKept.join("; ")}`);
      bad++;
    }
    if (verbose || !bad) console.log(`${bad ? "" : "ok "}${name}: ${builds} builds, ${did.compiled.length} libraries compiled, ${did.same.length} left out`);
    return { builds, bad, left: did.same.length, bitcode: name.endsWith("link-time optimized") ? did.same.length : 0 };
  }),
);
const sum = (of: "builds" | "bad" | "left" | "bitcode") => results.reduce((total, result) => total + result[of], 0);
let bad = sum("bad");
if (!only.length && (!sum("left") || !sum("bitcode"))) {
  bad++;
  console.log("WRONG: no library was left out, so this tests nothing");
}
console.log(`${sum("builds")} builds, ${bad} wrong; ${sum("left")} libraries left out, ${sum("bitcode")} of them as bitcode`);
process.exit(bad ? 1 : 0);
