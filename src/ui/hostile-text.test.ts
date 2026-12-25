import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as String from "effect/String"

import type { SurfaceId } from "@efftui/app/surfaces.ts"
import type { ViewId } from "@efftui/app/views.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import * as PopulatedApp from "@efftui/testing/populated-app.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const hostile = "evil\u001b]52;c;aGk=\u0007\u000b\u000c  name"

const shown = "evil ]52;c;aGk=     name"

const unprintable = /[\p{Cc}\p{Zl}\p{Zp}]/u

const unprintableIn = (setup: TestRendererSetup) =>
  Function.pipe(
    String.split(setup.captureCharFrame(), "\n"),
    Array.map((text, index) => ({ text, index })),
    Array.filter((row) => unprintable.test(row.text)),
    Array.map((row) => `row ${row.index}: ${jsonLiteral(row.text)}`),
  )

type PaneCase = {
  readonly surface: SurfaceId
  readonly view: ViewId
  readonly debug: boolean
  readonly keys: ReadonlyArray<AppSession.Key>
  readonly row: string
}

const panes: ReadonlyArray<PaneCase> = [
  { surface: "clients", view: "list", debug: false, keys: [], row: "evil]52;c;aGk=  name" },
  { surface: "tracer", view: "tree", debug: false, keys: ["TAB", "j", "j"], row: "…  evil ]52;c;aGk=  name" },
  { surface: "tracer", view: "operations", debug: false, keys: ["v"], row: `${shown} ` },
  { surface: "tracer", view: "heatmap", debug: false, keys: ["v", "v", "n"], row: `${shown} 1` },
  { surface: "metrics", view: "tree", debug: false, keys: [], row: `· C ${shown}` },
  { surface: "metrics", view: "charts", debug: false, keys: ["v"], row: `${shown} · Counter · 7` },
  { surface: "context", view: "tree", debug: true, keys: [], row: `Key    ${shown}` },
  { surface: "span-stack", view: "list", debug: true, keys: [], row: shown },
  { surface: "fibers", view: "tree", debug: true, keys: ["RETURN"], row: `    ${shown}` },
  { surface: "breakpoints", view: "list", debug: true, keys: ["j"], row: "Location  unknown" },
  { surface: "tracer", view: "waterfall", debug: false, keys: ["v", "v", "v", "j"], row: shown },
  { surface: "tracer", view: "flame", debug: false, keys: ["v", "v", "v", "v", "j"], row: shown },
]

test.each([...panes])(
  "the $surface pane's $view view shows control characters and line separators as spaces",
  async (pane) => {
    const setup = await AppSession.startSession(PopulatedApp.populatedApp(hostile), { width: 160, height: 30 })

    if (pane.debug) {
      await PopulatedApp.attachToPausedSession(setup)
    }

    await PopulatedApp.showFocused(setup, pane.surface)

    await AppSession.pressEach(setup, pane.keys)

    await AppSession.frameShowing(setup, pane.row)

    expect(unprintableIn(setup)).toEqual([])
  },
)

test("a debug pane shows the reason the debuggee paused for as printable text", async () => {
  const setup = await AppSession.startSession(PopulatedApp.populatedApp(hostile, { defect: false }), {
    width: 160,
    height: 30,
  })

  await PopulatedApp.attachToPausedSession(setup)
  await PopulatedApp.showFocused(setup, "context")
  await AppSession.frameShowing(setup, `Paused (${shown}).`)

  expect(unprintableIn(setup)).toEqual([])
})
