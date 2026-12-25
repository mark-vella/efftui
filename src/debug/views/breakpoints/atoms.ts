import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { breakpointsPanelMachine } from "./machine.ts"
import { breakpointsPane } from "./pane.ts"
import { defectCheck } from "./state.ts"

export const breakpointsPanel = createActorAtoms(appRuntime, breakpointsPanelMachine)

export const breakpointsPaneAtom = breakpointsPanel.select(breakpointsPane)

export const defectCheckAtom = breakpointsPanel.select(defectCheck)
