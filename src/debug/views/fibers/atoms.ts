import * as Match from "effect/Match"

import { appRuntime } from "@efftui/app/runtime.ts"
import { phaseOf } from "@efftui/debug/panel.ts"
import { CurrentFiber, currentFiberIn } from "@efftui/debug/pause.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { fibersPanelMachine } from "./machine.ts"
import { fibersPane } from "./pane.ts"

export const fibersPanel = createActorAtoms(appRuntime, fibersPanelMachine)

export const fibersPaneAtom = fibersPanel.select(fibersPane)

export const trackedFibersAtom = fibersPanel.select((snapshot) => snapshot.context.tree.roots.length)

export const currentFiberAtom = fibersPanel.select(({ context, value }) =>
  Match.value(phaseOf(value)).pipe(
    Match.when("captured", () => currentFiberIn(context.tree.roots)),
    Match.when("capturing", () => CurrentFiber.cases.Reading.make({})),
    Match.orElse(() => CurrentFiber.cases.Unread.make({})),
  ),
)
