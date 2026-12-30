#!/usr/bin/env bun
/**
 * A RUSTC_WRAPPER for the tests: leaves out the compilation of a library if nothing that it read has changed.
 *
 * It compares contents, does not care how long that takes, and only knows the cases in the tests. A build cache has to do more.
 * SKIP_LOG names a file for what was left out, and what was compiled and why.
 */
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { crateHash, Items, needs, type Pairs, readSymbols, readUsed, stillHolds, swap } from "./harness.ts";

type Crate = { path: string; keys: string[]; hash: string; pairs: [string, string][] };
type Record_ = { call: string; files: [path: string, mark: string][]; variables: [string, string | null][]; scripts: [string, string][]; crates: Crate[]; stderr: string };

const args = process.argv.slice(2);
const after = (name: string) => args[args.indexOf(name) + 1] ?? "";
const name = args.includes("--crate-name") ? after("--crate-name") : "";
const emit = args.find((arg) => arg.startsWith("--emit="))?.slice(7).split(",") ?? [];
const types = args.flatMap((arg, i) => (arg === "--crate-type" ? [args[i + 1]!] : []));
const extra = args.map((arg) => /^(?:-C)?extra-filename=(.*)$/.exec(arg)?.[1]).find(Boolean) ?? "";
const isLibrary =
  types.length > 0 && types.every((type) => type === "lib" || type === "rlib") && !args.includes("--test") && args.includes("-Zinterface-hash") && emit.includes("metadata") && emit.includes("link") && emit.includes("dep-info");

const log = (line: string) => process.env.SKIP_LOG && appendFileSync(process.env.SKIP_LOG, `${line}\n`);

const digest = (data: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");
const mark = (path: string): string => {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) return "gone";
  // The standard library is large, and does not change.
  return path.includes("/lib/rustlib/") ? `${stat.size} ${stat.mtimeMs}` : digest(readFileSync(path));
};

async function compile(): Promise<{ code: number; stderr: string }> {
  // The pipe of the job server is not passed on, and rustc would warn about that.
  const env = { ...process.env, CARGO_MAKEFLAGS: undefined, MAKEFLAGS: undefined, MFLAGS: undefined };
  const child = Bun.spawn(args, { env, stdin: "inherit", stdout: "inherit", stderr: "pipe" });
  const chunks: Uint8Array[] = [];
  // Cargo starts dependents when it reads that the metadata is there, so this cannot wait for the end.
  for await (const chunk of child.stderr) {
    chunks.push(chunk);
    process.stderr.write(chunk);
  }
  await child.exited;
  return { code: child.exitCode ?? 101, stderr: Buffer.concat(chunks).toString() };
}

if (!isLibrary) {
  if (types.includes("bin") && !name.startsWith("build_script_")) log(`program ${name}`);
  process.exit((await compile()).code);
}

const dir = after("--out-dir");
const file = (extension: string) => join(dir, extension === "d" ? `${name}${extra}.d` : `lib${name}${extra}.${extension}`);
const kept = join(dir, `.${name}${extra}.kept`);
const OUTPUTS = ["rmeta", "rlib", "items", "used", "symbols", "d"];

const call = () => {
  const ours = Object.entries(process.env).filter(([k]) => /^(CARGO|RUST|OUT_DIR)/.test(k) && !k.includes("MAKEFLAGS"));
  return digest(JSON.stringify([args, process.cwd(), ours.sort()]));
};

/** When the build scripts ran whose files this crate can see. rustc does not say what it takes from there. */
function scripts(): [string, string][] {
  const native = args.flatMap((arg) => /^(?:-L)?native=(.*)$/.exec(arg)?.[1] ?? []);
  return [process.env.OUT_DIR, ...native].flatMap((start): [string, string][] => {
    if (!start) return [];
    for (let at = start, n = 0; n < 8; at = dirname(at), n++) {
      for (const stamp of [join(at, "run/invoked.timestamp"), join(at, "invoked.timestamp")]) {
        if (existsSync(stamp)) return [[stamp, String(statSync(stamp).mtimeMs)]];
      }
    }
    throw new Error(`no build script made ${start}`);
  });
}

/** Reads the crates now: they can change as soon as this process has ended. */
function record(stderr: string): Record_ | string {
  if (!existsSync(file("used"))) return "no list of used items";
  if (!existsSync(file("symbols"))) return "no list of symbols";
  const symbols = readSymbols(readFileSync(file("symbols")));
  const dep = readFileSync(file("d"), "utf8").split("\n");
  const files = dep.filter((line) => !line.startsWith("#") && line.endsWith(":")).map((line) => line.slice(0, -1).replaceAll("\\ ", " "));
  const variables = dep.flatMap((line): [string, string | null][] => {
    const found = /^# env-dep:([^=]*)/.exec(line);
    return found ? [[found[1]!, process.env[found[1]!] ?? null]] : [];
  });
  // Messages quote other files too: those of crates whose lines nothing else here depends on.
  const quoted = [...stderr.matchAll(/"file_name":"([^"\\]*)"/g)].map((found) => found[1]!).filter((path) => existsSync(path));
  const crates = readUsed(readFileSync(file("used"))).map(({ path, keys }): Crate => {
    const list = swap(path, "items");
    if (!existsSync(list)) return { path, keys: [], hash: mark(path), pairs: [] };
    const pairs = needs(new Items(readFileSync(list)), keys, symbols);
    return { path, keys: keys.map(String), hash: crateHash(swap(path, "rmeta")), pairs: pairs.map(([key, value]) => [String(key), value]) };
  });
  return { call: call(), files: [...new Set([...files, ...quoted])].map((path) => [path, mark(path)]), variables, scripts: scripts(), crates, stderr };
}

/** Why the kept result does not hold, or nothing. */
function changed(old: Record_): string | undefined {
  if (old.call !== call()) return "call";
  for (const [path, was] of old.files) if (mark(path) !== was) return `source ${path}`;
  for (const [variable, was] of old.variables) if ((process.env[variable] ?? null) !== was) return `variable ${variable}`;
  if (JSON.stringify(scripts()) !== JSON.stringify(old.scripts)) return "build script";
  for (const { path, keys, hash, pairs } of old.crates) {
    const list = swap(path, "items");
    if (!existsSync(list)) {
      if (mark(path) !== hash) return `file ${path}`;
      continue;
    }
    if (!existsSync(swap(path, "rmeta")) || crateHash(swap(path, "rmeta")) !== hash) return `crate ${path}`;
    const was = pairs.map(([key, value]): Pairs[number] => [BigInt(key), value]);
    if (!stillHolds(new Items(readFileSync(list)), was, keys.map(BigInt))) return `items ${path}`;
  }
  return undefined;
}

const saved = join(kept, "record.json");
const old: Record_ | undefined = existsSync(saved) ? JSON.parse(readFileSync(saved, "utf8")) : undefined;
const why = old ? changed(old) : "new";
if (old && !why) {
  for (const output of readdirSync(kept).filter((output) => output !== "record.json")) {
    copyFileSync(join(kept, output), join(dir, `.new-${output}`));
    renameSync(join(dir, `.new-${output}`), join(dir, output));
  }
  log(`same ${name}`);
  process.stderr.write(old.stderr);
  process.exit(0);
}
const { code, stderr } = await compile();
log(`compiled ${name}: ${why}`);
if (code === 0) {
  const now = record(stderr);
  rmSync(kept, { recursive: true, force: true });
  if (typeof now === "string") log(`not kept ${name}: ${now}`);
  else {
    mkdirSync(kept);
    for (const extension of OUTPUTS) copyFileSync(file(extension), join(kept, file(extension).slice(dir.length + 1)));
    writeFileSync(saved, JSON.stringify(now));
  }
}
process.exit(code);
