import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { heatmapMachine } from "./machine.ts"
import { heatmapPane } from "./pane.ts"

export const heatmap = createActorAtoms(appRuntime, heatmapMachine)

export const heatmapPaneAtom = heatmap.select((snapshot) => heatmapPane(snapshot.context))
