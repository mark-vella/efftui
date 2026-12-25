import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type * as Sse from "effect/encoding/Sse"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"

import { printingNothing } from "@efftui/cli/agent.ts"
import { InvalidEventTopics } from "@efftui/cli/errors.ts"
import type { NoSession } from "@efftui/cli/errors.ts"
import { ensureTarget, findSession } from "@efftui/cli/resolve.ts"
import type { SessionTarget } from "@efftui/cli/resolve.ts"
import { Api, Authorization, EventTopics, SessionEvent } from "@efftui/server/Api.ts"
import type { EventTopic, OriginForbidden, UnauthorizedError } from "@efftui/server/Api.ts"
import { Username } from "@efftui/server/auth.ts"
import type { SessionRecord } from "@efftui/server/record.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"

export type FollowTimings = {
  /** How long a connection may take to answer with its response headers. */
  readonly connect: Duration.Duration
  /** How long a connection may go without response bytes, including SSE comments, before it is dropped. */
  readonly stall: Duration.Duration
  /** How long to wait before reconnecting, except after `resync.required`. */
  readonly reconnect: Duration.Duration
}

export const FollowTimings = Context.Reference<FollowTimings>("efftui/cli/FollowTimings", {
  defaultValue: () => ({ connect: Duration.seconds(2), stall: Duration.seconds(30), reconnect: Duration.seconds(1) }),
})

export type Disconnect = Data.TaggedEnum<{
  ResyncRequired: {}
  Ended: {}
  ConnectTimedOut: {}
  Stalled: {}
  NoSession: { readonly port: number; readonly record: NoSession["record"] }
  Failed: { readonly message: string }
}>

export const Disconnect = Data.taggedEnum<Disconnect>()

export type Followed = Data.TaggedEnum<{
  Received: { readonly event: SessionEvent }
  Reconnecting: { readonly reason: Disconnect; readonly delay: Duration.Duration }
}>

export const Followed = Data.taggedEnum<Followed>()

const describeDisconnect = Disconnect.$match({
  ResyncRequired: () => "event updates need a fresh session snapshot",
  Ended: () => "the session ended the stream",
  ConnectTimedOut: () => "the session did not answer in time",
  Stalled: () => "no event data or heartbeat arrived in time",
  NoSession: ({ port, record }) =>
    record === "Missing"
      ? `no session is registered on port ${port}`
      : `the session registered on port ${port} no longer answers`,
  Failed: ({ message }) => message,
})

const firstMessage = (cause: Cause.Cause<unknown>) =>
  cause.pipe(
    Cause.prettyErrors,
    Array.head,
    Option.match({
      onNone: () => "the connection failed",
      onSome: ({ message }) => message,
    }),
  )

type ConnectionFailure =
  | HttpClientError.HttpClientError
  | OriginForbidden
  | Schema.SchemaError
  | SessionRequestFailed
  | Sse.Retry
  | Sse.SseError
  | UnauthorizedError

const failed = (error: ConnectionFailure) =>
  HttpClientError.isHttpClientError(error) &&
  Predicate.isTagged("DecodeError")(error.reason) &&
  Predicate.isTagged("Stalled")(error.reason.cause)
    ? Disconnect.Stalled()
    : Disconnect.Failed({ message: error.pipe(Cause.fail, firstMessage) })

const connection = Effect.fnUntraced(function* (
  session: SessionRecord,
  topics: Option.Option<ReadonlyArray<EventTopic>>,
) {
  const timings = yield* FollowTimings
  const password = Redacted.value(session.password)

  const client = yield* HttpApiClient.make(Api, {
    baseUrl: session.apiUrl,
    transformClient: HttpClient.transformResponse(
      Effect.map((response) => {
        const bytes = response.stream.pipe(
          Stream.timeoutOrElse({
            duration: timings.stall,
            orElse: () =>
              Stream.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.DecodeError({
                    request: response.request,
                    response,
                    cause: Disconnect.Stalled(),
                  }),
                }),
              ),
          }),
        )

        return Object.defineProperty(response, "stream", { value: bytes })
      }),
    ),
  }).pipe(
    // The layer hands this record's password to the client middleware and holds no resource.
    Effect.provide(
      HttpApiMiddleware.layerClient(Authorization, ({ next, request }) =>
        next(HttpClientRequest.basicAuth(request, Username, password)),
      ),
    ),
  )

  const query = Option.match(topics, { onNone: () => ({}), onSome: (wanted) => ({ topics: wanted }) })

  const events = yield* client.events
    .subscribe({ headers: {}, query })
    .pipe(
      Effect.mapError(failed),
      Effect.timeoutOrElse({ duration: timings.connect, orElse: () => Effect.fail(Disconnect.ConnectTimedOut()) }),
    )

  return events.pipe(Stream.mapError(failed))
})

/**
 * The events of the session that `session` finds, across reconnects. Each connection starts with a fresh snapshot.
 * When one ends or fails, a `Reconnecting` names why and the next connection follows after the reconnect delay, or at
 * once after `resync.required`. Only a missing session before the first event fails the stream.
 */
export const followEvents = <R>({
  session,
  topics,
}: {
  readonly session: Effect.Effect<SessionRecord, NoSession, R>
  readonly topics: Option.Option<ReadonlyArray<EventTopic>>
}) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const timings = yield* FollowTimings
      const received = yield* Ref.make(false)

      const reconnecting = (reason: Disconnect) =>
        Followed.Reconnecting({
          reason,
          delay: Disconnect.$is("ResyncRequired")(reason) ? Duration.zero : timings.reconnect,
        })

      const connected = (record: SessionRecord) =>
        Stream.unwrap(
          Ref.make<Disconnect>(Disconnect.Ended()).pipe(
            Effect.map((ending) =>
              Stream.unwrap(connection(record, topics)).pipe(
                Stream.tap((event) =>
                  Ref.set(received, true).pipe(
                    Effect.andThen(
                      event.type === "resync.required" ? Ref.set(ending, Disconnect.ResyncRequired()) : Effect.void,
                    ),
                  ),
                ),
                Stream.map((event) => Followed.Received({ event })),
                Stream.concat(ending.pipe(Ref.get, Effect.map(reconnecting), Stream.fromEffect)),
                Stream.catch((error) => Stream.succeed(reconnecting(error))),
                Stream.catchDefect((defect) =>
                  Stream.succeed(reconnecting(Disconnect.Failed({ message: firstMessage(Cause.die(defect)) }))),
                ),
              ),
            ),
          ),
        )

      const attempt = session.pipe(
        Effect.matchEffect({
          onFailure: (noSession) =>
            Ref.get(received).pipe(
              Effect.flatMap((wasConnected) =>
                wasConnected
                  ? Effect.succeed(
                      Stream.succeed(
                        reconnecting(Disconnect.NoSession({ port: noSession.port, record: noSession.record })),
                      ),
                    )
                  : Effect.fail(noSession),
              ),
            ),
          onSuccess: (record) => Effect.succeed(connected(record)),
        }),
        Stream.unwrap,
      )

      return attempt.pipe(
        Stream.flatMap((followed) =>
          Followed.$match(followed, {
            Received: () => Stream.succeed(followed),
            Reconnecting: ({ delay }) =>
              Stream.succeed(followed).pipe(Stream.concat(delay.pipe(Effect.sleep, Stream.fromEffectDrain))),
          }),
        ),
        Stream.forever,
      )
    }),
  )

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(SessionEvent)))

/** The record of the session `target` addresses, resolved for a read again on every call. */
export const followedSession = (target: SessionTarget) =>
  findSession(target, "read").pipe(
    Effect.map(({ record }) => record),
    Effect.catchTag("SessionNotAdopted", (refused) => Effect.die(refused)),
  )

const decodeTopics = Schema.decodeOption(EventTopics)

const printFollowed = Followed.$match({
  Received: ({ event }) => encodeEvent(event).pipe(Effect.orDie, Effect.flatMap(Console.log)),
  Reconnecting: ({ reason, delay }) =>
    Console.error(
      `efftui events: ${describeDisconnect(reason)}; reconnecting ${Duration.isZero(delay) ? "now" : `in ${Duration.format(delay)}`}. Press Ctrl+C to stop following events`,
    ),
})

/**
 * Prints the events of the session `target` addresses, started first when none is live, as one JSON object per line on
 * stdout, limited to the comma-separated `topics` when given, and a line on stderr for every reconnect. A typed
 * failure prints as every agent command's does.
 */
export const printEvents = Effect.fn("Cli.events")(function* (target: SessionTarget, topics: Option.Option<string>) {
  const wanted = yield* Option.match(topics, {
    onNone: () => Effect.succeedNone,
    onSome: (list) =>
      Effect.fromOption(decodeTopics(list), () => InvalidEventTopics.make({ topics: list })).pipe(Effect.asSome),
  })

  yield* ensureTarget(target)
  yield* followEvents({ session: followedSession(target), topics: wanted }).pipe(Stream.runForEach(printFollowed))
}, printingNothing)
