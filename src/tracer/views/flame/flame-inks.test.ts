import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Record from "effect/Record"

import { builtInThemes } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"

import { flameInks } from "./FlamePane.tsx"

const verified = Record.keys(builtInThemes)

const readable = 4.5

describe("the Flame's box fills", () => {
  test("every box's text reads at 4.5:1 or more on its fill, and a failed box differs from a plain one, in every built-in theme", () => {
    const unreadable = Array.flatMap(verified, (id) => {
      const inks = flameInks(builtInThemes[id].palette)

      return Array.flatMap(Record.toEntries(inks), ([fill, ink]) =>
        contrast(ink.fg, ink.bg) >= readable ? [] : [`${id} ${fill}: ${contrast(ink.fg, ink.bg).toFixed(2)}`],
      )
    })

    expect(unreadable).toEqual([])
    expect(
      Array.map(
        verified,
        (id) => flameInks(builtInThemes[id].palette).failed.bg !== flameInks(builtInThemes[id].palette).box.bg,
      ),
    ).toEqual(Array.map(verified, () => true))
  })

  test("the ▌ of a failed frame box reads at 3:1 or more on every fill it sits on, the selection included, in every built-in theme", () => {
    const faint = Array.flatMap(verified, (id) =>
      Array.flatMap(Record.toEntries(flameInks(builtInThemes[id].palette)), ([fill, ink]) =>
        contrast(ink.mark, ink.bg) >= 3 ? [] : [`${id} ${fill}: ${contrast(ink.mark, ink.bg).toFixed(2)}`],
      ),
    )

    expect(faint).toEqual([])
  })
})
