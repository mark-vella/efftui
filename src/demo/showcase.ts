import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Metric from "effect/Metric"
import * as Random from "effect/Random"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as DevTools from "effect/devtools/DevTools"

import { BunRuntime } from "@effect/platform-bun"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"

const requestsServed = Metric.counter("http.requests", { description: "Requests served" })

const requestsInFlight = Metric.gauge("http.in_flight", { description: "Requests being served right now" })

const requestLatency = Metric.histogram("http.latency", {
  description: "Request latency",
  boundaries: Metric.exponentialBoundaries({ start: 4, factor: 2, count: 10 }),
  attributes: { unit: "ms" },
})

const responseStatuses = Metric.frequency("http.status", {
  description: "Responses by status code",
  preregisteredWords: ["200", "404", "500", "502"],
})

const queryLatency = Metric.summary("db.query_latency", {
  description: "Database query latency",
  maxAge: "15 seconds",
  maxSize: 1000,
  quantiles: [0.5, 0.9, 0.99],
  attributes: { unit: "ms" },
})

class ProductNotFound extends Schema.TaggedError<ProductNotFound, { readonly brand: unique symbol }>()(
  "Showcase.ProductNotFound",
  {
    sku: Schema.String,
  },
) {
  override get message() {
    return `Product ${this.sku} is not in the catalog`
  }
}

class GatewayTimeout extends Schema.TaggedError<GatewayTimeout, { readonly brand: unique symbol }>()(
  "Showcase.GatewayTimeout",
  {
    orderId: Schema.String,
  },
) {
  override get message() {
    return `Payment gateway timed out charging order ${this.orderId}`
  }
}

const chance = (probability: number) => Random.next.pipe(Effect.map((roll) => roll < probability))

type WorkRange = { readonly minMillis: number; readonly maxMillis: number }

const simulateWork = Effect.fnUntraced(function* (range: WorkRange) {
  const millis = yield* Random.nextIntBetween(range.minMillis, range.maxMillis)

  yield* Effect.sleep(Duration.millis(millis))

  return millis
})

const trafficWavePeriod = Duration.seconds(75)

const trafficLoad = Clock.currentTimeMillis.pipe(
  Effect.map((now) => (1 - Math.cos((2 * Math.PI * now) / Duration.toMillis(trafficWavePeriod))) / 2),
)

const simulateWorkUnderLoad = Effect.fnUntraced(function* (work: WorkRange & { readonly peakDelayMillis: number }) {
  const load = yield* trafficLoad
  const delayMillis = load * work.peakDelayMillis

  return yield* simulateWork({ minMillis: work.minMillis + delayMillis, maxMillis: work.maxMillis + delayMillis })
})

const waitForNextRequest = Effect.gen(function* () {
  const load = yield* trafficLoad
  const meanGapMillis = 420 - 240 * load

  yield* simulateWork({ minMillis: meanGapMillis - 100, maxMillis: meanGapMillis + 100 })
})

const randomSku = Random.nextIntBetween(100, 999).pipe(Effect.map((code) => `sku-${code}`))

type TableRow = { readonly table: string; readonly key: string }

const dbQuery = Effect.fn("db.query")(function* (row: TableRow) {
  yield* Effect.annotateCurrentSpan({ "db.system": "postgresql", "db.table": row.table, "db.key": row.key })

  const millis = yield* simulateWorkUnderLoad({ minMillis: 15, maxMillis: 90, peakDelayMillis: 120 })

  yield* Metric.update(queryLatency, millis)
})

const cacheSet = Effect.fn("cache.set")(function* (key: string) {
  yield* Effect.annotateCurrentSpan({ "cache.key": key })
  yield* simulateWork({ minMillis: 1, maxMillis: 3 })
})

const cacheGet = Effect.fn("cache.get")(function* (row: TableRow) {
  const hit = yield* chance(0.7)

  yield* Effect.annotateCurrentSpan({ "cache.key": row.key, "cache.hit": hit })
  yield* simulateWork({ minMillis: 1, maxMillis: 4 })

  if (!hit) {
    yield* dbQuery(row)
    yield* cacheSet(row.key)
  }
})

const verifyToken = Effect.fn("auth.verify_token")(function* () {
  yield* simulateWork({ minMillis: 2, maxMillis: 8 })
})

const authenticate = Effect.fn("auth.authenticate")(function* (userId: string) {
  yield* Effect.annotateCurrentSpan({ "user.id": userId })
  yield* verifyToken()
  yield* cacheGet({ table: "sessions", key: `session:${userId}` })
})

const quotePrice = Effect.fn("pricing.quote")(function* (sku: string) {
  yield* Effect.annotateCurrentSpan({ "product.sku": sku, "pricing.currency": "EUR" })
  yield* cacheGet({ table: "prices", key: `price:${sku}` })
})

const loadProduct = Effect.fn("catalog.product")(function* (sku: string) {
  yield* Effect.annotateCurrentSpan({ "product.sku": sku })

  if (yield* chance(0.02)) {
    yield* Effect.logWarning("product is missing").pipe(Effect.annotateLogs({ sku }))

    return yield* ProductNotFound.make({ sku })
  }

  yield* cacheGet({ table: "products", key: sku })
  yield* quotePrice(sku)
})

const listCatalog = Effect.fn("catalog.list")(function* (userId: string) {
  const itemCount = yield* Random.nextIntBetween(3, 8)

  const skus = yield* Effect.all(
    Array.makeBy(itemCount, () => randomSku),
    { concurrency: 1 },
  )

  yield* Effect.annotateCurrentSpan({ "user.id": userId, "catalog.items": itemCount })
  yield* Effect.forEach(skus, loadProduct, { concurrency: 4, discard: true })
})

const reserveInventory = Effect.fn("inventory.reserve")(function* (skus: ReadonlyArray<string>) {
  yield* Effect.annotateCurrentSpan({ "inventory.items": skus.length })
  yield* Effect.forEach(skus, (sku) => dbQuery({ table: "inventory", key: sku }), { concurrency: 2, discard: true })
})

const attemptCharge = Effect.fn("payment.attempt")(function* (orderId: string) {
  yield* simulateWorkUnderLoad({ minMillis: 20, maxMillis: 60, peakDelayMillis: 80 })

  if (yield* chance(0.35)) {
    yield* Effect.logWarning("payment gateway timed out")

    return yield* GatewayTimeout.make({ orderId })
  }
})

const paymentRetryPolicy = Schedule.max([Schedule.exponential("10 millis"), Schedule.recurs(3)])

const chargePayment = Effect.fn("payment.charge")(function* (orderId: string) {
  yield* Effect.annotateCurrentSpan({ "order.id": orderId, "payment.provider": "stripe" })
  yield* attemptCharge(orderId).pipe(Effect.retry(paymentRetryPolicy))
  yield* Effect.logInfo("payment captured")
})

const placeOrder = Effect.fn("checkout.place")(function* (userId: string) {
  const orderNumber = yield* Random.nextIntBetween(10_000, 99_999)
  const orderId = `order-${orderNumber}`

  const skus = yield* Effect.all(
    Array.makeBy(2, () => randomSku),
    { concurrency: 1 },
  )

  yield* Effect.annotateCurrentSpan({ "order.id": orderId, "user.id": userId })
  yield* reserveInventory(skus)
  yield* chargePayment(orderId)
  yield* dbQuery({ table: "orders", key: orderId })
})

const fetchRecommendations = Effect.fn("recommendations.fetch")(function* (userId: string) {
  const skus = yield* Effect.all(
    Array.makeBy(3, () => randomSku),
    { concurrency: 1 },
  )

  yield* Effect.annotateCurrentSpan({ "user.id": userId, "recommendations.count": skus.length })
  yield* Effect.forEach(skus, (sku) => cacheGet({ table: "products", key: sku }), { concurrency: 3, discard: true })
})

const loadProfile = Effect.fn("profile.load")(function* (userId: string) {
  yield* Effect.all([cacheGet({ table: "users", key: userId }), fetchRecommendations(userId)], {
    concurrency: 2,
    discard: true,
  })
})

const renderTemplate = Effect.fn("render.template")(function* (template: string) {
  yield* Effect.annotateCurrentSpan({ "template.name": template })
  yield* simulateWork({ minMillis: 3, maxMillis: 12 })

  if (yield* chance(0.01)) {
    return yield* Effect.die(new Error(`template ${template} referenced a missing variable`))
  }
})

const serializePage = Effect.fn("render.serialize")(function* () {
  const bytes = yield* Random.nextIntBetween(2000, 40_000)

  yield* Effect.annotateCurrentSpan({ "response.bytes": bytes })
  yield* simulateWork({ minMillis: 1, maxMillis: 5 })
})

const renderPage = Effect.fn("render.page")(function* (template: string) {
  yield* renderTemplate(template)
  yield* serializePage()
})

const routes = [
  { method: "GET", path: "/catalog", template: "catalog.html", handle: listCatalog },
  { method: "POST", path: "/checkout", template: "receipt.html", handle: placeOrder },
  { method: "GET", path: "/profile", template: "profile.html", handle: loadProfile },
] as const

const handleRequest = Effect.fn("http.request")(function* (requestId: number) {
  const route = yield* Random.choice(routes)
  const userNumber = yield* Random.nextIntBetween(1, 40)
  const userId = `user-${userNumber}`

  yield* Effect.annotateCurrentSpan({ "request.id": requestId, "http.method": route.method, "http.route": route.path })
  yield* Effect.logInfo("request routed").pipe(
    Effect.annotateLogs({ "http.method": route.method, "http.route": route.path }),
  )
  yield* authenticate(userId)
  yield* route.handle(userId)
  yield* renderPage(route.template)
})

const respond = (requestId: number) =>
  handleRequest(requestId).pipe(
    Effect.as("200"),
    Effect.catchTags({
      "Showcase.ProductNotFound": () => Effect.succeed("404"),
      "Showcase.GatewayTimeout": () => Effect.succeed("502"),
    }),
    Effect.catchDefect((defect) => Effect.logError("request crashed", defect).pipe(Effect.as("500"))),
  )

const serve = Effect.fnUntraced(function* (requestId: number) {
  yield* Metric.modify(requestsInFlight, 1)

  const [elapsed, status] = yield* respond(requestId).pipe(
    Effect.timed,
    Effect.ensuring(Metric.modify(requestsInFlight, -1)),
  )

  yield* Metric.update(requestsServed, 1)
  yield* Metric.update(requestLatency, Duration.toMillis(elapsed))
  yield* Metric.update(responseStatuses, status)
})

const showcase = Stream.iterate(1, (requestId) => requestId + 1).pipe(
  Stream.runForEach((requestId) => Effect.forkChild(serve(requestId)).pipe(Effect.andThen(waitForNextRequest))),
)

const devTools = Config.String("DEVTOOLS_URL").pipe(
  Config.withDefault("ws://localhost:34437/?name=showcase"),
  Effect.map(DevTools.layerWebSocket),
  Layer.unwrap,
  Layer.provide(layerWebSocketConstructor),
)

showcase.pipe(Effect.provide(devTools), BunRuntime.runMain)
