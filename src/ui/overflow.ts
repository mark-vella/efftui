import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { plural } from "./display-text.ts"

export type RowWindow = {
  readonly first: number
  readonly shown: number
  readonly total: number
  readonly selected: Option.Option<number>
}

const selectedText = Function.flow(
  Option.map((index: number) => `selected ${index + 1}`),
  Option.toArray,
)

export const overflowHint = (window: RowWindow): string => {
  if (window.total === 0) {
    return ""
  }

  if (window.shown === 0) {
    return Array.join([plural(window.total, "row"), "none fit", ...selectedText(window.selected)], " · ")
  }

  const last = Number.min(window.first + window.shown, window.total)
  const above = window.first
  const below = window.total - last

  return Array.join(
    [
      `rows ${window.first + 1}–${last} of ${window.total}`,
      ...(above > 0 ? [`↑ ${above} above`] : []),
      ...(below > 0 ? [`↓ ${below} below`] : []),
      ...selectedText(window.selected),
    ],
    " · ",
  )
}
