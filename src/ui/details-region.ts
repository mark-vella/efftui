import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { TextAttributes } from "@opentui/core"

import * as Details from "./details.ts"
import { tokenEllipsis } from "./display-text.ts"
import { paneFrame } from "./frame.ts"
import { inside } from "./layout-budget.ts"
import type { Split } from "./layout-budget.ts"
import { safeText, textLine } from "./text.ts"
import type { Run } from "./text.ts"

const toneColor = (theme: Theme, tone: Details.Tone) =>
  ({
    text: theme.text,
    muted: theme.textMuted,
    success: theme.success,
    warning: theme.warning,
    error: theme.error,
    info: theme.info,
  })[tone]

type LineLook = {
  readonly keys: CommandKeys
  readonly labelWidth: number
  readonly columns: number
  readonly underCursor: boolean
}

const detailLine = <Msg>(h: OpenTui.H<Msg>, theme: Theme, line: Details.DetailLine, look: LineLook) => {
  const row = (style: { readonly fg: string; readonly attributes?: number }, ...runs: ReadonlyArray<Run>) =>
    h.box
      .style({ height: 1, flexShrink: 0, backgroundColor: look.underCursor ? theme.selection : theme.background })
      .children(safeText(h, { wrapMode: "none", truncate: true, ...style }, ...runs))

  return Details.DetailLine.$match(line, {
    Title: (title) =>
      row(
        { fg: toneColor(theme, title.tone), attributes: TextAttributes.BOLD },
        tokenEllipsis(title.text, look.columns),
      ),
    Heading: (heading) => row({ fg: theme.primary, attributes: TextAttributes.BOLD }, heading.text),
    Text: (text) => row({ fg: toneColor(theme, text.tone) }, tokenEllipsis(text.text, look.columns)),
    Fact: (fact) => {
      const shown = Details.fittedFact(fact.label, fact.value, look.labelWidth, look.columns)

      return row({ fg: toneColor(theme, fact.tone) }, { text: shown.label, fg: theme.textMuted }, shown.value)
    },
    Hint: (hint) =>
      textLine(
        h,
        { fg: theme.textMuted },
        hint.text,
        ...Option.match(Record.get(look.keys, hint.command), {
          onNone: () => [],
          onSome: (keys) => [" · ", { text: keys, fg: theme.accent }, ` ${hint.action}`],
        }),
      ),
    Blank: () => h.box.style({ height: 1, flexShrink: 0 }),
  })
}

type DetailsRegion<Msg> = {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly view: Details.DetailsView
  readonly layout: Split
  readonly focused: boolean
  readonly top: number
  readonly cursor: Option.Option<number>
}

/** The details of what a pane has selected, in full while there is room or focus, else in summary. */
export const detailsRegion = <Msg>(region: DetailsRegion<Msg>) => {
  const { h, theme, view, layout, focused } = region
  const area = inside(layout.details, layout.roomy)
  const full = layout.beside || layout.roomy || focused
  const maybeCursorLine = Option.filter(region.cursor, () => focused && full)
  const labelWidth = Details.factLabelCells(view.full, area.columns)

  return h.box
    .style({
      width: layout.details.columns,
      height: layout.details.rows,
      flexShrink: 0,
      flexDirection: "column",
      paddingX: layout.roomy ? 1 : 0,
      overflow: "hidden",
      ...paneFrame(theme, view.title, focused),
    })
    .children(
      Array.map(Details.shownLines(view, { full, top: region.top, rows: area.rows }), (numbered) =>
        detailLine(h, theme, numbered.value, {
          keys: region.keys,
          labelWidth,
          columns: area.columns,
          underCursor: Option.contains(maybeCursorLine, numbered.line),
        }).key(`${numbered.line}`),
      ),
    )
}
