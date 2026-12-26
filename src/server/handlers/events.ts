import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { Api, ConsumerHeader } from "@efftui/server/Api.ts"
import { EventStreamConsumers, EventStreamsClosing, subscribe } from "@efftui/server/events.ts"
import { requestLease } from "@efftui/server/lease.ts"

export const EventsHandlers = HttpApiBuilder.group(
  Api,
  "events",
  Effect.fn(function* (handlers) {
    const closing = yield* EventStreamsClosing
    const authority = yield* DebugAuthority
    const consumers = yield* EventStreamConsumers

    return handlers.handle("subscribe", ({ headers, query }) =>
      Effect.gen(function* () {
        const lease = yield* requestLease
        const consumer = headers[ConsumerHeader]

        yield* authority.bindStream(lease)

        if (consumer !== undefined) {
          yield* consumers.opened(consumer)
        }

        return yield* subscribe(Option.fromUndefinedOr(query.topics), query.metrics ?? "budgeted").pipe(
          Effect.map(Stream.interruptWhen(Deferred.await(closing))),
        )
      }),
    )
  }),
)
