# rustc-vrcode

`nightly-2026-10-01` with a few patches that tell a build system exactly what a crate depends on, so that it compiles
less. The patches are the part of [rustc-brr](https://github.com/eisbaw/rustc-brr) that does this, and nothing else of it:
no Cranelift changes, no early metadata (Headstart), no parallel frontend, no huge pages, no memory pool.

| Patch | What it does |
| --- | --- |
| `0001-hash-whole-span-columns` | Hashes the whole column of a span. The compiler kept 8 bits of it, so code that moved by 256 bytes in its line looked unchanged. |
| `0002-stable-impl-numbers` | `-Zstable-impl-numbers`: a new `impl` does not rename the ones after it. |
| `0003-interface-hash` | `-Zinterface-hash`: writes `libx.items` and `libx.used`, and takes the content of a crate out of its crate hash (SVH). |
| `0004-used-symbols` | `libx.symbols`, also with `-C linker-plugin-lto`, where the "object files" are LLVM bitcode. |

`rustc --version` ends with `(rustc-vrcode-<hash>)`. The hash is that of the patches, so neither the official nightly nor
another version of this compiler can take crates that this one compiled, and a build cache keeps them apart.

## The files

They are next to the `.rmeta` of a crate that was compiled with `-Zinterface-hash`. All numbers have 64 bits, little-endian.

- **`libx.items`**: a hash of the rest of the file; the number of items; for each item, sorted by key, its key and its hash;
  then, for each pair of a type of this crate and a trait, sorted, the key of the type, the key of the trait and a hash.
- **`libx.used`**: a line for each crate that was loaded (`<StableCrateId> <number of keys> <path>`), an empty line, and then the
  keys that were read, crate by crate.
- **`libx.symbols`**: the sorted keys of the symbols that the code needs from other crates.

A dependent has to be compiled again if the crate hash or the hash of one of the keys has changed that it used, or of one of its
symbols that was in the list. **A file that is missing means "anything"**: then the dependent depends on the whole crate.
`libx.symbols` is missing

- if the crate has `global_asm!` or a naked function and is compiled to bitcode, since only an assembler can read those;
- if the objects have embedded bitcode (`-C embed-bitcode=yes`, without `-C linker-plugin-lto`), which can need more than they do.

Lines are left out of the hashes where they can be, because they move with every edit. They are covered where a dependent copies
them: in bodies that it can take over, in the names of a module, an enum or a trait for those who import all of them with `*`, and
in the outlives bounds (`T: 'a`) of types and traits. `tests/spans.ts` looks for others.

Procedural macros have no `.items`. What a macro does is not in its metadata.

`tests/harness.ts` has a small implementation of these rules.

## Building

Nothing has to be built locally. The workflow [`build`](.github/workflows/build.yml) runs by hand:

```sh
gh workflow run build.yml -f build=check                    # do the patches apply and compile? (Linux)
gh workflow run build.yml -f build=fast                     # a toolchain without ThinLTO, and all tests
gh workflow run build.yml -f build=release -f publish=true  # as the official nightly is built, all tests, and a release
# the tests again, and a release, with the toolchain that an earlier run has built
gh workflow run build.yml -f build=release -f publish=true -f toolchain=<number of the run>
```

`scripts/prepare.ts` fetches rust-lang/rust at the commit in `base.txt` and applies `patches/`; `scripts/build.ts` runs
bootstrap with `bootstrap.toml`. LLVM comes from the Rust project's CI, which keeps the files of a commit for about half a
year (for this one until 2027-03-18). After that, the base has to move, or LLVM has to be built too.

The toolchain has std for `aarch64-apple-darwin`, `aarch64-apple-ios`, `aarch64-apple-ios-sim`, `aarch64-linux-android` and
`wasm32-unknown-unknown`, and rustfmt, clippy, rust-src, llvm-tools and rust-lld. It has no Cargo: rustup uses the one of an
installed nightly. Unlike the official nightly, it has no profiler runtime (`-C instrument-coverage`, `-C profile-generate`)
and no sanitizers.

```sh
mkdir -p ~/.rustup/toolchains/rustc-vrcode
tar -xJf rustc-vrcode-*.tar.xz -C ~/.rustup/toolchains/rustc-vrcode --strip-components 1
rustc +rustc-vrcode -vV
```

## Changing the patches

Edit a tree from `bun scripts/prepare.ts`, and write the change back into the patch that it belongs to. Every patch has to
apply without fuzz. Then run the workflow with `build=fast`.
