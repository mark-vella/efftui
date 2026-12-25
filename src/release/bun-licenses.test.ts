import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Digest from "effect/crypto/Digest"
import * as Hex from "effect/encoding/Hex"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import packageJson from "#package.json" with { type: "json" }

import { familiesOfLicence } from "./bun-third-party/copyleft.ts"
import { TargetId } from "./bun-third-party/schema.ts"
import type { CopyleftFamily } from "./bun-third-party/schema.ts"
import { Sha256 } from "./github/schema.ts"
import { targets } from "./targets.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))

const Source = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("git"), repository: Schema.String, commit: Commit }),
  Schema.Struct({ kind: Schema.Literal("archive"), url: Schema.String, sha256: Sha256 }),
  Schema.Struct({ kind: Schema.Literal("crate"), name: Schema.String, version: Schema.String, sha256: Sha256 }),
])

const BuildSource = Schema.Struct({ name: Schema.String, source: Source, pinnedBy: Schema.String })

const TargetIds = Schema.Array(TargetId)

const Component = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  notice: Schema.optionalKey(Schema.String),
  licenses: Schema.Array(Schema.String),
  targets: TargetIds.pipe(Schema.optionalKey),
  source: Source,
  pinnedBy: Schema.String,
  patches: Schema.Array(Schema.String),
  texts: Schema.Array(Schema.String),
})

const Sources = Schema.fromJsonString(
  Schema.Struct({
    bun: Schema.Struct({
      version: Schema.String,
      tag: Schema.String,
      commit: Commit,
      revision: Schema.String,
      repository: Schema.String,
    }),
    executables: Schema.Array(
      Schema.Struct({
        target: Schema.String,
        bunTarget: Schema.String,
        npm: Schema.String,
        release: Schema.String,
        releaseSha256: Sha256,
        sha256: Sha256,
      }),
    ),
    components: Schema.Array(Component),
    buildSources: Schema.Array(BuildSource),
    texts: Schema.Array(Schema.Struct({ path: Schema.String, url: Schema.String, sha256: Sha256 })),
  }),
)

const bunLicenses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..", "..", "licenses", "bun")

  const sources = yield* fs
    .readFileString(path.join(root, "sources.json"))
    .pipe(Effect.flatMap(Schema.decodeEffect(Sources)))

  return { root, sources }
})

const pinOf = (component: typeof BuildSource.Type) =>
  Match.value(component.source).pipe(
    Match.discriminatorsExhaustive("kind")({
      git: (source) => source.commit,
      archive: (source) => source.sha256,
      crate: (source) => source.sha256,
    }),
  )

const fetchLineOf = (component: typeof BuildSource.Type) =>
  Match.value(component.source).pipe(
    Match.discriminatorsExhaustive("kind")({
      git: (source) => ({ list: "GIT", line: `${source.repository}.git ${source.commit}` }),
      archive: (source) => ({ list: "ARCHIVES", line: `${source.url} ${source.sha256}` }),
      crate: (source) => ({ list: "MPL", line: `${source.name} ${source.version} ${source.sha256}` }),
    }),
  )

const heredoc = (script: string, tag: string) =>
  String.match(new RegExp(`<<'${tag}'\\n([^]*?)\\n${tag}\\n`))(script).pipe(
    Option.map((match) => String.split(match[1] ?? "", "\n")),
    Option.getOrElse(() => []),
  )

const sorted = (lines: ReadonlyArray<string>) => Array.sort(Array.dedupe(lines), Order.String)

const licensedUnder = (components: ReadonlyArray<typeof Component.Type>, family: string) =>
  Array.filter(components, (component) => Array.some(component.licenses, (license) => license.startsWith(family)))

const names = (components: ReadonlyArray<typeof Component.Type>) => Array.map(components, (component) => component.name)

const familyWording = {
  GPL: "GNU GPL",
  LGPL: "GNU LGPL",
  AGPL: "GNU Affero General Public License",
  MPL: "Mozilla Public License",
  Artistic: "Artistic License",
  EPL: "Eclipse Public License",
  CDDL: "Common Development and Distribution License",
  CPL: "Common Public License",
  CPAL: "Common Public Attribution License",
  APSL: "Apple Public Source License",
  OSL: "Open Software License",
  RPL: "Reciprocal Public License",
  RPSL: "RealNetworks Public Source License",
  SSPL: "Server Side Public License",
  EUPL: "European Union Public Licence",
  "MS-RL": "Microsoft Reciprocal License",
  NPL: "Netscape Public License",
  QPL: "Q Public License",
  Sleepycat: "Sleepycat License",
  Watcom: "Sybase Open Watcom Public License",
  CeCILL: "CeCILL",
  BUSL: "Business Source License",
  ErlPL: "Erlang Public License",
  IPL: "IBM Public License",
  SPL: "Sun Public License",
  CAL: "Cryptographic Autonomy License",
  Parity: "Parity Public License",
  "BSD-Protection": "BSD Protection License",
  "copyleft-next": "copyleft-next",
} as const satisfies { readonly [F in CopyleftFamily]: string }

const licenceTable = (readme: string) => {
  const lines = String.split(readme, "\n")
  const header = lines.indexOf("| Library | License | License text in this directory |")
  const rows = Array.takeWhile(Array.drop(lines, header + 2), (line) => line.startsWith("|"))

  return Array.map(rows, (row) => Array.map(String.split(row.slice(1, -1), "|"), String.trim))
}

describe("Bun runtime license materials", () => {
  it.live("record the Bun release that packageManager pins", () =>
    Effect.gen(function* () {
      const { sources } = yield* bunLicenses

      expect(`bun@${sources.bun.version}`).toBe(packageJson.packageManager)
      expect(sources.bun.tag).toBe(`bun-v${sources.bun.version}`)
      expect(sources.bun.revision).toBe(`${sources.bun.version}+${sources.bun.commit.slice(0, 9)}`)
    }),
  )

  it.live("record a base executable for every release target", () =>
    Effect.gen(function* () {
      const { sources } = yield* bunLicenses

      expect(Array.map(sources.executables, (executable) => [executable.target, executable.bunTarget])).toEqual(
        Array.map(targets, (target) => [target.id, target.bunTarget]),
      )
    }),
  )

  it.live("ship every license text byte-for-byte as recorded, and nothing unrecorded", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const crypto = yield* Digest.Digest
      const { root, sources } = yield* bunLicenses
      const texts = path.join(root, "texts")

      const entries = yield* fs.readDirectory(texts, { recursive: true })

      const files = yield* Effect.filter(entries, (entry) =>
        Effect.map(fs.stat(path.join(texts, entry)), (info) => info.type === "File"),
      )

      const shipped = Array.map(files, (file) => `texts/${file}`)
      const recorded = Array.map(sources.texts, (text) => text.path)

      expect(Array.sort(shipped, Order.String)).toEqual(Array.sort(recorded, Order.String))

      const digests = yield* Effect.forEach(
        sources.texts,
        (text) =>
          fs.readFile(path.join(root, text.path)).pipe(
            Effect.flatMap((bytes) => crypto.digest(Digest.sha256, bytes)),
            Effect.map((digest) => ({ path: text.path, sha256: Hex.encode(digest) })),
          ),
        { concurrency: 1 },
      )

      expect(digests).toEqual(Array.map(sources.texts, (text) => ({ path: text.path, sha256: text.sha256 })))
    }),
  )

  it.live("name every copyleft component with a shipped license text", () =>
    Effect.gen(function* () {
      const { sources } = yield* bunLicenses
      const recorded = Array.map(sources.texts, (text) => text.path)
      const lgpl = licensedUnder(sources.components, "LGPL")
      const gpl = licensedUnder(sources.components, "GPL")
      const mpl = licensedUnder(sources.components, "MPL")
      const artistic = licensedUnder(sources.components, "Artistic")
      const apsl = licensedUnder(sources.components, "APSL")

      const copyleft = Array.filter(
        sources.components,
        (component) => !Array.isReadonlyArrayEmpty(familiesOfLicence(Array.join(component.licenses, " AND "))),
      )

      expect(names(lgpl)).toEqual(["bun", "webkit", "tinycc", "elfutils-dwarf-h", "glibc-startup"])
      expect(names(gpl)).toEqual(["libtcc1", "gcc-runtime"])

      expect(names(mpl)).toEqual([
        "bun-css",
        "webkit",
        "cssparser",
        "cssparser-macros",
        "selectors",
        "dtoa-short",
        "mozilla-root-certificates",
      ])

      expect(names(artistic)).toEqual(["domain-browser"])
      expect(names(apsl)).toEqual(["bun-dnsinfo"])
      expect(names(Array.filter(copyleft, (component) => component.texts.length === 0))).toEqual([])
      expect(
        Array.filter(
          Array.flatMap(sources.components, (component) => component.texts),
          (text) => !Array.contains(recorded, text),
        ),
      ).toEqual([])
    }),
  )

  it.live("fetch exactly the recorded sources", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, sources } = yield* bunLicenses
      const fetch = yield* fs.readFileString(path.join(root, "rebuild", "fetch-sources.sh"))
      const recorded = Array.map([...sources.components, ...sources.buildSources], fetchLineOf)

      for (const [list, leadingFields] of [
        ["GIT", 1],
        ["ARCHIVES", 1],
        ["MPL", 0],
      ] as const) {
        const fetched = Array.map(heredoc(fetch, list), (line) =>
          Array.join(Array.drop(String.split(line, " "), leadingFields), " "),
        )

        const expected = Array.map(
          Array.filter(recorded, (entry) => entry.list === list),
          (entry) => entry.line,
        )

        expect({ list, fetched: sorted(fetched) }).toEqual({ list, fetched: sorted(expected) })
      }
    }),
  )

  it.live("record every fetched archive in SHA256SUMS", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root } = yield* bunLicenses
      const fetch = yield* fs.readFileString(path.join(root, "rebuild", "fetch-sources.sh"))

      const globs = String.match(/^sha256 -- (.*) >SHA256SUMS$/m)(fetch).pipe(
        Option.map((match) => String.split(match[1] ?? "", " ")),
        Option.getOrElse(() => []),
      )

      const files = Array.map(heredoc(fetch, "ARCHIVES"), (line) => String.split(line, " ")[0] ?? "")

      expect(Array.filter(files, (file) => !Array.some(globs, (glob) => new Bun.Glob(glob).match(file)))).toEqual([])
    }),
  )

  it.live("pin the recorded Bun release in the rebuild image and script", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, sources } = yield* bunLicenses
      const build = yield* fs.readFileString(path.join(root, "rebuild", "build.sh"))
      const dockerfile = yield* fs.readFileString(path.join(root, "rebuild", "Dockerfile"))
      const webkit = Array.filter(sources.components, (component) => component.name === "webkit")
      const linux = Array.filter(sources.executables, (executable) => executable.target.startsWith("linux-"))

      for (const pin of [
        sources.bun.commit,
        `efftui-bun-rebuild:${sources.bun.version}`,
        ...Array.map(webkit, pinOf),
      ]) {
        expect(build).toContain(pin)
      }

      expect(webkit).toHaveLength(1)

      const verifiedZips = Array.map(
        Array.fromIterable(dockerfile.matchAll(/asset=(\S+) sum=([0-9a-f]{64})/g)),
        (match) => Array.join(Array.drop(match, 1), " "),
      )

      const releasedZips = Array.map(
        linux,
        (executable) => `${path.basename(executable.release, ".zip")} ${executable.releaseSha256}`,
      )

      expect(dockerfile).toContain(`/bun-v${sources.bun.version}/`)
      expect(sorted(verifiedZips)).toEqual(sorted(releasedZips))
    }),
  )

  it.live("name the recorded release, executables and source pins in the notice", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, sources } = yield* bunLicenses
      const readme = yield* fs.readFileString(path.join(root, "README.md"))

      const pins = [
        sources.bun.tag,
        sources.bun.commit,
        ...Array.map(sources.executables, (executable) => executable.sha256),
        ...Array.map(sources.components, pinOf),
      ]

      expect(Array.filter(pins, (pin) => !readme.includes(pin))).toEqual([])
    }),
  )

  it.live("list every copyleft component and its licenses in the notice's license table", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, sources } = yield* bunLicenses
      const readme = yield* fs.readFileString(path.join(root, "README.md"))
      const table = licenceTable(readme)

      const missing = Array.flatMap(sources.components, (component) => {
        const families = familiesOfLicence(Array.join(component.licenses, " AND "))
        const row = Array.findFirst(table, ([library]) => library === component.notice)

        if (Array.isReadonlyArrayEmpty(families)) {
          return []
        }

        return Option.match(row, {
          onNone: () => [`${component.name}: no row named ${component.notice ?? "(no notice)"}`],
          onSome: ([, licence = ""]) =>
            Array.filterMap(families, (family) =>
              licence.includes(familyWording[family])
                ? Result.failVoid
                : Result.succeed(`${component.name}: row does not name ${familyWording[family]}`),
            ),
        })
      })

      expect(missing).toEqual([])
    }),
  )
})
