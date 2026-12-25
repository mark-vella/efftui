import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as String from "effect/String"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { ClientId } from "@efftui/devtools/domain.ts"
import * as Api from "@efftui/server/Api.ts"
import { ResponseByteBudget } from "@efftui/server/budget.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type { Telemetry } from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const ingest = (messages: ReadonlyArray<Telemetry>, clientId?: ClientId) =>
  SpanStore.use((store) =>
    Effect.forEach(messages, (message) => store.ingest(TracerFixtures.reported(message, clientId)), {
      concurrency: 1,
      discard: true,
    }),
  )

const roots = (count: number, name = "root") =>
  Array.makeBy(count, (index) => TracerFixtures.span({ spanId: `root-${index}`, name: `${name}-${index}` }))

const ids = (summaries: ReadonlyArray<{ readonly spanId: string }>) => Array.map(summaries, (summary) => summary.spanId)

const rootIds = (from: number, to: number) =>
  Function.pipe(
    Array.range(to, from),
    Array.map((index) => `root-${index}`),
    Array.reverse,
  )

const noEvictions = { roots: 0, children: 0, events: 0 }

describe("GET /api/spans", () => {
  it.live("a tree above the limit is cut at 50 roots with meta, and the cursor pages through every root once", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(60))

        const first = yield* client.spans.list({ query: {} })
        const cursor = Option.getOrThrow(first.meta.nextCursor)
        const second = yield* client.spans.list({ query: { cursor } })

        expect(ids(first.roots)).toEqual(rootIds(59, 10))
        expect(first.meta).toMatchObject({
          limit: 50,
          total: 60,
          returned: 50,
          truncated: true,
          byteBudgetReached: false,
          treeRevision: 0,
          evicted: noEvictions,
        })
        expect(ids(second.roots)).toEqual(rootIds(9, 0))
        expect(second.meta).toMatchObject({ total: 60, returned: 10, truncated: false, nextCursor: Option.none() })
      }),
    ),
  )

  it.live("roots that arrive between pages are neither repeated nor inserted into the next page", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(5))

        const first = yield* client.spans.list({ query: { limit: 2 } })

        yield* ingest([
          TracerFixtures.span({ spanId: "late-1", name: "late" }),
          TracerFixtures.span({ spanId: "late-2", name: "late" }),
        ])

        const second = yield* client.spans.list({ query: { cursor: Option.getOrThrow(first.meta.nextCursor) } })

        expect(ids(first.roots)).toEqual(["root-4", "root-3"])
        expect(ids(second.roots)).toEqual(["root-2", "root-1", "root-0"])
        expect([first.meta.total, second.meta.total]).toEqual([5, 7])
      }),
    ),
  )

  it.live("past the root cap the oldest roots are evicted and counted, and a cursor still continues behind them", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(503))

        const first = yield* client.spans.list({ query: { limit: 2 } })

        yield* ingest([
          TracerFixtures.span({ spanId: "late-1", name: "late" }),
          TracerFixtures.span({ spanId: "late-2", name: "late" }),
        ])

        const second = yield* client.spans.list({
          query: { limit: 2, cursor: Option.getOrThrow(first.meta.nextCursor) },
        })

        expect([first.meta.total, first.meta.evicted]).toEqual([500, { roots: 3, children: 0, events: 0 }])
        expect(ids(second.roots)).toEqual(["root-500", "root-499"])
        expect(second.meta.evicted).toEqual({ roots: 5, children: 0, events: 0 })
      }),
    ),
  )

  it.live("a cursor from before a reset is CursorExpired with the new revision", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(3))

        const first = yield* client.spans.list({ query: { limit: 1 } })

        yield* SpanStore.use((store) => store.reset)

        const error = yield* client.spans
          .list({ query: { cursor: Option.getOrThrow(first.meta.nextCursor) } })
          .pipe(Effect.flip)

        expect(error).toEqual(Api.CursorExpired.make({ treeRevision: 1, reason: "TreeCleared" }))
      }),
    ),
  )

  it.live("a cursor whose root became a child is CursorExpired, since continuing could skip a root", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(3))

        const first = yield* client.spans.list({ query: { limit: 1 } })

        yield* ingest([
          TracerFixtures.span({
            spanId: "root-2",
            name: "root-2",
            parent: TracerFixtures.someParent(TracerFixtures.spanJson({ spanId: "root-0", name: "root-0" })),
          }),
        ])

        const error = yield* client.spans
          .list({ query: { cursor: Option.getOrThrow(first.meta.nextCursor) } })
          .pipe(Effect.flip)

        expect(error).toEqual(Api.CursorExpired.make({ treeRevision: 0, reason: "RootsChanged" }))
      }),
    ),
  )

  it.live("a cursor is CursorExpired when a root behind it became a child, since continuing would skip it", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(5))

        const first = yield* client.spans.list({ query: { limit: 2 } })

        yield* ingest([
          TracerFixtures.span({
            spanId: "root-1",
            name: "root-1",
            parent: TracerFixtures.someParent(TracerFixtures.spanJson({ spanId: "root-4", name: "root-4" })),
          }),
        ])

        const error = yield* client.spans
          .list({ query: { cursor: Option.getOrThrow(first.meta.nextCursor) } })
          .pipe(Effect.flip)

        expect(ids(first.roots)).toEqual(["root-4", "root-3"])
        expect(error).toEqual(Api.CursorExpired.make({ treeRevision: 0, reason: "RootsChanged" }))
      }),
    ),
  )

  it.live("clientId keeps the roots one client reported", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest(roots(2), ClientId.make(1))
        yield* ingest([TracerFixtures.span({ spanId: "other", name: "other" })], ClientId.make(2))

        const page = yield* client.spans.list({ query: { clientId: ClientId.make(2) } })

        expect(ids(page.roots)).toEqual(["other"])
        expect(page.roots[0]?.clientId).toBe(ClientId.make(2))
        expect(page.meta).toMatchObject({ total: 1, returned: 1, truncated: false })
      }),
    ),
  )

  it.live("a long name is clipped and counted, and the encoded list stops at the byte budget with a cursor", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const credentials = yield* SessionApi.sessionCredentials

        yield* ingest(roots(500, String.repeat("n", 2000)))

        const page = yield* client.spans.list({ query: { limit: 500 } })
        const raw = yield* SessionApi.request("GET", "/api/spans?limit=500", credentials)

        expect(page.roots[0]?.name).toBe(`${String.repeat("n", 1024)}…`)
        expect(page.meta.byteBudgetReached).toBe(true)
        expect(page.meta.truncated).toBe(true)
        expect(page.meta.returned).toBeLessThan(500)
        expect(page.meta.clippedValues).toBe(page.meta.returned)
        expect(Option.isSome(page.meta.nextCursor)).toBe(true)
        expect(raw.body.length).toBeLessThan(ResponseByteBudget + 1024)
      }),
    ),
  )

  it.live("a name clipped next to an emoji keeps the whole emoji out rather than half of it", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest([TracerFixtures.span({ spanId: "emoji", name: `${String.repeat("a", 1023)}😀tail` })])

        const page = yield* client.spans.list({ query: {} })
        const name = page.roots[0]?.name ?? ""

        expect(name).toBe(`${String.repeat("a", 1023)}…`)
        expect(name.isWellFormed()).toBe(true)
        expect(page.meta.clippedValues).toBe(1)
      }),
    ),
  )
})

describe("GET /api/spans/{spanId}", () => {
  it.live("an unknown span is SpanNotRetained", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const error = yield* client.spans.get({ params: { spanId: "missing" }, query: {} }).pipe(Effect.flip)

        expect(error).toEqual(Api.SpanNotRetained.make({ spanId: "missing", treeRevision: 0 }))
      }),
    ),
  )

  it.live("returns the span, its newest children and events within their limits, each list with its meta", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const rootJson = TracerFixtures.spanJson({ spanId: "root", name: "checkout", attributes: `[["user","ada"]]` })

        yield* ingest([
          TracerFixtures.span({ spanId: "root", name: "checkout", attributes: `[["user","ada"]]` }),
          ...Array.makeBy(3, (index) =>
            TracerFixtures.span({
              spanId: `child-${index}`,
              name: `step-${index}`,
              parent: TracerFixtures.someParent(rootJson),
              status: TracerFixtures.succeededBetween("1000", `${2000 + index}`),
            }),
          ),
          ...Array.makeBy(5, (index) => TracerFixtures.spanEvent("root", `event-${index}`, `${1100 + index}`)),
        ])

        const detail = yield* client.spans.get({ params: { spanId: "root" }, query: { childLimit: 2, eventLimit: 3 } })

        expect(detail.span).toMatchObject({ spanId: "root", name: "checkout", childCount: 3, eventCount: 5 })
        expect(detail.span.parentId).toEqual(Option.none())
        expect(detail.attributes.items).toEqual([{ key: "user", value: "ada" }])
        expect(ids(detail.children.items)).toEqual(["child-2", "child-1"])
        expect(detail.children.items[0]?.state).toEqual(
          Api.SpanState.cases.Ended.make({ startTime: 1000n, endTime: 2002n, failed: false }),
        )
        expect(detail.children.meta).toEqual({
          limit: 2,
          total: 3,
          returned: 2,
          truncated: true,
          byteBudgetReached: false,
          clippedValues: 0,
        })
        expect(Array.map(detail.events.items, (event) => event.name)).toEqual(["event-2", "event-3", "event-4"])
        expect(detail.events.items[0]?.attributes).toEqual([{ key: "effect.logLevel", value: "INFO" }])
        expect(detail.events.meta).toMatchObject({ limit: 3, total: 5, returned: 3, truncated: true })
        expect(detail.meta).toEqual({ treeRevision: 0, evicted: noEvictions, clippedValues: 0 })
      }),
    ),
  )

  it.live("a failed span lists its errors by name and message", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        yield* ingest([
          TracerFixtures.span({
            spanId: "pay",
            name: "pay",
            status: TracerFixtures.failedBetween("1000", "3000", "card declined"),
          }),
        ])

        const detail = yield* client.spans.get({ params: { spanId: "pay" }, query: {} })

        expect(detail.span.state).toEqual(
          Api.SpanState.cases.Ended.make({ startTime: 1000n, endTime: 3000n, failed: true }),
        )
        expect(detail.errors.items).toEqual([{ name: "Error", message: "card declined" }])
        expect(detail.errors.meta).toMatchObject({ total: 1, returned: 1, truncated: false })
      }),
    ),
  )
})
