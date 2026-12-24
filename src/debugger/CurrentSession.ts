import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"

import { EffectDebugger } from "./EffectDebugger.ts"
import type { DebuggerAlreadyAttached, DebuggerError, DebugSession, InstrumentationConflict } from "./EffectDebugger.ts"
import type { InspectorUrl } from "./InspectorClient.ts"

type Attached = {
  readonly session: DebugSession
  readonly scope: Scope.Closeable
}

export class CurrentSession extends Context.Service<
  CurrentSession,
  {
    /** Closes the attached session completely before attaching, because a Bun debuggee accepts one debugger at a time. */
    readonly attach: (
      url: InspectorUrl,
    ) => Effect.Effect<DebugSession, DebuggerError | InstrumentationConflict | DebuggerAlreadyAttached>
    /** Completes once the attached session's finalizers have run. */
    readonly detach: Effect.Effect<void>
  }
>()("efftui/debugger/CurrentSession") {
  static readonly layer = Layer.effect(
    CurrentSession,
    Effect.gen(function* () {
      const effectDebugger = yield* EffectDebugger
      const lifetime = yield* Effect.scope
      const current = yield* Ref.make(Option.none<Attached>())
      const switching = yield* Semaphore.make(1)

      const close = Ref.getAndSet(current, Option.none()).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: ({ scope }) => Scope.close(scope, Exit.void),
          }),
        ),
        Effect.uninterruptible,
      )

      const open = (url: InspectorUrl) =>
        Scope.fork(lifetime).pipe(
          Effect.flatMap((scope) =>
            effectDebugger.attach(url).pipe(
              Scope.provide(scope),
              Effect.tap((session) => Ref.set(current, Option.some({ session, scope }))),
              Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
            ),
          ),
        )

      const attach = Effect.fn("CurrentSession.attach")(function* (url: InspectorUrl) {
        yield* Effect.annotateCurrentSpan({ url: url.href })

        return yield* switching.withPermits(1)(close.pipe(Effect.andThen(open(url))))
      })

      return CurrentSession.of({
        attach,
        detach: switching.withPermits(1)(close).pipe(Effect.withSpan("CurrentSession.detach")),
      })
    }),
  ).pipe(Layer.provide(EffectDebugger.layer))
}
