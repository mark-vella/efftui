import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import {
  copyleftPattern,
  copyleftRules,
  coversVersion,
  familiesOfLicence,
  familiesOfPhrase,
  rulesFor,
  versionsIn,
} from "./copyleft.ts"
import { classifyLicence, licenceExceptions, permissiveLicences } from "./licences.ts"
import { BunSourcesJson, CopyleftScanJson, ThirdPartyJson } from "./schema.ts"
import type { Component, ComponentKind } from "./schema.ts"

const it = testEffect(BunServices.layer)

const licenses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, "..", "..", "..", "licenses", "bun")

  const read = <S extends Schema.Decoder<unknown>>(file: string, schema: S) =>
    fs.readFileString(path.join(root, file)).pipe(Effect.flatMap(Schema.decodeEffect(schema)))

  const scan = yield* read("copyleft-scan.json", CopyleftScanJson)
  const sources = yield* read("sources.json", BunSourcesJson)
  const thirdParty = yield* read("third-party.json", ThirdPartyJson)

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
} satisfies { readonly [K in ComponentKind]: (component: Component) => string }

describe("Bun runtime copyleft scan", () => {
  it.live("record the scan of the Bun release that sources.json pins, with the current pattern", () =>
    Effect.gen(function* () {
      const { scan, sources } = yield* licenses

      expect(scan.bun).toEqual({ version: sources.bun.version, commit: sources.bun.commit })
      expect(scan.pattern).toBe(copyleftPattern)
    }),
  )

  it.live("scan every source tree the runtime's components come from, whole except WebKit", () =>
    Effect.gen(function* () {
      const { scan, thirdParty } = yield* licenses
      const scanned = Array.map(scan.trees, (tree) => tree.tree)
      const expected = Array.map(thirdParty.components, (component) => treeOf[component.kind](component))

      expect(Array.filter(expected, (tree) => !Array.contains(scanned, tree))).toEqual([])

      expect(
        Array.map(
          Array.filter(scan.trees, (tree) => tree.tree === "bun" || tree.tree === "webkit"),
          (tree) => [tree.tree, tree.paths],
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

      const unindexed = Array.filter(
        Array.map(scan.trees, (tree) => tree.tree),
        (tree) => /^(dependency|crate|npm)\//.test(tree) && !Array.contains(indexed, tree),
      )

      expect(unindexed).toEqual([])
    }),
  )

  it.live("classify every match by exactly one rule, as recorded", () =>
    Effect.gen(function* () {
      const { hits } = yield* licenses

      const unclassified = Array.filter(hits, (hit) => rulesFor({ tree: hit.tree, hit }).length !== 1)

      const stale = Array.filter(hits, (hit) =>
        Option.exists(
          Array.head(rulesFor({ tree: hit.tree, hit })),
          (rule) => !Equal.equals(rule.classification, hit.classification),
        ),
      )

      const label = (hit: (typeof hits)[number]) => `${hit.tree}:${hit.path} ${hit.family}`

      expect({ unclassified: Array.map(unclassified, label), stale: Array.map(stale, label) }).toEqual({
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

        return Option.match(
          Array.findFirst(sources.components, (component) => component.name === name),
          {
            onNone: () => [`${hit.tree}:${hit.path} names unknown component ${name}`],
            onSome: (component) => {
              const licences = Array.join(component.licenses, " AND ")

              if (!Array.contains(familiesOfLicence(licences), hit.family)) {
                return [
                  `${hit.tree}:${hit.path} is ${hit.family} but ${name} is ${Array.join(component.licenses, ", ")}`,
                ]
              }

              return Array.map(
                Array.filter(
                  hit.versions ?? [],
                  (version) => !coversVersion(licences, { family: hit.family, version }),
                ),
                (version) => `${hit.tree}:${hit.path} is ${hit.family} ${version} but ${name} is ${licences}`,
              )
            },
          },
        )
      })

      expect(problems).toEqual([])
    }),
  )

  it.live("use every classification rule", () =>
    Effect.gen(function* () {
      const { hits } = yield* licenses

      const unused = Array.filter(
        copyleftRules,
        (rule) => !Array.some(hits, (hit) => Array.contains(rulesFor({ tree: hit.tree, hit }), rule)),
      )

      expect(Array.map(unused, (rule) => `${Array.join(rule.trees, ",")}:${Array.join(rule.paths, ",")}`)).toEqual([])
    }),
  )

  it.live("allow exactly the permissive licences and exceptions the recorded scan meets, classified as recorded", () =>
    Effect.gen(function* () {
      const { scan } = yield* licenses

      const recorded = (kind: "permissive" | "exception") =>
        Array.map(
          Array.filter(scan.identifiers, (identifier) => identifier.kind === kind),
          (identifier) => identifier.id,
        )

      const stale = Array.filter(
        scan.identifiers,
        (identifier) =>
          !Option.exists(
            classifyLicence({ id: identifier.id, exception: identifier.kind === "exception" }),
            Equal.equals(identifier),
          ),
      )

      expect({
        permissive: recorded("permissive"),
        exceptions: recorded("exception"),
        stale,
      }).toEqual({
        permissive: Array.sort(Record.keys(permissiveLicences), Order.String),
        exceptions: Array.sort(Record.keys(licenceExceptions), Order.String),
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
          familiesOfPhrase,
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
          familiesOfLicence,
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

  it.effect("read the licence versions a file states next to the licence's name", () =>
    Effect.sync(() => {
      const dwarf = `/* This file is free software; you can redistribute it and/or modify
   it under the terms of either

     * the GNU Lesser General Public License as published by the Free
       Software Foundation; either version 3 of the License, or (at
       your option) any later version

   or

     * the GNU General Public License as published by the Free
       Software Foundation; either version 2 of the License, or (at
       your option) any later version`

      const webkit = ` * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Library General Public
 * License as published by the Free Software Foundation; either
 * version 2 of the License, or (at your option) any later version.`

      const mpl = "// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy"

      const apsl = ` * This file contains Original Code and/or Modifications of Original Code
 * as defined in and that are subject to the Apple Public Source License
 * Version 2.0 (the 'License'). You may not use this file except in`

      expect([
        versionsIn(dwarf, "LGPL"),
        versionsIn(dwarf, "GPL"),
        versionsIn(webkit, "LGPL"),
        versionsIn(mpl, "MPL"),
        versionsIn("SPDX-License-Identifier: GPL-2.0-only", "GPL"),
        versionsIn("licensed under the BSD-style license and the GPLv2", "GPL"),
        versionsIn("TinyCC is distributed under the GNU Lesser General Public License.", "LGPL"),
        versionsIn("Stylo is licensed under MPL 2.0", "MPL"),
        versionsIn("/* Mozilla MPL\n  TODO: evaluate license, possibly rewrite */", "MPL"),
        versionsIn(apsl, "APSL"),
        versionsIn("License: APSL-2.0", "APSL"),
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
        coversVersion("LGPL-2.1", { family: "LGPL", version: "2.0-or-later" }),
        coversVersion("LGPL-2.1", { family: "LGPL", version: "3.0-or-later" }),
        coversVersion("LGPL-2.1", { family: "LGPL", version: "2.0" }),
        coversVersion("MIT AND LGPL-2.0 AND LGPL-2.1", { family: "LGPL", version: "2.1" }),
        coversVersion("LGPL-3.0-or-later OR GPL-2.0-or-later", { family: "LGPL", version: "3.0-or-later" }),
        coversVersion("LGPL-3.0-or-later OR GPL-2.0-or-later", { family: "GPL", version: "2.0-or-later" }),
        coversVersion("GPL-2.0-or-later WITH GCC-exception-2.0", { family: "GPL", version: "2.0-or-later" }),
        coversVersion("MPL-2.0", { family: "MPL", version: "1.1" }),
        coversVersion("APSL-2.0", { family: "APSL", version: "2.0" }),
        coversVersion("LGPL-2.1/MIT", { family: "LGPL", version: "2.1" }),
        coversVersion("mit or lgpl-2.1", { family: "LGPL", version: "2.1" }),
        coversVersion("(LGPL-2.1 OR MIT) AND BSD-3-Clause", { family: "LGPL", version: "2.1" }),
        coversVersion("MIT, LGPL-2.1", { family: "LGPL", version: "2.1" }),
      ]).toEqual([true, false, false, true, true, true, true, false, true, true, true, true, false])
    }),
  )
})
