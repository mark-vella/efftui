import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import type * as SocketServer from "effect/socket/SocketServer"
import type { EventFromLogic } from "xstate"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { reportSessionFailure, selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ClientInfo, ClientsView, ServerStatus } from "@efftui/devtools/domain.ts"
import { serverFailureReason } from "@efftui/devtools/error.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"
import { createEffectLogic, createEffectEventStreamLogic, setupEffect } from "@xstate/effect"

import { clientListRows } from "./layout.ts"

export const ServerView = Schema.TaggedUnion({
  Initializing: {},
  Stopped: {},
  Starting: { port: Schema.Int },
  Listening: { port: Schema.Int },
  Failed: { port: Schema.Int, reason: Schema.String },
})

export type ServerView = typeof ServerView.Type

const failureReason = (cause: Cause.Cause<SocketServer.SocketServerError>) =>
  Cause.findErrorOption(cause).pipe(
    Option.map(serverFailureReason),
    Option.orElse(() =>
      cause.pipe(
        Cause.prettyErrors,
        Array.head,
        Option.map((error) => error.message),
      ),
    ),
    Option.getOrElse(() => "No failure details were reported."),
  )

const toServerView = ServerStatus.$match({
  Stopped: () => ServerView.cases.Stopped.make({}),
  Starting: ({ port }) => ServerView.cases.Starting.make({ port }),
  Listening: ({ port }) => ServerView.cases.Listening.make({ port }),
  Failed: ({ port, cause }) => ServerView.cases.Failed.make({ port, reason: failureReason(cause) }),
})

const stamped = <A>(stream: Stream.Stream<A>) =>
  stream.pipe(Stream.mapEffect((value) => Effect.map(DateTime.now, (at) => ({ ...value, at }))))

const serverChanges = createEffectEventStreamLogic(
  Stream.unwrap(
    DevToolsClients.useSync((clients) =>
      stamped(
        clients.status.pipe(
          Stream.map((status) => ({ type: "SERVER.CHANGED" as const, server: toServerView(status) })),
        ),
      ),
    ),
  ),
)

const clientChanges = createEffectEventStreamLogic(
  Stream.unwrap(
    DevToolsClients.useSync((clients) =>
      stamped(clients.clients.pipe(Stream.map((view) => Struct.assign({ type: "CLIENTS.CHANGED" as const }, view)))),
    ),
  ),
)

export const ConnectionEvent = Schema.TaggedUnion({
  ServerListening: { port: Schema.Int },
  ServerStopped: {},
  ServerFailed: { port: Schema.Int, reason: Schema.String },
  ClientConnected: { client: ClientInfo },
  ClientDisconnected: { client: ClientInfo },
  ClientActivated: { client: ClientInfo },
})

export type ConnectionEvent = typeof ConnectionEvent.Type

const LogEntry = Schema.Struct({ id: Schema.Int, at: Schema.DateTimeUtc, event: ConnectionEvent })

export type LogEntry = typeof LogEntry.Type

export const logCapacity = 50

const serverEvent = (server: ServerView): Option.Option<ConnectionEvent> =>
  ServerView.match(server, {
    Initializing: () => Option.none(),
    Stopped: () => Option.some(ConnectionEvent.cases.ServerStopped.make({})),
    Starting: () => Option.none(),
    Listening: ({ port }) => Option.some(ConnectionEvent.cases.ServerListening.make({ port })),
    Failed: ({ port, reason }) => Option.some(ConnectionEvent.cases.ServerFailed.make({ port, reason })),
  })

const serverEvents = (before: ServerView, after: ServerView) =>
  ServerView.guards.Initializing(before) && ServerView.guards.Stopped(after)
    ? []
    : serverEvent(after).pipe(
        Option.filter((event) => !Equal.equals(serverEvent(before), Option.some(event))),
        Option.toArray,
      )

const withoutClients = (clients: ReadonlyArray<ClientInfo>, others: ReadonlyArray<ClientInfo>) =>
  Array.filter(clients, (client) => !Array.some(others, (other) => other.id === client.id))

const clientEvents = (
  before: { readonly clients: ReadonlyArray<ClientInfo>; readonly active: Option.Option<ClientId> },
  after: ClientsView,
): ReadonlyArray<ConnectionEvent> => {
  const activated = Option.filter(after.active, (id) => !Option.contains(before.active, id)).pipe(
    Option.flatMap((id) => Array.findFirst(after.clients, (client) => client.id === id)),
  )

  return [
    ...activated.pipe(
      Option.map((client) => ConnectionEvent.cases.ClientActivated.make({ client })),
      Option.toArray,
    ),
    ...Array.map(withoutClients(after.clients, before.clients), (client) =>
      ConnectionEvent.cases.ClientConnected.make({ client }),
    ),
    ...Array.map(withoutClients(before.clients, after.clients), (client) =>
      ConnectionEvent.cases.ClientDisconnected.make({ client }),
    ),
  ]
}

const logged = (log: ReadonlyArray<LogEntry>, at: DateTime.Utc, events: ReadonlyArray<ConnectionEvent>) => {
  const newest = Option.match(Array.head(log), {
    onNone: () => events.length,
    onSome: (latest) => latest.id + events.length,
  })

  return Array.take([...Array.map(events, (event, index) => ({ id: newest - index, at, event })), ...log], logCapacity)
}

const startServer = createEffectLogic(
  SessionWrites.use((writes) => writes.startServer(tuiConsumer)).pipe(reportSessionFailure),
)

const stopServer = createEffectLogic(
  SessionWrites.use((writes) => writes.stopServer(tuiConsumer)).pipe(reportSessionFailure),
)

const toggleServer = createEffectLogic(
  SessionWrites.use((writes) => writes.toggleServer(tuiConsumer)).pipe(reportSessionFailure),
)

const SelectedClient = Schema.Struct({ id: ClientId })

const selectClient = createEffectLogic({
  schemas: { input: SelectedClient },
  effect: ({ input }) =>
    SessionWrites.use((writes) => writes.selectClient(tuiConsumer, input.id)).pipe(reportSessionFailure),
})

const clampCursor = (cursor: number, clients: ReadonlyArray<ClientInfo>) =>
  Number.clamp(cursor, { minimum: 0, maximum: Number.max(clients.length - 1, 0) })

const NoPayload = Schema.Struct({})

const ClientsContext = Schema.Struct({
  server: ServerView,
  clients: Schema.Array(ClientInfo),
  active: Schema.Option(ClientId),
  cursor: Schema.Int,
  queuedToggles: Schema.Int,
  log: Schema.Array(LogEntry),
  detailsScroll: Schema.Int,
  listScroll: Schema.Int,
  viewport: Schema.Option(Viewport),
  logRows: Schema.Option(Schema.Int),
})

export type ClientsContext = typeof ClientsContext.Type

export const selectedClient = (context: Pick<ClientsContext, "clients" | "cursor">) =>
  Array.get(context.clients, context.cursor)

const selectedId = (context: Pick<ClientsContext, "clients" | "cursor">) =>
  Option.map(selectedClient(context), (client) => client.id)

export const DetailValue = Schema.TaggedUnion({
  Text: { text: Schema.String },
  Since: { at: Schema.DateTimeUtc },
})

export type DetailValue = typeof DetailValue.Type

export const DetailLine = Schema.TaggedUnion({
  Heading: { text: Schema.String },
  Note: { text: Schema.String },
  Fact: { label: Schema.String, value: DetailValue },
  Blank: {},
})

export type DetailLine = typeof DetailLine.Type

const heading = (text: string) => DetailLine.cases.Heading.make({ text })

const fact = (label: string, text: string) =>
  DetailLine.cases.Fact.make({ label, value: DetailValue.cases.Text.make({ text }) })

const blank = DetailLine.cases.Blank.make({})

const clientUrl = (server: ServerView, client: ClientInfo) =>
  ServerView.match(server, {
    Initializing: () => "unavailable until server status is known",
    Stopped: () => "unavailable while the server is stopped",
    Starting: () => "unavailable until the server listens",
    Listening: ({ port }) => `ws://localhost:${port}/?name=${encodeURIComponent(client.name)}`,
    Failed: () => "unavailable: the server failed to start",
  })

const clientLines = (context: ClientsContext, client: ClientInfo): ReadonlyArray<DetailLine> => {
  const active = Option.contains(context.active, client.id)

  return [
    heading(`${client.name} · #${client.id}${active ? " · active" : ""}`),
    DetailLine.cases.Fact.make({ label: "Connected", value: DetailValue.cases.Since.make({ at: client.connectedAt }) }),
    fact("URL", clientUrl(context.server, client)),
    blank,
    DetailLine.cases.Note.make({ text: "Metrics poll the active client." }),
    DetailLine.cases.Note.make({ text: "The Tracer shows spans from every client." }),
    blank,
  ]
}

const serverStatus = ServerView.match({
  Initializing: () => "initializing",
  Stopped: () => "stopped",
  Starting: ({ port }) => `starting on port ${port}`,
  Listening: ({ port }) => `listening on port ${port}`,
  Failed: ({ port }) => `failed to start on port ${port}`,
})

const serverLines = (context: ClientsContext): ReadonlyArray<DetailLine> => [
  heading("Server"),
  fact("Status", serverStatus(context.server)),
  ...ServerView.match(context.server, {
    Initializing: () => [],
    Stopped: () => [],
    Starting: () => [],
    Listening: () => [],
    Failed: ({ reason }) => [fact("Reason", reason)],
  }),
  fact("Clients", `${context.clients.length} connected`),
]

export const clientDetails = (context: ClientsContext): ReadonlyArray<DetailLine> => [
  ...Option.match(selectedClient(context), {
    onNone: () => [DetailLine.cases.Note.make({ text: "No client selected." }), blank],
    onSome: (client) => clientLines(context, client),
  }),
  ...serverLines(context),
]

export const detailsOffset = (context: ClientsContext) =>
  Number.clamp(context.detailsScroll, { minimum: 0, maximum: Number.max(clientDetails(context).length - 1, 0) })

export const shownDetails = (context: ClientsContext) =>
  Function.pipe(clientDetails(context), numberLines, Array.drop(detailsOffset(context)))

const scrollDetails = (context: ClientsContext, by: number) =>
  detailsOffset({ ...context, detailsScroll: detailsOffset(context) + by })

type Reselection = Partial<Pick<ClientsContext, "clients" | "active" | "cursor" | "log" | "viewport">>

const reselected = (context: ClientsContext, change: Reselection) => {
  const next = { ...context, ...change }

  return {
    ...change,
    listScroll: Option.match(next.viewport, {
      onNone: () => 0,
      onSome: (viewport) =>
        scrollTopFor(
          next.listScroll,
          next.cursor,
          next.clients.length,
          clientListRows(viewport, next.clients.length, next.log.length),
        ),
    }),
    detailsScroll: Equal.equals(selectedId(context), selectedId(next)) ? next.detailsScroll : 0,
  }
}

const clientsSelected = (context: Pick<ClientsContext, "clients" | "cursor">): Option.Option<Selected> =>
  Option.map(selectedClient(context), (client) => ({
    copy: Option.some({ name: "the client name", text: client.name }),
    location: Result.fail("Clients have no source location"),
  }))

export const clientsMachine = setupEffect({
  schemas: {
    context: ClientsContext,
    events: {
      "SERVER.START": NoPayload,
      "SERVER.STOP": NoPayload,
      "SERVER.TOGGLE": NoPayload,
      "SERVER.CHANGED": Schema.Struct({ server: ServerView, at: Schema.DateTimeUtc }),
      "CLIENTS.CHANGED": Schema.Struct({ ...ClientsView.fields, at: Schema.DateTimeUtc }),
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CLIENT.ACTIVATE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "VIEWPORT.RESIZED": Viewport,
      "LOG.RESIZED": Schema.Struct({ rows: Schema.Int }),
      ...selectionEvents,
    },
  },
  actions: selectionActions(clientsSelected),
  actors: { serverChanges, clientChanges, startServer, stopServer, toggleServer, selectClient },
  states: {
    selectingClient: { schemas: { input: SelectedClient } },
  },
}).createMachine({
  id: "clients",
  context: {
    server: ServerView.cases.Initializing.make({}),
    clients: [],
    active: Option.none(),
    cursor: 0,
    queuedToggles: 0,
    log: [],
    detailsScroll: 0,
    listScroll: 0,
    viewport: Option.none(),
    logRows: Option.none(),
  },
  invoke: [{ src: "serverChanges" }, { src: "clientChanges" }],
  on: {
    "SERVER.CHANGED": ({ context, event }) => ({
      context: {
        server: event.server,
        ...reselected(context, { log: logged(context.log, event.at, serverEvents(context.server, event.server)) }),
      },
    }),
    "CLIENTS.CHANGED": ({ context, event }) => ({
      context: reselected(context, {
        clients: event.clients,
        active: event.active,
        cursor: clampCursor(context.cursor, event.clients),
        log: logged(context.log, event.at, clientEvents(context, event)),
      }),
    }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: { detailsScroll: scrollDetails(context, 1) } }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: { detailsScroll: scrollDetails(context, -1) } }),
    "VIEWPORT.RESIZED": ({ context, event }) => ({
      context: reselected(context, { viewport: Option.some({ columns: event.columns, rows: event.rows }) }),
    }),
    "LOG.RESIZED": ({ event }) => ({ context: { logRows: Option.some(event.rows) } }),
    "CURSOR.NEXT": ({ context }) => ({
      context: reselected(context, { cursor: clampCursor(context.cursor + 1, context.clients) }),
    }),
    "CURSOR.PREV": ({ context }) => ({
      context: reselected(context, { cursor: clampCursor(context.cursor - 1, context.clients) }),
    }),
    "SERVER.TOGGLE": ({ context }) => ({ context: { queuedToggles: context.queuedToggles + 1 } }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "idle",
  states: {
    idle: {
      always: ({ context }) =>
        context.queuedToggles > 0
          ? { target: "togglingServer", context: { queuedToggles: context.queuedToggles - 1 } }
          : undefined,
      on: {
        "SERVER.START": { target: "startingServer" },
        "SERVER.STOP": { target: "stoppingServer" },
        "CLIENT.ACTIVATE": ({ context }) =>
          Option.match(selectedClient(context), {
            onNone: () => undefined,
            onSome: (client) => ({ target: "selectingClient", input: { id: client.id } }),
          }),
      },
    },
    startingServer: {
      invoke: { src: "startServer", onDone: { target: "idle" }, onError: { target: "idle" } },
    },
    stoppingServer: {
      invoke: { src: "stopServer", onDone: { target: "idle" }, onError: { target: "idle" } },
    },
    togglingServer: {
      invoke: { src: "toggleServer", onDone: { target: "idle" }, onError: { target: "idle" } },
    },
    selectingClient: {
      invoke: {
        src: "selectClient",
        input: ({ input }) => input,
        onDone: { target: "idle" },
        onError: { target: "idle" },
      },
    },
  },
})

export type ClientsEvent = EventFromLogic<typeof clientsMachine>
