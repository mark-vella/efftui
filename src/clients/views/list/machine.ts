import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { ServerView, toServerView } from "@efftui/clients/server-view.ts"
import { reportSessionFailure, selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ClientsView } from "@efftui/devtools/domain.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { createEffectLogic, createEffectEventStreamLogic, setupEffect } from "@xstate/effect"

import * as State from "./state.ts"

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

const NoPayload = Schema.Struct({})

const ClientsContext = Schema.Struct({ ...State.ClientsState.fields, queuedToggles: Schema.Int })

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
  actions: selectionActions(State.clientsSelected),
  actors: { serverChanges, clientChanges, startServer, stopServer, toggleServer, selectClient },
  states: {
    selectingClient: { schemas: { input: SelectedClient } },
  },
}).createMachine({
  id: "clients",
  context: { ...State.initialState, queuedToggles: 0 },
  invoke: [{ src: "serverChanges" }, { src: "clientChanges" }],
  on: {
    "SERVER.CHANGED": ({ context, event }) => ({ context: State.serverChanged(context, event.server, event.at) }),
    "CLIENTS.CHANGED": ({ context, event }) => ({ context: State.clientsChanged(context, event, event.at) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsScrolled(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsScrolled(context, -1) }),
    "VIEWPORT.RESIZED": ({ context, event }) => ({
      context: State.bodyResized(context, { columns: event.columns, rows: event.rows }),
    }),
    "LOG.RESIZED": ({ event }) => ({ context: { logRows: Option.some(event.rows) } }),
    "CURSOR.NEXT": ({ context }) => ({ context: State.cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: State.cursorMoved(context, -1) }),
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
          Option.match(State.selectedClient(context), {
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
