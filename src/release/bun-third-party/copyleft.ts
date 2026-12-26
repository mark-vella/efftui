import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Result from "effect/Result"

import { licencesOf } from "./expression.ts"
import type * as ThirdPartySchema from "./schema.ts"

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
    names: /gnu general public licen[cs]e|\bgplv(?=\d)|\bgpl-(?=\d)/g,
  },
  LGPL: {
    phrases: ["GNU Lesser General", "GNU Library General", "LGPLv[1-3]", "LGPL-[0-9]"],
    ids: /^LGPL-(\d.*)$/i,
    names: /(?:lesser|library) general public licen[cs]e|\blgplv(?=\d)|\blgpl-(?=\d)/g,
  },
  AGPL: {
    phrases: ["Affero General", String.raw`\bAGPL`],
    ids: /^AGPL-(\d.*)$/i,
    names: /affero general public licen[cs]e|\bagplv(?=\d)|\bagpl-(?=\d)/g,
  },
  MPL: {
    phrases: ["Mozilla Public", String.raw`mozilla\.org/MPL`, String.raw`\bMPL\b`],
    ids: /^MPL-(\d.*)$/i,
    names: /mozilla public licen[cs]e|mozilla\.org\/mpl\/|\bmpl[- ]?(?=\d)/g,
  },
  Artistic: {
    phrases: ["Artistic License", String.raw`\bArtistic-[0-9]`],
    ids: /^Artistic-(\d.*)$/i,
    names: /artistic licen[cs]e|\bartistic-(?=\d)/g,
  },
  EPL: {
    phrases: ["Eclipse Public", String.raw`\bEPL-[0-9]`, String.raw`\bEPLv[0-9]`],
    ids: /^EPL-(\d.*)$/i,
    names: /eclipse public licen[cs]e|\beplv?-?(?=\d)/g,
  },
  CDDL: {
    phrases: ["Common Development and Distribution", String.raw`\bCDDL\b`],
    ids: /^CDDL-(\d.*)$/i,
    names: /common development and distribution licen[cs]e|\bcddl-(?=\d)/g,
  },
  CPL: {
    phrases: ["Common Public License", String.raw`\bCPL-[0-9]`],
    ids: /^CPL-(\d.*)$/i,
    names: /common public licen[cs]e|\bcpl-(?=\d)/g,
  },
  CPAL: {
    phrases: ["Common Public Attribution", String.raw`\bCPAL\b`],
    ids: /^CPAL-(\d.*)$/i,
    names: /common public attribution licen[cs]e|\bcpal-(?=\d)/g,
  },
  APSL: {
    phrases: ["Apple Public Source", String.raw`\bAPSL\b`],
    ids: /^APSL-(\d.*)$/i,
    names: /apple public source licen[cs]e|\bapsl[- ]?(?=\d)/g,
  },
  OSL: {
    phrases: ["Open Software License", String.raw`\bN?P?OSL-[0-9]`],
    ids: /^N?P?OSL-(\d.*)$/i,
    names: /open software licen[cs]e|\bn?p?osl-(?=\d)/g,
  },
  RPL: {
    phrases: ["Reciprocal Public License", String.raw`\bRPL-[0-9]`],
    ids: /^RPL-(\d.*)$/i,
    names: /reciprocal public licen[cs]e|\brpl-(?=\d)/g,
  },
  RPSL: {
    phrases: ["RealNetworks Public Source", String.raw`\bRPSL\b`],
    ids: /^RPSL-(\d.*)$/i,
    names: /realnetworks public source licen[cs]e|\brpsl-(?=\d)/g,
  },
  SSPL: {
    phrases: ["Server Side Public", String.raw`\bSSPL\b`],
    ids: /^SSPL-(\d.*)$/i,
    names: /server side public licen[cs]e|\bsspl-(?=\d)/g,
  },
  EUPL: {
    phrases: ["European Union Public", String.raw`\bEUPL\b`],
    ids: /^EUPL-(\d.*)$/i,
    names: /european union public licen[cs]e|\beupl[- ]?v?(?=\d)/g,
  },
  "MS-RL": {
    phrases: ["Microsoft Reciprocal", String.raw`\bMS-RL\b`],
    ids: /^MS-RL()$/i,
    names: /microsoft reciprocal licen[cs]e|\bms-rl\b/g,
  },
  NPL: {
    phrases: ["Netscape Public", String.raw`\bNPL-[0-9]`],
    ids: /^NPL-(\d.*)$/i,
    names: /netscape public licen[cs]e|\bnpl-(?=\d)/g,
  },
  QPL: {
    phrases: ["Q Public License", String.raw`\bQPL-[0-9]`],
    ids: /^QPL-(\d.*)$/i,
    names: /q public licen[cs]e|\bqpl-(?=\d)/g,
  },
  Sleepycat: { phrases: ["Sleepycat"], ids: /^Sleepycat()$/i, names: /sleepycat licen[cs]e/g },
  Watcom: {
    phrases: ["Open Watcom Public", String.raw`\bWatcom-[0-9]`],
    ids: /^Watcom-(\d.*)$/i,
    names: /open watcom public licen[cs]e|\bwatcom-(?=\d)/g,
  },
  CeCILL: { phrases: [String.raw`\bCeCILL`], ids: /^CECILL-(\d.*|C)$/i, names: /\bcecill[- ]?v?(?=\d)/g },
  BUSL: {
    phrases: ["Business Source License", String.raw`\bBUSL\b`],
    ids: /^BUSL-(\d.*)$/i,
    names: /business source licen[cs]e|\bbusl-(?=\d)/g,
  },
  ErlPL: {
    phrases: ["Erlang Public", String.raw`\bErlPL`],
    ids: /^ErlPL-(\d.*)$/i,
    names: /erlang public licen[cs]e|\berlpl-(?=\d)/g,
  },
  IPL: {
    phrases: ["IBM Public License", String.raw`\bIPL-[0-9]`],
    ids: /^IPL-(\d.*)$/i,
    names: /ibm public licen[cs]e|\bipl-(?=\d)/g,
  },
  SPL: {
    phrases: ["Sun Public License", String.raw`\bSPL-[0-9]`],
    ids: /^SPL-(\d.*)$/i,
    names: /sun public licen[cs]e|\bspl-(?=\d)/g,
  },
  CAL: {
    phrases: ["Cryptographic Autonomy", String.raw`\bCAL-[0-9]`],
    ids: /^CAL-(\d.*)$/i,
    names: /cryptographic autonomy licen[cs]e|\bcal-(?=\d)/g,
  },
  Parity: {
    phrases: ["Parity Public", String.raw`\bParity-[0-9]`],
    ids: /^Parity-(\d.*)$/i,
    names: /parity public licen[cs]e|\bparity-(?=\d)/g,
  },
  "BSD-Protection": {
    phrases: ["BSD Protection License", String.raw`\bBSD-Protection`],
    ids: /^BSD-Protection()$/i,
    names: /bsd protection licen[cs]e/g,
  },
  "copyleft-next": {
    phrases: ["copyleft-next"],
    ids: /^copyleft-next-(\d.*)$/i,
    names: /copyleft-next[- ]?(?=\d)/g,
  },
} satisfies { readonly [F in ThirdPartySchema.CopyleftFamily]: Family }

const families = Record.toEntries(copyleftFamilies)

const spdxTagName = String.raw`SPDX-License-Identifier\s*[:=]`

const spdxTag = `${spdxTagName}.*`

/** The expression of an SPDX tag that `copyleftPattern` matched, in a source file or REUSE.toml. */
export const spdxTagExpression = new RegExp(`^${spdxTagName}\\s*(.*)$`, "i")

const phrases = Function.pipe(
  families,
  Array.flatMap(([, family]) => family.phrases),
  Array.join("|"),
)

const phrasePattern = new RegExp(phrases, "gi")

/** Every phrase of every family, and SPDX tags, as one extended regular expression for `git grep -i -o`. */
export const copyleftPattern = `${phrases}|${spdxTag}`

const phraseFamilies = Array.map(
  families,
  ([name, family]) => [new RegExp(`^(?:${Array.join(family.phrases, "|")})$`, "i"), name] as const,
)

/** The family of a licence phrase `copyleftPattern` matched; none for an SPDX tag. */
export const familiesOfPhrase = (phrase: string): ReadonlyArray<ThirdPartySchema.CopyleftFamily> =>
  Array.filterMap(phraseFamilies, ([pattern, family]) =>
    pattern.test(phrase) ? Result.succeed(family) : Result.failVoid,
  )

/** The families of every licence phrase in `text`, read as `git grep -o` would without the SPDX tag alternative. */
export const familiesInText = (text: string) =>
  Function.pipe(
    Array.fromIterable(text.matchAll(phrasePattern)),
    Array.flatMap(([phrase]) => familiesOfPhrase(phrase)),
    Array.dedupe,
  )

/** The copyleft family of one SPDX licence identifier, such as `GPL` for `GPL-2.0-or-later`. */
export const familyOfLicence = (id: string): Option.Option<ThirdPartySchema.CopyleftFamily> =>
  Array.findFirst(families, ([, family]) => family.ids.test(id)).pipe(Option.map(([name]) => name))

/** The copyleft families an SPDX expression names, such as `GPL` for `GPL-2.0-or-later WITH GCC-exception-2.0`. */
export const familiesOfLicence = (expression: string) =>
  Function.pipe(licencesOf(expression), Array.map(familyOfLicence), Array.getSomes, Array.dedupe)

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
export const versionsIn: {
  (family: ThirdPartySchema.CopyleftFamily): (text: string) => ReadonlyArray<string>
  (text: string, family: ThirdPartySchema.CopyleftFamily): ReadonlyArray<string>
} = Function.dual(2, (text: string, family: ThirdPartySchema.CopyleftFamily): ReadonlyArray<string> => {
  const normalized = prose(text)

  const versions = Array.filterMap(Array.fromIterable(normalized.matchAll(copyleftFamilies[family].names)), (name) => {
    const window = normalized.slice(name.index + name[0].length, name.index + name[0].length + 160)
    const sentence = window.slice(0, window.search(/\.\s+(?!\d)|$/))
    const stated = /^(\d+(?:\.\d+)?)|\b(?:version|v\.?)\s?(\d+(?:\.\d+)?)/.exec(sentence)

    if (stated === null) {
      return Result.failVoid
    }

    const number = stated[1] ?? stated[2] ?? ""
    const rest = sentence.slice(stated.index + stated[0].length)
    const later = /^(?:\+|-or-later|[^.]{0,60}?(?:any later version|or later))/.test(rest)

    return Result.succeed(`${number.includes(".") ? number : `${number}.0`}${later ? "-or-later" : ""}`)
  })

  return Array.sort(Array.dedupe(versions), Order.String)
})

const offeredVersions = (expression: string, family: ThirdPartySchema.CopyleftFamily) =>
  Function.pipe(
    licencesOf(expression),
    Array.map((id) => Option.fromNullishOr(copyleftFamilies[family].ids.exec(id))),
    Array.getSomes,
    Array.map((match) => (match[1] ?? "").replace(/(-or-later|-only|\+)$/, "")),
  )

/**
 * Whether an SPDX expression offers a text for `version` of `family`: the same version, or for an `-or-later` version
 * any later one. `2.0-or-later` of LGPL is covered by `LGPL-2.1`; `3.0-or-later` is not.
 */
export const coversVersion: {
  (licence: {
    readonly family: ThirdPartySchema.CopyleftFamily
    readonly version: string
  }): (expression: string) => boolean
  (expression: string, licence: { readonly family: ThirdPartySchema.CopyleftFamily; readonly version: string }): boolean
} = Function.dual(
  2,
  (
    expression: string,
    licence: { readonly family: ThirdPartySchema.CopyleftFamily; readonly version: string },
  ): boolean => {
    const { family, version } = licence
    const later = version.endsWith("-or-later")
    const stated = later ? version.slice(0, -"-or-later".length) : version

    return Array.some(
      offeredVersions(expression, family),
      (offered) => offered === stated || (later && Number(offered) > Number(stated)),
    )
  },
)

export type Rule = {
  readonly trees: Array.NonEmptyReadonlyArray<string>
  readonly families: Array.NonEmptyReadonlyArray<ThirdPartySchema.CopyleftFamily>
  readonly paths: Array.NonEmptyReadonlyArray<string>
  readonly except: ReadonlyArray<string>
  readonly classification: ThirdPartySchema.Classification
}

const covered = (
  tree: string,
  input: {
    readonly ruleFamilies: Array.NonEmptyReadonlyArray<ThirdPartySchema.CopyleftFamily>
    readonly paths: Array.NonEmptyReadonlyArray<string>
    readonly component: string
    readonly except?: ReadonlyArray<string> | undefined
  },
): Rule => {
  const { ruleFamilies, paths, component, except = [] } = input

  return { trees: [tree], families: ruleFamilies, paths, except, classification: { kind: "component", component } }
}

const excluded = (
  trees: Array.NonEmptyReadonlyArray<string>,
  input: {
    readonly ruleFamilies: Array.NonEmptyReadonlyArray<ThirdPartySchema.CopyleftFamily>
    readonly paths: Array.NonEmptyReadonlyArray<string>
    readonly reason: ThirdPartySchema.ExclusionReason
    readonly detail: string
  },
): Rule => {
  const { ruleFamilies, paths, reason, detail } = input

  return { trees, families: ruleFamilies, paths, except: [], classification: { kind: "excluded", reason, detail } }
}

const dateMath = [
  "Source/JavaScriptCore/runtime/JSDateMath.cpp",
  "Source/JavaScriptCore/runtime/JSDateMath.h",
  "Source/WTF/wtf/DateMath.cpp",
  "Source/WTF/wtf/DateMath.h",
] as const

const mplCrates = ["cssparser@0.36.0", "cssparser-macros@0.6.1", "dtoa-short@0.3.5", "selectors@0.33.0"] as const

/**
 * Every copyleft match in the scanned trees at the pinned Bun release, classified. A match takes the rule that lists
 * its tree and family and has a path glob matching its path; exactly one rule must apply.
 */
export const copyleftRules: ReadonlyArray<Rule> = [
  covered("bun", { ruleFamilies: ["LGPL"], paths: ["src/jsc/bindings/**"], component: "bun" }),
  covered("bun", { ruleFamilies: ["MPL"], paths: ["src/css/**"], component: "bun-css" }),
  covered("bun", {
    ruleFamilies: ["MPL"],
    paths: ["packages/bun-usockets/certdata.txt"],
    component: "mozilla-root-certificates",
  }),
  covered("bun", { ruleFamilies: ["GPL"], paths: ["src/runtime/ffi/libtcc1.c"], component: "libtcc1" }),
  excluded(["bun"], {
    ruleFamilies: ["GPL", "MPL", "SSPL"],
    paths: ["test/**"],
    reason: "build-or-test",
    detail:
      "Bun's test suite; the CSS tests quote the MPL-2.0 header and the package manager's tests use GPL-3.0 and SSPL-1.0 as sample package licences",
  }),
  excluded(["bun"], {
    ruleFamilies: ["LGPL"],
    paths: ["test/cli/check/typescript-go/NOTICE.txt"],
    reason: "build-or-test",
    detail: "Microsoft's notice beside the TypeScript test cases that Bun's test suite copies",
  }),
  excluded(["bun"], {
    ruleFamilies: ["Parity"],
    paths: ["test/expected-durations.json", "test/parallel-allowlist.json"],
    reason: "build-or-test",
    detail: "Names of test files such as 'aot/transpiler-parity-5.test.ts', not a licence",
  }),
  excluded(["bun"], {
    ruleFamilies: ["GPL"],
    paths: ["LICENSE.md", "docs/project/license.mdx"],
    reason: "mention",
    detail: "Bun's license table says zstd is 'dual-licensed under the BSD License or GPLv2 license'",
  }),
  excluded(["bun"], {
    ruleFamilies: ["LGPL"],
    paths: ["LICENSE.md", "docs/project/license.mdx"],
    reason: "mention",
    detail:
      "Bun's license file says JavaScriptCore and WebKit are 'LGPL-2 licensed', the code the webkit and bun components cover",
  }),
  excluded(["bun"], {
    ruleFamilies: ["CDDL", "EPL", "LGPL"],
    paths: ["packages/bun-vscode/assets/package.json"],
    reason: "not-compiled",
    detail:
      "A list of SPDX identifiers in the JSON schema of Bun's VS Code extension, which is not part of the runtime",
  }),
  covered("webkit", {
    ruleFamilies: ["LGPL"],
    paths: ["Source/JavaScriptCore/**", "Source/WTF/**"],
    component: "webkit",
  }),
  covered("webkit", {
    ruleFamilies: ["MPL"],
    paths: ["Source/WTF/wtf/text/StringBuilderJSON.*", "Source/WTF/wtf/text/EscapedFormsForJSON.h"],
    component: "webkit",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["GPL", "MPL"],
    paths: dateMath,
    reason: "elected-alternative",
    detail:
      "Tri-licensed LGPL-2.1-or-later, MPL-1.1 or GPL-2.0; efftui relies on LGPL-2.1-or-later, the webkit component",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["GPL"],
    paths: ["Source/JavaScriptCore/COPYING.LIB"],
    reason: "licence-text",
    detail: "The LGPL-2.0 text, which refers to the GPL; shipped as texts/webkit/JavaScriptCore/COPYING.LIB",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["GPL"],
    paths: ["Source/WTF/LICENSE-LLVM.txt"],
    reason: "licence-text",
    detail: "Apache-2.0 with the LLVM exception, which mentions the GPLv2; shipped as texts/webkit/WTF/",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["GPL"],
    paths: ["Source/WTF/wtf/text/Base64.cpp"],
    reason: "mention",
    detail: "An LGPL-2.0-or-later header whose warranty disclaimer says 'See the GNU General Public License'",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["GPL"],
    paths: ["Source/bmalloc/bmalloc/valgrind.h"],
    reason: "mention",
    detail:
      "Its BSD-style licence 'applies to this one file (valgrind.h) only'; the GPL sentence describes the rest of Valgrind",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["GPL"],
    paths: ["Source/bmalloc/mimalloc/mimalloc/docs/**"],
    reason: "not-compiled",
    detail:
      "mimalloc's Doxygen HTML, whose scripts carry a '@license magnet:...gpl-2.0.txt GPL-v2' tag; Source/bmalloc/mimalloc/CMakeLists.txt builds mimalloc's own object library from its src/",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["MPL"],
    paths: ["Source/JavaScriptCore/disassembler/ARM64/binja_impl.c.h"],
    reason: "not-compiled",
    detail:
      "Two functions marked 'Mozilla MPL' from iometa's a64.c in the ARM64 disassembler, which Binja.c includes only under ENABLE(ARM64_DISASSEMBLER); Source/WTF/wtf/PlatformEnable.h sets that to 0 unless BUN_ENABLE_JIT_DISASSEMBLER, which defaults to ASSERT_ENABLED, off in release builds",
  }),
  excluded(["webkit"], {
    ruleFamilies: ["MPL"],
    paths: ["Source/WTF/wtf/cf/RunLoopCF.cpp"],
    reason: "mention",
    detail:
      "The field 'mpl', the port limits of Mach's mach_port_options_t, not a licence; the file has Apple's BSD licence",
  }),
  covered("dependency/tinycc", { ruleFamilies: ["LGPL"], paths: ["**"], component: "tinycc", except: ["dwarf.h"] }),
  covered("dependency/tinycc", { ruleFamilies: ["LGPL", "GPL"], paths: ["dwarf.h"], component: "elfutils-dwarf-h" }),
  excluded(["dependency/tinycc"], {
    ruleFamilies: ["GPL"],
    paths: ["COPYING"],
    reason: "licence-text",
    detail: "The LGPL-2.1 text, which refers to the GPL; shipped as texts/tinycc/COPYING",
  }),
  excluded(["dependency/tinycc"], {
    ruleFamilies: ["GPL"],
    paths: ["il-opcodes.h", "lib/**", "tcctools.c"],
    reason: "not-compiled",
    detail:
      "scripts/build/deps/tinycc.ts compiles libtcc.c, tccpp.c, tccgen.c, tccdbg.c, tccelf.c, tccasm.c, tccrun.c, the target's *-gen.c, *-link.c and *-asm.c, and tccmacho.c on macOS; only il-gen.c includes il-opcodes.h, only tcc.c includes tcctools.c, and lib/ is not built (TCC_LIBTCC1 is empty)",
  }),
  excluded(["dependency/tinycc"], {
    ruleFamilies: ["GPL"],
    paths: ["texi2pod.pl"],
    reason: "build-or-test",
    detail: "Generates TinyCC's manual page; not compiled",
  }),
  excluded(["dependency/boringssl"], {
    ruleFamilies: ["GPL", "MPL"],
    paths: ["third_party/wycheproof_testvectors/**"],
    reason: "build-or-test",
    detail:
      "Wycheproof test vectors, where 'MPl' and 'GpLV1' are parts of encoded test data; scripts/build/deps/boringssl.ts compiles the gen/sources.json library sources",
  }),
  excluded(["icu"], {
    ruleFamilies: ["GPL"],
    paths: ["icu/LICENSE"],
    reason: "licence-text",
    detail: "ICU's licence file quotes the GPL terms, with the Autoconf exception, of its autoconf files",
  }),
  excluded(["icu"], {
    ruleFamilies: ["GPL"],
    paths: ["icu/source/aclocal.m4", "icu/source/config.guess", "icu/source/config.sub"],
    reason: "build-or-test",
    detail: "Autoconf files of ICU's configure script; not compiled",
  }),
  ...Array.map(mplCrates, (crate) =>
    covered(`crate/${crate}`, { ruleFamilies: ["MPL"], paths: ["**"], component: crate.slice(0, crate.indexOf("@")) }),
  ),
  excluded(["crate/servo_arc@0.4.3"], {
    ruleFamilies: ["MPL"],
    paths: ["README.md"],
    reason: "mention",
    detail:
      "Stylo's repository README, which says 'Stylo is licensed under MPL 2.0'; the servo_arc crate is MIT OR Apache-2.0 (its Cargo.toml) and lib.rs carries that header",
  }),
  excluded(["crate/cssparser@0.36.0", "crate/cssparser-macros@0.6.1", "crate/dtoa-short@0.3.5"], {
    ruleFamilies: ["AGPL", "GPL"],
    paths: ["LICENSE"],
    reason: "licence-text",
    detail:
      "The MPL-2.0 text, which names the GNU GPL and Affero GPL among its Secondary Licenses; shipped as texts/mpl-2.0/LICENSE",
  }),
  covered("npm/domain-browser@4.23.0", { ruleFamilies: ["Artistic"], paths: ["**"], component: "domain-browser" }),
]

const matches = (patterns: ReadonlyArray<string>, path: string) =>
  Array.some(patterns, (pattern) => new Bun.Glob(pattern).match(path))

/** The rules that classify `hit` in `tree`. */
export const rulesFor = (input: { readonly tree: string; readonly hit: ThirdPartySchema.CopyleftHit }) =>
  Array.filter(
    copyleftRules,
    (rule) =>
      Array.contains(rule.trees, input.tree) &&
      Array.contains(rule.families, input.hit.family) &&
      matches(rule.paths, input.hit.path) &&
      !matches(rule.except, input.hit.path),
  )
