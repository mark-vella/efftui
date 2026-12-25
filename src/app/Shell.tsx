import * as Match from "effect/Match"

import { useAtomSuspense } from "@effect/atom-react"
import { AttachDialog } from "@efftui/ui/AttachDialog.tsx"
import { ThemePicker } from "@efftui/ui/ThemePicker.tsx"

import { modeAtom } from "./atoms.ts"
import type { MountedPanes } from "./panes.ts"
import type { Mode } from "./state.ts"

const Overlay = ({ mode }: { readonly mode: Mode }) =>
  Match.value(mode).pipe(
    Match.whenOr("base", "help", () => null),
    Match.when("attach", () => <AttachDialog />),
    Match.when("themes", () => <ThemePicker />),
    Match.exhaustive,
  )

/** The app as `panes.ts` draws it, with the overlays above it. */
export const Shell = ({ panes }: { readonly panes: MountedPanes }) => {
  const mode = useAtomSuspense(modeAtom).value

  return (
    <>
      <box ref={panes.attach} width="100%" height="100%" />
      <Overlay mode={mode} />
    </>
  )
}
