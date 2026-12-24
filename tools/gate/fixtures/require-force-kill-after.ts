// at: ./bad.ts
// expect: effectrc/require-force-kill-after x1
import * as ChildProcess from "effect/process/ChildProcess"

ChildProcess.make("git", ["status"])

// at: ./good.ts
// accept: effectrc/require-force-kill-after
import * as ChildProcess from "effect/process/ChildProcess"

ChildProcess.make("git", ["status"], { forceKillAfter: "5 seconds" })
