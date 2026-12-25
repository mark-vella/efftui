import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as Facts from "@efftui/metrics/facts.ts"
import { chartListRows } from "@efftui/ui/layout-budget.ts"

import { clampedOffset } from "./MetricChart.ts"
import { chartDetailsWindow } from "./pane.ts"

export type ChartsState = typeof ChartsState.Type

export const ChartsState = Schema.Struct({ chartsScroll: Schema.Int, details: Schema.Int })

export const initialState: ChartsState = { chartsScroll: 0, details: 0 }

type FactsChange = { readonly before: Facts.MetricsFacts; readonly after: Facts.MetricsFacts }

export const factsChanged: {
  (change: FactsChange): (state: ChartsState) => ChartsState
  (state: ChartsState, change: FactsChange): ChartsState
} = Function.dual(2, (state: ChartsState, change: FactsChange): ChartsState => ({
  chartsScroll: scrollTopFor(state.chartsScroll, {
    selectedIndex: Facts.selectedIndex(change.after),
    rowCount: change.after.views.length,
    viewportRows: chartListRows(Facts.chartsSplitOf(change.after)),
  }),
  details: Equal.equals(Facts.selectedKey(change.before), Facts.selectedKey(change.after)) ? state.details : 0,
}))

export const detailsScrolled: {
  (facts: Facts.MetricsFacts, by: number): (state: ChartsState) => Partial<ChartsState>
  (state: ChartsState, facts: Facts.MetricsFacts, by: number): Partial<ChartsState>
} = Function.dual(3, (state: ChartsState, facts: Facts.MetricsFacts, by: number): Partial<ChartsState> => ({
  details: Option.match(chartDetailsWindow(facts), {
    onNone: () => 0,
    onSome: (window) => clampedOffset({ ...window, offset: state.details + by }),
  }),
}))

export const metricSelected = (facts: Facts.MetricsFacts): Option.Option<Selected> =>
  Option.map(Facts.selectedView(facts), (view) => ({
    copy: Option.some({ name: view.id, text: view.headline }),
    location: Result.fail(Facts.noSourceLocation),
  }))
