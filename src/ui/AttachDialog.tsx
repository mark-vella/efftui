import { useAtomSet, useAtomSuspense } from "@effect/atom-react"

import { debugSession, lastAttachUrlAtom } from "@efftui/debug/atoms.ts"
import { frameTitle } from "./frame.ts"
import { SafeText } from "./SafeText.tsx"
import { useTheme } from "./use-theme.ts"

export const AttachDialog = () => {
  const theme = useTheme()
  const lastUrl = useAtomSuspense(lastAttachUrlAtom).value
  const send = useAtomSet(debugSession.send)

  return (
    <box
      position="absolute"
      top={0}
      left={0}
      right={0}
      bottom={1}
      zIndex={100}
      alignItems="center"
      justifyContent="center"
    >
      <box
        width={72}
        maxWidth="100%"
        height={5}
        flexDirection="column"
        paddingX={1}
        border
        borderStyle="rounded"
        borderColor={theme.borderActive}
        title={frameTitle("Attach Debug Session")}
        titleColor={theme.borderActive}
        backgroundColor={theme.backgroundPanel}
      >
        <SafeText fg={theme.textMuted}>Inspector URL printed by node --inspect or bun --inspect:</SafeText>
        <input
          value={lastUrl}
          focused
          placeholder="ws://127.0.0.1:9229/…"
          placeholderColor={theme.textMuted}
          textColor={theme.text}
          focusedTextColor={theme.text}
          backgroundColor={theme.background}
          focusedBackgroundColor={theme.background}
          cursorColor={theme.accent}
          onInput={(value) => send({ type: "ATTACH.EDIT", draft: value })}
        />
      </box>
    </box>
  )
}
