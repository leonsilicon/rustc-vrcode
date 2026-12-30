/** Builds and runs a workspace, with or without the wrapper that leaves crates out. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cleanEnv, run, tools } from "./harness.ts";

const { rustc, cargo, flags } = tools();
const WRAPPER = resolve(import.meta.dir, "skip.ts");

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

export function edit(dir: string, name: string, old: string, text: string, all = true): void {
  const before = readFileSync(join(dir, name), "utf8");
  if (!before.includes(old)) throw new Error(`${name} has no ${JSON.stringify(old)}`);
  writeFileSync(join(dir, name), all ? before.replaceAll(old, () => text) : before.replace(old, () => text));
}

export type Built = { failed: boolean; messages: string[];  code?: number; stdout?: string; stderr?: string };

/** The messages of Cargo and the compiler, and what the program does. */
export async function build(work: string, target: string, options: { log?: string; flags?: string[]; incremental?: boolean; verbose?: boolean } = {}): Promise<Built> {
  const env = {
    ...cleanEnv(),
    RUSTC: rustc,
    RUSTC_BOOTSTRAP: "1",
    CARGO_TARGET_DIR: target,
    CARGO_TERM_COLOR: "never",
    RUSTFLAGS: ["-Zinterface-hash", ...flags, ...(options.flags ?? [])].join(" "),
    ...(options.incremental === undefined ? {} : { CARGO_INCREMENTAL: options.incremental ? "1" : "0" }),
    ...(options.log ? { RUSTC_WRAPPER: WRAPPER, SKIP_LOG: options.log } : {}),
  };
  const built = await run([cargo, "build", "--offline", "-q"], { cwd: work, env });
  if (built.code) {
    // Several crates can fail, and Cargo stops after the first one that does.
    const errors = built.stderr.match(/^(error(\[E\d+\])?:|thread|query).*/gm) ?? [];
    if (options.verbose) console.log(built.stderr);
    return { failed: true, messages: [...new Set(errors)].map((line) => line.replaceAll(target, "")).sort() };
  }
  const messages = built.stderr.split("\n\n").filter((block) => block.trim()).sort();
  const program = await run([join(target, "debug/app")], { cwd: work, env: { ...process.env, RUST_BACKTRACE: "1" } });
  const withoutThread = (text: string) => text.replace(/thread '([^']*)' \(\d+\)/g, "thread '$1'").replaceAll(target, "");
  return { failed: false, messages, code: program.code, stdout: withoutThread(program.stdout), stderr: withoutThread(program.stderr) };
}

/** What the wrapper did: the crates that it left out, and those that it compiled. */
export function readLog(path: string): { same: string[]; compiled: string[]; notKept: string[] } {
  const lines = existsSync(path) ? readFileSync(path, "utf8").trim().split("\n") : [];
  const of = (kind: string) => lines.filter((line) => line.startsWith(`${kind} `)).map((line) => line.slice(kind.length + 1));
  return { same: of("same"), compiled: of("compiled"), notKept: of("not kept") };
}
