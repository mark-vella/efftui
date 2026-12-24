import * as Array from "effect/Array"
import * as Number from "effect/Number"

import { SafeText } from "./SafeText.tsx"
import { useTheme } from "./use-theme.ts"

export const keyColumnWidth = (rows: ReadonlyArray<{ readonly keys: string }>) =>
  Array.reduce(rows, 0, (widest, row) => Number.max(widest, row.keys.length)) + 2

export const KeyRow = ({
  keys,
  label,
  keyWidth,
  opensMenu = false,
}: {
  readonly keys: string
  readonly label: string
  readonly keyWidth: number
  readonly opensMenu?: boolean
}) => {
  const theme = useTheme()

  return (
    <box height={1} flexDirection="row">
      <box width={keyWidth} flexShrink={0}>
        <SafeText wrapMode="none" fg={theme.accent}>
          {keys}
        </SafeText>
      </box>
      <SafeText wrapMode="none" truncate fg={opensMenu ? theme.primary : theme.text}>
        {label}
      </SafeText>
    </box>
  )
}
