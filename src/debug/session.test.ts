import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"
import { fileURLToPath } from "node:url"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { withStateFileLogs } from "@efftui/app/logger.ts"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import {
  DebugAuthority,
  DebuggerChange,
  DebuggerState,
  DetachReason,
  debugAuthorityLayer,
} from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState, EffectDebugger, effectDebuggerLayer } from "@efftui/debugger/EffectDebugger.ts"
import { InspectorConnectFailed, InspectorError, InspectorTimedOut } from "@efftui/debugger/InspectorClient.ts"
import type { Dialect } from "@efftui/debugger/InspectorClient.ts"
import { debuggeeTestTimeout, spawnInspectable } from "@efftui/debugger/fixtures/inspectable-process.ts"
import type { InspectorRuntime } from "@efftui/debugger/fixtures/inspectable-process.ts"
import { attachedTo, checkoutSession, checkoutUrl, debugOver, debugThrough } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { debugControlLayer } from "./control.ts"
import { plainProblem } from "./problem.ts"
import { sessionMachine, sessionView } from "./session-machine.ts"
import { SessionView } from "./session.ts"

type SessionActor = EffectActor<typeof sessionMachine>

const debugServices = debugControlLayer.pipe(Layer.provideMerge(debugAuthorityLayer))

const it = testEffect(Layer.mergeAll(commandRequestsLayer, debugServices, effectDebuggerLayer, Logger.layer([])))

const fixturePath = (fixture: string) => fileURLToPath(new URL(`../debugger/fixtures/${fixture}`, import.meta.url))

const reach = (actor: SessionActor, predicate: (view: SessionView) => boolean) =>
  waitFor(actor, (snapshot) => predicate(sessionView(snapshot)), { timeout: "5 seconds" }).pipe(Effect.map(sessionView))

const isPaused = (view: SessionView) => SessionView.guards.Attached(view) && Option.isSome(view.pause)

const isRunning = (view: SessionView) => SessionView.guards.Attached(view) && Option.isNone(view.pause)

const isFailed = SessionView.guards.Failed

const attachTo = Effect.fnUntraced(function* (url: string) {
  const actor = yield* createEffectActor(sessionMachine)

  yield* send(actor, { type: "ATTACH.EDIT", draft: url })
  yield* send(actor, { type: "ATTACH.SUBMIT" })

  return actor
})

const pauseReason = (view: SessionView) =>
  SessionView.guards.Attached(view) ? Option.map(view.pause, (pause) => pause.reason) : Option.none()

const pauses: Array<{
  runtime: InspectorRuntime
  dialect: Dialect
  reason: string
  line: number
  pauseRequest: string
}> = [
  { runtime: "node", dialect: "Cdp", reason: "other", line: 12, pauseRequest: "other" },
  { runtime: "bun", dialect: "WebKit", reason: "DebuggerStatement", line: 9, pauseRequest: "PauseOnNextStatement" },
]

describe.each(pauses)(
  "debug session machine on a $runtime program",
  ({ runtime, dialect, reason, line, pauseRequest }) => {
    it.live(
      "attaches, shows the pause with its reason and location, and is detached again after DETACH",
      () =>
        Effect.gen(function* () {
          const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
          const actor = yield* attachTo(debuggee.url.href)

          const paused = yield* reach(actor, isPaused)
          yield* send(actor, { type: "DETACH" })
          const detached = yield* reach(actor, SessionView.guards.Detached)

          expect(paused).toEqual(
            SessionView.cases.Attached.make({
              dialect: Option.some(dialect),
              pause: Option.some({
                reason,
                location: Option.some({ path: fixturePath("pausing-program.ts"), line, column: 3 }),
              }),
              problem: Option.none(),
            }),
          )
          expect(detached).toEqual(SessionView.cases.Detached.make({ agentEnded: Option.none() }))
        }),
      debuggeeTestTimeout,
    )

    it.live(
      "PAUSE.TOGGLE pauses a running program and resumes it again",
      () =>
        Effect.gen(function* () {
          const debuggee = yield* spawnInspectable(runtime, "defect-program.ts")
          const actor = yield* attachTo(debuggee.url.href)

          yield* reach(actor, isRunning)
          yield* send(actor, { type: "PAUSE.TOGGLE" })
          const paused = yield* reach(actor, isPaused)
          yield* send(actor, { type: "PAUSE.TOGGLE" })
          const resumed = yield* reach(actor, isRunning)

          expect(pauseReason(paused)).toEqual(Option.some(pauseRequest))
          expect(resumed).toEqual(
            SessionView.cases.Attached.make({
              dialect: Option.some(dialect),
              pause: Option.none(),
              problem: Option.none(),
            }),
          )
        }),
      debuggeeTestTimeout,
    )

    it.live(
      "fails with 'the debuggee disconnected' when the debuggee exits",
      () =>
        Effect.gen(function* () {
          const debuggee = yield* spawnInspectable(runtime, "defect-program.ts")
          const actor = yield* attachTo(debuggee.url.href)

          yield* reach(actor, isRunning)
          yield* debuggee.terminate
          const failed = yield* reach(actor, isFailed)

          expect(failed).toEqual(
            SessionView.cases.Failed.make({
              problem: Option.some("the debuggee disconnected"),
              remedy: "StartDebuggee",
            }),
          )
        }),
      debuggeeTestTimeout,
    )
  },
)

it.live(
  "a second session on a Bun program fails with 'another debugger is attached to the debuggee'",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* spawnInspectable("bun", "defect-program.ts")
      const effectDebugger = yield* EffectDebugger
      yield* effectDebugger.attach(debuggee.url)

      const actor = yield* attachTo(debuggee.url.href)
      const failed = yield* reach(actor, isFailed)

      expect(failed).toEqual(
        SessionView.cases.Failed.make({
          problem: Option.some("another debugger is attached to the debuggee"),
          remedy: "FreeDebuggee",
        }),
      )
    }),
  debuggeeTestTimeout,
)

it.live(
  "a second session while another debugger holds a Bun program paused fails naming the URL that did not answer",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* spawnInspectable("bun", "pausing-program.ts")
      const effectDebugger = yield* EffectDebugger
      const holder = yield* effectDebugger.attach(debuggee.url)
      yield* holder.state.pipe(Stream.filter(DebuggeeState.$is("Paused")), Stream.runHead)

      const actor = yield* attachTo(debuggee.url.href)
      const failed = yield* reach(actor, isFailed)

      expect(failed).toEqual(
        SessionView.cases.Failed.make({
          problem: Option.some(
            `the debuggee at ${debuggee.url.href} did not answer within 3s (another debugger may be holding it paused)`,
          ),
          remedy: "FreeDebuggee",
        }),
      )
    }),
  debuggeeTestTimeout,
)

it.effect("an address that is not a ws:// URL fails without connecting", () =>
  Effect.gen(function* () {
    const actor = yield* attachTo("127.0.0.1:9229")
    const failed = yield* reach(actor, isFailed)

    expect(failed).toEqual(
      SessionView.cases.Failed.make({
        problem: Option.some("Use the ws:// or wss:// inspector URL printed by node --inspect or bun --inspect"),
        remedy: "StartDebuggee",
      }),
    )
  }),
)

it.live(
  "nothing listening at the URL fails with the address it could not reach",
  () =>
    Effect.gen(function* () {
      const actor = yield* attachTo("ws://127.0.0.1:1/nobody")
      const failed = yield* reach(actor, isFailed)

      expect(failed).toEqual(
        SessionView.cases.Failed.make({
          problem: Option.some(
            "could not connect to the inspector at ws://127.0.0.1:1/nobody; check that the program is running and that this is its current inspector URL",
          ),
          remedy: "StartDebuggee",
        }),
      )
    }),
  debuggeeTestTimeout,
)

it.live(
  "a failed attach writes the debugger's failure and its cause to tui.log once",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const stateHome = yield* fs.makeTempDirectoryScoped()

      const stateFileLogs = withStateFileLogs(Layer.empty).pipe(
        Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))),
      )

      yield* attachTo("ws://127.0.0.1:1/nobody").pipe(
        Effect.flatMap((actor) => reach(actor, isFailed)),
        Effect.provide(stateFileLogs),
      )

      const log = yield* fs.readFileString(path.join(stateHome, "efftui", "log", "tui.log"))
      const failures = Array.filter(log.split("\n"), (line) => line.includes('message="Debug operation failed"'))

      expect(failures).toHaveLength(1)
      expect(failures[0]).toEndWith(
        'message="InspectorError: could not connect to the inspector at ws://127.0.0.1:1/nobody; check that the program is running and that this is its current inspector URL (cause: ~effect/socket/Socket/SocketError: An error occurred during Open)"',
      )
    }).pipe(Effect.provide([BunFileSystem.layer, BunPath.layer])),
  debuggeeTestTimeout,
)

it.live(
  "reopening the prompt starts from the last URL submitted, not from abandoned typing",
  () =>
    Effect.gen(function* () {
      const actor = yield* attachTo("ws://127.0.0.1:1/first")
      yield* reach(actor, isFailed)

      yield* send(actor, { type: "ATTACH.EDIT", draft: "ws://abandoned" })
      yield* waitFor(actor, (snapshot) => snapshot.context.draft === "ws://abandoned")
      yield* send(actor, { type: "ATTACH.PROMPT" })
      const reopened = yield* waitFor(actor, (snapshot) => snapshot.context.draft !== "ws://abandoned")

      expect(reopened.context.draft).toBe("ws://127.0.0.1:1/first")
    }),
  debuggeeTestTimeout,
)

const agent = { kind: "agent", name: "claude" } as const

const agentAttached = Effect.fnUntraced(function* (runtime: InspectorRuntime) {
  const debuggee = yield* spawnInspectable(runtime, "pausing-program.ts")
  const authority = yield* DebugAuthority

  yield* authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "efftui" } })
  const attached = yield* authority.attach({ consumer: agent, lease: Option.none(), url: debuggee.url })
  yield* authority.changes.pipe(
    Stream.filter(({ status }) => DebuggerState.guards.Paused(status.state)),
    Stream.runHead,
  )

  return { debuggee, authority, attached }
})

const problemOf = (view: SessionView) =>
  SessionView.guards.Attached(view) ? Option.map(view.problem, ({ text }) => text) : Option.none()

it.live(
  "an attach refused because an agent holds the debugger shows who holds it and detaches nothing",
  () =>
    Effect.gen(function* () {
      const { debuggee, authority, attached } = yield* agentAttached("node")
      const actor = yield* attachTo(debuggee.url.href)

      const refused = yield* reach(actor, (view) => Option.isSome(problemOf(view)))
      const status = yield* authority.status

      expect(isPaused(refused)).toBe(true)
      expect(Option.getOrElse(problemOf(refused), () => "")).toMatch(
        /^agent:claude holds the debugger \(last seen \d+s ago\)$/,
      )
      expect(status.attachmentGeneration).toBe(attached.attachmentGeneration)
      expect(Option.map(status.controller, ({ consumer }) => consumer)).toEqual(Option.some(agent))
    }),
  debuggeeTestTimeout,
)

it.live(
  "DETACH while an agent holds the debugger shows who holds it and leaves the agent attached",
  () =>
    Effect.gen(function* () {
      const { authority, attached } = yield* agentAttached("node")
      const actor = yield* createEffectActor(sessionMachine)

      yield* reach(actor, isPaused)
      yield* send(actor, { type: "DETACH" })
      const refused = yield* reach(actor, (view) => Option.isSome(problemOf(view)))
      const status = yield* authority.status

      expect(Option.getOrElse(problemOf(refused), () => "")).toStartWith("agent:claude holds the debugger")
      expect(status.attachmentGeneration).toBe(attached.attachmentGeneration)
    }),
  debuggeeTestTimeout,
)

it.live(
  "AGENT_CONTROL.TOGGLE turns agent control on, and off again, which detaches an agent holder",
  () =>
    Effect.gen(function* () {
      const actor = yield* createEffectActor(sessionMachine)
      const authority = yield* DebugAuthority

      yield* send(actor, { type: "AGENT_CONTROL.TOGGLE" })
      const allowed = yield* waitFor(actor, (snapshot) => snapshot.context.status.agentControl)
      const debuggee = yield* spawnInspectable("node", "pausing-program.ts")
      yield* authority.attach({ consumer: agent, lease: Option.none(), url: debuggee.url })
      yield* reach(actor, isPaused)
      yield* send(actor, { type: "AGENT_CONTROL.TOGGLE" })

      const blocked = yield* waitFor(
        actor,
        (snapshot) => !snapshot.context.status.agentControl && SessionView.guards.Detached(sessionView(snapshot)),
      )

      expect(allowed.context.status.agentControl).toBe(true)
      expect(Option.isNone(blocked.context.status.controller)).toBe(true)
    }),
  debuggeeTestTimeout,
)

const timingOut = attachedTo(
  {
    ...checkoutSession,
    pause: Effect.fail(
      InspectorError.make({
        reason: InspectorTimedOut.make({ method: "Debugger.pause", timeout: Duration.seconds(10) }),
      }),
    ),
  },
  { state: DebuggeeState.Running() },
)

it.effect("a pause the debuggee never answered shows that its outcome is unknown", () =>
  Effect.gen(function* () {
    const actor = yield* createEffectActor(sessionMachine)

    yield* reach(actor, isRunning)
    yield* send(actor, { type: "PAUSE.TOGGLE" })
    const unknown = yield* reach(actor, (view) => Option.isSome(problemOf(view)))

    expect(unknown).toEqual(
      SessionView.cases.Attached.make({
        dialect: Option.some("Cdp"),
        pause: Option.none(),
        problem: Option.some(
          plainProblem(
            "pause got no answer within 10s; whether it acted is unknown. Check debugger state and the fiber list before another command",
          ),
        ),
      }),
    )
  }).pipe(Effect.provide(timingOut)),
)

const runningCheckout = {
  ...checkoutSession,
  state: Stream.make(DebuggeeState.Running()).pipe(Stream.concat(Stream.never)),
}

it.effect("ATTACH.SUBMIT while agent control is turning off behind an agent's command still detaches the agent", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const held = yield* Deferred.make<void>()
    const detaches = yield* Ref.make(0)

    const session = {
      ...runningCheckout,
      pause: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(held))),
    }

    const current = CurrentSession.of({
      attach: Effect.fn("CurrentSession.attach")(() => Effect.succeed(session)),
      detach: Ref.update(detaches, (count) => count + 1),
    })

    const revoked = yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority
      const actor = yield* createEffectActor(sessionMachine)

      yield* send(actor, { type: "AGENT_CONTROL.TOGGLE" })
      yield* waitFor(actor, (snapshot) => snapshot.context.status.agentControl && snapshot.matches("ready"))

      const { lease, attachmentGeneration } = yield* authority.attach({
        consumer: agent,
        lease: Option.none(),
        url: checkoutUrl,
      })

      const pausing = yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.forkChild)
      yield* Deferred.await(entered)

      yield* send(actor, { type: "AGENT_CONTROL.TOGGLE" })
      yield* Effect.yieldNow.pipe(
        Effect.andThen(authority.status),
        Effect.repeat({ until: (status) => Option.isNone(status.controller) }),
      )
      yield* send(actor, { type: "ATTACH.EDIT", draft: checkoutUrl.href })
      yield* send(actor, { type: "ATTACH.SUBMIT" })
      yield* waitFor(actor, (snapshot) => snapshot.matches("ready"))
      yield* Deferred.succeed(held, undefined)
      yield* Fiber.join(pausing)

      return yield* authority.changes.pipe(
        Stream.filter(({ change }) => DebuggerChange.guards.Detached(change)),
        Stream.runHead,
      )
    }).pipe(Effect.provide(debugThrough(current)))

    expect(Option.map(revoked, ({ change }) => change)).toEqual(
      Option.some(
        DebuggerChange.cases.Detached.make({ holder: agent, reason: DetachReason.cases.AgentControlRevoked.make({}) }),
      ),
    )
    const detachCount = yield* Ref.get(detaches)
    expect(detachCount).toBe(1)
  }),
)

it.effect("DETACH after a failed re-attach releases the TUI's lease, so an agent can then take the debugger", () =>
  Effect.gen(function* () {
    const unreachable = "ws://127.0.0.1:1/nobody"

    const current = CurrentSession.of({
      attach: Effect.fn("CurrentSession.attach")(function* (url) {
        if (url.href === unreachable) {
          return yield* InspectorError.make({
            reason: InspectorConnectFailed.make({ url: url.href, cause: Option.none() }),
          })
        }

        return runningCheckout
      }),
      detach: Effect.void,
    })

    const outcome = yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority
      const actor = yield* attachTo(checkoutUrl.href)

      yield* reach(actor, isRunning)
      yield* send(actor, { type: "ATTACH.EDIT", draft: unreachable })
      yield* send(actor, { type: "ATTACH.SUBMIT" })
      yield* reach(actor, isFailed)
      yield* send(actor, { type: "DETACH" })
      const detached = yield* reach(actor, SessionView.guards.Detached)

      yield* authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "efftui" } })
      const granted = yield* authority.acquire(agent)

      return { detached, granted }
    }).pipe(Effect.provide(debugThrough(current)))

    expect(outcome.detached).toEqual(SessionView.cases.Detached.make({ agentEnded: Option.none() }))
    expect(outcome.granted.lease.length).toBeGreaterThan(0)
  }),
)

it.effect("an agent detached for sending nothing within the idle bound leaves the debug section saying so", () =>
  Effect.gen(function* () {
    const view = yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority
      const actor = yield* createEffectActor(sessionMachine)

      yield* authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "efftui" } })
      yield* authority.attach({ consumer: agent, lease: Option.none(), url: checkoutUrl })
      yield* reach(actor, isRunning)
      yield* TestClock.adjust(Duration.seconds(180))

      return yield* reach(actor, SessionView.guards.Detached)
    }).pipe(Effect.provide(debugOver(runningCheckout)))

    expect(SessionView.guards.Detached(view) ? view.agentEnded : Option.none()).toEqual(
      Option.some("agent:claude's debug session ended because its holder sent nothing for 3m"),
    )
  }),
)
