import * as Array from "effect/Array"
import type * as DateTime from "effect/DateTime"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { ServerView } from "@efftui/clients/server-view.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"

import { clientListRows } from "./layout.ts"

export type ConnectionEvent = typeof ConnectionEvent.Type

export const ConnectionEvent = Schema.TaggedUnion({
  ServerListening: { port: Schema.Int },
  ServerStopped: {},
  ServerFailed: { port: Schema.Int, reason: Schema.String },
  ClientConnected: { client: DevToolsDomain.ClientInfo },
  ClientDisconnected: { client: DevToolsDomain.ClientInfo },
  ClientActivated: { client: DevToolsDomain.ClientInfo },
})

export type LogEntry = typeof LogEntry.Type

const LogEntry = Schema.Struct({ id: Schema.Int, at: Schema.DateTimeUtc, event: ConnectionEvent })

const logCapacity = 50

const serverEvent = (server: ServerView): Option.Option<ConnectionEvent> =>
  ServerView.match(server, {
    Initializing: () => Option.none(),
    Stopped: () => Option.some(ConnectionEvent.cases.ServerStopped.make({})),
    Starting: () => Option.none(),
    Listening: (listening) => Option.some(ConnectionEvent.cases.ServerListening.make({ port: listening.port })),
    Failed: (failed) =>
      Option.some(ConnectionEvent.cases.ServerFailed.make({ port: failed.port, reason: failed.reason })),
  })

const serverEvents = (before: ServerView, after: ServerView) =>
  ServerView.guards.Initializing(before) && ServerView.guards.Stopped(after)
    ? []
    : serverEvent(after).pipe(
        Option.filter((event) => !Equal.equals(serverEvent(before), Option.some(event))),
        Option.toArray,
      )

const withoutClients = (
  clients: ReadonlyArray<DevToolsDomain.ClientInfo>,
  others: ReadonlyArray<DevToolsDomain.ClientInfo>,
) => Array.filter(clients, (client) => !Array.some(others, (other) => other.id === client.id))

const clientEvents = (
  before: {
    readonly clients: ReadonlyArray<DevToolsDomain.ClientInfo>
    readonly active: Option.Option<DevToolsDomain.ClientId>
  },
  after: DevToolsDomain.ClientsView,
): ReadonlyArray<ConnectionEvent> => {
  const activated = after.active.pipe(
    Option.filter((id) => !Option.contains(before.active, id)),
    Option.flatMap((id) => Array.findFirst(after.clients, (client) => client.id === id)),
    Option.toArray,
  )

  const connected = withoutClients(after.clients, before.clients)
  const disconnected = withoutClients(before.clients, after.clients)

  return [
    ...Array.map(activated, (client) => ConnectionEvent.cases.ClientActivated.make({ client })),
    ...Array.map(connected, (client) => ConnectionEvent.cases.ClientConnected.make({ client })),
    ...Array.map(disconnected, (client) => ConnectionEvent.cases.ClientDisconnected.make({ client })),
  ]
}

const logged = (log: ReadonlyArray<LogEntry>, at: DateTime.Utc, events: ReadonlyArray<ConnectionEvent>) => {
  const newest = Option.match(Array.head(log), {
    onNone: () => events.length,
    onSome: (latest) => latest.id + events.length,
  })

  return Array.take([...Array.map(events, (event, index) => ({ id: newest - index, at, event })), ...log], logCapacity)
}

const clampCursor = (cursor: number, clients: ReadonlyArray<DevToolsDomain.ClientInfo>) =>
  Number.clamp(cursor, { minimum: 0, maximum: Number.max(clients.length - 1, 0) })

export type ClientsState = typeof ClientsState.Type

export const ClientsState = Schema.Struct({
  server: ServerView,
  clients: Schema.Array(DevToolsDomain.ClientInfo),
  active: DevToolsDomain.ClientId.pipe(Schema.Option),
  cursor: Schema.Int,
  log: Schema.Array(LogEntry),
  detailsScroll: Schema.Int,
  listScroll: Schema.Int,
  viewport: Viewport.pipe(Schema.Option),
  logRows: Schema.Int.pipe(Schema.Option),
})

export const initialState: ClientsState = {
  server: ServerView.cases.Initializing.make({}),
  clients: [],
  active: Option.none(),
  cursor: 0,
  log: [],
  detailsScroll: 0,
  listScroll: 0,
  viewport: Option.none(),
  logRows: Option.none(),
}

export const selectedClient = (state: Pick<ClientsState, "clients" | "cursor">) =>
  Array.get(state.clients, state.cursor)

const selectedId = Function.flow(
  selectedClient,
  Option.map((client) => client.id),
)

export type DetailValue = typeof DetailValue.Type

export const DetailValue = Schema.TaggedUnion({
  Text: { text: Schema.String },
  Since: { at: Schema.DateTimeUtc },
})

export type DetailLine = typeof DetailLine.Type

export const DetailLine = Schema.TaggedUnion({
  Heading: { text: Schema.String },
  Note: { text: Schema.String },
  Fact: { label: Schema.String, value: DetailValue },
  Blank: {},
})

const heading = (text: string) => DetailLine.cases.Heading.make({ text })

const fact = (label: string, text: string) =>
  DetailLine.cases.Fact.make({ label, value: DetailValue.cases.Text.make({ text }) })

const blank = DetailLine.cases.Blank.make({})

const clientUrl = (server: ServerView, client: DevToolsDomain.ClientInfo) =>
  ServerView.match(server, {
    Initializing: () => "unavailable until server status is known",
    Stopped: () => "unavailable while the server is stopped",
    Starting: () => "unavailable until the server listens",
    Listening: (listening) => `ws://localhost:${listening.port}/?name=${encodeURIComponent(client.name)}`,
    Failed: () => "unavailable: the server failed to start",
  })

const clientLines = (state: ClientsState, client: DevToolsDomain.ClientInfo): ReadonlyArray<DetailLine> => {
  const active = Option.contains(state.active, client.id)

  return [
    heading(`${client.name} · #${client.id}${active ? " · active" : ""}`),
    DetailLine.cases.Fact.make({ label: "Connected", value: DetailValue.cases.Since.make({ at: client.connectedAt }) }),
    fact("URL", clientUrl(state.server, client)),
    blank,
    DetailLine.cases.Note.make({ text: "Metrics poll the active client." }),
    DetailLine.cases.Note.make({ text: "The Tracer shows spans from every client." }),
    blank,
  ]
}

const serverStatus = ServerView.match({
  Initializing: () => "initializing",
  Stopped: () => "stopped",
  Starting: (server) => `starting on port ${server.port}`,
  Listening: (server) => `listening on port ${server.port}`,
  Failed: (server) => `failed to start on port ${server.port}`,
})

const serverLines = (state: ClientsState): ReadonlyArray<DetailLine> => [
  heading("Server"),
  fact("Status", serverStatus(state.server)),
  ...ServerView.match(state.server, {
    Initializing: () => [],
    Stopped: () => [],
    Starting: () => [],
    Listening: () => [],
    Failed: (server) => [fact("Reason", server.reason)],
  }),
  fact("Clients", `${state.clients.length} connected`),
]

export const clientDetails = (state: ClientsState): ReadonlyArray<DetailLine> => [
  ...Option.match(selectedClient(state), {
    onNone: () => [DetailLine.cases.Note.make({ text: "No client selected." }), blank],
    onSome: (client) => clientLines(state, client),
  }),
  ...serverLines(state),
]

export const detailsOffset = (state: ClientsState) =>
  Number.clamp(state.detailsScroll, { minimum: 0, maximum: Number.max(clientDetails(state).length - 1, 0) })

export const shownDetails = (state: ClientsState) =>
  Function.pipe(clientDetails(state), numberLines, Array.drop(detailsOffset(state)))

type Reselection = Partial<Pick<ClientsState, "clients" | "active" | "cursor" | "log" | "viewport">>

const reselected = (state: ClientsState, change: Reselection) => {
  const next = { ...state, ...change }

  return {
    ...change,
    listScroll: Option.match(next.viewport, {
      onNone: () => 0,
      onSome: (viewport) =>
        scrollTopFor(next.listScroll, {
          selectedIndex: next.cursor,
          rowCount: next.clients.length,
          viewportRows: clientListRows(viewport, { clients: next.clients.length, logEntries: next.log.length }),
        }),
    }),
    detailsScroll: Equal.equals(selectedId(state), selectedId(next)) ? next.detailsScroll : 0,
  }
}

export const serverChanged: {
  (server: ServerView, at: DateTime.Utc): (state: ClientsState) => Partial<ClientsState>
  (state: ClientsState, server: ServerView, at: DateTime.Utc): Partial<ClientsState>
} = Function.dual(3, (state: ClientsState, server: ServerView, at: DateTime.Utc): Partial<ClientsState> => ({
  server,
  ...reselected(state, { log: logged(state.log, at, serverEvents(state.server, server)) }),
}))

export const clientsChanged: {
  (view: DevToolsDomain.ClientsView, at: DateTime.Utc): (state: ClientsState) => Partial<ClientsState>
  (state: ClientsState, view: DevToolsDomain.ClientsView, at: DateTime.Utc): Partial<ClientsState>
} = Function.dual(3, (state: ClientsState, view: DevToolsDomain.ClientsView, at: DateTime.Utc): Partial<ClientsState> =>
  reselected(state, {
    clients: view.clients,
    active: view.active,
    cursor: clampCursor(state.cursor, view.clients),
    log: logged(state.log, at, clientEvents(state, view)),
  }),
)

export const cursorMoved: {
  (by: number): (state: ClientsState) => Partial<ClientsState>
  (state: ClientsState, by: number): Partial<ClientsState>
} = Function.dual(2, (state: ClientsState, by: number): Partial<ClientsState> =>
  reselected(state, { cursor: clampCursor(state.cursor + by, state.clients) }),
)

export const bodyResized: {
  (viewport: Viewport): (state: ClientsState) => Partial<ClientsState>
  (state: ClientsState, viewport: Viewport): Partial<ClientsState>
} = Function.dual(2, (state: ClientsState, viewport: Viewport): Partial<ClientsState> =>
  reselected(state, { viewport: Option.some(viewport) }),
)

export const detailsScrolled: {
  (by: number): (state: ClientsState) => Partial<ClientsState>
  (state: ClientsState, by: number): Partial<ClientsState>
} = Function.dual(2, (state: ClientsState, by: number): Partial<ClientsState> => ({
  detailsScroll: detailsOffset({ ...state, detailsScroll: detailsOffset(state) + by }),
}))

export const clientsSelected = (state: Pick<ClientsState, "clients" | "cursor">): Option.Option<Selected> =>
  Option.map(selectedClient(state), (client) => ({
    copy: Option.some({ name: "the client name", text: client.name }),
    location: Result.fail("Clients have no source location"),
  }))
