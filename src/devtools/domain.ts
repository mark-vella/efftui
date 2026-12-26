import type * as Cause from "effect/Cause"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import * as String from "effect/String"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import type * as SocketServer from "effect/socket/SocketServer"

export const ClientId = Schema.Int.pipe(Schema.brand("ClientId"))

export type ClientId = typeof ClientId.Type

const ClientNameMaxLength = 64

const ControlCharacters = /\p{Cc}/gu

/** A printable client name: trimmed, non-empty, at most 64 characters, with no control characters. */
export const ClientName = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isNonEmpty(),
  Schema.isMaxLength(ClientNameMaxLength),
  Schema.isPattern(/^\P{Cc}+$/u),
).pipe(Schema.brand("ClientName"))

export type ClientName = typeof ClientName.Type

/**
 * Decodes the name an app sends on its DevTools URL: control characters are removed, the rest is trimmed and capped
 * at 64 characters. Fails when nothing printable remains.
 */
export const ClientNameFromUrl = Schema.String.pipe(
  Schema.decodeTo(
    ClientName,
    SchemaTransformation.transform({
      decode: (name) =>
        Function.pipe(
          name,
          String.replaceAll(ControlCharacters, ""),
          String.trim,
          String.slice(0, ClientNameMaxLength),
          String.trimEnd,
        ),
      encode: Function.identity,
    }),
  ),
)

export const ClientInfo = Schema.Struct({ id: ClientId, name: ClientName, connectedAt: Schema.DateTimeUtc })

export type ClientInfo = typeof ClientInfo.Type

/** Connected clients in connection order, and the one the single-client surfaces (metrics) follow. */
export const ClientsView = Schema.Struct({ clients: Schema.Array(ClientInfo), active: Schema.Option(ClientId) })

export type ClientsView = typeof ClientsView.Type

export const SampleId = Schema.Int.pipe(Schema.brand("SampleId"))

export type SampleId = typeof SampleId.Type

/**
 * A metrics snapshot a client sent, observed at `polledAt`. `sampleId` counts the client's snapshots from 1, so
 * `clientId` and `sampleId` name one snapshot.
 */
export const ObservedSnapshot = Schema.Struct({
  clientId: ClientId,
  sampleId: SampleId,
  polledAt: Schema.DateTimeUtc,
  snapshot: DevToolsSchema.MetricsSnapshot,
})

export type ObservedSnapshot = typeof ObservedSnapshot.Type

/**
 * `Starting` and `Failed` carry the requested port; `Listening` carries the bound port.
 */
export type ServerStatus = Data.TaggedEnum<{
  Stopped: {}
  Starting: { readonly port: number }
  Listening: { readonly port: number }
  Failed: { readonly port: number; readonly cause: Cause.Cause<SocketServer.SocketServerError> }
}>

export const ServerStatus = Data.taggedEnum<ServerStatus>()

export type Telemetry = Data.TaggedEnum<{
  Reported: { readonly clientId: ClientId; readonly message: DevToolsSchema.Span | DevToolsSchema.SpanEvent }
  Departed: { readonly clientId: ClientId; readonly at: bigint }
}>

export const Telemetry = Data.taggedEnum<Telemetry>()

export type Reported = Data.TaggedEnum.Value<Telemetry, "Reported">

export type Departed = Data.TaggedEnum.Value<Telemetry, "Departed">
