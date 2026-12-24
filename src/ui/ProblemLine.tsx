import * as Option from "effect/Option"

import { SafeText } from "./SafeText.tsx"
import { useTheme } from "./use-theme.ts"

export const ProblemLine = ({ problem }: { readonly problem: Option.Option<string> }) => {
  const theme = useTheme()

  return Option.match(problem, {
    onNone: () => null,
    onSome: (reason) => <SafeText fg={theme.error}>{reason}</SafeText>,
  })
}
