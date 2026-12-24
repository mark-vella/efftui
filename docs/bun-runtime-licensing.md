# Bun runtime licensing (maintainers)

Every efftui platform binary is Oven's official Bun executable with efftui's bundle appended. Bun statically links or
embeds LGPL code (JavaScriptCore/WTF from Bun's WebKit fork, WebCore-derived files in Bun's own source, TinyCC, and
elfutils' `dwarf.h` in TinyCC, which is LGPL-3.0-or-later or GPL-2.0-or-later), MPL-2.0 code (Bun's CSS parser,
derived from Lightning CSS and Servo, WebKit's JSON string files, Mozilla's root certificate list and four Rust
crates), one GPL-2.0-or-later file (`libtcc1.c`, linux-x64 only), GCC 13's libstdc++ and libgcc (GPL-3.0-or-later
with the GCC Runtime Library Exception, Linux only), glibc 2.31's C startup code (LGPL-2.1-or-later, mostly with a
linking exception, Linux only), one Artistic-2.0 package (domain-browser) and declarations from one APSL-2.0 header
(Apple's `dnsinfo.h`, in Bun's `src/dns/os/macos.rs`, darwin-arm64 only). Redistributing the
binary carries those licenses' conditions. This page records what efftui ships for them, what is still the owner's decision, and how
to keep the materials current. It is not legal advice.

## What ships

`licenses/bun/` is committed. Release staging attaches it, with its nested paths, to every platform npm package and
every release archive (contract below).

| Path                       | Purpose                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `README.md`                | The recipient-facing notice: which Bun, which LGPL/MPL libraries, base executable digests, where the sources are |
| `texts/`                   | Byte-for-byte license texts from the pinned upstream revisions                              |
| `sources.json`             | Machine-readable record of the Bun release, base executables, components and texts          |
| `RELINK.md`                | Tested procedures to relink efftui onto another Bun and to rebuild Bun with a modified WebKit |
| `rebuild/Dockerfile`       | Toolchain image for rebuilding Bun 1.5.0 on Linux                                           |
| `rebuild/build.sh`         | Checks out the pinned Bun and WebKit, applies patches, builds in the image                  |
| `rebuild/fetch-sources.sh` | Fetches and verifies every source Bun's build fetches into one directory (delivery option B) |
| `rebuild/jsc-marker.patch` | The one-line JavaScriptCore change used to prove the rebuild                                |
| `third-party/`, `third-party.json` | Notices of the permissively licensed code the runtime links or embeds (below)       |
| `copyleft-scan.json`       | Every copyleft mention in the runtime's sources and its classification, and every SPDX identifier the sources state (below) |

`src/release/bun-licenses.test.ts` keeps it consistent: the Bun version equals `packageManager`, every text matches its
recorded sha256 and no unrecorded file sits in `texts/`, the LGPL and MPL components are present with shipped texts,
every release target has a base executable, `fetch-sources.sh` fetches exactly the git, archive and MPL crate sources
in `sources.json`, `build.sh` and the `Dockerfile` carry the Bun release and its zip checksums, and the README names
the Bun commit, every executable digest and every component pin. Every copyleft component has a `notice`, the label of
its row in the README license table, and the test fails unless that row exists and its license cell names each of the
component's copyleft families (GNU LGPL, GNU GPL, Mozilla Public License, Artistic License, Apple Public Source
License; `familyWording` in the test names each of the scan's families).

## Requirements

Verified from the license texts in `licenses/bun/texts/`. Quotes are exact.

1. LGPL-2.0 §6 and LGPL-2.1 §6: "You must give prominent notice with each copy of the work that the Library is used in
   it and that the Library and its use are covered by this License. You must supply a copy of this License."
   `licenses/bun/README.md` and `texts/` do this for every delivery route, once staged.
2. Both §6 let the combined work be distributed "under terms of your choice, provided that the terms permit
   modification of the work for the customer's own use and reverse engineering for debugging such modifications".
   efftui and Bun are MIT, which permits both.
3. Both §6 then say "you must do one of these things". The lettering differs between the versions:

   | Route | LGPL-2.0 §6 | LGPL-2.1 §6 |
   | --- | --- | --- |
   | "Accompany the work with the complete corresponding machine-readable source code for the Library", and for an executable "with the complete machine-readable "work that uses the Library", as object code and/or source code, so that the user can modify the Library and then relink" | (a) | (a) |
   | "Use a suitable shared library mechanism for linking with the Library" | absent | (b), which does not apply: Bun links these libraries statically into one executable |
   | "Accompany the work with a written offer, valid for at least three years, to give the same user the materials specified in Subsection 6a, above, for a charge no more than the cost of performing this distribution" | (b) | (c) |
   | "If distribution of the work is made by offering access to copy from a designated place, offer equivalent access to copy the above specified materials from the same place" | (c) | (d) |
   | "Verify that the user has already received a copy of these materials or that you have already sent this user a copy" | (d) | (e) |

   Both continue: "For an executable, the required form of the "work that uses the Library" must include any data and
   utility programs needed for reproducing the executable from it." `RELINK.md` and `rebuild/` are those programs.
   Both exempt "anything that is normally distributed (in either source or binary form) with the major components
   (compiler, kernel, and so on) of the operating system on which the executable runs, unless that component itself
   accompanies the executable".
4. MPL-2.0 §3.2(a): Covered Software distributed in Executable Form "must also be made available in Source Code Form,
   as described in Section 3.1, and You must inform recipients of the Executable Form how they can obtain a copy of
   such Source Code Form by reasonable means in a timely manner, at a charge no more than the cost of distribution to
   the recipient". §3.2(b): the Executable Form may go out under other terms "provided that the license for the
   Executable Form does not attempt to limit or alter the recipients' rights in the Source Code Form under this
   License". efftui's and Bun's MIT terms add no such limit. The README names the MPL code, where its source is, and
   its checksums.
5. efftui never displays copyright notices at run time, so the LGPL clause about displaying the Library's notice has no
   trigger (`grep -rni copyright src` finds none).
6. GPL-2.0 §1, for `libtcc1.c`, which the linux-x64 executable carries as verbatim source text: "You may copy and
   distribute verbatim copies of the Program's source code as you receive it, in any medium, provided that you
   conspicuously and appropriately publish on each copy an appropriate copyright notice and disclaimer of warranty;
   keep intact all the notices that refer to this License and to the absence of any warranty; and give any other
   recipients of the Program a copy of this License along with the Program." Bun embeds the file unchanged, notices
   included, and `texts/gpl-2.0/COPYING` is the License: zstd's `COPYING` at v1.5.7, the FSF's GPL-2.0 text with the
   51 Franklin Street address. `grep -ac 'TCC runtime library'` finds the file once in the official linux-x64-baseline
   executable and not in the linux-arm64 or darwin-arm64 ones; Bun includes it only under
   `#[cfg(target_arch = "x86_64")]`.
7. Artistic-2.0, for domain-browser, quoted from the package's own `LICENSE.md`. §(5): "You may Distribute Compiled
   forms of the Standard Version without the Source, provided that you include complete instructions on how to get the
   Source of the Standard Version. Such instructions must be valid at the time of your distribution. If these
   instructions, at any time while you are carrying out such distribution, become invalid, you must provide new
   instructions on demand or cease further distribution." §(4) opens: "You may Distribute your Modified Version as
   Source (either gratis or for a Distributor Fee, and with or without a Compiled form of the Modified Version)
   provided that you clearly document how it differs from the Standard Version, including, but not limited to,
   documenting any non-standard features, executables, or modules, and provided that you do at least ONE of the
   following:", and §(6) applies it to a Modified Version in Compiled form. The README's source table gives the npm
   tarball and its sha256, and `fetch-sources.sh` fetches it, so the instructions stay valid while the bundle is
   hosted.
8. GPL-3.0 with the GCC Runtime Library Exception 3.1, for libstdc++ and libgcc, which `-static-libstdc++
   -static-libgcc` link into the Linux executables. §1 of the Exception: "You have permission to propagate a work of
   Target Code formed by combining the Runtime Library with Independent Modules, even if such propagation would
   otherwise violate the terms of GPLv3, provided that all Target Code was generated by Eligible Compilation
   Processes." §0: "A Compilation Process is "Eligible" if it is done using GCC, alone or with other GPL-compatible
   software, or if it is done without using any work based on GCC." Bun compiles with clang and rustc. The README
   names the libraries and `texts/gpl-3.0/COPYING3` and `texts/gcc-exception-3.1/COPYING.RUNTIME` ship either way.
9. LGPL-2.1-or-later, for glibc 2.31's C startup code, which clang's default start files and `libc.so`'s linker script
   link into the Linux executables from the sysroot's `libc6-dev`: `Scrt1.o`, `crti.o`, `crtn.o` and members of
   `libc_nonshared.a`. At tag `glibc-2.31`, most of their sources add: "In addition to the permissions in the GNU
   Lesser General Public License, the Free Software Foundation gives you unlimited permission to link the compiled
   version of this file with other programs, and to distribute those programs without any restriction coming from
   the use of this file. (The GNU Lesser General Public License restrictions do apply in other respects; for example,
   they cover modification of the file, and distribution when not linked into another program.)"
   `sysdeps/aarch64/start.S`, the linux-arm64 entry point, and `csu/init.c`, which `Scrt1.o` carries on both
   architectures, have the LGPL-2.1-or-later header without that paragraph. The README names the code and
   `texts/glibc/COPYING.LIB`, glibc's own LGPL-2.1 text, ships either way.
10. APSL-2.0, for the declarations Bun's `src/dns/os/macos.rs` takes from Apple's `dnsinfo.h`. Its first line names
    "`dnsinfo.h` of https://github.com/apple-oss-distributions/configd".
    §2.3: "In addition, if You Externally Deploy Covered Code (Original Code and/or Modifications) in object code,
    executable form only, You must include a prominent notice, in the code itself as well as in related
    documentation, stating that Source Code of the Covered Code is available under the terms of this License with
    information on how and where to obtain such Source Code." §2.2(c): "If You Externally Deploy Your Modifications,
    You must make Source Code of all Your Externally Deployed Modifications either available to those to whom You
    have Externally Deployed Your Modifications, or publicly available." The README names the file, its source at the
    Bun commit and `texts/apsl-2.0/APSL-2.0.txt`, c-ares' copy of the license.

Elections recorded in `copyleft-scan.json`: WTF's `DateMath.*` and JavaScriptCore's `JSDateMath.*` are tri-licensed
LGPL-2.1-or-later, MPL-1.1 or GPL-2.0, and efftui relies on LGPL-2.1-or-later; zstd, from
which Bun derives its own codec, is BSD-3-Clause OR GPL-2.0-only (its `lib/` headers say "licensed under both the
BSD-style license ... and the GPLv2"), and efftui relies on BSD-3-Clause. elfutils' `dwarf.h` records no election: it is the `elfutils-dwarf-h` component (see below).

Unresolved interpretation, for the owner or counsel:

- Whether pointers to third-party hosts (oven-sh on GitHub, crates.io) satisfy LGPL §6 "from the same place" for
  binaries distributed through npm and GitHub Releases. GPLv3 §6(d) explicitly allows third-party hosting; LGPL-2.x
  does not say so.
- Whether efftui, which redistributes Oven's unmodified executable plus an appended module graph, is itself a "work
  that uses the Library" whose JavaScript belongs in the relink materials, or only a redistributor of Bun. The
  materials satisfy both readings: efftui's source is MIT and public at each release tag, and `RELINK.md` builds
  from it.
- Whether "complete corresponding source" for WebKit is the whole repository at the pin (what `fetch-sources.sh`
  fetches, about 2 GB compressed) or only the parts that build JavaScriptCore, WTF and bmalloc (about 370 MB
  compressed for `Source`, `Tools` and the root files, measured by the coordinator). The script fetches the whole tree
  so nothing is left out by judgment.
- Whether Bun's CSS parser is Covered Software. `src/css/README.md` at the Bun commit says the code "is derived from the
  Lightning CSS ... project and the Servo project", both MPL-2.0, and `src/css/build-prefixes.js` carries the MPL-2.0
  header; the Rust files and the `bun_css*` crates carry no license notice. Whether a Rust port is a Modification
  under MPL-2.0 §1.10 ("any file in Source Code Form that results from an addition to, deletion from, or modification
  of the contents of Covered Software") is a legal question. The materials treat it as MPL-2.0, so nothing depends on
  the answer; its Source Code Form is the Bun commit.
- Whether the bundle `fetch-sources.sh` writes is enough for the "data and utility programs needed for reproducing the
  executable". It holds every source Bun's build fetches, but not the build toolchain or the npm packages the build
  installs, some of which (the `src/node-fallbacks` polyfills and `packages/bun-error`'s preact, bundled by
  `scripts/build/codegen.ts`) end up in the runtime (see option B). Whether the operating-system exemption above covers a compiler toolchain the user installs
  separately is also open; it cannot cover the npm packages.
- Whether `libtcc1.c`'s exception reaches the copy Bun ships. It lets anyone "link the compiled version of this file
  into combinations with other programs", and adds "(The General Public License restrictions do apply in other
  respects; for example, they cover modification of the file, and distribution when not linked into a combine
  executable.)" Bun ships the source text inside the executable and compiles it only at run time, when `bun:ffi`
  uses TinyCC. The materials name the file and ship the GPL-2.0 text either way.
- Which option of TinyCC's `dwarf.h` efftui relies on, and what that option asks of it. The file comes from elfutils,
  `tcc.h` includes it, and its header offers "the GNU Lesser General Public License ... either version 3 of the
  License, or (at your option) any later version" or "the GNU General Public License ... either version 2 of the
  License, or (at your option) any later version", not TinyCC's LGPL-2.1. It holds DWARF constants, structures and
  macros. The materials list it as its own component, `elfutils-dwarf-h`, and ship the LGPL-3.0 text (GCC's
  `COPYING3.LIB`), the GPL-3.0 text it builds on and the GPL-2.0 text.
- Whether the GCC Runtime Library Exception asks anything of a program that clang and rustc compiled and that links
  GCC's libstdc++ and libgcc statically (requirement 8). The Exception's condition is "provided that all Target Code
  was generated by Eligible Compilation Processes", and a process is Eligible "if it is done without using any work
  based on GCC". The materials name the libraries, ship the GPL-3.0 and Exception texts, and record the GCC source
  and Ubuntu's patches in `sources.json`; they draw no conclusion.
- What glibc's startup code asks of the Linux executables (requirement 9). The linux-arm64 entry point,
  `sysdeps/aarch64/start.S` at `glibc-2.31`, opens: "The GNU C Library is free software; you can redistribute it
  and/or modify it under the terms of the GNU Lesser General Public License as published by the Free Software
  Foundation; either version 2.1 of the License, or (at your option) any later version." Unlike the x86_64
  `start.S`, `crti.S` and `crtn.S` and `csu/elf-init.c`, it has no "In addition to the permissions in the GNU Lesser
  General Public License" paragraph; `csu/init.c`, in `Scrt1.o` on both architectures, has none either. The same
  aarch64 file at `glibc-2.40` has the paragraph. Open: whether LGPL-2.1 §6, including its relinking routes, applies
  to that code in the linux-arm64 executable (and to `csu/init.c`'s `_IO_stdin_used`, if the linker keeps it), and
  whether the operating-system exemption in requirement 3 reaches C library startup files that are linked into the
  executable rather than installed with the system. Procedure B in `RELINK.md` builds inside the Ubuntu 24.04 image
  and so links that image's glibc startup files, not 2.31's (inferred: the sysroot comes from Bun's CI image, not
  from this one). The materials name the code, ship glibc's `COPYING.LIB` and record Ubuntu's glibc source and
  packaging in `sources.json`; they draw no conclusion.
- What APSL-2.0 asks of the darwin-arm64 executable for the declarations from Apple's `dnsinfo.h` (requirement 10).
  `src/dns/os/macos.rs` restates in Rust the layout of `dns_resolver_t` and the start of `dns_config_t`, two
  reachability flags and the signatures of `dns_configuration_copy` and `dns_configuration_free`, which it looks up at
  run time. It copies no function body. Both names occur once in the official darwin-arm64 executable and not in either
  Linux one (`grep -c`). Open: whether those declarations are Covered Code at all; if they are, whether §2.3's notice
  "in the code itself as well as in related documentation" is met by `licenses/bun/README.md` or needs a notice inside
  the executable. The materials list the file and ship the APSL-2.0 text as the cautious reading; they draw no
  conclusion.
- Whether Bun's copy of domain-browser is the Compiled form of the Standard Version (§(5), instructions suffice) or a
  Modified Version (§(6) and §(4)). `src/node-fallbacks/build-fallbacks.ts` bundles it with `--minify-syntax`,
  rewrites some identifiers in the output and zstd-compresses it into the executable. Whether §(8) ("provided the
  result does not expose a direct interface to the Package") matters, given that the polyfill exposes the package's
  interface, is open too.
- Whether Bun's own `node:domain` (`src/js/node/domain.ts`, in every executable) derives from domain-browser. It has
  the package's comments (`// Import Events`, `// Export Domain`) and its `domain.createDomain = domain.create`
  structure, but no license header, so neither the scan nor the materials cover it (inferred from reading both).
- Whether the Independent JPEG Group sentence in `licenses/bun/README.md` meets libjpeg-turbo's requirement that the
  product documentation state it. Bun 1.5.0 derives its JPEG code from libjpeg-turbo instead of linking it.
- Whether to confirm the elections above: LGPL-2.1-or-later for `DateMath` and BSD-3-Clause for zstd (whose GPL-2.0
  `COPYING` ships as found in `third-party/port/zstd/`).
- Whether the 12 license texts the generator writes from the SPDX License List, with a copyright line from package
  metadata, are acceptable where upstream ships no license file: picohttpparser, SQLite, the `blake2b_simd` crate and
  the npm packages asn1.js, brorand, des.js, elliptic, hash.js, hmac-drbg, isarray, miller-rabin and
  minimalistic-crypto-utils.
- Whether naming a project in Bun's `LICENSE.md` is enough for code Bun ports into `bun lint`, `bun fmt` and
  `bun check` (about 60 JavaScript tools) and for the embedded `expect-type` and `jest-mock` declarations. Bun 1.5.0
  credits them there by name and license only, without their copyright lines or license texts, and
  `third-party/` does not add them.

## Delivery options

The notice and texts ship under every option. The options differ in where the sources come from and what the owner
commits to. None is adopted yet.

| Option | Source route | Owner commitment | Risk |
| ------ | ------------ | ---------------- | ---- |
| A. Upstream pointers | The README points at oven-sh/bun, oven-sh/WebKit, oven-sh/tinycc, unicode-org/icu, crates.io and the npm registry by commit or checksum | None | Depends on those hosts keeping the exact revisions; "same place" is uncertain |
| B. Self-hosted bundle | Run `licenses/bun/rebuild/fetch-sources.sh <dir>` for each Bun version and attach its output (182 files at 1.5.0) and `SHA256SUMS` to the GitHub release; the README tells npm recipients to fetch them there | Host the bundle (about 2.3 GB per Bun version: 2,339,794,662 bytes measured at 1.4.2; at 1.5.0 everything but WebKit is 579 MB) for as long as binaries with that Bun are distributed, plus a release step to attach it | The upstream-host risk of A remains for what the bundle leaves out (below); GitHub release asset limits (GitHub documents 2 GiB per file, not rechecked here; the WebKit tarball was 2,001,529,877 bytes at 1.4.2, just under; measure it at 1.5.0 before adopting this) and storage; counsel review of whether a GitHub release is the "same place" for npm downloads |
| C. Written offer | The text below, added to the README | Answer requests for at least three years after the last distribution of each version, at no more than the cost of distribution | Ongoing obligation; needs a durable contact address |

Option B's bundle holds, each verified by git object id or sha256:

- Bun at the release commit (including its CSS parser, its patches for the libraries below, and `Cargo.lock`).
- WebKit, TinyCC and ICU 79.1, the LGPL and ICU sources.
- The 6 other libraries Bun's build fetches by commit for efftui's targets (`buildSources` in `sources.json`) and the
  Node.js 26.12.1 headers. The libraries Bun only derives code from are not in it: their derived source is Bun's own.
- Every crates.io package in Bun's `Cargo.lock` (166 at 1.5.0, for all platforms), including the four MPL crates.
- The domain-browser 4.23.0 npm tarball, the Artistic-2.0 package, so the bundle holds the source §(5) asks
  instructions for.
- GCC 13.1.0 (`gcc-13.1.0.tar.xz` from ftp.gnu.org) and Ubuntu's `gcc-13_13.1.0-8ubuntu1~20.04.2.debian.tar.xz`, the
  packaging and patches of the gcc-13 build whose libstdc++ and libgcc the Linux executables link. Ubuntu's
  `gcc-13_13.1.0.orig.tar.gz` holds the same `gcc-13.1.0.tar.xz`, byte for byte, plus newlib.
- Ubuntu's `glibc_2.31.orig.tar.xz` and `glibc_2.31-0ubuntu9.18.debian.tar.xz`, the source, packaging and patches of
  the `libc6-dev` whose startup code the Linux executables link. Ubuntu's patches touch none of the startup sources
  named in requirement 9.

It leaves out what Bun's build still downloads from upstream at build time, so procedure B in `RELINK.md` cannot run
from the bundle alone if those hosts drop them:

- The toolchain image: Ubuntu 24.04 and its packages, LLVM from apt.llvm.org, CMake, Node.js, Bun and rustup, and the
  Rust nightly toolchain rustup installs. That toolchain's `rust-src` component is the Rust standard library's source,
  and the README's Rust standard library row names its rust-lang/rust and backtrace-rs commits.
- The npm packages `bun install --frozen-lockfile` installs from Bun's lockfiles, including the other
  `src/node-fallbacks` polyfills and `packages/bun-error`'s preact, which the runtime embeds.
- For darwin-arm64, Xcode and the macOS SDK.

Whether that is enough is listed under unresolved interpretation above.

Recommendation from the design: B for GitHub Releases, with the README pointing npm recipients at the same release,
and counsel review of the npm "same place" question. The measured bundle is larger than the design's 0.4 to 1 GB
estimate because the script fetches the full WebKit tree.

### Written offer text (prepared, not adopted)

> PREPARED, NOT ADOPTED. Do not publish without the owner's decision.
>
> For at least three years after we last distribute this version of efftui, we will give anyone who received it,
> on request, a complete machine-readable copy of the corresponding source code of the LGPL-licensed libraries in its
> embedded Bun runtime, and of its MPL-2.0 code (Bun's CSS parser, WebKit's JSON string files, Mozilla's root
> certificate list and the crates listed in `licenses/bun/sources.json`), together with the materials needed to relink
> efftui against modified versions of them. We will charge no more than our cost of performing the
> distribution. Send requests to `<contact address>`, naming the efftui version and target.

## Integration with release staging

The release staging code (`src/release/stage.ts`, `src/release/manifest.ts`) attaches this tree. The contract:

- Copy the committed `licenses/bun/` directory recursively into each platform package directory, keeping nested paths
  (`licenses/bun/texts/webkit/JavaScriptCore/COPYING.LIB`, ...), and add `licenses` to the platform manifest's
  `files`.
- Add `licenses` to each release archive next to `efftui` and `LICENSE`.
- Keep the executable bit on `rebuild/*.sh`; `npm pack` and `tar` both preserve it (probe below).
- The launcher package (`@markvella/efftui`) does not embed Bun and needs no `licenses/bun/`.

## Bumping Bun

A Bun bump changes the runtime every release embeds. Do all of this in the bump's pull request:

1. Set `packageManager` in `package.json` to the new `bun@<version>`.
2. Resolve the tag: `gh api repos/oven-sh/bun/git/ref/tags/bun-v<version> --jq .object.sha`.
3. In Bun's source at that commit, read the pins: `WEBKIT_VERSION` in `scripts/build/deps/webkit.ts`,
   `TINYCC_COMMIT` and its `patches` in `scripts/build/deps/tinycc.ts`, and the ICU version and sha256 in
   `icu/source.json` of oven-sh/WebKit at the new WebKit commit. Then every other `kind: "github-archive"` source in
   `scripts/build/deps/*.ts` whose `enabled` allows Linux or macOS (resolve a tag such as brotli's `v1.1.0` to its
   commit with `git ls-remote`), and `NODEJS_VERSION` in `nodejs-headers.ts` with the headers' sha256 from
   `https://nodejs.org/dist/v<node-version>/SHASUMS256.txt`. Look for a source kind the script does not handle yet.
   Then read the static runtime: the `-static-libstdc++ -static-libgcc` entry in `scripts/build/flags.ts`,
   `systemLibs` in `scripts/build/bun.ts` (at 1.5.0 `-lc -lpthread -ldl -l:libatomic.a` for linux-gnu, because
   `staticLibatomic` in `scripts/build/config.ts` defaults to true) and the linux-gnu sysroot, `glibcSysroot` in
   `scripts/build/ci-images/spec.ts`, and run
   `strings -a bin/bun | grep '^GCC: '`, `readelf -p .comment bin/bun | grep rustc` and `readelf -d bin/bun | grep NEEDED`
   on each new linux executable. The `rustc` ident must name the commit `rust-std` records after step 9; check that
   `scripts/build/rust.ts` still builds std from source with `-Zbuild-std` and the same `-Zbuild-std-features`, or
   the `rust` components no longer describe what links. Update the
   `gcc-runtime` component, its GCC source and Ubuntu's packaging in `buildSources` when the GCC version changes, and
   add a component when a new runtime library is linked statically. For glibc, record the `libc6-dev` version
   `glibcSysroot.debs` names, and update `glibc-startup` and
   `glibc-ubuntu` from that version's `.dsc`. Disassemble each linux executable's entry point
   (`readelf -h` for the address, then `objdump -d` or `llvm-objdump -d`) and compare it with the sysroot's
   `Scrt1.o`, `crti.o`, `crtn.o` and `libc_nonshared.a`, and read the licence header of the target's `start.S`,
   `crti.S`, `crtn.S`, `csu/init.c` and each `libc_nonshared.a` source at that glibc. For each static archive on
   the link line that no component names yet (at 1.4.2, GCC's `libatomic.a` from the sysroot's `libgcc-13-dev`),
   search each linux executable for every member's `.text` sections with their relocated bytes masked, using
   `crtbeginS.o` as the positive control. At 1.4.2 no `libatomic.a` member matches; if one does, add `libatomic.a` to
   `gcc-runtime`'s description. The entry-point and `libatomic.a` checks were not repeated at 1.5.0, whose GCC and
   glibc packages are the same.
4. List the MPL crates the runtime links. Bun's `Cargo.lock` is the pin. Run `rebuild/build.sh` once on the new pins
   (cargo needs the `vendor/lolhtml` path dependency that Bun's build fetches), then, in that Bun checkout:

   ```sh
   docker run --rm -v "$PWD:/work/bun" efftui-bun-rebuild:<version> cargo metadata --locked --format-version 1 \
     --filter-platform x86_64-unknown-linux-gnu \
     | jq -r '.packages[] | select((.license // "") | test("MPL")) | "\(.name) \(.version) \(.license)"'
   ```

   Repeat for `aarch64-unknown-linux-gnu` and `aarch64-apple-darwin`. A crate that only a build script or
   dev-dependency uses is not linked; check its path from `bun_runtime`. At 1.5.0 this lists exactly the four crates
   in `sources.json` on all three targets.
5. Look for ports that name their origin without a license header, which the copyleft scan (step 9) cannot see, in
   the Bun checkout:

   ```sh
   git grep -liwE 'derived from|ported from' -- 'src/**/README*' 'packages/**/README*'
   ```

   At 1.5.0 this finds `src/css/README.md`, Bun's CSS parser, and `src/icu/README.md`, its port of ICU4C. Also read the
   "not linked" rows of Bun's `LICENSE.md`: each names a library Bun derives code from, and needs an entry in `ports` in
   `src/release/bun-third-party/inventory.ts`. Give each new hit a component in `sources.json` and a
   README row, or record why it is not linked.

   Then read the bundles the runtime embeds in `scripts/build/codegen.ts`: `emitCompressedEmbeds` and every caller of
   `emitPackageInstall`. The generator reads the npm packages of each package directory a
   `const sourceDir = resolve(cfg.cwd, ...)` caller installs (`packages/bun-error` and `src/node-fallbacks` at 1.5.0)
   and stops with `BunThirdParty.UnreadableInput` on any other caller. The root install (`cfg.cwd`) holds the build
   tools (esbuild, the lezer parsers, prettier, TypeScript, oxlint, and React, which only `bun-framework-react` imports
   and Bun embeds as source). Check that a new embedded bundle imports no npm package from it.
6. Fetch each license text from the new revisions (raw.githubusercontent.com by commit, crates from static.crates.io
   with the `Cargo.lock` checksum) into `licenses/bun/texts/`.
7. Download `@oven/bun-<target>@<version>` for each target in `src/release/targets.ts` and record the sha256 of
   `bin/bun`. Record the sha256 of each GitHub release zip as `releaseSha256` and confirm the zip holds the same file.
8. Update `sources.json` (`bun`, `executables`, `components`, `buildSources`, `texts`), the README tables, the pins in
   `rebuild/build.sh` and the `GIT`, `ARCHIVES` and `MPL` lists and tag checks in `rebuild/fetch-sources.sh`. In
   `rebuild/Dockerfile`, update the Bun zip checksums, `RUST_TOOLCHAIN` (Bun's `rust-toolchain.toml`), the LLVM,
   CMake and Node versions Bun's build expects with their published checksums, and the base image digest
   (`docker buildx imagetools inspect ubuntu:24.04`). Rename the image tag in `build.sh`.
9. Build the new image and regenerate the third-party notices and the copyleft scan (`bun run licenses:bun`, see
   "Regenerating" below), then classify any new hit: the generator stops with `BunThirdParty.UnclassifiedCopyleft`
   and lists each match that no rule in `src/release/bun-third-party/copyleft.ts` classifies, and with
   `BunThirdParty.UnknownLicence` and each place that states an SPDX identifier no list knows, or a license statement
   that is not wholly an SPDX expression. Read that license: add
   a permissive one to `permissiveLicences` in `src/release/bun-third-party/licences.ts` with its Blue Oak rating, an
   exception to `licenceExceptions`, or a copyleft or source-availability one as a family in `copyleftFamilies`,
   then classify its matches. Then run
   `bun test src/release/bun-licenses.test.ts src/release/bun-third-party`, `fetch-sources.sh` into a scratch
   directory, and the relink procedure in `RELINK.md`. Rerun the rebuild when the WebKit pin or the toolchain changed, and update the results
   recorded in `RELINK.md`.

## Third-party notices

The runtime also links or embeds permissively licensed code (BSD, Apache-2.0, MIT, Zlib, ISC, Unicode, public
domain) whose licenses require their notices to travel with binary copies. `licenses/bun/third-party/` holds those
files verbatim, one directory per component, and `licenses/bun/third-party.json` indexes every component with its
kind, version or commit, source, SPDX license, targets, and each file's sha256. TinyCC, the four MPL crates,
Mozilla's root certificates and domain-browser, which `sources.json` lists, point at the texts in `texts/` instead of
copying them.

| Kind         | What decides inclusion                                                                                                          | Texts                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `dependency` | Bun's `scripts/build/deps` `allDeps`, filtered by each dependency's `enabled` under Bun's own `resolveConfig` for each target | Top-level `LICENSE*`, `COPYING*`, `NOTICE*`, `AUTHORS*`, `PATENTS*` at the pinned commit, plus files a license names |
| `port`       | Listed in the generator: the 14 libraries Bun derives its own Rust code from instead of linking them: 13 rows its `LICENSE.md` calls "not linked", and HdrHistogram_c, which only its source names (brotli, c-ares, HdrHistogram_c, libarchive, libdeflate, libjpeg-turbo, libspng, libwebp, llhttp, ls-hpack, mimalloc, picohttpparser, zlib-ng, zstd) | Top-level license files at the version Bun's source names, else at the revision Bun 1.4.2 linked (llhttp: its latest release when 1.5.0 was tagged). Bun pins none of them |
| `crate`      | `cargo metadata --locked --filter-platform <triple>`, the normal-dependency closure of the `bun_runtime` staticlib, plus the crates.io crates of the Rust standard library's closure (`rust` below) | License files and REUSE `LICENSES/` in the `.crate`, whose sha256 must equal `Cargo.lock` (Rust's `library/Cargo.lock` for the standard library's crates) |
| `npm`        | The dependencies of each package directory `scripts/build/codegen.ts` installs and bundles (`src/node-fallbacks`, `packages/bun-error`, whose error overlay embeds preact), resolved through its `bun.lock`, plus `@types/node` and `undici-types`, whose declarations Bun embeds, from Bun's root `bun.lock` | License files in the registry tarball, whose sha512 must equal the lockfile integrity                             |
| `icu`        | ICU from `sources.json`, Linux targets only (macOS links the system ICU)                                                         | `icu/LICENSE` from the tarball, whose sha256 must equal `sources.json`                                            |
| `bun`        | Listed in the generator: bun-usockets, bun-uws, clap, and Mozilla's `certdata.txt`                                               | Bun's tree at the tag                                                                                             |
| `webkit`     | Listed in the generator: double-conversion, fast_float, simdutf, temporal_rs and ICU4X inside WTF and JavaScriptCore           | WebKit's tree at the pin                                                                                          |
| `rust`       | The Rust standard library Bun's release build compiles with `-Zbuild-std`: `rustc -vV` in the rebuild image names the toolchain's rust-lang/rust commit, and `cargo metadata --locked --offline --filter-platform <triple>` over that toolchain's `rust-src` `library/` workspace gives the normal-dependency closure of `std` and `panic_abort`. Every in-tree crate must be locked in `library/Cargo.lock` at the commit. The generator lists the other `library/` directories those crates include by `#[path]` (stdarch, portable-simd, libm, the backtrace submodule) and stops on an unlisted one | rust-lang/rust's `COPYRIGHT`, `LICENSE-APACHE`, `LICENSE-MIT`, `REUSE.toml` and `LICENSES/Unicode-3.0.txt` and the license files of `library/stdarch` and `library/portable-simd` (`rust-std`); `library/compiler-builtins/LICENSE.txt` and its libm's (`compiler_builtins`); rust-lang/backtrace-rs's at the submodule commit (`backtrace`) |

Git sources are read from a partial clone at the pinned object, so git verifies every file against its hash. Where
upstream ships no license file (picohttpparser, SQLite, the `blake2b_simd` crate and nine npm packages), the generator
writes the SPDX License List text (license-list-data v3.29.0, pinned by commit) with the copyright holders from the
package metadata, and the component's `note` says so.

### Regenerating

The generator needs `git`, `tar`, network access and Docker with the rebuild image, which it uses to evaluate Bun's
build configuration, to run `cargo metadata` and to read the Rust toolchain's commit and `rust-src`:

```sh
docker build -t efftui-bun-rebuild:1.5.0 licenses/bun/rebuild   # once per Bun version
bun run licenses:bun ~/.cache/efftui/bun-third-party           # the cache directory is reused across runs
```

It replaces `licenses/bun/third-party/`, `third-party.json` and `copyleft-scan.json` and prints the counts. A rerun
with unchanged pins produces no diff. A cached git checkout is reused only while it is at its pinned commit and no
tracked file in it differs from that commit; otherwise the generator checks it out again. A cached bare repository is reused only while git reads it as a bare repository whose `origin` is the expected URL;
otherwise the generator removes it and creates it again in a temporary sibling directory that it renames into place, so
an interrupted run never leaves a half-made repository at the cached path. It never runs at publish time. At 1.5.0 it
writes 231 components and 319 files (1,279,271 bytes, plus a 138,291-byte index), classifies 566 copyleft matches in
210 source trees and records 27 SPDX identifiers (a 215,519-byte `copyleft-scan.json`). A rerun with a warm cache took
about 32 s. A run from an empty cache was timed only at 1.4.2: 70 s and a 1.23 GB cache (git checkouts of every
dependency, of WebKit's three scanned directories and of the Rust standard library's).
`src/release/bun-third-party/third-party.test.ts` checks offline that the index records the Bun release in
`sources.json`, that it indexes the npm packages of both embedded bundles (preact, react-refresh, domain-browser) and
the Rust standard library's components and crates with their files, that the README names each Rust component's
revision, that every component has a text and a target, and that the files on disk are exactly the indexed ones with
their sha256. `src/release/bun-third-party/fetch.test.ts` drives the cache through each state an earlier or
interrupted run can leave, inside an enclosing git repository whose config must stay unchanged.

On a Bun bump (step 9 above), review the diff under `third-party/` and in `copyleft-scan.json`. It stops with `BunThirdParty.AmbiguousSource` when one dependency name or GitHub repository has two pins (for
example a different tag per target), which its one checkout per repository cannot hold, and with
`BunThirdParty.UnclassifiedDependency` when Bun's build enables a dependency it has no
license classification for; read that dependency's license and add it to `dependencyLicenses` in
`src/release/bun-third-party/inventory.ts`. For the Rust standard library it stops with
`BunThirdParty.UnclassifiedDependency` on an in-tree crate that is not `MIT OR Apache-2.0`, and with
`BunThirdParty.UnreadableInput` on a crate `library/Cargo.lock` does not lock or a `#[path]` module from a `library/`
directory `rustLibrary` does not list; read that directory's license, add it to `rustLibrary`, and ship its license
files. Recheck the listed `bunTree` and `webkitTree` paths against the new
sources: a linker map from `bun run build:release:local` shows which objects link.

### Copyleft scan

Four review rounds missed copyleft code that license files and package metadata did not show: Bun's MPL-derived CSS parser, the GPL
`libtcc1.c`, WebKit's MPL JSON files, Mozilla's MPL `certdata.txt` and the Artistic-2.0 domain-browser, whose Bun
`LICENSE.md` entry says MIT. Each file said so in its own header. The next three rounds each found a file whose
license the scan's hand-picked family list did not name: GPL spelled `v2`, a bare `MPL`, and Apple's APSL-2.0
`dnsinfo.h` in c-ares, which Bun 1.4.2 linked. The scan therefore has two parts.

The first greps every text file of every source tree that feeds the runtime, case-insensitively, for the families in
`copyleftFamilies` in `src/release/bun-third-party/copyleft.ts`: Bun at the tag, WebKit's `Source/JavaScriptCore`,
`Source/WTF` and `Source/bmalloc` at the pin, every dependency Bun's build enables at its pin (git checkouts, the
Node.js headers tarball, the in-tree SQLite path), every linked crate, every npm package an embedded bundle includes
and ICU. The 29 families are the 26 of Blue Oak Council's copyleft list, version 11 (`https://blueoakcouncil.org/copyleft.json`,
sha256 `d0b53662...`, fetched 2026-10-17): its weak, strong, network and maximal families, from the GNU, Mozilla,
Eclipse, CDDL, Common Public, Apple Public Source, Open Software, Reciprocal Public, RealNetworks, Server Side,
European Union, Microsoft Reciprocal, Q Public, Sleepycat, CeCILL, Erlang, IBM and Sun Public licenses to
copyleft-next, the Cryptographic Autonomy and Parity licenses and BSD Protection, with the Non-Profit Open Software
License counted under the Open Software License. Four families are added: the
Artistic License (which Blue Oak rates permissive, kept for domain-browser's §(5)), and the Netscape Public, Sybase Open
Watcom Public and Business Source licenses. Each family has its license names, its distinctive abbreviations (`APSL`,
`CDDL`, `EUPL`, `MPL`, `SSPL`, ...) and its SPDX identifier forms (`GPL-2`, `LGPLv3`, ...). Short abbreviations that
also occur in data and code (`CPL`, `EPL`, `IPL`, `NPL`, `OSL`, `QPL`, `RPL`, `SPL`, measured as MIME types, a
Brotli dictionary and uuencoded test data at 1.4.2) are matched only in their SPDX form. One table gives the grep
pattern, the family of each match, the family of each SPDX identifier and the version reader, so they cannot drift.

The second is closed-world. The generator reads every SPDX expression the runtime's sources state: each
`SPDX-License-Identifier` tag in those trees, each `License:` field of a machine-readable `.reuse/dep5` or
`debian/copyright` at a tree's root, the license of every `third-party.json` component (crate and npm metadata and the
generator's own classifications) and every `sources.json` component. Every identifier must belong to a copyleft
family, whose files then need a rule like any other match, or be listed by name: `permissiveLicences` in
`src/release/bun-third-party/licences.ts` holds the 14 permissive licenses met at 1.5.0, each with its rating on Blue
Oak Council's license list (version 16, `https://blueoakcouncil.org/list.json`, sha256 `297781e2...`), and
`licenceExceptions` the 3 SPDX exceptions met after `WITH`. Any other identifier stops the generator with
`BunThirdParty.UnknownLicence` and each place that states it. So does a statement that is not wholly an SPDX
expression, such as `<GPL-2.0-only>` or `MIT, GPL-2.0-only`, with its place and the quoted statement: one parser,
`licenceIds` in `src/release/bun-third-party/expression.ts`, reads identifiers, `AND`, `OR` and `WITH` in either
case, parentheses and the `/` of older crate metadata as `OR`, and after the expression accepts only whitespace, a
comment's `*/` or `-->`, a quote, a comma straight after that quote and a string's escaped `\n`. At 1.5.0 every
statement parses whole. A tag's
families come from its identifiers and from any family phrase in its text, so `MIT, GPL-2.0-only` is also a GPL match.
With the APSL family removed, the generator stopped on
c-ares' `.reuse/dep5` `APSL-2.0` at 1.4.2 (evidence below), so a license outside every list is caught by its identifier even
when no phrase names it. `copyleft-scan.json` records the identifiers it met.

Each match is a file, a family, the versions of that license the file states next to its name (`versionsIn`; for
example `3.0-or-later` for "either version 3 of the License, or (at your option) any later version") and exactly one
rule from `copyleftRules` in `src/release/bun-third-party/copyleft.ts`. A rule either names the `sources.json`
component that covers the file, whose `licenses` must include that family and a text for each stated version (the same
version, or for an or-later version any later one), or
excludes it for one checkable reason: `not-compiled` for the shipped targets, `build-or-test` only,
`elected-alternative` in a multi-license file, `licence-text` of a covered component, or `mention`, where the file
names the license only in passing. Each exclusion's detail cites its evidence, usually the dependency's file list in
Bun's `scripts/build/deps/*.ts`. `copyleft-scan.json` records every tree, its source and every classified match. A
match without exactly one rule stops the generator with `BunThirdParty.UnclassifiedCopyleft`.
`src/release/bun-third-party/copyleft.test.ts` fails offline when a recorded match has no rule or a different one,
names an unknown component or one without that family or a stated version, when a rule matches nothing, when a
third-party component's tree was not scanned, or when a scanned dependency, crate or npm tree has no third-party
component. It also fails when the permissive or exception allowlist names an identifier the recorded scan did not
meet or misses one it met, so the lists hold exactly what has been read.

### Known limitations

- Code in Bun's own tree without a license file of its own is covered only by Bun's `LICENSE.md`, which credits the
  esbuild-derived transpiler, CSS lexer and resolver, libbase64 and uucode among others. The polyfills copied into
  `src/node-fallbacks/` (for example `events.js`, `path.js`, `url.js`) rather than installed from npm appear only in
  its polyfill table.
- Bun's `LICENSE.md` credits about 60 JavaScript tools whose code Bun ports into `bun lint`, `bun fmt` and `bun check`,
  and the embedded `expect-type` and `jest-mock` declarations, by name and license only. The generator adds no notice
  text for them; see the unresolved list.
- Three "not linked" rows of that file have no component: rcedit (Windows code only), libuv (Windows code, and headers
  whose MIT notice is in the files) and stb_image (one technique, MIT or public domain).
- Notices that live only in source file headers are not extracted; for example libarchive's `COPYING` names files
  under the UC Regents BSD-3-Clause license whose text is in those files.
- The Linux executables link GCC 13's libstdc++ and libgcc statically (`-static-libstdc++ -static-libgcc`), with
  GCC's `crtbeginS.o` and `crtendS.o`; that is the `gcc-runtime` component. They also link glibc 2.31's startup code
  from the sysroot's `libc6-dev`, the `glibc-startup` component. The official linux-x64-baseline and linux-aarch64
  executables need only `libc`, `ld-linux`, `libpthread`, `libdl` and `libm` (`readelf -d`). In that sysroot,
  `libpthread.so`, `libdl.so` and the arm64 `libm.so` are symlinks and the amd64 `libm.so` names only shared
  libraries, so `libc_nonshared.a` is the only glibc archive a link can pull code from.
- Bun's `systemLibs` puts GCC's `libatomic.a` on every linux-gnu link line (`-l:libatomic.a`, `staticLibatomic` on by
  default). No member was linked at 1.4.2: a masked byte search of each member's `.text` sections in both official
  Linux executables finds none, except three sections too short to tell (x86_64 `glfree.o`'s 3-byte `.text.unlikely`
  and the 7-byte `load_4_.o` and `store_4_.o`). That is a byte search, not a linker map. It was not repeated at 1.5.0, where
  neither Linux executable has an `__atomic_` or `libat_` dynamic symbol. Bump step 3 repeats it.
- No `--rtlib` flag reaches a Linux link in `scripts/build/flags.ts` (only Android passes `--rtlib=compiler-rt`), so
  clang uses its default, libgcc, and LLVM's compiler-rt builtins archive is not linked (inferred from the flags; not
  linker-mapped).
- The Rust standard library is the `rust` kind. Bun's release build compiles it from the toolchain's `rust-src` with
  `-Zbuild-std=core,alloc,std,proc_macro,panic_abort -Zbuild-std-features=panic-unwind,default`
  (`scripts/build/rust.ts`), so `backtrace`'s symbolizer (addr2line, gimli, object, miniz_oxide) is not built. The
  Linux executables carry `rustc version 1.102.0-nightly (5f4effd57 2026-11-13)` in `.comment`; the darwin-arm64
  executable has no such ident, so its toolchain is inferred from the same `rust-toolchain.toml` pin
  (`nightly-2026-11-14`). All three contain std-only strings such as `RUST_MIN_STACK`. The component list is a
  dependency closure, not a linker map: `panic_unwind` is built, but a `panic = "abort"` executable links
  `panic_abort`, and `unwind` binds the platform unwinder (libgcc's on Linux, which `gcc-runtime` covers), not LLVM's
  libunwind. Notices that exist only inside source files are not extracted: core's `slice/memchr.rs` names
  "Copyright 2015 Andrew Gallant, bluss and Nicolas Koch" (from rust-memchr) only in a comment, and std's
  `sync/mpmc/mod.rs` quotes the Crossbeam MIT notice, whose holder `REUSE.toml` also names. std's
  `sys/sync/mutex/fuchsia.rs` (BSD-2-Clause) compiles only for Fuchsia.
- darwin-arm64 links Apple's `libc++`, `libSystem`, `libicucore` and `libresolv` from the operating system
  (`llvm-otool -L` on the official executable). Whether clang's compiler-rt builtins (Apache-2.0 WITH LLVM-exception)
  are linked statically there was not checked.
- The WebKit list comes from WebKit's CMake for the JSCOnly port and a linux-x64 linker map of a local release build.
  None of `Source/ThirdParty` is compiled for that port. The official LTO prebuilts for arm64 and macOS were not
  linker-mapped.
- The crate closure follows normal dependencies, so it includes 12 proc-macro crates (and their dependencies) that
  run at build time and are not linked.
- The copyleft scan sees only files that name a license. A port without a license header, such as Bun's `node:domain`
  (see the unresolved list), passes it; bump step 5 looks for ports that name their origin in a README. It skips
  binary files and the parts of WebKit outside JavaScriptCore, WTF and bmalloc. It matches a name within one line, so
  a name wrapped across lines matches only if another phrase or an identifier in the same file does. The closed-world
  check covers identifiers; a license outside every family that a file states only in prose, with no SPDX identifier,
  passes it. A covered match that states no version
  passes the version check; at 1.5.0 that is one file, TinyCC's `README`. The toolchain's runtime libraries and start
  files (GCC's and glibc's) are not in any scanned tree; bump step 3 checks them by hand.

The owner decisions about these licenses (IJG sentence, zstd election, synthesized texts) are in the unresolved list
under "Requirements".

## Evidence

### Bun 1.5.0

Measured on 2026-12-24 on an x86_64 Arch Linux host, with `HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` pointed at
throwaway directories.

| Claim | Command | Result |
| ----- | ------- | ------ |
| npm and GitHub executables are identical | Download `@oven/bun-<target>@1.5.0` and `bun-<target>.zip`, hash `bun` | Identical per target; digests in `sources.json` |
| Linux executables link GCC 13's runtime statically | `readelf -d` and `strings -a` on both Linux executables; `scripts/build/flags.ts` and `scripts/build/ci-images/spec.ts` at `9749a871` | `NEEDED` is only `libc`, `ld-linux`, `libpthread`, `libdl`, `libm`; each carries `GCC: (Ubuntu 13.1.0-8ubuntu1~20.04.2) 13.1.0`; the sysroot names `libc6-dev` `2.31-0ubuntu9.18` and the `gcc-13-focal-debs` release |
| darwin-arm64 runtime libraries | `llvm-otool -L` on the darwin-arm64 executable | `libicucore`, `libresolv`, `libc++`, `libSystem`, as at 1.4.2 |
| The Rust standard library is at the toolchain's commit | `rustc -vV` in the image; `readelf -p .comment` and `grep -ac RUST_MIN_STACK` on the executables | `5f4effd579500175af844241eb179e756190f1e7`; both Linux idents name it; `RUST_MIN_STACK` occurs in all three |
| `libtcc1.c` ships on linux-x64 only | `grep -ac 'TCC runtime library'` on the three executables | 1 in linux-x64-baseline, 0 in the others |
| `dnsinfo.h` declarations ship on darwin-arm64 only | `grep -ac` for `dns_configuration_copy` and `dns_configuration_free` on the three executables | 1 each in darwin-arm64, 0 in both Linux ones; `dns_configuration_notify_key`, which c-ares used, is gone |
| MPL crate listing | Step 4 of the bump procedure, all three targets | `cssparser 0.36.0`, `cssparser-macros 0.6.1`, `dtoa-short 0.3.5`, `selectors 0.33.0` on each |
| Third-party notices and copyleft scan | `bun run licenses:bun <cache>` twice | 231 components, 210 trees, 566 matches, every one classified; 475 name a component, 558 state a version, and TinyCC's `README` is the only component match without one; no diff on the second run |
| Source bundle | `rebuild/fetch-sources.sh` from an empty directory, with the WebKit line removed to save disk | 181 files verified, 579 MB, 1 min 30 s |
| Relink | `RELINK.md` procedure A onto official Bun 1.5.0, 1.4.4, 1.4.3 and 1.4.2 | `--version`, `doctor` pass; each reports its own revision; `.text` identical to the official 1.5.0 binary |

Not repeated at 1.5.0: the rebuild with a modified JavaScriptCore (`RELINK.md` procedure B), the WebKit part of the
source bundle, the startup-code disassembly, the `libatomic.a` byte search and the seeded-drift checks. Their rows below
are from 1.4.2.

### Bun 1.4.2

Measured on 2026-10-17 on an x86_64 Arch Linux host (16 cores, 30 GB RAM), with `HOME`, `XDG_CONFIG_HOME` and
`XDG_STATE_HOME` pointed at throwaway directories for every efftui and Bun run.

| Claim | Command | Result |
| ----- | ------- | ------ |
| Texts are byte-for-byte upstream | `curl` each URL in `sources.json` (for a `.crate` or `.tgz` URL with a `#member`, that member of the archive), `sha256sum`, at `b53288b` | All 18 match the recorded sha256 and the shipped file; also identical to a sparse checkout at the pins |
| GCC texts are GCC 13.1.0's | `COPYING3`, `COPYING3.LIB` and `COPYING.RUNTIME` from gcc-mirror at `cc035c5d` (the `releases/gcc-13.1.0` tag) against the same files in `gcc-13.1.0.tar.xz` from ftp.gnu.org (sha256 `61d684f0...`) | Identical (`8ceb4b9e...`, `a853c2ff...`, `9d6b43ce...`); Ubuntu's `gcc-13_13.1.0.orig.tar.gz` (sha256 `42e25bb4...`, from its `.dsc`) holds that `gcc-13.1.0.tar.xz` byte for byte |
| Linux executables link GCC 13's runtime statically | `readelf -d` and `strings -a` on `bin/bun` of `@oven/bun-linux-x64-baseline@1.4.2` and `@oven/bun-linux-aarch64@1.4.2`; `scripts/build/flags.ts` and `scripts/bootstrap.sh` at `744846f8`; the amd64 `gcc-13-focal-debs` tarball of oven-sh/WebKit (sha256 `a2b3b6e1...`) | `NEEDED` is only `libc`, `ld-linux`, `libpthread`, `libdl`, `libm`; each carries `GCC: (Ubuntu 13.1.0-8ubuntu1~20.04.2) 13.1.0`; flags pass `-static-libstdc++ -static-libgcc` for linux-gnu; the sysroot's `libstdc++-13-dev` and `libgcc-13-dev` are `13.1.0-8ubuntu1~20.04.2` and hold `libstdc++.a`, `libgcc.a` and `libgcc_eh.a` |
| Linux executables link glibc 2.31's startup code | `readelf -h` and `objdump -d` / `llvm-objdump -d` at the entry point and `.init`/`.fini` of `bin/bun` in `@oven/bun-linux-x64-baseline@1.4.2` and `@oven/bun-linux-aarch64@1.4.2`; `libc6-dev_2.31-0ubuntu9.18` for amd64 and arm64 (sha256 `11029900...`, `a690787a...`, as listed in focal-updates' `Packages.gz`); Launchpad's publishing history of `glibc` in focal; each object's `.text` searched in the executables with its relocated bytes masked; glibc's sources at tag `glibc-2.31` (commit `9ea36862`) from sourceware against Ubuntu's `glibc_2.31.orig.tar.xz` | Both entry points are `Scrt1.o`'s `_start` (on x86_64 its 47 bytes, where `crt1.o` has 53; lld relaxes its GOT loads), passing `__libc_csu_init` and `__libc_csu_fini`; `libc_nonshared.a`'s `elf-init.oS` matches once in each executable, and on x86_64 so do `atexit.oS`, `at_quick_exit.oS` and `pthread_atfork.oS`; `.init` and `.fini` are `crti.o` plus `crtn.o`; aarch64's 8-byte `__read_tp.oS` does not occur; GCC 13's `crtbeginS.o` matches once in each. 2.31-0ubuntu9.18 was published to focal-updates on 2025-05-28 and is still current, so it was current at the Bun commit (2026-09-04). The objects have no `.comment`, so the executables carry no glibc ident. At the tag, `sysdeps/aarch64/start.S` (`1354965d...`) and `csu/init.c` have no linking exception; the x86_64 `start.S`, both `crti.S`/`crtn.S`, `csu/abi-note.S`, `elf-init.c` and the other `libc_nonshared.a` sources have it; the files and `COPYING.LIB` (`dc626520...`) are identical in Ubuntu's tarball, and no Ubuntu patch touches them |
| darwin-arm64 runtime libraries | `llvm-otool -L` on `bin/bun` of `@oven/bun-darwin-aarch64@1.4.2` | `/usr/lib/libicucore.A.dylib`, `libresolv.9.dylib`, `libc++.1.dylib`, `libSystem.B.dylib` |
| preact is embedded | `scripts/build/codegen.ts` at `744846f8`: `emitBunError` installs `packages/bun-error` and bundles `index.tsx`, which imports `preact`; `emitCompressedEmbeds` embeds `bun-error/index.js` | `packages/bun-error/bun.lock` pins `preact@10.27.2`; its MIT `LICENSE` is in `third-party/npm/preact-10.27.2/` |
| Crates match `Cargo.lock` | `sha256sum` of the four `.crate` files from static.crates.io | All four equal the `Cargo.lock` checksums |
| npm and GitHub executables are identical | Download `@oven/bun-<target>@1.4.2` and `bun-<target>.zip`, hash `bun` | Identical per target; digests in `sources.json` |
| Relink onto official Bun | `RELINK.md` procedure A with the official `bun-linux-x64-baseline` | `--version`, `doctor` pass; revision `1.4.2+744846f84`; `.text` identical to the official binary |
| Relink onto another Bun | Procedure A with Bun 1.4.3 | Revision `1.4.3+c6da4a4d3`; `--version`, `doctor` pass |
| Rebuild with modified JavaScriptCore | `rebuild/build.sh` with `jsc-marker.patch`, then procedure A | 15 min 19 s from empty directories; the relinked efftui prints `[native code; relinked JSC]` and passes `doctor` inside the toolchain image; details in `RELINK.md` |
| Source bundle | `rebuild/fetch-sources.sh <scratch>` from an empty directory | 3 min 47 s; 210 files (22 git tarballs, ICU, Node.js headers, domain-browser, GCC 13.1.0 and Ubuntu's gcc-13 packaging, Ubuntu's glibc 2.31 source and packaging, 181 crates), 2,339,794,662 bytes with `SHA256SUMS`, plus a 2,058,439,146-byte git cache; a rerun took 3 s and wrote the same `SHA256SUMS` |
| Source bundle is idempotent | The same command again; then with the Bun tarball, the Node.js headers and a crate deleted | 3.1 s with nothing to fetch; 17.7 s refetching, `SHA256SUMS` byte-identical (`git archive` output is deterministic) |
| Source bundle runs without `sha256sum` (macOS) | The second rerun above with a `PATH` that has `shasum` and no `sha256sum` | Same `SHA256SUMS`, byte for byte; a crate with one byte appended fails with `FAILED: crates/dtoa-short-0.3.5.crate does not match sha256 ...` on both paths |
| Nested paths survive packaging | Copy `licenses/` into a staged platform directory, add to `files`, `npm pack`; `tar` like `stage.ts` | Every file under `licenses/bun/` present in both, scripts executable (sizes in the row "Packaging with the whole tree") |
| MPL crate listing | Step 4 of the bump procedure at 1.4.2, x86_64 | `cssparser 0.36.0`, `cssparser-macros 0.6.1`, `dtoa-short 0.3.5`, `selectors 0.33.0` |
| Consistency test catches drift | Seed a changed text, a `packageManager` bump, an extra text, a dropped MPL crate, an LGPL component with no text, a changed `build.sh` pin; then a zeroed README digest, a changed README Bun commit or crate checksum, `bun-v1.4.3` or a changed zip sum in the `Dockerfile`, a changed `releaseSha256`, a changed `build.sh` WebKit commit or image tag, a git source dropped from `fetch-sources.sh`, a changed `buildSources` commit, a changed Node.js headers sum or MPL crate version in the script, and `bun-css` relicensed MIT | Each fails the matching test; all pass after revert |
| Bun's CSS parser is MPL-derived | `src/css/README.md` and `src/css/build-prefixes.js` at `744846f8`; normal-edge closure of `bun_runtime` in `cargo metadata` | The README states the derivation from Lightning CSS and Servo, `build-prefixes.js` has the MPL-2.0 header, and `bun_css`, `bun_css_jsc`, `bun_css_derive` link on all three targets |
| `libtcc1.c` ships on linux-x64 only | `grep -ac 'TCC runtime library'` on `bin/bun` of the three `@oven/bun-*@1.4.2` packages (sha256 `a83d2637...`, `616f267a...`, `35d20dd0...`) | 1 in linux-x64-baseline, 0 in linux-aarch64 and darwin-aarch64 |
| The GPL-2.0 text is the FSF's | `diff` of zstd's `COPYING` at `f8745da6` with `https://www.gnu.org/licenses/old-licenses/gpl-2.0.txt` | Same terms; differs only in the FSF address, the example names in the appendix and the final newline |
| domain-browser is pinned and embedded | sha512 of the registry tarball against `src/node-fallbacks/bun.lock`; `scripts/build/codegen.ts` and `src/node-fallbacks/build-fallbacks.ts` at `744846f8` | The digest matches the lockfile; release builds embed each polyfill bundle zstd-compressed |
| Copyleft scan | `bun run licenses:bun <empty cache>`, then again, at `b53288b` | 220 trees, 1,069 matches, every one classified; 1,051 record a stated version, and 562 of the 563 matches a component covers (all but TinyCC's `README`); 31 identifiers (16 permissive, 4 exceptions, 11 copyleft); 51 s cold, 9 s warm, no diff. Against `764334f` no match is lost and none changes its versions; the 105 new ones are c-ares' `dnsinfo.h`, its `.reuse/dep5` and `LICENSES/`, the MPL text's Affero GPL mention in three crates, a `GPL-v2` tag in mimalloc's Doxygen HTML (42 files each in the dependency and in WebKit's copy), SPDX lists in Bun's VS Code extension and tests, Bun's license file, libarchive's `tar.5`, libjpeg-turbo's Java docs, domain-browser's `package.json` and one encoded Wycheproof vector |
| Copyleft scan catches drift | Seed: a deleted rule, a rule naming an unknown component, a rule naming a component without the family (each regenerated), an unused rule, a dropped tree; `libtcc1` with no text; README rows for `libtcc1.c` or the CSS parser deleted, WebKit's MPL files removed from its row, TinyCC relabelled MIT | Each fails its matching test in `copyleft.test.ts` or `bun-licenses.test.ts`; the generator stops with `BunThirdParty.UnclassifiedCopyleft` on the deleted rule and writes nothing |
| Version, index and npm checks catch drift | Seed: `dwarf.h`'s LGPL match classified by TinyCC's rule (regenerated); react-refresh or brotli dropped from `third-party.json` and its directory; the generator reading only `src/node-fallbacks` (regenerated); the `AmbiguousSource` check disabled; the `GPLv2` abbreviations removed from the pattern (regenerated) | `dependency/tinycc:dwarf.h is LGPL 3.0-or-later but tinycc is LGPL-2.1`; the tree-to-component test fails on both drops; the npm test fails when preact is missing; both refusal tests fail; the zstd `lib/` rule goes unused |
| glibc, bare-MPL and ambiguity checks catch drift | Seed: `glibc-startup` dropped from `sources.json`, relabelled MIT, or its README row deleted; `MPL` as a word removed from the pattern (regenerated); the `binja_impl.c.h` rule deleted (regenerated); the repository half of the ambiguity check comparing pins only | The fetch and copyleft-component tests fail on the drop, the copyleft-component test on the relabel, the README-table test on the row; the five new MPL rules go unused; the generator stops with `BunThirdParty.UnclassifiedCopyleft` naming `binja_impl.c.h` and the recorded-classification test fails; "refuse one GitHub repository under two names at one commit" fails |
| Packaging with the whole tree | Copy `licenses/` into the staged `efftui-linux-x64` package, add it to `files`, `npm pack`; `tar -czf` like `stage.ts` plus `licenses` | `licenses/` tree `846e8f1`, with the Rust standard library: npm tarball 42,763,798 B (+248,840 B), archive 42,246,389 B (+255,920 B); all 357 files (2,236,256 B), nested, extract identical to the committed tree; `rebuild/*.sh` stay 755. At `b53288b` (tree `987633e`, 338 files) it was +240,746 B and +244,759 B |
| The Rust standard library is compiled in, at the toolchain's commit | `rustc -vV` in `efftui-bun-rebuild:1.4.2` with `RUSTUP_TOOLCHAIN=nightly-2026-07-20`; `readelf -p .comment` and `grep -ac RUST_MIN_STACK` on `bin/bun` of the three `@oven/bun-*@1.4.2` packages; `scripts/build/rust.ts` at `744846f8`; `cargo tree -p std --features panic-unwind -e normal` over the toolchain's vendored `library/` for each triple | `commit-hash: 9f36de775bc636c8e88c31a173c2bcb6995956a0`; both Linux idents read `rustc version 1.99.0-nightly (9f36de775 2026-07-19)`, darwin-arm64 has none; `RUST_MIN_STACK` occurs 1, 1 and 4 times; release builds pass `-Zbuild-std=core,alloc,std,proc_macro,panic_abort -Zbuild-std-features=panic-unwind,default`; the same closure on all three triples as the generator's: the in-tree crates, `compiler_builtins 0.1.160`, and hashbrown 0.17.1, libc 0.2.185, rustc-demangle 0.1.28 and cfg-if 1.0.4. No text shipped before matched Rust's `LICENSE-MIT`, `COPYRIGHT` or `compiler_builtins`' `LICENSE.txt` by sha256; Rust's `LICENSE-APACHE`, which names no holder, matched 15 crates' copies |
| Rust standard library scan | `bun run licenses:bun` from an empty cache, then again | 226 trees, 1,069 matches, 31 identifiers, as before; the three `rust/*` trees and the three new crates add no match; 70 s cold, 13 s warm, no diff |
| Toolchain image is pinned | `docker build --no-cache` of `rebuild/Dockerfile` | 3 min 9 s; CMake, Node.js, Bun zip and rustup-init checksums pass; same packages, tool binaries, rustup 1.29.1, Rust and LLVM 21.1.8 as the image the rebuild ran in |
| Apple's `dnsinfo.h` is compiled into darwin-arm64 only | c-ares at `c7a3138d`: the header, `.reuse/dep5`, `src/lib/thirdparty/apple/README.md` and `src/lib/ares_sysconfig_mac.c`; Bun's `scripts/build/deps/cares.ts` and `patches/cares/` at `744846f8`; `grep -c` for `dns_configuration_copy`, `dns_configuration_free` and `dns_configuration_notify_key` in the three official executables | The header says it is "subject to the Apple Public Source License Version 2.0" and `.reuse/dep5` assigns it `APSL-2.0`; it holds typedefs, macros and prototypes and no function body; `ares_sysconfig_mac.c`, which `cares.ts` compiles on every target, includes it under `#ifdef __APPLE__`; Bun's one c-ares patch touches only `ares_dns_parse.c`; each name occurs once in darwin-arm64 (`35d20dd0...`) and 0 times in linux-x64-baseline and linux-aarch64; c-ares' `LICENSES/APSL-2.0.txt` is `2d0c12ed...`, git blob `2d2d2cf9...`, as shipped |
| The closed-world check catches what the family list misses | Seeds in a scratch clone at `b53288b`, each regenerated: the APSL family and the `cares-dnsinfo` component removed; `ISC` dropped from `permissiveLicences`; brotli's classification set to `MIT AND Elastic-2.0`. During development, both allowlists empty | The generator stops with `BunThirdParty.UnknownLicence` naming only `dependency/cares:.reuse/dep5 APSL-2.0`; then the four ISC npm packages; then `third-party.json dependency brotli v1.1.0 Elastic-2.0`; with both lists empty it named the 16 permissive licenses and 4 exceptions of `copyleft-scan.json` and nothing else. Unregenerated, a dropped `ISC` or an extra `BSL-1.0` fails the allowlist test. `licences.test.ts` plants MIT, BSD-2-Clause, BSD-3-Clause, Apache-2.0 WITH LLVM-exception, ISC and Zlib tags and a MIT dep5, which pass, and Elastic-2.0 and `LicenseRef-Proprietary`, which stop it |
| The APSL component is guarded | Seeds at `b53288b`: the `dnsinfo.h` rule deleted (regenerated); the README license row or source row deleted | The generator stops with `BunThirdParty.UnclassifiedCopyleft` naming `dependency/cares:src/lib/thirdparty/apple/dnsinfo.h APSL` and the recorded-classification test fails; the license-table test fails; the source-pin test fails |
| No `libatomic.a` member is linked | `scripts/build/bun.ts` `systemLibs` and `scripts/build/config.ts` at `744846f8`; `libgcc-13-dev` from oven-sh/WebKit's `gcc-13-focal-{amd64,arm64}.tar.gz` (sha256 `a2b3b6e1...`, `be19db90...`), whose members are searched by `.text` section with relocated bytes masked in `bin/bun` of `@oven/bun-linux-x64-baseline@1.4.2` and `@oven/bun-linux-aarch64@1.4.2` | `-l:libatomic.a` is on every linux-gnu link; the 88 non-empty `.text` sections of 87 x86_64 members and 109 of 121 arm64 members: none matches, three x86_64 sections (3, 7 and 7 bytes) are too short to tell; `crtbeginS.o` matches once in each executable; the executables keep only dynamic symbols, and neither has an `__atomic_` or `libat_` one |
