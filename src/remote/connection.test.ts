import { expect } from "bun:test"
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

import * as RemoteSession from "./RemoteSession.ts"

const quick = {
  connect: Duration.seconds(2),
  stall: Duration.millis(300),
  reconnect: Duration.millis(50),
  request: Duration.seconds(10),
  command: Duration.seconds(30),
}

const seenAt = new WeakMap<RemoteSession.RemoteConnection, number>()

const recordedStates = Effect.gen(function* () {
  const { connection } = yield* RemoteSession.RemoteSession
  const seen = yield* Queue.unbounded<RemoteSession.RemoteConnection>()

  yield* SubscriptionRef.changes(connection).pipe(
    Stream.runForEach(
      Effect.fnUntraced(function* (state) {
        const at = yield* Clock.currentTimeMillis

        seenAt.set(state, at)

        yield* Queue.offer(seen, state)
      }),
    ),
    Effect.forkScoped,
  )

  return seen
})

const lastSeenAt = (states: ReadonlyArray<RemoteSession.RemoteConnection>) =>
  Array.last(states).pipe(
    Option.flatMapNullishOr((state) => seenAt.get(state)),
    Effect.fromOption,
  )

const statesUntil = (
  seen: Queue.Queue<RemoteSession.RemoteConnection>,
  found: (state: RemoteSession.RemoteConnection) => boolean,
) =>
  Stream.fromEffectRepeat(Queue.take(seen)).pipe(
    Stream.takeUntil(found),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )

const reconnecting = RemoteSession.RemoteConnection.$is("Reconnecting")

const connected = RemoteSession.RemoteConnection.$is("Connected")

testEffect(remoteOverSession()).live("is connected to the session's instance once its snapshot is in", () =>
  Effect.gen(function* () {
    const { connection } = yield* RemoteSession.RemoteSession
    const { endpoint } = yield* InSession

    const state = yield* SubscriptionRef.get(connection)
    expect(state).toEqual(
      RemoteSession.RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
    )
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

      const maybeInterval = yield* MetricsPoller.use((poller) =>
        poller.pollInterval.pipe(
          Stream.filter(Duration.equals(Duration.millis(200))),
          Stream.runHead,
          Effect.timeout("5 seconds"),
        ),
      )

      const severedAt = yield* lastSeenAt(before)
      const reconnectedAt = yield* lastSeenAt(after)

      expect([...before, ...after]).toEqual([
        RemoteSession.RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
        RemoteSession.RemoteConnection.Reconnecting({
          reason: RemoteSession.Disconnect.ResyncRequired(),
          attempt: 1,
        }),
        RemoteSession.RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
      ])
      expect(reconnectedAt - severedAt).toBeLessThan(
        Duration.toMillis(RemoteSession.RemoteTimings.defaultValue().reconnect),
      )
      expect(maybeInterval).toEqual(Option.some(Duration.millis(200)))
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
        RemoteSession.RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
        RemoteSession.RemoteConnection.Reconnecting({ reason: RemoteSession.Disconnect.Stalled(), attempt: 1 }),
        RemoteSession.RemoteConnection.Connected({ instanceId: endpoint.id, version: endpoint.version }),
      ])
    }),
)
