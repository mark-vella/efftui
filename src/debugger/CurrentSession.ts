import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"

import * as EffectDebugger from "./EffectDebugger.ts"
import type { InspectorUrl } from "./InspectorClient.ts"

type Attached = {
  readonly session: EffectDebugger.DebugSession
  readonly scope: Scope.Closeable
}

export class CurrentSession extends Context.Service<
  CurrentSession,
  {
    /** Closes the attached session completely before attaching, because a Bun debuggee accepts one debugger at a time. */
    readonly attach: (
      url: InspectorUrl,
    ) => Effect.Effect<
      EffectDebugger.DebugSession,
      EffectDebugger.DebuggerError | EffectDebugger.InstrumentationConflict | EffectDebugger.DebuggerAlreadyAttached
    >
    /** Completes once the attached session's finalizers have run. */
    readonly detach: Effect.Effect<void>
  }
>()("@markvella/efftui/debugger/CurrentSession") {}

export const currentSessionLayer = Layer.effect(
  CurrentSession,
  Effect.gen(function* () {
    const effectDebugger = yield* EffectDebugger.EffectDebugger
    const lifetime = yield* Effect.scope
    const current = yield* Ref.make(Option.none<Attached>())
    const switching = yield* Semaphore.make(1)

    const close = Ref.getAndSet(current, Option.none()).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.void,
          onSome: (attached) => Scope.close(attached.scope, Exit.void),
        }),
      ),
      Effect.uninterruptible,
    )

    const open = Effect.fnUntraced(function* (url: InspectorUrl) {
      const scope = yield* Scope.fork(lifetime)

      return yield* effectDebugger.attach(url).pipe(
        Scope.provide(scope),
        Effect.tap((session) => Ref.set(current, Option.some({ session, scope }))),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      )
    })

    const attach = Effect.fn("CurrentSession.attach")(function* (url: InspectorUrl) {
      yield* Effect.annotateCurrentSpan({ url: url.href })

      return yield* close.pipe(Effect.andThen(open(url)), switching.withPermits(1))
    })

    return CurrentSession.of({
      attach,
      detach: close.pipe(switching.withPermits(1), Effect.withSpan("CurrentSession.detach")),
    })
  }),
).pipe(Layer.provide(EffectDebugger.effectDebuggerLayer))
