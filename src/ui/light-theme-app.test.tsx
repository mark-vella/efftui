import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Stream from "effect/Stream"
import { act } from "react"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { FiberId, RemoteValue, SpanFrame } from "@efftui/debugger/EffectDebugger.ts"
import type { DebugSession } from "@efftui/debugger/EffectDebugger.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import { frameShowing, press, pressEach, pressLeader, startSession } from "@efftui/testing/app-session.ts"
import type { Key } from "@efftui/testing/app-session.ts"
import { attachedTo } from "@efftui/testing/debug-session.ts"
import { counter, frequency, polledMetrics, summary } from "@efftui/testing/metrics-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import { contrast, luminance } from "@efftui/theme/contrast.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { reported, span, succeededBetween } from "@efftui/tracer/fixtures.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const primitive = (name: string, display: string) => ({ name, value: RemoteValue.Primitive({ display }) })

const pausedSession: DebugSession = {
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.void,
  resume: Effect.void,
  context: Effect.succeed([primitive("demo/Inventory", "Object")]),
  spanStack: Effect.succeed([
    SpanFrame.Span({ spanId: "order", traceId: "trace", name: "demo.order", location: Option.none(), attributes: [] }),
  ]),
  fibers: Effect.succeed([
    {
      id: FiberId.make(7),
      current: true,
      interruptible: true,
      interrupted: false,
      children: [],
      firstSeenAt: DateTime.makeUnsafe(0),
      seenFor: Duration.seconds(1),
      span: Option.some("demo.order"),
      location: Option.none(),
      attributes: [],
    },
  ]),
  children: () => Effect.succeed([]),
  interruptFiber: () => Effect.void,
  pauseOnDefects: Effect.succeed(false),
  setPauseOnDefects: (enabled) => Effect.succeed(enabled),
  takePauseReveal: Effect.succeed({ location: Option.none(), values: [primitive("error", "boom")] }),
}

const lightApp: AppLayer = Layer.mergeAll(
  attachedTo(pausedSession, { pauseOnDefects: false }),
  Layer.effectDiscard(
    SpanStore.use((store) =>
      store.ingest(reported(span({ spanId: "request", name: "request", status: succeededBetween("1000", "3501000") }))),
    ),
  ),
  polledMetrics(
    [
      [
        counter("requests", 1),
        frequency("status", { "200": 1 }),
        summary("query", [
          [0.5, 3],
          [0.99, 9],
        ]),
      ],
      [
        counter("requests", 4),
        frequency("status", { "200": 3 }),
        summary("query", [
          [0.5, 5],
          [0.99, 7],
        ]),
      ],
    ],
    { client: ClientId.make(1), every: Duration.millis(500) },
  ),
).pipe(Layer.provideMerge(appLayerWith(appConfigTestLayer({ theme: "github-light", server: { port: 0 } }))))

const openAttachDialog = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "d")
  await press(setup, "a")
  await act(() => setup.mockInput.pasteBracketedText("ws://127.0.0.1:9229/debuggee"))
}

const attach = async (setup: TestRendererSetup) => {
  await openAttachDialog(setup)
  await press(setup, "RETURN")
  await frameShowing(setup, "debug paused")
}

const showFocused = async (setup: TestRendererSetup, key: Key, viewKeys: ReadonlyArray<Key>) => {
  await pressLeader(setup)
  await press(setup, "p")
  await press(setup, key)

  await pressEach(setup, viewKeys)
}

const colorKey = (color: RGBA) => color.toInts().join(",")

const lightColors = new Set(
  Record.values(builtInThemes["github-light"].palette).map((hex) => colorKey(RGBA.fromHex(hex))),
)

const drawnSpans = (setup: TestRendererSetup) => setup.captureSpans().lines.flatMap((line) => line.spans)

const hasReadableText = (text: string) => /[\p{L}\p{N}]/u.test(text)

const inLightPalette = (color: RGBA) => lightColors.has(colorKey(color))

const isLightSurface = (color: RGBA) => inLightPalette(color) || luminance(color) > 0.5

const outsideLightColors = (setup: TestRendererSetup, isLightBackground = inLightPalette) =>
  Array.dedupe(
    Array.flatMap(drawnSpans(setup), (drawn) =>
      [
        ...(drawn.text.trim() === "" || inLightPalette(drawn.fg) ? [] : [drawn.fg]),
        ...(isLightBackground(drawn.bg) ? [] : [drawn.bg]),
      ].map((color) => `${colorKey(color)} in ${jsonLiteral(drawn.text)}`),
    ),
  )

const illegibleText = (setup: TestRendererSetup) =>
  Array.filter(drawnSpans(setup), (drawn) => hasReadableText(drawn.text) && contrast(drawn.fg, drawn.bg) < 4.5).map(
    (drawn) => `${jsonLiteral(drawn.text)}: ${contrast(drawn.fg, drawn.bg).toFixed(2)}`,
  )

describe("the GitHub Light theme", () => {
  test.each<[string, Key, ReadonlyArray<Key>, string]>([
    ["Clients with its details", "c", ["TAB"], "Status    stopped"],
    ["Tracer", "t", [], "3.50ms      OK"],
    ["Tracer · Operations", "t", ["v"], "1   0%  3.50ms  3.50ms 3.50ms"],
    ["Tracer · Heatmap", "t", ["v", "v"], "request 1"],
    ["Metrics · Charts", "m", ["v"], "p50 ─  p99 ─  at each poll"],
    ["Effect Context", "x", [], "Fiber#7 (current)"],
    ["Span Stack", "s", [], "demo.order"],
    ["Fibers", "f", [], "Fiber#7 (current)"],
    ["Breakpoints", "b", [], "boom"],
    ["Tracer · Waterfall", "e", [], "request"],
  ])("draws the focused %s pane only in light colours, with every text legible", async (_title, key, viewKeys, row) => {
    const setup = await startSession(lightApp, { width: 140, height: 30 })

    await attach(setup)
    await showFocused(setup, key, viewKeys)
    await frameShowing(setup, row)

    expect(outsideLightColors(setup)).toEqual([])
    expect(illegibleText(setup)).toEqual([])
  })

  test("draws the focused Tracer · Flame pane in palette inks on light surfaces, with every text legible", async () => {
    const setup = await startSession(lightApp, { width: 140, height: 30 })

    await attach(setup)
    await showFocused(setup, "e", ["v"])
    await frameShowing(setup, "request · 3.50ms")

    expect(outsideLightColors(setup, isLightSurface)).toEqual([])
    expect(illegibleText(setup)).toEqual([])
  })

  test("draws the theme picker only in light colours, with every text legible", async () => {
    const setup = await startSession(lightApp, { width: 140, height: 30 })

    await pressLeader(setup)
    await press(setup, "t")
    await frameShowing(setup, "▸ GitHub Light  current")

    expect(outsideLightColors(setup)).toEqual([])
    expect(illegibleText(setup)).toEqual([])
  })

  test("draws the attach dialog only in light colours, with every text legible", async () => {
    const setup = await startSession(lightApp, { width: 140, height: 30 })

    await openAttachDialog(setup)
    await frameShowing(setup, "Attach Debug Session")

    expect(outsideLightColors(setup)).toEqual([])
    expect(illegibleText(setup)).toEqual([])
  })
})
