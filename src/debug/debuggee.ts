import * as Effect from "effect/Effect"
import * as Equivalence from "effect/Equivalence"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"

import { asDebugProblem } from "./problem.ts"
import type { DebugFailure } from "./problem.ts"

export type DebuggeePause = typeof DebuggeePause.Type

export const DebuggeePause = Schema.Struct({
  attachmentGeneration: DebugAuthority.AttachmentGeneration,
  pauseGeneration: DebugAuthority.PauseGeneration,
})

export type Debuggee = typeof Debuggee.Type

/** What the panels need to know of the program: whether it is attached, and which pause it is in. */
export const Debuggee = Schema.TaggedUnion({
  Detached: {},
  Running: { attachmentGeneration: DebugAuthority.AttachmentGeneration },
  Paused: { pause: DebuggeePause },
})

const debuggeeOf = (status: DebugAuthority.DebuggerStatus) => {
  const { attachmentGeneration, pauseGeneration } = status

  return DebugAuthority.DebuggerState.match(status.state, {
    Detached: (): Debuggee => Debuggee.cases.Detached.make({}),
    Attaching: () => Debuggee.cases.Detached.make({}),
    Running: () => Debuggee.cases.Running.make({ attachmentGeneration }),
    Paused: () => Debuggee.cases.Paused.make({ pause: { attachmentGeneration, pauseGeneration } }),
  })
}

const debuggeeKey = (status: DebugAuthority.DebuggerStatus) =>
  DebugAuthority.DebuggerState.match(status.state, {
    Detached: () => "detached",
    Attaching: () => "detached",
    Running: () => `running ${status.attachmentGeneration}`,
    Paused: () => `paused ${status.pauseGeneration}`,
  })

const statusChanges = DebugAuthority.DebugAuthority.pipe(
  Effect.map((authority) => Stream.map(authority.changes, (update) => update.status)),
  Stream.unwrap,
)

/** The program each time it is attached, detached, paused again or resumed. */
export const debuggees = statusChanges.pipe(
  Stream.changesWith((left, right) => debuggeeKey(left) === debuggeeKey(right)),
  Stream.map(debuggeeOf),
)

const pauseOnDefectsOf = (status: DebugAuthority.DebuggerStatus) =>
  DebugAuthority.DebuggerState.match(status.state, {
    Detached: () => Option.none<boolean>(),
    Attaching: () => Option.none<boolean>(),
    Running: (running) => Option.some(running.pauseOnDefects),
    Paused: (paused) => Option.some(paused.pauseOnDefects),
  })

/** The program's pause on defects setting, or none while nothing is attached. */
export const pauseOnDefectsSettings = statusChanges.pipe(
  Stream.map(pauseOnDefectsOf),
  Stream.changesWith(Option.makeEquivalence(Equivalence.Boolean)),
)

export const capturedRead = <A, E extends DebugFailure>(
  read: (authority: DebugAuthority.DebugAuthority["Service"]) => Effect.Effect<DebugAuthority.Captured<A>, E>,
) =>
  DebugAuthority.DebugAuthority.pipe(
    Effect.flatMap(read),
    Effect.map((captured) => ({
      pause: { attachmentGeneration: captured.attachmentGeneration, pauseGeneration: captured.pauseGeneration },
      value: captured.value,
    })),
    asDebugProblem,
  )
