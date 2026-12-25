import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Record from "effect/Record"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { UnknownLicence } from "./error.ts"
import { licenceIds } from "./expression.ts"
import { classifyLicence, licenceCensus } from "./licences.ts"
import { scanTree } from "./scan.ts"

const it = testEffect(BunServices.layer)

const planted = Effect.fnUntraced(function* (files: Record.ReadonlyRecord<string, string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()

  yield* Effect.forEach(
    Record.toEntries(files),
    ([file, text]) =>
      fs
        .makeDirectory(path.dirname(path.join(directory, file)), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(path.join(directory, file), text))),
    { concurrency: 1 },
  )

  const scanned = yield* scanTree("planted", "planted", directory, "files")

  const census = licenceCensus(
    Array.map(scanned.licences, (licence) => ({
      where: `planted:${licence.path}`,
      expression: licence.expression,
    })),
  )

  return { hits: scanned.hits, licences: scanned.licences, census }
})

const dep5 = (license: string) =>
  `Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/\n\nFiles: *\nCopyright: someone\nLicense: ${license}\n`

describe("Bun runtime licence identifiers", () => {
  it.effect("read the identifiers of an SPDX expression as a source file or package states it", () =>
    Effect.sync(() => {
      expect(
        Array.map(
          [
            "MIT */",
            'MIT",',
            String.raw`GPL-2.0+ OR BSD-3-Clause\n"`,
            "(BSD-2-Clause AND libpng-2.0) */",
            "GPL-3.0-or-later WITH Autoconf-exception-3.0",
            '"Apache-2.0 OR MIT"',
            "MIT/Apache-2.0",
            "Apache-2.0 / MIT",
            "mit or apache-2.0 with llvm-exception",
            "<!-- MIT -->".slice(5),
          ],
          (expression) => Option.getOrNull(licenceIds(expression)),
        ),
      ).toEqual([
        [{ id: "MIT", exception: false }],
        [{ id: "MIT", exception: false }],
        [
          { id: "GPL-2.0+", exception: false },
          { id: "BSD-3-Clause", exception: false },
        ],
        [
          { id: "BSD-2-Clause", exception: false },
          { id: "libpng-2.0", exception: false },
        ],
        [
          { id: "GPL-3.0-or-later", exception: false },
          { id: "Autoconf-exception-3.0", exception: true },
        ],
        [
          { id: "Apache-2.0", exception: false },
          { id: "MIT", exception: false },
        ],
        [
          { id: "MIT", exception: false },
          { id: "Apache-2.0", exception: false },
        ],
        [
          { id: "Apache-2.0", exception: false },
          { id: "MIT", exception: false },
        ],
        [
          { id: "mit", exception: false },
          { id: "apache-2.0", exception: false },
          { id: "llvm-exception", exception: true },
        ],
        [{ id: "MIT", exception: false }],
      ])
    }),
  )

  it.effect("read nothing from a statement that is not wholly an SPDX expression", () =>
    Effect.sync(() => {
      expect(
        Array.map(
          [
            "MIT, GPL-2.0-only",
            "MIT; GPL-3.0",
            "MIT & GPL-2.0",
            "MIT|GPL-2.0",
            "BSD-3-Clause OR [GPL-2.0]",
            "MIT GPL-2.0",
            "(MIT OR GPL-2.0",
            "MIT AND",
            "MIT WITH",
            "MIT */ GPL-2.0",
            "",
          ],
          (expression) => Option.getOrNull(licenceIds(expression)),
        ),
      ).toEqual([null, null, null, null, null, null, null, null, null, null, null])
    }),
  )

  it.effect("classify an identifier by its copyleft family, the permissive allowlist or the exception allowlist", () =>
    Effect.sync(() => {
      expect(
        Array.map(
          [
            { id: "APSL-2.0", exception: false },
            { id: "AGPL-3.0-only", exception: false },
            { id: "GPL-2.0+", exception: false },
            { id: "mit", exception: false },
            { id: "GCC-exception-3.1", exception: true },
            { id: "GCC-exception-3.1", exception: false },
            { id: "MIT", exception: true },
            { id: "Elastic-2.0", exception: false },
            { id: "LicenseRef-Proprietary", exception: false },
          ],
          (token) => Option.getOrNull(classifyLicence(token)),
        ),
      ).toEqual([
        { id: "APSL-2.0", kind: "copyleft", family: "APSL" },
        { id: "AGPL-3.0-only", kind: "copyleft", family: "AGPL" },
        { id: "GPL-2.0+", kind: "copyleft", family: "GPL" },
        { id: "MIT", kind: "permissive" },
        { id: "GCC-exception-3.1", kind: "exception" },
        null,
        null,
        null,
        null,
      ])
    }),
  )

  it.live("accept the permissive licences a tree states and turn a copyleft one into a match", () =>
    Effect.gen(function* () {
      const { hits, census } = yield* planted({
        "mit.c": "/* SPDX-License-Identifier: MIT */\nint mit;\n",
        "bsd.py": "# SPDX-License-Identifier: BSD-2-Clause OR BSD-3-Clause\n",
        "apache.rs": "// SPDX-License-Identifier: Apache-2.0 WITH LLVM-exception\n",
        "isc.js": "// SPDX-License-Identifier: ISC\n",
        "zlib.h": "/* SPDX-License-Identifier: Zlib */\n",
        "dnsinfo.h": "/* SPDX-License-Identifier: APSL-2.0 */\n",
        ".reuse/dep5": dep5("MIT"),
      })

      expect(hits).toEqual([{ path: "dnsinfo.h", family: "APSL", versions: ["2.0"] }])

      const identifiers = yield* census

      expect(identifiers).toEqual([
        { id: "APSL-2.0", kind: "copyleft", family: "APSL" },
        { id: "Apache-2.0", kind: "permissive" },
        { id: "BSD-2-Clause", kind: "permissive" },
        { id: "BSD-3-Clause", kind: "permissive" },
        { id: "ISC", kind: "permissive" },
        { id: "LLVM-exception", kind: "exception" },
        { id: "MIT", kind: "permissive" },
        { id: "Zlib", kind: "permissive" },
      ])
    }),
  )

  it.live("stop on an identifier that neither allowlist nor any copyleft family knows", () =>
    Effect.gen(function* () {
      const { hits, census } = yield* planted({
        "mit.c": "/* SPDX-License-Identifier: MIT */\n",
        "server.java": "// SPDX-License-Identifier: Elastic-2.0\n",
        "gpl.c": "// SPDX-License-Identifier: <GPL-2.0-only>\n",
        ".reuse/dep5": dep5("LicenseRef-Proprietary"),
      })

      expect(hits).toEqual([{ path: "gpl.c", family: "GPL", versions: ["2.0"] }])

      const error = yield* Effect.flip(census)

      expect(error).toEqual(
        UnknownLicence.make({
          identifiers: [
            "planted:.reuse/dep5 LicenseRef-Proprietary",
            'planted:gpl.c "<GPL-2.0-only>"',
            "planted:server.java Elastic-2.0",
          ],
        }),
      )
    }),
  )

  it.live("match and stop on a tag that names a copyleft licence after a separator no SPDX expression holds", () =>
    Effect.gen(function* () {
      const { hits, census } = yield* planted({
        "comma.c": "// SPDX-License-Identifier: MIT, GPL-2.0-only\n",
        "semicolon.c": "// SPDX-License-Identifier: MIT; GPL-3.0\n",
        "ampersand.c": "// SPDX-License-Identifier: MIT & GPL-2.0\n",
        "pipe.c": "// SPDX-License-Identifier: MIT|GPL-2.0\n",
        "bracket.c": "// SPDX-License-Identifier: BSD-3-Clause OR [GPL-2.0]\n",
      })

      expect(hits).toEqual([
        { path: "ampersand.c", family: "GPL", versions: ["2.0"] },
        { path: "bracket.c", family: "GPL", versions: ["2.0"] },
        { path: "comma.c", family: "GPL", versions: ["2.0"] },
        { path: "pipe.c", family: "GPL", versions: ["2.0"] },
        { path: "semicolon.c", family: "GPL", versions: ["3.0"] },
      ])

      const error = yield* Effect.flip(census)

      expect(error).toEqual(
        UnknownLicence.make({
          identifiers: [
            'planted:ampersand.c "MIT & GPL-2.0"',
            'planted:bracket.c "BSD-3-Clause OR [GPL-2.0]"',
            'planted:comma.c "MIT, GPL-2.0-only"',
            'planted:pipe.c "MIT|GPL-2.0"',
            'planted:semicolon.c "MIT; GPL-3.0"',
          ],
        }),
      )
    }),
  )

  it.effect("stop on package metadata whose licence names no identifier", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        licenceCensus([
          { where: "third-party.json crate example 1.0.0", expression: "" },
          { where: "sources.json example", expression: "MIT" },
        ]),
      )

      expect(error).toEqual(UnknownLicence.make({ identifiers: ['third-party.json crate example 1.0.0 ""'] }))
    }),
  )

  it.live("read back every spelling of an SPDX tag the scan matches", () =>
    Effect.gen(function* () {
      const { licences } = yield* planted({
        "tags.txt": [
          "SPDX-License-Identifier: MIT",
          "SPDX-License-Identifier = ISC",
          "SPDX-License-Identifier:Zlib",
          "SPDX-License-Identifier :BSD-2-Clause",
          "spdx-license-identifier: Unlicense",
          "",
        ].join("\n"),
      })

      expect(licences).toEqual([
        { path: "tags.txt", expression: "MIT" },
        { path: "tags.txt", expression: "ISC" },
        { path: "tags.txt", expression: "Zlib" },
        { path: "tags.txt", expression: "BSD-2-Clause" },
        { path: "tags.txt", expression: "Unlicense" },
      ])
    }),
  )
})
