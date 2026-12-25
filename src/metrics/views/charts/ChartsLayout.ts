import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import { typeGlyphs } from "@efftui/metrics/metric-view.ts"
import type { MetricView } from "@efftui/metrics/metric-view.ts"
import { tagText } from "@efftui/metrics/text.ts"
import { padEndToCells, padStartToCells } from "@efftui/ui/display-text.ts"

import { fitted } from "./BarChart.ts"
import { sparkline } from "./Sparkline.ts"

export type ListLayout = {
  readonly nameWidth: number
  readonly sparklineWidth: number
  readonly valueWidth: number
}

const gap = "  "

const glyphCells = 2

const valueWidth = 16

export const listLayout = (columns: number): ListLayout => {
  const sparklineWidth = Number.clamp(Math.floor(columns / 4), { minimum: 4, maximum: 24 })

  return {
    sparklineWidth,
    valueWidth,
    nameWidth: Number.max(columns - glyphCells - sparklineWidth - valueWidth - 2 * gap.length, 1),
  }
}

const tagsText = (view: MetricView) =>
  Function.pipe(
    view.tags,
    Array.map((tag) => ` ${tagText(tag)}`),
    Array.join(""),
  )

export const listRow: {
  (drawn: {
    readonly trend: ReadonlyArray<number>
    readonly layout: ListLayout
    readonly name: Option.Option<string>
  }): (view: MetricView) => Row
  (
    view: MetricView,
    drawn: { readonly trend: ReadonlyArray<number>; readonly layout: ListLayout; readonly name: Option.Option<string> },
  ): Row
} = Function.dual(
  2,
  (
    view: MetricView,
    drawn: { readonly trend: ReadonlyArray<number>; readonly layout: ListLayout; readonly name: Option.Option<string> },
  ): Row => [
    run(`${typeGlyphs[view.type]} `, "kind"),
    run(
      padEndToCells(
        Option.getOrElse(drawn.name, () => fitted(`${view.id}${tagsText(view)}`, drawn.layout.nameWidth)),
        drawn.layout.nameWidth,
      ),
      "text",
    ),
    run(gap, "muted"),
    run(sparkline(drawn.trend, drawn.layout.sparklineWidth), "line"),
    run(gap, "muted"),
    run(padStartToCells(fitted(view.compactHeadline, drawn.layout.valueWidth), drawn.layout.valueWidth), "text"),
  ],
)
