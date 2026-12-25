import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Stream from "effect/Stream"

import type { AppLayer } from "@efftui/app/runtime.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { attachedTo } from "@efftui/testing/debug-session.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import { contrast, luminance } from "@efftui/theme/contrast.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const primitive = (name: string, display: string) => ({
  name,
  value: EffectDebugger.RemoteValue.Primitive({ display }),
})

const pausedSession: EffectDebugger.DebugSession = {
  dialect: "Cdp",
  state: Stream.never,
  pause: Effect.void,
  resume: Effect.void,
  context: Effect.succeed([primitive("demo/Inventory", "Object")]),
  spanStack: Effect.succeed([
    EffectDebugger.SpanFrame.Span({
      spanId: "order",
      traceId: "trace",
      name: "demo.order",
      location: Option.none(),
      attributes: [],
    }),
  ]),
  fibers: Effect.succeed([
    {
      id: EffectDebugger.FiberId.make(7),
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
      store.ingest(
        TracerFixtures.reported(
          TracerFixtures.span({
            spanId: "request",
            name: "request",
            status: TracerFixtures.succeededBetween("1000", "3501000"),
          }),
        ),
      ),
    ),
  ),
  MetricsApp.polledMetrics(
    [
      [
        MetricsApp.counter("requests", 1),
        MetricsApp.frequency("status", { "200": 1 }),
        MetricsApp.summary("query", [
          [0.5, 3],
          [0.99, 9],
        ]),
      ],
      [
        MetricsApp.counter("requests", 4),
        MetricsApp.frequency("status", { "200": 3 }),
        MetricsApp.summary("query", [
          [0.5, 5],
          [0.99, 7],
        ]),
      ],
    ],
    { client: ClientId.make(1), every: Duration.millis(500) },
  ),
).pipe(Layer.provideMerge(appLayerWith(appConfigTestLayer({ theme: "github-light", server: { port: 0 } }))))

const openAttachDialog = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "d")
  await AppSession.press(setup, "a")
  await AppSession.paste(setup, "ws://127.0.0.1:9229/debuggee")
}

const attach = async (setup: TestRendererSetup) => {
  await openAttachDialog(setup)
  await AppSession.press(setup, "RETURN")
  await AppSession.frameShowing(setup, "debug paused")
}

const showFocused = async (setup: TestRendererSetup, key: AppSession.Key, viewKeys: ReadonlyArray<AppSession.Key>) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "p")
  await AppSession.press(setup, key)

  await AppSession.pressEach(setup, viewKeys)
}

const colorKey = (color: RGBA) => color.toInts().join(",")

const lightColors = new Set(
  Array.map(Record.values(builtInThemes["github-light"].palette), Function.flow(RGBA.fromHex, colorKey)),
)

const drawnSpans = (setup: TestRendererSetup) => Array.flatMap(setup.captureSpans().lines, (line) => line.spans)

const hasReadableText = (text: string) => /[\p{L}\p{N}]/u.test(text)

const inLightPalette = (color: RGBA) => lightColors.has(colorKey(color))

const isLightSurface = (color: RGBA) => inLightPalette(color) || luminance(color) > 0.5

const outsideLightColors = (setup: TestRendererSetup, isLightBackground = inLightPalette) =>
  Function.pipe(
    drawnSpans(setup),
    Array.flatMap((drawn) =>
      Array.map(
        [
          ...(drawn.text.trim() === "" || inLightPalette(drawn.fg) ? [] : [drawn.fg]),
          ...(isLightBackground(drawn.bg) ? [] : [drawn.bg]),
        ],
        (color) => `${colorKey(color)} in ${jsonLiteral(drawn.text)}`,
      ),
    ),
    Array.dedupe,
  )

const illegibleText = (setup: TestRendererSetup) =>
  Function.pipe(
    drawnSpans(setup),
    Array.filter((drawn) => hasReadableText(drawn.text) && contrast(drawn.fg, drawn.bg) < 4.5),
    Array.map((drawn) => `${jsonLiteral(drawn.text)}: ${contrast(drawn.fg, drawn.bg).toFixed(2)}`),
  )

test.each<[string, AppSession.Key, ReadonlyArray<AppSession.Key>, string]>([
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
  const setup = await AppSession.startSession(lightApp, { width: 140, height: 30 })

  await attach(setup)
  await showFocused(setup, key, viewKeys)
  await AppSession.frameShowing(setup, row)

  expect(outsideLightColors(setup)).toEqual([])
  expect(illegibleText(setup)).toEqual([])
})

test("draws the focused Tracer · Flame pane in palette inks on light surfaces, with every text legible", async () => {
  const setup = await AppSession.startSession(lightApp, { width: 140, height: 30 })

  await attach(setup)
  await showFocused(setup, "e", ["v"])
  await AppSession.frameShowing(setup, "request · 3.50ms")

  expect(outsideLightColors(setup, isLightSurface)).toEqual([])
  expect(illegibleText(setup)).toEqual([])
})

test("draws the theme picker only in light colours, with every text legible", async () => {
  const setup = await AppSession.startSession(lightApp, { width: 140, height: 30 })

  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "t")
  await AppSession.frameShowing(setup, "▸ GitHub Light  current")

  expect(outsideLightColors(setup)).toEqual([])
  expect(illegibleText(setup)).toEqual([])
})

test("draws the attach dialog only in light colours, with every text legible", async () => {
  const setup = await AppSession.startSession(lightApp, { width: 140, height: 30 })

  await openAttachDialog(setup)
  await AppSession.frameShowing(setup, "Attach Debug Session")

  expect(outsideLightColors(setup)).toEqual([])
  expect(illegibleText(setup)).toEqual([])
})
