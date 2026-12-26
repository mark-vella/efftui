// at: ./bad.test.ts
// expect: effectrc/no-tautological-assertions x4
import { assert, expect, it } from "@effect/vitest"

const LIMIT = 5

it("holds", () => {
  expect(1).toBe(1)
  expect(LIMIT).toBe(LIMIT)
  expect(LIMIT).toBe(5)
  assert.strictEqual(LIMIT, 5)
})

// at: ./good.test.ts
// accept: effectrc/no-tautological-assertions
import { assert, expect, it } from "@effect/vitest"

import { add } from "./add.ts"

const LIMIT = 5

it("adds", () => {
  expect(add(2, 3)).toBe(5)
  assert.strictEqual(add(LIMIT, 1), 6)
})
