import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { metricsChartsMachine } from "./machine.ts"
import { chartsPane } from "./pane.ts"

export const metricsCharts = createActorAtoms(appRuntime, metricsChartsMachine)

export const chartsPaneAtom = metricsCharts.select(({ context }) => chartsPane(context.facts, context))
