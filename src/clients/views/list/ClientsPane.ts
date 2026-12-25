import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Mount from "effect/ui/Mount"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Viewport } from "@efftui/app/scroll.ts"
import { Pane } from "@efftui/app/state.ts"
import { surfaces } from "@efftui/app/surfaces.ts"
import { ServerView, toServerView } from "@efftui/clients/server-view.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { onCommands, readEnd } from "@efftui/keymap/KeyCommands.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { padEndToCells } from "@efftui/ui/display-text.ts"
import { paneFrame } from "@efftui/ui/frame.ts"
import { Measure } from "@efftui/ui/measured.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"
import { TextAttributes } from "@opentui/core"

import { elapsedSince } from "./elapsed.ts"
import { clientsLayout } from "./layout.ts"
import { clientWindow, shownLog } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof ClientsMessage.Type

export const ClientsMessage = UiSchema.TaggedEnum({
  ChangedServer: { server: ServerView, at: Schema.DateTimeUtc },
  ChangedClients: { view: DevToolsDomain.ClientsView, at: Schema.DateTimeUtc },
  PassedSecond: { now: Schema.DateTimeUtc },
  PressedStartServer: {},
  PressedStopServer: {},
  PressedToggleServer: {},
  PressedActivate: {},
  PressedCopy: {},
  PressedReveal: {},
  MovedCursor: { by: Schema.Int },
  ScrolledDetails: { by: Schema.Int },
  ResizedBody: { body: Viewport },
  ResizedLog: { rows: Schema.Int },
  CompletedWriteSession: {},
})

/** What the pane read of the server and its clients, for the header, which shows it in the same frame. */
export const ClientsEvents = UiSchema.TaggedEnum({
  ChangedServer: { server: ServerView },
  ChangedClients: { view: DevToolsDomain.ClientsView },
})

export type ClientsModel = typeof ClientsModel.Type

export const ClientsModel = Schema.Struct({
  ...State.ClientsState.fields,
  now: Schema.DateTimeUtc,
  writes: Schema.Int,
})

const SessionWrite = Schema.TaggedUnion({
  StartServer: {},
  StopServer: {},
  ToggleServer: {},
  SelectClient: { id: DevToolsDomain.ClientId },
})

/**
 * Changes the DevTools server or the active client, one write at a time in the order they were asked for. A write ends
 * after the read that asked for it, so the pane is busy for the rest of that read even when the write takes no time.
 */
class WriteSession extends Command.Service<WriteSession>()("clients/WriteSession", {
  args: { write: SessionWrite },
  success: ClientsMessage,
  mode: "queue",
}) {}

const writeSessionLayer = WriteSession.toLayer(
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const requests = yield* CommandRequests.CommandRequests

    const written = SessionWrite.match({
      StartServer: () => Effect.asVoid(writes.startServer(tuiConsumer)),
      StopServer: () => Effect.asVoid(writes.stopServer(tuiConsumer)),
      ToggleServer: () => Effect.asVoid(writes.toggleServer(tuiConsumer)),
      SelectClient: (client) => Effect.asVoid(writes.selectClient(tuiConsumer, client.id)),
    })

    return (args) =>
      written(args.write).pipe(
        CommandRequests.reportSessionFailure,
        Effect.provideService(CommandRequests.CommandRequests, requests),
        Effect.exit,
        Effect.andThen(readEnd),
        Effect.as(ClientsMessage.CompletedWriteSession()),
      )
  }),
)

const serverChanges = Subscription.make(
  "DevToolsClients.status",
  DevToolsClients.pipe(
    Effect.map((clients) =>
      Stream.mapEffect(clients.status, (current) =>
        Effect.map(DateTime.now, (at) => ClientsMessage.ChangedServer({ server: toServerView(current), at })),
      ),
    ),
    Stream.unwrap,
  ),
)

const clientChanges = Subscription.make(
  "DevToolsClients.clients",
  DevToolsClients.pipe(
    Effect.map((devToolsClients) =>
      Stream.mapEffect(devToolsClients.clients, (view) =>
        Effect.map(DateTime.now, (at) => ClientsMessage.ChangedClients({ view, at })),
      ),
    ),
    Stream.unwrap,
  ),
)

const seconds = Subscription.make(
  "seconds",
  Stream.fromEffectSchedule(DateTime.now, Schedule.spaced("1 second")).pipe(
    Stream.map((now) => ClientsMessage.PassedSecond({ now })),
  ),
)

const FACT_LABEL_CELLS = 10

const LOG_SUBJECT_CELLS = 26

const unmeasured = { columns: 0, rows: 0 }

const epoch = Option.getOrThrow(DateTime.make(0))

const clockTime = DateTime.formatLocal({ hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })

type H = OpenTui.H<Message>

const serverLine = (h: H, theme: Theme, server: ServerView) =>
  ServerView.match(server, {
    Initializing: () => safeText(h, { fg: theme.textMuted }, "Initializing server status"),
    Stopped: () => safeText(h, { fg: theme.warning }, "Server stopped"),
    Starting: (starting) => safeText(h, { fg: theme.info }, `Starting server on port ${starting.port}`),
    Listening: (listening) => safeText(h, { fg: theme.success }, `Server listening on port ${listening.port}`),
    Failed: (failed) =>
      h.box
        .style({ flexDirection: "column", flexShrink: 0 })
        .children(
          safeText(h, { fg: theme.error }, `Error starting server on port ${failed.port}`),
          safeText(h, { fg: theme.textMuted }, failed.reason),
        ),
  })

const startHint = (h: H, theme: Theme, keys: CommandKeys) => {
  const startKeys = keys[CommandMap.server_start]

  return (
    startKeys !== undefined &&
    safeText(h, { fg: theme.textMuted }, "Start it with ", { text: startKeys, fg: theme.accent })
  )
}

const connectHelp = (h: H, theme: Theme, port: number) =>
  h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, "No clients connected."),
      safeText(
        h,
        { fg: theme.textMuted },
        "Start this TUI before your app: the DevTools client connects once, when its layer starts.",
      ),
      safeText(h, { fg: theme.textMuted }, "Name your app with a name parameter on its DevTools URL:"),
      safeText(h, { fg: theme.accent }, "  DevTools.layer("),
      safeText(h, { fg: theme.accent }, `    "ws://localhost:${port}/?name=my-app"`),
      safeText(h, { fg: theme.accent }, "  )"),
    )

const withoutClients = (h: H, theme: Theme, shown: { readonly server: ServerView; readonly keys: CommandKeys }) =>
  ServerView.match(shown.server, {
    Initializing: () => null,
    Stopped: () => startHint(h, theme, shown.keys),
    Starting: () => null,
    Listening: (listening) => connectHelp(h, theme, listening.port),
    Failed: () => startHint(h, theme, shown.keys),
  })

const clientRow = (
  h: H,
  theme: Theme,
  row: {
    readonly client: DevToolsDomain.ClientInfo
    readonly active: boolean
    readonly underCursor: boolean
    readonly now: DateTime.Utc
  },
) =>
  h.box
    .key(`${row.client.id}`)
    .style({ height: 1, flexDirection: "row", backgroundColor: row.underCursor ? theme.selection : theme.background })
    .children(
      safeText(
        h,
        { wrapMode: "none", truncate: true, fg: theme.text },
        `${row.underCursor ? "▸" : " "} `,
        { text: row.active ? "●" : "○", fg: row.active ? theme.success : theme.textMuted },
        ` ${row.client.name}`,
        {
          text: `  #${row.client.id}  connected ${elapsedSince(row.client.connectedAt, row.now)} ago`,
          fg: theme.textMuted,
        },
      ),
    )

const clientList = (h: H, theme: Theme, model: ClientsModel) => {
  const window = clientWindow(model)

  return h.box.style({ flexDirection: "column", flexShrink: 0 }).children(
    Array.map(window.clients, (client, index) =>
      clientRow(h, theme, {
        client,
        active: Option.contains(model.active, client.id),
        underCursor: index === window.cursor,
        now: model.now,
      }),
    ),
  )
}

const clientName = (client: DevToolsDomain.ClientInfo) => `${client.name} #${client.id}`

type LogLine = {
  readonly subject: string
  readonly text: string
  readonly tone: "muted" | "warning" | "error"
}

const logLine = Match.type<State.ConnectionEvent>().pipe(
  Match.withReturnType<LogLine>(),
  Match.tagsExhaustive({
    ServerListening: (event) => ({ subject: "server", text: `listening on port ${event.port}`, tone: "muted" }),
    ServerStopped: () => ({ subject: "server", text: "stopped", tone: "warning" }),
    ServerFailed: (event) => ({
      subject: "server",
      text: `failed to start on port ${event.port}: ${event.reason}`,
      tone: "error",
    }),
    ClientConnected: (event) => ({ subject: clientName(event.client), text: "connected", tone: "muted" }),
    ClientDisconnected: (event) => ({
      subject: clientName(event.client),
      text: "disconnected",
      tone: "warning",
    }),
    ClientActivated: (event) => ({ subject: clientName(event.client), text: "made active", tone: "muted" }),
  }),
)

const logRow = (h: H, theme: Theme, entry: State.LogEntry) => {
  const { subject, text, tone } = logLine(entry.event)
  const tones = { muted: theme.textMuted, warning: theme.warning, error: theme.error }

  return textLine(
    h,
    { fg: theme.textMuted },
    `  ${clockTime(entry.at)} `,
    { text: padEndToCells(subject, LOG_SUBJECT_CELLS), fg: theme.text },
    { text: ` ${text}`, fg: tones[tone] },
  ).key(`${entry.id}`)
}

const logHeading = (shown: number, total: number) =>
  shown === total ? `Connection log · ${total} newest first` : `Connection log · newest ${shown} of ${total}`

const connectionLog = (h: H, theme: Theme, model: ClientsModel) => {
  const entries = shownLog(model)

  return h.box
    .style({ flexDirection: "column", flexGrow: 1, flexBasis: 0, overflow: "hidden" })
    .onMount(Measure().pipe(Mount.map((size) => ClientsMessage.ResizedLog({ rows: size.rows }))))
    .children(
      textLine(h, { fg: theme.primary, attributes: TextAttributes.BOLD }, logHeading(entries.length, model.log.length)),
      Array.map(entries, (entry) => logRow(h, theme, entry)),
    )
}

const factValue = (value: State.DetailValue, now: DateTime.Utc) =>
  State.DetailValue.match(value, {
    Text: (written) => written.text,
    Since: (since) => `${clockTime(since.at)} · ${elapsedSince(since.at, now)} ago`,
  })

const detailRow = (h: H, theme: Theme, row: { readonly line: State.DetailLine; readonly now: DateTime.Utc }) =>
  State.DetailLine.match(row.line, {
    Heading: (heading) => textLine(h, { fg: theme.primary, attributes: TextAttributes.BOLD }, heading.text),
    Note: (note) => textLine(h, { fg: theme.textMuted }, note.text),
    Fact: (fact) =>
      textLine(
        h,
        { fg: theme.text },
        { text: padEndToCells(fact.label, FACT_LABEL_CELLS), fg: theme.textMuted },
        factValue(fact.value, row.now),
      ),
    Blank: () => h.box.style({ height: 1, flexShrink: 0 }),
  })

export const ClientsPane = OpenTui.component({
  name: "ClientsPane",
  props: Schema.Struct({ focus: Pane, active: Schema.Boolean }),
  model: ClientsModel,
  message: ClientsMessage,
  events: ClientsEvents,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
})
  .make({
    init: () => ({ ...State.initialState, now: epoch, writes: 0 }),
    subscriptions: (pane) => [
      serverChanges,
      clientChanges,
      ...(pane.props.active ? [seconds] : []),
      onCommands<Message>({
        [CommandMap.server_start]: ClientsMessage.PressedStartServer(),
        [CommandMap.server_stop]: ClientsMessage.PressedStopServer(),
        [CommandMap.server_toggle]: ClientsMessage.PressedToggleServer(),
        [CommandMap.client_next]: ClientsMessage.MovedCursor({ by: 1 }),
        [CommandMap.client_prev]: ClientsMessage.MovedCursor({ by: -1 }),
        [CommandMap.client_select]: ClientsMessage.PressedActivate(),
        ...(pane.props.active && {
          [CommandMap.details_down]: ClientsMessage.ScrolledDetails({ by: 1 }),
          [CommandMap.details_up]: ClientsMessage.ScrolledDetails({ by: -1 }),
          [CommandMap.value_copy]: ClientsMessage.PressedCopy(),
          [CommandMap.location_reveal]: ClientsMessage.PressedReveal(),
        }),
      }),
    ],
    update: ($, message) => {
      const { model } = $

      const write = (requested: typeof SessionWrite.Type) =>
        $.evolve({ writes: model.writes + 1 }).run(WriteSession.make({ write: requested }))

      const writeWhenIdle = (requested: typeof SessionWrite.Type) => (model.writes === 0 ? write(requested) : model)

      const request = (requested: CommandRequests.CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      return ClientsMessage.match(message, {
        ChangedServer: (change) =>
          $.evolve({ ...State.serverChanged(model, change.server, change.at), now: change.at }).emit(
            ClientsEvents.ChangedServer({ server: change.server }),
          ),
        ChangedClients: (change) =>
          $.evolve({ ...State.clientsChanged(model, change.view, change.at), now: change.at }).emit(
            ClientsEvents.ChangedClients({ view: change.view }),
          ),
        PassedSecond: (second) => $.evolve({ now: second.now }),
        PressedStartServer: () => writeWhenIdle(SessionWrite.cases.StartServer.make({})),
        PressedStopServer: () => writeWhenIdle(SessionWrite.cases.StopServer.make({})),
        PressedToggleServer: () => write(SessionWrite.cases.ToggleServer.make({})),
        PressedActivate: () =>
          Option.match(State.selectedClient(model), {
            onNone: () => model,
            onSome: (client) => writeWhenIdle(SessionWrite.cases.SelectClient.make({ id: client.id })),
          }),
        PressedCopy: () =>
          request(CommandRequests.CommandRequest.cases.Copy.make({ selected: State.clientsSelected(model) })),
        PressedReveal: () =>
          request(CommandRequests.CommandRequest.cases.Reveal.make({ selected: State.clientsSelected(model) })),
        MovedCursor: (move) => $.evolve(State.cursorMoved(model, move.by)),
        ScrolledDetails: (scroll) => $.evolve(State.detailsScrolled(model, scroll.by)),
        ResizedBody: (resize) => $.evolve(State.bodyResized(model, resize.body)),
        ResizedLog: (resize) => $.evolve({ logRows: Option.some(resize.rows) }),
        CompletedWriteSession: () => $.evolve({ writes: model.writes - 1 }),
      })
    },
    view: (h, model) => {
      const { theme, keys, terminal } = h.reads
      const { focus } = h.props

      const layout = model.viewport.pipe(
        Option.getOrElse(() => unmeasured),
        clientsLayout,
        shownLayout("clients", terminal),
      )

      return h.box
        .style({ flexGrow: 1, flexDirection: layout.beside ? "row" : "column" })
        .onMount(Measure().pipe(Mount.map((body) => ClientsMessage.ResizedBody({ body }))))
        .children(
          h.box
            .style({
              flexGrow: 1,
              flexDirection: "column",
              paddingX: 1,
              gap: 1,
              overflow: "hidden",
              ...paneFrame(theme, surfaces.clients.title, focus === "main"),
            })
            .children(
              serverLine(h, theme, model.server),
              Array.isReadonlyArrayEmpty(model.clients)
                ? withoutClients(h, theme, { server: model.server, keys })
                : clientList(h, theme, model),
              Array.isReadonlyArrayNonEmpty(model.log) && connectionLog(h, theme, model),
            ),
          h.box
            .style({
              width: layout.beside ? layout.details.columns : "auto",
              height: layout.beside ? "auto" : layout.details.rows,
              flexShrink: 0,
              flexDirection: "column",
              paddingX: 1,
              overflow: "hidden",
              ...paneFrame(theme, "Selected client", focus === "details"),
            })
            .children(
              Array.map(State.shownDetails(model), (numbered) =>
                detailRow(h, theme, { line: numbered.value, now: model.now }).key(`${numbered.line}`),
              ),
            ),
        )
    },
  })
  .pipe(Component.provide([writeSessionLayer, requestCommandLayer]))
