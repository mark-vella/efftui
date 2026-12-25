import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { appConfigTestLayer } from "@efftui/testing/app-layer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { themeStateLayer } from "./ThemeState.ts"
import { builtInThemes } from "./catalog.ts"
import type { ThemeId } from "./catalog.ts"
import { themeMachine } from "./machine.ts"
import type { ThemeEvent } from "./machine.ts"
import { pickerView, shownTheme, themeEntries } from "./picker.ts"
import type { ThemeEntry } from "./picker.ts"

type ThemeActor = EffectActor<typeof themeMachine>

type ThemeSnapshot = ReturnType<ThemeActor["getSnapshot"]>

const noStateDirectory = ConfigProvider.layer(ConfigProvider.fromUnknown({}))

const it = testEffect(commandRequestsLayer)

const withTheme = (theme: ThemeId) =>
  Effect.provide(
    themeStateLayer.pipe(Layer.provide(appConfigTestLayer({ theme })), Layer.provideMerge(noStateDirectory)),
  )

const startPicker = Effect.gen(function* () {
  const actor = yield* createEffectActor(themeMachine)

  yield* waitFor(actor, (snapshot) => snapshot.matches("ready"))

  return actor
})

const after = Effect.fnUntraced(function* (actor: ThemeActor, events: ReadonlyArray<ThemeEvent>) {
  yield* Effect.forEach(
    events,
    Effect.fnUntraced(function* (event) {
      const before = actor.getSnapshot()

      yield* send(actor, event)
      yield* waitFor(actor, (snapshot) => snapshot !== before)
    }),
    { concurrency: 1, discard: true },
  )

  return actor.getSnapshot()
})

const shown = ({ context }: ThemeSnapshot) => shownTheme(context.selected, context.picking)

const builtIns = themeEntries(Option.none())

const withOmarchy = themeEntries(Option.some({ title: "Kanagawa", palette: builtInThemes.kanagawa.palette }))

const listedTitles = ({ context }: ThemeSnapshot, entries = builtIns) =>
  Option.map(context.picking, (picking) =>
    Array.map(pickerView(entries, context.selected, picking).entries, (entry) => entry.title),
  )

const highlightedTitle = ({ context }: ThemeSnapshot, entries: ReadonlyArray<ThemeEntry>) =>
  Option.flatMap(context.picking, (picking) => {
    const view = pickerView(entries, context.selected, picking)

    return Option.flatMap(view.cursor, (row) => Option.map(Array.get(view.entries, row), (entry) => entry.title))
  })

const opened: ThemeEvent = { type: "PICKER.OPEN" }

const next: ThemeEvent = { type: "PICKER.NEXT", entries: builtIns }

const previous: ThemeEvent = { type: "PICKER.PREV", entries: builtIns }

const filter = (query: string, entries = builtIns): ThemeEvent => ({ type: "PICKER.FILTER", query, entries })

describe("theme machine", () => {
  it.effect(
    "with no saved theme, starts on the config file's theme and opens the picker on it, listing every theme by title",
    () =>
      Effect.gen(function* () {
        const actor = yield* startPicker

        expect(shown(actor.getSnapshot())).toBe("kanagawa")

        const open = yield* after(actor, [opened])

        expect(shown(open)).toBe("kanagawa")
        expect(Option.map(listedTitles(open), (titles) => titles.length)).toEqual(Option.some(27))
        expect(Option.map(listedTitles(open), (titles) => Array.take(titles, 3))).toEqual(
          Option.some(["Catppuccin", "Catppuccin Latte", "Ethereal"]),
        )
      }).pipe(withTheme("kanagawa")),
  )

  it.effect("next and previous show the neighbouring theme, wrapping past either end of the list", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      yield* after(actor, [opened])

      const trail = yield* Effect.forEach(
        [next, next, previous, previous, previous],
        (event) => Effect.map(after(actor, [event]), shown),
        { concurrency: 1 },
      )

      expect(trail).toEqual(["white", "catppuccin", "white", "vscode-dark-plus", "vantablack"])
    }).pipe(withTheme("vscode-dark-plus")),
  )

  it.effect("a filter lists the themes whose title or id contains it, ignoring case, and shows the first", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const byTitle = yield* after(actor, [opened, filter("DARK")])

      expect(listedTitles(byTitle)).toEqual(Option.some(["GitHub Dark", "VS Code Dark+"]))
      expect(shown(byTitle)).toBe("github-dark")

      const byId = yield* after(actor, [filter("plus")])

      expect(listedTitles(byId)).toEqual(Option.some(["VS Code Dark+"]))
      expect(shown(byId)).toBe("vscode-dark-plus")
    }).pipe(withTheme("tokyo-night")),
  )

  it.effect("moving within a filter wraps among the matching themes only", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      yield* after(actor, [opened, filter("dark")])

      const trail = yield* Effect.forEach([next, next], (event) => Effect.map(after(actor, [event]), shown), {
        concurrency: 1,
      })

      expect(trail).toEqual(["vscode-dark-plus", "github-dark"])
    }).pipe(withTheme("tokyo-night")),
  )

  it.effect("clearing the filter shows the opening theme again, and a filter matching nothing keeps it shown", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const cleared = yield* after(actor, [opened, filter("gruv"), filter("")])

      expect(shown(cleared)).toBe("nord")

      const unmatched = yield* after(actor, [filter("zzz")])

      expect(listedTitles(unmatched)).toEqual(Option.some([]))
      expect(shown(unmatched)).toBe("nord")
    }).pipe(withTheme("nord")),
  )

  it.effect("cancel closes the picker and restores the opening theme", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const cancelled = yield* after(actor, [opened, next, next, { type: "PICKER.CANCEL" }])

      expect(listedTitles(cancelled)).toEqual(Option.none())
      expect(shown(cancelled)).toBe("tokyo-night")
    }).pipe(withTheme("tokyo-night")),
  )

  it.effect("submit closes the picker and keeps the highlighted theme, so the next opening starts on it", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const submitted = yield* after(actor, [opened, next, { type: "PICKER.SUBMIT" }])

      expect(listedTitles(submitted)).toEqual(Option.none())
      expect(shown(submitted)).toBe("vantablack")

      const reopened = yield* after(actor, [opened])

      expect(shown(reopened)).toBe("vantablack")
    }).pipe(withTheme("tokyo-night")),
  )

  it.effect("submit with a filter matching nothing closes the picker on the opening theme", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const submitted = yield* after(actor, [opened, filter("zzz"), { type: "PICKER.SUBMIT" }])

      expect(listedTitles(submitted)).toEqual(Option.none())
      expect(shown(submitted)).toBe("tokyo-night")
    }).pipe(withTheme("tokyo-night")),
  )

  it.effect(
    "cancel, and submit on the theme already in use, ask to save nothing; submit on another theme asks to save it",
    () =>
      Effect.gen(function* () {
        const actor = yield* startPicker

        yield* after(actor, [
          opened,
          next,
          { type: "PICKER.CANCEL" },
          opened,
          { type: "PICKER.SUBMIT" },
          opened,
          next,
          next,
          { type: "PICKER.SUBMIT" },
        ])

        const requested = yield* CommandRequests.use((requests) => requests.next)

        expect(requested).toEqual(CommandRequest.cases.SaveTheme.make({ theme: "vscode-dark-plus" }))
      }).pipe(withTheme("tokyo-night")),
  )

  it.effect("with Omarchy, its entry is listed first and can be filtered to, moved to and kept", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const open = yield* after(actor, [opened])

      expect(Option.map(listedTitles(open, withOmarchy), (titles) => Array.take(titles, 2))).toEqual(
        Option.some(["Omarchy (Kanagawa)", "Catppuccin"]),
      )

      const filtered = yield* after(actor, [filter("kanagawa", withOmarchy)])

      expect(listedTitles(filtered, withOmarchy)).toEqual(Option.some(["Omarchy (Kanagawa)", "Kanagawa"]))
      expect(shown(filtered)).toBe("omarchy")

      const moved = yield* after(actor, [next, { type: "PICKER.NEXT", entries: withOmarchy }])

      expect(shown(moved)).toBe("omarchy")

      const kept = yield* after(actor, [{ type: "PICKER.SUBMIT" }])

      expect(shown(kept)).toBe("omarchy")
    }).pipe(withTheme("tokyo-night")),
  )

  it.effect("when the Omarchy entry appears while the picker is open, the same theme stays highlighted", () =>
    Effect.gen(function* () {
      const actor = yield* startPicker

      const open = yield* after(actor, [opened])

      expect(highlightedTitle(open, builtIns)).toEqual(Option.some("Nord"))
      expect(highlightedTitle(open, withOmarchy)).toEqual(Option.some("Nord"))
      expect(shown(open)).toBe("nord")

      const moved = yield* after(actor, [{ type: "PICKER.NEXT", entries: withOmarchy }])

      expect(shown(moved)).toBe("opencode")
    }).pipe(withTheme("nord")),
  )

  it.effect(
    "when the highlighted Omarchy entry disappears, nothing is highlighted, and moving starts from either end",
    () =>
      Effect.gen(function* () {
        const actor = yield* startPicker

        const open = yield* after(actor, [opened])

        expect(highlightedTitle(open, withOmarchy)).toEqual(Option.some("Omarchy (Kanagawa)"))
        expect(highlightedTitle(open, builtIns)).toEqual(Option.none())
        expect(shown(open)).toBe("omarchy")

        const down = yield* after(actor, [next])

        expect(shown(down)).toBe("catppuccin")

        const up = yield* after(actor, [opened, previous])

        expect(shown(up)).toBe("white")
      }).pipe(withTheme("omarchy")),
  )
})
