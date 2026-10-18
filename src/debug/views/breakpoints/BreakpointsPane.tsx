import { useAtomSet, useAtomSuspense } from "@effect/atom-react"

import type { Pane } from "@efftui/app/machine.ts"
import { DebugPane } from "@efftui/debug/DebugPane.tsx"
import { breakpointsPaneAtom, breakpointsPanel } from "./atoms.ts"
import { breakpointsText } from "./pane.ts"

export const BreakpointsPane = ({ title, focus }: { readonly title: string; readonly focus: Pane }) => {
  const pane = useAtomSuspense(breakpointsPaneAtom).value
  const send = useAtomSet(breakpointsPanel.send)

  return <DebugPane title={title} text={breakpointsText} focus={focus} pane={pane} send={send} />
}
