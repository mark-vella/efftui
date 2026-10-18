import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { timelineMachine } from "./machine.ts"
import { timelinePane } from "./pane.ts"

export const timeline = createActorAtoms(appRuntime, timelineMachine)

export const timelinePaneAtom = timeline.select((snapshot) => timelinePane(snapshot.context))
