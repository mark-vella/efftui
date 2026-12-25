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

export type DefectCheck = typeof DefectCheck.Type

export const DefectCheck = Schema.TaggedUnion({
  Checking: {},
  Defect: { location: SourceLocation.pipe(Schema.Option) },
  NoDefect: {},
  Failed: { problem: Schema.String.pipe(Schema.Option) },
})

export type PauseNotice = typeof PauseNotice.Type

export const PauseNotice = Schema.TaggedUnion({
  Detached: { agentEnded: Schema.String.pipe(Schema.Option) },
  Attaching: { url: Schema.String },
  Running: { dialect: Dialect.pipe(Schema.Option) },
  Reading: { reason: Schema.String },
  Defect: { location: SourceLocation.pipe(Schema.Option) },
  Stopped: { reason: Schema.String, location: SourceLocation.pipe(Schema.Option), transpiled: Schema.Boolean },
  Unchecked: {
    reason: Schema.String,
    location: SourceLocation.pipe(Schema.Option),
    problem: Schema.String.pipe(Schema.Option),
  },
  Detaching: {},
  Failed: { problem: Schema.String.pipe(Schema.Option), remedy: Remedy },
})

const transpiled = (pause: Pause, maybeDialect: Option.Option<Dialect>) =>
  Option.contains(maybeDialect, "WebKit") &&
  Option.exists(pause.location, (location) => location.path.endsWith(".ts") || location.path.endsWith(".tsx"))

const pausedNotice = (pause: Pause, maybeDialect: Option.Option<Dialect>, check: DefectCheck): PauseNotice =>
  DefectCheck.match(check, {
    Checking: () => PauseNotice.cases.Reading.make({ reason: pause.reason }),
    Defect: (defect) => PauseNotice.cases.Defect.make({ location: defect.location }),
    NoDefect: () =>
      PauseNotice.cases.Stopped.make({
        reason: pause.reason,
        location: pause.location,
        transpiled: transpiled(pause, maybeDialect),
      }),
    Failed: (failed) =>
      PauseNotice.cases.Unchecked.make({ reason: pause.reason, location: pause.location, problem: failed.problem }),
  })

export const pauseNotice: {
  (check: DefectCheck): (session: SessionView) => PauseNotice
  (session: SessionView, check: DefectCheck): PauseNotice
} = Function.dual(2, (session: SessionView, check: DefectCheck): PauseNotice =>
  SessionView.match(session, {
    Detached: (detached) => PauseNotice.cases.Detached.make({ agentEnded: detached.agentEnded }),
    Attaching: (attaching) => PauseNotice.cases.Attaching.make({ url: attaching.url }),
    Attached: (attached) =>
      Option.match(attached.pause, {
        onNone: () => PauseNotice.cases.Running.make({ dialect: attached.dialect }),
        onSome: (paused) => pausedNotice(paused, attached.dialect, check),
      }),
    Detaching: () => PauseNotice.cases.Detaching.make({}),
    Failed: (failed) => PauseNotice.cases.Failed.make({ problem: failed.problem, remedy: failed.remedy }),
  }),
)

export const isPaused = PauseNotice.isAnyOf(["Reading", "Defect", "Stopped", "Unchecked"])

export const isSessionless = PauseNotice.isAnyOf(["Detached", "Attaching", "Detaching", "Failed"])

export type CurrentFiber = typeof CurrentFiber.Type

export const CurrentFiber = Schema.TaggedUnion({
  Unread: {},
  Reading: {},
  Outside: {},
  Current: { fiber: FiberRecord },
})

const fiberOf = (node: TreeNode) =>
  NodeSubject.match(node.subject, {
    Fiber: (fiber) => Option.some(fiber.fiber),
    Value: () => Option.none(),
    Span: () => Option.none(),
    ExternalSpan: () => Option.none(),
    Ignored: () => Option.none(),
    PauseOnDefects: () => Option.none(),
  })

export const currentFiberIn = (roots: ReadonlyArray<TreeNode>): CurrentFiber =>
  Function.pipe(
    roots,
    Array.map(fiberOf),
    Array.getSomes,
    Array.findFirst((fiber) => fiber.current),
    Option.match({
      onNone: () => CurrentFiber.cases.Outside.make({}),
      onSome: (fiber) => CurrentFiber.cases.Current.make({ fiber }),
    }),
  )

export const fiberName = (fiber: FiberRecord) => `Fiber#${fiber.id}`

/** What the debug panes show of the session. */
export type DebugFacts = {
  readonly notice: PauseNotice
  readonly current: CurrentFiber
  readonly heldElsewhere: boolean
}

export const unknownFacts: DebugFacts = {
  notice: PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
  current: CurrentFiber.cases.Unread.make({}),
  heldElsewhere: false,
}
