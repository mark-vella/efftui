// at: ./bad.test.ts
// expect: effectrc/no-flake-masking x2
import { it } from "@effect/vitest"

it("processes job", { retry: 2, timeout: 30_000 }, () => runJob())

// at: ./good.test.ts
// accept: effectrc/no-flake-masking
import * as Effect from "effect/Effect"
import { assert, it } from "@effect/vitest"

it.effect("processes job", () => Effect.map(runJob(), (job) => assert.strictEqual(job.status, "done")))
