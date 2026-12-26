// at: src/{probe}/efftui/nested-yield.ts
// expect: efftui/no-nested-yield x1
import * as Effect from "effect/Effect"

export const nested = (greet: Effect.Effect<(name: string) => Effect.Effect<string>>) =>
  Effect.gen(function* () {
    return yield* (yield* greet)("ada")
  })

// at: src/{probe}/efftui/bound-yield.ts
// accept: efftui/no-nested-yield
import * as Effect from "effect/Effect"

export const bound = (greeter: Effect.Effect<(name: string) => Effect.Effect<string>>) =>
  Effect.gen(function* () {
    const greet = yield* greeter

    return yield* greet("ada")
  })

// at: src/{probe}/efftui/non-ascii.ts
// expect: efftui/no-non-ascii-string-raw x1
export const middleDot = String.raw`· C`

export const ascii = String.raw`\d+`

// at: src/{probe}/efftui/silent-error.ts
// expect: efftui/tagged-error-message x1
import * as Schema from "effect/Schema"

export class Silent extends Schema.TaggedError<Silent, { readonly brand: unique symbol }>()("Silent", {
  id: Schema.Int,
}) {}

export class Spoken extends Schema.TaggedError<Spoken, { readonly brand: unique symbol }>()("Spoken", {
  id: Schema.Int,
}) {
  override get message() {
    return `Item ${this.id} is missing`
  }
}

// at: src/{probe}/efftui/service-constructor.ts
// expect: efftui/no-aliased-service-constructor-imports x1
import { makeClients } from "@efftui/clients/Clients.ts"

export const clients = makeClients

// at: src/{probe}/efftui/service-constructor.test.ts
// accept: efftui/no-aliased-service-constructor-imports
import { makeClients } from "@efftui/clients/Clients.ts"

export const clients = makeClients

// at: src/{probe}/efftui/app-actor.ts
// expect: efftui/no-app-actor-import x1
import { appActor } from "@efftui/app/atoms.ts"

export const actor = appActor

// at: src/{probe}/efftui/app-actor.test.ts
// accept: efftui/no-app-actor-import
import { appActor } from "@efftui/app/atoms.ts"

export const actor = appActor

// at: src/{probe}/efftui/src/tracer/views/flame/pane.ts
// expect: efftui/view-boundaries x1
import { waterfall } from "@efftui/tracer/views/waterfall/machine.ts"
import { flame } from "./atoms.ts"

export const used = [waterfall, flame]

// at: src/{probe}/efftui/manual-run.test.ts
// expect: efftui/no-manual-effect-run-in-tests x1
import * as Effect from "effect/Effect"

export const ran = Effect.runSync(Effect.succeed(1))

export const built = Effect.succeed(1)

// at: src/{probe}/efftui/config-provider.test.ts
// expect: efftui/no-private-config-provider-in-tests x1
import * as ConfigProvider from "effect/ConfigProvider"
import * as Layer from "effect/Layer"

const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({}))

export const hidden = Layer.empty.pipe(Layer.provide(environment))

export const shared = Layer.empty.pipe(Layer.provideMerge(environment))

// at: src/{probe}/efftui/timers.ts
// expect: efftui/no-raw-timers x1
export const timer = setTimeout(() => undefined, 10_000)

// at: src/{probe}/efftui/timers.test.ts
// accept: efftui/no-raw-timers
export const timer = setTimeout(() => undefined, 10_000)

// at: src/{probe}/efftui/raw-text.ts
// expect: efftui/no-raw-text-elements x4
import type * as OpenTui from "@effect/ui-opentui/OpenTui"

export const row = <Msg>(h: OpenTui.H<Msg>, name: string) => h.text.children(h.span.children(name))

export const heading = <Msg>(h: OpenTui.H<Msg>, name: string) => {
  const { b } = h

  return h.box.children(h["text"].children(b.children(name)))
}

// at: src/{probe}/efftui/safe-text.ts
// accept: efftui/no-raw-text-elements
import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import { safeText } from "@efftui/ui/text.ts"

export const row = <Msg>(h: OpenTui.H<Msg>, line: { readonly text: string }) => h.box.children(safeText(h, {}, line.text))
