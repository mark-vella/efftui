import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as String from "effect/String"
import type * as AsyncResult from "effect/reactivity/AsyncResult"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Theme } from "@efftui/theme/palette.ts"

import { safeText } from "./text.ts"

/** Takes the place of a pane that crashed, and shows why. The other panes keep working. */
export const crashedPane = <Msg>(shown: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly crash: AsyncResult.Failure<never, unknown>
}) => {
  const { h, theme, crash } = shown
  const lines = crash.cause.pipe(Cause.pretty, String.split("\n"))

  return h.box.style({ flexGrow: 1, flexDirection: "column", padding: 1, overflow: "hidden" }).children(
    safeText(h, { fg: theme.error }, "This pane crashed. Restart efftui to get it back."),
    Array.map(lines, (line) => safeText(h, { fg: theme.textMuted }, line)),
  )
}
