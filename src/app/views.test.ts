import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { surfaceOrder } from "./surfaces.ts"
import * as Views from "./views.ts"

test("every surface lists its views in order", () => {
  expect(Array.map(surfaceOrder, (surface) => [surface, Views.viewsOf(surface)])).toEqual([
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
  expect(Views.defaultViews).toEqual({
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
  expect([
    Views.withView(Views.defaultViews, "tracer", "flame"),
    Views.withView(Views.defaultViews, "metrics", "flame"),
  ]).toEqual([Option.some({ ...Views.defaultViews, tracer: "flame" }), Option.none()])
})
