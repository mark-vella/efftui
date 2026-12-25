import { expect } from "bun:test"
import * as Array from "effect/Array"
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
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import type * as HttpClientResponse from "effect/http/HttpClientResponse"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import * as DebugMachine from "@efftui/debug/session-machine.ts"
import { ForeignClaim } from "@efftui/debug/session.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { ConsumerHeader, LeaseHeader } from "@efftui/server/DebuggerApi.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import * as RemoteSession from "./RemoteSession.ts"
import { remoteServices } from "./layer.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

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

const sessionWithGrace = Effect.fnUntraced(function* (grace: Duration.Duration) {
  const stateHome = yield* Config.String("XDG_STATE_HOME")

  const context = yield* Layer.build(
    SessionApi.sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }, undefined, authority),
  ).pipe(
    Effect.provideService(DebugAuthority.TuiReconnectGrace, grace),
    Effect.provideService(DebugAuthority.TuiInitialBindingTimeout, grace),
  )

  const endpoint = Context.get(context, SessionEndpoint)
  const changes = yield* Queue.unbounded<DebuggerDomain.DebuggerChange>()

  yield* Context.get(context, DebugAuthority.DebugAuthority).changes.pipe(
    Stream.runForEach((update) => Queue.offer(changes, update.change)),
    Effect.forkScoped,
  )

  return { endpoint, authority: Context.get(context, DebugAuthority.DebugAuthority), changes }
})

type Transport = {
  readonly severed: Ref.Ref<boolean>
  readonly carried: Deferred.Deferred<void>
  readonly layer: Layer.Layer<HttpClient.HttpClient>
}

const transport = Effect.gen(function* () {
  const severed = yield* Ref.make(false)
  const carried = yield* Deferred.make<void>()

  const layer = Layer.effect(
    HttpClient.HttpClient,
    HttpClient.HttpClient.useSync((client) =>
      client.pipe(
        HttpClient.transform((effect, outgoing) =>
          Ref.get(severed).pipe(
            Effect.flatMap((cut) =>
              cut
                ? new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request: outgoing, description: "connection lost" }),
                  })
                : effect.pipe(
                    Effect.tap(() =>
                      outgoing.url.endsWith("/api/events") && outgoing.headers[LeaseHeader] !== undefined
                        ? Deferred.succeed(carried, undefined)
                        : Effect.void,
                    ),
                  ),
            ),
          ),
        ),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

  return { severed, carried, layer } satisfies Transport
})

const remoteIn = (
  scope: Scope.Scope,
  {
    endpoint,
    http,
    timings = {},
  }: {
    readonly endpoint: SessionEndpoint["Service"]
    readonly http: Transport
    readonly timings?: Partial<RemoteSession.RemoteTimings> | undefined
  },
) =>
  remoteServices({ endpoint }).pipe(
    Layer.provide(http.layer),
    Layer.provide(
      Layer.succeed(RemoteSession.RemoteTimings, { ...RemoteSession.RemoteTimings.defaultValue(), ...timings }),
    ),
    Layer.build,
    Scope.provide(scope),
  )

const attached = (remote: Context.Context<DebugControl>) =>
  Context.get(remote, DebugControl).attach(checkoutUrl).pipe(Effect.orDie)

const ended = (changes: Queue.Queue<DebuggerDomain.DebuggerChange>) =>
  Stream.fromQueue(changes).pipe(
    Stream.filter(DebuggerDomain.DebuggerChange.guards.Detached),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout(Duration.seconds(5)),
    Effect.orDie,
  )

const unheldWithin = (session: DebugAuthority.DebugAuthority["Service"], window: Duration.Duration) =>
  session.changes.pipe(
    Stream.map((update) => update.status),
    Stream.filter(
      (status) => Option.isNone(status.controller) && DebuggerDomain.DebuggerState.guards.Detached(status.state),
    ),
    Stream.runHead,
    Effect.timeout(window),
    Effect.flatMap(Effect.fromOption),
  )

it.live("the TUI's lease survives event stream reconnects inside the grace", () =>
  Effect.gen(function* () {
    const session = yield* sessionWithGrace(Duration.seconds(1))
    const http = yield* transport
    const scope = yield* Effect.scope

    const remote = yield* remoteIn(scope, {
      endpoint: session.endpoint,
      http,
      timings: {
        stall: Duration.millis(200),
        reconnect: Duration.millis(100),
      },
    })

    yield* attached(remote)

    const reconnects = yield* SubscriptionRef.changes(Context.get(remote, RemoteSession.RemoteSession).connection).pipe(
      Stream.filter(RemoteSession.RemoteConnection.$is("Reconnecting")),
      Stream.take(6),
      Stream.runCount,
      Effect.timeout(Duration.seconds(5)),
    )

    const status = yield* session.authority.status

    const changes = yield* Queue.takeAll(session.changes)
    expect(reconnects).toBe(6)
    expect(Option.map(status.controller, (controller) => controller.consumer)).toEqual(Option.some(tuiConsumer))
    expect(DebuggerDomain.DebuggerState.guards.Running(status.state)).toBe(true)
    expect(Array.filter(changes, DebuggerDomain.DebuggerChange.guards.Detached)).toEqual([])
  }),
)

it.live("a connection lost for longer than the grace ends the TUI's lease and detaches", () =>
  Effect.gen(function* () {
    const grace = Duration.millis(300)
    const session = yield* sessionWithGrace(grace)
    const http = yield* transport
    const scope = yield* Effect.scope

    const remote = yield* remoteIn(scope, {
      endpoint: session.endpoint,
      http,
      timings: {
        stall: Duration.millis(200),
        reconnect: Duration.seconds(2),
      },
    })

    yield* attached(remote)

    const change = yield* ended(session.changes)
    expect(change).toEqual(
      DebuggerDomain.DebuggerChange.cases.Detached.make({
        holder: tuiConsumer,
        reason: DebuggerDomain.DetachReason.cases.HolderDisconnected.make({ grace }),
      }),
    )
    const { controller: maybeController } = yield* session.authority.status
    expect(maybeController).toEqual(Option.none())
  }),
)

const attachedThroughTui = Effect.fnUntraced(function* (
  remote: Context.Context<DebugControl | DebugAuthority.DebugAuthority>,
) {
  const actor = yield* createEffectActor(DebugMachine.sessionMachine).pipe(
    Effect.provide(remote),
    Effect.provide(commandRequestsLayer),
  )

  yield* send(actor, { type: "ATTACH.EDIT", draft: checkoutUrl.href })
  yield* send(actor, { type: "ATTACH.SUBMIT" })
  yield* waitFor(
    actor,
    (snapshot) =>
      snapshot.matches("ready") && DebuggerDomain.DebuggerState.guards.Running(snapshot.context.status.state),
  )

  return actor
})

it.live("a lease the TUI lost while its event stream was down makes a later lease under its label a claim", () =>
  Effect.gen(function* () {
    const session = yield* sessionWithGrace(Duration.millis(300))
    const http = yield* transport
    const scope = yield* Effect.scope

    const remote = yield* remoteIn(scope, {
      endpoint: session.endpoint,
      http,
      timings: {
        stall: Duration.millis(200),
        reconnect: Duration.seconds(2),
      },
    })

    const actor = yield* attachedThroughTui(remote)

    yield* ended(session.changes)
    yield* waitFor(actor, (snapshot) => Option.isNone(snapshot.context.status.controller), { timeout: "5 seconds" })
    yield* session.authority.acquire(tuiConsumer)

    const leased = yield* waitFor(actor, (snapshot) => Option.isSome(snapshot.context.status.controller), {
      timeout: "5 seconds",
    })

    expect(DebugMachine.foreignClaims(leased)).toEqual([ForeignClaim.Lease({ claimant: tuiConsumer, ownLabel: true })])
  }),
)

it.live("a lease that outlives the TUI's event stream reconnect stays the TUI's own", () =>
  Effect.gen(function* () {
    const session = yield* sessionWithGrace(Duration.seconds(2))
    const http = yield* transport
    const scope = yield* Effect.scope

    const remote = yield* remoteIn(scope, {
      endpoint: session.endpoint,
      http,
      timings: {
        stall: Duration.millis(200),
        reconnect: Duration.millis(100),
      },
    })

    const actor = yield* attachedThroughTui(remote)

    yield* Ref.set(http.severed, true)
    yield* SubscriptionRef.changes(Context.get(remote, RemoteSession.RemoteSession).connection).pipe(
      Stream.filter(
        (connection) => RemoteSession.RemoteConnection.$is("Reconnecting")(connection) && connection.attempt > 1,
      ),
      Stream.runHead,
      Effect.timeout(Duration.seconds(5)),
    )
    yield* session.authority.setAgentControl({ enabled: true, by: { kind: "agent", name: "probe" } })
    yield* Ref.set(http.severed, false)

    const reconnected = yield* waitFor(actor, (snapshot) => snapshot.context.status.agentControl, {
      timeout: "5 seconds",
    })

    expect(Option.map(reconnected.context.status.controller, (controller) => controller.consumer)).toEqual(
      Option.some(tuiConsumer),
    )
    expect(DebugMachine.foreignClaims(reconnected)).toEqual([])
  }),
)

it.live("the event stream carries the lease the TUI attaches with, so a crash after attaching ends it", () =>
  Effect.gen(function* () {
    const grace = Duration.millis(300)
    const session = yield* sessionWithGrace(grace)
    const http = yield* transport
    const scope = yield* Effect.scope
    const remoteScope = yield* Scope.fork(scope)
    const remote = yield* remoteIn(remoteScope, { endpoint: session.endpoint, http })

    yield* attached(remote)
    yield* Deferred.await(http.carried).pipe(Effect.timeout(Duration.seconds(5)))
    yield* Ref.set(http.severed, true)
    yield* Scope.close(remoteScope, Exit.void)

    const change = yield* ended(session.changes)
    expect(change).toEqual(
      DebuggerDomain.DebuggerChange.cases.Detached.make({
        holder: tuiConsumer,
        reason: DebuggerDomain.DetachReason.cases.HolderDisconnected.make({ grace }),
      }),
    )
  }),
)

it.live("a crash while the leased event stream is still opening ends the lease", () =>
  Effect.gen(function* () {
    const grace = Duration.millis(300)
    const session = yield* sessionWithGrace(grace)
    const severed = yield* Ref.make(false)
    const opened = yield* Deferred.make<HttpClientResponse.HttpClientResponse>()

    const http = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.useSync((client) =>
        HttpClient.transform(client, (effect, outgoing) =>
          Ref.get(severed).pipe(
            Effect.flatMap((cut) => {
              if (cut) {
                return new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request: outgoing }),
                })
              }

              if (outgoing.url.endsWith("/api/events") && outgoing.headers[LeaseHeader] !== undefined) {
                return effect.pipe(
                  Effect.flatMap((response) => Deferred.succeed(opened, response)),
                  Effect.andThen(Effect.never),
                )
              }

              return effect
            }),
          ),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))

    const parent = yield* Effect.scope
    const remoteScope = yield* Scope.fork(parent)

    const remote = yield* remoteServices({ endpoint: session.endpoint }).pipe(
      Layer.provide(http),
      Layer.build,
      Scope.provide(remoteScope),
    )

    yield* attached(remote)

    const heldUnread = yield* Deferred.await(opened).pipe(Effect.timeout(Duration.seconds(5)))

    yield* Ref.set(severed, true)
    yield* Scope.close(remoteScope, Exit.void)

    const detached = yield* ended(session.changes)

    expect(detached).toEqual(
      DebuggerDomain.DebuggerChange.cases.Detached.make({
        holder: tuiConsumer,
        reason: DebuggerDomain.DetachReason.cases.HolderDisconnected.make({ grace }),
      }),
    )
    // Effect's HTTP client aborts an unread response once it is garbage collected, which would hide the leak.
    expect(heldUnread.status).toBe(200)
  }),
)

it.live("quitting releases the TUI's lease at once, without waiting for the grace", () =>
  Effect.gen(function* () {
    const session = yield* sessionWithGrace(Duration.minutes(1))
    const http = yield* transport
    const scope = yield* Effect.scope
    const remoteScope = yield* Scope.fork(scope)
    const remote = yield* remoteIn(remoteScope, { endpoint: session.endpoint, http })

    yield* attached(remote)
    yield* Scope.close(remoteScope, Exit.void)

    const change = yield* ended(session.changes)
    expect(change).toEqual(
      DebuggerDomain.DebuggerChange.cases.Detached.make({
        holder: tuiConsumer,
        reason: DebuggerDomain.DetachReason.cases.HolderReleased.make({}),
      }),
    )
  }),
)

it.live("crash before the new lease stream reaches the session must end the holder", () =>
  Effect.gen(function* () {
    const grace = Duration.millis(200)
    const session = yield* sessionWithGrace(grace)
    const severed = yield* Ref.make(false)
    const rebinding = yield* Deferred.make<void>()

    const http = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.useSync((client) =>
        client.pipe(
          HttpClient.transform((effect, outgoing) =>
            Ref.get(severed).pipe(
              Effect.flatMap((cut) => {
                if (cut) {
                  return new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request: outgoing }),
                  })
                }

                if (outgoing.url.includes("/api/events") && outgoing.headers[LeaseHeader] !== undefined) {
                  return Deferred.succeed(rebinding, undefined).pipe(Effect.andThen(Effect.never))
                }

                return effect
              }),
            ),
          ),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))

    const parent = yield* Effect.scope
    const remoteScope = yield* Scope.fork(parent)

    const remote = yield* remoteServices({ endpoint: session.endpoint }).pipe(
      Layer.provide(http),
      Layer.build,
      Scope.provide(remoteScope),
    )

    yield* attached(remote)
    yield* Deferred.await(rebinding).pipe(Effect.timeout(Duration.seconds(3)))
    yield* Ref.set(severed, true)
    yield* Scope.close(remoteScope, Exit.void)
    const status = yield* unheldWithin(session.authority, Duration.millis(600))
    yield* Effect.log("Observed within three reconnect grace periods", status)
    expect(status.controller).toEqual(Option.none())
  }),
)

it.live("a lost successful attach reply must not leave an unbounded holder", () =>
  Effect.gen(function* () {
    const grace = Duration.millis(200)
    const session = yield* sessionWithGrace(grace)
    const delivered = yield* Deferred.make<void>()

    const http = Layer.effect(
      HttpClient.HttpClient,
      HttpClient.HttpClient.useSync((client) =>
        client.pipe(
          HttpClient.transform((effect, outgoing) =>
            outgoing.url.includes("/api/debugger/attach")
              ? effect.pipe(
                  Effect.tap(() => Deferred.succeed(delivered, undefined)),
                  Effect.andThen(Effect.never),
                )
              : effect,
          ),
        ),
      ),
    ).pipe(Layer.provide(FetchHttpClient.layer))

    const parent = yield* Effect.scope
    const remoteScope = yield* Scope.fork(parent)

    const remote = yield* remoteServices({ endpoint: session.endpoint }).pipe(
      Layer.provide(http),
      Layer.provide(
        Layer.succeed(RemoteSession.RemoteTimings, {
          ...RemoteSession.RemoteTimings.defaultValue(),
          command: Duration.millis(150),
        }),
      ),
      Layer.build,
      Scope.provide(remoteScope),
    )

    const failed = yield* Context.get(remote, DebugControl).attach(checkoutUrl).pipe(Effect.flip)
    yield* Deferred.await(delivered)
    yield* Effect.log("Attach failure", failed)
    yield* Scope.close(remoteScope, Exit.void)
    const status = yield* unheldWithin(session.authority, Duration.millis(600))
    yield* Effect.log("Observed within three reconnect grace periods", status)
    expect(status.controller).toEqual(Option.none())
  }),
)

for (const operation of ["acquire", "attach"] as const) {
  it.live(`a lost successful ${operation} reply expires the lease before first binding`, () =>
    Effect.gen(function* () {
      const grace = Duration.millis(200)
      const session = yield* sessionWithGrace(grace)

      const http = Layer.effect(
        HttpClient.HttpClient,
        HttpClient.HttpClient.useSync((client) =>
          HttpClient.transform(client, (effect, outgoing) =>
            effect.pipe(
              Effect.filterOrFail(
                () => !outgoing.url.endsWith(operation === "acquire" ? "/api/debugger/lease" : "/api/debugger/attach"),
                () =>
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({
                      request: outgoing,
                      description: "reply lost after commit",
                    }),
                  }),
              ),
            ),
          ),
        ),
      ).pipe(Layer.provide(FetchHttpClient.layer))

      const parent = yield* Effect.scope
      const scope = yield* Scope.fork(parent)

      const remote = yield* remoteServices({ endpoint: session.endpoint }).pipe(
        Layer.provide(http),
        Layer.build,
        Scope.provide(scope),
      )

      const remoteAuthority = Context.get(remote, DebugAuthority.DebugAuthority)

      const failure = yield* Effect.flip(
        operation === "acquire"
          ? remoteAuthority.acquire(tuiConsumer).pipe(Effect.asVoid)
          : remoteAuthority
              .attach({ consumer: tuiConsumer, lease: Option.none(), url: checkoutUrl })
              .pipe(Effect.asVoid),
      )

      const maybeHeldLease = yield* SubscriptionRef.get(Context.get(remote, RemoteSession.RemoteSession).lease)
      expect(failure).toMatchObject({ reason: "Unavailable" })
      const { controller: maybeController } = yield* session.authority.status
      expect(maybeController).toMatchObject({ value: { consumer: tuiConsumer } })
      expect(maybeHeldLease).toEqual(Option.none())
      yield* Scope.close(scope, Exit.void)

      const after = yield* unheldWithin(session.authority, Duration.millis(600))

      expect(after.controller).toEqual(Option.none())
      expect(after.state).toEqual(DebuggerDomain.DebuggerState.cases.Detached.make({}))
    }),
  )
}

it.live("the TUI's event stream names it to the session, so its own claims log no warning and another label's do", () =>
  Effect.gen(function* () {
    const session = yield* sessionWithGrace(Duration.seconds(10)).pipe(Effect.provide(SessionApi.sessionLog))
    const http = yield* transport
    const scope = yield* Effect.scope
    const remote = yield* remoteIn(scope, { endpoint: session.endpoint, http })

    yield* Context.get(remote, DebugControl).setAgentControl(true)
    yield* attached(remote)

    const own = yield* SessionApi.claimWarnings

    const other = yield* SessionApi.sessionCredentials.pipe(
      Effect.flatMap((credentials) =>
        SessionApi.request(
          "PUT",
          "/api/debugger/agent-control",
          { ...credentials, [ConsumerHeader]: "tui:efftui@1" },
          '{"enabled":false}',
        ),
      ),
      Effect.provideService(SessionEndpoint, session.endpoint),
    )

    const warnings = yield* SessionApi.claimWarnings
    expect(own).toEqual([])
    expect(other.status).toBe(204)
    expect(warnings).toEqual([
      'level=WARN message="A TUI claim from a consumer with no open event stream: agent control off" debugger.consumer=tui:efftui@1',
    ])
  }),
)
