import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import type * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Scheduler from "effect/Scheduler"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"

import { BunCrypto } from "@effect/platform-bun"
import { it, testEffect } from "@efftui/testing/effect-test.ts"

import { CurrentSession } from "./CurrentSession.ts"
import * as DebugAuthority from "./DebugAuthority.ts"
import * as EffectDebugger from "./EffectDebugger.ts"
import * as InspectorClient from "./InspectorClient.ts"
import * as Inspectable from "./fixtures/inspectable-process.ts"
import { instrumentationApi, instrumentationSource } from "./instrumentation.ts"

const live = testEffect(Layer.mergeAll(DebugAuthority.debugAuthorityLayer, InspectorClient.inspectorClientLayer))

const tui: DebugAuthority.Consumer = { kind: "tui", name: "efftui" }

const agent: DebugAuthority.Consumer = { kind: "agent", name: "claude" }

const updateWhere = (predicate: (update: DebugAuthority.DebuggerUpdate) => boolean) =>
  DebugAuthority.DebugAuthority.use((authority) =>
    authority.changes.pipe(Stream.filter(predicate), Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie),
  )

const isPaused = (update: DebugAuthority.DebuggerUpdate) =>
  DebugAuthority.DebuggerState.guards.Paused(update.status.state)

const isRunning = (update: DebugAuthority.DebuggerUpdate) =>
  DebugAuthority.DebuggerState.guards.Running(update.status.state)

const isDetached = (update: DebugAuthority.DebuggerUpdate) =>
  DebugAuthority.DebuggerChange.guards.Detached(update.change)

const detachedBecause = (update: DebugAuthority.DebuggerUpdate) =>
  DebugAuthority.DebuggerChange.guards.Detached(update.change) ? Option.some(update.change.reason) : Option.none()

const controllerOf = (update: {
  readonly status: { readonly controller: Option.Option<{ readonly consumer: DebugAuthority.Consumer }> }
}) => Option.map(update.status.controller, (holder) => holder.consumer)

const variable = (name: string, display: string): EffectDebugger.Variable => ({
  name,
  value: EffectDebugger.RemoteValue.Primitive({ display }),
})

const fakeUrl = InspectorClient.InspectorUrl.make(new URL("ws://127.0.0.1:9229/fake"))

const unreachable = InspectorClient.InspectorUrl.make(new URL("ws://127.0.0.1:1/nobody"))

const pausedAtStatement = EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() })

const fakeSession = Effect.fnUntraced(function* (overrides: Partial<EffectDebugger.DebugSession> = {}) {
  const states = yield* Queue.unbounded<EffectDebugger.DebuggeeState, Cause.Done>()
  const calls = yield* Ref.make<ReadonlyArray<string>>([])
  const record = (call: string) => Ref.update(calls, (made) => [...made, call])

  const session: EffectDebugger.DebugSession = {
    dialect: "Cdp",
    state: Stream.fromQueue(states),
    pause: record("pause"),
    resume: record("resume"),
    context: Effect.succeed([variable("app/Greeter", '"hello"')]),
    spanStack: Effect.succeed([]),
    fibers: Effect.succeed([]),
    children: () => Effect.succeed([variable("baseUrl", '"https://pay.example.test"')]),
    interruptFiber: (fiberId) => record(`interrupt ${fiberId}`),
    pauseOnDefects: Effect.succeed(false),
    setPauseOnDefects: (enabled) => record(`setPauseOnDefects ${enabled}`).pipe(Effect.as(enabled)),
    takePauseReveal: record("takePauseReveal").pipe(
      Effect.as({ location: Option.none(), values: [variable("Fiber Defect", "Error: declined")] }),
    ),
    ...overrides,
  }

  return { session, states, calls }
})

const over = (session: EffectDebugger.DebugSession, detach: Effect.Effect<void> = Effect.void) =>
  DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
    Layer.provide(
      Layer.succeed(
        CurrentSession,
        CurrentSession.of({ attach: Effect.fn("CurrentSession.attach")(() => Effect.succeed(session)), detach }),
      ),
    ),
    Layer.provide(BunCrypto.layer),
  )

const attachAs = (
  consumer: DebugAuthority.Consumer,
  maybeLease: Option.Option<DebugAuthority.LeaseToken> = Option.none(),
) => DebugAuthority.DebugAuthority.use((authority) => authority.attach({ consumer, lease: maybeLease, url: fakeUrl }))

const ended = (holder: DebugAuthority.Consumer, reason: DebugAuthority.DetachReason) => Option.some({ holder, reason })

const counted = Effect.fnUntraced(function* () {
  const count = yield* Ref.make(0)

  return { count, increment: Ref.update(count, (made) => made + 1) }
})

const claimed = DebugAuthority.DebugAuthority.use((authority) =>
  Effect.yieldNow.pipe(
    Effect.andThen(authority.status),
    Effect.repeat({ until: (status) => Option.isNone(status.controller) }),
  ),
)

const yieldingOften = <A, E, R>(call: Effect.Effect<A, E, R>) =>
  call.pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 4))

describe.each<Inspectable.InspectorRuntime>(["node", "bun"])("DebugAuthority over a %s debuggee", (runtime) => {
  live.live(
    "an agent's interrupt while the TUI holds the lease fails with LeaseHeld, and the debuggee stays paused",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const authority = yield* DebugAuthority.DebugAuthority

        yield* authority.setAgentControl({ enabled: true, by: tui })
        yield* authority.attach({ consumer: tui, lease: Option.none(), url: debuggee.url })
        const paused = yield* updateWhere(isPaused)
        const fibers = yield* authority.fibers(Option.none())
        const target = yield* Function.pipe(fibers.value, Array.head, Effect.fromOption, Effect.orDie)

        const refusedLease = yield* authority.acquire(agent).pipe(Effect.flip)

        const refusedInterrupt = yield* authority
          .interrupt({
            lease: Option.none(),
            attachmentGeneration: paused.status.attachmentGeneration,
            pauseGeneration: paused.status.pauseGeneration,
            fiberId: target.id,
          })
          .pipe(Effect.flip)

        const afterRefusals = yield* authority.fibers(Option.none())
        const later = yield* authority.status

        expect(refusedLease).toBeInstanceOf(DebugAuthority.LeaseHeld)
        expect(refusedInterrupt).toBeInstanceOf(DebugAuthority.LeaseHeld)
        expect(refusedInterrupt).toMatchObject({ holder: tui })
        expect(DebugAuthority.DebuggerState.guards.Paused(later.state)).toBe(true)
        expect(later.pauseGeneration).toBe(paused.status.pauseGeneration)
        expect(afterRefusals.pauseGeneration).toBe(paused.status.pauseGeneration)
        expect(Array.map(afterRefusals.value, (fiber) => fiber.id)).toContain(target.id)
      }),
    Inspectable.debuggeeTestTimeout,
  )

  live.live(
    "a rejected attach from a second consumer leaves the first one attached and paused",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const authority = yield* DebugAuthority.DebugAuthority

        yield* authority.setAgentControl({ enabled: true, by: tui })
        yield* authority.attach({ consumer: tui, lease: Option.none(), url: debuggee.url })
        const paused = yield* updateWhere(isPaused)

        const refused = yield* authority
          .attach({ consumer: agent, lease: Option.none(), url: debuggee.url })
          .pipe(Effect.flip)

        const after = yield* authority.status
        const services = yield* authority.context(Option.none())

        expect(refused).toBeInstanceOf(DebugAuthority.LeaseHeld)
        expect(refused).toMatchObject({ holder: tui })
        expect(DebugAuthority.DebuggerState.guards.Paused(after.state)).toBe(true)
        expect([after.attachmentGeneration, after.pauseGeneration]).toEqual([
          paused.status.attachmentGeneration,
          paused.status.pauseGeneration,
        ])
        expect(controllerOf({ status: after })).toEqual(Option.some(tui))
        expect(Array.map(services.value, (service) => service.name)).toContain(
          Inspectable.greeterKeyIn("pausing-program"),
        )
      }),
    Inspectable.debuggeeTestTimeout,
  )

  live.live(
    "killing the debuggee detaches and releases the lease, and the holder's next verb fails with NotAttached",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const authority = yield* DebugAuthority.DebugAuthority

        const { lease, attachmentGeneration } = yield* authority.attach({
          consumer: tui,
          lease: Option.none(),
          url: debuggee.url,
        })

        yield* updateWhere(isPaused)
        yield* debuggee.terminate
        const detached = yield* updateWhere(isDetached)
        const next = yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.flip)

        expect(detachedBecause(detached)).toEqual(
          Option.some(DebugAuthority.DetachReason.cases.DebuggeeExited.make({})),
        )
        expect(controllerOf(detached)).toEqual(Option.none())
        expect(next).toBeInstanceOf(DebugAuthority.NotAttached)
        expect(next).toMatchObject({
          lease: Option.some({ holder: tui, reason: DebugAuthority.DetachReason.cases.DebuggeeExited.make({}) }),
        })
      }),
    Inspectable.debuggeeTestTimeout,
  )
})

live.live(
  "attaching disarms pause-on-defects that a holder which never detached left armed, and reports it",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* Inspectable.spawnInspectable("node", "defect-program.ts")
      const inspector = yield* InspectorClient.InspectorClient
      const authority = yield* DebugAuthority.DebugAuthority

      const evaluate = (expression: string) =>
        Effect.scoped(
          inspector
            .connect(debuggee.url)
            .pipe(
              Effect.flatMap((connection) =>
                connection.send(
                  "Runtime.evaluate",
                  { expression, returnByValue: true },
                  Schema.Struct({ result: Schema.Struct({ value: Schema.Json }) }),
                ),
              ),
            ),
        ).pipe(Effect.map((evaluated) => evaluated.result.value))

      yield* evaluate(instrumentationSource)
      yield* evaluate(`${instrumentationApi}.setPauseOnDefects(true)`)

      const attached = yield* authority.attach({ consumer: tui, lease: Option.none(), url: debuggee.url })
      const status = yield* authority.status
      const inDebuggee = yield* evaluate(`${instrumentationApi}.pauseOnDefects()`)

      expect(attached.foundPauseOnDefects).toBe(true)
      expect(status.state).toEqual(
        DebugAuthority.DebuggerState.cases.Running.make({
          url: debuggee.url.href,
          dialect: "Cdp",
          pauseOnDefects: false,
        }),
      )
      expect(inDebuggee).toBe(false)
    }),
  Inspectable.debuggeeTestTimeout,
)

live.live(
  "every reader of a defect pause sees the defect, however many ask",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* Inspectable.spawnInspectable("node", "defect-program.ts")
      const authority = yield* DebugAuthority.DebugAuthority

      const { lease, attachmentGeneration } = yield* authority.attach({
        consumer: tui,
        lease: Option.none(),
        url: debuggee.url,
      })

      yield* authority.setPauseOnDefects({ lease: Option.some(lease), attachmentGeneration, enabled: true })
      yield* updateWhere(isPaused)

      const reveals = yield* Effect.all(
        Array.makeBy(3, () => authority.reveal(Option.none())),
        {
          concurrency: "unbounded",
        },
      )

      expect(Array.map(reveals, (reveal) => Array.map(reveal.value.values, (service) => service.name))).toEqual([
        ["Fiber Defect"],
        ["Fiber Defect"],
        ["Fiber Defect"],
      ])
    }),
  Inspectable.debuggeeTestTimeout,
)

describe("the controller lease", () => {
  it.effect("an agent's lease request or attach fails with AgentControlDisabled until agent control is on", () =>
    Effect.gen(function* () {
      const { session } = yield* fakeSession()

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const acquire = yield* authority.acquire(agent).pipe(Effect.flip)
        const attach = yield* attachAs(agent).pipe(Effect.flip)
        const status = yield* authority.status
        yield* authority.setAgentControl({ enabled: true, by: tui })
        const granted = yield* authority.acquire(agent)

        return { acquire, attach, controller: status.controller, granted }
      }).pipe(Effect.provide(over(session)))

      expect(outcome.acquire).toEqual(DebugAuthority.AgentControlDisabled.make({}))
      expect(outcome.attach).toEqual(DebugAuthority.AgentControlDisabled.make({}))
      expect(outcome.controller).toEqual(Option.none())
      expect(outcome.granted.lease.length).toBeGreaterThan(0)
    }),
  )

  it.effect("turning agent control off while an agent holds the lease detaches it", () =>
    Effect.gen(function* () {
      const { session, calls } = yield* fakeSession()

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })
        const { lease, attachmentGeneration } = yield* attachAs(agent)
        yield* authority.setAgentControl({ enabled: false, by: tui })
        const detached = yield* updateWhere(isDetached)
        const next = yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.flip)

        return { reason: detachedBecause(detached), next }
      }).pipe(Effect.provide(over(session)))

      expect(outcome.reason).toEqual(Option.some(DebugAuthority.DetachReason.cases.AgentControlRevoked.make({})))
      expect(outcome.next).toMatchObject({
        lease: Option.some({ holder: agent, reason: DebugAuthority.DetachReason.cases.AgentControlRevoked.make({}) }),
      })
      const made = yield* Ref.get(calls)
      expect(made).toEqual([])
    }),
  )
})

const idleCases = [
  { name: "the default 180 s", bound: Option.none<Duration.Duration>(), seconds: 180 },
  { name: "a configured 60 s", bound: Option.some(Duration.seconds(60)), seconds: 60 },
] as const

describe("an idle agent holder", () => {
  for (const { name, bound: maybeBound, seconds } of idleCases) {
    it.effect(`is detached after ${name} without a request, and its next call learns why`, () =>
      Effect.gen(function* () {
        const { session } = yield* fakeSession()

        const outcome = yield* Effect.gen(function* () {
          const authority = yield* DebugAuthority.DebugAuthority
          yield* authority.setAgentControl({ enabled: true, by: tui })
          const { lease, attachmentGeneration } = yield* attachAs(agent)

          yield* TestClock.adjust(Duration.seconds(seconds - 1))
          const beforeBound = yield* authority.status
          yield* TestClock.adjust(Duration.seconds(1))
          const detached = yield* updateWhere(isDetached)
          const next = yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.flip)

          return { beforeBound: controllerOf({ status: beforeBound }), reason: detachedBecause(detached), next }
        }).pipe(
          Effect.provide(
            over(session).pipe(
              Layer.provide(
                Option.match(maybeBound, {
                  onNone: () => Layer.empty,
                  onSome: (idle) => Layer.succeed(DebugAuthority.AgentIdleTimeout, idle),
                }),
              ),
            ),
          ),
        )

        const reason = DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(seconds) })

        expect(outcome.beforeBound).toEqual(Option.some(agent))
        expect(outcome.reason).toEqual(Option.some(reason))
        expect(outcome.next).toMatchObject({ lease: Option.some({ holder: agent, reason }) })
        expect(outcome.next.message).toBe(
          `no debug session is attached: the lease ended because its holder sent nothing for ${seconds === 180 ? "3m" : "1m"}`,
        )
      }),
    )
  }

  it.effect("is not detached while a call it made is in flight, and the bound restarts when the call ends", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const held = yield* Deferred.make<void>()

      const { session } = yield* fakeSession({
        pause: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(held))),
      })

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })
        const { lease, attachmentGeneration } = yield* attachAs(agent)

        const pausing = yield* authority
          .pause({ lease: Option.some(lease), attachmentGeneration })
          .pipe(Effect.forkChild)

        yield* Deferred.await(entered)
        yield* TestClock.adjust(Duration.seconds(200))
        const duringCall = yield* authority.status
        yield* Deferred.succeed(held, undefined)
        yield* Fiber.join(pausing)

        yield* TestClock.adjust(Duration.seconds(179))
        const beforeBound = yield* authority.status
        yield* TestClock.adjust(Duration.seconds(1))
        const detached = yield* updateWhere(isDetached)

        return {
          duringCall: controllerOf({ status: duringCall }),
          beforeBound: controllerOf({ status: beforeBound }),
          reason: detachedBecause(detached),
        }
      }).pipe(Effect.provide(over(session)))

      expect(outcome.duringCall).toEqual(Option.some(agent))
      expect(outcome.beforeBound).toEqual(Option.some(agent))
      expect(outcome.reason).toEqual(
        Option.some(DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) })),
      )
    }),
  )

  it.effect("a read carrying the lease renews it", () =>
    Effect.gen(function* () {
      const { session, states } = yield* fakeSession()

      const maybeOutcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })
        const { lease } = yield* attachAs(agent)
        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere(isPaused)

        yield* TestClock.adjust(Duration.seconds(120))
        yield* authority.context(Option.some(lease))
        yield* TestClock.adjust(Duration.seconds(120))

        return yield* authority.status.pipe(Effect.map((status) => controllerOf({ status })))
      }).pipe(Effect.provide(over(session)))

      expect(maybeOutcome).toEqual(Option.some(agent))
    }),
  )

  it.effect("a lease-bearing call exactly at the bound keeps the lease, and a later idle bound still detaches it", () =>
    Effect.gen(function* () {
      const { session } = yield* fakeSession()
      const token = yield* Deferred.make<DebugAuthority.LeaseToken>()

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })

        const renewing = yield* Deferred.await(token).pipe(
          Effect.flatMap((lease) => authority.renew(Option.some(lease))),
          Effect.delay(Duration.seconds(180)),
          Effect.forkChild,
        )

        yield* Effect.yieldNow
        const { lease } = yield* attachAs(agent)
        yield* Deferred.succeed(token, lease)

        yield* TestClock.adjust(Duration.seconds(180))
        yield* Fiber.join(renewing)
        const atBound = yield* authority.status
        yield* TestClock.adjust(Duration.seconds(179))
        const beforeLaterBound = yield* authority.status
        yield* TestClock.adjust(Duration.seconds(1))
        const detached = yield* updateWhere(isDetached)

        return {
          atBound: controllerOf({ status: atBound }),
          beforeLaterBound: controllerOf({ status: beforeLaterBound }),
          reason: detachedBecause(detached),
        }
      }).pipe(Effect.provide(over(session)))

      expect(outcome.atBound).toEqual(Option.some(agent))
      expect(outcome.beforeLaterBound).toEqual(Option.some(agent))
      expect(outcome.reason).toEqual(
        Option.some(DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) })),
      )
    }),
  )

  it.effect("whose slot another agent took learns its own lease's end along with who holds the debugger now", () =>
    Effect.gen(function* () {
      const { session } = yield* fakeSession()
      const codex: DebugAuthority.Consumer = { kind: "agent", name: "codex" }

      const refused = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })
        const { lease, attachmentGeneration } = yield* attachAs(agent)

        yield* TestClock.adjust(Duration.seconds(180))
        yield* updateWhere(isDetached)
        yield* attachAs(codex)

        return yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.flip)
      }).pipe(Effect.provide(over(session)))

      expect(refused).toBeInstanceOf(DebugAuthority.LeaseHeld)
      expect(refused).toMatchObject({
        holder: codex,
        lease: ended(agent, DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) })),
      })
    }),
  )

  it.effect("whose acquire was interrupted just after the lease was granted is still detached after the bound", () =>
    Effect.gen(function* () {
      const { session } = yield* fakeSession()

      const leaseEnded = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })

        const acquiring = yield* yieldingOften(authority.acquire(agent)).pipe(Effect.forkChild)
        yield* updateWhere((update) => Option.isSome(update.status.controller))
        yield* Fiber.interrupt(acquiring)
        yield* TestClock.adjust(Duration.seconds(180))

        return yield* updateWhere((update) => DebugAuthority.DebuggerChange.guards.LeaseEnded(update.change))
      }).pipe(Effect.provide(over(session)))

      expect(leaseEnded.change).toEqual(
        DebugAuthority.DebuggerChange.cases.LeaseEnded.make({
          holder: agent,
          reason: DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) }),
        }),
      )
    }),
  )

  it.effect("the TUI holder is never idled out", () =>
    Effect.gen(function* () {
      const { session } = yield* fakeSession()

      const maybeOutcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* attachAs(tui)
        yield* TestClock.adjust(Duration.hours(1))

        return yield* authority.status.pipe(Effect.map((status) => controllerOf({ status })))
      }).pipe(Effect.provide(over(session)))

      expect(maybeOutcome).toEqual(Option.some(tui))
    }),
  )
})

describe("debugger commands", () => {
  it.effect("a command naming an earlier attachment runs nothing and fails with StaleState", () =>
    Effect.gen(function* () {
      const { session, calls } = yield* fakeSession()

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const first = yield* attachAs(tui)
        const second = yield* attachAs(tui, Option.some(first.lease))

        const stale = yield* authority
          .pause({ lease: Option.some(first.lease), attachmentGeneration: first.attachmentGeneration })
          .pipe(Effect.flip)

        const callsAfterStale = yield* Ref.get(calls)
        yield* authority.pause({ lease: Option.some(second.lease), attachmentGeneration: second.attachmentGeneration })

        return { first, second, stale, callsAfterStale }
      }).pipe(Effect.provide(over(session)))

      expect([outcome.first.attachmentGeneration, outcome.second.attachmentGeneration]).toEqual(
        Array.map([1, 2], (generation) => DebugAuthority.AttachmentGeneration.make(generation)),
      )
      expect(outcome.second.lease).toBe(outcome.first.lease)
      expect(outcome.stale).toEqual(
        DebugAuthority.StaleState.make({ generation: "attachment", requested: 1, current: 2 }),
      )
      expect(outcome.callsAfterStale).toEqual([])
      const made = yield* Ref.get(calls)
      expect(made).toEqual(["pause"])
    }),
  )

  it.effect("an interrupt naming an earlier pause runs nothing and fails with StaleState", () =>
    Effect.gen(function* () {
      const { session, states, calls } = yield* fakeSession()

      const stale = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease, attachmentGeneration } = yield* attachAs(tui)
        yield* Queue.offer(states, pausedAtStatement)
        const first = yield* updateWhere(isPaused)
        yield* Queue.offer(states, EffectDebugger.DebuggeeState.Running())
        yield* updateWhere(isRunning)
        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere((update) => isPaused(update) && update.status.pauseGeneration > first.status.pauseGeneration)

        return yield* authority
          .interrupt({
            lease: Option.some(lease),
            attachmentGeneration,
            pauseGeneration: first.status.pauseGeneration,
            fiberId: EffectDebugger.FiberId.make(7),
          })
          .pipe(Effect.flip)
      }).pipe(Effect.provide(over(session)))

      expect(stale).toEqual(DebugAuthority.StaleState.make({ generation: "pause", requested: 1, current: 2 }))
      const made = yield* Ref.get(calls)
      expect(Array.filter(made, (call) => call.startsWith("interrupt"))).toEqual([])
    }),
  )

  it.effect("a second command while one is in flight fails with CommandBusy and is not queued", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const held = yield* Deferred.make<void>()

      const { session, calls } = yield* fakeSession({
        pause: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(held))),
      })

      const busy = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease, attachmentGeneration } = yield* attachAs(tui)
        const request = { lease: Option.some(lease), attachmentGeneration }

        const pausing = yield* authority.pause(request).pipe(Effect.forkChild)
        yield* Deferred.await(entered)
        const refused = yield* authority.resume(request).pipe(Effect.flip)
        yield* Deferred.succeed(held, undefined)
        yield* Fiber.join(pausing)

        return refused
      }).pipe(Effect.provide(over(session)))

      expect(busy).toEqual(DebugAuthority.CommandBusy.make({}))
      const made = yield* Ref.get(calls)
      expect(made).toEqual([])
    }),
  )

  it.effect("a request written without a reply fails with OutcomeUnknown and is not retried", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0)

      const { session } = yield* fakeSession({
        pause: Ref.update(attempts, (count) => count + 1).pipe(
          Effect.andThen(
            Effect.fail(
              InspectorClient.InspectorError.make({
                reason: InspectorClient.InspectorTimedOut.make({
                  method: "Debugger.pause",
                  timeout: Duration.seconds(10),
                }),
              }),
            ),
          ),
        ),
      })

      const unknown = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease, attachmentGeneration } = yield* attachAs(tui)

        return yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.flip)
      }).pipe(Effect.provide(over(session)))

      expect(unknown).toEqual(DebugAuthority.OutcomeUnknown.make({ command: "pause", timeout: Duration.seconds(10) }))
      const attempted = yield* Ref.get(attempts)
      expect(attempted).toBe(1)
    }),
  )

  it.effect("the debuggee's exit publishes Detached only once the session's finalizer has completed", () =>
    Effect.gen(function* () {
      const finalizing = yield* Deferred.make<void>()
      const finalized = yield* Deferred.make<void>()
      const { session, states } = yield* fakeSession()
      const detach = Deferred.succeed(finalizing, undefined).pipe(Effect.andThen(Deferred.await(finalized)))

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease, attachmentGeneration } = yield* attachAs(tui)

        yield* Queue.end(states)
        yield* Deferred.await(finalizing)
        const whileFinalizing = yield* authority.changes.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))

        const verbWhileFinalizing = yield* authority
          .pause({ lease: Option.some(lease), attachmentGeneration })
          .pipe(Effect.flip)

        yield* Deferred.succeed(finalized, undefined)
        const detached = yield* updateWhere(isDetached)

        return { whileFinalizing, verbWhileFinalizing, detached }
      }).pipe(Effect.provide(over(session, detach)))

      expect(isDetached(outcome.whileFinalizing)).toBe(false)
      expect(DebugAuthority.DebuggerState.guards.Running(outcome.whileFinalizing.status.state)).toBe(true)
      expect(outcome.verbWhileFinalizing).toBeInstanceOf(DebugAuthority.NotAttached)
      expect(detachedBecause(outcome.detached)).toEqual(
        Option.some(DebugAuthority.DetachReason.cases.DebuggeeExited.make({})),
      )
      expect(outcome.detached.status.state).toEqual(DebugAuthority.DebuggerState.cases.Detached.make({}))
    }),
  )
})

describe("ending an attachment", () => {
  it.effect("a detach whose caller is interrupted still finishes, and Detached follows the finalizer", () =>
    Effect.gen(function* () {
      const finalizing = yield* Deferred.make<void>()
      const finalized = yield* Deferred.make<void>()
      const { session } = yield* fakeSession()
      const detach = Deferred.succeed(finalizing, undefined).pipe(Effect.andThen(Deferred.await(finalized)))

      const detached = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease } = yield* attachAs(tui)

        const detaching = yield* authority.detach(Option.some(lease)).pipe(Effect.forkChild)
        yield* Deferred.await(finalizing)
        yield* Fiber.interrupt(detaching)
        yield* Deferred.succeed(finalized, undefined)

        return yield* updateWhere(isDetached)
      }).pipe(Effect.provide(over(session, detach)))

      expect(detachedBecause(detached)).toEqual(Option.some(DebugAuthority.DetachReason.cases.HolderReleased.make({})))
      expect(controllerOf(detached)).toEqual(Option.none())
    }),
  )

  const endings = [
    {
      how: "a release",
      end: (lease: DebugAuthority.LeaseToken) =>
        DebugAuthority.DebugAuthority.use((authority) => authority.release(Option.some(lease))),
      reason: DebugAuthority.DetachReason.cases.HolderReleased.make({}),
    },
    {
      how: "turning agent control off",
      end: () =>
        DebugAuthority.DebugAuthority.use((authority) => authority.setAgentControl({ enabled: false, by: tui })),
      reason: DebugAuthority.DetachReason.cases.AgentControlRevoked.make({}),
    },
  ] as const

  for (const { how, end, reason } of endings) {
    it.effect(
      `${how} whose caller is interrupted behind a command in flight still detaches once the command ends`,
      () =>
        Effect.gen(function* () {
          const entered = yield* Deferred.make<void>()
          const held = yield* Deferred.make<void>()
          const detaches = yield* counted()

          const { session } = yield* fakeSession({
            pause: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(held))),
          })

          const detached = yield* Effect.gen(function* () {
            const authority = yield* DebugAuthority.DebugAuthority
            yield* authority.setAgentControl({ enabled: true, by: tui })
            const { lease, attachmentGeneration } = yield* attachAs(agent)

            const pausing = yield* authority
              .pause({ lease: Option.some(lease), attachmentGeneration })
              .pipe(Effect.forkChild)

            yield* Deferred.await(entered)
            const ending = yield* end(lease).pipe(Effect.forkChild)
            yield* claimed
            yield* Fiber.interrupt(ending)
            yield* Deferred.succeed(held, undefined)
            yield* Fiber.join(pausing)

            return yield* updateWhere(isDetached)
          }).pipe(Effect.provide(over(session, detaches.increment)))

          expect(detachedBecause(detached)).toEqual(Option.some(reason))
          expect(detached.status.state).toEqual(DebugAuthority.DebuggerState.cases.Detached.make({}))
          const detachCount = yield* Ref.get(detaches.count)
          expect(detachCount).toBe(1)
        }),
    )
  }

  it.effect(
    "turning agent control off whose caller is interrupted just after the setting changed still detaches the agent",
    () =>
      Effect.gen(function* () {
        const { session } = yield* fakeSession()

        const outcome = yield* Effect.gen(function* () {
          const authority = yield* DebugAuthority.DebugAuthority
          yield* authority.setAgentControl({ enabled: true, by: tui })
          const { lease, attachmentGeneration } = yield* attachAs(agent)

          const revoking = yield* yieldingOften(authority.setAgentControl({ enabled: false, by: tui })).pipe(
            Effect.forkChild,
          )

          yield* updateWhere((update) => !update.status.agentControl)
          yield* Fiber.interrupt(revoking)
          const detached = yield* updateWhere(isDetached)
          const next = yield* authority.pause({ lease: Option.some(lease), attachmentGeneration }).pipe(Effect.flip)

          return { reason: detachedBecause(detached), next }
        }).pipe(Effect.provide(over(session)))

        expect(outcome.reason).toEqual(Option.some(DebugAuthority.DetachReason.cases.AgentControlRevoked.make({})))
        expect(outcome.next).toBeInstanceOf(DebugAuthority.NotAttached)
      }),
  )

  it.effect("an interrupted re-attach rolls back to the holder's lease and closes the session it dropped", () =>
    Effect.gen(function* () {
      const closing = yield* Deferred.make<void>()
      const gate = yield* Deferred.make<void>()
      const detaches = yield* counted()
      const { session } = yield* fakeSession()

      const gated: EffectDebugger.DebugSession = {
        ...session,
        state: session.state.pipe(
          Stream.ensuring(Deferred.succeed(closing, undefined).pipe(Effect.andThen(Deferred.await(gate)))),
        ),
      }

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease } = yield* attachAs(tui)

        const reattaching = yield* attachAs(tui, Option.some(lease)).pipe(Effect.forkChild)
        yield* Deferred.await(closing)
        const interrupting = yield* Fiber.interrupt(reattaching).pipe(Effect.forkChild)
        yield* Effect.yieldNow
        yield* Deferred.succeed(gate, undefined)
        yield* Fiber.join(interrupting)

        return yield* authority.status
      }).pipe(Effect.provide(over(gated, detaches.increment)))

      expect(outcome.state).toEqual(DebugAuthority.DebuggerState.cases.Detached.make({}))
      expect(controllerOf({ status: outcome })).toEqual(Option.some(tui))
      const detachCount = yield* Ref.get(detaches.count)
      expect(detachCount).toBe(1)
    }),
  )

  it.effect(
    "a lease a failed re-attach left behind is released by its holder's detach, and an agent can then take it",
    () =>
      Effect.gen(function* () {
        const { session } = yield* fakeSession()

        const current = CurrentSession.of({
          attach: Effect.fn("CurrentSession.attach")(function* (url) {
            if (url.href === unreachable.href) {
              return yield* InspectorClient.InspectorError.make({
                reason: InspectorClient.InspectorConnectFailed.make({ url: url.href, cause: Option.none() }),
              })
            }

            return session
          }),
          detach: Effect.void,
        })

        const outcome = yield* Effect.gen(function* () {
          const authority = yield* DebugAuthority.DebugAuthority
          yield* authority.setAgentControl({ enabled: true, by: tui })
          const { lease } = yield* attachAs(tui)
          yield* authority.attach({ consumer: tui, lease: Option.some(lease), url: unreachable }).pipe(Effect.flip)
          const afterFailure = yield* authority.status

          yield* authority.detach(Option.some(lease))
          const granted = yield* authority.acquire(agent)

          return { afterFailure: controllerOf({ status: afterFailure }), granted }
        }).pipe(
          Effect.provide(
            DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
              Layer.provide(Layer.succeed(CurrentSession, current)),
              Layer.provide(BunCrypto.layer),
            ),
          ),
        )

        expect(outcome.afterFailure).toEqual(Option.some(tui))
        expect(outcome.granted.lease.length).toBeGreaterThan(0)
      }),
  )

  it.effect("turning agent control off while an agent's attach is in flight leaves nothing attached", () =>
    Effect.gen(function* () {
      const connecting = yield* Deferred.make<void>()
      const connected = yield* Deferred.make<void>()
      const detaches = yield* Ref.make(0)
      const { session } = yield* fakeSession()

      const current = CurrentSession.of({
        attach: Effect.fn("CurrentSession.attach")(() =>
          Deferred.succeed(connecting, undefined).pipe(Effect.andThen(Deferred.await(connected)), Effect.as(session)),
        ),
        detach: Ref.update(detaches, (count) => count + 1),
      })

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* authority.setAgentControl({ enabled: true, by: tui })

        const attaching = yield* attachAs(agent).pipe(Effect.flip, Effect.forkChild)
        yield* Deferred.await(connecting)
        yield* authority.setAgentControl({ enabled: false, by: tui })
        yield* Deferred.succeed(connected, undefined)
        const refused = yield* Fiber.join(attaching)
        const status = yield* authority.status

        return { refused, status }
      }).pipe(
        Effect.provide(
          DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
            Layer.provide(Layer.succeed(CurrentSession, current)),
            Layer.provide(BunCrypto.layer),
          ),
        ),
      )

      expect(outcome.refused).toEqual(DebugAuthority.AgentControlDisabled.make({}))
      expect(outcome.status.state).toEqual(DebugAuthority.DebuggerState.cases.Detached.make({}))
      expect(controllerOf({ status: outcome.status })).toEqual(Option.none())
      const detachCount = yield* Ref.get(detaches)
      expect(detachCount).toBe(1)
    }),
  )
})

const interruptPoints = Array.range(0, 99)

const interruptedAfter = <A, E, R>(yields: number, call: Effect.Effect<A, E, R>) =>
  yieldingOften(call).pipe(
    Effect.forkChild,
    Effect.tap(() => Effect.yieldNow.pipe(Effect.repeat({ times: yields }))),
    Effect.flatMap(Fiber.interrupt),
  )

const agentHolds = (status: DebugAuthority.DebuggerStatus) =>
  Option.exists(controllerOf({ status }), (consumer) => consumer.kind === "agent")

const sweep = <E>(outcomeAfter: (yields: number) => Effect.Effect<string, E, Scope.Scope>) =>
  Effect.forEach(interruptPoints, (yields) => Effect.scoped(outcomeAfter(yields)), { concurrency: 1 }).pipe(
    Effect.map(Array.dedupeAdjacent),
  )

const agentAttached = Effect.fnUntraced(function* () {
  const authority = yield* DebugAuthority.DebugAuthority
  yield* authority.setAgentControl({ enabled: true, by: tui })

  return yield* attachAs(agent)
})

const settled = updateWhere(
  (update) =>
    Option.isSome(update.status.controller) || DebugAuthority.DebuggerState.guards.Detached(update.status.state),
).pipe(Effect.map((update) => update.status))

const endingOutcome = (status: DebugAuthority.DebuggerStatus, detaches: number) => {
  if (agentHolds(status)) {
    return status.agentControl ? "untouched" : "agent control is off while an agent holds it"
  }

  return detaches === 1 ? "ended" : `detached the session ${detaches} times`
}

const idledOut = (update: DebugAuthority.DebuggerUpdate) =>
  DebugAuthority.DebuggerChange.guards.LeaseEnded(update.change) &&
  DebugAuthority.DetachReason.guards.HolderIdle(update.change.reason)

describe("a call interrupted at each step", () => {
  it.effect("an agent's acquire never leaves a lease that outlives the idle bound", () =>
    Effect.gen(function* () {
      const outcomes = yield* sweep((yields) =>
        Effect.gen(function* () {
          const { session } = yield* fakeSession()

          return yield* Effect.gen(function* () {
            const authority = yield* DebugAuthority.DebugAuthority
            yield* authority.setAgentControl({ enabled: true, by: tui })
            yield* interruptedAfter(yields, authority.acquire(agent))

            const current = yield* authority.status

            if (!agentHolds(current)) {
              return "untouched"
            }

            yield* TestClock.adjust(Duration.seconds(180))
            yield* updateWhere(idledOut)

            return "ended"
          }).pipe(Effect.provide(over(session)))
        }),
      )

      expect(outcomes).toEqual(["untouched", "ended"])
    }),
  )

  const endings = [
    {
      how: "release",
      end: (lease: DebugAuthority.LeaseToken) =>
        DebugAuthority.DebugAuthority.use((authority) => authority.release(Option.some(lease))),
    },
    {
      how: "detach",
      end: (lease: DebugAuthority.LeaseToken) =>
        DebugAuthority.DebugAuthority.use((authority) => authority.detach(Option.some(lease))),
    },
    {
      how: "turning agent control off",
      end: () =>
        DebugAuthority.DebugAuthority.use((authority) => authority.setAgentControl({ enabled: false, by: tui })),
    },
  ] as const

  const inFlight = [
    { during: "with no command in flight", busy: false },
    { during: "behind a command in flight", busy: true },
  ] as const

  for (const { how, end } of endings) {
    for (const { during, busy } of inFlight) {
      it.effect(`${how} ${during} either does nothing or detaches the session once`, () =>
        Effect.gen(function* () {
          const outcomes = yield* sweep((yields) =>
            Effect.gen(function* () {
              const entered = yield* Deferred.make<void>()
              const held = yield* Deferred.make<void>()
              const detaches = yield* counted()

              const { session } = yield* fakeSession({
                pause: Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(held))),
              })

              return yield* Effect.gen(function* () {
                const authority = yield* DebugAuthority.DebugAuthority
                const { lease, attachmentGeneration } = yield* agentAttached()

                const pause = authority.pause({ lease: Option.some(lease), attachmentGeneration })
                const pausing = yield* (busy ? pause : Effect.void).pipe(Effect.ignore, Effect.forkChild)

                if (busy) {
                  yield* Deferred.await(entered)
                }

                yield* interruptedAfter(yields, Effect.ignore(end(lease)))
                yield* Deferred.succeed(held, undefined)
                yield* Fiber.join(pausing)

                const settledStatus = yield* settled
                const detachCount = yield* Ref.get(detaches.count)

                return endingOutcome(settledStatus, detachCount)
              }).pipe(Effect.provide(over(session, detaches.increment)))
            }),
          )

          expect(outcomes).toEqual(how === "detach" && busy ? ["untouched"] : ["untouched", "ended"])
        }),
      )
    }
  }
})

const disconnected = InspectorClient.InspectorError.make({
  reason: InspectorClient.InspectorDisconnected.make({ method: "Runtime.evaluate", cause: Option.none() }),
})

describe("the pause capture", () => {
  it.effect("reads the reveal once per pause however many readers ask", () =>
    Effect.gen(function* () {
      const { session, states, calls } = yield* fakeSession()

      const reveals = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* attachAs(tui)

        const readAll = Effect.all(
          Array.makeBy(4, () => authority.reveal(Option.none())),
          {
            concurrency: "unbounded",
          },
        )

        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere(isPaused)
        const first = yield* readAll
        yield* Queue.offer(states, EffectDebugger.DebuggeeState.Running())
        yield* updateWhere(isRunning)
        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere(
          (update) => isPaused(update) && update.status.pauseGeneration === DebugAuthority.PauseGeneration.make(2),
        )
        const second = yield* readAll

        return [...first, ...second]
      }).pipe(Effect.provide(over(session)))

      expect(Array.map(reveals, (reveal) => reveal.pauseGeneration)).toEqual(
        Array.map([1, 1, 1, 1, 2, 2, 2, 2], (generation) => DebugAuthority.PauseGeneration.make(generation)),
      )
      expect(Array.map(reveals, (reveal) => Array.map(reveal.value.values, (service) => service.name))).toEqual(
        Array.makeBy(8, () => ["Fiber Defect"]),
      )
      const made = yield* Ref.get(calls)
      expect(made).toEqual(["takePauseReveal", "takePauseReveal"])
    }),
  )

  it.effect("an interrupt reads the pause's fibers again, so readers see what it changed", () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0)

      const { session, states } = yield* fakeSession({
        fibers: Ref.updateAndGet(reads, (count) => count + 1).pipe(
          Effect.map((count) => [
            {
              id: EffectDebugger.FiberId.make(7),
              current: true,
              interruptible: true,
              interrupted: count > 1,
              children: [],
              firstSeenAt: DateTime.makeUnsafe(0),
              seenFor: Duration.seconds(1),
              span: Option.none(),
              location: Option.none(),
              attributes: [],
            },
          ]),
        ),
      })

      const interrupted = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease, attachmentGeneration } = yield* attachAs(tui)
        yield* Queue.offer(states, pausedAtStatement)
        const paused = yield* updateWhere(isPaused)
        const before = yield* authority.fibers(Option.none())

        yield* authority.interrupt({
          lease: Option.some(lease),
          attachmentGeneration,
          pauseGeneration: paused.status.pauseGeneration,
          fiberId: EffectDebugger.FiberId.make(7),
        })
        const after = yield* authority.fibers(Option.none())

        return Array.map([before, after], (captured) => Array.map(captured.value, (fiber) => fiber.interrupted))
      }).pipe(Effect.provide(over(session)))

      expect(interrupted).toEqual([[false], [true]])
    }),
  )

  it.effect("a read fails with NotAttached before an attach and NotPaused while the debuggee runs", () =>
    Effect.gen(function* () {
      const { session } = yield* fakeSession()

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const detached = yield* authority.context(Option.none()).pipe(Effect.flip)
        yield* attachAs(tui)
        const running = yield* authority.fibers(Option.none()).pipe(Effect.flip)

        return { detached, running }
      }).pipe(Effect.provide(over(session)))

      expect(outcome.detached).toEqual(DebugAuthority.NotAttached.make({ lease: Option.none() }))
      expect(outcome.running).toEqual(DebugAuthority.NotPaused.make({}))
    }),
  )

  it.effect("expanding an object read under an earlier pause fails with StaleState", () =>
    Effect.gen(function* () {
      const { session, states } = yield* fakeSession()

      const outcome = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        yield* attachAs(tui)
        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere(isPaused)
        yield* Queue.offer(states, EffectDebugger.DebuggeeState.Running())
        yield* updateWhere(isRunning)
        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere(
          (update) => isPaused(update) && update.status.pauseGeneration === DebugAuthority.PauseGeneration.make(2),
        )

        const objectId = EffectDebugger.RemoteObjectId.make("gateway")

        const stale = yield* authority
          .children({ lease: Option.none(), pauseGeneration: DebugAuthority.PauseGeneration.make(1), objectId })
          .pipe(Effect.flip)

        const current = yield* authority.children({
          lease: Option.none(),
          pauseGeneration: DebugAuthority.PauseGeneration.make(2),
          objectId,
        })

        return { stale, current }
      }).pipe(Effect.provide(over(session)))

      expect(outcome.stale).toEqual(DebugAuthority.StaleState.make({ generation: "pause", requested: 1, current: 2 }))
      expect(Array.map(outcome.current, (service) => service.name)).toEqual(["baseUrl"])
    }),
  )

  it.effect("a read the debuggee's exit cuts short fails with NotAttached and the reader's lease end", () =>
    Effect.gen(function* () {
      const { session, states } = yield* fakeSession({ context: Effect.fail(disconnected) })

      const cut = yield* Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { lease } = yield* attachAs(tui)
        yield* Queue.offer(states, pausedAtStatement)
        yield* updateWhere(isPaused)

        const reading = yield* authority.context(Option.some(lease)).pipe(Effect.forkChild({ startImmediately: true }))
        yield* Queue.end(states)

        return yield* Fiber.join(reading).pipe(Effect.flip)
      }).pipe(Effect.provide(over(session)))

      expect(cut).toEqual(
        DebugAuthority.NotAttached.make({
          lease: Option.some({
            holder: tui,
            reason: DebugAuthority.DetachReason.cases.DebuggeeExited.make({}),
            at: DateTime.makeUnsafe(0),
          }),
        }),
      )
    }),
  )

  it.effect(
    "a read whose connection drops while the session stays attached fails with that disconnect after a second",
    () =>
      Effect.gen(function* () {
        const { session, states } = yield* fakeSession({ context: Effect.fail(disconnected) })

        const failed = yield* Effect.gen(function* () {
          const authority = yield* DebugAuthority.DebugAuthority
          const { lease } = yield* attachAs(tui)
          yield* Queue.offer(states, pausedAtStatement)
          yield* updateWhere(isPaused)

          const reading = yield* authority
            .context(Option.some(lease))
            .pipe(Effect.forkChild({ startImmediately: true }))

          yield* TestClock.adjust("999 millis")
          const waiting = reading.pollUnsafe()
          yield* TestClock.adjust("1 millis")
          const error = yield* Fiber.join(reading).pipe(Effect.flip)

          return { waiting, error }
        }).pipe(Effect.provide(over(session)))

        expect(failed.waiting).toBeUndefined()
        expect(failed.error).toEqual(disconnected)
      }),
  )
})

it.effect("generations start at zero and count every attach and pause", () =>
  Effect.gen(function* () {
    const { session } = yield* fakeSession()

    const status = yield* DebugAuthority.DebugAuthority.use((authority) => authority.status).pipe(
      Effect.provide(over(session)),
    )

    expect([status.attachmentGeneration, status.pauseGeneration]).toEqual([
      DebugAuthority.AttachmentGeneration.make(0),
      DebugAuthority.PauseGeneration.make(0),
    ])
  }),
)

for (const acquiredFirst of [false, true]) {
  it.effect(
    `an unbound HTTP TUI ${acquiredFirst ? "acquire then attach" : "attach admission"} expires during connect`,
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>()
        const interrupted = yield* Deferred.make<void>()

        const authorityLayer = DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
          Layer.provide([
            BunCrypto.layer,
            Layer.succeed(CurrentSession, {
              attach: Effect.fn("CurrentSession.attach")(() =>
                Deferred.succeed(started, undefined).pipe(
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
                ),
              ),
              detach: Effect.void,
            }),
          ]),
        )

        yield* Effect.gen(function* () {
          const authority = yield* DebugAuthority.DebugAuthority

          const maybeLease = yield* acquiredFirst
            ? authority.acquire(tui).pipe(Effect.map((granted) => Option.some(granted.lease)))
            : Effect.succeedNone

          const attaching = yield* authority
            .attach({ consumer: tui, lease: maybeLease, url: fakeUrl })
            .pipe(Effect.forkScoped)

          yield* Deferred.await(started)
          yield* TestClock.adjust("10 seconds")
          yield* Deferred.await(interrupted)
          yield* Fiber.await(attaching)
          const afterExpiry = yield* authority.status
          expect(afterExpiry.controller).toEqual(Option.none())
          const update = yield* updateWhere((next) => DebugAuthority.DebuggerChange.guards.LeaseEnded(next.change))

          expect(update.change).toEqual(
            DebugAuthority.DebuggerChange.cases.LeaseEnded.make({
              holder: tui,
              reason: DebugAuthority.DetachReason.cases.HolderDisconnected.make({ grace: Duration.seconds(10) }),
            }),
          )
        }).pipe(Effect.provide(authorityLayer), Effect.provideService(DebugAuthority.RemoteLeaseAdmission, true))
      }),
  )
}

it.effect("binding during connect preserves the HTTP TUI lease beyond its initial deadline", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    const finish = yield* Deferred.make<void>()
    const { session } = yield* fakeSession()

    const authorityLayer = DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
      Layer.provide([
        BunCrypto.layer,
        Layer.succeed(CurrentSession, {
          attach: Effect.fn("CurrentSession.attach")(() =>
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(finish)), Effect.as(session)),
          ),
          detach: Effect.void,
        }),
      ]),
    )

    yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority.DebugAuthority
      const acquired = yield* authority.acquire(tui)
      const maybeLease = Option.some(acquired.lease)

      const attaching = yield* authority
        .attach({ consumer: tui, lease: maybeLease, url: fakeUrl })
        .pipe(Effect.forkScoped)

      yield* Deferred.await(started)
      yield* TestClock.adjust("9 seconds")
      yield* authority.bindStream(maybeLease)
      yield* TestClock.adjust("1 hour")
      const held = yield* authority.status
      expect(Option.map(held.controller, (holder) => holder.consumer)).toEqual(Option.some(tui))
      yield* Deferred.succeed(finish, undefined)
      const attached = yield* Fiber.join(attaching)

      expect(maybeLease).toEqual(Option.some(attached.lease))
      const connected = yield* authority.status
      expect(DebugAuthority.DebuggerState.guards.Running(connected.state)).toBe(true)
    }).pipe(Effect.provide(authorityLayer), Effect.provideService(DebugAuthority.RemoteLeaseAdmission, true))
  }),
)

it.effect("an unbound HTTP TUI whose connect ends as its initial deadline passes gets no attachment", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    const { session } = yield* fakeSession()

    const authorityLayer = DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
      Layer.provide([
        BunCrypto.layer,
        Layer.succeed(CurrentSession, {
          attach: Effect.fn("CurrentSession.attach")(() =>
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.sleep("10 seconds")), Effect.as(session)),
          ),
          detach: Effect.void,
        }),
      ]),
    )

    yield* Effect.gen(function* () {
      const authority = yield* DebugAuthority.DebugAuthority

      const attaching = yield* authority
        .attach({ consumer: tui, lease: Option.none(), url: fakeUrl })
        .pipe(Effect.forkScoped)

      yield* Deferred.await(started)
      yield* TestClock.adjust("10 seconds")
      const attached = yield* Fiber.await(attaching)
      const { attachmentGeneration, controller, state } = yield* authority.status

      expect(Exit.isFailure(attached)).toBe(true)
      expect(attachmentGeneration).toBe(DebugAuthority.AttachmentGeneration.make(0))
      expect(controller).toEqual(Option.none())
      expect(DebugAuthority.DebuggerState.guards.Detached(state)).toBe(true)
    }).pipe(Effect.provide(authorityLayer), Effect.provideService(DebugAuthority.RemoteLeaseAdmission, true))
  }),
)
