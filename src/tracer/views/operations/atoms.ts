import { createActorAtoms } from "@xstate/effect/atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { operationsMachine } from "./machine.ts"
import { operationsPane } from "./pane.ts"

export const operations = createActorAtoms(appRuntime, operationsMachine)

export const operationsPaneAtom = operations.select((snapshot) => operationsPane(snapshot.context))
