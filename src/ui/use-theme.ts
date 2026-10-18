import { useAtomSuspense } from "@effect/atom-react"

import { themeAtom } from "@efftui/theme/atoms.ts"

export const useTheme = () => useAtomSuspense(themeAtom).value
