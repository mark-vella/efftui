import { describe, expect, test } from "bun:test"
import { Duration } from "effect"

import { closeSession, frameShowing, startSession } from "./app-session.ts"
import { emptyCensusApp, freezeSystemTime, thawSystemTime } from "./census-app.ts"

const clocks = [
  { name: "with Date pinned", pin: freezeSystemTime },
  { name: "with Date running", pin: () => undefined }
]

describe("frameShowing", () => {
  for (const { name, pin } of clocks) {
    test(`${name}, fails once its budget has passed when the text never shows, and the session closes`, async () => {
      pin()

      try {
        const setup = await startSession(emptyCensusApp)

        const failure = await frameShowing(setup, "never drawn", Duration.millis(300)).then(
          () => "shown",
          (error: Error) => error.message
        )

        expect(failure).toContain('Expected to contain: "never drawn"')

        await closeSession()

        expect(setup.renderer.isDestroyed).toBe(true)
      } finally {
        thawSystemTime()
      }
    }, 2_500)
  }
})
