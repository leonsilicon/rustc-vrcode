#!/usr/bin/env bun
/**
 * Runs bootstrap in a folder from prepare.ts.
 * build.ts check [FOLDER]           type-checks the compiler for this machine
 * build.ts dist [FOLDER] [--release] builds the toolchain into ./toolchain
 *
 * `--release` builds as the official nightly does: with ThinLTO, one codegen unit, and by itself (stage 2). Without it, the
 * compiler is the one that the beta built, which behaves the same, compiles slower, and is ready much sooner.
 */
import { $, Glob } from "bun";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HOST = process.platform === "darwin" ? "aarch64-apple-darwin" : "x86_64-unknown-linux-gnu";
const TARGETS = [
  "aarch64-apple-darwin",
  "aarch64-apple-ios",
  "aarch64-apple-ios-sim",
  "aarch64-linux-android",
  "wasm32-unknown-unknown",
];

const root = resolve(import.meta.dir, "..");
const [what, ...rest] = process.argv.slice(2);
const release = rest.includes("--release");
const rust = resolve(rest.find((arg) => !arg.startsWith("--")) ?? "rust");

/** Another one for every change of the patches: a build system must not mix up what two versions compiled. */
export async function description(): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  for (const patch of readdirSync(`${root}/patches`).sort()) hash.update(await Bun.file(`${root}/patches/${patch}`).text());
  return `rustc-vrcode-${hash.digest("hex").slice(0, 8)}`;
}

// On its own CI, bootstrap expects a merge commit on top of the base.
const env: Record<string, string | undefined> = { ...process.env, GITHUB_ACTIONS: undefined, CI: undefined };

await Bun.write(`${rust}/bootstrap.toml`, Bun.file(`${root}/bootstrap.toml`));
const set = [`build.description="${await description()}"`];

if (what === "check") {
  const sets = set.flatMap((s) => ["--set", s]);
  await $`./x.py check compiler --build ${HOST} --host ${HOST} --target ${HOST} ${sets}`.cwd(rust).env(env);
} else if (what === "dist") {
  if (release) set.push('rust.lto="thin"', "rust.codegen-units=1");
  const ndk = process.env.ANDROID_NDK_HOME ?? process.env.ANDROID_NDK_ROOT;
  if (!ndk) throw new Error("ANDROID_NDK_HOME is not set");
  set.push(`build.android-ndk="${ndk}"`);
  // Bootstrap finds only the compilers in there.
  const bin = `${ndk}/toolchains/llvm/prebuilt/${process.platform === "darwin" ? "darwin" : "linux"}-x86_64/bin`;
  for (const tool of ["ar", "ranlib"]) set.push(`target.aarch64-linux-android.${tool}="${bin}/llvm-${tool}"`);
  const sets = set.flatMap((s) => ["--set", s]);
  const components = ["rustc", "rust-std", "clippy", "rustfmt", "llvm-tools", "rust-src"];
  await $`./x.py dist ${components} --stage ${release ? 2 : 1} --build ${HOST} --host ${HOST} --target ${TARGETS.join(",")} ${sets}`
    .cwd(rust)
    .env(env);

  const out = resolve("toolchain");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out);
  const archives = [...new Glob("*.tar.gz").scanSync({ cwd: `${rust}/build/dist`, absolute: true })];
  const wanted = archives.filter((path) => /\/(rustc-nightly|rust-std|clippy|rustfmt|llvm-tools|rust-src)-/.test(path));
  if (wanted.length !== 5 + TARGETS.length) throw new Error(`other archives than expected:\n${archives.join("\n")}`);
  for (const [i, archive] of wanted.sort().entries()) {
    const dir = join(tmpdir(), `component-${process.pid}-${i}`);
    mkdirSync(dir);
    await $`tar -xzf ${archive} -C ${dir} --strip-components 1`;
    await $`bash ${dir}/install.sh --prefix=${out} --disable-ldconfig`.quiet();
    rmSync(dir, { recursive: true });
  }
  // Only for uninstalling, and with paths of the machine that built it.
  for (const file of ["install.log", "uninstall.sh"]) rmSync(`${out}/lib/rustlib/${file}`, { force: true });
  await $`${out}/bin/rustc -vV`;
} else {
  throw new Error("check or dist?");
}
