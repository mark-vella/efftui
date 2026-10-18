import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { flameMachine } from "./machine.ts"
import { flamePane } from "./pane.ts"

export const flame = createActorAtoms(appRuntime, flameMachine)

export const flamePaneAtom = flame.select((snapshot) => flamePane(snapshot.context))
