import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Schema from "effect/Schema"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { ClientId, Telemetry as ClientTelemetry } from "@efftui/devtools/domain.ts"

import * as SpanTree from "./SpanTree.ts"
import type { Telemetry } from "./SpanTree.ts"

const decodeSpan = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toCodecJson(DevToolsSchema.Span)))

const decodeSpanEvent = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toCodecJson(DevToolsSchema.SpanEvent)))

export const fixtureClient = ClientId.make(1)

export const reported = (message: Telemetry, clientId: ClientId = fixtureClient) =>
  ClientTelemetry.Reported({ clientId, message })

export const ingestReported = (tree: SpanTree.SpanTree, message: Telemetry) =>
  SpanTree.ingest(tree, message, fixtureClient)

export const noParent = `{"_tag":"None"}`

export const startedAt = (startTime: string) => `{"_tag":"Started","startTime":"${startTime}"}`

export const succeededBetween = (startTime: string, endTime: string) =>
  `{"_tag":"Ended","startTime":"${startTime}","endTime":"${endTime}","exit":{"_tag":"Success","value":null}}`

export const failedBetween = (startTime: string, endTime: string, error: string) =>
  `{"_tag":"Ended","startTime":"${startTime}","endTime":"${endTime}","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":"${error}"}]}}`

export type WireSpan = {
  readonly spanId: string
  readonly traceId?: string
  readonly name: string
  readonly status?: string
  readonly parent?: string
  readonly attributes?: string
}

export const spanJson = ({
  spanId,
  traceId = "trace-1",
  name,
  status = startedAt("1000"),
  parent = noParent,
  attributes = "[]",
}: WireSpan) =>
  `{"_tag":"Span","spanId":"${spanId}","traceId":"${traceId}","name":"${name}","sampled":true,"attributes":${attributes},"status":${status},"parent":${parent}}`

export const externalSpanJson = (spanId: string) =>
  `{"_tag":"ExternalSpan","spanId":"${spanId}","traceId":"trace-1","sampled":true}`

export const someParent = (parentJson: string) => `{"_tag":"Some","value":${parentJson}}`

export const span = (wire: WireSpan): DevToolsSchema.Span => decodeSpan(spanJson(wire))

export const spanEvent = (spanId: string, name: string, startTime: string): DevToolsSchema.SpanEvent =>
  decodeSpanEvent(
    `{"_tag":"SpanEvent","traceId":"trace-1","spanId":"${spanId}","name":"${name}","startTime":"${startTime}","attributes":{"effect.logLevel":"INFO"}}`,
  )

export const beyondAnyNumber = `1${"0".repeat(400)}`

export const spansBeyondAnyNumber = [
  span({ spanId: "endless", name: "endless", status: succeededBetween("0", beyondAnyNumber) }),
  span({ spanId: "ancient", name: "ancient", status: startedAt(`-${beyondAnyNumber}`) }),
  span({ spanId: "forward", traceId: "trace-2", name: "skewed", status: succeededBetween("0", beyondAnyNumber) }),
  span({ spanId: "backward", traceId: "trace-3", name: "skewed", status: succeededBetween(beyondAnyNumber, "0") }),
]

export const failedWith = (startTime: string, endTime: string, reasons: ReadonlyArray<string>) =>
  `{"_tag":"Ended","startTime":"${startTime}","endTime":"${endTime}","exit":{"_tag":"Failure","cause":[${reasons.join(",")}]}}`

export const failReason = (name: string, message: string) =>
  `{"_tag":"Fail","error":{"name":"${name}","message":"${message}"}}`

export const dieReason = (name: string, message: string) =>
  `{"_tag":"Die","defect":{"name":"${name}","message":"${message}"}}`

export const eventWith = (spanId: string, name: string, startTime: string, attributes: string) =>
  decodeSpanEvent(
    `{"_tag":"SpanEvent","traceId":"trace-1","spanId":"${spanId}","name":"${name}","startTime":"${startTime}","attributes":${attributes}}`,
  )

const checkoutBase = 1_790_000_000_000_000_000n

const at = (millis: number) => `${checkoutBase + BigInt.BigInt(millis) * 1_000_000n}`

const childOf = (spanId: string, name: string) => someParent(spanJson({ spanId, name }))

export const checkoutTraces = (count: number): ReadonlyArray<Telemetry> =>
  Array.flatMap(Array.range(1, count), (n): ReadonlyArray<Telemetry> => {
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
      eventWith(payment, "payment.requested", at(start + 61), `{"amount":"149.00"}`),
      eventWith(
        payment,
        declined ? "payment.declined" : "payment.approved",
        at(start + 150),
        `{"reason":"${declined ? "insufficient_funds" : "ok"}"}`,
      ),
    ]
  })
