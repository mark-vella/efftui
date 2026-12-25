import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Option from "effect/Option"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import { ServerView } from "@efftui/clients/server-view.ts"
import type { ClientId, ClientInfo } from "@efftui/devtools/domain.ts"
import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { useShownLayout } from "@efftui/ui/SplitPane.tsx"
import { padEndToCells } from "@efftui/ui/display-text.ts"
import { paneFrame } from "@efftui/ui/frame.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"
import { TextAttributes } from "@opentui/core"
import type { BoxRenderable } from "@opentui/core"

import { clients, clientsPaneAtom, nowAtom } from "./atoms.ts"
import { elapsedSince } from "./elapsed.ts"
import { clientsLayout } from "./layout.ts"
import { clientWindow, shownLog } from "./pane.ts"
import { ConnectionEvent, DetailLine, DetailValue, shownDetails } from "./state.ts"
import type { ClientsState, LogEntry } from "./state.ts"

const unmeasured = { columns: 0, rows: 0 }

const FACT_LABEL_CELLS = 10

const LOG_SUBJECT_CELLS = 26

const clockTime = DateTime.formatLocal({ hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })

const ServerLine = ({ server }: { readonly server: ServerView }) => {
  const theme = useTheme()

  return ServerView.match(server, {
    Initializing: () => <SafeText fg={theme.textMuted}>Initializing server status</SafeText>,
    Stopped: () => <SafeText fg={theme.warning}>Server stopped</SafeText>,
    Starting: ({ port }) => <SafeText fg={theme.info}>{`Starting server on port ${port}`}</SafeText>,
    Listening: ({ port }) => <SafeText fg={theme.success}>{`Server listening on port ${port}`}</SafeText>,
    Failed: ({ port, reason }) => (
      <box flexDirection="column" flexShrink={0}>
        <SafeText fg={theme.error}>{`Error starting server on port ${port}`}</SafeText>
        <SafeText fg={theme.textMuted}>{reason}</SafeText>
      </box>
    ),
  })
}

const StartHint = () => {
  const theme = useTheme()

  return Option.match(useCommandKeys(CommandMap.server_start), {
    onNone: () => null,
    onSome: (keys) => (
      <SafeText fg={theme.textMuted}>
        {"Start it with "}
        <SafeSpan fg={theme.accent}>{keys}</SafeSpan>
      </SafeText>
    ),
  })
}

const NoClients = ({ port }: { readonly port: number }) => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.text}>No clients connected.</SafeText>
      <SafeText fg={theme.textMuted}>
        Start this TUI before your app: the DevTools client connects once, when its layer starts.
      </SafeText>
      <SafeText fg={theme.textMuted}>Name your app with a name parameter on its DevTools URL:</SafeText>
      <SafeText fg={theme.accent}>{"  DevTools.layer("}</SafeText>
      <SafeText fg={theme.accent}>{`    "ws://localhost:${port}/?name=my-app"`}</SafeText>
      <SafeText fg={theme.accent}>{"  )"}</SafeText>
    </box>
  )
}

type ClientRowProps = {
  readonly client: ClientInfo
  readonly active: boolean
  readonly underCursor: boolean
  readonly now: DateTime.Utc
}

const ClientRow = ({ client, active, underCursor, now }: ClientRowProps) => {
  const theme = useTheme()

  return (
    <box height={1} flexDirection="row" backgroundColor={underCursor ? theme.selection : theme.background}>
      <SafeText wrapMode="none" truncate fg={theme.text}>
        {`${underCursor ? "▸" : " "} `}
        <SafeSpan fg={active ? theme.success : theme.textMuted}>{active ? "●" : "○"}</SafeSpan>
        {` ${client.name}`}
        <SafeSpan
          fg={theme.textMuted}
        >{`  #${client.id}  connected ${elapsedSince(client.connectedAt, now)} ago`}</SafeSpan>
      </SafeText>
    </box>
  )
}

const ClientList = (props: {
  readonly clients: ReadonlyArray<ClientInfo>
  readonly active: Option.Option<ClientId>
  readonly cursor: number
}) => {
  const now = useAtomSuspense(nowAtom).value

  return (
    <box flexDirection="column" flexShrink={0}>
      {props.clients.map((client, index) => (
        <ClientRow
          key={client.id}
          client={client}
          active={Option.contains(props.active, client.id)}
          underCursor={index === props.cursor}
          now={now}
        />
      ))}
    </box>
  )
}

const WithoutClients = ({ server }: { readonly server: ServerView }) =>
  ServerView.match(server, {
    Initializing: () => null,
    Stopped: () => <StartHint />,
    Starting: () => null,
    Listening: ({ port }) => <NoClients port={port} />,
    Failed: () => <StartHint />,
  })

const clientName = (client: ClientInfo) => `${client.name} #${client.id}`

type LogLine = {
  readonly subject: string
  readonly text: string
  readonly tone: "muted" | "warning" | "error"
}

const logLine = ConnectionEvent.match({
  ServerListening: ({ port }): LogLine => ({ subject: "server", text: `listening on port ${port}`, tone: "muted" }),
  ServerStopped: (): LogLine => ({ subject: "server", text: "stopped", tone: "warning" }),
  ServerFailed: ({ port, reason }): LogLine => ({
    subject: "server",
    text: `failed to start on port ${port}: ${reason}`,
    tone: "error",
  }),
  ClientConnected: ({ client }): LogLine => ({ subject: clientName(client), text: "connected", tone: "muted" }),
  ClientDisconnected: ({ client }): LogLine => ({ subject: clientName(client), text: "disconnected", tone: "warning" }),
  ClientActivated: ({ client }): LogLine => ({ subject: clientName(client), text: "made active", tone: "muted" }),
})

const LogRow = ({ entry }: { readonly entry: LogEntry }) => {
  const theme = useTheme()
  const { subject, text, tone } = logLine(entry.event)
  const tones = { muted: theme.textMuted, warning: theme.warning, error: theme.error }

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      {`  ${clockTime(entry.at)} `}
      <SafeSpan fg={theme.text}>{padEndToCells(subject, LOG_SUBJECT_CELLS)}</SafeSpan>
      <SafeSpan fg={tones[tone]}>{` ${text}`}</SafeSpan>
    </SafeText>
  )
}

const logHeading = (shown: number, total: number) =>
  shown === total ? `Connection log · ${total} newest first` : `Connection log · newest ${shown} of ${total}`

const ConnectionLog = ({ pane }: { readonly pane: ClientsState }) => {
  const theme = useTheme()
  const send = useAtomSet(clients.send)
  const entries = shownLog(pane)

  return Array.match(pane.log, {
    onEmpty: () => null,
    onNonEmpty: () => (
      <box
        flexDirection="column"
        flexGrow={1}
        flexBasis={0}
        overflow="hidden"
        onSizeChange={function (this: BoxRenderable) {
          send({ type: "LOG.RESIZED", rows: this.height })
        }}
      >
        <SafeText
          height={1}
          flexShrink={0}
          wrapMode="none"
          truncate
          fg={theme.primary}
          attributes={TextAttributes.BOLD}
        >
          {logHeading(entries.length, pane.log.length)}
        </SafeText>
        {Array.map(entries, (entry) => (
          <LogRow key={entry.id} entry={entry} />
        ))}
      </box>
    ),
  })
}

const factValue = (value: DetailValue, now: DateTime.Utc) =>
  DetailValue.match(value, {
    Text: ({ text }) => text,
    Since: ({ at }) => `${clockTime(at)} · ${elapsedSince(at, now)} ago`,
  })

const DetailRow = ({ line, now }: { readonly line: DetailLine; readonly now: DateTime.Utc }) => {
  const theme = useTheme()

  return DetailLine.match(line, {
    Heading: ({ text }) => (
      <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.primary} attributes={TextAttributes.BOLD}>
        {text}
      </SafeText>
    ),
    Note: ({ text }) => (
      <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
        {text}
      </SafeText>
    ),
    Fact: ({ label, value }) => (
      <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.text}>
        <SafeSpan fg={theme.textMuted}>{padEndToCells(label, FACT_LABEL_CELLS)}</SafeSpan>
        {factValue(value, now)}
      </SafeText>
    ),
    Blank: () => <box height={1} flexShrink={0} />,
  })
}

export const ClientsPane = ({ title, focus }: { readonly title: string; readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(clientsPaneAtom).value
  const now = useAtomSuspense(nowAtom).value
  const send = useAtomSet(clients.send)
  const viewport = Option.getOrElse(pane.viewport, () => unmeasured)
  const layout = useShownLayout(clientsLayout(viewport), "clients")

  const window = clientWindow(pane)

  return (
    <box
      flexGrow={1}
      flexDirection={layout.beside ? "row" : "column"}
      onSizeChange={function (this: BoxRenderable) {
        send({ type: "VIEWPORT.RESIZED", columns: this.width, rows: this.height })
      }}
    >
      <box
        flexGrow={1}
        flexDirection="column"
        paddingX={1}
        gap={1}
        overflow="hidden"
        {...paneFrame(theme, title, focus === "main")}
      >
        <ServerLine server={pane.server} />
        {Array.match(pane.clients, {
          onEmpty: () => <WithoutClients server={pane.server} />,
          onNonEmpty: () => <ClientList clients={window.clients} active={pane.active} cursor={window.cursor} />,
        })}
        <ConnectionLog pane={pane} />
      </box>
      <box
        width={layout.beside ? layout.details.columns : "auto"}
        height={layout.beside ? "auto" : layout.details.rows}
        flexShrink={0}
        flexDirection="column"
        paddingX={1}
        overflow="hidden"
        {...paneFrame(theme, "Selected client", focus === "details")}
      >
        {Array.map(shownDetails(pane), (numbered) => (
          <DetailRow key={numbered.line} line={numbered.value} now={now} />
        ))}
      </box>
    </box>
  )
}
