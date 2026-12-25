import { describe, expect } from "bun:test"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import * as DebugPanes from "@efftui/testing/debug-panes.ts"
import { checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { replaceableSession } from "@efftui/testing/remote-session.ts"

import { DebugControl } from "./control.ts"
import * as Session from "./session.ts"

const it = Layer.mergeAll(BunServices.layer, commandRequestsLayer, TestComponent.componentHost).pipe(testEffect)

const running = { ...checkoutSession, state: Stream.make(DebuggeeState.Running()).pipe(Stream.concat(Stream.never)) }

const authority = DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
  Layer.provide([
    BunCrypto.layer,
    Layer.succeed(
      CurrentSession,
      CurrentSession.of({
        attach: Effect.fn("CurrentSession.attach")(() => Effect.succeed(running)),
        detach: Effect.void,
      }),
    ),
  ]),
)

const settledOnRemote = Effect.fnUntraced(function* (tui: DebugPanes.MountedSession, remote: RemoteSession["Service"]) {
  const { status } = yield* SubscriptionRef.get(remote.debugger)

  return yield* TestComponent.reach(tui, (session) => session.phase === "ready" && Equal.equals(session.status, status))
})

const maybeOwnLease = Option.some(DebugAuthority.LeaseGeneration.make(1))

describe("foreign debugger claims, after the session is replaced by another under this TUI", () => {
  it.live(
    "the replacement's first lease under this TUI's label is a claim although it has this TUI's lease generation",
    () =>
      Effect.gen(function* () {
        const { remote, replace } = yield* replaceableSession(authority)
        const tui = yield* DebugPanes.mountSession.pipe(Effect.provide(remote))

        yield* DebugPanes.submitAttach(checkoutUrl.href)

        const own = yield* TestComponent.reach(
          tui,
          (session) => session.phase === "ready" && DebugAuthority.DebuggerState.guards.Running(session.status.state),
        )

        const copied = yield* replace((next) => next.acquire(tuiConsumer))
        const replaced = yield* settledOnRemote(tui, Context.get(remote, RemoteSession))

        expect([own.status.leaseGeneration, copied.leaseGeneration]).toEqual([maybeOwnLease, maybeOwnLease])
        expect(Session.foreignClaims(own)).toEqual([])
        expect([Session.foreignClaims(replaced), Session.heldElsewhere(replaced)]).toEqual([
          [Session.ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true })],
          true,
        ])
      }),
    15_000,
  )

  it.live(
    "an attach answer from the old session that arrives after the replacement does not make its lease own",
    () =>
      Effect.gen(function* () {
        const { remote, replace } = yield* replaceableSession(authority)
        const control = Context.get(remote, DebugControl)
        const answer = yield* Deferred.make<void>()

        const answersLate = DebugControl.of({
          ...control,
          attach: Effect.fn("DebugControl.attach")((url) =>
            control.attach(url).pipe(Effect.tap(() => Deferred.await(answer))),
          ),
        })

        const tui = yield* DebugPanes.mountSession.pipe(
          Effect.provide(remote),
          Effect.provideService(DebugControl, answersLate),
        )

        yield* DebugPanes.submitAttach(checkoutUrl.href)
        yield* TestComponent.reach(tui, (session) => DebugAuthority.DebuggerState.guards.Running(session.status.state))

        const copied = yield* replace((next) => next.acquire(tuiConsumer))

        yield* TestComponent.reach(
          tui,
          (session) =>
            DebugAuthority.DebuggerState.guards.Detached(session.status.state) &&
            Option.isSome(session.status.controller),
        )
        yield* Deferred.succeed(answer, undefined)

        const answered = yield* TestComponent.reach(tui, (session) => session.phase === "ready")

        expect(copied.leaseGeneration).toEqual(maybeOwnLease)
        expect(Session.foreignClaims(answered)).toEqual([
          Session.ForeignClaim.cases.Lease.make({ claimant: tuiConsumer, ownLabel: true }),
        ])
      }),
    15_000,
  )

  it.live(
    "the replacement's agent control set under this TUI's label to this TUI's value is a claim",
    () =>
      Effect.gen(function* () {
        const { remote, replace } = yield* replaceableSession(authority)
        const tui = yield* DebugPanes.mountSession.pipe(Effect.provide(remote))

        yield* TestComponent.press("debug.agent-control")

        const own = yield* TestComponent.reach(
          tui,
          (session) => session.phase === "ready" && session.status.agentControl,
        )

        yield* replace((next) => next.setAgentControl({ enabled: true, by: tuiConsumer }))

        const replaced = yield* settledOnRemote(tui, Context.get(remote, RemoteSession))

        expect(Session.foreignClaims(own)).toEqual([])
        expect(Session.foreignClaims(replaced)).toEqual([
          Session.ForeignClaim.cases.AgentControl.make({ claimant: tuiConsumer, ownLabel: true, enabled: true }),
        ])
      }),
    15_000,
  )
})
