import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { surfaceOrder } from "./surfaces.ts"
import { defaultViews, viewsOf, withView } from "./views.ts"

describe("views", () => {
  test("every surface lists its views in order", () => {
    expect(Array.map(surfaceOrder, (surface) => [surface, viewsOf(surface)])).toEqual([
      ["clients", ["list"]],
      ["tracer", ["tree", "operations", "heatmap", "waterfall", "flame"]],
      ["metrics", ["tree", "charts"]],
      ["context", ["tree"]],
      ["span-stack", ["list"]],
      ["fibers", ["tree"]],
      ["breakpoints", ["list"]],
    ])
  })

  test("every surface starts on its first view", () => {
    expect(defaultViews).toEqual({
      clients: "list",
      tracer: "tree",
      metrics: "tree",
      context: "tree",
      "span-stack": "list",
      fibers: "tree",
      breakpoints: "list",
    })
  })

  test("a surface switches only to one of its own views", () => {
    expect([withView(defaultViews, "tracer", "flame"), withView(defaultViews, "metrics", "flame")]).toEqual([
      Option.some({ ...defaultViews, tracer: "flame" }),
      Option.none(),
    ])
  })
})
