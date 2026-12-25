import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { HelpSection } from "@efftui/keymap/menus.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { TextAttributes } from "@opentui/core"

import { keyColumnWidth, keyRow } from "./key-row.ts"
import { dialog } from "./overlay.ts"
import * as Shared from "./shared.ts"
import { safeText } from "./text.ts"

const borderRows = 2

const Distance = Schema.Struct({ by: Schema.Finite, unit: Schema.Literals(["viewport", "content"]) })

type Message = typeof HelpPanelMessage.Type

const HelpPanelMessage = UiSchema.TaggedEnum({ PressedScroll: { distance: Distance } })

const sectionList = OpenTui.ref("HelpPanel.sections", "scrollbox")

/** Scrolls the sections. In the terminal read that opens the help it does nothing: they have no height yet. */
const ScrollSections = Command.make("HelpPanel.ScrollSections", { args: { distance: Distance } }, (args) =>
  Renderer.Refs.use((refs) => refs.lookup(sectionList)).pipe(
    Effect.map((maybeList) => {
      if (Option.isSome(maybeList)) {
        maybeList.value.scrollBy(args.distance.by, args.distance.unit)
      }

      return Component.noop
    }),
  ),
)

const scrolling = (by: number, unit: typeof Distance.Type.unit) =>
  HelpPanelMessage.PressedScroll({ distance: { by, unit } })

const contentRows = (sections: ReadonlyArray<HelpSection>) =>
  Array.reduce(sections, sections.length - 1, (rows, section) => rows + 1 + section.rows.length)

const helpSection = (
  h: OpenTui.H<Message>,
  shown: { readonly theme: Theme; readonly section: HelpSection; readonly keyWidth: number },
) => {
  const { theme, section, keyWidth } = shown

  return h.box.style({ flexDirection: "column", flexShrink: 0 }).children(
    safeText(h, { fg: theme.primary, attributes: TextAttributes.BOLD }, section.category),
    Array.map(section.rows, (row) => keyRow({ h, theme, keyWidth, opensMenu: false, ...row })),
  )
}

/** Every command with its keys, by category. */
export const HelpPanel = OpenTui.component({
  name: "HelpPanel",
  model: Schema.Null,
  message: HelpPanelMessage,
  reads: { theme: Shared.Palette, sections: Shared.HelpSections },
}).make({
  init: () => null,
  subscriptions: () => [
    onCommands<Message>({
      [CommandMap.help_scroll_down]: scrolling(1 / 5, "viewport"),
      [CommandMap.help_scroll_up]: scrolling(-1 / 5, "viewport"),
      [CommandMap.help_page_down]: scrolling(1 / 2, "viewport"),
      [CommandMap.help_page_up]: scrolling(-1 / 2, "viewport"),
      [CommandMap.help_top]: scrolling(-1, "content"),
      [CommandMap.help_bottom]: scrolling(1, "content"),
    }),
  ],
  update: ($, message) =>
    HelpPanelMessage.match(message, {
      PressedScroll: (pressed) => $.run(ScrollSections.make({ distance: pressed.distance })),
    }),
  view: (h) => {
    const { theme, sections } = h.reads
    const keyWidth = keyColumnWidth(Array.flatMap(sections, (section) => section.rows))

    return dialog(
      { h, theme, title: "Help", width: 66, height: contentRows(sections) + borderRows, gap: 0 },
      h.scrollbox
        .ref(sectionList)
        .style({ flexGrow: 1, contentOptions: { rowGap: 1 } })
        .children(Array.map(sections, (section) => helpSection(h, { theme, section, keyWidth }))),
    )
  },
})
