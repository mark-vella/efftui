import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import { RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import type { Variable } from "@efftui/debugger/EffectDebugger.ts"

import { variableNodes } from "./tree.ts"

const variable = (name: string): Variable => ({ name, value: RemoteValue.Primitive({ display: `VALUE-${name}` }) })

const hostileNames = ["\ud800", "\udc00", "\ud83d", "\ude00", "😀", "�", "a/b", "a#2", "1:a/1:b", "a", "a", "b"]

const keyOf = (names: ReadonlyArray<string>, at: number) =>
  variableNodes(Array.map(names, variable), "context")[at]?.key

describe("variable identity", () => {
  test("keeps every inspector name whole and tells each variable apart, nested ones included", () => {
    const roots = variableNodes(Array.map(hostileNames, variable), "context")
    const children = Array.flatMap(roots, (root) => variableNodes([variable("b"), variable("\ud800")], root.key))
    const keys = Array.map([...roots, ...children], ({ key }) => key)

    expect(Array.map(roots, ({ label, detail }) => [label, detail])).toEqual([
      ["\ud800", "VALUE-\ud800"],
      ["\udc00", "VALUE-\udc00"],
      ["\ud83d", "VALUE-\ud83d"],
      ["\ude00", "VALUE-\ude00"],
      ["😀", "VALUE-😀"],
      ["�", "VALUE-�"],
      ["a/b", "VALUE-a/b"],
      ["a#2", "VALUE-a#2"],
      ["1:a/1:b", "VALUE-1:a/1:b"],
      ["a", "VALUE-a"],
      ["a", "VALUE-a"],
      ["b", "VALUE-b"],
    ])
    expect(Array.dedupe(keys).length).toBe(36)
  })

  test("follows a variable through a reorder and gives the second of a name its own identity", () => {
    expect(keyOf(["\ud800", "\udc00"], 0)).toBe(keyOf(["\udc00", "\ud800"], 1))
    expect(keyOf(["a", "a", "b"], 1)).toBe(keyOf(["b", "a", "a"], 2))
    expect(keyOf(["a", "a", "b"], 1)).not.toBe(keyOf(["a", "a", "b"], 0))
  })
})
