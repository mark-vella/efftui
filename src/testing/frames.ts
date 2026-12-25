import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import type { TestRendererSetup } from "@opentui/core/testing"

const insideFrames = (row: string) => Array.map(row.split("││"), (part) => part.replace(/^│/, "").replace(/ *│?$/, ""))

const isPadded = (rows: ReadonlyArray<string>) => Array.every(rows, (row) => row === "" || row.startsWith(" "))

const withoutPadding = (rows: ReadonlyArray<string>) => (isPadded(rows) ? Array.map(rows, (row) => row.slice(1)) : rows)

export const framedRowsIn: {
  (title: string): (frame: string) => ReadonlyArray<string>
  (frame: string, title: string): ReadonlyArray<string>
} = Function.dual(2, (frame: string, title: string): ReadonlyArray<string> => {
  const rows = frame.split("\n")

  return Option.match(
    Array.findFirstIndex(rows, (row) => row.includes(`─ ${title} ─`)),
    {
      onNone: () => [],
      onSome: (top) => {
        const column = Option.getOrElse(
          Array.findFirstIndex(rows[top]?.split("┐┌") ?? [], (part) => part.includes(`─ ${title} ─`)),
          () => 0,
        )

        return withoutPadding(
          Array.map(
            Array.takeWhile(Array.drop(rows, top + 1), (row) => row.startsWith("│")),
            (row) => insideFrames(row)[column] ?? "",
          ),
        )
      },
    },
  )
})

export const framedRows: {
  (title: string): (setup: TestRendererSetup) => ReadonlyArray<string>
  (setup: TestRendererSetup, title: string): ReadonlyArray<string>
} = Function.dual(2, (setup: TestRendererSetup, title: string) => framedRowsIn(setup.captureCharFrame(), title))
