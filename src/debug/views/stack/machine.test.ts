import { describe, expect, test } from "bun:test"

import { node } from "@efftui/debug/tree.ts"

import { visibleSpans } from "./machine.ts"

const spans = ["fixture.inner", "fixture.inner.retry", "fixture.outer", "fixture.inner.last"].map((name, index) =>
  node({ key: `span/${index}`, label: name, detail: "" }),
)

describe("visibleSpans", () => {
  test("folds each run of adjacent ignored spans into one row", () => {
    const labels = visibleSpans(spans, ["fixture.inner*"], true).map((span) => span.label)

    expect(labels).toEqual(["…ignored…", "fixture.outer", "…ignored…"])
  })
})
