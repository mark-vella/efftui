import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as String from "effect/String"

import { surfaceOrder } from "@efftui/app/surfaces.ts"
import type { SurfaceId } from "@efftui/app/surfaces.ts"
import { AppConfig, DefaultSettings } from "@efftui/config/AppConfig.ts"
import { ConfigFileIgnored } from "@efftui/config/error.ts"
import { appLayerOn, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import * as PopulatedApp from "@efftui/testing/populated-app.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(30).pipe(Duration.toMillis, setDefaultTimeout)

const headerRows = 4

const sizes = [
  { width: 80, height: 12 },
  { width: 80, height: 24 },
  { width: 60, height: 20 },
] as const

const debugSurfaces: ReadonlyArray<SurfaceId> = ["context", "span-stack", "fibers", "breakpoints"]

const paneRows = (setup: TestRendererSetup) =>
  Function.pipe(
    setup.captureCharFrame(),
    String.split("\n"),
    Array.drop(headerRows),
    Array.takeWhile((row) => /^[┌│└]/.test(row)),
  )

const frameEdges = { "┌": "┐", "│": "│", "└": "┘" } as const

const labelled = (name: string, rows: ReadonlyArray<string>) =>
  Array.map(rows, (row, index) => ({ row, label: `${name} ${index}: ${row}` }))

const brokenBorders = (setup: TestRendererSetup, width: number) => {
  const rows = paneRows(setup)
  const header = Function.pipe(setup.captureCharFrame(), String.split("\n"), Array.take(headerRows))

  const whole = (row: string) =>
    row.length === width &&
    Array.some(Record.toEntries(frameEdges), ([left, right]) => row.startsWith(left) && row.endsWith(right))

  return [
    ...Function.pipe(
      labelled("header", header),
      Array.filter((line) => /[┌┐└┘╭╮╰╯│]/.test(line.row)),
      Array.map((line) => line.label),
    ),
    ...(rows[0]?.startsWith("┌") === true ? [] : [`top: ${rows[0] ?? "no row"}`]),
    ...(rows.at(-1)?.startsWith("└") === true ? [] : [`bottom: ${rows.at(-1) ?? "no row"}`]),
    ...Function.pipe(
      labelled("row", rows),
      Array.filter((line) => !whole(line.row)),
      Array.map((line) => line.label),
    ),
  ]
}

describe.each([...sizes])("at $width x $height", (size) => {
  test.each([...surfaceOrder])("the %s pane keeps its borders whole under the header", async (surface) => {
    const setup = await AppSession.startSession(PopulatedApp.populatedApp("checkout"), size)

    if (Array.contains(debugSurfaces, surface)) {
      await PopulatedApp.attachToPausedSession(setup)
    }

    await PopulatedApp.showFocused(setup, surface)
    await AppSession.press(setup, "RETURN")

    expect(brokenBorders(setup, size.width)).toEqual([])
  })
})

describe.each([...sizes])("the Tracer's Operations view at $width x $height", (size) => {
  test("keeps its borders whole", async () => {
    const setup = await AppSession.startSession(PopulatedApp.populatedApp("checkout"), size)

    await PopulatedApp.showFocused(setup, "tracer")
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "Operations · by span name")

    expect(brokenBorders(setup, size.width)).toEqual([])
  })
})

describe.each([...sizes])("the Tracer's Heatmap view at $width x $height", (size) => {
  test("keeps its borders whole", async () => {
    const setup = await AppSession.startSession(PopulatedApp.populatedApp("checkout"), size)

    await PopulatedApp.showFocused(setup, "tracer")
    await AppSession.press(setup, "v")
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "Heatmap · duration over time")

    expect(brokenBorders(setup, size.width)).toEqual([])
  })
})

describe.each([...sizes])("the Tracer's Flame view at $width x $height", (size) => {
  test("keeps its borders whole", async () => {
    const setup = await AppSession.startSession(PopulatedApp.populatedApp("checkout"), size)

    await PopulatedApp.showFocused(setup, "tracer")
    await AppSession.press(setup, "v", { shift: true })
    await AppSession.frameShowing(setup, "┌─ Flame · ")

    expect(brokenBorders(setup, size.width)).toEqual([])
  })
})

describe.each([...sizes])("the Metrics' Charts view at $width x $height", (size) => {
  test("keeps its borders whole", async () => {
    const setup = await AppSession.startSession(PopulatedApp.populatedApp("checkout"), size)

    await PopulatedApp.showFocused(setup, "metrics")
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "┌─ History ─")

    expect(brokenBorders(setup, size.width)).toEqual([])
  })
})

describe("the header above a config problem", () => {
  const ignoredConfig = ConfigFileIgnored.make({
    file: "/home/me/.config/efftui/config.json",
    issue: 'Expected lower-case key names; write "R" as "shift+r" at ["keybinds"]["tracer_reset"]',
    cause: null,
  })

  const withConfigProblem = appLayerWith(
    Layer.succeed(AppConfig, AppConfig.of({ settings: DefaultSettings, problem: Option.some(ignoredConfig) })),
  )

  test.each([10, 12, 15])(
    "at 80 x %d keeps its section row, and puts the Clients details beside the list with every border whole",
    async (height) => {
      const setup = await AppSession.startSession(withConfigProblem, { width: 80, height })

      await AppSession.frameShowing(setup, "┐┌─ Selected client")

      expect(brokenBorders(setup, 80)).toEqual([])
      expect(setup.captureCharFrame().split("\n")[1]).toStartWith(
        "  Clients  Tracer  Metrics  Context  Stack  Fibers  Breakpoints",
      )
      expect(paneRows(setup)[0]).toMatch(/^┌─ Clients ─+┐┌─ Selected client ─+┐$/)
    },
  )

  test("at 80 x 24 stacks the Clients details five rows high under the list", async () => {
    const setup = await AppSession.startSession(withConfigProblem, { width: 80, height: 24 })

    await AppSession.frameShowing(setup, "Selected client")

    const tops = Function.pipe(
      paneRows(setup),
      Array.map((row, index) => `${index} ${row}`),
      Array.filter((row) => /^\d+ ┌/.test(row)),
    )

    expect(brokenBorders(setup, 80)).toEqual([])
    expect(tops).toEqual([
      expect.stringMatching(/^0 ┌─ Clients ─+┐$/),
      expect.stringMatching(/^11 ┌─ Selected client ─+┐$/),
    ])
    expect(paneRows(setup)).toHaveLength(16)
    expect(setup.captureCharFrame().replaceAll(/\s+/g, " ")).toContain(
      "Check the file and restart efftui after correcting it.",
    )
  })
})

/** The app measures its panes in the first frame of the new size and lays them out again in the next. */
const resize = async (setup: TestRendererSetup, height: number) => {
  setup.resize(80, height)
  await setup.waitForVisualIdle()
}

const rowsShown = (setup: TestRendererSetup) => {
  const title = Function.pipe(
    setup.captureCharFrame(),
    String.split("\n"),
    Array.findFirst((row) => row.startsWith("┌─ Waterfall · ")),
    Option.map((row) => row.slice(3).split(" ─")[0] ?? ""),
    Option.getOrElse(() => ""),
  )

  return {
    spans: Array.filter(framedRows(setup, title), (line) => /^· span-\d+ /.test(line)).length,
    details: framedRows(setup, "Selected span").length,
  }
}

describe("the Waterfall on a short terminal", () => {
  const twentyTraces = Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(
        Array.range(1, 20),
        (n) =>
          store.ingest(
            TracerFixtures.reported(
              TracerFixtures.span({
                spanId: `s${n}`,
                traceId: `t${n}`,
                name: `span-${n}`,
                status: TracerFixtures.succeededBetween("1000", "3501000"),
              }),
            ),
          ),
        { concurrency: 1 },
      ),
    ),
  ).pipe(Layer.provideMerge(appLayerOn(0)))

  test("from 12 to 28 rows the selected span keeps a line under the rows, growing to six lines before the rows grow", async () => {
    const setup = await AppSession.startSession(twentyTraces, { width: 80, height: 16 })

    await AppSession.pressLeader(setup)
    await AppSession.press(setup, "p")
    await AppSession.press(setup, "e")
    await AppSession.press(setup, "t")
    await AppSession.press(setup, "j")

    const shown = await AppSession.inOrder(Array.range(12, 28), async (height) => {
      await resize(setup, height)

      return { height, ...rowsShown(setup) }
    })

    expect(brokenBorders(setup, 80)).toEqual([])
    expect(shown).toEqual([
      { height: 12, spans: 0, details: 1 },
      { height: 13, spans: 0, details: 1 },
      { height: 14, spans: 1, details: 1 },
      { height: 15, spans: 2, details: 1 },
      { height: 16, spans: 3, details: 1 },
      { height: 17, spans: 3, details: 2 },
      { height: 18, spans: 3, details: 3 },
      { height: 19, spans: 3, details: 4 },
      { height: 20, spans: 3, details: 5 },
      { height: 21, spans: 3, details: 6 },
      { height: 22, spans: 4, details: 6 },
      { height: 23, spans: 5, details: 6 },
      { height: 24, spans: 6, details: 6 },
      { height: 25, spans: 7, details: 6 },
      { height: 26, spans: 8, details: 6 },
      { height: 27, spans: 9, details: 6 },
      { height: 28, spans: 10, details: 6 },
    ])
  })
})

describe("the Clients pane", () => {
  test("at 80 x 24 it shows the DevTools URL to connect an app on one row", async () => {
    const setup = await AppSession.startSession(appLayerOn(0), { width: 80, height: 24 })

    await AppSession.press(setup, "s")
    await AppSession.frameShowing(setup, "No clients connected.")

    expect(
      Array.map(paneRows(setup).slice(6, 10), (row) =>
        row
          .slice(2, -1)
          .trimEnd()
          .replace(/(?<=localhost:)\d+/, (port) => "#".repeat(port.length)),
      ),
    ).toEqual([
      "Name your app with a name parameter on its DevTools URL:",
      "  DevTools.layer(",
      '    "ws://localhost:#####/?name=my-app"',
      "  )",
    ])
  })
})

describe("the debug start hint", () => {
  test("at 80 x 24 the pane names the attach key and the details below give the whole start hint", async () => {
    const setup = await AppSession.startSession(appLayerOn(0), { width: 80, height: 24 })

    await PopulatedApp.showFocused(setup, "context")
    await AppSession.frameShowing(setup, "No debug session.")

    expect([framedRows(setup, "Effect Context")[0], ...framedRows(setup, "Selected service")]).toEqual([
      "No debug session. Attach with ctrl+x d a.",
      "No debug session",
      "Start your program with node --inspect or bun --inspect, then attach.",
      "Attach · ctrl+x d a",
    ])
  })
})
