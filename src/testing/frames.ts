import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as String from "effect/String"

import type { TestRendererSetup } from "@opentui/core/testing"

const insideFrames = (row: string) =>
  Function.pipe(
    row,
    String.split("││"),
    Array.map((part) => part.replace(/^│/, "").replace(/ *│?$/, "")),
  )

const isPadded = (rows: ReadonlyArray<string>) => Array.every(rows, (row) => row === "" || row.startsWith(" "))

const withoutPadding = (rows: ReadonlyArray<string>) => (isPadded(rows) ? Array.map(rows, (row) => row.slice(1)) : rows)

export const framedRowsIn: {
  (title: string): (frame: string) => ReadonlyArray<string>
  (frame: string, title: string): ReadonlyArray<string>
} = Function.dual(2, (frame: string, title: string): ReadonlyArray<string> => {
  const rows = String.split(frame, "\n")

  const namesFrame = String.includes(`─ ${title} ─`)

  return Array.findFirstIndex(rows, namesFrame).pipe(
    Option.match({
      onNone: () => [],
      onSome: (top) => {
        const column = Array.findFirstIndex(rows[top]?.split("┐┌") ?? [], namesFrame).pipe(Option.getOrElse(() => 0))

        return Function.pipe(
          rows,
          Array.drop(top + 1),
          Array.takeWhile(String.startsWith("│")),
          Array.map((row) => insideFrames(row)[column] ?? ""),
          withoutPadding,
        )
      },
    }),
  )
})

export const framedRows: {
  (title: string): (setup: TestRendererSetup) => ReadonlyArray<string>
  (setup: TestRendererSetup, title: string): ReadonlyArray<string>
} = Function.dual(2, (setup: TestRendererSetup, title: string) => framedRowsIn(setup.captureCharFrame(), title))
