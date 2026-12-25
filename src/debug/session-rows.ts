import * as Array from "effect/Array"
import * as Option from "effect/Option"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { HexColor, Theme } from "@efftui/theme/palette.ts"
import { textLine } from "@efftui/ui/text.ts"

import * as NoticeForms from "./notice-forms.ts"
import { PauseNotice } from "./pause.ts"
import type { SharedSession } from "./shared-session.ts"

const noticeColor = (theme: Theme, notice: PauseNotice): HexColor =>
  PauseNotice.match(notice, {
    Detached: () => theme.text,
    Attaching: () => theme.info,
    Running: () => theme.success,
    Reading: () => theme.warning,
    Defect: () => theme.warning,
    Stopped: () => theme.warning,
    Unchecked: () => theme.error,
    Detaching: () => theme.textMuted,
    Failed: () => theme.error,
  })

const formLine = <Msg>(
  h: OpenTui.H<Msg>,
  line: { readonly form: ReturnType<typeof NoticeForms.fittedForm>; readonly fg: HexColor; readonly accent: HexColor },
) =>
  textLine(
    h,
    { fg: line.fg },
    line.form.text,
    ...Option.match(line.form.hint, {
      onNone: () => [],
      onSome: (hint) => [hint.before, { text: hint.keys, fg: line.accent }, hint.after],
    }),
  )

const heldByAgent = (status: DebuggerStatus) =>
  Option.exists(status.controller, (controller) => controller.consumer.kind === "agent")

/**
 * What the program is doing, with the key that comes next unless another consumer holds the debugger. Below it, who else
 * controls the debugger and whether agents may.
 */
export const sessionRows = <Msg>(shown: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly columns: number
  readonly session: SharedSession
}) => {
  const { h, theme, keys, columns, session } = shown
  const { status, claims } = session
  const { notice, heldElsewhere } = session.facts

  const usable = (maybeKeys: string | undefined) =>
    Option.fromUndefinedOr(maybeKeys).pipe(Option.filter(() => !heldElsewhere))

  const notices = NoticeForms.noticeForms(notice, {
    pause: usable(keys[CommandMap.debug_pause_resume]),
    attach: usable(keys[CommandMap.debug_attach]),
  })

  const maybeKey = Option.fromUndefinedOr(keys[CommandMap.debug_agent_control])
  const controls = NoticeForms.controlForms({ status, claims, key: maybeKey, columns })

  return [
    formLine(h, {
      form: NoticeForms.fittedForm(notices, columns),
      fg: noticeColor(theme, notice),
      accent: theme.accent,
    }),
    formLine(h, {
      form: NoticeForms.fittedForm(controls, columns),
      fg: heldByAgent(status) || Array.isReadonlyArrayNonEmpty(claims) ? theme.warning : theme.textMuted,
      accent: theme.accent,
    }),
  ]
}
