import { useAtom } from "@effect/atom-react"
import { attachDraftAtom } from "@efftui/debug/atoms.ts"

import { SafeText } from "./SafeText.tsx"
import { frameTitle } from "./frame.ts"
import { useTheme } from "./use-theme.ts"

export const AttachDialog = () => {
  const theme = useTheme()
  const [draft, setDraft] = useAtom(attachDraftAtom)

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
          value={draft}
          focused
          placeholder="ws://127.0.0.1:9229/…"
          placeholderColor={theme.textMuted}
          textColor={theme.text}
          focusedTextColor={theme.text}
          backgroundColor={theme.background}
          focusedBackgroundColor={theme.background}
          cursorColor={theme.accent}
          onInput={setDraft}
        />
      </box>
    </box>
  )
}
