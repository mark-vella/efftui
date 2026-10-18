import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { breakpointsPanelMachine, defectCheck } from "./machine.ts"
import { breakpointsPane } from "./pane.ts"

export const breakpointsPanel = createActorAtoms(appRuntime, breakpointsPanelMachine)

export const breakpointsPaneAtom = breakpointsPanel.select(breakpointsPane)

export const defectCheckAtom = breakpointsPanel.select(defectCheck)
