/** Reads what `-Zinterface-hash` writes, and decides with it whether a crate has to be compiled again. */
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";

export type Pairs = [key: bigint, value: string][];

const numbers = (bytes: Uint8Array): BigUint64Array => {
  if (bytes.length % 8) throw new Error(`${bytes.length} bytes are not numbers of 64 bits`);
  return new BigUint64Array(new Uint8Array(bytes).buffer); // a copy: the slice of a Buffer is not one
};

/** `libx.items`. */
export class Items {
  readonly hashes = new Map<bigint, bigint>();
  /** For each type of the crate, its impls: the key of the trait, and a hash. */
  private readonly impls = new Map<bigint, [bigint, bigint][]>();

  constructor(bytes: Uint8Array) {
    const n = numbers(bytes);
    const end = 2 + 2 * Number(n[1]);
    if (n.length < end || (n.length - end) % 3) throw new Error("not a list of items");
    for (let i = 2; i < end; i += 2) this.hashes.set(n[i]!, n[i + 1]!);
    for (let i = end; i < n.length; i += 3) {
      const all = this.impls.get(n[i]!) ?? [];
      all.push([n[i + 1]!, n[i + 2]!]);
      this.impls.set(n[i]!, all);
    }
  }

  /** The hash of an item for someone who depends on these keys. For a type, with its impls of the traits in there. */
  value(key: bigint, keys: ReadonlySet<bigint>): string {
    const impls = (this.impls.get(key) ?? []).filter(([of]) => keys.has(of));
    return [this.hashes.get(key) ?? "none", ...impls.flat()].join(" ");
  }
}

export type Used = { path: string; keys: bigint[] }[];

/** `libx.used`. */
export function readUsed(bytes: Uint8Array): Used {
  const end = Buffer.from(bytes).indexOf("\n\n");
  const lines = end < 0 ? [] : Buffer.from(bytes.subarray(0, end)).toString().split("\n");
  const keys = numbers(bytes.subarray(end < 0 ? 1 : end + 2));
  let at = 0;
  const used = lines.map((line) => {
    const [, count, path] = /^[0-9a-f]{16} (\d+) (.*)$/.exec(line) ?? [];
    if (!path) throw new Error(`not a crate: ${line}`);
    return { path, keys: [...keys.subarray(at, (at += Number(count)))] };
  });
  if (at !== keys.length) throw new Error(`${keys.length} keys, but ${at} belong to a crate`);
  return used;
}

/** `libx.symbols`. */
export const readSymbols = (bytes: Uint8Array): bigint[] => [...numbers(bytes)];

export const swap = (path: string, extension: string): string => path.replace(/\.[^./]+$/, `.${extension}`);

/** The crate hash in the header of the metadata. */
export function crateHash(rmeta: string): string {
  const bytes = readFileSync(rmeta).subarray(0, 40);
  if (bytes.toString("latin1", 0, 4) !== "rust") throw new Error(`${rmeta} has another format`);
  return bytes.toString("hex", 24, 40);
}

/** What a dependent read of a crate, or links to in it, with the hashes. */
export function needs(items: Items, keys: bigint[], symbols: bigint[]): Pairs {
  const all = new Set(keys);
  const links = symbols.filter((key) => items.hashes.has(key));
  return [...new Set([...keys, ...links])].map((key) => [key, items.value(key, all)]);
}

export function stillHolds(items: Items, pairs: Pairs, keys: bigint[]): boolean {
  const all = new Set(keys);
  return pairs.every(([key, value]) => items.value(key, all) === value);
}

export type Result = { code: number; stdout: string; stderr: string };

export async function run(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}): Promise<Result> {
  const child = Bun.spawn(command, { ...options, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  await child.exited;
  return { code: child.exitCode ?? 128, stdout, stderr };
}

/** The environment without what would override the profiles that are tested. */
export const cleanEnv = (): Record<string, string | undefined> =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CARGO_PROFILE|CARGO_INCREMENTAL|RUSTFLAGS|RUSTC|CARGO_TARGET)/.test(name)));

export async function withTemp<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "vrc-"));
  try {
    return await f(dir);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** A few at a time. */
export async function pool<T, R>(all: readonly T[], f: (value: T, index: number) => Promise<R>, jobs = Number(process.env.JOBS ?? availableParallelism())): Promise<R[]> {
  const results = Array.from<R>({ length: all.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, jobs) }, async () => {
      while (next < all.length) {
        const i = next++;
        results[i] = await f(all[i]!, i);
      }
    }),
  );
  return results;
}

/** RUSTC=… and CARGO=…, with FLAGS for more options. */
export function tools(): { rustc: string; cargo: string; flags: string[] } {
  const rustc = process.env.RUSTC;
  if (!rustc || !existsSync(rustc)) throw new Error("RUSTC has to be the path of the compiler to test");
  return { rustc, cargo: process.env.CARGO ?? "cargo", flags: (process.env.FLAGS ?? "-Zstable-impl-numbers").split(" ").filter(Boolean) };
}

/** `--shard 1/2` runs the first half. */
export function shard<T>(all: T[]): T[] {
  const at = process.argv.indexOf("--shard");
  if (at < 0) return all;
  const [n, of] = process.argv[at + 1]!.split("/").map(Number) as [number, number];
  return all.filter((_, i) => i % of === n - 1);
}

export const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b);

/** The lines that only one of two results has. */
export function difference(got: unknown, clean: unknown): string {
  const lines = (value: unknown) => JSON.stringify(value, null, 1).replaceAll("\\n", "\n   ").split("\n");
  const [a, b] = [lines(got), lines(clean)];
  const only = (x: string[], y: string[]) => x.filter((line) => !y.includes(line)).slice(0, 12).map((line) => `    ${line.slice(0, 200)}`);
  return ["  got:", ...only(a, b), "  clean:", ...only(b, a)].join("\n");
}
