import { expect } from "bun:test"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as TestHost from "effect/ui/testing/TestHost"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { ClientsPane } from "@efftui/clients/views/list/ClientsPane.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import { OutcomeUnknown, debugAuthorityWithoutDependenciesLayer } from "@efftui/debugger/DebugAuthority.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { HeartbeatInterval } from "@efftui/server/events.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { isSessionRequestFailed } from "@efftui/session/error.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { remoteOverSession } from "@efftui/testing/remote-session.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

import * as RemoteSession from "./RemoteSession.ts"
import { remoteServices } from "./layer.ts"

const isOutcomeUnknown = Schema.is(OutcomeUnknown)

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer, TestComponent.componentHost))

const quick = {
  ...RemoteSession.RemoteTimings.defaultValue(),
  request: Duration.millis(200),
  reconnect: Duration.millis(100),
}

const server = Effect.gen(function* () {
  const parentScope = yield* Effect.scope
  const scope = yield* Scope.fork(parentScope)

  const stateHome = yield* Config.String("XDG_STATE_HOME")

  const context = yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome })).pipe(
    Scope.provide(scope),
    Effect.provideService(HeartbeatInterval, Duration.millis(25)),
  )

  return { scope, context, endpoint: Context.get(context, SessionEndpoint), spans: Context.get(context, SpanStore) }
})

const remote = (endpoint: SessionEndpoint["Service"], http = FetchHttpClient.layer) =>
  remoteServices({ endpoint }).pipe(
    Layer.provide(http),
    Layer.provide(Layer.succeed(RemoteSession.RemoteTimings, quick)),
  )

const lost = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description: "lost response" }),
  })

const failure = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.match(exit, {
    onSuccess: () => Option.none<E>(),
    onFailure: Cause.findErrorOption,
  })

it.live("a failed span fetch retains its obligation while heartbeats continue", () =>
  Effect.gen(function* () {
    const session = yield* server
    const requests = yield* Ref.make(0)
    const failed = yield* Deferred.make<void>()

    const http = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.useSync((client) =>
        client.pipe(
          HttpClient.transform((effect, request) =>
            request.url.endsWith("/api/span-tree")
              ? Ref.updateAndGet(requests, (n) => n + 1).pipe(
                  Effect.flatMap((n) =>
                    n === 2 ? Deferred.succeed(failed, undefined).pipe(Effect.andThen(lost(request))) : effect,
                  ),
                )
              : effect,
          ),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))

    const context = yield* Layer.build(remote(session.endpoint, http))

    yield* session.spans.ingest(
      TracerFixtures.reported(
        TracerFixtures.span({ spanId: "only", traceId: "only", name: "only", status: TracerFixtures.startedAt("1") }),
      ),
    )
    yield* Deferred.await(failed)

    const maybeTree = yield* SpanStore.use((store) =>
      store.changes.pipe(
        Stream.filter((current) => current.roots.includes("only")),
        Stream.runHead,
      ),
    ).pipe(Effect.provideContext(context))

    const requestCount = yield* Ref.get(requests)
    const connection = yield* SubscriptionRef.get(Context.get(context, RemoteSession.RemoteSession).connection)
    expect(Option.isSome(maybeTree)).toBe(true)
    expect(requestCount).toBe(3)
    expect(RemoteSession.RemoteConnection.$is("Connected")(connection)).toBe(true)
  }),
)

it.live("closing the remote scope interrupts its pending span retry", () =>
  Effect.gen(function* () {
    const session = yield* server
    const requests = yield* Ref.make(0)
    const fetches = yield* Queue.unbounded<number>()

    const http = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.useSync((client) =>
        client.pipe(
          HttpClient.transform((effect, request) =>
            request.url.endsWith("/api/span-tree")
              ? Effect.gen(function* () {
                  const count = yield* Ref.updateAndGet(requests, (n) => n + 1)

                  yield* Queue.offer(fetches, count)

                  return yield* count > 1 ? lost(request) : effect
                })
              : effect,
          ),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))

    const parentScope = yield* Effect.scope
    const scope = yield* Scope.fork(parentScope)
    yield* Layer.build(remote(session.endpoint, http)).pipe(Scope.provide(scope))
    yield* session.spans.ingest(
      TracerFixtures.reported(
        TracerFixtures.span({ spanId: "only", traceId: "only", name: "only", status: TracerFixtures.startedAt("1") }),
      ),
    )
    yield* Queue.takeN(fetches, 2)
    yield* Scope.close(scope, Exit.void)
    yield* Queue.clear(fetches)

    const maybeRetry = yield* Queue.take(fetches).pipe(Effect.timeoutOption("300 millis"))
    expect(Option.isNone(maybeRetry)).toBe(true)
  }),
)

it.live("a closed session fails reads and writes with a typed outcome and leaves reconnect observable", () =>
  Effect.gen(function* () {
    const session = yield* server

    const context = yield* remote(session.endpoint).pipe(
      Layer.provideMerge(CommandRequests.commandRequestsLayer),
      Layer.build,
    )

    const writes = Context.get(context, SessionWrites)
    yield* Scope.close(session.scope, Exit.void)

    for (const operation of [Effect.asVoid(writes.current), Effect.asVoid(writes.toggleServer(tuiConsumer))]) {
      const exit = yield* Effect.exit(operation)
      const maybeFailure = failure(exit)
      expect(Option.isSome(maybeFailure) && isSessionRequestFailed(maybeFailure.value)).toBe(true)
    }

    const maybeState = yield* SubscriptionRef.changes(
      Context.get(context, RemoteSession.RemoteSession).connection,
    ).pipe(Stream.filter(RemoteSession.RemoteConnection.$is("Reconnecting")), Stream.runHead)

    expect(Option.isSome(maybeState)).toBe(true)

    const pane = yield* TestHost.mount(ClientsPane, { focus: "main", active: true }).pipe(
      Effect.provideContext(context),
    )

    yield* TestComponent.press("server.toggle")
    yield* TestComponent.reach(pane, (model) => model.writes === 0)
    const notice = yield* Context.get(context, CommandRequests.CommandRequests).next
    expect(CommandRequests.CommandRequest.guards.Failed(notice)).toBe(true)
  }),
)

for (const fault of ["Refused", "TimedOut"] as const) {
  it.live(`a request ${fault} remains a typed failure`, () =>
    Effect.gen(function* () {
      const session = yield* server

      const http = Layer.effect(
        HttpClient.HttpClient,
        HttpClient.HttpClient.useSync((client) =>
          client.pipe(
            HttpClient.transform((effect, request) => {
              if (!request.url.endsWith("/api/session")) {
                return effect
              }

              if (fault === "TimedOut") {
                return Effect.never
              }

              return client.execute(HttpClientRequest.basicAuth(request, "efftui", "wrong"))
            }),
          ),
        ),
      ).pipe(Layer.provide(FetchHttpClient.layer))

      const context = yield* Layer.build(remote(session.endpoint, http))
      const exit = yield* Effect.exit(Context.get(context, SessionWrites).current)
      const maybeFailure = failure(exit)

      expect(
        Option.isSome(maybeFailure) && isSessionRequestFailed(maybeFailure.value) && maybeFailure.value.reason,
      ).toBe(fault)
    }),
  )
}

class PauseCommands extends Context.Service<PauseCommands, Queue.Queue<void>>()(
  "@markvella/efftui/remote/faults.test/PauseCommands",
) {}

const current = Layer.effectContext(
  Effect.gen(function* () {
    const pauses = yield* Queue.unbounded<void>()

    return Context.make(PauseCommands, pauses).pipe(
      Context.add(
        CurrentSession,
        CurrentSession.of({
          attach: Effect.fn("CurrentSession.attach")(() =>
            Effect.succeed({
              ...checkoutSession,
              pause: Queue.offer(pauses, undefined).pipe(Effect.andThen(Effect.never)),
            }),
          ),
          detach: Effect.void,
        }),
      ),
    )
  }),
)

const hangingAuthority = debugAuthorityWithoutDependenciesLayer.pipe(Layer.provide([current, BunCrypto.layer]))

const commands = testEffect(
  remoteOverSession({}, hangingAuthority, { timings: { ...quick, command: Duration.millis(50) } }).pipe(
    Layer.provideMerge(current),
  ),
)

commands.live("an unanswered debugger mutation is OutcomeUnknown and is never retried", () =>
  Effect.gen(function* () {
    const control = yield* DebugControl
    const pauses = yield* PauseCommands
    const attached = yield* control.attach(checkoutUrl)
    const exit = yield* Effect.exit(control.pause(attached.attachmentGeneration))
    const maybeFailure = failure(exit)

    expect(Option.isSome(maybeFailure) && isOutcomeUnknown(maybeFailure.value)).toBe(true)

    yield* Queue.take(pauses)
    const maybeRetry = yield* Queue.take(pauses).pipe(Effect.timeoutOption("200 millis"))
    expect(Option.isNone(maybeRetry)).toBe(true)
  }),
)
