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
import {
  DebuggerState,
  LeaseGeneration,
  debugAuthorityWithoutDependenciesLayer,
} from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { replaceableSession } from "@efftui/testing/remote-session.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { DebugControl } from "./control.ts"
import { foreignClaims, heldElsewhere, sessionMachine } from "./session-machine.ts"
import { ForeignClaim } from "./session.ts"

const it = BunServices.layer.pipe(Layer.merge(commandRequestsLayer), testEffect)

type SessionActor = EffectActor<typeof sessionMachine>

const running = { ...checkoutSession, state: Stream.make(DebuggeeState.Running()).pipe(Stream.concat(Stream.never)) }

const authority = debugAuthorityWithoutDependenciesLayer.pipe(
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

const attachThroughTui = Effect.fnUntraced(function* (actor: SessionActor) {
  yield* send(actor, { type: "ATTACH.EDIT", draft: checkoutUrl.href })
  yield* send(actor, { type: "ATTACH.SUBMIT" })
})

const settledOnRemote = Effect.fnUntraced(function* (actor: SessionActor, remote: RemoteSession["Service"]) {
  const { status } = yield* SubscriptionRef.get(remote.debugger)

  return yield* waitFor(
    actor,
    (snapshot) => snapshot.matches("ready") && Equal.equals(snapshot.context.status, status),
    {
      timeout: "5 seconds",
    },
  )
})

const ownLease = Option.some(LeaseGeneration.make(1))

describe("foreign debugger claims, after the session is replaced by another under this TUI", () => {
  it.live(
    "the replacement's first lease under this TUI's label is a claim although it has this TUI's lease generation",
    () =>
      Effect.gen(function* () {
        const { remote, replace } = yield* replaceableSession(authority)
        const actor = yield* createEffectActor(sessionMachine).pipe(Effect.provide(remote))

        yield* attachThroughTui(actor)

        const own = yield* waitFor(
          actor,
          (snapshot) => snapshot.matches("ready") && DebuggerState.guards.Running(snapshot.context.status.state),
          { timeout: "5 seconds" },
        )

        const copied = yield* replace((next) => next.acquire(tuiConsumer))
        const replaced = yield* settledOnRemote(actor, Context.get(remote, RemoteSession))

        expect([own.context.status.leaseGeneration, copied.leaseGeneration]).toEqual([ownLease, ownLease])
        expect(foreignClaims(own)).toEqual([])
        expect([foreignClaims(replaced), heldElsewhere(replaced)]).toEqual([
          [ForeignClaim.Lease({ claimant: tuiConsumer, ownLabel: true })],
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

        const actor = yield* createEffectActor(sessionMachine).pipe(
          Effect.provide(remote),
          Effect.provideService(DebugControl, answersLate),
        )

        yield* attachThroughTui(actor)
        yield* waitFor(actor, (snapshot) => DebuggerState.guards.Running(snapshot.context.status.state), {
          timeout: "5 seconds",
        })

        const copied = yield* replace((next) => next.acquire(tuiConsumer))

        yield* waitFor(
          actor,
          ({ context: { status } }) => DebuggerState.guards.Detached(status.state) && Option.isSome(status.controller),
          {
            timeout: "5 seconds",
          },
        )
        yield* Deferred.succeed(answer, undefined)

        const answered = yield* waitFor(actor, (snapshot) => snapshot.matches("ready"), { timeout: "5 seconds" })

        expect(copied.leaseGeneration).toEqual(ownLease)
        expect(foreignClaims(answered)).toEqual([ForeignClaim.Lease({ claimant: tuiConsumer, ownLabel: true })])
      }),
    15_000,
  )

  it.live(
    "the replacement's agent control set under this TUI's label to this TUI's value is a claim",
    () =>
      Effect.gen(function* () {
        const { remote, replace } = yield* replaceableSession(authority)
        const actor = yield* createEffectActor(sessionMachine).pipe(Effect.provide(remote))

        yield* send(actor, { type: "AGENT_CONTROL.TOGGLE" })

        const own = yield* waitFor(
          actor,
          (snapshot) => snapshot.matches("ready") && snapshot.context.status.agentControl,
          { timeout: "5 seconds" },
        )

        yield* replace((next) => next.setAgentControl({ enabled: true, by: tuiConsumer }))

        const replaced = yield* settledOnRemote(actor, Context.get(remote, RemoteSession))

        expect(foreignClaims(own)).toEqual([])
        expect(foreignClaims(replaced)).toEqual([
          ForeignClaim.AgentControl({ claimant: tuiConsumer, ownLabel: true, enabled: true }),
        ])
      }),
    15_000,
  )
})
