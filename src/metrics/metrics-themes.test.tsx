import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

import { appLayerWith } from "@efftui/app/runtime.ts"
import { appConfigTestLayer } from "@efftui/config/AppConfig.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { frameShowing, inOrder, press, startSession } from "@efftui/testing/app-session.ts"
import type { Key } from "@efftui/testing/app-session.ts"
import { counter, frequency, gauge, observedHistogram, polledMetrics, summary } from "@efftui/testing/metrics-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

setDefaultTimeout(Duration.toMillis(Duration.seconds(30)))

const poll = (n: number) => [
  counter("a.requests", 10 * n, { route: "/checkout" }),
  frequency("b.status", { "200": 9 * n, "500": n }),
  gauge("c.depth", 3 + n),
  observedHistogram(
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
  summary(
    "e.query",
    [
      [0.5, 3 + n],
      [0.99, 9 + n],
    ],
    { count: 4 * n, sum: 20 * n, min: 1, max: 30 },
  ),
]

const layerFor = (theme: BuiltInThemeId) =>
  polledMetrics([poll(1), poll(2), poll(3)], { client: ClientId.make(1), every: Duration.millis(500) }).pipe(
    Layer.provideMerge(appLayerWith(appConfigTestLayer({ theme, server: { port: 0 } }))),
  )

const spans = (setup: TestRendererSetup) => setup.captureSpans().lines.flatMap((line) => line.spans)

const illegible = (setup: TestRendererSetup) =>
  Array.filter(spans(setup), (drawn) => /[\p{L}\p{N}]/u.test(drawn.text) && contrast(drawn.fg, drawn.bg) < 4.5).map(
    (drawn) => `${JSON.stringify(drawn.text)}: ${contrast(drawn.fg, drawn.bg).toFixed(2)}`,
  )

const inkOfTitle = (setup: TestRendererSetup, title: string) =>
  Option.match(
    Array.findFirst(spans(setup), (drawn) => drawn.text.includes(` ${title} `)),
    { onNone: () => "", onSome: (drawn) => drawn.fg.toInts().join(",") },
  )

const hex = (color: string) => RGBA.fromHex(color).toInts().join(",")

const ids = ["a.requests", "b.status", "c.depth", "d.latency", "e.query"]

const kinds = ["Counter", "Frequency", "Gauge", "Histogram", "Summary"]

describe("Metrics focus in each theme at 80x24", () => {
  test.each<[BuiltInThemeId]>([["tokyo-night"], ["flexoki-light"]])(
    "in %s every kind reads legibly, and only the focused region's titles take the accent",
    async (theme) => {
      const palette = builtInThemes[theme].palette
      const setup = await startSession(layerFor(theme), { width: 80, height: 24 })
      const problems: Array<string> = []

      const check = async (label: string, key: Key | undefined) => {
        if (key !== undefined) {
          await press(setup, key)
        }

        problems.push(...Array.map(illegible(setup), (problem) => `${label}: ${problem}`))
      }

      await press(setup, "]")
      await press(setup, "]")
      await frameShowing(setup, "a.requests")

      await inOrder(ids, async (id, index) => {
        await check(`tree ${id} main`, undefined)
        await check(`tree ${id} details`, "TAB")

        if (inkOfTitle(setup, "Selected metric") !== hex(palette.borderActive)) {
          problems.push(`tree ${id}: details title`)
        }

        await press(setup, "TAB")
        await press(setup, "v")
        await frameShowing(setup, `${id} `)
        await check(`charts ${id} main`, undefined)

        if (inkOfTitle(setup, id) === hex(palette.borderActive)) {
          problems.push(`charts ${id}: details accented in main`)
        }

        await check(`charts ${id} details`, "TAB")

        const lower = [inkOfTitle(setup, id), inkOfTitle(setup, "History")]

        if (!Array.every(lower, (ink) => ink === hex(palette.borderActive))) {
          problems.push(`charts ${id} (${kinds[index]}): lower panels ${lower.join(" / ")}`)
        }

        await press(setup, "TAB")
        await press(setup, "j")
        await press(setup, "v", { shift: true })
        await frameShowing(setup, "Metrics · Tree")
      })

      expect(problems).toEqual([])
    },
  )
})
