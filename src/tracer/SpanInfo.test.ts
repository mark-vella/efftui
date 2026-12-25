import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

import { it } from "@efftui/testing/effect-test.ts"

import * as SpanInfo from "./SpanInfo.ts"
import * as SpanTree from "./SpanTree.ts"
import {
  externalSpanJson,
  failedBetween,
  ingestReported,
  someParent,
  span,
  spanEvent,
  spanJson,
  startedAt,
  succeededBetween,
} from "./fixtures.ts"

const build = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const underRoot = someParent(spanJson({ spanId: "root", name: "root", status: startedAt("1000") }))

const withLocation = (location: string) =>
  `[["db.system","postgres"],["rows",3],["@effect/devtools/trace",${location}]]`

const statement = `[["db.statement","select *\\n  from users\\r\\n where id = 1"]]`

const tree = build([
  span({
    spanId: "query",
    name: "query",
    status: succeededBetween("1200", "1450"),
    parent: underRoot,
    attributes: withLocation(`"query (/app/src/db.ts:12:5)"`),
  }),
  spanEvent("query", "cache miss", "1250"),
  spanEvent("query", "retry", "1300"),
  span({ spanId: "poll", name: "poll", status: startedAt("1700"), parent: underRoot }),
  span({
    spanId: "insert",
    name: "insert",
    status: failedBetween("1500", "1600", String.raw`boom\n  at insert`),
    parent: underRoot,
    attributes: statement,
  }),
  span({ spanId: "local", name: "local", parent: someParent(externalSpanJson("remote")) }),
])

const infoOf = (spanId: string) => Option.getOrThrow(SpanInfo.spanInfo({ tree, spanId, origin: 1000n, now: 1900n }))

const timingOf = (info: SpanInfo.SpanInfo) =>
  SpanInfo.SpanTiming.$match(info.timing, {
    External: () => ["external"],
    Running: ({ startOffset, elapsed }) => [
      "running",
      Duration.toNanosUnsafe(startOffset),
      Duration.toNanosUnsafe(elapsed),
    ],
    LastSeen: ({ startOffset, elapsed }) => [
      "last seen",
      Duration.toNanosUnsafe(startOffset),
      Duration.toNanosUnsafe(elapsed),
    ],
    Ended: ({ startOffset, duration, outcome }) => [
      "ended",
      Duration.toNanosUnsafe(startOffset),
      Duration.toNanosUnsafe(duration),
      SpanInfo.SpanOutcome.$match(outcome, {
        Succeeded: () => ["succeeded"],
        Failed: ({ errors }) => ["failed", errors],
      }),
    ],
  })

const valueOf = (json: string) =>
  Option.map(
    SpanInfo.spanInfo({
      tree: build([span({ spanId: "s", name: "s", attributes: `[["v",${json}]]` })]),
      spanId: "s",
      origin: 0n,
      now: 0n,
    }),
    ({ attributes }) => Array.map(attributes, ({ value }) => value),
  )

const timingAt = (spanId: string, origin: bigint, now: bigint) =>
  SpanInfo.spanInfo({ tree, spanId, origin, now }).pipe(Option.getOrThrow, timingOf)

const locationOf = (location: string) =>
  Option.flatMap(
    SpanInfo.spanInfo({
      tree: build([span({ spanId: "s", name: "s", attributes: withLocation(location) })]),
      spanId: "s",
      origin: 0n,
      now: 0n,
    }),
    (info) => info.location,
  )

describe("SpanInfo.spanInfo", () => {
  test("an ended span shows its ids, offsets from the origin, attributes, events and location", () => {
    const info = infoOf("query")

    expect([info.spanId, info.traceId, info.name]).toEqual(["query", "trace-1", "query"])
    expect(timingOf(info)).toEqual(["ended", 200n, 250n, ["succeeded"]])
    expect(info.attributes).toEqual([
      { key: "db.system", value: "postgres" },
      { key: "rows", value: "3" },
      { key: "@effect/devtools/trace", value: "query (/app/src/db.ts:12:5)" },
    ])
    expect(
      Array.map(info.events, ({ name, offset, attributes }) => [
        name,
        Option.map(offset, Duration.toNanosUnsafe),
        attributes,
      ]),
    ).toEqual([
      ["cache miss", Option.some(50n), [{ key: "effect.logLevel", value: "INFO" }]],
      ["retry", Option.some(100n), [{ key: "effect.logLevel", value: "INFO" }]],
    ])
    expect(info.location).toEqual(Option.some({ path: "/app/src/db.ts", line: 12, column: 5 }))
  })

  test("a failed span reports each error on one line, and a multi-line attribute value reads on one line", () => {
    const info = infoOf("insert")

    expect(timingOf(info)).toEqual(["ended", 500n, 100n, ["failed", ["Error: boom at insert"]]])
    expect(info.attributes).toEqual([{ key: "db.statement", value: "select * from users where id = 1" }])
  })

  it.live("a 10 MB value of line breaks or spaces reads whole on one line within half a second", () =>
    Effect.gen(function* () {
      const bodies = [
        { body: String.raw`ab\n`.repeat(2_500_000), value: "ab ".repeat(2_500_000) },
        { body: `a${" ".repeat(5_000_000)}\\n${" ".repeat(5_000_000)}b`, value: "a b" },
        { body: `a${" ".repeat(10_000_000)}b`, value: `a${" ".repeat(10_000_000)}b` },
      ]

      const timed = yield* Effect.forEach(
        bodies,
        ({ body }) =>
          Effect.timed(
            Effect.sync(() =>
              SpanInfo.spanInfo({
                tree: build([span({ spanId: "body", name: "body", attributes: `[["http.response.body","${body}"]]` })]),
                spanId: "body",
                origin: 0n,
                now: 0n,
              }),
            ),
          ),
        { concurrency: 1 },
      )

      expect(Array.map(timed, ([, info]) => Option.map(info, ({ attributes }) => attributes))).toEqual(
        Array.map(bodies, ({ value }) => Option.some([{ key: "http.response.body", value }])),
      )
      expect(
        Array.filter(timed, ([elapsed]) => Duration.isGreaterThanOrEqualTo(elapsed, Duration.millis(500))),
      ).toEqual([])
    }),
  )

  test("whitespace around line breaks collapses to one space, keeping the value's own outer spacing", () => {
    expect(valueOf(`"a \\n \\r\\n  b"`)).toEqual(Option.some(["a b"]))
    expect(valueOf(`"\\nab "`)).toEqual(Option.some([" ab "]))
    expect(valueOf(`" ab\\n"`)).toEqual(Option.some([" ab "]))
  })

  test("a bare carriage return, vertical tab, form feed, next line, or line or paragraph separator breaks a line too", () => {
    expect(valueOf(`"a\\rb"`)).toEqual(Option.some(["a b"]))
    expect(valueOf(`"a\\u000bb\\u000cc\\u0085d\\u2028e\\u2029f"`)).toEqual(Option.some(["a b c d e f"]))
    expect(valueOf(`"a \\u0085\\u0085 \\u2028 b"`)).toEqual(Option.some(["a b"]))
  })

  test("a running span reports the time elapsed until now", () => {
    expect(timingOf(infoOf("poll"))).toEqual(["running", 700n, 200n])
  })

  test("a clock behind a span's start reads as no time elapsed, and a span before the origin starts at a negative offset", () => {
    expect(timingAt("poll", 1000n, 1600n)).toEqual(["running", 700n, 0n])
    expect(timingAt("query", 1300n, 1900n)).toEqual(["ended", -100n, 250n, ["succeeded"]])
  })

  test("an external span has no timing", () => {
    const info = infoOf("remote")

    expect([info.name, info.traceId, timingOf(info)]).toEqual(["External Span", "trace-1", ["external"]])
  })

  test("a location attribute that is not `name (path:line:column)` yields no location", () => {
    expect(locationOf(`"somewhere"`)).toEqual(Option.none())
    expect(locationOf(`"query (/app/src/db.ts:0:5)"`)).toEqual(Option.none())
    expect(locationOf("42")).toEqual(Option.none())
  })

  test("a span the tree does not hold has no info", () => {
    expect(SpanInfo.spanInfo({ tree, spanId: "missing", origin: 1000n, now: 1900n })).toEqual(Option.none())
  })
})
