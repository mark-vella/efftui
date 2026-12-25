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
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as TestClock from "effect/testing/TestClock"
import { fileURLToPath } from "node:url"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { withStateFileLogs } from "@efftui/app/logger.ts"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import * as Inspectable from "@efftui/debugger/fixtures/inspectable-process.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import * as DebugPanes from "@efftui/testing/debug-panes.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { attachDraftAtom } from "./atoms.ts"
import { debugControlLayer } from "./control.ts"
import { plainProblem } from "./problem.ts"
import { sessionView, SessionView } from "./session.ts"

const debugServices = debugControlLayer.pipe(Layer.provideMerge(DebugAuthority.debugAuthorityLayer))

const it = testEffect(
  Layer.mergeAll(
    commandRequestsLayer,
    TestComponent.componentHost,
    debugServices,
    EffectDebugger.effectDebuggerLayer,
    Logger.layer([]),
  ),
)

const fixturePath = (fixture: string) => fileURLToPath(new URL(`../debugger/fixtures/${fixture}`, import.meta.url))

const reachView = (tui: DebugPanes.MountedSession, predicate: (view: SessionView) => boolean) =>
  TestComponent.reach(tui, (shown) => predicate(sessionView(shown))).pipe(Effect.map(sessionView))

const isPaused = (view: SessionView) => SessionView.guards.Attached(view) && Option.isSome(view.pause)

const isRunning = (view: SessionView) => SessionView.guards.Attached(view) && Option.isNone(view.pause)

const isFailed = SessionView.guards.Failed

const attachTo = Effect.fnUntraced(function* (url: string) {
  const tui = yield* DebugPanes.mountSession

  yield* DebugPanes.submitAttach(url)

  return tui
})

const pauseReason = (view: SessionView) =>
  SessionView.guards.Attached(view) ? Option.map(view.pause, (pause) => pause.reason) : Option.none()

const pauses: Array<{
  runtime: Inspectable.InspectorRuntime
  dialect: InspectorClient.Dialect
  reason: string
  line: number
  pauseRequest: string
}> = [
  { runtime: "node", dialect: "Cdp", reason: "other", line: 12, pauseRequest: "other" },
  { runtime: "bun", dialect: "WebKit", reason: "DebuggerStatement", line: 9, pauseRequest: "PauseOnNextStatement" },
]

describe.each(pauses)(
  "the debug session of a TUI on a $runtime program",
  ({ runtime, dialect, reason, line, pauseRequest }) => {
    it.live(
      "attaches, shows the pause with its reason and location, and is detached again after a detach",
      () =>
        Effect.gen(function* () {
          const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
          const tui = yield* attachTo(debuggee.url.href)

          const paused = yield* reachView(tui, isPaused)
          yield* TestComponent.press("debug.detach")
          const detached = yield* reachView(tui, SessionView.guards.Detached)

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
      Inspectable.debuggeeTestTimeout,
    )

    it.live(
      "the pause key pauses a running program and resumes it again",
      () =>
        Effect.gen(function* () {
          const debuggee = yield* Inspectable.spawnInspectable(runtime, "defect-program.ts")
          const tui = yield* attachTo(debuggee.url.href)

          yield* reachView(tui, isRunning)
          yield* TestComponent.press("debug.pause-resume")
          const paused = yield* reachView(tui, isPaused)
          yield* TestComponent.press("debug.pause-resume")
          const resumed = yield* reachView(tui, isRunning)

          expect(pauseReason(paused)).toEqual(Option.some(pauseRequest))
          expect(resumed).toEqual(
            SessionView.cases.Attached.make({
              dialect: Option.some(dialect),
              pause: Option.none(),
              problem: Option.none(),
            }),
          )
        }),
      Inspectable.debuggeeTestTimeout,
    )

    it.live(
      "fails with 'the debuggee disconnected' when the debuggee exits",
      () =>
        Effect.gen(function* () {
          const debuggee = yield* Inspectable.spawnInspectable(runtime, "defect-program.ts")
          const tui = yield* attachTo(debuggee.url.href)

          yield* reachView(tui, isRunning)
          yield* debuggee.terminate
          const failed = yield* reachView(tui, isFailed)

          expect(failed).toEqual(
            SessionView.cases.Failed.make({
              problem: Option.some("the debuggee disconnected"),
              remedy: "StartDebuggee",
            }),
          )
        }),
      Inspectable.debuggeeTestTimeout,
    )
  },
)

it.live(
  "a second session on a Bun program fails with 'another debugger is attached to the debuggee'",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* Inspectable.spawnInspectable("bun", "defect-program.ts")
      const effectDebugger = yield* EffectDebugger.EffectDebugger
      yield* effectDebugger.attach(debuggee.url)

      const tui = yield* attachTo(debuggee.url.href)
      const failed = yield* reachView(tui, isFailed)

      expect(failed).toEqual(
        SessionView.cases.Failed.make({
          problem: Option.some("another debugger is attached to the debuggee"),
          remedy: "FreeDebuggee",
        }),
      )
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "a second session while another debugger holds a Bun program paused fails naming the URL that did not answer",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* Inspectable.spawnInspectable("bun", "pausing-program.ts")
      const effectDebugger = yield* EffectDebugger.EffectDebugger
      const holder = yield* effectDebugger.attach(debuggee.url)
      yield* holder.state.pipe(Stream.filter(EffectDebugger.DebuggeeState.$is("Paused")), Stream.runHead)

      const tui = yield* attachTo(debuggee.url.href)
      const failed = yield* reachView(tui, isFailed)

      expect(failed).toEqual(
        SessionView.cases.Failed.make({
          problem: Option.some(
            `the debuggee at ${debuggee.url.href} did not answer within 3s (another debugger may be holding it paused)`,
          ),
          remedy: "FreeDebuggee",
        }),
      )
    }),
  Inspectable.debuggeeTestTimeout,
)

it.effect("an address that is not a ws:// URL fails without connecting", () =>
  Effect.gen(function* () {
    const tui = yield* attachTo("127.0.0.1:9229")
    const failed = yield* reachView(tui, isFailed)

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
      const tui = yield* attachTo("ws://127.0.0.1:1/nobody")
      const failed = yield* reachView(tui, isFailed)

      expect(failed).toEqual(
        SessionView.cases.Failed.make({
          problem: Option.some(
            "could not connect to the inspector at ws://127.0.0.1:1/nobody; check that the program is running and that this is its current inspector URL",
          ),
          remedy: "StartDebuggee",
        }),
      )
    }),
  Inspectable.debuggeeTestTimeout,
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
        Effect.flatMap((tui) => reachView(tui, isFailed)),
        Effect.provide(stateFileLogs),
      )

      const log = yield* fs.readFileString(path.join(stateHome, "efftui", "log", "tui.log"))
      const failures = Array.filter(log.split("\n"), (line) => line.includes('message="Debug operation failed"'))

      expect(failures).toHaveLength(1)
      expect(failures[0]).toEndWith(
        'message="InspectorError: could not connect to the inspector at ws://127.0.0.1:1/nobody; check that the program is running and that this is its current inspector URL (cause: ~effect/socket/Socket/SocketError: An error occurred during Open)"',
      )
    }).pipe(Effect.provide([BunFileSystem.layer, BunPath.layer])),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "reopening the prompt starts from the last URL submitted, not from abandoned typing",
  () =>
    Effect.gen(function* () {
      const tui = yield* attachTo("ws://127.0.0.1:1/first")
      yield* reachView(tui, isFailed)

      yield* DebugPanes.typeAttachDraft("ws://abandoned")
      yield* TestComponent.press("debug.attach")

      const reopened = yield* AtomRegistry.AtomRegistry.use((registry) =>
        Effect.sync(() => registry.get(attachDraftAtom)),
      )

      expect(reopened).toBe("ws://127.0.0.1:1/first")
    }),
  Inspectable.debuggeeTestTimeout,
)

const agent = { kind: "agent", name: "claude" } as const

const agentAttached = Effect.fnUntraced(function* (runtime: Inspectable.InspectorRuntime) {
  const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
  const authority = yield* DebugAuthority.DebugAuthority

  yield* authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "efftui" } })
  const attached = yield* authority.attach({ consumer: agent, lease: Option.none(), url: debuggee.url })
  yield* authority.changes.pipe(
    Stream.filter(({ status }) => DebugAuthority.DebuggerState.guards.Paused(status.state)),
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
      const tui = yield* attachTo(debuggee.url.href)

      const refused = yield* reachView(tui, (view) => Option.isSome(problemOf(view)))
      const status = yield* authority.status

      expect(isPaused(refused)).toBe(true)
      expect(Option.getOrElse(problemOf(refused), () => "")).toMatch(
        /^agent:claude holds the debugger \(last seen \d+s ago\)$/,
      )
      expect(status.attachmentGeneration).toBe(attached.attachmentGeneration)
      expect(Option.map(status.controller, ({ consumer }) => consumer)).toEqual(Option.some(agent))
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "a detach while an agent holds the debugger shows who holds it and leaves the agent attached",
  () =>
    Effect.gen(function* () {
      const { authority, attached } = yield* agentAttached("node")
      const tui = yield* DebugPanes.mountSession

      yield* reachView(tui, isPaused)
      yield* TestComponent.press("debug.detach")
      const refused = yield* reachView(tui, (view) => Option.isSome(problemOf(view)))
      const status = yield* authority.status

      expect(Option.getOrElse(problemOf(refused), () => "")).toStartWith("agent:claude holds the debugger")
      expect(status.attachmentGeneration).toBe(attached.attachmentGeneration)
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "the agent control key turns agent control on, and off again, which detaches an agent holder",
  () =>
    Effect.gen(function* () {
      const tui = yield* DebugPanes.mountSession
      const authority = yield* DebugAuthority.DebugAuthority

      yield* TestComponent.press("debug.agent-control")
      const allowed = yield* TestComponent.reach(tui, (shown) => shown.status.agentControl)
      const debuggee = yield* Inspectable.spawnInspectable("node", "pausing-program.ts")
      yield* authority.attach({ consumer: agent, lease: Option.none(), url: debuggee.url })
      yield* reachView(tui, isPaused)
      yield* TestComponent.press("debug.agent-control")

      const blocked = yield* TestComponent.reach(
        tui,
        (shown) => !shown.status.agentControl && SessionView.guards.Detached(sessionView(shown)),
      )

      expect(allowed.status.agentControl).toBe(true)
      expect(Option.isNone(blocked.status.controller)).toBe(true)
    }),
  Inspectable.debuggeeTestTimeout,
)

const timingOut = DebugSessions.attachedTo(
  {
    ...DebugSessions.checkoutSession,
    pause: Effect.fail(
      InspectorClient.InspectorError.make({
        reason: InspectorClient.InspectorTimedOut.make({ method: "Debugger.pause", timeout: Duration.seconds(10) }),
      }),
    ),
  },
  { state: EffectDebugger.DebuggeeState.Running() },
)

it.effect("a pause the debuggee never answered shows that its outcome is unknown", () =>
  Effect.gen(function* () {
    const tui = yield* DebugPanes.mountSession

    yield* reachView(tui, isRunning)
    yield* TestComponent.press("debug.pause-resume")
    const unknown = yield* reachView(tui, (view) => Option.isSome(problemOf(view)))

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
  ...DebugSessions.checkoutSession,
  state: Stream.make(EffectDebugger.DebuggeeState.Running()).pipe(Stream.concat(Stream.never)),
}

it.effect(
  "an attach submitted while agent control is turning off behind an agent's command still detaches the agent",
  () =>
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
        const authority = yield* DebugAuthority.DebugAuthority
        const tui = yield* DebugPanes.mountSession

        yield* TestComponent.press("debug.agent-control")
        yield* TestComponent.reach(tui, (shown) => shown.status.agentControl && shown.phase === "ready")

        const { lease, attachmentGeneration } = yield* authority.attach({
          consumer: agent,
          lease: Option.none(),
          url: DebugSessions.checkoutUrl,
        })

        const pausing = yield* authority
          .pause({ lease: Option.some(lease), attachmentGeneration })
          .pipe(Effect.forkChild)

        yield* Deferred.await(entered)

        yield* TestComponent.press("debug.agent-control")
        yield* Effect.yieldNow.pipe(
          Effect.andThen(authority.status),
          Effect.repeat({ until: (status) => Option.isNone(status.controller) }),
        )
        yield* DebugPanes.submitAttach(DebugSessions.checkoutUrl.href)
        yield* TestComponent.reach(tui, (shown) => shown.phase === "ready")
        yield* Deferred.succeed(held, undefined)
        yield* Fiber.join(pausing)

        return yield* authority.changes.pipe(
          Stream.filter(({ change }) => DebugAuthority.DebuggerChange.guards.Detached(change)),
          Stream.runHead,
        )
      }).pipe(Effect.provide(DebugSessions.debugThrough(current)))

      expect(Option.map(revoked, ({ change }) => change)).toEqual(
        Option.some(
          DebugAuthority.DebuggerChange.cases.Detached.make({
            holder: agent,
            reason: DebugAuthority.DetachReason.cases.AgentControlRevoked.make({}),
          }),
        ),
      )
      const detachCount = yield* Ref.get(detaches)
      expect(detachCount).toBe(1)
    }),
)

it.effect("a detach after a failed re-attach releases the TUI's lease, so an agent can then take the debugger", () =>
  Effect.gen(function* () {
    const unreachable = "ws://127.0.0.1:1/nobody"

    const current = CurrentSession.of({
      attach: Effect.fn("CurrentSession.attach")(function* (url) {
        if (url.href === unreachable) {
          return yield* InspectorClient.InspectorError.make({
            reason: InspectorClient.InspectorConnectFailed.make({ url: url.href, cause: Option.none() }),
          })
        }

        return runningCheckout
      }),
      detach: Effect.void,
    })

    const outcome = yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority.DebugAuthority
      const tui = yield* attachTo(DebugSessions.checkoutUrl.href)

      yield* reachView(tui, isRunning)
      yield* DebugPanes.submitAttach(unreachable)
      yield* reachView(tui, isFailed)
      yield* TestComponent.press("debug.detach")
      const detached = yield* reachView(tui, SessionView.guards.Detached)

      yield* authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "efftui" } })
      const granted = yield* authority.acquire(agent)

      return { detached, granted }
    }).pipe(Effect.provide(DebugSessions.debugThrough(current)))

    expect(outcome.detached).toEqual(SessionView.cases.Detached.make({ agentEnded: Option.none() }))
    expect(outcome.granted.lease.length).toBeGreaterThan(0)
  }),
)

it.effect("an agent detached for sending nothing within the idle bound leaves the debug section saying so", () =>
  Effect.gen(function* () {
    const view = yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority.DebugAuthority
      const tui = yield* DebugPanes.mountSession

      yield* authority.setAgentControl({ enabled: true, by: { kind: "tui", name: "efftui" } })
      yield* authority.attach({ consumer: agent, lease: Option.none(), url: DebugSessions.checkoutUrl })
      yield* reachView(tui, isRunning)
      yield* TestClock.adjust(Duration.seconds(180))

      return yield* reachView(tui, SessionView.guards.Detached)
    }).pipe(Effect.provide(DebugSessions.debugOver(runningCheckout)))

    expect(SessionView.guards.Detached(view) ? view.agentEnded : Option.none()).toEqual(
      Option.some("agent:claude's debug session ended because its holder sent nothing for 3m"),
    )
  }),
)
