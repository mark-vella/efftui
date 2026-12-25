import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { debugAuthorityLayer } from "@efftui/debugger/DebugAuthority.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { InSession, remoteOverSession } from "@efftui/testing/remote-session.ts"

import { Disconnect, RemoteConnection, RemoteSession, RemoteTimings } from "./RemoteSession.ts"

const quick = {
  connect: Duration.seconds(2),
  stall: Duration.millis(300),
  reconnect: Duration.millis(50),
  request: Duration.seconds(10),
  command: Duration.seconds(30),
}

const seenAt = new WeakMap<RemoteConnection, number>()

const recordedStates = Effect.gen(function* () {
  const { connection } = yield* RemoteSession
  const seen = yield* Queue.unbounded<RemoteConnection>()

  yield* SubscriptionRef.changes(connection).pipe(
    Stream.runForEach((state) =>
      Clock.currentTimeMillis.pipe(
        Effect.tap((at) => Effect.sync(() => seenAt.set(state, at))),
        Effect.andThen(Queue.offer(seen, state)),
      ),
    ),
    Effect.forkScoped,
  )

  return seen
})

const gapBetween = (from: RemoteConnection | undefined, to: RemoteConnection | undefined) =>
  (to === undefined ? 0 : (seenAt.get(to) ?? 0)) - (from === undefined ? 0 : (seenAt.get(from) ?? 0))

const statesUntil = (seen: Queue.Queue<RemoteConnection>, found: (state: RemoteConnection) => boolean) =>
  Stream.fromEffectRepeat(Queue.take(seen)).pipe(
    Stream.takeUntil(found),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )

const reconnecting = (state: RemoteConnection) => RemoteConnection.$is("Reconnecting")(state)

const connected = (state: RemoteConnection) => RemoteConnection.$is("Connected")(state)

describe("the remote connection", () => {
  testEffect(remoteOverSession()).live("is connected to the session's instance once its snapshot is in", () =>
    Effect.gen(function* () {
      const { connection } = yield* RemoteSession
      const { endpoint } = yield* InSession

      const state = yield* SubscriptionRef.get(connection)
      expect(state).toEqual(RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }))
    }),
  )

  testEffect(remoteOverSession({}, debugAuthorityLayer, { capacity: 2 })).live(
    "a reader that falls behind reconnects at once and reads the session's current state",
    () =>
      Effect.gen(function* () {
        const seen = yield* recordedStates
        const { endpoint, writes } = yield* InSession

        yield* Effect.forEach(
          Array.range(1, 200),
          (millis) =>
            writes.setPolling(tuiConsumer, { interval: Option.some(Duration.millis(millis)), paused: Option.none() }),
          { concurrency: 1, discard: true },
        )

        const before = yield* statesUntil(seen, reconnecting)
        const after = yield* statesUntil(seen, connected)

        const interval = yield* MetricsPoller.use((poller) =>
          poller.pollInterval.pipe(
            Stream.filter(Duration.equals(Duration.millis(200))),
            Stream.runHead,
            Effect.timeout("5 seconds"),
          ),
        )

        expect([...before, ...after]).toEqual([
          RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
          RemoteConnection.Reconnecting({ reason: Disconnect.ResyncRequired(), attempt: 1 }),
          RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
        ])
        expect(gapBetween(before.at(-1), after.at(-1))).toBeLessThan(
          Duration.toMillis(RemoteTimings.defaultValue().reconnect),
        )
        expect(interval).toEqual(Option.some(Duration.millis(200)))
      }),
  )

  testEffect(remoteOverSession({}, debugAuthorityLayer, { heartbeat: Duration.hours(1), timings: quick })).live(
    "a stream that sends nothing for the stall bound is dropped and connected again",
    () =>
      Effect.gen(function* () {
        const seen = yield* recordedStates
        const { endpoint } = yield* InSession

        const before = yield* statesUntil(seen, reconnecting)
        const after = yield* statesUntil(seen, connected)

        expect([...before, ...after]).toEqual([
          RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
          RemoteConnection.Reconnecting({ reason: Disconnect.Stalled(), attempt: 1 }),
          RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
        ])
      }),
  )
})
