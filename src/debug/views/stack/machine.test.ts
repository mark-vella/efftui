import { expect, test } from "bun:test"
import * as Array from "effect/Array"

import { node } from "@efftui/debug/tree.ts"

import { visibleSpans } from "./machine.ts"

const spans = Array.map(
  ["fixture.inner", "fixture.inner.retry", "fixture.outer", "fixture.inner.last"],
  (name, index) => node({ key: `span/${index}`, label: name, detail: "" }),
)

test("visibleSpans folds each run of adjacent ignored spans into one row", () => {
  const labels = Array.map(visibleSpans(spans, ["fixture.inner*"], true), (span) => span.label)

  expect(labels).toEqual(["…ignored…", "fixture.outer", "…ignored…"])
})
