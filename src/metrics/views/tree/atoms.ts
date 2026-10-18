import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { metricsTreeMachine } from "./machine.ts"
import { metricsTreePane } from "./pane.ts"

export const metricsTree = createActorAtoms(appRuntime, metricsTreeMachine)

export const metricsTreePaneAtom = metricsTree.select(({ context }) => metricsTreePane(context.facts, context))
