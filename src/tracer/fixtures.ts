import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Function from "effect/Function"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { ClientId, Telemetry as ClientTelemetry } from "@efftui/devtools/domain.ts"

import * as SpanTree from "./SpanTree.ts"

const decodeSpan = Function.flow(
  Schema.decodeUnknownResult(DevToolsSchema.Span.pipe(Schema.toCodecJson, Schema.fromJsonString)),
  Result.getOrThrow,
)

const decodeSpanEvent = Function.flow(
  Schema.decodeUnknownResult(DevToolsSchema.SpanEvent.pipe(Schema.toCodecJson, Schema.fromJsonString)),
  Result.getOrThrow,
)

export const fixtureClient = ClientId.make(1)

export const reported: {
  (clientId?: ClientId): (message: SpanTree.Telemetry) => ClientTelemetry
  (message: SpanTree.Telemetry, clientId?: ClientId): ClientTelemetry
} = Function.dual(
  (args) => Predicate.isObject(args[0]),
  (message: SpanTree.Telemetry, clientId: ClientId = fixtureClient): ClientTelemetry =>
    ClientTelemetry.Reported({ clientId, message }),
)

export const ingestReported: {
  (message: SpanTree.Telemetry): (tree: SpanTree.SpanTree) => SpanTree.SpanTree
  (tree: SpanTree.SpanTree, message: SpanTree.Telemetry): SpanTree.SpanTree
} = Function.dual(2, (tree: SpanTree.SpanTree, message: SpanTree.Telemetry): SpanTree.SpanTree =>
  SpanTree.ingest(tree, message, fixtureClient),
)

/** `value` as JSON text, for the hand-written wire fields of the fixtures. */
export const wireJson = Function.flow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown)),
  Result.getOrThrow,
)

export const noParent = `{"_tag":"None"}`

export const startedAt = (startTime: string) => `{"_tag":"Started","startTime":"${startTime}"}`

export const succeededBetween: {
  (endTime: string): (startTime: string) => string
  (startTime: string, endTime: string): string
} = Function.dual(
  2,
  (startTime: string, endTime: string): string =>
    `{"_tag":"Ended","startTime":"${startTime}","endTime":"${endTime}","exit":{"_tag":"Success","value":null}}`,
)

export const failedBetween: {
  (endTime: string, error: string): (startTime: string) => string
  (startTime: string, endTime: string, error: string): string
} = Function.dual(
  3,
  (startTime: string, endTime: string, error: string): string =>
    `{"_tag":"Ended","startTime":"${startTime}","endTime":"${endTime}","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":"${error}"}]}}`,
)

export type WireSpan = {
  readonly spanId: string
  readonly traceId?: string | undefined
  readonly name: string
  readonly status?: string | undefined
  readonly parent?: string | undefined
  readonly attributes?: string | undefined
}

export const spanJson = (wire: WireSpan) => {
  const { spanId, traceId = "trace-1", name, status = startedAt("1000"), parent = noParent, attributes = "[]" } = wire

  return `{"_tag":"Span","spanId":"${spanId}","traceId":"${traceId}","name":"${name}","sampled":true,"attributes":${attributes},"status":${status},"parent":${parent}}`
}

export const externalSpanJson = (spanId: string) =>
  `{"_tag":"ExternalSpan","spanId":"${spanId}","traceId":"trace-1","sampled":true}`

export const someParent = (parentJson: string) => `{"_tag":"Some","value":${parentJson}}`

export const span = (wire: WireSpan): DevToolsSchema.Span => decodeSpan(spanJson(wire))

export const spanEvent: {
  (name: string, startTime: string): (spanId: string) => DevToolsSchema.SpanEvent
  (spanId: string, name: string, startTime: string): DevToolsSchema.SpanEvent
} = Function.dual(3, (spanId: string, name: string, startTime: string): DevToolsSchema.SpanEvent =>
  decodeSpanEvent(
    `{"_tag":"SpanEvent","traceId":"trace-1","spanId":"${spanId}","name":"${name}","startTime":"${startTime}","attributes":{"effect.logLevel":"INFO"}}`,
  ),
)

export const beyondAnyNumber = `1${"0".repeat(400)}`

export const spansBeyondAnyNumber = [
  span({ spanId: "endless", name: "endless", status: succeededBetween("0", beyondAnyNumber) }),
  span({ spanId: "ancient", name: "ancient", status: startedAt(`-${beyondAnyNumber}`) }),
  span({ spanId: "forward", traceId: "trace-2", name: "skewed", status: succeededBetween("0", beyondAnyNumber) }),
  span({ spanId: "backward", traceId: "trace-3", name: "skewed", status: succeededBetween(beyondAnyNumber, "0") }),
]

export const failedWith: {
  (endTime: string, reasons: ReadonlyArray<string>): (startTime: string) => string
  (startTime: string, endTime: string, reasons: ReadonlyArray<string>): string
} = Function.dual(
  3,
  (startTime: string, endTime: string, reasons: ReadonlyArray<string>): string =>
    `{"_tag":"Ended","startTime":"${startTime}","endTime":"${endTime}","exit":{"_tag":"Failure","cause":[${Array.join(reasons, ",")}]}}`,
)

export const failReason: {
  (message: string): (name: string) => string
  (name: string, message: string): string
} = Function.dual(
  2,
  (name: string, message: string): string => `{"_tag":"Fail","error":{"name":"${name}","message":"${message}"}}`,
)

export const dieReason: {
  (message: string): (name: string) => string
  (name: string, message: string): string
} = Function.dual(
  2,
  (name: string, message: string): string => `{"_tag":"Die","defect":{"name":"${name}","message":"${message}"}}`,
)

export const eventWith = (event: {
  readonly spanId: string
  readonly name: string
  readonly startTime: string
  readonly attributes: string
}) =>
  decodeSpanEvent(
    `{"_tag":"SpanEvent","traceId":"trace-1","spanId":"${event.spanId}","name":"${event.name}","startTime":"${event.startTime}","attributes":${event.attributes}}`,
  )

const checkoutBase = 1_790_000_000_000_000_000n

const at = (millis: number) => `${checkoutBase + BigInt.BigInt(millis) * 1_000_000n}`

const childOf = (spanId: string, name: string) => someParent(spanJson({ spanId, name }))

export const checkoutTraces = (count: number): ReadonlyArray<SpanTree.Telemetry> =>
  Array.flatMap(Array.range(1, count), (n): ReadonlyArray<SpanTree.Telemetry> => {
    const start = n * 1000
    const trace = `trace-${n}`
    const root = `checkout-${n}`
    const payment = `payment-${n}`
    const declined = n % 3 === 0

    const ended = (from: number, to: number, failed: boolean) =>
      failed
        ? failedWith(at(from), at(to), [failReason("PaymentDeclined", "insufficient funds")])
        : succeededBetween(at(from), at(to))

    return [
      span({ spanId: root, traceId: trace, name: "Checkout.submit", status: ended(start, start + 200 + n, declined) }),
      span({
        spanId: `cart-${n}`,
        traceId: trace,
        name: "Cart.load",
        status: succeededBetween(at(start + 1), at(start + 20)),
        parent: childOf(root, "Checkout.submit"),
      }),
      span({
        spanId: `inventory-${n}`,
        traceId: trace,
        name: "Inventory.reserve",
        status: succeededBetween(at(start + 20), at(start + 60)),
        parent: childOf(root, "Checkout.submit"),
      }),
      span({
        spanId: payment,
        traceId: trace,
        name: "Payment.authorize",
        status: ended(start + 60, start + 160 + n, declined),
        parent: childOf(root, "Checkout.submit"),
        attributes: `[["order.id","ord_${n}"],["payment.method","card"]]`,
      }),
      span({
        spanId: `http-${n}`,
        traceId: trace,
        name: "HttpClient.execute",
        status: succeededBetween(at(start + 61), at(start + 150)),
        parent: childOf(payment, "Payment.authorize"),
      }),
      eventWith({
        spanId: payment,
        name: "payment.requested",
        startTime: at(start + 61),
        attributes: `{"amount":"149.00"}`,
      }),
      eventWith({
        spanId: payment,
        name: declined ? "payment.declined" : "payment.approved",
        startTime: at(start + 150),
        attributes: `{"reason":"${declined ? "insufficient_funds" : "ok"}"}`,
      }),
    ]
  })
