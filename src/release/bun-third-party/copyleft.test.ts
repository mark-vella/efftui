import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import * as Copyleft from "./copyleft.ts"
import * as Licences from "./licences.ts"
import * as ThirdPartySchema from "./schema.ts"

const it = testEffect(BunServices.layer)

type RecordedHit = ThirdPartySchema.CopyleftHit & { readonly tree: string }

const labelOf = (hit: RecordedHit) => `${hit.tree}:${hit.path} ${hit.family}`

const licenses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..", "..", "..", "licenses", "bun")

  const read = <S extends Schema.Decoder<unknown>>(file: string, schema: S) =>
    fs.readFileString(path.join(root, file)).pipe(Effect.flatMap(Schema.decodeEffect(schema)))

  const scan = yield* read("copyleft-scan.json", ThirdPartySchema.CopyleftScanJson)
  const sources = yield* read("sources.json", ThirdPartySchema.BunSourcesJson)
  const thirdParty = yield* read("third-party.json", ThirdPartySchema.ThirdPartyJson)

  const hits = Array.flatMap(scan.trees, (scanned) =>
    Array.map(scanned.hits, (hit) => ({ tree: scanned.tree, ...hit })),
  )

  return { scan, sources, thirdParty, hits }
})

const treeOf = {
  dependency: (component) => `dependency/${component.name}`,
  port: () => "bun",
  crate: (component) => `crate/${component.name}@${component.version}`,
  npm: (component) => `npm/${component.name}@${component.version}`,
  icu: () => "icu",
  bun: () => "bun",
  webkit: () => "webkit",
  rust: (component) => `rust/${component.name}`,
} satisfies { readonly [K in ThirdPartySchema.ComponentKind]: (component: ThirdPartySchema.Component) => string }

it.live("record the scan of the Bun release that sources.json pins, with the current pattern", () =>
  Effect.gen(function* () {
    const { scan, sources } = yield* licenses

    expect(scan.bun).toEqual({ version: sources.bun.version, commit: sources.bun.commit })
    expect(scan.pattern).toBe(Copyleft.copyleftPattern)
  }),
)

it.live("scan every source tree the runtime's components come from, whole except WebKit", () =>
  Effect.gen(function* () {
    const { scan, thirdParty } = yield* licenses
    const scanned = Array.map(scan.trees, (tree) => tree.tree)
    const expected = Array.map(thirdParty.components, (component) => treeOf[component.kind](component))

    expect(Array.filter(expected, (tree) => !Array.contains(scanned, tree))).toEqual([])

    expect(
      Function.pipe(
        scan.trees,
        Array.filter((tree) => tree.tree === "bun" || tree.tree === "webkit"),
        Array.map((tree) => [tree.tree, tree.paths]),
      ),
    ).toEqual([
      ["bun", []],
      ["webkit", ["Source/JavaScriptCore", "Source/WTF", "Source/bmalloc"]],
    ])
  }),
)

it.live("index a third-party component for every scanned dependency, crate and npm package", () =>
  Effect.gen(function* () {
    const { scan, thirdParty } = yield* licenses
    const indexed = Array.map(thirdParty.components, (component) => treeOf[component.kind](component))

    const unindexed = Function.pipe(
      scan.trees,
      Array.map((tree) => tree.tree),
      Array.filter((tree) => /^(dependency|crate|npm)\//.test(tree) && !Array.contains(indexed, tree)),
    )

    expect(unindexed).toEqual([])
  }),
)

it.live("classify every match by exactly one rule, as recorded", () =>
  Effect.gen(function* () {
    const { hits } = yield* licenses

    const unclassified = Array.filter(hits, (hit) => Copyleft.rulesFor({ tree: hit.tree, hit }).length !== 1)

    const stale = Array.filter(hits, (hit) =>
      Function.pipe(
        Copyleft.rulesFor({ tree: hit.tree, hit }),
        Array.head,
        Option.exists((rule) => !Equal.equals(rule.classification, hit.classification)),
      ),
    )

    expect({ unclassified: Array.map(unclassified, labelOf), stale: Array.map(stale, labelOf) }).toEqual({
      unclassified: [],
      stale: [],
    })
  }),
)

it.live("cover every match with a sources.json component that names its licence family and stated versions", () =>
  Effect.gen(function* () {
    const { hits, sources } = yield* licenses

    const problems = Array.flatMap(hits, (hit) => {
      if (hit.classification.kind === "excluded") {
        return []
      }

      const name = hit.classification.component

      return Function.pipe(
        sources.components,
        Array.findFirst((component) => component.name === name),
        Option.match({
          onNone: () => [`${hit.tree}:${hit.path} names unknown component ${name}`],
          onSome: (component) => {
            const licences = Array.join(component.licenses, " AND ")

            if (!Array.contains(Copyleft.familiesOfLicence(licences), hit.family)) {
              return [`${hit.tree}:${hit.path} is ${hit.family} but ${name} is ${Array.join(component.licenses, ", ")}`]
            }

            return Function.pipe(
              Array.fromIterable(hit.versions ?? []),
              Array.filter((version) => !Copyleft.coversVersion(licences, { family: hit.family, version })),
              Array.map((version) => `${hit.tree}:${hit.path} is ${hit.family} ${version} but ${name} is ${licences}`),
            )
          },
        }),
      )
    })

    expect(problems).toEqual([])
  }),
)

it.live("use every classification rule", () =>
  Effect.gen(function* () {
    const { hits } = yield* licenses

    const unused = Array.filter(
      Copyleft.copyleftRules,
      (rule) => !Array.some(hits, (hit) => Array.contains(Copyleft.rulesFor({ tree: hit.tree, hit }), rule)),
    )

    expect(Array.map(unused, (rule) => `${Array.join(rule.trees, ",")}:${Array.join(rule.paths, ",")}`)).toEqual([])
  }),
)

it.live("allow exactly the permissive licences and exceptions the recorded scan meets, classified as recorded", () =>
  Effect.gen(function* () {
    const { scan } = yield* licenses

    const recorded = (kind: "permissive" | "exception") =>
      Function.pipe(
        scan.identifiers,
        Array.filter((identifier) => identifier.kind === kind),
        Array.map((identifier) => identifier.id),
      )

    const stale = Array.filter(
      scan.identifiers,
      (identifier) =>
        !Option.exists(
          Licences.classifyLicence({ id: identifier.id, exception: identifier.kind === "exception" }),
          Equal.equals(identifier),
        ),
    )

    expect({
      permissive: recorded("permissive"),
      exceptions: recorded("exception"),
      stale,
    }).toEqual({
      permissive: Array.sort(Record.keys(Licences.permissiveLicences), Order.String),
      exceptions: Array.sort(Record.keys(Licences.licenceExceptions), Order.String),
      stale: [],
    })
  }),
)

it.effect("name the licence family of every matched phrase and SPDX expression", () =>
  Effect.sync(() => {
    expect(
      Array.map(
        [
          "GNU General Public",
          "GNU Lesser General",
          "gnu library general",
          "Affero General",
          "Mozilla Public",
          "mozilla.org/MPL",
          "Artistic License",
          "Eclipse Public",
          "Common Development and Distribution",
          "Apple Public Source",
          "APSL",
          "Common Public License",
          "Common Public Attribution",
          "Open Software License",
          "European Union Public",
          "Server Side Public",
          "Business Source License",
          "Sleepycat",
          "CeCILL",
          "GPLv2",
          "LGPLv3",
          "GPL-2",
          "LGPL-2",
          "AGPL",
          "MPL",
          "EPL-2",
          "NPL-1",
          "SPDX-License-Identifier: GPL-2.0",
        ],
        Copyleft.familiesOfPhrase,
      ),
    ).toEqual([
      ["GPL"],
      ["LGPL"],
      ["LGPL"],
      ["AGPL"],
      ["MPL"],
      ["MPL"],
      ["Artistic"],
      ["EPL"],
      ["CDDL"],
      ["APSL"],
      ["APSL"],
      ["CPL"],
      ["CPAL"],
      ["OSL"],
      ["EUPL"],
      ["SSPL"],
      ["BUSL"],
      ["Sleepycat"],
      ["CeCILL"],
      ["GPL"],
      ["LGPL"],
      ["GPL"],
      ["LGPL"],
      ["AGPL"],
      ["MPL"],
      ["EPL"],
      ["NPL"],
      [],
    ])

    expect(
      Array.map(
        [
          "GPL-2.0-or-later WITH GCC-exception-2.0",
          "LGPL-2.1",
          "BSD-3-Clause OR GPL-2.0-only",
          "(MIT OR Apache-2.0) AND MPL-2.0",
          "Artistic-2.0",
          "APSL-2.0",
          "AGPL-3.0-or-later OR LGPL-3.0-only",
          "CECILL-B",
          "MIT",
          "MIT/GPL-2.0-only",
          "GPL-2.0-only/MIT",
          "mit or lgpl-2.1-only",
          "Apache-2.0 WITH LLVM-exception",
          "MIT WITH GPL-3.0-linking-exception",
          "MIT, GPL-2.0-only",
        ],
        Copyleft.familiesOfLicence,
      ),
    ).toEqual([
      ["GPL"],
      ["LGPL"],
      ["GPL"],
      ["MPL"],
      ["Artistic"],
      ["APSL"],
      ["AGPL", "LGPL"],
      [],
      [],
      ["GPL"],
      ["GPL"],
      ["LGPL"],
      [],
      [],
      [],
    ])
  }),
)

const dwarf = String.stripMargin(`
|/* This file is free software; you can redistribute it and/or modify
|   it under the terms of either
|
|     * the GNU Lesser General Public License as published by the Free
|       Software Foundation; either version 3 of the License, or (at
|       your option) any later version
|
|   or
|
|     * the GNU General Public License as published by the Free
|       Software Foundation; either version 2 of the License, or (at
|       your option) any later version
`)

const webkit = String.stripMargin(`
| * This library is free software; you can redistribute it and/or
| * modify it under the terms of the GNU Library General Public
| * License as published by the Free Software Foundation; either
| * version 2 of the License, or (at your option) any later version.
`)

const apsl = String.stripMargin(`
| * This file contains Original Code and/or Modifications of Original Code
| * as defined in and that are subject to the Apple Public Source License
| * Version 2.0 (the 'License'). You may not use this file except in
`)

it.effect("read the licence versions a file states next to the licence's name", () =>
  Effect.sync(() => {
    const mpl = "// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy"

    expect([
      Copyleft.versionsIn(dwarf, "LGPL"),
      Copyleft.versionsIn(dwarf, "GPL"),
      Copyleft.versionsIn(webkit, "LGPL"),
      Copyleft.versionsIn(mpl, "MPL"),
      Copyleft.versionsIn("SPDX-License-Identifier: GPL-2.0-only", "GPL"),
      Copyleft.versionsIn("licensed under the BSD-style license and the GPLv2", "GPL"),
      Copyleft.versionsIn("TinyCC is distributed under the GNU Lesser General Public License.", "LGPL"),
      Copyleft.versionsIn("Stylo is licensed under MPL 2.0", "MPL"),
      Copyleft.versionsIn("/* Mozilla MPL\n  TODO: evaluate license, possibly rewrite */", "MPL"),
      Copyleft.versionsIn(apsl, "APSL"),
      Copyleft.versionsIn("License: APSL-2.0", "APSL"),
    ]).toEqual([
      ["3.0-or-later"],
      ["2.0-or-later"],
      ["2.0-or-later"],
      ["2.0"],
      ["2.0"],
      ["2.0"],
      [],
      ["2.0"],
      [],
      ["2.0"],
      ["2.0"],
    ])
  }),
)

it.effect("cover a stated licence version by the same version, or an or-later one by any later version", () =>
  Effect.sync(() => {
    expect([
      Copyleft.coversVersion("LGPL-2.1", { family: "LGPL", version: "2.0-or-later" }),
      Copyleft.coversVersion("LGPL-2.1", { family: "LGPL", version: "3.0-or-later" }),
      Copyleft.coversVersion("LGPL-2.1", { family: "LGPL", version: "2.0" }),
      Copyleft.coversVersion("MIT AND LGPL-2.0 AND LGPL-2.1", { family: "LGPL", version: "2.1" }),
      Copyleft.coversVersion("LGPL-3.0-or-later OR GPL-2.0-or-later", { family: "LGPL", version: "3.0-or-later" }),
      Copyleft.coversVersion("LGPL-3.0-or-later OR GPL-2.0-or-later", { family: "GPL", version: "2.0-or-later" }),
      Copyleft.coversVersion("GPL-2.0-or-later WITH GCC-exception-2.0", { family: "GPL", version: "2.0-or-later" }),
      Copyleft.coversVersion("MPL-2.0", { family: "MPL", version: "1.1" }),
      Copyleft.coversVersion("APSL-2.0", { family: "APSL", version: "2.0" }),
      Copyleft.coversVersion("LGPL-2.1/MIT", { family: "LGPL", version: "2.1" }),
      Copyleft.coversVersion("mit or lgpl-2.1", { family: "LGPL", version: "2.1" }),
      Copyleft.coversVersion("(LGPL-2.1 OR MIT) AND BSD-3-Clause", { family: "LGPL", version: "2.1" }),
      Copyleft.coversVersion("MIT, LGPL-2.1", { family: "LGPL", version: "2.1" }),
    ]).toEqual([true, false, false, true, true, true, true, false, true, true, true, true, false])
  }),
)
