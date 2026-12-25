import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { tracerMachine } from "./machine.ts"
import { tracerPane } from "./pane.ts"

export const tracer = createActorAtoms(appRuntime, tracerMachine)

export const tracerPaneAtom = tracer.select((snapshot) => tracerPane(snapshot.context))
