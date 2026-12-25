import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import {
  AttachmentGeneration,
  AuthorityId,
  DebugAuthority,
  DebuggerChange,
  DebuggerState,
  DetachReason,
  LeaseGeneration,
  LeaseToken,
  PauseGeneration,
} from "@efftui/debugger/DebugAuthority.ts"
import type { Consumer, DebuggerStatus, DebuggerUpdate } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { componentHost, press, reach } from "@efftui/testing/component.ts"
import { mountSession, submitAttach } from "@efftui/testing/debug-panes.ts"
import type { MountedSession } from "@efftui/testing/debug-panes.ts"
import { checkoutSession, checkoutUrl, debugLayers, debugOver } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { DebugControl } from "./control.ts"
import { ForeignClaim, foreignClaims } from "./session.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, componentHost))

const otherTui: Consumer = { kind: "tui", name: "efftui@1" }

const running = {
  ...checkoutSession,
  state: Stream.make(DebuggeeState.Running()).pipe(Stream.concat(Stream.never)),
}

const claimsWhen = (tui: MountedSession, done: (claims: ReadonlyArray<ForeignClaim>) => boolean) =>
  reach(tui, (session) => session.phase === "ready" && done(foreignClaims(session))).pipe(Effect.map(foreignClaims))

const settledClaims = (tui: MountedSession, settled: (status: DebuggerStatus) => boolean) =>
  reach(tui, (session) => session.phase === "ready" && settled(session.status)).pipe(Effect.map(foreignClaims))

for (const { where, through } of debugLayers) {
  describe(`foreign debugger claims, ${where}`, () => {
    it.live("another TUI turning agent control on is a claim naming it", () =>
      Effect.gen(function* () {
        const tui = yield* mountSession
        const authority = yield* DebugAuthority

        yield* authority.setAgentControl({ enabled: true, by: otherTui })

        const claims = yield* claimsWhen(tui, Array.isReadonlyArrayNonEmpty)
        expect(claims).toEqual([
          ForeignClaim.cases.AgentControl.make({ claimant: otherTui, ownLabel: false, enabled: true }),
        ])
      }).pipe(Effect.provide(debugOver(running, through))),
    )

    it.live("another TUI holding the lease is a claim naming it", () =>
      Effect.gen(function* () {
        const tui = yield* mountSession
        const authority = yield* DebugAuthority

        yield* authority.acquire(otherTui)

        const claims = yield* claimsWhen(tui, Array.isReadonlyArrayNonEmpty)
        expect(claims).toEqual([ForeignClaim.cases.Lease.make({ claimant: otherTui, ownLabel: false })])
      }).pipe(Effect.provide(debugOver(running, through))),
    )

    it.live("agent control and a lease under this TUI's label that this TUI did not take are claims", () =>
      Effect.gen(function* () {
        const tui = yield* mountSession
        const authority = yield* DebugAuthority

        yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
        yield* authority.acquire(tuiConsumer)

        const claims = yield* claimsWhen(tui, (found) => found.length === 2)
        expect(claims).toEqual([
          ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true }),
          ForeignClaim.cases.AgentControl.make({ claimant: tuiConsumer, ownLabel: true, enabled: true }),
        ])
      }).pipe(Effect.provide(debugOver(running, through))),
    )

    it.live("this TUI's own toggles and attach are no claim", () =>
      Effect.gen(function* () {
        const tui = yield* mountSession

        yield* press("debug.agent-control")
        const turnedOn = yield* settledClaims(tui, (status) => status.agentControl)

        yield* submitAttach(checkoutUrl.href)
        const attached = yield* settledClaims(tui, (status) => DebuggerState.guards.Running(status.state))

        yield* press("debug.agent-control")

        const turnedOff = yield* settledClaims(
          tui,
          (status) => !status.agentControl && Option.isSome(status.agentControlSetBy),
        )

        expect([turnedOn, attached, turnedOff]).toEqual([[], [], []])
      }).pipe(Effect.provide(debugOver(running, through))),
    )
  })
}

const authorityId = Option.some(AuthorityId.make("authority"))

const statusOf = (overrides: Partial<DebuggerStatus>): DebuggerStatus => ({
  state: DebuggerState.cases.Detached.make({}),
  attachmentGeneration: AttachmentGeneration.make(0),
  pauseGeneration: PauseGeneration.make(0),
  leaseGeneration: Option.some(LeaseGeneration.make(0)),
  authorityId,
  controller: Option.none(),
  agentControl: false,
  agentControlSetBy: Option.none(),
  ...overrides,
})

const leaseAt = (generation: number) => ({ leaseGeneration: Option.some(LeaseGeneration.make(generation)) })

const runningAt = (generation: number, holder: Consumer) =>
  statusOf({
    state: DebuggerState.cases.Running.make({ url: checkoutUrl.href, dialect: "Cdp", pauseOnDefects: false }),
    attachmentGeneration: AttachmentGeneration.make(generation),
    ...leaseAt(generation),
    controller: Option.some({ consumer: holder, lastSeen: DateTime.makeUnsafe(0) }),
  })

const attachedUnder = (generation: number) => ({
  lease: LeaseToken.make("lease"),
  leaseGeneration: Option.some(LeaseGeneration.make(generation)),
  authorityId,
  attachmentGeneration: AttachmentGeneration.make(generation),
  dialect: "Cdp" as const,
  foundPauseOnDefects: false,
})

const changesAfterReturn = Effect.gen(function* () {
  const changes = yield* Queue.unbounded<DebuggerUpdate>()
  const called = yield* Deferred.make<void>()

  const layer = Layer.mergeAll(
    Layer.mock(DebugAuthority)({ changes: Stream.fromQueue(changes) }),
    Layer.mock(DebugControl)({
      attach: () => Deferred.succeed(called, undefined).pipe(Effect.as(attachedUnder(2))),
      setAgentControl: () => Deferred.succeed(called, undefined).pipe(Effect.asVoid),
    }),
  )

  const answered = (tui: MountedSession) => Deferred.await(called).pipe(Effect.andThen(claimsWhen(tui, () => true)))

  return { changes, layer, answered }
})

const withStatus = (tui: MountedSession, settled: (status: DebuggerStatus) => boolean) =>
  reach(tui, (session) => settled(session.status)).pipe(Effect.map(foreignClaims))

describe("foreign debugger claims, with changes arriving after this TUI's own call returns", () => {
  it.effect("this TUI's toggles are no claim before or after their change arrives", () =>
    Effect.gen(function* () {
      const { changes, layer, answered } = yield* changesAfterReturn

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* Queue.offer(changes, { status: statusOf({}), change: DebuggerChange.cases.Started.make({}) })
        yield* withStatus(tui, (status) => Option.isSome(status.authorityId))
        yield* press("debug.agent-control")
        const answeredClaims = yield* answered(tui)

        yield* Queue.offer(changes, {
          status: statusOf({ agentControl: true, agentControlSetBy: Option.some(tuiConsumer) }),
          change: DebuggerChange.cases.AgentControlSet.make({ by: tuiConsumer, enabled: true }),
        })
        const arrived = yield* withStatus(tui, (status) => status.agentControl)

        expect([answeredClaims, arrived]).toEqual([[], []])
      }).pipe(Effect.provide(layer))
    }),
  )

  it.effect("this TUI's attach is no claim before or after its change arrives", () =>
    Effect.gen(function* () {
      const { changes, layer, answered } = yield* changesAfterReturn

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        const answeredClaims = yield* answered(tui)

        yield* Queue.offer(changes, {
          status: runningAt(2, tuiConsumer),
          change: DebuggerChange.cases.Attached.make({ holder: tuiConsumer, foundPauseOnDefects: false }),
        })
        const arrived = yield* withStatus(tui, (status) => Option.isSome(status.controller))

        expect([answeredClaims, arrived]).toEqual([[], []])
      }).pipe(Effect.provide(layer))
    }),
  )

  it.effect("a late end of this TUI's earlier lease leaves its current lease its own", () =>
    Effect.gen(function* () {
      const { changes, layer, answered } = yield* changesAfterReturn

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        yield* answered(tui)

        yield* Queue.offerAll(changes, [
          {
            status: statusOf({ attachmentGeneration: AttachmentGeneration.make(1), ...leaseAt(1) }),
            change: DebuggerChange.cases.LeaseEnded.make({
              holder: tuiConsumer,
              reason: DetachReason.cases.HolderReleased.make({}),
            }),
          },
          { status: runningAt(2, tuiConsumer), change: DebuggerChange.cases.Resumed.make({}) },
        ])

        const claims = yield* withStatus(tui, (status) => Option.isSome(status.controller))
        expect(claims).toEqual([])
      }).pipe(Effect.provide(layer))
    }),
  )

  it.effect("the end of this TUI's current lease makes a later lease under its label a claim", () =>
    Effect.gen(function* () {
      const { changes, layer, answered } = yield* changesAfterReturn

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        yield* answered(tui)

        yield* Queue.offerAll(changes, [
          {
            status: statusOf({ attachmentGeneration: AttachmentGeneration.make(2), ...leaseAt(2) }),
            change: DebuggerChange.cases.LeaseEnded.make({
              holder: tuiConsumer,
              reason: DetachReason.cases.HolderReleased.make({}),
            }),
          },
          {
            status: runningAt(3, tuiConsumer),
            change: DebuggerChange.cases.Attached.make({ holder: tuiConsumer, foundPauseOnDefects: false }),
          },
        ])

        const claims = yield* withStatus(tui, (status) => Option.isSome(status.controller))
        expect(claims).toEqual([ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true })])
      }).pipe(Effect.provide(layer))
    }),
  )
})

const changesBeforeReturn = Effect.gen(function* () {
  const changes = yield* Queue.unbounded<DebuggerUpdate>()
  const called = yield* Deferred.make<void>()
  const returns = yield* Deferred.make<void>()

  const held = (update: DebuggerUpdate) =>
    Queue.offer(changes, update).pipe(
      Effect.andThen(Deferred.succeed(called, undefined)),
      Effect.andThen(Deferred.await(returns)),
    )

  const layer = Layer.mergeAll(
    Layer.mock(DebugAuthority)({ changes: Stream.fromQueue(changes) }),
    Layer.mock(DebugControl)({
      attach: () =>
        held({
          status: runningAt(2, tuiConsumer),
          change: DebuggerChange.cases.Attached.make({ holder: tuiConsumer, foundPauseOnDefects: false }),
        }).pipe(Effect.as(attachedUnder(2))),
      setAgentControl: () =>
        held({
          status: statusOf({ agentControl: true, agentControlSetBy: Option.some(tuiConsumer) }),
          change: DebuggerChange.cases.AgentControlSet.make({ by: tuiConsumer, enabled: true }),
        }),
    }),
  )

  return { layer, called, returns }
})

describe("foreign debugger claims, with this TUI's own change arriving before its call returns", () => {
  for (const { action, start, applied } of [
    {
      action: "toggle",
      start: press("debug.agent-control"),
      applied: (status: DebuggerStatus) => status.agentControl,
    },
    {
      action: "attach",
      start: submitAttach(checkoutUrl.href),
      applied: (status: DebuggerStatus) => Option.isSome(status.controller),
    },
  ]) {
    it.effect(`this TUI's ${action} is no claim while its call is still out`, () =>
      Effect.gen(function* () {
        const { layer, called, returns } = yield* changesBeforeReturn

        yield* Effect.gen(function* () {
          const tui = yield* mountSession

          yield* start
          yield* Deferred.await(called)
          const meanwhile = yield* withStatus(tui, applied)
          yield* Deferred.succeed(returns, undefined)
          const afterwards = yield* claimsWhen(tui, () => true)

          expect([meanwhile, afterwards]).toEqual([[], []])
        }).pipe(Effect.provide(layer))
      }),
    )
  }
})

const attachedAt = (generation: number): DebuggerUpdate => ({
  status: runningAt(generation, tuiConsumer),
  change: DebuggerChange.cases.Attached.make({ holder: tuiConsumer, foundPauseOnDefects: false }),
})

const endedAt = (generation: number): DebuggerUpdate => ({
  status: statusOf({ attachmentGeneration: AttachmentGeneration.make(generation), ...leaseAt(generation) }),
  change: DebuggerChange.cases.Detached.make({
    holder: tuiConsumer,
    reason: DetachReason.cases.DebuggeeExited.make({}),
  }),
})

const reconnectedTo = (status: DebuggerStatus): DebuggerUpdate => ({
  status,
  change: DebuggerChange.cases.Started.make({}),
})

const leaseTakenAt = (attachment: number, lease: number): DebuggerUpdate => ({
  status: statusOf({
    attachmentGeneration: AttachmentGeneration.make(attachment),
    ...leaseAt(lease),
    controller: Option.some({ consumer: tuiConsumer, lastSeen: DateTime.makeUnsafe(0) }),
  }),
  change: DebuggerChange.cases.LeaseAcquired.make({ holder: tuiConsumer }),
})

const endedAtOrAfter = (generation: number) => (status: DebuggerStatus) =>
  status.attachmentGeneration >= generation && Option.isNone(status.controller)

const leasedWithoutAttaching = (tui: MountedSession) =>
  withStatus(tui, (status) => DebuggerState.guards.Detached(status.state) && Option.isSome(status.controller))

describe("foreign debugger claims, after this TUI's lease ended where it could not see it end", () => {
  it.effect("an end that arrives before this TUI's attach returns makes a later lease under its label a claim", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<DebuggerUpdate>()
      const release = yield* Deferred.make<void>()

      const layer = Layer.mergeAll(
        Layer.mock(DebugAuthority)({ changes: Stream.fromQueue(changes) }),
        Layer.mock(DebugControl)({
          attach: () => Deferred.await(release).pipe(Effect.as(attachedUnder(2))),
        }),
      )

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        yield* Queue.offerAll(changes, [attachedAt(2), endedAt(2)])
        yield* withStatus(tui, endedAtOrAfter(2))
        yield* Deferred.succeed(release, undefined)
        yield* claimsWhen(tui, () => true)
        yield* Queue.offer(changes, leaseTakenAt(2, 3))

        const claims = yield* leasedWithoutAttaching(tui)
        expect(claims).toEqual([ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true })])
      }).pipe(Effect.provide(layer))
    }),
  )

  it.effect("a reconnect session without this TUI's lease makes a later lease under its label a claim", () =>
    Effect.gen(function* () {
      const { changes, layer, answered } = yield* changesAfterReturn

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        yield* answered(tui)
        yield* Queue.offerAll(changes, [
          attachedAt(2),
          reconnectedTo(statusOf({ attachmentGeneration: AttachmentGeneration.make(2), ...leaseAt(2) })),
          leaseTakenAt(2, 3),
        ])

        const claims = yield* leasedWithoutAttaching(tui)
        expect(claims).toEqual([ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true })])
      }).pipe(Effect.provide(layer))
    }),
  )

  it.effect("a reconnect session that still shows this TUI's lease leaves it its own", () =>
    Effect.gen(function* () {
      const { changes, layer, answered } = yield* changesAfterReturn

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        yield* answered(tui)
        yield* Queue.offerAll(changes, [
          attachedAt(2),
          reconnectedTo({ ...runningAt(2, tuiConsumer), agentControl: true }),
        ])

        const claims = yield* withStatus(tui, (status) => status.agentControl)
        expect(claims).toEqual([])
      }).pipe(Effect.provide(layer))
    }),
  )
})

const unnumbered = (holder: Consumer): DebuggerUpdate => ({
  status: { ...runningAt(1, holder), leaseGeneration: Option.none(), authorityId: Option.none() },
  change: DebuggerChange.cases.Attached.make({ holder, foundPauseOnDefects: false }),
})

describe("foreign debugger claims, in a session that reports no lease generations or authority", () => {
  it.effect("a lease under this TUI's label is its own and another TUI's lease is a claim", () =>
    Effect.gen(function* () {
      const changes = yield* Queue.unbounded<DebuggerUpdate>()

      const layer = Layer.mergeAll(
        Layer.mock(DebugAuthority)({ changes: Stream.fromQueue(changes) }),
        Layer.mock(DebugControl)({
          attach: () =>
            Effect.succeed({ ...attachedUnder(1), leaseGeneration: Option.none(), authorityId: Option.none() }),
        }),
      )

      yield* Effect.gen(function* () {
        const tui = yield* mountSession

        yield* submitAttach(checkoutUrl.href)
        yield* claimsWhen(tui, () => true)
        yield* Queue.offer(changes, unnumbered(tuiConsumer))
        const own = yield* withStatus(tui, (status) => Option.isSome(status.controller))
        yield* Queue.offer(changes, unnumbered(otherTui))

        const other = yield* withStatus(tui, (status) =>
          Option.exists(status.controller, ({ consumer }) => consumer.name === otherTui.name),
        )

        expect([own, other]).toEqual([[], [ForeignClaim.cases.Lease.make({ claimant: otherTui, ownLabel: false })]])
      }).pipe(Effect.provide(layer))
    }),
  )
})

for (const { where, through } of debugLayers) {
  it.live(
    `an attachment that ends before this TUI's attach returns makes a later lease under its label a claim, ${where}`,
    () =>
      Effect.gen(function* () {
        const control = yield* DebugControl
        const authority = yield* DebugAuthority
        const seen = yield* Deferred.make<void>()

        const answersAfterTheEnd = DebugControl.of({
          ...control,
          attach: Effect.fn("DebugControl.attach")((url) =>
            control.attach(url).pipe(Effect.tap(() => Deferred.await(seen))),
          ),
        })

        const tui = yield* mountSession.pipe(Effect.provideService(DebugControl, answersAfterTheEnd))

        yield* submitAttach(checkoutUrl.href)
        yield* withStatus(tui, endedAtOrAfter(1))
        yield* Deferred.succeed(seen, undefined)
        yield* claimsWhen(tui, () => true)
        yield* authority.acquire(tuiConsumer)

        const claims = yield* leasedWithoutAttaching(tui)
        expect(claims).toEqual([ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true })])
      }).pipe(Effect.provide(debugOver({ ...checkoutSession, state: Stream.empty }, through))),
  )
}

for (const { where, through } of debugLayers) {
  it.live(
    `a lease under this TUI's label taken before its attach returns from an attachment that ended is a claim, ${where}`,
    () =>
      Effect.gen(function* () {
        const control = yield* DebugControl
        const authority = yield* DebugAuthority
        const answer = yield* Deferred.make<void>()

        const answersAfterTheNewLease = DebugControl.of({
          ...control,
          attach: Effect.fn("DebugControl.attach")((url) =>
            control.attach(url).pipe(Effect.tap(() => Deferred.await(answer))),
          ),
        })

        const tui = yield* mountSession.pipe(Effect.provideService(DebugControl, answersAfterTheNewLease))

        yield* submitAttach(checkoutUrl.href)
        yield* reach(tui, (session) => endedAtOrAfter(1)(session.status))
        yield* authority.acquire(tuiConsumer)
        yield* reach(
          tui,
          ({ status }) => DebuggerState.guards.Detached(status.state) && Option.isSome(status.controller),
        )
        yield* Deferred.succeed(answer, undefined)

        const claims = yield* claimsWhen(tui, () => true)
        expect(claims).toEqual([ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true })])
      }).pipe(Effect.provide(debugOver({ ...checkoutSession, state: Stream.empty }, through))),
  )
}
