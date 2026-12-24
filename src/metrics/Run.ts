import * as Array from "effect/Array"

export type Ink = "text" | "muted" | "heading" | "kind" | "line" | "secondLine" | "bar"

export type Run = {
  readonly text: string
  readonly ink: Ink
}

export type Row = ReadonlyArray<Run>

export const run = (text: string, ink: Ink): Run => ({ text, ink })

export const runsOf = (cells: ReadonlyArray<Run>): Row =>
  Array.isReadonlyArrayNonEmpty(cells)
    ? Array.map(
        Array.groupWith(cells, (self, that) => self.ink === that.ink),
        (group) =>
          run(
            Array.join(
              Array.map(group, (cell) => cell.text),
              "",
            ),
            Array.headNonEmpty(group).ink,
          ),
      )
    : []

export const rowText = (row: Row) =>
  Array.join(
    Array.map(row, (cell) => cell.text),
    "",
  )
