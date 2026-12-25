import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { FiberRecord } from "@efftui/debugger/EffectDebugger.ts"
import { Dialect } from "@efftui/debugger/InspectorClient.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

import { Remedy } from "./problem.ts"
import { SessionView } from "./session.ts"
import type { Pause } from "./session.ts"
import { NodeSubject } from "./tree.ts"
import type { TreeNode } from "./tree.ts"

export const DefectCheck = Schema.TaggedUnion({
  Checking: {},
  Defect: { location: Schema.Option(SourceLocation) },
  NoDefect: {},
  Failed: { problem: Schema.Option(Schema.String) },
})

export type DefectCheck = typeof DefectCheck.Type

export const PauseNotice = Schema.TaggedUnion({
  Detached: { agentEnded: Schema.Option(Schema.String) },
  Attaching: { url: Schema.String },
  Running: { dialect: Schema.Option(Dialect) },
  Reading: { reason: Schema.String },
  Defect: { location: Schema.Option(SourceLocation) },
  Stopped: { reason: Schema.String, location: Schema.Option(SourceLocation), transpiled: Schema.Boolean },
  Unchecked: { reason: Schema.String, location: Schema.Option(SourceLocation), problem: Schema.Option(Schema.String) },
  Detaching: {},
  Failed: { problem: Schema.Option(Schema.String), remedy: Remedy },
})

export type PauseNotice = typeof PauseNotice.Type

const transpiled = (pause: Pause, dialect: Option.Option<Dialect>) =>
  Option.contains(dialect, "WebKit") &&
  Option.exists(pause.location, ({ path }) => path.endsWith(".ts") || path.endsWith(".tsx"))

const pausedNotice = (pause: Pause, dialect: Option.Option<Dialect>, check: DefectCheck): PauseNotice =>
  DefectCheck.match(check, {
    Checking: (): PauseNotice => PauseNotice.cases.Reading.make({ reason: pause.reason }),
    Defect: ({ location }) => PauseNotice.cases.Defect.make({ location }),
    NoDefect: () =>
      PauseNotice.cases.Stopped.make({
        reason: pause.reason,
        location: pause.location,
        transpiled: transpiled(pause, dialect),
      }),
    Failed: ({ problem }) =>
      PauseNotice.cases.Unchecked.make({ reason: pause.reason, location: pause.location, problem }),
  })

export const pauseNotice: {
  (check: DefectCheck): (session: SessionView) => PauseNotice
  (session: SessionView, check: DefectCheck): PauseNotice
} = Function.dual(2, (session: SessionView, check: DefectCheck): PauseNotice =>
  SessionView.match(session, {
    Detached: ({ agentEnded }): PauseNotice => PauseNotice.cases.Detached.make({ agentEnded }),
    Attaching: ({ url }) => PauseNotice.cases.Attaching.make({ url }),
    Attached: ({ dialect, pause }) =>
      Option.match(pause, {
        onNone: (): PauseNotice => PauseNotice.cases.Running.make({ dialect }),
        onSome: (paused) => pausedNotice(paused, dialect, check),
      }),
    Detaching: () => PauseNotice.cases.Detaching.make({}),
    Failed: ({ problem, remedy }) => PauseNotice.cases.Failed.make({ problem, remedy }),
  }),
)

export const isPaused = PauseNotice.isAnyOf(["Reading", "Defect", "Stopped", "Unchecked"])

export const isSessionless = PauseNotice.isAnyOf(["Detached", "Attaching", "Detaching", "Failed"])

export const CurrentFiber = Schema.TaggedUnion({
  Unread: {},
  Reading: {},
  Outside: {},
  Current: { fiber: FiberRecord },
})

export type CurrentFiber = typeof CurrentFiber.Type

const fiberOf = (node: TreeNode) =>
  NodeSubject.match(node.subject, {
    Fiber: ({ fiber }) => Option.some(fiber),
    Value: () => Option.none(),
    Span: () => Option.none(),
    ExternalSpan: () => Option.none(),
    Ignored: () => Option.none(),
    PauseOnDefects: () => Option.none(),
  })

export const currentFiberIn = (roots: ReadonlyArray<TreeNode>): CurrentFiber =>
  Option.match(
    Array.findFirst(Array.getSomes(Array.map(roots, fiberOf)), (fiber) => fiber.current),
    {
      onNone: () => CurrentFiber.cases.Outside.make({}),
      onSome: (fiber) => CurrentFiber.cases.Current.make({ fiber }),
    },
  )

export const fiberName = (fiber: FiberRecord) => `Fiber#${fiber.id}`

export const DebugFacts = Schema.Struct({ notice: PauseNotice, current: CurrentFiber, heldElsewhere: Schema.Boolean })

export type DebugFacts = typeof DebugFacts.Type

export const unknownFacts: DebugFacts = {
  notice: PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
  current: CurrentFiber.cases.Unread.make({}),
  heldElsewhere: false,
}
