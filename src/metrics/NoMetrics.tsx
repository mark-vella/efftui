import * as Function from "effect/Function"

import { SafeText } from "@efftui/ui/SafeText.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { PollingStatus } from "./polling.ts"

export const noMetricsText = PollingStatus.match({
  Idle: () => "Select a connected client in the Clients pane.",
  Polling: () => "No metrics reported yet.",
  Stalled: () => "The client has not answered the metrics request.",
  Paused: () => "Metrics cleared.",
})

export const NoMetrics = ({ status, note }: { readonly status: PollingStatus; readonly note: string }) => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.text}>{noMetricsText(status)}</SafeText>
      <SafeText fg={theme.textMuted}>
        {Function.pipe(status, PollingStatus.isAnyOf(["Stalled"]))
          ? "Waiting for that reply. Check that your app is still running."
          : note}
      </SafeText>
    </box>
  )
}
