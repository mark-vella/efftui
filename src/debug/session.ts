import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Equivalence from "effect/Equivalence"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type { EventFromLogic, SnapshotFrom } from "xstate"

import {
  AttachmentGeneration,
  AuthorityId,
  consumerLabel,
  DebugAuthority,
  DebuggerChange,
  DebuggerState,
  DebuggerStatus,
  DebuggerUpdate,
  describeDetachReason,
  DetachReason,
  LeaseGeneration,
  PauseGeneration,
} from "@efftui/debugger/DebugAuthority.ts"
import type { Consumer } from "@efftui/debugger/DebugAuthority.ts"
import { Dialect, InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { createEffectEventStreamLogic, createEffectLogic, setupEffect } from "@xstate/effect"
import type { EffectFailure } from "@xstate/effect"

import { DebugControl } from "./control.ts"
import { asDebugProblem, failedProblem, plainProblem, Problem, problemText, Remedy } from "./problem.ts"
import type { DebugProblem } from "./problem.ts"

export const Pause = Schema.Struct({ reason: Schema.String, location: Schema.Option(SourceLocation) })

export type Pause = typeof Pause.Type

const AttachRequest = Schema.Struct({ url: Schema.String })

const attach = createEffectLogic({
  schemas: { input: AttachRequest },
  effect: Effect.fnUntraced(function* ({ input }) {
    const url = yield* Schema.decodeEffect(InspectorUrl)(input.url.trim())
    const control = yield* DebugControl

    const { authorityId, leaseGeneration } = yield* control.attach(url)

    return { authorityId, leaseGeneration }
  }, asDebugProblem),
})

const detach = createEffectLogic(DebugControl.use((control) => control.detach).pipe(asDebugProblem))

const Generation = Schema.Struct({ attachmentGeneration: AttachmentGeneration })

const pause = createEffectLogic({
  schemas: { input: Generation },
  effect: ({ input }) => DebugControl.use((control) => control.pause(input.attachmentGeneration)).pipe(asDebugProblem),
})

const resume = createEffectLogic({
  schemas: { input: Generation },
  effect: ({ input }) => DebugControl.use((control) => control.resume(input.attachmentGeneration)).pipe(asDebugProblem),
})

const AgentControl = Schema.Struct({ enabled: Schema.Boolean })

const setAgentControl = createEffectLogic({
  schemas: { input: AgentControl, output: AgentControl },
  effect: ({ input }) =>
    DebugControl.use((control) => control.setAgentControl(input.enabled)).pipe(Effect.as(input), asDebugProblem),
})

const authorityChanges = createEffectEventStreamLogic(
  Stream.unwrap(
    DebugAuthority.useSync((authority) =>
      authority.changes.pipe(Stream.map((update) => ({ type: "AUTHORITY.CHANGED" as const, update }))),
    ),
  ),
)

const NoPayload = Schema.Struct({})

export const detachedStatus: DebuggerStatus = {
  state: DebuggerState.cases.Detached.make({}),
  attachmentGeneration: AttachmentGeneration.make(0),
  pauseGeneration: PauseGeneration.make(0),
  leaseGeneration: Option.some(LeaseGeneration.make(0)),
  authorityId: Option.none(),
  controller: Option.none(),
  agentControl: false,
  agentControlSetBy: Option.none(),
}

const debuggeeExited = {
  problem: Option.some(plainProblem("the debuggee disconnected")),
  remedy: "StartDebuggee" as const,
}

const solved = { problem: Option.none<Problem>() }

const unended = { agentEnded: Option.none<string>() }

const endedFor = ({ holder, reason }: { readonly holder: Consumer; readonly reason: DetachReason }) =>
  holder.kind === "agent"
    ? Option.some(`${consumerLabel(holder)}'s debug session ended because ${describeDetachReason(reason)}`)
    : Option.none<string>()

const contextAfter = DebuggerChange.match({
  Started: () => ({}),
  LeaseAcquired: () => unended,
  LeaseEnded: () => solved,
  Attaching: () => unended,
  Attached: () => ({ ...solved, ...unended }),
  AttachFailed: () => ({}),
  Paused: () => solved,
  Resumed: () => solved,
  Detached: (detached) =>
    DetachReason.guards.DebuggeeExited(detached.reason)
      ? { ...debuggeeExited, ...unended }
      : { ...solved, agentEnded: endedFor(detached) },
  PauseOnDefectsSet: () => ({}),
  AgentControlSet: () => ({}),
})

const isThisTui = (consumer: Consumer) => consumerLabel(consumer) === consumerLabel(tuiConsumer)

const LeaseReceipt = Schema.Struct({ authorityId: Schema.Option(AuthorityId), leaseGeneration: LeaseGeneration })

const AgentControlReceipt = Schema.Struct({ authorityId: Schema.Option(AuthorityId), enabled: Schema.Boolean })

const sameAuthority = Option.makeEquivalence(Equivalence.strictEqual<AuthorityId>())

const failedWith = ({ event }: { readonly event: { readonly error: EffectFailure<DebugProblem> } }) => {
  const { problem, remedy } = failedProblem(event.error)

  return { target: "ready" as const, context: { problem: Option.some(problem), remedy } }
}

export const sessionMachine = setupEffect({
  schemas: {
    context: Schema.Struct({
      draft: Schema.String,
      url: Schema.String,
      status: DebuggerStatus,
      problem: Schema.Option(Problem),
      remedy: Remedy,
      agentEnded: Schema.Option(Schema.String),
      ownLease: Schema.Option(LeaseReceipt),
      ownAgentControl: Schema.Option(AgentControlReceipt),
    }),
    events: {
      "ATTACH.PROMPT": NoPayload,
      "ATTACH.EDIT": Schema.Struct({ draft: Schema.String }),
      "ATTACH.SUBMIT": NoPayload,
      DETACH: NoPayload,
      "PAUSE.TOGGLE": NoPayload,
      "AGENT_CONTROL.TOGGLE": NoPayload,
      "AUTHORITY.CHANGED": Schema.Struct({ update: DebuggerUpdate }),
    },
  },
  actors: { attach, detach, pause, resume, setAgentControl, authorityChanges },
}).createMachine({
  id: "debugSession",
  context: {
    draft: "",
    url: "",
    status: detachedStatus,
    problem: Option.none(),
    remedy: "StartDebuggee",
    agentEnded: Option.none(),
    ownLease: Option.none(),
    ownAgentControl: Option.none(),
  },
  invoke: { src: "authorityChanges" },
  on: {
    "ATTACH.PROMPT": ({ context }) => ({ context: { draft: context.url } }),
    "ATTACH.EDIT": ({ event }) => ({ context: { draft: event.draft } }),
    "ATTACH.SUBMIT": ({ context }) => ({
      target: ".attaching",
      context: { url: context.draft, problem: Option.none() },
    }),
    "AUTHORITY.CHANGED": ({ event }) => ({
      context: { status: event.update.status, ...contextAfter(event.update.change) },
    }),
  },
  initial: "ready",
  states: {
    ready: {
      on: {
        DETACH: { target: "detaching" },
        "PAUSE.TOGGLE": ({ context }) =>
          DebuggerState.match(context.status.state, {
            Detached: (): { readonly target: "pausing" | "resuming" } | undefined => undefined,
            Attaching: () => undefined,
            Running: () => ({ target: "pausing" }),
            Paused: () => ({ target: "resuming" }),
          }),
        "AGENT_CONTROL.TOGGLE": { target: "settingAgentControl" },
      },
    },
    attaching: {
      invoke: {
        src: "attach",
        input: ({ context }) => ({ url: context.url }),
        onDone: ({ event: { output } }) => ({
          target: "ready",
          context: {
            ownLease: Option.map(output.leaseGeneration, (leaseGeneration) => ({
              authorityId: output.authorityId,
              leaseGeneration,
            })),
          },
        }),
        onError: failedWith,
      },
      on: {
        DETACH: { target: "ready" },
        "ATTACH.SUBMIT": ({ context }) => ({
          target: "attaching",
          reenter: true,
          context: { url: context.draft, problem: Option.none() },
        }),
      },
    },
    detaching: {
      invoke: { src: "detach", onDone: { target: "ready" }, onError: failedWith },
    },
    pausing: {
      invoke: {
        src: "pause",
        input: ({ context }) => ({ attachmentGeneration: context.status.attachmentGeneration }),
        onDone: { target: "ready" },
        onError: failedWith,
      },
    },
    resuming: {
      invoke: {
        src: "resume",
        input: ({ context }) => ({ attachmentGeneration: context.status.attachmentGeneration }),
        onDone: { target: "ready" },
        onError: failedWith,
      },
    },
    settingAgentControl: {
      invoke: {
        src: "setAgentControl",
        input: ({ context }) => ({ enabled: !context.status.agentControl }),
        onDone: ({ context, event }) => ({
          target: "ready",
          context: {
            ownAgentControl: Option.some({ authorityId: context.status.authorityId, enabled: event.output.enabled }),
          },
        }),
        onError: failedWith,
      },
    },
  },
})

export type SessionEvent = EventFromLogic<typeof sessionMachine>

export const SessionView = Schema.TaggedUnion({
  Detached: { agentEnded: Schema.Option(Schema.String) },
  Attaching: { url: Schema.String },
  Attached: {
    dialect: Schema.Option(Dialect),
    pause: Schema.Option(Pause),
    problem: Schema.Option(Problem),
  },
  Detaching: {},
  Failed: { problem: Schema.Option(Schema.String), remedy: Remedy },
})

export type SessionView = typeof SessionView.Type

type SessionSnapshot = SnapshotFrom<typeof sessionMachine>

const commands = ["attaching", "detaching"] as const

const commandOf = (snapshot: SessionSnapshot) =>
  Array.findFirst(commands, (command) => snapshot.matches(command)).pipe(Option.getOrElse(() => "none" as const))

const authorityView = ({ status, problem, remedy, agentEnded }: SessionSnapshot["context"]): SessionView =>
  DebuggerState.match(status.state, {
    Detached: () =>
      Option.match(problem, {
        onNone: (): SessionView => SessionView.cases.Detached.make({ agentEnded }),
        onSome: () => SessionView.cases.Failed.make({ problem: problemText(problem), remedy }),
      }),
    Attaching: ({ url }) => SessionView.cases.Attaching.make({ url }),
    Running: ({ dialect }) =>
      SessionView.cases.Attached.make({ dialect: Option.some(dialect), pause: Option.none(), problem }),
    Paused: ({ dialect, reason, location }) =>
      SessionView.cases.Attached.make({
        dialect: Option.some(dialect),
        pause: Option.some({ reason, location }),
        problem,
      }),
  })

export const sessionView = (snapshot: SessionSnapshot): SessionView =>
  Match.value(commandOf(snapshot)).pipe(
    Match.when("attaching", () => SessionView.cases.Attaching.make({ url: snapshot.context.url })),
    Match.when("detaching", () => SessionView.cases.Detaching.make({})),
    Match.when("none", () => authorityView(snapshot.context)),
    Match.exhaustive,
  )

export const debuggerStatus = (snapshot: SessionSnapshot) => snapshot.context.status

/** A debugger claim by a `tui` consumer that is not this TUI: another label, or this label but not this TUI's act. */
export type ForeignClaim = Data.TaggedEnum<{
  Lease: { readonly claimant: Consumer; readonly ownLabel: boolean }
  AgentControl: { readonly claimant: Consumer; readonly ownLabel: boolean; readonly enabled: boolean }
}>

export const ForeignClaim = Data.taggedEnum<ForeignClaim>()

const holdsCurrentLease = (
  ownLease: Option.Option<typeof LeaseReceipt.Type>,
  { authorityId, leaseGeneration }: DebuggerStatus,
) =>
  Option.match(leaseGeneration, {
    onNone: () => true,
    onSome: (generation) =>
      Option.exists(
        ownLease,
        (own) => own.leaseGeneration === generation && sameAuthority(own.authorityId, authorityId),
      ),
  })

const setCurrentAgentControl = (
  ownAgentControl: Option.Option<typeof AgentControlReceipt.Type>,
  { authorityId, agentControl }: DebuggerStatus,
) =>
  Option.exists(ownAgentControl, (own) => own.enabled === agentControl && sameAuthority(own.authorityId, authorityId))

const foreignLease = (snapshot: SessionSnapshot) => {
  const { status, ownLease } = snapshot.context

  return Option.flatMap(status.controller, ({ consumer }) => {
    const ownLabel = isThisTui(consumer)
    const own = ownLabel && holdsCurrentLease(ownLease, status)
    const settling = snapshot.matches("attaching") || snapshot.matches("detaching")

    return consumer.kind === "tui" && !own && !settling
      ? Option.some(ForeignClaim.Lease({ claimant: consumer, ownLabel }))
      : Option.none()
  })
}

const foreignAgentControl = (snapshot: SessionSnapshot) => {
  const { status, ownAgentControl } = snapshot.context

  return Option.flatMap(status.agentControlSetBy, (setter) => {
    const ownLabel = isThisTui(setter)
    const own = ownLabel && setCurrentAgentControl(ownAgentControl, status)

    return setter.kind === "tui" && !own && !snapshot.matches("settingAgentControl")
      ? Option.some(ForeignClaim.AgentControl({ claimant: setter, ownLabel, enabled: status.agentControl }))
      : Option.none()
  })
}

export const foreignClaims = (snapshot: SessionSnapshot): ReadonlyArray<ForeignClaim> =>
  Array.getSomes([foreignLease(snapshot), foreignAgentControl(snapshot)])

export const heldElsewhere = (snapshot: SessionSnapshot) =>
  Option.exists(snapshot.context.status.controller, ({ consumer }) => consumer.kind === "agent") ||
  Option.isSome(foreignLease(snapshot))
