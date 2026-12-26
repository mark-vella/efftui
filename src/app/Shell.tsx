import * as Match from "effect/Match"

import { useAtomSuspense, useAtomValue } from "@effect/atom-react"
import { activeClientAtom, clientCountAtom, serverAtom } from "@efftui/clients/atoms.ts"
import { foreignClaimsAtom, sessionViewAtom } from "@efftui/debug/atoms.ts"
import type { HelpScroll } from "@efftui/keymap/register.ts"
import { AttachDialog } from "@efftui/ui/AttachDialog.tsx"
import { ConfigProblem } from "@efftui/ui/ConfigProblem.tsx"
import { HelpPanel } from "@efftui/ui/HelpPanel.tsx"
import { NoticeLine } from "@efftui/ui/NoticeLine.tsx"
import { ReconnectBanner } from "@efftui/ui/ReconnectBanner.tsx"
import { StatusLine } from "@efftui/ui/StatusLine.tsx"
import { ThemePicker } from "@efftui/ui/ThemePicker.tsx"
import { WhichKey } from "@efftui/ui/WhichKey.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { Header } from "./Header.tsx"
import { PanesSlot } from "./PanesSlot.tsx"
import { modeAtom, sessionLinkAtom, surfaceAtom, viewsAtom } from "./atoms.ts"
import type { Mode } from "./machine.ts"
import type { MountedPanes } from "./panes.ts"

const Overlay = ({ mode, helpScroll }: { readonly mode: Mode; readonly helpScroll: HelpScroll }) =>
  Match.value(mode).pipe(
    Match.when("base", () => null),
    Match.when("help", () => <HelpPanel scrollRef={helpScroll} />),
    Match.when("attach", () => <AttachDialog />),
    Match.when("themes", () => <ThemePicker />),
    Match.exhaustive,
  )

export const Shell = ({
  helpScroll,
  attachPanes,
}: {
  readonly helpScroll: HelpScroll
  readonly attachPanes: MountedPanes["attach"]
}) => {
  const theme = useTheme()
  const surface = useAtomSuspense(surfaceAtom).value
  const views = useAtomSuspense(viewsAtom).value
  const mode = useAtomSuspense(modeAtom).value
  const server = useAtomSuspense(serverAtom).value
  const clientCount = useAtomSuspense(clientCountAtom).value
  const activeClient = useAtomSuspense(activeClientAtom).value
  const session = useAtomValue(sessionViewAtom)
  const link = useAtomSuspense(sessionLinkAtom).value
  const claims = useAtomValue(foreignClaimsAtom)

  return (
    <box width="100%" height="100%" flexDirection="column" backgroundColor={theme.background}>
      <Header surface={surface} views={views} server={server} active={activeClient} clientCount={clientCount} />
      <PanesSlot attach={attachPanes} />
      <NoticeLine />
      <ConfigProblem />
      <StatusLine session={session} link={link} claims={claims} />
      <ReconnectBanner link={link} />
      <Overlay mode={mode} helpScroll={helpScroll} />
      <WhichKey />
    </box>
  )
}
