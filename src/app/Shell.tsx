import * as Match from "effect/Match"

import { useAtomSuspense } from "@effect/atom-react"
import type { HelpScroll } from "@efftui/keymap/register.ts"
import { AttachDialog } from "@efftui/ui/AttachDialog.tsx"
import { HelpPanel } from "@efftui/ui/HelpPanel.tsx"
import { ThemePicker } from "@efftui/ui/ThemePicker.tsx"
import { WhichKey } from "@efftui/ui/WhichKey.tsx"

import { modeAtom } from "./atoms.ts"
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

/** The app as `panes.ts` draws it, with the overlays above it. */
export const Shell = ({ helpScroll, panes }: { readonly helpScroll: HelpScroll; readonly panes: MountedPanes }) => {
  const mode = useAtomSuspense(modeAtom).value

  return (
    <>
      <box ref={panes.attach} width="100%" height="100%" />
      <Overlay mode={mode} helpScroll={helpScroll} />
      <WhichKey />
    </>
  )
}
