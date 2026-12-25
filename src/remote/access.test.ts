import { expect } from "bun:test"
import type * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { FiberId } from "@efftui/debugger/EffectDebugger.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { SessionNotAdopted, SessionRequestFailed } from "@efftui/session/error.ts"
import { isWithin } from "@efftui/session/path.ts"
import { checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"

import { remoteServices } from "./layer.ts"

type Attempt = Effect.Effect<unknown, Cause.YieldableError>

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

it.live(
  "every remote write is refused locally outside the session directory, while reads and adopted writes work",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path

      const stateHome = yield* Config.String("XDG_STATE_HOME")

      const session = yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }))

      const endpoint = Context.get(session, SessionEndpoint)
      const sent = yield* Ref.make<ReadonlyArray<string>>([])

      const http = Layer.effect(
        HttpClient.HttpClient,
        HttpClient.HttpClient.useSync((client) =>
          HttpClient.transform(client, (effect, request) =>
            effect.pipe(
              Effect.tap(() => Ref.update(sent, (requests) => [...requests, `${request.method} ${request.url}`])),
            ),
          ),
        ),
      ).pipe(Layer.provide(FetchHttpClient.layer))

      const cwd = path.resolve("/outside-the-session")

      const access = (located: { readonly port: number; readonly cwd: string }) =>
        isWithin({ path, sessionCwd: located.cwd, directory: cwd })
          ? Option.none()
          : Option.some(SessionNotAdopted.make({ port: located.port, cwd, sessionCwd: located.cwd }))

      const remote = yield* Layer.build(remoteServices({ endpoint, access }).pipe(Layer.provide(http)))
      const writes = Context.get(remote, SessionWrites)
      const spans = Context.get(remote, SpanStore)
      const poller = Context.get(remote, MetricsPoller)
      const authority = Context.get(remote, DebugAuthority.DebugAuthority)
      const before = yield* Context.get(session, SessionWrites).current
      const maybeLease = Option.some(DebugAuthority.LeaseToken.make("foreign-lease"))
      const attachmentGeneration = DebugAuthority.AttachmentGeneration.make(1)
      const pauseGeneration = DebugAuthority.PauseGeneration.make(1)

      const attempts: ReadonlyArray<Attempt> = [
        writes.selectClient(tuiConsumer, ClientId.make(123)),
        writes.setPolling(tuiConsumer, { interval: Option.some(Duration.seconds(7)), paused: Option.none() }),
        writes.setPolling(tuiConsumer, { interval: Option.none(), paused: Option.some(true) }),
        writes.resetMetrics(tuiConsumer),
        writes.startServer(tuiConsumer),
        writes.stopServer(tuiConsumer),
        writes.toggleServer(tuiConsumer),
        writes.exportSession(tuiConsumer),
        spans.reset,
        poller.pause,
        poller.resume,
        authority.acquire(tuiConsumer),
        authority.renew(maybeLease),
        authority.release(maybeLease),
        authority.attach({ consumer: tuiConsumer, lease: Option.none(), url: checkoutUrl }),
        authority.detach(maybeLease),
        authority.pause({ lease: maybeLease, attachmentGeneration }),
        authority.resume({ lease: maybeLease, attachmentGeneration }),
        authority.interrupt({ lease: maybeLease, attachmentGeneration, pauseGeneration, fiberId: FiberId.make(1) }),
        authority.setPauseOnDefects({ lease: maybeLease, attachmentGeneration, enabled: true }),
        authority.setAgentControl({ enabled: true, by: tuiConsumer }),
      ]

      yield* Ref.set(sent, [])

      for (const attempt of attempts) {
        const failure = yield* attempt.pipe(Effect.asVoid, Effect.flip)

        expect(failure).toBeInstanceOf(SessionRequestFailed)
        expect(failure).toMatchObject({
          reason: SessionNotAdopted.make({ port: endpoint.port, cwd, sessionCwd: endpoint.cwd }),
        })
      }

      const sentRequests = yield* Ref.get(sent)
      const currentWrites = yield* Context.get(session, SessionWrites).current
      const after = yield* writes.current
      expect(sentRequests).toEqual([])
      expect(currentWrites).toEqual(before)
      expect(after).toEqual(before)

      const adopted = yield* Layer.build(remoteServices({ endpoint }).pipe(Layer.provide(FetchHttpClient.layer)))

      yield* Context.get(adopted, SessionWrites).setPolling(tuiConsumer, {
        interval: Option.some(Duration.seconds(7)),
        paused: Option.none(),
      })

      const maybePollInterval = yield* Stream.runHead(Context.get(session, MetricsPoller).pollInterval)
      expect(maybePollInterval).toEqual(Option.some(Duration.seconds(7)))
    }),
)

it.live("foreign-directory metrics refresh is an allowed read through the same tag", () =>
  Effect.gen(function* () {
    const stateHome = yield* Config.String("XDG_STATE_HOME")

    const session = yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }))

    const endpoint = Context.get(session, SessionEndpoint)

    const remote = yield* Layer.build(
      remoteServices({
        endpoint,
        access: (located) =>
          Option.some(SessionNotAdopted.make({ port: located.port, cwd: "/elsewhere", sessionCwd: located.cwd })),
      }).pipe(Layer.provide(FetchHttpClient.layer)),
    )

    const localClients = Context.get(session, DevToolsClients)
    yield* localClients.start(0)

    const listening = yield* localClients.status.pipe(
      Stream.filter(ServerStatus.$is("Listening")),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    )

    yield* connectMetricsApp(listening.port, [counter("read.allowed", 42)])

    const id = yield* localClients.clients.pipe(
      Stream.filter((view) => Option.isSome(view.active)),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
      Effect.flatMap((view) => Effect.fromOption(view.active)),
    )

    const local = yield* Context.get(session, MetricsPoller).refresh(id)
    expect(local).toMatchObject({ polled: { frame: { views: [{ id: "read.allowed", headline: "42" }] } } })
    const actual = yield* Context.get(remote, MetricsPoller).refresh(id)
    expect(actual).toMatchObject({ polled: { frame: { views: [{ id: "read.allowed", headline: "42" }] } } })
  }),
)
