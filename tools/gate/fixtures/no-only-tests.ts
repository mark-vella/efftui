// at: ./bad.test.ts
// expect: effectrc/no-only-tests x1
import { it } from "@effect/vitest"

it.only("decodes config", () => {})

// at: ./good.test.ts
// accept: effectrc/no-only-tests
import { it } from "@effect/vitest"

it("decodes config", () => {})
