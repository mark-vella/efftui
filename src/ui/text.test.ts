import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiTest from "@effect/ui-opentui/testing/OpenTuiTest"
import { it } from "@efftui/testing/effect-test.ts"

import { safeText, textLine } from "./text.ts"

const hostile = "evil\u001b]52;c;aGk=\u0007\u000b\u000c name"

const shown = "evil ]52;c;aGk=    name"

const Lines = OpenTui.component({
  name: "Lines",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.box
      .style({ flexDirection: "column", width: 40 })
      .children(
        safeText(h, {}, hostile),
        safeText(h, {}, { text: hostile, fg: "#ffffff" }),
        textLine(h, {}, "a ", { text: hostile }, " that is too long for the row it is on"),
        safeText(h, {}, "below"),
      ),
})

it.live("control characters and line separators show as spaces, and a text line stays on its row", () =>
  Effect.gen(function* () {
    const { render } = yield* OpenTuiTest.mount(Lines, {}, { width: 40, height: 4 })
    const frame = yield* render
    const [plain, styled, line, below] = String.split(frame, "\n")

    expect([plain?.trimEnd(), styled?.trimEnd(), below?.trimEnd()]).toEqual([shown, shown, "below"])
    expect(line).toStartWith(`a ${shown.slice(0, 8)}`)
  }),
)
