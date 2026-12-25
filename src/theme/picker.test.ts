import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { builtInThemes } from "./catalog.ts"
import type { ThemeId } from "./catalog.ts"
import * as Picker from "./picker.ts"

const builtIns = Picker.themeEntries(Option.none())

const withOmarchy = Picker.themeEntries(Option.some({ title: "Kanagawa", palette: builtInThemes.kanagawa.palette }))

const shown = (picking: Picker.Picking, selected: ThemeId = "tokyo-night") =>
  Picker.shownTheme({ selected, picking: Option.some(picking) })

const listedTitles = (picking: Picker.Picking, entries = builtIns) =>
  Array.map(Picker.pickerView(entries, "tokyo-night", picking).entries, (entry) => entry.title)

const highlightedTitle = (picking: Picker.Picking, entries = builtIns) => {
  const view = Picker.pickerView(entries, "tokyo-night", picking)

  return view.cursor.pipe(
    Option.flatMap((row) => Array.get(view.entries, row)),
    Option.map((entry) => entry.title),
  )
}

const trail = (from: Picker.Picking, offsets: ReadonlyArray<1 | -1>) =>
  Function.pipe(
    Array.scan(offsets, from, (picking, offset) => Picker.moving(picking, builtIns, offset)),
    Array.drop(1),
    Array.map((picking) => shown(picking)),
  )

describe("the theme picker's steps", () => {
  test("the picker opens on the theme in use and lists every theme by title", () => {
    const open = Picker.opening("kanagawa")

    expect(shown(open)).toBe("kanagawa")
    expect(listedTitles(open)).toHaveLength(27)
    expect(Array.take(listedTitles(open), 3)).toEqual(["Catppuccin", "Catppuccin Latte", "Ethereal"])
  })

  test("next and previous show the neighbouring theme, wrapping past either end of the list", () => {
    expect(trail(Picker.opening("vscode-dark-plus"), [1, 1, -1, -1, -1])).toEqual([
      "white",
      "catppuccin",
      "white",
      "vscode-dark-plus",
      "vantablack",
    ])
  })

  test("a filter lists the themes whose title or id contains it, ignoring case, and shows the first", () => {
    const byTitle = Picker.filtering(builtIns, "tokyo-night", "DARK")

    expect(listedTitles(byTitle)).toEqual(["GitHub Dark", "VS Code Dark+"])
    expect(shown(byTitle)).toBe("github-dark")

    const byId = Picker.filtering(builtIns, "tokyo-night", "plus")

    expect(listedTitles(byId)).toEqual(["VS Code Dark+"])
    expect(shown(byId)).toBe("vscode-dark-plus")
  })

  test("moving within a filter wraps among the matching themes only", () => {
    expect(trail(Picker.filtering(builtIns, "tokyo-night", "dark"), [1, 1])).toEqual([
      "vscode-dark-plus",
      "github-dark",
    ])
  })

  test("clearing the filter shows the opening theme again, and a filter matching nothing keeps it shown", () => {
    expect(shown(Picker.filtering(builtIns, "nord", ""), "nord")).toBe("nord")

    const unmatched = Picker.filtering(builtIns, "nord", "zzz")

    expect(listedTitles(unmatched)).toEqual([])
    expect(shown(unmatched, "nord")).toBe("nord")
  })

  test("with Omarchy, its entry is listed first and can be filtered to and moved to", () => {
    expect(Array.take(listedTitles(Picker.opening("tokyo-night"), withOmarchy), 2)).toEqual([
      "Omarchy (Kanagawa)",
      "Catppuccin",
    ])

    const filtered = Picker.filtering(withOmarchy, "tokyo-night", "kanagawa")

    expect(listedTitles(filtered, withOmarchy)).toEqual(["Omarchy (Kanagawa)", "Kanagawa"])
    expect(shown(filtered)).toBe("omarchy")

    const moved = Function.pipe(filtered, Picker.moving(withOmarchy, 1), Picker.moving(withOmarchy, 1))

    expect(shown(moved)).toBe("omarchy")
  })

  test("when the Omarchy entry appears while the picker is open, the same theme stays highlighted", () => {
    const open = Picker.opening("nord")

    expect(highlightedTitle(open, builtIns)).toEqual(Option.some("Nord"))
    expect(highlightedTitle(open, withOmarchy)).toEqual(Option.some("Nord"))
    expect(shown(Picker.moving(open, withOmarchy, 1))).toBe("opencode")
  })

  test("when the highlighted Omarchy entry disappears, nothing is highlighted, and moving starts from either end", () => {
    const open = Picker.opening("omarchy")

    expect(highlightedTitle(open, withOmarchy)).toEqual(Option.some("Omarchy (Kanagawa)"))
    expect(highlightedTitle(open, builtIns)).toEqual(Option.none())
    expect(shown(open)).toBe("omarchy")
    expect(shown(Picker.moving(open, builtIns, 1))).toBe("catppuccin")
    expect(shown(Picker.moving(open, builtIns, -1))).toBe("white")
  })
})
