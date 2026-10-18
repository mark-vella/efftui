import { useAtomSet, useAtomSuspense } from "@effect/atom-react"

import type { Pane } from "@efftui/app/machine.ts"
import { pauseNoticeAtom } from "@efftui/debug/atoms.ts"
import { DebugPane, pausedTitle } from "@efftui/debug/DebugPane.tsx"
import { contextPaneAtom, contextPanel } from "./atoms.ts"
import { contextText } from "./pane.ts"

export const ContextPane = ({ title, focus }: { readonly title: string; readonly focus: Pane }) => {
  const pane = useAtomSuspense(contextPaneAtom).value
  const notice = useAtomSuspense(pauseNoticeAtom).value
  const send = useAtomSet(contextPanel.send)

  return <DebugPane title={pausedTitle(title, notice)} text={contextText} focus={focus} pane={pane} send={send} />
}
