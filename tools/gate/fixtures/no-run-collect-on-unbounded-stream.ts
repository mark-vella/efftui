// at: ./bad.ts
// expect: effectrc/no-run-collect-on-unbounded-stream x1
import * as Stream from "effect/Stream"

export const all = Stream.never.pipe(Stream.runCollect)

export const ticks = Stream.runCollect(Stream.tick("1 second"))

// at: ./good.ts
// accept: effectrc/no-run-collect-on-unbounded-stream
import * as Stream from "effect/Stream"

export const ticks = Stream.runCollect(Stream.tick("1 second").pipe(Stream.take(10)))
