# Settle errors at the package that owns the decision

Read this when you write the first service, port or adapter, or when an `E` channel fills up with errors nobody handles.

## Principle

A failure stops at the first package that knows what it means. There it becomes one of two things: a **domain error** the caller can act on, or a **defect**.

Ask one question: **what would this caller do differently?** If you can name the action (use another card, try later, fix the input), give it a domain error. If the only answer is "log it and return 500", use `Effect.die`.

| Package | Knows | `E` may hold |
| --- | --- | --- |
| Domain (`packages/billing`) | the rules and the port | its own errors, named for the caller |
| Adapter (`packages/billing-acmepay`) | the vendor | the port's errors only. Retry here, then settle. |
| App or Worker (`apps/shop`) | the reply | nothing. Every domain error becomes a reply, and one handler at the edge logs defects. |

The type is a promise between packages. When `SqlError` or `HttpClientError` crosses a port, every app depends on the vendor, and changing the vendor breaks them all.

## Harm

- An app writes the same "database is down" branch in every handler, or a catch-all that also hides `CardDeclined`.
- A retry runs out and the raw `HttpClientError` goes up three packages. Nobody there knows if the card was charged.
- The opposite mistake: `Effect.orDie` over a whole channel turns `CardDeclined` into a 500.

## Example

The domain package owns the port. Both errors name something the buyer can do.

```ts packages/billing/src/CardCharger.ts
import * as Context from "effect/Context"
import type * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

/** The bank refused the card. The buyer can use another one. */
export class CardDeclined extends Schema.TaggedError<CardDeclined, { readonly brand: unique symbol }>()(
  "CardDeclined",
  { orderId: Schema.String },
) {}

/** No answer after every retry. The buyer can try again: one `orderId` is charged at most once. */
export class ChargingUnavailable extends Schema.TaggedError<ChargingUnavailable, { readonly brand: unique symbol }>()(
  "ChargingUnavailable",
  { orderId: Schema.String, cause: Schema.Defect() },
) {}

export interface ICardCharger {
  readonly charge: (order: {
    readonly orderId: string
    readonly cents: number
  }) => Effect.Effect<string, CardDeclined | ChargingUnavailable>
}

/** Charges a card once per order and returns the receipt id. */
export class CardCharger extends Context.Service<CardCharger, ICardCharger>()("@acme/billing/CardCharger") {}
```

The adapter retries, then settles each reason. A `400` or a reply we cannot decode is our bug or a changed contract, so it dies.

```ts packages/billing-acmepay/src/AcmePayCardCharger.ts
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"

import { CardCharger, CardDeclined, ChargingUnavailable } from "@acme/billing/CardCharger"

const PAYMENT_REQUIRED = 402

const decodeReceipt = HttpClientResponse.schemaBodyJson(Schema.Struct({ receiptId: Schema.String }))

const isWorthRetrying = (status: number) => status === 429 || status >= 500

export const makeAcmePayCardCharger = Effect.gen(function* () {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.filterStatusOk,
    HttpClient.retryTransient({ schedule: Schedule.exponential("100 millis"), times: 3 }),
  )

  const charge = Effect.fn("CardCharger.charge")(function* (order: {
    readonly orderId: string
    readonly cents: number
  }) {
    const { orderId } = order

    const receipt = yield* HttpClientRequest.post("https://acmepay.example/charges").pipe(
      HttpClientRequest.setHeader("idempotency-key", orderId),
      HttpClientRequest.bodyJsonUnsafe(order),
      client.execute,
      Effect.flatMap(decodeReceipt),
      Effect.catchReasons(
        "HttpClientError",
        {
          TransportError: (cause) => ChargingUnavailable.make({ orderId, cause }),
          StatusCodeError: (cause) => {
            if (cause.response.status === PAYMENT_REQUIRED) {
              return CardDeclined.make({ orderId })
            }

            return isWorthRetrying(cause.response.status)
              ? ChargingUnavailable.make({ orderId, cause })
              : Effect.die(cause)
          },
        },
        Effect.die,
      ),
      Effect.catchTag("SchemaError", Effect.die),
    )

    return receipt.receiptId
  })

  return CardCharger.of({ charge })
})

/** Layer that charges cards through AcmePay. */
export const acmePayCardChargerLayer = Layer.effect(CardCharger, makeAcmePayCardCharger)
```

The app states its full return type. A new error in the port then fails to compile here, instead of leaking out as a 500.

```ts apps/shop/src/checkout.ts
import * as Effect from "effect/Effect"

import { CardCharger } from "@acme/billing/CardCharger"

interface Reply {
  readonly status: number
  readonly body: string
}

const reply = (status: number, body: string): Reply => ({ status, body })

/** Charges the order and turns every domain error into a reply. */
export const checkout = Effect.fn("checkout")(function* (order: {
  readonly orderId: string
  readonly cents: number
}): Effect.fn.Return<Reply, never, CardCharger> {
  const charger = yield* CardCharger

  return yield* charger.charge(order).pipe(
    Effect.map((receiptId) => reply(200, receiptId)),
    Effect.catchTags({
      CardDeclined: () => Effect.succeed(reply(402, "Your card was declined. Use another card.")),
      ChargingUnavailable: (error) =>
        Effect.logWarning("card charging unavailable", error).pipe(
          Effect.as(reply(503, "Payment is not available. Try again in a minute.")),
        ),
    }),
  )
})
```

The adapter's test scripts the vendor and checks where each reason lands.

```ts packages/billing-acmepay/test/AcmePayCardCharger.test.ts
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as TestClock from "effect/testing/TestClock"

import { CardCharger, CardDeclined, ChargingUnavailable } from "@acme/billing/CardCharger"
import { assert, it } from "@effect/vitest"

import { acmePayCardChargerLayer } from "../src/AcmePayCardCharger.ts"

const chargeWhenVendorSends = Effect.fnUntraced(function* (status: number, body: string) {
  let calls = 0

  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      calls += 1

      return HttpClientResponse.fromWeb(request, new Response(body, { status }))
    }),
  )

  const context = yield* acmePayCardChargerLayer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
    Layer.build,
  )

  const charger = Context.get(context, CardCharger)
  const fiber = yield* charger.charge({ orderId: "order-1", cents: 500 }).pipe(Effect.forkChild)

  yield* TestClock.adjust("1 minute")

  return { calls, exit: yield* Fiber.await(fiber) }
})

const domainErrorOf = <A, E>(exit: Exit.Exit<A, E>) => exit.pipe(Exit.findErrorOption, Option.getOrUndefined)

it.effect("a refused card is the buyer's to fix", () =>
  Effect.gen(function* () {
    const { calls, exit } = yield* chargeWhenVendorSends(402, "")

    assert.strictEqual(calls, 1)
    assert.instanceOf(domainErrorOf(exit), CardDeclined)
  }),
)

it.effect("an outage is retried, then named", () =>
  Effect.gen(function* () {
    const { calls, exit } = yield* chargeWhenVendorSends(503, "")

    assert.strictEqual(calls, 4)
    assert.instanceOf(domainErrorOf(exit), ChargingUnavailable)
  }),
)

it.effect("a changed vendor contract is a defect", () =>
  Effect.gen(function* () {
    const { exit } = yield* chargeWhenVendorSends(200, `{"receipt":"r-1"}`)

    assert.isTrue(Exit.hasDies(exit))
  }),
)
```

`effect/http` and `effect/sql` are marked unstable in Effect 4.2, so the first adapter fails typecheck until you allow the module for that folder. Add this at the end of the Effect plugin `overrides` in `tsconfig.json`:

```json tsconfig-overrides
[
  {
    "include": ["**/packages/billing-acmepay/**/*.ts"],
    "options": {
      "allowedUnstableApis": ["effect/http", "@effect/vitest"]
    }
  }
]
```

List every unstable module those files need. The last matching override wins, and its list **replaces** the earlier ones and the base list. It does not add to them.

## What enforces it

- **Typecheck.** `checkout` stops compiling when the port gains an error it does not handle. An adapter that lets `HttpClientError` through does not fit `ICardCharger`.
- **Trait** `settle-errors-at-the-owning-layer`, for the question no tool can answer: can this caller act on it?

## Falls short

- A defect skips every typed handler. If work must be undone after a crash, use `Effect.onExit` or a finalizer, not `catchTag`.
- Nothing stops an `Effect.orDie` that swallows a domain error. Escalate by tag, never the whole channel, once `E` holds a domain error.
- Retry before you settle. `Effect.retry` never retries a defect.
- Do not use `Layer.orDie` on a layer that degrades on purpose, such as a cache that falls back to memory. That layer has already settled its error.
- A logger that prints only an error's tag may print a defect as just "Defect". Log the tag of the defect too, or an outage has no name.

## Cut it when

The program is one package with one entry point, such as a script or a small CLI. Let built-in errors reach `main` and end the program there.
