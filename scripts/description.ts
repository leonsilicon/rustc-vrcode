import { readdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "..");

/** Another one for every change of the patches: a build system must not mix up what two versions compiled. */
export async function description(): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  for (const patch of readdirSync(`${root}/patches`).sort()) hash.update(await Bun.file(`${root}/patches/${patch}`).text());
  return `rustc-vrcode-${hash.digest("hex").slice(0, 8)}`;
}
