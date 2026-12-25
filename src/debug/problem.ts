import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { reportSessionFailure } from "@efftui/commands/CommandRequests.ts"
import { Consumer, consumerLabel } from "@efftui/debugger/DebugAuthority.ts"
import type {
  AgentControlDisabled,
  CommandBusy,
  LeaseHeld,
  NotAttached,
  NotPaused,
  OutcomeUnknown,
  StaleState,
} from "@efftui/debugger/DebugAuthority.ts"
import type {
  DebuggerAlreadyAttached,
  DebuggerError,
  FiberNotFound,
  InstrumentationConflict,
} from "@efftui/debugger/EffectDebugger.ts"
import type { InspectorError } from "@efftui/debugger/InspectorClient.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"

export const Remedy = Schema.Literals([
  "StartDebuggee",
  "FreeDebuggee",
  "RestartDebuggee",
  "TakeControl",
  "FollowMessage",
])

export type Remedy = typeof Remedy.Type

export const Problem = Schema.Struct({ text: Schema.String, heldBy: Schema.Option(Consumer) })

export type Problem = typeof Problem.Type

export const plainProblem = (text: string): Problem => ({ text, heldBy: Option.none() })

export const problemText = Option.map((problem: Problem) => problem.text)

export class DebugProblem extends Schema.TaggedError<DebugProblem, { readonly brand: unique symbol }>()(
  "DebugProblem",
  {
    problem: Problem,
    remedy: Remedy,
  },
) {
  override get message() {
    return this.problem.text
  }
}

export type DebugFailure =
  | Schema.SchemaError
  | DebuggerError
  | InstrumentationConflict
  | DebuggerAlreadyAttached
  | NotAttached
  | NotPaused
  | FiberNotFound
  | LeaseHeld
  | AgentControlDisabled
  | StaleState
  | CommandBusy
  | OutcomeUnknown
  | SessionRequestFailed

const startDebuggee = (text: string) => DebugProblem.make({ problem: plainProblem(text), remedy: "StartDebuggee" })

const freeDebuggee = (text: string) => DebugProblem.make({ problem: plainProblem(text), remedy: "FreeDebuggee" })

const restartDebuggee = (text: string) => DebugProblem.make({ problem: plainProblem(text), remedy: "RestartDebuggee" })

const followMessage = (text: string) => DebugProblem.make({ problem: plainProblem(text), remedy: "FollowMessage" })

const inspectorProblem = ({ reason }: InspectorError) =>
  Match.valueTags(reason, {
    InspectorConnectFailed: ({ message }) => startDebuggee(message),
    InspectorDisconnected: ({ message }) => startDebuggee(message),
    InspectorCommandFailed: ({ message }) => followMessage(message),
    InspectorTimedOut: ({ method, timeout }) =>
      followMessage(
        `${method} got no answer within ${Duration.format(timeout)}; whether it acted is unknown. Inspect the debugger state before another command`,
      ),
    InspectorUnresponsive: ({ message }) => freeDebuggee(message),
    InspectorResponseInvalid: ({ method }) =>
      followMessage(
        `The reply to ${method} could not be read; whether it acted is unknown. Inspect the debugger state before another command`,
      ),
  })

const seenAgo = (lastSeen: DateTime.Utc, now: DateTime.Utc) => {
  const seconds = lastSeen.pipe(DateTime.distance(now), Duration.toSeconds, Math.round)

  return seconds > 0 ? Duration.format(Duration.seconds(seconds)) : "0s"
}

const staleProblem = ({ generation }: StaleState) =>
  generation === "attachment"
    ? "the debug session changed; the command did not run. Check the current session before another command"
    : "the pause changed; the command did not run. Check the current pause before another command"

const problemOf = (failure: DebugFailure, now: DateTime.Utc) =>
  Match.valueTags(failure, {
    SchemaError: () =>
      startDebuggee("Use the ws:// or wss:// inspector URL printed by node --inspect or bun --inspect"),
    InspectorError: inspectorProblem,
    InstrumentationFailed: ({ message }) => followMessage(message),
    InstrumentationConflict: ({ message }) => restartDebuggee(message),
    DebuggerAlreadyAttached: ({ message }) => freeDebuggee(message),
    NotAttached: ({ message }) => startDebuggee(message),
    NotPaused: () =>
      followMessage("the debuggee is not paused; pause it before inspecting values or interrupting a fiber"),
    FiberNotFound: ({ fiberId }) =>
      followMessage(
        `fiber #${fiberId} is not tracked; check the current fiber list before choosing a fiber to interrupt`,
      ),
    LeaseHeld: ({ holder, lastSeen }) =>
      DebugProblem.make({
        problem: {
          text: `${consumerLabel(holder)} holds the debugger (last seen ${seenAgo(lastSeen, now)} ago)`,
          heldBy: Option.some(holder),
        },
        remedy: "TakeControl",
      }),
    AgentControlDisabled: () => followMessage("agent control is off; enable it in the TUI before requesting control"),
    StaleState: (stale) => stale.pipe(staleProblem, followMessage),
    CommandBusy: () =>
      followMessage("another debugger command is still running; wait for it to finish before trying again"),
    OutcomeUnknown: ({ command, timeout }) =>
      followMessage(
        `${command} got no answer within ${Duration.format(timeout)}; whether it acted is unknown. Check debugger state and the fiber list before another command`,
      ),
    "Session.RequestFailed": ({ message }) => followMessage(message),
  })

export const asDebugProblem = <A, R>(effect: Effect.Effect<A, DebugFailure, R>) =>
  effect.pipe(
    reportSessionFailure,
    Effect.tapError((failure) => Effect.logWarning("Debug operation failed", failure)),
    Effect.catch((error) => DateTime.now.pipe(Effect.flatMap((now) => Effect.fail(problemOf(error, now))))),
  )

/** What died, without the stack trace: the notice has one line for it. */
const defectText = (cause: Cause.Cause<DebugProblem>) =>
  Function.pipe(
    Cause.prettyErrors(cause),
    Array.map((error) => `${error.name}: ${error.message}`),
    Array.join("; "),
  )

const problemIn = (cause: Cause.Cause<DebugProblem>) =>
  cause.pipe(
    Cause.findErrorOption,
    Option.getOrElse(() => cause.pipe(defectText, followMessage)),
  )

/** Answers a component with `onProblem`'s message when a debugger call fails or dies. */
export const orProblem: {
  <Failed>(
    onProblem: (failure: DebugProblem) => Failed,
  ): <A, R>(effect: Effect.Effect<A, DebugProblem, R>) => Effect.Effect<A | Failed, never, R>
  <A, R, Failed>(
    effect: Effect.Effect<A, DebugProblem, R>,
    onProblem: (failure: DebugProblem) => Failed,
  ): Effect.Effect<A | Failed, never, R>
} = Function.dual(
  2,
  <A, R, Failed>(effect: Effect.Effect<A, DebugProblem, R>, onProblem: (failure: DebugProblem) => Failed) =>
    effect.pipe(Effect.catchCause((cause) => Effect.succeed(onProblem(problemIn(cause))))),
)
