// at: src/{probe}/restrictions/app-code.ts
// expect: no-restricted-globals x1, no-restricted-imports x3, no-restricted-properties x2
import { afterEach } from "bun:test"
import * as Effect from "effect/Effect"

import { theme } from "../theme.ts"
import { source } from "repos/effect/index.ts"

export const nanos = BigInt(1)

export const ran = Effect.runSync(Effect.succeed(1))

export const tagOf = (value: { readonly _tag: string }) => value._tag

export const used = [afterEach, theme, source]

// at: src/{probe}/restrictions/in-tests.test.ts
// expect: no-restricted-properties x1
// accept: no-restricted-globals, no-restricted-imports
import { afterEach } from "bun:test"

export const nanos = BigInt(1)

export const tagOf = (value: { readonly _tag: string }) => value._tag

export const used = [afterEach]

// at: src/debugger/fixtures/{probe}-program.ts
// expect: no-restricted-imports x1
// accept: no-debugger
import { runFixture } from "../../testing/run-fixture.ts"
import { inspector } from "@efftui/debugger/InspectorClient.ts"

export const pause = () => {
  debugger
}

export const used = [runFixture, inspector]

// at: src/{probe}/restrictions/debugger-elsewhere.ts
// expect: no-debugger x1
export const pause = () => {
  debugger
}

// at: src/{probe}/restrictions/string-raw.test.ts
// expect: unicorn/prefer-string-raw x1
export const row = "route=\\u{9}"

// at: src/release/launcher/{probe}.ts
// expect: no-restricted-imports x1
// accept: effectrc/no-runtime-typeof, effectrc/no-unknown-parameters
import { spawnSync } from "node:child_process"

import * as Effect from "effect/Effect"

export const describe = (value: unknown) => typeof value === "string"

export const used = [spawnSync, Effect]

// at: src/{probe}/restrictions/launcher-elsewhere.ts
// expect: effectrc/no-runtime-typeof x1, effectrc/no-unknown-parameters x1
export const describe = (value: unknown) => typeof value === "string"

// at: src/{probe}/restrictions/duplicate-imports.ts
// expect: import/no-duplicates x1
import { queue } from "./policy.ts"
import { store } from "./policy.ts"

export const used = [queue, store]

// at: src/{probe}/restrictions/test-layer-elsewhere.ts
// expect: effectrc/no-test-code-in-src x1
import * as Layer from "effect/Layer"

export const storeTestLayer = Layer.empty

// at: src/{probe}/restrictions/layer-parameter.ts
// expect: effectrc/no-service-parameters x1
import type * as Layer from "effect/Layer"

export const nameOf = (services: Layer.Layer<never>) => String(services)

// at: src/{probe}/restrictions/exit-elsewhere.ts
// expect: unicorn/no-process-exit x1
export const stop = () => process.exit(0)
