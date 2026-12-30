#!/usr/bin/env bun
/**
 * Puts rust-lang/rust at the commit in base.txt into a folder, without its history, and applies the patches.
 * prepare.ts [FOLDER]   (default: rust)
 *
 * The patches are not committed: the commit that `rustc -vV` names stays the one of the base, and bootstrap finds the
 * LLVM that belongs to it.
 */
import { $ } from "bun";
import { mkdirSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const rust = resolve(process.argv[2] ?? "rust");
const base = (await Bun.file(`${root}/base.txt`).text()).trim();

mkdirSync(rust, { recursive: true });
$.cwd(rust);
await $`git init -q`;
await $`git fetch -q --depth 1 https://github.com/rust-lang/rust ${base}`;
await $`git checkout -q --force ${base}`;
for (const patch of readdirSync(`${root}/patches`).sort()) {
  await $`git apply --check ${root}/patches/${patch}`;
  await $`git apply ${root}/patches/${patch}`;
  console.log("applied", patch);
}
await $`git diff --stat`;
