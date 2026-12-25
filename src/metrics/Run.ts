import * as Array from "effect/Array"
import * as Function from "effect/Function"

export type Ink = "text" | "muted" | "heading" | "kind" | "line" | "secondLine" | "bar"

export type Run = {
  readonly text: string
  readonly ink: Ink
}

export type Row = ReadonlyArray<Run>

export const run: {
  (ink: Ink): (text: string) => Run
  (text: string, ink: Ink): Run
} = Function.dual(2, (text: string, ink: Ink): Run => ({ text, ink }))

export const runsOf = (cells: ReadonlyArray<Run>): Row =>
  Array.isReadonlyArrayNonEmpty(cells)
    ? Function.pipe(
        cells,
        Array.groupWith((self, that) => self.ink === that.ink),
        Array.map((group) =>
          run(
            Function.pipe(
              group,
              Array.map((cell) => cell.text),
              Array.join(""),
            ),
            Array.headNonEmpty(group).ink,
          ),
        ),
      )
    : []

export const rowText = (row: Row) =>
  Function.pipe(
    row,
    Array.map((cell) => cell.text),
    Array.join(""),
  )
