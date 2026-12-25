import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as Digest from "effect/crypto/Digest"
import * as Hex from "effect/encoding/Hex"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { BunSourcesJson, ThirdPartyJson } from "./schema.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const licenses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..", "..", "..", "licenses", "bun")

  const index = yield* fs
    .readFileString(path.join(root, "third-party.json"))
    .pipe(Effect.flatMap(Schema.decodeEffect(ThirdPartyJson)))

  const sources = yield* fs
    .readFileString(path.join(root, "sources.json"))
    .pipe(Effect.flatMap(Schema.decodeEffect(BunSourcesJson)))

  return { root, index, sources }
})

describe("Bun runtime third-party notices", () => {
  it.live("index the Bun release that sources.json pins", () =>
    Effect.gen(function* () {
      const { index, sources } = yield* licenses

      expect(index.bun).toEqual({ version: sources.bun.version, commit: sources.bun.commit })
    }),
  )

  it.live("cover every kind of component the runtime links", () =>
    Effect.gen(function* () {
      const { index } = yield* licenses

      expect(Array.dedupe(Array.map(index.components, (component) => component.kind))).toEqual([
        "dependency",
        "port",
        "crate",
        "npm",
        "icu",
        "bun",
        "webkit",
        "rust",
      ])
    }),
  )

  it.live(
    "index the Rust standard library the toolchain compiles into the runtime, with its license and notice files",
    () =>
      Effect.gen(function* () {
        const { index } = yield* licenses

        const rust = Array.filter(
          index.components,
          (component) =>
            component.kind === "rust" ||
            Array.contains(
              ["hashbrown 0.17.1", "libc 0.2.191", "rustc-demangle 0.1.28", "cfg-if 1.0.4"],
              `${component.name} ${component.version}`,
            ),
        )

        expect(
          Array.map(rust, (component) => ({
            component: `${component.kind} ${component.name} ${component.version}`,
            license: component.license,
            targets: component.targets,
            files: Array.map(component.files, (file) => file.path),
          })),
        ).toEqual([
          {
            component: "crate cfg-if 1.0.4",
            license: "MIT OR Apache-2.0",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: ["third-party/crate/cfg-if-1.0.4/LICENSE-APACHE", "third-party/crate/cfg-if-1.0.4/LICENSE-MIT"],
          },
          {
            component: "crate hashbrown 0.17.1",
            license: "MIT OR Apache-2.0",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: [
              "third-party/crate/hashbrown-0.17.1/LICENSE-APACHE",
              "third-party/crate/hashbrown-0.17.1/LICENSE-MIT",
            ],
          },
          {
            component: "crate libc 0.2.191",
            license: "MIT OR Apache-2.0",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: ["third-party/crate/libc-0.2.191/LICENSE-APACHE", "third-party/crate/libc-0.2.191/LICENSE-MIT"],
          },
          {
            component: "crate rustc-demangle 0.1.28",
            license: "MIT/Apache-2.0",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: [
              "third-party/crate/rustc-demangle-0.1.28/LICENSE-APACHE",
              "third-party/crate/rustc-demangle-0.1.28/LICENSE-MIT",
            ],
          },
          {
            component: "rust backtrace d902726a1dcdc1e1c66f73d1162181b5423c645b",
            license: "MIT OR Apache-2.0",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: ["third-party/rust/backtrace/LICENSE-APACHE", "third-party/rust/backtrace/LICENSE-MIT"],
          },
          {
            component: "rust compiler_builtins 0.1.160",
            license: "MIT AND Apache-2.0 WITH LLVM-exception AND (MIT OR Apache-2.0)",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: [
              "third-party/rust/compiler_builtins/LICENSE.txt",
              "third-party/rust/compiler_builtins/libm/LICENSE.txt",
            ],
          },
          {
            component: "rust rust-std 5f4effd579500175af844241eb179e756190f1e7",
            license: "(MIT OR Apache-2.0) AND Unicode-3.0",
            targets: ["darwin-arm64", "linux-arm64", "linux-x64"],
            files: [
              "third-party/rust/rust-std/COPYRIGHT",
              "third-party/rust/rust-std/LICENSE-APACHE",
              "third-party/rust/rust-std/LICENSE-MIT",
              "third-party/rust/rust-std/LICENSES/Unicode-3.0.txt",
              "third-party/rust/rust-std/REUSE.toml",
              "third-party/rust/rust-std/library/portable-simd/LICENSE-APACHE",
              "third-party/rust/rust-std/library/portable-simd/LICENSE-MIT",
              "third-party/rust/rust-std/library/stdarch/LICENSE-APACHE",
              "third-party/rust/rust-std/library/stdarch/LICENSE-MIT",
            ],
          },
        ])
      }),
  )

  it.live("name the revision of every Rust standard library component in the notice", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { root, index } = yield* licenses
      const readme = yield* fs.readFileString(path.join(root, "README.md"))
      const rust = Array.filter(index.components, (component) => component.kind === "rust")

      expect(Array.filter(rust, (component) => !readme.includes(component.version))).toEqual([])
    }),
  )

  it.live("index the npm packages of every bundle the runtime embeds from npm", () =>
    Effect.gen(function* () {
      const { index } = yield* licenses

      const npm = Array.map(
        Array.filter(index.components, (component) => component.kind === "npm"),
        (component) => `${component.name}@${component.version}`,
      )

      expect(
        Array.filter(
          ["preact@10.27.2", "react-refresh@0.17.0", "domain-browser@4.23.0"],
          (name) => !Array.contains(npm, name),
        ),
      ).toEqual([])
    }),
  )

  it.live("list at least one license text and one target for every component", () =>
    Effect.gen(function* () {
      const { index } = yield* licenses

      const incomplete = Array.filter(
        index.components,
        (component) => Array.isReadonlyArrayEmpty(component.files) || Array.isReadonlyArrayEmpty(component.targets),
      )

      expect(Array.map(incomplete, (component) => `${component.name} ${component.version}`)).toEqual([])
    }),
  )

  it.live("ship every indexed file byte-for-byte, and nothing unindexed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const crypto = yield* Digest.Digest
      const { root, index } = yield* licenses
      const listed = Array.flatMap(index.components, (component) => component.files)
      const entries = yield* fs.readDirectory(path.join(root, "third-party"), { recursive: true })

      const files = yield* Effect.filter(entries, (entry) =>
        Effect.map(fs.stat(path.join(root, "third-party", entry)), (info) => info.type === "File"),
      )

      const owned = Array.dedupe(
        Array.filter(
          Array.map(listed, (file) => file.path),
          (file) => file.startsWith("third-party/"),
        ),
      )

      expect(
        Array.sort(
          Array.map(files, (file) => `third-party/${file}`),
          Order.String,
        ),
      ).toEqual(Array.sort(owned, Order.String))

      const digests = yield* Effect.forEach(
        listed,
        (file) =>
          fs.readFile(path.join(root, file.path)).pipe(
            Effect.flatMap((bytes) => crypto.digest(Digest.sha256, bytes)),
            Effect.map((digest) => ({ path: file.path, sha256: Hex.encode(digest) })),
          ),
        { concurrency: 1 },
      )

      expect(digests).toEqual(Array.map(listed, (file) => ({ path: file.path, sha256: file.sha256 })))
    }),
  )
})
