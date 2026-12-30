#!/usr/bin/env bun
/**
 * Does an incremental build after a long history of edits give the program and the messages of a build from nothing?
 *
 * RUSTC=… histories.ts [HISTORIES [STEPS [SEED]]]
 * Each step switches some edits on or off, in a program and its library, or changes the options, makes an error, stops a build,
 * or copies the folder. Some builds also check the hash of all results (-Zincremental-verify-ich).
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP, ERROR, LIB, MORE } from "./cases/histories.ts";
import { difference, pool, run, same, tools, withTemp } from "./harness.ts";

const { rustc, flags } = tools();
const [HISTORIES = 12, STEPS = 40, SEED = 1] = process.argv.slice(2).map(Number);
const OPTIONS = [["-Cdebuginfo=2"], ["-Cdebuginfo=line-tables-only"], ["-Cdebuginfo=0", "-Cdebug-assertions=no"]];

/** The same numbers for the same seed (mulberry32). */
function random(seed: number) {
  let state = Bun.hash.xxHash32(String(seed));
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const choice = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]!;
  return { next, choice };
}

function write(at: string, on: ReadonlySet<string>, error?: string): void {
  for (const [name, source] of Object.entries({ "lib.rs": LIB, ...APP })) {
    const text = source.replace(/\/\*(\w\w)\*\//g, (_, mark: string) => (mark === error ? ERROR[mark]! : on.has(mark) ? (MORE[mark] ?? "") : ""));
    const path = join(at, name);
    if (!existsSync(path) || readFileSync(path, "utf8") !== text) writeFileSync(path, text);
  }
}

/** Several threads give the messages in any order, and the first one of a kind has the note on its lint. */
const clean = (text: string): string =>
  text
    .split("\n\n")
    .map((part) =>
      part
        .replace(/^ += note: `#\[(warn|deny).* on by default\n?/gm, "")
        .replace(/\n +\|\n +\|$|\n +\|$/, "")
        .trimEnd(),
    )
    .sort()
    .join("\n\n");

const withoutThread = (text: string) => text.replace(/thread 'main' \(\d+\)/g, "thread 'main'");

/** `stop`: kills the second compiler after so many seconds. */
async function build(at: string, options: string[], incremental: boolean, more: string[] = [], stop?: number): Promise<unknown[]> {
  const seen: unknown[] = [];
  for (const kind of ["lib", "bin"]) {
    const command = [rustc, kind === "lib" ? "lib.rs" : "main.rs", `--crate-type=${kind}`, `--crate-name=${kind === "lib" ? "lib" : "app"}`, "--edition=2024", "-Zinterface-hash", ...flags, ...options, ...more];
    command.push(kind === "lib" ? "--emit=metadata,link" : "--emit=link", "-L.", ...(kind === "bin" ? ["--extern=lib"] : []), ...(incremental ? ["-Cincremental=inc"] : []));
    const child = Bun.spawn(command, { cwd: at, stdin: "ignore", stdout: "ignore", stderr: "pipe", env: { ...process.env, RUSTC_BOOTSTRAP: "1" }, detached: stop !== undefined });
    const timer =
      stop !== undefined && kind === "bin"
        ? setTimeout(() => {
            try {
              process.kill(-child.pid, "SIGKILL"); // with its linker
            } catch {}
          }, stop * 1000)
        : undefined;
    const stderr = await new Response(child.stderr).text();
    await child.exited;
    clearTimeout(timer);
    seen.push(child.exitCode, clean(stderr));
    if (child.exitCode !== 0) return seen;
  }
  const program = await run(["./app"], { cwd: at });
  return [...seen, program.code, program.stdout, withoutThread(program.stderr)];
}

type Kind = "edit" | "same" | "options" | "error" | "stop" | "copy" | "big";
const KINDS: [Kind, number][] = [["edit", 30], ["same", 2], ["options", 1], ["error", 3], ["stop", 3], ["copy", 2], ["big", 2]];
const kinds = KINDS.flatMap(([kind, weight]) => Array.from({ length: weight }, () => kind));
const marks = Object.keys(MORE).sort();

const history = (number: number) =>
  withTemp(async (top): Promise<{ bad?: string; steps: number }> => {
    const { next, choice } = random(SEED * 1000 + number);
    const [at, ref] = [join(top, "w"), join(top, "r")];
    mkdirSync(at);
    let [on, options] = [new Set<string>(), OPTIONS[0]!];
    for (let step = 0; step < STEPS; step++) {
      const kind = choice(kinds);
      if (kind === "edit" || kind === "stop") {
        for (let n = choice([1, 1, 1, 2, 3]); n > 0; n--) {
          const mark = choice(marks);
          if (!on.delete(mark)) on.add(mark);
        }
      }
      if (kind === "big") on = new Set(marks.filter(() => next() < 0.5));
      if (kind === "options") options = choice(OPTIONS);
      const error = kind === "error" ? choice(Object.keys(ERROR)) : undefined;
      write(at, on, error);
      const more = next() < 0.3 ? ["-Zincremental-verify-ich"] : [];
      if (kind === "copy" && existsSync(join(at, "inc"))) {
        // No hard links any more, as from a CI cache.
        cpSync(join(at, "inc"), join(at, "inc2"), { recursive: true });
        rmSync(join(at, "inc"), { recursive: true });
        renameSync(join(at, "inc2"), join(at, "inc"));
      }
      if (kind === "stop") await build(at, options, true, more, next() * 0.6);
      const got = await build(at, options, true, more);
      rmSync(ref, { recursive: true, force: true });
      mkdirSync(ref);
      write(ref, on, error);
      const want = await build(ref, options, false);
      if (!same(got, want)) return { steps: step + 1, bad: `WRONG history ${number}, step ${step}: ${kind} ${error ?? ""} ${[...on].sort().join(" ")} ${[...options, ...more].join(" ")}\n${difference(got, want)}` };
    }
    return { steps: STEPS };
  });

/** Is the edit valid? Otherwise it would test nothing. */
const alone = await pool(["", ...marks], (mark) =>
  withTemp(async (dir) => {
    write(dir, new Set([mark]));
    return build(dir, OPTIONS[0]!, false);
  }),
);
const invalid = alone.flatMap((seen, i) => (seen[0] !== 0 || seen[2] !== 0 ? [`the edit "${["", ...marks][i]}" is not valid: ${JSON.stringify(seen)}`] : []));
if (invalid.length) throw new Error(invalid.join("\n"));

const results = await pool(Array.from({ length: HISTORIES }, (_, i) => i), async (number) => {
  const result = await history(number);
  console.log(result.bad ?? `history ${number}: ${result.steps} steps are right`);
  return result;
});
const bad = results.filter((result) => result.bad).length;
console.log(`${results.reduce((sum, { steps }) => sum + steps, 0)} builds in ${HISTORIES} histories: ${bad} histories wrong`);
process.exit(bad ? 1 : 0);
