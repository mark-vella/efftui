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

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { clientsMachine } from "@efftui/clients/views/list/machine.ts"
import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import { OutcomeUnknown, debugAuthorityWithoutDependenciesLayer } from "@efftui/debugger/DebugAuthority.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { HeartbeatInterval } from "@efftui/server/events.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { isSessionRequestFailed } from "@efftui/session/error.ts"
import { checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { remoteOverSession } from "@efftui/testing/remote-session.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { reported, span, startedAt } from "@efftui/tracer/fixtures.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import { RemoteConnection, RemoteSession, RemoteTimings } from "./RemoteSession.ts"
import { remoteServices } from "./layer.ts"

const isOutcomeUnknown = Schema.is(OutcomeUnknown)

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const quick = { ...RemoteTimings.defaultValue(), request: Duration.millis(200), reconnect: Duration.millis(100) }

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
  remoteServices({ endpoint }).pipe(Layer.provide(http), Layer.provide(Layer.succeed(RemoteTimings, quick)))

const lost = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, description: "lost response" }),
    }),
  )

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
      reported(span({ spanId: "only", traceId: "only", name: "only", status: startedAt("1") })),
    )
    yield* Deferred.await(failed)

    const tree = yield* SpanStore.use((store) =>
      store.changes.pipe(
        Stream.filter((current) => current.roots.includes("only")),
        Stream.runHead,
      ),
    ).pipe(Effect.provideContext(context))

    const requestCount = yield* Ref.get(requests)
    const connection = yield* SubscriptionRef.get(Context.get(context, RemoteSession).connection)
    expect(Option.isSome(tree)).toBe(true)
    expect(requestCount).toBe(3)
    expect(RemoteConnection.$is("Connected")(connection)).toBe(true)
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
              ? Ref.updateAndGet(requests, (n) => n + 1).pipe(
                  Effect.tap((n) => Queue.offer(fetches, n)),
                  Effect.flatMap((n) => (n > 1 ? lost(request) : effect)),
                )
              : effect,
          ),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))

    const parentScope = yield* Effect.scope
    const scope = yield* Scope.fork(parentScope)
    yield* Layer.build(remote(session.endpoint, http)).pipe(Scope.provide(scope))
    yield* session.spans.ingest(
      reported(span({ spanId: "only", traceId: "only", name: "only", status: startedAt("1") })),
    )
    yield* Queue.takeN(fetches, 2)
    yield* Scope.close(scope, Exit.void)
    yield* Queue.clear(fetches)

    const retried = yield* Queue.take(fetches).pipe(Effect.timeoutOption("300 millis"))
    expect(Option.isNone(retried)).toBe(true)
  }),
)

it.live("a closed session fails reads and writes with a typed outcome and leaves reconnect observable", () =>
  Effect.gen(function* () {
    const session = yield* server
    const context = yield* Layer.build(remote(session.endpoint).pipe(Layer.provideMerge(commandRequestsLayer)))
    const writes = Context.get(context, SessionWrites)
    yield* Scope.close(session.scope, Exit.void)

    for (const operation of [Effect.asVoid(writes.current), Effect.asVoid(writes.toggleServer(tuiConsumer))]) {
      const exit = yield* Effect.exit(operation)
      const result = failure(exit)
      expect(Option.isSome(result) && isSessionRequestFailed(result.value)).toBe(true)
    }

    const state = yield* SubscriptionRef.changes(Context.get(context, RemoteSession).connection).pipe(
      Stream.filter(RemoteConnection.$is("Reconnecting")),
      Stream.runHead,
    )

    expect(Option.isSome(state)).toBe(true)

    const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provideContext(context))
    yield* send(actor, { type: "SERVER.TOGGLE" })
    const notice = yield* Context.get(context, CommandRequests).next
    expect(CommandRequest.guards.Failed(notice)).toBe(true)
    yield* waitFor(actor, (snapshot) => snapshot.matches("idle"))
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
      const result = failure(exit)

      expect(Option.isSome(result) && isSessionRequestFailed(result.value) && result.value.reason).toBe(fault)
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
    const result = failure(exit)

    expect(Option.isSome(result) && isOutcomeUnknown(result.value)).toBe(true)

    yield* Queue.take(pauses)
    const retried = yield* Queue.take(pauses).pipe(Effect.timeoutOption("200 millis"))
    expect(Option.isNone(retried)).toBe(true)
  }),
)
