import { expect } from "bun:test"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as TestClock from "effect/testing/TestClock"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import * as Problems from "./problem.ts"

const it = commandRequestsLayer.pipe(Layer.merge(Logger.layer([])), testEffect)

const claude: DebugAuthority.Consumer = { kind: "agent", name: "claude" }

const efftui: DebugAuthority.Consumer = { kind: "tui", name: "efftui" }

const cases: Array<{
  failure: Problems.DebugFailure
  problem: string
  remedy: Problems.Remedy
  heldBy?: DebugAuthority.Consumer | undefined
}> = [
  {
    failure: EffectDebugger.FiberNotFound.make({ fiberId: EffectDebugger.FiberId.make(42) }),
    problem: "fiber #42 is not tracked; check the current fiber list before choosing a fiber to interrupt",
    remedy: "FollowMessage",
  },
  {
    failure: DebugAuthority.NotAttached.make({ lease: Option.none() }),
    problem: "no debug session is attached",
    remedy: "StartDebuggee",
  },
  {
    failure: DebugAuthority.NotAttached.make({
      lease: Option.some({
        holder: { kind: "agent", name: "claude" },
        reason: DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) }),
        at: DateTime.makeUnsafe(0),
      }),
    }),
    problem: "no debug session is attached: the lease ended because its holder sent nothing for 3m",
    remedy: "StartDebuggee",
  },
  {
    failure: DebugAuthority.NotPaused.make({}),
    problem: "the debuggee is not paused; pause it before inspecting values or interrupting a fiber",
    remedy: "FollowMessage",
  },
  {
    failure: DebugAuthority.LeaseHeld.make({ holder: claude, lastSeen: DateTime.makeUnsafe(0), lease: Option.none() }),
    problem: "agent:claude holds the debugger (last seen 12s ago)",
    remedy: "TakeControl",
    heldBy: claude,
  },
  {
    failure: DebugAuthority.LeaseHeld.make({
      holder: efftui,
      lastSeen: DateTime.makeUnsafe(12_000),
      lease: Option.none(),
    }),
    problem: "tui:efftui holds the debugger (last seen 0s ago)",
    remedy: "TakeControl",
    heldBy: efftui,
  },
  {
    failure: DebugAuthority.AgentControlDisabled.make({}),
    problem: "agent control is off; enable it in the TUI before requesting control",
    remedy: "FollowMessage",
  },
  {
    failure: DebugAuthority.StaleState.make({ generation: "attachment", requested: 1, current: 2 }),
    problem: "the debug session changed; the command did not run. Check the current session before another command",
    remedy: "FollowMessage",
  },
  {
    failure: DebugAuthority.StaleState.make({ generation: "pause", requested: 3, current: 4 }),
    problem: "the pause changed; the command did not run. Check the current pause before another command",
    remedy: "FollowMessage",
  },
  {
    failure: DebugAuthority.CommandBusy.make({}),
    problem: "another debugger command is still running; wait for it to finish before trying again",
    remedy: "FollowMessage",
  },
  {
    failure: DebugAuthority.OutcomeUnknown.make({ command: "pause", timeout: Duration.seconds(10) }),
    problem:
      "pause got no answer within 10s; whether it acted is unknown. Check debugger state and the fiber list before another command",
    remedy: "FollowMessage",
  },
  {
    failure: EffectDebugger.InstrumentationFailed.make({ operation: "listFibers", detail: "boom" }),
    problem: "the Effect instrumentation failed in listFibers: boom",
    remedy: "FollowMessage",
  },
  {
    failure: EffectDebugger.InstrumentationConflict.make({
      reason: EffectDebugger.ForeignInstrumentation.make({
        owner: Option.some("legacy-tool"),
        version: Option.some(0),
      }),
    }),
    problem: "another Effect instrumentation is installed in the debuggee (owner legacy-tool, version 0)",
    remedy: "RestartDebuggee",
  },
  {
    failure: EffectDebugger.InstrumentationConflict.make({
      reason: EffectDebugger.ForeignInstrumentation.make({ owner: Option.none(), version: Option.none() }),
    }),
    problem: "another Effect instrumentation is installed in the debuggee (owner unknown, version unknown)",
    remedy: "RestartDebuggee",
  },
  {
    failure: EffectDebugger.InstrumentationConflict.make({ reason: EffectDebugger.CurrentFiberHookTaken.make({}) }),
    problem: "another tool holds Effect's current-fiber hook",
    remedy: "RestartDebuggee",
  },
  {
    failure: EffectDebugger.DebuggerAlreadyAttached.make({}),
    problem: "another debugger is attached to the debuggee",
    remedy: "FreeDebuggee",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorUnresponsive.make({
        url: "ws://127.0.0.1:9229/held",
        timeout: Duration.seconds(3),
      }),
    }),
    problem:
      "the debuggee at ws://127.0.0.1:9229/held did not answer within 3s (another debugger may be holding it paused)",
    remedy: "FreeDebuggee",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorConnectFailed.make({
        url: "ws://127.0.0.1:1/nobody",
        cause: new Error("refused"),
      }),
    }),
    problem:
      "could not connect to the inspector at ws://127.0.0.1:1/nobody; check that the program is running and that this is its current inspector URL",
    remedy: "StartDebuggee",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorDisconnected.make({ method: "Debugger.resume", cause: Option.none() }),
    }),
    problem: "the debuggee disconnected during Debugger.resume",
    remedy: "StartDebuggee",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorCommandFailed.make({
        method: "Runtime.evaluate",
        code: Option.some(-32_000),
        detail: Option.some("Object not found"),
      }),
    }),
    problem: "Runtime.evaluate was refused (code -32000): Object not found",
    remedy: "FollowMessage",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorCommandFailed.make({
        method: "Debugger.resume",
        code: Option.none(),
        detail: Option.none(),
      }),
    }),
    problem: "Debugger.resume was refused: no reason given",
    remedy: "FollowMessage",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorTimedOut.make({ method: "Debugger.pause", timeout: Duration.seconds(5) }),
    }),
    problem:
      "Debugger.pause got no answer within 5s; whether it acted is unknown. Inspect the debugger state before another command",
    remedy: "FollowMessage",
  },
  {
    failure: InspectorClient.InspectorError.make({
      reason: InspectorClient.InspectorResponseInvalid.make({
        method: "Runtime.getProperties",
        cause: new Error("bad shape"),
      }),
    }),
    problem:
      "The reply to Runtime.getProperties could not be read; whether it acted is unknown. Inspect the debugger state before another command",
    remedy: "FollowMessage",
  },
]

for (const { failure, problem, remedy, heldBy } of cases) {
  it.effect(`a debug problem reads '${problem}' with ${remedy}`, () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("12 seconds")
      const debugProblem = yield* failure.pipe(Effect.fail, Problems.asDebugProblem, Effect.flip)

      expect(debugProblem).toEqual(
        Problems.DebugProblem.make({ problem: { text: problem, heldBy: Option.fromUndefinedOr(heldBy) }, remedy }),
      )
    }),
  )
}

it.effect("a debugger call that dies reads as one line, without a stack trace", () =>
  Effect.gen(function* () {
    const problem = yield* Effect.die(new TypeError("boom")).pipe(Problems.orProblem((failure) => failure.problem))

    expect(problem).toEqual(Problems.plainProblem("TypeError: boom"))
  }),
)
