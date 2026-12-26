import { expect, test } from "bun:test"
import * as Duration from "effect/Duration"

import * as AppSession from "./app-session.ts"
import * as CensusApp from "./census-app.ts"

const clocks = [
  { name: "with Date pinned", pin: CensusApp.freezeSystemTime },
  { name: "with Date running", pin: () => undefined },
]

for (const { name, pin } of clocks) {
  test(`${name}, fails once its budget has passed when the text never shows, and the session closes`, async () => {
    pin()

    try {
      const setup = await AppSession.startSession(CensusApp.emptyCensusApp)

      const failure = await AppSession.frameShowing(setup, "never drawn", Duration.millis(300)).then(
        () => "shown",
        String,
      )

      expect(failure).toContain('Expected to contain: "never drawn"')

      await AppSession.closeSession()

      expect(setup.renderer.isDestroyed).toBe(true)
    } finally {
      CensusApp.thawSystemTime()
    }
  }, 2500)
}
