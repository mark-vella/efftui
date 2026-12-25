import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { SessionLink } from "@efftui/app/atoms.ts"
import { ForeignClaim, SessionView } from "@efftui/debug/session.ts"
import { consumerLabel } from "@efftui/debugger/domain.ts"
import type { KeyHint, StatusHint } from "@efftui/keymap/status-keys.ts"
import { RemoteConnection } from "@efftui/remote/RemoteSession.ts"
import type { Theme } from "@efftui/theme/palette.ts"

import packageJson from "#package.json" with { type: "json" }

import * as DisplayText from "./display-text.ts"
import * as Shared from "./shared.ts"
import { safeText } from "./text.ts"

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
  within: (cells) => (cells <= DisplayText.cellWidth(compact) ? compact : DisplayText.endEllipsis(text, cells)),
})

const debugSummary = (theme: Theme) =>
  SessionView.match({
    Detached: () => Option.none<Summary>(),
    Attaching: () => Option.some(summary(theme.info, "debug attaching")),
    Attached: (attached) =>
      Option.some(
        Option.isSome(attached.pause)
          ? summary(theme.warning, "debug paused")
          : summary(theme.success, "debug running"),
      ),
    Detaching: () => Option.some(summary(theme.textMuted, "debug detaching")),
    Failed: () => Option.some(summary(theme.error, "debug failed")),
  })

const versionSummary = (theme: Theme, maybeLink: Option.Option<RemoteConnection>) =>
  maybeLink.pipe(
    Option.filter(RemoteConnection.$is("Connected")),
    Option.filter((connection) => connection.version !== packageJson.version),
    Option.map((connection) =>
      summary(
        theme.warning,
        `session runs efftui ${connection.version}, this is ${packageJson.version}`,
        `session runs efftui ${connection.version}`,
      ),
    ),
  )

const accessSummary = (theme: Theme, maybeLink: Option.Option<RemoteConnection>) =>
  maybeLink.pipe(
    Option.filter(RemoteConnection.$is("Connected")),
    Option.flatMapNullishOr((connection) => connection.readOnly),
    Option.map((readOnly) =>
      summary(theme.warning, `read-only · efftui --adopt · from ${readOnly.sessionCwd}`, "read-only"),
    ),
  )

const onOff = (enabled: boolean) => (enabled ? "on" : "off")

const claimed = ForeignClaim.match({
  Lease: () => "debugger held",
  AgentControl: (control) => `agent control ${onOff(control.enabled)}`,
})

const NOT_THIS_TUI = ", not this TUI"

const LABEL_MINIMUM = 8

const claimSummary =
  (theme: Theme) =>
  (claim: ForeignClaim): Summary => {
    const label = DisplayText.labelText(consumerLabel(claim.claimant))
    const named = (shown: string) => `${claimed(claim)} by ${shown}${claim.ownLabel ? NOT_THIS_TUI : ""}`

    const compact = claim.ownLabel
      ? `${claimed(claim)}${NOT_THIS_TUI}`
      : named(DisplayText.endEllipsis(label, LABEL_MINIMUM))

    const labelCells = (cells: number) => cells - DisplayText.cellWidth(named(""))

    return {
      color: theme.warning,
      text: named(label),
      compact,
      within: (cells) =>
        labelCells(cells) >= Number.min(DisplayText.cellWidth(label), LABEL_MINIMUM)
          ? named(DisplayText.endEllipsis(label, labelCells(cells)))
          : compact,
    }
  }

const LEFT_PADDING = 1

const BULLET = "● "

const SEPARATOR = " │ "

const HINT_GAP = 2

const PENDING_SUFFIX = " …"

const hintsWidth = (hints: ReadonlyArray<KeyHint>) =>
  Function.pipe(
    hints,
    Array.map((hint) => DisplayText.cellWidth(hint.keys) + 1 + DisplayText.cellWidth(hint.label)),
    Number.sumAll,
  ) +
  HINT_GAP * Number.max(hints.length - 1, 0)

const segmentWidth = (text: string) =>
  DisplayText.cellWidth(BULLET) + DisplayText.cellWidth(text) + DisplayText.cellWidth(SEPARATOR)

const compactWidth = (summaries: ReadonlyArray<Summary>) =>
  Function.pipe(
    summaries,
    Array.map((entry) => segmentWidth(entry.compact)),
    Number.sumAll,
  )

type Shown = { readonly color: string; readonly text: string }

const grown = (summaries: ReadonlyArray<Summary>, room: number): ReadonlyArray<Shown> =>
  Array.reduce(
    Array.reverse(summaries),
    { kept: Array.empty<Shown>(), left: Number.max(0, room - compactWidth(summaries)) },
    (fitting, entry) => {
      const growth = Number.min(fitting.left, DisplayText.cellWidth(entry.text) - DisplayText.cellWidth(entry.compact))
      const text = entry.within(DisplayText.cellWidth(entry.compact) + growth)

      return {
        kept: [{ color: entry.color, text }, ...fitting.kept],
        left: fitting.left - DisplayText.cellWidth(text) + DisplayText.cellWidth(entry.compact),
      }
    },
  ).kept

const cut = (summaries: ReadonlyArray<Summary>, room: number): ReadonlyArray<Shown> =>
  Array.reduce(summaries, { kept: Array.empty<Shown>(), left: room }, (fitting, entry) => {
    const text = DisplayText.endEllipsis(entry.compact, fitting.left - segmentWidth(""))

    return text === ""
      ? { kept: fitting.kept, left: 0 }
      : { kept: [...fitting.kept, { color: entry.color, text }], left: fitting.left - segmentWidth(text) }
  }).kept

const fittedSummaries = (line: {
  readonly others: ReadonlyArray<Summary>
  readonly claims: ReadonlyArray<Summary>
  readonly room: number
  readonly row: number
}) => {
  const { others, claims, room, row } = line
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

type H = OpenTui.H<never>

const hintText = (h: H, theme: Theme, hint: KeyHint) =>
  safeText(
    h,
    { wrapMode: "none", flexShrink: 0 },
    { text: hint.keys, fg: theme.accent },
    { text: ` ${hint.label}`, fg: theme.textMuted },
  )

const hintRow = (h: H, theme: Theme, hints: ReadonlyArray<StatusHint>) =>
  h.box
    .style({
      flexGrow: 1,
      flexBasis: 0,
      height: 1,
      flexDirection: "row",
      flexWrap: "wrap",
      columnGap: HINT_GAP,
      overflow: "hidden",
    })
    .children(Array.map(hints, (hint) => hintText(h, theme, hint)))

const pendingText = (h: H, theme: Theme, keys: string) =>
  safeText(
    h,
    { wrapMode: "none", truncate: true },
    { text: keys, fg: theme.accent },
    { text: PENDING_SUFFIX, fg: theme.textMuted },
  )

const segmentText = (h: H, theme: Theme, shown: Shown) =>
  safeText(
    h,
    { wrapMode: "none", flexShrink: 0, fg: theme.text },
    { text: `${BULLET}${shown.text}`, fg: shown.color },
    { text: SEPARATOR, fg: theme.border },
  )

/** The bottom row: the session link, the debug session and who else holds it, then the keys that work now. */
export const StatusLine = OpenTui.component({
  name: "StatusLine",
  props: Schema.Struct({ session: SessionView.pipe(Schema.Option), claims: Schema.Array(ForeignClaim) }),
  model: Schema.Null,
  message: Schema.Never,
  reads: { theme: Shared.Palette, keys: Shared.StatusKeys, terminal: Shared.TerminalSize, link: SessionLink },
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const { theme, keys, terminal, link } = h.reads
    const { session, claims } = h.props

    const others = Array.getSomes([
      accessSummary(theme, link),
      versionSummary(theme, link),
      Option.match(session, {
        onNone: () => Option.some(summary(theme.warning, "debug state unknown")),
        onSome: debugSummary(theme),
      }),
    ])

    const pinned = Array.filter(keys.hints, (hint) => hint.pinned)
    const unpinned = Array.filter(keys.hints, (hint) => !hint.pinned)

    const reserved = Option.match(keys.pending, {
      onNone: () => hintsWidth(pinned),
      onSome: (pending) => DisplayText.cellWidth(pending) + DisplayText.cellWidth(PENDING_SUFFIX),
    })

    const summaries = fittedSummaries({
      others,
      claims: Array.map(claims, claimSummary(theme)),
      room: terminal.columns - LEFT_PADDING - reserved,
      row: terminal.columns - LEFT_PADDING,
    })

    return h.box
      .style({
        height: 1,
        flexShrink: 0,
        flexDirection: "row",
        paddingLeft: LEFT_PADDING,
        backgroundColor: theme.backgroundPanel,
      })
      .children(
        Array.map(summaries, (shown) => segmentText(h, theme, shown)),
        Option.match(keys.pending, {
          onNone: () => hintRow(h, theme, [...pinned, ...unpinned]),
          onSome: (pending) => pendingText(h, theme, pending),
        }),
      )
  },
})
