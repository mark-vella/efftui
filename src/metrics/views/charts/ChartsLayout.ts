import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import { typeGlyphs } from "@efftui/metrics/metric-view.ts"
import type { MetricRow, MetricView } from "@efftui/metrics/metric-view.ts"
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

const tagsText = Function.flow(
  Array.map((tag: MetricRow) => ` ${tagText(tag)}`),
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
      drawn.name.pipe(
        Option.getOrElse(() => fitted(`${view.id}${tagsText(view.tags)}`, drawn.layout.nameWidth)),
        padEndToCells(drawn.layout.nameWidth),
      ),
      "text",
    ),
    run(gap, "muted"),
    run(sparkline(drawn.trend, drawn.layout.sparklineWidth), "line"),
    run(gap, "muted"),
    run(
      Function.pipe(view.compactHeadline, fitted(drawn.layout.valueWidth), padStartToCells(drawn.layout.valueWidth)),
      "text",
    ),
  ],
)
