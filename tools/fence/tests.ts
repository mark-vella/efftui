// at: src/{probe}/policy/beside.test.ts
// accept: effectrc/no-test-code-in-src, effectrc/no-layer-mock, effectrc/no-flake-masking
import { expect, test } from "bun:test"
import * as Layer from "effect/Layer"

export const stub = Layer.mock(Clients)({})

test("a budget", () => expect(1 + 1).toBe(2), 10_000)

// at: src/{probe}/policy/production.ts
// expect: effectrc/no-test-code-in-src x1
export const layerTest = 1

// at: src/{probe}/policy/retry.test.ts
// expect: effectrc/no-flake-masking x1
import { expect, it } from "vitest"

it("retries", { retry: 3 }, () => expect(1 + 1).toBe(2))

// at: src/{probe}/policy/console.ts
// expect: no-console x1
console.log("printed")
