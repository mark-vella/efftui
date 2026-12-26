import type { Theme } from "@efftui/theme/palette.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import type { Ink, Row } from "./Run.ts"

const inks = (theme: Theme): Record<Ink, string> => ({
  text: theme.text,
  muted: theme.textMuted,
  heading: theme.primary,
  kind: theme.primary,
  line: theme.info,
  secondLine: theme.accent,
  bar: theme.primary,
})

export const RunsLine = ({ row, background }: { readonly row: Row; readonly background?: string | undefined }) => {
  const theme = useTheme()
  const colors = inks(theme)

  return (
    <box height={1} flexShrink={0} backgroundColor={background ?? theme.background}>
      <SafeText wrapMode="none" truncate>
        <Runs runs={row} style={(run) => ({ fg: colors[run.ink] })} />
      </SafeText>
    </box>
  )
}
