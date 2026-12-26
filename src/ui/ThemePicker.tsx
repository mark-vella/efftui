import * as Array from "effect/Array"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { useAtomSet, useAtomSuspense, useAtomValue } from "@effect/atom-react"
import { scrollTopFor } from "@efftui/app/scroll.ts"
import { themeEntriesAtom, themePickerAtom, themes } from "@efftui/theme/atoms.ts"
import type { PickerView, ThemeEntry } from "@efftui/theme/picker.ts"
import { useTerminalDimensions } from "@opentui/react"

import { SafeSpan, SafeText } from "./SafeText.tsx"
import { frameTitle } from "./frame.ts"
import { useTheme } from "./use-theme.ts"

const frameRows = 4

const rowsAroundFrame = 3

const ThemeRow = ({
  entry,
  highlighted,
  chosen,
}: {
  readonly entry: ThemeEntry
  readonly highlighted: boolean
  readonly chosen: boolean
}) => {
  const theme = useTheme()

  return (
    <box height={1} flexShrink={0} backgroundColor={highlighted ? theme.selection : theme.backgroundPanel}>
      <SafeText wrapMode="none" truncate fg={highlighted ? theme.primary : theme.text}>
        {`${highlighted ? "▸" : " "} ${entry.title}`}
        {chosen ? <SafeSpan fg={theme.textMuted}>{"  current"}</SafeSpan> : null}
      </SafeText>
    </box>
  )
}

const ThemeRows = ({ view, rows }: { readonly view: PickerView; readonly rows: number }) => {
  const theme = useTheme()
  const cursor = Option.getOrElse(view.cursor, () => 0)
  const top = scrollTopFor(cursor - Math.floor(rows / 2), cursor, view.entries.length, rows)

  return Array.match(view.entries, {
    onEmpty: () => <SafeText fg={theme.textMuted}>{"  No themes match"}</SafeText>,
    onNonEmpty: (entries) =>
      Array.take(Array.drop(entries, top), rows).map((entry, index) => (
        <ThemeRow
          key={entry.id}
          entry={entry}
          highlighted={Option.contains(view.cursor, top + index)}
          chosen={entry.id === view.selected}
        />
      )),
  })
}

export const ThemePicker = () => {
  const theme = useTheme()
  const picker = useAtomSuspense(themePickerAtom).value
  const entries = useAtomValue(themeEntriesAtom)
  const send = useAtomSet(themes.send)
  const { height } = useTerminalDimensions()
  const rows = Number.clamp(height - frameRows - rowsAroundFrame, { minimum: 1, maximum: entries.length })

  return (
    <box
      position="absolute"
      top={0}
      left={0}
      right={0}
      bottom={1}
      zIndex={100}
      alignItems="center"
      justifyContent="center"
    >
      <box
        width={48}
        maxWidth="100%"
        height={rows + frameRows}
        flexDirection="column"
        gap={1}
        paddingX={1}
        border
        borderStyle="rounded"
        borderColor={theme.borderActive}
        title={frameTitle("Themes")}
        titleColor={theme.borderActive}
        backgroundColor={theme.backgroundPanel}
      >
        <input
          focused
          placeholder="Filter by name"
          placeholderColor={theme.textMuted}
          textColor={theme.text}
          focusedTextColor={theme.text}
          backgroundColor={theme.background}
          focusedBackgroundColor={theme.background}
          cursorColor={theme.accent}
          onInput={(query) => send({ type: "PICKER.FILTER", query, entries })}
        />
        <box height={rows} flexDirection="column" overflow="hidden">
          {Option.match(picker, {
            onNone: () => null,
            onSome: (view) => <ThemeRows view={view} rows={rows} />,
          })}
        </box>
      </box>
    </box>
  )
}
