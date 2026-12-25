import * as Array from "effect/Array"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { ForeignClaim, SessionView } from "@efftui/debug/session.ts"
import { consumerLabel } from "@efftui/debugger/domain.ts"
import { useKeyHints, usePendingKeys } from "@efftui/keymap/hooks.ts"
import type { KeyHint, StatusHint } from "@efftui/keymap/status-keys.ts"
import { RemoteConnection } from "@efftui/remote/RemoteSession.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { useTerminalDimensions } from "@opentui/react"

import packageJson from "#package.json" with { type: "json" }

import { SafeSpan, SafeText } from "./SafeText.tsx"
import { cellWidth, endEllipsis, labelText } from "./display-text.ts"
import { useTheme } from "./use-theme.ts"

type Summary = {
  readonly color: string
  readonly text: string
  readonly compact: string
  readonly within: (cells: number) => string
}

const summary = (color: string, text: string, compact: string = text): Summary => ({
  color,
  text,
  compact,
  within: (cells) => (cells <= cellWidth(compact) ? compact : endEllipsis(text, cells)),
})

const debugSummary = (theme: Theme, session: SessionView): Option.Option<Summary> =>
  SessionView.match(session, {
    Detached: () => Option.none(),
    Attaching: () => Option.some(summary(theme.info, "debug attaching")),
    Attached: ({ pause }) =>
      Option.some(
        Option.isSome(pause) ? summary(theme.warning, "debug paused") : summary(theme.success, "debug running"),
      ),
    Detaching: () => Option.some(summary(theme.textMuted, "debug detaching")),
    Failed: () => Option.some(summary(theme.error, "debug failed")),
  })

const versionSummary = (theme: Theme, link: Option.Option<RemoteConnection>) =>
  Option.flatMap(link, (connection): Option.Option<Summary> =>
    RemoteConnection.$is("Connected")(connection) && connection.version !== packageJson.version
      ? Option.some(
          summary(
            theme.warning,
            `session runs efftui ${connection.version}, this is ${packageJson.version}`,
            `session runs efftui ${connection.version}`,
          ),
        )
      : Option.none(),
  )

const accessSummary = (theme: Theme, link: Option.Option<RemoteConnection>) =>
  Option.flatMap(link, (connection): Option.Option<Summary> =>
    RemoteConnection.$is("Connected")(connection) && connection.readOnly !== undefined
      ? Option.some(
          summary(theme.warning, `read-only · efftui --adopt · from ${connection.readOnly.sessionCwd}`, "read-only"),
        )
      : Option.none(),
  )

const onOff = (enabled: boolean) => (enabled ? "on" : "off")

const claimed = ForeignClaim.$match({
  Lease: () => "debugger held",
  AgentControl: ({ enabled }) => `agent control ${onOff(enabled)}`,
})

const NOT_THIS_TUI = ", not this TUI"

const LABEL_MINIMUM = 8

const claimSummary =
  (theme: Theme) =>
  (claim: ForeignClaim): Summary => {
    const label = labelText(consumerLabel(claim.claimant))
    const named = (shown: string) => `${claimed(claim)} by ${shown}${claim.ownLabel ? NOT_THIS_TUI : ""}`
    const compact = claim.ownLabel ? `${claimed(claim)}${NOT_THIS_TUI}` : named(endEllipsis(label, LABEL_MINIMUM))
    const labelCells = (cells: number) => cells - cellWidth(named(""))

    return {
      color: theme.warning,
      text: named(label),
      compact,
      within: (cells) =>
        labelCells(cells) >= Number.min(cellWidth(label), LABEL_MINIMUM)
          ? named(endEllipsis(label, labelCells(cells)))
          : compact,
    }
  }

const LEFT_PADDING = 1

const BULLET = "● "

const SEPARATOR = " │ "

const HINT_GAP = 2

const PENDING_SUFFIX = " …"

const hintsWidth = (hints: ReadonlyArray<KeyHint>) =>
  Number.sumAll(hints.map((hint) => cellWidth(hint.keys) + 1 + cellWidth(hint.label))) +
  HINT_GAP * Number.max(hints.length - 1, 0)

const Hint = ({ hint }: { readonly hint: KeyHint }) => {
  const theme = useTheme()

  return (
    <SafeText wrapMode="none" flexShrink={0}>
      <SafeSpan fg={theme.accent}>{hint.keys}</SafeSpan>
      <SafeSpan fg={theme.textMuted}>{` ${hint.label}`}</SafeSpan>
    </SafeText>
  )
}

const Hints = ({ hints }: { readonly hints: ReadonlyArray<StatusHint> }) => (
  <box flexGrow={1} flexBasis={0} height={1} flexDirection="row" flexWrap="wrap" columnGap={HINT_GAP} overflow="hidden">
    {hints.map((hint) => (
      <Hint key={hint.label} hint={hint} />
    ))}
  </box>
)

const PendingKeys = ({ keys }: { readonly keys: string }) => {
  const theme = useTheme()

  return (
    <SafeText wrapMode="none" truncate>
      <SafeSpan fg={theme.accent}>{keys}</SafeSpan>
      <SafeSpan fg={theme.textMuted}>{PENDING_SUFFIX}</SafeSpan>
    </SafeText>
  )
}

const segmentWidth = (text: string) => cellWidth(BULLET) + cellWidth(text) + cellWidth(SEPARATOR)

const compactWidth = (summaries: ReadonlyArray<Summary>) =>
  Number.sumAll(summaries.map((entry) => segmentWidth(entry.compact)))

type Shown = { readonly color: string; readonly text: string }

const grown = (summaries: ReadonlyArray<Summary>, room: number): ReadonlyArray<Shown> =>
  Array.reduce(
    Array.reverse(summaries),
    { kept: Array.empty<Shown>(), left: Number.max(0, room - compactWidth(summaries)) },
    ({ kept, left }, entry) => {
      const growth = Number.min(left, cellWidth(entry.text) - cellWidth(entry.compact))
      const text = entry.within(cellWidth(entry.compact) + growth)

      return {
        kept: [{ color: entry.color, text }, ...kept],
        left: left - cellWidth(text) + cellWidth(entry.compact),
      }
    },
  ).kept

const cut = (summaries: ReadonlyArray<Summary>, room: number): ReadonlyArray<Shown> =>
  Array.reduce(summaries, { kept: Array.empty<Shown>(), left: room }, ({ kept, left }, entry) => {
    const text = endEllipsis(entry.compact, left - segmentWidth(""))

    return text === ""
      ? { kept, left: 0 }
      : { kept: [...kept, { color: entry.color, text }], left: left - segmentWidth(text) }
  }).kept

const fittedSummaries = (
  others: ReadonlyArray<Summary>,
  claims: ReadonlyArray<Summary>,
  { room, row }: { readonly room: number; readonly row: number },
) => {
  const limit = Array.isReadonlyArrayEmpty(claims) ? row : Number.max(room, Number.min(compactWidth(claims), row))

  const kept = Array.reduce(
    others,
    { kept: Array.empty<Summary>(), left: limit - compactWidth(claims) },
    (fitting, other) =>
      segmentWidth(other.compact) <= fitting.left
        ? { kept: [...fitting.kept, other], left: fitting.left - segmentWidth(other.compact) }
        : fitting,
  ).kept

  const shown = [...kept, ...claims]

  return compactWidth(shown) <= limit ? grown(shown, room) : cut(shown, limit)
}

const Segment = (props: { readonly summary: Shown }) => {
  const theme = useTheme()

  return (
    <SafeText wrapMode="none" flexShrink={0} fg={theme.text}>
      <SafeSpan fg={props.summary.color}>{`${BULLET}${props.summary.text}`}</SafeSpan>
      <SafeSpan fg={theme.border}>{SEPARATOR}</SafeSpan>
    </SafeText>
  )
}

export const StatusLine = ({
  session,
  link,
  claims,
}: {
  readonly session: SessionView
  readonly link: Option.Option<RemoteConnection>
  readonly claims: ReadonlyArray<ForeignClaim>
}) => {
  const theme = useTheme()
  const debug = debugSummary(theme, session)
  const version = versionSummary(theme, link)
  const access = accessSummary(theme, link)
  const others = Array.getSomes([access, version, debug])
  const hints = useKeyHints()
  const pendingKeys = usePendingKeys()
  const { width } = useTerminalDimensions()

  const pinned = Array.filter(hints, (hint) => hint.pinned)
  const unpinned = Array.filter(hints, (hint) => !hint.pinned)

  const reserved = Option.match(pendingKeys, {
    onNone: () => hintsWidth(pinned),
    onSome: (keys) => cellWidth(keys) + cellWidth(PENDING_SUFFIX),
  })

  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      paddingLeft={LEFT_PADDING}
      backgroundColor={theme.backgroundPanel}
    >
      {fittedSummaries(others, Array.map(claims, claimSummary(theme)), {
        room: width - LEFT_PADDING - reserved,
        row: width - LEFT_PADDING,
      }).map((shown) => (
        <Segment key={shown.text} summary={shown} />
      ))}
      {Option.match(pendingKeys, {
        onNone: () => <Hints hints={[...pinned, ...unpinned]} />,
        onSome: (keys) => <PendingKeys keys={keys} />,
      })}
    </box>
  )
}
