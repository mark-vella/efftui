import { Effect, Layer, Option, Schema } from "effect"
import { Headers, HttpServerRequest } from "effect/http"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { LeaseToken } from "@efftui/debugger/domain.ts"

import { LeaseActivity } from "./Api.ts"
import { LeaseHeader } from "./DebuggerApi.ts"

export const requestLease = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest

  return Option.flatMap(Headers.get(request.headers, LeaseHeader), Schema.decodeOption(LeaseToken))
})

export const leaseActivityLayer = Layer.effect(
  LeaseActivity,
  Effect.gen(function* () {
    const authority = yield* DebugAuthority

    return LeaseActivity.of(
      Effect.fnUntraced(function* (handler) {
        const lease = yield* requestLease

        yield* authority.leaseActivity(lease)

        return yield* handler
      }),
    )
  }),
)
