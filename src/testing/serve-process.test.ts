import { expect } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"

import { testEffect } from "./effect-test.ts"
import { environmentIn } from "./serve-process.ts"

const it = ConfigProvider.fromUnknown({ PATH: "/controlled/bin" }).pipe(ConfigProvider.layer, testEffect)

it.effect("the isolated child environment reads PATH from its ConfigProvider", () =>
  Effect.gen(function* () {
    const environment = yield* environmentIn("/isolated/home")

    expect(environment).toEqual({
      HOME: "/isolated/home",
      XDG_CONFIG_HOME: "/isolated/home/config",
      XDG_STATE_HOME: "/isolated/home/state",
      PATH: "/controlled/bin",
    })
  }),
)
