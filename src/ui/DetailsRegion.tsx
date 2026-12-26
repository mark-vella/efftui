import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { TextAttributes } from "@opentui/core"

import { SafeSpan, SafeText } from "./SafeText.tsx"
import { DetailLine, factLabelCells, fittedFact, shownLines } from "./details.ts"
import type { DetailsView, Tone } from "./details.ts"
import { tokenEllipsis } from "./display-text.ts"
import { paneFrame } from "./frame.ts"
import { inside } from "./layout-budget.ts"
import type { Split } from "./layout-budget.ts"
import { useTheme } from "./use-theme.ts"

const toneColor = (theme: Theme, tone: Tone) =>
  ({
    text: theme.text,
    muted: theme.textMuted,
    success: theme.success,
    warning: theme.warning,
    error: theme.error,
    info: theme.info,
  })[tone]

const HintLine = ({ line }: { readonly line: Extract<DetailLine, { readonly _tag: "Hint" }> }) => {
  const theme = useTheme()

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      {line.text}
      {Option.match(useCommandKeys(line.command), {
        onNone: () => "",
        onSome: (keys) => (
          <>
            {" · "}
            <SafeSpan fg={theme.accent}>{keys}</SafeSpan>
            {` ${line.action}`}
          </>
        ),
      })}
    </SafeText>
  )
}

const Line = ({
  line,
  labelWidth,
  columns,
  underCursor,
}: {
  readonly line: DetailLine
  readonly labelWidth: number
  readonly columns: number
  readonly underCursor: boolean
}) => {
  const theme = useTheme()
  const background = underCursor ? theme.selection : theme.background

  return DetailLine.$match(line, {
    Title: ({ text, tone }) => (
      <box height={1} flexShrink={0} backgroundColor={background}>
        <SafeText wrapMode="none" truncate fg={toneColor(theme, tone)} attributes={TextAttributes.BOLD}>
          {tokenEllipsis(text, columns)}
        </SafeText>
      </box>
    ),
    Heading: ({ text }) => (
      <box height={1} flexShrink={0} backgroundColor={background}>
        <SafeText wrapMode="none" truncate fg={theme.primary} attributes={TextAttributes.BOLD}>
          {text}
        </SafeText>
      </box>
    ),
    Text: ({ text, tone }) => (
      <box height={1} flexShrink={0} backgroundColor={background}>
        <SafeText wrapMode="none" truncate fg={toneColor(theme, tone)}>
          {tokenEllipsis(text, columns)}
        </SafeText>
      </box>
    ),
    Fact: ({ label, value, tone }) => {
      const shown = fittedFact(label, value, labelWidth, columns)

      return (
        <box height={1} flexShrink={0} backgroundColor={background}>
          <SafeText wrapMode="none" truncate fg={toneColor(theme, tone)}>
            <SafeSpan fg={theme.textMuted}>{shown.label}</SafeSpan>
            {shown.value}
          </SafeText>
        </box>
      )
    },
    Hint: (hint) => <HintLine line={hint} />,
    Blank: () => <box height={1} flexShrink={0} />,
  })
}

export const DetailsRegion = ({
  view,
  layout,
  focused,
  top,
  cursor,
}: {
  readonly view: DetailsView
  readonly layout: Split
  readonly focused: boolean
  readonly top: number
  readonly cursor: Option.Option<number>
}) => {
  const theme = useTheme()
  const area = inside(layout.details, layout.roomy)
  const full = layout.beside || layout.roomy || focused

  const lines = shownLines(view, { full, top, rows: area.rows })
  const labelWidth = factLabelCells(view.full, area.columns)

  const cursorLine = Option.filter(cursor, () => focused && full)

  return (
    <box
      width={layout.details.columns}
      height={layout.details.rows}
      flexShrink={0}
      flexDirection="column"
      paddingX={layout.roomy ? 1 : 0}
      overflow="hidden"
      {...paneFrame(theme, view.title, focused)}
    >
      {Array.map(lines, (numbered) => (
        <Line
          key={numbered.line}
          line={numbered.value}
          labelWidth={labelWidth}
          columns={area.columns}
          underCursor={Option.contains(cursorLine, numbered.line)}
        />
      ))}
    </box>
  )
}
