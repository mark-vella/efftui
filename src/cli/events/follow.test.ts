import { expect } from "bun:test"
import * as Array from "effect/Array"
import type * as Cause from "effect/Cause"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Queue from "effect/Queue"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { NoSession } from "@efftui/cli/errors.ts"
import { SessionConfig, SessionSettings } from "@efftui/config/SessionConfig.ts"
import { InstanceId } from "@efftui/server/Api.ts"
import { HeartbeatInterval, EventSubscriberCapacity } from "@efftui/server/events.ts"
import { Pid, SessionRecord } from "@efftui/server/record.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { inSession } from "@efftui/testing/session-api.ts"

import * as Follow from "./follow.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const port = 34_437

const quick: Follow.FollowTimings = {
  connect: Duration.millis(300),
  stall: Duration.millis(300),
  reconnect: Duration.millis(100),
}

const defaultSettings = Layer.effect(
  SessionConfig,
  Function.pipe(
    {},
    Schema.decodeEffect(SessionSettings),
    Effect.map((settings) => SessionConfig.of({ settings, problem: Option.none() })),
    Effect.orDie,
  ),
)

const resolvedIn = (environment: Record<string, string>) =>
  Follow.followedSession({ port: Option.some(port), session: Option.none(), adopt: false }).pipe(
    Effect.provide([defaultSettings, ConfigProvider.layer(ConfigProvider.fromUnknown(environment))]),
  )

const following = Effect.fnUntraced(function* <R>(
  session: Effect.Effect<SessionRecord, NoSession, R>,
  timings: Follow.FollowTimings = quick,
) {
  const queue = yield* Queue.unbounded<Follow.Followed, NoSession | Cause.Done>()

  yield* Follow.followEvents({ session, topics: Option.none() }).pipe(
    Stream.provideService(Follow.FollowTimings, timings),
    Stream.provide(FetchHttpClient.layer),
    Stream.runIntoQueue(queue),
    Effect.forkScoped,
  )

  const next = Queue.take(queue)

  const nextEvent = next.pipe(
    Effect.flatMap(
      Follow.Followed.$match({
        Received: (received) => Effect.succeed(received.event),
        Reconnecting: () => Effect.die("expected an event, got a reconnect"),
      }),
    ),
  )

  const nextReconnect = next.pipe(
    Effect.flatMap(
      Follow.Followed.$match({
        Received: () => Effect.die("expected a reconnect, got an event"),
        Reconnecting: (reconnecting) => Effect.succeed(reconnecting),
      }),
    ),
  )

  const nextEventAfterRetries = next.pipe(
    Effect.repeat({ until: Follow.Followed.$is("Received") }),
    Effect.map((received) => received.event),
  )

  return { nextEvent, nextEventAfterRetries, nextReconnect, done: Queue.await(queue) }
})

const throwawayState = FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped({ prefix: "efftui-follow-" })).pipe(
  Effect.map((home) => ({ XDG_STATE_HOME: home })),
)

it.live("follows the session's snapshot and then its changes", () =>
  Effect.gen(function* () {
    const environment = yield* throwawayState

    yield* inSession(
      Effect.gen(function* () {
        const writes = yield* SessionWrites
        const { nextEvent } = yield* following(resolvedIn(environment))

        const snapshot = yield* nextEvent
        expect(snapshot).toMatchObject({ type: "session.snapshot", seq: 0 })

        yield* writes.setPolling(tuiConsumer, { interval: Option.some(Duration.millis(250)), paused: Option.none() })

        const updated = yield* nextEvent
        expect(updated).toMatchObject({ type: "polling.updated", seq: 1, polling: { intervalMillis: 250 } })
      }),
      { environment },
    )
  }),
)

it.live("keeps a connection whose heartbeats arrive within the stall bound", () =>
  Effect.gen(function* () {
    const environment = yield* throwawayState

    yield* inSession(
      Effect.gen(function* () {
        const { nextEvent } = yield* following(resolvedIn(environment))

        const events = yield* Effect.replicateEffect(nextEvent, 6)

        expect(Array.map(events, (event) => event.seq)).toEqual([0, 1, 2, 3, 4, 5])
        expect(Array.map(events, (event) => event.type)).toEqual([
          "session.snapshot",
          "heartbeat",
          "heartbeat",
          "heartbeat",
          "heartbeat",
          "heartbeat",
        ])
      }),
      { environment },
    ).pipe(Effect.provideService(HeartbeatInterval, Duration.millis(100)))
  }),
)

it.live("drops a connection that sends nothing for the stall bound and reconnects after the delay", () =>
  Effect.gen(function* () {
    const environment = yield* throwawayState

    yield* inSession(
      Effect.gen(function* () {
        const { nextEvent, nextReconnect } = yield* following(resolvedIn(environment))

        yield* nextEvent

        const reconnecting = yield* nextReconnect
        expect(reconnecting).toEqual(
          Follow.Followed.Reconnecting({ reason: Follow.Disconnect.Stalled(), delay: quick.reconnect }),
        )
        const snapshot = yield* nextEvent
        expect(snapshot).toMatchObject({ type: "session.snapshot", seq: 0 })
      }),
      { environment },
    ).pipe(Effect.provideService(HeartbeatInterval, Duration.hours(1)))
  }),
)

it.live("comment and fragmented-event bytes keep the response alive, then byte silence stalls it", () =>
  Effect.gen(function* () {
    const bytes = yield* Queue.unbounded<Uint8Array>()

    const peer = yield* Effect.acquireRelease(
      Effect.sync(() =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch: () =>
            new Response(Stream.fromQueue(bytes).pipe(Stream.toReadableStream), {
              headers: { "content-type": "text/event-stream" },
            }),
        }),
      ),
      (server) => Effect.promise(() => server.stop(true)),
    )

    const send = (text: string) => Queue.offer(bytes, new TextEncoder().encode(text))

    const record = SessionRecord.make({
      id: InstanceId.make("peer"),
      version: "0.0.0",
      pid: Pid.make(process.pid),
      cwd: ".",
      port,
      apiUrl: `http://127.0.0.1:${String(peer.port)}`,
      devtoolsUrl: `ws://localhost:${port}`,
      password: Redacted.make("unused"),
      log: "unused",
    })

    const { nextEvent, nextReconnect } = yield* following(Effect.succeed(record))

    yield* send('data: {"type":"heartbeat","instanceId":"peer","seq":0}\n\n')
    const first = yield* nextEvent
    expect(first).toMatchObject({ type: "heartbeat", seq: 0 })

    for (const text of [
      ": comment\n\n",
      ": comment\n\n",
      ": comment\n\n",
      ": comment\n\n",
      'data: {"type":',
      '"heartbeat",',
      '"instanceId":',
      '"peer",',
      '"seq":1}',
      "\n\n",
    ]) {
      yield* send(text).pipe(Effect.delay("100 millis"))
    }

    const second = yield* nextEvent
    expect(second).toMatchObject({ type: "heartbeat", seq: 1 })
    const reconnecting = yield* nextReconnect
    expect(reconnecting).toEqual(
      Follow.Followed.Reconnecting({ reason: Follow.Disconnect.Stalled(), delay: quick.reconnect }),
    )
  }),
)

it.live("reconnects at once for a fresh snapshot after resync.required", () =>
  Effect.gen(function* () {
    const environment = yield* throwawayState

    yield* inSession(
      Effect.gen(function* () {
        const writes = yield* SessionWrites
        const reconnectsAfterWrites = yield* Latch.make(true)

        const { nextEvent, nextReconnect } = yield* following(reconnectsAfterWrites.whenOpen(resolvedIn(environment)), {
          ...quick,
          stall: Duration.seconds(5),
        })

        yield* nextEvent
        yield* reconnectsAfterWrites.close

        yield* Effect.forEach(
          Array.range(1, 200),
          (millis) =>
            writes.setPolling(tuiConsumer, { interval: Option.some(Duration.millis(millis)), paused: Option.none() }),
          { concurrency: 1, discard: true },
        )

        yield* reconnectsAfterWrites.open

        const resync = yield* nextEvent.pipe(Effect.repeat({ until: (event) => event.type === "resync.required" }))

        expect(resync).toMatchObject({ type: "resync.required", capacity: 2 })
        const reconnecting = yield* nextReconnect
        expect(reconnecting).toEqual(
          Follow.Followed.Reconnecting({ reason: Follow.Disconnect.ResyncRequired(), delay: Duration.zero }),
        )
        const snapshot = yield* nextEvent
        expect(snapshot).toMatchObject({ type: "session.snapshot", seq: 0, polling: { intervalMillis: 200 } })
      }),
      { environment },
    ).pipe(Effect.provideService(EventSubscriberCapacity, 2))
  }),
)

it.live("keeps retrying after the session it followed goes away", () =>
  Effect.gen(function* () {
    const environment = yield* throwawayState
    const outlivesSession = yield* Effect.scope

    const { nextEventAfterRetries, nextReconnect } = yield* inSession(
      Effect.gen(function* () {
        const reader = yield* following(resolvedIn(environment)).pipe(
          Effect.provideService(Scope.Scope, outlivesSession),
        )

        yield* reader.nextEvent

        return reader
      }),
      { environment },
    )

    const ended = yield* nextReconnect
    expect(ended).toEqual(Follow.Followed.Reconnecting({ reason: Follow.Disconnect.Ended(), delay: quick.reconnect }))
    const unregistered = yield* nextReconnect
    expect(unregistered).toEqual(
      Follow.Followed.Reconnecting({
        reason: Follow.Disconnect.NoSession({ port, record: "Missing" }),
        delay: quick.reconnect,
      }),
    )

    yield* inSession(
      Effect.gen(function* () {
        const snapshot = yield* nextEventAfterRetries
        expect(snapshot).toMatchObject({ type: "session.snapshot", seq: 0 })
      }),
      { environment },
    )
  }),
)

it.live("fails with NoSession when no session is registered before the first event", () =>
  Effect.gen(function* () {
    const environment = yield* throwawayState
    const { done } = yield* following(resolvedIn(environment))

    const failure = yield* Effect.flip(done)

    expect(failure).toBeInstanceOf(NoSession)
    expect(failure).toMatchObject({ port, record: "Missing" })
  }),
)

it.live("drops a connection that does not answer within the connect bound", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const home = yield* throwawayState.pipe(Effect.map((environment) => environment.XDG_STATE_HOME))

    const silent = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => undefined } })),
      (listener) => Effect.sync(() => listener.stop(true)),
    )

    const { nextReconnect } = yield* following(
      Effect.succeed(
        SessionRecord.make({
          id: InstanceId.make("silent"),
          version: "0.0.0",
          pid: Pid.make(process.pid),
          cwd: home,
          port,
          apiUrl: `http://127.0.0.1:${silent.port}`,
          devtoolsUrl: `ws://localhost:${port}`,
          password: Redacted.make("unused"),
          log: path.join(home, "serve.log"),
        }),
      ),
    )

    const reconnecting = yield* nextReconnect
    expect(reconnecting).toEqual(
      Follow.Followed.Reconnecting({ reason: Follow.Disconnect.ConnectTimedOut(), delay: quick.reconnect }),
    )
  }),
)
