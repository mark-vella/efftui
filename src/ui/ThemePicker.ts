import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Component from "effect/ui/Component"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { scrollTopFor } from "@efftui/app/scroll.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import * as Picker from "@efftui/theme/picker.ts"

import * as Overlay from "./overlay.ts"
import * as Shared from "./shared.ts"
import { safeText } from "./text.ts"

const frameRows = 4

const rowsAroundFrame = 3

type Message = typeof ThemePickerMessage.Type

export const ThemePickerMessage = UiSchema.TaggedEnum({
  PressedOpen: {},
  EditedFilter: { query: Schema.String },
  PressedMove: { offset: Schema.Literals([1, -1]) },
  PressedKeep: {},
  PressedCancel: {},
})

const themeRow = (
  h: OpenTui.H<Message>,
  row: {
    readonly theme: Theme
    readonly entry: Picker.ThemeEntry
    readonly highlighted: boolean
    readonly chosen: boolean
  },
) => {
  const { theme, entry, highlighted, chosen } = row

  return h.box
    .style({ height: 1, flexShrink: 0, backgroundColor: highlighted ? theme.selection : theme.backgroundPanel })
    .children(
      safeText(
        h,
        { wrapMode: "none", truncate: true, fg: highlighted ? theme.primary : theme.text },
        `${highlighted ? "▸" : " "} ${entry.title}`,
        ...(chosen ? [{ text: "  current", fg: theme.textMuted }] : []),
      ),
    )
}

const themeRows = (
  h: OpenTui.H<Message>,
  shown: { readonly theme: Theme; readonly view: Picker.PickerView; readonly rows: number },
) => {
  const { theme, view, rows } = shown
  const cursor = Option.getOrElse(view.cursor, () => 0)

  const top = scrollTopFor(cursor - Math.floor(rows / 2), {
    selectedIndex: cursor,
    rowCount: view.entries.length,
    viewportRows: rows,
  })

  return Array.match(view.entries, {
    onEmpty: () => [safeText(h, { fg: theme.textMuted }, "  No themes match")],
    onNonEmpty: (entries) =>
      Function.pipe(
        entries,
        Array.drop(top),
        Array.take(rows),
        Array.map((entry, index) =>
          themeRow(h, {
            theme,
            entry,
            highlighted: Option.contains(view.cursor, top + index),
            chosen: entry.id === view.selected,
          }),
        ),
      ),
  })
}

const filterOf = (choice: Picker.ThemeChoice) =>
  choice.picking.pipe(
    Option.map((active) => active.query),
    Option.getOrElse(() => ""),
  )

const FollowFilter = Overlay.followText({
  name: "ThemePicker.FollowFilter",
  atom: Shared.ThemeChoice.atom,
  textOf: filterOf,
})

/** Chooses the theme, painting the highlighted one while it is open. A choice is saved when it changes the theme. */
export const ThemePicker = OpenTui.component({
  name: "ThemePicker",
  model: Schema.Null,
  message: ThemePickerMessage,
  reads: {
    theme: Shared.Palette,
    choice: Shared.ThemeChoice,
    entries: Shared.ThemeEntries,
    terminal: Shared.TerminalSize,
  },
})
  .make({
    init: () => null,
    subscriptions: () => [
      onCommands<Message>({
        [CommandMap.theme_pick]: ThemePickerMessage.PressedOpen(),
        [CommandMap.theme_next]: ThemePickerMessage.PressedMove({ offset: 1 }),
        [CommandMap.theme_prev]: ThemePickerMessage.PressedMove({ offset: -1 }),
        [CommandMap.theme_submit]: ThemePickerMessage.PressedKeep(),
        [CommandMap.theme_cancel]: ThemePickerMessage.PressedCancel(),
      }),
    ],
    update: ($, message) => {
      const { choice, entries } = $.reads
      const { selected } = choice

      const pickingBy = (next: (picking: Picker.Picking) => Picker.Picking) =>
        $.run(Shared.ThemeChoice.set({ selected, picking: Option.map(choice.picking, next) }))

      return ThemePickerMessage.match(message, {
        PressedOpen: () => $.run(Shared.ThemeChoice.set({ selected, picking: Option.some(Picker.opening(selected)) })),
        EditedFilter: (edited) => pickingBy(() => Picker.filtering(entries, selected, edited.query)),
        PressedMove: (pressed) => pickingBy(Picker.moving(entries, pressed.offset)),
        PressedKeep: () => {
          const kept = Picker.shownTheme(choice)
          const closed = $.run(Shared.ThemeChoice.set(Picker.choiceOf(kept)))

          return kept === selected
            ? closed
            : closed.run(RequestCommand.make({ request: CommandRequest.cases.SaveTheme.make({ theme: kept }) }))
        },
        PressedCancel: () => $.run(Shared.ThemeChoice.set(Picker.choiceOf(selected))),
      })
    },
    view: (h) => {
      const { theme, choice, entries, terminal } = h.reads

      const rows = Number.clamp(terminal.rows - frameRows - rowsAroundFrame, { minimum: 1, maximum: entries.length })

      return Overlay.dialog(
        { h, theme, title: "Themes", width: 48, height: rows + frameRows, gap: 1 },
        Overlay.dialogInput({ h, theme, placeholder: "Filter by name" })
          .onMount(FollowFilter())
          .on("input", (event) => ThemePickerMessage.EditedFilter({ query: event.value })),
        h.box.style({ height: rows, flexDirection: "column", overflow: "hidden" }).children(
          choice.picking.pipe(
            Option.map((picking) =>
              themeRows(h, { theme, view: Picker.pickerView(entries, choice.selected, picking), rows }),
            ),
            Option.getOrElse(() => []),
          ),
        ),
      )
    },
  })
  .pipe(Component.provide([requestCommandLayer]))
