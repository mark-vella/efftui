import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import type { EventFromLogic, SnapshotFrom } from "xstate"

import { AttachmentGeneration, DebugAuthority, DebuggerState, DebuggerUpdate } from "@efftui/debugger/DebugAuthority.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { createEffectEventStreamLogic, createEffectLogic, setupEffect } from "@xstate/effect"
import type { EffectFailure } from "@xstate/effect"

import { DebugControl } from "./control.ts"
import { asDebugProblem, failedProblem } from "./problem.ts"
import type { DebugProblem } from "./problem.ts"
import * as Session from "./session.ts"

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

const failedWith = ({ event }: { readonly event: { readonly error: EffectFailure<DebugProblem> } }) => {
  const { problem, remedy } = failedProblem(event.error)

  return { target: "ready" as const, context: { problem: Option.some(problem), remedy } }
}

export const sessionMachine = setupEffect({
  schemas: {
    context: Schema.Struct({ ...Struct.omit(Session.SessionState.fields, ["phase"]), draft: Schema.String }),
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
  context: { ...Struct.omit(Session.initialSession, ["phase"]), draft: "" },
  invoke: { src: "authorityChanges" },
  on: {
    "ATTACH.PROMPT": ({ context }) => ({ context: { draft: context.url } }),
    "ATTACH.EDIT": ({ event }) => ({ context: { draft: event.draft } }),
    "ATTACH.SUBMIT": ({ context }) => ({
      target: ".attaching",
      context: { url: context.draft, problem: Option.none() },
    }),
    "AUTHORITY.CHANGED": ({ event }) => ({
      context: { status: event.update.status, ...Session.changedBy(event.update.change) },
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

type SessionSnapshot = SnapshotFrom<typeof sessionMachine>

const stateOf = (snapshot: SessionSnapshot): Session.SessionState => ({ ...snapshot.context, phase: snapshot.value })

export const sessionView = (snapshot: SessionSnapshot) => Session.sessionView(stateOf(snapshot))

export const foreignClaims = (snapshot: SessionSnapshot) => Session.foreignClaims(stateOf(snapshot))

export const heldElsewhere = (snapshot: SessionSnapshot) => Session.heldElsewhere(stateOf(snapshot))
