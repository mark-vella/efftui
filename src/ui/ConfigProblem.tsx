import * as Option from "effect/Option"

import { useAtomSuspense } from "@effect/atom-react"
import { appConfigAtom } from "@efftui/app/atoms.ts"

import { ProblemLine } from "./ProblemLine.tsx"
import { useTheme } from "./use-theme.ts"

export const ConfigProblem = () => {
  const theme = useTheme()
  const { problem } = useAtomSuspense(appConfigAtom).value

  return Option.match(problem, {
    onNone: () => null,
    onSome: (ignored) => (
      <box flexShrink={0} paddingLeft={1} backgroundColor={theme.backgroundPanel}>
        <ProblemLine problem={Option.some(ignored.message)} />
      </box>
    ),
  })
}
