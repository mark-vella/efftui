import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"

import { storeTrees } from "./SpanStore.ts"
import * as SpanTree from "./SpanTree.ts"

const treeAtom = appRuntime.atom(storeTrees(), { initialValue: SpanTree.empty })

export const spanCountsAtom = Atom.map(treeAtom, AsyncResult.map(SpanTree.spanCounts))
