// at: ./bad.test.ts
// expect: effectrc/no-unsignaled-poll x1
import { expect } from "@effect/vitest"

await expect.poll(() => sendSpy.mock.calls.length).toBe(1)

// at: ./good.test.ts
// accept: effectrc/no-unsignaled-poll
import * as Deferred from "effect/Deferred"

const sent = yield * Deferred.make<void>()
yield * Deferred.await(sent)
