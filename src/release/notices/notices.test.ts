import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { compileCommand } from "@efftui/release/compile.ts"
import { NoticeInventoryMismatch, NoticeProblem } from "@efftui/release/error.ts"
import { layoutOf } from "@efftui/release/layout.ts"
import { runForStdout } from "@efftui/release/process.ts"
import { currentHost } from "@efftui/release/stage.ts"
import { targets } from "@efftui/release/targets.ts"
import type { Target } from "@efftui/release/targets.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { adaptations, inventory } from "./inventory.ts"
import * as Notices from "./notices.ts"

const it = testEffect(releaseServices)

const [, , linuxX64] = targets

const fixtureFiles = {
  "node_modules/alpha/package.json": '{ "name": "alpha", "version": "1.0.0" }',
  "node_modules/alpha/LICENSE": "alpha license\n",
  "node_modules/alpha/index.js":
    "// ../../node_modules/.bun/inner@2.0.0/node_modules/inner/index.js\nexport const inner = 1\n",
  "node_modules/alpha/notice.js": "/* Copyright (c) 2020 Alpha Authors */\nexport const notice = 1\n",
  "node_modules/@scope/beta/package.json": '{ "name": "@scope/beta", "version": "3.1.0" }',
  "node_modules/@scope/beta/LICENSE": "beta license\n",
  "node_modules/@scope/beta/index.js": "export const beta = 1\n",
  "node_modules/@scope/beta/data.wasm": "\u0000asm",
  "node_modules/devonly/package.json": '{ "name": "devonly", "version": "9.0.0" }',
  "node_modules/devonly/LICENSE": "devonly license\n",
  "texts/inner/LICENSE": "inner license\n",
  "texts/upstream/LICENSE": "upstream license\n",
  "src/index.ts": 'import "alpha"\n',
  "src/adapted.ts": "/* Copyright (c) 2022 Upstream Authors */\nexport const adapted = 1\n",
}

const encodeMetafile = Schema.encodeEffect(Schema.fromJsonString(Schema.JsonObject))

const metafile = {
  inputs: {
    "src/index.ts": { bytes: 15, imports: [], format: "esm" },
    "src/adapted.ts": { bytes: 68, imports: [], format: "esm" },
    "node_modules/alpha/index.js": { bytes: 80, imports: [], format: "esm" },
    "node_modules/alpha/notice.js": { bytes: 60, imports: [], format: "esm" },
    "node_modules/@scope/beta/index.js": { bytes: 22, imports: [], format: "esm" },
    "node_modules/@scope/beta/data.wasm": { bytes: 0, imports: [] },
  },
  outputs: {},
}

const inner: Notices.Component = {
  name: "inner",
  version: Option.some("2.0.0"),
  license: "ISC",
  copyright: ["Copyright (c) 2019 Inner Authors"],
  source: "https://example.com/inner",
  texts: [Notices.Text.Committed({ file: "inner/LICENSE" })],
  assets: [],
  inlines: ["inner"],
}

const alpha: Notices.Package = {
  name: "alpha",
  version: "1.0.0",
  license: "MIT",
  copyright: ["Copyright (c) 2020 Alpha Authors"],
  source: "https://example.com/alpha",
  texts: [Notices.Text.Installed({ file: "LICENSE" })],
  targets: Option.none(),
  assets: [],
  accounts: ["notice.js"],
  components: [inner],
}

const beta: Notices.Package = {
  name: "@scope/beta",
  version: "3.1.0",
  license: "Apache-2.0",
  copyright: ["Copyright 2021 Beta Authors"],
  source: "https://example.com/beta",
  texts: [Notices.Text.Installed({ file: "LICENSE" })],
  targets: Option.none(),
  assets: ["data.wasm"],
  accounts: [],
  components: [],
}

const darwinOnly: Notices.Package = {
  ...beta,
  name: "gamma",
  version: "5.0.0",
  targets: Option.some(["darwin-arm64"]),
  assets: [],
}

const fixtureInventory = [alpha, beta, darwinOnly]

const upstream: Notices.Adaptation = {
  name: "upstream",
  version: "1.2.0",
  license: "MIT",
  copyright: ["Copyright (c) 2022 Upstream Authors"],
  source: "https://example.com/upstream",
  texts: ["upstream/LICENSE"],
  files: ["src/adapted.ts"],
}

const nativeEmbedding: Record.ReadonlyRecord<Target["id"], string> = {
  "darwin-arm64": "Embedded in: @opentui/core-darwin-arm64",
  "linux-arm64": "Embedded in: @opentui/core-linux-arm64",
  "linux-x64": "Embedded in: @opentui/core-linux-x64",
}

const noticesIn = Effect.fnUntraced(function* (
  packages: ReadonlyArray<Notices.Package>,
  input: {
    readonly adapted?: ReadonlyArray<Notices.Adaptation> | undefined
    readonly extraInputs?: Record.ReadonlyRecord<string, object> | undefined
  } = {},
) {
  const { adapted = [upstream], extraInputs = {} } = input

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-notices-" })

  yield* Effect.forEach(
    Record.toEntries(fixtureFiles),
    ([file, text]) =>
      fs
        .makeDirectory(path.dirname(path.join(root, file)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(root, file), text))),
    { concurrency: 1, discard: true },
  )

  const metafileText = yield* encodeMetafile({ ...metafile, inputs: { ...metafile.inputs, ...extraInputs } })

  yield* fs.writeFileString(path.join(root, "metafile.json"), metafileText)

  return yield* Notices.notices({
    root,
    metafile: path.join(root, "metafile.json"),
    target: linuxX64,
    inventory: packages,
    adaptations: adapted,
    texts: path.join(root, "texts"),
  })
})

const renderedNotices = Function.pipe(
  `
|THIRD-PARTY NOTICES for efftui (linux-x64)
|
|The efftui binary for linux-x64 embeds the third-party software listed below. Each entry gives
|its version, license, source and copyright notices, followed by the full license text it is
|distributed under.
|
|================================================================================
|@scope/beta 3.1.0
|License: Apache-2.0
|Source: https://example.com/beta
|Copyright 2021 Beta Authors
|Files: @scope/beta/data.wasm
|
|beta license
|
|================================================================================
|alpha 1.0.0
|License: MIT
|Source: https://example.com/alpha
|Copyright (c) 2020 Alpha Authors
|
|alpha license
|
|================================================================================
|inner 2.0.0
|License: ISC
|Source: https://example.com/inner
|Copyright (c) 2019 Inner Authors
|Embedded in: alpha
|
|inner license
|
|================================================================================
|upstream 1.2.0
|License: MIT
|Source: https://example.com/upstream
|Copyright (c) 2022 Upstream Authors
|Adapted in efftui: src/adapted.ts
|
|upstream license
`,
  String.stripMargin,
  String.trimStart,
)

it.live("lists each shipped package and its nested components with their license texts, and nothing else", () =>
  Effect.gen(function* () {
    const text = yield* noticesIn(fixtureInventory)

    expect(text).toBe(renderedNotices)
  }),
)

it.live("names every disagreement between the shipped graph and the inventory", () =>
  Effect.gen(function* () {
    const cases: ReadonlyArray<{
      readonly packages: ReadonlyArray<Notices.Package>
      readonly adapted?: ReadonlyArray<Notices.Adaptation> | undefined
      readonly problems: ReadonlyArray<NoticeProblem>
    }> = [
      {
        packages: [alpha, darwinOnly],
        problems: [NoticeProblem.cases.Unlisted.make({ packageName: "@scope/beta", version: "3.1.0" })],
      },
      {
        packages: [alpha, { ...beta, version: "3.0.0" }],
        problems: [
          NoticeProblem.cases.VersionMismatch.make({
            packageName: "@scope/beta",
            installed: "3.1.0",
            recorded: "3.0.0",
          }),
        ],
      },
      {
        packages: [...fixtureInventory, { ...darwinOnly, targets: Option.none() }],
        problems: [NoticeProblem.cases.NotShipped.make({ packageName: "gamma" })],
      },
      {
        packages: [alpha, { ...beta, assets: [] }],
        problems: [NoticeProblem.cases.UnclaimedAsset.make({ packageName: "@scope/beta", file: "data.wasm" })],
      },
      {
        packages: [alpha, { ...beta, assets: ["data.wasm", "gone.wasm"] }],
        problems: [NoticeProblem.cases.ClaimNotShipped.make({ entryName: "@scope/beta", file: "gone.wasm" })],
      },
      {
        packages: [{ ...alpha, components: [] }, beta],
        problems: [
          NoticeProblem.cases.UnrecordedInline.make({ packageName: "alpha", file: "index.js", inlined: "inner@2.0.0" }),
        ],
      },
      {
        packages: [{ ...alpha, components: [{ ...inner, version: Option.some("1.9.0") }] }, beta],
        problems: [
          NoticeProblem.cases.UnrecordedInline.make({ packageName: "alpha", file: "index.js", inlined: "inner@2.0.0" }),
        ],
      },
      {
        packages: [{ ...alpha, accounts: [] }, beta],
        problems: [NoticeProblem.cases.UnaccountedNotice.make({ packageName: "alpha", file: "notice.js" })],
      },
      {
        packages: [
          { ...alpha, components: [{ ...inner, texts: [Notices.Text.Committed({ file: "inner/COPYING" })] }] },
          beta,
        ],
        problems: [NoticeProblem.cases.MissingText.make({ entryName: "alpha", file: "inner/COPYING" })],
      },
      {
        packages: fixtureInventory,
        adapted: [{ ...upstream, files: ["src/renamed.ts"] }],
        problems: [
          NoticeProblem.cases.ClaimNotShipped.make({ entryName: "upstream", file: "src/renamed.ts" }),
          NoticeProblem.cases.UnclaimedOwnNotice.make({ file: "src/adapted.ts" }),
        ],
      },
      {
        packages: fixtureInventory,
        adapted: [{ ...upstream, texts: ["upstream/COPYING"] }],
        problems: [NoticeProblem.cases.MissingText.make({ entryName: "upstream", file: "upstream/COPYING" })],
      },
    ]

    for (const { packages, adapted, problems } of cases) {
      const error = yield* Effect.flip(noticesIn(packages, { adapted }))

      expect(error).toEqual(NoticeInventoryMismatch.make({ target: "linux-x64", problems }))
    }
  }),
)

const everyProblem = Function.pipe(
  `
|Third-party notices for linux-x64 are incomplete:
|- @scope/beta@3.1.0 ships but has no inventory entry for this target
|- alpha/notice.js carries a copyright or license notice the inventory does not account for
|- efftui's own src/adapted.ts carries a copyright or license notice that no adaptation in the inventory claims
|Update src/release/notices/inventory.ts and its texts; docs/third-party-notices.md explains each entry.
`,
  String.stripMargin,
  String.trim,
)

it.live("reports every problem at once, and says how to fix them", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(noticesIn([{ ...alpha, accounts: [] }], { adapted: [] }))

    expect(error.message).toBe(everyProblem)
  }),
)

it.live("keeps a shipped package without a package.json a read failure rather than an invalid manifest", () =>
  Effect.gen(function* () {
    const outcome = yield* noticesIn(fixtureInventory, {
      adapted: [upstream],
      extraInputs: {
        "node_modules/ghost/index.js": { bytes: 1, imports: [], format: "esm" },
      },
    }).pipe(
      Effect.as("rendered"),
      Effect.catchReason("PlatformError", "NotFound", (reason) => Effect.succeed({ missing: reason.pathOrDescriptor })),
    )

    expect(outcome).toEqual({ missing: expect.stringMatching(/^\S*\/node_modules\/ghost\/package\.json$/) })
  }),
)

it.live(
  "the real release graph for this host matches the inventory, and its notices carry the embedded copyrights, their license texts and each native library once",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const layout = yield* layoutOf(path.resolve(import.meta.dirname, "..", "..", ".."))
      const output = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-notices-" })
      const target = yield* currentHost
      const compiledMetafile = path.join(output, "metafile.json")

      yield* runForStdout(
        compileCommand({
          cwd: layout.root,
          entry: layout.entry,
          target,
          outfile: path.join(output, "efftui"),
          metafile: compiledMetafile,
        }),
        "bun build --compile",
      )

      const text = yield* Notices.notices({
        root: layout.root,
        metafile: compiledMetafile,
        target,
        inventory,
        adaptations,
        texts: layout.noticeTexts,
      })

      const lines = Array.map(String.split(text, "\n"), String.trim)

      for (const line of [
        "Copyright (c) 2024 Mitchell Hashimoto, Ghostty contributors",
        "Copyright (c) Facebook, Inc. and its affiliates.",
        "Copyright 2025 David Reid",
        "Copyright (c) 2023 Effectful Technologies Inc",
        "Copyright (c) 2014 Max Brunsfeld",
        "Copyright (c) 2009-2015, Kevin Decker <kpdecker@gmail.com>",
        "Copyright (c) 2017-2019 Tomas Della Vedova",
        "Copyright © 2005-2020 Rich Felker, et al.",
        "Copyright © 1991-2019 Unicode, Inc. All rights reserved.",
        "Copyright (c) 2025 opencode",
      ]) {
        expect(Array.filter(lines, (candidate) => candidate === line).length).toBeGreaterThanOrEqual(2)
      }

      for (const line of [
        "The MIT License (Expat)",
        "ALTERNATIVE 2 - MIT No Attribution",
        "---- LLVM Exceptions to the Apache 2.0 License ----",
        "GNU GENERAL PUBLIC LICENSE",
        "GNU LESSER GENERAL PUBLIC LICENSE",
        "(C) 1995-2026 Jean-loup Gailly and Mark Adler",
        "UNICODE LICENSE V3",
        "COPYRIGHT AND PERMISSION NOTICE (ICU 58 and later)",
        "musl as a whole is licensed under the following standard MIT license:",
        "Adapted in efftui: src/keymap/keybind.ts",
        "Mozilla Public License Version 2.0",
        "Files: @opentui/core/assets/markdown/highlights.scm",
        ";From MDeiml/tree-sitter-markdown & Helix",
        nativeEmbedding[target.id],
      ]) {
        expect(lines).toContain(line)
      }

      expect(Array.filter(lines, String.startsWith("Ghostty (ghostty-vt) and uucode "))).toHaveLength(1)

      const opentui = Function.pipe(
        inventory,
        Array.findFirst((entry) => entry.name === "@opentui/core"),
        Option.getOrThrow,
      ).version

      const helix = Function.pipe(
        String.split(text, "=".repeat(80)),
        Array.filter((entry) => entry.startsWith("\nHelix markdown highlights query ")),
        Array.map((entry) => Array.map(String.split(entry, "\n"), String.trim)),
      )

      expect(helix).toHaveLength(1)

      for (const line of [
        `package/assets/markdown/highlights.scm in the @opentui/core ${opentui} npm package`,
        `(https://registry.npmjs.org/@opentui/core/-/core-${opentui}.tgz) and`,
        `(https://github.com/anomalyco/opentui/tree/v${opentui}).`,
        "(info_string) @label",
        "(setext_h1_underline) @markup.heading.1)",
      ]) {
        expect(helix[0]).toContain(line)
      }
    }),
  120_000,
)
