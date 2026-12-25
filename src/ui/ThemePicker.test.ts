import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as TestHost from "effect/ui/testing/TestHost"

import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { themeChoiceAtom } from "@efftui/theme/atoms.ts"
import type { ThemeId } from "@efftui/theme/catalog.ts"
import * as Picker from "@efftui/theme/picker.ts"

import { ThemePicker } from "./ThemePicker.ts"

const it = testEffect(Layer.mergeAll(TestComponent.componentHost, CommandRequests.commandRequestsLayer))

const mountPicker = Effect.fnUntraced(function* (selected: ThemeId) {
  const registry = yield* AtomRegistry.AtomRegistry

  registry.set(themeChoiceAtom, Picker.choiceOf(selected))

  const picker = yield* TestHost.mount(ThemePicker, {})

  yield* TestComponent.reach(picker, () => true)

  return Effect.fnUntraced(function* (...commands: ReadonlyArray<CommandId>) {
    yield* TestComponent.press(...commands)

    return registry.get(themeChoiceAtom)
  })
})

it.effect("the keys of one read each act on the picker as the key before left it", () =>
  Effect.gen(function* () {
    const pressed = yield* mountPicker("tokyo-night")
    const previewed = yield* pressed("theme.pick", "theme.next", "theme.next")

    expect(Picker.shownTheme(previewed)).toBe("vscode-dark-plus")
    expect(previewed.selected).toBe("tokyo-night")

    const cancelled = yield* pressed("theme.cancel")

    expect(cancelled).toEqual(Picker.choiceOf("tokyo-night"))

    const submitted = yield* pressed("theme.pick", "theme.next", "theme.submit")

    expect(submitted).toEqual(Picker.choiceOf("vantablack"))

    const reopened = yield* pressed("theme.pick")

    expect(reopened).toEqual({
      selected: "vantablack",
      picking: Option.some(Picker.opening("vantablack")),
    })
  }),
)

it.effect("keys for the picker do nothing while it is closed", () =>
  Effect.gen(function* () {
    const pressed = yield* mountPicker("tokyo-night")

    const after = yield* pressed("theme.next", "theme.submit", "theme.cancel")

    expect(after).toEqual(Picker.choiceOf("tokyo-night"))
  }),
)

it.effect(
  "cancel, and submit on the theme already in use, ask to save nothing; submit on another theme asks to save it",
  () =>
    Effect.gen(function* () {
      const pressed = yield* mountPicker("tokyo-night")

      yield* pressed("theme.pick", "theme.next", "theme.cancel", "theme.pick", "theme.submit")
      yield* pressed("theme.pick", "theme.next", "theme.next", "theme.submit")

      const requested = yield* CommandRequests.CommandRequests.use((requests) => requests.next)

      expect(requested).toEqual(CommandRequests.CommandRequest.cases.SaveTheme.make({ theme: "vscode-dark-plus" }))
    }),
)
