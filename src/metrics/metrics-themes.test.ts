import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

import { ClientId } from "@efftui/devtools/domain.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(30).pipe(Duration.toMillis, setDefaultTimeout)

const poll = (n: number) => [
  MetricsApp.counter("a.requests", 10 * n, { route: "/checkout" }),
  MetricsApp.frequency("b.status", { "200": 9 * n, "500": n }),
  MetricsApp.gauge("c.depth", 3 + n),
  MetricsApp.observedHistogram(
    "d.latency",
    [
      [10, 2 * n],
      [50, 5 * n],
    ],
    { count: 6 * n, sum: 90 * n, min: 2, max: 70 },
    {
      unit: "ms",
    },
  ),
  MetricsApp.summary(
    "e.query",
    [
      [0.5, 3 + n],
      [0.99, 9 + n],
    ],
    { count: 4 * n, sum: 20 * n, min: 1, max: 30 },
  ),
]

const layerFor = (theme: BuiltInThemeId) =>
  MetricsApp.polledMetrics([poll(1), poll(2), poll(3)], { client: ClientId.make(1), every: Duration.millis(500) }).pipe(
    Layer.provideMerge(appLayerWith(appConfigTestLayer({ theme, server: { port: 0 } }))),
  )

const spans = (setup: TestRendererSetup) => Array.flatMap(setup.captureSpans().lines, (line) => line.spans)

const illegible = (setup: TestRendererSetup) =>
  Function.pipe(
    spans(setup),
    Array.filter((drawn) => /[\p{L}\p{N}]/u.test(drawn.text) && contrast(drawn.fg, drawn.bg) < 4.5),
    Array.map((drawn) => `"${drawn.text}": ${contrast(drawn.fg, drawn.bg).toFixed(2)}`),
  )

const inkOfTitle = (setup: TestRendererSetup, title: string) =>
  Function.pipe(
    spans(setup),
    Array.findFirst((drawn) => drawn.text.includes(` ${title} `)),
    Option.match({ onNone: () => "", onSome: (drawn) => drawn.fg.toInts().join(",") }),
  )

const hex = (color: string) => RGBA.fromHex(color).toInts().join(",")

const ids = ["a.requests", "b.status", "c.depth", "d.latency", "e.query"]

const kinds = ["Counter", "Frequency", "Gauge", "Histogram", "Summary"]

describe("Metrics focus in each theme at 80x24", () => {
  test.each<[BuiltInThemeId]>([["tokyo-night"], ["flexoki-light"]])(
    "in %s every kind reads legibly, and only the focused region's titles take the accent",
    async (theme) => {
      const palette = builtInThemes[theme].palette
      const setup = await AppSession.startSession(layerFor(theme), { width: 80, height: 24 })
      const problems: Array<string> = []

      const check = async (label: string, key: AppSession.Key | undefined) => {
        if (key !== undefined) {
          await AppSession.press(setup, key)
        }

        problems.push(...Array.map(illegible(setup), (problem) => `${label}: ${problem}`))
      }

      await AppSession.press(setup, "]")
      await AppSession.press(setup, "]")
      await AppSession.frameShowing(setup, "a.requests")

      await AppSession.inOrder(ids, async (id, index) => {
        await check(`tree ${id} main`, undefined)
        await check(`tree ${id} details`, "TAB")

        if (inkOfTitle(setup, "Selected metric") !== hex(palette.borderActive)) {
          problems.push(`tree ${id}: details title`)
        }

        await AppSession.press(setup, "TAB")
        await AppSession.press(setup, "v")
        await AppSession.frameShowing(setup, `${id} `)
        await check(`charts ${id} main`, undefined)

        if (inkOfTitle(setup, id) === hex(palette.borderActive)) {
          problems.push(`charts ${id}: details accented in main`)
        }

        await check(`charts ${id} details`, "TAB")

        const lower = [inkOfTitle(setup, id), inkOfTitle(setup, "History")]

        if (!Array.every(lower, (ink) => ink === hex(palette.borderActive))) {
          problems.push(`charts ${id} (${kinds[index] ?? "no kind"}): lower panels ${Array.join(lower, " / ")}`)
        }

        await AppSession.press(setup, "TAB")
        await AppSession.press(setup, "j")
        await AppSession.press(setup, "v", { shift: true })
        await AppSession.frameShowing(setup, "Metrics · Tree")
      })

      expect(problems).toEqual([])
    },
  )
})
