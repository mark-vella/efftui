import * as Array from "effect/Array"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import { DebugPane, pausedTitle } from "@efftui/debug/DebugPane.tsx"
import { pauseNoticeAtom } from "@efftui/debug/atoms.ts"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { ignoreListAtom, spanStackPaneAtom, spanStackPanel } from "./atoms.ts"
import { spanStackText } from "./pane.ts"

const IgnoreListLine = () => {
  const theme = useTheme()
  const ignoreList = useAtomSuspense(ignoreListAtom).value

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      {Array.match(ignoreList.patterns, {
        onEmpty: () => "No ignore list: set debug.spanStackIgnoreList in config.json.",
        onNonEmpty: (patterns) => `Ignore list ${ignoreList.enabled ? "on" : "off"}: ${Array.join(patterns, ", ")}`,
      })}
    </SafeText>
  )
}

export const SpanStackPane = ({ title, focus }: { readonly title: string; readonly focus: Pane }) => {
  const pane = useAtomSuspense(spanStackPaneAtom).value
  const notice = useAtomSuspense(pauseNoticeAtom).value
  const send = useAtomSet(spanStackPanel.send)

  return (
    <DebugPane
      title={pausedTitle(title, notice)}
      text={spanStackText}
      focus={focus}
      pane={pane}
      send={send}
      notices={pane.phase === "captured" ? <IgnoreListLine /> : null}
    />
  )
}
