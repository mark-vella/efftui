import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as TestClock from "effect/testing/TestClock"

import { BunServices } from "@effect/platform-bun"
import { toMetricViews } from "@efftui/metrics/metric-view.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { counter } from "@efftui/testing/metrics-app.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"
import { reported, someParent, span, spanEvent, spanJson, succeededBetween } from "@efftui/tracer/fixtures.ts"

import { SessionExport, SessionFile, sessionExportLayer } from "./SessionExport.ts"
import { SessionExportFailed } from "./error.ts"

const it = testEffect(BunServices.layer)

const requestJson = spanJson({ spanId: "request", name: "request" })

const telemetry = [
  span({ spanId: "request", name: "request", status: succeededBetween("1000", "9000") }),
  span({ spanId: "query", name: "db.query", parent: someParent(requestJson) }),
  spanEvent("request", "request received", "1500"),
  span({ spanId: "later", name: "later" }),
]

const latestMetrics = toMetricViews(DevToolsSchema.MetricsSnapshot.make({ metrics: [counter("requests", 3)] }))

const exportedAt = DateTime.makeUnsafe("2026-10-01T09:30:00Z")

const sessionExportWith = (stateHome: string) =>
  sessionExportLayer.pipe(
    Layer.provide(Layer.mock(MetricsPoller, { latest: Effect.succeed(latestMetrics) })),
    Layer.provideMerge(spanStoreLayer),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))),
  )

const decodeSessionFile = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(SessionFile)))

const inStateHome = Effect.fnUntraced(function* <A, E>(
  program: (stateHome: string) => Effect.Effect<A, E, SessionExport | SpanStore | FileSystem.FileSystem | Path.Path>,
  stateHomeOf: (
    temporary: string,
  ) => Effect.Effect<string, never, FileSystem.FileSystem | Path.Path | Scope.Scope> = Effect.succeed,
) {
  const fs = yield* FileSystem.FileSystem
  const temporary = yield* fs.makeTempDirectoryScoped()
  const stateHome = yield* stateHomeOf(temporary)

  yield* exportedAt.pipe(DateTime.toEpochMillis, TestClock.setTime)

  return yield* program(stateHome).pipe(Effect.provide(sessionExportWith(stateHome)))
})

describe("SessionExport", () => {
  it.effect(
    "writes every span with its events and the latest metrics to exports/<ISO time>.json in the state home",
    () =>
      inStateHome((stateHome) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const store = yield* SpanStore
          const session = yield* SessionExport

          yield* Effect.forEach(telemetry, (message) => store.ingest(reported(message)), {
            concurrency: 1,
            discard: true,
          })

          const written = yield* session.write
          const raw = yield* fs.readFileString(written.file)
          const decoded = yield* decodeSessionFile(raw)

          expect(written).toEqual({
            file: `${stateHome}/efftui/exports/2026-10-01T09:30:00.000Z.json`,
            spans: 3,
            metrics: 1,
          })
          expect(raw).toStartWith(
            `{"exportedAt":"2026-10-01T09:30:00.000Z","spans":[{"span":{"_tag":"Span","spanId":"later"`,
          )
          expect(
            Array.map(decoded.spans, (exported) => ({
              spanId: exported.span.spanId,
              events: Array.map(exported.events, (event) => event.name),
            })),
          ).toEqual([
            { spanId: "later", events: [] },
            { spanId: "request", events: ["request received"] },
            { spanId: "query", events: [] },
          ])
          expect(Array.map(decoded.metrics, (metric) => `${metric.id} ${metric.headline}`)).toEqual(["requests 3"])
        }),
      ),
  )

  it.effect("exports in the same millisecond each get their own file, numbered from the second", () =>
    inStateHome((stateHome) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const store = yield* SpanStore
        const session = yield* SessionExport
        const exports = `${stateHome}/efftui/exports`

        const first = yield* session.write

        yield* store.ingest(reported(span({ spanId: "request", name: "request" })))

        const second = yield* session.write
        const third = yield* session.write
        const files = Array.map([first, second, third], (written) => written.file.replace(exports, "exports"))

        const contents = yield* Effect.forEach([first, second, third], (written) => fs.readFileString(written.file), {
          concurrency: 1,
        })

        expect(files).toEqual([
          "exports/2026-10-01T09:30:00.000Z.json",
          "exports/2026-10-01T09:30:00.000Z-2.json",
          "exports/2026-10-01T09:30:00.000Z-3.json",
        ])
        const decoded = yield* Effect.forEach(contents, (raw) => decodeSessionFile(raw), { concurrency: 1 })

        expect(Array.map(decoded, (file) => file.spans.length)).toEqual([0, 1, 1])
      }),
    ),
  )

  it.effect(
    "once 100 exports share a millisecond, the next one fails with SessionExportFailed and writes nothing",
    () =>
      inStateHome((stateHome) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const session = yield* SessionExport
          const exports = `${stateHome}/efftui/exports`

          yield* Effect.forEach(Array.range(1, 100), () => session.write, { concurrency: 1, discard: true })

          const error = yield* Effect.flip(session.write)
          const files = yield* fs.readDirectory(exports)

          expect(error).toBeInstanceOf(SessionExportFailed)
          expect(error.message).toEndWith("exports/2026-10-01T09:30:00.000Z-100.json)")
          expect(files.length).toBe(100)
        }),
      ),
  )

  it.effect("a state home it cannot write under fails with SessionExportFailed", () =>
    inStateHome(
      () =>
        Effect.gen(function* () {
          const error = yield* SessionExport.use((session) => session.write).pipe(Effect.flip)

          expect(error).toBeInstanceOf(SessionExportFailed)
          expect(error.message).toStartWith("Could not export the session: ")
        }),
      (temporary) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const notADirectory = path.join(temporary, "state")

          yield* fs.writeFileString(notADirectory, "").pipe(Effect.orDie)

          return notADirectory
        }),
    ),
  )
})
