import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Tuple from "effect/Tuple"

import type { SpanProps } from "@opentui/react"

import { SafeSpan } from "./SafeText.tsx"

type RunStyle = Pick<SpanProps, "fg" | "bg" | "attributes">

const placed = Function.flow(
  <R extends { readonly text: string }>(runs: ReadonlyArray<R>) =>
    Array.mapAccum(runs, 0, (start, run) => [start + run.text.length, { start, run }] as const),
  Tuple.get(1),
  Array.filter((placement) => placement.run.text.length > 0),
)

export const Runs = <R extends { readonly text: string }>(props: {
  readonly runs: ReadonlyArray<R>
  readonly style: (run: R) => RunStyle
}) => (
  <>
    {Array.map(placed(props.runs), (placement) => (
      <SafeSpan key={placement.start} {...props.style(placement.run)}>
        {placement.run.text}
      </SafeSpan>
    ))}
  </>
)
