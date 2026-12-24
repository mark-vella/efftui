import * as Option from "effect/Option"

import { useAtomSuspense } from "@effect/atom-react"
import { noticeAtom } from "@efftui/commands/atoms.ts"

import { SafeText } from "./SafeText.tsx"
import { useTheme } from "./use-theme.ts"

/** One line with the outcome of the last copy, reveal or export, while it lasts. */
export const NoticeLine = () => {
  const theme = useTheme()
  const notice = useAtomSuspense(noticeAtom).value

  return Option.match(notice, {
    onNone: () => null,
    onSome: ({ text, tone }) => (
      <box height={1} flexShrink={0} paddingLeft={1} backgroundColor={theme.backgroundPanel}>
        <SafeText wrapMode="none" truncate fg={tone === "done" ? theme.success : theme.error}>
          {text}
        </SafeText>
      </box>
    ),
  })
}
