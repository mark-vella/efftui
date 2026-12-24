import { Effect } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { Atom, AtomRegistry } from "effect/reactivity"

import { forwardValues } from "@efftui/app/atoms.ts"

import { currentFiberChannel, debugFactsAtom, debugSession, defectCheckChannel } from "./atoms.ts"
import type { DebugFacts } from "./pause.ts"
import { breakpointsPanel, defectCheckAtom } from "./views/breakpoints/atoms.ts"
import { contextPanel } from "./views/context/atoms.ts"
import { currentFiberAtom, fibersPanel } from "./views/fibers/atoms.ts"
import { spanStackPanel } from "./views/stack/atoms.ts"

export const appLifetimeDebugActors: ReadonlyArray<Atom.Atom<unknown>> = [
  debugSession.actor,
  contextPanel.actor,
  spanStackPanel.actor,
  fibersPanel.actor,
  breakpointsPanel.actor,
]

const factsChanged = (facts: DebugFacts) => ({ type: "FACTS.CHANGED" as const, facts })

export const syncDebugFacts = (registry: AtomRegistry.AtomRegistry) =>
  Effect.all(
    [
      forwardValues(registry, defectCheckAtom, defectCheckChannel, AsyncResult.success),
      forwardValues(registry, currentFiberAtom, currentFiberChannel, AsyncResult.success),
      forwardValues(registry, debugFactsAtom, contextPanel.send, factsChanged),
      forwardValues(registry, debugFactsAtom, spanStackPanel.send, factsChanged),
      forwardValues(registry, debugFactsAtom, fibersPanel.send, factsChanged),
      forwardValues(registry, debugFactsAtom, breakpointsPanel.send, factsChanged),
    ],
    { discard: true },
  )
