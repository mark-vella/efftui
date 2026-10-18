import type { Theme } from "@efftui/theme/palette.ts"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"
import type { Ink, Row } from "./Run.ts"

const inks = (theme: Theme): Record<Ink, string> => ({
  text: theme.text,
  muted: theme.textMuted,
  heading: theme.primary,
  kind: theme.primary,
  line: theme.info,
  secondLine: theme.accent,
  bar: theme.primary
})

export const RunsLine = ({ row, background }: { readonly row: Row; readonly background?: string }) => {
  const theme = useTheme()
  const colors = inks(theme)

  return (
    <box height={1} flexShrink={0} backgroundColor={background ?? theme.background}>
      <SafeText wrapMode="none" truncate>
        {row.map((run, index) => (
          <SafeSpan key={index} fg={colors[run.ink]}>
            {run.text}
          </SafeSpan>
        ))}
      </SafeText>
    </box>
  )
}
