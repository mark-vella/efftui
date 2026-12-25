import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Formatter from "effect/Formatter"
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
import { run } from "@efftui/release/process.ts"
import { targets } from "@efftui/release/targets.ts"

import { rulesFor } from "./copyleft.ts"
import {
  AmbiguousSource,
  LicenseTextMissing,
  UnclassifiedCopyleft,
  UnclassifiedDependency,
  UnreadableInput,
} from "./error.ts"
import { licenceIds } from "./expression.ts"
import { checkout, download, extract, fetchCommit, listTree, readTree } from "./fetch.ts"
import type { Digest, FileBytes } from "./fetch.ts"
import { licenceCensus } from "./licences.ts"
import { scanTree } from "./scan.ts"
import type { ScannedTree } from "./scan.ts"
import { BunSourcesJson, TargetId as TargetIdSchema } from "./schema.ts"
import type { BunSources, Component, ComponentKind, CopyleftScan, TargetId } from "./schema.ts"

type Text = Data.TaggedEnum<{
  Shipped: { readonly path: string; readonly bytes: Uint8Array }
  Referenced: { readonly path: string }
}>

const Text = Data.taggedEnum<Text>()

type Draft = {
  readonly name: string
  readonly kind: ComponentKind
  readonly version: string
  readonly source: string
  readonly license: string
  readonly targets: ReadonlyArray<TargetId>
  readonly texts: ReadonlyArray<Text>
  readonly note: Option.Option<string>
}

type Part = { readonly drafts: ReadonlyArray<Draft>; readonly trees: ReadonlyArray<ScannedTree> }

export type Inventory = {
  readonly components: ReadonlyArray<Component>
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>
  readonly identifiers: CopyleftScan["identifiers"]
  readonly scan: CopyleftScan["trees"]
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
} as const satisfies Record.ReadonlyRecord<TargetId, string>

const allTargets = Array.map(targets, (target) => target.id)

const linuxTargets = Array.map(
  Array.filter(targets, (target) => target.os === "linux"),
  (target) => target.id,
)

const licenseFile = /^(licen[cs]e|copying|copyright|notice|authors|patents|unlicense)([.-].*)?$/i

const evaluateDependencies = `
import { mkdirSync, writeFileSync } from "node:fs"
const sdk = "/tmp/MacOSX.sdk"
mkdirSync(sdk + "/usr/include/sys", { recursive: true })
writeFileSync(sdk + "/usr/include/sys/syscall.h", "")
const { resolveConfig } = await import("/work/bun/scripts/build/config.ts")
const { allDeps } = await import("/work/bun/scripts/build/deps/index.ts")
const toolchain = {
  cc: "clang", cxx: "clang++", hostCc: undefined, hostCxx: undefined, clangVersion: "23.1.1", clangResourceDir: "/x",
  ar: "ar", ld: "ld.lld", ld64Lld: "ld64.lld", rustLlvmVersion: undefined, rustSysroot: undefined, rustHostTriple: undefined,
  strip: "strip", llvmStrip: "llvm-strip", nm: "nm", readobj: "llvm-readobj", objdump: "llvm-objdump", cxxfilt: "llvm-cxxfilt",
  dsymutil: "dsymutil", bun: "bun", jsRuntime: "bun", esbuild: "esbuild", ccache: undefined, cmake: "cmake",
  cargo: "cargo", cargoHome: undefined, rustupHome: undefined, msvcLinker: undefined, rc: undefined, nasm: undefined
}
const result = JSON.parse(process.argv[2]).map(({ target, os, arch }) => {
  const cfg = resolveConfig(
    { os, arch, abi: os === "linux" ? "gnu" : undefined, buildType: "Release", webkit: "prebuilt", linuxSysroot: "/", macosSdk: sdk },
    toolchain
  )
  return { target, dependencies: allDeps.filter((dep) => dep.enabled?.(cfg) ?? true).map((dep) => ({ name: dep.name, source: dep.source(cfg) })) }
})
console.log(JSON.stringify(result))
`

const DependencySource = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("github-archive"), repo: Schema.String, commit: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("prebuilt"), url: Schema.String, identity: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("in-tree"), path: Schema.String }),
])

type DependencySource = typeof DependencySource.Type

const Evaluated = Schema.Struct({
  target: TargetIdSchema,
  dependencies: Schema.Array(Schema.Struct({ name: Schema.String, source: DependencySource })),
}).pipe(Schema.Array, Schema.fromJsonString)

export type Evaluated = typeof Evaluated.Type

type Dependency = Evaluated[number]["dependencies"][number]

const CargoMetadata = Schema.fromJsonString(
  Schema.Struct({
    packages: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        version: Schema.String,
        license: Schema.NullOr(Schema.String),
        source: Schema.NullOr(Schema.String),
        manifest_path: Schema.String,
        authors: Schema.Array(Schema.String),
      }),
    ),
    resolve: Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          deps: Schema.Array(
            Schema.Struct({
              pkg: Schema.String,
              dep_kinds: Schema.Array(Schema.Struct({ kind: Schema.NullOr(Schema.String) })),
            }),
          ),
        }),
      ),
    }),
  }),
)

const CargoLock = Schema.Struct({
  package: Schema.Array(
    Schema.Struct({ name: Schema.String, version: Schema.String, checksum: Schema.optionalKey(Schema.String) }),
  ),
})

const RustToolchain = Schema.Struct({ toolchain: Schema.Struct({ channel: Schema.String }) })

const NpmManifest = Schema.Struct({ dependencies: Schema.Record(Schema.String, Schema.String) })

const LockedPackage = Schema.Tuple([
  Schema.String,
  Schema.Literal(""),
  Schema.Struct({
    dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    optionalDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
  Schema.String,
])

type LockedPackage = typeof LockedPackage.Type

const BunLock = Schema.Struct({ packages: Schema.Record(Schema.String, LockedPackage) })

/** The packages whose type declarations `src/codegen/builtins-manifest.ts` embeds, as Bun's root lockfile pins them. */
const EmbeddedTypesLock = Schema.Struct({
  packages: Schema.Struct({ "@types/node": LockedPackage, "undici-types": LockedPackage }),
})

const Person = Schema.Union([Schema.String, Schema.Struct({ name: Schema.String })])

const PackageJson = Schema.Struct({
  license: Schema.optionalKey(Schema.Union([Schema.String, Schema.Struct({ type: Schema.String })])),
  author: Schema.optionalKey(Person),
})

type TextFormat = "json" | "jsonc" | "toml"

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

const parseText = (input: { readonly text: string; readonly name: string; readonly format: TextFormat }) => {
  const unreadable = (cause: unknown) => UnreadableInput.make({ input: input.name, cause })

  return Match.value(input.format).pipe(
    Match.when("json", () => decodeJson(input.text).pipe(Effect.mapError(unreadable))),
    Match.when("jsonc", () => Effect.try({ try: () => Bun.JSONC.parse(input.text), catch: unreadable })),
    Match.when("toml", () => Effect.fromResult(Toml.parse(input.text)).pipe(Effect.mapError(unreadable))),
    Match.exhaustive,
  )
}

const decodeText = Effect.fnUntraced(function* <S extends Schema.Top>(
  schema: S & Schema.Decoder<S["Type"]>,
  text: string,
  input: string,
  format: TextFormat,
) {
  const parsed = yield* parseText({ text, name: input, format })

  return yield* Schema.decodeUnknownEffect(schema)(parsed).pipe(
    Effect.mapError((cause) => UnreadableInput.make({ input, cause })),
  )
})

const decodeFile = Effect.fnUntraced(function* <S extends Schema.Top>(
  schema: S & Schema.Decoder<S["Type"]>,
  file: string,
  format: TextFormat,
) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file)

  return yield* decodeText(schema, text, file, format)
})

const targetsOf = <A>(entries: ReadonlyArray<readonly [TargetId, A]>, key: (a: A) => string) =>
  Array.map(
    Record.values(Array.groupBy(entries, ([, value]) => key(value))),
    (group) =>
      [group[0][1], Array.filter(allTargets, (target) => Array.some(group, ([entry]) => entry === target))] as const,
  )

const githubTree = (repository: string, commit: string, root: string) =>
  `${repository}/tree/${commit}${root === "" ? "" : `/${root}`}`

const spdxTexts = Effect.fnUntraced(function* (cache: string, component: string, expression: string, holder: string) {
  const commit = yield* fetchCommit(cache, spdx.repository, spdx.commit)

  const tokens = yield* Effect.fromOption(licenceIds(expression), () =>
    LicenseTextMissing.make({ component, detail: `unreadable SPDX expression ${Formatter.formatJson(expression)}` }),
  )

  const ids = Array.map(tokens, (token) => token.id)

  const files = yield* readTree(
    cache,
    spdx.repository,
    commit,
    Array.map(ids, (id) => `text/${id}.txt`),
  )

  return yield* Effect.forEach(
    Array.zip(ids, files),
    ([id, file]) => {
      const template = new TextDecoder().decode(file.bytes)
      const text = template.replace("<year> <copyright holders>", holder).replace("<copyright holders>", holder)

      return /<(year|copyright)/.test(text)
        ? Effect.fail(LicenseTextMissing.make({ component, detail: `unfilled placeholder in SPDX ${id}` }))
        : Effect.succeed(Text.Shipped({ path: `${id}.txt`, bytes: new TextEncoder().encode(text) }))
    },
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

  const candidates: ReadonlyArray<string> = Array.appendAll(
    Array.filter(entries, (entry) => licenseFile.test(entry)),
    reuse,
  )

  const files = yield* Effect.filter(candidates, isFile)

  return yield* Effect.forEach(
    Array.sort(files, Order.String),
    (file) => Effect.map(fs.readFile(path.join(directory, file)), (bytes) => Text.Shipped({ path: file, bytes })),
    { concurrency: 1 },
  )
})

const BuildTargets = Schema.Struct({ target: TargetIdSchema, os: Schema.String, arch: Schema.String }).pipe(
  Schema.Array,
  Schema.fromJsonString,
)

const encodeBuildTargets = Schema.encodeEffect(BuildTargets)

const bunDependencies = Effect.fn("BunThirdParty.bunDependencies")(function* (
  cache: string,
  bun: string,
  image: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const evalDirectory = path.join(cache, "eval")

  yield* fs.makeDirectory(evalDirectory, { recursive: true })
  yield* fs.writeFileString(path.join(evalDirectory, "dependencies.ts"), evaluateDependencies)

  const input = yield* encodeBuildTargets(
    Array.map(targets, (target) => ({
      target: target.id,
      os: target.os,
      arch: target.cpu === "arm64" ? "aarch64" : "x64",
    })),
  )

  const output = yield* run(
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
        input,
      ],
      { forceKillAfter: dockerStopGrace },
    ),
    "docker run (Bun build dependencies)",
  )

  const last = Array.lastNonEmpty(String.split(String.trim(output), "\n"))

  return yield* Schema.decodeEffect(Evaluated)(last).pipe(
    Effect.mapError((cause) => UnreadableInput.make({ input: "Bun's build dependency list", cause })),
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

  const repositories = Array.flatMap(dependencies, (dependency) =>
    dependency.source.kind === "github-archive" ? [[dependency.source.repo, dependency] as const] : [],
  )

  const ambiguous = Array.appendAll(
    Record.toEntries(Array.groupBy(dependencies, (dependency) => dependency.name)),
    Record.toEntries(
      Record.map(
        Array.groupBy(repositories, ([repository]) => repository),
        (group) => Array.map(group, ([, dependency]) => dependency),
      ),
    ),
  )

  const maybeConflict = Array.findFirst(ambiguous, ([, group]) => Array.dedupe(Array.map(group, sourceOf)).length > 1)

  if (Option.isSome(maybeConflict)) {
    const [name, group] = maybeConflict.value

    return yield* AmbiguousSource.make({ dependencyOrRepository: name, sources: Array.map(group, sourceOf) })
  }

  return grouped
})

const dependencyComponents = Effect.fn("BunThirdParty.dependencyComponents")(function* (
  cache: string,
  sources: BunSources,
  bun: string,
  evaluated: Evaluated,
) {
  const grouped = yield* dependencyTargets(evaluated)

  const parts = yield* Effect.forEach(
    grouped,
    ([dependency, enabledOn]) =>
      dependencyComponent(cache, sources, bun, dependency.name, dependency.source, enabledOn),
    { concurrency: 4 },
  )

  return combine(parts)
})

const combine = (parts: ReadonlyArray<Part>): Part => ({
  drafts: Array.flatMap(parts, (part) => part.drafts),
  trees: Array.flatMap(parts, (part) => part.trees),
})

const classificationOf = (name: string, kind: string) =>
  Effect.fromOption(Record.get(dependencyLicenses, name), () => UnclassifiedDependency.make({ dependency: name, kind }))

type DependencyDraft = (
  version: string,
  url: string,
  license: string,
  texts: ReadonlyArray<Text>,
  note?: Option.Option<string>,
) => Draft

type Prebuilt = Extract<DependencySource, { readonly kind: "prebuilt" }>

type InTree = Extract<DependencySource, { readonly kind: "in-tree" }>

type GithubArchive = Extract<DependencySource, { readonly kind: "github-archive" }>

const dependencyComponent = (
  cache: string,
  sources: BunSources,
  bun: string,
  name: string,
  source: DependencySource,
  enabledOn: ReadonlyArray<TargetId>,
) => {
  const draft: DependencyDraft = (version, url, license, texts, note = Option.none()) => ({
    name,
    kind: "dependency",
    version,
    source: url,
    license,
    targets: enabledOn,
    texts,
    note,
  })

  return Match.value(source).pipe(
    Match.discriminatorsExhaustive("kind")({
      prebuilt: (prebuilt) => prebuiltDependency(cache, sources, name, prebuilt, draft),
      "in-tree": (inTree) => inTreeDependency(cache, sources, bun, name, inTree, draft),
      "github-archive": (archive) => archiveDependency(cache, sources, name, archive, draft),
    }),
  )
}

const prebuiltDependency = Effect.fnUntraced(function* (
  cache: string,
  sources: BunSources,
  name: string,
  source: Prebuilt,
  draft: DependencyDraft,
) {
  if (name === "WebKit") {
    const pinned = Array.some(
      sources.components,
      (component) =>
        component.name === "webkit" &&
        component.source.kind === "git" &&
        Array.contains(String.split(source.identity, "-"), component.source.commit),
    )

    if (!pinned) {
      return yield* LicenseTextMissing.make({
        component: name,
        detail: `prebuilt ${source.identity} is not the WebKit commit in sources.json`,
      })
    }

    const part: Part = { drafts: [], trees: [] }

    return part
  }

  const classification = yield* classificationOf(name, "prebuilt")

  if (name !== "nodejs") {
    return yield* UnclassifiedDependency.make({ dependency: name, kind: "prebuilt" })
  }

  const path = yield* Path.Path
  const repository = "https://github.com/nodejs/node"
  const commit = yield* fetchCommit(cache, repository, `refs/tags/v${source.identity}`)
  const files = yield* readTree(cache, repository, commit, ["LICENSE"])

  const headers = yield* Effect.fromOption(
    Array.findFirst(sources.buildSources, (build) =>
      build.source.kind === "archive" && build.source.url === source.url
        ? Option.some(build.source.sha256)
        : Option.none(),
    ),
    () => UnreadableInput.make({ input: "sources.json", detail: `no sha256 for ${source.url}` }),
  )

  const archive = yield* download(source.url, path.join(cache, "downloads", path.basename(source.url)), {
    algorithm: "SHA-256",
    hex: headers,
  })

  const headerFiles = yield* extract(archive, [])
  const scanned = yield* scanTree(`dependency/${name}`, source.url, headerFiles, "files")

  const part: Part = {
    drafts: [
      draft(
        source.identity,
        githubTree(repository, commit, ""),
        classification.license,
        Array.map(files, (file) => Text.Shipped(file)),
        Option.some(
          `Node.js ${source.identity} headers, including V8's, used for N-API and the V8 API; LICENSE is Node.js's at that tag`,
        ),
      ),
    ],
    trees: [scanned],
  }

  return part
}, Effect.scoped)

const inTreeDependency = Effect.fnUntraced(function* (
  cache: string,
  sources: BunSources,
  bun: string,
  name: string,
  source: InTree,
  draft: DependencyDraft,
) {
  const classification = yield* classificationOf(name, "in-tree")
  const url = githubTree(sources.bun.repository, sources.bun.commit, source.path)
  const scanned = yield* scanTree(`dependency/${name}`, url, bun, "tracked", [source.path])
  const holder = Option.getOrElse(classification.holder, () => "")
  const texts = yield* spdxTexts(cache, name, classification.license, holder)

  const part: Part = {
    drafts: [
      draft(
        sources.bun.commit,
        url,
        classification.license,
        texts,
        Option.some(`No license file in Bun's tree; the SPDX License List text (license-list-data ${spdx.tag})`),
      ),
    ],
    trees: [scanned],
  }

  return part
})

const archiveDependency = Effect.fnUntraced(function* (
  cache: string,
  sources: BunSources,
  name: string,
  source: GithubArchive,
  draft: DependencyDraft,
) {
  const repository = `https://github.com/${source.repo}`
  const commit = yield* fetchCommit(cache, repository, source.commit)
  const directory = yield* checkout(cache, repository, commit)
  const scanned = yield* scanTree(`dependency/${name}`, githubTree(repository, commit, ""), directory, "tracked")

  const part = (component: Draft): Part => ({ drafts: [component], trees: [scanned] })

  const shipped = Array.findFirst(
    sources.components,
    (component) =>
      component.name === name && component.source.kind === "git" && component.source.commit === source.commit,
  )

  if (Option.isSome(shipped)) {
    return part(
      draft(
        source.commit,
        githubTree(repository, source.commit, ""),
        Array.join(shipped.value.licenses, " AND "),
        Array.map(shipped.value.texts, (path) => Text.Referenced({ path })),
        Option.some("LGPL; its texts and sources are listed in sources.json"),
      ),
    )
  }

  const classification = yield* classificationOf(name, "github-archive")
  const { texts, note } = yield* repositoryTexts(cache, name, repository, commit, classification)

  return part(draft(source.commit, githubTree(repository, commit, ""), classification.license, texts, note))
})

const repositoryTexts = Effect.fnUntraced(function* (
  cache: string,
  name: string,
  repository: string,
  commit: string,
  classification: Classification,
) {
  const root = yield* listTree(cache, repository, commit, "")

  const paths = Array.sort(
    Array.appendAll(
      Array.map(
        Array.filter(root, (entry) => entry.type === "blob" && licenseFile.test(entry.name)),
        (entry) => entry.name,
      ),
      classification.extra,
    ),
    Order.String,
  )

  if (Array.isReadonlyArrayEmpty(paths)) {
    const holder = yield* Effect.fromOption(classification.holder, () =>
      LicenseTextMissing.make({ component: name, detail: "no license file at the pinned commit" }),
    )

    const texts = yield* spdxTexts(cache, name, classification.license, holder)

    return { texts, note: Option.some(spdxNote("its source file headers")) }
  }

  const files = yield* readTree(cache, repository, commit, paths)

  return { texts: Array.map(files, (file) => Text.Shipped(file)), note: Option.none<string>() }
})

const portComponents = Effect.fn("BunThirdParty.portComponents")(function* (cache: string) {
  return yield* Effect.forEach(
    ports,
    (port) =>
      Effect.gen(function* () {
        const commit = yield* fetchCommit(cache, port.repository, port.commit)
        const { texts, note } = yield* repositoryTexts(cache, port.name, port.repository, commit, port)
        const derived = `Not linked; Bun's ${port.path} derives from it. Texts at ${port.revision}`

        const draft: Draft = {
          name: port.name,
          kind: "port",
          version: commit,
          source: githubTree(port.repository, commit, ""),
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

const crateComponents = Effect.fn("BunThirdParty.crateComponents")(function* (
  cache: string,
  sources: BunSources,
  bun: string,
  image: string,
  evaluated: Evaluated,
  library: RustLibrary,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const workspace = yield* fs.readFileString(path.join(bun, "Cargo.toml"))
  const toolchain = yield* decodeFile(RustToolchain, path.join(bun, "rust-toolchain.toml"), "toml")
  const lock = yield* decodeFile(CargoLock, path.join(bun, "Cargo.lock"), "toml")
  const cargoHome = path.join(cache, "cargo")

  const candidates: ReadonlyArray<PathDependency> = Array.flatMap(evaluated, (entry) =>
    Array.flatMap(entry.dependencies, (dependency): ReadonlyArray<PathDependency> =>
      dependency.source.kind === "github-archive" && workspace.includes(`path = "vendor/${dependency.name}"`)
        ? [
            {
              name: dependency.name,
              repository: `https://github.com/${dependency.source.repo}`,
              commit: dependency.source.commit,
            },
          ]
        : [],
    ),
  )

  const pathDependencies = Array.dedupeWith(candidates, (a, b) => a.name === b.name)

  const mounts = yield* Effect.forEach(
    pathDependencies,
    (dependency) =>
      Effect.gen(function* () {
        const directory = yield* checkout(cache, dependency.repository, dependency.commit)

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
        const output = yield* run(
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

        const metadata = yield* Schema.decodeEffect(CargoMetadata)(output).pipe(
          Effect.mapError((cause) => UnreadableInput.make({ input: `cargo metadata for ${target.id}`, cause })),
        )

        const linked = yield* linkedCrates(metadata, pathDependencies)

        return Array.map(linked, (crate) => [target.id, crate] as const)
      }),
    { concurrency: 1 },
  )

  const locked = { package: [...lock.package, ...library.lock.package] }

  const parts = yield* Effect.forEach(
    targetsOf([...Array.flatten(perTarget), ...library.crates], (crate) => `${crate.name} ${crate.version}`),
    ([crate, crateTargets]) => crateComponent(cache, sources, locked, crate, crateTargets),
    { concurrency: 8 },
  )

  return combine(parts)
})

type Crate = (typeof CargoMetadata.Type)["packages"][number]

type RustLibrary = {
  readonly part: Part
  readonly crates: ReadonlyArray<readonly [TargetId, Crate]>
  readonly lock: typeof CargoLock.Type
}

type PathDependency = { readonly name: string; readonly repository: string; readonly commit: string }

const closureOf = (metadata: typeof CargoMetadata.Type, roots: ReadonlyArray<string>) => {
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

    const normal = Array.flatMap(
      Option.fromNullishOr(nodes[next]).pipe(
        Option.map((node) => node.deps),
        Option.getOrElse(() => []),
      ),
      (dep) => (Array.some(dep.dep_kinds, (kind) => kind.kind === null) ? [dep.pkg] : []),
    )

    return visit([...rest, ...normal], new Set([...seen, next]))
  }

  return Array.flatMap([...visit(roots, new Set())], (id) => Option.toArray(Option.fromNullishOr(packages[id])))
}

const linkedCrates = Effect.fnUntraced(function* (
  metadata: typeof CargoMetadata.Type,
  pathDependencies: ReadonlyArray<{ readonly name: string }>,
) {
  const root = yield* Effect.fromOption(
    Array.findFirst(metadata.packages, (crate) => crate.name === "bun_runtime" && crate.source === null),
    () => UnreadableInput.make({ input: "cargo metadata", detail: "no bun_runtime package" }),
  )

  const closure = closureOf(metadata, [root.id])

  const vendored = (crate: Crate) =>
    Array.some(pathDependencies, (dependency) => crate.manifest_path.startsWith(`/work/bun/vendor/${dependency.name}/`))

  const unexpected = Array.filter(closure, (crate) =>
    crate.source === null
      ? crate.manifest_path.startsWith("/work/bun/vendor/") && !vendored(crate)
      : crate.source !== "registry+https://github.com/rust-lang/crates.io-index",
  )

  if (Array.isReadonlyArrayNonEmpty(unexpected)) {
    return yield* UnreadableInput.make({
      input: "cargo metadata",
      detail: `crates from an unexpected source: ${Array.join(
        Array.map(unexpected, (crate) => crate.id),
        ", ",
      )}`,
    })
  }

  return Array.filter(closure, (crate) => crate.source !== null)
})

const crateComponent = Effect.fnUntraced(function* (
  cache: string,
  sources: BunSources,
  lock: typeof CargoLock.Type,
  crate: Crate,
  crateTargets: ReadonlyArray<TargetId>,
) {
  const path = yield* Path.Path
  const name = `${crate.name}-${crate.version}`
  const url = `https://static.crates.io/crates/${crate.name}/${name}.crate`
  const license = crate.license ?? ""

  const draft = (texts: ReadonlyArray<Text>, note: Option.Option<string>): Draft => ({
    name: crate.name,
    kind: "crate",
    version: crate.version,
    source: url,
    license,
    targets: crateTargets,
    texts,
    note,
  })

  const checksum = yield* Array.findFirst(
    lock.package,
    (locked) => locked.name === crate.name && locked.version === crate.version,
  ).pipe(
    Option.flatMap((locked) => Option.fromUndefinedOr(locked.checksum)),
    Effect.fromOption(() => UnreadableInput.make({ input: "Cargo.lock", detail: `no checksum for ${name}` })),
  )

  const archive = yield* download(url, path.join(cache, "downloads", "crates", `${name}.crate`), {
    algorithm: "SHA-256",
    hex: checksum,
  })

  const extracted = yield* extract(archive, [])
  const directory = path.join(extracted, name)
  const scanned = yield* scanTree(`crate/${crate.name}@${crate.version}`, url, directory, "files")
  const part = (component: Draft): Part => ({ drafts: [component], trees: [scanned] })

  const shipped = Array.findFirst(
    sources.components,
    (component) =>
      component.source.kind === "crate" &&
      component.source.name === crate.name &&
      component.source.version === crate.version,
  )

  if (Option.isSome(shipped)) {
    return part(
      draft(
        Array.map(shipped.value.texts, (text) => Text.Referenced({ path: text })),
        Option.some("MPL-2.0; its texts and sources are listed in sources.json"),
      ),
    )
  }

  const texts = yield* licenseFilesIn(directory)

  if (Array.isReadonlyArrayNonEmpty(texts)) {
    return part(draft(texts, Option.none()))
  }

  if (license === "" || Array.isReadonlyArrayEmpty(crate.authors)) {
    return yield* LicenseTextMissing.make({ component: name, detail: "no license file, license or authors" })
  }

  const holders = Array.map(crate.authors, (author) => author.replace(/\s*<[^>]*>/, ""))
  const standardTexts = yield* spdxTexts(cache, name, license, Array.join(holders, ", "))

  return part(draft(standardTexts, Option.some(spdxNote("its Cargo.toml authors"))))
}, Effect.scoped)

const crateRegistry = "registry+https://github.com/rust-lang/crates.io-index"

const rustLibraryCrates = Effect.fnUntraced(function* (metadata: typeof CargoMetadata.Type) {
  const roots = Array.filter(
    metadata.packages,
    (crate) => crate.source === null && Array.contains(rustLibrary.roots, crate.name),
  )

  if (roots.length !== rustLibrary.roots.length) {
    return yield* UnreadableInput.make({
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
    return yield* UnreadableInput.make({
      input: "cargo metadata of the Rust standard library",
      detail: `crates from an unexpected source: ${Array.join(
        Array.map(unexpected, (crate) => crate.id),
        ", ",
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
  crates: ReadonlyArray<string>,
  scanned: ReadonlyArray<string>,
) {
  const path = yield* Path.Path

  const found = yield* run(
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

  return Array.filterMap(String.split(String.trimEnd(found), "\n"), (line) => {
    const [, file = "", module = ""] = modulePath.exec(line) ?? []
    const target = path.normalize(path.join(path.dirname(file), module))

    return Array.some(scanned, (root) => target.startsWith(`${root}/`))
      ? Result.failVoid
      : Result.succeed(`${file}: ${module}`)
  })
})

const shipped = (texts: ReadonlyArray<FileBytes>, root: string) =>
  Array.map(texts, (file) =>
    Text.Shipped({ path: file.path.slice(root === "" ? 0 : root.length + 1), bytes: file.bytes }),
  )

const rustLibraryComponents = Effect.fn("BunThirdParty.rustLibraryComponents")(function* (
  cache: string,
  bun: string,
  image: string,
) {
  const path = yield* Path.Path
  const toolchain = yield* decodeFile(RustToolchain, path.join(bun, "rust-toolchain.toml"), "toml")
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

  const version = yield* run(
    ChildProcess.make("docker", [...rustup, "rustc", "-vV"], { forceKillAfter: dockerStopGrace }),
    "rustc -vV",
  )

  const commit = yield* Effect.fromOption(Option.fromNullishOr(rustCommit.exec(version)?.[1]), () =>
    UnreadableInput.make({ input: "rustc -vV", detail: version }),
  )

  const release = String.split(version, "\n")[0] ?? ""
  const fetched = yield* fetchCommit(cache, repository, commit)
  const lockInput = `library/Cargo.lock at ${repository}@${fetched}`

  const lockFiles = yield* readTree(cache, repository, fetched, ["library/Cargo.lock"])

  const lock = yield* decodeText(
    CargoLock,
    Array.join(
      Array.map(lockFiles, (file) => new TextDecoder().decode(file.bytes)),
      "",
    ),
    lockInput,
    "toml",
  )

  const perTarget = yield* Effect.forEach(
    targets,
    (target) =>
      Effect.gen(function* () {
        const triple = rustTriple[target.id]

        const output = yield* run(
          ChildProcess.make("docker", [...rustup, "sh", "-c", rustLibraryMetadata, "sh", triple], {
            forceKillAfter: dockerStopGrace,
          }),
          `cargo metadata (Rust standard library, ${triple})`,
        )

        const metadata = yield* Schema.decodeEffect(CargoMetadata)(output).pipe(
          Effect.mapError((cause) =>
            UnreadableInput.make({ input: `cargo metadata of the Rust standard library for ${triple}`, cause }),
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
    return yield* UnreadableInput.make({
      input: lockInput,
      detail: `rust-src crates it does not lock: ${Array.join(
        Array.map(unlocked, ([crate]) => `${crate.name} ${crate.version}`),
        ", ",
      )}`,
    })
  }

  const stdCrates = Array.filter(inTree, ([crate]) => crate.name !== builtins.name)
  const unclassified = Array.findFirst(stdCrates, ([crate]) => crate.license !== rustLibrary.crateLicense)

  if (Option.isSome(unclassified)) {
    return yield* UnclassifiedDependency.make({
      dependency: unclassified.value[0].name,
      kind: "Rust standard library crate",
    })
  }

  const [compilerBuiltins, builtinsTargets] = yield* Effect.fromOption(
    Array.findFirst(inTree, ([crate]) => crate.name === builtins.name),
    () => UnreadableInput.make({ input: "cargo metadata of the Rust standard library", detail: `no ${builtins.name}` }),
  )

  const submodules = yield* listTree(cache, repository, fetched, path.dirname(backtrace.gitlink))

  const submodule = yield* Effect.fromOption(
    Array.findFirst(submodules, (entry) => entry.type === "commit" && entry.name === path.basename(backtrace.gitlink)),
    () => UnreadableInput.make({ input: `${repository}@${fetched}`, detail: `no ${backtrace.gitlink} submodule` }),
  )

  const stdTrees = Array.sort(
    [...Array.map(stdCrates, ([crate]) => libraryDirectory(crate)), ...std.included],
    Order.String,
  )

  const builtinsTrees = [libraryDirectory(compilerBuiltins), ...builtins.included]
  const scanned = [...stdTrees, ...builtinsTrees]
  const directory = yield* checkout(cache, repository, fetched, scanned)

  const outside = yield* sourcesOutside(
    directory,
    Array.map(inTree, ([crate]) => libraryDirectory(crate)),
    [...scanned, `${backtrace.gitlink}/${backtrace.included}`],
  )

  if (Array.isReadonlyArrayNonEmpty(outside)) {
    return yield* UnreadableInput.make({
      input: `${repository}@${fetched}`,
      detail: `Rust standard library modules from directories the generator does not scan or license: ${Array.join(outside, ", ")}`,
    })
  }

  const source = githubTree(repository, fetched, "")
  const stdTree = yield* scanTree(`rust/${std.name}`, source, directory, "tracked", stdTrees)
  const builtinsTree = yield* scanTree(`rust/${builtins.name}`, source, directory, "tracked", builtinsTrees)
  const backtraceFetched = yield* fetchCommit(cache, backtrace.repository, submodule.object)
  const backtraceDirectory = yield* checkout(cache, backtrace.repository, backtraceFetched, [backtrace.included])

  const backtraceTree = yield* scanTree(
    `rust/${backtrace.name}`,
    githubTree(backtrace.repository, backtraceFetched, ""),
    backtraceDirectory,
    "tracked",
    [backtrace.included],
  )

  const stdTexts = yield* readTree(cache, repository, fetched, std.texts)

  const builtinsTexts = yield* readTree(
    cache,
    repository,
    fetched,
    Array.map(builtins.texts, (file) => `${builtins.root}/${file}`),
  )

  const backtraceTexts = yield* readTree(cache, backtrace.repository, backtraceFetched, backtrace.texts)

  const rustStd: Draft = {
    name: std.name,
    kind: "rust",
    version: fetched,
    source: githubTree(repository, fetched, "library"),
    license: std.license,
    targets: Array.filter(allTargets, (target) =>
      Array.some(stdCrates, ([, crateTargets]) => Array.contains(crateTargets, target)),
    ),
    texts: shipped(stdTexts, ""),
    note: Option.some(
      `The Rust standard library crates ${Array.join(
        Array.sort(
          Array.map(stdCrates, ([crate]) => crate.name),
          Order.String,
        ),
        ", ",
      )}, with the modules they include from ${Array.join(std.included, ", ")}, from ${release}'s rust-src, which Bun's release build compiles with -Zbuild-std into bun_runtime`,
    ),
  }

  const compilerBuiltinsDraft: Draft = {
    name: builtins.name,
    kind: "rust",
    version: compilerBuiltins.version,
    source: githubTree(repository, fetched, builtins.root),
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
    source: githubTree(backtrace.repository, backtraceFetched, backtrace.included),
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

  return Array.join(Array.dropRight(segments, scoped ? 2 : 1), "/")
}

const packageInstall = /emitPackageInstall\(n, cfg, ([^)]*)\)/g

const installedDirectory =
  /const sourceDir = resolve\(cfg\.cwd, ((?:"[^"]+"(?:, )?)+)\);\s*const installStamp = emitPackageInstall\(n, cfg, sourceDir\);/g

/**
 * The package directories whose npm dependencies Bun's build installs and bundles into the runtime: every
 * `emitPackageInstall` caller in `scripts/build/codegen.ts` except the root install, which holds the build tools.
 */
export const npmRoots = (codegen: string) => {
  const calls = Array.map(Array.fromIterable(codegen.matchAll(packageInstall)), (match) => match[1] ?? "")

  const roots = Array.map(Array.fromIterable(codegen.matchAll(installedDirectory)), (match) =>
    Array.join(
      Array.map(Array.fromIterable((match[1] ?? "").matchAll(/"([^"]+)"/g)), (segment) => segment[1] ?? ""),
      "/",
    ),
  )

  const expected = ["cfg.cwd", ...Array.map(roots, () => "sourceDir")]

  return Array.isReadonlyArrayNonEmpty(roots) &&
    Array.join(Array.sort(calls, Order.String), ",") === Array.join(Array.sort(expected, Order.String), ",")
    ? Effect.succeed(roots)
    : Effect.fail(
        UnreadableInput.make({
          input: "scripts/build/codegen.ts",
          detail: `emitPackageInstall is called with ${Array.join(calls, ", ")}; the generator reads the root install as build tools and a "const sourceDir = resolve(cfg.cwd, ...)" directory for each other call`,
        }),
      )
}

const npmComponents = Effect.fn("BunThirdParty.npmComponents")(function* (
  cache: string,
  sources: BunSources,
  bun: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const codegen = yield* fs.readFileString(path.join(bun, "scripts", "build", "codegen.ts"))
  const roots = yield* npmRoots(codegen)

  const lockedIn = Effect.fnUntraced(function* (root: string) {
    const directory = path.join(bun, root)
    const lockfile = `${root}/bun.lock`
    const manifest = yield* decodeFile(NpmManifest, path.join(directory, "package.json"), "json")
    const lock = yield* decodeFile(BunLock, path.join(directory, "bun.lock"), "jsonc")

    const resolve = (from: string, name: string): Option.Option<readonly [string, LockedPackage]> => {
      const key = from === "" ? name : `${from}/${name}`

      return Option.match(Record.get(lock.packages, key), {
        onSome: (locked) => Option.some([key, locked] as const),
        onNone: () => (from === "" ? Option.none() : resolve(parentKey(from), name)),
      })
    }

    const visit = (
      pending: ReadonlyArray<readonly [string, string]>,
      seen: Record.ReadonlyRecord<string, LockedPackage>,
    ): Effect.Effect<Record.ReadonlyRecord<string, LockedPackage>, UnreadableInput> => {
      const [next, ...rest] = pending

      if (next === undefined) {
        return Effect.succeed(seen)
      }

      const [from, name] = next

      return Option.match(resolve(from, name), {
        onNone: () =>
          Effect.fail(
            UnreadableInput.make({ input: lockfile, detail: `${name} (from ${from || "the root"}) is not locked` }),
          ),
        onSome: ([key, locked]) => {
          if (Record.has(seen, key)) {
            return visit(rest, seen)
          }

          const children = Record.keys({ ...locked[2].dependencies, ...locked[2].optionalDependencies })

          return visit([...rest, ...Array.map(children, (child) => [key, child] as const)], { ...seen, [key]: locked })
        },
      })
    }

    const direct = Array.map(Record.keys(manifest.dependencies), (name) => ["", name] as const)
    const reached = yield* visit(direct, {})

    return Record.values(reached)
  })

  const embeddedTypes = yield* decodeFile(EmbeddedTypesLock, path.join(bun, "bun.lock"), "jsonc")

  const bundled = yield* Effect.forEach(roots, lockedIn, { concurrency: 1 })

  const packages = Array.dedupeWith(
    [...Array.flatten(bundled), ...Record.values(embeddedTypes.packages)],
    (a, b) => a[0] === b[0],
  )

  return yield* Effect.forEach(packages, (entry) => npmComponent(cache, sources, entry), { concurrency: 8 }).pipe(
    Effect.map(combine),
  )
})

const npmComponent = Effect.fnUntraced(function* (cache: string, sources: BunSources, locked: LockedPackage) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const [identifier, , , integrity] = locked
  const at = identifier.lastIndexOf("@")
  const name = identifier.slice(0, at)
  const version = identifier.slice(at + 1)
  const basename = Array.lastNonEmpty(String.split(name, "/"))
  const url = `https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz`

  const digest = yield* Effect.fromResult(Base64.decode(integrity.replace(/^sha512-/, ""))).pipe(
    Effect.mapBoth({
      onSuccess: (bytes): Digest => ({ algorithm: "SHA-512", hex: Hex.encode(bytes) }),
      onFailure: (cause) => UnreadableInput.make({ input: `bun.lock integrity of ${identifier}`, cause }),
    }),
  )

  const archive = yield* download(
    url,
    path.join(cache, "downloads", "npm", `${name.replace("/", "__")}-${version}.tgz`),
    digest,
  )

  const directory = yield* extract(archive, [])
  const [top = ""] = yield* fs.readDirectory(directory)
  const packageRoot = path.join(directory, top)
  const manifest = yield* decodeFile(PackageJson, path.join(packageRoot, "package.json"), "json")

  const license = Option.match(Option.fromUndefinedOr(manifest.license), {
    onNone: () => "",
    onSome: (value) => (Predicate.isString(value) ? value : value.type),
  })

  const scanned = yield* scanTree(`npm/${name}@${version}`, url, packageRoot, "files")

  const draft = (shippedTexts: ReadonlyArray<Text>, note: Option.Option<string>): Part => ({
    drafts: [{ name, kind: "npm", version, source: url, license, targets: allTargets, texts: shippedTexts, note }],
    trees: [scanned],
  })

  const listed = Array.findFirst(
    sources.components,
    (component) => component.source.kind === "archive" && component.source.url === url,
  )

  if (Option.isSome(listed)) {
    return draft(
      Array.map(listed.value.texts, (text) => Text.Referenced({ path: text })),
      Option.some(`${Array.join(listed.value.licenses, " AND ")}; its texts and sources are listed in sources.json`),
    )
  }

  const texts = yield* licenseFilesIn(packageRoot)

  if (Array.isReadonlyArrayNonEmpty(texts)) {
    return draft(texts, Option.none())
  }

  const author = Option.map(Option.fromUndefinedOr(manifest.author), (person) =>
    (Predicate.isString(person) ? person : person.name).replaceAll(/\s*[<(][^>)]*[>)]/g, ""),
  )

  if (license === "" || Option.isNone(author)) {
    return yield* LicenseTextMissing.make({ component: identifier, detail: "no license file, license or author" })
  }

  const standardTexts = yield* spdxTexts(cache, identifier, license, author.value)

  return draft(standardTexts, Option.some(spdxNote("its package.json author")))
}, Effect.scoped)

const icuComponent = Effect.fn("BunThirdParty.icuComponent")(function* (cache: string, sources: BunSources) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const icu = yield* Option.match(
    Array.findFirst(sources.components, (component) => component.name === "icu"),
    {
      onNone: () => Effect.fail(UnreadableInput.make({ input: "sources.json", detail: "no icu component" })),
      onSome: (component) =>
        component.source.kind === "archive"
          ? Effect.succeed(component.source)
          : Effect.fail(UnreadableInput.make({ input: "sources.json", detail: "icu is not an archive" })),
    },
  )

  const file = Array.lastNonEmpty(String.split(icu.url, "/"))

  const archive = yield* download(icu.url, path.join(cache, "downloads", file), {
    algorithm: "SHA-256",
    hex: icu.sha256,
  })

  const directory = yield* extract(archive, [])
  const bytes = yield* fs.readFile(path.join(directory, "icu", "LICENSE"))
  const scanned = yield* scanTree("icu", icu.url, directory, "files")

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
  kind: "bun" | "webkit",
  repository: string,
  commit: string,
  entries: ReadonlyArray<TreeLicense>,
) {
  const fetched = yield* fetchCommit(cache, repository, commit)

  return yield* Effect.forEach(
    entries,
    (entry) =>
      Effect.map(
        readTree(
          cache,
          repository,
          fetched,
          Array.map(entry.files, (file) => `${entry.root}/${file}`),
        ),
        (files): Draft => ({
          name: entry.name,
          kind,
          version: fetched,
          source: githubTree(repository, fetched, entry.root),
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

const certificatesComponent = (sources: BunSources) =>
  Option.match(
    Array.findFirst(sources.components, (component) => component.name === "mozilla-root-certificates"),
    {
      onNone: () =>
        Effect.fail(UnreadableInput.make({ input: "sources.json", detail: "no mozilla-root-certificates component" })),
      onSome: (certificates): Effect.Effect<Draft> =>
        Effect.succeed({
          name: certificates.name,
          kind: "bun",
          version: sources.bun.commit,
          source: githubTree(sources.bun.repository, sources.bun.commit, "packages/bun-usockets/certdata.txt"),
          license: Array.join(certificates.licenses, " AND "),
          targets: allTargets,
          texts: Array.map(certificates.texts, (path) => Text.Referenced({ path })),
          note: Option.some(
            "Mozilla's root certificate list, compiled into Bun's bundled root store; its texts and sources are listed in sources.json",
          ),
        }),
    },
  )

const kinds: ReadonlyArray<ComponentKind> = ["dependency", "port", "crate", "npm", "icu", "bun", "webkit", "rust"]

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
    return yield* UnclassifiedCopyleft.make({ hits: unclassified })
  }

  const scan: CopyleftScan["trees"] = Array.map(classified, (scanned) => ({
    ...scanned,
    hits: Array.flatMap(scanned.hits, ({ rules, ...hit }) =>
      Array.map(rules, (rule) => ({ ...hit, classification: rule.classification })),
    ),
  }))

  return scan
})

const treeOrder = Order.mapInput(Order.String, (scanned: ScannedTree) => scanned.tree)

const finish = Effect.fnUntraced(function* (
  sources: BunSources,
  drafts: ReadonlyArray<Draft>,
  trees: ReadonlyArray<ScannedTree>,
) {
  const sorted = Array.sort(drafts, draftOrder)

  const components = yield* Effect.forEach(
    sorted,
    (draft) =>
      Effect.gen(function* () {
        const files = yield* Effect.forEach(
          draft.texts,
          (text) =>
            Text.$match(text, {
              Shipped: ({ path, bytes }) =>
                Effect.map(sha256(bytes), (digest) => ({
                  path: `${directoryOf(draft)}/${path}`,
                  sha256: digest,
                  bytes: Option.some(bytes),
                })),
              Referenced: ({ path }) =>
                Option.match(
                  Array.findFirst(sources.texts, (shippedText) => shippedText.path === path),
                  {
                    onNone: () =>
                      Effect.fail(
                        LicenseTextMissing.make({ component: draft.name, detail: `${path} is not in sources.json` }),
                      ),
                    onSome: (shippedText) =>
                      Effect.succeed({ path, sha256: shippedText.sha256, bytes: Option.none<Uint8Array>() }),
                  },
                ),
            }),
          { concurrency: 1 },
        )

        if (Array.isReadonlyArrayEmpty(files)) {
          return yield* LicenseTextMissing.make({ component: draft.name, detail: "no license text" })
        }

        return { draft, files }
      }),
    { concurrency: 1 },
  )

  const index: ReadonlyArray<Component> = Array.map(components, ({ draft, files }) => ({
    name: draft.name,
    kind: draft.kind,
    version: draft.version,
    source: draft.source,
    license: draft.license,
    targets: draft.targets,
    files: Array.map(files, (file) => ({ path: file.path, sha256: file.sha256 })),
    ...Option.match(draft.note, { onNone: () => ({}), onSome: (note) => ({ note }) }),
  }))

  const written = Array.flatMap(components, ({ files }) =>
    Array.flatMap(files, (file) =>
      file.bytes.pipe(
        Option.map((bytes) => ({ path: file.path, bytes })),
        Option.toArray,
      ),
    ),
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

  const inventory: Inventory = {
    components: index,
    files: written,
    identifiers,
    scan: yield* classifyScan(trees),
  }

  return inventory
})

/** Every third-party component of the Bun runtime that `licenses/bun/sources.json` pins, with its license texts. */
export const inventory = Effect.fn("BunThirdParty.inventory")(function* (cache: string, licenses: string) {
  const path = yield* Path.Path
  const fs = yield* FileSystem.FileSystem

  const sources = yield* fs.readFileString(path.join(licenses, "sources.json")).pipe(
    Effect.flatMap(Schema.decodeEffect(BunSourcesJson)),
    Effect.mapError((cause) => UnreadableInput.make({ input: "sources.json", cause })),
  )

  const image = `efftui-bun-rebuild:${sources.bun.version}`

  yield* run(
    ChildProcess.make("docker", ["image", "inspect", image], { forceKillAfter: dockerStopGrace }),
    `docker image inspect ${image}`,
  )

  const bun = yield* checkout(cache, sources.bun.repository, sources.bun.commit)

  yield* fetchCommit(cache, spdx.repository, spdx.commit)

  const evaluated = yield* bunDependencies(cache, bun, image)
  const webkit = Array.findFirst(sources.components, (component) => component.name === "webkit")

  const webkitCommit = yield* Option.match(webkit, {
    onNone: () => Effect.fail(UnreadableInput.make({ input: "sources.json", detail: "no webkit component" })),
    onSome: (component) =>
      component.source.kind === "git"
        ? Effect.succeed(component.source)
        : Effect.fail(UnreadableInput.make({ input: "sources.json", detail: "webkit is not a git source" })),
  })

  const dependencies = yield* dependencyComponents(cache, sources, bun, evaluated)
  const library = yield* rustLibraryComponents(cache, bun, image)

  const [portDrafts, crates, npm, icu, bunDrafts, certificates, webkitDrafts, bunScan, webkitScan] = yield* Effect.all(
    [
      portComponents(cache),
      crateComponents(cache, sources, bun, image, evaluated, library),
      npmComponents(cache, sources, bun),
      icuComponent(cache, sources),
      treeComponents(cache, "bun", sources.bun.repository, sources.bun.commit, bunTree),
      certificatesComponent(sources),
      treeComponents(cache, "webkit", webkitCommit.repository, webkitCommit.commit, webkitTree),
      scanTree("bun", githubTree(sources.bun.repository, sources.bun.commit, ""), bun, "tracked"),
      checkout(cache, webkitCommit.repository, webkitCommit.commit, webkitScanned).pipe(
        Effect.flatMap((directory) =>
          scanTree(
            "webkit",
            githubTree(webkitCommit.repository, webkitCommit.commit, ""),
            directory,
            "tracked",
            webkitScanned,
          ),
        ),
      ),
    ],
    { concurrency: 2 },
  )

  const parts = combine([dependencies, crates, npm, icu, library.part])

  return {
    bun: { version: sources.bun.version, commit: sources.bun.commit },
    ...(yield* finish(
      sources,
      [...parts.drafts, ...portDrafts, ...bunDrafts, certificates, ...webkitDrafts],
      [...parts.trees, bunScan, webkitScan],
    )),
  }
})
