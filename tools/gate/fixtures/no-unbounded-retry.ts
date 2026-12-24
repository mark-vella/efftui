// at: ./bad.ts
// expect: effectrc/no-unbounded-retry x1
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"

const result = Effect.retry(callApi, Schedule.exponential("100 millis"))

// at: ./good.ts
// accept: effectrc/no-unbounded-retry
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"

const result = Effect.retry(callApi, { times: 3, schedule: Schedule.exponential("100 millis") })
