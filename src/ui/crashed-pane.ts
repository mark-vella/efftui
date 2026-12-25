import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Function from "effect/Function"
import * as String from "effect/String"
import type * as AsyncResult from "effect/reactivity/AsyncResult"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Theme } from "@efftui/theme/palette.ts"

import { safeText, textLine } from "./text.ts"

const causeLines = Function.flow(Cause.pretty, String.split("\n"))

type Crashed<Msg> = {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly crash: AsyncResult.Failure<never, unknown>
}

const crashReport = <Msg>(shown: Crashed<Msg>, message: string) => {
  const { h, theme, crash } = shown

  return h.box.style({ flexGrow: 1, flexDirection: "column", padding: 1, overflow: "hidden" }).children(
    safeText(h, { fg: theme.error }, message),
    crash.cause.pipe(
      causeLines,
      Array.map((line) => safeText(h, { fg: theme.textMuted }, line)),
    ),
  )
}

/** Takes the place of a pane that crashed, and shows why. The other panes keep working. */
export const crashedPane = <Msg>(shown: Crashed<Msg>) =>
  crashReport(shown, "This pane crashed. Restart efftui to get it back.")

/** Takes the place of the whole screen when its root crashed, and shows why. The keys that quit still work. */
export const crashedApp = <Msg>(shown: Crashed<Msg>) => crashReport(shown, "efftui crashed. Quit and start it again.")

/** Takes the place of a line that crashed, without moving the lines around it. */
export const crashedLine = <Msg>(shown: Crashed<Msg> & { readonly rows: number }) => {
  const { h, theme, crash, rows } = shown

  return textLine(
    h,
    { height: rows, paddingLeft: 1, fg: theme.error },
    `This line crashed. Restart efftui to get it back. ${crash.cause.pipe(causeLines, Array.headNonEmpty)}`,
  )
}
