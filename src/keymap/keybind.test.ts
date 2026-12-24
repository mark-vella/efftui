import { describe, expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import { it } from "@efftui/testing/effect-test.ts"

import { Definitions, KeybindOverrides, resolveKeybinds } from "./keybind.ts"
import type { Keybinds } from "./keybind.ts"

const keysOf = (keybinds: Keybinds, command: string) => keybinds.get(command).map((binding) => binding.key)

const decodeOverrides = Schema.decodeUnknownEffect(KeybindOverrides)

const overridesIssue = (overrides: Schema.Json) =>
  Effect.map(Effect.flip(decodeOverrides(overrides)), (error) => error.message)

const leaderIssue = (leader: Schema.Json) => overridesIssue({ leader })

describe("resolveKeybinds", () => {
  test("no overrides yields the default keys", () => {
    const keybinds = resolveKeybinds({})

    expect(keysOf(keybinds, "leader")).toEqual(["ctrl+x"])
    expect(keysOf(keybinds, "app.quit")).toEqual(["q"])
    expect(keysOf(keybinds, "app.exit")).toEqual(["ctrl+c"])
    expect(keysOf(keybinds, "pane.next")).toEqual(["tab"])
    expect(keysOf(keybinds, "pane.prev")).toEqual(["shift+tab"])
    expect(keysOf(keybinds, "surface.next")).toEqual(["]"])
    expect(keysOf(keybinds, "surface.prev")).toEqual(["["])
    expect(keysOf(keybinds, "details.down")).toEqual(["j", "down"])
    expect(keysOf(keybinds, "details.up")).toEqual(["k", "up"])
    expect(keysOf(keybinds, "help.toggle")).toEqual(["?"])
    expect(keysOf(keybinds, "mode.pop")).toEqual(["escape"])
    expect(keysOf(keybinds, "go.metrics")).toEqual(["<leader>pm"])
  })

  test("the leader key can be overridden like any command key", () => {
    const keybinds = resolveKeybinds({ leader: "space" })

    expect(keysOf(keybinds, "leader")).toEqual(["space"])
    expect(keysOf(keybinds, "go.metrics")).toEqual(["<leader>pm"])
  })

  test("an override replaces the default key", () => {
    const keybinds = resolveKeybinds({ pane_next: "n" })

    expect(keysOf(keybinds, "pane.next")).toEqual(["n"])
    expect(keysOf(keybinds, "pane.prev")).toEqual(["shift+tab"])
  })

  test("none unbinds the command", () => {
    const keybinds = resolveKeybinds({ details_down: "none" })

    expect(keysOf(keybinds, "details.down")).toEqual([])
    expect(keysOf(keybinds, "details.up")).toEqual(["k", "up"])
  })
})

describe("KeybindOverrides", () => {
  it.effect("the leader accepts one key, written as a string or as a key stroke", () =>
    Effect.gen(function* () {
      const overrides = yield* Effect.all([
        decodeOverrides({ leader: "ctrl+a" }),
        decodeOverrides({ leader: "f12" }),
        decodeOverrides({ leader: "+" }),
        decodeOverrides({ leader: { name: "a", ctrl: true } }),
        decodeOverrides({ leader: "ctrl+X" }),
        decodeOverrides({ leader: { name: "X", ctrl: true } }),
      ])

      expect(overrides).toEqual([
        { leader: "ctrl+a" },
        { leader: "f12" },
        { leader: "+" },
        { leader: { name: "a", ctrl: true } },
        { leader: "ctrl+X" },
        { leader: { name: "X", ctrl: true } },
      ])
    }),
  )

  it.effect("a command binding accepts an upper-case letter written with a modifier", () =>
    Effect.gen(function* () {
      const overrides = {
        pane_next: "ctrl+A",
        tracer_reset: "shift+R",
        tracer_toggle: "hyper+R",
        details_down: [{ name: "J", shift: true }, "down"],
      }

      expect(yield* decodeOverrides(overrides)).toEqual(overrides)
    }),
  )

  for (const [where, overrides, issue] of [
    ["a command's key", { tracer_reset: "R" }, 'write "R" as "shift+r"\n  at ["tracer_reset"]'],
    ["a key in a sequence", { go_metrics: "<leader>pM" }, 'write "M" as "shift+m"\n  at ["go_metrics"]'],
    ["one key of a list", { details_down: ["J", "down"] }, 'write "J" as "shift+j"\n  at ["details_down"][0]'],
    ["the leader", { leader: "X" }, 'write "X" as "shift+x"\n  at ["leader"]'],
    ["the leader's key stroke", { leader: { name: "X" } }, 'write "X" as "shift+x"\n  at ["leader"]'],
  ] as const) {
    it.effect(`an upper-case letter without shift as ${where} is rejected with a message naming its shift form`, () =>
      Effect.gen(function* () {
        expect(yield* overridesIssue(overrides)).toBe(`Expected lower-case key names; ${issue}`)
      }),
    )
  }

  test("every default binding is accepted as an override", () => {
    const defaults = Record.map(Definitions, (definition) => definition.default)

    expect(Schema.is(KeybindOverrides)(defaults)).toBe(true)
  })

  for (const [kind, leader] of [
    ["none", "none"],
    ["false", false],
    ["two keys", ["ctrl+x", "space"]],
    ["a one-key list", ["ctrl+x"]],
    ["a two-stroke sequence", "ab"],
    ["a reference to itself", "<leader>"],
    ["an empty string", ""],
    ["an unfinished modifier", "ctrl+"],
    ["a modified key followed by another key", "ctrl+x a"],
    ["a control character", "\u0000"],
  ] as const) {
    it.effect(`the leader rejects ${kind} with a message asking for exactly one key`, () =>
      Effect.gen(function* () {
        expect(yield* leaderIssue(leader)).toBe(
          'Expected exactly one key for the leader, such as "ctrl+x" or "space"\n  at ["leader"]',
        )
      }),
    )
  }

  for (const [kind, leader] of [
    ["an empty name", { name: "" }],
    ["two keys in one name", { name: "ab" }],
    ["a modifier written into the name", { name: "ctrl+x", ctrl: true }],
  ] as const) {
    it.effect(`the leader rejects a key stroke with ${kind} with a message asking for one key name`, () =>
      Effect.gen(function* () {
        expect(yield* leaderIssue(leader)).toBe('Expected one key name, such as "x" or "tab"\n  at ["leader"]["name"]')
      }),
    )
  }

  for (const [kind, binding] of [
    ["an unfinished modifier", "ctrl+"],
    ["an empty string", ""],
    ["an unknown token", "<lead>pn"],
    ["a key name with a space in it", "ctrl+x a"],
  ] as const) {
    it.effect(`a command binding rejects ${kind} with a message naming the command`, () =>
      Effect.gen(function* () {
        expect(yield* overridesIssue({ pane_next: binding })).toBe(
          'Use a key or key sequence, such as "ctrl+x", "tab" or "<leader>pm"\n  at ["pane_next"]',
        )
      }),
    )
  }

  it.effect("a command binding list rejects the one entry the keymap cannot bind", () =>
    Effect.gen(function* () {
      expect(yield* overridesIssue({ pane_next: ["n", "ctrl+"] })).toBe(
        'Use a key or key sequence, such as "ctrl+x", "tab" or "<leader>pm"\n  at ["pane_next"][1]',
      )
    }),
  )
})
