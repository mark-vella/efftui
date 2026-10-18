import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { contextPanelMachine } from "./machine.ts"
import { contextPane } from "./pane.ts"

export const contextPanel = createActorAtoms(appRuntime, contextPanelMachine)

export const contextPaneAtom = contextPanel.select(contextPane)
