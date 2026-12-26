import * as Array from "effect/Array"
import * as Predicate from "effect/Predicate"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { TextNodeOptions, TextOptions } from "@opentui/core"

import { displayText } from "./display-text.ts"

type TextStyle = OpenTui.StyleOf<TextOptions>

/** One stretch of text in a line: plain, or with its own colours and attributes. */
export type Run =
  | string
  | ({ readonly text: string } & Pick<OpenTui.StyleOf<TextNodeOptions>, "fg" | "bg" | "attributes">)

/** Text whose every string is written through `displayText`. */
export const safeText = <Msg>(h: OpenTui.H<Msg>, style: TextStyle, ...runs: ReadonlyArray<Run>) =>
  h.text.style(style).children(
    Array.map(runs, (run) => {
      if (Predicate.isString(run)) {
        return displayText(run)
      }

      const { text, ...ink } = run

      return h.span.style(ink).children(displayText(text))
    }),
  )

/** `safeText` on one row, cut where the row ends. */
export const textLine = <Msg>(h: OpenTui.H<Msg>, style: TextStyle, ...runs: ReadonlyArray<Run>) =>
  safeText(h, { height: 1, flexShrink: 0, wrapMode: "none", truncate: true, ...style }, ...runs)
