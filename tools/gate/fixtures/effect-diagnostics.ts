// at: ./bad.ts
// expect: effect/preferNamespaceImport x1, effect/floatingEffect x1, effect/schemaClassMissingBrand x1, effect/newSchemaClass x1, effect/effectFnOpportunity x2, effect/runEffectInsideEffect x1, effect/tryCatchInEffectGen x1, effect/deterministicKeys, effect/leakingRequirements
import { Effect } from "effect"
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

class ProbeError extends Schema.TaggedError<ProbeError>()("ProbeError", {
  code: Schema.String,
}) {}

export class Disk extends Context.Service<
  Disk,
  {
    readonly write: (data: string) => Effect.Effect<void>
  }
>()("non-deterministic/Disk") {}

export class LeakyService extends Context.Service<
  LeakyService,
  {
    readonly read: Effect.Effect<string, never, Disk>
    readonly load: (key: string) => Effect.Effect<string, never, Disk>
  }
>()("non-deterministic/LeakyService") {}

export class UntracedService extends Context.Service<
  UntracedService,
  {
    readonly scale: (amount: number) => Effect.Effect<number>
  }
>()("non-deterministic/UntracedService") {}

export const UntracedServiceLayer = Layer.effect(
  UntracedService,
  Effect.gen(function* () {
    yield* Effect.void

    return UntracedService.of({
      scale: (amount: number) => Effect.succeed(amount * 2),
    })
  }),
)

export const standaloneFnOpportunity = (n: number) =>
  Effect.gen(function* () {
    yield* Effect.void

    return n + 1
  })

export const badEffect = () => {
  Effect.succeed(1)

  return new ProbeError({ code: "boom" })
}

export const badRunAndTryCatch = Effect.gen(function* () {
  const value = Effect.runSync(Effect.succeed(1))

  try {
    yield* Effect.void
  } catch {
    yield* Effect.void
  }

  return value
})
