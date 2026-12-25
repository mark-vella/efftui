import * as Option from "effect/Option"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import { describeDisconnect, Disconnect, RemoteConnection } from "@efftui/remote/RemoteSession.ts"
import type { Theme } from "@efftui/theme/palette.ts"

import { headerRows } from "./layout-budget.ts"
import { textLine } from "./text.ts"

const lostConnection = (link: Option.Option<RemoteConnection>) =>
  Option.flatMap(link, (connection) =>
    RemoteConnection.$is("Reconnecting")(connection) && !Disconnect.$is("ResyncRequired")(connection.reason)
      ? Option.some(connection)
      : Option.none(),
  )

/** One row over the top of the body while the connection to the session is lost, until it is back. */
export const reconnectBanner = <Msg>(shown: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly link: Option.Option<RemoteConnection>
}) => {
  const { h, theme, link } = shown

  return link.pipe(
    lostConnection,
    Option.match({
      onNone: () => null,
      onSome: ({ reason, attempt }) =>
        h.box
          .style({
            position: "absolute",
            left: 0,
            right: 0,
            top: headerRows,
            height: 1,
            zIndex: 50,
            paddingLeft: 1,
            backgroundColor: theme.warning,
          })
          .children(
            textLine(
              h,
              { fg: theme.background },
              `session connection lost: ${describeDisconnect(reason)} · reconnecting, attempt ${attempt}`,
            ),
          ),
    }),
  )
}
