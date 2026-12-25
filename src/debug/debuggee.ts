import * as Effect from "effect/Effect"
import * as Equivalence from "effect/Equivalence"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import {
  AttachmentGeneration,
  DebugAuthority,
  DebuggerState,
  PauseGeneration,
} from "@efftui/debugger/DebugAuthority.ts"
import type { Captured, DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { createEffectLogic, createEffectEventStreamLogic } from "@xstate/effect"

import { asDebugProblem } from "./problem.ts"
import type { DebugFailure } from "./problem.ts"
import { RemoteNodeRequest, variableNodes } from "./tree.ts"

const NoPayload = Schema.Struct({})

export const DebuggeePause = Schema.Struct({
  attachmentGeneration: AttachmentGeneration,
  pauseGeneration: PauseGeneration,
})

export type DebuggeePause = typeof DebuggeePause.Type

export const DebuggeeEvents = {
  "DEBUGGEE.RUNNING": Schema.Struct({ attachmentGeneration: AttachmentGeneration }),
  "DEBUGGEE.PAUSED": Schema.Struct({
    reason: Schema.String,
    location: Schema.Option(SourceLocation),
    pause: DebuggeePause,
  }),
  "DEBUGGEE.DETACHED": NoPayload,
}

export type Debuggee = typeof Debuggee.Type

/** What the panels need to know of the program: whether it is attached, and which pause it is in. */
export const Debuggee = Schema.TaggedUnion({
  Detached: {},
  Running: { attachmentGeneration: AttachmentGeneration },
  Paused: { pause: DebuggeePause },
})

const debuggeeOf = (status: DebuggerStatus) => {
  const { attachmentGeneration, pauseGeneration } = status

  return DebuggerState.match(status.state, {
    Detached: (): Debuggee => Debuggee.cases.Detached.make({}),
    Attaching: () => Debuggee.cases.Detached.make({}),
    Running: () => Debuggee.cases.Running.make({ attachmentGeneration }),
    Paused: () => Debuggee.cases.Paused.make({ pause: { attachmentGeneration, pauseGeneration } }),
  })
}

type DebuggeeEvent =
  | { readonly type: "DEBUGGEE.DETACHED" }
  | { readonly type: "DEBUGGEE.RUNNING"; readonly attachmentGeneration: AttachmentGeneration }
  | {
      readonly type: "DEBUGGEE.PAUSED"
      readonly reason: string
      readonly location: Option.Option<SourceLocation>
      readonly pause: DebuggeePause
    }

const debuggeeEvent = ({ state, attachmentGeneration, pauseGeneration }: DebuggerStatus) =>
  DebuggerState.match(state, {
    Detached: (): DebuggeeEvent => ({ type: "DEBUGGEE.DETACHED" }),
    Attaching: () => ({ type: "DEBUGGEE.DETACHED" as const }),
    Running: () => ({ type: "DEBUGGEE.RUNNING" as const, attachmentGeneration }),
    Paused: ({ reason, location }) => ({
      type: "DEBUGGEE.PAUSED" as const,
      reason,
      location,
      pause: { attachmentGeneration, pauseGeneration },
    }),
  })

const debuggeeKey = ({ state, attachmentGeneration, pauseGeneration }: DebuggerStatus) =>
  DebuggerState.match(state, {
    Detached: () => "detached",
    Attaching: () => "detached",
    Running: () => `running ${attachmentGeneration}`,
    Paused: () => `paused ${pauseGeneration}`,
  })

const statusChanges = Stream.unwrap(
  DebugAuthority.useSync((authority) => authority.changes.pipe(Stream.map(({ status }) => status))),
)

/** The program each time it is attached, detached, paused again or resumed. */
export const debuggees = statusChanges.pipe(
  Stream.changesWith((left, right) => debuggeeKey(left) === debuggeeKey(right)),
  Stream.map(debuggeeOf),
)

export const debuggeeChanges = createEffectEventStreamLogic(
  statusChanges.pipe(
    Stream.changesWith((left, right) => debuggeeKey(left) === debuggeeKey(right)),
    Stream.map(debuggeeEvent),
  ),
)

const pauseOnDefectsOf = ({ state }: DebuggerStatus) =>
  DebuggerState.match(state, {
    Detached: () => Option.none<boolean>(),
    Attaching: () => Option.none<boolean>(),
    Running: ({ pauseOnDefects }) => Option.some(pauseOnDefects),
    Paused: ({ pauseOnDefects }) => Option.some(pauseOnDefects),
  })

/** The program's pause on defects setting, or none while nothing is attached. */
export const pauseOnDefectsSettings = statusChanges.pipe(
  Stream.map(pauseOnDefectsOf),
  Stream.changesWith(Option.makeEquivalence(Equivalence.Boolean)),
)

export const pauseOnDefectsChanges = createEffectEventStreamLogic(
  statusChanges.pipe(
    Stream.map(pauseOnDefectsOf),
    Stream.changesWith(Option.makeEquivalence(Equivalence.Boolean)),
    Stream.map((enabled) => ({ type: "PAUSE_ON_DEFECTS.CHANGED" as const, enabled })),
  ),
)

export const capturedRead = <A, E extends DebugFailure>(
  read: (authority: DebugAuthority["Service"]) => Effect.Effect<Captured<A>, E>,
) =>
  DebugAuthority.use(read).pipe(
    Effect.map(({ attachmentGeneration, pauseGeneration, value }) => ({
      pause: { attachmentGeneration, pauseGeneration },
      value,
    })),
    asDebugProblem,
  )

export const expandRemoteNode = createEffectLogic({
  schemas: { input: RemoteNodeRequest },
  effect: ({ input }) =>
    DebugAuthority.use((authority) =>
      authority.children({ lease: Option.none(), pauseGeneration: input.pauseGeneration, objectId: input.objectId }),
    ).pipe(
      asDebugProblem,
      Effect.map((variables) => ({ key: input.key, nodes: variableNodes(variables, input.key) })),
    ),
})
