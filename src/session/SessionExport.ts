import * as Array from "effect/Array"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Schema from "effect/Schema"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { stateDirectory } from "@efftui/app/state-directory.ts"
import { MetricView } from "@efftui/metrics/metric-view.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"

import { SessionExportFailed } from "./error.ts"
import type { SessionRequestFailed } from "./error.ts"

const ExportedSpan = Schema.Struct({
  span: DevToolsSchema.ParentSpan,
  events: Schema.Array(DevToolsSchema.SpanEvent),
})

/**
 * An exported session: each span as its app last reported it, with its events, depth first from the newest root and
 * every parent before its children; and the metrics as the Metrics pane last showed them.
 */
export const SessionFile = Schema.Struct({
  exportedAt: Schema.DateTimeUtc,
  spans: Schema.Array(ExportedSpan),
  metrics: Schema.Array(MetricView),
})

export type SessionFile = typeof SessionFile.Type

const encodeSessionFile = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(SessionFile)))

export type ExportedSession = {
  readonly file: string
  readonly spans: number
  readonly metrics: number
}

const exportedSpan = (node: SpanTree.SpanNode) => ({ span: SpanTree.snapshotOf(node.source), events: node.events })

const maxAttempts = 100

const failedStep = Match.type<Config.ConfigError | Schema.SchemaError | PlatformError.PlatformError>().pipe(
  Match.tagsExhaustive({
    ConfigError: () => "NoStateDirectory" as const,
    SchemaError: () => "EncodeFailed" as const,
    PlatformError: () => "WriteFailed" as const,
  }),
)

const fileName = (exportedAt: DateTime.Utc, attempt: number) =>
  `${DateTime.formatIso(exportedAt)}${attempt === 1 ? "" : `-${attempt}`}.json`

/**
 * Writes the current spans and metrics to `$XDG_STATE_HOME/efftui/exports/<ISO time>.json` (under
 * `~/.local/state` when unset) as a `SessionFile`. It never replaces an earlier export: a second one in the same
 * millisecond goes to `<ISO time>-2.json`, a third to `-3`, and so on up to `-100`, after which it fails.
 */
export class SessionExport extends Context.Service<
  SessionExport,
  {
    readonly write: Effect.Effect<ExportedSession, SessionExportFailed | SessionRequestFailed>
  }
>()("efftui/session/SessionExport") {
  static readonly layer = Layer.effect(
    SessionExport,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spanStore = yield* SpanStore
      const poller = yield* MetricsPoller

      const writeNewFile = (
        directory: string,
        exportedAt: DateTime.Utc,
        json: string,
        attempt = 1,
      ): Effect.Effect<string, PlatformError.PlatformError> => {
        const file = path.join(directory, fileName(exportedAt, attempt))

        return fs.writeFileString(file, json, { flag: "wx" }).pipe(
          Effect.as(file),
          Effect.catchReason("PlatformError", "AlreadyExists", (_, error) =>
            attempt < maxAttempts ? writeNewFile(directory, exportedAt, json, attempt + 1) : Effect.fail(error),
          ),
        )
      }

      const write = Effect.gen(function* () {
        const tree = yield* spanStore.tree
        const metrics = yield* poller.latest
        const exportedAt = yield* DateTime.now
        const directory = yield* stateDirectory(path, "exports")
        const spans = Array.map(SpanTree.allSpans(tree), exportedSpan)

        const json = yield* encodeSessionFile({ exportedAt, spans, metrics })

        yield* fs.makeDirectory(directory, { recursive: true })

        const file = yield* writeNewFile(directory, exportedAt, json)

        return { file, spans: spans.length, metrics: metrics.length }
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SessionExportFailed({
              kind: failedStep(cause),
              reason: Match.value(cause).pipe(
                Match.tagsExhaustive({
                  ConfigError: (error) =>
                    `the export location is not configured; set XDG_STATE_HOME or HOME for the session process. ${error.message}`,
                  SchemaError: (error) => `the spans and metrics could not be prepared for export. ${error.message}`,
                  PlatformError: (error) => error.message,
                }),
              ),
              cause,
            }),
        ),
        Effect.withSpan("SessionExport.write"),
      )

      return SessionExport.of({ write })
    }),
  ).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))
}
