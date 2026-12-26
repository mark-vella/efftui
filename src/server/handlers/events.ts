import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { Api, ConsumerHeader } from "@efftui/server/Api.ts"
import * as SessionEvents from "@efftui/server/events.ts"
import { requestLease } from "@efftui/server/lease.ts"

export const EventsHandlers = HttpApiBuilder.group(
  Api,
  "events",
  Effect.fn(function* (handlers) {
    const closing = yield* SessionEvents.EventStreamsClosing
    const authority = yield* DebugAuthority
    const consumers = yield* SessionEvents.EventStreamConsumers

    return handlers.handle("subscribe", (request) =>
      Effect.gen(function* () {
        const maybeLease = yield* requestLease
        const consumer = request.headers[ConsumerHeader]

        yield* authority.bindStream(maybeLease)

        if (consumer !== undefined) {
          yield* consumers.opened(consumer)
        }

        return yield* SessionEvents.subscribe(
          Option.fromUndefinedOr(request.query.topics),
          request.query.metrics ?? "budgeted",
        ).pipe(Effect.map(Stream.interruptWhen(Deferred.await(closing))))
      }),
    )
  }),
)
