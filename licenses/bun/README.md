# Bun runtime notice

The `efftui` executable in this package is the unmodified Bun 1.5.0 runtime with efftui's JavaScript bundle appended
to it. Bun is the JavaScript runtime from Oven (<https://bun.com>), released under the MIT license. Bun 1.5.0 is the
tag `bun-v1.5.0`, commit `9749a871ac9f4fec0bc51eea60116890314e5e37`, and reports its revision as `1.5.0+9749a871a`.

The Bun runtime statically links or embeds code under other licenses, including:

| Library | License | License text in this directory |
| --- | --- | --- |
| JavaScriptCore, WTF, bmalloc (Bun's WebKit) | Including GNU LGPL version 2, GNU LGPL version 2.1 (for example WTF's `DateMath.cpp`), Mozilla Public License 2.0 (WTF's `text/StringBuilderJSON.*` and `text/EscapedFormsForJSON.h`), Apple's BSD license and the permissive licenses in `texts/webkit/WTF/` | `texts/webkit/`, `texts/mpl-2.0/LICENSE` |
| WebCore-derived files in Bun's own source | GNU LGPL version 2 and version 2.1 | `texts/webkit/WebCore/LICENSE-LGPL-2`, `LICENSE-LGPL-2.1` |
| TinyCC | GNU LGPL version 2.1 | `texts/tinycc/COPYING` |
| elfutils' `dwarf.h`, which TinyCC includes | GNU LGPL version 3 or later, or GNU GPL version 2 or later, at the recipient's choice; which option efftui relies on is an open question for its owner | `texts/lgpl-3.0/COPYING3.LIB`, `texts/gpl-3.0/COPYING3`, `texts/gpl-2.0/COPYING` |
| `libtcc1.c`, TinyCC's runtime library, embedded as source in the linux-x64 executable | GNU GPL version 2 or later, with an exception for linking its compiled form | `texts/gpl-2.0/COPYING` |
| Bun's CSS parser (`src/css` and the `bun_css`, `bun_css_jsc`, `bun_css_derive` crates in Bun's source), derived from Lightning CSS and Servo | Mozilla Public License 2.0 | `texts/mpl-2.0/LICENSE` |
| cssparser, cssparser-macros, selectors, dtoa-short (Rust crates) | Mozilla Public License 2.0 | `texts/mpl-2.0/LICENSE` |
| Mozilla's root certificate list (`packages/bun-usockets/certdata.txt`), compiled into Bun's root store | Mozilla Public License 2.0 | `texts/mpl-2.0/LICENSE` |
| domain-browser 4.23.0, the `domain` polyfill Bun's bundler embeds | Artistic License 2.0 | `texts/artistic-2.0/LICENSE.md` |
| Declarations from Apple's `dnsinfo.h` in Bun's `src/dns/os/macos.rs`, compiled into the darwin-arm64 executable | Apple Public Source License 2.0. The file restates two of the header's structures, two flags and two function signatures in Rust; Bun looks the functions up in macOS's system libraries at run time | `texts/apsl-2.0/APSL-2.0.txt` |
| GCC 13's C++ standard library (libstdc++) and runtime library (libgcc), linked statically into the Linux executables | GNU GPL version 3 or later, with the GCC Runtime Library Exception version 3.1 | `texts/gpl-3.0/COPYING3`, `texts/gcc-exception-3.1/COPYING.RUNTIME` |
| glibc 2.31's C startup code (`Scrt1.o`, `crti.o`, `crtn.o`, `libc_nonshared.a`), linked statically into the Linux executables | GNU LGPL version 2.1 or later. Most of these files add an exception giving "unlimited permission to link the compiled version of this file with other programs"; the linux-arm64 entry point (`sysdeps/aarch64/start.S`) and `csu/init.c` do not | `texts/glibc/COPYING.LIB` |
| Other libraries listed in Bun's license file | See that file | `texts/bun/LICENSE.md` |

These libraries are used by efftui through the Bun runtime and are covered by the licenses above. Every license text
in `texts/` is a byte-for-byte copy from the pinned upstream revision; `sources.json` records each one's URL and
sha256.

`third-party/` holds the license and notice files of the other code the runtime links or embeds for each target (Bun's C and C++ dependencies, the libraries Bun no longer links but derives its own Rust code from, Rust crates, the Rust standard library, the npm packages in Bun's Node.js polyfills and error overlay, the Node.js type declarations Bun embeds, ICU, and third-party code inside Bun and WebKit), and `third-party.json` indexes them with their sources and sha256; this software is based in part on the work of the Independent JPEG Group. The Rust standard library is in `third-party/rust/`: Rust's own license and notice files for `std`, `core`, `alloc` and the other standard library crates, `compiler_builtins` with the libm it includes, and the `backtrace` module; the crates.io crates the standard library uses (hashbrown, libc, rustc-demangle, cfg-if) are in `third-party/crate/` with the other crates.

`copyleft-scan.json` lists every text file that matches its `pattern` field in the source trees behind `third-party.json` (for the Rust standard library, the directories of Rust's source that the executables compile), in Bun, and in Bun's WebKit, of which it scans JavaScriptCore, WTF and bmalloc. Binary files are not scanned. The pattern is the names, abbreviations and SPDX identifiers of the copyleft and source-availability license families on Blue Oak Council's copyleft list, plus the Artistic, Netscape Public, Sybase Open Watcom Public and Business Source licenses. For each match it records the license versions the file states and says which row above covers it or why it is not part of the runtime. Its `identifiers` field lists every SPDX license identifier stated in those trees (in an SPDX tag, or in a `License:` field of a machine-readable `.reuse/dep5` or `debian/copyright`), in the license of each `third-party.json` component (crate and npm package metadata, and the generator's own classifications) and in `sources.json`: each is one of those copyleft families, or a permissive license or license exception the generator lists by name. Any other identifier stops the generator, and so does any of those license statements that is not wholly an SPDX expression. GCC's runtime libraries and glibc's startup code come from the toolchain, not from those trees, so the scan does not list them.

## The Bun executables

efftui's build appends its bundle to the official Bun 1.5.0 executable for each target. The runtime part of efftui's
executable is that file, unchanged. Each is published both as an npm package and as a GitHub release asset, and both
contain the same `bun` file:

| efftui target  | Bun executable                                        | sha256 of `bun`                                                    |
| -------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| `darwin-arm64` | `@oven/bun-darwin-aarch64@1.5.0`, `bun-darwin-aarch64.zip` | `1a41a4c12c8d5ea97ae760da50fdd914a8c912214ac12581026530f75f3a3a00` |
| `linux-arm64`  | `@oven/bun-linux-aarch64@1.5.0`, `bun-linux-aarch64.zip`   | `7f88e16aa5cf5a683d25b6896d10f1c9bd3d3c060055f668c309904da4d04a29` |
| `linux-x64`    | `@oven/bun-linux-x64-baseline@1.5.0`, `bun-linux-x64-baseline.zip` | `323303f7f3d43ff465f76d452a6a3a4a95c1493f76a4441b3f819f9a4e197f63` |

The release assets are at `https://github.com/oven-sh/bun/releases/tag/bun-v1.5.0`. To see the runtime revision
inside efftui, run `BUN_BE_BUN=1 efftui --revision`.

## Where the sources are

| Component | Source | Pinned by (in Bun's source) |
| --- | --- | --- |
| Bun, including its CSS parser in `src/css` | `https://github.com/oven-sh/bun`, commit `9749a871ac9f4fec0bc51eea60116890314e5e37` | the tag `bun-v1.5.0` |
| WebKit (JavaScriptCore, WTF, bmalloc) | `https://github.com/oven-sh/WebKit`, commit `98ba5155977261a0fdb17431816ab17b7fff031b` | `scripts/build/deps/webkit.ts` |
| ICU 79.1 (its data, in the Linux executables; Bun's `src/icu` derives from its code) | `icu4c-79.1-sources.tgz` from `https://github.com/unicode-org/icu/releases/tag/release-79.1`, sha256 `06fa63ecb521048f8082f12ad988f6b678d90cbd88aafce24cbc94902b191d99`, with WebKit's `icu/` patches | WebKit's `icu/source.json` |
| TinyCC | `https://github.com/oven-sh/tinycc`, commit `05f0fafaa3be31e31d7b4b5c17dc60f62c991171`, plus Bun's `tcc.h.patch`, `check-getcwd.patch` and `xcselect-path.patch` in `patches/tinycc/` | `scripts/build/deps/tinycc.ts` |
| `cssparser 0.36.0` | crates.io, sha256 `dae61cf9c0abb83bd659dab65b7e4e38d8236824c85f0f804f173567bda257d2` | `Cargo.lock` |
| `cssparser-macros 0.6.1` | crates.io, sha256 `13b588ba4ac1a99f7f2964d24b3d896ddc6bf847ee3855dbd4366f058cfcd331` | `Cargo.lock` |
| `selectors 0.33.0` | crates.io, sha256 `feef350c36147532e1b79ea5c1f3791373e61cbd9a6a2615413b3807bb164fb7` | `Cargo.lock` |
| `dtoa-short 0.3.5` | crates.io, sha256 `cd1511a7b6a56299bd043a9c167a6d2bfb37bf84a6dfceaba651168adfb43c87` | `Cargo.lock` |
| `libtcc1.c` and Mozilla's root certificate list | Bun at the commit above: `src/runtime/ffi/libtcc1.c`, `packages/bun-usockets/certdata.txt` | the tag `bun-v1.5.0` |
| `domain-browser 4.23.0` | `https://registry.npmjs.org/domain-browser/-/domain-browser-4.23.0.tgz`, sha256 `7120ea4ac2e85039a17cb45f5987ee5b6741efc59853644de9c729a6138e0cf0` | `src/node-fallbacks/bun.lock` |
| elfutils' `dwarf.h` | TinyCC at the commit above | `scripts/build/deps/tinycc.ts` |
| Apple's `dnsinfo.h` declarations | Bun at the commit above: `src/dns/os/macos.rs`, which names `dnsinfo.h` of `https://github.com/apple-oss-distributions/configd` as their origin | the tag `bun-v1.5.0` |
| GCC 13.1.0 (libstdc++, libgcc) | `https://ftp.gnu.org/gnu/gcc/gcc-13.1.0/gcc-13.1.0.tar.xz`, sha256 `61d684f0aa5e76ac6585ad8898a2427aade8979ed5e7f85492286c4dfc13ee86`, built by Ubuntu's gcc-13 `13.1.0-8ubuntu1~20.04.2` package, whose packaging and patches are `https://launchpad.net/~ubuntu-toolchain-r/+archive/ubuntu/test/+sourcefiles/gcc-13/13.1.0-8ubuntu1~20.04.2/gcc-13_13.1.0-8ubuntu1~20.04.2.debian.tar.xz`, sha256 `d165b3587300b0ff1d70ec325f5d5fa5f5e25d470c0926e723556183dd9317a9`. The Linux executables carry `GCC: (Ubuntu 13.1.0-8ubuntu1~20.04.2) 13.1.0` | `-static-libstdc++ -static-libgcc` in `scripts/build/flags.ts`; `glibcSysroot.gccDebs` in `scripts/build/ci-images/spec.ts` |
| glibc 2.31 (`Scrt1.o`, `crti.o`, `crtn.o`, `libc_nonshared.a`) | Ubuntu's `glibc_2.31.orig.tar.xz`, `https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/glibc/2.31-0ubuntu9.18/glibc_2.31.orig.tar.xz`, sha256 `2b22c7b04a36747d6c74796a73193a6f8856bfd1efc551b5db96baefa053fe5e`, built by Ubuntu's glibc `2.31-0ubuntu9.18` package, whose packaging and patches are `https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/glibc/2.31-0ubuntu9.18/glibc_2.31-0ubuntu9.18.debian.tar.xz`, sha256 `958d60a6e4f212f6438862b2ac2a4c45eca75891b5dc1894f62053cc775d2ea3`. The startup files are those of the `libc6-dev` `2.31-0ubuntu9.18` package | `glibcSysroot.debs` in `scripts/build/ci-images/spec.ts`, which names the `libc6-dev` of Ubuntu 20.04's `focal-updates` by version and sha256 |
| The Rust standard library (`std`, `core`, `alloc` and the other standard library crates, `compiler_builtins` 0.1.160), compiled into every executable | `https://github.com/rust-lang/rust`, commit `5f4effd579500175af844241eb179e756190f1e7`, the source of `rustc 1.102.0-nightly (5f4effd57 2026-11-13)`, which the Linux executables name; its `library/backtrace` submodule is `https://github.com/rust-lang/backtrace-rs`, commit `d902726a1dcdc1e1c66f73d1162181b5423c645b`. The crates.io crates hashbrown 0.17.1, libc 0.2.191, rustc-demangle 0.1.28 and cfg-if 1.0.4 have their checksums in that commit's `library/Cargo.lock` | `rust-toolchain.toml` (`nightly-2026-11-14`), built from source by `-Zbuild-std` in `scripts/build/rust.ts` |

To check a git source, fetch the commit and compare: `git fetch --depth 1 <repository> <commit>` succeeds only if
the server has that exact commit, and git verifies every object it receives against its hash. To check a crate or
archive, compare its `sha256sum` with the value above or in `sources.json`.

Bun's build also fetches other sources for these targets: 6 C, C++ and Rust libraries from GitHub, pinned by commit,
the Node.js 26.12.1 headers, and every crates.io package in Bun's `Cargo.lock`. `sources.json` lists the first
two groups, and Ubuntu's gcc-13 and glibc packaging named above, under `buildSources`; the crates and their checksums are in
`Cargo.lock` at the Bun commit.

`rebuild/fetch-sources.sh <directory>` downloads all of the above except the Rust standard library row, including the
domain-browser package and the GCC and glibc sources, verifies each one by git object id or sha256, and writes source
tarballs, the `.crate` files and a `SHA256SUMS` file into `<directory>`. The Rust standard library's source is the
`rust-src` component of the `nightly-2026-11-14` toolchain
(`rustup component add rust-src --toolchain nightly-2026-11-14`), or rust-lang/rust and backtrace-rs at the commits in
its row, and its crates.io crates are the ones that commit's `library/Cargo.lock` pins. The script needs `git`, `curl`, `awk` and `sha256sum` or `shasum`, and
about 4.4 GB of disk (measured for Bun 1.4.2, whose build fetched more libraries). It does not fetch the build tools:
the toolchain in `rebuild/Dockerfile` (Ubuntu, LLVM, CMake, Node.js, Bun, Rust), the npm packages Bun's build installs from its lockfiles, and on macOS Xcode and its SDK still
come from their usual hosts.

## Changing the runtime and relinking efftui

`RELINK.md` explains how to put efftui on top of a different Bun executable, including one you built yourself from a
modified JavaScriptCore, and records what has been tested.
