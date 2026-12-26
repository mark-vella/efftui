import * as Array from "effect/Array"
import * as Match from "effect/Match"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as HttpApi from "effect/http-api/HttpApi"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as HttpApiSecurity from "effect/http-api/HttpApiSecurity"
import * as OpenApi from "effect/http-api/OpenApi"

import { Port } from "@efftui/config/Port.ts"
import { DebuggerChange, DebuggerStatus } from "@efftui/debugger/domain.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { MetricsFrame, SelectionGeneration } from "@efftui/metrics/frame.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import { MetricView } from "@efftui/metrics/metric-view.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { Consumer, ConsumerFromLabel } from "@efftui/session/consumer.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"
import { ProjectionRevision } from "@efftui/session/projection.ts"
import { SessionRevision, WritesState } from "@efftui/session/writes.ts"
import { Evictions, SpanTreeSchema } from "@efftui/tracer/SpanTree.ts"

import { ConsumerHeader, DebuggerGroup } from "./DebuggerApi.ts"
import { ListMeta } from "./ListMeta.ts"

export type InstanceId = typeof InstanceId.Type

export const InstanceId = Schema.String.pipe(Schema.brand("InstanceId"))

export const IngestFailure = Schema.Literals(["AddressInUse", "PermissionDenied", "OpenFailed"])

export type IngestStatus = typeof IngestStatus.Type

/**
 * The DevTools listener. `Failed` classifies why it could not open: another process holds the port, the port needs
 * privileges, or anything else.
 */
export const IngestStatus = Schema.TaggedUnion({
  Stopped: {},
  Starting: { port: Port },
  Listening: { port: Port },
  Failed: { port: Port, reason: IngestFailure },
})

export type SessionInfo = typeof SessionInfo.Type

/** `port` is the DevTools port, which keys the session; `apiUrl` is this API on its own ephemeral port. */
export const SessionInfo = Schema.Struct({
  id: InstanceId,
  version: Schema.String,
  pid: Schema.Int,
  port: Port,
  apiUrl: Schema.String,
  devtoolsUrl: Schema.String,
  cwd: Schema.String,
  ingestStatus: IngestStatus,
})

const page = <Item extends Schema.Top>(item: Item) => Schema.Struct({ items: Schema.Array(item), meta: ListMeta })

export type ClientsPage = typeof ClientsPage.Type

export const ClientsPage = Schema.Struct({
  clients: Schema.Array(DevToolsDomain.ClientInfo),
  active: DevToolsDomain.ClientId.pipe(Schema.OptionFromNullOr),
  meta: ListMeta,
})

export type PollingView = typeof PollingView.Type

export const PollingView = Schema.Struct({ status: PollingStatus, intervalMillis: Schema.Finite })

export type SessionView = typeof SessionView.Type

/**
 * `writes` is the session's revision and the last shared write. `cwdMatch` is present when the caller passed `cwd`:
 * whether the session's directory is it or contains it.
 */
export const SessionView = Schema.Struct({
  info: SessionInfo,
  clients: ClientsPage,
  polling: PollingView,
  debugger: DebuggerStatus,
  writes: WritesState,
  cwdMatch: Schema.Boolean.pipe(Schema.optionalKey),
})

export type SpanState = typeof SpanState.Type

/** Times are the epoch nanoseconds the DevTools client reported. */
export const SpanState = Schema.TaggedUnion({
  External: {},
  Running: { startTime: Schema.BigInt },
  LastSeen: { startTime: Schema.BigInt, lastSeenAt: Schema.BigInt },
  Ended: { startTime: Schema.BigInt, endTime: Schema.BigInt, failed: Schema.Boolean },
})

export type SpanSummary = typeof SpanSummary.Type

/** `childCount` and `eventCount` count what the tree retains. */
export const SpanSummary = Schema.Struct({
  spanId: Schema.String,
  traceId: Schema.String,
  name: Schema.String,
  clientId: DevToolsDomain.ClientId,
  state: SpanState,
  childCount: Schema.Int,
  eventCount: Schema.Int,
})

export const TraceCounts = Schema.Struct({
  reported: Schema.Int,
  running: Schema.Int,
  lastSeen: Schema.Int,
  ended: Schema.Int,
  failed: Schema.Int,
})

export type RootSummary = typeof RootSummary.Type

export const RootSummary = Schema.Struct({ ...SpanSummary.fields, trace: TraceCounts })

const CursorPosition = Schema.Struct({
  treeRevision: Schema.Int,
  after: Schema.String,
  remaining: Schema.Int,
  evictedRoots: Schema.Int,
})

export type SpansCursor = typeof SpansCursor.Type

/**
 * Where the next page of roots starts: after root `after`, which had `remaining` roots behind it when `evictedRoots`
 * roots had been evicted. Opaque on the wire. New roots arrive in front and the cap evicts from the back, so the cursor
 * continues while the roots behind `after` changed only by evictions; otherwise the list fails with `CursorExpired`.
 */
export const SpansCursor = Schema.StringFromBase64Url.pipe(Schema.decodeTo(Schema.fromJsonString(CursorPosition)))

export type SpansPage = typeof SpansPage.Type

export const SpansPage = Schema.Struct({
  roots: Schema.Array(RootSummary),
  meta: Schema.Struct({
    ...ListMeta.fields,
    treeRevision: Schema.Int,
    evicted: Evictions,
    nextCursor: SpansCursor.pipe(Schema.OptionFromNullOr),
  }),
})

export type Attribute = typeof Attribute.Type

export const Attribute = Schema.Struct({ key: Schema.String, value: Schema.String })

export type SpanError = typeof SpanError.Type

/** One error or defect of a failed span, as `name` and `message`. */
export const SpanError = Schema.Struct({ name: Schema.String, message: Schema.String })

export type SpanEventView = typeof SpanEventView.Type

export const SpanEventView = Schema.Struct({
  name: Schema.String,
  startTime: Schema.BigInt,
  attributes: Schema.Array(Attribute),
})

export type SpanDetail = typeof SpanDetail.Type

/**
 * Children are newest first; events are the newest retained ones, in arrival order. `meta.clippedValues` counts the
 * clipped values of `span` itself.
 */
export const SpanDetail = Schema.Struct({
  span: Schema.Struct({ ...SpanSummary.fields, parentId: Schema.String.pipe(Schema.OptionFromNullOr) }),
  attributes: page(Attribute),
  errors: page(SpanError),
  children: page(SpanSummary),
  events: page(SpanEventView),
  meta: Schema.Struct({ treeRevision: Schema.Int, evicted: Evictions, clippedValues: Schema.Int }),
})

export type MetricsView = typeof MetricsView.Type

/** The active client's frame with at most `seriesLimit` series, and how its series were cut. */
export const MetricsView = Schema.Struct({ status: PollingStatus, frame: MetricsFrame, meta: ListMeta })

export type RefreshedMetrics = typeof RefreshedMetrics.Type

/**
 * What a refresh observed. `Recorded`: the active client's frame once the snapshot is recorded in it. `Unrecorded`: the
 * snapshot of a client that is not polled, or is paused, which no frame or history holds.
 */
export const RefreshedMetrics = Schema.TaggedUnion({
  Recorded: { status: PollingStatus, frame: MetricsFrame, meta: ListMeta },
  Unrecorded: {
    clientId: DevToolsDomain.ClientId,
    sampleId: DevToolsDomain.SampleId,
    polledAt: Schema.DateTimeUtc,
    views: Schema.Array(MetricView),
    snapshot: DevToolsDomain.ObservedSnapshot.pipe(Schema.optionalKey),
    meta: ListMeta,
  },
})

export type RefreshStalled = typeof RefreshStalled.Type

/** The client has left its metrics request unanswered past the request timeout; the request stays outstanding. */
export const RefreshStalled = Schema.TaggedStruct("Stalled", { clientId: DevToolsDomain.ClientId }).pipe(
  HttpApiSchema.status(202),
)

export type SeriesView = typeof SeriesView.Type

export const SeriesView = Schema.Struct({
  clientId: DevToolsDomain.ClientId,
  selectionGeneration: SelectionGeneration,
  key: Schema.String,
  series: SeriesHistory,
})

export class UnauthorizedError extends Schema.TaggedError<UnauthorizedError, { readonly brand: unique symbol }>()(
  "UnauthorizedError",
  {},
  { httpApiStatus: 401 },
) {
  override get message() {
    return "Session API authentication failed. Use HTTP Basic with username efftui and the password from the current session record"
  }
}

export class OriginForbidden extends Schema.TaggedError<OriginForbidden, { readonly brand: unique symbol }>()(
  "OriginForbidden",
  { origin: Schema.String },
  { httpApiStatus: 403 },
) {
  override get message() {
    return `The session API does not accept requests from ${this.origin}. Use an allowed origin or add this origin to server.cors in the session configuration`
  }
}

/** The info of a session whose DevTools listener is not `Listening`. */
export class SessionNotReady extends Schema.TaggedError<SessionNotReady, { readonly brand: unique symbol }>()(
  "SessionNotReady",
  { info: SessionInfo },
) {
  override get message() {
    return `The session on port ${this.info.port} is not listening for DevTools clients. Run efftui session status --port ${this.info.port} to see why`
  }
}

/** Seconds a caller should wait before asking `/api/info` again after a 503. */
export const RetryAfterSeconds = 1

const SessionNotReadyResponse = SessionNotReady.pipe(
  HttpApiSchema.encodeToWithHeaders(
    { body: SessionInfo.pipe(HttpApiSchema.status(503)), headers: { "retry-after": Schema.String } },
    {
      decode: (response) => SessionNotReady.make({ info: response.body }),
      encode: (notReady) => ({ body: notReady.info, headers: { "retry-after": `${RetryAfterSeconds}` } }),
    },
  ),
)

/** `treeRevision` is the tree's current revision; list again without a cursor to start over. */
export class CursorExpired extends Schema.TaggedError<CursorExpired, { readonly brand: unique symbol }>()(
  "CursorExpired",
  { treeRevision: Schema.Int, reason: Schema.Literals(["TreeCleared", "RootsChanged"]) },
  { httpApiStatus: 410 },
) {
  override get message() {
    const cause = Match.value(this.reason).pipe(
      Match.when("TreeCleared", () => "the span tree was cleared"),
      Match.when("RootsChanged", () => "the span roots changed"),
      Match.exhaustive,
    )

    return `The spans cursor expired because ${cause}. List spans again without a cursor to start from revision ${this.treeRevision}`
  }
}

export class SpanNotRetained extends Schema.TaggedError<SpanNotRetained, { readonly brand: unique symbol }>()(
  "SpanNotRetained",
  { spanId: Schema.String, treeRevision: Schema.Int },
  { httpApiStatus: 404 },
) {
  override get message() {
    return `Span ${this.spanId} is not retained in revision ${this.treeRevision}. List spans again to choose a retained span`
  }
}

export class UnknownSeries extends Schema.TaggedError<UnknownSeries, { readonly brand: unique symbol }>()(
  "UnknownSeries",
  { key: Schema.String },
  { httpApiStatus: 404 },
) {
  override get message() {
    return `The active client's frame has no series ${this.key}. Read the current metrics frame to choose an available series key`
  }
}

export class ClientNotConnected extends Schema.TaggedError<ClientNotConnected, { readonly brand: unique symbol }>()(
  "ClientNotConnected",
  { clientId: DevToolsDomain.ClientId },
  { httpApiStatus: 404 },
) {
  override get message() {
    return `Client #${this.clientId} is not connected. List clients again to choose a connected client`
  }
}

export class InvalidPollInterval extends Schema.TaggedError<InvalidPollInterval, { readonly brand: unique symbol }>()(
  "InvalidPollInterval",
  { intervalMillis: Schema.Finite },
  { httpApiStatus: 400 },
) {
  override get message() {
    return `Polling interval ${this.intervalMillis}ms rounds to zero at nanosecond precision. Increase the interval, for example to 1ms`
  }
}

/** The DevTools listener could not open its port; the session binds no other. */
export class IngestUnavailable extends Schema.TaggedError<IngestUnavailable, { readonly brand: unique symbol }>()(
  "IngestUnavailable",
  { port: Port, reason: IngestFailure },
  { httpApiStatus: 409 },
) {
  override get message() {
    return Match.value(this.reason).pipe(
      Match.when(
        "AddressInUse",
        () =>
          `The DevTools listener could not open port ${this.port} because another process is using it. Free the port or start a session on another port`,
      ),
      Match.when(
        "PermissionDenied",
        () =>
          `The DevTools listener could not open port ${this.port} because permission was denied. Check permission to bind this port or start a session on another port`,
      ),
      Match.when(
        "OpenFailed",
        () => `The DevTools listener could not open port ${this.port}. Check the session log for the listener failure`,
      ),
      Match.exhaustive,
    )
  }
}

export class SessionExportFailed extends Schema.TaggedError<SessionExportFailed, { readonly brand: unique symbol }>()(
  "SessionExportFailed",
  { kind: Schema.Literals(["NoStateDirectory", "EncodeFailed", "WriteFailed"]) },
  { httpApiStatus: 500 },
) {
  override get message() {
    return Match.value(this.kind).pipe(
      Match.when(
        "NoStateDirectory",
        () =>
          "The session export failed because the state directory could not be resolved. Check the session's XDG_STATE_HOME or HOME configuration",
      ),
      Match.when(
        "EncodeFailed",
        () =>
          "The session export failed because its spans or metrics could not be encoded. Check the session log for the encoding failure",
      ),
      Match.when(
        "WriteFailed",
        () =>
          "The session export failed while writing the export file. Check the session log and the exports directory's permissions and available space",
      ),
      Match.exhaustive,
    )
  }
}

/** HTTP Basic with username `efftui` and the password from the session record. */
export class Authorization extends HttpApiMiddleware.Service<Authorization>()("efftui/server/Authorization", {
  requiredForClient: true,
  security: { basic: HttpApiSecurity.basic },
  error: UnauthorizedError,
}) {}

/** Rejects a request whose `Origin` is neither absent, same-host, loopback nor configured. */
export class OriginGuard extends HttpApiMiddleware.Service<OriginGuard>()("efftui/server/OriginGuard", {
  error: OriginForbidden,
}) {}

/** Valid holder headers protect an endpoint in flight and renew idle activity at response completion. */
export class LeaseActivity extends HttpApiMiddleware.Service<LeaseActivity>()("efftui/server/LeaseActivity") {}

export { ConsumerHeader }

const attributed = { [ConsumerHeader]: ConsumerFromLabel.pipe(Schema.optionalKey) }

const limit = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 1, maximum })).pipe(Schema.optionalKey)

export const MaxRootsLimit = 500

export const MaxChildLimit = 1000

export const MaxEventLimit = 1000

export const MaxSeriesLimit = 1000

export class SessionGroup extends HttpApiGroup.make("session")
  .add(
    HttpApiEndpoint.get("info", "/api/info", { success: SessionInfo, error: SessionNotReadyResponse }),
    HttpApiEndpoint.get("session", "/api/session", {
      query: { cwd: Schema.String.check(Schema.isStartingWith("/")).pipe(Schema.optionalKey) },
      success: SessionView,
      error: SessionRequestFailed,
    }),
    HttpApiEndpoint.get("clients", "/api/clients", { success: ClientsPage }),
  )
  .annotateMerge(OpenApi.annotations({ title: "Session", description: "The session, its listener and its clients" })) {}

export type SpansRevision = typeof SpansRevision.Type

/** The span tree's revision, which changes when the tree is cleared, and what its caps have evicted since. */
export const SpansRevision = Schema.Struct({ treeRevision: Schema.Int, evicted: Evictions })

export type SpanTreeVersion = typeof SpanTreeVersion.Type

/** A tree this session served from `GET /api/span-tree`; a reader that holds it can ask for what changed since. */
export const SpanTreeVersion = Schema.Int.pipe(Schema.brand("SpanTreeVersion"))

export type SpanTreeSync = typeof SpanTreeSync.Type

/**
 * The span tree at `version`. `Full` holds the whole tree. `Changed` holds what changed since the tree at `since`: its
 * nodes are only the added and changed ones, `removed` names the dropped ones, and every other field is whole. Applying
 * it to the tree at `since` gives the tree at `version`.
 */
export const SpanTreeSync = Schema.TaggedUnion({
  Full: { version: SpanTreeVersion, tree: SpanTreeSchema },
  Changed: {
    since: SpanTreeVersion,
    version: SpanTreeVersion,
    tree: SpanTreeSchema,
    removed: Schema.Array(Schema.String),
  },
})

export class SpansGroup extends HttpApiGroup.make("spans")
  .add(
    HttpApiEndpoint.get("list", "/api/spans", {
      query: {
        limit: limit(MaxRootsLimit),
        clientId: DevToolsDomain.ClientId.pipe(Schema.optionalKey),
        cursor: SpansCursor.pipe(Schema.optionalKey),
      },
      success: SpansPage,
      error: [CursorExpired, SessionRequestFailed],
    }),
    HttpApiEndpoint.get("get", "/api/spans/:spanId", {
      params: { spanId: Schema.String },
      query: { childLimit: limit(MaxChildLimit), eventLimit: limit(MaxEventLimit) },
      success: SpanDetail,
      error: [SpanNotRetained, SessionRequestFailed],
    }),
    HttpApiEndpoint.get("tree", "/api/span-tree", {
      query: { since: SpanTreeVersion.pipe(Schema.optionalKey) },
      success: SpanTreeSync,
      error: SessionRequestFailed,
    }),
    HttpApiEndpoint.post("reset", "/api/spans/reset", {
      headers: attributed,
      success: SpansRevision,
      error: SessionRequestFailed,
    }),
  )
  .annotateMerge(OpenApi.annotations({ title: "Spans", description: "The retained span tree, newest roots first" })) {}

export type MetricsDetail = typeof MetricsDetail.Type

/**
 * How much of the metrics frame a refresh or event stream carries. `budgeted`, the default, cuts it as `GET /api/metrics` does;
 * `complete` carries every series and its whole history.
 */

export const MetricsDetail = Schema.Literals(["budgeted", "complete"])

export class MetricsGroup extends HttpApiGroup.make("metrics")
  .add(
    HttpApiEndpoint.get("current", "/api/metrics", {
      query: { seriesLimit: limit(MaxSeriesLimit) },
      success: MetricsView,
      error: SessionRequestFailed,
    }),
    HttpApiEndpoint.get("history", "/api/metrics/history", {
      query: { key: Schema.String },
      success: SeriesView,
      error: [UnknownSeries, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("refresh", "/api/metrics/refresh", {
      query: { detail: MetricsDetail.pipe(Schema.optionalKey) },
      payload: Schema.Struct({ clientId: DevToolsDomain.ClientId.pipe(Schema.optionalKey) }),
      success: [RefreshedMetrics, RefreshStalled],
      error: [ClientNotConnected, SessionRequestFailed],
    }),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Metrics",
      description:
        "The active client's cached frame; reads never ask the client. A refresh asks a client, by default the active one.",
    }),
  ) {}

export type PollerProjection = typeof PollerProjection.Type

export const PollerProjection = Schema.Struct({
  revision: ProjectionRevision,
  polling: PollingView,
  metrics: MetricsView,
})

export type ClientsProjection = typeof ClientsProjection.Type

export const ClientsProjection = Schema.Struct({ revision: ProjectionRevision, clients: ClientsPage })

export type IngestProjection = typeof IngestProjection.Type

export const IngestProjection = Schema.Struct({ revision: ProjectionRevision, ingestStatus: IngestStatus })

const writeStamp = { revision: SessionRevision, consumer: Consumer, instanceId: InstanceId }

export const ActiveClientWritten = Schema.Struct({
  previous: DevToolsDomain.ClientId.pipe(Schema.OptionFromNullOr),
  active: DevToolsDomain.ClientId,
  projection: ClientsProjection,
  ...writeStamp,
})

export const PollingWritten = Schema.Struct({ ...PollingView.fields, projection: PollerProjection, ...writeStamp })

export const IngestWritten = Schema.Struct({ ingestStatus: IngestStatus, projection: IngestProjection, ...writeStamp })

export const ExportWritten = Schema.Struct({
  file: Schema.String,
  spans: Schema.Int,
  metrics: Schema.Int,
  revision: SessionRevision,
  consumer: Consumer,
})

export class WritesGroup extends HttpApiGroup.make("writes")
  .add(
    HttpApiEndpoint.put("selectClient", "/api/clients/active", {
      headers: attributed,
      payload: Schema.Struct({ clientId: DevToolsDomain.ClientId }),
      success: ActiveClientWritten,
      error: [ClientNotConnected, SessionRequestFailed],
    }),
    HttpApiEndpoint.put("setPolling", "/api/metrics/polling", {
      headers: attributed,
      payload: Schema.Struct({
        intervalMillis: Schema.Finite.check(Schema.isGreaterThan(0)).pipe(Schema.optionalKey),
        paused: Schema.Boolean.pipe(Schema.optionalKey),
      }),
      success: PollingWritten,
      error: [InvalidPollInterval, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("resetMetrics", "/api/metrics/reset", {
      headers: attributed,
      success: PollingWritten,
      error: SessionRequestFailed,
    }),
    HttpApiEndpoint.post("startServer", "/api/server/start", {
      headers: attributed,
      success: IngestWritten,
      error: [IngestUnavailable, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("stopServer", "/api/server/stop", {
      headers: attributed,
      success: IngestWritten,
      error: SessionRequestFailed,
    }),
    HttpApiEndpoint.post("toggleServer", "/api/server/toggle", {
      headers: attributed,
      success: IngestWritten,
      error: [IngestUnavailable, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("exportSession", "/api/export", {
      headers: attributed,
      success: ExportWritten,
      error: [SessionExportFailed, SessionRequestFailed],
    }),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Shared writes",
      description:
        "Last writer wins; each write advances the session revision and is attributed to the consumer that made it",
    }),
  ) {}

export type EventTopic = typeof EventTopic.Type

/** The kinds of change an event stream can be limited to. The snapshot, heartbeats and `resync.required` always arrive. */
export const EventTopic = Schema.Literals(["clients", "metrics", "polling", "debugger", "spans", "ingest"])

/** Topics as a comma-separated list, such as `metrics,debugger`. */
export const EventTopics = Schema.String.pipe(
  Schema.decodeTo(Schema.Array(Schema.String), {
    decode: SchemaGetter.split(),
    encode: SchemaGetter.transform(Array.join(",")),
  }),
  Schema.decodeTo(Schema.Array(EventTopic).check(Schema.isMinLength(1))),
)

const event = <const Type extends string, const Fields extends Schema.Struct.Fields>(type: Type, fields: Fields) =>
  Schema.Struct({ type: Schema.tag(type), instanceId: InstanceId, seq: Schema.Int, ...fields })

export type SessionEvent = typeof SessionEvent.Type

/**
 * One event of `GET /api/events`. `instanceId` names the session; `seq` counts the events of this stream from 0.
 *
 * - `session.snapshot` comes first and holds the state the later events change.
 * - `metrics.frame` carries the active client's frame as `GET /api/metrics` returns it; `metrics.stalled` names the
 *   client whose metrics request went unanswered past the request timeout.
 * - `debugger.updated` carries the status after `change`, which names the holder and, for a detach, its reason.
 * - `spans.changed` says the span tree changed, at most once per 100 ms; read `GET /api/spans` for the spans.
 * - `heartbeat` arrives every 10 s.
 * - `resync.required` is the last event: this reader fell `capacity` events behind, so the stream closes and the
 *   reader reconnects for a fresh snapshot.
 */
export const SessionEvent = Schema.Union([
  event("session.snapshot", {
    info: SessionInfo,
    clients: ClientsPage,
    polling: PollingView,
    metrics: MetricsView,
    debugger: DebuggerStatus,
    spans: SpansRevision,
    writes: WritesState,
    revisions: Schema.Struct({
      ingest: ProjectionRevision,
      clients: ProjectionRevision,
      poller: ProjectionRevision,
      debugger: ProjectionRevision,
    }),
  }),
  event("clients.updated", { ...ClientsProjection.fields }),
  event("metrics.frame", { ...PollerProjection.fields }),
  event("metrics.stalled", { clientId: DevToolsDomain.ClientId }),
  event("polling.updated", { ...PollerProjection.fields }),
  event("debugger.updated", { debugger: DebuggerStatus, change: DebuggerChange, revision: ProjectionRevision }),
  event("spans.changed", { spans: SpansRevision }),
  event("ingest.status", { ...IngestProjection.fields }),
  event("heartbeat", {}),
  event("resync.required", { capacity: Schema.Int }),
]).pipe(Schema.toTaggedUnion("type"))

export class EventsGroup extends HttpApiGroup.make("events")
  .add(
    HttpApiEndpoint.get("subscribe", "/api/events", {
      headers: attributed,
      query: { topics: EventTopics.pipe(Schema.optionalKey), metrics: MetricsDetail.pipe(Schema.optionalKey) },
      success: HttpApiSchema.StreamSse({ data: Schema.toCodecJson(SessionEvent) }),
      error: SessionRequestFailed,
    }),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Events",
      description:
        "A snapshot of the session, then its changes as server-sent events; not a lossless telemetry feed. A TUI " +
        "holder's lease sent in x-efftui-lease binds it to its streams: once one has been open, the lease ends 10 s " +
        "after nothing it sent is still open. A TUI names itself in x-efftui-consumer, so the session can tell a TUI " +
        "debugger claim from a consumer with no stream open under that name",
    }),
  ) {}

export class DocsGroup extends HttpApiGroup.make("docs", { topLevel: true }).add(
  HttpApiEndpoint.get("openapi", "/openapi.json", { success: Schema.Unknown }),
) {}

export class Api extends HttpApi.make("efftui")
  .add(SessionGroup, SpansGroup, MetricsGroup, DebuggerGroup, WritesGroup, EventsGroup, DocsGroup)
  .middleware(LeaseActivity)
  .middleware(Authorization)
  .middleware(OriginGuard)
  .annotateMerge(OpenApi.annotations({ title: "efftui session API" })) {}
