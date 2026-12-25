import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Formatter from "effect/Formatter"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import * as Toml from "effect/encoding/Toml"
import * as ChildProcess from "effect/process/ChildProcess"

import { sha256 } from "@efftui/release/digest.ts"
import { runForStdout } from "@efftui/release/process.ts"
import { targets } from "@efftui/release/targets.ts"

import { rulesFor } from "./copyleft.ts"
import * as ThirdPartyError from "./error.ts"
import { licenceIds } from "./expression.ts"
import * as Fetch from "./fetch.ts"
import { licenceCensus } from "./licences.ts"
import { scanTree } from "./scan.ts"
import type { ScannedTree } from "./scan.ts"
import * as ThirdPartySchema from "./schema.ts"

type Text = Data.TaggedEnum<{
  Shipped: { readonly path: string; readonly bytes: Uint8Array }
  Referenced: { readonly path: string }
}>

const Text = Data.taggedEnum<Text>()

type Draft = {
  readonly name: string
  readonly kind: ThirdPartySchema.ComponentKind
  readonly version: string
  readonly source: string
  readonly license: string
  readonly targets: ReadonlyArray<ThirdPartySchema.TargetId>
  readonly texts: ReadonlyArray<Text>
  readonly note: Option.Option<string>
}

type Part = { readonly drafts: ReadonlyArray<Draft>; readonly trees: ReadonlyArray<ScannedTree> }

export type Inventory = {
  readonly components: ReadonlyArray<ThirdPartySchema.Component>
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>
  readonly identifiers: ReadonlyArray<ThirdPartySchema.LicenceIdentifier>
  readonly scan: ReadonlyArray<ThirdPartySchema.CopyleftTree>
}

type Classification = {
  readonly license: string
  readonly extra: ReadonlyArray<string>
  readonly holder: Option.Option<string>
}

const classify = (license: string, extra: ReadonlyArray<string> = []): Classification => ({
  license,
  extra,
  holder: Option.none(),
})

const dependencyLicenses: Record.ReadonlyRecord<string, Classification> = {
  boringssl: classify("Apache-2.0", ["third_party/fiat/AUTHORS", "third_party/fiat/LICENSE"]),
  highway: classify("Apache-2.0 OR BSD-3-Clause"),
  lolhtml: classify("BSD-3-Clause"),
  lsqpack: classify("MIT"),
  lsquic: classify("MIT AND BSD-3-Clause"),
  nodejs: classify("MIT AND BSD-3-Clause"),
  "rust-argon2": classify("MIT OR Apache-2.0"),
  sqlite: classify("blessing"),
}

type Port = Classification & {
  readonly name: string
  readonly repository: string
  readonly commit: string
  readonly path: string
  readonly revision: string
}

const linkedByBun142 = "the revision Bun 1.4.2 linked"

/**
 * The libraries Bun derives its own Rust code from instead of linking them. Bun's build pins none of
 * them, so each entry names the revision its texts come from: the version Bun's source states, or else the one Bun
 * 1.4.2, the last release efftui embedded that linked the library, was built with.
 */
const ports: ReadonlyArray<Port> = [
  {
    ...classify("MIT"),
    name: "brotli",
    repository: "https://github.com/google/brotli",
    commit: "028fb5a23661f123017c060daa546b55cf4bde29",
    path: "src/brotli",
    revision: "v1.2.0, the version Bun's source names",
  },
  {
    ...classify("MIT"),
    name: "cares",
    repository: "https://github.com/c-ares/c-ares",
    commit: "c7a3138dcfe3bb0eaaf10c0c24c36dc66dc790ab",
    path: "src/dns",
    revision: linkedByBun142,
  },
  {
    ...classify("BSD-2-Clause OR CC0-1.0"),
    name: "hdrhistogram",
    repository: "https://github.com/HdrHistogram/HdrHistogram_c",
    commit: "be60a9987ee48d0abf0d7b6a175bad8d6c1585d1",
    path: "src/histogram",
    revision: linkedByBun142,
  },
  {
    ...classify("BSD-2-Clause AND BSD-3-Clause AND (CC0-1.0 OR OpenSSL OR Apache-2.0)"),
    name: "libarchive",
    repository: "https://github.com/libarchive/libarchive",
    commit: "ded82291ab41d5e355831b96b0e1ff49e24d8939",
    path: "src/tar",
    revision: linkedByBun142,
  },
  {
    ...classify("MIT"),
    name: "libdeflate",
    repository: "https://github.com/ebiggers/libdeflate",
    commit: "92e6a0db9fa848d742f9eb286c92afc60f2c3dda",
    path: "src/deflate",
    revision: "v1.26, the version Bun's source names",
  },
  {
    ...classify("IJG AND BSD-3-Clause AND Zlib", ["README.ijg"]),
    name: "libjpeg-turbo",
    repository: "https://github.com/libjpeg-turbo/libjpeg-turbo",
    commit: "c85e6b905bf237038faa936dab160ebfc5da0344",
    path: "src/jpeg",
    revision: "3.2.0, the version Bun's source names",
  },
  {
    ...classify("BSD-2-Clause"),
    name: "libspng",
    repository: "https://github.com/randy408/libspng",
    commit: "fb768002d4288590083a476af628e51c3f1d47cd",
    path: "src/png",
    revision: linkedByBun142,
  },
  {
    ...classify("BSD-3-Clause"),
    name: "libwebp",
    repository: "https://github.com/webmproject/libwebp",
    commit: "4fa21912338357f89e4fd51cf2368325b59e9bd9",
    path: "src/webp",
    revision: linkedByBun142,
  },
  {
    ...classify("MIT"),
    name: "llhttp",
    repository: "https://github.com/nodejs/llhttp",
    commit: "51a7cb1fbc1426ff4c3528d771e0563d3c9a17f7",
    path: "src/http1",
    revision: "v9.5.0, its latest release when Bun 1.5.0 was tagged",
  },
  {
    ...classify("MIT"),
    name: "lshpack",
    repository: "https://github.com/litespeedtech/ls-hpack",
    commit: "8905c024b6d052f083a3d11d0a169b3c2735c8a1",
    path: "src/hpack",
    revision: linkedByBun142,
  },
  {
    ...classify("MIT"),
    name: "mimalloc",
    repository: "https://github.com/oven-sh/mimalloc",
    commit: "6a64e1ba7f5b2130d4efccb67ec87fd0003f0f6a",
    path: "src/malloc",
    revision: linkedByBun142,
  },
  {
    license: "MIT",
    extra: [],
    holder: Option.some("2009-2014 Kazuho Oku, Tokuhiro Matsuno, Daisuke Murase, Shigeo Mitsunari"),
    name: "picohttpparser",
    repository: "https://github.com/h2o/picohttpparser",
    commit: "066d2b1e9ab820703db0837a7255d92d30f0c9f5",
    path: "src/http1",
    revision: linkedByBun142,
  },
  {
    ...classify("Zlib"),
    name: "zlib",
    repository: "https://github.com/zlib-ng/zlib-ng",
    commit: "12731092979c6d07f42da27da673a9f6c7b13586",
    path: "src/zlib",
    revision: "2.3.3, the version Bun's source names",
  },
  {
    ...classify("BSD-3-Clause OR GPL-2.0-only"),
    name: "zstd",
    repository: "https://github.com/facebook/zstd",
    commit: "f8745da6ff1ad1e7bab384bd1f9d742439278e99",
    path: "src/zstd",
    revision: "v1.5.7, the version Bun's source names",
  },
]

type TreeLicense = {
  readonly name: string
  readonly root: string
  readonly files: ReadonlyArray<string>
  readonly license: string
}

const bunTree: ReadonlyArray<TreeLicense> = [
  { name: "bun-usockets", root: "packages/bun-usockets", files: ["LICENSE"], license: "Apache-2.0" },
  { name: "bun-uws", root: "packages/bun-uws", files: ["LICENSE"], license: "Apache-2.0" },
  { name: "clap", root: "src/clap", files: ["LICENSE"], license: "Unlicense" },
]

const webkitTree: ReadonlyArray<TreeLicense> = [
  {
    name: "double-conversion",
    root: "Source/WTF/wtf/dtoa",
    files: ["AUTHORS", "COPYING", "LICENSE"],
    license: "BSD-3-Clause",
  },
  { name: "fast_float", root: "Source/WTF/wtf/fast_float", files: ["LICENSE"], license: "Apache-2.0" },
  { name: "simdutf", root: "Source/WTF/wtf/simdutf", files: ["LICENSE-simdutf.txt"], license: "MIT" },
  {
    name: "temporal_rs",
    root: "Source/JavaScriptCore/runtime/temporal/core",
    files: ["LICENSE-temporal_rs.txt"],
    license: "MIT",
  },
  {
    name: "icu4x",
    root: "Source/JavaScriptCore/runtime/temporal/core",
    files: ["LICENSE-icu4x.txt"],
    license: "Unicode-3.0",
  },
]

const webkitScanned = ["Source/JavaScriptCore", "Source/WTF", "Source/bmalloc"]

const spdx = {
  repository: "https://github.com/spdx/license-list-data",
  tag: "v3.29.0",
  commit: "31ba1a50e5397e00a304dbadc76531740e89ee48",
}

const rustLibrary = {
  repository: "https://github.com/rust-lang/rust",
  roots: ["std", "panic_abort"],
  crateLicense: "MIT OR Apache-2.0",
  std: {
    name: "rust-std",
    license: "(MIT OR Apache-2.0) AND Unicode-3.0",
    texts: [
      "COPYRIGHT",
      "LICENSE-APACHE",
      "LICENSE-MIT",
      "LICENSES/Unicode-3.0.txt",
      "REUSE.toml",
      "library/portable-simd/LICENSE-APACHE",
      "library/portable-simd/LICENSE-MIT",
      "library/stdarch/LICENSE-APACHE",
      "library/stdarch/LICENSE-MIT",
    ],
    included: [
      "library/portable-simd/crates/core_simd",
      "library/portable-simd/crates/std_float",
      "library/stdarch/crates/core_arch",
    ],
  },
  builtins: {
    name: "compiler_builtins",
    root: "library/compiler-builtins",
    texts: ["LICENSE.txt", "libm/LICENSE.txt"],
    included: ["library/compiler-builtins/libm"],
  },
  backtrace: {
    name: "backtrace",
    gitlink: "library/backtrace",
    repository: "https://github.com/rust-lang/backtrace-rs",
    license: "MIT OR Apache-2.0",
    texts: ["LICENSE-APACHE", "LICENSE-MIT"],
    included: "src",
  },
}

const rustCommit = /^commit-hash: ([0-9a-f]{40})$/m

const rustLibraryMetadata = `library="$(rustc --print sysroot)/lib/rustlib/src/rust/library" && exec cargo metadata --manifest-path "$library/Cargo.toml" --locked --offline --config 'source.crates-io.replace-with="vendored"' --config "source.vendored.directory=\\"$library/vendor\\"" --format-version 1 --filter-platform "$1"`

/** Docker gives a container it stops 10 seconds before it kills it, so its client gets longer than that. */
const dockerStopGrace = Duration.seconds(15)

const dockerUser = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`

const rustTriple = {
  "darwin-arm64": "aarch64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
} as const satisfies Record.ReadonlyRecord<ThirdPartySchema.TargetId, string>

const allTargets = Array.map(targets, (target) => target.id)

const linuxTargets = Function.pipe(
  targets,
  Array.filter((target) => target.os === "linux"),
  Array.map((target) => target.id),
)

const licenseFile = /^(licen[cs]e|copying|copyright|notice|authors|patents|unlicense)([.-].*)?$/i

const evaluateDependencies = String.stripMargin(`
|import { mkdirSync, writeFileSync } from "node:fs"
|const sdk = "/tmp/MacOSX.sdk"
|mkdirSync(sdk + "/usr/include/sys", { recursive: true })
|writeFileSync(sdk + "/usr/include/sys/syscall.h", "")
|const { resolveConfig } = await import("/work/bun/scripts/build/config.ts")
|const { allDeps } = await import("/work/bun/scripts/build/deps/index.ts")
|const toolchain = {
|  cc: "clang", cxx: "clang++", hostCc: undefined, hostCxx: undefined, clangVersion: "23.1.1", clangResourceDir: "/x",
|  ar: "ar", ld: "ld.lld", ld64Lld: "ld64.lld", rustLlvmVersion: undefined, rustSysroot: undefined, rustHostTriple: undefined,
|  strip: "strip", llvmStrip: "llvm-strip", nm: "nm", readobj: "llvm-readobj", objdump: "llvm-objdump", cxxfilt: "llvm-cxxfilt",
|  dsymutil: "dsymutil", bun: "bun", jsRuntime: "bun", esbuild: "esbuild", ccache: undefined, cmake: "cmake",
|  cargo: "cargo", cargoHome: undefined, rustupHome: undefined, msvcLinker: undefined, rc: undefined, nasm: undefined
|}
|const result = JSON.parse(process.argv[2]).map(({ target, os, arch }) => {
|  const cfg = resolveConfig(
|    { os, arch, abi: os === "linux" ? "gnu" : undefined, buildType: "Release", webkit: "prebuilt", linuxSysroot: "/", macosSdk: sdk },
|    toolchain
|  )
|  return { target, dependencies: allDeps.filter((dep) => dep.enabled?.(cfg) ?? true).map((dep) => ({ name: dep.name, source: dep.source(cfg) })) }
|})
|console.log(JSON.stringify(result))
`)

type GithubArchive = typeof GithubArchive.Type

const GithubArchive = Schema.Struct({
  kind: Schema.Literal("github-archive"),
  repo: Schema.String,
  commit: Schema.String,
})

type Prebuilt = typeof Prebuilt.Type

const Prebuilt = Schema.Struct({ kind: Schema.Literal("prebuilt"), url: Schema.String, identity: Schema.String })

type InTree = typeof InTree.Type

const InTree = Schema.Struct({ kind: Schema.Literal("in-tree"), path: Schema.String })

type DependencySource = typeof DependencySource.Type

const DependencySource = Schema.Union([GithubArchive, Prebuilt, InTree])

type Dependency = typeof Dependency.Type

const Dependency = Schema.Struct({ name: Schema.String, source: DependencySource })

export type Evaluated = typeof Evaluated.Type

const Evaluated = Schema.Struct({
  target: ThirdPartySchema.TargetId,
  dependencies: Schema.Array(Dependency),
}).pipe(Schema.Array, Schema.fromJsonString)

const decodeEvaluated = Schema.decodeEffect(Evaluated)

type Crate = typeof Crate.Type

const Crate = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  version: Schema.String,
  license: Schema.String.pipe(Schema.NullOr),
  source: Schema.String.pipe(Schema.NullOr),
  manifest_path: Schema.String,
  authors: Schema.Array(Schema.String),
})

type CargoMetadata = typeof CargoMetadata.Type

const CargoMetadata = Schema.fromJsonString(
  Schema.Struct({
    packages: Schema.Array(Crate),
    resolve: Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          deps: Schema.Array(
            Schema.Struct({
              pkg: Schema.String,
              dep_kinds: Schema.Array(Schema.Struct({ kind: Schema.String.pipe(Schema.NullOr) })),
            }),
          ),
        }),
      ),
    }),
  }),
)

const decodeCargoMetadata = Schema.decodeEffect(CargoMetadata)

type CargoLock = typeof CargoLock.Type

const CargoLock = Schema.Struct({
  package: Schema.Array(
    Schema.Struct({ name: Schema.String, version: Schema.String, checksum: Schema.String.pipe(Schema.optionalKey) }),
  ),
})

const RustToolchain = Schema.Struct({ toolchain: Schema.Struct({ channel: Schema.String }) })

const NpmManifest = Schema.Struct({ dependencies: Schema.Record(Schema.String, Schema.String) })

type LockedPackage = typeof LockedPackage.Type

const LockedPackage = Schema.Tuple([
  Schema.String,
  Schema.Literal(""),
  Schema.Struct({
    dependencies: Schema.Record(Schema.String, Schema.String).pipe(Schema.optionalKey),
    optionalDependencies: Schema.Record(Schema.String, Schema.String).pipe(Schema.optionalKey),
  }),
  Schema.String,
])

const BunLock = Schema.Struct({ packages: Schema.Record(Schema.String, LockedPackage) })

/** The packages whose type declarations `src/codegen/builtins-manifest.ts` embeds, as Bun's root lockfile pins them. */
const EmbeddedTypesLock = Schema.Struct({
  packages: Schema.Struct({ "@types/node": LockedPackage, "undici-types": LockedPackage }),
})

const Person = Schema.Union([Schema.String, Schema.Struct({ name: Schema.String })])

const PackageJson = Schema.Struct({
  license: Schema.Union([Schema.String, Schema.Struct({ type: Schema.String })]).pipe(Schema.optionalKey),
  author: Person.pipe(Schema.optionalKey),
})

type TextFormat = "json" | "jsonc" | "toml"

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

type TextInput = { readonly text: string; readonly name: string; readonly format: TextFormat }

const parseText = (input: TextInput) => {
  const unreadable = (cause: unknown) => ThirdPartyError.UnreadableInput.make({ input: input.name, cause })

  return Match.value(input.format).pipe(
    Match.when("json", () => decodeJson(input.text).pipe(Effect.mapError(unreadable))),
    Match.when("jsonc", () => Effect.try({ try: () => Bun.JSONC.parse(input.text), catch: unreadable })),
    Match.when("toml", () => Effect.fromResult(Toml.parse(input.text)).pipe(Effect.mapError(unreadable))),
    Match.exhaustive,
  )
}

const decodeText = Effect.fnUntraced(function* <S extends Schema.Top>(
  schema: S & Schema.Decoder<S["Type"]>,
  input: TextInput,
) {
  const parsed = yield* parseText(input)

  return yield* Function.pipe(
    parsed,
    Schema.decodeUnknownEffect(schema),
    Effect.mapError((cause) => ThirdPartyError.UnreadableInput.make({ input: input.name, cause })),
  )
})

const decodeFile = Effect.fnUntraced(function* <S extends Schema.Top>(
  schema: S & Schema.Decoder<S["Type"]>,
  input: {
    readonly file: string
    readonly format: TextFormat
  },
) {
  const { file, format } = input
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file)

  return yield* decodeText(schema, { text, name: file, format })
})

const targetsOf = <A>(entries: ReadonlyArray<readonly [ThirdPartySchema.TargetId, A]>, key: (a: A) => string) =>
  Function.pipe(
    entries,
    Array.groupBy(([, value]) => key(value)),
    Record.values,
    Array.map(
      (group) =>
        [group[0][1], Array.filter(allTargets, (target) => Array.some(group, ([entry]) => entry === target))] as const,
    ),
  )

const githubTree = (
  repository: string,
  input: {
    readonly commit: string
    readonly root: string
  },
) => {
  const { commit, root } = input

  return `${repository}/tree/${commit}${root === "" ? "" : `/${root}`}`
}

const spdxTexts = Effect.fnUntraced(function* (
  cache: string,
  input: {
    readonly component: string
    readonly expression: string
    readonly holder: string
  },
) {
  const { component, expression, holder } = input
  const commit = yield* Fetch.fetchCommit(cache, { url: spdx.repository, ref: spdx.commit })

  const tokens = yield* Effect.fromOption(licenceIds(expression), () =>
    ThirdPartyError.LicenseTextMissing.make({
      component,
      detail: `unreadable SPDX expression ${Formatter.formatJson(expression)}`,
    }),
  )

  const ids = Array.map(tokens, (token) => token.id)

  const files = yield* Fetch.readTree(cache, {
    url: spdx.repository,
    commit,
    paths: Array.map(ids, (id) => `text/${id}.txt`),
  })

  return yield* Effect.forEach(
    Array.zip(ids, files),
    Effect.fnUntraced(function* ([id, file]) {
      const template = new TextDecoder().decode(file.bytes)
      const text = template.replace("<year> <copyright holders>", holder).replace("<copyright holders>", holder)

      if (/<(year|copyright)/.test(text)) {
        return yield* ThirdPartyError.LicenseTextMissing.make({
          component,
          detail: `unfilled placeholder in SPDX ${id}`,
        })
      }

      return Text.Shipped({ path: `${id}.txt`, bytes: new TextEncoder().encode(text) })
    }),
    { concurrency: 1 },
  )
})

const spdxNote = (holderSource: string) =>
  `No license file upstream; the SPDX License List text (license-list-data ${spdx.tag}) with the copyright holders from ${holderSource}`

const licenseFilesIn = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const isFile = (file: string) => Effect.map(fs.stat(path.join(directory, file)), (info) => info.type === "File")
  const entries = yield* fs.readDirectory(directory)

  const reuse = yield* Array.contains(entries, "LICENSES")
    ? fs.readDirectory(path.join(directory, "LICENSES")).pipe(Effect.map(Array.map((entry) => `LICENSES/${entry}`)))
    : Effect.succeed([])

  const candidates: ReadonlyArray<string> = Function.pipe(
    entries,
    Array.filter((entry) => licenseFile.test(entry)),
    Array.appendAll(reuse),
  )

  const files = yield* Effect.filter(candidates, isFile)

  return yield* Effect.forEach(
    Array.sort(files, Order.String),
    (file) => Effect.map(fs.readFile(path.join(directory, file)), (bytes) => Text.Shipped({ path: file, bytes })),
    { concurrency: 1 },
  )
})

const BuildTargets = Schema.Struct({ target: ThirdPartySchema.TargetId, os: Schema.String, arch: Schema.String }).pipe(
  Schema.Array,
  Schema.fromJsonString,
)

const encodeBuildTargets = Schema.encodeEffect(BuildTargets)

const bunDependencies = Effect.fn("BunThirdParty.bunDependencies")(function* (input: {
  readonly cache: string
  readonly bun: string
  readonly image: string
}) {
  const { cache, bun, image } = input
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const evalDirectory = path.join(cache, "eval")

  yield* fs.makeDirectory(evalDirectory, { recursive: true })
  yield* fs.writeFileString(path.join(evalDirectory, "dependencies.ts"), evaluateDependencies)

  const buildTargets = yield* encodeBuildTargets(
    Array.map(targets, (target) => ({
      target: target.id,
      os: target.os,
      arch: target.cpu === "arm64" ? "aarch64" : "x64",
    })),
  )

  const output = yield* runForStdout(
    ChildProcess.make(
      "docker",
      [
        "run",
        "--rm",
        "-e",
        "HOME=/tmp",
        "-v",
        `${bun}:/work/bun:ro`,
        "-v",
        `${evalDirectory}:/eval:ro`,
        "-w",
        "/work/bun",
        image,
        "bun",
        "/eval/dependencies.ts",
        buildTargets,
      ],
      { forceKillAfter: dockerStopGrace },
    ),
    "docker run (Bun build dependencies)",
  )

  const last = Function.pipe(output, String.trim, String.split("\n"), Array.lastNonEmpty)

  return yield* decodeEvaluated(last).pipe(
    Effect.mapError((cause) => ThirdPartyError.UnreadableInput.make({ input: "Bun's build dependency list", cause })),
  )
})

const pinOf = (source: DependencySource) =>
  Match.value(source).pipe(
    Match.discriminatorsExhaustive("kind")({
      "github-archive": (archive) => `${archive.repo}@${archive.commit}`,
      prebuilt: (prebuilt) => `prebuilt ${prebuilt.identity}`,
      "in-tree": (inTree) => `in-tree ${inTree.path}`,
    }),
  )

const sourceOf = (dependency: Dependency) => `${dependency.name} ${pinOf(dependency.source)}`

/**
 * Each dependency Bun's build enables, with the targets that enable it. A prebuilt's download differs per target and
 * is kept once per pin. Fails when one name has more than one pin, or one GitHub repository more than one name or pin.
 */
export const dependencyTargets = Effect.fnUntraced(function* (evaluated: Evaluated) {
  const entries = Array.flatMap(evaluated, (entry) =>
    Array.map(entry.dependencies, (dependency) => [entry.target, dependency] as const),
  )

  const grouped = targetsOf(entries, sourceOf)
  const dependencies = Array.map(grouped, ([dependency]) => dependency)

  const repositories = Array.filterMap(dependencies, (dependency) =>
    dependency.source.kind === "github-archive"
      ? Result.succeed([dependency.source.repo, dependency] as const)
      : Result.failVoid,
  )

  const ambiguous = Function.pipe(
    dependencies,
    Array.groupBy((dependency) => dependency.name),
    Record.toEntries,
    Array.appendAll(
      Function.pipe(
        repositories,
        Array.groupBy(([repository]) => repository),
        Record.map((group) => Array.map(group, ([, dependency]) => dependency)),
        Record.toEntries,
      ),
    ),
  )

  const conflict = Array.findFirst(ambiguous, ([, group]) => {
    const named = Function.pipe(group, Array.map(sourceOf), Array.dedupe)

    return named.length > 1
  }).pipe(Option.getOrUndefined)

  if (conflict !== undefined) {
    const [name, group] = conflict

    return yield* ThirdPartyError.AmbiguousSource.make({
      dependencyOrRepository: name,
      sources: Array.map(group, sourceOf),
    })
  }

  return grouped
})

const dependencyComponents = Effect.fn("BunThirdParty.dependencyComponents")(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly bun: string
  readonly evaluated: Evaluated
}) {
  const { cache, sources, bun, evaluated } = input
  const grouped = yield* dependencyTargets(evaluated)

  return yield* Effect.forEach(
    grouped,
    ([dependency, enabledOn]) =>
      dependencyComponent({ cache, sources, bun, name: dependency.name, source: dependency.source, enabledOn }),
    { concurrency: 4 },
  ).pipe(Effect.map(combine))
})

const combine = (parts: ReadonlyArray<Part>): Part => ({
  drafts: Array.flatMap(parts, (part) => part.drafts),
  trees: Array.flatMap(parts, (part) => part.trees),
})

const classificationOf = (name: string, kind: string) =>
  Effect.fromOption(Record.get(dependencyLicenses, name), () =>
    ThirdPartyError.UnclassifiedDependency.make({ dependency: name, kind }),
  )

type DependencyDraft = (input: {
  readonly version: string
  readonly source: string
  readonly license: string
  readonly texts: ReadonlyArray<Text>
  readonly note: Option.Option<string>
}) => Draft

const dependencyComponent = (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly bun: string
  readonly name: string
  readonly source: DependencySource
  readonly enabledOn: ReadonlyArray<ThirdPartySchema.TargetId>
}) => {
  const { cache, sources, bun, name, source, enabledOn } = input
  const draft: DependencyDraft = (fields) => ({ ...fields, name, kind: "dependency", targets: enabledOn })

  return Match.value(source).pipe(
    Match.discriminatorsExhaustive("kind")({
      prebuilt: (prebuilt) => prebuiltDependency({ cache, sources, name, source: prebuilt, draft }),
      "in-tree": (inTree) => inTreeDependency({ cache, sources, bun, name, source: inTree, draft }),
      "github-archive": (archive) => archiveDependency({ cache, sources, name, source: archive, draft }),
    }),
  )
}

const prebuiltDependency = Effect.fnUntraced(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly name: string
  readonly source: Prebuilt
  readonly draft: DependencyDraft
}) {
  const { cache, sources, name, source, draft } = input

  if (name === "WebKit") {
    const pinned = Array.some(
      sources.components,
      (component) =>
        component.name === "webkit" &&
        component.source.kind === "git" &&
        Function.pipe(source.identity, String.split("-"), Array.contains(component.source.commit)),
    )

    if (!pinned) {
      return yield* ThirdPartyError.LicenseTextMissing.make({
        component: name,
        detail: `prebuilt ${source.identity} is not the WebKit commit in sources.json`,
      })
    }

    const part: Part = { drafts: [], trees: [] }

    return part
  }

  const classification = yield* classificationOf(name, "prebuilt")

  if (name !== "nodejs") {
    return yield* ThirdPartyError.UnclassifiedDependency.make({ dependency: name, kind: "prebuilt" })
  }

  const path = yield* Path.Path
  const repository = "https://github.com/nodejs/node"
  const commit = yield* Fetch.fetchCommit(cache, { url: repository, ref: `refs/tags/v${source.identity}` })
  const files = yield* Fetch.readTree(cache, { url: repository, commit, paths: ["LICENSE"] })

  const headers = yield* Effect.fromOption(
    Array.findFirst(sources.buildSources, (build) =>
      build.source.kind === "archive" && build.source.url === source.url
        ? Option.some(build.source.sha256)
        : Option.none(),
    ),
    () => ThirdPartyError.UnreadableInput.make({ input: "sources.json", detail: `no sha256 for ${source.url}` }),
  )

  const archive = yield* Fetch.download(source.url, {
    file: path.join(cache, "downloads", path.basename(source.url)),
    digest: {
      algorithm: "SHA-256",
      hex: headers,
    },
  })

  const headerFiles = yield* Fetch.extract(archive, [])

  const scanned = yield* scanTree({
    tree: `dependency/${name}`,
    source: source.url,
    directory: headerFiles,
    mode: "files",
  })

  const part: Part = {
    drafts: [
      draft({
        version: source.identity,
        source: githubTree(repository, { commit, root: "" }),
        license: classification.license,
        texts: Array.map(files, (file) => Text.Shipped(file)),
        note: Option.some(
          `Node.js ${source.identity} headers, including V8's, used for N-API and the V8 API; LICENSE is Node.js's at that tag`,
        ),
      }),
    ],
    trees: [scanned],
  }

  return part
}, Effect.scoped)

const inTreeDependency = Effect.fnUntraced(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly bun: string
  readonly name: string
  readonly source: InTree
  readonly draft: DependencyDraft
}) {
  const { cache, sources, bun, name, source, draft } = input
  const classification = yield* classificationOf(name, "in-tree")
  const url = githubTree(sources.bun.repository, { commit: sources.bun.commit, root: source.path })

  const scanned = yield* scanTree({
    tree: `dependency/${name}`,
    source: url,
    directory: bun,
    mode: "tracked",
    paths: [source.path],
  })

  const holder = Option.getOrElse(classification.holder, () => "")
  const texts = yield* spdxTexts(cache, { component: name, expression: classification.license, holder })

  const part: Part = {
    drafts: [
      draft({
        version: sources.bun.commit,
        source: url,
        license: classification.license,
        texts,
        note: Option.some(`No license file in Bun's tree; the SPDX License List text (license-list-data ${spdx.tag})`),
      }),
    ],
    trees: [scanned],
  }

  return part
})

const archiveDependency = Effect.fnUntraced(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly name: string
  readonly source: GithubArchive
  readonly draft: DependencyDraft
}) {
  const { cache, sources, name, source, draft } = input
  const repository = `https://github.com/${source.repo}`
  const commit = yield* Fetch.fetchCommit(cache, { url: repository, ref: source.commit })
  const directory = yield* Fetch.checkout(cache, { url: repository, commit })

  const scanned = yield* scanTree({
    tree: `dependency/${name}`,
    source: githubTree(repository, { commit, root: "" }),
    directory,
    mode: "tracked",
  })

  const part = (component: Draft): Part => ({ drafts: [component], trees: [scanned] })

  const listed = Array.findFirst(
    sources.components,
    (component) =>
      component.name === name && component.source.kind === "git" && component.source.commit === source.commit,
  ).pipe(Option.getOrUndefined)

  if (listed !== undefined) {
    return part(
      draft({
        version: source.commit,
        source: githubTree(repository, { commit: source.commit, root: "" }),
        license: Array.join(listed.licenses, " AND "),
        texts: Array.map(listed.texts, (path) => Text.Referenced({ path })),
        note: Option.some("LGPL; its texts and sources are listed in sources.json"),
      }),
    )
  }

  const classification = yield* classificationOf(name, "github-archive")
  const { texts, note } = yield* repositoryTexts(cache, { name, repository, commit, classification })

  return part(
    draft({
      version: source.commit,
      source: githubTree(repository, { commit, root: "" }),
      license: classification.license,
      texts,
      note,
    }),
  )
})

const repositoryTexts = Effect.fnUntraced(function* (
  cache: string,
  input: {
    readonly name: string
    readonly repository: string
    readonly commit: string
    readonly classification: Classification
  },
) {
  const { name, repository, commit, classification } = input
  const root = yield* Fetch.listTree(cache, { url: repository, commit, directory: "" })

  const names = Function.pipe(
    root,
    Array.filter((entry) => entry.type === "blob" && licenseFile.test(entry.name)),
    Array.map((entry) => entry.name),
    Array.appendAll(classification.extra),
  )

  const paths = Array.sort(names, Order.String)

  if (Array.isReadonlyArrayEmpty(paths)) {
    const holder = yield* Effect.fromOption(classification.holder, () =>
      ThirdPartyError.LicenseTextMissing.make({ component: name, detail: "no license file at the pinned commit" }),
    )

    const texts = yield* spdxTexts(cache, { component: name, expression: classification.license, holder })

    return { texts, note: Option.some(spdxNote("its source file headers")) }
  }

  const files = yield* Fetch.readTree(cache, { url: repository, commit, paths })

  return { texts: Array.map(files, (file) => Text.Shipped(file)), note: Option.none<string>() }
})

const portComponents = Effect.fn("BunThirdParty.portComponents")(function* (cache: string) {
  return yield* Effect.forEach(
    ports,
    (port) =>
      Effect.gen(function* () {
        const commit = yield* Fetch.fetchCommit(cache, { url: port.repository, ref: port.commit })

        const { texts, note } = yield* repositoryTexts(cache, {
          name: port.name,
          repository: port.repository,
          commit,
          classification: port,
        })

        const derived = `Not linked; Bun's ${port.path} derives from it. Texts at ${port.revision}`

        const draft: Draft = {
          name: port.name,
          kind: "port",
          version: commit,
          source: githubTree(port.repository, { commit, root: "" }),
          license: port.license,
          targets: allTargets,
          texts,
          note: note.pipe(
            Option.match({ onNone: () => derived, onSome: (text) => `${derived}. ${text}` }),
            Option.some,
          ),
        }

        return draft
      }),
    { concurrency: 4 },
  )
})

const crateComponents = Effect.fn("BunThirdParty.crateComponents")(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly bun: string
  readonly image: string
  readonly evaluated: Evaluated
  readonly library: RustLibrary
}) {
  const { cache, sources, bun, image, evaluated, library } = input
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workspace = yield* fs.readFileString(path.join(bun, "Cargo.toml"))
  const toolchain = yield* decodeFile(RustToolchain, { file: path.join(bun, "rust-toolchain.toml"), format: "toml" })
  const lock = yield* decodeFile(CargoLock, { file: path.join(bun, "Cargo.lock"), format: "toml" })
  const cargoHome = path.join(cache, "cargo")

  const pathDependencies = Function.pipe(
    evaluated,
    Array.flatMap((entry) => entry.dependencies),
    Array.filterMap((dependency) =>
      dependency.source.kind === "github-archive" && workspace.includes(`path = "vendor/${dependency.name}"`)
        ? Result.succeed<PathDependency>({
            name: dependency.name,
            repository: `https://github.com/${dependency.source.repo}`,
            commit: dependency.source.commit,
          })
        : Result.failVoid,
    ),
    Array.dedupeWith((a, b) => a.name === b.name),
  )

  const mounts = yield* Effect.forEach(
    pathDependencies,
    (dependency) =>
      Effect.gen(function* () {
        const directory = yield* Fetch.checkout(cache, { url: dependency.repository, commit: dependency.commit })

        yield* fs.makeDirectory(path.join(bun, "vendor", dependency.name), { recursive: true })

        return ["-v", `${directory}:/work/bun/vendor/${dependency.name}:ro`]
      }),
    { concurrency: 1 },
  )

  yield* fs.makeDirectory(cargoHome, { recursive: true })

  const perTarget = yield* Effect.forEach(
    targets,
    (target) =>
      Effect.gen(function* () {
        const output = yield* runForStdout(
          ChildProcess.make(
            "docker",
            [
              "run",
              "--rm",
              "--user",
              dockerUser,
              "-e",
              "HOME=/tmp",
              "-e",
              "CARGO_HOME=/cargo",
              "-e",
              `RUSTUP_TOOLCHAIN=${toolchain.toolchain.channel}`,
              "-v",
              `${bun}:/work/bun:ro`,
              ...Array.flatten(mounts),
              "-v",
              `${cargoHome}:/cargo`,
              "-w",
              "/work/bun",
              image,
              "cargo",
              "metadata",
              "--locked",
              "--format-version",
              "1",
              "--filter-platform",
              rustTriple[target.id],
            ],
            { forceKillAfter: dockerStopGrace },
          ),
          `cargo metadata (${rustTriple[target.id]})`,
        )

        const metadata = yield* decodeCargoMetadata(output).pipe(
          Effect.mapError((cause) =>
            ThirdPartyError.UnreadableInput.make({ input: `cargo metadata for ${target.id}`, cause }),
          ),
        )

        const linked = yield* linkedCrates(metadata, pathDependencies)

        return Array.map(linked, (crate) => [target.id, crate] as const)
      }),
    { concurrency: 1 },
  )

  const locked = { package: [...lock.package, ...library.lock.package] }

  return yield* Effect.forEach(
    targetsOf([...Array.flatten(perTarget), ...library.crates], (crate) => `${crate.name} ${crate.version}`),
    ([crate, crateTargets]) => crateComponent({ cache, sources, lock: locked, crate, crateTargets }),
    { concurrency: 8 },
  ).pipe(Effect.map(combine))
})

type RustLibrary = {
  readonly part: Part
  readonly crates: ReadonlyArray<readonly [ThirdPartySchema.TargetId, Crate]>
  readonly lock: CargoLock
}

type PathDependency = { readonly name: string; readonly repository: string; readonly commit: string }

const closureOf = (metadata: CargoMetadata, roots: ReadonlyArray<string>) => {
  const packages = Record.fromIterableBy(metadata.packages, (crate) => crate.id)
  const nodes = Record.fromIterableBy(metadata.resolve.nodes, (node) => node.id)

  const visit = (pending: ReadonlyArray<string>, seen: ReadonlySet<string>): ReadonlySet<string> => {
    const [next, ...rest] = pending

    if (next === undefined) {
      return seen
    }

    if (seen.has(next)) {
      return visit(rest, seen)
    }

    const normal = Function.pipe(
      Record.get(nodes, next),
      Option.map((node) => node.deps),
      Option.toArray,
      Array.flatten,
      Array.filter((dep) => Array.some(dep.dep_kinds, (kind) => kind.kind === null)),
      Array.map((dep) => dep.pkg),
    )

    return visit([...rest, ...normal], new Set([...seen, next]))
  }

  return Function.pipe(
    [...visit(roots, new Set())],
    Array.map((id) => Record.get(packages, id)),
    Array.getSomes,
  )
}

const crateRegistry = "registry+https://github.com/rust-lang/crates.io-index"

const linkedCrates = Effect.fnUntraced(function* (
  metadata: CargoMetadata,
  pathDependencies: ReadonlyArray<{ readonly name: string }>,
) {
  const root = yield* Effect.fromOption(
    Array.findFirst(metadata.packages, (crate) => crate.name === "bun_runtime" && crate.source === null),
    () => ThirdPartyError.UnreadableInput.make({ input: "cargo metadata", detail: "no bun_runtime package" }),
  )

  const closure = closureOf(metadata, [root.id])

  const vendored = (crate: Crate) =>
    Array.some(pathDependencies, (dependency) => crate.manifest_path.startsWith(`/work/bun/vendor/${dependency.name}/`))

  const unexpected = Array.filter(closure, (crate) =>
    crate.source === null
      ? crate.manifest_path.startsWith("/work/bun/vendor/") && !vendored(crate)
      : crate.source !== crateRegistry,
  )

  if (Array.isReadonlyArrayNonEmpty(unexpected)) {
    return yield* ThirdPartyError.UnreadableInput.make({
      input: "cargo metadata",
      detail: `crates from an unexpected source: ${Function.pipe(
        unexpected,
        Array.map((crate) => crate.id),
        Array.join(", "),
      )}`,
    })
  }

  return Array.filter(closure, (crate) => crate.source !== null)
})

const crateComponent = Effect.fnUntraced(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly lock: CargoLock
  readonly crate: Crate
  readonly crateTargets: ReadonlyArray<ThirdPartySchema.TargetId>
}) {
  const { cache, sources, lock, crate, crateTargets } = input
  const path = yield* Path.Path
  const name = `${crate.name}-${crate.version}`
  const url = `https://static.crates.io/crates/${crate.name}/${name}.crate`
  const license = crate.license ?? ""

  const draft = (texts: ReadonlyArray<Text>, maybeNote: Option.Option<string>): Draft => ({
    name: crate.name,
    kind: "crate",
    version: crate.version,
    source: url,
    license,
    targets: crateTargets,
    texts,
    note: maybeNote,
  })

  const checksum = yield* Array.findFirst(
    lock.package,
    (locked) => locked.name === crate.name && locked.version === crate.version,
  ).pipe(
    Option.flatMap((locked) => Option.fromUndefinedOr(locked.checksum)),
    Effect.fromOption(() =>
      ThirdPartyError.UnreadableInput.make({ input: "Cargo.lock", detail: `no checksum for ${name}` }),
    ),
  )

  const archive = yield* Fetch.download(url, {
    file: path.join(cache, "downloads", "crates", `${name}.crate`),
    digest: {
      algorithm: "SHA-256",
      hex: checksum,
    },
  })

  const extracted = yield* Fetch.extract(archive, [])
  const directory = path.join(extracted, name)

  const scanned = yield* scanTree({
    tree: `crate/${crate.name}@${crate.version}`,
    source: url,
    directory,
    mode: "files",
  })

  const part = (component: Draft): Part => ({ drafts: [component], trees: [scanned] })

  const listed = Array.findFirst(
    sources.components,
    (component) =>
      component.source.kind === "crate" &&
      component.source.name === crate.name &&
      component.source.version === crate.version,
  ).pipe(Option.getOrUndefined)

  if (listed !== undefined) {
    return part(
      draft(
        Array.map(listed.texts, (text) => Text.Referenced({ path: text })),
        Option.some("MPL-2.0; its texts and sources are listed in sources.json"),
      ),
    )
  }

  const texts = yield* licenseFilesIn(directory)

  if (Array.isReadonlyArrayNonEmpty(texts)) {
    return part(draft(texts, Option.none()))
  }

  if (license === "" || Array.isReadonlyArrayEmpty(crate.authors)) {
    return yield* ThirdPartyError.LicenseTextMissing.make({
      component: name,
      detail: "no license file, license or authors",
    })
  }

  const holders = Array.map(crate.authors, (author) => author.replace(/\s*<[^>]*>/, ""))

  const standardTexts = yield* spdxTexts(cache, {
    component: name,
    expression: license,
    holder: Array.join(holders, ", "),
  })

  return part(draft(standardTexts, Option.some(spdxNote("its Cargo.toml authors"))))
}, Effect.scoped)

const rustLibraryCrates = Effect.fnUntraced(function* (metadata: CargoMetadata) {
  const roots = Array.filter(
    metadata.packages,
    (crate) => crate.source === null && Array.contains(rustLibrary.roots, crate.name),
  )

  if (roots.length !== rustLibrary.roots.length) {
    return yield* ThirdPartyError.UnreadableInput.make({
      input: "cargo metadata of the Rust standard library",
      detail: `no ${Array.join(rustLibrary.roots, " and ")} packages`,
    })
  }

  const closure = closureOf(
    metadata,
    Array.map(roots, (crate) => crate.id),
  )

  const unexpected = Array.filter(closure, (crate) =>
    crate.source === null ? !crate.manifest_path.includes("/rust/library/") : crate.source !== crateRegistry,
  )

  if (Array.isReadonlyArrayNonEmpty(unexpected)) {
    return yield* ThirdPartyError.UnreadableInput.make({
      input: "cargo metadata of the Rust standard library",
      detail: `crates from an unexpected source: ${Function.pipe(
        unexpected,
        Array.map((crate) => crate.id),
        Array.join(", "),
      )}`,
    })
  }

  return closure
})

const libraryDirectory = (crate: Crate) =>
  crate.manifest_path.slice(crate.manifest_path.indexOf("/rust/library/") + "/rust/".length, -"/Cargo.toml".length)

const modulePath = /^([^:]+):#\[path *= *"([^"]+)"\]$/

const sourcesOutside = Effect.fnUntraced(function* (
  directory: string,
  input: {
    readonly crates: ReadonlyArray<string>
    readonly scanned: ReadonlyArray<string>
  },
) {
  const { crates, scanned } = input
  const path = yield* Path.Path

  const found = yield* runForStdout(
    ChildProcess.make(
      "git",
      [
        "-C",
        directory,
        "--git-dir",
        ".git",
        "--work-tree",
        ".",
        "grep",
        "-o",
        "-E",
        globalThis.String.raw`#\[path *= *"[^"]+"\]`,
        "--",
        ...crates,
      ],
      { forceKillAfter: "5 seconds" },
    ),
    "git grep #[path]",
  )

  return Function.pipe(
    String.trimEnd(found),
    String.split("\n"),
    Array.filterMap((line) => {
      const [, file = "", module = ""] = modulePath.exec(line) ?? []
      const target = path.normalize(path.join(path.dirname(file), module))

      return Array.some(scanned, (root) => target.startsWith(`${root}/`))
        ? Result.failVoid
        : Result.succeed(`${file}: ${module}`)
    }),
  )
})

const shipped = (texts: ReadonlyArray<Fetch.FileBytes>, root: string) =>
  Array.map(texts, (file) =>
    Text.Shipped({ path: file.path.slice(root === "" ? 0 : root.length + 1), bytes: file.bytes }),
  )

const rustLibraryComponents = Effect.fn("BunThirdParty.rustLibraryComponents")(function* (input: {
  readonly cache: string
  readonly bun: string
  readonly image: string
}) {
  const { cache, bun, image } = input
  const path = yield* Path.Path
  const toolchain = yield* decodeFile(RustToolchain, { file: path.join(bun, "rust-toolchain.toml"), format: "toml" })
  const { repository, std, builtins, backtrace } = rustLibrary

  const rustup = [
    "run",
    "--rm",
    "--network",
    "none",
    "--user",
    dockerUser,
    "-e",
    "HOME=/tmp",
    "-e",
    "CARGO_HOME=/tmp/cargo",
    "-e",
    `RUSTUP_TOOLCHAIN=${toolchain.toolchain.channel}`,
    image,
  ]

  const version = yield* runForStdout(
    ChildProcess.make("docker", [...rustup, "rustc", "-vV"], { forceKillAfter: dockerStopGrace }),
    "rustc -vV",
  )

  const commit = yield* Effect.fromOption(Option.fromNullishOr(rustCommit.exec(version)?.[1]), () =>
    ThirdPartyError.UnreadableInput.make({ input: "rustc -vV", detail: version }),
  )

  const release = String.split(version, "\n")[0] ?? ""
  const fetched = yield* Fetch.fetchCommit(cache, { url: repository, ref: commit })
  const lockInput = `library/Cargo.lock at ${repository}@${fetched}`

  const lockFiles = yield* Fetch.readTree(cache, { url: repository, commit: fetched, paths: ["library/Cargo.lock"] })

  const lock = yield* decodeText(CargoLock, {
    text: Function.pipe(
      lockFiles,
      Array.map((file) => new TextDecoder().decode(file.bytes)),
      Array.join(""),
    ),
    name: lockInput,
    format: "toml",
  })

  const perTarget = yield* Effect.forEach(
    targets,
    (target) =>
      Effect.gen(function* () {
        const triple = rustTriple[target.id]

        const output = yield* runForStdout(
          ChildProcess.make("docker", [...rustup, "sh", "-c", rustLibraryMetadata, "sh", triple], {
            forceKillAfter: dockerStopGrace,
          }),
          `cargo metadata (Rust standard library, ${triple})`,
        )

        const metadata = yield* decodeCargoMetadata(output).pipe(
          Effect.mapError((cause) =>
            ThirdPartyError.UnreadableInput.make({
              input: `cargo metadata of the Rust standard library for ${triple}`,
              cause,
            }),
          ),
        )

        const crates = yield* rustLibraryCrates(metadata)

        return Array.map(crates, (crate) => [target.id, crate] as const)
      }),
    { concurrency: 1 },
  )

  const linked = Array.flatten(perTarget)

  const inTree = targetsOf(
    Array.filter(linked, ([, crate]) => crate.source === null),
    (crate) => `${crate.name} ${crate.version}`,
  )

  const unlocked = Array.filter(
    inTree,
    ([crate]) => !Array.some(lock.package, (locked) => locked.name === crate.name && locked.version === crate.version),
  )

  if (Array.isReadonlyArrayNonEmpty(unlocked)) {
    return yield* ThirdPartyError.UnreadableInput.make({
      input: lockInput,
      detail: `rust-src crates it does not lock: ${Function.pipe(
        unlocked,
        Array.map(([crate]) => `${crate.name} ${crate.version}`),
        Array.join(", "),
      )}`,
    })
  }

  const stdCrates = Array.filter(inTree, ([crate]) => crate.name !== builtins.name)

  const unclassified = Array.findFirst(stdCrates, ([crate]) => crate.license !== rustLibrary.crateLicense).pipe(
    Option.getOrUndefined,
  )

  if (unclassified !== undefined) {
    const [crate] = unclassified

    return yield* ThirdPartyError.UnclassifiedDependency.make({
      dependency: crate.name,
      kind: "Rust standard library crate",
    })
  }

  const [compilerBuiltins, builtinsTargets] = yield* Effect.fromOption(
    Array.findFirst(inTree, ([crate]) => crate.name === builtins.name),
    () =>
      ThirdPartyError.UnreadableInput.make({
        input: "cargo metadata of the Rust standard library",
        detail: `no ${builtins.name}`,
      }),
  )

  const submodules = yield* Fetch.listTree(cache, {
    url: repository,
    commit: fetched,
    directory: path.dirname(backtrace.gitlink),
  })

  const submodule = yield* Effect.fromOption(
    Array.findFirst(submodules, (entry) => entry.type === "commit" && entry.name === path.basename(backtrace.gitlink)),
    () =>
      ThirdPartyError.UnreadableInput.make({
        input: `${repository}@${fetched}`,
        detail: `no ${backtrace.gitlink} submodule`,
      }),
  )

  const stdTrees = Array.sort(
    [...Array.map(stdCrates, ([crate]) => libraryDirectory(crate)), ...std.included],
    Order.String,
  )

  const builtinsTrees = [libraryDirectory(compilerBuiltins), ...builtins.included]
  const scanned = [...stdTrees, ...builtinsTrees]
  const directory = yield* Fetch.checkout(cache, { url: repository, commit: fetched, sparse: scanned })

  const outside = yield* sourcesOutside(directory, {
    crates: Array.map(inTree, ([crate]) => libraryDirectory(crate)),
    scanned: [...scanned, `${backtrace.gitlink}/${backtrace.included}`],
  })

  if (Array.isReadonlyArrayNonEmpty(outside)) {
    return yield* ThirdPartyError.UnreadableInput.make({
      input: `${repository}@${fetched}`,
      detail: `Rust standard library modules from directories the generator does not scan or license: ${Array.join(outside, ", ")}`,
    })
  }

  const source = githubTree(repository, { commit: fetched, root: "" })
  const stdTree = yield* scanTree({ tree: `rust/${std.name}`, source, directory, mode: "tracked", paths: stdTrees })

  const builtinsTree = yield* scanTree({
    tree: `rust/${builtins.name}`,
    source,
    directory,
    mode: "tracked",
    paths: builtinsTrees,
  })

  const backtraceFetched = yield* Fetch.fetchCommit(cache, { url: backtrace.repository, ref: submodule.object })

  const backtraceDirectory = yield* Fetch.checkout(cache, {
    url: backtrace.repository,
    commit: backtraceFetched,
    sparse: [backtrace.included],
  })

  const backtraceTree = yield* scanTree({
    tree: `rust/${backtrace.name}`,
    source: githubTree(backtrace.repository, { commit: backtraceFetched, root: "" }),
    directory: backtraceDirectory,
    mode: "tracked",
    paths: [backtrace.included],
  })

  const stdTexts = yield* Fetch.readTree(cache, { url: repository, commit: fetched, paths: std.texts })

  const builtinsTexts = yield* Fetch.readTree(cache, {
    url: repository,
    commit: fetched,
    paths: Array.map(builtins.texts, (file) => `${builtins.root}/${file}`),
  })

  const backtraceTexts = yield* Fetch.readTree(cache, {
    url: backtrace.repository,
    commit: backtraceFetched,
    paths: backtrace.texts,
  })

  const stdNames = Array.map(stdCrates, ([crate]) => crate.name)
  const sortedStdNames = Array.sort(stdNames, Order.String)

  const rustStd: Draft = {
    name: std.name,
    kind: "rust",
    version: fetched,
    source: githubTree(repository, { commit: fetched, root: "library" }),
    license: std.license,
    targets: Array.filter(allTargets, (target) =>
      Array.some(stdCrates, ([, crateTargets]) => Array.contains(crateTargets, target)),
    ),
    texts: shipped(stdTexts, ""),
    note: Option.some(
      `The Rust standard library crates ${Array.join(sortedStdNames, ", ")}, with the modules they include from ${Array.join(std.included, ", ")}, from ${release}'s rust-src, which Bun's release build compiles with -Zbuild-std into bun_runtime`,
    ),
  }

  const compilerBuiltinsDraft: Draft = {
    name: builtins.name,
    kind: "rust",
    version: compilerBuiltins.version,
    source: githubTree(repository, { commit: fetched, root: builtins.root }),
    license: compilerBuiltins.license ?? "",
    targets: builtinsTargets,
    texts: shipped(builtinsTexts, builtins.root),
    note: Option.some(
      `The Rust standard library's compiler intrinsics from ${release}'s rust-src, with the libm sources it includes from ${Array.join(builtins.included, ", ")}`,
    ),
  }

  const backtraceDraft: Draft = {
    name: backtrace.name,
    kind: "rust",
    version: backtraceFetched,
    source: githubTree(backtrace.repository, { commit: backtraceFetched, root: backtrace.included }),
    license: backtrace.license,
    targets: rustStd.targets,
    texts: shipped(backtraceTexts, ""),
    note: Option.some(
      `The Rust standard library's backtrace_rs module, which std includes from ${backtrace.gitlink}/${backtrace.included}, the rust-lang/backtrace-rs submodule of ${release}'s source`,
    ),
  }

  const library: RustLibrary = {
    part: { drafts: [rustStd, compilerBuiltinsDraft, backtraceDraft], trees: [stdTree, builtinsTree, backtraceTree] },
    crates: Array.filter(linked, ([, crate]) => crate.source !== null),
    lock,
  }

  return library
})

const parentKey = (key: string) => {
  const segments = String.split(key, "/")
  const scoped = segments.length >= 2 && (segments.at(-2) ?? "").startsWith("@")

  return Function.pipe(segments, Array.dropRight(scoped ? 2 : 1), Array.join("/"))
}

const sameCalls = Array.makeEquivalence(String.Equivalence)

const packageInstall = /emitPackageInstall\(n, cfg, ([^)]*)\)/g

const installedDirectory =
  /const sourceDir = resolve\(cfg\.cwd, ((?:"[^"]+"(?:, )?)+)\);\s*const installStamp = emitPackageInstall\(n, cfg, sourceDir\);/g

/**
 * The package directories whose npm dependencies Bun's build installs and bundles into the runtime: every
 * `emitPackageInstall` caller in `scripts/build/codegen.ts` except the root install, which holds the build tools.
 */
export const npmRoots = Effect.fnUntraced(function* (codegen: string) {
  const calls = Function.pipe(
    codegen.matchAll(packageInstall),
    Array.fromIterable,
    Array.map((match) => match[1] ?? ""),
  )

  const roots = Function.pipe(
    codegen.matchAll(installedDirectory),
    Array.fromIterable,
    Array.map((match) =>
      Function.pipe(
        (match[1] ?? "").matchAll(/"([^"]+)"/g),
        Array.fromIterable,
        Array.map((segment) => segment[1] ?? ""),
        Array.join("/"),
      ),
    ),
  )

  const expected = ["cfg.cwd", ...Array.map(roots, () => "sourceDir")]

  if (
    Array.isReadonlyArrayEmpty(roots) ||
    !sameCalls(Array.sort(calls, Order.String), Array.sort(expected, Order.String))
  ) {
    return yield* ThirdPartyError.UnreadableInput.make({
      input: "scripts/build/codegen.ts",
      detail: `emitPackageInstall is called with ${Array.join(calls, ", ")}; the generator reads the root install as build tools and a "const sourceDir = resolve(cfg.cwd, ...)" directory for each other call`,
    })
  }

  return roots
})

const npmComponents = Effect.fn("BunThirdParty.npmComponents")(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly bun: string
}) {
  const { cache, sources, bun } = input
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const codegen = yield* fs.readFileString(path.join(bun, "scripts", "build", "codegen.ts"))
  const roots = yield* npmRoots(codegen)

  const lockedIn = Effect.fnUntraced(function* (root: string) {
    const directory = path.join(bun, root)
    const lockfile = `${root}/bun.lock`
    const manifest = yield* decodeFile(NpmManifest, { file: path.join(directory, "package.json"), format: "json" })
    const lock = yield* decodeFile(BunLock, { file: path.join(directory, "bun.lock"), format: "jsonc" })

    const resolve = (from: string, name: string): Option.Option<readonly [string, LockedPackage]> => {
      const key = from === "" ? name : `${from}/${name}`

      return Record.get(lock.packages, key).pipe(
        Option.map((locked) => [key, locked] as const),
        Option.orElse(() => (from === "" ? Option.none() : resolve(parentKey(from), name))),
      )
    }

    const visit = Effect.fnUntraced(function* (
      pending: ReadonlyArray<readonly [string, string]>,
      seen: Record.ReadonlyRecord<string, LockedPackage>,
    ): Effect.fn.Return<Record.ReadonlyRecord<string, LockedPackage>, ThirdPartyError.UnreadableInput> {
      const [next, ...rest] = pending

      if (next === undefined) {
        return seen
      }

      const [from, name] = next

      const [key, locked] = yield* Effect.fromOption(resolve(from, name), () =>
        ThirdPartyError.UnreadableInput.make({
          input: lockfile,
          detail: `${name} (from ${from || "the root"}) is not locked`,
        }),
      )

      if (Record.has(seen, key)) {
        return yield* visit(rest, seen)
      }

      const children = Record.keys({ ...locked[2].dependencies, ...locked[2].optionalDependencies })

      return yield* visit([...rest, ...Array.map(children, (child) => [key, child] as const)], {
        ...seen,
        [key]: locked,
      })
    })

    const direct = Function.pipe(
      manifest.dependencies,
      Record.keys,
      Array.map((name) => ["", name] as const),
    )

    const reached = yield* visit(direct, {})

    return Record.values(reached)
  })

  const embeddedTypes = yield* decodeFile(EmbeddedTypesLock, { file: path.join(bun, "bun.lock"), format: "jsonc" })

  const bundled = yield* Effect.forEach(roots, lockedIn, { concurrency: 1 })

  const packages = Array.dedupeWith(
    [...Array.flatten(bundled), ...Record.values(embeddedTypes.packages)],
    (a, b) => a[0] === b[0],
  )

  return yield* Effect.forEach(packages, (entry) => npmComponent({ cache, sources, locked: entry }), {
    concurrency: 8,
  }).pipe(Effect.map(combine))
})

const npmComponent = Effect.fnUntraced(function* (input: {
  readonly cache: string
  readonly sources: ThirdPartySchema.BunSources
  readonly locked: LockedPackage
}) {
  const { cache, sources, locked } = input
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const [identifier, , , integrity] = locked
  const at = identifier.lastIndexOf("@")
  const name = identifier.slice(0, at)
  const version = identifier.slice(at + 1)
  const basename = Function.pipe(name, String.split("/"), Array.lastNonEmpty)
  const url = `https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz`

  const digest = yield* Effect.fromResult(Base64.decode(integrity.replace(/^sha512-/, ""))).pipe(
    Effect.mapBoth({
      onSuccess: (bytes): Fetch.Digest => ({ algorithm: "SHA-512", hex: Hex.encode(bytes) }),
      onFailure: (cause) =>
        ThirdPartyError.UnreadableInput.make({ input: `bun.lock integrity of ${identifier}`, cause }),
    }),
  )

  const archive = yield* Fetch.download(url, {
    file: path.join(cache, "downloads", "npm", `${name.replace("/", "__")}-${version}.tgz`),
    digest,
  })

  const directory = yield* Fetch.extract(archive, [])
  const [top = ""] = yield* fs.readDirectory(directory)
  const packageRoot = path.join(directory, top)
  const manifest = yield* decodeFile(PackageJson, { file: path.join(packageRoot, "package.json"), format: "json" })

  const license = Option.match(Option.fromUndefinedOr(manifest.license), {
    onNone: () => "",
    onSome: (value) => (Predicate.isString(value) ? value : value.type),
  })

  const scanned = yield* scanTree({
    tree: `npm/${name}@${version}`,
    source: url,
    directory: packageRoot,
    mode: "files",
  })

  const draft = (shippedTexts: ReadonlyArray<Text>, maybeNote: Option.Option<string>): Part => ({
    drafts: [
      { name, kind: "npm", version, source: url, license, targets: allTargets, texts: shippedTexts, note: maybeNote },
    ],
    trees: [scanned],
  })

  const listed = Array.findFirst(
    sources.components,
    (component) => component.source.kind === "archive" && component.source.url === url,
  ).pipe(Option.getOrUndefined)

  if (listed !== undefined) {
    return draft(
      Array.map(listed.texts, (text) => Text.Referenced({ path: text })),
      Option.some(`${Array.join(listed.licenses, " AND ")}; its texts and sources are listed in sources.json`),
    )
  }

  const texts = yield* licenseFilesIn(packageRoot)

  if (Array.isReadonlyArrayNonEmpty(texts)) {
    return draft(texts, Option.none())
  }

  const { author } = manifest

  if (license === "" || author === undefined) {
    return yield* ThirdPartyError.LicenseTextMissing.make({
      component: identifier,
      detail: "no license file, license or author",
    })
  }

  const holder = (Predicate.isString(author) ? author : author.name).replaceAll(/\s*[<(][^>)]*[>)]/g, "")
  const standardTexts = yield* spdxTexts(cache, { component: identifier, expression: license, holder })

  return draft(standardTexts, Option.some(spdxNote("its package.json author")))
}, Effect.scoped)

const componentNamed = (sources: ThirdPartySchema.BunSources, name: string) =>
  Effect.fromOption(
    Array.findFirst(sources.components, (component) => component.name === name),
    () => ThirdPartyError.UnreadableInput.make({ input: "sources.json", detail: `no ${name} component` }),
  )

const icuComponent = Effect.fn("BunThirdParty.icuComponent")(function* (
  cache: string,
  sources: ThirdPartySchema.BunSources,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const icu = yield* componentNamed(sources, "icu").pipe(
    Effect.map((component) => component.source),
    Effect.filterOrFail(
      (source) => source.kind === "archive",
      () => ThirdPartyError.UnreadableInput.make({ input: "sources.json", detail: "icu is not an archive" }),
    ),
  )

  const file = Function.pipe(icu.url, String.split("/"), Array.lastNonEmpty)

  const archive = yield* Fetch.download(icu.url, {
    file: path.join(cache, "downloads", file),
    digest: {
      algorithm: "SHA-256",
      hex: icu.sha256,
    },
  })

  const directory = yield* Fetch.extract(archive, [])
  const bytes = yield* fs.readFile(path.join(directory, "icu", "LICENSE"))
  const scanned = yield* scanTree({ tree: "icu", source: icu.url, directory, mode: "files" })

  const draft: Draft = {
    name: "icu4c",
    kind: "icu",
    version: file.replace(/^icu4c-/, "").replace(/-sources\.tgz$/, ""),
    source: icu.url,
    license: "Unicode-3.0",
    targets: linuxTargets,
    texts: [Text.Shipped({ path: "LICENSE", bytes })],
    note: Option.some(
      "Its data are linked into the Linux executables and Bun's src/icu derives from its code; macOS uses the system ICU",
    ),
  }

  const part: Part = { drafts: [draft], trees: [scanned] }

  return part
}, Effect.scoped)

const treeComponents = Effect.fnUntraced(function* (
  cache: string,
  input: {
    readonly kind: "bun" | "webkit"
    readonly repository: string
    readonly commit: string
    readonly entries: ReadonlyArray<TreeLicense>
  },
) {
  const { kind, repository, commit, entries } = input
  const fetched = yield* Fetch.fetchCommit(cache, { url: repository, ref: commit })

  return yield* Effect.forEach(
    entries,
    (entry) =>
      Effect.map(
        Fetch.readTree(cache, {
          url: repository,
          commit: fetched,
          paths: Array.map(entry.files, (file) => `${entry.root}/${file}`),
        }),
        (files): Draft => ({
          name: entry.name,
          kind,
          version: fetched,
          source: githubTree(repository, { commit: fetched, root: entry.root }),
          license: entry.license,
          targets: allTargets,
          texts: Array.map(files, (file) =>
            Text.Shipped({ path: file.path.slice(entry.root.length + 1), bytes: file.bytes }),
          ),
          note: Option.none(),
        }),
      ),
    { concurrency: 1 },
  )
})

const certificatesComponent = (sources: ThirdPartySchema.BunSources) =>
  componentNamed(sources, "mozilla-root-certificates").pipe(
    Effect.map((certificates): Draft => ({
      name: certificates.name,
      kind: "bun",
      version: sources.bun.commit,
      source: githubTree(sources.bun.repository, {
        commit: sources.bun.commit,
        root: "packages/bun-usockets/certdata.txt",
      }),
      license: Array.join(certificates.licenses, " AND "),
      targets: allTargets,
      texts: Array.map(certificates.texts, (path) => Text.Referenced({ path })),
      note: Option.some(
        "Mozilla's root certificate list, compiled into Bun's bundled root store; its texts and sources are listed in sources.json",
      ),
    })),
  )

const kinds: ReadonlyArray<ThirdPartySchema.ComponentKind> = [
  "dependency",
  "port",
  "crate",
  "npm",
  "icu",
  "bun",
  "webkit",
  "rust",
]

const draftOrder = Order.combine(
  Order.mapInput(Order.Number, (draft: Draft) => kinds.indexOf(draft.kind)),
  Order.combine(
    Order.mapInput(Order.String, (draft: Draft) => draft.name),
    Order.mapInput(Order.String, (draft: Draft) => draft.version),
  ),
)

const directoryOf = (draft: Draft) => {
  const name = draft.name.replace("/", "__")

  return draft.kind === "crate" || draft.kind === "npm"
    ? `third-party/${draft.kind}/${name}-${draft.version}`
    : `third-party/${draft.kind}/${name}`
}

const classifyScan = Effect.fnUntraced(function* (trees: ReadonlyArray<ScannedTree>) {
  const classified = Array.map(Array.sort(trees, treeOrder), (scanned) => ({
    tree: scanned.tree,
    source: scanned.source,
    paths: scanned.paths,
    hits: Array.map(scanned.hits, (hit) => ({ ...hit, rules: rulesFor({ tree: scanned.tree, hit }) })),
  }))

  const unclassified = Array.flatMap(classified, (scanned) =>
    Array.filterMap(scanned.hits, (hit) =>
      hit.rules.length === 1 ? Result.failVoid : Result.succeed(`${scanned.tree}:${hit.path} ${hit.family}`),
    ),
  )

  if (Array.isReadonlyArrayNonEmpty(unclassified)) {
    return yield* ThirdPartyError.UnclassifiedCopyleft.make({ hits: unclassified })
  }

  const scan = Array.map(classified, (scanned): ThirdPartySchema.CopyleftTree => ({
    ...scanned,
    hits: Array.flatMap(scanned.hits, (ruled) => {
      const { rules, ...hit } = ruled

      return Array.map(rules, (rule) => ({ ...hit, classification: rule.classification }))
    }),
  }))

  return scan
})

const treeOrder = Order.mapInput(Order.String, (scanned: ScannedTree) => scanned.tree)

const finish = Effect.fnUntraced(function* (input: {
  readonly sources: ThirdPartySchema.BunSources
  readonly drafts: ReadonlyArray<Draft>
  readonly trees: ReadonlyArray<ScannedTree>
}) {
  const { sources, drafts, trees } = input
  const sorted = Array.sort(drafts, draftOrder)

  const components = yield* Effect.forEach(
    sorted,
    (draft) =>
      Effect.gen(function* () {
        const files = yield* Effect.forEach(
          draft.texts,
          (text) =>
            Text.$match(text, {
              Shipped: (file) =>
                Effect.map(sha256(file.bytes), (digest) => ({
                  path: `${directoryOf(draft)}/${file.path}`,
                  sha256: digest,
                  bytes: Option.some(file.bytes),
                })),
              Referenced: (file) =>
                Effect.fromOption(
                  Array.findFirst(sources.texts, (listed) => listed.path === file.path),
                  () =>
                    ThirdPartyError.LicenseTextMissing.make({
                      component: draft.name,
                      detail: `${file.path} is not in sources.json`,
                    }),
                ).pipe(
                  Effect.map((listed) => ({
                    path: file.path,
                    sha256: listed.sha256,
                    bytes: Option.none<Uint8Array>(),
                  })),
                ),
            }),
          { concurrency: 1 },
        ).pipe(
          Effect.filterOrFail(Array.isReadonlyArrayNonEmpty, () =>
            ThirdPartyError.LicenseTextMissing.make({ component: draft.name, detail: "no license text" }),
          ),
        )

        return { draft, files }
      }),
    { concurrency: 1 },
  )

  const index = Array.map(components, (component): ThirdPartySchema.Component => {
    const { draft, files } = component

    return {
      name: draft.name,
      kind: draft.kind,
      version: draft.version,
      source: draft.source,
      license: draft.license,
      targets: draft.targets,
      files: Array.map(files, (file) => ({ path: file.path, sha256: file.sha256 })),
      ...Option.match(draft.note, { onNone: () => ({}), onSome: (note) => ({ note }) }),
    }
  })

  const written = Function.pipe(
    components,
    Array.flatMap((component) => component.files),
    Array.map((file) => Option.map(file.bytes, (bytes) => ({ path: file.path, bytes }))),
    Array.getSomes,
  )

  const identifiers = yield* licenceCensus([
    ...Array.flatMap(trees, (scanned) =>
      Array.map(scanned.licences, (licence) => ({
        where: `${scanned.tree}:${licence.path}`,
        expression: licence.expression,
      })),
    ),
    ...Array.map(drafts, (draft) => ({
      where: `third-party.json ${draft.kind} ${draft.name} ${draft.version}`,
      expression: draft.license,
    })),
    ...Array.map(sources.components, (component) => ({
      where: `sources.json ${component.name}`,
      expression: Array.join(component.licenses, " AND "),
    })),
  ])

  const scan = yield* classifyScan(trees)
  const finished: Inventory = { components: index, files: written, identifiers, scan }

  return finished
})

/** Every third-party component of the Bun runtime that `licenses/bun/sources.json` pins, with its license texts. */
export const inventory = Effect.fn("BunThirdParty.inventory")(function* (cache: string, licenses: string) {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem

  const sources = yield* fs.readFileString(path.join(licenses, "sources.json")).pipe(
    Effect.flatMap(Schema.decodeEffect(ThirdPartySchema.BunSourcesJson)),
    Effect.mapError((cause) => ThirdPartyError.UnreadableInput.make({ input: "sources.json", cause })),
  )

  const image = `efftui-bun-rebuild:${sources.bun.version}`

  yield* runForStdout(
    ChildProcess.make("docker", ["image", "inspect", image], { forceKillAfter: dockerStopGrace }),
    `docker image inspect ${image}`,
  )

  const bun = yield* Fetch.checkout(cache, { url: sources.bun.repository, commit: sources.bun.commit })

  yield* Fetch.fetchCommit(cache, { url: spdx.repository, ref: spdx.commit })

  const evaluated = yield* bunDependencies({ cache, bun, image })

  const webkit = yield* componentNamed(sources, "webkit").pipe(
    Effect.map((component) => component.source),
    Effect.filterOrFail(
      (source) => source.kind === "git",
      () => ThirdPartyError.UnreadableInput.make({ input: "sources.json", detail: "webkit is not a git source" }),
    ),
  )

  const dependencies = yield* dependencyComponents({ cache, sources, bun, evaluated })
  const library = yield* rustLibraryComponents({ cache, bun, image })

  const [portDrafts, crates, npm, icu, bunDrafts, certificates, webkitDrafts, bunScan, webkitScan] = yield* Effect.all(
    [
      portComponents(cache),
      crateComponents({ cache, sources, bun, image, evaluated, library }),
      npmComponents({ cache, sources, bun }),
      icuComponent(cache, sources),
      treeComponents(cache, {
        kind: "bun",
        repository: sources.bun.repository,
        commit: sources.bun.commit,
        entries: bunTree,
      }),
      certificatesComponent(sources),
      treeComponents(cache, {
        kind: "webkit",
        repository: webkit.repository,
        commit: webkit.commit,
        entries: webkitTree,
      }),
      scanTree({
        tree: "bun",
        source: githubTree(sources.bun.repository, { commit: sources.bun.commit, root: "" }),
        directory: bun,
        mode: "tracked",
      }),
      Fetch.checkout(cache, { url: webkit.repository, commit: webkit.commit, sparse: webkitScanned }).pipe(
        Effect.flatMap((directory) =>
          scanTree({
            tree: "webkit",
            source: githubTree(webkit.repository, { commit: webkit.commit, root: "" }),
            directory,
            mode: "tracked",
            paths: webkitScanned,
          }),
        ),
      ),
    ],
    { concurrency: 2 },
  )

  const parts = combine([dependencies, crates, npm, icu, library.part])

  const finished = yield* finish({
    sources,
    drafts: [...parts.drafts, ...portDrafts, ...bunDrafts, certificates, ...webkitDrafts],
    trees: [...parts.trees, bunScan, webkitScan],
  })

  return { bun: { version: sources.bun.version, commit: sources.bun.commit }, ...finished }
})
