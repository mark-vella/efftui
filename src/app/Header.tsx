import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import { Fragment } from "react"

import { useAtomSuspense } from "@effect/atom-react"
import { ServerView } from "@efftui/clients/views/list/machine.ts"
import type { ClientInfo } from "@efftui/devtools/domain.ts"
import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import type * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { spanCountsAtom } from "@efftui/tracer/views/tree/atoms.ts"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { cellWidth, endEllipsis, plural } from "@efftui/ui/display-text.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"
import { TextAttributes } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/react"

import { surfaceOrder, surfaces } from "./surfaces.ts"
import type { SurfaceId } from "./surfaces.ts"
import { switchesViews, views, viewsOf } from "./views.ts"
import type { CurrentViews } from "./views.ts"

const VIEW_SEPARATOR = " · "

const useLegend = (first: CommandId, second: CommandId, label: string) => {
  const firstKeys = useCommandKeys(first)
  const secondKeys = useCommandKeys(second)

  return Array.join([...Array.getSomes([firstKeys, secondKeys]), label], " ")
}

const serverState = (theme: Theme, server: ServerView) =>
  ServerView.match(server, {
    Initializing: () => ({ color: theme.textMuted, text: "server initializing" }),
    Stopped: () => ({ color: theme.warning, text: "server stopped" }),
    Starting: ({ port }) => ({ color: theme.info, text: `server starting on :${port}` }),
    Listening: ({ port }) => ({ color: theme.success, text: `server listening on :${port}` }),
    Failed: ({ port }) => ({ color: theme.error, text: `server failed on :${port}` }),
  })

const BRAND = " efftui "

const SEPARATOR = " · "

const fittingSegments = (segments: ReadonlyArray<string>, room: number) =>
  Array.reduce(segments, { kept: Array.empty<string>(), left: room }, ({ kept, left }, segment) => {
    const cells = cellWidth(SEPARATOR) + cellWidth(segment)

    return cells <= left ? { kept: [...kept, segment], left: left - cells } : { kept, left: 0 }
  })

const countSegments = (counts: SpanTree.SpanCounts) =>
  counts.traces === 0 ? [] : [plural(counts.traces, "trace"), plural(counts.reported, "span")]

const fewestClientCells = 6

const StatusRow = ({
  server,
  active,
  clientCount,
}: {
  readonly server: ServerView
  readonly active: Option.Option<ClientInfo>
  readonly clientCount: number
}) => {
  const theme = useTheme()
  const { width } = useTerminalDimensions()
  const counts = useAtomSuspense(spanCountsAtom).value
  const state = serverState(theme, server)

  const segments = [
    ...(Function.pipe(server, ServerView.isAnyOf(["Listening"])) ? [plural(clientCount, "client")] : []),
    ...countSegments(counts),
  ]

  const shown = fittingSegments(segments, width - cellWidth(BRAND) - 1 - cellWidth(state.text))
  const clientRoom = shown.left - cellWidth(SEPARATOR)

  const client = active.pipe(
    Option.map((activeClient) => endEllipsis(activeClient.name, clientRoom)),
    Option.filter(() => clientRoom >= fewestClientCells),
  )

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      <SafeSpan fg={theme.primary} attributes={TextAttributes.BOLD}>
        {BRAND}
      </SafeSpan>{" "}
      {Option.match(client, {
        onNone: () => "",
        onSome: (name) => <SafeSpan fg={theme.text}>{`${name}${SEPARATOR}`}</SafeSpan>,
      })}
      <SafeSpan fg={state.color}>{state.text}</SafeSpan>
      {Array.join(
        Array.map(shown.kept, (segment) => `${SEPARATOR}${segment}`),
        "",
      )}
    </SafeText>
  )
}

const SectionRow = ({ surface }: { readonly surface: SurfaceId }) => {
  const theme = useTheme()
  const legend = useLegend(CommandMap.surface_prev, CommandMap.surface_next, "section")

  return (
    <box height={1} flexShrink={0} flexDirection="row">
      <SafeText flexShrink={1} wrapMode="none" truncate fg={theme.textMuted}>
        {" "}
        {surfaceOrder.map((id) =>
          id === surface ? (
            <SafeSpan key={id} fg={theme.text} bg={theme.selection} attributes={TextAttributes.BOLD}>
              {` ${surfaces[id].sectionLabel} `}
            </SafeSpan>
          ) : (
            <SafeSpan key={id}>{` ${surfaces[id].sectionLabel} `}</SafeSpan>
          ),
        )}
      </SafeText>
      <box flexGrow={1} />
      <SafeText flexShrink={0} wrapMode="none" fg={theme.textMuted}>{`${legend} `}</SafeText>
    </box>
  )
}

const ViewRow = ({ surface, shown }: { readonly surface: SurfaceId; readonly shown: CurrentViews[SurfaceId] }) => {
  const theme = useTheme()
  const all = viewsOf(surface)
  const switches = switchesViews(surface)
  const stepLegend = useLegend(CommandMap.view_next, CommandMap.view_prev, "view")
  const legend = switches ? `${stepLegend} ${all.indexOf(shown) + 1}/${all.length}` : "only view"

  return (
    <box height={1} flexShrink={0} flexDirection="row">
      <SafeText flexShrink={1} wrapMode="none" truncate fg={theme.textMuted}>
        {"   "}
        {all.map((view, index) => (
          <Fragment key={view}>
            {index === 0 ? "" : VIEW_SEPARATOR}
            {view === shown ? (
              <SafeSpan
                fg={theme.accent}
                attributes={switches ? TextAttributes.BOLD | TextAttributes.UNDERLINE : TextAttributes.NONE}
              >
                {views[view].title}
              </SafeSpan>
            ) : (
              <SafeSpan>{views[view].title}</SafeSpan>
            )}
          </Fragment>
        ))}
      </SafeText>
      <box flexGrow={1} />
      <SafeText flexShrink={0} wrapMode="none" fg={theme.textMuted}>{`${legend} `}</SafeText>
    </box>
  )
}

export const Header = ({
  surface,
  views: current,
  server,
  active,
  clientCount,
}: {
  readonly surface: SurfaceId
  readonly views: CurrentViews
  readonly server: ServerView
  readonly active: Option.Option<ClientInfo>
  readonly clientCount: number
}) => (
  <box height={headerRows} flexShrink={0} flexDirection="column">
    <StatusRow server={server} active={active} clientCount={clientCount} />
    <SectionRow surface={surface} />
    <ViewRow surface={surface} shown={current[surface]} />
    <box height={1} flexShrink={0} />
  </box>
)
