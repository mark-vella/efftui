import { Array, Option, Order, Record, Result } from "effect"

import { licencesOf } from "./expression.ts"
import type { Classification, CopyleftFamily, CopyleftHit } from "./schema.ts"

type Family = {
  readonly phrases: Array.NonEmptyReadonlyArray<string>
  readonly ids: RegExp
  readonly names: RegExp
}

/**
 * The copyleft and source-availability licence families the scan looks for: the 26 weak, strong, network and maximal
 * families of Blue Oak Council's copyleft list (version 11), with the Non-Profit Open Software License under OSL, plus
 * the Artistic, Netscape Public, Sybase Open Watcom Public and Business Source licenses. `phrases` are the extended
 * regular expressions git grep matches case-insensitively: the licence's name and its distinctive abbreviation, or for
 * a three-letter abbreviation that also occurs in data and code (CPL, EPL, IPL, NPL, OSL, QPL, RPL, SPL) its SPDX form.
 * `ids` matches the family's SPDX identifiers, with the version as the first group, and `names` the licence's name
 * where `versionsIn` reads a version after it.
 */
export const copyleftFamilies = {
  GPL: {
    phrases: ["GNU General Public", "GPLv[1-3]", "GPL-[0-9]"],
    ids: /^GPL-(\d.*)$/i,
    names: /gnu general public licen[cs]e|\bgplv(?=\d)|\bgpl-(?=\d)/g
  },
  LGPL: {
    phrases: ["GNU Lesser General", "GNU Library General", "LGPLv[1-3]", "LGPL-[0-9]"],
    ids: /^LGPL-(\d.*)$/i,
    names: /(?:lesser|library) general public licen[cs]e|\blgplv(?=\d)|\blgpl-(?=\d)/g
  },
  AGPL: {
    phrases: ["Affero General", String.raw`\bAGPL`],
    ids: /^AGPL-(\d.*)$/i,
    names: /affero general public licen[cs]e|\bagplv(?=\d)|\bagpl-(?=\d)/g
  },
  MPL: {
    phrases: ["Mozilla Public", String.raw`mozilla\.org/MPL`, String.raw`\bMPL\b`],
    ids: /^MPL-(\d.*)$/i,
    names: /mozilla public licen[cs]e|mozilla\.org\/mpl\/|\bmpl[- ]?(?=\d)/g
  },
  Artistic: {
    phrases: ["Artistic License", String.raw`\bArtistic-[0-9]`],
    ids: /^Artistic-(\d.*)$/i,
    names: /artistic licen[cs]e|\bartistic-(?=\d)/g
  },
  EPL: {
    phrases: ["Eclipse Public", String.raw`\bEPL-[0-9]`, String.raw`\bEPLv[0-9]`],
    ids: /^EPL-(\d.*)$/i,
    names: /eclipse public licen[cs]e|\beplv?-?(?=\d)/g
  },
  CDDL: {
    phrases: ["Common Development and Distribution", String.raw`\bCDDL\b`],
    ids: /^CDDL-(\d.*)$/i,
    names: /common development and distribution licen[cs]e|\bcddl-(?=\d)/g
  },
  CPL: {
    phrases: ["Common Public License", String.raw`\bCPL-[0-9]`],
    ids: /^CPL-(\d.*)$/i,
    names: /common public licen[cs]e|\bcpl-(?=\d)/g
  },
  CPAL: {
    phrases: ["Common Public Attribution", String.raw`\bCPAL\b`],
    ids: /^CPAL-(\d.*)$/i,
    names: /common public attribution licen[cs]e|\bcpal-(?=\d)/g
  },
  APSL: {
    phrases: ["Apple Public Source", String.raw`\bAPSL\b`],
    ids: /^APSL-(\d.*)$/i,
    names: /apple public source licen[cs]e|\bapsl[- ]?(?=\d)/g
  },
  OSL: {
    phrases: ["Open Software License", String.raw`\bN?P?OSL-[0-9]`],
    ids: /^N?P?OSL-(\d.*)$/i,
    names: /open software licen[cs]e|\bn?p?osl-(?=\d)/g
  },
  RPL: {
    phrases: ["Reciprocal Public License", String.raw`\bRPL-[0-9]`],
    ids: /^RPL-(\d.*)$/i,
    names: /reciprocal public licen[cs]e|\brpl-(?=\d)/g
  },
  RPSL: {
    phrases: ["RealNetworks Public Source", String.raw`\bRPSL\b`],
    ids: /^RPSL-(\d.*)$/i,
    names: /realnetworks public source licen[cs]e|\brpsl-(?=\d)/g
  },
  SSPL: {
    phrases: ["Server Side Public", String.raw`\bSSPL\b`],
    ids: /^SSPL-(\d.*)$/i,
    names: /server side public licen[cs]e|\bsspl-(?=\d)/g
  },
  EUPL: {
    phrases: ["European Union Public", String.raw`\bEUPL\b`],
    ids: /^EUPL-(\d.*)$/i,
    names: /european union public licen[cs]e|\beupl[- ]?v?(?=\d)/g
  },
  "MS-RL": {
    phrases: ["Microsoft Reciprocal", String.raw`\bMS-RL\b`],
    ids: /^MS-RL()$/i,
    names: /microsoft reciprocal licen[cs]e|\bms-rl\b/g
  },
  NPL: {
    phrases: ["Netscape Public", String.raw`\bNPL-[0-9]`],
    ids: /^NPL-(\d.*)$/i,
    names: /netscape public licen[cs]e|\bnpl-(?=\d)/g
  },
  QPL: {
    phrases: ["Q Public License", String.raw`\bQPL-[0-9]`],
    ids: /^QPL-(\d.*)$/i,
    names: /q public licen[cs]e|\bqpl-(?=\d)/g
  },
  Sleepycat: { phrases: ["Sleepycat"], ids: /^Sleepycat()$/i, names: /sleepycat licen[cs]e/g },
  Watcom: {
    phrases: ["Open Watcom Public", String.raw`\bWatcom-[0-9]`],
    ids: /^Watcom-(\d.*)$/i,
    names: /open watcom public licen[cs]e|\bwatcom-(?=\d)/g
  },
  CeCILL: { phrases: [String.raw`\bCeCILL`], ids: /^CECILL-(\d.*|C)$/i, names: /\bcecill[- ]?v?(?=\d)/g },
  BUSL: {
    phrases: ["Business Source License", String.raw`\bBUSL\b`],
    ids: /^BUSL-(\d.*)$/i,
    names: /business source licen[cs]e|\bbusl-(?=\d)/g
  },
  ErlPL: {
    phrases: ["Erlang Public", String.raw`\bErlPL`],
    ids: /^ErlPL-(\d.*)$/i,
    names: /erlang public licen[cs]e|\berlpl-(?=\d)/g
  },
  IPL: {
    phrases: ["IBM Public License", String.raw`\bIPL-[0-9]`],
    ids: /^IPL-(\d.*)$/i,
    names: /ibm public licen[cs]e|\bipl-(?=\d)/g
  },
  SPL: {
    phrases: ["Sun Public License", String.raw`\bSPL-[0-9]`],
    ids: /^SPL-(\d.*)$/i,
    names: /sun public licen[cs]e|\bspl-(?=\d)/g
  },
  CAL: {
    phrases: ["Cryptographic Autonomy", String.raw`\bCAL-[0-9]`],
    ids: /^CAL-(\d.*)$/i,
    names: /cryptographic autonomy licen[cs]e|\bcal-(?=\d)/g
  },
  Parity: {
    phrases: ["Parity Public", String.raw`\bParity-[0-9]`],
    ids: /^Parity-(\d.*)$/i,
    names: /parity public licen[cs]e|\bparity-(?=\d)/g
  },
  "BSD-Protection": {
    phrases: ["BSD Protection License", String.raw`\bBSD-Protection`],
    ids: /^BSD-Protection()$/i,
    names: /bsd protection licen[cs]e/g
  },
  "copyleft-next": {
    phrases: ["copyleft-next"],
    ids: /^copyleft-next-(\d.*)$/i,
    names: /copyleft-next[- ]?(?=\d)/g
  }
} satisfies { readonly [F in CopyleftFamily]: Family }

const families = Record.toEntries(copyleftFamilies)

const spdxTagName = String.raw`SPDX-License-Identifier\s*[:=]`

const spdxTag = `${spdxTagName}.*`

/** The expression of an SPDX tag that `copyleftPattern` matched, in a source file or REUSE.toml. */
export const spdxTagExpression = new RegExp(`^${spdxTagName}\\s*(.*)$`, "i")

const phrases = Array.join(
  Array.flatMap(families, ([, family]) => family.phrases),
  "|"
)

const phrasePattern = new RegExp(phrases, "gi")

/** Every phrase of every family, and SPDX tags, as one extended regular expression for `git grep -i -o`. */
export const copyleftPattern = `${phrases}|${spdxTag}`

const phraseFamilies = Array.map(
  families,
  ([name, family]) => [new RegExp(`^(?:${Array.join(family.phrases, "|")})$`, "i"), name] as const
)

/** The family of a licence phrase `copyleftPattern` matched; none for an SPDX tag. */
export const familiesOfPhrase = (phrase: string): ReadonlyArray<CopyleftFamily> =>
  Array.filterMap(phraseFamilies, ([pattern, family]) =>
    pattern.test(phrase) ? Result.succeed(family) : Result.failVoid
  )

/** The families of every licence phrase in `text`, read as `git grep -o` would without the SPDX tag alternative. */
export const familiesInText = (text: string) =>
  Array.dedupe(Array.flatMap(Array.fromIterable(text.matchAll(phrasePattern)), ([phrase]) => familiesOfPhrase(phrase)))

/** The copyleft family of one SPDX licence identifier, such as `GPL` for `GPL-2.0-or-later`. */
export const familyOfLicence = (id: string): Option.Option<CopyleftFamily> =>
  Option.map(
    Array.findFirst(families, ([, family]) => family.ids.test(id)),
    ([name]) => name
  )

/** The copyleft families an SPDX expression names, such as `GPL` for `GPL-2.0-or-later WITH GCC-exception-2.0`. */
export const familiesOfLicence = (expression: string) =>
  Array.dedupe(Array.flatMap(licencesOf(expression), (id) => Option.toArray(familyOfLicence(id))))

const prose = (text: string) =>
  text
    .replaceAll(/^[ \t]*(?:\/\/+|\/\*+|\*+\/?|#+|;+|--|dnl\b|%+|!+)?/gm, "")
    .replaceAll(/\s+/g, " ")
    .toLowerCase()

/**
 * The versions of `family` that `text` states next to the licence's name, such as `2.0-or-later` for "the GNU Lesser
 * General Public License ... either version 2 of the License, or (at your option) any later version". Empty when the
 * file names the licence without a version.
 */
export const versionsIn = (text: string, family: CopyleftFamily): ReadonlyArray<string> => {
  const normalized = prose(text)

  const versions = Array.flatMap(Array.fromIterable(normalized.matchAll(copyleftFamilies[family].names)), (name) => {
    const window = normalized.slice(name.index + name[0].length, name.index + name[0].length + 160)
    const sentence = window.slice(0, window.search(/\.\s+(?!\d)|$/))
    const stated = /^(\d+(?:\.\d+)?)|\b(?:version|v\.?)\s?(\d+(?:\.\d+)?)/.exec(sentence)

    if (stated === null) {
      return []
    }

    const number = stated[1] ?? stated[2] ?? ""
    const rest = sentence.slice(stated.index + stated[0].length)
    const later = /^(?:\+|-or-later|[^.]{0,60}?(?:any later version|or later))/.test(rest)

    return [`${number.includes(".") ? number : `${number}.0`}${later ? "-or-later" : ""}`]
  })

  return Array.sort(Array.dedupe(versions), Order.String)
}

const offeredVersions = (expression: string, family: CopyleftFamily) =>
  Array.flatMap(licencesOf(expression), (id) =>
    Option.toArray(
      Option.map(Option.fromNullishOr(copyleftFamilies[family].ids.exec(id)), (match) =>
        (match[1] ?? "").replace(/(-or-later|-only|\+)$/, "")
      )
    )
  )

/**
 * Whether an SPDX expression offers a text for `version` of `family`: the same version, or for an `-or-later` version
 * any later one. `2.0-or-later` of LGPL is covered by `LGPL-2.1`; `3.0-or-later` is not.
 */
export const coversVersion = (expression: string, family: CopyleftFamily, version: string) => {
  const later = version.endsWith("-or-later")
  const stated = later ? version.slice(0, -"-or-later".length) : version

  return Array.some(
    offeredVersions(expression, family),
    (offered) => offered === stated || (later && Number(offered) > Number(stated))
  )
}

export type Rule = {
  readonly trees: Array.NonEmptyReadonlyArray<string>
  readonly families: Array.NonEmptyReadonlyArray<CopyleftFamily>
  readonly paths: Array.NonEmptyReadonlyArray<string>
  readonly except: ReadonlyArray<string>
  readonly classification: Classification
}

type Reason = Extract<Classification, { kind: "excluded" }>["reason"]

const covered = (
  tree: string,
  ruleFamilies: Array.NonEmptyReadonlyArray<CopyleftFamily>,
  paths: Array.NonEmptyReadonlyArray<string>,
  component: string,
  except: ReadonlyArray<string> = []
): Rule => ({ trees: [tree], families: ruleFamilies, paths, except, classification: { kind: "component", component } })

const excluded = (
  trees: Array.NonEmptyReadonlyArray<string>,
  ruleFamilies: Array.NonEmptyReadonlyArray<CopyleftFamily>,
  paths: Array.NonEmptyReadonlyArray<string>,
  reason: Reason,
  detail: string
): Rule => ({ trees, families: ruleFamilies, paths, except: [], classification: { kind: "excluded", reason, detail } })

const dateMath = [
  "Source/JavaScriptCore/runtime/JSDateMath.cpp",
  "Source/JavaScriptCore/runtime/JSDateMath.h",
  "Source/WTF/wtf/DateMath.cpp",
  "Source/WTF/wtf/DateMath.h"
] as const

const mplCrates = ["cssparser@0.36.0", "cssparser-macros@0.6.1", "dtoa-short@0.3.5", "selectors@0.33.0"] as const

/**
 * Every copyleft match in the scanned trees at the pinned Bun release, classified. A match takes the rule that lists
 * its tree and family and has a path glob matching its path; exactly one rule must apply.
 */
export const copyleftRules: ReadonlyArray<Rule> = [
  covered("bun", ["LGPL"], ["src/jsc/bindings/**"], "bun"),
  covered("bun", ["MPL"], ["src/css/**"], "bun-css"),
  covered("bun", ["MPL"], ["packages/bun-usockets/certdata.txt"], "mozilla-root-certificates"),
  covered("bun", ["GPL"], ["src/runtime/ffi/libtcc1.c"], "libtcc1"),
  excluded(
    ["bun"],
    ["LGPL"],
    ["src/codegen/create_hash_table"],
    "build-or-test",
    "Perl script that scripts/build/codegen.ts runs at build time to generate lookup tables"
  ),
  excluded(
    ["bun"],
    ["GPL", "MPL", "SSPL"],
    ["test/**"],
    "build-or-test",
    "Bun's test suite; the CSS tests quote the MPL-2.0 header and the package manager's tests use GPL-3.0 and SSPL-1.0 as sample package licences"
  ),
  excluded(
    ["bun"],
    ["GPL"],
    ["LICENSE.md", "docs/project/license.mdx"],
    "mention",
    "Bun's license table says zstd is 'dual-licensed under the BSD License or GPLv2 license'"
  ),
  excluded(
    ["bun"],
    ["LGPL"],
    ["LICENSE.md", "docs/project/license.mdx"],
    "mention",
    "Bun's license file says JavaScriptCore and WebKit are 'LGPL-2 licensed', the code the webkit and bun components cover"
  ),
  excluded(
    ["bun"],
    ["CDDL", "EPL", "LGPL"],
    ["packages/bun-vscode/assets/package.json"],
    "not-compiled",
    "A list of SPDX identifiers in the JSON schema of Bun's VS Code extension, which is not part of the runtime"
  ),
  covered("webkit", ["LGPL"], ["Source/JavaScriptCore/**", "Source/WTF/**"], "webkit"),
  covered(
    "webkit",
    ["MPL"],
    ["Source/WTF/wtf/text/StringBuilderJSON.*", "Source/WTF/wtf/text/EscapedFormsForJSON.h"],
    "webkit"
  ),
  excluded(
    ["webkit"],
    ["GPL", "MPL"],
    dateMath,
    "elected-alternative",
    "Tri-licensed LGPL-2.1-or-later, MPL-1.1 or GPL-2.0; efftui relies on LGPL-2.1-or-later, the webkit component"
  ),
  excluded(
    ["webkit"],
    ["GPL"],
    ["Source/JavaScriptCore/COPYING.LIB"],
    "licence-text",
    "The LGPL-2.0 text, which refers to the GPL; shipped as texts/webkit/JavaScriptCore/COPYING.LIB"
  ),
  excluded(
    ["webkit"],
    ["GPL"],
    ["Source/WTF/LICENSE-LLVM.txt", "Source/WTF/LICENSE-dragonbox.txt"],
    "licence-text",
    "Apache-2.0 with the LLVM exception, which mentions the GPLv2; shipped as texts/webkit/WTF/"
  ),
  excluded(
    ["webkit"],
    ["GPL"],
    ["Source/WTF/wtf/text/Base64.cpp"],
    "mention",
    "An LGPL-2.0-or-later header whose warranty disclaimer says 'See the GNU General Public License'"
  ),
  excluded(
    ["webkit"],
    ["GPL"],
    ["Source/bmalloc/bmalloc/valgrind.h"],
    "mention",
    "Its BSD-style licence 'applies to this one file (valgrind.h) only'; the GPL sentence describes the rest of Valgrind"
  ),
  excluded(
    ["webkit"],
    ["GPL"],
    ["Source/bmalloc/mimalloc/mimalloc/docs/**"],
    "not-compiled",
    "mimalloc's Doxygen HTML, whose scripts carry a '@license magnet:...gpl-2.0.txt GPL-v2' tag; Source/bmalloc/mimalloc/CMakeLists.txt builds mimalloc's own object library from its src/"
  ),
  excluded(
    ["webkit"],
    ["MPL"],
    ["Source/JavaScriptCore/disassembler/ARM64/binja_impl.c.h"],
    "not-compiled",
    "Two functions marked 'Mozilla MPL' from iometa's a64.c in the ARM64 disassembler, which Binja.c includes only under ENABLE(ARM64_DISASSEMBLER); Source/WTF/wtf/PlatformEnable.h sets that to 0 unless BUN_ENABLE_JIT_DISASSEMBLER, which defaults to ASSERT_ENABLED, off in release builds"
  ),
  covered("dependency/tinycc", ["LGPL"], ["**"], "tinycc", ["dwarf.h"]),
  covered("dependency/tinycc", ["LGPL", "GPL"], ["dwarf.h"], "elfutils-dwarf-h"),
  excluded(
    ["dependency/tinycc"],
    ["GPL"],
    ["COPYING"],
    "licence-text",
    "The LGPL-2.1 text, which refers to the GPL; shipped as texts/tinycc/COPYING"
  ),
  excluded(
    ["dependency/tinycc"],
    ["GPL"],
    ["il-opcodes.h", "lib/**", "tcctools.c"],
    "not-compiled",
    "scripts/build/deps/tinycc.ts compiles libtcc.c, tccpp.c, tccgen.c, tccdbg.c, tccelf.c, tccasm.c, tccrun.c, the target's *-gen.c, *-link.c and *-asm.c, and tccmacho.c on macOS; only il-gen.c includes il-opcodes.h, only tcc.c includes tcctools.c, and lib/ is not built (TCC_LIBTCC1 is empty)"
  ),
  excluded(
    ["dependency/tinycc"],
    ["GPL"],
    ["texi2pod.pl"],
    "build-or-test",
    "Generates TinyCC's manual page; not compiled"
  ),
  excluded(
    ["dependency/zstd"],
    ["GPL", "LGPL"],
    ["COPYING"],
    "licence-text",
    "zstd's GPL-2.0 text; zstd is BSD-3-Clause OR GPL-2.0-only and efftui relies on BSD-3-Clause"
  ),
  excluded(
    ["dependency/zstd"],
    ["GPL"],
    ["tests/**"],
    "build-or-test",
    "zstd's tests; scripts/build/deps/zstd.ts compiles only lib/"
  ),
  excluded(
    ["dependency/zstd"],
    ["GPL"],
    ["contrib/**"],
    "not-compiled",
    "zstd's contributed code, including its Linux kernel port; scripts/build/deps/zstd.ts compiles only lib/"
  ),
  excluded(
    ["dependency/zstd"],
    ["GPL"],
    ["lib/**"],
    "elected-alternative",
    "zstd's library sources, 'licensed under both the BSD-style license ... and the GPLv2'; efftui relies on BSD-3-Clause"
  ),
  excluded(
    ["dependency/zstd"],
    ["GPL"],
    ["CHANGELOG", "Makefile", "README.md", "build/**", "doc/**", "examples/**", "programs/**", "zlibWrapper/**"],
    "not-compiled",
    "zstd's command-line program, examples, zlib wrapper, build files and documentation; scripts/build/deps/zstd.ts compiles only lib/"
  ),
  excluded(
    ["dependency/zstd"],
    ["MPL"],
    ["programs/fileio.c"],
    "not-compiled",
    "The file suffix '.mpl' in zstd's command-line program's list of compressed formats, not a licence; scripts/build/deps/zstd.ts compiles only lib/"
  ),
  excluded(
    ["dependency/zlib"],
    ["GPL"],
    ["FAQ.zlib"],
    "mention",
    "The FAQ says contrib/match.asm is GPL; scripts/build/deps/zlib.ts does not compile contrib/"
  ),
  covered("dependency/cares", ["APSL"], ["src/lib/thirdparty/apple/dnsinfo.h"], "cares-dnsinfo"),
  excluded(
    ["dependency/cares"],
    ["AGPL", "APSL", "GPL", "LGPL"],
    ["LICENSES/**"],
    "licence-text",
    "REUSE texts that .reuse/dep5 assigns: GPL-3.0-or-later (which names the GNU Affero GPL) and LGPL-2.1-or-later to autoconf macros in m4/, APSL-2.0 to src/lib/thirdparty/apple/dnsinfo.h, the cares-dnsinfo component, whose text ships as texts/apsl-2.0/APSL-2.0.txt"
  ),
  excluded(
    ["dependency/cares"],
    ["APSL", "GPL", "LGPL"],
    [".reuse/dep5"],
    "mention",
    "REUSE metadata naming each file's licence: GPL-3.0-or-later and LGPL-2.1-or-later for autoconf macros in m4/, APSL-2.0 for dnsinfo.h; each of those files has its own match"
  ),
  excluded(
    ["dependency/cares"],
    ["GPL", "LGPL"],
    ["m4/**"],
    "build-or-test",
    "Autoconf macros; scripts/build/deps/cares.ts compiles only src/lib/*.c"
  ),
  excluded(
    ["dependency/libarchive"],
    ["GPL"],
    ["build/**"],
    "build-or-test",
    "Autoconf macros and a CI script; scripts/build/deps/libarchive.ts compiles only libarchive/*.c"
  ),
  excluded(
    ["dependency/libarchive"],
    ["MPL"],
    ["libarchive/test/**"],
    "build-or-test",
    "uuencoded test archives in which the letters 'MPL' occur in the encoded data; scripts/build/deps/libarchive.ts compiles only libarchive/*.c"
  ),
  excluded(
    ["dependency/libarchive"],
    ["CDDL"],
    ["libarchive/tar.5"],
    "not-compiled",
    "The tar(5) manual page, which calls Sun's star 'another open-source (CDDL) archiver'; scripts/build/deps/libarchive.ts compiles only libarchive/*.c"
  ),
  excluded(
    ["dependency/mimalloc"],
    ["GPL"],
    ["docs/**"],
    "not-compiled",
    "mimalloc's Doxygen HTML, whose scripts carry a '@license magnet:...gpl-2.0.txt GPL-v2' tag; scripts/build/deps/mimalloc.ts compiles only src/static.c"
  ),
  excluded(
    ["dependency/boringssl"],
    ["GPL", "MPL"],
    ["third_party/wycheproof_testvectors/**"],
    "build-or-test",
    "Wycheproof test vectors, where 'MPl' and 'GpLV1' are parts of encoded test data; scripts/build/deps/boringssl.ts compiles the gen/sources.json library sources"
  ),
  excluded(
    ["dependency/libwebp"],
    ["GPL"],
    ["m4/**"],
    "build-or-test",
    "An autoconf macro; scripts/build/deps/libwebp.ts compiles a fixed list of C files"
  ),
  excluded(
    ["dependency/libjpeg-turbo"],
    ["AGPL", "GPL", "LGPL"],
    ["java/**"],
    "not-compiled",
    "Documentation of the Java binding; scripts/build/deps/libjpeg-turbo.ts compiles src/, simd/ and jbun_stubs.c"
  ),
  excluded(
    ["icu"],
    ["GPL"],
    ["icu/LICENSE"],
    "licence-text",
    "ICU's licence file quotes the GPL terms, with the Autoconf exception, of its autoconf files"
  ),
  excluded(
    ["icu"],
    ["GPL"],
    ["icu/source/aclocal.m4", "icu/source/config.guess", "icu/source/config.sub"],
    "build-or-test",
    "Autoconf files of ICU's configure script; not compiled"
  ),
  ...Array.map(mplCrates, (crate) => covered(`crate/${crate}`, ["MPL"], ["**"], crate.slice(0, crate.indexOf("@")))),
  excluded(
    ["crate/servo_arc@0.4.3"],
    ["MPL"],
    ["README.md"],
    "mention",
    "Stylo's repository README, which says 'Stylo is licensed under MPL 2.0'; the servo_arc crate is MIT OR Apache-2.0 (its Cargo.toml) and lib.rs carries that header"
  ),
  excluded(
    ["crate/linux-raw-sys@0.4.15", "crate/rustix@0.38.44"],
    ["GPL"],
    ["LICENSE-Apache-2.0_WITH_LLVM-exception"],
    "licence-text",
    "Apache-2.0 with the LLVM exception, which mentions the GPLv2; shipped in third-party/crate/"
  ),
  excluded(
    ["crate/cssparser@0.36.0", "crate/cssparser-macros@0.6.1", "crate/dtoa-short@0.3.5"],
    ["AGPL", "GPL"],
    ["LICENSE"],
    "licence-text",
    "The MPL-2.0 text, which names the GNU GPL and Affero GPL among its Secondary Licenses; shipped as texts/mpl-2.0/LICENSE"
  ),
  covered("npm/domain-browser@4.23.0", ["Artistic"], ["**"], "domain-browser")
]

const matches = (patterns: ReadonlyArray<string>, path: string) =>
  Array.some(patterns, (pattern) => new Bun.Glob(pattern).match(path))

/** The rules that classify `hit` in `tree`. */
export const rulesFor = (tree: string, hit: CopyleftHit) =>
  Array.filter(
    copyleftRules,
    (rule) =>
      Array.contains(rule.trees, tree) &&
      Array.contains(rule.families, hit.family) &&
      matches(rule.paths, hit.path) &&
      !matches(rule.except, hit.path)
  )
