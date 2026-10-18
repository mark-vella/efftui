import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { tracerMachine } from "./machine.ts"
import { tracerPane } from "./pane.ts"

export const tracer = createActorAtoms(appRuntime, tracerMachine)

export const tracerPaneAtom = tracer.select((snapshot) => tracerPane(snapshot.context))

export const spanCountsAtom = tracer.select((snapshot) => SpanTree.spanCounts(snapshot.context.tree))
