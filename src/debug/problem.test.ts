import { describe, expect } from "bun:test"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as TestClock from "effect/testing/TestClock"

import { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import {
  AgentControlDisabled,
  CommandBusy,
  DetachReason,
  LeaseHeld,
  NotAttached,
  NotPaused,
  OutcomeUnknown,
  StaleState,
} from "@efftui/debugger/DebugAuthority.ts"
import type { Consumer } from "@efftui/debugger/DebugAuthority.ts"
import {
  CurrentFiberHookTaken,
  DebuggerAlreadyAttached,
  FiberId,
  FiberNotFound,
  ForeignInstrumentation,
  InstrumentationConflict,
  InstrumentationFailed,
} from "@efftui/debugger/EffectDebugger.ts"
import {
  InspectorCommandFailed,
  InspectorConnectFailed,
  InspectorDisconnected,
  InspectorError,
  InspectorResponseInvalid,
  InspectorTimedOut,
  InspectorUnresponsive,
} from "@efftui/debugger/InspectorClient.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { asDebugProblem, DebugProblem } from "./problem.ts"
import type { DebugFailure, Remedy } from "./problem.ts"

const it = testEffect(Layer.merge(CommandRequests.layer, Logger.layer([])))

const claude: Consumer = { kind: "agent", name: "claude" }

const efftui: Consumer = { kind: "tui", name: "efftui" }

const cases: Array<{ failure: DebugFailure; problem: string; remedy: Remedy; heldBy?: Consumer }> = [
  {
    failure: new FiberNotFound({ fiberId: FiberId.make(42) }),
    problem: "fiber #42 is not tracked; check the current fiber list before choosing a fiber to interrupt",
    remedy: "FollowMessage",
  },
  {
    failure: new NotAttached({ lease: Option.none() }),
    problem: "no debug session is attached",
    remedy: "StartDebuggee",
  },
  {
    failure: new NotAttached({
      lease: Option.some({
        holder: { kind: "agent", name: "claude" },
        reason: DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) }),
        at: DateTime.makeUnsafe(0),
      }),
    }),
    problem: "no debug session is attached: the lease ended because its holder sent nothing for 3m",
    remedy: "StartDebuggee",
  },
  {
    failure: new NotPaused(),
    problem: "the debuggee is not paused; pause it before inspecting values or interrupting a fiber",
    remedy: "FollowMessage",
  },
  {
    failure: new LeaseHeld({ holder: claude, lastSeen: DateTime.makeUnsafe(0), lease: Option.none() }),
    problem: "agent:claude holds the debugger (last seen 12s ago)",
    remedy: "TakeControl",
    heldBy: claude,
  },
  {
    failure: new LeaseHeld({ holder: efftui, lastSeen: DateTime.makeUnsafe(12_000), lease: Option.none() }),
    problem: "tui:efftui holds the debugger (last seen 0s ago)",
    remedy: "TakeControl",
    heldBy: efftui,
  },
  {
    failure: new AgentControlDisabled(),
    problem: "agent control is off; enable it in the TUI before requesting control",
    remedy: "FollowMessage",
  },
  {
    failure: new StaleState({ generation: "attachment", requested: 1, current: 2 }),
    problem: "the debug session changed; the command did not run. Check the current session before another command",
    remedy: "FollowMessage",
  },
  {
    failure: new StaleState({ generation: "pause", requested: 3, current: 4 }),
    problem: "the pause changed; the command did not run. Check the current pause before another command",
    remedy: "FollowMessage",
  },
  {
    failure: new CommandBusy(),
    problem: "another debugger command is still running; wait for it to finish before trying again",
    remedy: "FollowMessage",
  },
  {
    failure: new OutcomeUnknown({ command: "pause", timeout: Duration.seconds(10) }),
    problem:
      "pause got no answer within 10s; whether it acted is unknown. Check debugger state and the fiber list before another command",
    remedy: "FollowMessage",
  },
  {
    failure: new InstrumentationFailed({ operation: "listFibers", detail: "boom" }),
    problem: "the Effect instrumentation failed in listFibers: boom",
    remedy: "FollowMessage",
  },
  {
    failure: new InstrumentationConflict({
      reason: new ForeignInstrumentation({ owner: Option.some("legacy-tool"), version: Option.some(0) }),
    }),
    problem: "another Effect instrumentation is installed in the debuggee (owner legacy-tool, version 0)",
    remedy: "RestartDebuggee",
  },
  {
    failure: new InstrumentationConflict({
      reason: new ForeignInstrumentation({ owner: Option.none(), version: Option.none() }),
    }),
    problem: "another Effect instrumentation is installed in the debuggee (owner unknown, version unknown)",
    remedy: "RestartDebuggee",
  },
  {
    failure: new InstrumentationConflict({ reason: new CurrentFiberHookTaken() }),
    problem: "another tool holds Effect's current-fiber hook",
    remedy: "RestartDebuggee",
  },
  {
    failure: new DebuggerAlreadyAttached(),
    problem: "another debugger is attached to the debuggee",
    remedy: "FreeDebuggee",
  },
  {
    failure: new InspectorError({
      reason: new InspectorUnresponsive({ url: "ws://127.0.0.1:9229/held", timeout: Duration.seconds(3) }),
    }),
    problem:
      "the debuggee at ws://127.0.0.1:9229/held did not answer within 3s (another debugger may be holding it paused)",
    remedy: "FreeDebuggee",
  },
  {
    failure: new InspectorError({
      reason: new InspectorConnectFailed({ url: "ws://127.0.0.1:1/nobody", cause: new Error("refused") }),
    }),
    problem:
      "could not connect to the inspector at ws://127.0.0.1:1/nobody; check that the program is running and that this is its current inspector URL",
    remedy: "StartDebuggee",
  },
  {
    failure: new InspectorError({
      reason: new InspectorDisconnected({ method: "Debugger.resume", cause: Option.none() }),
    }),
    problem: "the debuggee disconnected during Debugger.resume",
    remedy: "StartDebuggee",
  },
  {
    failure: new InspectorError({
      reason: new InspectorCommandFailed({
        method: "Runtime.evaluate",
        code: Option.some(-32_000),
        detail: Option.some("Object not found"),
      }),
    }),
    problem: "Runtime.evaluate was refused (code -32000): Object not found",
    remedy: "FollowMessage",
  },
  {
    failure: new InspectorError({
      reason: new InspectorCommandFailed({ method: "Debugger.resume", code: Option.none(), detail: Option.none() }),
    }),
    problem: "Debugger.resume was refused: no reason given",
    remedy: "FollowMessage",
  },
  {
    failure: new InspectorError({
      reason: new InspectorTimedOut({ method: "Debugger.pause", timeout: Duration.seconds(5) }),
    }),
    problem:
      "Debugger.pause got no answer within 5s; whether it acted is unknown. Inspect the debugger state before another command",
    remedy: "FollowMessage",
  },
  {
    failure: new InspectorError({
      reason: new InspectorResponseInvalid({ method: "Runtime.getProperties", cause: new Error("bad shape") }),
    }),
    problem:
      "The reply to Runtime.getProperties could not be read; whether it acted is unknown. Inspect the debugger state before another command",
    remedy: "FollowMessage",
  },
]

describe("debug problems", () => {
  for (const { failure, problem, remedy, heldBy } of cases) {
    it.effect(`'${problem}' with ${remedy}`, () =>
      Effect.gen(function* () {
        yield* TestClock.adjust("12 seconds")
        const debugProblem = yield* asDebugProblem(Effect.fail(failure)).pipe(Effect.flip)

        expect(debugProblem).toEqual(
          new DebugProblem({ problem: { text: problem, heldBy: Option.fromUndefinedOr(heldBy) }, remedy }),
        )
      }),
    )
  }
})
