import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { spanStackPanelMachine } from "./machine.ts"
import { spanStackPane } from "./pane.ts"

export const spanStackPanel = createActorAtoms(appRuntime, spanStackPanelMachine)

export const spanStackPaneAtom = spanStackPanel.select(spanStackPane)

export const ignoreListAtom = spanStackPanel.select((snapshot) => ({
  enabled: snapshot.context.ignoreListEnabled,
  patterns: snapshot.context.ignoreList,
}))
