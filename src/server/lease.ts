import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Headers from "effect/http/Headers"
import * as HttpServerRequest from "effect/http/HttpServerRequest"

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
