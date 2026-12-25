import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Record from "effect/Record"

import { builtInThemes } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"

import { flameInks } from "./FlamePane.tsx"

const verified = Record.keys(builtInThemes)

const readable = 4.5

test("every box's text reads at 4.5:1 or more on its fill, and a failed box differs from a plain one, in every built-in theme", () => {
  const unreadable = Array.flatMap(verified, (id) => {
    const inks = flameInks(builtInThemes[id].palette)

    return Function.pipe(
      inks,
      Record.toEntries,
      Array.map(([fill, ink]) => ({ fill, ratio: contrast(ink.fg, ink.bg) })),
      Array.filter((text) => text.ratio < readable),
      Array.map((text) => `${id} ${text.fill}: ${text.ratio.toFixed(2)}`),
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
    Function.pipe(
      flameInks(builtInThemes[id].palette),
      Record.toEntries,
      Array.map(([fill, ink]) => ({ fill, ratio: contrast(ink.mark, ink.bg) })),
      Array.filter((mark) => mark.ratio < 3),
      Array.map((mark) => `${id} ${mark.fill}: ${mark.ratio.toFixed(2)}`),
    ),
  )

  expect(faint).toEqual([])
})
