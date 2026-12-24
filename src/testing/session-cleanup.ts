import { afterAll, afterEach, beforeEach } from "bun:test"
import { Effect, Exit, FileSystem, Scope } from "effect"

import { BunServices } from "@effect/platform-bun"

import { closeSession } from "./app-session.ts"

const throwawayHomeScope = Scope.makeUnsafe()

const throwawayHome = await Effect.runPromise(
  FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped({ prefix: "efftui-test-home-" })).pipe(
    Scope.provide(throwawayHomeScope),
    Effect.provide(BunServices.layer),
  ),
)

Object.assign(process.env, {
  HOME: throwawayHome,
  XDG_CONFIG_HOME: `${throwawayHome}/config`,
  XDG_STATE_HOME: `${throwawayHome}/state`,
  TZ: "UTC",
})

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(closeSession)

afterAll(() => Effect.runPromise(Scope.close(throwawayHomeScope, Exit.void)))
