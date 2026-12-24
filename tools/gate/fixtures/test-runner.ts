// at: ./passing.test.ts
// accept: everything
import { assert, it } from "@effect/vitest"

it("adds", () => {
  assert.strictEqual([1, 2].length, 2)
})

// at: ./failing.test.ts
// expect: vitest x1
import { assert, it } from "@effect/vitest"

it("adds", () => {
  assert.strictEqual([1, 2].length, 3)
})

// at: ./property.test.ts
// expect: vitest x1
import * as Schema from "effect/Schema"

import { it } from "@effect/vitest"

it.prop("stays below ten", [Schema.Int], ([value]) => value < 10)

// at: ./uncollected.spec.ts
// expect: vitest/uncollected x1
import { assert, it } from "@effect/vitest"

it("never runs", () => {
  assert.strictEqual([1, 2].length, 2)
})
