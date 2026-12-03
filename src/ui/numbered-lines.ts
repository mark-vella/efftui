import { Array } from "effect"

export type NumberedLine<A> = { readonly line: number; readonly value: A }

export const numberLines = <A>(lines: ReadonlyArray<A>): ReadonlyArray<NumberedLine<A>> =>
  Array.map(lines, (value, line) => ({ line, value }))
