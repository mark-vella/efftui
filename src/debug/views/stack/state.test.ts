import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"

import { node } from "@efftui/debug/tree.ts"

import { visibleSpans } from "./state.ts"

const spans = Array.map(
  ["fixture.inner", "fixture.inner.retry", "fixture.outer", "fixture.inner.last"],
  (name, index) => node({ key: `span/${index}`, label: name, detail: "" }),
)

test("visibleSpans folds each run of adjacent ignored spans into one row", () => {
  const labels = Function.pipe(
    spans,
    visibleSpans(["fixture.inner*"], true),
    Array.map((span) => span.label),
  )

  expect(labels).toEqual(["…ignored…", "fixture.outer", "…ignored…"])
})
