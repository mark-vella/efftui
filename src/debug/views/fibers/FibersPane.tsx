import { useAtomSet, useAtomSuspense } from "@effect/atom-react"

import type { Pane } from "@efftui/app/machine.ts"
import { DebugPane } from "@efftui/debug/DebugPane.tsx"
import { fibersPaneAtom, fibersPanel, trackedFibersAtom } from "./atoms.ts"
import { fibersText } from "./pane.ts"

export const FibersPane = ({ title, focus }: { readonly title: string; readonly focus: Pane }) => {
  const pane = useAtomSuspense(fibersPaneAtom).value
  const tracked = useAtomSuspense(trackedFibersAtom).value
  const send = useAtomSet(fibersPanel.send)

  return (
    <DebugPane
      title={pane.phase === "captured" ? `${title} · ${tracked} tracked` : title}
      text={fibersText}
      focus={focus}
      pane={pane}
      send={send}
    />
  )
}
