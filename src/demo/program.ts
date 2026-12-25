import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Metric from "effect/Metric"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

const requestsHandled = Metric.counter("demo.requests", {
  description: "Requests handled",
  attributes: { unit: "req" },
})

const queueDepth = Metric.gauge("demo.queue_depth", { description: "Requests waiting in the queue" })

const requestLatency = Metric.histogram("demo.latency", {
  description: "Request latency",
  boundaries: Metric.linearBoundaries({ start: 0, width: 25, count: 8 }),
  attributes: { unit: "ms" },
})

class InvalidRequest extends Schema.TaggedError<InvalidRequest, { readonly brand: unique symbol }>()(
  "Demo.InvalidRequest",
  {
    requestId: Schema.Int,
  },
) {
  override get message() {
    return `Invalid request #${this.requestId}`
  }
}

const query = Effect.fn("demo.db.query")(function* (table: string) {
  const millis = yield* Random.nextIntBetween(5, 60)

  yield* Effect.annotateCurrentSpan({ "db.table": table, "db.rows": millis % 7 })
  yield* Effect.sleep(Duration.millis(millis))

  return millis
})

const validate = Effect.fn("demo.validate")(function* (requestId: number) {
  if (requestId % 5 === 0) {
    return yield* InvalidRequest.make({ requestId })
  }
})

const handleRequest = Effect.fn("demo.request")(function* (requestId: number) {
  yield* Effect.annotateCurrentSpan({ "request.id": requestId, "http.route": "/orders" })
  yield* Effect.logInfo("request received")
  yield* validate(requestId).pipe(
    Effect.catchTags({ "Demo.InvalidRequest": () => Effect.logWarning("request rejected") }),
  )

  const users = yield* query("users")
  const orders = yield* query("orders")

  yield* Effect.sleep(Duration.millis(10)).pipe(Effect.withSpan("demo.render"))

  const depth = yield* Random.nextIntBetween(0, 12)

  yield* Metric.update(requestsHandled, 1)
  yield* Metric.update(requestLatency, users + orders + 10)
  yield* Metric.update(queueDepth, depth)
  yield* Effect.logInfo("request handled")
})

/** Handles a request every second, forever: nested spans with attributes, log events, and demo metrics. */
export const demo = Stream.iterate(1, (requestId) => requestId + 1).pipe(
  Stream.runForEach((requestId) => handleRequest(requestId).pipe(Effect.andThen(Effect.sleep(Duration.seconds(1))))),
)
