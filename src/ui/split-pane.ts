import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Mount from "effect/ui/Mount"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Pane } from "@efftui/app/machine.ts"
import type { Viewport } from "@efftui/app/scroll.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import type { HexColor, Theme } from "@efftui/theme/palette.ts"
import { TextAttributes } from "@opentui/core"

import * as Details from "./details.ts"
import { tokenEllipsis } from "./display-text.ts"
import { paneFrame } from "./frame.ts"
import * as LayoutBudget from "./layout-budget.ts"
import { Measure } from "./measured.ts"
import type { NumberedLine } from "./numbered-lines.ts"
import { safeText, textLine } from "./text.ts"
import type { Run } from "./text.ts"

const statusRows = 1

/** `measured`, or the split the terminal's size leads to while the pane has no size yet. */
export const shownLayout: {
  (kind: LayoutBudget.DetailsKind, terminal: Viewport): (measured: LayoutBudget.Split) => LayoutBudget.Split
  (measured: LayoutBudget.Split, kind: LayoutBudget.DetailsKind, terminal: Viewport): LayoutBudget.Split
} = Function.dual(
  3,
  (measured: LayoutBudget.Split, kind: LayoutBudget.DetailsKind, terminal: Viewport): LayoutBudget.Split =>
    LayoutBudget.isMeasured(measured.main)
      ? measured
      : LayoutBudget.split(
          { columns: terminal.columns, rows: Number.max(terminal.rows - LayoutBudget.headerRows - statusRows, 0) },
          kind,
        ),
)

const toneColors = (theme: Theme): Record<Details.Tone, HexColor> => ({
  text: theme.text,
  muted: theme.textMuted,
  success: theme.success,
  warning: theme.warning,
  error: theme.error,
  info: theme.info,
})

type LineLook = {
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly labelWidth: number
  readonly columns: number
  readonly background: HexColor
}

const hintRuns = (hint: { readonly action: string }, keys: string | undefined, theme: Theme): ReadonlyArray<Run> =>
  Predicate.isUndefined(keys) ? [] : [" · ", { text: keys, fg: theme.accent }, ` ${hint.action}`]

const detailsLine = <Msg>(h: OpenTui.H<Msg>, numbered: NumberedLine<Details.DetailLine>, look: LineLook) => {
  const { theme, columns } = look
  const tones = toneColors(theme)
  const row = h.box.key(`${numbered.line}`).style({ height: 1, flexShrink: 0 })
  const lit = row.style({ backgroundColor: look.background })
  const cut = { wrapMode: "none", truncate: true } as const

  return Details.DetailLine.$match(numbered.value, {
    Title: (title) =>
      lit.children(
        safeText(
          h,
          { ...cut, fg: tones[title.tone], attributes: TextAttributes.BOLD },
          tokenEllipsis(title.text, columns),
        ),
      ),
    Heading: (heading) =>
      lit.children(safeText(h, { ...cut, fg: theme.primary, attributes: TextAttributes.BOLD }, heading.text)),
    Text: (text) => lit.children(safeText(h, { ...cut, fg: tones[text.tone] }, tokenEllipsis(text.text, columns))),
    Fact: (fact) => {
      const shown = Details.fittedFact(fact.label, fact.value, look.labelWidth, columns)

      return lit.children(
        safeText(h, { ...cut, fg: tones[fact.tone] }, { text: shown.label, fg: theme.textMuted }, shown.value),
      )
    },
    Hint: (hint) =>
      row.children(textLine(h, { fg: theme.textMuted }, hint.text, ...hintRuns(hint, look.keys[hint.command], theme))),
    Blank: () => row,
  })
}

/** The details beside or below a pane: the whole of `view` from `top`, or its summary where that has no room. */
const detailsRegion = <Msg>(
  h: OpenTui.H<Msg>,
  region: {
    readonly theme: Theme
    readonly keys: CommandKeys
    readonly view: Details.DetailsView
    readonly layout: LayoutBudget.Split
    readonly focused: boolean
    readonly top: number
    readonly cursor: Option.Option<number>
  },
) => {
  const { theme, keys, view, layout, focused, top } = region
  const area = LayoutBudget.inside(layout.details, layout.roomy)
  const full = layout.beside || layout.roomy || focused
  const labelWidth = Details.factLabelCells(view.full, area.columns)
  const maybeCursor = Option.filter(region.cursor, () => focused && full)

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
      Array.map(Details.shownLines(view, { full, top, rows: area.rows }), (numbered) =>
        detailsLine(h, numbered, {
          theme,
          keys,
          labelWidth,
          columns: area.columns,
          background: Option.contains(maybeCursor, numbered.line) ? theme.selection : theme.background,
        }),
      ),
    )
}

/** A pane with its details beside or below it. It reports the cells both have, which `layout` splits. */
export const splitPane = <Msg>(
  h: OpenTui.H<Msg>,
  pane: {
    readonly theme: Theme
    readonly keys: CommandKeys
    readonly title: string
    readonly layout: LayoutBudget.Split
    readonly focus: Pane
    readonly onResize: (body: Viewport) => Msg
    readonly details: Details.DetailsView
    readonly detailsTop: number
    readonly detailsCursor: Option.Option<number>
  },
  ...content: ReadonlyArray<OpenTui.NoTextInput<Msg, unknown>>
) => {
  const { theme, keys, layout, focus } = pane

  return h.box
    .style({ flexGrow: 1, flexDirection: layout.beside ? "row" : "column", overflow: "hidden" })
    .onMount(Measure().pipe(Mount.map(pane.onResize)))
    .children(
      h.box
        .style({
          width: layout.main.columns,
          height: layout.main.rows,
          flexShrink: 0,
          flexDirection: "column",
          paddingX: layout.roomy ? 1 : 0,
          overflow: "hidden",
          ...paneFrame(theme, pane.title, focus === "main"),
        })
        .children(...content),
      detailsRegion(h, {
        theme,
        keys,
        view: pane.details,
        layout,
        focused: focus === "details",
        top: pane.detailsTop,
        cursor: pane.detailsCursor,
      }),
    )
}
