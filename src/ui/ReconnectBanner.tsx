import * as Option from "effect/Option"

import { describeDisconnect, Disconnect, RemoteConnection } from "@efftui/remote/RemoteSession.ts"

import { SafeText } from "./SafeText.tsx"
import { headerRows } from "./layout-budget.ts"
import { useTheme } from "./use-theme.ts"

const lostConnection = (link: Option.Option<RemoteConnection>) =>
  Option.flatMap(link, (connection) =>
    RemoteConnection.$is("Reconnecting")(connection) && !Disconnect.$is("ResyncRequired")(connection.reason)
      ? Option.some(connection)
      : Option.none(),
  )

/** One row over the top of the body while the connection to the session is lost, until it is back. */
export const ReconnectBanner = ({ link }: { readonly link: Option.Option<RemoteConnection> }) => {
  const theme = useTheme()

  const lost = lostConnection(link)

  return Option.match(lost, {
    onNone: () => null,
    onSome: ({ reason, attempt }) => (
      <box
        position="absolute"
        left={0}
        right={0}
        top={headerRows}
        height={1}
        zIndex={50}
        paddingLeft={1}
        backgroundColor={theme.warning}
      >
        <SafeText wrapMode="none" truncate fg={theme.background}>
          {`session connection lost: ${describeDisconnect(reason)} · reconnecting, attempt ${attempt}`}
        </SafeText>
      </box>
    ),
  })
}
